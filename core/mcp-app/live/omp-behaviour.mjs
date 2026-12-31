import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { failure, findOmp, rateLimit, runOmp, task, text, toolCall, usageLimit } from "./harness.mjs";

const omp = findOmp();
const suite = { skip: omp ? false : "omp is not installed", concurrency: 6, timeout: 85000 };
const registryPath = "@oh-my-pi/pi-coding-agent/config/registry";
const route = ["mock/a:high", "mock/b:low"];
const usageMessage = "You have hit your usage limit. Try again in 2 hours.";
const usageError = `429 ${usageMessage}`;
const rateError = "429 Rate limit reached for requests";
const mainAgent = { kind: "main", id: "Main", name: "main", depth: 0 };

const preamble = `import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const logFile = path.join(process.env.AI_ORCHESTRATOR_HOME, "log.jsonl");
const log = (name, data) => appendFileSync(logFile, JSON.stringify({ name, ...data }) + "\\n");
`;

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

function moduleSource(factory, constants = {}, header = "") {
    const declarations = Object.entries(constants).map(([name, value]) => `const ${name} = ${JSON.stringify(value)};\n`);
    return `${header}${preamble}${declarations.join("")}export default ${factory};\n`;
}

function agentFile(name, model) {
    return `---\nname: ${name}\ndescription: Mock agent\nmodel: "${model}"\n---\nYou are ${name}.\n`;
}

function withoutErrorType(message) {
    return message.replace(/ \(type=[^)]*\)/, "");
}

function parentScript(items, followUps = [text("waiting"), text("done")]) {
    return [task(items.map((item) => ({ task: "Do the work", ...item }))), ...followUps];
}

async function run(options) {
    const result = await runOmp({ omp, ...options });
    assert.equal(result.timedOut, false, result.stderr);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(existsSync(result.directories.root), false);
    return result;
}

function entriesNamed(result, name) {
    return result.log.filter((entry) => entry.name === name);
}

function requestsTo(result, model) {
    return result.requests.filter((request) => request.model === model);
}

function modelsUsed(result, ...models) {
    return result.requests.filter((request) => models.includes(request.model)).map((request) => `${request.model}:${request.effort}`);
}

function childSession(result, id) {
    return result.sessions.find((session) => session.name === `${id}.jsonl`);
}

function parentSession(result) {
    return result.sessions.find((session) => !session.header.parentSession);
}

function assistantMessages(session) {
    return session.entries.filter((entry) => entry.message?.role === "assistant").map((entry) => entry.message);
}

function customData(session, customType) {
    return session.entries.filter((entry) => entry.customType === customType).map((entry) => entry.data);
}

function assertNormalExit(session) {
    const [exit, ...others] = customData(session, "session_exit");
    assert.deepEqual(others, []);
    assert.deepEqual({ ...exit, recordedAt: null }, { reason: "dispose", kind: "normal", recordedAt: null });
}

function withStubServer(options) {
    const servers = { stub: { command: process.execPath, args: ["../agent/stub.mjs"] } };
    return { ...options, files: { "agent/mcp.json": JSON.stringify({ mcpServers: servers }), "agent/stub.mjs": stubServer } };
}

function seesStub(request) {
    return request.text.includes("mcp__stub_echo");
}

function registryProbe(pi, given) {
    pi.on("session_start", async (event, ctx) => {
        if (ctx.agent.kind !== "main") return;

        const lookup = await loadLookup(given);
        const settings = pi.pi.settings;
        const values = { "task.agentMcp": { kid: "none" }, "task.agentModelOverrides": { task: "mock/c:low" } };

        for (const [id, value] of Object.entries(values)) {
            const handle = lookup(id);
            const describe = () => ({ value: handle.get(settings), configured: handle.isConfigured(settings), provenance: handle.provenance(settings) });
            const before = describe();
            handle.override(settings, value);
            const overridden = describe();
            handle.clearOverride(settings);
            const cleared = describe();
            handle.override(settings, value);
            log("registry", { id, before, overridden, cleared });
        }

        const configFile = path.join(process.env.PI_CODING_AGENT_DIR, "config.yml");
        const config = JSON.parse(readFileSync(configFile, "utf8"));
        config.modelRoles.worker = "mock/b:medium";
        config.task.agentModelOverrides.task = "mock/a:high";
        writeFileSync(configFile, JSON.stringify(config));
        log("unknown", { type: typeof lookup("no.such.setting") });
    });

    pi.on("session_shutdown", async (event, ctx) => {
        if (ctx.agent.kind !== "main") return;

        const handle = (await loadLookup(given))("task.agentModelOverrides");
        log("end", { value: handle.get(pi.pi.settings), provenance: handle.provenance(pi.pi.settings) });
    });
}

