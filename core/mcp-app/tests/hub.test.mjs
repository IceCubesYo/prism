import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { writeJsonAtomic } from "../lib/files.mjs";
import { createHome, installFakeOmp, isolatedEnv, moduleUrl, pause, runScript, sampleConfig, startHub, until, writeJson } from "./support.mjs";

const MODELS = ["large", "small"].map((id) => ({ provider: "mock", id, selector: `mock/${id}` }));
let home;
let hubs = [];
let vault = "";
let configFile = "";

beforeEach(() => {
    home = createHome();
    vault = path.join(home.state, "vaults", "demo");
    configFile = path.join(home.state, "config.json");
    writeJson(configFile, sampleConfig(home));
    fs.mkdirSync(vault, { recursive: true });
    fs.writeFileSync(path.join(vault, "first.md"), "# First\n");
    installFakeOmp(home, { models: MODELS });
});

afterEach(async () => {
    await Promise.all(hubs.map((hub) => hub.stop()));
    hubs = [];
    await home.remove();
});

async function openHub(options) {
    const hub = await startHub(home, options);
    hubs.push(hub);
    return hub;
}

async function readState(hub, args) {
    const reply = await hub.op("state", { project: home.workspace, ...args });
    assert.equal(reply.ok, true, reply.error);
    return reply.data;
}

const ompCalls = () => fs.readFileSync(path.join(home.bin, "calls.log"), "utf8").trim().split("\n");
const areasOf = (hub) => hub.events.flatMap((event) => event.areas);
const ompSettled = (hub) => until(async () => !(await readState(hub)).snapshot.ompRefreshing);

const quiet = (hub) => until(async () => {
    hub.events.length = 0;
    await pause(1300);
    return !hub.events.length;
});

async function quietHub() {
    const hub = await openHub();
    await ompSettled(hub);
    await hub.op("watch", { projects: [home.workspace] });
    await quiet(hub);
    return hub;
}

test("state answers at once while OMP hangs, and says the lists are still being read", async () => {
    installFakeOmp(home, { models: MODELS, delayMs: 10000 });
    const hub = await openHub();
    const { snapshot } = await readState(hub, { tab: "disassembler" });
    const again = (await readState(hub)).snapshot;
    assert.deepEqual([snapshot.ompRefreshing, again.ompRefreshing], [true, true]);
    assert.deepEqual(snapshot.providers, {});
});

test("a new process starts with the last known models and only reports real differences", async () => {
    const first = await openHub();
    await until(() => areasOf(first).includes("omp"));
    await ompSettled(first);
    const settled = (await readState(first)).snapshot;
    assert.deepEqual([settled.ompRefreshing, settled.omp.totalModels, settled.omp.version], [false, 2, "9.9.9"]);
    await first.stop();

    installFakeOmp(home, { models: [...MODELS, { provider: "mock", id: "new" }], delayMs: 700 });
    const second = await openHub();
    const early = (await readState(second)).snapshot;
    assert.deepEqual([early.ompRefreshing, early.omp.totalModels], [true, 2]);
    await until(() => areasOf(second).includes("omp"));
    await ompSettled(second);
    assert.equal((await readState(second)).snapshot.omp.totalModels, 3);
});

test("repeated state requests do not start OMP again, and the disassembler is read only on its own tab", async () => {
    const hub = await openHub();
    await ompSettled(hub);
    await until(() => ompCalls().length === 3);
    await readState(hub);
    await readState(hub);
    await pause(200);
    assert.deepEqual(ompCalls().sort(), ["--version", "config list --json", "models --json"]);
    installFakeOmp(home, { models: MODELS, units: [{ id: "u1", kind: "disasm", label: "a.exe" }] });
    fs.writeFileSync(path.join(home.workspace, "a.exe"), "MZ");
    const { disassembler } = (await readState(hub, { tab: "disassembler" })).snapshot;
    assert.equal(disassembler.workspaceBinaries[0].name, "a.exe");
    await until(async () => (await readState(hub)).snapshot.disassembler.openUnits.length === 1);
    assert.equal(ompCalls().filter((call) => call.startsWith("ps")).length, 1);
});

