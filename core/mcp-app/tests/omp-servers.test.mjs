import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createHome, installFakeOmp, sampleConfig, startHub, writeJson } from "./support.mjs";

let home;
let hub;
let mcpFile = "";

beforeEach(() => {
    home = createHome();
    mcpFile = path.join(home.agent, "mcp.json");
    installFakeOmp(home, { models: [] });
});

afterEach(async () => {
    await hub.stop();
    await home.remove();
});

const server = (id, extra) => ({ id, name: id, enabled: true, transport: "stdio", command: "tool", args: ["a"], ...extra });
const add = (extra) => hub.tool("ai_hub_upsert_mcp", { id: "github", transport: "stdio", command: "tool", args: ["a"], ...extra });
const servers = () => JSON.parse(fs.readFileSync(mcpFile, "utf8")).mcpServers;
const saved = (id = "github") => JSON.parse(fs.readFileSync(path.join(home.state, "config.json"), "utf8")).mcps[id];

async function open({ mcps = {}, omp } = {}) {
    writeJson(path.join(home.state, "config.json"), sampleConfig(home, { mcps }));
    if (omp)
        writeJson(mcpFile, { mcpServers: omp });

    hub = await startHub(home);
}

test("a server added in Prism reaches OMP at once and leaves it when deleted", async () => {
    await open();
    const added = await add();
    assert.match(added.text, /^Saved github and added it to OMP\. .*\/mcp reload/);
    assert.deepEqual([servers().github, saved().ompManaged], [{ command: "tool", args: ["a"] }, true]);
    const updated = await add({ command: "other", env: { MODE: "x" } });
    assert.match(updated.text, /updated it in OMP/);
    assert.deepEqual(servers().github, { command: "other", args: ["a"], env: { MODE: "x" } });
    await add({ command: "other", env: {} });
    assert.deepEqual(servers().github, { command: "other", args: ["a"] });
    const deleted = await hub.tool("ai_hub_delete_mcp", { id: "github" });
    assert.match(deleted.text, /^Deleted github here and in OMP\./);
    assert.deepEqual([servers().github, saved()], [undefined, undefined]);
    assert.ok(servers().prism);
});

test("switching a server off and on removes and restores its entry, also for an imported one", async () => {
    await open({ mcps: { github: server("github", { enabled: false, syncTargets: { omp: false }, discoveredFrom: "imported" }) } });
    assert.equal(servers().github, undefined);
    assert.match((await hub.tool("ai_hub_set_mcp_enabled", { id: "github", enabled: true })).text, /^Switched github on and added it to OMP/);
    assert.deepEqual([servers().github.command, saved().syncTargets, saved().ompManaged], ["tool", { omp: true }, true]);
    assert.match((await hub.tool("ai_hub_set_mcp_enabled", { id: "github", enabled: false })).text, /^Switched github off here and in OMP/);
    assert.deepEqual([servers().github, saved().ompManaged], [undefined, undefined]);
    await add({ enabled: true });
    assert.match((await add({ enabled: false })).text, /off here and in OMP/);
    assert.equal(servers().github, undefined);
});

test("an entry the user wrote is never replaced or removed", async () => {
    const own = { command: "mine", args: [], timeout: 5000, enabled: false };
    await open({ omp: { github: own } });
    const refused = await add();
    assert.match(refused.error, /OMP already has a server called github\. Press Find installed/);
    assert.deepEqual([servers().github, saved()], [own, undefined]);
    await hub.tool("ai_hub_scan_mcps");
    await add({ enabled: true });
    assert.deepEqual([servers().github, saved().ompManaged], [{ command: "tool", args: ["a"], timeout: 5000 }, undefined]);
    const switchedOff = await hub.tool("ai_hub_set_mcp_enabled", { id: "github", enabled: false });
    assert.match(switchedOff.text, /^Switched github off here and in OMP/);
    assert.deepEqual(servers().github, { command: "tool", args: ["a"], timeout: 5000, enabled: false });
    await hub.tool("ai_hub_set_mcp_enabled", { id: "github", enabled: true });
    assert.deepEqual(servers().github, { command: "tool", args: ["a"], timeout: 5000 });
    const deleted = await hub.tool("ai_hub_delete_mcp", { id: "github" });
    assert.ok(deleted.text.endsWith("OMP still has its own entry for github in mcp.json. Remove it there if agents should no longer use it."), deleted.text);
    assert.deepEqual([servers().github.timeout, saved()], [5000, undefined]);
});

