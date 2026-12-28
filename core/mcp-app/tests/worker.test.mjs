import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { pause, withLock } from "../lib/files.mjs";
import { markLimited } from "../lib/health.mjs";
import { pruneRuns } from "../lib/run-cleanup.mjs";
import { isPidAlive } from "../lib/run-files.mjs";
import { createWorktree, patchFile, readWorktree, sweepWorktrees } from "../lib/worktree.mjs";
import { applyRun, clearFinishedRuns, discardRun, getRunChanges, getRunDetail, getRunPrompt, getRunTranscript, launchWorkerRun, listRuns, retryRun, stopRun, stopSwarm } from "../lib/runs.mjs";
import { assertNoLeftovers, assistant, childSession, createRepository, fakeOmpCalls, installFakeOmp, isolateHome, jsonLines, planFakeOmp, pluginRoot, put, removeHome, scriptsDir, snapshotFolder } from "./run-fixtures.mjs";

const home = isolateHome("worker");
const runsFolder = path.join(home.state, "runs");
const configFile = path.join(home.state, "config.json");
const route = (model) => ({ provider: "mock", profile: "omp", model });
const limitText = "429 You have hit your usage limit. Try again in 2 hours.";
const realUptime = os.uptime;
let repo = "";
let repoCount = 0;

function config(settings = {}) {
    return { version: 5.2, settings: { autoFallback: true, ...settings }, vault: { activeProject: "somewhere-else", projects: { "somewhere-else": { name: "Somewhere else", workspacePath: path.join(home.work, "other") } } }, categories: { coding: { primary: route("atlas"), fallback: route("borealis"), effort: "deep" }, reading: { primary: route("mini"), fallback: null, effort: "fast" }, design: { primary: route(""), fallback: route("borealis"), effort: "fast" }, writing: { primary: null, fallback: null, effort: "deep" } }, mcps: { tracker: { id: "tracker", enabled: true, categories: [] } }, notes: [{ id: "tabs", title: "Tabs", scope: "global", enabled: true, content: "Never use tabs." }] };
}

before(() => {
    installFakeOmp(home);
    os.uptime = () => 24 * 60 * 60;
});

beforeEach(async () => {
    fs.rmSync(runsFolder, { recursive: true, force: true });
    fs.rmSync(path.join(home.state, "route-health.json"), { force: true });
    fs.rmSync(path.join(home.state, "usage.jsonl"), { force: true });
    put(configFile, JSON.stringify(config()));
    planFakeOmp({ "*": { text: "done" } });
    repo = createRepository(path.join(home.work, `shop-${++repoCount}`), { "cart.txt": "one\ntwo\nthree\n" });
});

after(() => {
    os.uptime = realUptime;
    removeHome(home);
});

async function waitFor(check, label) {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
        const value = check();
        if (value)
            return value;

        await new Promise((resolve) => setTimeout(resolve, 50));
    }

    throw new Error(`Timed out waiting for ${label}`);
}

function finished(id) {
    return waitFor(() => {
        const run = getRunDetail(id);
        return run.status !== "running" && run;
    }, `${id} to finish`);
}

function runScript(name, args) {
    return new Promise((resolve) => {
        execFile(process.execPath, [path.join(scriptsDir, name), ...args], { encoding: "utf8", windowsHide: true, cwd: repo }, (error, stdout, stderr) => resolve({ code: error?.code || 0, stdout, stderr }));
    });
}

