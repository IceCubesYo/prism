import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";
import { THINK_MAP, HEARTBEAT_MS, activeLimits, clearLimited, createWorktree, findProgram, finishWorktree, indexSessions, isLimitError, killTree, markLimited, notesForRoute, ompAgentDir, ompServerName, orderCandidates, parseLimitReset, patchFile, plainError, programCommand, projectVaultDir, promptFile, pruneRuns, readJson, readJsonState, readOmpServerNames, recordFile, renderNotes, resolveProject, savePrompt, sessionsDir, shortError, slugifyProject, stateDir, STORED_PROMPT_CHARS, systemPromptFile, updateSharedFile, withLock, writeFileAtomic, writeJsonAtomic } from "../../../mcp-app/dist/shared.mjs";

export const VERSION = "0.3.0";

const OMP_PROVIDER_RE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/i;
const MODEL_RE = /^[a-z0-9][\w .:/@+~,()[\]-]{0,199}$/i;
const DEFAULT_MODEL_LABEL = "OMP's default";
const PERMISSION_MODES = ["bypassPermissions", "acceptEdits", "default"];
const APPROVAL_MAP = { bypassPermissions: "yolo", acceptEdits: "write", default: "always-ask" };

const category = (label, group, description, primary, fallback, effort, systemHint = "") => ({
    label,
    group,
    description,
    primary,
    fallback,
    effort,
    systemHint,
    builtin: true,
});

export const DEFAULT_SETTINGS = {
    defaultConcurrency: 4,
    defaultTimeoutSeconds: 600,
    defaultPermissionMode: "bypassPermissions",
    defaultEffort: "balanced",
    autoFallback: false,
    logUsage: true,
    strictMcpScoping: true,
};

export const DEFAULT_CONFIG = {
    version: 5.2,
    settings: { ...DEFAULT_SETTINGS },
    vault: { rootPath: "", activeProject: "general", projects: {} },
    mcps: {},
    notes: [],
    ompDefaults: {},
    categories: {
        coding: category("Coding & Implementation", "engineering", "Implementation, refactoring, scripts, features", null, null, "balanced", "Implement the change with minimal, idiomatic edits. Run relevant tests/builds before finishing."),
        debugging: category("Debugging & Root Cause", "engineering", "Root-cause analysis of bugs, crashes, leaks, regressions", null, null, "deep", "Find the true root cause with evidence before fixing; state hypothesis, proof and the minimal fix."),
        architecture: category("Architecture & System Design", "engineering", "System design, module boundaries, trade-off analysis", null, null, "deep", "Compare options with explicit trade-offs; recommend one and note risks and migration steps."),
        frontend: category("Frontend & UI/UX", "engineering", "UI components, CSS, accessibility, UX flows", null, null, "balanced", "Prioritise accessible, responsive, consistent UI; follow the project's existing component conventions."),
        testing: category("Testing & QA", "engineering", "Unit/integration tests, coverage, QA verification", null, null, "balanced", "Write deterministic, focused tests; cover edge cases and report exact commands and pass/fail results."),
        devops: category("DevOps, Shell & Infra", "engineering", "CI/CD, Docker, shell, deployment, infrastructure", null, null, "balanced", "Prefer reproducible, idempotent, least-privilege changes; never expose secrets."),
        review: category("Code Review & Audit", "analysis", "Code review, audits, correctness and quality checks", null, null, "deep", "Review for correctness, edge cases and regressions; list findings by severity with file:line. Do not edit unless asked."),
        security: category("Security & Reverse Engineering", "analysis", "Vulnerabilities, threat modelling, reverse engineering", null, null, "deep", "Defensive/authorised analysis only; report concrete findings with evidence, impact and remediation."),
        data: category("Data, SQL & Math", "analysis", "SQL, data analysis, statistics, mathematics", null, null, "deep", "Show reasoning and verify numerically; state assumptions and validate results with a quick check."),
        performance: category("Performance & Optimization", "analysis", "Profiling, latency, memory and throughput optimization", null, null, "deep", "Measure before and after; target the dominant bottleneck and report quantified gains."),
        reading: category("Reading & Codebase Mapping", "research", "Long docs, codebase mapping, multi-file reading", null, null, "fast", "Read broadly and return a compact structured map (files, responsibilities, key symbols); no edits."),
        research: category("Deep Research & Synthesis", "research", "Multi-source research, comparisons, synthesis", null, null, "balanced", "Synthesize multiple sources, cite them, separate facts from inference and end with a clear conclusion."),
        summarization: category("Quick Summaries & Triage", "research", "TL;DR, summaries, triage, extraction", null, null, "fast", "Be concise: bullet the key points and action items only."),
        art: category("Art & Image Generation", "creative", "Image generation, concept art, visual assets", null, null, "balanced", ""),
        design: category("Visual Design & Diagrams", "creative", "Visual design, diagrams, SVG, mockups, branding", null, null, "balanced", "Deliver clean, consistent visuals (SVG/Mermaid/spec) with rationale for layout, colour and typography."),
        writing: category("Writing, Docs & READMEs", "creative", "Documentation, READMEs, prose, explanations", null, null, "balanced", "Write clear, structured, audience-appropriate prose; match the project's existing tone and format."),
        brainstorming: category("Brainstorming & Ideation", "creative", "Ideas, naming, options, creative exploration", null, null, "balanced", "Generate diverse options, then rank the best few with one-line rationale."),
        automation: category("Agents, Workflows & Scripts", "automation", "Agents, workflows, automation scripts, tooling", null, null, "balanced", "Build robust, re-runnable automation with clear inputs/outputs and error handling."),
        translation: category("Translation & Formatting", "automation", "Translation, localisation, reformatting, conversion", null, null, "fast", "Preserve meaning, tone and structure exactly; output only the converted text."),
        reversing: category("Reverse Engineering", "analysis", "Tern Disassembler (IDA Pro / Ghidra / Binary Ninja / Static), decompilation, xrefs, structs & binary analysis", null, null, "deep", "Use Tern Disassembler and OMP's built-in binary-analysis tools (read analysis selectors + eval dsm namespace backed by IDA Pro / Ghidra / Binary Ninja / Static) to verify addresses, pseudocode, xrefs, and struct layouts directly. Record verified offsets and findings in the Vault."),
        "3d": category("3D Modeling & Blender", "creative", "Blender scenes, meshes, materials, shaders, spatial assets", null, null, "balanced", "Use attached 3D/Blender MCP tools to inspect scene hierarchy before mutating geometry or materials."),
        general: category("General / Everything", "automation", "Default fallback for any other task", null, null, "fast", ""),
    },
};

const configPath = () => path.join(stateDir(), "config.json");
const usagePath = () => path.join(stateDir(), "usage.jsonl");
const NOTE_BUDGET = { total: 24000, each: 8000 };

function readConfigFile() {
    const current = readJsonState(configPath());
    if (current.state !== "unreadable")
        return current.value;

    const backup = readJson(`${configPath()}.bak`);
    process.stderr.write(`[warn] config.json is unreadable (${current.error}); ${backup ? "using the last good copy" : "there is no good copy, so no routes are available"}.\n`);
    return backup;
}

const clone = (o) => JSON.parse(JSON.stringify(o));

