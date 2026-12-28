import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { killTree } from "../lib/run-files.mjs";
import { getRunChanges, getRunDetail, getRunTranscript, launchWorkerRun, listRuns, messageRun, stopRun } from "../lib/runs.mjs";
import { createRepository, put } from "../tests/run-fixtures.mjs";
import { createHome, failure, findOmp, startMock, stopDaemons, task, text, toolCall, usageLimit } from "./harness.mjs";

const omp = findOmp();
const pluginRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const script = { a: [usageLimit()], b: [text("ok")] };
const agentFiles = Object.fromEntries(["a", "b", "c"].map((model) => [`kid-${model}`, `---\nname: kid-${model}\ndescription: Works on ${model}\nmodel: mock/${model}\n---\nYou are a kid.`]));
let mock = null;
let folders = null;
let repo = "";

before(async () => {
    if (!omp)
        return;

    mock = await startMock(script);
    folders = createHome({ url: mock.url, agents: agentFiles, extension: path.join(pluginRoot, "core", "omp-extension", "prism.mjs") });
    Object.assign(process.env, { USERPROFILE: folders.home, HOME: folders.home, APPDATA: folders.appData, LOCALAPPDATA: folders.localAppData, TEMP: folders.temp, TMP: folders.temp, PI_CODING_AGENT_DIR: folders.agentDir, AI_ORCHESTRATOR_HOME: folders.prism, OMP_BIN: omp, OMP_DAEMON_IDLE_GRACE_MS: "1", AGY_BIN: path.join(folders.home, "no-agy") });
    const route = (model) => ({ provider: "mock", profile: "omp", model });
    put(path.join(folders.prism, "config.json"), JSON.stringify({ version: 5.2, settings: { autoFallback: true }, vault: { projects: {} }, categories: { coding: { primary: route("a"), fallback: route("b"), effort: "balanced" }, reading: { primary: route("c"), fallback: null, effort: "fast" }, writing: { primary: null, fallback: null, effort: "deep" } }, mcps: {}, notes: [] }));
    repo = createRepository(path.join(folders.project, "shop"), { "cart.txt": "one\ntwo\n" });
});

after(async () => {
    if (!omp)
        return;

    await mock.close();
    await rm(folders.root, { recursive: true, force: true, maxRetries: 100, retryDelay: 300 });
});

function inOrder(replies) {
    let turn = 0;
    return () => replies[Math.min(turn++, replies.length - 1)];
}

async function waitFor(check, label) {
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
        const value = check();
        if (value)
            return value;

        await new Promise((resolve) => setTimeout(resolve, 100));
    }

    throw new Error(`Timed out waiting for ${label}`);
}

function finished(id) {
    return waitFor(() => {
        const run = getRunDetail(id);
        return run.status !== "running" && run;
    }, `${id} to finish`);
}

test("a real worker falls back on a usage limit and its transcript and changes can be read", { skip: !omp }, async () => {
    script.b = inOrder([toolCall("write", { path: "new.txt", content: "from b\n" }), text("All done")]);
    const { runId } = launchWorkerRun(pluginRoot, { prompt: "Create a file", category: "coding", cwd: repo });
    const run = await finished(runId);
    assert.deepEqual([run.status, run.model], ["ok", "b"], run.errorReason);
    assert.deepEqual(run.fallbackFrom, [{ selector: "mock/a", reason: "Usage limit reached, try again in 2 hours." }]);
    const { entries } = getRunTranscript(runId);
    assert.deepEqual(entries.map((entry) => [entry.role, entry.tool, entry.ok]), [["user", "", true], ["tool", "write", true], ["assistant", "", true]]);
    const changes = getRunChanges(runId);
    assert.equal(changes.kind, "journal");
    assert.deepEqual(changes.files, [{ path: "new.txt", status: "added", additions: 1, deletions: 0 }]);
});

test("a real worker in an isolated copy never writes to the checkout", { skip: !omp }, async () => {
    script.c = inOrder([toolCall("write", { path: "isolated.txt", content: "isolated\n" }), text("Done")]);
    const { runId } = launchWorkerRun(pluginRoot, { prompt: "Create a file", category: "reading", cwd: repo, worktree: true });
    const run = await finished(runId);
    assert.deepEqual([run.status, run.worktree.state, run.worktree.files], ["ok", "ready", 1], run.errorReason);
    assert.ok(!fs.existsSync(path.join(repo, "isolated.txt")));
    assert.match(getRunChanges(runId).diff, /\+isolated/);
});

