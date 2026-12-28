import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const here = path.dirname(fileURLToPath(import.meta.url));
export const pluginRoot = path.join(here, "..", "..", "..");
export const scriptsDir = path.join(pluginRoot, "core", "skills", "prism", "scripts");

export function isolateHome(label) {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `prism-${label}-`)));
    const folders = { base, home: path.join(base, "home"), state: path.join(base, "state"), agent: path.join(base, "agent"), work: path.join(base, "work") };
    for (const folder of Object.values(folders)) {
        fs.mkdirSync(folder, { recursive: true });
    }

    Object.assign(process.env, { USERPROFILE: folders.home, HOME: folders.home, APPDATA: folders.home, LOCALAPPDATA: folders.home, AI_ORCHESTRATOR_HOME: folders.state, PI_CODING_AGENT_DIR: folders.agent, AGY_BIN: path.join(base, "no-agy") });
    for (const name of ["AI_ORCHESTRATOR_VAULT", "AI_ORCHESTRATOR_PROJECT", "AI_ORCHESTRATOR_VAULTS_ROOT", "PRISM_WORKER"]) {
        delete process.env[name];
    }

    return folders;
}

export function put(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

export function removeHome({ base }) {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

export function git(cwd, ...args) {
    return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
}

export function createRepository(dir, files) {
    fs.mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q");
    git(dir, "config", "core.autocrlf", "false");
    for (const [name, content] of Object.entries(files)) {
        put(path.join(dir, name), content);
    }

    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    return dir;
}

export function snapshotFolder(dir) {
    const files = {};
    for (const name of fs.readdirSync(dir, { recursive: true }).sort()) {
        const file = path.join(dir, name);
        if (!name.startsWith(".git") && fs.statSync(file).isFile())
            files[name.replaceAll("\\", "/")] = fs.readFileSync(file).toString("base64");
    }

    return { files, index: fs.readFileSync(path.join(dir, ".git", "index")).toString("base64"), head: git(dir, "rev-parse", "HEAD"), branch: git(dir, "branch", "--show-current"), stash: git(dir, "stash", "list") };
}

export function assertNoLeftovers(assert, repo, state) {
    assert.equal(git(repo, "for-each-ref", "refs/prism"), "");
    assert.equal(git(repo, "worktree", "list", "--porcelain").match(/^worktree /gm).length, 1);
    const folder = path.join(state, "worktrees");
    assert.deepEqual(fs.existsSync(folder) ? fs.readdirSync(folder) : [], []);
}

export function installFakeOmp({ base }) {
    const script = path.join(here, "fixtures", "fake-omp.mjs");
    const windows = process.platform === "win32";
    const file = path.join(base, windows ? "omp.cmd" : "omp");
    fs.writeFileSync(file, windows ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    process.env.OMP_BIN = file;
    process.env.FAKE_OMP_PLAN = path.join(base, "plan.json");
    process.env.FAKE_OMP_LOG = path.join(base, "calls.jsonl");
}

export function planFakeOmp(plan) {
    fs.writeFileSync(process.env.FAKE_OMP_PLAN, JSON.stringify(plan));
    fs.rmSync(process.env.FAKE_OMP_LOG, { force: true });
}

export function fakeOmpCalls() {
    return fs.existsSync(process.env.FAKE_OMP_LOG) ? fs.readFileSync(process.env.FAKE_OMP_LOG, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
}

export function minutesAgo(minutes) {
    return new Date(Date.now() - minutes * 60000).toISOString();
}

export function jsonLines(entries) {
    return entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
}

export function assistant(stopReason, { text = "", model = "atlas", error, timestamp = minutesAgo(5), ...extra } = {}) {
    return { type: "message", timestamp, message: { role: "assistant", provider: "mock", model, stopReason, usage: { input: 100, output: 10, cacheRead: 5, cacheWrite: 0, cost: { total: 0.01 } }, content: text ? [{ type: "text", text }] : [], ...(error ? { errorMessage: error } : {}), ...extra } };
}

export function childSession({ id, cwd, agent = "task", prompt = "Do the thing", entries = [] }) {
    return [
        { type: "title", v: 1, title: "", updatedAt: minutesAgo(10) },
        { type: "session", version: 3, id, timestamp: minutesAgo(10), cwd, parentSession: "parent.jsonl", forkTrigger: "task" },
        { type: "model_change", timestamp: minutesAgo(10), model: "mock/atlas" },
        { type: "thinking_level_change", timestamp: minutesAgo(10), thinkingLevel: "high" },
        { type: "session_init", timestamp: minutesAgo(10), systemPrompt: ["You are an agent."], agent, task: prompt },
        { type: "message", timestamp: minutesAgo(9), message: { role: "user", content: [{ type: "text", text: `Complete assignment thoroughly:\n\n${prompt}` }] } },
        ...entries,
    ];
}

export function sessionExit(timestamp = minutesAgo(1)) {
    return { type: "custom", customType: "session_exit", timestamp, data: { reason: "dispose", kind: "normal", recordedAt: timestamp } };
}

export function writeJournal(folder, changes) {
    let count = 0;
    const saveBlob = (text) => {
        const id = `blob-${count++}`;
        put(path.join(folder, "blobs", id), zlib.gzipSync(text));
        return id;
    };
    const lines = changes.map(({ before, splices, blob, deleted, ...change }) => ({ type: "change", at: Date.now(), tool: "edit", ...change, ...(before === undefined ? {} : { base: before === null ? null : saveBlob(before) }), edit: blob ? saveBlob(JSON.stringify(splices)) : splices, sum: deleted ? "-" : "sum" }));
    put(path.join(folder, "changes.jsonl"), jsonLines(lines));
}
