import fs from "node:fs";
import path from "node:path";
import { categoryForAgent, routedCategory } from "./agents.mjs";
import { lastSignOfLife } from "./control.mjs";
import { ompAgentDir, readText } from "./files.mjs";
import { isLimitError } from "./health.mjs";
import { resolveProject } from "./projects.mjs";
import { plainError } from "./run-errors.mjs";
import { sessionIdOfFile, STORED_PROMPT_CHARS } from "./run-files.mjs";

const QUIET_LIMIT_MS = 30 * 60 * 1000;
const QUIET_TOOL_LIMIT_MS = 3 * 60 * 60 * 1000;
const READ_CHUNK = 4 * 1024 * 1024;
const TAIL_BYTES = 64;
const NEWLINE = 10;
const KEPT_STEPS = 60;
const TURN_STATUS = { stop: "ok", error: "error", aborted: "stopped" };
const THINKING_SUFFIX = /:(?:off|minimal|low|medium|high|xhigh|max|auto)$/;
const sessions = new Map();
const parents = new Map();
const journals = new Map();
const folderDirs = new Map();
const otherFiles = new Set();
const locations = new Map();

function continuesFile(handle, reader) {
    const tail = Buffer.alloc(reader.tail.length);
    const length = fs.readSync(handle, tail, 0, tail.length, reader.offset - tail.length);
    return length === tail.length && tail.equals(reader.tail);
}

function advance(reader, consumed) {
    reader.offset += consumed.length;
    const recent = consumed.length < TAIL_BYTES ? Buffer.concat([reader.tail, consumed]) : consumed;
    reader.tail = Buffer.from(recent.subarray(-TAIL_BYTES));
}

function parseLine(line) {
    try {
        return JSON.parse(line);
    } catch {
        return null;
    }
}

function readLines(handle, reader, size, consumeLine) {
    const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK, Math.max(4096, size - reader.offset)));
    let position = reader.offset;
    let pending = Buffer.alloc(0);
    for (let length = fs.readSync(handle, chunk, 0, chunk.length, position); length; length = fs.readSync(handle, chunk, 0, chunk.length, position)) {
        position += length;
        pending = Buffer.concat([pending, chunk.subarray(0, length)]);
        let start = 0;
        for (let end = pending.indexOf(NEWLINE); end >= 0; end = pending.indexOf(NEWLINE, start)) {
            consumeLine(reader.data, pending.toString("utf8", start, end));
            start = end + 1;
        }

        advance(reader, pending.subarray(0, start));
        pending = pending.subarray(start);
    }

    const rest = pending.toString("utf8");
    if (rest.trim() && parseLine(rest)) {
        consumeLine(reader.data, rest);
        advance(reader, pending);
    }
}

export function followFile(cache, file, createData, consumeLine) {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat) {
        cache.delete(file);
        return null;
    }

    let reader = cache.get(file);
    if (reader && reader.size === stat.size && reader.mtimeMs === stat.mtimeMs)
        return reader;

    let handle;
    try {
        handle = fs.openSync(file, "r");
    } catch {
        return reader || null;
    }

    try {
        if (!reader || stat.size < reader.offset || !continuesFile(handle, reader))
            reader = { offset: 0, tail: Buffer.alloc(0), data: createData() };

        readLines(handle, reader, stat.size, consumeLine);
    } finally {
        fs.closeSync(handle);
    }

    reader.size = stat.size;
    reader.mtimeMs = stat.mtimeMs;
    cache.set(file, reader);
    return reader;
}

export function messageText(content) {
    if (typeof content === "string")
        return content;

    return Array.isArray(content) ? content.filter((part) => part?.type === "text" && part.text).map((part) => part.text).join("\n") : "";
}

export function clipText(value, limit) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function cleanPrompt(text) {
    return text.replace(/^Complete assignment thoroughly:\s*/i, "").trim();
}

export function isWakeEntry(entry) {
    if (entry.type === "message")
        return entry.message?.role === "user" || entry.message?.role === "toolResult";

    return entry.type === "custom_message" && entry.customType === "async-result";
}

