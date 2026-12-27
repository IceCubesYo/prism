import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { getOmpSubagentDetail, ompSubagentUsageRows, scanOmpSubagents } from "../lib/omp-runs.mjs";
import { takeControls } from "../lib/control.mjs";
import { plainError } from "../lib/run-errors.mjs";
import { readTranscript } from "../lib/transcript.mjs";
import { assistant, childSession, isolateHome, jsonLines, minutesAgo, put, removeHome, sessionExit } from "./run-fixtures.mjs";

const home = isolateHome("omp-runs");
const cfg = { categories: { coding: { label: "Coding" }, reading: { label: "Reading" } } };
let sessionCount = 0;

after(() => removeHome(home));

function newSession(children) {
    const stem = `2026-01-01T00-00-00-000Z_0a1b2c3d-${String(++sessionCount).padStart(4, "0")}-7000-8000-000000000001`;
    const folder = path.join(home.agent, "sessions", `-work-${sessionCount}`, stem);
    put(`${folder}.jsonl`, jsonLines([{ type: "title", v: 1, title: "", updatedAt: minutesAgo(20) }, { type: "session", version: 3, id: `main-${sessionCount}`, timestamp: minutesAgo(20), cwd: home.work }, { type: "title_change", title: `Session ${sessionCount}` }]));
    for (const [name, entries] of Object.entries(children)) {
        put(path.join(folder, `${name}.jsonl`), jsonLines(childSession({ id: `child-${sessionCount}-${path.basename(name).replace(".", "-")}`, cwd: home.work, entries })));
    }

    return folder;
}

function runsByTask(prefix) {
    return Object.fromEntries(scanOmpSubagents({ cfg }).runs.filter((run) => run.id.startsWith(`omp-child-${prefix}-`)).map((run) => [run.taskId, run]));
}

const usageLimit = "Retry budget exhausted after 1 retry: 429 You have hit your usage limit. Try again in 2 hours. (type=usage_limit_reached param=usage_limit_reached)";

test("status comes from the conversation, not from OMP's exit entry", () => {
    const stoppedAt = minutesAgo(4);
    newSession({
        Finished: [assistant("stop", { text: "All good" }), sessionExit()],
        Failed: [assistant("error", { error: usageLimit }), sessionExit()],
        Aborted: [assistant("aborted", { error: "Interrupted by user" }), sessionExit()],
        Idle: [assistant("stop", { text: "Finished but still open", timestamp: stoppedAt })],
        Working: [assistant("toolUse", { text: "Reading" })],
        Woken: [assistant("stop", { text: "First answer" }), { type: "message", timestamp: minutesAgo(1), message: { role: "user", content: "One more thing" } }],
        Cut: [assistant("toolUse"), sessionExit()],
    });
    const runs = runsByTask(sessionCount);
    const statuses = Object.fromEntries(Object.entries(runs).map(([name, run]) => [name, run.status]));
    assert.deepEqual(statuses, { Finished: "ok", Failed: "error", Aborted: "stopped", Idle: "ok", Working: "running", Woken: "running", Cut: "stopped" });
    assert.equal(runs.Failed.errorReason, "Usage limit reached, try again in 2 hours.");
    assert.equal(runs.Idle.endedAt, stoppedAt);
    assert.equal(runs.Finished.errorReason, null);
    assert.deepEqual([runs.Working.canStop, runs.Working.canMessage, runs.Working.canRetry], [true, true, false]);
    assert.deepEqual([runs.Idle.canStop, runs.Idle.canMessage, runs.Idle.canRetry], [false, false, true]);
});

test("a quiet session counts as stopped after 30 minutes, inside a tool call after 3 hours, and can still be stopped", () => {
    const call = { ...assistant("toolUse"), message: { ...assistant("toolUse").message, content: [{ type: "toolCall", id: "build", name: "bash", arguments: { command: "make" } }] } };
    const answer = { type: "message", timestamp: minutesAgo(5), message: { role: "toolResult", toolCallId: "build", toolName: "bash", isError: false, content: [] } };
    const folder = newSession({ Building: [call], Thinking: [call, answer] });
    const quietFor = (minutes) => {
        const time = new Date(Date.now() - minutes * 60000);
        fs.utimesSync(path.join(folder, "Building.jsonl"), time, time);
        fs.utimesSync(path.join(folder, "Thinking.jsonl"), time, time);
        const runs = runsByTask(sessionCount);
        return [runs.Building.status, runs.Thinking.status];
    };
    assert.deepEqual(quietFor(20), ["running", "running"]);
    assert.deepEqual(quietFor(40), ["running", "stopped"]);
    assert.equal(runsByTask(sessionCount).Thinking.canStop, true);
    assert.deepEqual(quietFor(200), ["stopped", "stopped"]);
    assert.match(runsByTask(sessionCount).Building.errorReason, /3 hours.*probably gone/);
});

