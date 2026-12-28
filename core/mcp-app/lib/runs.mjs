import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { NO_REPLY_MESSAGE, sendControl } from "./control.mjs";
import { readJson, writeJsonAtomic } from "./files.mjs";
import { clipText, followJournal, followSession, getOmpSubagentDetail, locateOmpRun, scanOmpSubagents } from "./omp-runs.mjs";
import { removeRuns } from "./run-cleanup.mjs";
import { hasActiveSession, hasFreshHeartbeat, indexSessions, isAgentProcess, isPidAlive, killTree, mayStillWrite, promptFile, readPrompt, recordFile, RUN_FILE_RE, runLiveness, runsDir, savePrompt, STORED_PROMPT_CHARS, SWARM_FILE_RE } from "./run-files.mjs";
import { readSessionChanges, readWorktreeChanges } from "./changes.mjs";
import { appendUsageEntry, loadConfig } from "./store.mjs";
import { readTranscript } from "./transcript.mjs";
import { applyWorktree, discardWorktree, finishWorktree, readWorktree, sweepWorktrees, worktreeSummary } from "./worktree.mjs";

export const RUN_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;
const FAILED = new Set(["error", "denied", "timeout", "stopped"]);
const HEAL_GRACE_MS = 4000;
const QUIET_SESSION_MS = 2 * 60 * 1000;
const LIVENESS_POLL_MS = 250;
const ORPHAN_EXIT_MS = 5000;
const launchedPids = new Map();
let sweeping = null;

export function emptyRuns() {
    return { activeCount: 0, counts: { all: 0, running: 0, ok: 0, failed: 0, swarms: 0 }, swarms: [], runs: [] };
}

function timeOf(value) {
    return Date.parse(value || "") || 0;
}

function checkId(id) {
    const text = String(id ?? "");
    if (!RUN_ID_RE.test(text))
        throw new Error(`Invalid run id: ${text.slice(0, 80)}`);

    return text;
}

function withPrefix(id, prefix) {
    return id.startsWith(prefix) ? id : `${prefix}${id}`;
}

function sweepInBackground() {
    sweeping ||= sweepWorktrees().catch((error) => console.error("[ai-hub:runs] worktree cleanup failed:", error.message)).finally(() => {
        sweeping = null;
    });
}

function closeRecord(run, status, action) {
    const now = new Date().toISOString();
    run.status = status;
    run.endedAt = now;
    run.updatedAt = now;
    run.durationMs = Math.max(0, Date.parse(now) - timeOf(run.startedAt || now));
    run.currentAction = action;
}

function healRun(run) {
    if (run.status !== "running" || runLiveness(run) !== "dead")
        return run;

    const quietSince = timeOf(run.updatedAt || run.startedAt);
    if (Date.now() - quietSince <= HEAL_GRACE_MS)
        return run;

    closeRecord(run, "stopped", "The worker process ended without reporting back");
    run.endedAt = new Date(quietSince).toISOString();
    run.durationMs = Math.max(0, quietSince - timeOf(run.startedAt));
    run.errorReason ||= "The worker process ended without reporting back.";
    writeJsonAtomic(recordFile(run.id), run);
    return run;
}

function readRecords(pattern) {
    let names = [];
    try {
        names = fs.readdirSync(runsDir());
    } catch {
        return [];
    }

    return names.filter((name) => pattern.test(name)).map((name) => readJson(path.join(runsDir(), name))).filter((record) => record?.id);
}

function healSwarm(swarm, members) {
    if (swarm.status !== "running" || runLiveness(swarm) !== "dead" || members.some((run) => run.status === "running"))
        return;

    const okCount = members.filter((run) => run.status === "ok").length;
    const endedAt = Math.max(0, ...members.map((run) => timeOf(run.endedAt))) || timeOf(swarm.updatedAt);
    swarm.status = members.length && okCount === members.length ? "ok" : okCount ? "partial" : "stopped";
    swarm.endedAt = new Date(endedAt).toISOString();
    swarm.durationMs = Math.max(0, endedAt - timeOf(swarm.startedAt));
    writeJsonAtomic(recordFile(swarm.id), swarm);
}

function workerSession(run, sessions) {
    const file = run.sessionFile || sessions.get(run.sessionId);
    return file && fs.existsSync(file) ? file : "";
}

function hasSessionChanges(file) {
    return followJournal(file.slice(0, -".jsonl".length)).size > 0 || followSession(file)?.data.editDiffs > 0;
}

