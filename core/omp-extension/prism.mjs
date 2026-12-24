import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { agentNameForCategory, slugifyProject } from "../mcp-app/dist/omp-bridge.mjs";

const MEMORY_LIMIT = 24000;
const NOTE_LIMIT = 8000;
const EDIT_TOOLS = new Set(["edit", "write", "ast_edit", "task"]);
const VAULT_WRITE = /mcp__prism_vault_(write|patch|append)\b/;
const VAULT_HELP = /mcp__prism_vault_\w+\s+--help/;

function stateDir() {
    return process.env.AI_ORCHESTRATOR_HOME ? path.resolve(process.env.AI_ORCHESTRATOR_HOME) : path.join(os.homedir(), ".ai-orchestrator");
}

function expandHome(value) {
    const text = String(value || "").trim();
    if (text === "~")
        return os.homedir();

    return /^~[\\/]/.test(text) ? path.join(os.homedir(), text.slice(2)) : text;
}

function normalizePath(value) {
    const text = path.resolve(expandHome(value)).replace(/\\/g, "/").replace(/\/+$/, "") || "/";
    return process.platform === "win32" || process.platform === "darwin" ? text.toLowerCase() : text;
}

function readText(file) {
    try {
        return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    } catch {
        return "";
    }
}

function loadConfig() {
    const raw = readText(path.join(stateDir(), "config.json"));
    if (!raw)
        return {};

    try {
        return JSON.parse(raw) || {};
    } catch {
        return {};
    }
}

// The project a folder belongs to, by the same rules as registerDirProject in the MCP server, so that a chat
// reads the Vault its tools write to. Returns "" where no project is meant, such as the home folder.
function projectRoot(cwd) {
    const start = path.resolve(expandHome(cwd));
    const home = path.resolve(os.homedir()).toLowerCase();
    const plugin = path.resolve(import.meta.dirname, "..", "..").toLowerCase();
    const folder = start.toLowerCase();
    if (folder === home || folder === path.parse(folder).root || folder === plugin || folder.startsWith(plugin + path.sep) || folder.includes("\\system32"))
        return "";

    let dir = start;
    for (let i = 0; i < 10 && dir.toLowerCase() !== home; i++) {
        if (fs.existsSync(path.join(dir, ".git")))
            return dir;

        dir = path.dirname(dir);
    }

    return start;
}

export function resolveVault(cfg, cwd) {
    const projects = cfg.vault?.projects || {};
    const dir = projectRoot(cwd);
    const wanted = dir && normalizePath(dir);
    const match = wanted && Object.entries(projects).find(([, project]) => project?.workspacePath && normalizePath(project.workspacePath) === wanted);
    const id = match ? match[0] : dir ? slugifyProject(path.basename(dir)) : "general";
    const custom = expandHome(projects[id]?.path);
    const root = expandHome(cfg.vault?.rootPath) || process.env.AI_ORCHESTRATOR_VAULTS_ROOT || path.join(stateDir(), "vaults");
    return { id, dir: custom ? path.resolve(custom) : path.join(path.resolve(root), id) };
}

function listNotes(vaultDir, folder) {
    let names = [];
    try {
        names = fs.readdirSync(path.join(vaultDir, folder), { recursive: true });
    } catch {
        return [];
    }

    return names
        .map((name) => String(name).replace(/\\/g, "/"))
        .filter((name) => /\.md$/i.test(name) && path.posix.basename(name) !== "_Index.md")
        .map((name) => ({ path: `${folder}/${name}`, updated: fs.statSync(path.join(vaultDir, folder, name)).mtimeMs }))
        .sort((a, b) => b.updated - a.updated);
}

function clip(text, limit) {
    return text.length > limit ? `${text.slice(0, limit)}\n[truncated: read the note for the rest]` : text;
}

export function buildMemory(cfg, cwd) {
    const vault = resolveVault(cfg, cwd);
    const sections = [];
    const addNote = (rel, limit) => {
        const text = readText(path.join(vault.dir, rel)).trim();
        if (text)
            sections.push(`## ${rel}\n${clip(text, limit)}`);
    };
    addNote("01-Active.md", 6000);
    addNote("00-Overview.md", 3000);
    const sessions = listNotes(vault.dir, "03-Sessions");
    if (sessions.length)
        addNote(sessions[0].path, 5000);

    const index = [...listNotes(vault.dir, "04-Decisions").slice(0, 20), ...listNotes(vault.dir, "02-Notes").slice(0, 20), ...sessions.slice(1, 6)];
    if (index.length)
        sections.push(`## Other notes, newest first per folder\n${index.map((note) => `- ${note.path}`).join("\n")}`);

    if (!sections.length)
        sections.push("The project Vault is empty. Save the first real findings and decisions as you make them.");

    for (const note of Array.isArray(cfg.notes) ? cfg.notes : []) {
        const content = String(note?.content || "").trim();
        if (content && note.enabled !== false)
            sections.push(`## User note [${note.scope || "global"}]: ${note.title || note.id}\n${clip(content, NOTE_LIMIT)}`);
    }

    return clip(`# Prism memory for project "${vault.id}"\nLoaded automatically; do not run vault_brief again. Notes can be stale: the current code and the user's latest message win.\n\n${sections.join("\n\n")}`, MEMORY_LIMIT);
}

