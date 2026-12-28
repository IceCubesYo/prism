import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { createHome, isolatedEnv, moduleUrl, runScript, saveSlowly } from "./support.mjs";

let home;
let vault;
let root = "";

before(async () => {
    home = createHome();
    Object.assign(process.env, isolatedEnv(home));
    root = path.join(home.root, "vault");
    vault = await import("../lib/vault.mjs");
});

beforeEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
});

after(() => home.remove());

const noteFile = (name) => path.join(root, name);

test("a full read and save keeps every byte of a long note, including its line endings", () => {
    const text = `\uFEFF# Log\r\n\r\n${Array.from({ length: 900 }, (_, index) => `Line ${index}: entry`).join("\r\n")}\r\n\r\nEND`;
    fs.writeFileSync(noteFile("log.md"), text);
    const note = vault.readVaultNote(root, "log", { full: true });
    assert.equal(note.truncated, false);
    const saved = vault.writeVaultNote(root, "log", note.content, { baseVersion: note.version });
    assert.equal(fs.readFileSync(noteFile("log.md"), "utf8"), text);
    assert.equal(saved.version, note.version);
});

test("a save based on an old version is refused and names the current one", () => {
    fs.writeFileSync(noteFile("plan.md"), "first");
    const { version } = vault.readVaultNote(root, "plan", { full: true });
    fs.writeFileSync(noteFile("plan.md"), "second, longer");
    const current = vault.readVaultNote(root, "plan", { full: true }).version;
    assert.throws(() => vault.writeVaultNote(root, "plan", "mine", { baseVersion: version }), (error) => error.data.conflict && error.data.version === current);
    assert.equal(fs.readFileSync(noteFile("plan.md"), "utf8"), "second, longer");

    fs.rmSync(noteFile("plan.md"));
    assert.throws(() => vault.writeVaultNote(root, "plan", "mine", { baseVersion: current }), (error) => error.data.version === "");
    assert.equal(fs.existsSync(noteFile("plan.md")), false);
    assert.equal(vault.writeVaultNote(root, "plan", "mine", { baseVersion: "" }).created, true);
});

test("appends and patches from several processes all land", async () => {
    fs.writeFileSync(noteFile("shared.md"), "# Shared\n\n## A\n\n## B\n\ncount: \n");
    const script = `import { appendVaultNote, patchVaultNote } from ${JSON.stringify(moduleUrl("vault.mjs"))};
const [root, name] = process.argv.slice(1);
for (let index = 0; index < 12; index++) {
    appendVaultNote(root, "shared", "- " + name + index, index % 2 ? { heading: "A" } : {});
    patchVaultNote(root, "shared", "count: ", "count: x");
}`;
    const names = ["p", "q", "r", "s"];
    await Promise.all(names.map((name) => runScript(script, [root, name], isolatedEnv(home))));
    const text = fs.readFileSync(noteFile("shared.md"), "utf8");
    const missing = names.flatMap((name) => Array.from({ length: 12 }, (_, index) => `- ${name}${index}\n`)).filter((line) => !text.includes(line));
    assert.deepEqual(missing, []);
    assert.ok(text.includes(`count: ${"x".repeat(48)}\n`));
});

test("an append keeps what another program is saving at that moment", async () => {
    fs.writeFileSync(noteFile("log.md"), "old\n");
    const { saved } = await saveSlowly(noteFile("log.md"), "# Log\n\nsaved elsewhere\n");
    const { created } = vault.appendVaultNote(root, "log", "- mine");
    await saved;
    assert.deepEqual([created, fs.readFileSync(noteFile("log.md"), "utf8")], [false, "# Log\n\nsaved elsewhere\n- mine\n"]);
});

test("a save never replaces what another program saved a moment earlier", (context) => {
    const realSync = fs.fsyncSync;
    const saveBefore = (name, text) => context.mock.method(fs, "fsyncSync", (handle) => {
        fs.writeFileSync(noteFile(name), text);
        realSync(handle);
    }, { times: 1 });
    fs.writeFileSync(noteFile("plan.md"), "first");
    const { version } = vault.readVaultNote(root, "plan", { full: true });
    saveBefore("plan.md", "theirs");
    assert.throws(() => vault.writeVaultNote(root, "plan", "mine", { baseVersion: version }), (error) => error.data.conflict);
    saveBefore("new.md", "theirs too");
    assert.throws(() => vault.writeVaultNote(root, "new", "mine", { overwrite: false }), /already exists/);
    assert.deepEqual(["plan.md", "new.md"].map((name) => fs.readFileSync(noteFile(name), "utf8")), ["theirs", "theirs too"]);
    assert.deepEqual(fs.readdirSync(root).sort(), ["new.md", "plan.md"]);
});

