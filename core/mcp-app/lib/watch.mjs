import fs from "node:fs";
import path from "node:path";
import { ompAgentDir, readJson, stateDir } from "./files.mjs";
import { dirMatchesProject, locateOmpRun, scanOmpSubagents } from "./omp-runs.mjs";

const SEND_EVERY_MS = 1000;
const SETTLE_MS = 100;
const RETRY_MS = 2000;
const RECENT_MS = 5000;
const GROWTH_EVERY_MS = 1500;
const GROWTH_FOR_MS = 15 * 60 * 1000;
const STATE_AREAS = { "config.json": "config", "route-health.json": "config", "usage.jsonl": "runs" };

function readStat(file) {
    try {
        return fs.statSync(file);
    } catch {
        return null;
    }
}

const describeStat = (stat) => (stat ? `${stat.size}:${stat.mtimeMs}` : "");

function watchFolder(dir, { recursive, accepts, onChange }) {
    const seen = new Map();
    let watcher = null;
    let retryTimer = null;
    let armedAt = 0;

    function arm() {
        try {
            watcher = fs.watch(dir, { recursive });
        } catch {
            return false;
        }

        armedAt = Date.now();
        watcher.on("change", receive);
        watcher.on("error", waitForFolder);
        return true;
    }

    function waitForFolder() {
        watcher?.close();
        watcher = null;
        retryTimer ??= setInterval(() => {
            if (!arm())
                return;

            clearInterval(retryTimer);
            retryTimer = null;
            onChange("");
        }, RETRY_MS);
    }

    function isRealChange(kind, name) {
        const stat = readStat(path.join(dir, name));
        const before = seen.get(name);
        const now = describeStat(stat);
        seen.set(name, now);
        if (kind === "rename")
            return true;

        if (!stat || stat.isDirectory())
            return false;

        const isRecent = stat.mtimeMs >= armedAt || Math.abs(Date.now() - stat.mtimeMs) < RECENT_MS;
        return before === undefined ? isRecent : before !== now;
    }

    function receive(kind, name) {
        const folderGone = kind === "rename" && (path.isAbsolute(name || "") || !fs.existsSync(dir));
        if (folderGone) {
            waitForFolder();
            onChange("");
        } else if (!name)
            onChange("");
        else if (accepts(name) && isRealChange(kind, name))
            onChange(name);
    }

    if (!arm())
        waitForFolder();

    return () => {
        watcher?.close();
        clearInterval(retryTimer);
    };
}

const pathParts = (name) => name.split(/[\\/]/);
const isVaultPath = (name) => !name.endsWith(".tmp") && !pathParts(name).some((part) => part.startsWith("."));
const isRunRecord = (name) => /^(?:run|swarm)-[^\\/]*\.json$/.test(name);

function isAgentPath(name) {
    const parts = pathParts(name);
    return parts.length > 2 && /^[^.].*\.(?:jsonl|md)$/.test(parts.at(-1)) && parts.at(-1) !== "changes.jsonl";
}

export function createChangeFeed({ send, describeProject, readConfig, onSettingsFile }) {
    const folders = new Map();
    const growing = new Map();
    const runProjects = new Map();
    const pending = new Set();
    let hints = [];
    let projects = [];
    let cfg = null;
    let muted = false;
    let sentAt = -Infinity;
    let sendTimer = null;
    let growthTimer = null;

    function flush() {
        sendTimer = null;
        sentAt = performance.now();
        const areas = [...pending];
        pending.clear();
        send(areas);
    }

    function notify(area) {
        if (muted)
            return;

        pending.add(area);
        sendTimer ??= setTimeout(flush, Math.max(SETTLE_MS, sentAt + SEND_EVERY_MS - performance.now()));
    }

    const isWatched = (projectId) => projects.some(({ id }) => id === projectId);

    function stateChanged(name) {
        if (!name || name === "config.json") {
            onSettingsFile();
            retarget();
        }

        notify(STATE_AREAS[name] || "config");
    }

    function runChanged(name) {
        if (name && !runProjects.has(name)) {
            const record = readJson(path.join(stateDir(), "runs", name));
            if (record)
                runProjects.set(name, record.project);
        }

        if (!runProjects.has(name) || isWatched(runProjects.get(name)))
            notify("runs");
    }

    function sessionChanged(name) {
        const root = path.join(ompAgentDir(), "sessions");
        const folder = path.join(root, pathParts(name)[0]);
        if (name && !projects.some(({ id }) => dirMatchesProject(folder, id, cfg)))
            return;

        if (name.endsWith(".jsonl"))
            followGrowth(path.join(root, name));

        notify("runs");
    }

    function followGrowth(file) {
        growing.set(file, { size: describeStat(readStat(file)), until: Date.now() + GROWTH_FOR_MS });
        growthTimer ??= setInterval(checkGrowth, GROWTH_EVERY_MS);
    }

    function checkGrowth() {
        for (const [file, known] of growing) {
            const size = describeStat(readStat(file));
            if (size && size !== known.size) {
                followGrowth(file);
                notify("runs");
            } else if (!size || Date.now() > known.until)
                growing.delete(file);
        }

        if (!growing.size)
            stopGrowthChecks();
    }

    function stopGrowthChecks() {
        clearInterval(growthTimer);
        growthTimer = null;
    }

    function followRunningAgents() {
        growing.clear();
        for (const { id } of projects) {
            for (const run of scanOmpSubagents({ project: id, cfg }).runs.filter(({ status }) => status === "running")) {
                followGrowth(locateOmpRun(run.id, cfg).file);
            }
        }

        if (!growing.size)
            stopGrowthChecks();
    }

    function wantedFolders() {
        if (!projects.length)
            return new Map();

        return new Map([
            [stateDir(), { recursive: false, accepts: (name) => Object.hasOwn(STATE_AREAS, name), onChange: stateChanged }],
            [ompAgentDir(), { recursive: false, accepts: (name) => name === "mcp.json", onChange: () => notify("config") }],
            [path.join(stateDir(), "runs"), { recursive: false, accepts: isRunRecord, onChange: runChanged }],
            [path.join(ompAgentDir(), "sessions"), { recursive: true, accepts: isAgentPath, onChange: sessionChanged }],
            ...projects.map(({ root }) => [root, { recursive: true, accepts: isVaultPath, onChange: () => notify("vault") }]),
        ]);
    }

    function retarget() {
        cfg = hints.length ? readConfig() : null;
        projects = [...new Map(hints.map(describeProject).map((project) => [project.id, project])).values()];
        const wanted = wantedFolders();
        for (const [dir, release] of folders) {
            if (wanted.has(dir))
                continue;

            release();
            folders.delete(dir);
        }

        for (const [dir, options] of wanted) {
            if (!folders.has(dir))
                folders.set(dir, watchFolder(dir, options));
        }

        followRunningAgents();
    }

    function watch(list) {
        hints = [...new Set(list)];
        muted = !hints.length;
        if (muted) {
            clearTimeout(sendTimer);
            sendTimer = null;
            pending.clear();
        }

        retarget();
        return projects.length;
    }

    return { watch, notify };
}
