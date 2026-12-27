import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, test } from "node:test";
import { createHome, installFakeOmp, isolatedEnv, runScript, sampleConfig, startHub, writeJson } from "./support.mjs";

const LONG = "x".repeat(700);
const SHAPES = {
    "my tool": { type: "stdio", command: "mine", args: ["-y", LONG, "last"], env: { MODE: "one", "odd-name": "z", API_KEY: "${MY_KEY}" }, cwd: "/work", timeout: 5000, headers: { A: "b" } },
    "maas:api": { type: "http", url: "https://one.example/mcp", headers: { Authorization: "Bearer ${TOKEN}" }, timeout: 9 },
    streaming: { type: "sse", url: "https://sse.example/mcp", headers: { A: "b" } },
    alias: { serverUrl: "https://alias.example/mcp", headers: { A: "b" } },
    bare: { command: "bare", env: { MODE: "one" } },
};
const OWN_SHAPES = { tool: { command: "mine", args: ["-y", LONG, "last"], env: { MODE: "one", API_KEY: "k1" } }, web: { url: "https://one.example/mcp" }, bare: { command: "bare", args: [] } };
const BYSTANDERS = { "other one": { command: "other", args: ["1"], enabled: false, note: "mine" }, weird: { nothing: true } };
const STATES = ["on", "off", "denied", "missing"];
const ORIGINS = ["prism", "older", "user", "unknown"];
const idOf = (name) => name.replace(/[^\w.-]/g, "-");
const isRemote = (entry) => !entry.command;
const isUsers = (origin) => origin === "user" || origin === "unknown";
const without = (object, ...names) => Object.fromEntries(Object.entries(object).filter(([key]) => !names.includes(key)));

async function withHub(run) {
    const home = createHome();
    installFakeOmp(home, { models: [] });
    writeJson(path.join(home.state, "config.json"), sampleConfig(home));
    const hub = await startHub(home);
    try {
        await run({ home, hub, mcpFile: path.join(home.agent, "mcp.json") });
    } finally {
        await hub.stop();
        await home.remove();
    }
}

const readJsonFile = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function loadsInOmp(doc, name) {
    const entry = doc.mcpServers[name];
    if (!entry || entry.enabled === false || doc.disabledServers?.includes(name))
        return false;

    return entry.command ? !["http", "sse"].includes(entry.type) : Boolean(entry.url) && entry.type !== "stdio";
}

function documentFor(name, entry, state) {
    const servers = { ...BYSTANDERS };
    if (state !== "missing")
        servers[name] = state === "off" ? { ...entry, enabled: false } : entry;

    return { $schema: "s", mcpServers: servers, disabledServers: state === "denied" ? ["elsewhere", name] : ["elsewhere"] };
}

function definitionFor(origin, name, entry) {
    const { API_KEY, ...env } = without(entry.env || {}, "odd-name");
    const url = entry.url || entry.serverUrl;
    const extra = { prism: { ompManaged: true, discoveredFrom: "manual" }, older: { discoveredFrom: "gallery" }, user: { discoveredFrom: "omp" } }[origin];
    return { id: idOf(name), name, enabled: true, transport: url ? "http" : "stdio", url, command: entry.command, args: entry.args || [], env, secretEnvKeys: API_KEY ? ["API_KEY"] : [], syncTargets: { omp: true }, ...extra };
}

function editOf(entry, change) {
    const definition = isRemote(entry) ? { transport: "http", url: entry.url || entry.serverUrl } : { transport: "stdio", command: entry.command, args: entry.args || [], env: without(entry.env || {}, "API_KEY", "odd-name") };
    return { ...definition, ...change };
}

