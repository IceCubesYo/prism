---
name: prism
description: Prism — Native Tern Multi-AI Orchestrator synced directly with OMP's native subagents (`task`), lean 9-tool Per-Project Vault MCP (`mcp__prism_vault_*`), Tern Disassembler, 3D Swarm Studio, and Tern Keybinds (v1.2.0).
---

# Prism for Tern (v1.2.0)

Prism integrates directly with OMP's native subagent engine and exposes lean native Vault tools right inside Tern — zero browser links, zero open ports, zero manual bash wrappers needed.

## How Prism + OMP Work Together

1. **Routing → Native OMP Subagents**: Every route configured in **Prism → Routing** automatically syncs into `~/.omp/agent/agents/*.md`, `task.agentModelOverrides`, and `task.agentMcp`. Calling OMP's native `task` tool with `scout`, `task`, `debugger`, `architect`, `frontend`, `reverser`, `reviewer`, `security-reviewer`, `tester`, `researcher`, `designer`, `perf`, `devops`, `data`, `writer`, `artist`, `modeler-3d`, `brainstormer`, `automator`, `translator`, or `sonic` automatically runs on your Prism-routed provider, model, thinking level, and MCPs.
2. **Live 3D Swarm Studio & Usage**: Every native OMP `task` subagent streams live into Prism's **3D Swarm Studio**, **Workspace**, **Table**, **Inspector**, **Sidebar**, and **Usage** tabs scoped strictly to this project.
3. **Lean Direct Vault MCP (`mcp__prism_vault_*`)**: OMP exposes all 9 Vault commands directly (`mcp__prism_vault_brief`, `mcp__prism_vault_search`, `mcp__prism_vault_read`, `mcp__prism_vault_write`, `mcp__prism_vault_patch`, `mcp__prism_vault_append`, `mcp__prism_vault_list`, `mcp__prism_vault_rename`, `mcp__prism_vault_delete`). Always pass `--project "$PWD"` to isolate per-project Vaults cleanly.
   Prism's OMP extension loads project memory and the routing table automatically in new chats and after compaction, and saves compaction summaries to `03-Sessions/`.
4. **Backend Templates**: Templates (`blank`, `note`, `session`, `worker-report`, `decision`, `contact`, `overview`, `active`) live in Prism's backend — pass `template` and `title` to `vault_write`. Project vaults start at `0 docs` with no template clutter on disk.

## Reverse Engineering (Tern Disassembler + OMP `dsm`)

- External disassembler is **not needed** — Tern's built-in Disassembler shares its store (`~/.omp/agent`) directly with OMP.
- Dispatch `reverser` (or use OMP's native `read` binary selectors and `eval`'s `dsm` namespace backed by IDA Pro / Ghidra / Binary Ninja / Static) and persist verified offsets and findings to `02-Notes/` via `vault_write`.

## Opening Prism in Tern

- Press **`Alt+Shift+G`** (`Opt+Shift+G` on macOS) or Command Palette → **Prism › Open Prism** to open `prism.hub` scoped to the focused pane's project.
- Shortcuts (customizable in **Settings › Keyboard** or Prism → **Settings**): **`Alt+Shift+A`** (3D Swarm Studio), **`Alt+Shift+D`** (Vault & Link Graph), **`Alt+Shift+P`** (OMP Providers), **`Alt+Shift+R`** (Routing), **`Alt+Shift+X`** (Disassembler), **`Alt+Shift+M`** (MCPs), **`Alt+Shift+N`** (Notes), **`Alt+Shift+K`** (Keybinds & Settings), **`Alt+Shift+B`** (Sidebar), **`Alt+Shift+Q`** (Quick Run Agent), **`Alt+Shift+S`** (Quick Search Vault).

## Optional Headless CLI Runners

Prism also ships standalone Node runners for external scripts or Prism's Quick Run button (`$APPDATA/Tern/plugins/prism/core/skills/prism/scripts/` on Windows, `~/.config/tern/plugins/prism/core/skills/prism/scripts/` on Linux, `~/Library/Application Support/Tern/plugins/prism/core/skills/prism/scripts/` on macOS):
- Single worker: `node "<SCRIPTS>/run-worker.mjs" --category <id> --cwd "$PWD" --prompt "..."`
- Parallel swarm: `node "<SCRIPTS>/run-swarm.mjs" --manifest <tasks.json> --max-concurrency 4`