test("a very large vault sends only its newest documents to the pane, but finds all of them", async () => {
    const folder = path.join(vault, "02-Notes");
    fs.mkdirSync(folder, { recursive: true });
    for (let index = 0; index < 700; index++) {
        const file = path.join(folder, `topic-${index}.md`);
        const changedAt = new Date(Date.UTC(2026, 0, 1) + index * 60000);
        fs.writeFileSync(file, `# Topic ${index}\n\nWord${index}\n`);
        fs.utimesSync(file, changedAt, changedAt);
    }

    const active = path.join(vault, "01-Active.md");
    fs.writeFileSync(active, "# Active\n");
    fs.utimesSync(active, new Date(0), new Date(0));
    const hub = await openHub();
    const { notes, noteCount } = (await readState(hub)).snapshot.vault;
    const names = new Set(notes.map((note) => note.name));
    assert.deepEqual([notes.length, noteCount], [601, 702]);
    assert.deepEqual([names.has("topic-699"), names.has("topic-0"), names.has("01-Active")], [true, false, true]);
    assert.deepEqual(notes.map((note) => note.path), notes.map((note) => note.path).sort());
    const found = await hub.tool("vault_search", { project: "demo", query: "Word0" });
    assert.equal(found.data.matches[0].path, "02-Notes/topic-0.md");
});

test("a typed folder that does not exist is refused instead of opening another one", async () => {
    const hub = await openHub();
    const missing = path.join(home.workspace, "nowhere", "deeper");
    const browse = (args) => hub.op("browse_fs", { dir: missing, projectDir: home.workspace, ...args });
    assert.equal((await browse({ mustExist: true })).error, `${missing} does not exist.`);
    assert.equal((await browse()).data.dir, path.resolve(home.workspace));
});

test("messages name a note by its title, not by its id", async () => {
    const hub = await openHub();
    const saved = await hub.tool("ai_hub_upsert_note", { title: "Örtliche Regeln", content: "x", scope: "global" });
    const { id } = saved.data.result;
    const off = await hub.tool("ai_hub_set_note_enabled", { id, enabled: false });
    const deleted = await hub.tool("ai_hub_delete_note", { id });
    assert.deepEqual([saved.text, off.text, deleted.text], ['Saved the note "Örtliche Regeln".', 'Switched the note "Örtliche Regeln" off.', 'Deleted the note "Örtliche Regeln".']);
});

test("the link graph of a large vault keeps the most linked documents and only links between them", async () => {
    for (let index = 0; index < 130; index++) {
        fs.writeFileSync(path.join(vault, `a-single-${String(index).padStart(3, "0")}.md`), `# Single ${index}\n`);
    }

    fs.writeFileSync(path.join(vault, "z-hub.md"), "# Hub\n\n[[z-one]] [[z-two]]\n");
    fs.writeFileSync(path.join(vault, "z-one.md"), "# One\n");
    fs.writeFileSync(path.join(vault, "z-two.md"), "# Two\n");
    const hub = await openHub();
    const { vaultGraph } = await readState(hub);
    const names = new Set(vaultGraph.nodes.map((node) => node.id));
    assert.deepEqual([vaultGraph.isPartial, vaultGraph.nodes.length], [true, 120]);
    assert.deepEqual(["z-hub.md", "z-one.md", "z-two.md"].map((name) => names.has(name)), [true, true, true]);
    assert.equal(vaultGraph.edges.length, 2);
});

test("without node:sqlite the hub works and explains the missing quotas", async () => {
    const hasSqlite = process.allowedNodeEnvironmentFlags.has("--experimental-sqlite");
    const hub = await openHub({ nodeArgs: hasSqlite ? ["--no-experimental-sqlite"] : [] });
    const { engine } = (await readState(hub)).snapshot;
    assert.equal(engine.quotas, "unavailable");
    assert.match(engine.quotaNote, /22\.13/);
});

