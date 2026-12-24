import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath, pathToFileURL } from "node:url";

export const VERSION = "1.2.0";

const OMP_PROVIDER_RE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/i;
const PERMISSION_MODES = ["bypassPermissions", "acceptEdits", "default"];
const THINK_MAP = { fast: "low", balanced: "medium", deep: "high", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max", off: "off", minimal: "minimal" };
const APPROVAL_MAP = { bypassPermissions: "yolo", acceptEdits: "write", default: "always-ask" };

const route = (provider, model) => ({ provider, profile: "omp", model });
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
const AN = (m) => route("anthropic", m);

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
        coding: category("Coding & Implementation", "engineering", "Implementation, refactoring, scripts, features", AN("claude-mythos-5-2"), null, "balanced", "Implement the change with minimal, idiomatic edits. Run relevant tests/builds before finishing."),
        debugging: category("Debugging & Root Cause", "engineering", "Root-cause analysis of bugs, crashes, leaks, regressions", AN("claude-mythos-5-2"), null, "deep", "Find the true root cause with evidence before fixing; state hypothesis, proof and the minimal fix."),
        architecture: category("Architecture & System Design", "engineering", "System design, module boundaries, trade-off analysis", AN("claude-mythos-5-2"), null, "deep", "Compare options with explicit trade-offs; recommend one and note risks and migration steps."),
        frontend: category("Frontend & UI/UX", "engineering", "UI components, CSS, accessibility, UX flows", AN("claude-opus-5-5"), null, "balanced", "Prioritise accessible, responsive, consistent UI; follow the project's existing component conventions."),
        testing: category("Testing & QA", "engineering", "Unit/integration tests, coverage, QA verification", AN("claude-opus-5-5"), null, "balanced", "Write deterministic, focused tests; cover edge cases and report exact commands and pass/fail results."),
        devops: category("DevOps, Shell & Infra", "engineering", "CI/CD, Docker, shell, deployment, infrastructure", AN("claude-opus-5-5"), null, "balanced", "Prefer reproducible, idempotent, least-privilege changes; never expose secrets."),
        review: category("Code Review & Audit", "analysis", "Code review, audits, correctness and quality checks", AN("claude-mythos-5-2"), null, "deep", "Review for correctness, edge cases and regressions; list findings by severity with file:line. Do not edit unless asked."),
        security: category("Security & Reverse Engineering", "analysis", "Vulnerabilities, threat modelling, reverse engineering", AN("claude-mythos-5-2"), null, "deep", "Defensive/authorised analysis only; report concrete findings with evidence, impact and remediation."),
        data: category("Data, SQL & Math", "analysis", "SQL, data analysis, statistics, mathematics", AN("claude-mythos-5-2"), null, "deep", "Show reasoning and verify numerically; state assumptions and validate results with a quick check."),
        performance: category("Performance & Optimization", "analysis", "Profiling, latency, memory and throughput optimization", AN("claude-mythos-5-2"), null, "deep", "Measure before and after; target the dominant bottleneck and report quantified gains."),
        reading: category("Reading & Codebase Mapping", "research", "Long docs, codebase mapping, multi-file reading", AN("claude-opus-5-5"), null, "fast", "Read broadly and return a compact structured map (files, responsibilities, key symbols); no edits."),
        research: category("Deep Research & Synthesis", "research", "Multi-source research, comparisons, synthesis", AN("claude-mythos-5-2"), null, "balanced", "Synthesize multiple sources, cite them, separate facts from inference and end with a clear conclusion."),
        summarization: category("Quick Summaries & Triage", "research", "TL;DR, summaries, triage, extraction", AN("claude-opus-5-5"), null, "fast", "Be concise: bullet the key points and action items only."),
        art: category("Art & Image Generation", "creative", "Image generation, concept art, visual assets", AN("claude-opus-5-5"), null, "balanced", ""),
        design: category("Visual Design & Diagrams", "creative", "Visual design, diagrams, SVG, mockups, branding", AN("claude-opus-5-5"), null, "balanced", "Deliver clean, consistent visuals (SVG/Mermaid/spec) with rationale for layout, colour and typography."),
        writing: category("Writing, Docs & READMEs", "creative", "Documentation, READMEs, prose, explanations", AN("claude-opus-5-5"), null, "balanced", "Write clear, structured, audience-appropriate prose; match the project's existing tone and format."),
        brainstorming: category("Brainstorming & Ideation", "creative", "Ideas, naming, options, creative exploration", AN("claude-opus-5-5"), null, "balanced", "Generate diverse options, then rank the best few with one-line rationale."),
        automation: category("Agents, Workflows & Scripts", "automation", "Agents, workflows, automation scripts, tooling", AN("claude-opus-5-5"), null, "balanced", "Build robust, re-runnable automation with clear inputs/outputs and error handling."),
        translation: category("Translation & Formatting", "automation", "Translation, localisation, reformatting, conversion", AN("claude-opus-5-5"), null, "fast", "Preserve meaning, tone and structure exactly; output only the converted text."),
        reversing: category("Reverse Engineering", "analysis", "Tern Disassembler (IDA Pro / Ghidra / Binary Ninja / Static), decompilation, xrefs, structs & binary analysis", AN("claude-mythos-5-2"), null, "deep", "Use Tern Disassembler and OMP's built-in binary-analysis tools (read analysis selectors + eval dsm namespace backed by IDA Pro / Ghidra / Binary Ninja / Static) to verify addresses, pseudocode, xrefs, and struct layouts directly. Record verified offsets and findings in the Vault."),
        "3d": category("3D Modeling & Blender", "creative", "Blender scenes, meshes, materials, shaders, spatial assets", AN("claude-opus-5-5"), null, "balanced", "Use attached 3D/Blender MCP tools to inspect scene hierarchy before mutating geometry or materials."),
        general: category("General / Everything", "automation", "Default fallback for any other task", AN("claude-opus-5-5"), null, "fast", ""),
    },
};

