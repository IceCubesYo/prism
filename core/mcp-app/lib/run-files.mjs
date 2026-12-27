import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { lastSignOfLife } from "./control.mjs";
import { stateDir, writeFileAtomic } from "./files.mjs";
import { findProgram, systemProgram } from "./programs.mjs";

export const RUN_FILE_RE = /^run-[A-Za-z0-9_-]+\.json$/;
export const SWARM_FILE_RE = /^swarm-[A-Za-z0-9_-]+\.json$/;
export const STORED_PROMPT_CHARS = 8000;
export const HEARTBEAT_MS = 15 * 1000;
const OLD_STORED_PROMPT_CHARS = 4000;
const FRESH_MS = 60 * 1000;
const WATCH_MS = HEARTBEAT_MS + 5000;
const BOOT_SLACK_MS = 10 * 1000;
const START_SLACK_MS = 2000;
const LONG_ANSWER_MS = 30 * 60 * 1000;
const watched = new Map();

export function runsDir() {
    return path.join(stateDir(), "runs");
}

export function sessionsDir() {
    return path.join(runsDir(), "sessions");
}

export function recordFile(id) {
    return path.join(runsDir(), `${id}.json`);
}

export function promptFile(id) {
    return path.join(runsDir(), `${id}.prompt.txt`);
}

export function systemPromptFile(id) {
    return path.join(runsDir(), `${id}.system.txt`);
}

export function savePrompt(id, text) {
    writeFileAtomic(promptFile(id), text);
}

export function readPrompt(run) {
    try {
        return fs.readFileSync(promptFile(run.id), "utf8");
    } catch {
        const stored = String(run.prompt || "");
        return stored.length === OLD_STORED_PROMPT_CHARS || stored.length >= STORED_PROMPT_CHARS ? "" : stored;
    }
}

export function sessionIdOfFile(name) {
    return /_([A-Za-z0-9-]+)\.jsonl$/.exec(name)?.[1] || "";
}

export function indexSessions(dir = sessionsDir()) {
    const files = new Map();
    let names = [];
    try {
        names = fs.readdirSync(dir);
    } catch {
        return files;
    }

    for (const name of names) {
        const id = sessionIdOfFile(name);
        if (id)
            files.set(id, path.join(dir, name));
    }

    return files;
}

export function isPidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0)
        return false;

    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code === "EPERM";
    }
}

export function sessionIdsOf(run) {
    return [...(run?.sessionIds || []), run?.sessionId].filter(Boolean);
}

function lastSessionActivity(run) {
    const ids = [...new Set(sessionIdsOf(run))];
    if (!ids.length)
        return 0;

    const files = indexSessions();
    const written = [run.sessionFile, ...ids.map((id) => files.get(id))].filter(Boolean).map((file) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0);
    return Math.max(0, ...written, ...ids.map(lastSignOfLife));
}

export function hasFreshHeartbeat(record) {
    return Date.now() - (Date.parse(record.updatedAt || record.startedAt) || 0) <= FRESH_MS;
}

export function hasActiveSession(run) {
    return Date.now() - lastSessionActivity(run) <= FRESH_MS;
}

export function mayStillWrite(run) {
    if (!run)
        return false;

    if (!sessionIdsOf(run).length)
        return run.status === "running" && isPidAlive(run.childPid);

    const quietMs = Date.now() - lastSessionActivity(run);
    return quietMs <= FRESH_MS || (isPidAlive(run.childPid) && quietMs <= LONG_ANSWER_MS);
}

export function runLiveness(record) {
    if (![record.pid, record.childPid, record.launcherPid].some(isPidAlive))
        return "dead";

    const reported = Date.parse(record.updatedAt || record.startedAt) || 0;
    const beat = isPidAlive(record.childPid) ? Math.max(reported, lastSessionActivity(record)) : reported;
    if (beat < Date.now() - os.uptime() * 1000 - BOOT_SLACK_MS)
        return "dead";

    if (Date.now() - beat <= FRESH_MS) {
        watched.delete(record.id);
        return "live";
    }

    if (record.status === "running" && !sessionIdsOf(record).length && isPidAlive(record.childPid))
        return "unproven";

    const seen = watched.get(record.id);
    if (seen?.beat !== beat) {
        watched.set(record.id, { beat, since: performance.now() });
        return "unsure";
    }

    return performance.now() - seen.since > WATCH_MS ? "dead" : "unsure";
}

function runQuery(file, args) {
    return new Promise((resolve) => execFile(file, args, { windowsHide: true, timeout: 10000 }, (error, stdout) => resolve(error ? "" : stdout.trim())));
}

async function processStartedAt(pid) {
    if (process.platform === "win32") {
        const powershell = path.join(path.dirname(systemProgram("x")), "WindowsPowerShell", "v1.0", "powershell.exe");
        return Date.parse(await runQuery(powershell, ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`])) || 0;
    }

    return Date.parse(await runQuery(findProgram("ps"), ["-o", "lstart=", "-p", String(pid)])) || 0;
}

export async function isAgentProcess(run) {
    const startedAt = isPidAlive(run.childPid) ? await processStartedAt(run.childPid) : 0;
    return startedAt > 0 && startedAt <= Date.parse(run.updatedAt) + START_SLACK_MS;
}

async function waitForExit(pid, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (isPidAlive(pid) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 40));
    }
}

function signalGroup(pid, signal) {
    for (const target of [-pid, pid]) {
        try {
            process.kill(target, signal);
        } catch {}
    }
}

export async function killTree(pid) {
    if (!isPidAlive(pid))
        return;

    if (process.platform === "win32") {
        await new Promise((resolve) => execFile(systemProgram("taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 8000 }, resolve));
        await waitForExit(pid, 3000);
        return;
    }

    signalGroup(pid, "SIGTERM");
    await waitForExit(pid, 3000);
    signalGroup(pid, "SIGKILL");
    await waitForExit(pid, 1000);
}