export function loadConfig() {
    const cfg = readConfigFile();
    const base = clone(DEFAULT_CONFIG);
    if (!cfg || typeof cfg !== "object")
        return base;

    const out = { ...base, ...cfg };
    out.vault = { ...base.vault, ...(cfg.vault && typeof cfg.vault === "object" ? cfg.vault : {}) };
    out.settings = { ...DEFAULT_SETTINGS, ...(cfg.settings && typeof cfg.settings === "object" ? cfg.settings : {}) };
    out.categories = cfg.categories && Object.keys(cfg.categories).length ? cfg.categories : base.categories;
    out.mcps = cfg.mcps && typeof cfg.mcps === "object" && !Array.isArray(cfg.mcps) ? cfg.mcps : {};
    out.notes = Array.isArray(cfg.notes) ? cfg.notes : [];
    out.ompDefaults = cfg.ompDefaults && typeof cfg.ompDefaults === "object" ? cfg.ompDefaults : {};
    for (const [id, c] of Object.entries(out.categories)) {
        const def = base.categories[id];
        if (!c.group)
            c.group = def?.group || "custom";

        if (c.systemHint === undefined && def)
            c.systemHint = def.systemHint;
    }

    if (!out.categories.general)
        out.categories.general = base.categories.general;

    return out;
}

export function resolveWorkerProject(cfg, cwd, wanted) {
    if (wanted) {
        const key = String(wanted).trim().toLowerCase();
        const projects = Object.entries(cfg.vault.projects || {});
        const id = projects.find(([projectId, project]) => projectId.toLowerCase() === key || String(project?.name || "").toLowerCase() === key)?.[0] || slugifyProject(wanted);
        return { id, path: projectVaultDir(cfg, id) };
    }

    if (process.env.AI_ORCHESTRATOR_VAULT) {
        const vault = path.resolve(process.env.AI_ORCHESTRATOR_VAULT);
        return { id: process.env.AI_ORCHESTRATOR_PROJECT || path.basename(vault), path: vault };
    }

    return resolveProject(cfg, cwd);
}

function userProgramDirs() {
    const home = os.homedir();
    const dirs = [path.join(home, ".local", "bin"), path.join(home, ".npm-global", "bin"), path.join(home, ".bun", "bin")];
    if (process.platform === "win32")
        return [...dirs, path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "npm")];

    return [...dirs, "/usr/local/bin", "/opt/homebrew/bin"];
}

function bundledOmpPaths() {
    const home = os.homedir();
    if (process.platform === "win32")
        return [path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Tern", "omp", "bin", "omp.exe"), path.join(home, ".omp", "bin", "omp.exe")];

    if (process.platform === "darwin")
        return [path.join(home, "Library", "Application Support", "Tern", "omp", "bin", "omp"), path.join(home, ".local", "bin", "omp")];

    return [path.join(home, ".local", "share", "tern", "omp", "bin", "omp"), path.join(home, ".local", "bin", "omp")];
}

export function findOmpExe() {
    const chosen = process.env.OMP_BIN ? [process.env.OMP_BIN] : [];
    return [...chosen, ...bundledOmpPaths()].map((file) => findProgram(file)).find(Boolean) || findProgram("omp", userProgramDirs());
}

export function spawnCapture(exe, args, { cwd, env, input, timeoutMs = 600000, onSpawn, onLine } = {}) {
    return new Promise((resolve) => {
        const options = { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] };
        let child;
        try {
            child = spawn(exe, args, options);
        } catch (e) {
            return resolve({ code: null, stdout: "", stderr: String(e?.message || e), timedOut: false, spawnError: e });
        }

        if (onSpawn && child.pid) {
            try {
                onSpawn(child.pid);
            } catch {}
        }

        const out = [];
        const err = [];
        const splitter = (stream) => {
            if (!onLine)
                return null;

            const dec = new StringDecoder("utf8");
            let buf = "";
            const emit = (l) => {
                l = l.replace(/\r$/, "");
                if (!l.trim())
                    return;

                try {
                    onLine(stream, l);
                } catch {}
            };
            return {
                push(d) {
                    buf += dec.write(d);
                    let i;
                    while ((i = buf.indexOf("\n")) >= 0) {
                        const l = buf.slice(0, i);
                        buf = buf.slice(i + 1);
                        emit(l);
                    }
                },
                end() {
                    buf += dec.end();
                    if (buf)
                        emit(buf);

                    buf = "";
                },
            };
        };
        const outLines = splitter("stdout");
        const errLines = splitter("stderr");
        let timedOut = false;
        let settled = false;
        const finish = (code, spawnError) => {
            if (settled)
                return;

            settled = true;
            clearTimeout(timer);
            child.stdout.destroy();
            child.stderr.destroy();
            child.unref();
            outLines?.end();
            errLines?.end();
            resolve({
                code,
                stdout: Buffer.concat(out).toString("utf8"),
                stderr: Buffer.concat(err).toString("utf8"),
                timedOut,
                spawnError,
            });
        };
        const timer = setTimeout(() => {
            timedOut = true;
            void killTree(child.pid).then(() => setTimeout(() => finish(124), 500));
        }, timeoutMs);
        child.stdout.on("data", (d) => {
            out.push(d);
            outLines?.push(d);
        });
        child.stderr.on("data", (d) => {
            err.push(d);
            errLines?.push(d);
        });
        child.on("error", (e) => finish(null, e));
        child.on("close", (code) => finish(code));
        child.stdin.on("error", () => {});
        if (input != null)
            child.stdin.end(Buffer.from(String(input), "utf8"));
        else
            child.stdin.end();
    });
}

const clipText = (s, n) => {
    s = String(s ?? "");
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
};

export class RunTracker {
    constructor(init = {}) {
        init = Object.fromEntries(Object.entries(init).filter(([, v]) => v !== undefined));
        const now = new Date().toISOString();
        this.d = {
            id: init.id || "run-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
            swarmId: null,
            taskId: null,
            pid: process.pid,
            childPid: null,
            status: "running",
            project: null,
            cwd: null,
            category: null,
            provider: null,
            profile: "omp",
            model: null,
            effort: null,
            via: "omp",
            mcps: [],
            vaultNote: null,
            promptPreview: "",
            prompt: "",
            startedAt: now,
            updatedAt: now,
            endedAt: null,
            durationMs: 0,
            sessionId: null,
            tokens: { in: 0, cache: 0, out: 0 },
            costUsd: 0,
            fallbackUsed: false,
            fallbackFrom: [],
            sessionIds: [],
            errorReason: null,
            currentAction: null,
            steps: [],
            outputTail: "",
            ...init,
        };
        this.file = recordFile(this.d.id);
        this.stopping = false;
        this.started = false;
        this.last = 0;
        this.timer = null;
        this.t0 = Date.now();
    }

    get id() {
        return this.d.id;
    }

    set(patch) {
        patch = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
        if (patch.tokens)
            patch.tokens = { ...this.d.tokens, ...patch.tokens };

        Object.assign(this.d, patch);
    }

    write(force = false) {
        if (!this.started)
            return;

        const now = Date.now();
        if (!force && now - this.last < 250) {
            if (!this.timer) {
                this.timer = setTimeout(() => {
                    this.timer = null;
                    this.write(true);
                }, 250 - (now - this.last));
                this.timer.unref?.();
            }

            return;
        }

        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }

        this.last = now;
        this.d.updatedAt = new Date(now).toISOString();
        if (!this.d.endedAt)
            this.d.durationMs = now - this.t0;

