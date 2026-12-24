# Changelog

All notable changes to **Prism** are documented here.

## 0.2.1

Prism is still in early development, so version numbers now start with 0. This release is newer than 1.2.0. To update, run `tern plugin install https://github.com/IceCubesYo/prism --force`.

### Changed
- **You choose every model**: Prism no longer ships with AI models picked for each route or provider. Routes start as "No model chosen" until you pick one in **Prism → Routing**, the route editor opens with nothing preselected, and providers are listed alphabetically. Routes you already saved are kept, except the broken short names below.

### Fixed
- **"Model not found" on default routes**: Older versions saved short names such as `sonnet`, `opus` and `flash` that OMP does not recognise. Prism now clears those routes so you can pick a model in **Prism → Routing**, and writes OMP's own provider names when it syncs.

## 1.2.0

### Added
- **Automatic project memory**: New OMP chats, `/clear`, and compacted sessions now start with the project's Vault notes and your enabled global notes already loaded. Compaction summaries are saved to `03-Sessions/` automatically, and the orchestrator is reminded once to save unsaved work before it finishes.
- **Live orchestrator routing**: The main OMP model receives your current Routing table and delegates matching work, while subagents only run their assigned slice.

### Fixed
- **Brainstorming, Automation, and Translation routes** now run on their own configured models through the `brainstormer`, `automator`, and `translator` agents.
- **Prism in several windows and tabs**: The widget and shortcuts open Prism in the tab you are in instead of jumping to a Prism pane elsewhere, each Prism pane follows the project of its own tab, and menu actions only run in the window they came from.
- **Project names containing dots** now resolve to the same project in the Swarm and the Vault.

## 1.1.0

### Added
- **Native OMP Subagent Routing (`~/.omp/agent/agents/*.md` + `task.agentModelOverrides`)**: Prism now syncs your Routing table directly into OMP's native subagent system (`scout`, `reviewer`, `security-reviewer`, `task`, `sonic`, plus specialist agents `debugger`, `architect`, `frontend`, `reverser`, `tester`, `researcher`, `designer`, `perf`, `devops`, `data`, `writer`, `artist`, `modeler-3d`, and any custom categories). Every edit in **Prism → Routing** or **MCPs** syncs automatically with `task.showResolvedModelBadge` and `task.eager: preferred`, so OMP's own `task` tool runs your Prism-routed models and MCPs automatically.
- **Lean Direct Vault MCP (`--vault-only`)**: Replaced the 44-tool `prism` OMP MCP entry (which OMP collapsed behind a namespace CLI due to `mcp.namespaceThreshold: 12`) with the lean 9-tool Vault-only `prism` server (`mcp__prism_vault_brief`, `list`, `search`, `read`, `write`, `patch`, `append`, `rename`, `delete`) so OMP sees every Vault command and description directly at top level.
- **Live Native OMP Subagent Streaming in 3D Swarm Studio & Usage**: Prism now watches OMP's native `task` subagent session logs (`~/.omp/agent/sessions/...`) in real time (cached by mtime/size), automatically streaming live & finished OMP subagents and multi-agent swarms into **3D Swarm Studio**, **Workspace**, **Table**, **Inspector**, **Sidebar**, **Widget**, and **Usage**.

## 1.0.7

### Improved
- **Clean per-project Vaults (backend-owned templates)**: Moved all Vault templates (`blank`, `note`, `session`, `worker-report`, `decision`, `contact`, `overview`, `active`) into the Prism backend (`vault_write` now accepts `template` + `title`). New project vaults start cleanly at `0 docs` with zero boilerplate `99-Templates/` or `_Index.md` clutter, and untouched legacy starter templates are automatically pruned while leaving every edited project document untouched.
- **Hard OMP delegation rules & exact Bash 5.3 / `mcp-prism` CLI instructions**: Updated Prism's global `AGENTS.md` and `SKILL.md` with explicit delegation triggers (>2 file reads, multi-file edits, multi-subsystem tasks, and specialist routes), POSIX Bash 5.3 script path resolution (`$APPDATA/Tern/...` instead of PowerShell `$env:APPDATA`), and copy-pasteable `mcp-prism` CLI JSON examples for Vault and detached runs.
- **Worker recursion guard & piped stdin prompts**: `run-worker.mjs` now tags delegated OMP runs with `[PRISM WORKER MODE]` + `PRISM_WORKER=1` so workers execute directly without recursively spawning nested workers, and pipes prompts over stdin so leading dashes and long briefs never break CLI flag parsing.

## 1.0.6

### Improved
- **Interactive Picture in picture (matching OMP)**: Interacting with any button, tab, control, card, or 3D canvas inside a floating Prism PiP card now immediately pops it from tilted `glance` mode into flat interactive `focus` mode (`720×420`) and executes your click, while keeping drag-and-fling working from the header strip and non-interactive surfaces.
- **Responsive PiP layout**: Added container-query responsive sizing (`.hub-shell`) so the left rail, single-row stat strip, 3D Swarm Studio, and Vault split stay crisp and fully usable inside both `glance` (`480×280`) and `focus` (`720×420`) PiP cards.

### Removed
- Removed the **Toggle sidebar** entry from the Prism right-click context menu.