function describeWorker(run, sessions) {
    const running = run.status === "running";
    const worktree = readWorktree(run.id);
    const sessionFile = workerSession(run, sessions);
    return {
        ...run,
        source: "worker",
        canStop: running || (isPidAlive(run.childPid) && hasActiveSession(run)),
        canMessage: running && Boolean(run.sessionId),
        canRetry: !running && (fs.existsSync(promptFile(run.id)) || Boolean(readPrompt(run))),
        hasTranscript: Boolean(sessionFile),
        hasChanges: worktree ? worktree.changed.length > 0 && worktree.state !== "discarded" : Boolean(sessionFile) && hasSessionChanges(sessionFile),
        fallbackFrom: run.fallbackFrom || [],
        worktree: worktreeSummary(worktree),
    };
}

function summarizeRun({ prompt, outputTail, steps = [], requested, sessionIds, launcherPid, ...run }) {
    return { ...run, stepCount: steps.length, lastSteps: steps.slice(-3) };
}

function newestFirst(a, b) {
    return (b.status === "running") - (a.status === "running") || timeOf(b.startedAt) - timeOf(a.startedAt);
}

function countRuns(runs, swarms) {
    const count = (matches) => runs.filter(matches).length;
    return { all: runs.length, running: count((run) => run.status === "running"), ok: count((run) => run.status === "ok"), failed: count((run) => FAILED.has(run.status)), swarms: swarms.length };
}

export function listRuns({ project, status, limit = 60 } = {}) {
    const records = readRecords(RUN_FILE_RE).map(healRun);
    const swarmRecords = readRecords(SWARM_FILE_RE);
    for (const swarm of swarmRecords) {
        healSwarm(swarm, records.filter((run) => run.swarmId === swarm.id));
    }

    const inProject = (record) => !project || record.project === project;
    const sessions = indexSessions();
    const workers = records.filter(inProject).map((run) => describeWorker(run, sessions));
    if (workers.some((run) => run.status !== "running" && run.worktree?.state === "active"))
        sweepInBackground();

    const omp = scanOmpSubagents({ project, cfg: loadConfig() });
    const runs = [...workers, ...omp.runs].sort(newestFirst);
    const swarms = [...swarmRecords.filter(inProject).map((swarm) => ({ ...swarm, source: "worker" })), ...omp.swarms].sort(newestFirst);
    const counts = countRuns(runs, swarms);
    const shown = !status || status === "all" ? runs : runs.filter((run) => (status === "failed" ? FAILED.has(run.status) : run.status === status));
    const count = Math.max(1, Math.min(Number(limit) || 60, 500));
    return { activeCount: counts.running, counts, swarms, runs: shown.slice(0, count).map(summarizeRun) };
}

function assertProject(record, project, label) {
    if (project && record.project && record.project !== project)
        throw new Error(`${label} belongs to another project.`);
}

function isOmpRun(id) {
    return id.startsWith("omp-");
}

function readWorkerRun(id, project) {
    const run = readJson(recordFile(withPrefix(id, "run-")));
    if (!run)
        throw new Error(`Run not found: ${id}`);

    assertProject(run, project, `Run "${id}"`);
    return healRun(run);
}

export function getRunDetail(id, { project } = {}) {
    const safe = checkId(id);
    if (isOmpRun(safe))
        return getOmpSubagentDetail(safe, { project, cfg: loadConfig() });

    return describeWorker(readWorkerRun(safe, project), indexSessions());
}

export function getRunPrompt(id, { project } = {}) {
    const run = getRunDetail(id, { project });
    const prompt = run.source === "omp" ? locateOmpRun(run.id, loadConfig()).reader.data.prompt : readPrompt(run);
    if (!prompt)
        throw new Error("The full prompt of this run was not kept.");

    return { id: run.id, prompt, category: run.category, effort: run.effort, taskId: run.taskId };
}

export function getRunTranscript(id, { project, limit } = {}) {
    const run = getRunDetail(id, { project });
    const file = run.source === "omp" ? locateOmpRun(run.id, loadConfig()).file : workerSession(run, indexSessions());
    if (!file)
        throw new Error("This run has no transcript.");

    return { id: run.id, ...readTranscript(file, { limit }) };
}

