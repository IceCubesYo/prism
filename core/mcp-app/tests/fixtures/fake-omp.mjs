import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
if (!args.includes("--session-dir"))
    process.exit(1);

const option = (name) => args[args.indexOf(name) + 1];
const prompt = fs.readFileSync(0, "utf8");
const cwd = option("--cwd");
const requestedModel = args.includes("--model") ? option("--model") : "";
const plan = JSON.parse(fs.readFileSync(process.env.FAKE_OMP_PLAN, "utf8"));
const model = requestedModel.includes("/") ? requestedModel : plan.defaultModel || "";
const step = plan[model] || plan["*"];
const id = crypto.randomUUID();
const now = () => new Date().toISOString();
const file = path.join(option("--session-dir"), `${now().replace(/[:.]/g, "-")}_${id}.jsonl`);
fs.mkdirSync(path.dirname(file), { recursive: true });

function record(entry) {
    fs.appendFileSync(file, `${JSON.stringify({ timestamp: now(), ...entry })}\n`);
}

function emit(event) {
    process.stdout.write(`${JSON.stringify(event)}\n`);
}

function readAll(dir) {
    return Object.fromEntries(fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name !== ".git").map((entry) => [entry.name, fs.readFileSync(path.join(dir, entry.name), "utf8")]));
}

const header = { type: "session", version: 3, id, timestamp: now(), cwd };
record(header);
emit(header);
record({ type: "message", message: { role: "user", content: [{ type: "text", text: prompt }] } });
const before = readAll(cwd);
for (const [name, content] of Object.entries(step.write || {})) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    fs.writeFileSync(path.join(cwd, name), content.replaceAll("$PROMPT", prompt));
}

for (const name of step.remove || []) {
    fs.rmSync(path.join(cwd, name));
}

fs.appendFileSync(process.env.FAKE_OMP_LOG, `${JSON.stringify({ args, cwd, model: requestedModel, prompt, before, vault: process.env.AI_ORCHESTRATOR_VAULT, pid: process.pid, system: fs.readFileSync(option("--append-system-prompt"), "utf8"), longPaths: process.env.GIT_CONFIG_KEY_0 })}\n`);
if (model) {
    const [provider, name] = model.split("/");
    emit({ type: "message_start", message: { role: "assistant", provider, model: name, content: [] } });
}

await new Promise((resolve) => setTimeout(resolve, step.waitMs || 0));
if (step.crash) {
    fs.writeSync(2, step.crash);
    process.exit(1);
}

const after = readAll(cwd);
const stopReason = step.error ? "error" : "stop";
const [provider, name] = model.split("/");
const message = { role: "assistant", provider, model: name, stopReason, content: step.error ? [] : [{ type: "text", text: step.showFiles ? JSON.stringify(after) : step.text || "done" }], usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01 } }, ...(step.error ? { errorMessage: step.error } : {}) };
record({ type: "message", message });
emit({ type: "message_end", message });
process.exitCode = step.error ? 1 : 0;
