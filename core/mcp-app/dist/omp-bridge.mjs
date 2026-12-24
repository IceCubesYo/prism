import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const BUILTIN_CATEGORY_TO_AGENT = {
    reading: "scout",
    review: "reviewer",
    security: "security-reviewer",
    coding: "task",
    summarization: "sonic",
};

export const SPECIALIST_SPECS = {
    debugging: {
        agent: "debugger",
        readOnly: false,
        spawns: ["scout"],
        summary: "Root-cause debugging specialist for bugs, crashes, leaks, regressions, and minimal verified fixes.",
    },
    architecture: {
        agent: "architect",
        readOnly: true,
        spawns: ["scout"],
        summary: "System architecture and design specialist for module boundaries, schemas, and trade-off analysis.",
    },
    frontend: {
        agent: "frontend",
        readOnly: false,
        spawns: ["scout"],
        summary: "Frontend and UI/UX specialist for components, layouts, styling, accessibility, and responsive flows.",
    },
    reversing: {
        agent: "reverser",
        readOnly: false,
        spawns: ["scout"],
        summary: "Reverse engineering specialist using Tern Disassembler and OMP native binary-analysis tools (read selectors + eval dsm namespace).",
    },
    testing: {
        agent: "tester",
        readOnly: false,
        spawns: ["scout"],
        summary: "Testing and QA specialist for deterministic unit/integration tests, edge cases, and verification.",
    },
    research: {
        agent: "researcher",
        readOnly: true,
        spawns: ["scout"],
        summary: "Deep multi-source research and synthesis specialist with evidence-backed conclusions.",
    },
    design: {
        agent: "designer",
        readOnly: false,
        spawns: [],
        summary: "Visual design specialist for diagrams, SVG, mockups, color systems, and typography.",
    },
    performance: {
        agent: "perf",
        readOnly: false,
        spawns: ["scout"],
        summary: "Performance optimization specialist for profiling, latency, memory, and throughput bottlenecks.",
    },
    devops: {
        agent: "devops",
        readOnly: false,
        spawns: [],
        summary: "DevOps, shell, CI/CD, Docker, and deployment automation specialist.",
    },
    data: {
        agent: "data",
        readOnly: false,
        spawns: [],
        summary: "Data, SQL, statistics, and numerical verification specialist.",
    },
    writing: {
        agent: "writer",
        readOnly: false,
        spawns: [],
        summary: "Documentation, README, changelog, and technical prose specialist.",
    },
    art: {
        agent: "artist",
        readOnly: false,
        spawns: [],
        summary: "Visual asset, illustration, and image generation specialist.",
    },
    "3d": {
        agent: "modeler-3d",
        readOnly: false,
        spawns: [],
        summary: "3D modeling, shaders, and Blender MCP specialist.",
    },
    automation: {
        agent: "automator",
        readOnly: false,
        spawns: [],
        summary: "Agent workflow, scripting, batch job, and integration specialist.",
    },
    brainstorming: {
        agent: "brainstormer",
        readOnly: true,
        spawns: [],
        summary: "Idea generation, naming, product concept, and alternatives specialist.",
    },
    translation: {
        agent: "translator",
        readOnly: false,
        spawns: [],
        summary: "Translation, localisation, and format conversion specialist.",
    },
};

const EXTRA_CATEGORY_TO_AGENT = {
    general: "task",
};

const AGENT_TO_CATEGORY = {};
for (const [cat, ag] of Object.entries(BUILTIN_CATEGORY_TO_AGENT)) {
    AGENT_TO_CATEGORY[ag] = cat;
}

for (const [cat, spec] of Object.entries(SPECIALIST_SPECS)) {
    AGENT_TO_CATEGORY[spec.agent] = cat;
}

const THINK_MAP = {
    fast: "low",
    balanced: "medium",
    deep: "high",
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "max",
    off: "off",
    minimal: "minimal",
};

const READONLY_TOOLS = ["read", "find", "grep", "glob", "bash", "lsp", "web_search", "ast_grep"];
const LIVE_STALE_MS = 15 * 60 * 1000;
const subagentCache = new Map();
const parentTaskCache = new Map();
const dirCwdCache = new Map();

function ompAgentDir() {
    return path.join(os.homedir(), ".omp", "agent");
}

function ompAgentsDir() {
    return path.join(ompAgentDir(), "agents");
}

