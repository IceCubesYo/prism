import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { systemProgram } from "../lib/programs.mjs";
import { applyWorktree, createWorktree, discardWorktree, dropWorktree, finishWorktree, patchFile, readWorktree, sweepWorktrees } from "../lib/worktree.mjs";
import { assertNoLeftovers, createRepository, git, isolateHome, put, removeHome, snapshotFolder } from "./run-fixtures.mjs";

const home = isolateHome("worktree");
let count = 0;
let repo = "";
let runId = "";

after(() => removeHome(home));

beforeEach(() => {
    count++;
    runId = `run-test-${count}`;
    repo = createRepository(path.join(home.work, `repo ${count}`), { "staged.txt": "one\n", "edited.txt": "a\nb\nc\n", "removed.txt": "bye\n", ".gitignore": "ignored/\n", "sub/inner.txt": "inner\n" });
    put(path.join(repo, "staged.txt"), "one\nstaged\n");
    git(repo, "add", "staged.txt");
    put(path.join(repo, "edited.txt"), "a\nb\nc\nunstaged\n");
    put(path.join(repo, "untracked.txt"), "untracked\n");
    put(path.join(repo, "ignored", "secret.txt"), "ignored\n");
});

test("the copy holds staged, unstaged and untracked work, and the checkout stays byte-identical until apply", async () => {
    const before = snapshotFolder(repo);
    const copy = await createWorktree({ runId, cwd: path.join(repo, "sub") });
    assert.equal(copy.cwd, path.join(copy.dir, "sub"));
    assert.equal(fs.readFileSync(path.join(copy.dir, "staged.txt"), "utf8"), "one\nstaged\n");
    assert.equal(fs.readFileSync(path.join(copy.dir, "edited.txt"), "utf8"), "a\nb\nc\nunstaged\n");
    assert.equal(fs.readFileSync(path.join(copy.dir, "untracked.txt"), "utf8"), "untracked\n");
    assert.ok(!fs.existsSync(path.join(copy.dir, "ignored")));
    const binary = Buffer.from([0, 1, 2, 255, 10, 13, 0]);
    put(path.join(copy.dir, "edited.txt"), "a\nB\nc\nunstaged\n");
    put(path.join(copy.dir, "untracked.txt"), "untracked\nmore\n");
    put(path.join(copy.dir, "sub", "née.bin"), binary);
    fs.rmSync(path.join(copy.dir, "removed.txt"));
    git(copy.dir, "commit", "-q", "-a", "-m", "the agent commits");
    const summary = await finishWorktree(runId);
    assert.deepEqual([summary.state, summary.files, summary.additions, summary.deletions], ["ready", 4, 2, 2]);
    assert.deepEqual(readWorktree(runId).changed.map((file) => [file.path, file.status]), [["edited.txt", "modified"], ["removed.txt", "deleted"], ["sub/née.bin", "added"], ["untracked.txt", "modified"]]);
    assert.deepEqual(snapshotFolder(repo), before);
    assertNoLeftovers(assert, repo, home.state);
    const applied = await applyWorktree(runId);
    assert.equal(applied.state, "applied");
    const now = snapshotFolder(repo);
    assert.equal(now.index, before.index);
    assert.equal(fs.readFileSync(path.join(repo, "edited.txt"), "utf8"), "a\nB\nc\nunstaged\n");
    assert.equal(fs.readFileSync(path.join(repo, "untracked.txt"), "utf8"), "untracked\nmore\n");
    assert.ok(fs.readFileSync(path.join(repo, "sub", "née.bin")).equals(binary));
    assert.ok(!fs.existsSync(path.join(repo, "removed.txt")));
    await assert.rejects(applyWorktree(runId), /already applied/);
});