        try {
            writeJsonAtomic(this.file, this.d);
        } catch {}
    }

    step(kind, summary, tool) {
        summary = clipText(String(summary ?? "").replace(/\s+/g, " ").trim(), 600);
        if (!summary)
            return;

        const prev = this.d.steps[this.d.steps.length - 1];
        if (!(prev && prev.kind === kind && prev.summary === summary)) {
            this.d.steps.push({ ts: new Date().toISOString(), kind, tool: tool || "", summary });
            if (this.d.steps.length > 60)
                this.d.steps.splice(0, this.d.steps.length - 60);
        }

        this.d.currentAction = summary;
        this.write(false);
    }

    appendOutput(text) {
        this.d.outputTail = (this.d.outputTail + text + "\n").slice(-4000);
    }

    start() {
        if (this.started)
            return;

        this.started = true;
        this.t0 = Date.now();
        this.d.startedAt = new Date(this.t0).toISOString();
        this._sig = (sig) => {
            if (!this.stopping)
                void this.stop(sig);
        };
        this._exit = () => {
            if (this.d.status === "running")
                this._end("error", "Worker exited unexpectedly");
        };
        process.on("SIGINT", this._sig);
        process.on("SIGTERM", this._sig);
        process.on("exit", this._exit);
        this.write(true);
        this.heartbeat = setInterval(() => this.write(true), HEARTBEAT_MS);
        this.heartbeat.unref();
    }

    async stop(signal) {
        this.stopping = true;
        await killTree(this.d.childPid);
        this._end("stopped");
        await finishWorktree(this.id);
        process.exit(signal === "SIGINT" ? 130 : 143);
    }

    addSession(sessionId) {
        this.set({ sessionId });
        if (!this.d.sessionIds.includes(sessionId))
            this.d.sessionIds.push(sessionId);

        this.write(true);
    }

    _end(status, reason) {
        clearInterval(this.heartbeat);
        this.d.status = status;
        this.d.endedAt = new Date().toISOString();
        this.d.durationMs = Date.now() - this.t0;
        if (reason)
            this.d.errorReason = this.d.errorReason || reason;

        this.d.currentAction = status === "ok" ? "Completed" : status === "stopped" ? "Stopped" : this.d.errorReason || "Failed";
        this.write(true);
    }

    finish(status, patch = {}) {
        if (!this.started || this.stopping)
            return;

        if (patch.outputText != null)
            this.d.outputTail = String(patch.outputText).slice(-4000);

        const { outputText, ...rest } = patch;
        this.set(rest);
        this._end(status, patch.errorReason);
        process.off("SIGINT", this._sig);
        process.off("SIGTERM", this._sig);
        process.off("exit", this._exit);
    }
}

function checkModels(resolved) {
    const invalid = resolved.candidates?.find((candidate) => candidate.model && !MODEL_RE.test(candidate.model));
    return invalid ? { error: `The model name "${invalid.model}" is not valid. Choose another in Prism -> Routing.` } : resolved;
}

export function resolveCandidates(cfg, categoryId, overrides = {}) {
    return checkModels(findCandidates(cfg, categoryId, overrides));
}

function findCandidates(cfg, categoryId, ov) {
    const ompBin = findOmpExe();
    if (!ompBin)
        return { error: "OMP binary is not installed. Install OMP inside Tern Settings -> Agents." };

    const cat = cfg.categories[categoryId] || cfg.categories.general;
    const effort = ov.effort || cat.effort || cfg.settings?.defaultEffort || "balanced";
    const mapProv = (p) => (p === "claude" ? "anthropic" : p);
    if (!Object.hasOwn(THINK_MAP, String(effort).toLowerCase()))
        return { error: `The effort "${effort}" is not known. Use one of: ${Object.keys(THINK_MAP).join(", ")}.` };

    const make = (provider, model, role) => {
        const mp = mapProv(provider);
        const m = model || cfg.ompDefaults?.[mp] || "";
        return { provider: mp, profile: "omp", authType: "omp", model: m, selector: m.includes("/") || !mp ? m : m ? `${mp}/${m}` : mp, limitKey: m.includes("/") ? m : `${mp}/${m}`, effort, role, ready: true, reason: "omp native" };
    };
    const out = [];
    const dup = (c) => out.some((o) => o.provider === c.provider && o.model === c.model);

    if (ov.provider) {
        if (!OMP_PROVIDER_RE.test(ov.provider))
            return { error: `Unknown provider '${ov.provider}'.` };

        const r = cat.primary?.provider === ov.provider ? cat.primary : cat.fallback?.provider === ov.provider ? cat.fallback : null;
        return { category: categoryId, candidates: [make(ov.provider, ov.model || r?.model, "explicit")] };
    }

    for (const [role, r] of [["primary", cat.primary], ["fallback", cat.fallback]]) {
        if (!r?.provider)
            continue;

        if (!OMP_PROVIDER_RE.test(r.provider))
            return { error: `The provider name "${r.provider}" is not valid. Choose another in Prism -> Routing.` };

        const c = make(r.provider, ov.model || r.model, role);
        if (!dup(c))
            out.push(c);
    }

    if (!out.length)
        out.push(make("", ov.model, "default"));

    return { category: categoryId, candidates: out };
}

