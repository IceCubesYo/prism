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
const SETTLE_MS = 2000;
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

function readNow(file) {
    try {
        return fs.readFileSync(file);
    } catch (error) {
        if (error.code === "ENOENT")
            return null;

        throw error;
    }
}

/** While Windows replaces a file it can be gone for some 15 ms, with the new one still beside it under its temporary name. */
function isBeingReplaced(file) {
    if (process.platform !== "win32")
        return false;

    const folder = path.dirname(file);
    const name = path.basename(file).toLowerCase();
    const isFresh = (entry) => Math.abs(Date.now() - (fs.statSync(path.join(folder, entry), { throwIfNoEntry: false })?.mtimeMs ?? Date.now())) < SETTLE_MS;
    try {
        return fs.readdirSync(folder).some((entry) => entry.toLowerCase() === name || (entry.endsWith(".tmp") && entry.toLowerCase().startsWith(`${name}.`) && isFresh(entry)));
    } catch {
        return false;
    }
}

function readBytes(file) {
    for (let attempt = 0; ; attempt++) {
        try {
            const bytes = readNow(file);
            if (bytes || attempt >= 10 || !isBeingReplaced(file))
                return bytes;
        } catch (error) {
            if (!BUSY_CODES.has(error.code) || attempt >= 10)
                throw error;
        }

        pause(15);
    }
}

const decode = (bytes) => bytes.toString("utf8").replace(/^\uFEFF/, "");

export function parseJsonState(bytes) {
    if (!bytes)
        return { state: "missing", value: null, error: "" };

    const text = decode(bytes);
    try {
        return { state: "ok", value: JSON.parse(text), error: "" };
    } catch (error) {
        return { state: "unreadable", value: null, error: text.trim() ? error.message : "The file is empty" };
    }
}

export function readJsonState(file) {
    try {
        return parseJsonState(readBytes(file));
    } catch (error) {
        return { state: "unreadable", value: null, error: error.message };
    }
}

/** The bytes of a file other programs save too, or null when there is none. Many empty a file before they write it, so one emptied a moment ago is read again. */
export function readSettled(file) {
    const deadline = performance.now() + SETTLE_MS;
    for (;;) {
        const bytes = readBytes(file);
        const wasJustEmptied = bytes?.length === 0 && Math.abs(Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now())) < SETTLE_MS;
        if (!wasJustEmptied || performance.now() > deadline)
            return bytes;

        pause(15);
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

function holds(file, bytes) {
    const current = readNow(file);
    return bytes ? current?.equals(bytes) === true : current === null;
}

/** Returns false, and leaves the file alone, when it no longer holds the bytes in `replaces`. */
export function writeFileAtomic(file, text, { mode, sync = false, followLink = false, replaces } = {}) {
    const target = path.resolve(followLink ? linkTarget(file) : file);
    makeFolder(path.dirname(target));
    const temporary = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    const permissions = mode ?? fs.statSync(target, { throwIfNoEntry: false })?.mode ?? 0o666;
    const handle = fs.openSync(temporary, "w", (permissions & 0o777) | 0o200);
    let isCurrent = true;
    try {
        writeAndClose(handle, text, sync);
        whenFree(() => {
            isCurrent = replaces === undefined || holds(target, replaces);
            if (isCurrent)
                fs.renameSync(temporary, target);
        });
    } catch (error) {
        fs.rmSync(temporary, { force: true });
        throw error;
    }

    if (!isCurrent)
        fs.rmSync(temporary, { force: true });

    return isCurrent;
}

function readForUpdate(file) {
    try {
        return readSettled(file);
    } catch (error) {
        throw new Error(`${path.basename(file)} could not be read, so Prism left it alone. (${error.message})`);
    }
}

/** Change a file other programs save too, and return whether it was written. `change` gets its bytes, or null when there is none, and returns the new content, or undefined to leave the file alone. It runs again when the file changed meanwhile. With `copyLabel` the replaced bytes stay in the backups. */
export function updateSharedFile(file, change, { copyLabel, newMode, ...options } = {}) {
    for (let attempt = 0; attempt < 20; attempt++) {
        const bytes = readForUpdate(file);
        const content = change(bytes);
        if (content === undefined)
            return false;

        const copy = copyLabel ? keepCopy(file, copyLabel, bytes) : "";
        if (writeFileAtomic(file, content, { ...options, mode: bytes ? undefined : newMode, replaces: bytes }))
            return true;

        if (copy)
            fs.rmSync(copy, { force: true });
    }

    throw new Error(`${path.basename(file)} keeps changing, so Prism left it alone. Try again in a moment.`);
}

export function writeJsonAtomic(file, value, options) {
    writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, options);
}

export function writeTextIfChanged(file, text, options) {
    const bytes = readBytes(file);
    if (bytes && decode(bytes) === text)
        return false;

    writeFileAtomic(file, text, options);
    return true;
}

export function keepCopy(file, label, bytes = readBytes(file)) {
    if (!bytes)
        return "";

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const copy = path.join(stateDir(), "backups", `${path.basename(file)}.${label}.${stamp}`);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.writeFileSync(copy, bytes, { mode: (fs.statSync(file, { throwIfNoEntry: false })?.mode ?? 0o600) & 0o777 });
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