test("a conflicting apply changes nothing, names the files, and can be repeated later", async () => {
    const copy = await createWorktree({ runId, cwd: repo });
    put(path.join(copy.dir, "edited.txt"), "a\nagent\nc\nunstaged\n");
    put(path.join(copy.dir, "fresh.txt"), "agent\n");
    put(path.join(copy.dir, "staged.txt"), "agent\n");
    await finishWorktree(runId);
    put(path.join(repo, "edited.txt"), "a\nuser\nc\nunstaged\n");
    put(path.join(repo, "fresh.txt"), "user\n");
    const before = snapshotFolder(repo);
    await assert.rejects(applyWorktree(runId), (error) => /^Nothing was applied\./.test(error.message) && error.message.includes("edited.txt, fresh.txt") && !error.message.includes("staged.txt"));
    assert.deepEqual(snapshotFolder(repo), before);
    put(path.join(repo, "edited.txt"), "a\nb\nc\nunstaged\n");
    fs.rmSync(path.join(repo, "fresh.txt"));
    assert.equal((await applyWorktree(runId)).state, "applied");
});

test("files with Windows line endings keep them", async () => {
    git(repo, "config", "core.autocrlf", "true");
    put(path.join(repo, "edited.txt"), "a\r\nb\r\nc\r\n");
    const copy = await createWorktree({ runId, cwd: repo });
    assert.equal(fs.readFileSync(path.join(copy.dir, "edited.txt"), "utf8"), "a\r\nb\r\nc\r\n");
    put(path.join(copy.dir, "edited.txt"), "a\r\nB\r\nc\r\n");
    await finishWorktree(runId);
    await applyWorktree(runId);
    assert.equal(fs.readFileSync(path.join(repo, "edited.txt"), "utf8"), "a\r\nB\r\nc\r\n");
});

test("a repository without commits works, and an unchanged copy leaves no patch", async () => {
    const empty = path.join(home.work, "empty");
    fs.mkdirSync(empty);
    git(empty, "init", "-q");
    put(path.join(empty, "first.txt"), "first\n");
    const copy = await createWorktree({ runId, cwd: empty });
    assert.equal(fs.readFileSync(path.join(copy.dir, "first.txt"), "utf8").trim(), "first");
    const summary = await finishWorktree(runId);
    assert.equal(summary.state, "unchanged");
    assert.ok(!fs.existsSync(patchFile(runId)));
    assert.equal(git(empty, "for-each-ref"), "");
    await assert.rejects(applyWorktree(runId), /changed no files/);
});

test("a folder outside any repository is refused with a sentence and leaves nothing", async () => {
    const plain = path.join(home.work, "plain");
    fs.mkdirSync(plain);
    await assert.rejects(createWorktree({ runId, cwd: plain }), /is not a git repository/);
    assert.equal(readWorktree(runId).state, "failed");
    await dropWorktree(runId);
    assert.equal(readWorktree(runId), null);
    assertNoLeftovers(assert, repo, home.state);
});

test("a crashed run is collected by the sweep, a working one is left alone", async () => {
    const copy = await createWorktree({ runId, cwd: repo });
    put(path.join(copy.dir, "edited.txt"), "half done\n");
    await sweepWorktrees();
    assert.equal(readWorktree(runId).state, "active");
    const stateFile = path.join(home.state, "runs", `${runId}.worktree.json`);
    put(stateFile, JSON.stringify({ ...readWorktree(runId), pid: 999999999 }));
    await sweepWorktrees();
    assert.equal(readWorktree(runId).state, "ready");
    assertNoLeftovers(assert, repo, home.state);
    const discarded = await discardWorktree(runId);
    assert.equal(discarded.state, "discarded");
    assert.ok(!fs.existsSync(patchFile(runId)));
});

test("dropping a run collects a copy that was never collected and keeps its changes", async () => {
    const copy = await createWorktree({ runId, cwd: repo });
    put(path.join(copy.dir, "edited.txt"), "work\n");
    assert.equal(await dropWorktree(runId), false);
    assert.equal(readWorktree(runId).state, "ready");
    assertNoLeftovers(assert, repo, home.state);
    await discardWorktree(runId);
    assert.equal(await dropWorktree(runId), true);
    assert.equal(readWorktree(runId), null);
});

