import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createTwoFilesPatch } from "diff";
import { patchFile } from "./worktree.mjs";

const DIFF_LIMIT = 400 * 1024;
const COMPARE_TIMEOUT_MS = 2000;
const DELETED = "-";
const BINARY_PATCH = /GIT binary patch\n(?:(?:literal|delta) \d+\n(?:[^\n]+\n)*\n)+/g;
const EDIT_ROW = /^([ +-])\s*(\d+) ?\|(.*)$/;
const EDIT_STATUS = { create: "added", add: "added", delete: "deleted", remove: "deleted" };

function readJsonLines(file) {
    const entries = [];
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
        if (!line.trim())
            continue;

        try {
            entries.push(JSON.parse(line));
        } catch {}
    }

    return entries;
}

export function applySplices(lines, splices) {
    const parts = [];
    let position = 0;
    for (const [start, removed, added] of splices) {
        parts.push(lines.slice(position, start), added);
        position = start + removed;
    }

    return [...parts, lines.slice(position)].flat();
}

function readBlob(folder, id) {
    return zlib.gunzipSync(fs.readFileSync(path.join(folder, "blobs", id))).toString("utf8");
}

function replayEntry(folder, state, entry, isOwn) {
    if (entry.base !== undefined) {
        state.lines = entry.base === null ? null : readBlob(folder, entry.base).split("\n");
        state.stretch = null;
    }

    if (state.lines === undefined)
        throw new Error("The text before this change is unknown.");

    const splices = typeof entry.edit === "string" ? JSON.parse(readBlob(folder, entry.edit)) : entry.edit;
    if (!isOwn)
        state.stretch = null;
    else if (!state.stretch) {
        state.stretch = { before: state.lines, after: state.lines };
        state.stretches.push(state.stretch);
    }

    state.lines = entry.sum === DELETED ? null : applySplices(state.lines || [], splices);
    if (isOwn)
        state.stretch.after = state.lines;
}

export function replayJournal(folder, agent) {
    const entries = readJsonLines(path.join(folder, "changes.jsonl")).filter((entry) => entry.type === "change");
    const isOwn = (entry) => !agent || entry.agent === agent;
    const touched = new Set(entries.filter(isOwn).map((entry) => entry.path));
    const files = new Map();
    for (const entry of entries) {
        if (!touched.has(entry.path))
            continue;

        if (!files.has(entry.path))
            files.set(entry.path, { path: entry.path, lines: undefined, stretch: null, stretches: [], broken: false });

        const state = files.get(entry.path);
        try {
            replayEntry(folder, state, entry, isOwn(entry));
        } catch {
            state.lines = undefined;
            state.stretch = null;
            state.broken ||= isOwn(entry);
        }
    }

    return [...files.values()];
}

function displayPath(file, root) {
    const relative = root ? path.relative(root, file) : file;
    const inside = relative && !relative.startsWith("..") && !path.isAbsolute(relative);
    return (inside ? relative : file).replace(/\\/g, "/");
}

function patchHeader(name, before, after) {
    const mode = before === null ? "new file mode 100644\n" : after === null ? "deleted file mode 100644\n" : "";
    return `diff --git a/${name} b/${name}\n${mode}`;
}

function comparePatch(name, before, after) {
    const oldText = before?.join("\n") ?? "";
    const newText = after?.join("\n") ?? "";
    const header = patchHeader(name, before, after);
    if (oldText.includes("\0") || newText.includes("\0"))
        return `${header}Binary files differ\n`;

    const patch = createTwoFilesPatch(before ? `a/${name}` : "/dev/null", after ? `b/${name}` : "/dev/null", oldText, newText, undefined, undefined, { context: 3, timeout: COMPARE_TIMEOUT_MS });
    return patch === undefined ? null : `${header}${patch.replace(/^=+\n/, "")}`;
}

function countRows(patch) {
    let additions = 0;
    let deletions = 0;
    let inHunk = false;
    for (const line of patch.split("\n")) {
        if (line.startsWith("@@"))
            inHunk = true;
        else if (line.startsWith("diff --git "))
            inHunk = false;
        else if (inHunk && line[0] === "+")
            additions++;
        else if (inHunk && line[0] === "-")
            deletions++;
    }

    return { additions, deletions };
}

function limitDiff(patches) {
    const diff = patches.join("");
    if (Buffer.byteLength(diff) <= DIFF_LIMIT)
        return { diff, truncated: false };

    const head = Buffer.from(diff).subarray(0, DIFF_LIMIT);
    return { diff: head.subarray(0, head.lastIndexOf(10) + 1).toString("utf8"), truncated: true };
}

