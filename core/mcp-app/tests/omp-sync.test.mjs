import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { updateOmpMcpFile } from "../lib/omp-servers.mjs";
import { ompSyncStatus, syncPrismToOmp } from "../lib/omp-sync.mjs";
import { saveSlowly } from "./support.mjs";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const rules = fs.readFileSync(path.join(pluginRoot, "core", "rules", "AGENTS.md"), "utf8").replace(/\r\n/g, "\n").trim();
const block = `<!-- prism:start -->\n${rules}\n<!-- prism:end -->`;
const lastLine = "- **Global rules & preferences** belong in the **Notes** tab of Prism, not in a single project's Vault.";
const variables = ["AI_ORCHESTRATOR_HOME", "PI_CODING_AGENT_DIR", "AI_ORCHESTRATOR_OMP_MCP_CONFIG"];
let previous = {};
let base = "";

beforeEach(() => {
    previous = Object.fromEntries(variables.map((name) => [name, process.env[name]]));
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "prism-sync-")));
    process.env.AI_ORCHESTRATOR_HOME = path.join(base, "state");
    process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
    delete process.env.AI_ORCHESTRATOR_OMP_MCP_CONFIG;
});

afterEach(() => {
    for (const name of variables) {
        if (previous[name] === undefined)
            delete process.env[name];
        else
            process.env[name] = previous[name];
    }

    fs.rmSync(base, { recursive: true, force: true });
});

const at = (name) => path.join(base, "agent", name);
const read = (name) => fs.readFileSync(at(name), "utf8");

function put(name, content) {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), content);
}

function config(ids = ["coding", "design", "writing"]) {
    return { categories: Object.fromEntries(ids.map((id) => [id, { label: id, effort: "deep", primary: { provider: "mock", model: "a" }, fallback: { provider: "mock", model: "b" } }])) };
}

const sync = (cfg = config()) => syncPrismToOmp({ cfg, pluginRoot });