test("a real worker without a route runs on OMP's own default model", { skip: !omp }, async () => {
    const run = await finished(launchWorkerRun(pluginRoot, { prompt: "Say hi", category: "writing", cwd: repo }).runId);
    assert.deepEqual([run.status, run.provider], ["ok", "mock"], run.errorReason);
    const request = mock.requests.findLast((entry) => entry.text.includes("Say hi"));
    assert.deepEqual([run.model, request.effort], [request.model, "high"]);
});

test("a real running worker receives a message and can be stopped", { skip: !omp }, async () => {
    script.c = (request) => (request.text.includes("Also check the tax") ? text("unused", { delay: 60000 }) : toolCall("bash", { command: "sleep 3" }));
    const { runId } = launchWorkerRun(pluginRoot, { prompt: "Work for long", category: "reading", cwd: repo });
    await waitFor(() => getRunDetail(runId).steps.some((step) => step.tool === "bash"), "the first tool call");
    await messageRun(runId, "Also check the tax");
    await waitFor(() => mock.requests.some((request) => request.text.includes("Also check the tax")), "the message to reach the model");
    const stopped = await stopRun(runId);
    assert.equal(stopped.status, "stopped");
});

test("a real agent that outlives its worker can still be stopped", { skip: !omp }, async () => {
    script.c = inOrder([toolCall("bash", { command: "sleep 1" }), text("too late", { delay: 60000 })]);
    const runsFolder = path.join(folders.prism, "runs");
    const sessions = path.join(runsFolder, "sessions");
    const known = new Set(fs.readdirSync(sessions));
    const agent = spawn(omp, ["-p", "--mode", "json", "--auto-approve", "--session-dir", sessions, "--model", "mock/c", "Keep going"], { cwd: repo, env: { ...process.env, PRISM_WORKER: "1" }, stdio: "ignore", windowsHide: true });
    const closed = once(agent, "close");
    try {
        const name = await waitFor(() => fs.readdirSync(sessions).find((entry) => entry.endsWith(".jsonl") && !known.has(entry)), "the session file");
        const quiet = new Date(Date.now() - 5 * 60000).toISOString();
        put(path.join(runsFolder, "run-orphan.json"), JSON.stringify({ id: "run-orphan", swarmId: null, pid: 999999999, childPid: agent.pid, sessionId: name.split("_")[1].replace(".jsonl", ""), status: "running", cwd: repo, category: "reading", startedAt: quiet, updatedAt: quiet, steps: [] }));
        await waitFor(() => mock.requests.filter((request) => request.text.includes("Keep going")).length > 1, "the long answer to begin");
        assert.equal(getRunDetail("run-orphan").status, "running");
        assert.equal((await stopRun("run-orphan")).status, "stopped");
        assert.equal((await closed)[1], null);
    } finally {
        await killTree(agent.pid);
        await stopDaemons(agent.pid);
    }
});

test("real native subagents show how they ended, and a running one can be stopped", { skip: !omp }, async () => {
    script.main = inOrder([task([{ name: "Good", agent: "kid-a", task: "Finish" }, { name: "Bad", agent: "kid-b", task: "Fail" }, { name: "Slow", agent: "kid-c", task: "Take long" }]), toolCall("wait", {}), text("All done")]);
    script.a = inOrder([toolCall("write", { path: "good.txt", content: "good\n" }), text("Good answer")]);
    script.b = inOrder([failure(400, "The request was malformed", { type: "invalid_request_error" })]);
    script.c = inOrder([toolCall("bash", { command: "sleep 1" }), text("too late", { delay: 60000 })]);
    const child = spawn(omp, ["-p", "--mode", "json", "--no-title", "--no-lsp", "--offline", "--auto-approve", "--model", "mock/main:high", "Go"], { cwd: repo, stdio: "ignore", windowsHide: true });
    const closed = once(child, "close");
    const native = () => Object.fromEntries(listRuns({}).runs.filter((run) => run.source === "omp").map((run) => [run.taskId, run]));
    try {
        await waitFor(() => native().Good?.status === "ok" && native().Bad?.status === "error" && native().Slow?.lastSteps.length, "the first two agents to end");
        assert.match(native().Bad.errorReason, /malformed/);
        assert.deepEqual(getRunChanges(native().Good.id).files.map((file) => file.path), ["good.txt"]);
        assert.equal(native().Slow.status, "running");
        const reply = await stopRun(native().Slow.id);
        assert.match(reply.message, /Stopped/);
        const slow = await waitFor(() => native().Slow.status !== "running" && native().Slow, "the stopped agent to be recorded");
        assert.equal(slow.status, "stopped");
        await closed;
    } finally {
        await killTree(child.pid);
        await stopDaemons(child.pid);
    }
});