test("a long note is cut in the reading view, comes back whole for editing and saves byte for byte", async () => {
    const text = `# Log\n\n${Array.from({ length: 6000 }, (_, index) => `Line ${index}`).join("\n")}\n\nEND`;
    fs.writeFileSync(path.join(vault, "log.md"), text);
    const hub = await openHub();
    const { noteDoc } = await readState(hub, { selectedNotePath: "log.md" });
    assert.deepEqual([noteDoc.shownLines, noteDoc.lineCount, noteDoc.truncated], [5000, 6004, true]);
    const full = (await hub.op("vault_read", { project: "demo", path: "log.md", full: true })).data;
    assert.equal(full.content, text);
    assert.equal(full.version, noteDoc.version);

    const edited = `${text}\nmore`;
    const saved = await hub.op("vault_save", { project: "demo", path: "log.md", content: edited, baseVersion: full.version });
    assert.deepEqual([saved.ok, saved.data.path], [true, "log.md"]);
    const stale = await hub.op("vault_save", { project: "demo", path: "log.md", content: "gone", baseVersion: full.version });
    assert.deepEqual([stale.ok, stale.data], [false, { conflict: true, version: saved.data.version }]);
    assert.match(stale.error, /changed by someone else/);
    const blind = await hub.op("vault_save", { project: "demo", path: "log.md", content: "gone" });
    assert.equal(blind.data.conflict, true);
    assert.equal(fs.readFileSync(path.join(vault, "log.md"), "utf8"), edited);
    const index = (await hub.op("vault_index", { project: "demo" })).data;
    assert.deepEqual([index.projectName, index.total, index.notes[0].path], ["Demo", 2, "log.md"]);
});

test("a note written by another process is announced, and nothing is sent after watching ends", async () => {
    const hub = await quietHub();
    const append = (text) => runScript(`import { appendVaultNote } from ${JSON.stringify(moduleUrl("vault.mjs"))}; appendVaultNote(process.argv[1], "deep/first", process.argv[2]);`, [vault, text], isolatedEnv(home));
    await append("one");
    await until(() => areasOf(hub).includes("vault"));
    await quiet(hub);
    await readState(hub, { selectedNotePath: "first.md" });
    await pause(1500);
    assert.deepEqual(hub.events, []);

    assert.deepEqual((await hub.op("watch", { projects: [] })).data, { watching: 0 });
    await append("two");
    writeJson(configFile, sampleConfig(home, { notes: [] }));
    await pause(1500);
    assert.deepEqual(hub.events, []);
});

test("bursts become at most one event per second", async () => {
    const hub = await quietHub();
    for (let index = 0; index < 60; index++) {
        fs.writeFileSync(path.join(vault, `burst-${index % 7}.md`), `# ${index}\n`);
        await pause(40);
    }

    await pause(1200);
    const count = hub.events.length;
    assert.ok(count >= 2, String(count));
    const span = hub.events.at(-1).at - hub.events[0].at;
    assert.ok(span > (count - 1) * 1000 - 500, `${count} events in ${span} ms`);
});

test("run records are announced for the watched project only", async () => {
    const hub = await quietHub();
    const record = (id, project) => writeJsonAtomic(path.join(home.state, "runs", `${id}.json`), { id, project, status: "ok" });
    record("run-warmup", "demo");
    await until(() => areasOf(hub).includes("runs"));
    await quiet(hub);
    record("run-other", "elsewhere");
    await pause(1500);
    assert.deepEqual(hub.events, []);
    record("run-mine", "demo");
    await until(() => areasOf(hub).includes("runs"));
    assert.equal((await readState(hub, { selectedRunId: "run-mine" })).runDetail.id, "run-mine");
});

test("an agent that keeps its session file open is still announced as it works", async () => {
    const folder = path.join(home.agent, "sessions", "--demo--", "2026-01-05T10-00-00-000Z_0a1b2c3d-1111-7000-8000-000000000001");
    const file = path.join(folder, "Worker.jsonl");
    const line = (entry) => `${JSON.stringify({ timestamp: new Date().toISOString(), ...entry })}\n`;
    const session = (id, extra) => line({ type: "session", id, cwd: home.workspace, ...extra });
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(`${folder}.jsonl`, session("0a1b2c3d-1111-7000-8000-000000000001"));
    const handle = fs.openSync(file, "a");
    try {
        fs.writeSync(handle, session("0a1b2c3d-2222-7000-8000-000000000002", { parentSession: `${folder}.jsonl`, forkTrigger: "task" }));
        const hub = await quietHub();
        assert.equal((await readState(hub)).snapshot.runsSummary.activeCount, 1);
        fs.writeSync(handle, line({ type: "model_change", model: "mock/large" }));
        await until(() => areasOf(hub).includes("runs"));
    } finally {
        fs.closeSync(handle);
    }
});

test("a vault folder that disappears and returns is watched again without keeping the process busy", async () => {
    const hub = await quietHub();
    fs.rmSync(vault, { recursive: true });
    await until(() => areasOf(hub).includes("vault"));
    await quiet(hub);
    await pause(2200);
    assert.deepEqual(hub.events, []);
    fs.mkdirSync(vault, { recursive: true });
    await until(() => areasOf(hub).includes("vault"));
    hub.events.length = 0;
    await pause(1100);
    fs.writeFileSync(path.join(vault, "back.md"), "# Back\n");
    await until(() => areasOf(hub).includes("vault"));
});

