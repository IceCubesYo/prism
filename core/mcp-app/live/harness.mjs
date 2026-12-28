import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const runFile = promisify(execFile);
const isWindows = process.platform === "win32";
const inheritedVariables = ["PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "LANG"];
const labelModel = "label";
const defaultModels = ["main", "a", "b", "c", labelModel];

export function findOmp() {
    const lookup = spawnSync(isWindows ? "where.exe" : "which", ["omp"], { encoding: "utf8", windowsHide: true });

    if (lookup.status !== 0) return null;

    const candidates = lookup.stdout.split(/\r?\n/).filter(Boolean);
    return candidates.find((candidate) => !isWindows || candidate.toLowerCase().endsWith(".exe")) ?? null;
}

export function text(content, options = {}) {
    return { text: content, ...options };
}

export function toolCall(name, args, options = {}) {
    return { toolCalls: [{ name, args }], ...options };
}

export function task(items, options = {}) {
    const tasks = items.map((item) => ({ solutionSpace: "fixed", ...item }));
    return toolCall("task", { context: "Mock context", tasks }, options);
}

export function failure(status, message, options = {}) {
    return { status, error: { message, type: options.type ?? "server_error", code: options.code ?? null }, headers: options.headers ?? {} };
}

export function rateLimit(retryAfter) {
    const headers = retryAfter === undefined ? {} : { "retry-after": String(retryAfter) };
    return failure(429, "Rate limit reached for requests", { type: "rate_limit_error", code: "rate_limit_exceeded", headers });
}

export function usageLimit(message = "You have hit your usage limit. Try again in 2 hours.") {
    return failure(429, message, { type: "usage_limit_reached", code: "usage_limit_reached" });
}

function contentText(content) {
    if (typeof content === "string") return content;

    if (!Array.isArray(content)) return "";

    return content.map((part) => part.text ?? "").join("");
}

function describeRequest(body, index) {
    const messages = body.messages ?? [];

    return {
        index,
        at: Date.now(),
        model: body.model,
        effort: body.reasoning_effort ?? body.reasoning?.effort ?? null,
        messages,
        text: messages.map((message) => contentText(message.content)).join("\n"),
        lastText: contentText(messages.at(-1)?.content),
        toolNames: (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name),
        body,
        aborted: false,
    };
}

async function readJson(request) {
    const chunks = [];

    for await (const chunk of request) {
        chunks.push(chunk);
    }

    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function sendFailure(response, reply) {
    response.writeHead(reply.status, { "content-type": "application/json", ...reply.headers });
    response.end(JSON.stringify({ error: reply.error }));
}

function sendStream(response, model, reply, requestIndex) {
    const base = { id: `mock-${requestIndex}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model };

    function send(delta, finishReason = null, extra = {}) {
        response.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finishReason }], ...extra })}\n\n`);
    }

    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    send({ role: "assistant", content: reply.text ?? "" });

    for (const [index, call] of (reply.toolCalls ?? []).entries()) {
        const id = `call_${requestIndex}_${index}`;
        send({ tool_calls: [{ index, id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] });
    }

    const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
    send({}, reply.toolCalls?.length ? "tool_calls" : "stop", { usage });
    response.end("data: [DONE]\n\n");
}

export async function startMock(script = {}) {
    const requests = [];
    const counts = new Map();

    async function handle(request, response) {
        if (request.method !== "POST") {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ object: "list", data: [] }));
            return;
        }

        const record = describeRequest(await readJson(request), requests.length);
        const turn = counts.get(record.model) ?? 0;
        const steps = script[record.model] ?? (record.model === labelModel ? [text("medium")] : [text("ok")]);
        counts.set(record.model, turn + 1);
        requests.push(record);
        response.on("close", () => {
            if (!response.writableFinished) record.aborted = true;
        });

        const reply = typeof steps === "function" ? await steps(record, turn) : steps[Math.min(turn, steps.length - 1)];

        if (reply.delay) await sleep(reply.delay, undefined, { ref: false });

        if (response.destroyed) return;

        if (reply.status) {
            sendFailure(response, reply);
            return;
        }

        sendStream(response, record.model, reply, record.index);
    }

    const server = http.createServer((request, response) => {
        handle(request, response).catch((error) => {
            if (!response.headersSent) response.writeHead(400);

            response.end(String(error));
        });
    });

    server.listen(0, "127.0.0.1");
    await once(server, "listening");

    async function close() {
        server.closeAllConnections();
        server.close();
        await once(server, "close");
    }

    return { url: `http://127.0.0.1:${server.address().port}/v1`, requests, close };
}

