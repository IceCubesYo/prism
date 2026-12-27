import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { findOmp, readSessions, runOmp, task, text, toolCall, usageLimit } from "./harness.mjs";

const runFile = promisify(execFile);
const omp = findOmp();
const suite = { skip: omp ? false : "omp is not installed", concurrency: 6, timeout: 85000 };
const here = path.dirname(fileURLToPath(import.meta.url));
const extension = path.resolve(here, "..", "..", "omp-extension", "prism.mjs");
const controlModule = pathToFileURL(path.resolve(here, "..", "lib", "control.mjs")).href;
const reminder = "Prism memory: work happened since the last Vault save";
const unsavedLine = "Prism memory: earlier work in this session is not in the Vault yet";

const stubServer = `import { createInterface } from "node:readline";

createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);

    if (id === undefined) return;

    const tools = [{ name: "echo", description: "Echo", inputSchema: { type: "object", properties: {} } }];
    const capabilities = { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } };
    const result = method === "initialize" ? capabilities : method === "tools/list" ? { tools } : {};
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
});
`;

function route(primary, fallback, effort = "deep", group = "engineering") {
    const parse = (model) => (model ? { provider: "mock", model } : null);
    return { label: "Route", group, effort, primary: parse(primary), fallback: parse(fallback) };
}

const categories = { coding: route("a", "b"), reading: route("c", null, "fast", "research"), debugging: route("b"), design: route("c", null, "balanced", "creative") };

async function run({ prism = { categories }, files = {}, ...options }) {
    const config = typeof prism === "object" ? JSON.stringify(prism) : prism;
    const result = await runOmp({ omp, extension, files: { "prism/config.json": config, ...files }, ...options });
    assert.equal(result.timedOut, false, result.stderr);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.configUnchanged, true);
    return result;
}

const registered = ({ project }) => JSON.stringify({ categories, vault: { projects: { project: { id: "project", name: "Project", workspacePath: project } } } });

function spawnScript(...batches) {
    const steps = batches.flatMap((items) => [task(items.map((item) => ({ task: "Do the work", ...item }))), text("waiting")]);
    return [...steps, text("done")];
}

function requestsTo(result, model) {
    return result.requests.filter((request) => request.model === model);
}

function modelsUsed(result) {
    return result.requests.filter((request) => ["a", "b", "c"].includes(request.model)).map((request) => `${request.model}:${request.effort}`);
}

function routeNotes(result) {
    const entries = result.sessions.flatMap((session) => session.entries).filter((entry) => entry.customType === "job_result");
    return entries.flatMap((entry) => entry.data.result.details.progress).map((progress) => progress.resolvedModelRoute);
}

function countOf(content, part) {
    return content.split(part).length - 1;
}

async function control(home, name, command) {
    const deadline = Date.now() + 10000;
    let session;
    while (!session && Date.now() < deadline) {
        session = readSessions(home.root).find((item) => item.header && (name ? item.name === `${name}.jsonl` : !item.header.parentSession));
        await sleep(50);
    }

    assert.ok(session, "the session file never appeared");
    const source = `import { sendControl } from ${JSON.stringify(controlModule)}; console.log(JSON.stringify(await sendControl(${JSON.stringify({ ...command, sessionId: session.header.id })}, { timeoutMs: 8000 })));`;
    const { stdout } = await runFile(process.execPath, ["--input-type=module", "-e", source], { env: { ...process.env, AI_ORCHESTRATOR_HOME: home.prism }, windowsHide: true });
    return JSON.parse(stdout);
}