export function getRunChanges(id, { project } = {}) {
    const run = getRunDetail(id, { project });
    const describe = (changes) => ({ id: run.id, ...changes, worktree: run.worktree });
    const worktree = run.source === "worker" ? readWorktree(run.id) : null;
    if (worktree)
        return describe(readWorktreeChanges(worktree));

    const root = run.cwd || "";
    if (run.source === "omp") {
        const { file, folder } = locateOmpRun(run.id, loadConfig());
        return describe(readSessionChanges({ folder, agent: run.taskId, sessionFile: file, root }));
    }

    const sessionFile = workerSession(run, indexSessions());
    if (!sessionFile)
        return describe({ kind: "none", files: [], diff: "", truncated: false, note: "This run has no saved session, so its changes are unknown." });

    return describe(readSessionChanges({ folder: sessionFile.slice(0, -".jsonl".length), sessionFile, root }));
}

function logStoppedRun(run, cfg) {
    if (cfg.settings.logUsage === false)
        return;

    appendUsageEntry({ project: run.project, category: run.category, provider: run.provider, profile: run.profile, model: run.model, executionMode: "omp", status: "stopped", durationMs: run.durationMs, inputTokens: run.tokens?.in || 0, cacheReadTokens: run.tokens?.cache || 0, outputTokens: run.tokens?.out || 0, costUsd: run.costUsd || 0, sessionId: run.sessionId, limitHit: false, abandoned: [], fallbackUsed: run.fallbackUsed === true, mcps: run.mcps || [], promptPreview: clipText(run.promptPreview, 120) });
}

async function isStillOurs(id) {
    for (;;) {
        const record = readJson(recordFile(id));
        const liveness = record ? runLiveness(record) : "dead";
        if (liveness === "unproven")
            return isAgentProcess(record);

        if (liveness !== "unsure")
            return liveness === "live";

        await new Promise((resolve) => setTimeout(resolve, LIVENESS_POLL_MS));
    }
}

async function stopOrphan(run) {
    if (run.sessionId)
        await sendControl({ op: "stop", sessionId: run.sessionId });

    const deadline = Date.now() + (run.sessionId ? ORPHAN_EXIT_MS : 0);
    while (isPidAlive(run.childPid) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, LIVENESS_POLL_MS));
    }

    await killTree(run.childPid);
}

async function stopWorker(run, cfg) {
    const launched = launchedPids.get(run.id);
    await killTree(launched);
    const isOurs = await isStillOurs(run.id);
    if (isOurs && hasFreshHeartbeat(readJson(recordFile(run.id)) || run)) {
        await killTree(run.pid);
        await killTree(run.childPid);
    } else if (isOurs)
        await stopOrphan(run);

    const latest = { ...run, ...readJson(recordFile(run.id)) };
    if (latest.status === "running" || latest.status === "stopped") {
        closeRecord(latest, "stopped", "Stopped by you");
        latest.errorReason = null;
        latest.steps = [...(latest.steps || []), { ts: latest.endedAt, kind: "status", tool: "", summary: "Stopped by you" }];
        writeJsonAtomic(recordFile(run.id), latest);
        logStoppedRun(latest, cfg);
    }

    if (!isPidAlive(run.childPid) || (!isOurs && !mayStillWrite(latest)))
        await finishWorktree(run.id);

    return isOurs || launched !== undefined;
}

function describeSilence(run) {
    const quietMs = Date.now() - timeOf(run.updatedAt);
    if (quietMs < QUIET_SESSION_MS)
        return `${NO_REPLY_MESSAGE} Its session was active a moment ago, so it may be running without Prism's OMP extension. Try again or use its OMP pane.`;

    return `${NO_REPLY_MESSAGE} Nothing happened in its session for ${Math.round(quietMs / 60000)} minutes, so the session is probably gone.`;
}

async function controlRun(run, op, text = "") {
    const reply = await sendControl({ op, sessionId: run.sessionId, text });
    if (!reply.ok)
        throw new Error(reply.noReply ? describeSilence(run) : reply.message || "The agent refused the request.");

    return reply;
}

export async function stopRun(id, { project } = {}) {
    const run = getRunDetail(id, { project });
    if (!run.canStop)
        return { ...summarizeRun(run), message: "This run has already ended." };

    const wasRunning = run.source === "omp" ? await controlRun(run, "stop") : await stopWorker(readWorkerRun(run.id, project), loadConfig());
    const name = run.taskId || run.id;
    return { ...summarizeRun(getRunDetail(run.id)), message: wasRunning ? `Stopped ${name}.` : `The process of ${name} was already gone. The run is closed now.` };
}

function countRunsText(count) {
    return count === 1 ? "1 run" : `${count} runs`;
}

