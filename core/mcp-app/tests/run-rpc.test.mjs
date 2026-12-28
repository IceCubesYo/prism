import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { after, before, test } from "node:test";
import { createRepository, installFakeOmp, isolateHome, planFakeOmp, pluginRoot, put, removeHome } from "./run-fixtures.mjs";

const home = isolateHome("run-rpc");
const waiting = new Map();
let hub = null;
let repo = "";
let nextId = 0;

function call(request) {
    const id = ++nextId;
    hub.stdin.write(`${JSON.stringify({ id, ...request })}\n`);
    return new Promise((resolve) => waiting.set(id, resolve));
}

before(async () => {
    installFakeOmp(home);
    planFakeOmp({ "*": { write: { "cart.txt": "TWO\n" }, text: "done" } });
    repo = createRepository(path.join(home.work, "shop"), { "cart.txt": "two\n" });
    const route = { provider: "mock", profile: "omp", model: "atlas" };
    const migrated = Object.fromEntries(["v2_1", "v3_0", "v3_5", "v4_0", "v4_1", "v5_2"].map((version) => [`${version}_migrated`, true]));
    put(path.join(home.state, "config.json"), JSON.stringify({ version: 5.2, ...migrated, vault: { rootPath: "", activeProject: "shop", projects: { shop: { id: "shop", name: "shop", workspacePath: repo, path: "" } } }, settings: {}, categories: { coding: { primary: route, fallback: null, effort: "balanced" } }, mcps: {}, notes: [] }));
    hub = spawn(process.execPath, [path.join(pluginRoot, "core", "mcp-app", "hub-rpc.mjs")], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const ready = new Promise((resolve) => {
        readline.createInterface({ input: hub.stdout }).on("line", (line) => {
            const message = JSON.parse(line);
            if (message.ready)
                resolve();

            waiting.get(message.id)?.(message);
        });
    });
    await ready;
});

after(async () => {
    const closed = once(hub, "close");
    hub.stdin.end();
    await closed;
    removeHome(home);
});

test("Clear counts a run whose copy is still in use as kept and says why", { skip: process.platform !== "win32" }, async () => {
    const id = "run-held";
    const folder = path.join(home.state, "worktrees", id, "sub");
    fs.mkdirSync(folder, { recursive: true });
    const now = new Date().toISOString();
    put(path.join(home.state, "runs", `${id}.json`), JSON.stringify({ id, status: "ok", project: "shop", cwd: repo, category: "coding", startedAt: now, updatedAt: now, endedAt: now, steps: [] }));
    put(path.join(home.state, "runs", `${id}.worktree.json`), JSON.stringify({ runId: id, state: "unchanged", repo, dir: path.dirname(folder), gitDir: "x", ref: `refs/prism/${id}`, changed: [], kept: [], leftover: true, additions: 0, deletions: 0, message: "" }));
    const holder = spawn(process.execPath, ["-e", "console.log(1); setInterval(() => {}, 1000)"], { cwd: folder, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    const closed = once(holder, "close");
    try {
        await once(holder.stdout, "data");
        const held = await call({ tool: "ai_hub_clear_runs", args: { project: repo } });
        assert.match(held.text, /^Cleared 0 run\(s\).*Kept 1 run because a program still uses the isolated copy \(.*run-held\)/);
    } finally {
        holder.kill();
        await closed;
    }
    const cleared = await call({ tool: "ai_hub_clear_runs", args: { project: repo } });
    assert.match(cleared.text, /^Cleared 1 run/);
    assert.ok(!cleared.text.includes("Kept"));
});

async function waitForEnd(id) {
    for (let attempt = 0; attempt < 400; attempt++) {
        const { data } = await call({ op: "run_detail", args: { id } });
        if (data.status !== "running")
            return data;

        await new Promise((resolve) => setTimeout(resolve, 50));
    }

    throw new Error(`${id} did not finish`);
}

test("run tools and ops work over the hub protocol", async () => {
    const launched = await call({ tool: "ai_hub_launch_run", args: { prompt: "Edit the cart", category: "coding", project: repo, worktree: true } });
    assert.equal(launched.ok, true, launched.error);
    const id = launched.data.runId;
    const detail = await waitForEnd(id);
    assert.deepEqual([detail.status, detail.worktree.state], ["ok", "ready"], detail.errorReason);
    const prompt = await call({ op: "run_prompt", args: { id } });
    assert.deepEqual(prompt.data, { id, prompt: "Edit the cart", category: "coding", effort: "balanced", taskId: null });
    const transcript = await call({ op: "run_transcript", args: { id, limit: 1 } });
    assert.deepEqual([transcript.data.entries.length, transcript.data.total, transcript.data.truncated], [1, 2, true]);
    const changes = await call({ op: "run_changes", args: { id } });
    assert.deepEqual(changes.data.files, [{ path: "cart.txt", status: "modified", additions: 1, deletions: 1 }]);
    const applied = await call({ tool: "ai_hub_apply_run", args: { id, project: repo } });
    assert.deepEqual([applied.ok, applied.text], [true, "Applied 1 file to your checkout. Nothing was staged."]);
    assert.deepEqual(Object.keys(applied.data.counts), ["all", "running", "ok", "failed", "swarms"]);
    assert.equal(fs.readFileSync(path.join(repo, "cart.txt"), "utf8"), "TWO\n");
    const again = await call({ tool: "ai_hub_discard_run", args: { id, project: repo } });
    assert.deepEqual([again.ok, again.error], [false, "These changes were already applied."]);
    const message = await call({ tool: "ai_hub_message_run", args: { id, text: "hello", project: repo } });
    assert.equal(message.ok, false);
    assert.match(message.error, /has finished/);
    const retried = await call({ tool: "ai_hub_retry_run", args: { id, project: repo, worktree: false } });
    assert.equal(retried.ok, true, retried.error);
    assert.equal((await waitForEnd(retried.data.result.run.id)).worktree, null);
    const stopped = await call({ tool: "ai_hub_stop_run", args: { id, project: repo } });
    assert.deepEqual([stopped.ok, stopped.text.split(" (")[0]], [true, "This run has already ended."]);
});