## 1.0.5

### Fixed
- **Fixed right-click pane actions in multi-process Tern (daemon + window)**: Removed the cross-process `tern.now()` staleness check that dropped host-to-window commands (`Split`, `Picture in picture`, `Zoom`, `Move`, `Park`, `Toggle sidebar`, `Close`, and `Focus in Tern`) whenever the daemon and window clocks differed, upgraded request delivery to a lossless sequence queue with direct `cx.hosts:send` fallback draining, and wrapped `pollWindow` safely so the window dispatcher can never stall or trip budget pauses.
- **Direct pane-targeted layout actions**: Wired `Split right`, `Split down`, `Park`, `Close`, `Picture in picture`, `Dock`, and `Corner` directly through Tern's `cx.layout` APIs targeting the exact Prism pane ID, and automatically unpark a parked Prism pane when re-opening Prism.
- **Fixed `Move` submenu & menu clicks**: Clicking `Move` after hovering keeps its submenu open instead of closing it, clicking submenu items (`To tab`, `To session`, `To window`) no longer gets swallowed by parent light-dismiss, child icons/labels use `pointer-events: none` so clicks hit buttons cleanly, and `Refresh` / `Toggle sidebar` provide clear toast feedback.

## 1.0.4

### Improved
- **Cleaner Notes header**: Removed the redundant enable/disable toggle next to `Read` / `Edit .md` so each note has a single toggle switch in the left list.
- **Instant toggles across Prism**: Switching any toggle in **Notes**, **MCPs**, **Disassembler**, or **Settings** (including right-click Enable/Disable actions) now updates optimistically in 0 ms with a snappier switch transition and immediate sidebar badge count updates, while syncing to OMP in the background.

## 1.0.3

### Improved
- **Readable Tern agent titles in 3D Swarm Studio, TERN PANES bar & Sidebar**: Replaced bare `omp #<id>` labels with the tab's custom name, cleaned pane/tab title, or workspace folder name (with automatic duplicate disambiguation), plus live model and status subtitles (`Opus 5.6 · idle`, `working`, `waiting`).
- **Click-to-focus 3D Swarm Studio (GPU-retained `ui.canvas`)**: Rebuilt the 3D Swarm Network on Tern's GPU-retained `ui.canvas` with pixel-exact native hit regions across every pane split size. Clicking any 3D node or **TERN PANES** chip smoothly glides and zooms the 3D camera onto that node with a live selection reticle, opens a dedicated **Live Tern Agent Inspector** (model, status, workspace path + Copy, last assistant message preview, and **Focus in Tern**), and supports double-clicking any Tern agent node to jump straight to that pane.
- **3D node right-click actions**: Right-clicking a Tern agent node, worker run node, or **TERN PANES** chip now surfaces direct **Focus in Swarm view** / **Jump to Tern pane** actions at the top of the context menu.
- **Clean camera reset & empty-space unfocus**: Clicking **Reset** or clicking empty 3D canvas space smoothly restores full scene brightness, clears focus, and resumes orbit.

## 1.0.2

### Added
- Native Tern-styled **right-click context menu** anywhere inside Prism with full pane controls matching Tern's own pane menu: inline **Split** (right / down), **Picture in picture** (plus **Return to split**, **Dock**, **Corner**, and **Expand** when floating), **Zoom / Restore**, **Move ›** (**To tab**, **To session**, **To window**), **Park**, **Copy pane ID**, **Restart engine**, and **Close**, complete with live user keybind hints.
- Context-aware top actions depending on what you right-click: **Vault documents** (Open, Edit Markdown, Copy path, Delete), **Swarm runs** (Inspect, Stop/Re-run, Copy run ID), **3D Swarm canvas** (Reset camera, Top-down view, Pause/Resume Auto-Orbit), **Vault Link Graph** (Fit to view, Toggle drift, Toggle unresolved links), **Routing rows** (Edit route), **MCP servers** (Test, Enable/Disable), and **Persistent Notes** (Edit, Enable/Disable, Delete).

### Fixed
- Prevented segmented controls, buttons, and pills (such as `Read` / `Edit .md`) from wrapping awkwardly inside narrow split panes.

## 1.0.1

### Improved
- Redesigned the opt-in **Prism** bottom-bar widget card with a native **Project / Global** segmented tab bar, clean single-line rows (no awkward button wrapping), proper singular/plural counts, live active agent status, ring/bar widget style support, and direct quick actions (**Run agent**, **Search Vault**, **Sidebar**, **Disassembler**, **MCPs**, **Notes**, **Settings**, **Share**).
- Consolidated the duplicate host `Prism Swarm` widget into the single unified **Prism** widget in Tern's **Edit widgets…** picker.

### Removed
- Removed the auto-mounted bottom-left status-bar button so Prism never forces UI onto Tern's bar; users can opt in via Tern's native **Edit widgets…** menu.

## 1.0.0

- Initial public release of Prism for Tern + OMP (3D Swarm Studio, Per-Project Vault & 60 FPS Link Graph, OMP-linked Providers & Category Routing, Tern Disassembler Hub, MCP Server Manager, Persistent Markdown Notes, Live Quotas & Usage, Tern Keybinds, and JSON Config Sharing).
