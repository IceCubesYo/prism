import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readJson, stateDir, writeFileAtomic, writeJsonAtomic } from "./files.mjs";

const COMMAND_MAX_AGE_MS = 30000;
const LEFTOVER_MAX_AGE_MS = 120000;
const REPLY_POLL_MS = 60;
const SIGN_OF_LIFE_MS = 15000;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

const signedAt = new Map();

export const NO_REPLY_MESSAGE = "The agent did not respond.";

function controlDir() {
    return path.join(stateDir(), "control");
}

function claimedFile(id) {
    return path.join(controlDir(), `${id}.claimed`);
}

function replyFile(id) {
    return path.join(controlDir(), `${id}.reply.json`);
}

function listControlFiles() {
    try {
        return fs.readdirSync(controlDir());
    } catch {
        return [];
    }
}

function removeLeftovers() {
    for (const name of listControlFiles()) {
        const file = path.join(controlDir(), name);
        const modifiedAt = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
        if (Date.now() - modifiedAt > LEFTOVER_MAX_AGE_MS)
            fs.rmSync(file, { force: true });
    }
}

function aliveFile(sessionId) {
    return path.join(controlDir(), `${sessionId}.alive`);
}

function signLife(sessionId) {
    if (performance.now() - (signedAt.get(sessionId) ?? -Infinity) < SIGN_OF_LIFE_MS)
        return;

    signedAt.set(sessionId, performance.now());
    try {
        writeFileAtomic(aliveFile(sessionId), "");
        removeLeftovers();
    } catch {}
}

export function lastSignOfLife(sessionId) {
    return fs.statSync(aliveFile(sessionId), { throwIfNoEntry: false })?.mtimeMs ?? 0;
}

export async function sendControl({ op, sessionId, text = "" }, { timeoutMs = 6000 } = {}) {
    if (!SESSION_ID_RE.test(String(sessionId || "")))
        return { ok: false, message: "This agent has no session to talk to yet. Try again in a moment." };

    removeLeftovers();
    const id = crypto.randomBytes(8).toString("hex");
    const command = path.join(controlDir(), `${sessionId}.${id}.json`);
    const deadline = Date.now() + timeoutMs;
    writeJsonAtomic(command, { op, text: String(text), createdAt: Date.now() });
    try {
        while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, REPLY_POLL_MS));
            const reply = readJson(replyFile(id));
            if (reply)
                return { ok: reply.ok === true, message: String(reply.message || "") };
        }

        return { ok: false, noReply: true, message: NO_REPLY_MESSAGE };
    } finally {
        for (const file of [command, claimedFile(id), replyFile(id)]) {
            fs.rmSync(file, { force: true });
        }
    }
}

export function takeControls(sessionId) {
    signLife(sessionId);
    const commands = [];
    const prefix = `${sessionId}.`;
    for (const name of listControlFiles()) {
        if (!name.startsWith(prefix) || !name.endsWith(".json"))
            continue;

        const id = name.slice(prefix.length, -".json".length);
        const claimed = claimedFile(id);
        try {
            fs.renameSync(path.join(controlDir(), name), claimed);
        } catch {
            continue;
        }

        const command = readJson(claimed);
        if (command && Date.now() - Number(command.createdAt) <= COMMAND_MAX_AGE_MS)
            commands.push({ id, op: command.op, text: command.text || "", createdAt: Number(command.createdAt) });
        else
            fs.rmSync(claimed, { force: true });
    }

    return commands.sort((a, b) => a.createdAt - b.createdAt).map(({ id, op, text }) => ({ id, op, text }));
}

export function finishControl(id, { ok, message = "" }) {
    if (!fs.existsSync(claimedFile(id)))
        return;

    writeJsonAtomic(replyFile(id), { ok: ok === true, message: String(message) });
    fs.rmSync(claimedFile(id), { force: true });
}
