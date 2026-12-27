import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { resolveProject } from "../lib/projects.mjs";

let base = "";
let previousState = "";

function makeDir(...parts) {
    const dir = path.join(base, ...parts);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function makeRepo(...parts) {
    const dir = makeDir(...parts);
    fs.mkdirSync(path.join(dir, ".git"));
    return dir;
}

function configWith(...projects) {
    return { vault: { projects: Object.fromEntries(projects.map(([id, workspacePath]) => [id, { id, name: id, workspacePath }])) } };
}

before(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "prism-projects-")));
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

test("a subfolder of a repository uses the repository's vault before and after registration", () => {
    const repo = makeRepo("work", "shop");
    const nested = makeDir("work", "shop", "packages", "api");
    assert.equal(resolveProject({}, nested).id, "shop");
    assert.equal(resolveProject(configWith(["shop", repo]), nested).id, "shop");
    assert.equal(resolveProject({}, nested).path, path.join(base, "state", "vaults", "shop"));
});

test("two repositories with the same folder name get separate vaults", () => {
    const first = makeRepo("clients", "one", "api");
    const second = makeRepo("clients", "two", "api");
    const config = configWith(["api", first]);
    const resolved = resolveProject(config, second);
    assert.equal(resolveProject(config, first).id, "api");
    assert.match(resolved.id, /^api-[0-9a-f]{6}$/);
    assert.equal(resolved.registered, false);
    assert.equal(resolveProject(configWith(["api", first], [resolved.id, second]), path.join(second)).id, resolved.id);
});

test("a nested repository is its own project even inside a registered one", () => {
    const outer = makeRepo("mono");
    const inner = makeRepo("mono", "vendor", "lib");
    assert.equal(resolveProject(configWith(["mono", outer]), inner).id, "lib");
});

test("a folder without git inherits the closest registered parent folder", () => {
    const parent = makeDir("plain");
    const child = makeDir("plain", "notes", "deep");
    const closest = makeDir("plain", "notes");
    assert.equal(resolveProject(configWith(["plain", parent], ["notes", closest]), child).id, "notes");
});

test("a git worktree shares the vault of its main checkout", () => {
    const main = makeDir("tree", "app");
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: main, stdio: "ignore" });
    git("init");
    fs.writeFileSync(path.join(main, "a.txt"), "a");
    git("add", ".");
    git("commit", "-m", "first");
    const linked = path.join(base, "tree", "app-feature");
    git("worktree", "add", linked);
    assert.equal(resolveProject({}, linked).id, "app");
});

test("home and drive roots use the general vault, and a folder named general does not take it over", () => {
    assert.equal(resolveProject({}, os.homedir()).id, "general");
    assert.equal(resolveProject({}, path.parse(base).root).id, "general");
    assert.match(resolveProject({}, makeRepo("general")).id, /^general-[0-9a-f]{6}$/);
});