const upsert = (change) => (hub, id, entry) => hub.tool("ai_hub_upsert_mcp", { id, ...editOf(entry, change(entry)) });
const secret = (value) => (hub, id) => hub.tool("ai_hub_set_mcp_secret", { id, key: "API_KEY", value });
const toggle = (enabled) => (hub, id) => hub.tool("ai_hub_set_mcp_enabled", { id, enabled });
const newArgs = (entry) => [...(entry.args || []).slice(0, -1), "changed"];
const ACTIONS = {
    command: { only: "stdio", run: upsert(() => ({ command: "changed" })), edit: (entry) => ({ ...entry, command: "changed" }) },
    args: { only: "stdio", run: upsert((entry) => ({ args: newArgs(entry) })), edit: (entry) => ({ ...entry, args: newArgs(entry) }) },
    env: { only: "stdio", run: upsert(() => ({ env: { ADDED: "2" } })), edit: (entry) => ({ ...entry, env: { ...without(entry.env || {}, "MODE"), ADDED: "2" } }) },
    url: { only: "http", run: upsert(() => ({ url: "https://two.example/mcp" })), edit: (entry) => ({ ...without(entry, "serverUrl"), url: "https://two.example/mcp" }) },
    toRemote: { only: "stdio", run: upsert(() => ({ transport: "http", url: "https://two.example/mcp" })), edit: (entry, origin) => ({ ...without(entry, "command", "args", ...(isUsers(origin) ? [] : ["env"])), ...(entry.type ? { type: "http" } : {}), url: "https://two.example/mcp" }) },
    toCommand: { only: "http", run: upsert(() => ({ transport: "stdio", command: "changed", args: ["a"] })), edit: (entry) => ({ ...without(entry, "url", "serverUrl"), ...(entry.type ? { type: "stdio" } : {}), command: "changed", args: ["a"] }) },
    hint: { run: upsert(() => ({ usageHint: "Use it." })), edit: (entry) => entry, text: /^Saved / },
    saveKey: { only: "stdio", run: secret("k2"), edit: (entry) => ({ ...entry, env: { ...entry.env, API_KEY: "k2" } }) },
    removeKey: { only: "stdio", run: secret(""), edit: (entry) => (entry.env ? { ...entry, env: without(entry.env, "API_KEY") } : entry) },
    switchOff: { run: toggle(false) },
    switchOn: { run: toggle(true) },
    remove: { run: (hub, id) => hub.tool("ai_hub_delete_mcp", { id }) },
    updateOmp: { run: (hub) => hub.tool("ai_hub_sync_mcps") },
    find: { run: (hub) => hub.tool("ai_hub_scan_mcps") },
    addSame: { run: (hub, id) => hub.tool("ai_hub_upsert_mcp", { id, transport: "stdio", command: "npx", args: ["new"], enabled: true }) },
};

function check(label, { doc, before, name, expected, denied }) {
    const wanted = { ...before.mcpServers, [name]: expected };
    if (!expected)
        delete wanted[name];

    assert.deepEqual({ ...doc, mcpServers: without(doc.mcpServers, "prism") }, { ...before, mcpServers: wanted, disabledServers: denied ? before.disabledServers : ["elsewhere"] }, label);
}

async function checkShown(label, { hub, home }, result, doc, name) {
    const snapshot = result.data?.mcps ? result.data : (await hub.op("state")).data.snapshot;
    const shown = snapshot.mcps[idOf(name)];
    const stored = readJsonFile(path.join(home.state, "config.json")).mcps[idOf(name)];
    if (!stored)
        return;

    assert.equal(stored.enabled && shown.omp === "on", loadsInOmp(doc, name), `${label}: on or off`);
    const entry = doc.mcpServers[name];
    if (!entry)
        return;

    assert.equal(stored.url || stored.command, entry.url || entry.serverUrl || entry.command, `${label}: address`);
    if (entry.command)
        assert.deepEqual([stored.args, stored.env], [entry.args || [], without(entry.env || {}, "API_KEY", "odd-name")], `${label}: arguments`);

    if (shown.secretEnvStatus.API_KEY && entry.command)
        assert.equal(shown.secretEnvStatus.API_KEY.hasValue, Boolean(entry.env?.API_KEY), `${label}: key`);
}

