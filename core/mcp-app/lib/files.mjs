import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BUSY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const HOST = os.hostname();
const UNSIGNED_LOCK_MS = 1000;
const WATCHED_MS = 2000;
const FOREIGN_LOCK_MS = 60 * 1000;
const LONGEST_HOLD_MS = 10 * 60 * 1000;
const heldLocks = new Set();
const unreleasedTokens = new Set();

export function stateDir() {
    return process.env.AI_ORCHESTRATOR_HOME ? path.resolve(process.env.AI_ORCHESTRATOR_HOME) : path.join(os.homedir(), ".ai-orchestrator");
}

export function ompAgentDir() {
    return process.env.PI_CODING_AGENT_DIR ? path.resolve(process.env.PI_CODING_AGENT_DIR) : path.join(os.homedir(), ".omp", "agent");
}

export function expandHome(value) {
    if (typeof value !== "string")
        return value;

    const text = value.trim();
    if (text === "~")
        return os.homedir();

    return /^~[\\/]/.test(text) ? path.join(os.homedir(), text.slice(2)) : text;
}

export function hashText(text) {
    return crypto.createHash("sha1").update(text).digest("hex").slice(0, 12);
}

export function pause(ms) {
    if (typeof Bun !== "undefined")
        Bun.sleepSync(ms);
    else
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function readText(file) {
    try {
        return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    } catch {
        return "";
    }
}

function readWhenFree(file) {
    for (let attempt = 0; ; attempt++) {
        try {
            return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
        } catch (error) {
            if (!BUSY_CODES.has(error.code) || attempt >= 10)
                throw error;

            pause(15);
        }
    }
}

export function readJsonState(file) {
    let text = "";
    try {
        text = readWhenFree(file);
    } catch (error) {
        return error.code === "ENOENT" ? { state: "missing", value: null, error: "" } : { state: "unreadable", value: null, error: error.message };
    }

    try {
        return { state: "ok", value: JSON.parse(text), error: "" };
    } catch (error) {
        return { state: "unreadable", value: null, error: text.trim() ? error.message : "The file is empty" };
    }
}

export function readJson(file, fallback = null) {
    const { state, value } = readJsonState(file);
    return state === "ok" ? value : fallback;
}

function whenFree(action) {
    for (let attempt = 0; ; attempt++) {
        try {
            action();
            return;
        } catch (error) {
            if (!BUSY_CODES.has(error.code) || attempt >= 40)
                throw error;

            pause(15);
        }
    }
}

export function renameWhenFree(from, to) {
    whenFree(() => fs.renameSync(from, to));
}

function makeFolder(dir) {
    const state = stateDir();
    const isState = dir === state || dir.startsWith(`${state}${path.sep}`);
    if (isState)
        fs.mkdirSync(state, { recursive: true, mode: 0o700 });

    fs.mkdirSync(dir, { recursive: true });
}

function linkTarget(file) {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())
        return file;

    return linkTarget(path.resolve(path.dirname(file), fs.readlinkSync(file)));
}

function writeAndClose(handle, text, sync) {
    try {
        fs.writeFileSync(handle, text, "utf8");
        if (sync)
            fs.fsyncSync(handle);
    } finally {
        fs.closeSync(handle);
    }
}

export function writeFileAtomic(file, text, { mode, sync = false, followLink = false } = {}) {
    const target = path.resolve(followLink ? linkTarget(file) : file);
    makeFolder(path.dirname(target));
    const temporary = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    const permissions = mode ?? fs.statSync(target, { throwIfNoEntry: false })?.mode ?? 0o666;
    const handle = fs.openSync(temporary, "w", (permissions & 0o777) | 0o200);
    try {
        writeAndClose(handle, text, sync);
        renameWhenFree(temporary, target);
    } catch (error) {
        fs.rmSync(temporary, { force: true });
        throw error;
    }
}

export function writeJsonAtomic(file, value, options) {
    writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, options);
}

export function writeTextIfChanged(file, text, options) {
    if (fs.existsSync(file) && readWhenFree(file) === text)
        return false;

    writeFileAtomic(file, text, options);
    return true;
}

export function keepCopy(file, label) {
    if (!fs.existsSync(file))
        return "";

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const copy = path.join(stateDir(), "backups", `${path.basename(file)}.${label}.${stamp}`);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(file, copy);
    return copy;
}

function isProcessAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0)
        return false;

    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code === "EPERM";
    }
}

function readLock(lock) {
    try {
        const { mtimeMs } = fs.statSync(lock);
        return { token: fs.readFileSync(lock, "utf8"), writtenAt: mtimeMs };
    } catch {
        return null;
    }
}

function isAbandoned({ token, writtenAt }, watchedMs) {
    if (!token)
        return watchedMs > UNSIGNED_LOCK_MS;

    const age = Date.now() - writtenAt;
    const [owner, , host] = token.split(":");
    if (host !== HOST)
        return watchedMs > WATCHED_MS && age > FOREIGN_LOCK_MS;

    if (unreleasedTokens.has(token) || !isProcessAlive(Number(owner)))
        return true;

    const isFromLastBoot = age > os.uptime() * 1000;
    return watchedMs > WATCHED_MS && (isFromLastBoot || age > LONGEST_HOLD_MS);
}

function removeAbandonedLock(lock, token) {
    const reaper = `${lock}.reaper`;
    try {
        fs.writeFileSync(reaper, "", { flag: "wx" });
    } catch {
        const startedAt = fs.statSync(reaper, { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
        if (Date.now() - startedAt > FOREIGN_LOCK_MS)
            fs.rmSync(reaper, { force: true });

        return;
    }

    try {
        if (readLock(lock)?.token === token)
            fs.rmSync(lock, { force: true });
    } finally {
        fs.rmSync(reaper, { force: true });
    }
}

function releaseLock(lock, token) {
    try {
        whenFree(() => {
            if (fs.readFileSync(lock, "utf8") === token)
                fs.unlinkSync(lock);
        });
    } catch {
        unreleasedTokens.add(token);
    }
}

export function withLock(file, action, { timeoutMs = 5000 } = {}) {
    const target = path.resolve(file);
    const key = process.platform === "win32" || process.platform === "darwin" ? target.toLowerCase() : target;
    if (heldLocks.has(key))
        return action();

    const lock = path.join(stateDir(), "locks", `${hashText(key)}.lock`);
    const token = `${process.pid}:${crypto.randomBytes(6).toString("hex")}:${HOST}`;
    const deadline = performance.now() + timeoutMs;
    const watched = { token: null, since: 0 };
    makeFolder(path.dirname(lock));
    for (;;) {
        try {
            fs.writeFileSync(lock, token, { flag: "wx" });
            break;
        } catch (error) {
            if (error.code !== "EEXIST" && !BUSY_CODES.has(error.code))
                throw error;
        }

        if (performance.now() > deadline)
            throw new Error(`${path.basename(file)} is being written by another Prism process. Try again in a moment.`);

        const current = readLock(lock);
        if (current && current.token !== watched.token)
            Object.assign(watched, { token: current.token, since: performance.now() });

        if (current && isAbandoned(current, performance.now() - watched.since))
            removeAbandonedLock(lock, current.token);

        pause(15);
    }

    heldLocks.add(key);
    try {
        return action();
    } finally {
        heldLocks.delete(key);
        releaseLock(lock, token);
    }
}
