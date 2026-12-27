import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findOmp, startMock, text, toolCall } from "../../../core/mcp-app/live/harness.mjs";
import { expandChecks, isolatedEnv, pluginLog, prepare, refuseLiveAgents } from "../run.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.join(os.tmpdir(), "prism-ui-shots");
const NEEDED = ["PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "LANG", "STENCIL_LOG", "STENCIL_LOG_DIR"];
const ISOLATED = ["USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR", "AI_ORCHESTRATOR_HOME", "PI_CODING_AGENT_DIR"];
const SECOND = 1000;

function liveEnv(place, omp) {
    const extra = { PI_CODING_AGENT_DIR: path.join(place.home, ".omp", "agent"), OMP_BIN: omp, OMP_DAEMON_IDLE_GRACE_MS: "1" };
    const allowed = new Set([...NEEDED, ...ISOLATED, ...Object.keys(extra)]);
    return Object.fromEntries(Object.entries(isolatedEnv(place, extra)).filter(([name]) => allowed.has(name.toUpperCase())));
}

function guardEngine(place, mockUrl) {
    const engine = path.join(place.plugin, "core", "mcp-app", "dist", "hub-rpc.mjs");
    fs.renameSync(engine, engine.replace(".mjs", ".real.mjs"));
    fs.writeFileSync(engine, `import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const root = ${JSON.stringify(place.root)};
const isInside = (folder) => {
    const relative = path.relative(root, path.resolve(folder || path.parse(root).root));
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};
const folders = { ...Object.fromEntries(${JSON.stringify(ISOLATED)}.map((name) => [name, process.env[name] || ""])), "os.homedir()": os.homedir(), "os.tmpdir()": os.tmpdir() };
const problems = Object.entries(folders).filter(([, folder]) => !isInside(folder)).map(([name, folder]) => \`\${name}=\${folder}\`);
const agentDir = process.env.PI_CODING_AGENT_DIR || "";
const models = isInside(agentDir) ? fs.readFileSync(path.join(agentDir, "models.yml"), "utf8") : "";
const urls = [...models.matchAll(/baseUrl: (\\S+)/g)].map((match) => match[1]);
if (urls.length !== 1 || urls[0] !== ${JSON.stringify(mockUrl)})
    problems.push(\`models.yml points to \${urls.join(", ") || "nothing"}\`);

fs.writeFileSync(path.join(root, "isolation.json"), JSON.stringify({ folders, urls, problems }, null, 4));
if (problems.length) {
    console.error(\`Error: this engine is not isolated: \${problems.join("; ")}\`);
    process.exit(1);
}

await import("./hub-rpc.real.mjs");
`);
}

function answerPrompt(request) {
    const toolResults = request.messages.filter((message) => message.role === "tool").length;
    if (request.text.includes("Finish at once"))
        return text("## Counted\n\nThe shop has **2 files**.");

    if (request.text.includes("Count the files"))
        return toolCall("bash", { command: "sleep 2" }, { text: request.text.includes("Skip the README") ? "Skipping the README now." : "Counting." });

    if (request.text.includes("Round the prices"))
        return toolResults ? text("Rounding added.") : toolCall("write", { path: "src/price.ts", content: "export const round = (price: number) => Math.round(price);\n" });

    if (request.text.includes("Try another cart"))
        return toolResults ? text("Second cart added.") : toolCall("write", { path: "src/other-cart.ts", content: "export const other = true;\n" });

    return text("ok");
}

function connectProvider(place, url) {
    const models = path.join(place.home, ".omp", "agent", "models.yml");
    fs.writeFileSync(models, fs.readFileSync(models, "utf8").replace(/baseUrl: \S+/, `baseUrl: ${url}`));
    const route = { primary: { provider: "mock", profile: "omp", model: "atlas-mini" }, fallback: null, effort: "fast" };
    const config = { version: 5.2, settings: {}, vault: { rootPath: "", activeProject: "demo", projects: { demo: { id: "demo", name: "Demo shop", workspacePath: place.workspace, path: "" } } }, mcps: {}, notes: [], categories: { coding: route, general: route } };
    fs.writeFileSync(path.join(place.state, "config.json"), JSON.stringify(config));
}

const realSessions = () => {
    const folder = path.join(os.homedir(), ".omp", "agent", "sessions");
    return fs.existsSync(folder) ? fs.readdirSync(folder) : [];
};

function stopLeftOvers(place) {
    const folder = path.join(place.state, "runs");
    if (!fs.existsSync(folder))
        return 0;

    const running = fs.readdirSync(folder).filter((name) => /^run-[^.]+\.json$/.test(name)).map((name) => JSON.parse(fs.readFileSync(path.join(folder, name), "utf8"))).filter((run) => run.status === "running");
    for (const run of running) {
        for (const pid of [run.pid, run.childPid].filter(Boolean)) {
            if (process.platform === "win32")
                spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
            else
                spawnSync("kill", ["-9", String(pid)], { stdio: "ignore" });
        }
    }

    return running.length;
}

async function runLive(file, omp) {
    const source = fs.readFileSync(file, "utf8");
    refuseLiveAgents(file, source);
    const mock = await startMock({ "atlas-large": answerPrompt, "atlas-mini": answerPrompt, "borealis-pro": answerPrompt });
    const place = prepare("fresh");
    connectProvider(place, mock.url);
    guardEngine(place, mock.url);
    const failures = path.join(place.root, "failures.txt").replaceAll("\\", "/");
    const script = path.join(place.root, path.basename(file));
    const steps = expandChecks(source, failures, 5).replaceAll("{root}", place.root.replaceAll("\\", "/")).replaceAll("{workspace}", place.workspace.replaceAll("\\", "/"));
    fs.writeFileSync(script, `ready\nsize 1440 900\nplugins load "${place.plugin.replaceAll("\\", "/")}"\n${steps}`);
    const before = realSessions();
    const child = spawn("tern", ["shot", script, "--theme", "dark", "--out", SHOTS], { cwd: place.workspace, env: liveEnv(place, omp), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const output = [];
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    const timer = setTimeout(() => child.kill(), 400 * SECOND);
    const [status] = await once(child, "exit");
    clearTimeout(timer);
    const leftOver = stopLeftOvers(place);
    const added = realSessions().filter((name) => !before.includes(name));
    const isolationFile = path.join(place.root, "isolation.json");
    const isolation = fs.existsSync(isolationFile) ? JSON.parse(fs.readFileSync(isolationFile, "utf8")) : { folders: {}, problems: ["the engine never started"] };
    const unmet = fs.existsSync(failures) ? fs.readFileSync(failures, "utf8") : "";
    const leaked = added.some((name) => name.includes(path.basename(place.root)));
    const passed = status === 0 && unmet === "" && isolation.problems.length === 0 && !leaked;
    const complaints = Buffer.concat(output).toString("utf8").split("\n").filter((line) => /error|failed|timed out/i.test(line));
    process.stdout.write(`${passed ? "ok  " : "FAIL"} ${path.basename(file, ".txt")}\n${unmet}${passed ? "" : `${complaints.join("\n")}\n`}`);
    process.stdout.write(`engine folders: ${JSON.stringify(isolation.folders, null, 4)}\nproblems: ${isolation.problems.join("; ") || "none"}\n`);
    process.stdout.write(`model requests: ${mock.requests.length}, agents still running at the end: ${leftOver}, new folders in your OMP sessions: ${added.join(", ") || "none"}\n${pluginLog(place).join("\n")}\n`);
    await mock.close();
    if (process.argv.includes("--keep"))
        process.stdout.write(`kept ${place.root}\n`);
    else
        await fs.promises.rm(place.root, { recursive: true, force: true, maxRetries: 25, retryDelay: 100 });

    return passed;
}

const omp = findOmp();
if (!omp) {
    process.stdout.write("This test needs omp on the PATH.\n");
    process.exit(1);
}

process.exitCode = await runLive(path.join(HERE, "agents.txt"), omp) ? 0 : 1;
