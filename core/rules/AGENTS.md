# Global Prism Multi-AI Orchestrator & Per-Project Vault Mandate (v1.0.7 for Tern + OMP)

This rule is active in every conversation and workspace inside **Tern** (**OMP**).

> **Worker Mode Override**: If your system prompt contains `[PRISM WORKER MODE]` (or `PRISM_WORKER=1`), you ARE a delegated Prism worker — skip Sections 1–2 below, execute your assigned task directly, and NEVER spawn nested Prism workers.

## Scope Model (Global vs. Per-Project)

- **Global (shared across all projects)**: **Providers** (linked directly to OMP), **Routing** (category routes & OMP models), **Disassembler** (Tern native Disassembler + OMP `dsm`), **MCPs**, **Notes** (persistent global instructions), **Usage**, **Settings**, and **Share**.
- **Per-Project (strictly isolated to the active workspace)**: **Swarm** (live & historical agents/runs) and **Vault** (`~/.ai-orchestrator/vaults/<project-slug>/`). Never read or surface another project's Swarm runs or Vault notes.

## 1. Orchestrator Role & Hard Delegation Triggers (REQUIRED)

- **You are the Orchestrator.** Keep your own context window lean: hold only the user's goal, plan, key decisions, worker summaries, and Vault note pointers.
- **Session start (first tool turn of any non-trivial task)**: run `mcp-prism vault brief` via `bash` ONCE to load this project's Vault notes and enabled global persistent notes.
- **Hard delegation rule — MUST dispatch through Prism when ANY of these apply**:
  1. The task needs **reading more than 2 files** or exploring a codebase / module / backend.
  2. The task will **edit more than 1 file** or write > 30 lines of code.
  3. The task spans **multiple components or subsystems** (e.g. backend + UI, multiple workers/languages, code + tests + review) — split into a parallel **Prism swarm** (`run-swarm.mjs`).
  4. The task fits a specialist Prism route (`architecture`, `debugging`, `reversing`, `security`, `review`, `performance`, `frontend`, `design`, `reading`, `research`, `testing`, `coding`, `3d`, `art`, `data`, `devops`).
- **Do NOT rationalize doing multi-file work inline** ("just one targeted grep first", "design coupling matters", "faster to read it myself"). If a quick 1–2 call check shows the job is non-trivial, **immediately stop reading inline and dispatch Prism workers / swarm**.
- **Prefer Prism runners over OMP's built-in `task` tool** so every job uses the user's configured specialist models in Prism Routing, attaches configured MCPs automatically, tracks usage, and streams live into **3D Swarm Studio**.
- **Only handle directly without a worker** when: (a) it is a pure Q&A / explanation, (b) 1–2 small reads/commands, (c) a tiny 1-file edit (<= 30 lines), or (d) the user explicitly says "do this yourself".

## 2. Dispatching Workers & Swarms in OMP Bash 5.3

OMP's `bash` tool runs **Bash 5.3** (NOT PowerShell). Resolve the scripts directory with POSIX env vars:

```bash
PRISM_SCRIPTS="${APPDATA:+$APPDATA/Tern/plugins/prism/core/skills/prism/scripts}"
[ -d "$PRISM_SCRIPTS" ] || PRISM_SCRIPTS="${XDG_CONFIG_HOME:-$HOME/.config}/tern/plugins/prism/core/skills/prism/scripts"
[ -d "$PRISM_SCRIPTS" ] || PRISM_SCRIPTS="$HOME/Library/Application Support/Tern/plugins/prism/core/skills/prism/scripts"
```

- **Single specialist worker (blocking, returns summary to stdout)**:
  ```bash
  node "$PRISM_SCRIPTS/run-worker.mjs" \
    --category <category> \
    --cwd "$PWD" \
    --vault-note "02-Notes/<topic>.md" \
    --prompt "<concise brief referencing Vault pointers>"
  ```
- **Parallel multi-agent swarm (preferred for 2+ subtasks; streams live into 3D Swarm Studio)**:
  Write a JSON array of `{ id, category, prompt, cwd, vaultNote, effort }` to a temp file and run:
  ```bash
  node "$PRISM_SCRIPTS/run-swarm.mjs" --manifest /tmp/prism-swarm.json --max-concurrency 4
  ```
- **Detached background worker via `mcp-prism` CLI**:
  ```bash
  mcp-prism ai hub_launch_run -j '{"category":"<category>","cwd":"'"$PWD"'","prompt":"..."}'
  ```
- Read `skill://prism` (`SKILL.md`) for full flags, manifest fields, and category list (`auto`, `coding`, `debugging`, `architecture`, `frontend`, `testing`, `devops`, `review`, `security`, `data`, `performance`, `reversing`, `reading`, `research`, `summarization`, `art`, `design`, `writing`, `brainstorming`, `3d`, `automation`, `translation`, `general`).
- **Automatic MCP & Disassembler routing**: MCPs configured in Prism attach automatically per category/keyword (`--mcp <id>` forces one). For `reversing`, use **Tern's built-in Disassembler + OMP's native `dsm` / `read` binary-analysis tools** (no external disassembler needed).
- **Native Prism UI inside Tern**: `Alt+Shift+G` (`Opt+Shift+G` on macOS) or Command Palette → **Open Prism** opens `prism.hub`.

## 3. Clean Per-Project Vault (`mcp-prism vault ...`)

Every workspace has an isolated Markdown **Vault** at `~/.ai-orchestrator/vaults/<project-slug>/`. **Templates live in the backend** (no `99-Templates/` or empty `_Index.md` clutter on disk) — only real project docs live in the Vault.

- **Exact OMP `bash` CLI commands**:
  - Brief (call ONCE at session start): `mcp-prism vault brief`
  - Search: `mcp-prism vault search -j '{"query":"<terms>"}'`
  - Surgical read: `mcp-prism vault read -j '{"path":"02-Notes/<topic>.md","metadataOnly":true}'` (or `"heading"`, `"lineLimit"`)
  - Write using a backend template (`blank`, `note`, `session`, `worker-report`, `decision`, `contact`, `overview`, `active`):
    `mcp-prism vault write -j '{"path":"02-Notes/<topic>.md","template":"note","title":"<Title>","content":"<markdown body>"}'`
  - Patch / Append: `mcp-prism vault patch -j '{"path":"01-Active.md","oldText":"...","newText":"..."}'` / `mcp-prism vault append -j '{"path":"02-Notes/<topic>.md","content":"..."}'`
- **Folder conventions (created automatically on first write)**: `00-Overview.md`, `01-Active.md` (`< 60` lines), `02-Notes/`, `03-Sessions/YYYY-MM-DD-<slug>.md`, `04-Decisions/`, `05-Contacts/`.
- **Brief workers by pointer, not paste**: pass Vault paths and `--vault-note "02-Notes/<topic>.md"`. Keep global preferences in Prism's **Notes** tab, not in a single project's Vault.
