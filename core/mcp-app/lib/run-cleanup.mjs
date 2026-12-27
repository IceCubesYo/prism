import fs from "node:fs";
import path from "node:path";
import { readJson } from "./files.mjs";
import { indexSessions, promptFile, recordFile, RUN_FILE_RE, runsDir, sessionIdsOf, SWARM_FILE_RE, systemPromptFile } from "./run-files.mjs";
import { dropWorktree, hasPendingWork, readWorktree, sweepWorktrees } from "./worktree.mjs";

const KEEP_RUNS = 80;
const KEEP_SWARMS = 30;
const ORPHAN_FILE_AGE_MS = 60 * 1000;
const ORPHAN_SESSION_AGE_MS = 60 * 60 * 1000;
const RUN_SIDE_FILE_RE = /^(run-[A-Za-z0-9_-]+)\.(?:prompt\.txt|system\.txt|(?:[0-9a-f]+\.)?patch|worktree\.json)$/;

function listRunsDir() {
    try {
        return fs.readdirSync(runsDir());
    } catch {
        return [];
    }
}

function ageOf(file) {
    const modifiedAt = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    return modifiedAt === undefined ? 0 : Date.now() - modifiedAt;
}

function removeSession(file) {
    fs.rmSync(file, { force: true });
    fs.rmSync(file.slice(0, -".jsonl".length), { recursive: true, force: true });
}

function removeSessions(removedIds) {
    const referenced = new Set();
    for (const name of listRunsDir()) {
        if (!RUN_FILE_RE.test(name))
            continue;

        for (const id of sessionIdsOf(readJson(path.join(runsDir(), name)))) {
            referenced.add(id);
        }
    }

    for (const [id, file] of indexSessions()) {
        if (!referenced.has(id) && (removedIds.has(id) || ageOf(file) > ORPHAN_SESSION_AGE_MS))
            removeSession(file);
    }
}

function removeTextFiles(id) {
    fs.rmSync(promptFile(id), { force: true });
    fs.rmSync(systemPromptFile(id), { force: true });
    for (const name of listRunsDir()) {
        if (name.startsWith(`${id}.`) && /\.[0-9a-f]+\.patch$/.test(name))
            fs.rmSync(path.join(runsDir(), name), { force: true });
    }
}

async function removeOrphanFiles() {
    const names = listRunsDir();
    const recorded = new Set(names.filter((name) => RUN_FILE_RE.test(name)).map((name) => name.slice(0, -".json".length)));
    const orphans = new Set();
    for (const name of names) {
        const id = RUN_SIDE_FILE_RE.exec(name)?.[1];
        if (id && !recorded.has(id) && ageOf(path.join(runsDir(), name)) > ORPHAN_FILE_AGE_MS)
            orphans.add(id);
    }

    for (const id of orphans) {
        if (await dropWorktree(id))
            removeTextFiles(id);
    }
}

export async function removeRuns(runs) {
    const sessions = new Set();
    const kept = [];
    for (const run of runs) {
        if (!(await dropWorktree(run.id))) {
            kept.push(run);
            continue;
        }

        for (const id of sessionIdsOf(run)) {
            sessions.add(id);
        }

        removeTextFiles(run.id);
        fs.rmSync(recordFile(run.id), { force: true });
    }

    await removeOrphanFiles();
    removeSessions(sessions);
    return kept.map((run) => {
        const worktree = readWorktree(run.id);
        return { ...run, heldFolder: worktree?.leftover && !hasPendingWork(worktree) ? worktree.dir : "" };
    });
}

function finishedBeyond(pattern, keep) {
    const finished = [];
    for (const name of listRunsDir()) {
        if (!pattern.test(name))
            continue;

        const file = path.join(runsDir(), name);
        const record = readJson(file);
        if (record && record.status !== "running")
            finished.push({ record, file, age: ageOf(file) });
    }

    return finished.sort((a, b) => a.age - b.age).slice(keep);
}

export async function pruneRuns() {
    await sweepWorktrees();
    await removeRuns(finishedBeyond(RUN_FILE_RE, KEEP_RUNS).map(({ record }) => record));
    for (const { file } of finishedBeyond(SWARM_FILE_RE, KEEP_SWARMS)) {
        fs.rmSync(file, { force: true });
    }
}