describe("prism extension routing", suite, () => {
    it("sends task and scout to their route with its effort", async () => {
        const result = await run({ model: "mock/main:medium", script: { main: spawnScript([{ name: "Kid", agent: "task" }, { name: "Look", agent: "scout" }]) } });
        assert.deepEqual(modelsUsed(result).sort(), ["a:high", "c:low"]);
        assert.deepEqual(routeNotes(result).sort(), ["Prism: coding", "Prism: reading"]);
        const init = result.sessions.find((session) => session.name === "Kid.jsonl").entries.find((entry) => entry.type === "session_init");
        assert.deepEqual(init.retryFallback, { primary: "mock/a:high", chain: ["mock/b:high"] });
    });

    it("routes an agent started by a subagent", async () => {
        const script = { main: spawnScript([{ name: "Kid", agent: "task" }]), a: spawnScript([{ name: "Look", agent: "scout" }]) };
        const result = await run({ config: { task: { maxRecursionDepth: 2 } }, script });
        assert.deepEqual(modelsUsed(result).filter((model) => model.startsWith("c")), ["c:low"]);
    });

    it("remembers a usage limit and starts the next spawn on the fallback", async () => {
        const started = Date.now();
        const result = await run({ script: { main: spawnScript([{ name: "First", agent: "task" }], [{ name: "Second", agent: "task" }]), a: [usageLimit()] } });
        assert.deepEqual(modelsUsed(result), ["a:high", "b:high", "b:high"]);
        const { limits } = JSON.parse(result.state["route-health.json"]);
        assert.deepEqual(Object.keys(limits), ["mock/a"]);
        assert.ok(Math.abs(limits["mock/a"].until - started - 7200000) < 60000);
        const notes = routeNotes(result);
        assert.ok(notes.includes("Prism: coding"));
        assert.ok(notes.some((note) => /^Prism: coding, primary rate-limited until (?:\w+ \d+, )?\d\d:\d\d$/.test(note)));
    });

    it("forgets a limit once the limited model finishes a run", async () => {
        const limit = (reason) => ({ until: Date.now() + 7200000, reason, seenAt: Date.now() - 60000 });
        const limits = { "mock/c": limit("old limit"), "mock/b": limit("still limited") };
        const files = { "prism/route-health.json": JSON.stringify({ version: 1, limits }) };
        const result = await run({ files, script: { main: spawnScript([{ name: "First", agent: "scout" }], [{ name: "Second", agent: "scout" }]) } });
        assert.deepEqual(modelsUsed(result), ["c:low", "c:low"]);
        assert.deepEqual(Object.keys(JSON.parse(result.state["route-health.json"]).limits), ["mock/b"]);
        const notes = routeNotes(result);
        assert.ok(notes.some((note) => note.startsWith("Prism: reading, primary rate-limited until")));
        assert.ok(notes.includes("Prism: reading"));
    });

    it("keeps routing from the last good copy when config.json is broken", async () => {
        const files = { "prism/config.json.bak": JSON.stringify({ categories }) };
        const result = await run({ prism: '{"categories": ', files, script: { main: spawnScript([{ name: "Kid", agent: "task" }]) } });
        assert.deepEqual(modelsUsed(result), ["a:high"]);
    });

    it("leaves agents alone that the user configured or wrote", async () => {
        const config = { task: { agentModelOverrides: { task: "mock/b:low" } } };
        const agents = { designer: "---\nname: designer\ndescription: Mine\nmodel: mock/a:low\n---\nMy own designer.\n" };
        const result = await run({ config, agents, script: { main: spawnScript([{ name: "Kid", agent: "task" }, { name: "Look", agent: "designer" }]) } });
        assert.deepEqual(modelsUsed(result).sort(), ["a:low", "b:low"]);
        assert.deepEqual(routeNotes(result).filter(Boolean), []);
    });

    it("runs a model the call names, from the task tool and from eval", async () => {
        const config = { task: { perCallModel: "on" }, modelRoles: { slow: "mock/c" } };
        const items = [{ name: "Named", agent: "task", model: "mock/c" }, { name: "Routed", agent: "task" }];
        const fromTask = await run({ config, script: { main: spawnScript(items) } });
        assert.deepEqual(modelsUsed(fromTask).map((model) => model[0]).sort(), ["a", "c"]);
        assert.ok(fromTask.requests.every((request) => !request.text.includes("PerCallModelError")));

        const code = 'for (const options of [{ agent: "debugger", model: "mock/c" }, { agent: "task" }]) await agent("work", options);';
        const agents = { debugger: "---\nname: debugger\ndescription: Debugs\nmodel: mock/b\n---\nPrism routed specialist for category `debugging`.\n" };
        const files = { "agent/agents/.prism-managed.json": JSON.stringify({ files: ["debugger.md"] }) };
        const fromEval = await run({ config, agents, files, script: { main: [toolCall("eval", { language: "js", code }), text("waiting"), text("done")] } });
        assert.deepEqual([...new Set(modelsUsed(fromEval).map((model) => model[0]))].sort(), ["a", "c"]);
    });

    it("does less, without failing the session, when config.json is broken", async () => {
        const result = await run({ prism: '{"categories": ', script: { main: spawnScript([{ name: "Kid", agent: "task" }]) } });
        assert.deepEqual(modelsUsed(result), []);
        assert.ok(requestsTo(result, "main").some((request) => /<task-result id="Kid"[^>]*status="completed"/.test(request.text)));
    });
});