const escRe = (k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function keywordHit(text, kw) {
    const k = String(kw || "").trim();
    if (!k)
        return false;

    const tail = /[A-Za-z0-9]$/.test(k) ? "(?![A-Za-z0-9])" : "";
    return new RegExp(`(?<![A-Za-z0-9])${escRe(k)}${tail}`, "i").test(text);
}

export function resolveMcpsForTask(cfg, categoryId, promptText, explicitMcpIds = [], opts = {}) {
    const text = String(promptText || "");
    const explicit = new Set(explicitMcpIds || []);
    const matched = [];
    for (const [key, mcp] of Object.entries(cfg.mcps || {})) {
        if (!mcp || mcp.enabled === false)
            continue;

        const id = mcp.id || key;
        const cats = Array.isArray(mcp.categories) ? mcp.categories : [];
        let reason = null;
        let promptTriggered = false;
        const kwHit = (mcp.triggerKeywords || []).some((k) => keywordHit(text, k));
        if (explicit.has(id)) {
            reason = "explicit";
            promptTriggered = true;
        } else if (kwHit) {
            reason = "keyword";
            promptTriggered = true;
        } else if (cats.includes(categoryId))
            reason = "category";
        else if (cats.includes("*"))
            reason = "category:*";

        if (reason)
            matched.push({ mcp: { ...mcp, id }, reason, promptTriggered });
    }

    let override = null;
    if (!opts.forcedProvider) {
        for (const m of matched) {
            const pp = m.mcp.preferredProvider;
            if (!pp || !OMP_PROVIDER_RE.test(pp) || !m.promptTriggered)
                continue;

            override = { provider: pp, model: m.mcp.preferredModel || "", by: m.mcp.id };
            break;
        }
    }

    const names = matched.length ? readOmpServerNames() : [];
    const attachedMcps = matched.map(({ mcp, reason }) => ({
        id: mcp.id,
        ompName: ompServerName(names, mcp) || mcp.ompName || mcp.id,
        name: mcp.name || mcp.id,
        transport: mcp.transport || "http",
        reason,
        preferredProvider: mcp.preferredProvider || "",
        usageHint: mcp.usageHint || "",
        mcp,
    }));
    return { matched, attachedMcps, override };
}

const KEYWORDS = {
    debugging: [[3, /\b(debug|root cause|stack ?trace|crash(es|ed|ing)?|segfault|memory leak|leak(s|ing)?|regression|exception|null pointer|deadlock|race condition|hang(s|ing)?|doesn'?t work|not working|broken|bug)\b/i], [1, /\b(fix|error|fails?|failing|why does)\b/i]],
    coding: [[3, /\b(implement|refactor|add (a )?(feature|function|endpoint|method|class)|write (a )?(function|class|module|script|code)|code|rewrite|port to|migrate)\b/i], [1, /\b(feature|function|method|api|endpoint|build|create|fix)\b/i]],
    architecture: [[3, /\b(architect(ure)?|system design|design (a |the )?(system|service|schema|api)|trade-?offs?|module boundar|microservice|monolith|scalab\w+|data model)\b/i]],
    frontend: [[3, /\b(frontend|front-end|ui|ux|css|html|react|vue|svelte|tailwind|component|responsive|layout|accessibility|a11y|dom|button|modal|webpage)\b/i]],
    testing: [[3, /\b(unit tests?|integration tests?|e2e|test (suite|coverage|cases?)|write tests?|add tests?|jest|pytest|vitest|mocha|qa|flaky|coverage|test plan)\b/i], [1, /\btests?\b/i]],
    devops: [[3, /\b(docker(file)?|kubernetes|k8s|ci\/?cd|github actions|pipeline|terraform|ansible|nginx|deploy(ment)?|bash|powershell|shell script|systemd|helm|infra(structure)?|devops|cron)\b/i]],
    review: [[3, /\b(code review|review (the|this|my|these)|audit|pull request|pr review|code quality|critique|lint(ing)?|check for (bugs|issues))\b/i], [1, /\breview\b/i]],
    security: [[3, /\b(security|vulnerab\w+|exploit|cve-?\d*|malware|pentest|threat model|injection|xss|csrf|obfuscat\w+|authz|crypto(graphy)?)\b/i]],
    reversing: [[4, /\b(ida pro|ida|idb|i64|decompil\w+|disassembl\w+|disasm|xrefs?|ghidra|binary ninja|bndb|x64dbg|x32dbg|windbg|vtables?|sub_[0-9a-f]+|reverse[- ]engineer\w*|reversing|binary analysis|pe header|rtti)\b/i], [3, /\b(offsets?|struct layout|breakpoints?|unpack(er|ing)?|crackme)\b/i]],
    "3d": [[4, /\b(blender|3d|mesh(es)?|shaders?|fbx|glb|gltf|uv ?map(ping)?|rigging|bpy|sculpt\w*|geometry nodes|polygon count|3d model\w*)\b/i]],
    data: [[3, /\b(sql|query|database|dataset|csv|dataframe|pandas|statistic\w*|regression analysis|probability|calculus|algebra|equation|matrix|math(s|ematics)?|etl|aggregate|schema migration)\b/i]],
    performance: [[3, /\b(performance|optimi[sz]e|optimi[sz]ation|latency|throughput|slow(er)?|speed up|profil(e|ing)|benchmark|bottleneck|cpu usage|memory usage|fps|cache miss)\b/i]],
    reading: [[3, /\b(read (through|all|the)|map (the )?(codebase|repo|architecture)|codebase (map|overview)|explore|walk ?through|find where|where is|locate|trace (the )?(flow|call)|understand (the )?(code|repo)|file map|inventory)\b/i]],
    research: [[3, /\b(research|investigate|compare|comparison|survey|state of the art|literature|pros and cons|best practices?|look up|find out|synthesi[sz]e|evaluate options)\b/i]],
    summarization: [[3, /\b(summari[sz]e|summary|tl;?dr|recap|digest|triage|key points|condense|brief overview)\b/i]],
    art: [[3, /\b(generate (an? )?(image|picture|illustration|logo|icon|artwork)|image generation|draw|illustrat\w+|concept art|artwork|render (an? )?image|painting|photo ?realistic|midjourney|dall-?e|stable diffusion|wallpaper)\b/i]],
    design: [[3, /\b(diagram|mermaid|svg|mockup|wireframe|branding|color palette|typography|visual design|infographic|flowchart|figma|poster)\b/i]],
    writing: [[3, /\b(write (a |the )?(readme|docs?|documentation|blog|article|essay|email|changelog|guide|tutorial)|readme|documentation|changelog|release notes|proofread|draft (a|an|the)|prose|rewrite (the )?(text|copy))\b/i]],
    brainstorming: [[3, /\b(brainstorm\w*|ideas? for|ideate|come up with|naming|name ideas|suggest (some )?(options|ideas|names)|creative options|what could we)\b/i]],
    automation: [[3, /\b(automat\w+|workflow|agent|cron job|scheduler|scrape|scraper|webhook|batch (process|job)|orchestrat\w+|bot|macro)\b/i]],
    translation: [[3, /\b(translat\w+|locali[sz]\w+|i18n|convert (to|into) (json|yaml|csv|xml|markdown|toml)|reformat|re-?format|format (as|into)|transcribe)\b/i]],
};

export function classifyTask(prompt, categories = DEFAULT_CONFIG.categories) {
    const text = String(prompt || "");
    let best = { category: "general", score: 0, matched: [] };
    for (const [cat, rules] of Object.entries(KEYWORDS)) {
        if (!categories[cat])
            continue;

        let score = 0;
        const matched = [];
        for (const [weight, re] of rules) {
            const m = text.match(re);
            if (m) {
                score += weight;
                matched.push(m[0]);
            }
        }

        if (score > best.score)
            best = { category: cat, score, matched };
    }

    return best;
}

export function logUsage(entry) {
    try {
        const preview = String(entry.promptPreview || "")
            .replace(/\s+/g, " ")
            .replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|Bearer\s+\S+)/g, "[redacted]")
            .trim()
            .slice(0, 120);
        const line = JSON.stringify({
            ts: new Date().toISOString(),
            project: entry.project,
            category: entry.category || "general",
            provider: entry.provider || "none",
            profile: entry.profile || "omp",
            model: entry.model || "none",
            executionMode: "omp",
            status: entry.status || "error",
            durationMs: Math.round(entry.durationMs || 0),
            inputTokens: entry.inputTokens || 0,
            cacheReadTokens: entry.cacheReadTokens || 0,
            outputTokens: entry.outputTokens || 0,
            sessionId: entry.sessionId || null,
            vaultNote: entry.vaultNote || null,
            fallbackUsed: !!entry.fallbackUsed,
            costUsd: Number(entry.costUsd) > 0 ? Number(entry.costUsd) : 0,
            errorReason: entry.errorReason ? String(entry.errorReason).replace(/\s+/g, " ").slice(0, 200) : null,
            limitHit: !!entry.limitHit,
            abandoned: entry.abandoned || [],
            mcps: Array.isArray(entry.mcps) ? entry.mcps : [],
            promptPreview: preview,
        });
        fs.mkdirSync(stateDir(), { recursive: true });
        fs.appendFileSync(usagePath(), line + "\n", "utf8");
    } catch {}
}

const VALUE_FLAGS = new Set(["category", "provider", "profile", "model", "effort", "prompt", "prompt-file", "cwd", "permission-mode", "resume", "vault-note", "project", "timeout", "run-id", "swarm-id", "task-id"]);
const LIST_FLAGS = { "add-dir": "addDirs", mcp: "mcps" };
const BOOL_FLAGS = new Set(["raw-json", "worktree", "help", "version"]);

export function parseArgs(argv) {
    const a = { addDirs: [], mcps: [], positional: [] };
    for (let i = 0; i < argv.length; i++) {
        const tok = argv[i];
        if (!tok.startsWith("--")) {
            a.positional.push(tok);
            continue;
        }

        let key = tok.slice(2);
        let inline = null;
        const eq = key.indexOf("=");
        if (eq >= 0) {
            inline = key.slice(eq + 1);
            key = key.slice(0, eq);
        }

        if (LIST_FLAGS[key]) {
            const v = inline ?? argv[++i];
            if (v)
                a[LIST_FLAGS[key]].push(v);
        } else if (VALUE_FLAGS.has(key))
            a[key] = inline ?? argv[++i];
        else if (BOOL_FLAGS.has(key))
            a[key] = inline == null ? true : inline !== "false";
        else
            a.unknown = [...(a.unknown || []), `--${key}`];
    }

    return a;
}

const USAGE = `Prism OMP worker v${VERSION}
Usage: node run-worker.mjs [--category <id>] (--prompt <text> | --prompt-file <path>) [options]
    --category <id|auto>    routing category; "auto" (default) classifies the prompt by keywords
    --provider <omp-id>     --model <name>   --effort <fast|balanced|deep|low|medium|high|xhigh|max>
    --cwd <dir>             working directory (default: current dir)
    --permission-mode <bypassPermissions|acceptEdits|default>
    --resume <session_id>   --add-dir <dir> (repeatable)
    --mcp <id>              attach a configured MCP (repeatable); others auto-match by category/keywords
    --vault-note <rel/path.md>  persist full output into this project's Vault
    --project <slug>        target a specific project Vault (default: the project of --cwd)
    --worktree              work in an isolated copy of the git repository; the changes are saved as a patch to apply or discard
    --run-id <id>  --swarm-id <id>  --task-id <label>   live telemetry identifiers
    --timeout <sec>         timeout in seconds (default: settings.defaultTimeoutSeconds or 600)
    --raw-json              print raw OMP JSON stream
`;

const AUTH_ERROR = /authenticat|oauth|expired|unauthorized|\b40[13]\b|not logged in|\blogin\b|invalid api key/i;

function failureKind(message) {
    if (!message)
        return "other";

    if (isLimitError(message))
        return "limit";

    return AUTH_ERROR.test(message) ? "auth" : "other";
}

const NO_MODEL_ERROR = /\bno (?:default |usable |available )?models?\b|\bmodel\b.*\bnot (?:found|available)\b/i;
const FAILURE_CODES = { limit: "tokens_exhausted", auth: "auth_error", timeout: "timeout" };

function describeFailure({ errorKind, errorMsg }) {
    if (errorKind === "no_model")
        return `${shortError(errorMsg).split(/(?<=[.!?])\s/)[0]} Choose a model in Prism, Routing.`;

    const text = errorKind === "timeout" ? errorMsg : errorKind === "limit" ? plainError(errorMsg) : shortError(errorMsg);
    const sentence = /[.!?…]$/.test(text) ? text : `${text}.`;
    return errorKind === "auth" ? `${sentence} Sign in to this provider again in OMP.` : sentence;
}

const fail = (errorKind, errorMsg, extra = {}) => ({ ok: false, errorKind, errorMsg: String(errorMsg || "").trim(), ...extra });

function findResumable(value) {
    if (/[\\/]|\.jsonl$/.test(value))
        return { args: ["--resume", value], file: path.resolve(value) };

    const matching = (dir) => [...indexSessions(dir)].find(([id]) => id.startsWith(value.toLowerCase()))?.[1];
    const own = matching(sessionsDir());
    if (own)
        return { args: ["--session-dir", sessionsDir(), "--resume", value], file: own };

    const root = path.join(ompAgentDir(), "sessions");
    const folders = fs.existsSync(root) ? fs.readdirSync(root).map((name) => path.join(root, name)) : [];
    return { args: ["--resume", value], file: folders.map(matching).find(Boolean) };
}

function allowLongPaths(env) {
    const count = Number(env.GIT_CONFIG_COUNT) || 0;
    Object.assign(env, { GIT_CONFIG_COUNT: String(count + 1), [`GIT_CONFIG_KEY_${count}`]: "core.longpaths", [`GIT_CONFIG_VALUE_${count}`]: "true" });
}

function modelLabel({ provider, model }) {
    return model || (provider ? `${provider}'s default` : DEFAULT_MODEL_LABEL);
}

function labelOf(candidate) {
    return candidate.model ? candidate.selector : modelLabel(candidate);
}

function learnModel(candidate, tracker, { provider, model }) {
    if (candidate.model || !provider || !model)
        return;

    Object.assign(candidate, { provider, model, selector: `${provider}/${model}` });
    tracker.set({ provider, model });
    tracker.write(true);
}

async function runOmpCli(c, ctx) {
    const exe = findOmpExe();
    if (!exe)
        return fail("not_installed", "OMP binary is not installed. Install OMP inside Tern Settings -> Agents.");

    const { selector } = c;
    const args = ["-p", "--mode", "json", "--cwd", ctx.cwd];
    if (ctx.permissionMode === "bypassPermissions")
        args.push("--auto-approve");
    else
        args.push("--approval-mode", APPROVAL_MAP[ctx.permissionMode]);

    if (ctx.a.resume) {
        const { args: resumeArgs, file } = findResumable(String(ctx.a.resume));
        args.push(...resumeArgs);
        ctx.tracker.set({ sessionFile: file });
    } else
        args.push("--session-dir", sessionsDir());

    if (selector)
        args.push("--model", selector);

    args.push("--thinking", THINK_MAP[String(c.effort || "balanced").toLowerCase()] || "medium");
    for (const dir of ctx.a.addDirs || []) {
        args.push("--add-dir", path.resolve(dir));
    }

    const sysParts = [
        `[PRISM WORKER MODE] You are a delegated Prism worker (category=${ctx.tracker.d.category}, run=${ctx.tracker.id}), NOT the top-level orchestrator. Execute your assigned task directly using your tools and NEVER spawn nested Prism workers (do not run run-worker.mjs, run-swarm.mjs, or ai_hub_launch_run).`,
    ];
    if (ctx.systemHint)
        sysParts.push(ctx.systemHint);

    if (ctx.notesBlock)
        sysParts.push(`[USER PERSISTENT NOTES] Always follow these user rules:\n\n${ctx.notesBlock}`);

    if (ctx.mcpHintBlock)
        sysParts.push(ctx.mcpHintBlock);

    if (ctx.worktreeHint)
        sysParts.push(ctx.worktreeHint);

    if (ctx.cfg.settings.strictMcpScoping !== false) {
        const allowedMcps = ["prism", ...ctx.attachedMcps.map((mcp) => mcp.ompName)];
        args.push("--only-mcp", [...new Set(allowedMcps)].join(","));
    }

    writeFileAtomic(systemPromptFile(ctx.tracker.id), sysParts.join("\n\n"));
    args.push("--append-system-prompt", systemPromptFile(ctx.tracker.id));
    const env = { ...process.env, NO_COLOR: "1", PRISM_WORKER: "1" };
    if (ctx.projectVault?.path)
        env.AI_ORCHESTRATOR_VAULT = ctx.projectVault.path;

    if (ctx.projectVault?.id)
        env.AI_ORCHESTRATOR_PROJECT = ctx.projectVault.id;

    if (ctx.worktreeHint)
        allowLongPaths(env);

    return new Promise((resolve) => {
        let child;
        try {
            const command = programCommand(exe, args);
            child = spawn(command.file, command.args, { ...command.options, cwd: ctx.cwd, env, windowsHide: true, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] });
        } catch (err) {
            return resolve(fail("other", `OMP spawn failed: ${err.message}`));
        }

        child.stdin.on("error", () => {});
        child.stdin.end(String(ctx.prompt || ""), "utf8");

        if (child.pid) {
            ctx.tracker.set({ childPid: child.pid, via: "omp" });
            ctx.tracker.step("status", `Running OMP (${labelOf(c)})`);
            ctx.tracker.write(true);
        }

        let buf = "";
        let rawOut = "";
        let stderr = "";
        let sessionId = null;
        let textOut = "";
        let lastStop = "";
        let lastError = "";
        const usage = { in: 0, cache: 0, out: 0, total: 0 };
        let costUsd = 0;
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            void killTree(child.pid);
        }, Math.max(1000, ctx.remainingMs()));

        const handleLine = (line) => {
            const s = line.trim();
            if (!s)
                return;

            rawOut += s + "\n";
            if (!s.startsWith("{"))
                return;

            let ev;
            try {
                ev = JSON.parse(s);
            } catch {
                return;
            }

            if (ev.type === "session" && ev.id) {
                sessionId = ev.id;
                ctx.tracker.addSession(sessionId);
            } else if (ev.type === "tool_execution_start") {
                const tName = ev.toolName || ev.name || "tool";
                const argTxt = ev.args ? JSON.stringify(ev.args).slice(0, 140) : "";
                ctx.tracker.step("tool", argTxt ? `${tName}: ${argTxt}` : `Tool: ${tName}`, tName);
            } else if (ev.type === "message_start" && ev.message?.role === "assistant")
                learnModel(c, ctx.tracker, ev.message);
            else if (ev.type === "message_end" && ev.message?.role === "assistant") {
                const msg = ev.message;
                learnModel(c, ctx.tracker, msg);
                lastStop = msg.stopReason || "";
                lastError = msg.errorMessage || "";
                const txt = (msg.content || []).filter((b) => b.type === "text" && b.text).map((b) => b.text).join("\n");
                if (txt) {
                    textOut = txt;
                    ctx.tracker.appendOutput(txt);
                }

                if (msg.usage) {
                    usage.in += Number(msg.usage.input) || 0;
                    usage.cache += (Number(msg.usage.cacheRead) || 0) + (Number(msg.usage.cacheWrite) || 0);
                    usage.out += Number(msg.usage.output) || 0;
                    usage.total = usage.in + usage.cache + usage.out;
                    if (msg.usage.cost?.total)
                        costUsd += Number(msg.usage.cost.total) || 0;

                    ctx.tracker.set({ tokens: { in: usage.in, cache: usage.cache, out: usage.out }, costUsd });
                }
            }
        };

        const dec = new StringDecoder("utf8");
        child.stdout.on("data", (chunk) => {
            buf += dec.write(chunk);
            let nl;
            while ((nl = buf.indexOf("\n")) >= 0) {
                handleLine(buf.slice(0, nl));
                buf = buf.slice(nl + 1);
            }
        });
        child.stderr.on("data", (chunk) => {
            stderr += String(chunk);
        });
        child.on("error", (err) => {
            clearTimeout(timer);
            resolve(fail("other", `OMP spawn failed: ${err.message}`));
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            if (ctx.tracker.stopping)
                return;

            if (buf.trim())
                handleLine(buf);

            const spent = { raw: rawOut, sessionId, usage, costUsd };

            if (timedOut)
                return resolve(fail("timeout", `The agent did not finish within ${ctx.timeoutSec} seconds.`, spent));

            if (lastStop === "aborted")
                return resolve(fail("stopped", "Stopped before it finished.", spent));

            const answered = lastStop === "stop" && textOut;
            if (!answered && (code !== 0 || lastStop === "error")) {
                const message = (lastError || stderr || `OMP exited with code ${code}`).trim().slice(0, 2000);
                const kind = !c.model && NO_MODEL_ERROR.test(message) ? "no_model" : failureKind(lastError);
                return resolve(fail(kind, message, spent));
            }

            resolve({ ok: true, text: textOut, sessionId, usage, costUsd, model: c.model, via: "omp", raw: rawOut });
        });
    });
}

