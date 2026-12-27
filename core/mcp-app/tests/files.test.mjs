import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hashText, readJson, readJsonState, withLock, writeFileAtomic, writeTextIfChanged } from "../lib/files.mjs";

const library = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "files.mjs")).href;
let base = "";
let previousState = "";

before(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "prism-files-")));
    previousState = process.env.AI_ORCHESTRATOR_HOME || "";
    process.env.AI_ORCHESTRATOR_HOME = path.join(base, "state");
});

after(() => {
    if (previousState)
        process.env.AI_ORCHESTRATOR_HOME = previousState;
    else
        delete process.env.AI_ORCHESTRATOR_HOME;

    fs.rmSync(base, { recursive: true, force: true });
});

function lockFileFor(file) {
    const target = path.resolve(file);
    return path.join(base, "state", "locks", `${hashText(process.platform === "win32" || process.platform === "darwin" ? target.toLowerCase() : target)}.lock`);
}

test("a missing file, broken JSON and an empty file are told apart", () => {
    const file = path.join(base, "config.json");
    assert.equal(readJsonState(file).state, "missing");
    fs.writeFileSync(file, '{"a": 1,}');
    assert.equal(readJsonState(file).state, "unreadable");
    fs.writeFileSync(file, "");
    assert.deepEqual(readJsonState(file), { state: "unreadable", value: null, error: "The file is empty" });
    fs.writeFileSync(file, '\uFEFF{"a": 1}');
    assert.deepEqual(readJsonState(file).value, { a: 1 });
});

test("a failed write leaves the original and no temporary files", () => {
    const dir = path.join(base, "atomic");
    const target = path.join(dir, "folder");
    fs.mkdirSync(path.join(target, "child"), { recursive: true });
    assert.throws(() => writeFileAtomic(target, "text"));
    assert.deepEqual(fs.readdirSync(dir), ["folder"]);
});

test("unchanged text is not rewritten", () => {
    const file = path.join(base, "same.txt");
    assert.equal(writeTextIfChanged(file, "one"), true);
    assert.equal(writeTextIfChanged(file, "one"), false);
    assert.equal(writeTextIfChanged(file, "two"), true);
});

test("concurrent processes never lose an update made under the lock", async () => {
    const file = path.join(base, "counter.json");
    fs.writeFileSync(file, '{"count": 0}');
    const script = `import { readJson, withLock, writeJsonAtomic } from ${JSON.stringify(library)};
const file = process.argv[1];
for (let i = 0; i < 25; i++) {
    withLock(file, () => writeJsonAtomic(file, { count: readJson(file).count + 1 }), { timeoutMs: 30000 });
}`;
    const workers = Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", script, file], { stdio: ["ignore", "ignore", "pipe"] });
        let errors = "";
        child.stderr.on("data", (chunk) => {
            errors += chunk;
        });
        child.on("close", (code) => code === 0 ? resolve() : reject(new Error(errors)));
    }));
    await Promise.all(workers);
    assert.equal(readJson(file).count, 100);
});

function plantLock(file, token, ageMs = 0) {
    const lock = lockFileFor(file);
    const writtenAt = new Date(Date.now() - ageMs);
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, token);
    fs.utimesSync(lock, writtenAt, writtenAt);
}

test("a lock left by a dead process is taken over at once", () => {
    const file = path.join(base, "left.json");
    plantLock(file, `999999999:left:${os.hostname()}`);
    assert.equal(withLock(file, () => "ran", { timeoutMs: 500 }), "ran");
    assert.deepEqual(fs.readdirSync(path.dirname(lockFileFor(file))), []);
});

test("a live owner keeps its lock however long it works, up to ten minutes", () => {
    const file = path.join(base, "guarded.json");
    const isRefused = (options) => assert.throws(() => withLock(file, () => "ran", options), /being written by another Prism process/);
    plantLock(file, `${process.ppid}:alive:${os.hostname()}`, 60000);
    isRefused({ timeoutMs: 2600 });
    plantLock(file, `${process.ppid}:alive:${os.hostname()}`, 11 * 60000);
    isRefused({ timeoutMs: 500 });
    assert.equal(withLock(file, () => "ran"), "ran");
});

test("a lock from another computer is only taken over when it is old", () => {
    const file = path.join(base, "shared.json");
    plantLock(file, "999999999:away:another-host");
    assert.throws(() => withLock(file, () => "ran", { timeoutMs: 2600 }), /being written by another Prism process/);
    plantLock(file, "999999999:away:another-host", 90000);
    assert.equal(withLock(file, () => "ran"), "ran");
});

test("a link is written through only when asked to", (context) => {
    const dir = path.join(base, "links");
    const real = path.join(dir, "real.txt");
    const link = path.join(dir, "link.txt");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(real, "old");
    try {
        fs.symlinkSync(real, link);
    } catch {
        context.skip("this account cannot create links");
        return;
    }

    writeFileAtomic(link, "through", { followLink: true });
    assert.deepEqual([fs.readFileSync(real, "utf8"), fs.lstatSync(link).isSymbolicLink()], ["through", true]);
    writeFileAtomic(link, "replaced");
    assert.deepEqual([fs.readFileSync(real, "utf8"), fs.lstatSync(link).isSymbolicLink()], ["through", false]);
});

test("a nested lock on the same file runs instead of waiting for itself", () => {
    const file = path.join(base, "nested.json");
    assert.equal(withLock(file, () => withLock(file, () => "inner")), "inner");
    assert.equal(fs.existsSync(lockFileFor(file)), false);
});