async function runCase(prism, origin, state, actionName, name, entry) {
    const { home, hub, mcpFile } = prism;
    const action = ACTIONS[actionName];
    const label = [origin, state, actionName, name].join(" / ");
    const id = idOf(name);
    const before = documentFor(name, entry, state);
    writeJson(mcpFile, before);
    writeJson(path.join(home.state, "config.json"), sampleConfig(home, { mcps: origin === "unknown" ? {} : { [id]: definitionFor(origin, name, entry) } }));
    writeJson(path.join(home.state, "secrets.json"), { tokens: entry.env?.API_KEY && origin !== "unknown" ? { [`mcp:${id}:API_KEY`]: entry.env.API_KEY } : {} });
    const result = await action.run(hub, id, entry);
    const doc = readJsonFile(mcpFile);
    const own = before.mcpServers[name];
    const same = { doc, before, name, expected: own, denied: true };
    const said = result.text || result.error || "";
    const users = isUsers(origin);

    if (origin === "unknown") {
        const isRefused = actionName === "addSame" && own;
        if (!["addSame", "find", "updateOmp"].includes(actionName) && !(own && actionName === "hint"))
            return;

        if (actionName === "addSame" && !own)
            check(label, { ...same, name: id, expected: { command: "npx", args: ["new"] } });
        else
            check(label, same);

        if (isRefused)
            assert.match(said, /already has a server called .*Find installed.*Nothing was saved/, label);

        await checkShown(label, prism, result, doc, actionName === "addSame" && !own ? id : name);
        return;
    }

    if (actionName === "find" || actionName === "updateOmp") {
        const restores = !users && actionName === "updateOmp" && state === "missing";
        check(label, restores ? { ...same, expected: entry } : same);
        if (users && actionName === "updateOmp")
            assert.match(said, { on: /left as it is|disabled/, off: /disabled/, denied: /disabled/, missing: /no longer in OMP/ }[state], label);
    } else if (actionName === "remove") {
        check(label, users ? same : { ...same, expected: undefined });
        assert.match(said, users && own ? /OMP still has its own entry/ : /^Deleted /, label);
    } else if (actionName === "switchOff") {
        const isLoaded = loadsInOmp(before, name) || (state === "on" && own);
        check(label, users ? { ...same, expected: isLoaded ? { ...own, enabled: false } : own } : { ...same, expected: undefined });
        assert.match(said, /^Switched .* off/, label);
    } else if (actionName === "switchOn") {
        if (users && !own) {
            assert.match(said, /no longer in OMP.*Nothing was saved/, label);
            check(label, same);
        } else {
            const { serverUrl, ...rest } = entry;
            check(label, { ...same, expected: serverUrl ? { ...rest, url: serverUrl } : entry, denied: false });
            assert.match(said, own && state === "on" && !serverUrl ? /OMP already has it/ : /^Switched .* on and (?:added|updated) it (?:to|in) OMP/, label);
        }
    } else if (actionName !== "addSame") {
        if (users && !own) {
            check(label, same);
            if (actionName !== "hint")
                assert.match(said, /no longer in OMP.*Nothing was saved/, label);
        } else {
            const edited = own ? action.edit(own, origin) : { ...action.edit(entry, origin) };
            const isKey = ["saveKey", "removeKey"].includes(actionName);
            const expected = !own && isKey ? undefined : edited;
            check(label, { ...same, expected: !users && expected?.env && !Object.keys(expected.env).length ? without(expected, "env") : expected });
            const isChanged = JSON.stringify(own) !== JSON.stringify(doc.mcpServers[name]);
            assert.equal(/(?:added|updated) it (?:to|in) OMP/.test(said), isChanged, `${label}: ${said}`);
        }
    }

    if (actionName !== "addSame")
        await checkShown(label, prism, result, doc, name);
}

describe("what Prism does to a server's entry in OMP", { concurrency: 8 }, () => {
    for (const origin of ORIGINS) {
        for (const state of STATES) {
            test(`${origin}, ${state}`, () => withHub((prism) => runCases(prism, origin, state)));
        }
    }
});

async function runCases(prism, origin, state) {
    for (const [actionName, action] of Object.entries(ACTIONS)) {
        for (const [name, entry] of Object.entries(isUsers(origin) ? SHAPES : OWN_SHAPES)) {
            if (!action.only || (action.only === "http") === isRemote(entry))
                await runCase(prism, origin, state, actionName, name, entry);
        }
    }
}