async function stopOmpSwarm(id, project) {
    const { runs, swarms } = scanOmpSubagents({ project, cfg: loadConfig() });
    if (!swarms.some((swarm) => swarm.id === id))
        throw new Error(`Swarm not found: ${id}`);

    const members = runs.filter((run) => run.swarmId === id && run.status === "running");
    const results = await Promise.allSettled(members.map((run) => controlRun(run, "stop")));
    const failures = results.flatMap((result, index) => (result.status === "rejected" ? [`${members[index].taskId}: ${result.reason.message}`] : []));
    const stoppedCount = members.length - failures.length;
    if (failures.length)
        throw new Error(`Stopped ${stoppedCount} of ${countRunsText(members.length)}. ${failures.join(" ")}`);

    return { swarmId: id, stoppedCount };
}

export async function stopSwarm(id, { project } = {}) {
    const safe = checkId(id);
    if (isOmpRun(safe))
        return stopOmpSwarm(safe, project);

    const swarm = readJson(recordFile(withPrefix(safe, "swarm-")));
    if (!swarm)
        throw new Error(`Swarm not found: ${safe}`);

    assertProject(swarm, project, `Swarm "${safe}"`);
    const members = readRecords(RUN_FILE_RE).filter((run) => run.swarmId === swarm.id && run.status === "running");
    if (swarm.status === "running" && (await isStillOurs(swarm.id)))
        await killTree(swarm.pid);

    const cfg = loadConfig();
    await Promise.all(members.map((run) => stopWorker(run, cfg)));
    if (swarm.status === "running") {
        closeRecord(swarm, "stopped", "Stopped by you");
        writeJsonAtomic(recordFile(swarm.id), swarm);
    }

    return { swarmId: swarm.id, stoppedCount: members.length };
}

export async function messageRun(id, text, { project } = {}) {
    const run = getRunDetail(id, { project });
    if (!String(text || "").trim())
        throw new Error("Write a message first.");

    if (run.status !== "running")
        throw new Error("This agent has finished, so it cannot receive messages. Retry it with a new prompt instead.");

    if (!run.canMessage)
        throw new Error("This agent is still starting. Try again in a moment.");

    await controlRun(run, "message", String(text));
    return { ...summarizeRun(run), message: `Message sent to ${run.taskId || run.id}.` };
}

function findWorkerScript(pluginRoot) {
    const candidates = [path.join(pluginRoot, "core", "skills", "prism", "scripts", "run-worker.mjs"), path.join(pluginRoot, "skills", "prism", "scripts", "run-worker.mjs")];
    const script = candidates.find((file) => fs.existsSync(file));
    if (!script)
        throw new Error("run-worker.mjs not found in the plugin");

    return script;
}

function workerArguments(runId, options) {
    const { requested = {} } = options;
    const values = { "--run-id": runId, "--prompt-file": promptFile(runId), "--cwd": options.cwd, "--category": options.category, "--provider": requested.provider, "--model": requested.model, "--effort": options.effort, "--project": options.project, "--task-id": options.taskId, "--vault-note": options.vaultNote, "--timeout": requested.timeout, "--permission-mode": requested.permissionMode };
    const args = Object.entries(values).filter(([, value]) => value).flatMap(([flag, value]) => [flag, String(value)]);
    for (const mcp of requested.mcps || []) {
        args.push("--mcp", mcp);
    }

    for (const dir of requested.addDirs || []) {
        args.push("--add-dir", dir);
    }

    if (options.worktree)
        args.push("--worktree");

    return args;
}

function seedRecord(runId, prompt, options) {
    const now = new Date().toISOString();
    const { requested = {} } = options;
    return {
        id: runId,
        swarmId: null,
        taskId: options.taskId || null,
        pid: null,
        childPid: null,
        launcherPid: process.pid,
        status: "running",
        project: options.project || null,
        cwd: options.cwd,
        category: options.category || "auto",
        provider: requested.provider || null,
        profile: null,
        model: requested.model || null,
        effort: options.effort || null,
        via: null,
        mcps: requested.mcps || [],
        requested,
        vaultNote: options.vaultNote || null,
        promptPreview: clipText(prompt, 240),
        prompt: prompt.slice(0, STORED_PROMPT_CHARS),
        startedAt: now,
        updatedAt: now,
        endedAt: null,
        durationMs: 0,
        sessionId: null,
        tokens: { in: 0, cache: 0, out: 0 },
        costUsd: 0,
        fallbackUsed: false,
        fallbackFrom: [],
        errorReason: null,
        currentAction: "Starting worker…",
        steps: [],
        outputTail: "",
    };
}

