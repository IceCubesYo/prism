import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { finishControl, sendControl, takeControls } from "../lib/control.mjs";
import { messageRun, stopRun, stopSwarm } from "../lib/runs.mjs";
import { assistant, childSession, isolateHome, jsonLines, put, removeHome } from "./run-fixtures.mjs";

const home = isolateHome("control");
const controlDir = path.join(home.state, "control");
const stem = path.join(home.agent, "sessions", "-work", "2026-01-01T00-00-00-000Z_0a1b2c3d-0001-7000-8000-000000000001");

after(() => removeHome(home));

function commandFiles() {
    return fs.readdirSync(controlDir).filter((name) => !name.endsWith(".alive"));
}

function answer(sessionId, reply, seen = []) {
    const timer = setInterval(() => {
        for (const command of takeControls(sessionId)) {
            seen.push(command);
            finishControl(command.id, reply);
        }
    }, 20);
    return () => clearInterval(timer);
}

test("a command reaches only its session, is answered once and leaves no files", async () => {
    const seen = [];
    const stop = answer("session-a", { ok: true, message: "Stopped" }, seen);
    const reply = await sendControl({ op: "message", sessionId: "session-a", text: "Look at ünicode" });
    stop();
    assert.deepEqual(reply, { ok: true, message: "Stopped" });
    assert.deepEqual(seen.map(({ op, text }) => [op, text]), [["message", "Look at ünicode"]]);
    assert.deepEqual(commandFiles(), []);
});

test("an unanswered command times out, cleans up, and a late answer leaves nothing", async () => {
    const pending = sendControl({ op: "stop", sessionId: "session-b" }, { timeoutMs: 300 });
    const [command] = takeControls("session-b");
    const reply = await pending;
    assert.equal(reply.ok, false);
    assert.match(reply.message, /did not respond/);
    finishControl(command.id, { ok: true });
    assert.deepEqual(commandFiles(), []);
});

test("commands older than 30 seconds are dropped", () => {
    put(path.join(controlDir, "session-c.old.json"), JSON.stringify({ op: "stop", text: "", createdAt: Date.now() - 31000 }));
    assert.deepEqual(takeControls("session-c"), []);
    assert.deepEqual(commandFiles(), []);
});

test("stopping a swarm stops every running member and reports how many", async () => {
    const child = (id, stopReason) => jsonLines(childSession({ id, cwd: home.work, entries: [assistant(stopReason, { text: "x" })] }));
    put(path.join(stem, "One.jsonl"), child("live-1", "toolUse"));
    put(path.join(stem, "Two.jsonl"), child("live-2", "toolUse"));
    put(path.join(stem, "Three.jsonl"), child("done-3", "stop"));
    const stops = ["live-1", "live-2"].map((id) => answer(id, { ok: true, message: "" }));
    const result = await stopSwarm("omp-swarm-0a1b2c3d-0001-7000-8000");
    stops.forEach((stop) => stop());
    assert.equal(result.stoppedCount, 2);
});

test("a message is delivered to a running agent and refused for a finished one", async () => {
    const seen = [];
    const stop = answer("live-1", { ok: true, message: "" }, seen);
    const result = await messageRun("omp-live-1", "Use the other file");
    stop();
    assert.equal(seen[0].text, "Use the other file");
    assert.match(result.message, /sent/i);
    await assert.rejects(messageRun("omp-done-3", "hello"), /has finished/);
});

test("a stop nobody answers says whether the session is probably gone", async () => {
    await assert.rejects(stopRun("omp-live-2"), /did not respond\. .*probably gone/);
});