function usageRows() {
    return fs.readFileSync(path.join(home.state, "usage.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
}

test("a 20000 character prompt survives a run and its retry, with category, effort, folder and MCPs", async () => {
    const prompt = `START ${"ü word ".repeat(3000)}END`;
    const { runId } = launchWorkerRun(pluginRoot, { prompt, category: "coding", effort: "fast", cwd: repo, taskId: "long", mcps: ["tracker"] });
    const first = await finished(runId);
    assert.equal(first.status, "ok", first.errorReason);
    assert.equal(getRunPrompt(runId).prompt, prompt);
    const retried = await retryRun(pluginRoot, runId);
    const second = await finished(retried.runId);
    assert.deepEqual([second.category, second.effort, second.cwd, second.mcps, second.taskId], [first.category, "fast", repo, ["tracker"], "long"]);
    assert.deepEqual(fakeOmpCalls().map((call) => call.prompt === prompt), [true, true]);
    assert.equal(getRunPrompt(retried.runId).prompt, prompt);
    const edited = await retryRun(pluginRoot, runId, { prompt: "Shorter", category: "reading" });
    await finished(edited.runId);
    assert.deepEqual([fakeOmpCalls()[2].prompt, fakeOmpCalls()[2].model], ["Shorter", "mock/mini"]);
});

test("a native subagent is retried with its first message uncut", async () => {
    const prompt = `Fix it. ${"detail ".repeat(3000)}`.trim();
    const file = path.join(home.agent, "sessions", "-work", "2026-01-01T00-00-00-000Z_0a1b2c3d-0001-7000-8000-000000000001", "Fixer.jsonl");
    put(file, jsonLines(childSession({ id: "child-fixer", cwd: repo, prompt, entries: [assistant("error", { error: limitText })] })));
    assert.equal(getRunPrompt("omp-child-fixer").prompt, prompt);
    const { runId } = await retryRun(pluginRoot, "omp-child-fixer");
    const run = await finished(runId);
    assert.deepEqual([run.category, run.effort, run.cwd], ["coding", "high", repo]);
    assert.equal(fakeOmpCalls()[0].prompt, prompt);
});

test("a worker keeps its transcript, uses the project of its folder, and its files go with the run", async () => {
    const { runId } = launchWorkerRun(pluginRoot, { prompt: "Say hi", category: "coding", cwd: repo });
    const run = await finished(runId);
    assert.deepEqual([run.source, run.canRetry, run.hasTranscript, run.project], ["worker", true, true, path.basename(repo)]);
    assert.deepEqual(getRunTranscript(runId).entries.map((entry) => entry.text), ["Say hi", "done"]);
    assert.equal(fakeOmpCalls()[0].vault, path.join(home.state, "vaults", path.basename(repo)));
    assert.ok(fakeOmpCalls()[0].args.includes("--session-dir"));
    await clearFinishedRuns();
    assert.deepEqual(fs.readdirSync(runsFolder, { recursive: true }), ["sessions"]);
});

test("a limited model is remembered, left behind, and skipped next time", async () => {
    planFakeOmp({ "mock/atlas": { error: limitText }, "mock/borealis": { text: "saved" } });
    const first = await finished(launchWorkerRun(pluginRoot, { prompt: "Go", category: "coding", cwd: repo }).runId);
    assert.deepEqual([first.status, first.model, first.fallbackUsed], ["ok", "borealis", true]);
    assert.deepEqual(first.fallbackFrom, [{ selector: "mock/atlas", reason: "Usage limit reached, try again in 2 hours." }]);
    const [row] = usageRows();
    assert.deepEqual([row.project, row.model, row.status, row.limitHit, row.abandoned], [first.project, "borealis", "ok", false, [{ selector: "mock/atlas", limitHit: true }]]);
    const { limits } = JSON.parse(fs.readFileSync(path.join(home.state, "route-health.json"), "utf8"));
    assert.ok(limits["mock/atlas"].until > Date.now() + 100 * 60000);
    const second = await finished(launchWorkerRun(pluginRoot, { prompt: "Go", category: "coding", cwd: repo }).runId);
    assert.match(second.fallbackFrom[0].reason, /^Skipped/);
    assert.deepEqual(fakeOmpCalls().map((call) => call.model), ["mock/atlas", "mock/borealis", "mock/borealis"]);
    assert.deepEqual(usageRows()[1].abandoned, []);
});

test("with Auto-fallback off the message names the fallback that was not tried", async () => {
    put(configFile, JSON.stringify(config({ autoFallback: false })));
    planFakeOmp({ "*": { error: limitText } });
    markLimited("mock/atlas", { until: Date.now() + 60000, reason: "limit" });
    const { code, stdout } = await runScript("run-worker.mjs", ["--category", "coding", "--prompt", "Go"]);
    assert.equal(code, 1);
    assert.deepEqual(fakeOmpCalls().map((call) => call.model), ["mock/atlas"]);
    assert.match(stdout, /mock\/borealis was not tried because Auto-fallback is off/);
    assert.doesNotMatch(stdout, /No fallback AI is configured/);
});

test("an unreadable config is read from its last good copy and left as it is", async () => {
    put(`${configFile}.bak`, JSON.stringify(config()));
    put(configFile, '{"version": 5.2,');
    const { code, stdout } = await runScript("run-worker.mjs", ["--category", "coding", "--prompt", "Go"]);
    assert.equal(code, 0, stdout);
    assert.equal(fs.readFileSync(configFile, "utf8"), '{"version": 5.2,');
});

test("a run in an isolated copy leaves the checkout alone until its changes are applied", async () => {
    put(path.join(repo, "notes.txt"), "mine\n");
    const checkout = snapshotFolder(repo);
    planFakeOmp({ "*": { write: { "cart.txt": "one\nTWO\nthree\n", "new.txt": "new\n" } } });
    const { runId } = launchWorkerRun(pluginRoot, { prompt: "Edit", category: "coding", cwd: repo, worktree: true });
    const run = await finished(runId);
    assert.deepEqual([run.status, run.cwd, run.hasChanges, run.worktree.state, run.worktree.files], ["ok", repo, true, "ready", 2]);
    assert.deepEqual(snapshotFolder(repo), checkout);
    const [call] = fakeOmpCalls();
    assert.notEqual(path.resolve(call.cwd), path.resolve(repo));
    assert.equal(call.before["notes.txt"], "mine\n");
    assert.equal(call.vault, path.join(home.state, "vaults", path.basename(repo)));
    const changes = getRunChanges(runId);
    assert.deepEqual(changes.files.map((file) => file.path), ["cart.txt", "new.txt"]);
    assert.match(changes.diff, /-two\n\+TWO/);
    assertNoLeftovers(assert, repo, home.state);
    const applied = await applyRun(runId);
    assert.equal(applied.worktree.state, "applied");
    assert.equal(fs.readFileSync(path.join(repo, "cart.txt"), "utf8"), "one\nTWO\nthree\n");
    const retried = await finished((await retryRun(pluginRoot, runId)).runId);
    assert.equal(retried.worktree.state, "unchanged");
});

test("two parallel workers on the same file do not see each other", async () => {
    planFakeOmp({ "*": { write: { "cart.txt": "$PROMPT\n" }, waitMs: 1500, showFiles: true } });
    const manifest = path.join(home.base, "tasks.json");
    put(manifest, JSON.stringify([{ id: "left", prompt: "LEFT", category: "coding", cwd: repo }, { id: "right", prompt: "RIGHT", category: "coding", cwd: repo }]));
    const { code, stdout } = await runScript("run-swarm.mjs", ["--manifest", manifest, "--worktree"]);
    assert.equal(code, 0, stdout);
    const runs = listRuns({}).runs.filter((run) => run.swarmId?.startsWith("swarm-"));
    assert.deepEqual(runs.map((run) => run.worktree.state), ["ready", "ready"]);
    for (const run of runs) {
        const { outputTail, taskId } = getRunDetail(run.id);
        assert.equal(JSON.parse(outputTail)["cart.txt"], `${taskId.toUpperCase()}\n`);
        assert.match(getRunChanges(run.id).diff, new RegExp(`\\+${taskId.toUpperCase()}`));
    }

    assert.equal(fs.readFileSync(path.join(repo, "cart.txt"), "utf8"), "one\ntwo\nthree\n");
    await applyRun(runs[0].id);
    await assert.rejects(applyRun(runs[1].id), /Nothing was applied.*cart\.txt/);
    assert.equal((await discardRun(runs[1].id)).worktree.state, "discarded");
    assertNoLeftovers(assert, repo, home.state);
});

test("outside a repository the run fails with a sentence and the folder is untouched", async () => {
    const plain = path.join(home.work, `plain-${repoCount}`);
    put(path.join(plain, "file.txt"), "keep\n");
    planFakeOmp({ "*": { write: { "file.txt": "overwritten\n" } } });
    const run = await finished(launchWorkerRun(pluginRoot, { prompt: "Edit", category: "coding", cwd: plain, worktree: true }).runId);
    assert.equal(run.status, "error");
    assert.match(run.errorReason, /is not a git repository/);
    assert.equal(run.worktree.state, "failed");
    assert.equal(fs.readFileSync(path.join(plain, "file.txt"), "utf8"), "keep\n");
    assert.deepEqual(fakeOmpCalls(), []);
    assertNoLeftovers(assert, repo, home.state);
});

test("stopping a run ends every process, keeps what it changed, and leaves no worktree or ref", async () => {
    planFakeOmp({ "*": { write: { "cart.txt": "half\n" }, waitMs: 60000 } });
    const { runId } = launchWorkerRun(pluginRoot, { prompt: "Edit", category: "coding", cwd: repo, worktree: true });
    const [call] = await waitFor(() => fakeOmpCalls().length && fakeOmpCalls(), "the worker to start");
    const { pid } = getRunDetail(runId);
    const stopped = await stopRun(runId);
    assert.deepEqual([stopped.status, stopped.worktree.state, stopped.errorReason], ["stopped", "ready", null]);
    assert.deepEqual([isPidAlive(pid), isPidAlive(call.pid)], [false, false]);
    assertNoLeftovers(assert, repo, home.state);
    assert.equal(fs.readFileSync(path.join(repo, "cart.txt"), "utf8"), "one\ntwo\nthree\n");
    assert.deepEqual(usageRows().map((row) => [row.status, row.project]), [["stopped", getRunDetail(runId).project]]);
});

test("a timeout ends the whole process tree and is recorded as one", async () => {
    planFakeOmp({ "*": { waitMs: 60000 } });
    const { stdout } = await runScript("run-worker.mjs", ["--category", "coding", "--prompt", "Go", "--timeout", "5"]);
    assert.match(stdout, /did not finish within 5 seconds/);
    assert.equal(isPidAlive(fakeOmpCalls()[0].pid), false);
    assert.deepEqual(usageRows().map((row) => [row.status, row.model]), [["timeout", "atlas"]]);
});

function seedRun(id, extra = {}) {
    const now = new Date().toISOString();
    put(path.join(runsFolder, `${id}.json`), JSON.stringify({ id, swarmId: null, taskId: id, pid: 999999999, childPid: null, status: "ok", project: "shop", cwd: repo, category: "coding", startedAt: now, updatedAt: now, endedAt: now, steps: [], tokens: {}, ...extra }));
}

async function isolatedRun(id, extra) {
    const copy = await createWorktree({ runId: id, cwd: repo });
    put(path.join(copy.dir, "cart.txt"), `${id}\n`);
    const stateFile = path.join(runsFolder, `${id}.worktree.json`);
    put(stateFile, JSON.stringify({ ...readWorktree(id), pid: 999999999 }));
    seedRun(id, extra);
}

test("clearing and pruning keep changes that were not applied or discarded", async () => {
    const old = new Date(Date.now() - 60000).toISOString();
    await isolatedRun("run-crashed", { status: "running", updatedAt: old, endedAt: null });
    await isolatedRun("run-waiting");
    seedRun("run-plain");
    const result = await clearFinishedRuns({ project: "shop" });
    assert.deepEqual([result.removedRuns, result.keptRuns], [1, 2]);
    for (const id of ["run-crashed", "run-waiting"]) {
        assert.equal(getRunDetail(id).worktree.state, "ready");
        assert.match(fs.readFileSync(patchFile(id), "utf8"), new RegExp(`\\+${id}`));
    }

    const past = new Date(Date.now() - 3600000);
    fs.utimesSync(path.join(runsFolder, "run-waiting.json"), past, past);
    for (let index = 0; index < 90; index++) {
        seedRun(`run-later-${index}`);
    }

    await pruneRuns();
    assert.equal(getRunDetail("run-waiting").worktree.state, "ready");
    assert.ok(fs.readdirSync(runsFolder).filter((name) => name.startsWith("run-later")).length <= 80);
    await discardRun("run-waiting");
    assert.equal((await clearFinishedRuns()).keptRuns, 1);
    assertNoLeftovers(assert, repo, home.state);
});

test("a process that only inherited a run's number is never killed", async () => {
    const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    const quiet = new Date(Date.now() - 5 * 60000).toISOString();
    seedRun("run-reused", { status: "running", pid: bystander.pid, childPid: bystander.pid, startedAt: quiet, updatedAt: quiet, endedAt: null });
    put(path.join(runsFolder, "swarm-reused.json"), JSON.stringify({ id: "swarm-reused", pid: bystander.pid, status: "running", project: "shop", startedAt: quiet, updatedAt: quiet }));
    const realNow = performance.now.bind(performance);
    const startedAt = realNow();
    performance.now = () => startedAt + (realNow() - startedAt) * 60;
    try {
        assert.match((await stopRun("run-reused")).message, /already gone/);
        await stopSwarm("swarm-reused");
        assert.equal(isPidAlive(bystander.pid), true);
        const beforeBoot = new Date(0).toISOString();
        seedRun("run-ancient", { status: "running", pid: bystander.pid, startedAt: beforeBoot, updatedAt: beforeBoot, endedAt: null });
        assert.equal(getRunDetail("run-ancient").status, "stopped");
    } finally {
        performance.now = realNow;
        bystander.kill();
    }
});

test("an agent that outlives its worker stays running, keeps its copy, and can be stopped", async () => {
    planFakeOmp({ "*": { write: { "cart.txt": "half\n" }, waitMs: 90000 } });
    const id = "run-orphan";
    const copy = await createWorktree({ runId: id, cwd: repo });
    put(path.join(runsFolder, `${id}.worktree.json`), JSON.stringify({ ...readWorktree(id), pid: 999999999 }));
    const systemPrompt = path.join(home.base, "system.txt");
    put(systemPrompt, "system");
    const agent = spawn(process.execPath, [path.join(import.meta.dirname, "fixtures", "fake-omp.mjs"), "--session-dir", path.join(runsFolder, "sessions"), "--cwd", copy.cwd, "--model", "mock/atlas", "--append-system-prompt", systemPrompt], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
    agent.stdin.end("Go");
    await waitFor(() => fakeOmpCalls().length, "the agent to start");
    const sessionId = fs.readdirSync(path.join(runsFolder, "sessions"))[0].split("_")[1].replace(".jsonl", "");
    const quiet = new Date(Date.now() - 5 * 60000).toISOString();
    seedRun(id, { status: "running", childPid: agent.pid, sessionId, startedAt: quiet, updatedAt: quiet, endedAt: null });
    const realNow = performance.now.bind(performance);
    let skipped = 0;
    performance.now = () => realNow() + skipped;
    try {
        getRunDetail(id);
        skipped = 60000;
        const run = getRunDetail(id);
        assert.deepEqual([run.status, run.canStop], ["running", true]);
        await sweepWorktrees();
        assert.equal((await clearFinishedRuns()).removedRuns, 0);
        assert.equal(readWorktree(id).state, "active");
        const stopped = await stopRun(id);
        assert.deepEqual([stopped.status, stopped.worktree.state], ["stopped", "ready"]);
        assert.equal(isPidAlive(agent.pid), false);
        assertNoLeftovers(assert, repo, home.state);
    } finally {
        performance.now = realNow;
        agent.kill();
    }
});

test("an agent without a known session keeps its run open, and Stop ends exactly that process", async () => {
    const id = "run-nameless";
    const copy = await createWorktree({ runId: id, cwd: repo });
    put(path.join(copy.dir, "cart.txt"), "half\n");
    put(path.join(runsFolder, `${id}.worktree.json`), JSON.stringify({ ...readWorktree(id), pid: 999999999 }));
    const agent = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
    const now = Date.now();
    const realNow = Date.now;
    Date.now = () => realNow() + 5 * 60000;
    try {
        seedRun(id, { status: "running", childPid: agent.pid, updatedAt: new Date(now).toISOString(), endedAt: null });
        await sweepWorktrees();
        assert.deepEqual([getRunDetail(id).status, getRunDetail(id).canStop, readWorktree(id).state], ["running", true, "active"]);
        const stopped = await stopRun(id);
        assert.deepEqual([stopped.status, stopped.worktree.state], ["stopped", "ready"]);
        assert.equal(isPidAlive(agent.pid), false);
    } finally {
        Date.now = realNow;
        agent.kill();
    }
});

test("a crash text that merely looks like a limit does not mark the model", async () => {
    planFakeOmp({ "*": { crash: "TypeError at app.js:429 rate limit reached" } });
    const run = await finished(launchWorkerRun(pluginRoot, { prompt: "Go", category: "reading", cwd: repo }).runId);
    assert.equal(run.status, "error");
    assert.match(run.errorReason, /TypeError at app\.js:429/);
    assert.ok(!fs.existsSync(path.join(home.state, "route-health.json")));
    assert.equal(usageRows()[0].limitHit, false);
});

test("the whole system prompt arrives, and an isolated worker's git accepts long paths", async () => {
    await finished(launchWorkerRun(pluginRoot, { prompt: "Go", category: "coding", cwd: repo, worktree: true }).runId);
    const [call] = fakeOmpCalls();
    assert.match(call.system, /^\[PRISM WORKER MODE\][\s\S]*Never use tabs\.[\s\S]*\[ISOLATED COPY\]/);
    assert.equal(call.longPaths, "core.longpaths");
});

test("unknown permission modes, efforts and unsafe model names are refused", async () => {
    put(configFile, JSON.stringify(config({ defaultPermissionMode: "acceptEverything" })));
    const mode = await finished(launchWorkerRun(pluginRoot, { prompt: "Go", category: "coding", cwd: repo }).runId);
    assert.match(mode.errorReason, /permission mode "acceptEverything" is not known/);
    put(configFile, JSON.stringify(config()));
    const model = await runScript("run-worker.mjs", ["--category", "coding", "--prompt", "Go", "--provider", "mock", "--model", 'x" & calc & "']);
    assert.match(model.stdout, /model name .* is not valid/);
    const effort = await runScript("run-worker.mjs", ["--category", "coding", "--prompt", "Go", "--effort", "extreme"]);
    assert.match(effort.stdout, /effort "extreme" is not known/);
    assert.deepEqual(fakeOmpCalls(), []);
});

test("a worker report waits for the vault lock and keeps what was written meanwhile", async () => {
    const vault = path.join(home.state, "vaults", path.basename(repo));
    const note = path.join(vault, "02-Notes", "report.md");
    put(note, "first\n");
    const past = new Date(Date.now() - 60000);
    fs.utimesSync(note, past, past);
    const { runId } = launchWorkerRun(pluginRoot, { prompt: "Go", category: "coding", cwd: repo, vaultNote: "02-Notes/report.md" });
    withLock(vault, () => {
        pause(3000);
        assert.equal(fs.readFileSync(note, "utf8"), "first\n");
        put(note, "first\nadded by someone else\n");
        fs.utimesSync(note, past, past);
    });
    await waitFor(() => fs.readFileSync(note, "utf8").includes("done"), "the report");
    assert.match(fs.readFileSync(note, "utf8"), /^first\nadded by someone else\n[\s\S]*done/);
    await finished(runId);
});

test("a route without a model runs on OMP's default and records what it really used", async () => {
    planFakeOmp({ defaultModel: "mock/surprise", "*": { text: "done", waitMs: 1500 } });
    const { runId } = launchWorkerRun(pluginRoot, { prompt: "Go", category: "writing", cwd: repo });
    await waitFor(() => getRunDetail(runId).model === "surprise", "the model to be known while the run works");
    assert.equal(getRunDetail(runId).status, "running");
    const run = await finished(runId);
    assert.deepEqual([run.status, run.provider, run.model, run.fallbackUsed], ["ok", "mock", "surprise", false]);
    const [{ args }] = fakeOmpCalls();
    assert.ok(!args.includes("--model"));
    assert.equal(args[args.indexOf("--thinking") + 1], "high");
    assert.deepEqual(usageRows().map((row) => [row.provider, row.model, row.status]), [["mock", "surprise", "ok"]]);
});

test("a route with only a provider records its model, and its limits are saved and honored", async () => {
    planFakeOmp({ defaultModel: "mock/chosen", "mock/chosen": { error: limitText }, "mock/borealis": { text: "saved" } });
    const first = await finished(launchWorkerRun(pluginRoot, { prompt: "Go", category: "design", cwd: repo }).runId);
    assert.deepEqual([first.model, first.fallbackFrom[0].selector], ["borealis", "mock/chosen"]);
    assert.ok(Object.keys(JSON.parse(fs.readFileSync(path.join(home.state, "route-health.json"), "utf8")).limits).includes("mock/chosen"));
    await finished(launchWorkerRun(pluginRoot, { prompt: "Go", category: "design", cwd: repo }).runId);
    assert.deepEqual(fakeOmpCalls().map((call) => call.model), ["mock", "mock/borealis", "mock/borealis"]);
    fs.rmSync(path.join(home.state, "route-health.json"));
    planFakeOmp({ defaultModel: "mock/chosen", "*": { text: "done" } });
    const third = await finished(launchWorkerRun(pluginRoot, { prompt: "Go", category: "design", cwd: repo }).runId);
    assert.deepEqual([third.provider, third.model, usageRows().at(-1).model], ["mock", "chosen", "chosen"]);
});

test("a limit on OMP's default marks the model that hit it", async () => {
    planFakeOmp({ defaultModel: "mock/surprise", "*": { error: limitText } });
    const run = await finished(launchWorkerRun(pluginRoot, { prompt: "Go", category: "writing", cwd: repo }).runId);
    assert.deepEqual([run.status, run.model], ["error", "surprise"]);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(home.state, "route-health.json"), "utf8")).limits), ["mock/surprise"]);
});