function createSession() {
    return { id: "", isTask: false, cwd: "", startedAt: "", updatedAt: "", provider: "", model: "", effort: "medium", agent: "", context: "", prompt: "", steps: [], tokens: { in: 0, cache: 0, out: 0 }, costUsd: 0, lastText: "", turn: "running", endedAt: "", failure: "", closedAt: "", left: [], openCalls: new Set(), editDiffs: 0 };
}

function setModel(session, selector) {
    const slash = selector.indexOf("/");
    session.provider = selector.slice(0, Math.max(slash, 0)) || session.provider;
    session.model = selector.slice(slash + 1);
}

function readModelChange(session, entry) {
    if (entry.fallback?.from) {
        const selector = String(entry.fallback.from).replace(THINKING_SUFFIX, "");
        session.left = [...session.left.filter((model) => model.selector !== selector), { selector, reason: String(entry.fallback.reason || "") }];
        session.turn = "running";
    }

    setModel(session, String(entry.model));
}

function addUsage(session, usage) {
    session.tokens.in += Number(usage.input) || 0;
    session.tokens.cache += (Number(usage.cacheRead) || 0) + (Number(usage.cacheWrite) || 0);
    session.tokens.out += Number(usage.output) || 0;
    session.costUsd += Number(usage.cost?.total) || 0;
}

function readAssistant(session, message, timestamp) {
    if (message.usage)
        addUsage(session, message.usage);

    const selector = `${message.provider}/${message.model}`;
    const movedOn = selector !== `${session.provider}/${session.model}` && session.left.some((model) => model.selector === selector);
    if (message.stopReason === "error" && (message.retryRecovery || movedOn))
        return;

    if (message.provider && message.model)
        setModel(session, selector);

    session.lastText = messageText(message.content).trim() || session.lastText;
    session.turn = TURN_STATUS[message.stopReason] || "running";
    session.openCalls = new Set((message.content || []).filter((part) => part?.type === "toolCall").map((part) => part.id));
    session.endedAt = timestamp;
    session.failure = String(message.errorMessage || "");
}

function readMessage(session, entry) {
    const { message } = entry;
    session.closedAt = "";
    if (isWakeEntry(entry))
        session.turn = "running";

    if (message.role === "assistant")
        readAssistant(session, message, entry.timestamp);
    else if (message.role === "user" && !session.prompt)
        session.prompt = cleanPrompt(messageText(message.content));
    else if (message.role === "toolResult") {
        session.openCalls.delete(message.toolCallId);
        if (message.details?.diff)
            session.editDiffs++;
    }
}

function readToolStart(session, entry) {
    const { toolName = "tool", intent, args, startedAt } = entry.data || {};
    const detail = args ? `${toolName}: ${clipText(JSON.stringify(args), 130)}` : `Tool: ${toolName}`;
    session.steps.push({ ts: startedAt || entry.timestamp, kind: "tool", tool: toolName, summary: clipText(intent || detail, 180) });
    if (session.steps.length > KEPT_STEPS)
        session.steps.shift();
}

function readEntry(session, entry) {
    session.updatedAt = entry.timestamp || session.updatedAt;
    if (entry.type === "session") {
        session.id = String(entry.id || "");
        session.cwd = String(entry.cwd || "");
        session.isTask = entry.forkTrigger === "task";
        session.startedAt = String(entry.timestamp || "");
    } else if (entry.type === "model_change" && entry.model)
        readModelChange(session, entry);
    else if (entry.type === "thinking_level_change" && entry.thinkingLevel)
        session.effort = String(entry.thinkingLevel);
    else if (entry.type === "session_init") {
        session.agent = String(entry.agent || "") || session.agent;
        session.context = String(entry.context || "");
    } else if (entry.type === "message" && entry.message)
        readMessage(session, entry);
    else if (entry.type === "custom" && entry.customType === "tool_execution_start")
        readToolStart(session, entry);
    else if (entry.type === "custom" && entry.customType === "session_exit")
        session.closedAt = String(entry.data?.recordedAt || entry.timestamp || "");
    else if (isWakeEntry(entry))
        session.turn = "running";
}

function readSessionLine(session, line) {
    const entry = parseLine(line);
    if (entry)
        readEntry(session, entry);
}