test("the reading view stops at 5000 lines or 400 KB and says so", () => {
    fs.writeFileSync(noteFile("lines.md"), Array.from({ length: 6000 }, (_, index) => `${index}`).join("\n"));
    fs.writeFileSync(noteFile("wide.md"), Array.from({ length: 600 }, () => "w".repeat(1023)).join("\n"));
    fs.writeFileSync(noteFile("one.md"), "é".repeat(300 * 1024));
    fs.writeFileSync(noteFile("short.md"), "a\nb\n");
    const view = (name) => vault.readVaultNote(root, name, vault.READING_VIEW);
    assert.deepEqual([view("lines").shownLines, view("lines").lineCount, view("lines").truncated], [5000, 6000, true]);
    assert.deepEqual([view("wide").shownLines, view("wide").truncated], [400, true]);
    assert.deepEqual([Buffer.byteLength(view("one").content), view("one").shownLines, view("one").truncated], [400 * 1024, 1, true]);
    assert.deepEqual([view("short").content, view("short").shownLines, view("short").truncated], ["a\nb", 2, false]);
});

test("editing a note that is not UTF-8 is refused instead of damaging it", () => {
    const bytes = Buffer.from([0x23, 0x20, 0x63, 0x61, 0x66, 0xe9, 0x0a]);
    fs.writeFileSync(noteFile("latin.md"), bytes);
    assert.throws(() => vault.appendVaultNote(root, "latin", "more"), /not saved as UTF-8/);
    assert.deepEqual(fs.readFileSync(noteFile("latin.md")), bytes);
});

test("a rename keeps text another process just added to a linking note", async () => {
    fs.writeFileSync(noteFile("target.md"), "# Target\n");
    fs.writeFileSync(noteFile("hub.md"), "See [[target]].\n");
    const script = `import { appendVaultNote } from ${JSON.stringify(moduleUrl("vault.mjs"))};
for (let index = 0; index < 20; index++) {
    appendVaultNote(process.argv[1], "hub", "- line " + index);
}`;
    const appending = runScript(script, [root], isolatedEnv(home));
    for (let index = 0; index < 10; index++) {
        vault.renameVaultNote(root, index % 2 ? `moved${index - 1}` : index ? `moved${index - 1}` : "target", `moved${index}`);
        await new Promise((resolve) => setTimeout(resolve, 15));
    }

    await appending;
    const text = fs.readFileSync(noteFile("hub.md"), "utf8");
    assert.ok(text.includes("[[moved9]]"));
    assert.equal(text.match(/- line \d+\n/g).length, 20);
});

test("a note keeps its spelling on disk however it is addressed", () => {
    fs.writeFileSync(noteFile("01-Active.md"), "# Active\n");
    assert.equal(vault.readVaultNote(root, "01-active").path, "01-Active.md");
    if (process.platform !== "win32" && process.platform !== "darwin")
        return;

    fs.mkdirSync(noteFile("02-Notes"));
    assert.equal(vault.writeVaultNote(root, "01-ACTIVE.md", "new").path, "01-Active.md");
    assert.equal(vault.writeVaultNote(root, "02-notes/Topic", "x").path, "02-Notes/Topic.md");
    assert.deepEqual(fs.readdirSync(root).sort(), ["01-Active.md", "02-Notes"]);
    assert.equal(vault.renameVaultNote(root, "01-active", "01-active").to, "01-active.md");
    assert.ok(fs.readdirSync(root).includes("01-active.md"));
});

test("a rename never replaces another note", () => {
    fs.writeFileSync(noteFile("a.md"), "a");
    fs.writeFileSync(noteFile("b.md"), "b");
    assert.throws(() => vault.renameVaultNote(root, "a", "b"), /already exists/);
    assert.equal(fs.readFileSync(noteFile("b.md"), "utf8"), "b");
});

test("a case-only rename keeps both notes on a case-sensitive disk", (context) => {
    fs.writeFileSync(noteFile("Todo.md"), "one");
    if (fs.existsSync(noteFile("todo.md"))) {
        context.skip("this disk ignores case");
        return;
    }

    fs.writeFileSync(noteFile("todo.md"), "two");
    assert.throws(() => vault.renameVaultNote(root, "Todo", "todo"), /already exists/);
    assert.equal(fs.readFileSync(noteFile("todo.md"), "utf8"), "two");
});