test("without any model in OMP the run says so and where to choose one", async () => {
    planFakeOmp({ "*": { crash: "No default model selected. Use /login, set an API key environment variable, or select a local model.\n\nOr create models.yml\n" } });
    const run = await finished(launchWorkerRun(pluginRoot, { prompt: "Go", category: "writing", cwd: repo }).runId);
    assert.deepEqual([run.status, run.model, run.errorReason], ["error", "OMP's default", "No default model selected. Choose a model in Prism, Routing."]);
    assert.ok(!fs.existsSync(path.join(home.state, "route-health.json")));
});

test("stopping a worker swarm stops every member and reports how many", async () => {
    planFakeOmp({ "*": { waitMs: 60000 } });
    const manifest = path.join(home.base, "stop.json");
    put(manifest, JSON.stringify([{ id: "a", prompt: "A", category: "coding", cwd: repo }, { id: "b", prompt: "B", category: "coding", cwd: repo, worktree: true }]));
    const swarm = runScript("run-swarm.mjs", ["--manifest", manifest]);
    await waitFor(() => fakeOmpCalls().length === 2, "both workers to start");
    const { id } = listRuns({}).swarms.find((item) => item.status === "running" && item.source === "worker");
    const result = await stopSwarm(id);
    await swarm;
    assert.equal(result.stoppedCount, 2);
    assert.equal(listRuns({}).counts.running, 0);
    assertNoLeftovers(assert, repo, home.state);
});