export function followSession(file) {
    return followFile(sessions, file, createSession, readSessionLine);
}

function readParentLine(parent, line) {
    const isTitle = line.slice(0, 200).includes('"type":"title');
    if (!isTitle && !line.includes('"name":"task"'))
        return;

    const entry = parseLine(line);
    if (isTitle)
        parent.title = String(entry?.title || "").trim() || parent.title;

    const calls = entry?.message?.role === "assistant" && Array.isArray(entry.message.content) ? entry.message.content.filter((part) => part?.type === "toolCall" && part.name === "task") : [];
    for (const call of calls) {
        const tasks = Array.isArray(call.arguments?.tasks) ? call.arguments.tasks : [];
        for (const task of tasks) {
            const name = String(task?.name || task?.id || "").trim();
            if (name)
                parent.tasks.set(name, { agent: String(task.agent || call.arguments.agent || "task"), description: String(task.description || "") });
        }
    }
}

function followParent(file) {
    return followFile(parents, file, () => ({ title: "", tasks: new Map() }), readParentLine)?.data || { title: "", tasks: new Map() };
}

export function followJournal(folder) {
    const readAgent = (agents, line) => {
        const name = /"agent":"((?:[^"\\]|\\.)*)"/.exec(line)?.[1];
        if (name)
            agents.add(name);
    };
    return followFile(journals, path.join(folder, "changes.jsonl"), () => new Set(), readAgent)?.data || new Set();
}

function describeOutcome(session, mtimeMs) {
    if (session.turn !== "running")
        return { status: session.turn, endedAt: session.endedAt, errorReason: session.turn === "error" ? plainError(session.failure) : session.turn === "stopped" ? "Stopped before it finished." : null };

    if (session.closedAt)
        return { status: "stopped", endedAt: session.closedAt, errorReason: "The OMP session closed before the agent finished." };

    const isInTool = session.openCalls.size > 0;
    const quietMs = Date.now() - Math.max(mtimeMs, lastSignOfLife(session.id));
    if (quietMs > (isInTool ? QUIET_TOOL_LIMIT_MS : QUIET_LIMIT_MS))
        return { status: "stopped", isProbablyGone: true, endedAt: new Date(mtimeMs).toISOString(), errorReason: `Nothing happened for ${isInTool ? "3 hours" : "30 minutes"}, so the OMP session is probably gone.` };

    return { status: "running", endedAt: null, errorReason: null };
}

function describeAction(session, agent, { status, errorReason }) {
    if (status === "running")
        return session.steps.at(-1)?.summary || `Running ${agent}…`;

    return status === "ok" ? "Completed" : errorReason;
}

function buildRecord(location, reader, { cfg, projectOf }) {
    const session = reader.data;
    const taskId = path.basename(location.file, ".jsonl");
    const parent = followParent(`${path.dirname(location.file)}.jsonl`);
    const task = parent.tasks.get(taskId.split(".").at(-1));
    const agent = session.agent || task?.agent || "task";
    const outcome = describeOutcome(session, reader.mtimeMs);
    const running = outcome.status === "running";
    const startMs = Date.parse(session.startedAt) || reader.mtimeMs;
    const endMs = running ? Date.now() : Date.parse(outcome.endedAt) || reader.mtimeMs;
    return {
        id: `omp-${session.id}`,
        source: "omp",
        swarmId: null,
        taskId,
        agent,
        pid: null,
        childPid: null,
        status: outcome.status,
        project: projectOf(session.cwd),
        cwd: session.cwd || null,
        category: routedCategory(cfg, agent) || categoryForAgent(agent),
        provider: session.provider || "omp",
        profile: "omp",
        model: session.model || "default",
        effort: session.effort,
        via: "omp-task",
        mcps: [],
        vaultNote: null,
        promptPreview: clipText(task?.description || session.prompt || taskId, 240),
        prompt: session.prompt.slice(0, STORED_PROMPT_CHARS),
        startedAt: new Date(startMs).toISOString(),
        updatedAt: session.updatedAt || new Date(reader.mtimeMs).toISOString(),
        endedAt: outcome.endedAt,
        durationMs: Math.max(0, Math.round(endMs - startMs)),
        sessionId: session.id,
        tokens: { ...session.tokens },
        costUsd: session.costUsd,
        fallbackUsed: session.left.length > 0,
        fallbackFrom: session.left.map(({ selector, reason }) => ({ selector, reason: plainError(reason) })),
        errorReason: outcome.errorReason,
        currentAction: describeAction(session, agent, outcome),
        steps: [...session.steps],
        outputTail: session.lastText.slice(-8000),
        canStop: running || outcome.isProbablyGone === true,
        canMessage: running,
        canRetry: !running && Boolean(session.prompt),
        hasTranscript: true,
        hasChanges: session.editDiffs > 0 || followJournal(location.folder).has(taskId),
        worktree: null,
    };
}