test("unreadable settings keep routes, agent files and saves safe until they are restored", async () => {
    writeJson(configFile, sampleConfig(home, { categories: { ...sampleConfig(home).categories, custom: { label: "Custom", primary: { provider: "mock", profile: "omp", model: "large" } } } }));
    const first = await openHub();
    await ompSettled(first);
    await first.stop();
    const agents = path.join(home.agent, "agents");
    const readAgents = () => fs.readdirSync(agents).filter((name) => name.endsWith(".md")).map((name) => [name, fs.readFileSync(path.join(agents, name), "utf8")]);
    const written = readAgents();
    assert.ok(written.some(([name]) => name === "prism-custom.md"));

    const broken = `${fs.readFileSync(configFile, "utf8").trimEnd().slice(0, -1)},}`;
    fs.writeFileSync(configFile, broken);
    const hub = await openHub();
    await until(async () => !(await readState(hub)).snapshot.ompRefreshing);
    const { snapshot } = await readState(hub);
    assert.equal(snapshot.configStatus.state, "unreadable");
    assert.equal(snapshot.configStatus.path, configFile);
    assert.equal(snapshot.categories.custom.primary.model, "large");
    const refused = await hub.tool("ai_hub_swap_route", { id: "coding" });
    assert.deepEqual([refused.ok, refused.error.includes(configFile)], [false, true]);
    assert.equal(fs.readFileSync(configFile, "utf8"), broken);
    assert.deepEqual(readAgents(), written);

    const restored = await hub.tool("ai_hub_restore_config");
    assert.equal(restored.ok, true, restored.error);
    assert.equal(restored.text.includes("\n"), false);
    assert.equal(restored.data.configStatus.state, "ok");
    assert.equal(JSON.parse(fs.readFileSync(configFile, "utf8")).categories.custom.primary.model, "large");
    assert.deepEqual(readAgents(), written);
});

test("a folder belongs to the project whose vault it uses", async () => {
    const hub = await openHub();
    const inside = path.join(home.workspace, "src", "deep");
    const other = path.join(home.root, "work", "other");
    const plain = path.join(home.root, "work", "plain");
    for (const dir of [inside, path.join(other, ".git"), path.join(plain, "docs")]) {
        fs.mkdirSync(dir, { recursive: true });
    }

    await readState(hub, { project: plain });
    const { data } = await hub.op("project_ids", { folders: [home.workspace, inside, other, path.join(plain, "docs"), home.home] });
    assert.deepEqual(Object.values(data), ["demo", "demo", "other", "plain", "general"]);
});

test("usage counts every project but lists only this project's runs, newest first", async () => {
    const row = (minutes, project, model) => JSON.stringify({ ts: new Date(Date.now() - minutes * 60000).toISOString(), project, category: "coding", provider: "mock", model, status: "ok", durationMs: 10 });
    fs.writeFileSync(path.join(home.state, "usage.jsonl"), `${[row(9, "demo", "older"), row(1, "demo", "newer"), row(5, "other", "elsewhere"), row(3, undefined, "unknown")].join("\n")}\n`);
    const hub = await openHub();
    const modelsOf = (usage) => usage.recent.map((run) => run.model);
    const { usage } = (await readState(hub)).snapshot;
    assert.deepEqual([usage.totalRuns, modelsOf(usage)], [4, ["newer", "older"]]);
    const report = await hub.tool("ai_hub_get_usage", { project: "demo", limit: 1 });
    assert.deepEqual([report.data.usage.totalRuns, modelsOf(report.data.usage)], [4, ["newer"]]);
});

