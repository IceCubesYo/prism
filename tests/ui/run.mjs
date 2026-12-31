import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { seedHome } from "./seed.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN = path.resolve(HERE, "..", "..");
const PACKAGE_PARTS = ["plugin.toml", "host.luau", "window.luau", "chrome.css", "host", "icons", "ui", "core/mcp-app/dist", "core/omp-extension", "core/rules", "core/skills"];
const REFUSED = [/^run "?(omp|node)\b/, /^click (?:.*[^a-z])?omp(?![a-z])/i, /^click .*login/i, /^(block|palette|plugins run) .*agent_?(block)?"?$/i, /^agent-command\b/, /^agents (start|ask)\b/, /agents:(start|ask)/];
const LIVE_OMP_STAND_INS = `
requestHandlers.open_omp = function(cx: WindowCx, payload: any)
    cx:toast("warning", "open_omp requested", tostring(payload.cwd))
end

requestHandlers.omp_login = function(cx: WindowCx, payload: any)
    cx:toast("warning", "omp_login requested", payload.provider .. " in " .. tostring(payload.cwd))
end
`;
const OPEN_STAND_INS = `
function requestHandlers.open_disasm_file(cx: WindowCx, payload: any)
    cx:toast("warning", "open_disasm_file requested", tostring(payload))
end
`;
const OPEN_URL_STAND_IN = `
function handlers.open_url(bs: BlockState, value: string)
    bs.cx:toast("warning", "open_url requested", value)
end
`;
const PANE_AGENTS = `local function paneAgents(cx: WindowCx): { AgentBlock }
    local found: { AgentBlock } = {}
    for _, pane in cx.session:panes() do
        if pane.kind == "terminal" then
            local cwd = pane.cwd or ""
            table.insert(found, { pane = pane.pane, command = "omp", cwd = cwd, state = "idle", last_message = "Ready in " .. cwd })
        end
    end

    return found
end

`;
const RECORDING_DISPATCH = `
    local told: { [string]: boolean } = {}

    function r:dispatch(ui: PaneUI, ev: PaneEvent): boolean
        local ran = self:runHandler(ui, ev)
        local seen: { string } = {}
        for key, handlers in self.handlers do
            for name in handlers do
                local entry = "seen " .. name .. " " .. key
                if not told[entry] then
                    told[entry] = true
                    table.insert(seen, entry)
                end
            end
        end

        local entry = "ran " .. (if ev.ev == "shortcut" then "shortcut:" .. tostring(ev.value) else ev.ev) .. " " .. ev.key
        if ran and not told[entry] then
            told[entry] = true
            table.insert(seen, entry)
        end

        for first = 1, #seen, 40 do
            ui.send("recorded", "click", table.concat(seen, "|", first, math.min(#seen, first + 39)))
        end

        return ran
    end
`;
const USAGE = `Usage: node tests/ui/run.mjs [scenario.txt ...] [--out DIR] [--theme dark|light|both] [--size WxH] [--serve PORT] [--keep] [--record FILE]
A scenario's first line may pick the test data (default demo), and "# env: NAME=VALUE" lines set variables:
  # seed: empty     new user, no provider
  # seed: fresh     a provider is connected, but no route has a model and nothing has run
  # seed: demo      runs in every state, a rate-limited model, an isolated run, a swap suggestion
  # seed: broken    demo with an unreadable config.json and a last good copy
  # seed: trouble   demo with an unreadable mcp.json and the user's own OMP settings
"# slow: OP TEXT MS" delays the answers to OP requests or calls of the tool OP that contain TEXT, also fixed answers and refusals.
"# slow: restart engine MS" delays every start of the engine after the first.
"# answer: TOOL JSON" answers calls of that tool with JSON as its data; the engine never sees them.
"# refuse: TOOL MESSAGE" fails calls of that tool or OP requests with MESSAGE; the engine never sees them.
"# ui: NAME" shows tests/ui/stand-ins/NAME.luau instead of Prism's own pane UI.
"# agents: panes" lists every terminal as an idle agent, so no agent has to start in one.
Every element carries its key from ui/*.luau, so click "[data-key='nt-search']" finds a control wherever it stands.
expect-text "WORDS" waits until a Prism pane shows WORDS, expect-no-text "WORDS" until none does. pause MS waits in real time.
check-module NAME runs tests/ui/modules/NAME.luau. It gets load(tern, os, FILE, require), which runs host/NAME.luau or FILE with those stand-ins.
Only the plugin runs isolated. Programs in a pane ignore the test home and see your real one, so scenarios that start omp, node or an
agent in a pane are refused, and Prism's requests to open OMP, sign in, open a web address or start the Disassembler show a toast instead.
--record FILE adds the controls that were on screen ("seen EVENT KEY") and the ones whose handler ran ("ran EVENT KEY") to FILE.
Without scenarios, every tests/ui/scenarios/*.txt runs. --serve starts a headless Tern to drive with "tern ctl --control PORT <command>";
with a scenario file it takes the lines above from that file, but runs none of its commands.
`;