function folderCwd(wsDir) {
    const mtimeMs = fs.statSync(wsDir, { throwIfNoEntry: false })?.mtimeMs;
    const cached = folderDirs.get(wsDir);
    if (cached && cached.mtimeMs === mtimeMs)
        return cached.cwd;

    let cwd = "";
    for (const name of listNames(wsDir)) {
        const head = name.endsWith(".jsonl") ? readHead(path.join(wsDir, name)) : "";
        const quoted = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(head)?.[1];
        cwd = quoted ? parseLine(quoted) || "" : "";
        if (cwd)
            break;
    }

    folderDirs.set(wsDir, { mtimeMs, cwd });
    return cwd;
}

function readHead(file) {
    const buffer = Buffer.alloc(2048);
    let handle;
    try {
        handle = fs.openSync(file, "r");
    } catch {
        return "";
    }

    try {
        return buffer.toString("utf8", 0, fs.readSync(handle, buffer, 0, buffer.length, 0));
    } finally {
        fs.closeSync(handle);
    }
}

function listNames(dir) {
    try {
        return fs.readdirSync(dir);
    } catch {
        return [];
    }
}

export function dirMatchesProject(wsDir, project, cfg) {
    if (!project)
        return true;

    if (!fs.existsSync(wsDir))
        return false;

    const cwd = folderCwd(wsDir);
    return !cwd || resolveProject(cfg, cwd).id === project;
}

function listAgentFiles(dir) {
    const names = listNames(dir);
    const files = names.filter((name) => name.endsWith(".jsonl") && name !== "changes.jsonl" && !name.startsWith("__"));
    const known = new Set(names);
    const nested = files.map((name) => name.slice(0, -".jsonl".length)).filter((name) => known.has(name));
    return [...files.map((name) => path.join(dir, name)), ...nested.flatMap((name) => listAgentFiles(path.join(dir, name)))];
}

function followAgent(file) {
    if (otherFiles.has(file))
        return null;

    const reader = followSession(file);
    if (reader?.data.id && !reader.data.isTask) {
        sessions.delete(file);
        otherFiles.add(file);
        return null;
    }

    return reader?.data.id ? reader : null;
}

function listSessionFolders(project, cfg, cutoff) {
    const root = path.join(ompAgentDir(), "sessions");
    const folders = [];
    for (const name of listNames(root)) {
        const wsDir = path.join(root, name);
        if (!dirMatchesProject(wsDir, project, cfg))
            continue;

        for (const stem of listNames(wsDir)) {
            const folder = path.join(wsDir, stem);
            const stat = stem.endsWith(".jsonl") ? null : fs.statSync(folder, { throwIfNoEntry: false });
            if (stat?.isDirectory() && stat.mtimeMs >= cutoff)
                folders.push({ folder, stem });
        }
    }

    return folders;
}

function recordContext(cfg) {
    const known = new Map();
    const projectOf = (cwd) => {
        if (!known.has(cwd))
            known.set(cwd, resolveProject(cfg, cwd).id);

        return known.get(cwd);
    };
    return { cfg, projectOf };
}