function vaultTarget(vault, rel) {
    if (!vault || !rel)
        return null;

    const norm = String(rel).replace(/\\/g, "/").replace(/^\/+/, "");
    if (!norm || norm.split("/").includes("..") || /^[a-zA-Z]:/.test(norm))
        return null;

    const abs = path.resolve(vault, ...norm.split("/"));
    const root = path.resolve(vault);
    return abs.startsWith(root + path.sep) ? abs : null;
}

function writeVaultNote(vault, file, rel, header, body) {
    const stamp = new Date().toISOString();
    const title = path.basename(rel, path.extname(rel));
    const section = `## ${stamp}\n\n\`${header}\`\n\n${body.trim()}\n`;
    const head = `---\ntitle: ${title}\ntype: worker-output\nupdated: ${stamp.slice(0, 10)}\ntags:\n  - prism/worker\n---\n\n# ${title}\n\n`;
    const append = (bytes) => (bytes ? Buffer.concat([bytes, Buffer.from(`\n\n${section}`)]) : `${head}${section}`);
    withLock(path.resolve(vault), () => updateSharedFile(file, append), { timeoutMs: 10000 });
}

function readStdinAll() {
    return new Promise((resolve) => {
        if (process.stdin.isTTY)
            return resolve("");

        const chunks = [];
        process.stdin.on("data", (d) => chunks.push(d));
        process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        process.stdin.on("error", () => resolve(""));
    });
}