test("a worker killed while it deletes its copy leaves only the agent's real changes", async () => {
    const before = snapshotFolder(repo);
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "die-while-deleting.mjs");
    const killed = spawnSync(process.execPath, [script, runId, repo], { encoding: "utf8" });
    assert.equal(killed.stdout, "half deleted\n", killed.stderr);
    const { dir } = readWorktree(runId);
    assert.ok(fs.existsSync(dir) && !fs.existsSync(path.join(dir, "sub")));
    const summary = await finishWorktree(runId);
    assert.deepEqual([summary.state, summary.files], ["ready", 1]);
    assert.deepEqual(readWorktree(runId).changed.map((file) => [file.path, file.status]), [["edited.txt", "modified"]]);
    assertNoLeftovers(assert, repo, home.state);
    await applyWorktree(runId);
    const now = snapshotFolder(repo);
    assert.deepEqual(Object.keys(now.files), Object.keys(before.files));
    assert.equal(fs.readFileSync(path.join(repo, "edited.txt"), "utf8"), "by the agent\n");
});

test("a collector that lost its claim cannot replace a saved result", async () => {
    await createWorktree({ runId, cwd: repo });
    const slow = finishWorktree(runId);
    const { claim, ...record } = readWorktree(runId);
    assert.ok(claim.token);
    put(path.join(home.state, "runs", `${runId}.worktree.json`), JSON.stringify({ ...record, state: "ready", changed: [{ path: "x", status: "added", additions: 1, deletions: 0 }] }));
    assert.deepEqual([(await slow).state, readWorktree(runId).changed.length], ["ready", 1]);
    fs.rmSync(path.join(home.state, "runs", `${runId}.worktree.json`));
    fs.rmSync(record.dir, { recursive: true });
    git(repo, "worktree", "prune");
    git(repo, "update-ref", "-d", record.ref);
});

