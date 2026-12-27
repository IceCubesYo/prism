import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { readSessionChanges } from "../lib/changes.mjs";
import { getRunChanges } from "../lib/runs.mjs";
import { assistant, childSession, isolateHome, jsonLines, put, removeHome, writeJournal } from "./run-fixtures.mjs";

const home = isolateHome("changes");
const root = home.work;
const inRoot = (name) => path.join(root, name);
const base = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
let folderCount = 0;

after(() => removeHome(home));

function journalFolder(changes) {
    const folder = path.join(home.base, `session-${++folderCount}`);
    writeJournal(folder, changes);
    return folder;
}

function changedRows(diff) {
    return diff.split("\n").filter((line) => /^[+-](?!--|\+\+)/.test(line));
}

test("two agents interleaving on one file each get only their own hunks", () => {
    const file = inRoot("shared.txt");
    const folder = journalFolder([
        { agent: "Ada", parent: "Main", path: file, before: `${base.join("\n")}\n`, splices: [[1, 1, ["ada one", "ada extra"]], [20, 1, ["ada two"]]] },
        { agent: "Bob", parent: "Main", path: file, tool: "bash", splices: [[5, 1, ["bob"]]], blob: true },
        { agent: "Ada", parent: "Main", path: file, splices: [[0, 1, ["ada three"]]] },
        { agent: "Bob", parent: "Main", path: inRoot("bob.txt"), before: null, splices: [[0, 0, ["new", ""]]] },
    ]);
    const ada = readSessionChanges({ folder, agent: "Ada", root });
    assert.equal(ada.kind, "journal");
    assert.deepEqual(ada.files, [{ path: "shared.txt", status: "modified", additions: 4, deletions: 3 }]);
    assert.deepEqual(changedRows(ada.diff), ["-line 2", "+ada one", "+ada extra", "-line 21", "+ada two", "-line 1", "+ada three"]);
    const bob = readSessionChanges({ folder, agent: "Bob", root });
    assert.deepEqual(bob.files, [{ path: "shared.txt", status: "modified", additions: 1, deletions: 1 }, { path: "bob.txt", status: "added", additions: 1, deletions: 0 }]);
    assert.deepEqual(changedRows(bob.diff), ["-line 5", "+bob", "+new"]);
    assert.match(bob.diff, /--- \/dev\/null\n\+\+\+ b\/bob\.txt/);
});

test("edits made outside OMP between two changes are not blamed on the agent", () => {
    const file = inRoot("outside.txt");
    const folder = journalFolder([
        { agent: "Ada", path: file, before: "a\nb\nc\n", splices: [[0, 1, ["A"]]] },
        { agent: "Ada", path: file, before: "A\nb\nTHE USER\n", splices: [[1, 1, ["B"]]] },
    ]);
    const { diff } = readSessionChanges({ folder, agent: "Ada", root });
    assert.deepEqual(changedRows(diff), ["-a", "+A", "-b", "+B"]);
});

test("deleted files, files created and removed again, and undone edits are told apart", () => {
    const folder = journalFolder([
        { agent: "Ada", path: inRoot("gone.txt"), before: "one\ntwo", splices: [[0, 2, []]], deleted: true },
        { agent: "Ada", path: inRoot("scratch.txt"), before: null, splices: [[0, 0, ["x"]]] },
        { agent: "Ada", path: inRoot("scratch.txt"), splices: [[0, 1, []]], deleted: true },
        { agent: "Ada", path: inRoot("undone.txt"), before: "same", splices: [[0, 1, ["other"]]] },
        { agent: "Ada", path: inRoot("undone.txt"), splices: [[0, 1, ["same"]]] },
    ]);
    const { files } = readSessionChanges({ folder, agent: "Ada", root });
    assert.deepEqual(files, [{ path: "gone.txt", status: "deleted", additions: 0, deletions: 2 }]);
});

test("a diff over 400 KB is cut at a line and says so", () => {
    const folder = journalFolder([{ agent: "Ada", path: inRoot("big.txt"), before: null, splices: [[0, 0, Array.from({ length: 20000 }, (_, index) => `row ${index} ${"x".repeat(30)}`)]] }]);
    const changes = readSessionChanges({ folder, agent: "Ada", root });
    assert.equal(changes.truncated, true);
    assert.ok(Buffer.byteLength(changes.diff) <= 400 * 1024);
    assert.ok(changes.diff.endsWith("x\n"));
    assert.equal(changes.files[0].additions, 20000);
    assert.match(changes.note, /400 KB/);
});

test("a missing saved text is reported instead of guessed", () => {
    const folder = journalFolder([{ agent: "Ada", path: inRoot("lost.txt"), before: "a", splices: [[0, 1, ["b"]]] }]);
    fs.rmSync(path.join(folder, "blobs"), { recursive: true });
    const changes = readSessionChanges({ folder, agent: "Ada", root });
    assert.deepEqual(changes.files, []);
    assert.match(changes.note, /lost\.txt/);
});

test("without a journal the edit tool's own diffs are used, then a reason is given", () => {
    const stem = path.join(home.agent, "sessions", "-work", "2026-01-01T00-00-00-000Z_0a1b2c3d-0001-7000-8000-000000000001");
    const edit = { type: "message", message: { role: "toolResult", toolCallId: "a", toolName: "edit", isError: false, content: [], details: { path: inRoot("cart.ts"), diff: " 9|before\n-10|old\n+10|new\n+11|more\n 11|after\n\n 40|far\n+42|added" } } };
    const session = (id, entries) => jsonLines(childSession({ id, cwd: root, entries: [...entries, assistant("stop", { text: "ok" })] }));
    put(path.join(stem, "Editor.jsonl"), session("child-editor", [edit]));
    put(path.join(stem, "Reader.jsonl"), session("child-reader", []));
    const edited = getRunChanges("omp-child-editor");
    assert.equal(edited.kind, "edits");
    assert.deepEqual(edited.files, [{ path: "cart.ts", status: "modified", additions: 3, deletions: 1 }]);
    assert.match(edited.diff, /@@ -9,3 \+9,4 @@\n before\n-old\n\+new\n\+more\n after\n@@ -40,1 \+41,2 @@\n far\n\+added\n/);
    const none = getRunChanges("omp-child-reader");
    assert.deepEqual([none.kind, none.files, none.diff], ["none", [], ""]);
    assert.match(none.note, /no record/);
});