function swapText(file, from, to) {
    const text = fs.readFileSync(file, "utf8");
    if (!text.includes(from))
        throw new Error(`${path.basename(file)} no longer contains "${from}"`);

    fs.writeFileSync(file, text.replace(from, () => to));
}

function tagElements(plugin) {
    swapText(path.join(plugin, "ui", "dom.luau"), "ui.el(k, parent, node.tag)", `ui.el(k, parent, node.tag)\n        ui.attr(k, "data-key", k)`);
}

function showPanesAsAgents(plugin) {
    const file = path.join(plugin, "window.luau");
    swapText(file, "cx.agents:list()", "paneAgents(cx)");
    fs.writeFileSync(file, PANE_AGENTS + fs.readFileSync(file, "utf8"));
}

function recordControls(plugin) {
    const dom = path.join(plugin, "ui", "dom.luau");
    swapText(dom, "function r:dispatch(", "function r:runHandler(");
    swapText(dom, "\n    function r:reset()", `${RECORDING_DISPATCH}\n    function r:reset()`);
    swapText(path.join(plugin, "window.luau"), `if ev.key == "open_tab" then`, `if ev.key == "recorded" then\n                tern.log.info("recorded|" .. ev.value .. "|")\n            elseif ev.key == "open_tab" then`);
    fs.appendFileSync(path.join(plugin, "host.luau"), `\nfunction handlers.recorded(_bs, value)\n    tern.log.info("recorded|" .. value .. "|")\nend\n`);
}

function saveRecording(place, file) {
    const known = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
    const entries = logLines(place).filter((line) => line.includes("recorded|")).flatMap((line) => line.split("|").filter((part) => /^(seen|ran) /.test(part)));
    fs.writeFileSync(file, `${[...new Set([...known, ...entries])].sort().join("\n")}\n`);
}

