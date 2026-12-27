import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { keepCopy, stateDir, withLock } from "./files.mjs";
import { isRecord, readUserJson, rewriteUserJson } from "./json-style.mjs";
import { ENV_KEY_RE, MCP_ID_RE, SELF_IDS, galleryEntry, mcpEnvWithSecrets, mcpSecretKey, mcpSizeProblem, normalizeMcp, signature } from "./mcps.mjs";
import { ompBrowserEnabled } from "./omp.mjs";
import { mcpIdOf, ompMcpPath, ompServerName, readOmpServers } from "./omp-names.mjs";

const SECRET_NAME = /(key|token|secret|passw|pwd|auth|credential|bearer)/i;
const REMOTE_FIELDS = ["url", "serverUrl", "httpUrl"];
const REMOTE_TYPES = new Set(["http", "sse"]);
const BROWSER_NAMES = new Set(["playwright", "puppeteer", "browserbase", "browser-tools", "browser-use", "browser"]);
const BROWSER_PACKAGES = /@playwright\/mcp|@modelcontextprotocol\/server-puppeteer|@browserbasehq\/mcp-server-browserbase|@agentdeskai\/browser-tools-mcp|@agent-infra\/mcp-server-browser|puppeteer-mcp|playwright-mcp|pptr-mcp|browser-use-mcp|mcp-browser-use/i;
const BROWSER_HOSTS = /^https?:\/\/(?:[^/?#]*[.@])?(?:browserbase|browser-use)\.com(?:[:/?#]|$)/i;
const GALLERY_MATCH = [
    [/x64dbg/i, "x64dbg-mcp"],
    [/blender/i, "blender"],
    [/context7/i, "context7"],
    [/github/i, "github"],
    [/sqlite/i, "sqlite"],
    [/(^|[^a-z0-9])fetch([^a-z0-9]|$)/i, "fetch"],
];

export const BROWSER_NOTE = "OMP uses its own browser instead, so it does not load this server. Set browser.enabled to false in OMP's settings to use it.";

const textOf = (value) => (typeof value === "string" ? value.trim() : "");
const serversOf = (doc) => doc.mcpServers ?? {};
const entryOf = (doc, name) => (name ? serversOf(doc)[name] : undefined);
const nameIn = (doc, mcp) => ompServerName(Object.keys(serversOf(doc)), mcp);
const listOf = (value) => (Array.isArray(value) ? value : []);

export function isReplacedByOmp(mcp, name = mcp.ompName || mcp.id) {
    if (!ompBrowserEnabled())
        return false;

    const isBrowser = mcp.transport === "http" ? BROWSER_HOSTS.test(mcp.url || "") : [mcp.command || "", ...mcp.args].some((part) => BROWSER_PACKAGES.test(part));
    return isBrowser || BROWSER_NAMES.has(name.toLowerCase());
}

function readConnection(entry) {
    if (!isRecord(entry))
        return null;

    const url = REMOTE_FIELDS.map((field) => textOf(entry[field])).find(Boolean) || "";
    const command = textOf(entry.command);
    const env = Object.fromEntries(Object.entries(isRecord(entry.env) ? entry.env : {}).filter(([key, value]) => ENV_KEY_RE.test(key) && typeof value === "string"));
    if (command && !(url && REMOTE_TYPES.has(entry.type)))
        return { transport: "stdio", url: null, command, args: listOf(entry.args).map(String), env };

    return url ? { transport: "http", url, command: null, args: [], env } : null;
}

function isLoadable(entry) {
    const connection = readConnection(entry);
    if (connection?.transport === "http")
        return textOf(entry.url) !== "" && entry.type !== "stdio";

    return connection !== null && !REMOTE_TYPES.has(entry.type);
}

const isOffValue = (value) => value === false || (typeof value === "string" && /^(?:false|0)$/i.test(value.trim()));

function isOff(doc, name) {
    if (listOf(doc.disabledServers).includes(name))
        return true;

    return isOffValue(entryOf(doc, name)?.enabled) && !listOf(doc.enabledServers).includes(name);
}

const isOn = (doc, name) => isLoadable(entryOf(doc, name)) && !isOff(doc, name);

function matchType(entry) {
    const isRemote = REMOTE_FIELDS.some((field) => entry[field]);
    if (isRemote && entry.type === "stdio")
        entry.type = "http";
    else if (!isRemote && REMOTE_TYPES.has(entry.type))
        entry.type = "stdio";
}

function setAddress(entry, url) {
    for (const field of REMOTE_FIELDS.slice(1)) {
        delete entry[field];
    }

    entry.url = url;
}

function switchOn(doc, name) {
    const entry = entryOf(doc, name);
    if (listOf(doc.disabledServers).includes(name))
        doc.disabledServers = doc.disabledServers.filter((other) => other !== name);

    if (isOffValue(entry.enabled))
        delete entry.enabled;

    const connection = readConnection(entry);
    if (connection?.transport === "http" && !textOf(entry.url))
        setAddress(entry, connection.url);

    matchType(entry);
}

function switchOff(doc, name) {
    if (listOf(doc.enabledServers).includes(name))
        doc.enabledServers = doc.enabledServers.filter((other) => other !== name);

    if (!isOff(doc, name))
        entryOf(doc, name).enabled = false;
}

function toSpec(mcp, secrets) {
    return mcp.transport === "http" ? { url: mcp.url } : { command: mcp.command, args: mcp.args || [], env: mcpEnvWithSecrets(mcp, secrets) };
}

function isWrittenByPrism(entry, spec) {
    if (!isRecord(entry))
        return false;

    const { enabled, env = {}, ...own } = entry;
    const { env: known = {}, ...expected } = spec;
    return isDeepStrictEqual("command" in own ? { args: [], ...own } : own, expected) && isRecord(env) && Object.entries(env).every(([key, value]) => known[key] === value);
}

/** Who made the entry behind a server of Prism: "prism", "user", or "" when OMP has none. */
function ownerOf(doc, mcp, secrets) {
    const entry = entryOf(doc, nameIn(doc, mcp));
    if (mcp.ompManaged)
        return entry ? "prism" : "";

    if (mcp.discoveredFrom === "omp")
        return "user";

    if (!entry)
        return "";

    return isWrittenByPrism(entry, toSpec(mcp, secrets)) ? "prism" : "user";
}

/** True when mcp.json decides about the connection of this server, because the user made its entry. */
export function isUsersServer(mcp, secrets) {
    return ownerOf(readOmpServers() ?? {}, mcp, secrets) === "user";
}

function keepFirstCopy(file) {
    const label = "before-prism";
    const folder = path.join(stateDir(), "backups");
    const kept = fs.existsSync(folder) && fs.readdirSync(folder).some((name) => name.startsWith(`${path.basename(file)}.${label}.`));
    if (!kept)
        keepCopy(file, label);
}

export function updateOmpMcpFile(change) {
    const file = ompMcpPath();
    withLock(file, () => {
        const { state, value } = readUserJson(file);
        const doc = state === "missing" ? {} : value;
        if (!isRecord(doc) || !isRecord(serversOf(doc)))
            throw new Error(`Prism could not read the MCP list in ${file}, so it was left unchanged. Fix the JSON in that file and try again.`);

        const before = { ...doc, mcpServers: serversOf(doc) };
        const next = structuredClone(before);
        change(next);
        if (isDeepStrictEqual(next, before))
            return;

        keepFirstCopy(file);
        rewriteUserJson(file, next, { sync: true, mode: fs.existsSync(file) ? undefined : 0o600 });
    });
}

function editArguments(own, spec, before) {
    if (!Array.isArray(own) || !Array.isArray(before))
        return spec;

    return [...spec.map((value, index) => (value === before[index] && index < own.length ? own[index] : value)), ...own.slice(before.length)];
}

function editEnv(own, spec, before, kept) {
    const env = { ...(isRecord(own) ? own : {}) };
    for (const key of new Set([...Object.keys(before), ...Object.keys(spec)])) {
        if (Object.hasOwn(spec, key) && spec[key] !== before[key])
            env[key] = spec[key];
        else if (!Object.hasOwn(spec, key) && !kept.includes(key))
            delete env[key];
    }

    return env;
}

/** Apply to the user's entry only what differs between two definitions of the server. */
function editUserEntry(entry, mcp, spec, before) {
    if (mcp.transport === "http") {
        if (spec.url === before.url)
            return;

        delete entry.command;
        delete entry.args;
        setAddress(entry, spec.url);
        matchType(entry);
        return;
    }

    if (!("command" in before)) {
        for (const field of REMOTE_FIELDS) {
            delete entry[field];
        }
    }

    if (spec.command !== before.command)
        entry.command = spec.command;

    if (!isDeepStrictEqual(spec.args, before.args || []))
        entry.args = editArguments(entry.args, spec.args, before.args);

    if (!isDeepStrictEqual(spec.env, before.env || {}))
        entry.env = editEnv(entry.env, spec.env, before.env || {}, mcp.secretEnvKeys);

    if (!("command" in before))
        matchType(entry);
}

const isMissing = (mcp) => new Error(`${mcp.ompName || mcp.id} is no longer in OMP's mcp.json, so there is nothing to change`);

/** Change the user's entry in OMP. `enabled` and `secret` are given only when the user changed them. Throws when the entry is gone. */
export function changeUsersServer(mcp, { next = mcp, secrets, enabled, secret: changedKey }) {
    const before = toSpec(mcp, secrets);
    const secret = mcp.transport === "stdio" ? changedKey : undefined;
    const spec = toSpec(next, secrets);
    if (isDeepStrictEqual(before, spec) && enabled === undefined && !secret)
        return "same";

    let state = "unchanged";
    updateOmpMcpFile((doc) => {
        const name = nameIn(doc, mcp);
        const entry = entryOf(doc, name);
        if (!isRecord(entry)) {
            if (enabled === false && isDeepStrictEqual(before, spec))
                return;

            throw isMissing(mcp);
        }

        const old = structuredClone(doc);
        editUserEntry(entry, next, spec, before);
        if (secret?.value)
            entry.env = { ...(isRecord(entry.env) ? entry.env : {}), [secret.key]: secret.value };
        else if (secret && isRecord(entry.env))
            delete entry.env[secret.key];

        if (enabled === true)
            switchOn(doc, name);
        else if (enabled === false)
            switchOff(doc, name);

        state = isDeepStrictEqual(old, doc) ? "unchanged" : "updated";
    });
    return state;
}

function writeOwnEntry(doc, mcp, spec, before = spec) {
    const name = nameIn(doc, mcp);
    const { command, args, env, url, serverUrl, httpUrl, ...rest } = isRecord(entryOf(doc, name)) ? entryOf(doc, name) : {};
    const next = { ...rest, ...("url" in spec ? spec : { command: spec.command, args: spec.args }) };
    if (!("url" in spec)) {
        const others = Object.entries(isRecord(env) ? env : {}).filter(([key]) => !Object.hasOwn(before.env || {}, key));
        const merged = { ...Object.fromEntries(others), ...spec.env };
        if (Object.keys(merged).length)
            next.env = merged;
    }

    matchType(next);
    doc.mcpServers[name || mcp.id] = next;
    return name || mcp.id;
}

/** Write a server Prism defines to OMP. `previous` is `{ mcp, secrets }` before the change. An entry of the user is never touched. */
export function putMcpInOmp(mcp, secrets, { previous, onlyExisting = false, enable = false } = {}) {
    let state = "absent";
    updateOmpMcpFile((doc) => {
        const known = previous || { mcp, secrets };
        const owner = ownerOf(doc, known.mcp, known.secrets);
        if (owner === "user" || (onlyExisting && !owner)) {
            state = owner === "user" ? "taken" : "absent";
            return;
        }

        const old = structuredClone(doc);
        const name = writeOwnEntry(doc, mcp, toSpec(mcp, secrets), toSpec(known.mcp, known.secrets));
        if (enable)
            switchOn(doc, name);

        if (!owner)
            state = "added";
        else
            state = isDeepStrictEqual(old, doc) ? "unchanged" : "updated";
    });
    return state;
}

/** Remove the entry Prism made for a server. */
export function takeMcpFromOmp(mcp, secrets) {
    let state = "absent";
    updateOmpMcpFile((doc) => {
        const name = nameIn(doc, mcp);
        const owner = name && ownerOf(doc, mcp, secrets);
        if (owner === "prism") {
            delete doc.mcpServers[name];
            state = "removed";
        } else if (owner)
            state = "kept";
    });
    return state;
}

function skipReason(doc, mcp, secrets) {
    const isUsers = ownerOf(doc, mcp, secrets) === "user";
    if (isUsers && !nameIn(doc, mcp))
        return "no longer in OMP's mcp.json, so Prism did not add it again";

    if (!mcp.enabled)
        return "disabled";

    if (!mcp.command && !mcp.url)
        return "incomplete";

    if (mcp.syncTargets?.omp === false)
        return "OMP sync disabled";

    return isUsers ? "your own entry in OMP, left as it is" : "";
}

export function syncMcpsToClients(config, secrets, ids) {
    const wanted = Object.values(config.mcps).filter(({ id }) => !ids?.length || ids.includes(id));
    let result = { synced: [], skipped: [], errors: [] };
    try {
        updateOmpMcpFile((doc) => {
            result = { synced: [], skipped: [], errors: [] };
            for (const mcp of wanted) {
                const reason = skipReason(doc, mcp, secrets);
                if (reason)
                    result.skipped.push({ id: mcp.id, reason });
                else {
                    writeOwnEntry(doc, mcp, toSpec(mcp, secrets));
                    result.synced.push({ id: mcp.id, targets: ["omp"] });
                }
            }
        });
    } catch (error) {
        return { synced: [], skipped: [], errors: [{ target: "omp", message: error.message }] };
    }

    return result;
}

/** What OMP does with a server: "on", "off", "replaced", "missing", or "unknown" when mcp.json cannot be read. */
export function ompStateOf(doc, mcp) {
    if (!doc)
        return "unknown";

    const name = nameIn(doc, mcp);
    if (!name)
        return "missing";

    if (!isOn(doc, name))
        return "off";

    return isReplacedByOmp(mcp, name) ? "replaced" : "on";
}

/** The key values in the user's own entry, or null when Prism's stored ones count. */
export function usersEnv(doc, mcp, secrets) {
    if (!doc || ownerOf(doc, mcp, secrets) !== "user")
        return null;

    return readConnection(entryOf(doc, nameIn(doc, mcp)))?.env ?? {};
}

function adoptServer(doc, mcp, secrets) {
    const name = nameIn(doc, mcp);
    if (ownerOf(doc, mcp, secrets) !== "user")
        return { mcp: name && isOff(doc, name) ? { ...mcp, enabled: false } : mcp, tokens: {} };

    const connection = readConnection(entryOf(doc, name));
    if (!connection)
        return { mcp: { ...mcp, enabled: false }, tokens: {} };

    const secretEnvKeys = [...new Set([...mcp.secretEnvKeys, ...Object.keys(connection.env).filter((key) => SECRET_NAME.test(key))])];
    const next = normalizeMcp({ ...mcp, ...connection, secretEnvKeys, enabled: isOn(doc, name), discoveredFrom: "omp", ompName: name });
    const tokens = Object.fromEntries(secretEnvKeys.filter((key) => connection.env[key] && connection.env[key] !== secrets[mcpSecretKey(mcp.id, key)]).map((key) => [mcpSecretKey(mcp.id, key), connection.env[key]]));
    return { mcp: next, tokens };
}

/** Compare Prism's servers with mcp.json: `{ mcps, tokens }` holds only the servers and keys that differ. */
export function compareWithOmp(mcps, secrets) {
    const doc = readOmpServers();
    const changes = { mcps: {}, tokens: {} };
    for (const mcp of doc ? Object.values(mcps) : []) {
        const adopted = adoptServer(doc, mcp, secrets);
        Object.assign(changes.tokens, adopted.tokens);
        if (!isDeepStrictEqual(adopted.mcp, mcp))
            changes.mcps[mcp.id] = adopted.mcp;
    }

    return changes;
}

function applySmartDefaults(entry) {
    const match = GALLERY_MATCH.find(([pattern]) => pattern.test(entry.id));
    if (!match)
        return entry;

    const { name, description, group, allowedProviders, preferredProvider, preferredModel, categories, triggerKeywords, usageHint, secretEnvKeys } = galleryEntry(match[1]);
    return { ...entry, name, description, group, allowedProviders, preferredProvider, preferredModel, categories, triggerKeywords, usageHint, secretEnvKeys: [...new Set([...entry.secretEnvKeys, ...secretEnvKeys])] };
}

/** Servers in OMP that Prism does not know yet: `{ found: { id: mcp }, secrets: { id: { KEY: value } }, refused: [sentence] }`. */
export function scanLocalMcps(existingMcps = {}) {
    const doc = readOmpServers() ?? {};
    const known = new Set(Object.values(existingMcps).map(signature));
    const result = { found: {}, secrets: {}, refused: [] };
    for (const [name, entry] of Object.entries(serversOf(doc))) {
        const id = mcpIdOf(name);
        const connection = readConnection(entry);
        const isKnown = Object.hasOwn(existingMcps, id) || Object.hasOwn(result.found, id);
        if (!connection || isKnown || !MCP_ID_RE.test(id) || SELF_IDS.has(name) || SELF_IDS.has(id) || /^ai-orchestrator/i.test(id) || known.has(signature(connection)))
            continue;

        known.add(signature(connection));
        const secretEnvKeys = Object.keys(connection.env).filter((key) => SECRET_NAME.test(key));
        const mcp = normalizeMcp(applySmartDefaults({ id, name, ...connection, secretEnvKeys, enabled: isOn(doc, name), discoveredFrom: "omp", ompName: name }));
        const problem = mcpSizeProblem({ ...mcp, env: connection.env });
        if (problem) {
            result.refused.push(problem);
            continue;
        }

        result.found[id] = mcp;
        const secrets = Object.fromEntries(secretEnvKeys.filter((key) => connection.env[key]).map((key) => [key, connection.env[key]]));
        if (Object.keys(secrets).length)
            result.secrets[id] = secrets;
    }

    return result;
}
