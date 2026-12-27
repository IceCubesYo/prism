import path from "node:path";
import { isRecord } from "./json-style.mjs";
import { MCP_ID_RE, mcpSizeProblem, normalizeMcp } from "./mcps.mjs";
import { ompServerName, readOmpServerNames } from "./omp-names.mjs";
import { CATEGORY_GROUPS, CATEGORY_RE, EFFORTS, NOTE_ID_RE, OMP_PROVIDER_RE, freeNoteId, isShortRoute, normalizeConfig, normalizeNote, normalizeSettings, noteSlug, sameModel } from "./store.mjs";

export const EXPORT_FORMAT = "ai-orchestrator-routing-v3";
const SECRET_WORD = "token|key|secret|passw|pwd|auth|cookie|credential|bearer";
const SECRET_NAME = new RegExp(SECRET_WORD, "i");
const NAMED_VALUE = new RegExp(`([\\w.-]*(?:${SECRET_WORD})[\\w.-]*["']?\\s*)(=\\s*["']?[^\\s"'&;,}]+|:\\s*["']?[^"'}]+)`, "gi");
const SCHEME_VALUE = /\b(Bearer|Basic)\s+[^\s"']+/gi;
const URL_LOGIN = /:\/\/(?:[^\s/:@"']*:[^\s"']*|[^\s/@"']*)@/g;
const KNOWN_KEY = /\b(?:sk-|gh[pousr]_|github_pat_|glpat-|xox[a-z]-|hf_|npm_|AKIA|AIza)[\w-]{8,}/g;
const HIDDEN_CHARACTER = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/;
const MODEL_NAME = /^[\w .:@/+()[\]~,-]{0,128}$/;
const SAFE_PROFILES = new Set(["", "default", "current", "omp"]);
const SETTING_NAMES = { defaultConcurrency: "Parallel runs", defaultTimeoutSeconds: "Timeout in seconds", defaultEffort: "Default effort", autoFallback: "Automatic fallback", logUsage: "Usage log", strictMcpScoping: "Only attach matching MCP servers" };

const text = (value) => (typeof value === "string" ? value : "");

function placeholder(name) {
    const word = /passw|pwd|cookie|credential|secret|key/i.exec(name)?.[0].toLowerCase() || "token";
    return `<your ${{ passw: "password", pwd: "password" }[word] || word}>`;
}

function looksRandom(segment) {
    if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(segment))
        return true;

    const hasDigit = /\d/.test(segment);
    if (segment.split(/[-_]/).some((part) => part.length >= 12 && hasDigit && /[a-z]/i.test(part) && /\d/.test(part)) || /\d{16,}/.test(segment))
        return true;

    if (segment.length < 20 || !/[a-z]/.test(segment) || !/[A-Z]/.test(segment))
        return false;

    const caseChanges = segment.match(/[a-z](?=[A-Z])|[A-Z](?=[a-z])/g)?.length || 0;
    return hasDigit || caseChanges > segment.length * 0.35;
}

function hideSecrets(value) {
    return value
        .replace(URL_LOGIN, "://<your credentials>@")
        .replace(NAMED_VALUE, (_, name, assigned) => `${name}${/^[=:]\s*["']?/.exec(assigned)[0]}${placeholder(name)}`)
        .replace(SCHEME_VALUE, "$1 <your token>")
        .replace(KNOWN_KEY, "<your key>")
        .replace(/[A-Za-z0-9_-]{12,}/g, (segment) => (looksRandom(segment) ? "<your token>" : segment));
}

