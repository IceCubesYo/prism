import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const MOCK_MODELS = ["atlas-large", "atlas-mini", "borealis-pro"];

function put(file, text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof text === "string" ? text : `${JSON.stringify(text, null, 2)}\n`);
}

function minutesAgo(minutes) {
    return new Date(Date.now() - minutes * 60000).toISOString();
}

function sessionLines({ id, cwd, parentFile, model, startedAt, prompt, steps, outcome, leftModel }) {
    const at = (offset) => new Date(Date.parse(startedAt) + offset * 1000).toISOString();
    const [provider, name] = model.split("/");
    const usage = { input: 4200, output: 860, cacheRead: 15400, cacheWrite: 0, cost: { total: 0.0214 } };
    const lines = [
        { type: "title", v: 1, title: "", updatedAt: startedAt },
        { type: "session", version: 3, id, timestamp: startedAt, cwd, ...(parentFile ? { parentSession: parentFile, forkTrigger: "task" } : {}) },
        { type: "model_change", timestamp: at(0), model },
        { type: "thinking_level_change", timestamp: at(0), thinkingLevel: "medium" },
        { type: "message", timestamp: at(1), message: { role: "user", content: [{ type: "text", text: prompt }] } },
    ];
    if (leftModel) {
        const [leftProvider, leftName] = leftModel.selector.split("/");
        lines[2].model = leftModel.selector;
        lines.push({ type: "message", timestamp: at(2), message: { role: "assistant", provider: leftProvider, model: leftName, stopReason: "error", errorMessage: leftModel.reason, content: [], usage } });
        lines.push({ type: "model_change", timestamp: at(3), model, fallback: { from: `${leftModel.selector}:medium`, reason: leftModel.reason } });
    }
    steps.forEach((step, index) => {
        const callId = `call_${index}`;
        lines.push({ type: "custom", customType: "tool_execution_start", timestamp: at(4 + index * 5), data: { toolCallId: callId, toolName: step.tool, intent: step.intent, args: step.args, startedAt: at(4 + index * 5) } });
        lines.push({ type: "message", timestamp: at(4 + index * 5), message: { role: "assistant", provider, model: name, stopReason: "toolUse", usage, content: [{ type: "text", text: step.say || "" }, { type: "toolCall", id: callId, name: step.tool, arguments: step.args }] } });
        lines.push({ type: "message", timestamp: at(7 + index * 5), message: { role: "toolResult", toolCallId: callId, toolName: step.tool, isError: false, content: [{ type: "text", text: step.result }], ...(step.diff ? { details: { path: step.args.path, diff: step.diff } } : {}) } });
    });
    const end = at(9 + steps.length * 5);
    if (outcome.kind === "ok")
        lines.push({ type: "message", timestamp: end, message: { role: "assistant", provider, model: name, stopReason: "stop", usage, content: [{ type: "text", text: outcome.text }] } });
    else if (outcome.kind === "error")
        lines.push({ type: "message", timestamp: end, message: { role: "assistant", provider, model: name, stopReason: "error", errorStatus: 429, errorMessage: outcome.text, content: [] } });

    if (outcome.kind !== "running")
        lines.push({ type: "custom", customType: "session_exit", timestamp: end, data: { kind: "normal", reason: "dispose", recordedAt: end } });

    return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

function seedWorkspace(workspace) {
    const git = (...args) => execFileSync("git", ["-c", "user.name=Demo", "-c", "user.email=demo@example.com", "-c", "core.autocrlf=false", ...args], { cwd: workspace, stdio: "ignore" });
    put(path.join(workspace, "README.md"), "# Demo shop\n\nA small storefront used by Prism's UI tests.\n");
    put(path.join(workspace, "src", "cart.ts"), "export function total(items: number[]): number {\n    return items.reduce((sum, item) => sum + item, 0);\n}\n");
    git("init");
    git("add", ".");
    git("commit", "-m", "Demo shop");
}

function seedModels(agentDir) {
    const modelLines = MOCK_MODELS.map((id) => `      - id: ${id}\n        name: ${id}\n        reasoning: true\n        input: [text]\n        contextWindow: 200000\n        maxTokens: 32000\n        cost: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1 }`).join("\n");
    put(path.join(agentDir, "models.yml"), `providers:\n  mock:\n    baseUrl: http://127.0.0.1:9/v1\n    apiKey: mock-key\n    api: openai-completions\n    models:\n${modelLines}\n`);
}

function seedAgents(agentDir, workspace) {
    const folder = path.join(agentDir, "sessions", "-work-demo");
    const stem = "2026-01-05T10-00-00-000Z_0a1b2c3d-1111-7000-8000-000000000001";
    const parentFile = path.join(folder, `${stem}.jsonl`);
    put(parentFile, sessionLines({ id: "0a1b2c3d-1111-7000-8000-000000000001", cwd: workspace, model: "mock/atlas-large", startedAt: minutesAgo(30), prompt: "Speed up the checkout", steps: [], outcome: { kind: "running" } }).replace('"title":""', '"title":"Checkout speedup"'));
    const child = (name, options) => put(path.join(folder, stem, `${name}.jsonl`), sessionLines({ cwd: workspace, parentFile, ...options }));
    child("CartRefactor", {
        id: "0a1b2c3d-2222-7000-8000-000000000002",
        model: "mock/atlas-large",
        startedAt: minutesAgo(24),
        prompt: "Refactor src/cart.ts so the total ignores negative prices. Add a guard and keep the signature.",
        steps: [
            { tool: "read", intent: "Reading cart module", args: { path: "src/cart.ts" }, say: "Looking at the cart first.", result: "export function total(items: number[]): number {" },
            { tool: "edit", intent: "Guarding negative prices", args: { path: "src/cart.ts" }, result: "Edited src/cart.ts", diff: " 1 | export function total(items: number[]): number {\n-2 |     return items.reduce((sum, item) => sum + item, 0);\n+2 |     return items.filter((item) => item > 0).reduce((sum, item) => sum + item, 0);\n 3 | }" },
        ],
        outcome: { kind: "ok", text: "`total` now ignores negative prices. The signature is unchanged." },
    });
    child("PriceAudit", {
        id: "0a1b2c3d-3333-7000-8000-000000000003",
        model: "mock/borealis-pro",
        startedAt: minutesAgo(22),
        prompt: "Audit every price calculation for rounding errors.",
        steps: [{ tool: "grep", intent: "Finding price math", args: { pattern: "price" }, result: "3 matches" }],
        outcome: { kind: "error", text: "429 You have hit your usage limit. Try again in 2 hours." },
    });
    child("TaxCache", {
        id: "0a1b2c3d-5555-7000-8000-000000000005",
        model: "mock/borealis-pro",
        leftModel: { selector: "mock/atlas-large", reason: "429 You have hit your usage limit. Try again in 2 hours." },
        startedAt: minutesAgo(20),
        prompt: `Cache the tax lookup per region.\n\n${"Keep the cache small and drop entries after an hour. ".repeat(260)}\n\nEND OF PROMPT`,
        steps: [{ tool: "read", intent: "Reading the tax client", args: { path: "src/tax.ts" }, result: "export async function taxFor(region: string)" }],
        outcome: { kind: "ok", text: "## Tax lookup\n\n- Results are cached per region for **one hour**.\n- The first lookup still takes 180 ms.\n\n```ts\nconst cache = new Map<string, number>();\n```" },
    });
    child("CheckoutBench", {
        id: "0a1b2c3d-4444-7000-8000-000000000004",
        model: "mock/atlas-mini",
        startedAt: minutesAgo(1),
        prompt: "Benchmark checkout and report the slowest step.",
        steps: [{ tool: "bash", intent: "Running the checkout benchmark", args: { command: "npm run bench" }, result: "checkout 412ms" }],
        outcome: { kind: "running" },
    });
}

function buildConfig(workspace, { routes, notes }) {
    const flags = Object.fromEntries(["v2_1", "v3_0", "v3_5", "v4_0", "v4_1", "v5_2"].map((version) => [`${version}_migrated`, true]));
    return {
        version: 5.2,
        ...flags,
        vault: { rootPath: "", activeProject: "demo", projects: { demo: { id: "demo", name: "Demo shop", workspacePath: workspace, path: "", lastOpenedAt: minutesAgo(5) } } },
        settings: {},
        ompDefaults: {},
        categories: routes,
        mcps: {},
        notes,
    };
}

function demoConfig(workspace) {
    const route = (model) => ({ provider: "mock", profile: "omp", model });
    const routes = {
        coding: { primary: route("atlas-large"), fallback: route("borealis-pro"), effort: "balanced" },
        debugging: { primary: route("atlas-large"), fallback: null, effort: "deep" },
        review: { primary: route("borealis-pro"), fallback: route("atlas-large"), effort: "deep" },
        reading: { primary: route("atlas-mini"), fallback: null, effort: "fast" },
    };
    const notes = [
        { id: "style", title: "Coding style", scope: "coding", enabled: true, content: "Use early returns.\nKeep functions small.", updatedAt: minutesAgo(90) },
        { id: "tone", title: "Tone", scope: "global", enabled: true, content: "Be brief.", updatedAt: minutesAgo(90) },
    ];
    return buildConfig(workspace, { routes, notes });
}

function seedVault(state) {
    const vault = path.join(state, "vaults", "demo");
    put(path.join(vault, "01-Active.md"), "---\ntitle: Active Context\ntags: [active-context]\n---\n\n# Active Context\n\n## Current Focus\n\nCheckout speed. See [[checkout-latency]].\n");
    put(path.join(vault, "02-Notes", "checkout-latency.md"), "---\ntitle: Checkout latency\ntags: [note, checkout]\n---\n\n# Checkout latency\n\nThe tax lookup is the slowest step. Related: [[pricing-rules]].\n");
    put(path.join(vault, "02-Notes", "pricing-rules.md"), "# Pricing rules\n\nPrices are stored in cents. Rounding happens once, at checkout.\n");
    const long = Array.from({ length: 900 }, (_, index) => `Line ${index + 1}: event log entry for the migration.`);
    put(path.join(vault, "02-Notes", "migration-log.md"), `# Migration log\n\n${long.join("\n")}\n\nEND OF LOG\n`);
    put(path.join(vault, "04-Decisions", "use-cents.md"), "# Store prices in cents\n\nAvoids float drift. See [[pricing-rules]].\n");
}

function seedIsolatedRun(state, workspace) {
    const id = "run-seed-isolated";
    const patch = "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1,3 +1,5 @@\n # Demo shop\n \n A small storefront used by Prism's UI tests.\n+\n+Start it with `npm start`.\ndiff --git a/src/tax.ts b/src/tax.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/tax.ts\n@@ -0,0 +1,3 @@\n+export function tax(amount: number): number {\n+    return Math.round(amount * 0.2);\n+}\n";
    put(path.join(state, "runs", `${id}.patch`), patch);
    put(path.join(state, "runs", `${id}.worktree.json`), { runId: id, state: "ready", repo: workspace, dir: "", gitDir: "", ref: `refs/prism/${id}`, commit: "", pid: 0, changed: [{ path: "README.md", status: "modified", additions: 2, deletions: 0 }, { path: "src/tax.ts", status: "added", additions: 3, deletions: 0 }], additions: 5, deletions: 0, message: "2 files changed. Review the changes, then apply or discard them.", kept: [], leftover: false, before: { branches: [], stashes: [] }, createdAt: minutesAgo(40) });
}

function seedHistory(state, workspace) {
    const usage = [];
    for (let index = 0; index < 12; index++) {
        usage.push({ category: "coding", provider: "mock", model: "atlas-large", status: index % 2 ? "ok" : "error", limitHit: index % 4 === 0, errorReason: index % 2 ? null : "mock: provider_error", durationMs: 180000, costUsd: 0.4 });
        usage.push({ category: "coding", provider: "mock", model: "borealis-pro", status: "ok", limitHit: false, durationMs: 120000, costUsd: 0.2 });
    }

    const rows = usage.map((row, index) => JSON.stringify({ ts: minutesAgo(60 * 24 * 3 + index * 30), project: index % 3 === 2 ? "other" : "demo", profile: "omp", executionMode: "omp", inputTokens: 4000, cacheReadTokens: 9000, outputTokens: 700, sessionId: `seed-${index}`, fallbackUsed: false, mcps: [], promptPreview: "seeded run", ...row }));
    put(path.join(state, "usage.jsonl"), `${rows.join("\n")}\n`);
    const run = (id, extra) => put(path.join(state, "runs", `${id}.json`), { id, swarmId: null, taskId: null, pid: null, childPid: null, status: "ok", project: "demo", cwd: workspace, category: "coding", provider: "mock", profile: "omp", model: "atlas-large", effort: "balanced", via: "omp", mcps: [], vaultNote: null, promptPreview: "", prompt: "", startedAt: minutesAgo(50), updatedAt: minutesAgo(48), endedAt: minutesAgo(48), durationMs: 120000, sessionId: null, tokens: { in: 3200, cache: 8100, out: 640 }, costUsd: 0.031, fallbackUsed: false, errorReason: null, currentAction: "Completed", steps: [], outputTail: "", ...extra });
    run("run-seed-ok", { taskId: "docs-pass", category: "writing", prompt: "Refresh the README.", promptPreview: "Refresh the README.", steps: [{ ts: minutesAgo(50), kind: "tool", tool: "read", summary: "read: README.md" }], outputTail: "README refreshed." });
    run("run-seed-isolated", { taskId: "tax-module", prompt: "Add a tax module and document how to start the shop.", promptPreview: "Add a tax module and document how to start the shop.", startedAt: minutesAgo(40), endedAt: minutesAgo(38), updatedAt: minutesAgo(38), vaultNote: "02-Notes/checkout-latency.md", outputTail: "Added src/tax.ts and a start hint in the README." });
    run("run-seed-failed", { taskId: "tax-lookup", status: "error", prompt: "Cache the tax lookup.", promptPreview: "Cache the tax lookup.", errorReason: "mock/omp: tokens_exhausted - Out of tokens / usage limit reached", currentAction: "Failed" });
}

function seedLimits(state) {
    put(path.join(state, "route-health.json"), { version: 1, limits: { "mock/atlas-large": { until: Date.now() + 2 * 3600000, reason: "Usage limit reached, try again in 2 hours.", seenAt: Date.now() - 20 * 60000 } } });
}

function seedDemo(agentDir, state, workspace) {
    seedAgents(agentDir, workspace);
    put(path.join(state, "config.json"), demoConfig(workspace));
    seedVault(state);
    seedHistory(state, workspace);
    seedIsolatedRun(state, workspace);
    seedLimits(state);
}

export const SEEDS = ["empty", "fresh", "demo", "broken", "trouble"];

export function seedHome({ home, state, workspace, seed }) {
    if (!SEEDS.includes(seed))
        throw new Error(`Unknown seed "${seed}". Use one of: ${SEEDS.join(", ")}.`);

    const agentDir = path.join(home, ".omp", "agent");
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(state, { recursive: true });
    seedWorkspace(workspace);
    if (seed === "empty")
        return;

    seedModels(agentDir);
    if (seed === "fresh")
        return;

    seedDemo(agentDir, state, workspace);
    if (seed === "broken") {
        fs.renameSync(path.join(state, "config.json"), path.join(state, "config.json.bak"));
        put(path.join(state, "config.json"), "{\n  \"version\": 5.2,\n  \"notes\": [,]\n}\n");
    }

    if (seed === "trouble") {
        put(path.join(agentDir, "mcp.json"), "{\n  // my servers\n  \"mcpServers\": {,}\n}\n");
        put(path.join(agentDir, "agents", "architect.md"), "---\nname: architect\ndescription: My own architect\nmodel: mock/atlas-mini\n---\n\nPlan first.\n");
        put(path.join(agentDir, "config.yml"), "task:\n  agentModelOverrides:\n    task: mock/atlas-mini\n");
    }
}