describe("prism extension notes and servers", suite, () => {
    it("gives a subagent the notes of its route once", async () => {
        const notes = [
            { id: "g", title: "G", scope: "global", content: "GLOBAL-NOTE" },
            { id: "c", title: "C", scope: "coding", content: "CODING-NOTE" },
            { id: "d", title: "D", scope: "debugging", content: "DEBUG-NOTE" },
        ];
        const script = { main: spawnScript([{ name: "Kid", agent: "task" }, { name: "Look", agent: "scout" }]), a: [toolCall("read", { path: "." }), text("ok")] };
        const result = await run({ prism: { categories, notes }, script });
        const [first, last] = requestsTo(result, "a");
        for (const request of [first, last]) {
            assert.deepEqual(["GLOBAL-NOTE", "CODING-NOTE", "DEBUG-NOTE", "Project notes from earlier work"].map((part) => countOf(request.text, part)), [1, 1, 0, 1]);
            assert.equal(request.text.includes("# Prism orchestrator"), false);
        }

        const [scout] = requestsTo(result, "c");
        assert.deepEqual(["GLOBAL-NOTE", "CODING-NOTE"].map((part) => countOf(scout.text, part)), [1, 0]);
        const [main] = requestsTo(result, "main");
        assert.deepEqual(["GLOBAL-NOTE", "CODING-NOTE", "DEBUG-NOTE", "# Prism orchestrator"].map((part) => countOf(main.text, part)), [1, 1, 1, 1]);
    });

    const server = (name) => ({ command: process.execPath, args: ["../stub.mjs", name] });
    const names = ["code", "draw", "all", "own", "proj"];
    const mcps = { code: { id: "code", enabled: true, categories: ["coding"] }, draw: { id: "draw", enabled: true, categories: ["design"] }, all: { id: "all", enabled: true, categories: ["*"] } };
    const files = {
        "stub.mjs": stubServer,
        "agent/mcp.json": JSON.stringify({ mcpServers: { code: server("code"), draw: server("draw"), all: server("all"), own: server("own") } }),
        "project/.omp/mcp.json": JSON.stringify({ mcpServers: { proj: server("proj") } }),
    };
    const seen = (request) => names.filter((name) => request.text.includes(`mcp__${name}_echo`));

    it("hides servers attached to other routes and keeps every other one", async () => {
        const script = { main: spawnScript([{ name: "Kid", agent: "task" }, { name: "Look", agent: "scout" }]) };
        const result = await run({ prism: { categories, mcps }, files, script });
        assert.deepEqual(seen(requestsTo(result, "main")[0]), names);
        assert.deepEqual(seen(requestsTo(result, "a")[0]), ["code", "all", "own", "proj"]);
        assert.deepEqual(seen(requestsTo(result, "c")[0]), ["all", "own", "proj"]);
    });

    it("keeps the user's own server list and hides nothing with scoping off", async () => {
        const items = [{ name: "Kid", agent: "task" }, { name: "Look", agent: "scout" }];
        const own = await run({ prism: { categories, mcps }, files, config: { task: { agentMcp: { scout: ["draw"] } } }, script: { main: spawnScript(items) } });
        assert.deepEqual(seen(requestsTo(own, "c")[0]), ["draw"]);
        assert.deepEqual(seen(requestsTo(own, "a")[0]), ["code", "all", "own", "proj"]);
        const open = await run({ prism: { categories, mcps, settings: { strictMcpScoping: false } }, files, script: { main: spawnScript(items) } });
        assert.deepEqual(seen(requestsTo(open, "c")[0]), names);
    });
});