function eventProbe(pi) {
    const names = ["before_subagent_spawn", "retry_fallback_applied", "retry_fallback_succeeded"];

    for (const name of names) {
        pi.on(name, (event, ctx) => {
            log(name, { by: ctx.agent, event });

            if (name === "before_subagent_spawn" && route) return { model: route, note: "Routed by test" };
        });
    }
}

function sessionProbe(pi) {
    let ticks = 0;

    pi.on("session_start", (event, ctx) => {
        const session = ctx.sessionManager;
        log("start", { agent: ctx.agent, mode: ctx.mode, hasUI: ctx.hasUI, sessionId: session.getSessionId(), sessionFile: session.getSessionFile() });

        ctx.setInterval(() => {
            ticks += 1;
            log("tick", { id: ctx.agent.id, ticks, snapshot: ctx.getAsyncJobSnapshot() });
        }, 50);
    });

    pi.on("before_agent_start", (event, ctx) => {
        if (ctx.agent.kind !== "sub") return;

        return { message: { customType: "prism.context", content: `Context for ${ctx.agent.id}`, display: false, attribution: "agent" } };
    });

    pi.on("agent_end", (event, ctx) => log("agentEnd", { id: ctx.agent.id }));
    pi.on("session_shutdown", (event, ctx) => log("shutdown", { id: ctx.agent.id }));
}

function controlProbe(pi) {
    const instances = globalThis.prismInstances ??= new Map();

    pi.on("before_provider_request", (event, ctx) => {
        instances.get(ctx.agent.id).requestedAt ??= Date.now();
    });

    pi.on("session_start", (event, ctx) => {
        instances.set(ctx.agent.id, { pi, ctx, requestedAt: null });
        let acted = false;

        ctx.setInterval(() => {
            const snapshot = ctx.getAsyncJobSnapshot();

            if (acted) {
                log("snapshot", { id: ctx.agent.id, snapshot });
                return;
            }

            const job = snapshot.running.find((item) => item.type === "task");
            const target = actor === "main" && action !== "steer" ? job?.agentId : ctx.agent.id;

            const requestedAt = instances.get(target)?.requestedAt;
            if (ctx.agent.kind !== actor || !requestedAt || Date.now() - requestedAt < 300) return;

            acted = true;

            if (action === "cancel" || action === "cancelAndNotify") log("cancel", { job, cancelled: ctx.cancelAsyncJob(job.id), unknown: ctx.cancelAsyncJob("Nobody") });

            if (action === "cancelAndNotify") pi.sendMessage({ customType: "prism.stop", content: `${job.id} was stopped`, display: false, attribution: "agent" }, { triggerTurn: true });

            if (action === "abort") ctx.abort();

            if (action === "abortChild") instances.get(job.agentId).ctx.abort();

            if (action === "steer") pi.sendUserMessage("Change of plan", { deliverAs: "steer" });

            if (action === "steerChild") instances.get(job.agentId).pi.sendUserMessage("Change of plan", { deliverAs: "steer" });
        }, 50);
    });
}

const kidAgents = { kid: agentFile("kid", "mock/a:low") };
const slowKid = [text("kid done", { delay: 3000 })];

function control(actor, action, main, kid = slowKid) {
    const script = { main, a: kid };
    return run({ agents: kidAgents, script, extensionSource: moduleSource(controlProbe, { actor, action }) });
}