function result(kind, files, patches, notes) {
    const { diff, truncated } = limitDiff(patches);
    if (truncated)
        notes.push("The diff is longer than 400 KB, so only its first part is shown.");

    return { kind, files, diff, truncated, note: notes.join(" ") };
}

function nameFiles(names) {
    return names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
}

function journalChanges(folder, agent, root) {
    const files = [];
    const patches = [];
    const broken = [];
    const tooDifferent = [];
    for (const file of replayJournal(folder, agent)) {
        const name = displayPath(file.path, root);
        if (file.broken)
            broken.push(name);

        const stretches = file.stretches.filter(({ before, after }) => before?.join("\n") !== after?.join("\n"));
        if (!stretches.length)
            continue;

        const compared = stretches.map(({ before, after }) => comparePatch(name, before, after));
        if (compared.includes(null))
            tooDifferent.push(name);

        const own = compared.filter(Boolean).join("");
        const status = stretches.at(-1).after === null ? "deleted" : stretches[0].before === null ? "added" : "modified";
        files.push({ path: name, status, ...countRows(own) });
        patches.push(own);
    }

    const notes = [];
    if (broken.length)
        notes.push(`OMP no longer has the saved text for ${nameFiles(broken)}, so those changes are incomplete.`);

    if (tooDifferent.length)
        notes.push(`${nameFiles(tooDifferent)} changed too much to compare line by line.`);

    return result("journal", files, patches, notes);
}

export function editPatch(name, status, rows) {
    const hunks = [];
    let hunk = null;
    let offset = 0;
    for (const row of rows.split("\n")) {
        const [, kind, number, text] = EDIT_ROW.exec(row) || [];
        if (!kind) {
            hunk = null;
            continue;
        }

        if (!hunk) {
            const oldStart = kind === "+" ? Number(number) - offset : Number(number);
            hunk = { oldStart, newStart: oldStart + offset, oldLines: 0, newLines: 0, rows: [] };
            hunks.push(hunk);
        }

        if (kind !== "+")
            hunk.oldLines++;

        if (kind !== "-")
            hunk.newLines++;

        offset += kind === "+" ? 1 : kind === "-" ? -1 : 0;
        hunk.rows.push(`${kind}${text}`);
    }

    const header = patchHeader(name, status === "added" ? null : [], status === "deleted" ? null : []);
    const names = `--- ${status === "added" ? "/dev/null" : `a/${name}`}\n+++ ${status === "deleted" ? "/dev/null" : `b/${name}`}\n`;
    return `${header}${names}${hunks.map((part) => `@@ -${part.oldStart},${part.oldLines} +${part.newStart},${part.newLines} @@\n${part.rows.join("\n")}\n`).join("")}`;
}

function editChanges(sessionFile, root) {
    const files = new Map();
    const patches = [];
    for (const { message } of readJsonLines(sessionFile)) {
        const details = message?.role === "toolResult" && !message.isError ? message.details : null;
        if (!details?.diff && !details?.perFileResults)
            continue;

        for (const edit of details.perFileResults || [details]) {
            if (!edit.diff)
                continue;

            const name = edit.path ? displayPath(path.resolve(root || "", edit.path), root) : "unknown file";
            const status = EDIT_STATUS[edit.op] || "modified";
            const patch = editPatch(name, status, edit.diff);
            const { additions, deletions } = countRows(patch);
            const known = files.get(name) || { path: name, status, additions: 0, deletions: 0 };
            files.set(name, { ...known, additions: known.additions + additions, deletions: known.deletions + deletions });
            patches.push(patch);
        }
    }

    if (!files.size)
        return result("none", [], [], ["OMP kept no record of file changes for this run."]);

    return result("edits", [...files.values()], patches, ["OMP kept no change journal for this run, so this shows only what the edit tool changed."]);
}

export function readSessionChanges({ folder, agent = "", sessionFile, root = "" }) {
    if (!fs.existsSync(path.join(folder, "changes.jsonl")))
        return editChanges(sessionFile, root);

    const changes = journalChanges(folder, agent, root);
    if (!changes.files.length && !changes.note)
        return { ...changes, note: "This agent changed no files." };

    return changes;
}

export function readWorktreeChanges(record) {
    let patch = "";
    try {
        patch = fs.readFileSync(patchFile(record.runId), "utf8").replace(BINARY_PATCH, "Binary files differ\n");
    } catch {}

    return result("worktree", record.changed, [patch], [record.message]);
}