async function readPromptArgument(a) {
    if (a["prompt-file"])
        return fs.readFileSync(path.resolve(a["prompt-file"]), "utf8");

    if (a.prompt && a.prompt !== "-")
        return a.prompt;

    return a.positional.length ? a.positional.join(" ") : readStdinAll();
}

function usageError(message) {
    process.stderr.write(`${message}\n`);
    return 2;
}

function printError(categoryId, message) {
    console.log(`[AI WORKER] status=error | category=${categoryId} | provider=none | profile=omp | model=none | session_id=none | duration=0s | tokens=n/a`);
    console.log("---");
    console.log(message);
}

function refuse(a, message) {
    if (a["run-id"]) {
        const now = new Date().toISOString();
        writeJsonAtomic(recordFile(a["run-id"]), { ...readJson(recordFile(a["run-id"])), id: a["run-id"], pid: process.pid, launcherPid: null, status: "error", errorReason: message, currentAction: message, updatedAt: now, endedAt: now });
    }

    return usageError(message);
}

function preferMcpRoute(cfg, categoryId, candidates, mcpRoute, a) {
    if (!mcpRoute.override || a.model)
        return candidates;

    const { provider, model } = mcpRoute.override;
    const preferred = resolveCandidates(cfg, categoryId, { provider, model: model || undefined, effort: a.effort }).candidates?.[0];
    if (!preferred)
        return candidates;

    preferred.role = "mcp";
    return [preferred, ...candidates.filter((candidate) => candidate.selector !== preferred.selector)];
}