describe("prism extension controls", suite, () => {
    async function controlled(command, options) {
        let home;
        let reply;
        const slow = async (request, turn) => {
            if (turn > 0)
                return text("second");

            reply = control(home, options.name, command);
            await reply;
            return text("first", { delay: 200 });
        };
        const result = await run({ ...options, script: options.script(slow), onHome: (directories) => {
            home = directories;
        } });
        return { result, reply: await reply };
    }

    const kid = { name: "Kid", script: (slow) => ({ main: spawnScript([{ name: "Kid", agent: "task" }]), a: slow }) };

    it("a message reaches a running subagent", async () => {
        const { result, reply } = await controlled({ op: "message", text: "Change of plan" }, kid);
        assert.equal(reply.ok, true, reply.message);
        assert.equal(requestsTo(result, "a").length, 2);
        assert.match(requestsTo(result, "a")[1].lastText, /Change of plan/);
    });

    it("stop ends a running subagent and the parent hears about it", async () => {
        const { result, reply } = await controlled({ op: "stop" }, kid);
        assert.equal(reply.ok, true, reply.message);
        assert.equal(requestsTo(result, "a").length, 1);
        assert.ok(requestsTo(result, "main").some((request) => request.text.includes('<task-result id="Kid" agent="task" status="cancelled"')));
    });

    it("a worker takes messages and records limits but gets no memory or routing", async () => {
        const config = { retry: { fallbackChains: { "mock/main": ["mock/b"] } } };
        const script = (slow) => ({ main: [usageLimit()], b: slow });
        const { result, reply } = await controlled({ op: "message", text: "Change of plan" }, { config, script, env: { PRISM_WORKER: "1" } });
        assert.equal(reply.ok, true, reply.message);
        assert.match(requestsTo(result, "b")[1].lastText, /Change of plan/);
        assert.deepEqual(Object.keys(JSON.parse(result.state["route-health.json"]).limits), ["mock/main"]);
        assert.ok(result.requests.every((request) => !request.text.includes("Prism")));
    });
});