test("the first start takes over every server as OMP has it and changes none", async () => {
    const fresh = createHome();
    installFakeOmp(fresh, { models: [] });
    const file = path.join(fresh.agent, "mcp.json");
    const entries = Object.fromEntries(Object.entries(SHAPES).flatMap(([name, entry]) => [[name, entry], [`${name} off`, { ...entry, enabled: "false", args: ["off"], ...(entry.command ? {} : { url: `https://${idOf(name)}.off/mcp` }) }]]));
    const doc = { mcpServers: { ...entries, denied: { command: "denied" }, huge: { command: "h", args: ["y".repeat(40000)] } }, disabledServers: ["denied"] };
    fs.writeFileSync(file, `\uFEFF${JSON.stringify(doc, null, 4).replaceAll("\n", "\r\n")}`);
    const first = await startHub(fresh);
    const state = await first.op("state");
    await first.stop();
    const text = fs.readFileSync(file, "utf8");
    assert.ok(text.startsWith("\uFEFF{\r\n    \"mcpServers\"") && !/[^\r]\n/.test(text) && text.endsWith("}"));
    const { prism, ...rest } = JSON.parse(text.slice(1)).mcpServers;
    assert.deepEqual([rest, Boolean(prism)], [doc.mcpServers, true]);
    const { mcps, ompSync } = state.data.snapshot;
    for (const name of Object.keys({ ...entries, denied: 1 })) {
        const isLoaded = loadsInOmp(doc, name) && !name.endsWith(" off");
        assert.deepEqual([mcps[idOf(name)].enabled, mcps[idOf(name)].ompName, mcps[idOf(name)].omp === "on"], [isLoaded, name, isLoaded], name);
    }

    assert.match(ompSync.problems.map(({ message }) => message).join(), /huge has a value longer/);
    await fresh.remove();
});

test("an empty mcp.json counts as missing", () => withHub(async ({ hub, mcpFile }) => {
    fs.writeFileSync(mcpFile, "\n");
    const added = await hub.tool("ai_hub_upsert_mcp", { id: "one", transport: "stdio", command: "tool" });
    assert.match(added.text, /added it to OMP/);
    assert.deepEqual(readJsonFile(mcpFile).mcpServers.one, { command: "tool", args: [] });
}));

test("a server OMP replaces with its own browser is named as such", () => withHub(async ({ hub }) => {
    const added = await hub.tool("ai_hub_upsert_mcp", { id: "pages", transport: "stdio", command: "npx", args: ["-y", "@playwright/mcp@latest"] });
    assert.match(added.text, /added it to OMP.*browser\.enabled to false/);
    await hub.tool("ai_hub_set_mcp_enabled", { id: "pages", enabled: false });
    assert.match((await hub.tool("ai_hub_set_mcp_enabled", { id: "pages", enabled: true })).text, /own browser instead/);
}));

test("workers and subagents know a server by its name in OMP, also when Prism never stored it", async () => {
    const home = createHome();
    writeJson(path.join(home.agent, "mcp.json"), { mcpServers: { "MaaS Slack": { command: "a" }, "cloudflare:api": { command: "b" }, "a b": { command: "c" } } });
    const core = path.join(import.meta.dirname, "..", "..");
    const [worker, extension] = ["skills/prism/scripts/run-worker.mjs", "omp-extension/prism.mjs"].map((file) => pathToFileURL(path.join(core, file)).href);
    const source = `import assert from "node:assert/strict";
import { resolveMcpsForTask } from "${worker}";
import { scopeServers } from "${extension}";
const server = (id, extra) => ({ id, enabled: true, categories: ["coding"], ...extra });
const mcps = { "MaaS-Slack": server("MaaS-Slack"), "cloudflare-api": server("cloudflare-api", { ompName: "cloudflare:api" }), "a-b": server("a-b", { ompManaged: true }) };
const cfg = { settings: {}, mcps, categories: { coding: {}, reading: {} } };
assert.deepEqual(resolveMcpsForTask(cfg, "coding", "").attachedMcps.map(({ ompName }) => ompName), ["MaaS Slack", "cloudflare:api", "a-b"]);
const scopes = Object.values(scopeServers(cfg, ["prism", "MaaS Slack", "cloudflare:api", "a b"], () => false));
assert.deepEqual(scopes, [["prism", "a b"]]);`;
    await runScript(source, [], isolatedEnv(home));
    await home.remove();
});
