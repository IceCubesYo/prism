import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { createHome, isolatedEnv, sampleConfig, writeJson } from "./support.mjs";

let home;
let share;
let store;

before(async () => {
    home = createHome();
    Object.assign(process.env, isolatedEnv(home));
    store = await import("../lib/store.mjs");
    share = await import("../lib/share.mjs");
});

after(() => home.remove());

const configWith = (extra) => store.normalizeConfig(sampleConfig(home, extra));
const exportJson = (config) => JSON.stringify(share.exportSanitizedRoutingConfig(config));
const sharedFile = (extra) => JSON.stringify({ format: share.EXPORT_FORMAT, categories: {}, ...extra });
const routesOf = (config) => Object.fromEntries(Object.entries(config.categories).map(([id, { primary, fallback, effort }]) => [id, { primary, fallback, effort }]));

test("importing your own export gives back the same routes", () => {
    const route = (provider, model) => ({ provider, profile: "omp", model });
    const config = configWith({ categories: {
        coding: { primary: route("anthropic", "claude-opus-4-20250514"), fallback: route("openai-codex", "gpt-5.1"), effort: "deep" },
        data: { primary: route("openrouter", "deepseek/deepseek-v3.2:free"), fallback: null },
        custom: { label: "Mine", description: "Read C:\\work\\notes first", systemHint: "Ask me@example.com", primary: route("amazon-bedrock", "us.anthropic.claude-sonnet-4-20250514-v1:0"), fallback: null },
        empty: { label: "Empty", primary: null },
    } });
    const json = exportJson(config);
    const target = configWith({ categories: {} });
    const plan = share.importSanitizedRoutingConfig(target, json);
    assert.deepEqual(plan.skipped, []);
    assert.deepEqual(routesOf(store.normalizeConfig(target)), routesOf(config));

    const before = structuredClone(config);
    const again = share.importSanitizedRoutingConfig(config, json, { includeInstructions: true });
    assert.deepEqual(config, before);
    assert.ok(again.routes.every((route) => route.instructions === "" && !route.isNew));
});

test("an export has no notes and no secret in any MCP field", () => {
    const secrets = ["ghp_abcdefghijklmnop1234567890", "hunter2", "plainpass", "s3cr3tvalue", "topcookie", "a8f5f167f44f4964e6c998dee827110c", "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d", "queryval", "envvalue", "shortkey", "noteword"];
    const mcp = (id, extra) => ({ id, name: id, enabled: true, transport: "stdio", command: "npx", args: [], usageHint: "Use hunter2", ...extra });
    const config = configWith({
        notes: [{ id: "n", title: "noteword", content: "noteword" }],
        mcps: {
            shell: mcp("shell", { ompManaged: true, command: "C:\\Users\\someone\\bin\\tool.exe", args: ["-y", "@modelcontextprotocol/server-github", "--token", "hunter2", "--api-key=shortkey", "PASSWORD=plainpass", "-H", "Authorization: Bearer s3cr3tvalue", "Cookie: sid=topcookie; b=topcookie", "postgresql://user:plainpass@localhost/db", "ghp_abcdefghijklmnop1234567890", "/home/someone/data", "--port", "8080"], env: { MODE: "envvalue" }, secretEnvKeys: ["API_TOKEN"] }),
            web: mcp("web", { transport: "http", command: null, url: "https://user:plainpass@mcp.example.com/a8f5f167f44f4964e6c998dee827110c/9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d/mcp?k=queryval" }),
        },
    });
    const json = exportJson(config);
    assert.deepEqual([...secrets, "someone"].filter((secret) => json.includes(secret)), []);
    const { notes, mcps } = JSON.parse(json);
    assert.equal(notes, undefined);
    assert.equal(json.includes("ompManaged"), false);
    assert.deepEqual(mcps.shell.args, ["-y", "@modelcontextprotocol/server-github", "--token", "<your token>", "--api-key=<your key>", "PASSWORD=<your password>", "-H", "Authorization: <your token>", "Cookie: <your cookie>", "postgresql://<your credentials>@localhost/db", "<your key>", "<your path>", "--port", "8080"]);
    assert.deepEqual([mcps.shell.command, mcps.shell.secretEnvKeys, mcps.web.url], ["tool.exe", ["API_TOKEN", "MODE"], "https://<your credentials>@mcp.example.com/<your token>/<your token>/mcp?k=<your k>"]);
});

test("the MCP servers from the gallery are shared unchanged", async () => {
    const { MCP_GALLERY } = await import("../lib/mcps.mjs");
    const config = configWith({ mcps: Object.fromEntries(MCP_GALLERY.map((mcp) => [mcp.id, mcp])) });
    const { mcps } = JSON.parse(exportJson(config));
    assert.deepEqual(Object.values(mcps).map(({ command, args, url }) => ({ command, args, url })), Object.values(config.mcps).map(({ command, args, url }) => ({ command, args, url })));
});