function ompSessionsDir() {
    return path.join(ompAgentDir(), "sessions");
}

function readJsonSafe(file, fallback = null) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    } catch {
        return fallback;
    }
}

function writeTextIfChanged(file, text) {
    let prev = null;
    try {
        prev = fs.readFileSync(file, "utf8");
    } catch {}

    if (prev === text)
        return false;

    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 6)}.tmp`;
    try {
        fs.writeFileSync(tmp, text, "utf8");
        fs.renameSync(tmp, file);
    } catch {
        try {
            fs.unlinkSync(tmp);
        } catch {}

        fs.writeFileSync(file, text, "utf8");
    }

    return true;
}

function mapProvider(p) {
    const s = String(p || "").trim();
    return s === "claude" ? "anthropic" : s;
}

function routeSelector(routeObj, ompDefaults = {}) {
    if (!routeObj || !routeObj.provider)
        return "";

    const prov = mapProvider(routeObj.provider);
    const model = String(routeObj.model || ompDefaults[prov] || "").trim();
    if (!model)
        return "";

    return model.includes("/") ? model : `${prov}/${model}`;
}

export function agentNameForCategory(categoryId) {
    if (BUILTIN_CATEGORY_TO_AGENT[categoryId])
        return BUILTIN_CATEGORY_TO_AGENT[categoryId];

    if (SPECIALIST_SPECS[categoryId])
        return SPECIALIST_SPECS[categoryId].agent;

    if (EXTRA_CATEGORY_TO_AGENT[categoryId])
        return EXTRA_CATEGORY_TO_AGENT[categoryId];

    const slug = String(categoryId || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "");
    return slug ? `prism-${slug}` : "task";
}

export function categoryForAgent(agentName) {
    const key = String(agentName || "").trim().toLowerCase();
    if (!key)
        return "coding";

    if (AGENT_TO_CATEGORY[key])
        return AGENT_TO_CATEGORY[key];

    if (key.startsWith("prism-"))
        return key.slice(6) || "general";

    return "coding";
}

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

function patchOmpConfigYaml(configFile, { overrides, agentMcp, initEager }) {
    let raw = "";
    try {
        raw = fs.readFileSync(configFile, "utf8").replace(/^\uFEFF/, "");
    } catch {}

    const lines = raw ? raw.replace(/\r\n/g, "\n").split("\n") : [];
    while (lines.length && lines[lines.length - 1] === "") {
        lines.pop();
    }

    let taskIdx = -1;
    let taskEnd = lines.length;
    for (let i = 0; i < lines.length; i++) {
        if (/^task\s*:\s*$/.test(lines[i])) {
            taskIdx = i;
            for (let j = i + 1; j < lines.length; j++) {
                if (lines[j].trim() && !/^\s/.test(lines[j])) {
                    taskEnd = j;
                    break;
                }
            }

            break;
        }
    }

    const managedKeys = new Set(["showResolvedModelBadge", "agentModelOverrides", "agentMcp"]);
    const preservedTaskLines = [];
    let hasEager = false;
    if (taskIdx >= 0) {
        let skipIndent = -1;
        for (let i = taskIdx + 1; i < taskEnd; i++) {
            const line = lines[i];
            if (!line.trim())
                continue;

            const m = line.match(/^(\s+)([A-Za-z0-9_-]+)\s*:/);
            if (m) {
                const indent = m[1].length;
                const key = m[2];
                if (skipIndent >= 0 && indent > skipIndent)
                    continue;

                skipIndent = -1;
                if (key === "eager")
                    hasEager = true;

                if (managedKeys.has(key)) {
                    skipIndent = indent;
                    continue;
                }
            } else if (skipIndent >= 0) {
                const lead = line.match(/^(\s*)/)[1].length;
                if (lead > skipIndent)
                    continue;

                skipIndent = -1;
            }

            preservedTaskLines.push(line);
        }
    }

    const taskBlock = ["task:"];
    for (const pl of preservedTaskLines) {
        taskBlock.push(pl);
    }

    taskBlock.push("  showResolvedModelBadge: true");
    if (initEager && !hasEager)
        taskBlock.push("  eager: preferred");

    const ovKeys = Object.keys(overrides || {}).sort();
    if (ovKeys.length) {
        taskBlock.push("  agentModelOverrides:");
        for (const k of ovKeys) {
            taskBlock.push(`    ${k}: ${yamlQuote(overrides[k])}`);
        }
    } else
        taskBlock.push("  agentModelOverrides: {}");

    const mcpKeys = Object.keys(agentMcp || {}).sort();
    if (mcpKeys.length) {
        taskBlock.push("  agentMcp:");
        for (const k of mcpKeys) {
            const arr = agentMcp[k] || [];
            if (arr.length) {
                taskBlock.push(`    ${k}:`);
                for (const item of arr) {
                    taskBlock.push(`      - ${yamlQuote(item)}`);
                }
            } else
                taskBlock.push(`    ${k}: []`);
        }
    } else
        taskBlock.push("  agentMcp: {}");

    let outLines;
    if (taskIdx >= 0)
        outLines = [...lines.slice(0, taskIdx), ...taskBlock, ...lines.slice(taskEnd)];
    else
        outLines = [...lines, ...taskBlock];

    return writeTextIfChanged(configFile, outLines.join("\n") + "\n");
}

export function syncPrismToOmp({ cfg, pluginRoot, log } = {}) {
    const out = { mcpUpdated: false, rulesUpdated: false, skillUpdated: false, extensionUpdated: false, agentsWritten: 0, configSynced: false };
    try {
        const agentDir = ompAgentDir();
        fs.mkdirSync(agentDir, { recursive: true });

        if (pluginRoot) {
            const serverPath = path.join(pluginRoot, "core", "mcp-app", "dist", "server.mjs");
            if (fs.existsSync(serverPath)) {
                const mcpFile = path.join(agentDir, "mcp.json");
                let doc = readJsonSafe(mcpFile, {});
                if (!doc || typeof doc !== "object" || Array.isArray(doc))
                    doc = {};

                const servers = doc.mcpServers && typeof doc.mcpServers === "object" && !Array.isArray(doc.mcpServers) ? doc.mcpServers : {};
                const cur = servers.prism;
                const wantArgs = [serverPath, "--vault-only"];
                const alreadySet =
                    cur &&
                    cur.command === "node" &&
                    Array.isArray(cur.args) &&
                    cur.args.length === 2 &&
                    cur.args[0] === wantArgs[0] &&
                    cur.args[1] === wantArgs[1];
                const hasLegacy = "ai-orchestrator_hub" in servers || "prism-vault" in servers;
                if (!alreadySet || hasLegacy) {
                    delete servers["ai-orchestrator_hub"];
                    delete servers["prism-vault"];
                    servers.prism = { command: "node", args: wantArgs };
                    doc.mcpServers = servers;
                    writeTextIfChanged(mcpFile, JSON.stringify(doc, null, 2) + "\n");
                    out.mcpUpdated = true;
                }
            }

            const skillSrc = path.join(pluginRoot, "core", "skills", "prism", "SKILL.md");
            if (fs.existsSync(skillSrc)) {
                const skillDst = path.join(agentDir, "skills", "prism", "SKILL.md");
                out.skillUpdated = writeTextIfChanged(skillDst, fs.readFileSync(skillSrc, "utf8"));
            }

            const extensionSrc = path.join(pluginRoot, "core", "omp-extension", "prism.mjs");
            if (fs.existsSync(extensionSrc)) {
                const extensionDst = path.join(agentDir, "extensions", "prism.js");
                const specifier = JSON.stringify(extensionSrc.replace(/\\/g, "/"));
                out.extensionUpdated = writeTextIfChanged(extensionDst, `export { default } from ${specifier};\n`);
            }

            const rulesSrc = path.join(pluginRoot, "core", "rules", "AGENTS.md");
            if (fs.existsSync(rulesSrc)) {
                const rulesDst = path.join(agentDir, "AGENTS.md");
                const nextRules = fs.readFileSync(rulesSrc, "utf8").trim();
                let prevRules = "";
                try {
                    prevRules = fs.readFileSync(rulesDst, "utf8");
                } catch {}

                const START = "<!-- prism:start -->";
                const END = "<!-- prism:end -->";
                let outRules = nextRules + "\n";
                if (prevRules.trim() && !prevRules.trimStart().startsWith("# Global Prism")) {
                    const block = `${START}\n${nextRules}\n${END}`;
                    if (prevRules.includes(START) && prevRules.includes(END))
                        outRules = prevRules.replace(new RegExp(`${START}[\\s\\S]*?${END}`), block);
                    else
                        outRules = `${prevRules.trimEnd()}\n\n${block}\n`;
                }

                out.rulesUpdated = writeTextIfChanged(rulesDst, outRules);
            }
        }

        if (!cfg || typeof cfg !== "object" || !cfg.categories)
            return out;

        const agentsDir = ompAgentsDir();
        fs.mkdirSync(agentsDir, { recursive: true });
        const metaPath = path.join(agentsDir, ".prism-managed.json");
        const prevMeta = readJsonSafe(metaPath, { files: [], configSig: "", eagerInited: false });
        const prevFiles = new Set(Array.isArray(prevMeta?.files) ? prevMeta.files : []);
        const nextFiles = [];
        const overrides = {};
        const defaults = cfg.ompDefaults || {};

        for (const [catId, agName] of Object.entries(BUILTIN_CATEGORY_TO_AGENT)) {
            const cat = cfg.categories[catId];
            if (!cat)
                continue;

            const sel = routeSelector(cat.primary, defaults);
            if (sel)
                overrides[agName] = sel;
        }

        for (const [catId, cat] of Object.entries(cfg.categories)) {
            if (!cat || BUILTIN_CATEGORY_TO_AGENT[catId] || EXTRA_CATEGORY_TO_AGENT[catId])
                continue;

            const spec = SPECIALIST_SPECS[catId];
            const agName = spec ? spec.agent : agentNameForCategory(catId);
            const models = [];
            const pSel = routeSelector(cat.primary, defaults);
            const fSel = routeSelector(cat.fallback, defaults);
            if (pSel)
                models.push(pSel);

            if (fSel && fSel !== pSel)
                models.push(fSel);

            if (pSel)
                overrides[agName] = pSel;

            const thinkingLevel = THINK_MAP[String(cat.effort || "balanced").toLowerCase()] || "medium";
            const desc = spec
                ? `${spec.summary}${pSel ? ` (${pSel})` : ""}`
                : `${cat.description || cat.label || catId}${pSel ? ` (${pSel})` : ""}`;
            const md = renderSpecialistAgentMd({
                name: agName,
                description: desc,
                models,
                thinkingLevel,
                readOnly: spec ? !!spec.readOnly : false,
                spawns: spec ? spec.spawns : [],
                systemHint: cat.systemHint || "",
                categoryId: catId,
            });
            const fn = `${agName}.md`;
            nextFiles.push(fn);
            if (writeTextIfChanged(path.join(agentsDir, fn), md))
                out.agentsWritten++;
        }

        for (const oldFn of prevFiles) {
            if (nextFiles.includes(oldFn))
                continue;

            try {
                fs.unlinkSync(path.join(agentsDir, oldFn));
            } catch {}
        }

        const agentMcp = {};
        for (const [key, mcp] of Object.entries(cfg.mcps || {})) {
            if (!mcp || mcp.enabled === false)
                continue;

            const id = mcp.id || key;
            const cats = Array.isArray(mcp.categories) ? mcp.categories : [];
            for (const cId of cats) {
                if (cId === "*")
                    continue;

                const ag = agentNameForCategory(cId);
                if (!agentMcp[ag])
                    agentMcp[ag] = ["prism"];

                if (!agentMcp[ag].includes(id))
                    agentMcp[ag].push(id);
            }
        }

        const configSig = JSON.stringify({ overrides, agentMcp, badge: true });
        let eagerInited = !!prevMeta?.eagerInited;
        const configFile = path.join(agentDir, "config.yml");
        if (configSig !== prevMeta?.configSig || !eagerInited) {
            out.configSynced = patchOmpConfigYaml(configFile, { overrides, agentMcp, initEager: !eagerInited });
            eagerInited = true;
        }

        const nextMeta = { files: nextFiles.sort(), configSig, eagerInited };
        writeTextIfChanged(metaPath, JSON.stringify(nextMeta, null, 2) + "\n");
    } catch (e) {
        if (log)
            log("OMP sync skipped:", e?.message || e);
    }

    return out;
}

function normPath(p) {
    let s = String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (process.platform === "win32" || process.platform === "darwin")
        s = s.toLowerCase();

    return s;
}

export function slugifyProject(name) {
    const slug = String(name ?? "")
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/-{2,}/g, "-")
        .replace(/^[-_]+|[-_]+$/g, "")
        .slice(0, 48)
        .replace(/[-_]+$/, "");
    return slug || "general";
}

function resolveProjectForCwd(cfg, cwdPath) {
    if (!cwdPath)
        return "general";

    const cwdN = normPath(path.resolve(cwdPath));
    const projects = cfg?.vault?.projects && typeof cfg.vault.projects === "object" ? cfg.vault.projects : {};
    let best = null;
    for (const [key, p] of Object.entries(projects)) {
        if (!p?.workspacePath)
            continue;

        const ws = normPath(p.workspacePath);
        if (ws && (cwdN === ws || cwdN.startsWith(ws + "/")) && (!best || ws.length > best.len))
            best = { len: ws.length, id: p.id || key };
    }

    if (best)
        return best.id;

    return slugifyProject(path.basename(path.resolve(cwdPath)));
}

function readHeadChunk(file, bytes = 2048) {
    try {
        const fd = fs.openSync(file, "r");
        try {
            const buf = Buffer.alloc(bytes);
            const n = fs.readSync(fd, buf, 0, bytes, 0);
            return buf.subarray(0, n).toString("utf8");
        } finally {
            fs.closeSync(fd);
        }
    } catch {
        return "";
    }
}

function getParentMeta(parentFile) {
    let st;
    try {
        st = fs.statSync(parentFile);
    } catch {
        return { title: "", tasks: {} };
    }

    const cached = parentTaskCache.get(parentFile);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size)
        return cached.data;

    let title = "";
    const tasks = {};
    try {
        const raw = fs.readFileSync(parentFile, "utf8");
        for (const line of raw.split("\n")) {
            const s = line.trim();
            if (!s)
                continue;

            let obj;
            try {
                obj = JSON.parse(s);
            } catch {
                continue;
            }

            if (obj.type === "title" && obj.title)
                title = String(obj.title).trim();
            else if (obj.type === "title_change" && obj.title)
                title = String(obj.title).trim();
            else if (obj.type === "message" && obj.message?.role === "assistant" && Array.isArray(obj.message.content)) {
                for (const b of obj.message.content) {
                    if (b?.type !== "toolCall" || b.name !== "task")
                        continue;

                    const args = b.arguments || {};
                    const topAgent = String(args.agent || "task");
                    const list = Array.isArray(args.tasks) ? args.tasks : [];
                    for (const item of list) {
                        const key = String(item?.id || item?.name || "").trim();
                        if (key)
                            tasks[key] = { agent: String(item?.agent || topAgent), description: String(item?.description || "") };
                    }
                }
            }
        }
    } catch {}

    const data = { title, tasks };
    parentTaskCache.set(parentFile, { mtimeMs: st.mtimeMs, size: st.size, data });
    return data;
}

function clipText(s, n) {
    const t = String(s || "").replace(/\s+/g, " ").trim();
    return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

function cleanPrompt(raw) {
    return String(raw || "")
        .replace(/^Complete assignment thoroughly:\s*/i, "")
        .trim();
}

function inferAgentFromPrompt(sysPrompt) {
    const s = String(sysPrompt || "");
    const m = s.match(/Prism routed specialist for category `([^`]+)`/);
    if (m)
        return agentNameForCategory(m[1]);

    if (s.includes("Investigate the codebase rapidly."))
        return "scout";

    if (s.includes("Find bugs author wants fixed before merge."))
        return "reviewer";

    if (s.includes("Review assigned repository scope only."))
        return "security-reviewer";

    return "task";
}