export function buildRouting(cfg) {
    const rows = [];
    for (const [id, category] of Object.entries(cfg.categories || {})) {
        if (id === "general" || !category)
            continue;

        const primary = category.primary;
        const model = primary?.provider ? primary.model || cfg.ompDefaults?.[primary.provider] || "provider default" : "no model chosen by the user";
        rows.push(`- \`${agentNameForCategory(id)}\`: ${category.description || category.label || id} (${model})`);
    }

    if (!rows.length)
        return "";

    return `# Prism orchestrator\nYou are the orchestrator: plan, delegate with the \`task\` tool, integrate, verify. Work matching a route below goes to that agent, including single-deliverable work such as an image. Run independent slices in one batch. Do it yourself only for conversation, one or two small reads, a tiny single-file edit, or when the user asks for inline work.\n\n${rows.join("\n")}`;
}

export function saveCompaction(cfg, cwd, sessionId, summary, now = new Date()) {
    const text = typeof summary === "string" ? summary.trim() : "";
    if (!text)
        return "";

    const vault = resolveVault(cfg, cwd);
    const suffix = `-auto-${String(sessionId || "session").replace(/[^A-Za-z0-9_-]+/g, "-").slice(-36)}.md`;
    const folder = path.join(vault.dir, "03-Sessions");
    fs.mkdirSync(folder, { recursive: true });
    const date = now.toISOString().slice(0, 10);
    const name = fs.readdirSync(folder).find((entry) => entry.endsWith(suffix)) || `${date}${suffix}`;
    const file = path.join(folder, name);
    const body = `---\ntitle: "Session summary ${name.slice(0, 10)}"\nproject: "${vault.id}"\ntags: [session, auto]\n---\n\n# Session summary ${name.slice(0, 10)}\n\n${text}\n`;
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, body, "utf8");
    fs.renameSync(temporary, file);
    return file;
}

export default function prismExtension(pi) {
    if (process.env.PRISM_WORKER === "1")
        return;

    let loadedFor = "";
    let pendingFor = "";
    let owed = null;
    let unsaved = false;

    const isMain = (ctx) => ctx.agent?.kind === "main";
    const buildMessage = (cwd) => {
        const cfg = loadConfig();
        const content = [buildRouting(cfg), buildMemory(cfg, cwd)].filter(Boolean).join("\n\n");
        return { customType: "prism-context", content, display: false, attribution: "agent" };
    };
    const reset = () => {
        loadedFor = "";
        pendingFor = "";
        owed = null;
        unsaved = false;
    };

    for (const event of ["session_switch", "session_clear", "session_branch", "session_tree"]) {
        pi.on(event, reset);
    }

    pi.on("before_agent_start", (event, ctx) => {
        if (!isMain(ctx) || event.reason === "revive" || loadedFor === ctx.cwd)
            return undefined;

        pendingFor = ctx.cwd;
        return { message: buildMessage(ctx.cwd) };
    });

    pi.on("turn_start", () => {
        if (pendingFor) {
            loadedFor = pendingFor;
            owed = null;
        }

        pendingFor = "";
    });

    // After a compaction, adds the memory to each request at the place the chat had reached then. It must not move:
    // everything after it would lose the prompt cache.
    pi.on("context", (event, ctx) => {
        if (!owed || !isMain(ctx))
            return undefined;

        if (event.messages.some((message) => message.customType === owed.customType && message.content === owed.content))
            return undefined;

        let place = event.messages.findLastIndex((message) => message.timestamp <= owed.timestamp) + 1;
        while (event.messages[place]?.role === "toolResult")
            place++;

        return { messages: event.messages.toSpliced(place, 0, { ...owed }) };
    });

    pi.on("session.compacting", (_event, ctx) => {
        if (!isMain(ctx))
            return undefined;

        return { context: ["Preserve for the next context: the user's goal and exact constraints, decisions with reasons, files changed, checks run with results, and unfinished steps."] };
    });

    pi.on("session_compact", (event, ctx) => {
        if (!isMain(ctx))
            return;

        try {
            saveCompaction(loadConfig(), ctx.cwd, ctx.sessionManager.getSessionId(), event.compactionEntry?.summary);
        } finally {
            // With pendingFor set, the prompt that is about to go out already carries the memory. Otherwise the
            // context handler adds it. Sending it here would make the model answer again if it was done.
            if (!pendingFor) {
                owed = { role: "custom", ...buildMessage(ctx.cwd), timestamp: Date.now() };
                loadedFor = ctx.cwd;
            }
        }
    });

    pi.on("tool_result", (event, ctx) => {
        if (!isMain(ctx) || event.isError)
            return;

        const command = event.toolName === "bash" ? String(event.input?.command || "") : event.toolName;
        if (VAULT_WRITE.test(command) && !VAULT_HELP.test(command))
            unsaved = false;
        else if (EDIT_TOOLS.has(event.toolName))
            unsaved = true;
    });

    pi.on("session_stop", (event, ctx) => {
        if (!isMain(ctx) || event.stop_hook_active || !unsaved)
            return undefined;

        unsaved = false;
        return { continue: true, additionalContext: "Prism memory: work happened since the last Vault save. If it produced decisions, findings or unfinished steps a new chat would need, update 01-Active.md (under 60 lines) and any relevant note with mcp__prism_vault_* and --project \"$PWD\". If nothing is worth keeping, skip it. Do not repeat your previous answer." };
    });
}
