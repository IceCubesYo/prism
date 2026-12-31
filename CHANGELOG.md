# Changelog

All notable changes to **Prism** are documented here.

## 0.3.0

You can now follow, message, stop and retry every agent, and review its work before it reaches your project. Each project has its own panes, and Prism no longer loses notes or settings.

To update, run `tern plugin install https://github.com/IceCubesYo/prism --force`. Start new OMP sessions afterwards, because open ones keep using the old version.

**On Windows, updating from 0.2.1 or older fails while Prism is running.** Switch Prism off in **Tern → Settings › Plugins**, run the command, then switch Prism on again. Do not use `tern plugin remove` for this: it deletes Prism's files and then stops with an error.

### Added
- **Run details**: Every agent in the Swarm tab now has its transcript, its changes as a diff, its full prompt, and a plain reason when it failed. **Retry** runs it again, and **Edit and retry** lets you change the prompt, route or effort first.
- **Message and stop agents**: Write to a running agent or stop it, including OMP's own subagents. **Stop swarm** ends a whole group.
- **Isolated copies**: Turn on **Work in an isolated copy** and a background agent edits a separate copy of your git repository. Review the diff, then choose **Apply to project** or **Discard**. Files ignored by git are not copied.
- **Rate limits**: Prism remembers when a model hits its usage limit and starts OMP's subagents on the route's fallback until the limit resets. **Use anyway** ends the wait. Background agents do the same when their fallback is turned on in Settings.
- **Route statistics and swap suggestions**: Routing shows runs, success rate and typical duration per model for the last 30 days. When your fallback does better than your primary model, Prism suggests a swap. **Swap** does it, **Keep** hides the suggestion for 14 days.
- **Guided setup**: The Swarm tab takes new users through connecting a provider, choosing models and running a first agent that only reads. One model can fill all empty routes at once.
- **Choices when a document changed on disk**: If a Vault document changed while you edited it, you can save yours anyway, load the new version, or save a copy. Nothing is overwritten without asking.
- **Restore settings**: If the settings file cannot be read, Prism leaves it alone, works with the last good copy and offers **Restore last good copy**.
- **Keys for MCP servers**: Enter the keys a server needs in the MCPs tab. Servers without theirs show **Key missing** and **Add key**. A saved key is never shown again.
- **Full-text search in Quick Search**: Choose **Search note text…** in **Quick Search Vault…** to search inside documents.
- **Review before importing**: Importing a shared config first shows every change. New MCP servers and notes arrive switched off, and the author's instructions are left out unless you turn them on.
- **Note map in project memory**: New chats and compacted sessions now see the titles of up to 80 notes, not just the paths of the newest 20.
- **Link suggestions**: Saving a note that links to nothing suggests related notes, and automatic session summaries link back to the project.

### Changed
- **Your OMP settings win**: Prism no longer writes models or MCP assignments into OMP's `config.yml`. The first start removes the ones older versions wrote and keeps a backup. Your own model settings and agent files always take precedence over routes, and Routing lists what was left alone.
- **Notes for code work reach more routes**: A note for **Code work** now reaches every route that writes or reviews code. The Notes tab lists the routes each note reaches.
- **Exports leave out notes and hide more secrets**: Notes are no longer part of an export. More kinds of secrets in commands, addresses and instructions are recognized and replaced with a placeholder. Read an export once before you share it.
- **No Playwright in the MCP catalog**: OMP uses its own browser and does not load that server. If you have it already, the list says **Replaced by OMP** and what to change.
- **Every Prism pane shows only its own project**: Agents running in other Tern panes appear only in the project whose folder they work in, in the Swarm tab, the 3D view, the sidebar and the widget. Recently opened binaries and **Recent runs** in Usage are separate for each project too. The list of recent binaries starts empty after this update, and background runs from before it are only part of the totals.
- **Fewer save reminders**: Prism makes the agent continue to save its findings at most once per session, and never in `omp -p`.
- **Faster and quieter**: With test data, the engine answered a pane's first request in less than 0.1 seconds instead of more than 4. An open, idle pane exchanged about 2 messages per minute instead of almost 5 per second.

### Fixed
- **Fallback and effort in OMP's subagents**: Both now apply on every route, including Coding, Reading and Review.
- **Notes in OMP's subagents**: Subagents now receive the notes for their kind of work. Before, only the main conversation did.
- **Cut documents**: Saving a long Vault document no longer drops its end, and unsaved text can no longer end up in another document.
- **Lost prompts and messages**: A prompt stays in the launch dialog when you close it or the agent cannot start, and a message stays in its box until the agent has it.
- **Lost settings**: A typo in `config.json` no longer resets your routes and notes.
- **Updating and removing on Windows**: From this version on, `tern plugin install … --force` and `tern plugin remove prism` work while Prism is running.
- **Agents without a project**: An agent started outside a project now works in your home folder. Before, it worked inside Prism's own plugin folder.
- **Files another program is saving**: When Prism updates a Vault document, OMP's `mcp.json` or your `AGENTS.md` while another program saves it, Prism now waits and keeps what was saved. Before, it could replace the file with only its own part.
- **MCP servers and OMP**: Adding, changing, switching or deleting a server in Prism now changes it in OMP right away. A server you had set up in OMP yourself is switched off there, but never deleted, and keeps every setting you did not change in Prism.
- **MCP servers disappearing**: Assigning a server to one route no longer hides the other servers from its agent.
- **Routes without a model**: Background agents now use OMP's default model there, like OMP's own subagents, instead of refusing to start.
- **Vault instructions for agents**: Agents are now told the correct options of the Vault tools, so reading only part of a document no longer fails.
- **Wrong project vault**: Subfolders of a repository use the repository's vault, and two repositories with the same folder name no longer share one.
- **Panes changing project**: Opening Prism no longer takes over a parked Prism pane of another project, and shortcuts used in a Prism pane stay in its project. A terminal at the root of a drive uses the general project.
- **Closing a pane during an action**: Other Prism panes now still update when the action finishes.
- **Wrong run status**: Failed subagents are no longer shown as done, and finished ones no longer as running.
- **Endless loading without Node.js**: If Node.js is missing or too old, Prism now says so and what to do.
- **Node.js 20**: Prism now starts on it. Live quotas need 22.13 or newer.
- **Importing a shared config**: Routes keep their models instead of being skipped.
- **New routes and servers**: Saving a new route or MCP server works again.
- **Shortcuts and menus**: The number keys keep working after a tab change, a removed shortcut can be reset, and the **Corner** buttons in the context menu move the pane.
- **Open file**: Opening a document in Tern no longer switches Prism to an empty project.
- **Recent vault docs**: The sidebar shows the documents changed last.
- **Very large vaults**: They open now. The list shows the 600 documents changed last, the search covers all of them, and the link graph shows the 120 most linked and says so.
- **Empty Link Graph**: The Vault now counts Markdown links such as `[notes](notes.md)` and note filenames mentioned in the text, not only `[[wikilinks]]`. Moving a note also updates Markdown links to it.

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