export function stateDir() {
    return process.env.AI_ORCHESTRATOR_HOME || path.join(os.homedir(), ".ai-orchestrator");
}

export function runsDir() {
    return path.join(stateDir(), "runs");
}

export function configPath() {
    return path.join(stateDir(), "config.json");
}

export function usagePath() {
    return path.join(stateDir(), "usage.jsonl");
}

export function expandHome(p) {
    if (typeof p !== "string")
        return p;

    if (p === "~")
        return os.homedir();

    if (p.startsWith("~/") || p.startsWith("~\\"))
        return path.join(os.homedir(), p.slice(2));

    return p;
}

export function readJson(file, fallback = null) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    } catch {
        return fallback;
    }
}

export function writeJsonAtomic(file, obj, mode) {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", mode ? { encoding: "utf8", mode } : "utf8");
    try {
        fs.renameSync(tmp, file);
    } catch {
        fs.writeFileSync(file, JSON.stringify(obj, null, 2) + "\n", mode ? { encoding: "utf8", mode } : "utf8");
        try {
            fs.unlinkSync(tmp);
        } catch {}
    }
}

const clone = (o) => JSON.parse(JSON.stringify(o));

export function loadConfig() {
    const cfg = readJson(configPath(), null);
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

export function slugifyProject(name) {
    return (
        String(name || "general")
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9._-]+/g, "-")
            .replace(/^-+|-+$/g, "") || "general"
    );
}