function parseSubagentFile(file, parentStem, cfg) {
    let st;
    try {
        st = fs.statSync(file);
    } catch {
        return null;
    }

    const cached = subagentCache.get(file);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        const rec = cached.rec;
        if (!rec)
            return null;

        if (rec.status === "running" && Date.now() - st.mtimeMs > LIVE_STALE_MS) {
            rec.status = "stopped";
            rec.endedAt = new Date(st.mtimeMs).toISOString();
            rec.durationMs = Math.max(0, st.mtimeMs - Date.parse(rec.startedAt || rec.endedAt));
            rec.currentAction = "Session ended";
        }

        return rec;
    }

    const head = readHeadChunk(file, 2048);
    if (!head.includes('"forkTrigger":"task"') && !head.includes('"forkTrigger": "task"')) {
        subagentCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, rec: null });
        return null;
    }

    let raw = "";
    try {
        raw = fs.readFileSync(file, "utf8");
    } catch {
        return null;
    }

    let sessionId = "";
    let cwd = "";
    let parentSession = "";
    let startedAt = "";
    let updatedAt = new Date(st.mtimeMs).toISOString();
    let provider = "";
    let model = "";
    let effort = "medium";
    let prompt = "";
    let inferredAgent = "";
    let exitInfo = null;
    let lastText = "";
    const steps = [];
    const tokens = { in: 0, cache: 0, out: 0 };
    let costUsd = 0;

    for (const line of raw.split("\n")) {
        const s = line.trim();
        if (!s)
            continue;

        let obj;
        try {
            obj = JSON.parse(s);
        } catch {
            continue;
        }

        if (obj.timestamp)
            updatedAt = obj.timestamp;

        if (obj.type === "session") {
            sessionId = String(obj.id || "");
            cwd = String(obj.cwd || "");
            parentSession = String(obj.parentSession || "");
            startedAt = String(obj.timestamp || updatedAt);
        } else if (obj.type === "model_change" && obj.model) {
            const mStr = String(obj.model);
            const slash = mStr.indexOf("/");
            if (slash > 0) {
                provider = mStr.slice(0, slash);
                model = mStr.slice(slash + 1);
            } else
                model = mStr;
        } else if (obj.type === "thinking_level_change" && obj.thinkingLevel)
            effort = String(obj.thinkingLevel);
        else if (obj.type === "session_init" && !inferredAgent)
            inferredAgent = inferAgentFromPrompt(Array.isArray(obj.systemPrompt) ? obj.systemPrompt.join("\n") : obj.systemPrompt);
        else if (obj.type === "custom" && obj.customType === "tool_execution_start") {
            const d = obj.data || {};
            const tName = String(d.toolName || "tool");
            const intent = String(d.intent || "").trim();
            const argStr = d.args ? clipText(JSON.stringify(d.args), 130) : "";
            const summary = intent || (argStr ? `${tName}: ${argStr}` : `Tool: ${tName}`);
            steps.push({ ts: d.startedAt || obj.timestamp || updatedAt, kind: "tool", tool: tName, summary: clipText(summary, 180) });
            if (steps.length > 60)
                steps.shift();
        } else if (obj.type === "custom" && obj.customType === "session_exit")
            exitInfo = obj.data || { kind: "normal", recordedAt: obj.timestamp || updatedAt };
        else if (obj.type === "message" && obj.message) {
            const m = obj.message;
            if (m.role === "user" && !prompt) {
                const c = m.content;
                const txt = typeof c === "string"
                    ? c
                    : Array.isArray(c)
                        ? c.filter((x) => x?.type === "text" && x.text).map((x) => x.text).join("\n")
                        : "";
                prompt = cleanPrompt(txt);
            } else if (m.role === "assistant") {
                if (m.provider)
                    provider = String(m.provider);

                if (m.model)
                    model = String(m.model);

                if (Array.isArray(m.content)) {
                    const txt = m.content.filter((x) => x?.type === "text" && x.text).map((x) => x.text).join("\n").trim();
                    if (txt)
                        lastText = txt;
                }

                if (m.usage) {
                    tokens.in += Number(m.usage.input) || 0;
                    tokens.cache += (Number(m.usage.cacheRead) || 0) + (Number(m.usage.cacheWrite) || 0);
                    tokens.out += Number(m.usage.output) || 0;
                    if (m.usage.cost?.total)
                        costUsd += Number(m.usage.cost.total) || 0;
                }
            }
        }
    }

    const taskId = path.basename(file, ".jsonl");
    const parentMeta = parentSession ? getParentMeta(parentSession) : { title: "", tasks: {} };
    const taskMeta = parentMeta.tasks[taskId] || null;
    const agent = taskMeta?.agent || inferredAgent || "task";
    const category = categoryForAgent(agent);
    const project = resolveProjectForCwd(cfg, cwd);
    const id = sessionId ? `omp-${sessionId}` : `omp-${slugifyProject(parentStem).slice(0, 18)}-${slugifyProject(taskId).slice(0, 24)}`;

    let status = "running";
    let endedAt = null;
    let errorReason = null;
    if (exitInfo) {
        const kind = String(exitInfo.kind || "normal").toLowerCase();
        const reason = String(exitInfo.reason || "").toLowerCase();
        if (kind === "normal")
            status = "ok";
        else if (kind.includes("cancel") || kind.includes("abort") || reason.includes("kill") || reason.includes("stop") || reason.includes("cancel")) {
            status = "stopped";
            errorReason = exitInfo.reason || "Stopped";
        } else {
            status = "error";
            errorReason = exitInfo.reason || exitInfo.kind || "Failed";
        }

        endedAt = String(exitInfo.recordedAt || updatedAt);
    } else if (Date.now() - st.mtimeMs > LIVE_STALE_MS) {
        status = "stopped";
        endedAt = new Date(st.mtimeMs).toISOString();
    }

    let outputTail = lastText;
    const mdFile = file.replace(/\.jsonl$/i, ".md");
    try {
        if (fs.existsSync(mdFile)) {
            const md = fs.readFileSync(mdFile, "utf8").trim();
            if (md)
                outputTail = md;
        }
    } catch {}

    const tStart = Date.parse(startedAt) || st.birthtimeMs || st.mtimeMs;
    const tEnd = endedAt ? Date.parse(endedAt) || st.mtimeMs : Date.now();
    const lastStep = steps[steps.length - 1];
    const parentIdMatch = parentStem.match(/_([0-9a-f-]{8,})$/i);
    const parentId = parentIdMatch ? parentIdMatch[1] : slugifyProject(parentStem).slice(0, 24);
    const previewBase = taskMeta?.description || prompt || taskId;

    const rec = {
        id,
        swarmId: null,
        _parentId: parentId,
        _parentTitle: parentMeta.title || "",
        taskId,
        agent,
        pid: null,
        childPid: null,
        status,
        project,
        cwd: cwd || null,
        category,
        provider: provider || "omp",
        profile: "omp",
        model: model || "default",
        effort,
        via: "omp-task",
        mcps: [],
        vaultNote: null,
        promptPreview: clipText(previewBase, 240),
        prompt: prompt.slice(0, 8000),
        startedAt: startedAt || new Date(tStart).toISOString(),
        updatedAt,
        endedAt,
        durationMs: Math.max(0, Math.round(tEnd - tStart)),
        sessionId: sessionId || null,
        tokens,
        costUsd,
        fallbackUsed: false,
        errorReason,
        currentAction: status === "running" ? (lastStep?.summary || `Running ${agent}…`) : status === "ok" ? "Completed" : errorReason || "Stopped",
        steps,
        outputTail: String(outputTail || "").slice(-8000),
    };

    subagentCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, rec });
    return rec;
}