test("route tools fill empty routes, swap a pair and refuse what cannot work", async () => {
    const hub = await openHub();
    await ompSettled(hub);
    const unknown = await hub.tool("ai_hub_fill_routes", { provider: "mock", model: "missing" });
    assert.match(unknown.error, /no model called "missing"/);
    const filled = await hub.tool("ai_hub_fill_routes", { provider: "mock", model: "mock/small" });
    const routes = Object.values(filled.data.categories);
    assert.ok(routes.every((route) => route.primary.provider === "mock"));
    assert.equal(filled.data.categories.coding.primary.model, "large");
    assert.equal(filled.data.categories.writing.primary.model, "small");
    assert.match(filled.text, /^Set mock\/small as the primary model of \d+ routes\.$/);

    const swapped = await hub.tool("ai_hub_swap_route", { id: "coding" });
    assert.deepEqual([swapped.data.categories.coding.primary.model, swapped.data.categories.coding.fallback.model], ["small", "large"]);
    assert.match((await hub.tool("ai_hub_swap_route", { id: "review" })).error, /needs both a primary and a fallback/);
});

test("keeping a route hides its swap suggestion across restarts until its models change", async () => {
    const row = (model, status) => JSON.stringify({ ts: new Date().toISOString(), category: "coding", provider: "mock", model, status, durationMs: 10 });
    const rows = Array.from({ length: 6 }, () => [row("large", "error"), row("small", "ok")]).flat();
    fs.writeFileSync(path.join(home.state, "usage.jsonl"), `${rows.join("\n")}\n`);
    const first = await openHub();
    await ompSettled(first);
    assert.equal((await readState(first)).snapshot.routeHealth.coding.suggestion.kind, "swap");
    const kept = await first.tool("ai_hub_keep_route", { id: "coding" });
    assert.equal(kept.data.routeHealth.coding.suggestion, null);
    assert.equal((await first.tool("ai_hub_keep_route", { id: "nope" })).ok, false);
    const exported = await first.tool("ai_hub_export_config");
    assert.equal(exported.text.includes("suggestionKeptAt"), false);
    await first.stop();

    const hub = await openHub();
    await ompSettled(hub);
    assert.equal((await readState(hub)).snapshot.routeHealth.coding.suggestion, null);
    const upsert = (model) => hub.tool("ai_hub_upsert_category", { id: "coding", label: "Coding", primaryProvider: "mock", primaryModel: "large", fallbackProvider: "mock", fallbackModel: model });
    assert.ok((await upsert("small")).data.categories.coding.suggestionKeptAt);
    assert.equal((await upsert("other")).data.categories.coding.suggestionKeptAt, undefined);
    await hub.tool("ai_hub_keep_route", { id: "coding" });
    const swapped = await hub.tool("ai_hub_swap_route", { id: "coding" });
    assert.equal(swapped.data.categories.coding.suggestionKeptAt, undefined);
});

test("a kept route is suggested again after 14 days", async () => {
    const { buildRouteHealth } = await import("../lib/health.mjs");
    const now = Date.now();
    const { coding } = sampleConfig(home).categories;
    const row = (model, status) => ({ ts: new Date(now - 1000).toISOString(), category: "coding", provider: "mock", model, status, durationMs: 10 });
    const rows = Array.from({ length: 6 }, () => [row("large", "error"), row("small", "ok")]).flat();
    const suggestionAfter = (days) => buildRouteHealth({ cfg: { categories: { coding: { ...coding, suggestionKeptAt: new Date(now - days * 86400000).toISOString() } } }, rows, limits: {}, now }).coding.suggestion;
    assert.equal(suggestionAfter(13.9), null);
    assert.equal(suggestionAfter(14.1).kind, "swap");
});

