---
name: prism
description: Prism — Native Tern Multi-AI Orchestrator via OMP's unified providers & models, Tern's native Disassembler (IDA Pro / Ghidra / Binary Ninja / Static), automatic MCP routing, 3D Swarm Studio, Tern Keybinds, and clean Per-Project Vault memory (v1.0.7).
---

# Prism for Tern (v1.0.7)

Use this skill whenever delegating work across OMP providers/models, running parallel swarms, reversing binaries with Tern Disassembler + OMP `dsm`, managing routing/MCPs/notes, or persisting project knowledge in the built-in Vault.

> **Worker Mode**: If your prompt/system context includes `[PRISM WORKER MODE]` or `PRISM_WORKER=1`, execute directly and do NOT dispatch nested Prism workers.

## Scope Model

- **Global (all projects)**: Providers (linked directly to OMP), Routing, Disassembler (Tern + OMP `dsm`), MCPs, Notes, Usage, Settings, Share (`~/.ai-orchestrator/config.json`).
- **Per-Project (strictly isolated to active workspace)**: Swarm runs & Clean Per-Project Vault (`~/.ai-orchestrator/vaults/<project-slug>/`).

## Reverse Engineering (Tern Disassembler + OMP `dsm`)

- External disassembler is **not needed** — Tern's built-in Disassembler shares its database store (`~/.omp/agent`) directly with OMP.
- For binary analysis, decompilation, xrefs, structs, and offsets, use OMP's built-in binary-analysis tools (`read` analysis selectors and `eval`'s `dsm` namespace, backed by IDA Pro / Ghidra / Binary Ninja / Static) and record verified findings in the project Vault.

## Opening Prism in Tern

- Press **`Alt+Shift+G`** (`Opt+Shift+G` on macOS) or Command Palette → **Prism › Open Prism** to open the 100% native Tern block (`prism.hub`) scoped to the focused pane's project.
- Direct shortcuts (all customizable in **Settings › Keyboard** or Prism → **Settings**): **`Alt+Shift+A`** (3D Swarm Studio), **`Alt+Shift+D`** (Vault & Link Graph), **`Alt+Shift+P`** (OMP Providers), **`Alt+Shift+R`** (Routing), **`Alt+Shift+X`** (Disassembler), **`Alt+Shift+M`** (MCPs), **`Alt+Shift+N`** (Notes), **`Alt+Shift+K`** (Keybinds & Settings), **`Alt+Shift+B`** (Sidebar panel), **`Alt+Shift+Q`** (Quick Run Agent), **`Alt+Shift+S`** (Quick Search Vault).

## Dispatching Workers & Swarms (OMP Bash 5.3)

Resolve Prism's scripts directory cleanly in Bash 5.3:
```bash
PRISM_SCRIPTS="${APPDATA:+$APPDATA/Tern/plugins/prism/core/skills/prism/scripts}"
[ -d "$PRISM_SCRIPTS" ] || PRISM_SCRIPTS="${XDG_CONFIG_HOME:-$HOME/.config}/tern/plugins/prism/core/skills/prism/scripts"
[ -d "$PRISM_SCRIPTS" ] || PRISM_SCRIPTS="$HOME/Library/Application Support/Tern/plugins/prism/core/skills/prism/scripts"
```

### Single Worker (synchronous, routed by category)
```bash
node "$PRISM_SCRIPTS/run-worker.mjs" \
  --category <auto|coding|debugging|architecture|frontend|testing|devops|review|security|data|performance|reversing|reading|research|summarization|art|design|writing|brainstorming|3d|automation|translation|general> \
  --cwd "$PWD" \
  --vault-note "02-Notes/<topic>.md" \
  --prompt "<concise brief referencing Vault pointers>"
```
Workers automatically execute through OMP (`omp -p --mode json --model <provider>/<model>`) with `[PRISM WORKER MODE]` and piped stdin, supporting every provider & model linked in OMP (`anthropic`, `google-ai-ultra`, `antigravity-cli`, `stencil`, `openai-codex`, `openrouter`, `google`, `xai`, `deepseek`, etc.).

### Parallel Swarm (2+ independent subtasks)
```bash
cat > /tmp/prism-swarm.json <<'EOF'
[
  { "id": "map-backend", "category": "reading", "cwd": "/path/to/repo", "vaultNote": "02-Notes/backend-map.md", "prompt": "Map ..." },
  { "id": "design-plan", "category": "architecture", "cwd": "/path/to/repo", "prompt": "Design ..." }
]
EOF
node "$PRISM_SCRIPTS/run-swarm.mjs" --manifest /tmp/prism-swarm.json --max-concurrency 4
```
Manifest JSON: array of `{ id, category, prompt, cwd, vaultNote, effort, mcps }`. Every task streams live into **3D Swarm Studio**.

### Detached Background Worker (via `mcp-prism` CLI)
```bash
mcp-prism ai hub_launch_run -j '{"category":"coding","cwd":"/path/to/repo","prompt":"...","vaultNote":"02-Notes/task.md"}'
mcp-prism ai hub_get_run_detail -j '{"runId":"<run-id>"}'
```

## Clean Per-Project Vault (`mcp-prism vault ...`)

Templates live in the backend (`blank`, `note`, `session`, `worker-report`, `decision`, `contact`, `overview`, `active`) so project vaults stay completely clean with zero boilerplate files. Folders auto-create when you write a note.

```bash
mcp-prism vault brief
mcp-prism vault list
mcp-prism vault search -j '{"query":"disasm folders"}'
mcp-prism vault read -j '{"path":"02-Notes/disasm.md","metadataOnly":true}'
mcp-prism vault write -j '{"path":"02-Notes/disasm.md","template":"note","title":"Disasm Findings","content":"## Summary\n..."}'
mcp-prism vault patch -j '{"path":"01-Active.md","oldText":"old","newText":"new"}'
mcp-prism vault append -j '{"path":"02-Notes/disasm.md","content":"\n- New finding"}'
mcp-prism vault graph
```