test("an agent that still polls for messages is running however long its answer takes", () => {
    const folder = newSession({ Slow: [assistant("toolUse")] });
    const old = new Date(Date.now() - 50 * 60000);
    fs.utimesSync(path.join(folder, "Slow.jsonl"), old, old);
    assert.equal(runsByTask(sessionCount).Slow.status, "stopped");
    takeControls(`child-${sessionCount}-Slow`);
    assert.equal(runsByTask(sessionCount).Slow.status, "running");
});

test("a fallback is recorded, and the model it left does not end the run", () => {
    const change = { type: "model_change", timestamp: minutesAgo(4), model: "mock/borealis", role: "fallback", fallback: { from: "mock/atlas:high", trigger: "request-error", reason: "429 You have hit your usage limit. Try again in 2 hours." } };
    const lateError = assistant("error", { model: "atlas", error: usageLimit });
    newSession({ Switching: [change, lateError], Switched: [change, lateError, assistant("stop", { model: "borealis", text: "Done" })] });
    const runs = runsByTask(sessionCount);
    assert.equal(runs.Switching.status, "running");
    assert.equal(runs.Switched.status, "ok");
    assert.equal(runs.Switched.model, "borealis");
    assert.deepEqual(runs.Switched.fallbackFrom, [{ selector: "mock/atlas", reason: "Usage limit reached, try again in 2 hours." }]);
    const row = ompSubagentUsageRows({ cfg }).find((entry) => entry.sessionId === `child-${sessionCount}-Switched`);
    assert.deepEqual([row.status, row.provider, row.model, row.limitHit, row.category], ["ok", "mock", "borealis", false, "coding"]);
    assert.deepEqual(row.abandoned, [{ selector: "mock/atlas", limitHit: true }]);
});

test("usage rows keep stops and limits apart from other failures", () => {
    newSession({ Limited: [assistant("error", { error: usageLimit })], Broken: [assistant("error", { error: "500 server error" })], Halted: [assistant("aborted")], Busy: [assistant("toolUse")] });
    const rows = ompSubagentUsageRows({ cfg }).filter((row) => row.sessionId.startsWith(`child-${sessionCount}-`));
    const byName = Object.fromEntries(rows.map((row) => [row.sessionId.split("-").at(-1), [row.status, row.limitHit]]));
    assert.deepEqual(byName, { Limited: ["error", true], Broken: ["error", false], Halted: ["stopped", false] });
});

test("appending to a session reads only the new bytes and keeps partial lines for later", () => {
    const folder = newSession({ Growing: [{ type: "custom", customType: "padding", data: "x".repeat(600000) }, assistant("toolUse", { text: "Working" })] });
    const file = path.join(folder, "Growing.jsonl");
    assert.equal(runsByTask(sessionCount).Growing.status, "running");
    const added = JSON.stringify(assistant("stop", { text: "Finished ü" }));
    const originalRead = fs.readSync;
    let bytes = 0;
    fs.readSync = (...args) => {
        const length = originalRead(...args);
        bytes += length;
        return length;
    };
    try {
        fs.appendFileSync(file, added.slice(0, 100));
        assert.equal(runsByTask(sessionCount).Growing.status, "running");
        fs.appendFileSync(file, `${added.slice(100)}\n`);
        assert.equal(runsByTask(sessionCount).Growing.status, "ok");
    } finally {
        fs.readSync = originalRead;
    }

    assert.ok(bytes < 5000, `read ${bytes} bytes`);
    const run = runsByTask(sessionCount).Growing;
    assert.equal(run.outputTail, "Finished ü");
    assert.equal(run.tokens.in, 200);
});

