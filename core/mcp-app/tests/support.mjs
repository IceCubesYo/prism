import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIGRATED = Object.fromEntries(["v2_1", "v3_0", "v3_5", "v4_0", "v4_1", "v5_2"].map((version) => [`${version}_migrated`, true]));
const FAKE_OMP = `import fs from "node:fs";
import path from "node:path";
const folder = import.meta.dirname;
const { delayMs = 0, models = [], units = [] } = JSON.parse(fs.readFileSync(path.join(folder, "omp.json"), "utf8"));
const command = process.argv.slice(2).join(" ");
fs.appendFileSync(path.join(folder, "calls.log"), command + "\\n");
const answers = { "--version": "omp 9.9.9", "models --json": JSON.stringify({ models }), "config list --json": "{}", "ps --all --json": JSON.stringify({ reports: [{ units }] }) };
setTimeout(() => console.log(answers[command] ?? "ok"), delayMs);
`;

const SLOW_SAVE = `const fs = require("node:fs");
const { parentPort, workerData } = require("node:worker_threads");
const handle = fs.openSync(workerData.file, "w");
parentPort.postMessage("emptied");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
fs.writeSync(handle, workerData.text);
fs.closeSync(handle);`;

export const moduleUrl = (name) => pathToFileURL(path.join(app, "lib", name)).href;
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(check, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const result = await check();
        if (result)
            return result;

        if (Date.now() > deadline)
            throw new Error("The expected state did not arrive in time");

        await pause(25);
    }
}

export function createHome() {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "prism-core-")));
    const dirs = { root, home: path.join(root, "home"), state: path.join(root, "state"), agent: path.join(root, "agent"), workspace: path.join(root, "work", "demo"), bin: path.join(root, "bin") };
    for (const dir of [...Object.values(dirs), path.join(dirs.workspace, ".git"), path.join(dirs.home, "AppData", "Roaming"), path.join(dirs.home, "AppData", "Local")]) {
        fs.mkdirSync(dir, { recursive: true });
    }

    return { ...dirs, remove: () => until(() => removed(root)) };
}

function removed(dir) {
    try {
        fs.rmSync(dir, { recursive: true, force: true });
        return true;
    } catch {
        return false;
    }
}

export function isolatedEnv(home, extra = {}) {
    const kept = Object.entries(process.env).filter(([name]) => !/^(?:OMP_|AGY_|PI_|TERN_|PRISM_|AI_ORCHESTRATOR)|_API_KEY$/i.test(name));
    return {
        ...Object.fromEntries(kept),
        USERPROFILE: home.home,
        HOME: home.home,
        APPDATA: path.join(home.home, "AppData", "Roaming"),
        LOCALAPPDATA: path.join(home.home, "AppData", "Local"),
        AI_ORCHESTRATOR_HOME: home.state,
        PI_CODING_AGENT_DIR: home.agent,
        OMP_BIN: path.join(home.bin, process.platform === "win32" ? "omp.cmd" : "omp"),
        AGY_BIN: path.join(home.bin, "no-agy"),
        ...extra,
    };
}

export function installFakeOmp(home, options) {
    fs.writeFileSync(path.join(home.bin, "omp.mjs"), FAKE_OMP);
    fs.writeFileSync(path.join(home.bin, "omp.json"), JSON.stringify(options));
    if (process.platform === "win32")
        fs.writeFileSync(path.join(home.bin, "omp.cmd"), `@"${process.execPath}" "%~dp0omp.mjs" %*\r\n`);
    else
        fs.writeFileSync(path.join(home.bin, "omp"), `#!/bin/sh\nexec "${process.execPath}" "${path.join(home.bin, "omp.mjs")}" "$@"\n`, { mode: 0o755 });
}

export function sampleConfig(home, extra = {}) {
    const route = (model) => ({ provider: "mock", profile: "omp", model });
    return {
        version: 5.2,
        ...MIGRATED,
        vault: { rootPath: "", activeProject: "demo", projects: { demo: { id: "demo", name: "Demo", workspacePath: home.workspace, path: "", lastOpenedAt: "" } } },
        categories: { coding: { primary: route("large"), fallback: route("small"), effort: "deep" }, review: { primary: route("small"), fallback: null } },
        notes: [{ id: "style", title: "Style", scope: "coding", content: "Use early returns.", enabled: true, updatedAt: "2026-01-01T00:00:00.000Z" }],
        ...extra,
    };
}

export function cpuMsOf(action) {
    const before = process.cpuUsage();
    action();
    const { user, system } = process.cpuUsage(before);
    return (user + system) / 1000;
}

export function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

export async function saveSlowly(file, text) {
    const editor = new Worker(SLOW_SAVE, { eval: true, workerData: { file, text } });
    const saved = once(editor, "exit");
    await once(editor, "message");
    return { saved };
}

export function runScript(source, args, env) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", source, ...args], { env, stdio: ["ignore", "ignore", "pipe"] });
        let errors = "";
        child.stderr.on("data", (chunk) => {
            errors += chunk;
        });
        child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(errors))));
    });
}

export async function startHub(home, { env = {}, nodeArgs = [] } = {}) {
    const script = process.env.PRISM_TEST_HUB || path.join(app, "hub-rpc.mjs");
    const child = spawn(process.execPath, [...nodeArgs, script], { cwd: home.root, env: isolatedEnv(home, env), stdio: ["pipe", "pipe", "pipe"] });
    const waiting = new Map();
    const events = [];
    let errors = "";
    let nextId = 0;
    child.stderr.on("data", (chunk) => {
        errors += chunk;
    });
    const exited = new Promise((resolve) => child.on("close", resolve));
    const ready = new Promise((resolve, reject) => {
        readline.createInterface({ input: child.stdout }).on("line", (line) => {
            const message = JSON.parse(line);
            if (message.ready)
                resolve();
            else if (message.event)
                events.push({ ...message, at: Date.now() });
            else
                waiting.get(message.id)(message);
        });
        exited.then(() => reject(new Error(errors)));
    });
    const request = (message) => new Promise((resolve, reject) => {
        const id = ++nextId;
        waiting.set(id, resolve);
        exited.then(() => reject(new Error(`The engine ended before it answered. ${errors}`)));
        child.stdin.write(`${JSON.stringify({ id, ...message })}\n`);
    });
    const stop = () => {
        child.stdin.end();
        return exited;
    };
    await ready;
    return { events, stop, op: (op, args) => request({ op, args }), tool: (tool, args = {}) => request({ tool, args }) };
}