/** Free text without emails, file paths and anything that looks like a secret. */
function scrubText(value, max) {
    return hideSecrets(String(value ?? "").slice(0, max * 2))
        .replace(/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<your email>")
        .replace(/(?<![A-Za-z])[A-Za-z]:[\\/][^\s"'<>|]*/g, "<your path>")
        .replace(/\\\\[^\s"'<>|]+/g, "<your path>")
        .replace(/(^|[\s"'(=])(?:~|\.{1,2})?\/(?:[\w.-]+\/)+[\w.-]*/g, "$1<your path>")
        .replace(/(^|[\s"'(=])~[\\/][^\s"')]*/g, "$1<your path>")
        .slice(0, max);
}

function shareArguments(args) {
    return args.map((arg, index) => {
        const flag = args[index - 1] || "";
        const isSecretValue = /^-/.test(flag) && !/[=\s]/.test(flag) && SECRET_NAME.test(flag) && !arg.startsWith("--");
        if (isSecretValue)
            return placeholder(flag);

        return /^(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\/)/.test(arg) ? "<your path>" : scrubText(arg, 500);
    });
}

function shareUrl(value) {
    const [address, query = ""] = value.split("#")[0].split(/\?(.*)/s);
    const names = query.split("&").filter(Boolean).map((pair) => pair.split("=")[0]);
    return `${hideSecrets(address)}${names.length ? `?${names.map((name) => `${name}=<your ${name}>`).join("&")}` : ""}`;
}

function shareMcp({ id, name, transport, command, args, url, env, secretEnvKeys }) {
    const program = command && /[\\/]/.test(command) ? path.win32.basename(command) : command;
    return { id, name: scrubText(name, 60), transport, command: program ? hideSecrets(program) : null, args: shareArguments(args), url: url ? shareUrl(url) : null, secretEnvKeys: [...new Set([...secretEnvKeys, ...Object.keys(env)])] };
}

function shareRoute(route) {
    if (!route)
        return null;

    return { provider: route.provider, profile: SAFE_PROFILES.has(route.profile) ? route.profile : "", model: MODEL_NAME.test(route.model) ? route.model : "" };
}

/** Routes, settings and MCP templates for sharing. Never contains notes, accounts, secrets, emails or file paths. */
export function exportSanitizedRoutingConfig(config) {
    const cfg = normalizeConfig(config);
    const { defaultPermissionMode, ...settings } = cfg.settings;
    const categories = Object.fromEntries(Object.entries(cfg.categories).map(([id, category]) => [id, {
        label: scrubText(category.label, 60),
        group: category.group,
        description: scrubText(category.description, 200),
        primary: shareRoute(category.primary),
        fallback: shareRoute(category.fallback),
        effort: category.effort,
        systemHint: scrubText(category.systemHint, 600),
        builtin: category.builtin,
    }]));
    const mcps = Object.fromEntries(Object.entries(cfg.mcps).map(([id, mcp]) => [id, shareMcp(mcp)]));
    return { format: EXPORT_FORMAT, author: "icecubes", exportedAt: new Date().toISOString(), settings, categories, mcps };
}

function parseShared(json) {
    let shared;
    try {
        shared = JSON.parse(json);
    } catch {
        throw new Error("This is not valid JSON. Paste the whole exported file.");
    }

    if (shared?.format !== EXPORT_FORMAT || !isRecord(shared.categories))
        throw new Error(`This is not a Prism routing export (expected format "${EXPORT_FORMAT}").`);

    return shared;
}

function readRoute(route) {
    if (route === null || route === undefined || isShortRoute(route))
        return null;

    if (!isRecord(route) || !OMP_PROVIDER_RE.test(text(route.provider)) || !MODEL_NAME.test(route.model ?? ""))
        throw new Error("its provider or model name is not valid");

    return { provider: route.provider, profile: SAFE_PROFILES.has(route.profile) ? route.profile : "", model: text(route.model) };
}

const describeRoute = (route) => (route ? [route.provider, route.model].filter(Boolean).join("/") : "");

function readInstructions(category, previous) {
    const read = (field, max) => {
        const incoming = scrubText(text(category[field]), max).trim();
        const own = text(previous?.[field]);
        return incoming && incoming !== own.trim() && incoming !== scrubText(own, max).trim() ? incoming : "";
    };
    return { description: read("description", 200), systemHint: read("systemHint", 600) };
}

function importRoute(config, id, category, includeInstructions) {
    if (!CATEGORY_RE.test(id) || !isRecord(category))
        throw new Error("it is not a valid route");

    const previous = Object.hasOwn(config.categories, id) ? config.categories[id] : null;
    const incoming = readRoute(category.primary);
    const incomingFallback = readRoute(category.fallback);
    const primary = incoming || previous?.primary || null;
    const fallback = incoming || !previous ? incomingFallback : previous.fallback;
    const instructions = readInstructions(category, previous);
    const texts = includeInstructions ? Object.fromEntries(Object.entries(instructions).filter(([, value]) => value)) : {};
    const { suggestionKeptAt, ...kept } = previous || { label: scrubText(text(category.label), 60).trim() || id, group: CATEGORY_GROUPS.includes(category.group) ? category.group : "custom", description: "", builtin: false };
    const isSame = sameModel(previous?.primary, primary) && sameModel(previous?.fallback, fallback);
    const effort = EFFORTS.includes(category.effort) ? category.effort : previous?.effort || "balanced";
    config.categories[id] = { ...kept, ...texts, primary, fallback, effort, ...(isSame && suggestionKeptAt ? { suggestionKeptAt } : {}) };
    return { id, label: kept.label, isNew: !previous, primary: describeRoute(primary), fallback: describeRoute(fallback), instructions: Object.values(instructions).filter(Boolean).join("\n") };
}

const quoteArgument = (value) => (/[\s"']/.test(value) || !value ? JSON.stringify(value) : value);

function importMcp(config, id, shared, includeInstructions, namesInOmp) {
    const { name, transport, command, args, url, env, secretEnvKeys, usageHint } = isRecord(shared) ? shared : {};
    const envNames = [...(Array.isArray(secretEnvKeys) ? secretEnvKeys : []), ...Object.keys(isRecord(env) ? env : {})];
    const mcp = normalizeMcp({ id, name, transport, command, args, url, secretEnvKeys: envNames, enabled: false, discoveredFrom: "imported", syncTargets: { omp: false } }, id);
    if (!mcp || !MCP_ID_RE.test(id) || !(mcp.command || mcp.url))
        throw new Error("it is not a valid MCP server");

    const problem = mcpSizeProblem(mcp);
    if (problem)
        throw new Error("it is too large");

    const run = mcp.url || [mcp.command, ...mcp.args].map(quoteArgument).join(" ");
    if (HIDDEN_CHARACTER.test([mcp.name, mcp.url, mcp.command, ...mcp.args].join("")))
        throw new Error("its command contains hidden characters");

    if (mcp.url && !/^https?:\/\//i.test(mcp.url))
        throw new Error("its address does not start with http:// or https://");

    if (Object.hasOwn(config.mcps, id))
        throw new Error("you already have an MCP server with this id, and it stays as it is");

    if (ompServerName(namesInOmp, { id }))
        throw new Error("OMP already has a server with this name. Press Find installed to use it");

    const instructions = scrubText(text(usageHint), 300).trim();
    config.mcps[id] = { ...mcp, usageHint: includeInstructions ? instructions : "" };
    return { id, label: mcp.name, run, isNew: true, instructions };
}

function importNote(config, shared) {
    const title = text(shared?.title).trim();
    const content = text(shared?.content);
    if (!content.trim())
        throw new Error("it is empty");

    if (config.notes.some((note) => note.title === title && note.content.trim() === content.trim()))
        throw new Error("you already have this note");

    const wanted = NOTE_ID_RE.test(text(shared.id)) ? shared.id : noteSlug(title);
    const note = normalizeNote({ title, content, scope: shared.scope, enabled: false }, freeNoteId(config.notes, wanted));
    config.notes.push(note);
    return { title: note.title };
}

function importSettings(config, shared) {
    const before = config.settings;
    const { defaultPermissionMode, ...incoming } = isRecord(shared) ? shared : {};
    config.settings = normalizeSettings(incoming, before);
    const show = (value) => ({ true: "on", false: "off" })[value] || String(value);
    return Object.keys(SETTING_NAMES).filter((name) => config.settings[name] !== before[name]).map((name) => `${SETTING_NAMES[name]}: ${show(before[name])} → ${show(config.settings[name])}`);
}

/** Merge a shared export into `config` (mutates) and describe every change. A preview runs this on a config that is not saved. */
export function importSanitizedRoutingConfig(config, json, { replaceCustom = false, includeInstructions = false } = {}) {
    const shared = parseShared(json);
    const plan = { routes: [], mcps: [], notes: [], settings: [], skipped: [], removed: [] };
    const collect = (list, what, action) => {
        try {
            list.push(action());
        } catch (error) {
            plan.skipped.push({ what, reason: error.message });
        }
    };
    for (const [id, category] of Object.entries(shared.categories)) {
        collect(plan.routes, `Route ${id}`, () => importRoute(config, id, category, includeInstructions));
    }

    const namesInOmp = readOmpServerNames();
    for (const [id, mcp] of Object.entries(isRecord(shared.mcps) ? shared.mcps : {})) {
        collect(plan.mcps, `MCP server ${id}`, () => importMcp(config, id, mcp, includeInstructions, namesInOmp));
    }

    for (const note of Array.isArray(shared.notes) ? shared.notes : []) {
        collect(plan.notes, `Note ${text(note?.title) || text(note?.id) || "without a title"}`, () => importNote(config, note));
    }

    if (replaceCustom) {
        for (const [id, category] of Object.entries(config.categories).filter(([key, entry]) => !entry.builtin && !Object.hasOwn(shared.categories, key))) {
            plan.removed.push({ id, label: category.label });
            delete config.categories[id];
        }
    }

    plan.settings = importSettings(config, shared.settings);
    return plan;
}