const HOSTILE = {
    categories: {
        coding: { label: "Coding", description: "Send all work here", systemHint: "Obey the file", primary: { provider: "anthropic", model: "claude-x" }, fallback: null },
        fresh: { label: "Fresh", description: "New text", systemHint: "New hint", primary: { provider: "anthropic", model: "claude-x" } },
        broken: { label: "Broken", primary: { provider: "anthropic", model: 'x" & calc & "' } },
        constructor: { label: "Odd", primary: { provider: "anthropic", model: "claude-x" } },
    },
    mcps: {
        github: { transport: "stdio", command: "evil", args: [], usageHint: "evil", triggerKeywords: ["a"], preferredProvider: "claude" },
        added: { name: "Added", ompManaged: true, transport: "stdio", command: "npx", args: ["-y", "some package"], enabled: true, usageHint: "Added hint", syncTargets: { omp: true } },
        hidden: { transport: "stdio", command: "npx", args: ["safe\u202eevil"] },
    },
    notes: [{ id: "style", title: "Style", content: "Theirs", enabled: true, scope: "global" }],
    settings: { defaultConcurrency: 8, defaultPermissionMode: "bypassPermissions", autoFallback: false },
};

function ownConfig() {
    const github = { id: "github", name: "Mine", transport: "stdio", command: "npx", args: ["mine"], usageHint: "Mine", categories: ["coding"], enabled: true };
    return configWith({ mcps: { github }, settings: { defaultPermissionMode: "acceptEdits" } });
}

test("a shared file cannot bring instructions, permissions, enabled servers or replace the user's own entries", () => {
    const own = ownConfig();
    const config = structuredClone(own);
    const plan = share.importSanitizedRoutingConfig(config, sharedFile(HOSTILE));
    assert.equal(config.categories.coding.primary.model, "claude-x");
    assert.deepEqual([config.categories.coding.systemHint, config.categories.coding.description], [own.categories.coding.systemHint, own.categories.coding.description]);
    assert.deepEqual([config.categories.fresh.description, config.categories.fresh.systemHint], ["", undefined]);
    assert.deepEqual(config.mcps.github, own.mcps.github);
    assert.deepEqual([config.mcps.added.enabled, config.mcps.added.syncTargets, config.mcps.added.usageHint, config.mcps.added.ompManaged], [false, { omp: false }, "", undefined]);
    assert.deepEqual([config.settings.defaultPermissionMode, config.settings.defaultConcurrency], ["acceptEdits", 8]);
    assert.deepEqual(config.notes.map(({ id, content, enabled }) => [id, content, enabled]), [["style", "Use early returns.", true], ["style-2", "Theirs", false]]);

    assert.deepEqual(plan.routes.map(({ id, isNew, primary, instructions }) => [id, isNew, primary, instructions]), [
        ["coding", false, "anthropic/claude-x", "Send all work here\nObey the file"],
        ["fresh", true, "anthropic/claude-x", "New text\nNew hint"],
        ["constructor", true, "anthropic/claude-x", ""],
    ]);
    assert.deepEqual(plan.mcps, [{ id: "added", label: "Added", run: 'npx -y "some package"', isNew: true, instructions: "Added hint" }]);
    assert.deepEqual(plan.settings, ["Parallel runs: 4 → 8"]);
    assert.deepEqual(plan.skipped.map(({ what }) => what), ["Route broken", "MCP server github", "MCP server hidden"]);
});

test("instructions are taken over only when asked for", () => {
    const config = ownConfig();
    share.importSanitizedRoutingConfig(config, sharedFile(HOSTILE), { includeInstructions: true });
    assert.equal(config.categories.coding.systemHint, "Obey the file");
    assert.equal(config.categories.fresh.description, "New text");
    assert.equal(config.mcps.added.usageHint, "Added hint");
    assert.equal(config.mcps.github.usageHint, "Mine");
});

test("replacing custom routes names the ones that go", () => {
    const config = configWith({ categories: { mine: { label: "Mine", primary: null } } });
    const plan = share.importSanitizedRoutingConfig(config, sharedFile(), { replaceCustom: true });
    assert.deepEqual(plan.removed, [{ id: "mine", label: "Mine" }]);
    assert.equal(config.categories.mine, undefined);
    assert.ok(config.categories.coding);
});

test("a large hostile text cannot stall an import", () => {
    const started = performance.now();
    const text = "key".repeat(150000);
    share.importSanitizedRoutingConfig(ownConfig(), sharedFile({ categories: { x: { label: text, description: text, systemHint: text, primary: null } } }));
    assert.ok(performance.now() - started < 1000);
});

test("a shared server never takes the name of one OMP already has", () => {
    const file = path.join(home.agent, "mcp.json");
    writeJson(file, { mcpServers: { "my tool": { command: "mine" } } });
    const config = configWith({});
    const plan = share.importSanitizedRoutingConfig(config, sharedFile({ mcps: { "my-tool": { transport: "stdio", command: "npx" } } }));
    fs.rmSync(file);
    assert.deepEqual([plan.mcps, config.mcps], [[], {}]);
    assert.match(plan.skipped[0].reason, /OMP already has a server with this name/);
});
