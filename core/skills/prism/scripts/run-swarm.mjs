import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HEARTBEAT_MS, pruneRuns, recordFile, sweepWorktrees, writeJsonAtomic } from "../../../mcp-app/dist/shared.mjs";
import { loadConfig, resolveWorkerProject, spawnCapture } from "./run-worker.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(HERE, "run-worker.mjs");
const USAGE = `Usage: node run-swarm.mjs --manifest <path.json> [--max-concurrency <N=settings.defaultConcurrency|4>] [--output-log <path>] [--summary-lines <N=12>] [--default-timeout <sec=600>] [--worktree]`;

function parseArgs(argv) {
    const a = {};
    for (let i = 0; i < argv.length; i++) {
        if (!argv[i].startsWith("--")) continue;
        let k = argv[i].slice(2);
        let v;
        const eq = k.indexOf("=");
        if (eq >= 0) {
            v = k.slice(eq + 1);
            k = k.slice(0, eq);
        } else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) v = argv[++i];
        else v = "true";
        a[k] = v;
    }

    return a;
}

function parseHeader(stdout) {
    const m = stdout.match(/^\[AI WORKER\] (.+)$/m);
    const h = {};
    if (!m) return h;
    for (const part of m[1].split(" | ")) {
        const eq = part.indexOf("=");
        if (eq > 0) h[part.slice(0, eq).replace(/\(.*\)$/, "")] = part.slice(eq + 1).trim();
    }

    return h;
}

function parseBody(stdout) {
    const i = stdout.indexOf("\n---\n");
    return (i >= 0 ? stdout.slice(i + 5) : stdout).trim();
}

const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const clip = (text, lines, chars = 1800) => {
    const l = text.split(/\r?\n/);
    let out = l.slice(0, lines).join("\n");
    if (out.length > chars) out = out.slice(0, chars) + " …";
    return l.length > lines || out.endsWith("…") ? `${out}\n…(truncated; see --output-log / vault note)` : out;
};

