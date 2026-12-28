import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { createHome, isolatedEnv, moduleUrl, runScript, sampleConfig, writeJson } from "./support.mjs";

let home;
let store;
let ompServers;
let configFile = "";
let secretsFile = "";

before(async () => {
    home = createHome();
    Object.assign(process.env, isolatedEnv(home));
    configFile = path.join(home.state, "config.json");
    secretsFile = path.join(home.state, "secrets.json");
    store = await import("../lib/store.mjs");
    ompServers = await import("../lib/omp-servers.mjs");
});

beforeEach(() => {
    for (const dir of [home.state, home.agent]) {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(dir, { recursive: true });
    }
});

after(() => home.remove());

function breakConfig() {
    const broken = fs.readFileSync(configFile, "utf8").replace(/\n}\s*$/, ",\n}");
    assert.throws(() => JSON.parse(broken));
    fs.writeFileSync(configFile, broken);
    return broken;
}

test("a trailing comma never costs the user a route or a note", () => {
    writeJson(configFile, sampleConfig(home));
    store.updateConfig((config) => {
        config.categories.review.fallback = { provider: "mock", profile: "omp", model: "large" };
    });
    const good = store.loadConfig();
    const broken = breakConfig();

    assert.deepEqual(store.loadConfig(), good);
    assert.equal(store.configStatus().state, "unreadable");
    assert.ok(Date.parse(store.configStatus().backupAt));
    assert.throws(() => store.updateConfig((config) => { config.notes = []; }), (error) => error.message.includes(configFile) && /JSON/.test(error.message) && /Fix the file, or restore the last good copy/.test(error.message));
    assert.equal(fs.readFileSync(configFile, "utf8"), broken);

    const { brokenCopy } = store.restoreConfig();
    assert.equal(fs.readFileSync(brokenCopy, "utf8"), broken);
    assert.deepEqual(store.loadConfig(), good);
    assert.equal(store.configStatus().state, "ok");
});

test("settings that were only ever read still have a last good copy", () => {
    writeJson(configFile, sampleConfig(home));
    store.loadConfig();
    breakConfig();
    store.restoreConfig();
    assert.equal(store.loadConfig().categories.coding.primary.model, "large");
});

test("broken settings without a last good copy are left alone and defaults are only used in memory", () => {
    for (const text of ["", "[]", '{"notes": [']) {
        fs.writeFileSync(configFile, text);
        assert.equal(store.loadConfig().categories.coding.primary, null);
        assert.throws(() => store.updateConfig(() => {}), /no last good copy to restore/);
        assert.throws(() => store.restoreConfig(), /no last good copy/);
        assert.equal(fs.readFileSync(configFile, "utf8"), text);
        assert.equal(fs.existsSync(`${configFile}.bak`), false);
    }
});

test("a missing settings file is created with defaults", () => {
    assert.ok(store.loadConfig().categories.coding);
    assert.equal(JSON.parse(fs.readFileSync(configFile, "utf8")).v5_2_migrated, true);
});

test("old settings are upgraded once and keep their routes", () => {
    const { categories } = sampleConfig(home);
    writeJson(configFile, { categories: { ...categories, debugging: { primary: { provider: "claude", profile: "default", model: "claude-x" } } } });
    assert.deepEqual(store.loadConfig().categories.debugging.primary, { provider: "anthropic", profile: "omp", model: "claude-x" });
    const saved = fs.readFileSync(configFile, "utf8");
    store.loadConfig();
    assert.equal(fs.readFileSync(configFile, "utf8"), saved);
});

test("the upgrade removes the old IDA server from OMP only when Prism had added it", () => {
    const file = path.join(home.agent, "mcp.json");
    const { categories } = sampleConfig(home);
    const servers = { "ida-pro-mcp": { command: "ida" }, mine: { command: "mine" } };
    for (const [mcps, left] of [[{ "ida-pro-mcp": { id: "ida-pro-mcp", command: "ida" } }, ["mine"]], [{}, ["ida-pro-mcp", "mine"]]]) {
        writeJson(file, { mcpServers: servers });
        writeJson(configFile, { categories, mcps });
        store.loadConfig();
        assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).mcpServers), left);
    }
});

test("processes that change the settings at the same time keep every change", async () => {
    writeJson(configFile, sampleConfig(home));
    const script = `import { updateConfig } from ${JSON.stringify(moduleUrl("store.mjs"))};
for (let index = 0; index < 12; index++) {
    updateConfig((config) => { config.notes.push({ id: process.argv[1] + index, title: "n", scope: "global", content: "x", enabled: true }); });
}`;
    await Promise.all(["a", "b", "c"].map((name) => runScript(script, [name], isolatedEnv(home))));
    assert.equal(store.loadConfig().notes.length, 37);
});

test("an unreadable secrets file is neither overwritten nor quoted in the error", () => {
    const broken = '{"tokens": {"mcp:github:KEY": "ghp_topsecretvalue",}}';
    fs.writeFileSync(secretsFile, broken);
    for (const change of [() => store.setMcpSecret("other", "KEY", "new"), () => store.deleteMcpSecrets("github"), () => store.requireMcpSecretTokens()]) {
        assert.throws(change, (error) => error.message.includes(secretsFile) && !error.message.includes("topsecret"));
    }

    assert.equal(fs.readFileSync(secretsFile, "utf8"), broken);
    assert.deepEqual(fs.readdirSync(home.state).filter((name) => /secret/i.test(name) || name === "backups"), ["secrets.json"]);
});

