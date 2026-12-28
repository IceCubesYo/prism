import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { readJson, renameWhenFree, stateDir, withLock, writeJsonAtomic } from "./files.mjs";
import { findProgram } from "./programs.mjs";
import { isPidAlive, mayStillWrite, recordFile, runLiveness, runsDir } from "./run-files.mjs";

const STATE_SUFFIX = ".worktree.json";
const CLAIM_REFRESH_MS = 10 * 1000;
const CLAIM_FRESH_MS = 60 * 1000;
const MAX_NESTED_REPOSITORIES = 50;
const REMOVE_ATTEMPTS = 3;
const REMOVE_PAUSE_MS = 250;
const GITLINK_MODE = "160000";
const NOTHING_LOST = /(?:^|\/)(?:\.DS_Store|Thumbs\.db|desktop\.ini)$|\.py[co]$/;
const NAMED_FILES = 5;
const GIT_LOCATION_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_NAMESPACE"];
const AUTHOR = { GIT_AUTHOR_NAME: "Prism", GIT_AUTHOR_EMAIL: "prism@localhost", GIT_COMMITTER_NAME: "Prism", GIT_COMMITTER_EMAIL: "prism@localhost" };

function worktreesDir() {
    return path.join(stateDir(), "worktrees");
}

function stateFile(runId) {
    return path.join(runsDir(), `${runId}${STATE_SUFFIX}`);
}

export function patchFile(runId) {
    return path.join(runsDir(), `${runId}.patch`);
}