function normPath(p) {
    let s = String(p || "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (process.platform === "win32" || process.platform === "darwin")
        s = s.toLowerCase();

    return s;
}

export function resolveProjectVaultForCwd(cfg, cwdPath, explicitProject) {
    if (process.env.AI_ORCHESTRATOR_VAULT && !explicitProject) {
        return {
            id: process.env.AI_ORCHESTRATOR_PROJECT || path.basename(process.env.AI_ORCHESTRATOR_VAULT),
            path: path.resolve(process.env.AI_ORCHESTRATOR_VAULT),
        };
    }

    const vaultsRoot = expandHome(cfg?.vault?.rootPath || "") || process.env.AI_ORCHESTRATOR_VAULTS_ROOT || path.join(stateDir(), "vaults");
    const projects = cfg?.vault?.projects && typeof cfg.vault.projects === "object" ? cfg.vault.projects : {};
    const entry = (key, p) => {
        const id = p?.id || key;
        return { id, path: p?.path ? path.resolve(expandHome(p.path)) : path.join(vaultsRoot, id) };
    };
    if (explicitProject) {
        const want = String(explicitProject).trim().toLowerCase();
        for (const [key, p] of Object.entries(projects)) {
            if (key.toLowerCase() === want || String(p?.id || "").toLowerCase() === want || String(p?.name || "").toLowerCase() === want)
                return entry(key, p);
        }

        const id = slugifyProject(explicitProject);
        return { id, path: path.join(vaultsRoot, id) };
    }

    if (cwdPath) {
        const cwdN = normPath(path.resolve(cwdPath));
        let best = null;
        for (const [key, p] of Object.entries(projects)) {
            if (!p?.workspacePath)
                continue;

            const ws = normPath(p.workspacePath);
            if (ws && (cwdN === ws || cwdN.startsWith(ws + "/")) && (!best || ws.length > best.len))
                best = { len: ws.length, key, p };
        }

        if (best)
            return entry(best.key, best.p);

        const slug = slugifyProject(path.basename(path.resolve(cwdPath)));
        if (fs.existsSync(path.join(vaultsRoot, slug)))
            return { id: slug, path: path.join(vaultsRoot, slug) };
    }

    const activeId = cfg?.vault?.activeProject || "general";
    const ap = projects[activeId];
    return ap ? entry(activeId, ap) : { id: activeId, path: path.join(vaultsRoot, activeId) };
}

const exeCache = new Map();

export function findExe(name) {
    if (exeCache.has(name))
        return exeCache.get(name);

    const win = process.platform === "win32";
    const home = os.homedir();
    const dirs = (process.env.PATH || process.env.Path || "").split(path.delimiter).filter(Boolean);
    const extra = [
        path.join(home, ".local", "bin"),
        path.join(home, ".npm-global", "bin"),
        path.join(home, ".bun", "bin"),
        "/usr/local/bin",
        "/opt/homebrew/bin",
    ];
    if (win)
        extra.push(path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "npm"));

    const exts = win ? [".exe", ".cmd", ".bat", ".com"] : [""];
    let found = null;
    outer: for (const d of [...dirs, ...extra]) {
        for (const e of exts) {
            const p = path.join(d.replace(/^"|"$/g, ""), name + e);
            try {
                if (fs.statSync(p).isFile()) {
                    found = p;
                    break outer;
                }
            } catch {}
        }
    }

    exeCache.set(name, found);
    return found;
}

export function findOmpExe() {
    const candidates = [];
    if (process.env.OMP_BIN)
        candidates.push(process.env.OMP_BIN);

    if (process.platform === "win32") {
        const la = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
        candidates.push(path.join(la, "Tern", "omp", "bin", "omp.exe"));
        candidates.push(path.join(os.homedir(), ".omp", "bin", "omp.exe"));
    } else if (process.platform === "darwin") {
        candidates.push(path.join(os.homedir(), "Library", "Application Support", "Tern", "omp", "bin", "omp"));
        candidates.push(path.join(os.homedir(), ".local", "bin", "omp"));
    } else {
        candidates.push(path.join(os.homedir(), ".local", "share", "tern", "omp", "bin", "omp"));
        candidates.push(path.join(os.homedir(), ".local", "bin", "omp"));
    }

    for (const c of candidates) {
        try {
            if (c && fs.statSync(c).isFile())
                return c;
        } catch {}
    }

    return findExe("omp");
}