function planCandidates(candidates, autoFallback) {
    if (!autoFallback)
        return { chain: candidates.slice(0, 1), skipped: [] };

    const ordered = orderCandidates(candidates.slice(0, 2).map((candidate) => ({ selector: candidate.limitKey, candidate })), activeLimits());
    const chain = ordered.candidates.map(({ candidate }) => candidate);
    const limited = new Map(ordered.skipped.map((entry) => [entry.selector, entry]));
    if (limited.has(chain[0].limitKey))
        return { chain, skipped: [] };

    return { chain, skipped: chain.filter(({ limitKey }) => limited.has(limitKey)).map((candidate) => ({ ...limited.get(candidate.limitKey), selector: labelOf(candidate) })) };
}

function describeSkip({ selector, until }) {
    const time = new Date(until).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    return { selector, reason: `Skipped because its usage limit lasts until ${time}.` };
}

function saveRouteHealth(candidate, save) {
    const keys = new Set([candidate.model ? candidate.selector : "", candidate.provider ? candidate.limitKey : ""].filter((key) => key.length > 1 && key.includes("/")));
    try {
        for (const key of keys) {
            save(key);
        }
    } catch (error) {
        process.stderr.write(`[warn] The usage limit state of ${candidate.selector} could not be saved: ${error.message}\n`);
    }
}

async function runCandidates(chain, ctx) {
    const attempts = [];
    for (const candidate of chain) {
        const { tracker } = ctx;
        tracker.set({ provider: candidate.provider, model: modelLabel(candidate), effort: candidate.effort });
        if (attempts.length) {
            const { candidate: previous, res } = attempts.at(-1);
            const reason = describeFailure(res);
            process.stderr.write(`[failover] ${previous.selector}: ${reason} Trying ${labelOf(candidate)}.\n`);
            tracker.set({ fallbackUsed: true, childPid: null, fallbackFrom: [...tracker.d.fallbackFrom, { selector: previous.selector, reason }] });
            tracker.step("status", `Trying the fallback ${labelOf(candidate)}`);
        }

        const before = Date.now();
        const res = await runOmpCli(candidate, ctx);
        if (res.ok)
            saveRouteHealth(candidate, (key) => clearLimited(key, { before }));
        else if (res.errorKind === "limit")
            saveRouteHealth(candidate, (key) => markLimited(key, { until: parseLimitReset(res.errorMsg), reason: plainError(res.errorMsg) }));

        attempts.push({ candidate, res });
        if (res.ok || res.errorKind === "timeout" || res.errorKind === "stopped")
            break;
    }

    return attempts;
}

function sumUsage(attempts) {
    const total = { in: 0, cache: 0, out: 0, costUsd: 0 };
    for (const { res } of attempts) {
        total.in += res.usage?.in || 0;
        total.cache += res.usage?.cache || 0;
        total.out += res.usage?.out || 0;
        total.costUsd += res.costUsd || 0;
    }

    return total;
}