test("a new project never takes over one with the same name", () => {
    const cfg = sampleConfig(home);
    const created = store.registerProjectVault(cfg, { name: "Demo", path: "D:/x" });
    assert.equal(created.id, "demo-2");
    assert.deepEqual([cfg.vault.projects.demo.name, cfg.vault.projects.demo.path], ["Demo", ""]);
    assert.equal(store.registerProjectVault(cfg, { id: "demo", name: "Renamed" }).id, "demo");
});

test("editing a note without scope or enabled keeps both", () => {
    writeJson(configFile, sampleConfig(home, { notes: [{ id: "n", title: "N", scope: "review", content: "old", enabled: false }] }));
    const saved = store.upsertNote({ id: "n", title: "N", content: "new", scope: undefined, enabled: undefined });
    assert.deepEqual([saved.scope, saved.enabled, saved.content], ["review", false, "new"]);
});

test("an existing state folder of the user becomes private", { skip: process.platform === "win32" }, () => {
    fs.chmodSync(home.state, 0o755);
    store.secureStateFolder();
    assert.equal(fs.statSync(home.state).mode & 0o777, 0o700);
    ompServers.syncMcpsToClients({ mcps: { a: { id: "a", enabled: true, transport: "stdio", command: "x" } } }, {});
    assert.equal(fs.statSync(path.join(home.agent, "mcp.json")).mode & 0o777, 0o600);
});

test("testing an MCP server passes its arguments as text, not as commands", async () => {
    const isWindows = process.platform === "win32";
    const marker = path.join(home.root, "injected.txt");
    const server = path.join(home.bin, "server.mjs");
    const shim = path.join(home.bin, isWindows ? "server.cmd" : "server");
    fs.writeFileSync(server, `import readline from "node:readline";
readline.createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method } = JSON.parse(line);
    if (id) console.log(JSON.stringify({ jsonrpc: "2.0", id, result: method === "initialize" ? {} : { tools: [{ name: process.argv[2] }] } }));
});`);
    fs.writeFileSync(shim, isWindows ? `@set NODE_PATH=x\r\n@"${process.execPath}" "${server}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${server}" "$@"\n`, { mode: 0o755 });
    const argument = `a" & echo x > "${marker}" & "%PATH%`;
    const health = await store.probeMcpHealth({ id: "shim", transport: "stdio", command: shim, args: [argument] }, {}, { fetchTools: true });
    assert.deepEqual([health.status, health.tools[0]?.name, fs.existsSync(marker)], ["ready", argument, false], health.statusMessage);
});

test("MCP sync refuses a broken mcp.json and keeps one copy of a good one", () => {
    const file = path.join(home.agent, "mcp.json");
    const mcp = (id) => ({ id, enabled: true, transport: "stdio", command: "tool", args: [], categories: [], syncTargets: { omp: true } });
    fs.writeFileSync(file, '{"mcpServers": {"mine": {"command": "x"},}}');
    const refused = ompServers.syncMcpsToClients({ mcps: { one: mcp("one") } }, {});
    assert.match(refused.errors[0].message, /left unchanged/);
    assert.equal(fs.readFileSync(file, "utf8"), '{"mcpServers": {"mine": {"command": "x"},}}');

    writeJson(file, { note: "keep", mcpServers: { mine: { command: "x" } } });
    const original = fs.readFileSync(file, "utf8");
    ompServers.syncMcpsToClients({ mcps: { one: mcp("one") } }, {});
    ompServers.syncMcpsToClients({ mcps: { two: mcp("two") } }, {});
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual([saved.note, Object.keys(saved.mcpServers)], ["keep", ["mine", "one", "two"]]);
    const copies = fs.readdirSync(path.join(home.state, "backups"));
    assert.equal(copies.length, 1);
    assert.equal(fs.readFileSync(path.join(home.state, "backups", copies[0]), "utf8"), original);
});

test("MCP sync writes through a linked mcp.json", (context) => {
    const target = path.join(home.root, "dotfiles-mcp.json");
    const link = path.join(home.agent, "mcp.json");
    writeJson(target, { mcpServers: {} });
    try {
        fs.symlinkSync(target, link);
    } catch {
        context.skip("this account cannot create links");
        return;
    }

    ompServers.syncMcpsToClients({ mcps: { a: { id: "a", enabled: true, transport: "stdio", command: "x" } } }, {});
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.ok(JSON.parse(fs.readFileSync(target, "utf8")).mcpServers.a);
});

test("a stopped run is not a failure and new usage rows are picked up", () => {
    const file = path.join(home.state, "usage.jsonl");
    const row = (status) => `${JSON.stringify({ ts: new Date().toISOString(), category: "coding", provider: "mock", model: "large", status, durationMs: 10 })}\n`;
    fs.writeFileSync(file, `${row("ok")}${row("stopped")}not json\n`);
    const first = store.readUsageSummary();
    assert.deepEqual([first.totalRuns, first.errorRuns, first.stoppedRuns, first.successRate], [2, 0, 1, 100]);
    fs.appendFileSync(file, row("error"));
    const second = store.readUsageSummary();
    assert.deepEqual([second.totalRuns, second.errorRuns, second.successRate], [3, 1, 50]);
    assert.deepEqual(store.readUsageRows().map((entry) => entry.abandoned), [[], [], []]);
});