describe("omp settings registry from a shimmed .mjs", suite, () => {
    const staticHeader = `import { lookup } from "${registryPath}";\nconst loadLookup = async () => lookup;\n`;
    const dynamicHeader = `const loadLookup = async () => (await import("${registryPath}")).lookup;\n`;
    const givenHeader = "const loadLookup = async (given) => given.lookup;\n";
    const shim = (target) => `import { lookup } from "${registryPath}";\nimport extension from "${target}";\nexport default (pi) => extension(pi, { lookup });\n`;
    const variants = { "a static import": [staticHeader], "a dynamic import": [dynamicHeader], "an import placed in the shim": [givenHeader, shim] };

    for (const [name, [header, customShim]] of Object.entries(variants)) {
        it(`${name} works and overrides survive the spawn preflight reload`, async () => {
            const items = [{ name: "Bundled", agent: "task" }, { name: "Custom", agent: "kid" }, { name: "Scout", agent: "scout" }];
            const config = { modelRoles: { worker: "mock/a:medium" }, task: { agentModelOverrides: { scout: "mock/b:high" } } };
            const agents = { kid: agentFile("kid", "@worker") };
            const extensionSource = moduleSource(registryProbe, {}, header);
            const result = await run(withStubServer({ config, agents, extensionSource, shim: customShim, script: { main: parentScript(items) } }));
            const [mcp, models] = entriesNamed(result, "registry");
            const mcpDefault = { value: {}, configured: false, provenance: "default" };
            const modelsDefault = { value: { scout: "mock/b:high" }, configured: true, provenance: "global" };
            const mergedModels = { task: "mock/c:low", scout: "mock/b:high" };
            assert.deepEqual(mcp.before, mcpDefault);
            assert.deepEqual(mcp.overridden, { value: { kid: "none" }, configured: true, provenance: "runtime" });
            assert.deepEqual(mcp.cleared, mcpDefault);
            assert.deepEqual(models.before, modelsDefault);
            assert.deepEqual(models.overridden, { value: mergedModels, configured: true, provenance: "runtime" });
            assert.deepEqual(models.cleared, modelsDefault);
            assert.equal(entriesNamed(result, "unknown")[0].type, "undefined");
            assert.deepEqual(modelsUsed(result, "a", "b", "c").sort(), ["b:high", "b:medium", "c:low"]);
            const [end] = entriesNamed(result, "end");
            assert.deepEqual(end.value, mergedModels);
            assert.equal(end.provenance, "runtime");
            assert.equal(result.config.task.agentModelOverrides.task, "mock/a:high");
            const custom = requestsTo(result, "b").find((request) => request.effort === "medium");
            assert.equal(seesStub(custom), false);
            assert.equal(seesStub(requestsTo(result, "c")[0]), true);
            assert.equal(seesStub(requestsTo(result, "main")[0]), true);
        });
    }
});