test("names Windows cannot store are refused before anything is written", () => {
    for (const name of ["02-Notes/ADR: use sqlite", "why?", "02-Notes./a", "nul", "a|b", "folder /a", "line\nbreak"]) {
        assert.throws(() => vault.writeVaultNote(root, name, "x"), /cannot/, name);
        assert.throws(() => vault.appendVaultNote(root, name, "x"), /cannot/, name);
    }

    fs.writeFileSync(noteFile("a.md"), "a");
    assert.throws(() => vault.renameVaultNote(root, "a", "b?"), /cannot/);
    assert.deepEqual(fs.readdirSync(root), ["a.md"]);
});

test("long hostile lines do not slow the vault down, and short ones still link", () => {
    const lines = [`${"abcdef0123".repeat(30000)} x.md`, "[".repeat(300000), `<!--${"[[a".repeat(100000)}`, `${"a".repeat(300000)}.md`, `title${" ".repeat(300000)}x`];
    lines.forEach((line, index) => fs.writeFileSync(noteFile(`long${index}.md`), `${line}\n`));
    fs.writeFileSync(noteFile("front.md"), `---\n${lines[4]}\n---\n# Front\n`);
    fs.writeFileSync(noteFile("many.md"), `${`${"a.".repeat(2000)}md`}\n`.repeat(100));
    fs.writeFileSync(noteFile("linker.md"), "See ./front.md and (notes/../front.md), https://x.y/z.md\n");
    const started = performance.now();
    const notes = vault.scanVault(root);
    assert.ok(performance.now() - started < 1500, String(performance.now() - started));
    assert.deepEqual(notes.find((note) => note.path === "linker.md").links.map((link) => link.resolvedPath), ["front.md", "front.md"]);
});

test("a project name that matches nothing is an error, never the active project", () => {
    const cfg = { vault: { activeProject: "app", projects: { app: { name: "App" }, "my-site": { name: "Site" } } } };
    assert.throws(() => vault.resolveProjectVault(cfg, "docs.site"), /no project called "docs\.site".*app, my-site/);
    assert.equal(vault.resolveProjectVault(cfg, "My Site").id, "my-site");
    assert.equal(vault.resolveProjectVault(cfg, "brand-new").id, "brand-new");
    assert.equal(vault.resolveProjectVault(cfg).id, "app");
});

test("in a custom vaults root only folders Prism created are listed", () => {
    fs.mkdirSync(noteFile("recipes"));
    vault.initVaultStructure(noteFile("recipes"));
    vault.initVaultStructure(noteFile("made"));
    const cfg = { vault: { rootPath: root, activeProject: "known", projects: { known: {} } } };
    assert.deepEqual(vault.listProjectVaults(cfg).map(({ id }) => id).sort(), ["known", "made"]);
});

test("in a custom vaults root vaults of older versions are found, and nothing is added to any folder", () => {
    const files = ["old/01-Active.md", "notes-only/02-Notes/a.md", "recipes/soup.md", "recipes/notes/b.md"];
    for (const file of files) {
        fs.mkdirSync(path.dirname(noteFile(file)), { recursive: true });
        fs.writeFileSync(noteFile(file), "x");
    }

    const list = () => fs.readdirSync(root, { recursive: true }).sort();
    const before = list();
    const cfg = { vault: { rootPath: root, activeProject: "old", projects: {} } };
    assert.deepEqual(vault.listProjectVaults(cfg).map(({ id }) => id).sort(), ["notes-only", "old"]);
    assert.deepEqual(list(), before);
});

test("the index lists the newest notes first and follows changes on disk", () => {
    fs.writeFileSync(noteFile("old.md"), "# Old\n");
    fs.utimesSync(noteFile("old.md"), 1000, 1000);
    fs.writeFileSync(noteFile("new.md"), "# New\n");
    assert.deepEqual(vault.indexVault(root).notes.map(({ title }) => title), ["New", "Old"]);
    fs.rmSync(noteFile("new.md"));
    assert.deepEqual(vault.indexVault(root), { total: 1, notes: [{ path: "old.md", title: "Old", folder: "", tags: [], updatedAt: "1970-01-01T00:16:40.000Z" }] });
});