test("a session that was cut short or rewritten is read again from the start", () => {
    const folder = newSession({ Rewritten: [assistant("stop", { text: "A long first answer that will be replaced" })] });
    const file = path.join(folder, "Rewritten.jsonl");
    assert.equal(runsByTask(sessionCount).Rewritten.tokens.in, 100);
    put(file, jsonLines(childSession({ id: `child-${sessionCount}-Rewritten`, cwd: home.work, entries: [assistant("error", { error: "boom" })] })));
    assert.equal(runsByTask(sessionCount).Rewritten.status, "error");
    const longer = childSession({ id: `child-${sessionCount}-Rewritten`, cwd: home.work, prompt: "p".repeat(3000), entries: [assistant("toolUse"), assistant("stop", { text: "ok" })] });
    put(file, jsonLines(longer));
    const run = runsByTask(sessionCount).Rewritten;
    assert.deepEqual([run.status, run.tokens.in], ["ok", 200]);
});

test("nested subagents are listed with their session and share one swarm", () => {
    newSession({ Kid: [assistant("stop", { text: "kid" })], "Kid/Kid.Grand": [assistant("stop", { text: "grand" })] });
    const runs = runsByTask(sessionCount);
    assert.deepEqual(Object.keys(runs).sort(), ["Kid", "Kid.Grand"]);
    assert.ok(runs.Kid.swarmId);
    assert.equal(runs.Kid.swarmId, runs["Kid.Grand"].swarmId);
    const swarm = scanOmpSubagents({ cfg }).swarms.find((item) => item.id === runs.Kid.swarmId);
    assert.deepEqual([swarm.title, swarm.status], [`Session ${sessionCount}`, "ok"]);
    assert.equal(getOmpSubagentDetail(runs.Kid.id, { cfg }).swarmId, runs.Kid.swarmId);
});

test("a transcript keeps the order, shortens results, marks failures and leaves thinking out", () => {
    const folder = newSession({
        Talk: [
            { type: "message", timestamp: minutesAgo(8), message: { role: "assistant", provider: "mock", model: "atlas", stopReason: "toolUse", content: [{ type: "thinking", thinking: "SECRET THOUGHT" }, { type: "text", text: "Looking" }, { type: "toolCall", id: "a", name: "read", arguments: { path: "x.txt", i: "Reading x" } }, { type: "toolCall", id: "b", name: "bash", arguments: { command: "false" } }] } },
            { type: "message", timestamp: minutesAgo(7), message: { role: "toolResult", toolCallId: "b", toolName: "bash", isError: true, content: [{ type: "text", text: "exit 1" }] } },
            { type: "message", timestamp: minutesAgo(7), message: { role: "toolResult", toolCallId: "a", toolName: "read", isError: false, content: [{ type: "text", text: "line\n".repeat(500) }] } },
            assistant("stop", { text: "Answer" }),
        ],
    });
    const transcript = readTranscript(path.join(folder, "Talk.jsonl"));
    assert.deepEqual(transcript.entries.map((entry) => [entry.role, entry.tool, entry.ok]), [["user", "", true], ["assistant", "", true], ["tool", "read", true], ["tool", "bash", false], ["assistant", "", true]]);
    assert.equal(transcript.entries[0].text, "Do the thing");
    assert.match(transcript.entries[2].text, /^Reading x: x\.txt\nline/);
    assert.ok(transcript.entries[2].text.length < 700);
    assert.ok(!JSON.stringify(transcript).includes("SECRET THOUGHT"));
    const short = readTranscript(path.join(folder, "Talk.jsonl"), { limit: 2 });
    assert.deepEqual([short.entries.length, short.total, short.truncated, short.entries[1].text], [2, 5, true, "Answer"]);
});

test("error texts become one plain sentence", () => {
    assert.equal(plainError('429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of requests exceeded. Resets at 3:15pm (UTC)"}}'), "Rate limit reached, resets at 3:15pm (UTC).");
    assert.equal(plainError("429 usage limit reached retry-after-ms=3600000"), "Usage limit reached, try again in 1 hour.");
    assert.equal(plainError("Request failed: 500 upstream exploded"), "upstream exploded");
    assert.equal(plainError(""), "The agent failed without giving a reason.");
});