describe("omp before_subagent_spawn", suite, () => {
    const items = [{ name: "Bundled", agent: "task" }, { name: "Custom", agent: "kid" }, { name: "Role", agent: "roled" }, { name: "Scout", agent: "scout" }];
    const agents = { kid: agentFile("kid", "mock/c:medium"), roled: agentFile("roled", "@worker") };
    const config = { modelRoles: { worker: "mock/c:low" }, task: { agentModelOverrides: { task: "mock/c:low" } } };
    const script = { main: parentScript(items) };

    function expectedEvent(itemIndex, agent, patterns, extra = {}) {
        const base = { type: "before_subagent_spawn", agent, invocationKind: "task", patterns, spawnKey: items[itemIndex].name, itemIndex, parentToolCallId: "call_0_0" };
        return { ...base, ...extra };
    }

    const expectedEvents = [
        expectedEvent(0, "task", ["mock/c:low"]),
        expectedEvent(1, "kid", ["mock/c:medium"]),
        expectedEvent(2, "roled", ["mock/c:low"], { modelRole: "worker" }),
        expectedEvent(3, "scout", ["mock/main:high"], { modelRole: "smol" }),
    ];

    function assertEvents(result) {
        const spawns = entriesNamed(result, "before_subagent_spawn").sort((left, right) => left.event.itemIndex - right.event.itemIndex);
        assert.deepEqual(spawns.map((spawn) => spawn.event), expectedEvents);
        assert.ok(spawns.every((spawn) => spawn.by.kind === "main"));
    }

    it("routes bundled and custom agents and wins over task.agentModelOverrides", async () => {
        const result = await run({ agents, config, script, extensionSource: moduleSource(eventProbe, { route }) });
        assertEvents(result);
        assert.deepEqual(modelsUsed(result, "a", "b", "c"), ["a:high", "a:high", "a:high", "a:high"]);
        assert.deepEqual(entriesNamed(result, "retry_fallback_applied"), []);
        const init = childSession(result, "Bundled").entries.find((entry) => entry.type === "session_init");
        assert.deepEqual(init.retryFallback, { primary: "mock/a:high", chain: ["mock/b:low"] });
        assert.equal(init.resolvedModel, "mock/a:high");
        const progress = customData(parentSession(result), "job_result").flatMap((data) => data.result.details.progress);
        assert.ok(progress.some((item) => item.resolvedModelRoute === "Routed by test"));
    });

    it("leaves the configured models alone when the hook returns nothing", async () => {
        const result = await run({ agents, config, script, extensionSource: moduleSource(eventProbe, { route: null }) });
        assertEvents(result);
        assert.deepEqual(modelsUsed(result, "a", "b", "c").sort(), ["c:low", "c:low", "c:medium"]);
    });

    it("caps the routed effort at the parent's level by default", async () => {
        const result = await run({ model: "mock/main:medium", script: { main: parentScript([{ name: "Kid" }]) }, extensionSource: moduleSource(eventProbe, { route }) });
        assert.deepEqual(modelsUsed(result, "a", "b"), ["a:medium"]);
    });

    it("honours the routed effort with task.capEffortAtParent disabled", async () => {
        const uncapped = { task: { capEffortAtParent: false } };
        const result = await run({ model: "mock/main:medium", config: uncapped, script: { main: parentScript([{ name: "Kid" }]) }, extensionSource: moduleSource(eventProbe, { route }) });
        assert.deepEqual(modelsUsed(result, "a", "b"), ["a:high"]);
    });
});