function reportFailedStart(runId) {
    const run = readJson(recordFile(runId));
    if (run?.status !== "running" || !run.launcherPid)
        return;

    closeRecord(run, "error", "The worker process could not start");
    run.errorReason = "The worker process could not start.";
    writeJsonAtomic(recordFile(runId), run);
}

function startWorker(pluginRoot, prompt, options) {
    const script = findWorkerScript(pluginRoot);
    const cwd = path.resolve(options.cwd || process.cwd());
    if (!fs.existsSync(cwd))
        throw new Error(`The folder ${cwd} no longer exists.`);

    const settings = { ...options, cwd };
    const runId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    savePrompt(runId, prompt);
    writeJsonAtomic(recordFile(runId), seedRecord(runId, prompt, settings));
    const child = spawn(process.execPath, [script, ...workerArguments(runId, settings)], { detached: true, windowsHide: true, stdio: "ignore", cwd });
    launchedPids.set(runId, child.pid);
    child.on("error", () => reportFailedStart(runId));
    child.on("exit", () => {
        launchedPids.delete(runId);
        reportFailedStart(runId);
    });
    child.unref();
    return { runId, pid: child.pid };
}

export function launchWorkerRun(pluginRoot, { prompt, category, provider, model, effort, cwd, project, taskId, mcps = [], vaultNote, worktree = false }) {
    if (!String(prompt || "").trim())
        throw new Error("prompt is required");

    return startWorker(pluginRoot, String(prompt), { category, effort, cwd, project, taskId, vaultNote, worktree, requested: { provider, model, mcps } });
}

export async function retryRun(pluginRoot, id, { project, prompt, category, effort, worktree } = {}) {
    const run = getRunDetail(id, { project });
    if (run.status === "running")
        throw new Error("This run is still working. Stop it before you retry it.");

    const context = run.source === "omp" ? locateOmpRun(run.id, loadConfig()).reader.data.context : "";
    const text = String(prompt || "").trim() ? String(prompt) : getRunPrompt(run.id).prompt;
    const original = run.requested || { mcps: run.mcps };
    const rerouted = Boolean(category) && category !== run.category;
    const requested = rerouted ? { ...original, provider: undefined, model: undefined } : original;
    const fullPrompt = context ? `${text}\n\n# Shared context from the original task\n\n${context}` : text;
    return startWorker(pluginRoot, fullPrompt, { category: category || run.category, effort: effort || run.effort, cwd: run.cwd, project: run.project, taskId: run.taskId, vaultNote: run.vaultNote, worktree: worktree ?? Boolean(run.worktree), requested });
}

function requireWorker(id, project) {
    const run = getRunDetail(id, { project });
    if (run.source === "omp")
        throw new Error("This agent worked directly in your checkout, so there is nothing to apply or discard.");

    return run;
}

export async function applyRun(id, { project } = {}) {
    const run = requireWorker(id, project);
    const worktree = await applyWorktree(run.id);
    return { ...summarizeRun(run), worktree, message: worktree.message };
}

export async function discardRun(id, { project } = {}) {
    const run = requireWorker(id, project);
    const worktree = await discardWorktree(run.id);
    return { ...summarizeRun(run), worktree, hasChanges: false, message: worktree.message };
}

export async function clearFinishedRuns({ project } = {}) {
    const inProject = (record) => !project || record.project === project;
    const records = readRecords(RUN_FILE_RE).map(healRun);
    const finished = records.filter((run) => run.status !== "running" && inProject(run));
    const live = new Set(records.filter((run) => run.status === "running").map((run) => run.swarmId));
    const swarms = readRecords(SWARM_FILE_RE).filter((swarm) => swarm.status !== "running" && !live.has(swarm.id) && inProject(swarm));
    const kept = await removeRuns(finished);
    const keptSwarms = new Set(kept.map((run) => run.swarmId));
    const removedSwarms = swarms.filter((swarm) => !keptSwarms.has(swarm.id));
    for (const swarm of removedSwarms) {
        fs.rmSync(recordFile(swarm.id), { force: true });
    }

    return { removedRuns: finished.length - kept.length, removedSwarms: removedSwarms.length, keptRuns: kept.length, heldFolders: kept.map((run) => run.heldFolder).filter(Boolean) };
}