function dirMatchesProject(wsDir, project, cfg) {
    if (!project)
        return true;

    let st;
    try {
        st = fs.statSync(wsDir);
    } catch {
        return false;
    }

    const cached = dirCwdCache.get(wsDir);
    if (cached && cached.mtimeMs === st.mtimeMs)
        return cached.project === project;

    let detectedCwd = "";
    try {
        const names = fs.readdirSync(wsDir);
        for (const n of names) {
            if (!n.endsWith(".jsonl"))
                continue;

            const head = readHeadChunk(path.join(wsDir, n), 1024);
            const m = head.match(/"cwd"\s*:\s*"([^"]+)"/);
            if (m) {
                try {
                    detectedCwd = JSON.parse(`"${m[1]}"`);
                } catch {
                    detectedCwd = m[1];
                }

                break;
            }
        }
    } catch {}

    const resolvedProj = detectedCwd ? resolveProjectForCwd(cfg, detectedCwd) : "";
    dirCwdCache.set(wsDir, { mtimeMs: st.mtimeMs, project: resolvedProj });
    return !resolvedProj || resolvedProj === project;
}

export function scanOmpSubagents({ project, cfg, maxAgeDays = 14 } = {}) {
    const root = ompSessionsDir();
    if (!fs.existsSync(root))
        return { runs: [], swarms: [] };

    const cutoff = Date.now() - maxAgeDays * 86400 * 1000;
    const rawRuns = [];
    let wsEntries = [];
    try {
        wsEntries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
        return { runs: [], swarms: [] };
    }

    for (const wsEnt of wsEntries) {
        if (!wsEnt.isDirectory())
            continue;

        const wsDir = path.join(root, wsEnt.name);
        if (project && !dirMatchesProject(wsDir, project, cfg))
            continue;

        let subEntries = [];
        try {
            subEntries = fs.readdirSync(wsDir, { withFileTypes: true });
        } catch {
            continue;
        }

        for (const subEnt of subEntries) {
            if (!subEnt.isDirectory())
                continue;

            const subDir = path.join(wsDir, subEnt.name);
            let subStat;
            try {
                subStat = fs.statSync(subDir);
            } catch {
                continue;
            }

            if (subStat.mtimeMs < cutoff)
                continue;

            let files = [];
            try {
                files = fs.readdirSync(subDir);
            } catch {
                continue;
            }

            for (const fn of files) {
                if (!fn.endsWith(".jsonl") || fn === "changes.jsonl")
                    continue;

                const rec = parseSubagentFile(path.join(subDir, fn), subEnt.name, cfg);
                if (!rec)
                    continue;

                if (project && rec.project !== project)
                    continue;

                rawRuns.push(rec);
            }
        }
    }

    const byParent = new Map();
    for (const r of rawRuns) {
        const list = byParent.get(r._parentId) || [];
        list.push(r);
        byParent.set(r._parentId, list);
    }

    const swarms = [];
    const runs = [];
    for (const [parentId, group] of byParent.entries()) {
        const isSwarm = group.length >= 2;
        const swId = isSwarm ? `omp-swarm-${parentId.slice(0, 24).replace(/-+$/, "")}` : null;
        for (const r of group) {
            const { _parentId, _parentTitle, ...clean } = r;
            clean.swarmId = swId;
            runs.push(clean);
        }

        if (isSwarm) {
            const starts = group.map((x) => Date.parse(x.startedAt) || 0).filter(Boolean);
            const ends = group.map((x) => Date.parse(x.endedAt || x.updatedAt) || 0).filter(Boolean);
            const anyRunning = group.some((x) => x.status === "running");
            const okCount = group.filter((x) => x.status === "ok").length;
            const status = anyRunning ? "running" : okCount === group.length ? "ok" : okCount > 0 ? "partial" : "error";
            const t0 = starts.length ? Math.min(...starts) : Date.now();
            const t1 = anyRunning ? Date.now() : ends.length ? Math.max(...ends) : t0;
            swarms.push({
                id: swId,
                title: group[0]._parentTitle || `OMP Swarm (${group.length} agents)`,
                project: group[0].project,
                cwd: group[0].cwd,
                pid: null,
                concurrency: group.length,
                totalTasks: group.length,
                taskIds: group.map((x) => x.taskId),
                runIds: group.map((x) => x.id),
                status,
                startedAt: new Date(t0).toISOString(),
                updatedAt: new Date(t1).toISOString(),
                endedAt: anyRunning ? null : new Date(t1).toISOString(),
                durationMs: Math.max(0, Math.round(t1 - t0)),
            });
        }
    }

    return { runs, swarms };
}