describe("omp retry fallback", suite, () => {
    const child = { kind: "sub", id: "Kid", name: "task", depth: 1, parentId: "Main" };

    function runFallback(first, options = {}) {
        const script = { main: parentScript([{ name: "Kid" }]), a: first, b: options.second ?? [text("ok")] };
        return run({ config: options.config, script, extensionSource: moduleSource(eventProbe, { route }) });
    }

    function assertFallback(result, attempts, error) {
        const applied = { type: "retry_fallback_applied", from: "mock/a:high", to: "mock/b:low", role: "subagent:Kid", reason: `Request failed: ${error}` };
        const succeeded = { type: "retry_fallback_succeeded", model: "mock/b:low", role: "subagent:Kid" };
        const moves = entriesNamed(result, "retry_fallback_applied").map((entry) => ({ ...entry, event: { ...entry.event, reason: withoutErrorType(entry.event.reason) } }));
        assert.deepEqual(modelsUsed(result, "a", "b"), [...Array(attempts).fill("a:high"), "b:low"]);
        assert.deepEqual(moves, [{ name: "retry_fallback_applied", by: child, event: applied }]);
        assert.deepEqual(entriesNamed(result, "retry_fallback_succeeded"), [{ name: "retry_fallback_succeeded", by: child, event: succeeded }]);
        const change = childSession(result, "Kid").entries.find((entry) => entry.fallback);
        assert.equal(change.model, "mock/b");
        assert.deepEqual({ ...change.fallback, reason: withoutErrorType(change.fallback.reason) }, { from: "mock/a:high", trigger: "request-error", reason: error });
        assert.match(requestsTo(result, "main").at(-1).lastText, /status="completed" model="mock\/b:low" fallback="true"/);
    }

    it("moves to the next model at once on a usage limit and tells only the child instance", async () => {
        assertFallback(await runFallback([usageLimit(usageMessage)]), 1, usageError);
    });

    it("moves at once on a 429 whose retry-after is long", async () => {
        assertFallback(await runFallback([rateLimit(3600)]), 1, `${rateError} retry-after-ms=3600000`);
    });

    it("repeats the request six times before moving on a 429 with a short retry-after", async () => {
        assertFallback(await runFallback([rateLimit(1)]), 6, `${rateError} retry-after-ms=1000`);
    });

    it("repeats the request six times before moving on a 429 without retry-after", async () => {
        assertFallback(await runFallback([rateLimit()]), 6, rateError);
    });

    it("repeats the request six times before moving on HTTP 500", async () => {
        assertFallback(await runFallback([failure(500, "Internal server error")]), 6, "500 Internal server error");
    });

    it("stays on the first model when a transient 429 clears", async () => {
        const result = await runFallback([rateLimit(), text("recovered")]);
        assert.deepEqual(modelsUsed(result, "a", "b"), ["a:high", "a:high"]);
        assert.deepEqual(entriesNamed(result, "retry_fallback_applied"), []);
    });

    it("records a final failure as stopReason error while the exit entry stays normal", async () => {
        const result = await runFallback([usageLimit(usageMessage)], { second: [usageLimit(usageMessage)], config: { retry: { maxRetries: 1 } } });
        const session = childSession(result, "Kid");
        const messages = assistantMessages(session);
        const summary = messages.map(({ model, stopReason, errorStatus, errorMessage, content }) => ({ model, stopReason, errorStatus, errorMessage: withoutErrorType(errorMessage), content }));
        const base = { stopReason: "error", errorStatus: 429, content: [] };
        const finalMessage = `Retry budget exhausted after 1 retry: ${usageError}`;
        assert.deepEqual(summary, [{ ...base, model: "a", errorMessage: usageError }, { ...base, model: "b", errorMessage: finalMessage }]);
        assertNormalExit(session);
        assert.equal(entriesNamed(result, "retry_fallback_applied").length, 1);
        assert.deepEqual(entriesNamed(result, "retry_fallback_succeeded"), []);
        assert.match(requestsTo(result, "main").at(-1).lastText, /status="failed \(exit 1\)" model="mock\/b:low" fallback="true"/);
        const delivery = parentSession(result).entries.find((entry) => entry.customType === "async-result");
        assert.equal(delivery.details.jobs[0].status, "failed");
        assert.equal(delivery.details.jobs[0].agentId, "Kid");
    });
});