function saveToVault(vault, target, note, header, text, startedAt) {
    try {
        const writtenByWorker = (fs.statSync(target, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= startedAt - 1000;
        if (!writtenByWorker)
            writeVaultNote(vault, target, note, header, text);

        return `VAULT_NOTE: ${note} (${writtenByWorker ? "written by worker" : "written by runner"})`;
    } catch (error) {
        return `VAULT_NOTE: failed to write ${note}: ${error.message}`;
    }
}

function describeWorktree(runId, worktree) {
    if (worktree.state !== "ready")
        return `ISOLATED COPY: ${worktree.message}`;

    return `ISOLATED COPY: ${worktree.files} changed file(s), +${worktree.additions} -${worktree.deletions}. Your checkout is untouched. ${worktree.message} Apply or discard run ${runId} in Prism, or run: git apply "${patchFile(runId)}"`;
}

function describeMissingFallback(cfg, categoryId, candidates, autoFallback) {
    if (candidates.length > 1 && !autoFallback)
        return `The fallback ${labelOf(candidates[1])} was not tried because Auto-fallback is off. Turn it on in Prism -> Settings.`;

    return `No fallback AI is configured for "${categoryId}". Add a fallback in Prism -> Routing or switch accounts in OMP.`;
}

export async function main(argv) {
    const a = parseArgs(argv);
    if (a.help) {
        process.stdout.write(USAGE);
        return 0;
    }

    if (a.version) {
        process.stdout.write(`${VERSION}\n`);
        return 0;
    }

    if (a.unknown)
        return usageError(`Unknown option(s): ${a.unknown.join(", ")}\n${USAGE}`);

    let prompt = "";
    try {
        prompt = (await readPromptArgument(a)).replace(/^\uFEFF/, "").trim();
    } catch (error) {
        return usageError(`Cannot read --prompt-file: ${error.message}`);
    }

    if (!prompt)
        return usageError(`Provide --prompt, --prompt-file, or pipe the prompt on stdin.\n${USAGE}`);

    const cwd = path.resolve(a.cwd || process.cwd());
    if (!fs.existsSync(cwd))
        return usageError(`--cwd does not exist: ${cwd}`);

    if (a.worktree && a.resume)
        return usageError("--worktree cannot be combined with --resume: a resumed session keeps working in its own folder.");

    const cfg = loadConfig();
    const { settings } = cfg;
    const permissionMode = a["permission-mode"] || settings.defaultPermissionMode;
    if (!PERMISSION_MODES.includes(permissionMode))
        return refuse(a, `The permission mode "${permissionMode}" is not known. Use one of: ${PERMISSION_MODES.join(", ")}.`);

    const timeoutSec = Math.max(5, Number(a.timeout) || Number(settings.defaultTimeoutSeconds) || 600);
    const t0 = Date.now();
    const autoPicked = !a.category || a.category === "auto";
    const categoryId = autoPicked ? classifyTask(prompt, cfg.categories).category : a.category;
    const unknownMcps = a.mcps.filter((id) => !cfg.mcps[id] || cfg.mcps[id].enabled === false);
    if (unknownMcps.length)
        process.stderr.write(`[warn] --mcp ignored (not configured/enabled): ${unknownMcps.join(", ")}\n`);

    const project = resolveWorkerProject(cfg, cwd, a.project);
    const note = a["vault-note"] ? String(a["vault-note"]) : "";
    const noteAbs = note ? vaultTarget(project.path, note) : null;
    if (note && !noteAbs)
        process.stderr.write("[warn] --vault-note ignored: invalid relative path.\n");

    const requested = { provider: a.provider, model: a.model, mcps: a.mcps, addDirs: a.addDirs.map((dir) => path.resolve(dir)), timeout: a.timeout, permissionMode: a["permission-mode"] };
    const tracker = new RunTracker({
        id: a["run-id"] || undefined,
        swarmId: a["swarm-id"] || null,
        taskId: a["task-id"] || null,
        project: project.id,
        cwd,
        category: categoryId,
        provider: a.provider || null,
        model: a.model || null,
        effort: a.effort || null,
        requested,
        vaultNote: noteAbs ? note : null,
        promptPreview: clipText(prompt.replace(/\s+/g, " "), 240),
        prompt: prompt.slice(0, STORED_PROMPT_CHARS),
    });
    const logRun = (entry) => {
        if (settings.logUsage !== false)
            logUsage({ project: project.id, category: categoryId, durationMs: Date.now() - t0, promptPreview: prompt, ...entry });
    };
    if (path.resolve(a["prompt-file"] || "") !== promptFile(tracker.id))
        savePrompt(tracker.id, prompt);

    tracker.start();
    if (!a["swarm-id"])
        void pruneRuns().catch((error) => process.stderr.write(`[warn] Old runs could not be cleaned up: ${error.message}\n`));

    const resolved = resolveCandidates(cfg, categoryId, { provider: a.provider, model: a.model, effort: a.effort });
    if (resolved.error) {
        logRun({ status: "error", errorReason: resolved.error });
        tracker.finish("error", { errorReason: resolved.error });
        printError(categoryId, resolved.error);
        return 2;
    }

    const mcpRoute = resolveMcpsForTask(cfg, categoryId, prompt, a.mcps, { forcedProvider: !!a.provider });
    const attachedIds = mcpRoute.attachedMcps.map((mcp) => mcp.id);
    const candidates = preferMcpRoute(cfg, categoryId, resolved.candidates, mcpRoute, a);
    const autoFallback = settings.autoFallback !== false;
    const { chain, skipped } = planCandidates(candidates, autoFallback);
    tracker.set({ provider: chain[0].provider, model: modelLabel(chain[0]), effort: chain[0].effort, mcps: attachedIds, fallbackUsed: skipped.length > 0, fallbackFrom: skipped.map(describeSkip) });
    for (const { selector, reason } of tracker.d.fallbackFrom) {
        tracker.step("status", `${selector}: ${reason}`);
    }

    let isolated = null;
    if (a.worktree) {
        tracker.step("status", "Preparing an isolated copy of the repository");
        try {
            isolated = await createWorktree({ runId: tracker.id, cwd });
        } catch (error) {
            tracker.finish("error", { errorReason: error.message });
            printError(categoryId, error.message);
            return 1;
        }
    }

    const directive = noteAbs
        ? `\n\n[VAULT PERSISTENCE] Save detailed findings and logs to Vault note '${note}' via bash using \`mcp__prism_vault_write\` / \`mcp__prism_vault_patch\` / \`mcp__prism_vault_append\` with \`--project "${cwd.replace(/\\/g, "/")}"\`; if unavailable, write directly to ${noteAbs}. Return only a concise structured summary (<= 20 lines) to stdout.`
        : "";
    const ctx = {
        a,
        cfg,
        cwd: isolated ? isolated.cwd : cwd,
        permissionMode,
        timeoutSec,
        projectVault: project,
        systemHint: String((cfg.categories[categoryId] || {}).systemHint || "").trim(),
        notesBlock: renderNotes(notesForRoute(cfg, categoryId), NOTE_BUDGET),
        attachedMcps: mcpRoute.attachedMcps,
        mcpHintBlock: mcpRoute.attachedMcps.length ? `[ATTACHED MCPs]\n${mcpRoute.attachedMcps.map((m) => `- ${m.ompName}${m.usageHint ? `: ${m.usageHint}` : ""}`).join("\n")}` : "",
        worktreeHint: isolated ? `[ISOLATED COPY] You work in a private copy of the repository at ${isolated.cwd}. Paths under ${cwd} in the task mean the same files under ${isolated.cwd}; never edit files under ${cwd}. Files ignored by git, such as installed dependencies, are not in the copy. Prism collects your changes when you finish, so do not commit or push.` : "",
        prompt: prompt + directive,
        tracker,
        remainingMs: () => Math.max(1000, timeoutSec * 1000 - (Date.now() - t0)),
    };
    const attempts = await runCandidates(chain, ctx);
    const { candidate: shown, res: finalRes } = attempts.at(-1);
    const { ok } = finalRes;
    if (isolated)
        tracker.step("status", "Collecting the changes from the isolated copy");

    const worktree = isolated ? await finishWorktree(tracker.id) : null;
    if (worktree)
        tracker.step("status", worktree.message);

    const usage = sumUsage(attempts);
    const errorReason = ok ? null : describeFailure(finalRes);
    const status = ok ? "ok" : ["timeout", "stopped"].includes(finalRes.errorKind) ? finalRes.errorKind : "error";
    const fallbackUsed = shown !== candidates[0];
    logRun({
        provider: shown.provider,
        model: shown.model,
        status,
        inputTokens: usage.in,
        cacheReadTokens: usage.cache,
        outputTokens: usage.out,
        costUsd: usage.costUsd,
        sessionId: finalRes.sessionId,
        vaultNote: ok && noteAbs ? note : null,
        fallbackUsed,
        errorReason,
        limitHit: finalRes.errorKind === "limit",
        abandoned: attempts.slice(0, -1).map(({ candidate, res }) => ({ selector: candidate.selector, limitHit: res.errorKind === "limit" })),
        mcps: attachedIds,
    });
    tracker.finish(status, { tokens: { in: usage.in, cache: usage.cache, out: usage.out }, costUsd: usage.costUsd, errorReason, outputText: ok ? finalRes.text : finalRes.text || errorReason });
    if (a["raw-json"]) {
        process.stdout.write(`${finalRes.raw || JSON.stringify({ ok, error: finalRes.errorMsg })}\n`);
        return ok ? 0 : 1;
    }

    const details = [`category=${categoryId}`, `provider=${shown.provider || "omp"}`, "profile=omp", `model=${modelLabel(shown)}`];
    if (!ok) {
        const lines = [`[AI WORKER] ${["status=denied", ...details, `reason=${FAILURE_CODES[finalRes.errorKind] || finalRes.errorKind}`, `session_id=${finalRes.sessionId || "none"}`].join(" | ")}`, "---"];
        for (const { candidate, res } of attempts) {
            lines.push(`DENIED: ${labelOf(candidate)} failed. ${describeFailure(res)}`);
        }

        if (attempts.length < 2 && finalRes.errorKind !== "no_model" && status === "error")
            lines.push(describeMissingFallback(cfg, categoryId, candidates, autoFallback));

        if (worktree)
            lines.push("", describeWorktree(tracker.id, worktree));

        process.stdout.write(`${lines.join("\n")}\n`);
        return 1;
    }

    const extras = ["via=omp", fallbackUsed ? `fallback_from=${candidates[0].provider}` : "", fallbackUsed ? "fallback_used=true" : "", autoPicked ? "classified=auto" : "", attachedIds.length ? `mcps=${attachedIds.join(",")}` : ""].filter(Boolean);
    const duration = ((Date.now() - t0) / 1000).toFixed(1);
    const header = `[AI WORKER] ${["status=ok", ...details, `session_id=${finalRes.sessionId || "none"}`, `duration=${duration}s`, `tokens(in/cache/out)=${usage.in}/${usage.cache}/${usage.out}`, ...extras].join(" | ")}`;
    const text = finalRes.text || "(empty result)";
    const footers = [noteAbs ? saveToVault(project.path, noteAbs, note, header, text, t0) : "", worktree ? describeWorktree(tracker.id, worktree) : ""].filter(Boolean);
    process.stdout.write(`${[header, "---", text, ...footers.map((footer) => `\n${footer}`)].join("\n")}\n`);
    return 0;
}

function isMain() {
    try {
        return !!process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === pathToFileURL(fs.realpathSync(new URL(import.meta.url))).href;
    } catch {
        return false;
    }
}

if (isMain()) {
    main(process.argv.slice(2)).then(
        (code) => {
            process.exitCode = code;
        },
        (e) => {
            console.log(`[AI WORKER] status=error | category=unknown | provider=none | profile=omp | model=none | session_id=none | duration=0s | tokens=n/a`);
            console.log("---");
            console.log(String(e?.stack || e));
            process.exitCode = 1;
        },
    );
}
