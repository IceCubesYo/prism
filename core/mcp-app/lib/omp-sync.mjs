import fs from "node:fs";
import path from "node:path";
import { isMap, isPair, isScalar, parseDocument } from "yaml";
import { BUILTIN_CATEGORY_TO_AGENT, EXTRA_CATEGORY_TO_AGENT, SPECIALIST_SPECS, agentNameForCategory, agentRecordFile, ownsAgentFile, routeCandidates, thinkingLevel } from "./agents.mjs";
import { hashText, keepCopy, ompAgentDir, readJsonState, withLock, writeFileAtomic, writeTextIfChanged } from "./files.mjs";
import { readUserJson, rewriteUserJson } from "./json-style.mjs";

const RULES_START = "<!-- prism:start -->";
const RULES_END = "<!-- prism:end -->";
const RULES_BLOCK = /<!-- prism:start -->(?:(?!<!-- prism:start -->)[\s\S])*?<!-- prism:end -->/;
const RULES_HEADING = "# Global Prism";
const RULES_LAST_LINES = [
    "- **Global preferences** belong in Prism's **Notes** tab (`Alt+Shift+N`), never inside a single project's Vault.",
    "- **Global rules & preferences** belong in the **Notes** tab of Prism, not in a single project's Vault.",
    "- **Brief workers by pointer, not paste**: pass Vault paths and `--vault-note \"02-Notes/<topic>.md\"`. Keep global preferences in Prism's **Notes** tab, not in a single project's Vault.",
];
let lastSync = { problems: [], kept: [] };

const READONLY_TOOLS = ["read", "find", "grep", "glob", "bash", "lsp", "web_search", "ast_grep"];

function yamlQuote(s) {
    return JSON.stringify(String(s || "").replace(/[\r\n]+/g, " ").trim());
}

function renderSpecialistAgentMd({ name, description, models, thinkingLevel, readOnly, spawns, systemHint, categoryId }) {
    const lines = ["---", `name: ${name}`, `description: ${yamlQuote(description)}`];
    if (readOnly) {
        lines.push("tools:");
        for (const t of READONLY_TOOLS) {
            lines.push(`  - ${t}`);
        }
    }

    if (Array.isArray(spawns) && spawns.length) {
        lines.push("spawns:");
        for (const s of spawns) {
            lines.push(`  - ${s}`);
        }
    }

    if (models.length) {
        lines.push("model:");
        for (const m of models) {
            lines.push(`  - ${yamlQuote(m)}`);
        }
    }

    lines.push(`thinkingLevel: ${thinkingLevel || "medium"}`);
    lines.push("---", "");
    lines.push(`Prism routed specialist for category \`${categoryId}\`.`);
    if (systemHint)
        lines.push("", systemHint.trim());

    lines.push(
        "",
        "<directives>",
        "- Execute the assigned slice directly and return a concise, evidence-backed summary with file:line references.",
        "- Do not repeat full file dumps or raw command transcripts in the final response.",
        "- When asked to persist findings in the project Vault, use `mcp__prism_vault_write` / `mcp__prism_vault_patch` / `mcp__prism_vault_append` via bash with `--project \"$PWD\"`.",
        readOnly ? "- Operate read-only: inspect, analyze, and report findings without editing project files." : "- Make minimal, idiomatic edits and verify changes with relevant checks or tests.",
        "</directives>",
        "",
    );
    return lines.join("\n");
}