test("a route without a model is ready and says it uses OMP's default model", async () => {
    const hub = await openHub();
    await ompSettled(hub);
    const { snapshot } = await readState(hub);
    const { ready, provider, model, reason, chain } = snapshot.categories.writing.resolved;
    assert.deepEqual([ready, provider, model, chain], [true, null, null, []]);
    assert.match(reason, /OMP's default model/);
    const tested = await hub.tool("ai_hub_classify_task", { prompt: "Write a README and the documentation" });
    assert.deepEqual([tested.data.category, tested.data.resolved.ready, tested.data.resolved.denied], ["writing", true, undefined]);
    assert.match(tested.text, /→ OMP's default model/);
    assert.equal((await hub.tool("ai_hub_resolve_route", { category: "writing" })).text, "writing → OMP's default model");
    const status = await hub.tool("ai_hub_status");
    assert.match(status.text, /writing: OMP's default model/);
    assert.equal(/null|NOT READY/.test(status.text), false);
});

test("change events keep coming after the clock is set back", async () => {
    const shift = path.join(home.root, "clock.mjs");
    fs.writeFileSync(shift, `import fs from "node:fs";
const now = Date.now;
Date.now = () => now() - (fs.existsSync(${JSON.stringify(path.join(home.root, "back"))}) ? 600000 : 0);`);
    const hub = await openHub({ nodeArgs: ["--import", new URL(`file:///${shift.replace(/\\/g, "/").replace(/^\//, "")}`).href] });
    await ompSettled(hub);
    await hub.op("watch", { projects: [home.workspace] });
    await quiet(hub);
    fs.writeFileSync(path.join(vault, "before.md"), "# Before\n");
    await until(() => areasOf(hub).includes("vault"));
    hub.events.length = 0;
    fs.writeFileSync(path.join(home.root, "back"), "");
    fs.writeFileSync(path.join(vault, "after.md"), "# After\n");
    await until(() => areasOf(hub).includes("vault"));
});

test("an unknown project name is refused and lists the known ones", async () => {
    const hub = await openHub();
    const refused = await hub.tool("vault_write", { project: "docs.site", path: "x", content: "x" });
    assert.deepEqual([refused.ok, /Known projects: demo/.test(refused.error)], [false, true]);
    assert.equal((await hub.op("vault_save", { project: "docs.site", path: "x", content: "x" })).ok, false);
    assert.deepEqual(fs.readdirSync(vault), ["first.md"]);
});

test("opening a folder keeps the name and vault of the project it belongs to", async () => {
    const custom = path.join(home.root, "own-vault");
    const project = { id: "demo", name: "My shop", workspacePath: "", path: custom, lastOpenedAt: "" };
    writeJson(configFile, sampleConfig(home, { vault: { rootPath: "", activeProject: "demo", projects: { demo: project } } }));
    const hub = await openHub();
    await readState(hub);
    const { name, path: vaultPath, workspacePath } = JSON.parse(fs.readFileSync(configFile, "utf8")).vault.projects.demo;
    assert.deepEqual([name, vaultPath, workspacePath], ["My shop", custom, home.workspace]);
});

test("files are deleted only for registered projects", async () => {
    const extra = path.join(home.state, "vaults", "loose");
    fs.mkdirSync(extra);
    const hub = await openHub();
    const refused = await hub.tool("vault_delete_project", { id: "loose", deleteFiles: true });
    assert.match(refused.error, /not a registered project/);
    assert.ok(fs.existsSync(extra));
    assert.equal((await hub.tool("vault_delete_project", { id: "demo", deleteFiles: true })).ok, true);
    assert.equal(fs.existsSync(vault), false);
});

test("an import preview changes nothing, and the import does what it said", async () => {
    const hub = await openHub();
    const configJson = JSON.stringify({ format: "ai-orchestrator-routing-v3", categories: { coding: { primary: { provider: "anthropic", model: "claude-x" }, systemHint: "Theirs" } } });
    const before = fs.readFileSync(configFile, "utf8");
    const preview = await hub.tool("ai_hub_import_config", { configJson, preview: true });
    assert.deepEqual(Object.keys(preview.data).sort(), ["mcps", "notes", "removed", "routes", "settings", "skipped"]);
    assert.deepEqual([preview.data.routes[0].primary, preview.data.routes[0].instructions], ["anthropic/claude-x", "Theirs"]);
    assert.equal(fs.readFileSync(configFile, "utf8"), before);
    const imported = await hub.tool("ai_hub_import_config", { configJson });
    assert.equal(imported.text, "Imported 1 route.");
    assert.equal(imported.data.categories.coding.primary.model, "claude-x");
    assert.notEqual(imported.data.categories.coding.systemHint, "Theirs");
    assert.equal((await hub.tool("ai_hub_import_config", { configJson: "{nope" })).ok, false);
});

test("a rate-limited model shows on its route until it is cleared", async () => {
    writeJson(path.join(home.state, "route-health.json"), { version: 1, limits: { "mock/large": { until: Date.now() + 3600000, reason: "Usage limit", seenAt: Date.now() } } });
    const hub = await openHub();
    const { snapshot } = await readState(hub);
    assert.equal(snapshot.routeHealth.coding.limited[0].selector, "mock/large");
    assert.deepEqual(snapshot.notes[0].reaches.includes("coding"), true);
    const cleared = await hub.tool("ai_hub_clear_limit", { selector: "mock/large" });
    assert.equal(cleared.text, "mock/large is no longer marked as rate-limited.");
    assert.deepEqual(cleared.data.routeHealth.coding.limited, []);
});