function gitEnvironment(extra) {
    const env = { ...process.env };
    for (const name of GIT_LOCATION_VARIABLES) {
        delete env[name];
    }

    return { ...env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", ...extra };
}

function git(cwd, args, { env = {}, input } = {}) {
    const program = findProgram("git");
    if (!program)
        return Promise.reject(Object.assign(new Error("Git is not installed or not on PATH."), { missing: true, stderr: "" }));

    const config = ["core.fsmonitor=false", `core.hooksPath=${path.join(worktreesDir(), "no-hooks")}`, "core.safecrlf=false", "core.longpaths=true", "core.quotePath=false"];
    const flags = config.flatMap((entry) => ["-c", entry]);
    const options = { cwd, env: gitEnvironment(env), windowsHide: true, maxBuffer: 256 * 1024 * 1024 };
    return new Promise((resolve, reject) => {
        const child = execFile(program, [...flags, ...args], options, (error, stdout, stderr) => {
            if (!error) {
                resolve(stdout);
                return;
            }

            const failure = new Error(stderr.trim().split("\n").at(-1).replace(/^(?:fatal|error): /, "") || error.message);
            failure.stderr = stderr;
            reject(failure);
        });
        child.stdin.on("error", () => {});
        child.stdin.end(input);
    });
}

export function readWorktree(runId) {
    return readJson(stateFile(runId));
}

function saveWorktree(record) {
    writeJsonAtomic(stateFile(record.runId), record);
    return record;
}

function updateWorktree(runId, change) {
    return withLock(stateFile(runId), () => {
        const record = readWorktree(runId);
        return record ? saveWorktree({ ...record, ...change }) : null;
    });
}

export function worktreeSummary(record) {
    if (!record)
        return null;

    return { state: record.state, files: record.changed.length, additions: record.additions, deletions: record.deletions, message: record.message, canApply: record.state === "ready", canDiscard: isDiscardable(record) };
}

async function locateRepository(cwd) {
    try {
        const [root, prefix, index] = (await git(cwd, ["rev-parse", "--show-toplevel", "--show-prefix", "--git-path", "index"])).split("\n");
        return { repo: path.resolve(root), prefix, index: path.resolve(cwd, index) };
    } catch (error) {
        if (error.missing)
            throw new Error("Git is not installed or not on PATH, so Prism cannot make an isolated copy. Install git or run without the worktree option.");

        if (/not a git repository|must be run in a work tree/i.test(error.stderr))
            throw new Error(`${cwd} is not a git repository, so Prism cannot make an isolated copy. Run "git init" there first or run without the worktree option.`);

        throw new Error(`Git could not open ${cwd}: ${error.message}`);
    }
}

function without(paths) {
    return ["--", ".", ...paths.map((name) => `:(exclude,literal)${name}`)];
}

/** Git compares the content of files changed in the second the index was written, so the copy must not look newer than the index. */
function copyIndex(from, to) {
    const writtenAt = Math.floor(fs.statSync(from).mtimeMs / 1000);
    fs.copyFileSync(from, to);
    fs.utimesSync(to, writtenAt, writtenAt);
}

async function snapshotTree(cwd, sourceIndex, temporaryIndex, { env: location = {}, excluded = [] } = {}) {
    if (fs.existsSync(sourceIndex))
        copyIndex(sourceIndex, temporaryIndex);

    const env = { ...location, GIT_INDEX_FILE: temporaryIndex };
    try {
        await git(cwd, ["add", "-A", ...without(excluded)], { env });
        return (await git(cwd, ["write-tree"], { env })).trim();
    } catch (error) {
        error.emptyRepository = /'(.+?)\/?' does not have a commit checked out/.exec(error.stderr || "")?.[1] || "";
        throw error;
    } finally {
        fs.rmSync(temporaryIndex, { force: true });
        fs.rmSync(`${temporaryIndex}.lock`, { force: true });
    }
}

async function snapshotCommit(repo, index, runId) {
    let tree = "";
    try {
        tree = await snapshotTree(repo, index, path.join(worktreesDir(), `${runId}.index`));
    } catch (error) {
        if (!error.emptyRepository)
            throw error;

        throw new Error(`The folder ${error.emptyRepository} is a git repository of its own without any commit, so git cannot copy it. Commit there, add it to .gitignore, or delete its .git folder, then try again.`);
    }

    const head = await git(repo, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).catch(() => "");
    const parents = head.trim() ? ["-p", head.trim()] : [];
    return (await git(repo, ["commit-tree", tree, ...parents, "-m", `Prism snapshot for ${runId}`], { env: AUTHOR })).trim();
}

async function listLines(cwd, args) {
    return (await git(cwd, args).catch(() => "")).split("\n").filter(Boolean);
}

async function listOwnRefs(repo) {
    const branches = await listLines(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
    const stashes = await listLines(repo, ["stash", "list", "--format=%H%x09%gs"]);
    return { branches, stashes };
}

function removeTemporaryIndexes(runId) {
    for (const name of fs.existsSync(worktreesDir()) ? fs.readdirSync(worktreesDir()) : []) {
        if (name.startsWith(`${runId}.`))
            fs.rmSync(path.join(worktreesDir(), name), { force: true });
    }
}

async function removeFolder(dir) {
    for (let attempt = 1; attempt <= REMOVE_ATTEMPTS && fs.existsSync(dir); attempt++) {
        if (attempt > 1)
            await new Promise((resolve) => setTimeout(resolve, REMOVE_PAUSE_MS));

        await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
}

async function releaseCheckout(record) {
    if (record.dir) {
        await removeFolder(record.dir);
        removeTemporaryIndexes(record.runId);
    }

    if (record.repo && fs.existsSync(record.repo)) {
        await git(record.repo, ["worktree", "remove", "--force", "--force", record.dir]).catch(() => {});
        await git(record.repo, ["update-ref", "-d", record.ref]).catch(() => {});
    }

    return !record.dir || !fs.existsSync(record.dir);
}

async function releaseAndRecord(record) {
    const leftover = !(await releaseCheckout(record));
    return updateWorktree(record.runId, { leftover });
}

export async function createWorktree({ runId, cwd }) {
    const record = { runId, state: "active", repo: "", dir: "", gitDir: "", ref: `refs/prism/${runId}`, commit: "", pid: process.pid, changed: [], additions: 0, deletions: 0, message: "Working in an isolated copy.", kept: [], leftover: false, before: { branches: [], stashes: [] }, createdAt: new Date().toISOString() };
    try {
        const { repo, prefix, index } = await locateRepository(cwd);
        record.repo = repo;
        record.dir = path.join(worktreesDir(), runId);
        fs.mkdirSync(worktreesDir(), { recursive: true });
        saveWorktree(record);
        record.before = await listOwnRefs(repo);
        record.commit = await snapshotCommit(repo, index, runId);
        await git(repo, ["update-ref", record.ref, record.commit]);
        await git(repo, ["worktree", "add", "--detach", record.dir, record.commit]);
        record.gitDir = (await git(record.dir, ["rev-parse", "--absolute-git-dir"])).trim();
        saveWorktree(record);
        const workingDir = path.resolve(record.dir, prefix);
        fs.mkdirSync(workingDir, { recursive: true });
        return { cwd: workingDir, dir: record.dir };
    } catch (error) {
        const leftover = !(await releaseCheckout(record));
        saveWorktree({ ...record, state: "failed", leftover, message: error.message });
        throw error;
    }
}

function parseRawDiff(rawText) {
    const fields = rawText.split("\0");
    const files = [];
    const links = [];
    for (let index = 0; index + 1 < fields.length; index += 2) {
        const [oldMode, newMode, , , kind] = fields[index].slice(1).split(" ");
        const status = kind === "A" ? "added" : kind === "D" ? "deleted" : "modified";
        if (oldMode === GITLINK_MODE || newMode === GITLINK_MODE)
            links.push(fields[index + 1]);
        else
            files.push({ path: fields[index + 1], status, additions: 0, deletions: 0 });
    }

    return { files, links };
}

function addCounts(files, numbersText) {
    const byPath = new Map(files.map((file) => [file.path, file]));
    for (const row of numbersText.split("\0")) {
        const [additions, deletions, ...name] = row.split("\t");
        const file = byPath.get(name.join("\t"));
        if (file)
            Object.assign(file, { additions: Number(additions) || 0, deletions: Number(deletions) || 0 });
    }
}

async function collectTree(record, token) {
    const env = { GIT_DIR: record.gitDir, GIT_WORK_TREE: record.dir };
    const excluded = [];
    for (;;) {
        try {
            const tree = await snapshotTree(record.dir, path.join(record.gitDir, "index"), `${record.dir}.${token}.index`, { env, excluded });
            return { tree, excluded };
        } catch (error) {
            if (!error.emptyRepository || excluded.length >= MAX_NESTED_REPOSITORIES || excluded.includes(error.emptyRepository))
                throw error;

            excluded.push(error.emptyRepository);
        }
    }
}

async function filledSubmodules(record) {
    const rows = (await git(record.repo, ["ls-tree", "-r", "-z", record.commit])).split("\0");
    const names = rows.filter((row) => row.startsWith(`${GITLINK_MODE} `)).map((row) => row.slice(row.indexOf("\t") + 1));
    return names.filter((name) => {
        const dir = path.join(record.dir, name);
        return fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
    });
}

async function sortIgnored(record, changed) {
    const env = { GIT_DIR: record.gitDir, GIT_WORK_TREE: record.dir };
    const listed = await git(record.dir, ["ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z"], { env });
    if (!listed)
        return { work: [], output: [] };

    const matches = (await git(record.dir, ["check-ignore", "-v", "-z", "--stdin"], { env, input: listed })).split("\0");
    const editedRules = new Set(changed.map((file) => file.path).filter((name) => path.posix.basename(name) === ".gitignore"));
    const work = [];
    const output = [];
    for (let index = 0; index + 3 < matches.length; index += 4) {
        const source = matches[index];
        const name = matches[index + 3];
        if (NOTHING_LOST.test(name))
            continue;

        if (name.endsWith("/") && !editedRules.has(source))
            output.push(name);
        else
            work.push(name);
    }

    return { work, output };
}

async function collectChanges(record, token) {
    const { tree, excluded } = await collectTree(record, token);
    const compare = ["diff-tree", "-r", "--no-renames", "--no-ext-diff", "--no-textconv"];
    const { files, links } = parseRawDiff(await git(record.repo, [...compare, "--raw", "-z", record.commit, tree]));
    const range = [record.commit, tree, ...without(links)];
    addCounts(files, await git(record.repo, [...compare, "--numstat", "-z", ...range]));
    const patch = path.join(runsDir(), `${record.runId}.${token}.patch`);
    if (files.length)
        await git(record.repo, [...compare, "-p", "--binary", "--full-index", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", `--output=${patch}`, ...range]);

    const { work, output } = await sortIgnored(record, files);
    const nested = [...new Set([...excluded, ...links, ...(await filledSubmodules(record))])];
    const after = await listOwnRefs(record.repo);
    const branches = after.branches.filter((name) => !record.before.branches.includes(name));
    const stashes = after.stashes.filter((stash) => !record.before.stashes.includes(stash)).map((stash) => stash.split("\t")[1]);
    return { changed: files, patch, kept: [...nested, ...work], output, branches, stashes };
}

function countFiles(count) {
    return count === 1 ? "1 file" : `${count} files`;
}

function nameSome(names) {
    const named = names.slice(0, NAMED_FILES).join(", ");
    return names.length > NAMED_FILES ? `${named} and ${names.length - NAMED_FILES} more` : named;
}

function describeCollected(record, { changed, kept, output, branches, stashes }) {
    const parts = [changed.length ? `${countFiles(changed.length)} changed. Review the changes, then apply or discard them.` : kept.length ? "The agent's work could not be collected as a patch." : "The agent changed no files."];
    if (kept.length)
        parts.push(`Not included: ${nameSome(kept)}. Git does not track these, so the isolated copy stays at ${record.dir} until you discard this run.`);

    if (output.length)
        parts.push(`Files in folders that git ignores were left out: ${nameSome(output)}.`);

    if (branches.length)
        parts.push(`New branches in your repository since this run started: ${nameSome(branches)}.`);

    if (stashes.length)
        parts.push(`New stashes in your repository since this run started: ${nameSome(stashes)}.`);

    return parts.join(" ");
}

function claimWorktree(runId, isWanted) {
    return withLock(stateFile(runId), () => {
        const record = readWorktree(runId);
        if (!record || !isWanted(record))
            return { record, token: "", busy: false };

        const { claim, ...rest } = record;
        if (claim && isPidAlive(claim.pid) && Date.now() - claim.at < CLAIM_FRESH_MS)
            return { record, token: "", busy: true };

        const token = crypto.randomBytes(6).toString("hex");
        saveWorktree({ ...rest, claim: { token, pid: process.pid, at: Date.now() } });
        return { record: rest, token, busy: false };
    });
}

async function keepClaim(runId, token, action) {
    const refresh = setInterval(() => {
        try {
            withLock(stateFile(runId), () => {
                const record = readWorktree(runId);
                if (record?.claim?.token === token)
                    saveWorktree({ ...record, claim: { ...record.claim, at: Date.now() } });
            });
        } catch {}
    }, CLAIM_REFRESH_MS);
    try {
        return await action();
    } finally {
        clearInterval(refresh);
    }
}

function settleClaim(token, next, patch = "") {
    return withLock(stateFile(next.runId), () => {
        const current = readWorktree(next.runId);
        if (current?.claim?.token !== token) {
            if (patch)
                fs.rmSync(patch, { force: true });

            return { record: current, settled: false };
        }

        if (patch)
            renameWhenFree(patch, patchFile(next.runId));

        return { record: saveWorktree(next), settled: true };
    });
}

export function hasKeptCopy(record) {
    return Boolean(record.gitDir) && (record.state === "failed" || record.kept.length > 0) && fs.existsSync(record.dir);
}

function isDiscardable(record) {
    return record.state === "ready" || hasKeptCopy(record);
}

export function hasPendingWork(record) {
    return Boolean(record) && (record.state === "active" || record.state === "ready" || hasKeptCopy(record));
}

async function collectAndSettle(record, token) {
    let collected = null;
    try {
        collected = await collectChanges(record, token);
    } catch (error) {
        const place = fs.existsSync(record.dir) ? ` The files are still in ${record.dir}.` : "";
        return settleClaim(token, { ...record, state: "failed", message: `The changes could not be collected: ${error.message}${place}` });
    }

    const { changed, kept, patch } = collected;
    const total = (name) => changed.reduce((sum, file) => sum + file[name], 0);
    const state = changed.length ? "ready" : kept.length ? "failed" : "unchanged";
    const next = { ...record, state, changed, kept, additions: total("additions"), deletions: total("deletions"), leftover: !kept.length, message: describeCollected(record, collected) };
    return settleClaim(token, next, changed.length ? patch : "");
}

export async function finishWorktree(runId) {
    const isActive = (record) => record.state === "active";
    let claim = claimWorktree(runId, isActive);
    while (claim.busy) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        claim = claimWorktree(runId, isActive);
    }

    let { record } = claim;
    if (claim.token) {
        const unfinished = { ...record, state: "unchanged", leftover: true, message: "Stopped before the isolated copy was ready." };
        ({ record } = record.gitDir ? await keepClaim(runId, claim.token, () => collectAndSettle(record, claim.token)) : settleClaim(claim.token, unfinished));
    }

    return worktreeSummary(record?.leftover ? await releaseAndRecord(record) : record);
}

function rememberFiles(repo, changed) {
    return changed.map(({ path: name }) => {
        const file = path.join(repo, name);
        const stat = fs.lstatSync(file, { throwIfNoEntry: false });
        try {
            return { name, file, existed: Boolean(stat), mode: stat?.mode, content: stat?.isFile() ? fs.readFileSync(file) : null };
        } catch (error) {
            throw new Error(`Nothing was applied. ${name} could not be read (${error.code}). Close the program that uses it and try again.`);
        }
    });
}

function restoreFile({ file, existed, mode, content }) {
    if (!existed) {
        fs.rmSync(file, { force: true });
        return;
    }

    if (!content || (fs.existsSync(file) && fs.readFileSync(file).equals(content)))
        return;

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, { mode });
}

function restoreFiles(runId, remembered) {
    const rescue = path.join(stateDir(), "backups", runId);
    const failed = [];
    for (const entry of remembered) {
        try {
            restoreFile(entry);
        } catch {
            failed.push(entry.name);
            if (entry.content) {
                const copy = path.join(rescue, entry.name);
                fs.mkdirSync(path.dirname(copy), { recursive: true });
                fs.writeFileSync(copy, entry.content);
            }
        }
    }

    return { failed, rescue };
}

function conflictMessage(changed, stderr) {
    const lines = stderr.split("\n");
    const files = changed.map((file) => file.path).filter((name) => lines.some((line) => line.startsWith(`error: ${name}: `) || line.startsWith(`error: patch failed: ${name}:`)));
    if (!files.length)
        return `Nothing was applied. Git reported: ${lines.find(Boolean)?.replace(/^error: /, "") || "unknown error"}`;

    return `Nothing was applied. These files changed in your checkout since the run started: ${nameSome(files)}.`;
}

async function applyPatch(record) {
    const patch = patchFile(record.runId);
    if (!fs.existsSync(record.repo))
        throw new Error(`Nothing was applied. ${record.repo} no longer exists.`);

    const flags = ["apply", "--whitespace=nowarn"];
    await git(record.repo, [...flags, "--check", patch]).catch((error) => {
        throw new Error(conflictMessage(record.changed, error.stderr || error.message));
    });

    const remembered = rememberFiles(record.repo, record.changed);
    try {
        await git(record.repo, [...flags, patch]);
    } catch (error) {
        const { failed, rescue } = restoreFiles(record.runId, remembered);
        if (failed.length)
            throw new Error(`The changes were not applied: ${error.message} Every other file is back as it was, but these could not be restored: ${nameSome(failed)}. Their previous content is in ${rescue}.`);

        throw new Error(`Nothing was applied. Git could not write the files: ${error.message}`);
    }
}

const NOT_READY = {
    active: "This run is still working in its isolated copy. Wait for it to finish or stop it first.",
    applied: "These changes were already applied.",
    discarded: "These changes were already discarded.",
    unchanged: "This run changed no files.",
    failed: "This run has no changes to apply.",
};

export async function applyWorktree(runId) {
    const { record, token, busy } = claimWorktree(runId, ({ state }) => state === "ready");
    if (!record)
        throw new Error("This run did not use an isolated copy, so its changes are already in your checkout.");

    if (!token)
        throw new Error(busy ? "Prism is already working on these changes." : NOT_READY[record.state]);

    try {
        await keepClaim(runId, token, () => applyPatch(record));
    } catch (error) {
        settleClaim(token, record);
        throw error;
    }

    const rest = hasKeptCopy(record) ? ` Not included: ${nameSome(record.kept)}. The isolated copy is still at ${record.dir}.` : "";
    const message = `Applied ${countFiles(record.changed.length)} to your checkout. Nothing was staged.${rest}`;
    return worktreeSummary(settleClaim(token, { ...record, state: "applied", message }).record);
}

export async function discardWorktree(runId) {
    const { record, token, busy } = claimWorktree(runId, isDiscardable);
    if (!record)
        throw new Error("This run did not use an isolated copy, so there is nothing to discard.");

    if (!token)
        throw new Error(busy ? "Prism is already working on these changes." : NOT_READY[record.state]);

    const wasApplied = record.state === "applied";
    const change = wasApplied ? { message: "The changes were applied, and the isolated copy was removed." } : { state: "discarded", message: "The changes were discarded." };
    if (!wasApplied)
        fs.rmSync(patchFile(runId), { force: true });

    settleClaim(token, { ...record, ...change, kept: [], leftover: true });
    return worktreeSummary(await releaseAndRecord(record));
}

export async function dropWorktree(runId) {
    if (readWorktree(runId)?.state === "active" && mayStillWrite(readJson(recordFile(runId))))
        return false;

    await finishWorktree(runId);
    const record = readWorktree(runId);
    if (hasPendingWork(record))
        return false;

    if (record?.leftover)
        return false;

    fs.rmSync(patchFile(runId), { force: true });
    fs.rmSync(stateFile(runId), { force: true });
    return true;
}

export function listWorktreeIds() {
    try {
        return fs.readdirSync(runsDir()).filter((name) => name.endsWith(STATE_SUFFIX)).map((name) => name.slice(0, -STATE_SUFFIX.length));
    } catch {
        return [];
    }
}

export async function sweepWorktrees() {
    for (const runId of listWorktreeIds()) {
        const record = readWorktree(runId);
        if (!record)
            continue;

        const run = readJson(recordFile(runId));
        const isWorking = record.pid === process.pid || (run?.status === "running" && runLiveness(run) !== "dead") || mayStillWrite(run);
        if (record.leftover || (record.state === "active" && !isWorking))
            await finishWorktree(runId);
    }
}