async function main() {
    const a = parseArgs(process.argv.slice(2));
    if (a.help || !a.manifest) {
        process.stdout.write(USAGE + "\n");
        return a.help ? 0 : 2;
    }

    let manifest;
    try {
        manifest = JSON.parse(fs.readFileSync(path.resolve(a.manifest), "utf8").replace(/^﻿/, ""));
    } catch (e) {
        process.stderr.write(`Cannot read manifest: ${e.message}\n`);
        return 2;
    }

    const tasks = Array.isArray(manifest) ? manifest : Array.isArray(manifest?.tasks) ? manifest.tasks : null;
    if (!tasks) {
        process.stderr.write("Manifest must be a JSON array of tasks or an object with a 'tasks' array.\n");
        return 2;
    }

    if (!tasks.length) {
        process.stdout.write("[AI SWARM] No tasks in manifest.\n");
        return 0;
    }

    const settings = loadConfig().settings || {};
    const concurrency = Math.max(1, Math.min(32, parseInt(a["max-concurrency"], 10) || parseInt(settings.defaultConcurrency, 10) || 4));
    const summaryLines = Math.max(1, parseInt(a["summary-lines"], 10) || 12);
    const defTimeout = Math.max(5, parseInt(a["default-timeout"], 10) || parseInt(settings.defaultTimeoutSeconds, 10) || 600);

    const swarmId = "swarm-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
    const title = String((!Array.isArray(manifest) && (manifest?.title || manifest?.name)) || path.basename(a.manifest, path.extname(a.manifest)));
    const taskIds = tasks.map((t, i) => String(t?.id || `worker-${i + 1}`));
    const runIds = tasks.map((_, i) => `run-${swarmId.slice(6)}-${i + 1}`);
    const swarmCwd = path.resolve(tasks.map((t) => t?.cwd ?? t?.workingDir).find(Boolean) || process.cwd());
    const swarmProject = resolveWorkerProject(loadConfig(), swarmCwd, tasks.find((t) => t?.project)?.project).id;
    const useWorktrees = a.worktree !== undefined && a.worktree !== "false";
    const startedAt = new Date().toISOString();
    const swarmFile = recordFile(swarmId);
    const t00 = Date.now();
    let swarmEnd = null;
    const writeSwarm = (status = "running") => {
        try {
            writeJsonAtomic(swarmFile, {
                id: swarmId,
                title,
                project: swarmProject,
                cwd: swarmCwd,
                pid: process.pid,
                concurrency,
                totalTasks: tasks.length,
                taskIds,
                runIds,
                status,
                startedAt,
                updatedAt: new Date().toISOString(),
                endedAt: status === "running" ? null : swarmEnd?.endedAt || new Date().toISOString(),
                durationMs: Date.now() - t00,
            });
        } catch {}
    };
    const onSignal = (sig) => {
        swarmEnd = { endedAt: new Date().toISOString() };
        writeSwarm("stopped");
        process.exit(sig === "SIGINT" ? 130 : 143);
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    writeSwarm("running");
    const heartbeat = setInterval(() => writeSwarm("running"), HEARTBEAT_MS);
    heartbeat.unref();
    void pruneRuns().catch((error) => process.stderr.write(`[warn] Old runs could not be cleaned up: ${error.message}\n`));
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-hub-swarm-"));
    const t0 = Date.now();

    const results = new Array(tasks.length);
    const runTask = async (task, idx) => {
        const id = String(task.id || `worker-${idx + 1}`);
        const started = Date.now();
        const args = [WORKER];
        try {
            let promptFile = task.promptFile || task.prompt_file;
            if (!promptFile) {
                if (!task.prompt) throw new Error("task is missing 'prompt' or 'promptFile'");
                promptFile = path.join(tmpDir, `${idx}.prompt.txt`);
                fs.writeFileSync(promptFile, String(task.prompt), "utf8");
            }

            const timeout = Number(task.timeout ?? task.timeoutSeconds) || defTimeout;
            args.push("--prompt-file", path.resolve(promptFile), "--timeout", String(timeout));
            const opt = (flag, v) => v !== undefined && v !== null && v !== "" && args.push(flag, String(v));
            opt("--category", task.category || "auto");
            opt("--provider", task.provider);
            opt("--profile", task.profile ?? task.account);
            opt("--model", task.model);
            opt("--effort", task.effort);
            opt("--cwd", task.cwd ?? task.workingDir);
            opt("--permission-mode", task.permissionMode);
            opt("--resume", task.resume);
            opt("--vault-note", task.vaultNote);
            opt("--project", task.project);
            args.push("--swarm-id", swarmId, "--task-id", id, "--run-id", runIds[idx]);
            if (task.worktree ?? useWorktrees) args.push("--worktree");
            for (const m of [].concat(task.mcps ?? task.mcp ?? [])) {
                opt("--mcp", m);
            }
            for (const d of [].concat(task.addDirs ?? task.addDir ?? [])) {
                opt("--add-dir", d);
            }
            const r = await spawnCapture(process.execPath, args, { cwd: process.cwd(), env: process.env, timeoutMs: (timeout + 20) * 1000 });
            const header = parseHeader(r.stdout);
            results[idx] = {
                id,
                header,
                body: parseBody(r.stdout) || r.stderr.trim(),
                code: r.code,
                status: header.status || (r.timedOut ? "timeout" : "error"),
                wall: ((Date.now() - started) / 1000).toFixed(1),
            };
        } catch (e) {
            results[idx] = { id, header: {}, body: String(e.message || e), code: 2, status: "error", wall: ((Date.now() - started) / 1000).toFixed(1) };
        }

        writeSwarm("running");
    };

    let next = 0;
    const lanes = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
        while (next < tasks.length) {
            const i = next++;
            await runTask(tasks[i], i);
        }
    });
    await Promise.all(lanes);
    try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}

    const total = ((Date.now() - t0) / 1000).toFixed(1);
    const ok = results.filter((r) => r.status === "ok").length;
    swarmEnd = { endedAt: new Date().toISOString() };
    clearInterval(heartbeat);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    writeSwarm(ok === results.length ? "ok" : ok > 0 ? "partial" : "error");
    const out = [];
    out.push(`[AI SWARM] total=${results.length} | ok=${ok} | failed=${results.length - ok} | concurrency=${concurrency} | duration=${total}s`);
    out.push("");
    out.push("| # | id | status | category | provider/profile | model | duration | tokens | session_id |");
    out.push("|---|----|--------|----------|------------------|-------|----------|--------|------------|");
    results.forEach((r, i) => {
        const h = r.header;
        const tokenKey = Object.keys(h).find((k) => k === "tokens") ? h.tokens : "n/a";
        out.push(`| ${i + 1} | ${cell(r.id)} | ${cell(r.status)} | ${cell(h.category || "-")} | ${cell(`${h.provider || "-"}/${h.profile || "-"}`)} | ${cell(h.model || "-")} | ${cell(h.duration || r.wall + "s")} | ${cell(tokenKey)} | ${cell((h.session_id || "none").slice(0, 8))} |`);
    });
    out.push("");
    for (const r of results) {
        out.push(`### ${r.id} (${r.status})`, clip(r.body || "(no output)", summaryLines), "");
    }

    const text = out.join("\n").trimEnd() + "\n";
    process.stdout.write(text);

    if (a["output-log"]) {
        try {
            const full = [text, "\n\n---\n# Full worker outputs\n"];
            for (const r of results) {
                full.push(`\n## ${r.id} (${r.status})\n\n${r.body}\n`);
            }
            fs.mkdirSync(path.dirname(path.resolve(a["output-log"])), { recursive: true });
            fs.writeFileSync(path.resolve(a["output-log"]), full.join(""), "utf8");
        } catch (e) {
            process.stderr.write(`Could not write --output-log: ${e.message}\n`);
        }
    }

    await sweepWorktrees();
    return ok === results.length ? 0 : 1;
}

main().then(
    (code) => {
        process.exitCode = code;
    },
    (e) => {
        process.stderr.write(String(e?.stack || e) + "\n");
        process.exitCode = 1;
    },
);