describe("prism extension memory", suite, () => {
    const edit = (name) => toolCall("write", { path: `${name}.txt`, content: name });

    it("asks for a Vault save with one extra turn per session, then with one line", async () => {
        const main = [edit("one"), text("done one"), text("nothing to save"), edit("two"), text("done two"), text("done three"), text("done four")];
        const result = await run({ mode: "rpc", prism: registered, script: { main }, args: ["First prompt", "Second prompt", "Third prompt"], prompt: "Fourth prompt" });
        const requests = requestsTo(result, "main");
        assert.equal(requests.length, 7);
        assert.deepEqual(requests.map((request) => countOf(request.text, reminder)), [0, 0, 1, 1, 1, 1, 1]);
        assert.deepEqual(requests.map((request) => countOf(request.text, unsavedLine)), [0, 0, 0, 0, 0, 1, 1]);
        assert.ok(requests.every((request) => countOf(request.text, "# Prism memory for project") === 1));
    });

    it("asks for nothing in a folder that is not a Prism project", async () => {
        const result = await run({ mode: "rpc", script: { main: [edit("one"), text("done one"), text("done two")] }, args: ["First prompt"], prompt: "Second prompt" });
        const requests = requestsTo(result, "main");
        assert.equal(requests.length, 3);
        assert.ok(requests.every((request) => !request.text.includes("Prism memory")));
        assert.deepEqual(Object.keys(result.state), ["config.json"]);
    });

    it("leaves the answer of omp -p exactly as it is without Prism", async () => {
        const options = { mode: "text", prism: registered, script: { main: [edit("one"), text("ANSWER"), text("nothing to save")] } };
        const [without, withPrism] = await Promise.all([run({ ...options, extension: undefined }), run(options)]);
        assert.match(without.stdout, /ANSWER/);
        assert.equal(withPrism.stdout, without.stdout);
        assert.equal(requestsTo(withPrism, "main").length, requestsTo(without, "main").length);
    });

    const compactor = (kind) => `let done = false;
export default (pi) => {
    pi.on("tool_result", (event, ctx) => {
        if (done || ctx.agent.kind !== "${kind}") return;
        done = true;
        ctx.setTimeout(() => ctx.compact({ mode: "soft" }), 0);
    });
};
`;
    const config = { compaction: { keepRecentTokens: 50 } };
    const long = toolCall("write", { path: "one.txt", content: "word ".repeat(4000) });
    const isSummary = (request) => request.lastText.startsWith("<conversation>");
    const compacting = (steps) => (request, turn) => (isSummary(request) ? text("COMPACT-SUMMARY") : steps[turn] || text("done", { delay: 200 }));

    it("saves a compaction once, does not repeat it and asks for no further save", async () => {
        const files = { "agent/extensions/zz.js": compactor("main"), "prism/vaults/project/01-Active.md": "ACTIVE-NOTE", "prism/vaults/project/03-Sessions/2020-01-01-old.md": "OLD-SESSION" };
        const result = await run({ mode: "rpc", prism: registered, config, files, script: { main: compacting([long]) }, args: ["First prompt"], prompt: "after compaction" });
        const saved = Object.entries(result.state).filter(([name]) => name.includes("-auto-"));
        assert.equal(saved.length, 1);
        assert.match(saved[0][1], /COMPACT-SUMMARY/);
        const requests = requestsTo(result, "main").filter((request) => !isSummary(request));
        const { text: last } = requests.at(-1);
        assert.deepEqual(["ACTIVE-NOTE", "OLD-SESSION", "# Prism orchestrator", "Session summary"].map((part) => countOf(last, part)), [1, 1, 1, 0]);
        assert.ok(last.includes("COMPACT-SUMMARY"));
        assert.ok(requests.every((request) => !request.text.includes(reminder) && !request.text.includes(unsavedLine)));
    });

    it("registers a new folder before it saves a compaction, apart from one with the same name", async () => {
        const files = { "agent/extensions/zz.js": compactor("main"), "prism/vaults/project/01-Active.md": "OTHER-PROJECT" };
        const prism = ({ home }) => JSON.stringify({ categories, vault: { projects: { project: { id: "project", name: "Other", workspacePath: path.join(home, "project") } } } });
        const result = await run({ prism, config, files, script: { main: compacting([long]) }, args: ["First prompt"], prompt: "after compaction" });
        const { projects } = JSON.parse(result.state["config.json"]).vault;
        const id = Object.keys(projects).find((key) => key !== "project");
        assert.equal(projects[id].workspacePath, result.directories.project);
        const saved = Object.keys(result.state).filter((name) => name.includes("-auto-"));
        assert.equal(saved.length, 1);
        assert.ok(saved[0].startsWith(`vaults/${id}/03-Sessions/`));
        assert.ok(result.requests.every((request) => !request.text.includes("OTHER-PROJECT")));
    });

    it("gives a subagent its notes again after it compacts", async () => {
        const notes = [{ id: "c", title: "C", scope: "coding", content: "CODING-NOTE" }];
        const files = { "agent/extensions/zz.js": compactor("sub") };
        const result = await run({ config, prism: { categories, notes }, files, script: { main: spawnScript([{ name: "Kid", agent: "task" }]), a: compacting([long]) } });
        const session = result.sessions.find((item) => item.name === "Kid.jsonl");
        const types = session.entries.map((entry) => entry.customType || entry.type).filter((type) => type === "prism-context" || type === "compaction");
        assert.deepEqual(types, ["prism-context", "compaction", "prism-context"]);
        assert.equal(Object.keys(result.state).some((name) => name.includes("-auto-")), false);
    });
});