function readHeader(text) {
    const seed = /^# seed: (\w+)/m.exec(text)?.[1] || "demo";
    const env = Object.fromEntries([...text.matchAll(/^# env: ([A-Z_]+)=(.*)$/gm)].map((match) => [match[1], match[2].trim()]));
    const slow = [...text.matchAll(/^# slow: (\S+) (\S+) (\d+)$/gm)].map((match) => ({ op: match[1], text: match[2], ms: Number(match[3]) }));
    const answers = Object.fromEntries([...text.matchAll(/^# answer: (\S+) (.+)$/gm)].map((match) => [match[1], JSON.parse(match[2])]));
    const refusals = Object.fromEntries([...text.matchAll(/^# refuse: (\S+) (.+)$/gm)].map((match) => [match[1], match[2].trim()]));
    const ui = /^# ui: (\S+)/m.exec(text)?.[1] || "";
    const agents = /^# agents: panes$/m.test(text);
    return { seed, env, slow, answers, refusals, ui, agents };
}

function wrapEngine(plugin, rules, answers, refusals) {
    const engine = path.join(plugin, "core", "mcp-app", "dist", "hub-rpc.mjs");
    fs.renameSync(engine, engine.replace(".mjs", ".real.mjs"));
    fs.writeFileSync(engine, `import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
const rules = ${JSON.stringify(rules)};
const answers = ${JSON.stringify(answers)};
const refusals = ${JSON.stringify(refusals)};
const engineInput = new PassThrough();
const hostInput = process.stdin;
Object.defineProperty(process, "stdin", { value: engineInput });
let rest = "";
const delays = new Map();
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
    const id = /"id":(\\d+)/.exec(String(chunk))?.[1];
    const ms = delays.get(id) || 0;
    delays.delete(id);
    if (!ms)
        return write(chunk, ...rest);

    setTimeout(() => write(chunk, ...rest), ms);
    return true;
};
hostInput.on("end", () => engineInput.end());
hostInput.setEncoding("utf8");
hostInput.on("data", (chunk) => {
    const lines = (rest + chunk).split("\\n");
    rest = lines.pop();
    for (const line of lines) {
        const request = JSON.parse(line);
        const rule = rules.find((entry) => [request.op, request.tool].includes(entry.op) && line.includes(entry.text));
        const refusal = refusals[request.tool || request.op];
        if (refusal || answers[request.tool]) {
            const reply = refusal ? { ok: false, error: refusal } : { ok: true, data: answers[request.tool], text: "Answered by the test" };
            setTimeout(() => write(JSON.stringify({ id: request.id, ...reply }) + "\\n"), rule?.ms || 0);
            continue;
        }

        if (rule)
            delays.set(String(request.id), rule.ms);

        engineInput.write(line + "\\n");
    }
});
const restart = rules.find((entry) => entry.op === "restart");
const started = path.join(os.tmpdir(), "engine-started");
if (restart && fs.existsSync(started))
    await new Promise((resolve) => setTimeout(resolve, restart.ms));

fs.writeFileSync(started, "");
await import("./hub-rpc.real.mjs");
`);
}

function textCheck(words, wanted, failures, attempts = 1) {
    const look = (seconds) => `local started = os.clock()
repeat
    local shown = false
    for _, pane in cx.session:panes() do
        local view = if pane.block == "prism.hub" then cx.session:view(pane.pane, { nodes = 5000, max_chars = 64000 }) else nil
        shown = shown or (view ~= nil and string.find(tern.json.encode(view), [==[${words}]==], 1, true) ~= nil)
    end
    if shown == ${wanted} then
        return "ok"
    end
    await(tern.sleep(100))
until os.clock() - started > ${seconds}`;
    const report = `
local before = if tern.fs.exists([==[${failures}]==]) then tern.fs.read([==[${failures}]==]) else ""
tern.fs.write([==[${failures}]==], before .. [==[${wanted ? "not shown" : "still shown"}: ${words}]==] .. "\\n")`;
    const lookThenLetDialogsClose = `carly lua ${JSON.stringify(look(2))}\nwait 200`;
    const waits = Array(attempts - 1).fill(`carly lua ${JSON.stringify(look(15))}`);
    return [lookThenLetDialogsClose, lookThenLetDialogsClose, ...waits, `carly lua ${JSON.stringify(look(15) + report)}`].join("\n");
}

function moduleCheck(name, failures) {
    const root = PLUGIN.replaceAll("\\", "/");
    const test = path.join(HERE, "modules", `${name}.luau`).replaceAll("\\", "/");
    const code = `local passed, reason = pcall(function()
    local function load(standIn, clock, file, modules)
        local source = tern.fs.read([==[${root}/]==] .. (file or "host/${name}.luau"))
        return assert(loadstring("local tern, os, require = ... " .. source, "=" .. (file or "${name}")))(standIn, setmetatable(clock or {}, { __index = os }), modules)
    end
    assert(loadstring(tern.fs.read([==[${test}]==]), "=test-${name}"))(load)
end)
if not passed then
    local before = if tern.fs.exists([==[${failures}]==]) then tern.fs.read([==[${failures}]==]) else ""
    tern.fs.write([==[${failures}]==], before .. tostring(reason) .. "\\n")
end`;
    return `carly lua ${JSON.stringify(code)}`;
}

function pauseCommand(ms) {
    const code = `local started = os.clock()
repeat
    await(tern.sleep(100))
until os.clock() - started > ${ms / 1000}`;
    return `carly lua ${JSON.stringify(code)}`;
}

export function expandChecks(text, failures, attempts) {
    return text.replace(/^check-module (\w+)$/gm, (_line, name) => moduleCheck(name, failures)).replace(/^pause (\d+)$/gm, (_line, ms) => pauseCommand(Number(ms))).replace(/^expect-(no-)?text "(.*)"$/gm, (_line, no, words) => textCheck(words, !no, failures, attempts));
}

export function refuseLiveAgents(file, text) {
    const line = text.split("\n").find((entry) => REFUSED.some((pattern) => pattern.test(entry.trim())));
    if (line)
        throw new Error(`${path.basename(file)}: "${line.trim()}" would run in a pane with your real home. Panes are not isolated.`);
}

export function prepare(seed) {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "prism-ui-")));
    const home = path.join(root, "home");
    const state = path.join(root, "state");
    const workspace = path.join(root, "work", "demo");
    const plugin = path.join(root, "pkg");
    for (const part of PACKAGE_PARTS) {
        const source = path.join(PLUGIN, part);
        if (fs.existsSync(source))
            fs.cpSync(source, path.join(plugin, part), { recursive: true });
    }

    fs.appendFileSync(path.join(plugin, "window.luau"), LIVE_OMP_STAND_INS + OPEN_STAND_INS);
    fs.appendFileSync(path.join(plugin, "host.luau"), OPEN_URL_STAND_IN);
    fs.mkdirSync(path.join(home, "AppData", "Roaming"), { recursive: true });
    fs.mkdirSync(path.join(home, "AppData", "Local"), { recursive: true });
    fs.mkdirSync(path.join(root, "temp"));
    seedHome({ home, state, workspace, seed });
    return { root, home, state, workspace, plugin };
}

export function isolatedEnv(place, extra) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(TERN_|OMP_|AGY_|PI_|PRISM_|AI_ORCHESTRATOR_|STENCIL_)|_API_KEY$/i.test(name)));
    return {
        ...env,
        USERPROFILE: place.home,
        HOME: place.home,
        APPDATA: path.join(place.home, "AppData", "Roaming"),
        LOCALAPPDATA: path.join(place.home, "AppData", "Local"),
        TEMP: path.join(place.root, "temp"),
        TMP: path.join(place.root, "temp"),
        TMPDIR: path.join(place.root, "temp"),
        AI_ORCHESTRATOR_HOME: place.state,
        AGY_BIN: path.join(place.root, "no-agy"),
        STENCIL_LOG_DIR: path.join(place.root, "logs"),
        STENCIL_LOG: "warn,stencil=info,tern::plugin=debug",
        ...Object.fromEntries(Object.entries(extra).map(([name, value]) => [name, value.replaceAll("{root}", place.root)])),
    };
}

function logLines(place) {
    const dir = path.join(place.root, "logs");
    const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    return files.flatMap((name) => fs.readFileSync(path.join(dir, name), "utf8").split("\n"));
}

export function pluginLog(place) {
    return logLines(place).filter((line) => /plugin/.test(line) && /WARN|ERROR/.test(line));
}

export function cleanUp(place, keep) {
    if (keep) {
        process.stdout.write(`kept ${place.root}\n`);
        return;
    }

    try {
        fs.rmSync(place.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } catch (error) {
        process.stdout.write(`could not remove ${place.root}: ${error.code}\n`);
    }
}

function prepareScenario(text, options) {
    const { seed, env, slow, answers, refusals, ui, agents } = readHeader(text);
    const place = prepare(seed);
    if (ui)
        fs.copyFileSync(path.join(HERE, "stand-ins", `${ui}.luau`), path.join(place.plugin, "ui", "hub.luau"));

    if (slow.length || Object.keys(answers).length || Object.keys(refusals).length)
        wrapEngine(place.plugin, slow, answers, refusals);

    if (agents)
        showPanesAsAgents(place.plugin);

    tagElements(place.plugin);
    if (options.record)
        recordControls(place.plugin);

    return { place, env };
}

function runScenario(file, options) {
    const text = fs.readFileSync(file, "utf8");
    refuseLiveAgents(file, text);
    const { place, env } = prepareScenario(text, options);
    const name = path.basename(file, ".txt");
    const script = path.join(place.root, `${name}.txt`);
    const failures = path.join(place.root, "failures.txt").replaceAll("\\", "/");
    fs.writeFileSync(script, `ready\nsize ${options.size.replace("x", " ")}\nplugins load "${place.plugin.replaceAll("\\", "/")}"\n${expandChecks(text, failures).replaceAll("{root}", place.root.replaceAll("\\", "/")).replaceAll("{workspace}", place.workspace.replaceAll("\\", "/"))}`);
    const started = Date.now();
    const result = spawnSync("tern", ["shot", script, "--theme", options.theme, "--out", options.out], { cwd: place.workspace, env: isolatedEnv(place, env), encoding: "utf8", timeout: 240000, windowsHide: true });
    const unmet = fs.existsSync(failures) ? fs.readFileSync(failures, "utf8") : "";
    const failed = result.status !== 0 || unmet !== "";
    const seconds = ((Date.now() - started) / 1000).toFixed(0);
    process.stdout.write(`${failed ? "FAIL" : "ok  "} ${name} (${seconds}s)\n`);
    if (failed)
        process.stdout.write(`${unmet}${`${result.stdout || ""}${result.stderr || ""}`.split("\n").filter((line) => /error|failed|timed out/i.test(line)).join("\n")}\n`);

    if (options.record)
        saveRecording(place, options.record);

    const complaints = pluginLog(place);
    if (complaints.length)
        process.stdout.write(`plugin log:\n${complaints.slice(-15).join("\n")}\n`);

    cleanUp(place, options.keep);
    return !failed;
}

async function serve(port, file, options) {
    const { place, env } = prepareScenario(file ? fs.readFileSync(file, "utf8") : `# seed: ${options.seed}`, options);
    const child = spawn("tern", ["serve", "--control", port, "--out", options.out], { cwd: place.workspace, env: isolatedEnv(place, env), stdio: "inherit", windowsHide: true });
    process.stdout.write(`plugin: ${place.plugin}\nstate: ${place.state}\nfirst: tern ctl --control ${port} plugins load "${place.plugin.replaceAll("\\", "/")}"\n`);
    await new Promise((resolve) => child.on("close", resolve));
    if (options.record)
        saveRecording(place, options.record);

    cleanUp(place, options.keep);
}

async function main() {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" }, theme: { type: "string", default: "dark" }, size: { type: "string", default: "1440x900" }, serve: { type: "string" }, seed: { type: "string", default: "demo" }, keep: { type: "boolean", default: false }, record: { type: "string" }, help: { type: "boolean", default: false } } });
    if (values.help) {
        process.stdout.write(USAGE);
        return;
    }

    const options = { ...values, out: path.resolve(values.out || path.join(os.tmpdir(), "prism-ui-shots")) };
    if (values.serve)
        await serve(values.serve, positionals[0], options);
    else {
        const scenarios = path.join(HERE, "scenarios");
        const files = positionals.length ? positionals.map((file) => path.resolve(file)) : fs.readdirSync(scenarios).filter((name) => name.endsWith(".txt")).sort().map((name) => path.join(scenarios, name));
        const passed = files.map((file) => runScenario(file, options));
        process.stdout.write(`${passed.filter(Boolean).length} of ${passed.length} scenario(s) passed. Shots: ${options.out}\n`);
        process.exitCode = passed.every(Boolean) ? 0 : 1;
    }
}

if (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    await main();