test("an entry an older Prism wrote is Prism's, one that was found in OMP stays the user's", async () => {
    const entry = { command: "tool", args: ["a"] };
    await open({ mcps: { github: server("github"), found: server("found", { discoveredFrom: "omp" }) }, omp: { github: entry, found: entry } });
    assert.match((await hub.tool("ai_hub_delete_mcp", { id: "github" })).text, /here and in OMP/);
    await hub.tool("ai_hub_upsert_mcp", { id: "found", transport: "stdio", command: "tool", args: ["a"], usageHint: "Use it." });
    assert.match((await hub.tool("ai_hub_delete_mcp", { id: "found" })).text, /OMP still has its own entry for found/);
    assert.deepEqual([servers().github, servers().found], [undefined, entry]);
});

const LONG = "x".repeat(700);
const OWN = {
    "my tool": { command: "x", args: [LONG, ...Array.from({ length: 60 }, (_, index) => `a${index}`)], env: { BIG: "y".repeat(3000), MODE: "one", "odd-name": "z", API_KEY: "k1" }, timeout: 1 },
    web: { type: "http", url: "https://one.example/mcp", headers: { A: "b" } },
    off: { command: "o", enabled: false },
};

async function openWithOwn() {
    await open();
    await hub.stop();
    fs.writeFileSync(mcpFile, `${JSON.stringify({ mcpServers: { ...OWN, prism: servers().prism } }, null, "\t")}\n`);
    hub = await startHub(home);
    await hub.tool("ai_hub_scan_mcps");
    return fs.readFileSync(mcpFile, "utf8");
}