function snapshot() {
    const files = fs.readdirSync(base, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
    return Object.fromEntries(files.map((file) => [file, `${fs.statSync(file).mtimeMs}:${fs.readFileSync(file, "latin1")}`]));
}

function assertStable() {
    const before = snapshot();
    const result = sync();
    assert.deepEqual(snapshot(), before);
    return result;
}

const backups = () => (fs.existsSync(path.join(base, "state", "backups")) ? fs.readdirSync(path.join(base, "state", "backups")) : []);

test("a fresh home gets Prism's files, no config.yml, and a second run changes nothing", () => {
    assert.deepEqual(sync(), { problems: [], kept: [] });
    assert.equal(read("AGENTS.md"), `${block}\n`);
    assert.match(read("agents/designer.md"), /model:\n {2}- "mock\/a"\n {2}- "mock\/b"\nthinkingLevel: high/);
    assert.equal(fs.existsSync(at("config.yml")), false);
    assert.equal(JSON.parse(read("mcp.json")).mcpServers.prism.command, process.platform === "win32" ? process.execPath : "node");
    if (process.platform !== "win32")
        assert.equal(fs.statSync(at("mcp.json")).mode & 0o777, 0o600);

    assert.equal(assertStable(), ompSyncStatus());
});

test("mcp.json keeps everything that is not Prism's", () => {
    put("mcp.json", '{\n    "$schema": "x",\n    "mcpServers": {\n        "mine": { "command": "a", "env": { "K": "v" } },\n        "prism-vault": {},\n        "ai-orchestrator_hub": {},\n        "prism": { "command": "old", "timeout": 5 }\n    },\n    "disabledServers": ["q"]\n}\n');
    sync();
    const value = JSON.parse(read("mcp.json"));
    assert.deepEqual(Object.keys(value.mcpServers), ["mine", "prism"]);
    assert.deepEqual(value.mcpServers.mine, { command: "a", env: { K: "v" } });
    assert.equal(value.mcpServers.prism.timeout, 5);
    assert.deepEqual(value.disabledServers, ["q"]);
    assert.match(read("mcp.json"), /\n {4}"mcpServers"/);
    assert.equal(backups().filter((name) => name.startsWith("mcp.json")).length, 1);
    assertStable();
});

test("an unreadable mcp.json is left alone and reported", () => {
    for (const broken of ['{"mcpServers": {"mine": {},}}', '{"mcpServers": []}', "[]"]) {
        put("mcp.json", broken);
        const { problems } = sync();
        assert.equal(read("mcp.json"), broken);
        assert.deepEqual(problems.map((problem) => problem.target), ["mcp.json"]);
    }
});

test("what another program is saving at that moment survives in mcp.json and AGENTS.md", async () => {
    const doc = { $schema: "s", mcpServers: { mine: { command: "mine" } }, disabledServers: ["other"] };
    const saveDuring = async (name, text, action) => {
        put(name, "{}");
        const { saved } = await saveSlowly(at(name), text);
        action();
        await saved;
        return read(name);
    };
    const synced = JSON.parse(await saveDuring("mcp.json", JSON.stringify(doc), () => assert.deepEqual(sync().problems, [])));
    assert.deepEqual([synced.$schema, synced.mcpServers.mine, Boolean(synced.mcpServers.prism), synced.disabledServers], ["s", { command: "mine" }, true, ["other"]]);
    const added = JSON.parse(await saveDuring("mcp.json", JSON.stringify(doc), () => updateOmpMcpFile(({ mcpServers }) => {
        mcpServers.added = { command: "added" };
    })));
    assert.deepEqual(added, { ...doc, mcpServers: { ...doc.mcpServers, added: { command: "added" } } });
    assert.equal(await saveDuring("AGENTS.md", "# My rules\n", () => assert.deepEqual(sync().problems, [])), `# My rules\n\n${block}\n`);
});

test("the user's rules survive byte for byte around Prism's block", () => {
    const head = Buffer.from("\ufeff# Mine\r\nkeep \u00e9 \t \r\n\r\n", "utf8");
    const raw = Buffer.concat([head, Buffer.from([0xff, 0xfe, 0x0a])]);
    put("AGENTS.md", raw);
    sync();
    const added = fs.readFileSync(at("AGENTS.md"));
    assert.deepEqual(added.subarray(0, raw.length), raw);
    assertStable();
    put("AGENTS.md", Buffer.concat([head, Buffer.from("<!-- prism:start -->\nold $& text\n<!-- prism:end -->"), Buffer.from("\r\n  after  ")]));
    sync();
    assert.equal(read("AGENTS.md"), `${head}${block}\r\n  after  `);
    assertStable();
});

test("rules without markers are split at the last shipped line", () => {
    for (const newline of ["\n", "\r\n"]) {
        put("AGENTS.md", ["# Global Prism Mandate (v1.0.6)", "old", lastLine, "", "# My rules", "- mine", ""].join(newline));
        assert.deepEqual(sync().kept, []);
        assert.equal(read("AGENTS.md"), `${block}${["", "", "# My rules", "- mine", ""].join(newline)}`);
        assertStable();
    }

    put("AGENTS.md", `${rules}\n`);
    sync();
    assert.equal(read("AGENTS.md"), `${block}\n`);
});

test("old rules with an unknown ending are kept, copied and reported", () => {
    const edited = "# Global Prism Mandate\nold text\nmy own ending\n";
    put("AGENTS.md", edited);
    assert.equal(sync().kept[0].target, "AGENTS.md");
    assert.equal(read("AGENTS.md"), `${edited}\n${block}\n`);
    assert.equal(backups().length, 1);
    assert.equal(assertStable().kept.length, 1);
});

test("a designer.md written by the user survives sync, upgrade and route removal", () => {
    const mine = "---\nname: designer\n---\nMy designer\n";
    put("agents/designer.md", mine);
    put("agents/.prism-managed.json", JSON.stringify({ files: ["designer.md", "writer.md"], configSig: "" }));
    put("agents/writer.md", "Prism routed specialist for category `writing`.\n");
    assert.deepEqual(sync().kept.map((item) => item.target), ["agents/designer.md"]);
    assert.equal(read("agents/designer.md"), mine);
    assert.match(read("agents/writer.md"), /^---\nname: writer/);
    assertStable();
    sync(config(["coding"]));
    assert.equal(read("agents/designer.md"), mine);
    assert.equal(fs.existsSync(at("agents/writer.md")), false);
});

test("a Prism agent file edited later becomes the user's", () => {
    sync();
    const edited = `${read("agents/designer.md")}\nmy line\n`;
    put("agents/designer.md", edited);
    assert.deepEqual(sync().kept.map((item) => item.target), ["agents/designer.md"]);
    assert.deepEqual(sync(config(["coding"])).kept, []);
    assert.equal(read("agents/designer.md"), edited);

    sync();
    const writer = `${read("agents/writer.md")}\nmy line\n`;
    put("agents/writer.md", writer);
    assert.deepEqual(sync(config(["coding"])).kept.map((item) => item.target), ["agents/writer.md"]);
    assert.equal(read("agents/writer.md"), writer);
});

test("without a readable config the agent files stay", () => {
    sync();
    syncPrismToOmp({ cfg: null, pluginRoot });
    assert.equal(fs.existsSync(at("agents/designer.md")), true);
    assertStable();
});

const signature = JSON.stringify({ overrides: { designer: "mock/a", task: "mock/a" }, agentMcp: { task: ["prism", "x"] }, badge: true });
const oldRecord = JSON.stringify({ files: [], configSig: signature, eagerInited: true });

test("config.yml loses only what older versions wrote", () => {
    const original = [
        "# my settings",
        "theme:   dark   # odd spacing",
        "task:",
        "  # how many",
        "  maxConcurrency:  4",
        "  eager: preferred",
        "  showResolvedModelBadge: true",
        "  agentModelOverrides:",
        '    designer: "mock/a"',
        "    # my pick",
        '    task: "mine/z"',
        "  agentMcp:",
        "    task:",
        '      - "prism"',
        '      - "x"',
        "list:",
        "- a",
        "",
    ];
    const expected = original.filter((line, index) => ![6, 8, 11, 12, 13, 14].includes(index));
    for (const newline of ["\n", "\r\n"]) {
        put("agents/.prism-managed.json", oldRecord);
        put("config.yml", original.join(newline));
        const { problems, kept } = sync();
        assert.deepEqual(problems, []);
        assert.equal(read("config.yml"), expected.join(newline));
        assert.deepEqual(kept.map((item) => item.target), ["config.yml"]);
        assert.match(kept[0].detail, /agentModelOverrides\.task/);
        assertStable();
    }

    assert.ok(backups().some((name) => name.startsWith("config.yml")));
    put("config.yml", original.join("\n"));
    sync();
    assert.equal(read("config.yml"), original.join("\n"));
});

test("a task section with only Prism's values goes away, in block and flow style", () => {
    put("agents/.prism-managed.json", oldRecord);
    put("config.yml", 'a: 1\ntask:\n  # note\n  showResolvedModelBadge: true\n  agentModelOverrides:\n    task: "mock/a"\n  agentMcp: {}\nb: 2\n');
    sync();
    assert.equal(read("config.yml"), "a: 1\n# note\nb: 2\n");
    put("agents/.prism-managed.json", oldRecord);
    put("config.yml", '{ "a": 1, "task": { "eager": "always", "agentModelOverrides": { "task": "mock/a" } } }\n');
    sync();
    assert.match(read("config.yml"), /"a": 1, "task": \{ "eager": "always" \}/);
});

test("an unreadable config.yml is left alone, reported and cleaned later", () => {
    put("agents/.prism-managed.json", oldRecord);
    put("config.yml", "task: {eager: preferred\nb: [");
    assert.deepEqual(sync().problems.map((problem) => problem.target), ["config.yml"]);
    assert.equal(read("config.yml"), "task: {eager: preferred\nb: [");
    put("config.yml", "x: 1\ntask:\n  showResolvedModelBadge: true\n");
    assert.deepEqual(sync().problems, []);
    assert.equal(read("config.yml"), "x: 1\n");
});

test("kept comments never become part of a block scalar, and a user's eager stays", () => {
    const cases = [
        ["appendSystemPrompt: |\n  be brief\ntask:\n  # set by me\n  showResolvedModelBadge: true\n\n  # last words\n", "appendSystemPrompt: |\n  be brief\n# set by me\n\n# last words\n"],
        ["task:\n  prompt: |\n    be brief\n  agentModelOverrides:\n    # mine\n    task: mock/a\nz: 1\n", "task:\n  prompt: |\n    be brief\n  # mine\nz: 1\n"],
        ["task:\n  eager: preferred   # I want this\n  agentMcp: {}\n", "task:\n  eager: preferred   # I want this\n"],
    ];
    for (const [before, after] of cases) {
        put("agents/.prism-managed.json", oldRecord);
        put("config.yml", before);
        assert.deepEqual(sync().problems, []);
        assert.equal(read("config.yml"), after);
    }
});

test("one agent file that cannot be written stops neither the others nor their next update", (t) => {
    const withModel = (model) => {
        const cfg = config(["architecture", "design", "writing"]);
        for (const category of Object.values(cfg.categories)) {
            category.primary.model = model;
        }

        return cfg;
    };
    sync(withModel("one"));
    const blocked = at("agents/designer.md");
    const rename = fs.renameSync;
    const mock = t.mock.method(fs, "renameSync", (from, to) => {
        if (to === blocked)
            throw Object.assign(new Error("the file is locked"), { code: "EIO" });

        return rename(from, to);
    });
    const { problems, kept } = sync(withModel("two"));
    assert.deepEqual(problems.map((problem) => problem.target), ["agents/designer.md"]);
    assert.deepEqual(kept, []);
    assert.match(read("agents/designer.md"), /mock\/one/);
    assert.match(read("agents/architect.md"), /mock\/two/);
    assert.match(read("agents/writer.md"), /mock\/two/);
    mock.mock.restore();
    assert.deepEqual(sync(withModel("three")), { problems: [], kept: [] });
    for (const name of ["architect", "designer", "writer"]) {
        assert.match(read(`agents/${name}.md`), /mock\/three/);
    }
});

test("an unreadable list of managed files is reported and stops the sync", () => {
    sync();
    const broken = read("agents/.prism-managed.json").slice(0, 40);
    for (const content of [broken, "[]"]) {
        put("agents/.prism-managed.json", content);
        put("config.yml", "task:\n  showResolvedModelBadge: true\n");
        const before = snapshot();
        assert.deepEqual(sync(config(["coding"])).problems.map((problem) => problem.target), ["agents/.prism-managed.json"]);
        assert.deepEqual(snapshot(), before);
    }
});

test("files behind symlinks are written through the link", (t) => {
    const dotfiles = path.join(base, "dotfiles");
    fs.mkdirSync(dotfiles);
    fs.mkdirSync(at("agents"), { recursive: true });
    const contents = { "AGENTS.md": "# Mine\n", "mcp.json": "{}", "config.yml": "a: 1\ntask:\n  showResolvedModelBadge: true\n" };
    for (const [name, content] of Object.entries(contents)) {
        fs.writeFileSync(path.join(dotfiles, name), content);
        try {
            fs.symlinkSync(path.join(dotfiles, name), at(name));
        } catch (error) {
            t.skip(`symlinks are not allowed here (${error.code})`);
            return;
        }
    }

    put("agents/.prism-managed.json", oldRecord);
    assert.deepEqual(sync().problems, []);
    assert.ok(Object.keys(contents).every((name) => fs.lstatSync(at(name)).isSymbolicLink()));
    assert.match(fs.readFileSync(path.join(dotfiles, "AGENTS.md"), "utf8"), /prism:start/);
    assert.equal(fs.readFileSync(path.join(dotfiles, "config.yml"), "utf8"), "a: 1\n");
    assert.ok(JSON.parse(fs.readFileSync(path.join(dotfiles, "mcp.json"), "utf8")).mcpServers.prism);
});

test("old settings at the end of a CRLF file without a final newline are removed", () => {
    put("agents/.prism-managed.json", oldRecord);
    put("config.yml", 'a: 1\r\ntask:\r\n  showResolvedModelBadge: true\r\n  agentModelOverrides:\r\n    task: "mock/a"');
    assert.deepEqual(sync(), { problems: [], kept: [] });
    assert.equal(read("config.yml"), "a: 1");
    assertStable();
});

test("mcp.json keeps the link node was started through, except one that belongs to a single shell", { skip: process.platform !== "win32" }, () => {
    const moduleFile = pathToFileURL(path.join(pluginRoot, "core", "mcp-app", "lib", "omp-sync.mjs")).href;
    const source = `import { syncPrismToOmp } from ${JSON.stringify(moduleFile)}; syncPrismToOmp({ cfg: null, pluginRoot: ${JSON.stringify(pluginRoot)} });`;
    const real = fs.realpathSync(process.execPath);
    for (const [folder, isStable] of [["scoop/apps/nodejs/current", true], ["fnm_multishells/123_456", false]]) {
        const link = path.join(base, folder);
        fs.mkdirSync(path.dirname(link), { recursive: true });
        fs.symlinkSync(path.dirname(real), link, "junction");
        execFileSync(path.join(link, "node.exe"), ["--input-type=module", "-e", source]);
        assert.equal(JSON.parse(read("mcp.json")).mcpServers.prism.command, isStable ? path.join(link, "node.exe") : real);
        fs.rmdirSync(link);
    }
});
