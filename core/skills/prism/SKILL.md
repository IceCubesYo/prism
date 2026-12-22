---
name: prism
description: Prism — Native Tern Multi-AI Orchestrator via OMP's unified providers & models, Tern's native Disassembler (IDA Pro / Ghidra / Binary Ninja / Static), automatic MCP routing, 3D Swarm Studio, Tern Keybinds, and Per-Project Vault memory (v1.0.5).
---

# Prism for Tern (v1.0.5)

Use this skill whenever delegating work across OMP providers/models, running parallel swarms, reversing binaries with Tern Disassembler + OMP `dsm`, managing routing/MCPs/notes, or persisting project knowledge in the built-in Vault.

## Scope Model

- **Global (all projects)**: Providers (linked directly to OMP), Routing, Disassembler (Tern + OMP `dsm`), MCPs, Notes, Usage, Settings, Share (`~/.ai-orchestrator/config.json`).
- **Per-Project (strictly isolated to active workspace)**: Swarm runs & Per-Project Vault (`~/.ai-orchestrator/vaults/<project-slug>/`).

## Reverse Engineering (Tern Disassembler + OMP `dsm`)

- External disassembler is **not needed** — Tern's built-in Disassembler shares its database store (`~/.omp/agent`) directly with OMP.
- For binary analysis, decompilation, xrefs, structs, and offsets, use OMP's built-in binary-analysis tools (`read` analysis selectors and `eval`'s `dsm` namespace, backed by IDA Pro / Ghidra / Binary Ninja / Static) and record verified findings in the project Vault.

## Opening Prism in Tern

- Press **`Alt+Shift+G`** (`Opt+Shift+G` on macOS) or Command Palette → **Prism › Open Prism** to open the 100% native Tern block (`prism.hub`) scoped to the focused pane's project.
- Direct shortcuts (all customizable in **Settings › Keyboard** or Prism → **Settings**): **`Alt+Shift+A`** (3D Swarm Studio), **`Alt+Shift+D`** (Vault & Link Graph), **`Alt+Shift+P`** (OMP Providers), **`Alt+Shift+R`** (Routing), **`Alt+Shift+X`** (Disassembler), **`Alt+Shift+M`** (MCPs), **`Alt+Shift+N`** (Notes), **`Alt+Shift+K`** (Keybinds & Settings), **`Alt+Shift+B`** (Sidebar panel), **`Alt+Shift+Q`** (Quick Run Agent), **`Alt+Shift+S`** (Quick Search Vault).

## Dispatching Workers & Swarms (OMP-Native)

Script directory (resolve dynamically from Tern's plugin directory):
- Windows: `%APPDATA%\Tern\plugins\prism\core\skills\prism\scripts\`
- macOS: `~/Library/Application Support/Tern/plugins/prism/core/skills/prism/scripts/`
- Linux: `${XDG_CONFIG_HOME:-~/.config}/tern/plugins/prism/core/skills/prism/scripts/`

### Single Worker
```bash
node <SCRIPTS>/run-worker.mjs \
  --category <auto|coding|debugging|architecture|frontend|testing|devops|review|security|data|performance|reversing|reading|research|summarization|art|design|writing|brainstorming|3d|automation|translation|general> \
  --cwd "<workspace>" \
  --vault-note "02-Notes/<topic>.md" \
  --prompt "<concise brief referencing Vault pointers>"
```
Workers automatically execute through OMP (`omp -p --mode json --model <provider>/<model>`), supporting every provider & model linked in OMP (`anthropic`, `antigravity-cli`, `stencil`, `openai-codex`, `openrouter`, `google`, `xai`, `deepseek`, etc.).

### Parallel Swarm
```bash
node <SCRIPTS>/run-swarm.mjs --manifest <tasks.json> --max-concurrency 4
```
Manifest JSON: array of `{ id, category, prompt, cwd, vaultNote, effort, worktree, mcps }`. Every task streams live into the **3D Swarm Studio** in Tern's Prism pane.

## Per-Project Vault MCP Tools

Registered on `prism`:
1. `vault_brief()` — call ONCE at session start for active project context + overview + recent sessions + global persistent notes.
2. `vault_search({ query, folder, tag })` — locate relevant notes before reading.
3. `vault_read({ path, metadataOnly, heading, lineOffset, lineLimit })` — read surgically.
4. `vault_patch` / `vault_append` / `vault_write` — persist findings (`02-Notes/`), decisions (`04-Decisions/`), contacts (`05-Contacts/`), sessions (`03-Sessions/`).
5. `vault_graph` / `vault_list` / `vault_rename` / `vault_delete` — inspect and organize the project Vault.