describe("omp session identity, context and timers in print mode", suite, () => {
    it("links agents, jobs, files and headers, injects context and runs timers until shutdown", async () => {
        const items = [{ name: "Bundled", agent: "task" }, { name: "Custom", agent: "kid" }];
        const again = parentScript([{ name: "Custom", agent: "kid" }]);
        const kid = [text("kid done", { delay: 400 })];
        const result = await run({ agents: kidAgents, script: { main: [...parentScript(items, []), ...again], a: kid }, extensionSource: moduleSource(sessionProbe) });
        const starts = Object.fromEntries(entriesNamed(result, "start").map((entry) => [entry.agent.id, entry]));
        assert.deepEqual(Object.keys(starts).sort(), ["Bundled", "Custom", "Custom-2", "Main"]);
        assert.deepEqual(starts.Main.agent, mainAgent);
        assert.deepEqual(starts.Bundled.agent, { kind: "sub", id: "Bundled", name: "task", depth: 1, parentId: "Main" });
        assert.deepEqual(starts.Custom.agent, { kind: "sub", id: "Custom", name: "kid", depth: 1, parentId: "Main" });
        assert.equal(starts.Main.mode, "json");
        assert.equal(starts.Custom.mode, "print");
        assert.equal(starts.Main.hasUI, false);

        const main = result.sessions.find((session) => session.file === starts.Main.sessionFile);
        assert.equal(main.header.id, starts.Main.sessionId);
        assert.equal(main.header.parentSession, undefined);
        assert.ok(main.name.endsWith(`_${main.header.id}.jsonl`));

        for (const id of ["Bundled", "Custom", "Custom-2"]) {
            const session = childSession(result, id);
            assert.equal(session.file, starts[id].sessionFile);
            assert.equal(path.dirname(session.file), main.file.slice(0, -".jsonl".length));
            assert.equal(session.header.id, starts[id].sessionId);
            assert.notEqual(session.header.id, main.header.id);
            assert.equal(session.header.parentSession, main.file);
            assert.equal(session.header.forkTrigger, "task");
            assert.ok(result.requests.some((request) => request.lastText === `Context for ${id}`));
            const injected = session.entries.find((entry) => entry.customType === "prism.context");
            assert.equal(injected.type, "custom_message");
            assert.equal(injected.display, false);
            assert.equal(injected.attribution, "agent");
        }

        assert.ok(requestsTo(result, "main").filter((request) => request.toolNames.includes("task")).every((request) => !request.text.includes("Context for")));

        const ticks = entriesNamed(result, "tick");
        const mainTicks = ticks.filter((entry) => entry.id === "Main");
        const snapshots = mainTicks.map((entry) => entry.snapshot);
        const running = snapshots.flatMap((snapshot) => snapshot.running).find((job) => job.id === "Custom");
        const recent = snapshots.flatMap((snapshot) => snapshot.recent).find((job) => job.id === "Custom");
        const job = { id: "Custom", type: "task", label: "Custom", startTime: running.startTime, agentId: "Custom", ownerId: "Main" };
        assert.deepEqual(running, { ...job, status: "running" });
        assert.deepEqual(recent, { ...job, status: "completed", endTime: recent.endTime });
        assert.equal(typeof recent.endTime, "number");
        assert.deepEqual(Object.keys(snapshots[0]).sort(), ["delivery", "recent", "running"]);
        assert.deepEqual(Object.keys(snapshots[0].delivery).sort(), ["delivering", "pendingJobIds", "queued"]);
        assert.ok(mainTicks.length > 5);

        const names = result.log.map((entry) => `${entry.name}:${entry.id ?? entry.agent.id}`);
        assert.ok(names.lastIndexOf("tick:Custom") > names.indexOf("agentEnd:Custom"));
        assert.ok(names.lastIndexOf("tick:Main") < names.indexOf("shutdown:Main"));
        assert.ok(names.lastIndexOf("tick:Custom") < names.indexOf("shutdown:Custom"));
    });

    it("writes transcripts directly under --session-dir with --mode json and --only-mcp", async () => {
        const options = { agents: kidAgents, sessionDir: "sessions", args: ["--only-mcp", "stub"], script: { main: parentScript([{ name: "Kid", agent: "kid" }]) } };
        const result = await run(withStubServer({ ...options, extensionSource: moduleSource(sessionProbe) }));
        const directory = path.join(result.directories.root, "sessions");
        const main = parentSession(result);
        assert.equal(result.sessions.length, 2);
        assert.equal(path.dirname(main.file), directory);
        assert.equal(childSession(result, "Kid").file, path.join(directory, main.name.slice(0, -".jsonl".length), "Kid.jsonl"));
        assert.equal(result.events[0].type, "session");
        assert.equal(result.events[0].id, main.header.id);
        assert.equal(seesStub(requestsTo(result, "main")[0]), true);
    });

    it("drops servers that --only-mcp does not name", async () => {
        const result = await run(withStubServer({ args: ["--only-mcp", "other"] }));
        assert.equal(seesStub(requestsTo(result, "main")[0]), false);
    });

    it("keeps only unlinked child transcripts in the temp directory with --no-session", async () => {
        const options = { agents: kidAgents, saveSession: false, script: { main: parentScript([{ name: "Kid", agent: "kid" }]) } };
        const result = await run({ ...options, extensionSource: moduleSource(sessionProbe) });
        const main = entriesNamed(result, "start").find((entry) => entry.agent.kind === "main");
        assert.equal(main.sessionFile, undefined);
        assert.equal(result.sessions.length, 1);
        assert.equal(result.sessions[0].name, "Kid.jsonl");
        assert.match(path.basename(path.dirname(result.sessions[0].file)), /^omp-task-/);
        assert.equal(result.sessions[0].header.parentSession, undefined);
    });
});