test("an apply that git cannot finish puts every file back", { skip: process.platform !== "win32" }, async () => {
    put(path.join(repo, "a-dir", "only.txt"), "only\n");
    put(path.join(repo, "m-locked.txt"), "m\n");
    put(path.join(repo, "z.txt"), "z of the user\n");
    const copy = await createWorktree({ runId, cwd: repo });
    fs.rmSync(path.join(copy.dir, "a-dir"), { recursive: true });
    for (const name of ["edited.txt", "m-locked.txt", "z.txt"]) {
        put(path.join(copy.dir, name), "by the agent\n");
    }

    await finishWorktree(runId);
    const before = snapshotFolder(repo);
    const locked = path.join(repo, "m-locked.txt").replaceAll("'", "''");
    const holder = spawn(path.join(path.dirname(systemProgram("x")), "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", `$file = [System.IO.File]::Open('${locked}', 'Open', 'Read', 'Read'); Write-Output held; Start-Sleep -Seconds 30`], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    await once(holder.stdout, "data");
    try {
        await assert.rejects(applyWorktree(runId), /^Error: Nothing was applied\. Git could not write the files/);
        assert.deepEqual(snapshotFolder(repo), before);
    } finally {
        const closed = once(holder, "close");
        holder.kill();
        await closed;
    }

    assert.equal((await applyWorktree(runId)).state, "applied");
});

test("work git cannot carry keeps the copy and is named", async () => {
    const library = createRepository(path.join(home.work, "library"), { "lib.txt": "v1\n" });
    git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", library, "vendor/lib");
    const copy = await createWorktree({ runId, cwd: repo });
    put(path.join(copy.dir, "vendor", "lib", "lib.txt"), "v2\n");
    put(path.join(copy.dir, "edited.txt"), "by the agent\n");
    put(path.join(copy.dir, "ignored", "out.txt"), "build output\n");
    createRepository(path.join(copy.dir, "tool"), { "tool.js": "1\n" });
    fs.mkdirSync(path.join(copy.dir, "fresh"));
    git(path.join(copy.dir, "fresh"), "init", "-q");
    const summary = await finishWorktree(runId);
    assert.deepEqual([summary.state, summary.files], ["ready", 1]);
    for (const name of ["vendor/lib", "tool", "fresh", copy.dir]) {
        assert.ok(summary.message.includes(name), `${name}: ${summary.message}`);
    }

    assert.match(summary.message, /git ignores were left out: ignored\//);
    assert.ok(!fs.readFileSync(patchFile(runId), "utf8").includes("Subproject"));
    const applied = await applyWorktree(runId);
    assert.match(applied.message, /Not included: .*vendor\/lib/);
    assert.ok(!fs.existsSync(path.join(repo, "tool")));
    assert.equal(await dropWorktree(runId), false);
    assert.equal((await discardWorktree(runId)).state, "applied");
    assertNoLeftovers(assert, repo, home.state);
});

test("a new ignored file keeps the copy, new files in an ignored folder do not", async () => {
    put(path.join(repo, ".gitignore"), "ignored/\n*.local\n");
    const copy = await createWorktree({ runId, cwd: repo });
    put(path.join(copy.dir, "ignored", "cache.bin"), "x");
    put(path.join(copy.dir, "config.local"), "work\n");
    const summary = await finishWorktree(runId);
    assert.equal(summary.state, "failed");
    assert.match(summary.message, /Not included: config\.local\./);
    assert.equal(fs.readFileSync(path.join(copy.dir, "config.local"), "utf8"), "work\n");
    await discardWorktree(runId);
    assertNoLeftovers(assert, repo, home.state);
    const second = `${runId}-b`;
    const other = await createWorktree({ runId: second, cwd: repo });
    put(path.join(other.dir, "ignored", "cache.bin"), "x");
    assert.equal((await finishWorktree(second)).state, "unchanged");
    assertNoLeftovers(assert, repo, home.state);
});

test("a change of the same length right after the copy was made is not missed", async () => {
    const copy = await createWorktree({ runId, cwd: repo });
    const file = path.join(copy.dir, "edited.txt");
    const swapped = fs.readFileSync(file, "utf8").toUpperCase();
    assert.notEqual(swapped, fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, swapped);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const summary = await finishWorktree(runId);
    assert.deepEqual([summary.state, summary.files], ["ready", 1]);
});

test("a busy folder deep inside the copy delays nothing and is removed later", { skip: process.platform !== "win32", timeout: 60000 }, async () => {
    const copy = await createWorktree({ runId, cwd: repo });
    const busy = path.join(copy.dir, "one", "two", "three", "four", "five");
    put(path.join(busy, "file.txt"), "work\n");
    const holder = spawn(process.execPath, ["-e", "console.log('here'); setInterval(() => {}, 1000)"], { cwd: busy, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    const closed = once(holder, "close");
    try {
        await once(holder.stdout, "data");
        const startedAt = Date.now();
        const summary = await finishWorktree(runId);
        assert.ok(Date.now() - startedAt < 8000, `took ${Date.now() - startedAt} ms`);
        assert.deepEqual([summary.state, summary.files, readWorktree(runId).leftover], ["ready", 1, true]);
    } finally {
        holder.kill();
        await closed;
    }
    await sweepWorktrees();
    assert.equal(readWorktree(runId).leftover, false);
    assertNoLeftovers(assert, repo, home.state);
});

test("branches and stashes the agent made are named and left alone", async () => {
    const copy = await createWorktree({ runId, cwd: repo });
    git(copy.dir, "checkout", "-q", "-b", "agent-branch");
    put(path.join(copy.dir, "edited.txt"), "stashed\n");
    git(copy.dir, "stash", "push", "-q", "-m", "half an idea");
    const { message } = await finishWorktree(runId);
    assert.match(message, /New branches .*: agent-branch\./);
    assert.match(message, /New stashes .*half an idea/);
    assert.match(git(repo, "branch", "--list", "agent-branch"), /agent-branch/);
});

test("a nested repository without commits is explained", async () => {
    fs.mkdirSync(path.join(repo, "scratch"));
    git(path.join(repo, "scratch"), "init", "-q");
    await assert.rejects(createWorktree({ runId, cwd: repo }), /The folder scratch is a git repository of its own without any commit/);
    assertNoLeftovers(assert, repo, home.state);
});

test("a git.exe inside the repository is never started", { skip: process.platform !== "win32" }, async () => {
    fs.copyFileSync(systemProgram("whoami.exe"), path.join(repo, "git.exe"));
    await createWorktree({ runId, cwd: repo });
    assert.equal((await finishWorktree(runId)).state, "unchanged");
});