test("Update OMP leaves the user's entries and the look of the file alone", async () => {
    const before = await openWithOwn();
    assert.equal(saved("off").enabled, false);
    assert.deepEqual([saved("my-tool").args, saved("my-tool").env.BIG], [OWN["my tool"].args, OWN["my tool"].env.BIG]);
    const synced = await hub.tool("ai_hub_sync_mcps");
    assert.match(synced.text, /web \(your own entry in OMP/);
    assert.equal(fs.readFileSync(mcpFile, "utf8"), before);
    await add();
    const { github, ...rest } = servers();
    assert.deepEqual([github.command, Object.keys(rest).length], ["tool", 4]);
    assert.ok(fs.readFileSync(mcpFile, "utf8").startsWith(before.slice(0, before.indexOf('"prism"'))));
});

test("switching the user's entry on or off changes nothing but that", async () => {
    await openWithOwn();
    await hub.tool("ai_hub_set_mcp_enabled", { id: "off", enabled: true });
    assert.deepEqual(servers().off, { command: "o" });
    await hub.tool("ai_hub_set_mcp_enabled", { id: "web", enabled: false });
    assert.deepEqual(servers().web, { ...OWN.web, enabled: false });
    await hub.tool("ai_hub_set_mcp_enabled", { id: "web", enabled: true });
    assert.deepEqual(servers().web, OWN.web);
});

test("editing the user's entry changes only the edited fields", async () => {
    await openWithOwn();
    const edit = (id, extra) => hub.tool("ai_hub_upsert_mcp", { id, transport: "stdio", ...extra });
    const own = OWN["my tool"];
    assert.match((await edit("my-tool", { usageHint: "Use it" })).text, /^Saved my-tool\.$/);
    assert.deepEqual(servers()["my tool"], own);
    await edit("my-tool", { env: { BIG: own.env.BIG, NEW: "n" } });
    assert.deepEqual(servers()["my tool"], { ...own, env: { BIG: own.env.BIG, "odd-name": "z", API_KEY: "k1", NEW: "n" } });
    await hub.tool("ai_hub_set_mcp_secret", { id: "my-tool", key: "API_KEY", value: "k2" });
    assert.equal(servers()["my tool"].env.API_KEY, "k2");
    await edit("web", { transport: "http", url: "https://two.example/mcp" });
    assert.deepEqual(servers().web, { ...OWN.web, url: "https://two.example/mcp" });
});

test("arguments an older version stored shortened never shorten the user's entry", async () => {
    const args = [LONG, "b", "c"];
    await open({ mcps: { found: server("found", { discoveredFrom: "omp", args: [LONG.slice(0, 500), "b"] }) }, omp: { found: { command: "tool", args } } });
    await hub.tool("ai_hub_upsert_mcp", { id: "found", transport: "stdio", args: [LONG.slice(0, 500), "edited"] });
    assert.deepEqual(servers().found.args, [LONG, "edited", "c"]);
});

test("a definition that is too large is refused, not shortened", async () => {
    await open({ omp: { huge: { command: "x", args: ["y".repeat(40000)] } } });
    const refused = await add({ args: ["z".repeat(40000)] });
    assert.deepEqual([refused.ok, /longer than 32000 characters.*Nothing was saved/.test(refused.error), saved()], [false, true, undefined]);
    assert.match((await hub.tool("ai_hub_scan_mcps")).text, /huge has a value longer than/);
    assert.equal(saved("huge"), undefined);
});

test("a secret reaches a server that is in OMP, and only that", async () => {
    await open({ mcps: { away: server("away") } });
    await add({ secretEnvKeys: ["API_KEY"] });
    const secret = (id, value) => hub.tool("ai_hub_set_mcp_secret", { id, key: "API_KEY", value });
    const stored = await secret("github", "value-123");
    assert.match(stored.text, /updated it in OMP/);
    assert.equal(stored.text.includes("value-123"), false);
    assert.equal(servers().github.env.API_KEY, "value-123");
    await secret("github", "");
    assert.equal(servers().github.env, undefined);
    assert.equal((await secret("away", "value-456")).text, "Saved the key for away.");
    assert.equal(servers().away, undefined);
});

test("scanning and importing never write to OMP, and Update OMP remembers what it created", async () => {
    await open({ mcps: { extra: server("extra") }, omp: { "my tool": { command: "x", args: ["y"], timeout: 1 } } });
    const before = fs.readFileSync(mcpFile, "utf8");
    assert.match((await hub.tool("ai_hub_scan_mcps")).text, /my-tool/);
    const configJson = JSON.stringify({ format: "ai-orchestrator-routing-v3", categories: {}, mcps: { shared: server("shared") } });
    await hub.tool("ai_hub_import_config", { configJson });
    assert.equal(fs.readFileSync(mcpFile, "utf8"), before);
    assert.deepEqual([saved("my-tool").ompManaged, saved("shared").ompManaged], [undefined, undefined]);

    assert.match((await hub.tool("ai_hub_sync_mcps")).text, /\/mcp reload/);
    assert.deepEqual(Object.keys(servers()).sort(), ["extra", "my tool", "prism"]);
    assert.deepEqual([saved("extra").ompManaged, saved("my-tool").ompManaged], [true, undefined]);
});

test("when mcp.json cannot be written the change stays saved and the text says why", async () => {
    await open({ mcps: { old: server("old", { ompManaged: true }) } });
    fs.writeFileSync(mcpFile, "{broken");
    const added = await add();
    assert.equal(added.ok, true);
    assert.match(added.text, /^Saved github, but OMP was not updated: .*mcp\.json/);
    assert.equal(saved().command, "tool");
    const off = await hub.tool("ai_hub_set_mcp_enabled", { id: "old", enabled: false });
    assert.match(off.text, /^Switched old off, but OMP was not updated/);
    assert.deepEqual([saved("old").enabled, saved("old").ompManaged], [false, true]);
    assert.match((await hub.tool("ai_hub_delete_mcp", { id: "old" })).text, /^Deleted old, but OMP was not updated/);
    assert.equal(fs.readFileSync(mcpFile, "utf8"), "{broken");
});