describe("omp stop", suite, () => {
    const items = [{ name: "Kid", agent: "kid" }];

    function assertAborted(result, errorMessage) {
        const session = childSession(result, "Kid");
        const [message, ...others] = assistantMessages(session);
        assert.deepEqual(others, []);
        assert.equal(message.stopReason, "aborted");
        assert.equal(message.errorMessage, errorMessage);
        assert.equal(requestsTo(result, "a")[0].aborted, true);
        assertNormalExit(session);
        assertNormalExit(parentSession(result));
    }

    it("cancelAsyncJob stops the child but never wakes an idle parent model", async () => {
        const result = await control("main", "cancel", parentScript(items));
        const [cancel] = entriesNamed(result, "cancel");
        assert.equal(cancel.cancelled, true);
        assert.equal(cancel.unknown, false);
        assertAborted(result, "Request was aborted");
        assert.equal(requestsTo(result, "main").length, 2);
        assert.equal(customData(parentSession(result), "async-result").length, 0);
        const [outcome] = customData(parentSession(result), "job_result");
        assert.equal(outcome.result.details.async.state, "failed");
        assert.equal(outcome.result.details.progress[0].status, "aborted");
    });

    it("cancelAsyncJob is reported to a parent blocked in wait, which then continues", async () => {
        const result = await control("main", "cancel", parentScript(items, [toolCall("wait", {}), text("done")]));
        assertAborted(result, "Request was aborted");
        const report = requestsTo(result, "main").at(-1).lastText;
        assert.match(report, /### Kid \[task\] — cancelled/);
        assert.match(report, /<abort-reason>The operation was aborted\./);
        assert.equal(assistantMessages(parentSession(result)).at(-1).content[0].text, "done");
    });

    it("cancelAsyncJob followed by sendMessage with triggerTurn informs an idle parent", async () => {
        const result = await control("main", "cancelAndNotify", parentScript(items));
        assertAborted(result, "Request was aborted");
        assert.equal(requestsTo(result, "main").at(-1).lastText, "Kid was stopped");
        assert.equal(assistantMessages(parentSession(result)).at(-1).content[0].text, "done");
    });

    for (const [actor, action, title] of [["sub", "abort", "the child's own instance"], ["main", "abortChild", "the parent through a shared instance map"]]) {
        it(`ctx.abort called from ${title} stops the child and wakes the parent`, async () => {
            const result = await control(actor, action, parentScript(items));
            assertAborted(result, "Interrupted by user");
            const report = requestsTo(result, "main").at(-1).lastText;
            assert.match(report, /<task-result id="Kid" agent="kid" status="cancelled"/);
            assert.match(report, /<abort-reason>Interrupted by user/);
            assert.equal(assistantMessages(parentSession(result)).at(-1).content[0].text, "done");
        });
    }
});

describe("omp steer", suite, () => {
    const items = [{ name: "Kid", agent: "kid" }];
    const steered = /User interjection during work[\s\S]*Change of plan$/;
    const kid = [text("first", { delay: 1500 }), text("second")];

    for (const [actor, action, title] of [["sub", "steer", "its own instance"], ["main", "steerChild", "the parent through a shared instance map"]]) {
        it(`a running child receives a steer from ${title} in its next request`, async () => {
            const result = await control(actor, action, parentScript(items), kid);
            const requests = requestsTo(result, "a");
            assert.equal(requests.length, 2);
            assert.equal(requests[0].aborted, false);
            assert.match(requests[1].lastText, steered);
            assert.match(requestsTo(result, "main").at(-1).lastText, /<output>\s*second\s*<\/output>/);
        });
    }

    it("a headless main session receives a steer in its next request", async () => {
        const result = await control("main", "steer", [toolCall("read", { path: "." }, { delay: 1500 }), text("done")]);
        const requests = requestsTo(result, "main");
        assert.equal(requests.length, 2);
        assert.match(requests[1].lastText, steered);
    });
});