function isRecord(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function readBytes(file) {
    return fs.existsSync(file) ? fs.readFileSync(file).toString("latin1") : "";
}

function firstCopy(file, record) {
    const name = path.basename(file);
    if (record.copies.includes(name))
        return;

    keepCopy(file, "before-prism");
    record.copies.push(name);
}

function nodeCommand() {
    if (process.platform !== "win32")
        return "node";

    const belongsToOneShell = /[\\/]fnm_multishells[\\/]/i.test(process.execPath);
    return belongsToOneShell ? fs.realpathSync(process.execPath) : process.execPath;
}

function syncServers(file, serverPath, record) {
    withLock(file, () => {
        const { state, value, error } = readUserJson(file);
        if (state === "unreadable")
            throw new Error(`The file could not be read, so Prism left it alone. Fix it and reopen Prism. (${error})`);

        const config = state === "ok" ? value : {};
        if (!isRecord(config) || !isRecord(config.mcpServers ?? {}))
            throw new Error("The file does not hold a list of MCP servers, so Prism left it alone. Fix mcpServers and reopen Prism.");

        const before = JSON.stringify(config);
        const servers = config.mcpServers ?? {};
        delete servers["ai-orchestrator_hub"];
        delete servers["prism-vault"];
        servers.prism = { ...servers.prism, command: nodeCommand(), args: [serverPath, "--vault-only"] };
        config.mcpServers = servers;
        if (JSON.stringify(config) === before)
            return;

        firstCopy(file, record);
        rewriteUserJson(file, config, { mode: fs.existsSync(file) ? undefined : 0o600 });
    });
}

function lastRulesEnd(text, from, lastLines) {
    let end = -1;
    let offset = from;
    for (const line of text.slice(from).split("\n")) {
        const content = line.replace(/\r$/, "");
        if (lastLines.includes(content.trimEnd()))
            end = offset + content.length;

        offset += line.length + 1;
    }

    return end;
}

function mergeRules(current, rules) {
    const block = `${RULES_START}\n${rules}\n${RULES_END}`;
    if (!current.trim())
        return `${block}\n`;

    if (RULES_BLOCK.test(current))
        return current.replace(RULES_BLOCK, () => block);

    const start = current.indexOf(RULES_HEADING);
    if (start >= 0 && !current.slice(0, start).replace("\u00ef\u00bb\u00bf", "").trim()) {
        const end = lastRulesEnd(current, start, [...RULES_LAST_LINES, rules.slice(rules.lastIndexOf("\n") + 1)]);
        if (end >= 0)
            return `${current.slice(0, start)}${block}${current.slice(end) || "\n"}`;
    }

    return `${current}${current.endsWith("\n") ? "" : "\n"}\n${block}\n`;
}

function syncRules(file, source, record, kept) {
    const rules = Buffer.from(fs.readFileSync(source, "utf8").replace(/\r\n/g, "\n").trim(), "utf8").toString("latin1");
    withLock(file, () => {
        const current = readBytes(file);
        const next = mergeRules(current, rules);
        if (next !== current) {
            firstCopy(file, record);
            writeFileAtomic(file, Buffer.from(next, "latin1"), { followLink: true });
        }

        if (next.replace(RULES_BLOCK, "").includes(RULES_HEADING))
            kept.push({ target: "AGENTS.md", detail: "An edited copy of older Prism rules is still in this file, outside Prism's own block. Delete it if you no longer need it." });
    });
}

function linesOf(text, pair) {
    const leafEnd = (node) => {
        const last = node?.items?.at(-1);
        if (!last || node.flow)
            return node?.range ? node.range[1] : 0;

        return leafEnd(isPair(last) ? last.value || last.key : last);
    };
    const lineAt = (offset) => text.slice(0, offset).split("\n").length - 1;
    return [lineAt(pair.key.range[0]), lineAt(Math.max(pair.key.range[1], leafEnd(pair.value) - 1))];
}

function findPair(map, key) {
    return map.items.find((pair) => (isScalar(pair.key) ? pair.key.value : pair.key) === key);
}

function withoutLines(text, removed) {
    const lines = text.split("\n");
    const gone = new Map();
    for (const { pair, headingOnly } of removed) {
        const [first, last] = linesOf(text, pair);
        const indent = /^[ \t]*/.exec(lines[first])[0];
        let end = last;
        while (headingOnly && end + 1 < lines.length && /^\s*(?:#|$)/.test(lines[end + 1])) {
            end++;
        }

        for (let line = first; line <= end; line++) {
            gone.set(line, indent);
        }
    }

    const kept = lines.map((line, index) => {
        if (!gone.has(index) || !line.trim())
            return line;

        return line.trim().startsWith("#") ? gone.get(index) + line.trimStart() : null;
    });
    const next = kept.filter((line) => line !== null).join("\n");
    return text.endsWith("\n") ? next : next.replace(/\r$/, "");
}

function removeSettings(text, signature) {
    const document = parseDocument(text);
    if (document.errors.length)
        throw new Error(`The file could not be read, so Prism left it alone. Fix it and reopen Prism. (${document.errors[0].message.split("\n")[0]})`);

    const task = isMap(document.contents) ? document.get("task", true) : null;
    if (!isMap(task))
        return text;

    const removed = [];
    const drop = (path, map, key) => {
        removed.push({ path, pair: findPair(map, key), key });
    };
    for (const [name, written] of Object.entries({ agentModelOverrides: signature.overrides, agentMcp: signature.agentMcp })) {
        const map = task.get(name, true);
        if (!isMap(map))
            continue;

        const values = map.toJS(document);
        const mine = Object.keys(values).filter((agent) => JSON.stringify(values[agent]) === JSON.stringify(written?.[agent]));
        if (mine.length === map.items.length)
            drop(["task"], task, name);
        else {
            for (const agent of mine) {
                drop(["task", name], map, agent);
            }
        }
    }

    if (task.get("showResolvedModelBadge") === true)
        drop(["task"], task, "showResolvedModelBadge");

    if (!removed.length)
        return text;

    if (removed.filter((item) => item.path.length === 1).length === task.items.length)
        removed.push({ path: [], pair: findPair(document.contents, "task"), key: "task", headingOnly: true });

    const inFlow = document.contents.flow || task.flow || removed.some((item) => item.path.length === 2 && task.get(item.path[1], true).flow);
    const next = inFlow ? "" : withoutLines(text, removed);
    for (const item of removed) {
        document.deleteIn([...item.path, item.key]);
    }

    if (inFlow)
        return document.toString({ lineWidth: 0 });

    const result = parseDocument(next);
    if (result.errors.length || JSON.stringify(result.toJS() ?? {}) !== JSON.stringify(document.toJS() ?? {}))
        throw new Error("Prism could not remove its old settings under task without changing other settings, so it left them alone. Remove agentModelOverrides and agentMcp entries you do not need.");

    return next;
}

function cleanConfig(file, record) {
    const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const next = removeSettings(current, JSON.parse(record.configSig));
    if (next !== current) {
        firstCopy(file, record);
        writeFileAtomic(file, next, { followLink: true });
    }
}

function reportUserSettings(file, cfg, kept) {
    const document = parseDocument(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
    const settings = document.errors.length ? null : document.toJS()?.task;
    const routed = new Set(Object.keys(cfg.categories).map(agentNameForCategory));
    for (const [name, effect] of [["agentModelOverrides", "model"], ["agentMcp", "MCP servers"]]) {
        for (const agent of Object.keys(isRecord(settings?.[name]) ? settings[name] : {}).filter((key) => routed.has(key))) {
            kept.push({ target: "config.yml", detail: `You set task.${name}.${agent} yourself, so Prism does not change the ${effect} of ${agent}.` });
        }
    }
}

function renderAgent(cfg, categoryId, category, mapProvider) {
    const spec = SPECIALIST_SPECS[categoryId];
    const models = routeCandidates(cfg, categoryId, mapProvider).map((candidate) => candidate.selector);
    const summary = spec?.summary || category.description || category.label || categoryId;
    return renderSpecialistAgentMd({
        name: agentNameForCategory(categoryId),
        description: models.length ? `${summary} (${models[0]})` : summary,
        models,
        thinkingLevel: thinkingLevel(category.effort),
        readOnly: !!spec?.readOnly,
        spawns: spec?.spawns || [],
        systemHint: category.systemHint || "",
        categoryId,
    });
}

function syncAgents(cfg, mapProvider, { record, saveRecord, kept, attempt }) {
    const agentsDir = path.dirname(agentRecordFile());
    const wanted = new Set();
    const disown = (name, detail) => {
        delete record.files[name];
        kept.push({ target: `agents/${name}`, detail });
    };
    for (const [categoryId, category] of Object.entries(cfg.categories)) {
        if (!category || BUILTIN_CATEGORY_TO_AGENT[categoryId] || EXTRA_CATEGORY_TO_AGENT[categoryId])
            continue;

        const agent = agentNameForCategory(categoryId);
        const name = `${agent}.md`;
        const file = path.join(agentsDir, name);
        wanted.add(name);
        attempt(`agents/${name}`, () => {
            const text = renderAgent(cfg, categoryId, category, mapProvider);
            if (fs.existsSync(file) && !ownsAgentFile(name, record.files) && fs.readFileSync(file, "utf8") !== text) {
                disown(name, `This file is yours or was edited by you, so Prism does not manage ${agent}. Delete it to let Prism write its own.`);
                return;
            }

            const isWritten = writeTextIfChanged(file, text);
            record.files[name] = hashText(text);
            if (isWritten)
                saveRecord();
        });
    }

    for (const name of Object.keys(record.files).filter((entry) => !wanted.has(entry))) {
        attempt(`agents/${name}`, () => {
            const file = path.join(agentsDir, name);
            if (fs.existsSync(file) && !ownsAgentFile(name, record.files)) {
                disown(name, "You edited this file, so Prism kept it although its route is gone. Delete it if you no longer need it.");
                return;
            }

            fs.rmSync(file, { force: true });
            delete record.files[name];
        });
    }
}

function readRecord() {
    const { state, value, error } = readJsonState(agentRecordFile());
    if (state === "unreadable" || (state === "ok" && !isRecord(value)))
        throw new Error(`Prism could not read its list of managed agent files, so it changed nothing in OMP. Fix ${agentRecordFile()}, or delete it to start a new list. (${error || "it holds no list"})`);

    const record = { copies: [], ...value };
    if (Array.isArray(record.files)) {
        const owned = record.files.filter((name) => ownsAgentFile(name, record.files));
        record.files = Object.fromEntries(owned.map((name) => [name, hashText(fs.readFileSync(path.join(path.dirname(agentRecordFile()), name), "utf8"))]));
    }

    record.files ??= {};
    return record;
}

export function ompSyncStatus() {
    return lastSync;
}

export function syncPrismToOmp({ cfg, pluginRoot, log, mapProvider = (provider) => provider }) {
    const problems = [];
    const kept = [];
    const agentDir = ompAgentDir();
    const attempt = (target, action) => {
        try {
            action();
        } catch (error) {
            problems.push({ target, message: error.message });
            log?.(`OMP sync, ${target}: ${error.message}`);
        }
    };
    const syncAll = () => {
        const record = readRecord();
        const saveRecord = () => writeTextIfChanged(agentRecordFile(), `${JSON.stringify(record, null, 2)}\n`);
        const core = path.join(pluginRoot, "core");
        const configFile = path.join(agentDir, "config.yml");
        attempt("mcp.json", () => syncServers(path.join(agentDir, "mcp.json"), path.join(core, "mcp-app", "dist", "server.mjs"), record));
        attempt("skills/prism/SKILL.md", () => writeTextIfChanged(path.join(agentDir, "skills", "prism", "SKILL.md"), fs.readFileSync(path.join(core, "skills", "prism", "SKILL.md"), "utf8")));
        attempt("extensions/prism.js", () => {
            const extension = path.join(core, "omp-extension", "prism.mjs").replace(/\\/g, "/");
            writeTextIfChanged(path.join(agentDir, "extensions", "prism.js"), `export { default } from ${JSON.stringify(extension)};\n`);
        });
        attempt("AGENTS.md", () => syncRules(path.join(agentDir, "AGENTS.md"), path.join(core, "rules", "AGENTS.md"), record, kept));
        if (record.configSig)
            attempt("config.yml", () => {
                cleanConfig(configFile, record);
                delete record.configSig;
                delete record.eagerInited;
            });

        if (cfg?.categories) {
            syncAgents(cfg, mapProvider, { record, saveRecord, kept, attempt });
            attempt("config.yml", () => reportUserSettings(configFile, cfg, kept));
        }

        saveRecord();
    };
    attempt("agents/.prism-managed.json", () => withLock(agentRecordFile(), syncAll, { timeoutMs: 15000 }));
    lastSync = { problems, kept };
    return lastSync;
}