function modelsYaml(url, models) {
    const entries = models.map((id) => ({
        id,
        name: `Mock ${id}`,
        reasoning: true,
        thinking: { mode: "effort", efforts: ["low", "medium", "high"], defaultLevel: "medium" },
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 200000,
        maxTokens: 8192,
        compat: { supportsReasoningEffort: true, thinkingFormat: "openai" },
    }));

    return JSON.stringify({ providers: { mock: { baseUrl: url, apiKey: "mock-key", api: "openai-completions", models: entries } } }, null, 4);
}

export function createHome({ url, models = defaultModels, config = {}, agents = {}, files = {}, extension, extensionSource, shim }) {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "prism-omp-")));
    const agentDir = path.join(root, "agent");
    const directories = { root, agentDir, home: path.join(root, "home"), appData: path.join(root, "appdata"), localAppData: path.join(root, "localappdata"), temp: path.join(root, "temp"), project: path.join(root, "project"), prism: path.join(root, "prism"), extension: path.join(root, "extension") };

    for (const directory of [...Object.values(directories), path.join(agentDir, "extensions"), path.join(agentDir, "agents")]) {
        mkdirSync(directory, { recursive: true });
    }

    writeFileSync(path.join(agentDir, "models.yml"), modelsYaml(url, models));
    const settings = { ...config, modelRoles: { tiny: `mock/${labelModel}`, ...config.modelRoles } };
    writeFileSync(path.join(agentDir, "config.yml"), JSON.stringify(settings, null, 4));

    for (const [name, source] of Object.entries(agents)) {
        writeFileSync(path.join(agentDir, "agents", `${name}.md`), source);
    }

    for (const [name, source] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
        writeFileSync(path.join(root, name), typeof source === "function" ? source(directories) : source);
    }

    const extensionFile = extensionSource ? path.join(directories.extension, "probe.mjs") : extension;

    if (extensionSource) writeFileSync(extensionFile, extensionSource);

    if (extensionFile) {
        const target = path.resolve(extensionFile).replaceAll("\\", "/");
        writeFileSync(path.join(agentDir, "extensions", "prism.js"), shim?.(target) ?? `export { default } from ${JSON.stringify(target)};\n`);
    }

    return directories;
}

function isolatedEnvironment(directories, extra) {
    const environment = {};

    for (const [name, value] of Object.entries(process.env)) {
        if (inheritedVariables.includes(name.toUpperCase())) environment[name] = value;
    }

    return {
        ...environment,
        USERPROFILE: directories.home,
        HOME: directories.home,
        APPDATA: directories.appData,
        LOCALAPPDATA: directories.localAppData,
        TEMP: directories.temp,
        TMP: directories.temp,
        PI_CODING_AGENT_DIR: directories.agentDir,
        AI_ORCHESTRATOR_HOME: directories.prism,
        OMP_DAEMON_IDLE_GRACE_MS: "1",
        AGY_BIN: path.join(directories.home, "no-agy"),
        ...extra,
    };
}

export function parseJsonLines(content) {
    const records = [];

    for (const line of content.split(/\r?\n/)) {
        if (!line.trim()) continue;

        try {
            records.push(JSON.parse(line));
        } catch {
            records.push({ type: "unparsed", line });
        }
    }

    return records;
}

export function readSessions(directory) {
    if (!existsSync(directory)) return [];

    const names = readdirSync(directory, { recursive: true }).filter((name) => name.endsWith(".jsonl"));

    return names.map((name) => {
        const file = path.join(directory, name);
        const entries = parseJsonLines(readFileSync(file, "utf8"));
        return { file, name: path.basename(name), entries, header: entries.find((entry) => entry.type === "session") };
    });
}

function readTree(directory) {
    const entries = readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    const files = entries.map((entry) => path.join(entry.parentPath, entry.name));
    return Object.fromEntries(files.map((file) => [path.relative(directory, file).replaceAll("\\", "/"), readFileSync(file, "utf8")]));
}

