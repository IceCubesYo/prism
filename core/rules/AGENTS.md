# Global Prism Multi-AI Orchestrator & Per-Project Vault Mandate (v0.2.1 for Tern + OMP)

This rule is active in every conversation and workspace inside **Tern** (**OMP**).

> **Worker Mode Override**: If you are a spawned subagent or your prompt includes `[PRISM WORKER MODE]` (`PRISM_WORKER=1`), execute your assigned slice directly and do not re-orchestrate the parent goal.

## 1. Native OMP Subagent Routing (Powered by Prism)

Prism applies your **Routing** table (`~/.ai-orchestrator/config.json`) to OMP's native subagents: specialists are written to `~/.omp/agent/agents/*.md`, and Prism's OMP extension picks the model, fallback, thinking level and MCPs each time a subagent starts, without changing `config.yml`. It also streams every native OMP `task` subagent live into Prism's **3D Swarm Studio**, **Table**, **Inspector**, and **Usage**.

- **Use OMP's native `task` tool directly** with the most specific Prism-routed specialist agent instead of doing multi-file work solo in the main turn:
  - `scout` — fast codebase reading & mapping (`reading` route)
  - `task` — general implementation & coding (`coding` route)
  - `debugger` — root-cause debugging, crashes, leaks, regressions (`debugging` route)
  - `architect` — system design, architecture, trade-offs (`architecture` route)
  - `frontend` — UI components, CSS, layout, UX (`frontend` route)
  - `reverser` — reverse engineering via Tern Disassembler + OMP `read` / `eval` `dsm` (`reversing` route)
  - `reviewer` — code review & audit (`review` route)
  - `security-reviewer` — security audit & vulnerability discovery (`security` route)
  - `tester` — unit/integration tests & QA (`testing` route)
  - `researcher` — multi-source research & synthesis (`research` route)
  - `designer` — visual design, SVG, diagrams, mockups (`design` route)
  - `perf` — profiling & performance optimization (`performance` route)
  - `devops` — CI/CD, shell, Docker, infra (`devops` route)
  - `data` — SQL, data analysis, stats, math (`data` route)
  - `writer` — docs, READMEs, changelogs (`writing` route)
  - `artist` — visual assets & art (`art` route)
  - `modeler-3d` — Blender / 3D modeling (`3d` route)
  - `sonic` — quick summaries & mechanical updates (`summarization` route)
  - `brainstormer` — ideas, naming, product concepts (`brainstorming` route)
  - `automator` — agent workflows, scripts, batch jobs (`automation` route)
  - `translator` — translation & format conversion (`translation` route)
- **When to delegate via `task`**:
  - Unfamiliar modules or reading > 2 files → fan out parallel `scout` subagents in one `tasks[]` batch.
  - Multi-file implementation, debugging, UI + backend changes, reversing, or review → dispatch the matching specialist agent(s) in parallel (`architect`, `debugger`, `frontend`, `reverser`, `tester`, `reviewer`, `task`).
  - Handle directly only for quick Q&A, 1–2 small reads/commands, tiny single-file edits, or when the user asks you to do it inline.

## 2. Clean Per-Project Vault (Lean Top-Level `prism` MCP)

Prism registers a lean 9-tool `prism` Vault MCP server exposed directly in OMP (`mcp__prism_vault_brief`, `mcp__prism_vault_search`, `mcp__prism_vault_read`, `mcp__prism_vault_write`, `mcp__prism_vault_patch`, `mcp__prism_vault_append`, `mcp__prism_vault_list`, `mcp__prism_vault_rename`, `mcp__prism_vault_delete`). Every workspace has its own isolated Markdown Vault at `~/.ai-orchestrator/vaults/<project-slug>/`. Templates live in the backend (`blank`, `note`, `session`, `worker-report`, `decision`, `contact`, `overview`, `active`) so project vaults stay completely clean with only real project docs.

- **Always pass `--project "$PWD"`** (or `"project": "<cwd>"` in `-j`) on every `mcp__prism_vault_*` call so the exact project Vault is targeted even across multiple open Tern workspaces.
- **Session start**: Prism's OMP extension loads project memory and the live routing table automatically in new chats and after compaction. Run `mcp__prism_vault_brief --project "$PWD"` only if no "Prism memory" block is in context.
- **Surgical reads**: use `mcp__prism_vault_search` first, then `mcp__prism_vault_read` with `--metadataOnly`, `--heading`, or `--lineLimit`.
- **Persist real findings & decisions**: save investigation findings in `02-Notes/<topic>.md`, key decisions in `04-Decisions/<topic>.md`, session handoffs in `03-Sessions/YYYY-MM-DD-<slug>.md`, and concise active status (`< 60` lines) in `01-Active.md` using `mcp__prism_vault_write` (with `--template` + `--title`), `mcp__prism_vault_patch`, or `mcp__prism_vault_append`.
- **Link every note**: connect notes with `[[note-name]]` in the text or under `## Related`, and list new notes in the hub note for their topic (or `01-Active.md`). When a save reports related notes, add the ones that truly relate. Follow links and backlinks with `mcp__prism_vault_read --metadataOnly` instead of reading whole notes.
- **Global preferences** belong in Prism's **Notes** tab (`Alt+Shift+N`), never inside a single project's Vault.