export function getOmpSubagentDetail(id, { project, cfg } = {}) {
    const { runs } = scanOmpSubagents({ project, cfg });
    const hit = runs.find((r) => r.id === id);
    if (!hit)
        throw new Error(`Run not found: ${id}`);

    if (project && hit.project && hit.project !== project)
        throw new Error(`Run "${id}" belongs to another project`);

    return hit;
}

export function ompSubagentUsageRows({ cfg, seenSessionIds } = {}) {
    const seen = seenSessionIds instanceof Set ? seenSessionIds : new Set();
    const { runs } = scanOmpSubagents({ cfg, maxAgeDays: 30 });
    const rows = [];
    for (const r of runs) {
        if (r.status === "running")
            continue;

        if (r.sessionId && seen.has(r.sessionId))
            continue;

        rows.push({
            ts: r.endedAt || r.updatedAt || r.startedAt,
            category: r.category || "coding",
            provider: r.provider || "omp",
            profile: "omp",
            model: r.model || "default",
            executionMode: "omp-task",
            status: r.status === "ok" ? "ok" : "error",
            durationMs: r.durationMs || 0,
            inputTokens: r.tokens?.in || 0,
            cacheReadTokens: r.tokens?.cache || 0,
            outputTokens: r.tokens?.out || 0,
            sessionId: r.sessionId || null,
            vaultNote: null,
            fallbackUsed: false,
            costUsd: r.costUsd || 0,
            errorReason: r.errorReason || null,
            limitHit: false,
            mcps: [],
            promptPreview: r.promptPreview || r.taskId || "",
        });
    }

    return rows;
}