async function killTree(pid) {
    if (!isWindows) {
        process.kill(pid, "SIGKILL");
        return;
    }

    await runFile("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }).catch(() => undefined);
}

async function findDaemons(parentId) {
    const query = `Get-CimInstance Win32_Process -Filter "Name='omp.exe' AND ParentProcessId=${parentId}" | Where-Object CommandLine -like '*__omp_worker_daemon*' | ForEach-Object ProcessId`;
    const { stdout } = await runFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query], { windowsHide: true });
    return stdout.split(/\s+/).filter(Boolean).map(Number);
}

export async function stopDaemons(parentId) {
    if (!isWindows) return;

    for (const pid of await findDaemons(parentId)) {
        await killTree(pid);
    }
}

async function removeDirectory(directory) {
    const deadline = Date.now() + 30000;

    while (true) {
        try {
            await rm(directory, { recursive: true, force: true });
            return;
        } catch (error) {
            if (Date.now() > deadline) throw error;

            await sleep(100);
        }
    }
}

function sessionArguments({ saveSession = true, sessionDir }, root) {
    if (!saveSession) return ["--no-session"];

    if (sessionDir) return ["--session-dir", path.join(root, sessionDir)];

    return [];
}

function sendPrompts(child, prompts) {
    const waiting = [...prompts];
    let line = "";
    child.stdout.on("data", (chunk) => {
        const lines = (line + chunk).split("\n");
        line = lines.pop();

        for (const { type } of parseJsonLines(lines.join("\n"))) {
            if (type !== "ready" && type !== "session_settled") continue;

            if (waiting.length) child.stdin.write(`${JSON.stringify({ type: "prompt", message: waiting.shift() })}\n`);
            else child.stdin.end();
        }
    });
}

export async function runOmp(options) {
    const { script, prompt = "Go", args = [], env = {}, timeout = 45000, model = "mock/main:high", mode = "json" } = options;
    const mock = await startMock(script);
    const directories = createHome({ ...options, url: mock.url });
    const configFile = path.join(directories.agentDir, "config.yml");
    const configBefore = readFileSync(configFile, "utf8");
    options.onHome?.(directories);

    try {
        const isolation = ["--no-title", "--no-lsp", "--no-skills", "--no-rules", "--no-context-files", "--offline"];
        const isRpc = mode === "rpc";
        const modeFlags = isRpc ? ["--mode", "rpc"] : ["-p", "--mode", mode];
        const prompts = [...args, prompt];
        const flags = [...modeFlags, ...isolation, "--model", model, ...sessionArguments(options, directories.root), ...(isRpc ? [] : prompts)];
        const started = Date.now();
        const child = spawn(options.omp ?? findOmp(), flags, { cwd: directories.project, env: isolatedEnvironment(directories, env), stdio: [isRpc ? "pipe" : "ignore", "pipe", "pipe"], windowsHide: true });
        const stdout = [];
        const stderr = [];
        let timedOut = false;
        child.stdout.on("data", (chunk) => stdout.push(chunk));
        child.stderr.on("data", (chunk) => stderr.push(chunk));

        if (isRpc) sendPrompts(child, prompts);

        const timer = setTimeout(() => {
            timedOut = true;
            killTree(child.pid);
        }, timeout);

        const [exitCode] = await once(child, "close");
        const duration = Date.now() - started;
        clearTimeout(timer);
        await stopDaemons(child.pid);

        const logFile = path.join(directories.prism, "log.jsonl");

        return {
            exitCode,
            timedOut,
            duration,
            directories,
            stderr: Buffer.concat(stderr).toString("utf8"),
            stdout: Buffer.concat(stdout).toString("utf8"),
            events: parseJsonLines(Buffer.concat(stdout).toString("utf8")),
            requests: mock.requests,
            sessions: readSessions(directories.root).filter((session) => session.header),
            config: JSON.parse(readFileSync(configFile, "utf8")),
            configUnchanged: readFileSync(configFile, "utf8") === configBefore,
            state: readTree(directories.prism),
            log: existsSync(logFile) ? parseJsonLines(readFileSync(logFile, "utf8")) : [],
        };
    } finally {
        await mock.close();

        if (!options.keep) await removeDirectory(directories.root);
    }
}