function describeSwarm(id, folder, runs) {
    const running = runs.some((run) => run.status === "running");
    const okCount = runs.filter((run) => run.status === "ok").length;
    const finished = runs.every((run) => run.status === "stopped") ? "stopped" : okCount === runs.length ? "ok" : okCount ? "partial" : "error";
    const startMs = Math.min(...runs.map((run) => Date.parse(run.startedAt)));
    const endMs = running ? Date.now() : Math.max(...runs.map((run) => Date.parse(run.endedAt)));
    return {
        id,
        source: "omp",
        title: followParent(`${folder}.jsonl`).title || `OMP Swarm (${runs.length} agents)`,
        project: runs[0].project,
        cwd: runs[0].cwd,
        pid: null,
        concurrency: runs.length,
        totalTasks: runs.length,
        taskIds: runs.map((run) => run.taskId),
        runIds: runs.map((run) => run.id),
        status: running ? "running" : finished,
        startedAt: new Date(startMs).toISOString(),
        updatedAt: new Date(endMs).toISOString(),
        endedAt: running ? null : new Date(endMs).toISOString(),
        durationMs: Math.max(0, Math.round(endMs - startMs)),
    };
}

export function scanOmpSubagents({ project, cfg, maxAgeDays = 14 } = {}) {
    const context = recordContext(cfg);
    const runs = [];
    const swarms = [];
    for (const { folder, stem } of listSessionFolders(project, cfg, Date.now() - maxAgeDays * 86400000)) {
        const group = [];
        for (const file of listAgentFiles(folder)) {
            const reader = followAgent(file);
            if (!reader || (project && context.projectOf(reader.data.cwd) !== project))
                continue;

            group.push(buildRecord({ file, folder }, reader, context));
            locations.set(group.at(-1).id, { file, folder });
        }

        const parentId = sessionIdOfFile(`${stem}.jsonl`) || stem;
        const swarmId = group.length > 1 ? `omp-swarm-${parentId.slice(0, 24).replace(/[^A-Za-z0-9_-]/g, "-").replace(/-+$/, "")}` : null;
        for (const run of group) {
            run.swarmId = swarmId;
            locations.get(run.id).swarmId = swarmId;
        }

        runs.push(...group);
        if (swarmId)
            swarms.push(describeSwarm(swarmId, folder, group));
    }

    return { runs, swarms };
}

export function locateOmpRun(id, cfg) {
    if (!locations.has(id) || !fs.existsSync(locations.get(id).file))
        scanOmpSubagents({ cfg, maxAgeDays: 30 });

    const location = locations.get(id);
    const reader = location ? followAgent(location.file) : null;
    if (!reader)
        throw new Error(`Run not found: ${id}`);

    return { ...location, reader };
}

export function getOmpSubagentDetail(id, { project, cfg } = {}) {
    const { reader, ...location } = locateOmpRun(id, cfg);
    const run = buildRecord(location, reader, recordContext(cfg));
    if (project && run.project !== project)
        throw new Error(`Run "${id}" belongs to another project`);

    const report = readText(location.file.replace(/\.jsonl$/, ".md")).trim();
    return { ...run, swarmId: location.swarmId, outputTail: (report || run.outputTail).slice(-8000) };
}

export function ompSubagentUsageRows({ cfg, seenSessionIds = new Set() } = {}) {
    const { runs } = scanOmpSubagents({ cfg, maxAgeDays: 30 });
    return runs.filter((run) => run.status !== "running" && !seenSessionIds.has(run.sessionId)).map((run) => {
        const { failure, left } = followSession(locations.get(run.id).file).data;
        return {
            ts: run.endedAt,
            project: run.project,
            category: routedCategory(cfg, run.agent) || run.agent,
            provider: run.provider,
            profile: "omp",
            model: run.model,
            executionMode: "omp-task",
            status: run.status,
            limitHit: run.status === "error" && isLimitError(failure),
            durationMs: run.durationMs,
            inputTokens: run.tokens.in,
            cacheReadTokens: run.tokens.cache,
            outputTokens: run.tokens.out,
            costUsd: run.costUsd,
            sessionId: run.sessionId,
            abandoned: left.map(({ selector, reason }) => ({ selector, limitHit: isLimitError(reason) })),
            vaultNote: null,
            fallbackUsed: run.fallbackUsed,
            errorReason: run.status === "error" ? run.errorReason : null,
            mcps: [],
            promptPreview: run.promptPreview,
        };
    });
}