function winQuote(arg) {
    const s = String(arg);
    if (s !== "" && !/[\s"&|<>^()%!]/.test(s))
        return s;

    return '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1") + '"';
}

export function buildSpawn(exe, args, opts = {}) {
    if (process.platform === "win32" && /\.(cmd|bat)$/i.test(exe)) {
        return {
            file: process.env.ComSpec || "cmd.exe",
            argv: ["/d", "/s", "/c", '"' + [exe, ...args].map(winQuote).join(" ") + '"'],
            opts: { ...opts, windowsVerbatimArguments: true },
        };
    }

    return { file: exe, argv: args, opts };
}

function killTree(child) {
    try {
        if (process.platform === "win32")
            spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        else
            child.kill("SIGKILL");
    } catch {}
}

export function spawnCapture(exe, args, { cwd, env, input, timeoutMs = 600000, onSpawn, onLine } = {}) {
    return new Promise((resolve) => {
        const sp = buildSpawn(exe, args, { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
        let child;
        try {
            child = spawn(sp.file, sp.argv, sp.opts);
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
            killTree(child);
            setTimeout(() => finish(124), 1500);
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

export function pruneRuns() {
    try {
        const dir = runsDir();
        const names = fs.readdirSync(dir);
        const prune = (re, keep) => {
            const fin = [];
            for (const n of names) {
                if (!re.test(n))
                    continue;

                const f = path.join(dir, n);
                const j = readJson(f, null);
                if (!j || j.status === "running")
                    continue;

                let m = 0;
                try {
                    m = fs.statSync(f).mtimeMs;
                } catch {}
                fin.push({ f, m });
            }

            fin.sort((x, y) => y.m - x.m);
            for (const { f } of fin.slice(keep)) {
                try {
                    fs.unlinkSync(f);
                } catch {}
            }
        };
        prune(/^run-.*\.json$/, 80);
        prune(/^swarm-.*\.json$/, 30);
    } catch {}
}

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
            errorReason: null,
            currentAction: null,
            steps: [],
            outputTail: "",
            ...init,
        };
        this.file = path.join(runsDir(), `${this.d.id}.json`);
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
        summary = clipText(String(summary ?? "").replace(/\s+/g, " ").trim(), 200);
        if (!summary)
            return;

        const prev = this.d.steps[this.d.steps.length - 1];
        if (!(prev && prev.kind === kind && prev.summary === summary)) {
            this.d.steps.push({ ts: new Date().toISOString(), kind, ...(tool ? { tool } : {}), summary });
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
        pruneRuns();
        this._sig = (sig) => {
            const cp = this.d.childPid;
            if (cp)
                killTree({ pid: cp, kill: (s) => { try { process.kill(cp, s); } catch {} } });

            this._end("stopped", `Stopped by ${sig}`);
            process.exit(sig === "SIGINT" ? 130 : 143);
        };
        this._exit = () => {
            if (this.d.status === "running")
                this._end("error", "Worker exited unexpectedly");
        };
        process.on("SIGINT", this._sig);
        process.on("SIGTERM", this._sig);
        process.on("exit", this._exit);
        this.write(true);
    }

    _end(status, reason) {
        this.d.status = status;
        this.d.endedAt = new Date().toISOString();
        this.d.durationMs = Date.now() - this.t0;
        if (reason)
            this.d.errorReason = this.d.errorReason || reason;

        this.d.currentAction = status === "ok" ? "Completed" : status === "stopped" ? "Stopped" : this.d.errorReason || "Failed";
        this.write(true);
    }

    finish(status, patch = {}) {
        if (!this.started)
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

export function resolveCandidates(cfg, categoryId, ov = {}) {
    const ompBin = findOmpExe();
    if (!ompBin)
        return { error: "OMP binary is not installed. Install OMP inside Tern Settings -> Agents." };

    const cat = cfg.categories[categoryId] || cfg.categories.general;
    const effort = ov.effort || cat.effort || cfg.settings?.defaultEffort || "balanced";
    const mapProv = (p) => (p === "claude" ? "anthropic" : p);
    const make = (provider, model, role) => {
        const mp = mapProv(provider);
        const m = model || cfg.ompDefaults?.[mp] || "";
        return { provider: mp, profile: "omp", authType: "omp", model: m, effort, role, ready: true, reason: "omp native" };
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

        const c = make(r.provider, ov.model || r.model, role);
        if (!dup(c))
            out.push(c);
    }

    if (!out.length)
        return { error: `Denied: no OMP primary/fallback route is configured for category '${categoryId}'. Configure it in Prism -> Routing.` };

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

    const attachedMcps = matched.map(({ mcp, reason }) => ({
        id: mcp.id,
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
            mcps: Array.isArray(entry.mcps) ? entry.mcps : [],
            promptPreview: preview,
        });
        fs.mkdirSync(stateDir(), { recursive: true });
        fs.appendFileSync(usagePath(), line + "\n", "utf8");
    } catch {}
}

const VALUE_FLAGS = new Set(["category", "provider", "profile", "model", "effort", "prompt", "prompt-file", "cwd", "permission-mode", "resume", "vault-note", "project", "timeout", "run-id", "swarm-id", "task-id"]);
const LIST_FLAGS = { "add-dir": "addDirs", mcp: "mcps" };
const BOOL_FLAGS = new Set(["raw-json", "help", "version"]);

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
        } else if (key === "worktree") {
            if (inline != null)
                a.worktree = inline || true;
            else if (argv[i + 1] && !argv[i + 1].startsWith("--"))
                a.worktree = argv[++i];
            else
                a.worktree = true;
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
    --project <slug>        target a specific project Vault (default: resolved from --cwd / active project)
    --run-id <id>  --swarm-id <id>  --task-id <label>   live telemetry identifiers
    --timeout <sec>         timeout in seconds (default: settings.defaultTimeoutSeconds or 600)
    --raw-json              print raw OMP JSON stream
`;

export function classifyFailure(text, exitCode) {
    const t = String(text || "");
    if (/\b429\b|rate[_ ]limit|quota|insufficient_quota|out of tokens|usage limit|credit balance|spending limit|hit your limit|overloaded_error|resource_exhausted|limit reached/i.test(t))
        return { code: "tokens_exhausted", label: "Out of tokens / usage limit reached" };

    if (/authenticate|oauth|expired|unauthorized|\b40[13]\b|not logged in|invalid api key/i.test(t))
        return { code: "auth_error", label: "Authentication expired / signed out" };

    if (exitCode === 124 || /timed out|timeout/i.test(t))
        return { code: "timeout", label: "Worker timed out" };

    const first = t.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) || "";
    return { code: "provider_error", label: first.slice(0, 160) || "Unknown provider error" };
}

const fail = (errorKind, errorMsg, extra = {}) => ({ ok: false, errorKind, errorMsg: String(errorMsg || "").trim(), ...extra });

async function runOmpCli(c, ctx) {
    const exe = findOmpExe();
    if (!exe)
        return fail("not_installed", "OMP binary is not installed. Install OMP inside Tern Settings -> Agents.");

    const selector = c.model && c.model.includes("/") ? c.model : c.model ? `${c.provider}/${c.model}` : c.provider;
    const args = ["-p", "--mode", "json", "--cwd", ctx.cwd];
    if (ctx.permissionMode === "bypassPermissions")
        args.push("--auto-approve");
    else
        args.push("--approval-mode", APPROVAL_MAP[ctx.permissionMode] || "yolo");

    if (ctx.a.resume)
        args.push("--resume", String(ctx.a.resume));
    else
        args.push("--no-session");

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
        sysParts.push(`[USER PERSISTENT NOTES] Always follow these user rules:\n${ctx.notesBlock}`);

    if (ctx.mcpHintBlock)
        sysParts.push(ctx.mcpHintBlock);

    if (sysParts.length)
        args.push("--append-system-prompt", sysParts.join("\n\n"));

    if (ctx.cfg?.settings?.strictMcpScoping !== false) {
        const allowedMcps = ["prism", ...(ctx.attachedMcps || []).map((m) => m.id)];
        args.push("--only-mcp", [...new Set(allowedMcps)].join(","));
    }

    const env = { ...process.env, NO_COLOR: "1", PRISM_WORKER: "1" };
    if (ctx.projectVault?.path)
        env.AI_ORCHESTRATOR_VAULT = ctx.projectVault.path;

    if (ctx.projectVault?.id)
        env.AI_ORCHESTRATOR_PROJECT = ctx.projectVault.id;

    return new Promise((resolve) => {
        const sp = buildSpawn(exe, args, { cwd: ctx.cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
        let child;
        try {
            child = spawn(sp.file, sp.argv, sp.opts);
        } catch (err) {
            return resolve(fail("other", `OMP spawn failed: ${err.message}`));
        }

        child.stdin.on("error", () => {});
        child.stdin.end(String(ctx.prompt || ""), "utf8");

        if (child.pid) {
            ctx.tracker.set({ childPid: child.pid, via: "omp" });
            ctx.tracker.step("status", `Running OMP (${selector || "default"})`);
            ctx.tracker.write(true);
        }

        let buf = "";
        let rawOut = "";
        let stderr = "";
        let sessionId = null;
        let textOut = "";
        const usage = { in: 0, cache: 0, out: 0, total: 0 };
        let costUsd = 0;
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            killTree(child);
        }, Math.max(5000, ctx.remainingMs()));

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
                ctx.tracker.set({ sessionId });
            } else if (ev.type === "tool_execution_start") {
                const tName = ev.toolName || ev.name || "tool";
                const argTxt = ev.args ? JSON.stringify(ev.args).slice(0, 140) : "";
                ctx.tracker.step("tool", argTxt ? `${tName}: ${argTxt}` : `Tool: ${tName}`, tName);
            } else if (ev.type === "message_end" && ev.message?.role === "assistant") {
                const msg = ev.message;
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
            if (buf.trim())
                handleLine(buf);

            if (timedOut)
                return resolve(fail("timeout", `OMP timed out after ${ctx.timeoutSec}s`, { raw: rawOut }));

            if (code !== 0 && !textOut) {
                const msg = (stderr || `OMP exited with code ${code}`).trim().slice(0, 500);
                const kind = /rate.?limit|quota|429|limit/i.test(msg) ? "limit" : /auth|login|unauthori|401/i.test(msg) ? "auth" : "other";
                return resolve(fail(kind, msg, { raw: rawOut }));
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

function writeVaultNote(abs, rel, header, body) {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const stamp = new Date().toISOString();
    const section = `## ${stamp}\n\n\`${header}\`\n\n${body.trim()}\n`;
    if (fs.existsSync(abs))
        fs.appendFileSync(abs, `\n\n${section}`, "utf8");
    else {
        const title = path.basename(rel, path.extname(rel));
        fs.writeFileSync(abs, `---\ntitle: ${title}\ntype: worker-output\nupdated: ${stamp.slice(0, 10)}\ntags:\n  - prism/worker\n---\n\n# ${title}\n\n${section}`, "utf8");
    }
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

const fmtTokens = (u = {}) => {
    if (u.in != null || u.out != null)
        return `tokens(in/cache/out)=${u.in || 0}/${u.cache || 0}/${u.out || 0}`;

    if (u.total)
        return `tokens(total)=${u.total}`;

    return "tokens=n/a";
};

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

    if (a.unknown) {
        process.stderr.write(`Unknown option(s): ${a.unknown.join(", ")}\n${USAGE}`);
        return 2;
    }

    let prompt = a.prompt ?? "";
    if (a["prompt-file"]) {
        try {
            prompt = fs.readFileSync(path.resolve(a["prompt-file"]), "utf8");
        } catch (e) {
            process.stderr.write(`Cannot read --prompt-file: ${e.message}\n`);
            return 2;
        }
    } else if (!prompt && a.positional.length)
        prompt = a.positional.join(" ");
    else if (!prompt || prompt === "-")
        prompt = await readStdinAll();

    prompt = String(prompt).replace(/^\uFEFF/, "").trim();
    if (!prompt) {
        process.stderr.write(`Provide --prompt, --prompt-file, or pipe the prompt on stdin.\n${USAGE}`);
        return 2;
    }

    const cwd = path.resolve(a.cwd || process.cwd());
    if (!fs.existsSync(cwd)) {
        process.stderr.write(`--cwd does not exist: ${cwd}\n`);
        return 2;
    }

    const cfg = loadConfig();
    const st = cfg.settings || DEFAULT_SETTINGS;
    const permissionMode = a["permission-mode"] || (PERMISSION_MODES.includes(st.defaultPermissionMode) ? st.defaultPermissionMode : "bypassPermissions");
    if (!PERMISSION_MODES.includes(permissionMode)) {
        process.stderr.write(`Invalid --permission-mode '${permissionMode}'. Use: ${PERMISSION_MODES.join(", ")}\n`);
        return 2;
    }

    const timeoutSec = Math.max(5, Number(a.timeout) || Number(st.defaultTimeoutSeconds) || 600);
    const t0 = Date.now();
    let categoryId = a.category || "auto";
    let autoPicked = null;
    if (categoryId === "auto") {
        autoPicked = classifyTask(prompt, cfg.categories);
        categoryId = autoPicked.category;
    }

    const promptPreview = prompt;
    const track = st.logUsage !== false;
    const resolved = resolveCandidates(cfg, categoryId, { provider: a.provider, model: a.model, effort: a.effort });
    const unknownMcps = a.mcps.filter((id) => !cfg.mcps?.[id] || cfg.mcps[id].enabled === false);
    if (unknownMcps.length)
        process.stderr.write(`[warn] --mcp ignored (not configured/enabled): ${unknownMcps.join(", ")}\n`);

    const mcpRoute = resolveMcpsForTask(cfg, categoryId, prompt, a.mcps, { forcedProvider: !!a.provider });
    if (!resolved.error && mcpRoute.override && !a.model) {
        const ov = resolveCandidates(cfg, categoryId, { provider: mcpRoute.override.provider, model: mcpRoute.override.model || undefined, effort: a.effort });
        const oc = ov.candidates?.[0];
        if (oc?.ready) {
            oc.role = "mcp";
            resolved.candidates = [oc, ...resolved.candidates.filter((x) => !(x.provider === oc.provider && x.model === oc.model))];
        }
    }

    if (resolved.error) {
        if (track)
            logUsage({ category: categoryId, status: "error", durationMs: Date.now() - t0, promptPreview });

        console.log(`[AI WORKER] status=error | category=${categoryId} | provider=none | profile=omp | model=none | session_id=none | duration=0s | tokens=n/a`);
        console.log("---");
        console.log(resolved.error);
        return 2;
    }

    const projectVault = resolveProjectVaultForCwd(cfg, cwd, a.project ? String(a.project) : undefined);
    const vault = projectVault.path;
    const note = a["vault-note"] ? String(a["vault-note"]) : "";
    const noteAbs = note ? vaultTarget(vault, note) : null;
    if (note && !noteAbs)
        process.stderr.write(`[warn] --vault-note ignored: invalid relative path.\n`);

    const directive = noteAbs
        ? `\n\n[VAULT PERSISTENCE] Save detailed findings and logs to Vault note '${note}' via bash using \`mcp__prism_vault_write\` / \`mcp__prism_vault_patch\` / \`mcp__prism_vault_append\` with \`--project "${cwd.replace(/\\/g, "/")}"\`; if unavailable, write directly to ${noteAbs}. Return only a concise structured summary (<= 20 lines) to stdout.`
        : "";
    const systemHint = String((cfg.categories[categoryId] || {}).systemHint || "").trim();
    let notesBlock = "";
    for (const n of Array.isArray(cfg.notes) ? cfg.notes : []) {
        if (!n || n.enabled === false || typeof n.content !== "string" || !n.content.trim())
            continue;

        if (n.scope !== "global" && n.scope !== categoryId)
            continue;

        const block = `### ${n.title || n.id}\n${n.content.trim()}`;
        if (notesBlock.length + block.length + 2 > 24000)
            break;

        notesBlock += (notesBlock ? "\n\n" : "") + block;
    }

    const c00 = resolved.candidates[0];
    const tracker = new RunTracker({
        id: a["run-id"] || undefined,
        swarmId: a["swarm-id"] || null,
        taskId: a["task-id"] || null,
        project: projectVault.id,
        cwd,
        category: categoryId,
        provider: c00.provider,
        profile: "omp",
        model: c00.model,
        effort: c00.effort,
        vaultNote: noteAbs ? note : null,
        promptPreview: clipText(prompt.replace(/\s+/g, " "), 240),
        prompt: prompt.slice(0, 4000),
    });

    const ctx = {
        a,
        cfg,
        cwd,
        permissionMode,
        timeoutSec,
        projectVault,
        systemHint,
        notesBlock,
        attachedMcps: mcpRoute.attachedMcps,
        mcpHintBlock: mcpRoute.attachedMcps.length ? `[ATTACHED MCPs]\n${mcpRoute.attachedMcps.map((m) => `- ${m.id}${m.usageHint ? `: ${m.usageHint}` : ""}`).join("\n")}` : "",
        prompt: prompt + directive,
        tracker,
        remainingMs: () => Math.max(1000, timeoutSec * 1000 - (Date.now() - t0)),
    };

    const attempts = [];
    let win = null;
    let used = null;
    const chain = st.autoFallback === false ? resolved.candidates.slice(0, 1) : resolved.candidates.slice(0, 2);
    const attachedIds = mcpRoute.attachedMcps.map((m) => m.id);
    for (const c of chain) {
        tracker.set({ provider: c.provider, profile: "omp", model: c.model, effort: c.effort, mcps: attachedIds, via: "omp" });
        if (attempts.length) {
            const prev = attempts[attempts.length - 1];
            process.stderr.write(`[failover] ${prev.c.provider}/${prev.c.model} failed (${prev.res.errorKind}); retrying on fallback ${c.provider}/${c.model}\n`);
            tracker.set({ fallbackUsed: true, childPid: null });
            tracker.step("status", `Retrying on fallback ${c.provider}/${c.model}`);
            tracker.write(true);
        } else
            tracker.start();

        const res = await runOmpCli(c, ctx);
        if (res.ok) {
            win = res;
            used = c;
            break;
        }

        attempts.push({ c, res });
        if (res.errorKind === "timeout")
            break;
    }

    const dur = ((Date.now() - t0) / 1000).toFixed(1);
    const last = attempts[attempts.length - 1];
    const shown = used || last.c;
    const model = win?.model || shown.model;
    const fellBack = used && attempts.length ? attempts[0].c.provider : null;
    const fallbackUsed = !!fellBack;
    const finalRes = win || last.res;
    const u = (win && win.usage) || {};
    const finalStatus = win ? "ok" : "denied";
    const failures = attempts.map(({ c, res }) => ({ c, fail: classifyFailure(res.errorKind === "timeout" ? `timeout ${res.errorMsg}` : `${res.errorMsg}`, res.errorKind === "timeout" ? 124 : 1), res }));
    const errorReason = win ? null : failures.map((f) => `${f.c.provider}/omp: ${f.fail.code} - ${f.fail.label}`).join("; ");
    const limitHit = failures.some((f) => f.fail.code === "tokens_exhausted");
    const trkStatus = win ? "ok" : attempts.some((x) => x.res.errorKind === "timeout") ? "timeout" : "error";
    tracker.finish(trkStatus, {
        model,
        via: "omp",
        tokens: win ? { in: u.in ?? u.total ?? 0, cache: u.cache || 0, out: u.out || 0 } : undefined,
        costUsd: finalRes.costUsd || 0,
        sessionId: finalRes.sessionId || tracker.d.sessionId || null,
        errorReason,
        outputText: win ? win.text || "" : String(last?.res.errorMsg || ""),
    });
    const logRun = (vaultNoteUsed) => {
        if (!track)
            return;

        logUsage({
            category: categoryId,
            provider: shown.provider,
            profile: "omp",
            model,
            status: finalStatus,
            durationMs: Date.now() - t0,
            inputTokens: u.in ?? u.total ?? 0,
            cacheReadTokens: u.cache || 0,
            outputTokens: u.out || 0,
            sessionId: finalRes.sessionId || null,
            vaultNote: vaultNoteUsed || null,
            fallbackUsed,
            costUsd: finalRes.costUsd || 0,
            errorReason,
            limitHit,
            mcps: attachedIds,
            promptPreview,
        });
    };

    if (a["raw-json"]) {
        logRun(noteAbs ? note : null);
        const rawOut = win ? win.raw : last.res.raw;
        process.stdout.write((rawOut || JSON.stringify({ ok: !!win, error: last?.res.errorMsg })) + "\n");
        return win ? 0 : 1;
    }

    const sid = (win ? win.sessionId : last.res.sessionId) || "none";
    const tokens = win ? fmtTokens(win.usage) : "tokens=n/a";
    const extras = [win ? "via=omp" : null, fellBack ? `fallback_from=${fellBack}` : null, fallbackUsed ? "fallback_used=true" : null, autoPicked ? "classified=auto" : null, attachedIds.length ? `mcps=${attachedIds.join(",")}` : null].filter(Boolean);
    const header = `[AI WORKER] status=${finalStatus} | category=${categoryId} | provider=${shown.provider} | profile=omp | model=${model} | session_id=${sid} | duration=${dur}s | ${tokens}${extras.length ? " | " + extras.join(" | ") : ""}`;

    const lines = [header];
    if (win) {
        let vaultInfo = "";
        if (noteAbs) {
            let workerWrote = false;
            try {
                workerWrote = fs.statSync(noteAbs).mtimeMs >= t0 - 1000;
            } catch {}
            try {
                if (!workerWrote)
                    writeVaultNote(noteAbs, note, header, win.text || "(empty result)");

                vaultInfo = `VAULT_NOTE: ${note} (${workerWrote ? "written by worker" : "written by runner"})`;
            } catch (e) {
                vaultInfo = `VAULT_NOTE: failed to write ${note}: ${e.message}`;
            }
        }

        logRun(noteAbs ? note : null);
        lines.push("---", win.text || "(empty result)");
        if (vaultInfo)
            lines.push("", vaultInfo);

        process.stdout.write(lines.join("\n") + "\n");
        return 0;
    }

    logRun(null);
    const f1 = failures[0];
    const det = (f) => `${f.fail.label}${f.fail.code === "provider_error" ? "" : ` — ${String(f.res.errorMsg).replace(/\s+/g, " ").slice(0, 200)}`}`;
    const header2 = `[AI WORKER] status=denied | category=${categoryId} | provider=${f1.c.provider} | profile=omp | model=${f1.c.model} | reason=${f1.fail.code}`;
    if (failures.length >= 2) {
        const f2 = failures[1];
        lines.length = 0;
        lines.push(header2, "---", `DENIED: Primary (${f1.c.provider}: ${det(f1)}) and fallback (${f2.c.provider}: ${det(f2)}) both failed.`);
    } else {
        lines.length = 0;
        lines.push(header2, "---", `DENIED: ${f1.c.provider}/omp (${f1.c.model}) failed — ${f1.fail.label}. ${String(f1.res.errorMsg).replace(/\s+/g, " ").slice(0, 300)}`, `No fallback AI is configured for "${categoryId}". Add a fallback in Prism -> Routing or switch accounts in OMP.`);
    }

    process.stdout.write(lines.join("\n") + "\n");
    return 1;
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
        (code) => process.exit(typeof code === "number" ? code : 0),
        (e) => {
            console.log(`[AI WORKER] status=error | category=unknown | provider=none | profile=omp | model=none | session_id=none | duration=0s | tokens=n/a`);
            console.log("---");
            console.log(String(e?.stack || e));
            process.exit(1);
        },
    );
}
