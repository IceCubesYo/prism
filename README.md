<div align="center">

<img src="icons/prism.svg" width="56" height="56" alt="Prism" />

# Prism

**Agent routing, a live view of running agents, a Markdown vault per project, and a disassembler page for [Tern](https://stencil.so/tern).**

`v0.3.0` · `Built for Tern & OMP`

<br/>

<img src="docs/screenshots/hero-tern.png" alt="Prism running natively beside OMP inside Tern" width="100%" />

</div>

---

## Overview

**Prism** is a Tern plugin for people who work with [OMP](https://omp.sh) agents. You choose which model does which kind of work, watch and steer the agents while they run, and keep project knowledge in Markdown files that new chats start with. It runs in a Tern pane, with an optional sidebar and bottom-bar widget. It needs no browser and opens no ports.

Prism separates what belongs to one project from what is shared:

| Scope | Tabs | Storage |
| --- | --- | --- |
| **This Project** | **Swarm** (3D, cards, table, run details) · **Vault** (documents and link graph) | `~/.ai-orchestrator/vaults/<project>/`, `~/.ai-orchestrator/runs/` |
| **Global** *(shared across every project)* | **Providers** · **Routing** · **Disassembler** · **MCPs** · **Notes** · **Usage** · **Settings** · **Share** | `~/.ai-orchestrator/config.json` |

Each Prism pane belongs to one project, the one of its tab. Agents in other Tern panes, runs, documents, recently opened binaries and the list of recent runs are shown only in the project they belong to, also in the sidebar and the widget. The totals in **Usage** cover all projects. So does the list of open disassembler databases, because OMP shares them.

---

## Highlights

- **Routing for OMP subagents**: A route is a kind of task, such as coding or review, with a primary model, a fallback, an effort and MCP servers. Prism's OMP extension applies it each time a subagent starts. It does not write to OMP's `config.yml`, and your own OMP model settings, agent files and a model named in a `task` call win over routes.
- **Rate limits and route statistics**: Each model on a route shows its runs, success rate and typical duration over the last 30 days. Subagents start with the fallback while the primary model is rate-limited; **Use anyway** clears the limit. When your fallback does better, Prism suggests swapping the two with **Swap** or **Keep**, and never swaps them by itself.
- **Run details**: The Swarm tab lists OMP subagents and the background agents Prism starts. Each run has a **Timeline**, **Transcript**, **Changes** (as a diff), **Output** and **Prompt**, and says why it failed. **Retry** runs the same prompt again as a background agent, **Edit and retry** lets you change it first.
- **Message and stop**: Write to a running agent, press **Stop**, or end a whole group with **Stop swarm**. This works for OMP's own subagents too.
- **Isolated copies**: A background agent can work in a separate copy of your git repository, and you decide what to apply. See [Isolated copies](#isolated-copies).
- **Project memory**: New OMP chats and compacted sessions start with your notes, the routes and the project's Vault. Compaction summaries are saved to the Vault.
- **Vault**: Plain Markdown with full-text search, backlinks and a link graph (in a larger vault, of the 120 most linked documents). If a document changed on disk while you edited it, you choose between **Save mine anyway**, **Load the new version** and **Save as a copy**. Agents use the same files through nine tools (`mcp__prism_vault_*`) that brief, list, search, read, write, patch, append, rename and delete.
- **Notes**: Rules and preferences, up to 62 KB each, for every agent, for code work, or for one route. The main conversation gets every enabled note. OMP chats and subagents get up to 8,000 characters per note and 12,000 in total, with a pointer to the file that holds the rest.
- **Disassembler**: Find and open binaries and databases (such as `.exe`, `.dll`, `.so`, `.wasm`, `.i64`, `.bndb`), choose between **IDA Pro**, **Ghidra**, **Binary Ninja** and **Static**, and start an analysis with **+ Reverse with OMP**.
- **Usage and quotas**: Runs, tokens and estimated cost, plus quota bars and reset times read from OMP.
- **Tern integration**: 14 shortcuts you can change, a sidebar panel, and a bottom-bar widget.

---

## Screenshots

<table>
  <tr>
    <td width="50%">
      <strong>Swarm in 3D</strong><br/>
      <img src="docs/screenshots/swarm-3d.png" alt="3D Swarm Studio" />
    </td>
    <td width="50%">
      <strong>Vault Link Graph</strong><br/>
      <img src="docs/screenshots/vault-graph.png" alt="Vault Link Graph" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>Category Routing</strong><br/>
      <img src="docs/screenshots/routing.png" alt="Category Routing" />
    </td>
    <td width="50%">
      <strong>Tern Disassembler</strong><br/>
      <img src="docs/screenshots/disassembler.png" alt="Tern Disassembler" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>Persistent Markdown Notes</strong><br/>
      <img src="docs/screenshots/notes.png" alt="Persistent Notes" />
    </td>
    <td width="50%">
      <strong>Keybinds & Settings</strong><br/>
      <img src="docs/screenshots/settings.png" alt="Settings and Keybinds" />
    </td>
  </tr>
</table>

The screenshots show an earlier version, so some labels and layouts differ.

---

## Install

### Requirements
- **[Tern](https://stencil.so/tern)** (with built-in **OMP**)
- **Node.js 20 or newer** on your `PATH`, or set `AI_ORCHESTRATOR_NODE` to its full path. Live quotas need 22.13 or newer.
- **git**, only for isolated copies

### Install Inside Tern (Recommended)

1. Open **Tern** → **Settings › Plugins**
2. Under **Install...**, paste:
   ```text
   github.com/IceCubesYo/prism
   ```
3. Click **`+ Install`**

When Prism loads, it adds its MCP server, skill, rules and extension to OMP. [Data and undo](#data-and-undo) lists every file. The Swarm tab then guides you through three steps: connect a model provider, choose models (**Use one model for all** or **Set routes one by one**), and run a first agent that only reads the project. **Hide setup** closes the guide, and Settings brings it back.

Prism does not pick models for you. Agents on a route without a model use OMP's default model.

*(CLI equivalent: `tern plugin install https://github.com/IceCubesYo/prism`)*

### Update

```bash
tern plugin install https://github.com/IceCubesYo/prism --force
```

Start new OMP sessions afterwards, because open ones keep using the old version.

On Windows, updating from 0.2.1 or older fails while Prism is running. Switch Prism off in **Settings › Plugins**, run the command, then switch Prism on again.

### Optional: Add the Prism Widget to Tern's Bottom Bar

The **Prism** widget shows how many agents are running and opens each tab. To add it:

1. Open Tern's command palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run **Edit widgets…** (or right-click the bottom bar → **Edit widgets…**).
2. Drag **Prism** onto your widget bar.

---

## Keybinds

Change them in **Tern Settings › Keyboard** or **Prism → Settings**.

| Action | Windows / Linux | macOS |
| --- | --- | --- |
| **Open Prism** | `Alt+Shift+G` | `Opt+Shift+G` |
| **Swarm & Agents** | `Alt+Shift+A` | `Opt+Shift+A` |
| **Vault** | `Alt+Shift+D` | `Opt+Shift+D` |
| **Providers (OMP)** | `Alt+Shift+P` | `Opt+Shift+P` |
| **Category Routing** | `Alt+Shift+R` | `Opt+Shift+R` |
| **Tern Disassembler** | `Alt+Shift+X` | `Opt+Shift+X` |
| **MCP Servers** | `Alt+Shift+M` | `Opt+Shift+M` |
| **Persistent Notes** | `Alt+Shift+N` | `Opt+Shift+N` |
| **Keybinds & Settings** | `Alt+Shift+K` | `Opt+Shift+K` |
| **Toggle Prism Sidebar** | `Alt+Shift+B` | `Opt+Shift+B` |
| **Open Full Pane (Over)** | `Alt+Shift+O` | `Opt+Shift+O` |
| **Open in New Tab** | `Alt+Shift+T` | `Opt+Shift+T` |
| **Quick Run Agent…** | `Alt+Shift+Q` | `Opt+Shift+Q` |
| **Quick Search Vault…** | `Alt+Shift+S` | `Opt+Shift+S` |

Inside a focused Prism pane: press `1`–`9` / `0` to jump between tabs, `r` to refresh, and `Esc` to close dialogs. **Quick Search Vault…** opens a document by title, path or tag; **Search note text…** at the top of its list searches the full text.

---

## Isolated copies

Turn on **Work in an isolated copy** in the **+ Run agent** dialog. The project must be a git repository.

- **Copied**: committed files, your uncommitted changes, and new files that git does not ignore.
- **Not copied**: files ignored by git, such as `node_modules` or an ignored `.env`, and the contents of submodules.

When the agent is done, **Review changes** shows the diff. **Apply to project** changes all files or none, and stages nothing. If they conflict with newer changes in your project, nothing is applied and Prism names the files. **Discard** deletes the copy's changes. Branches and stashes are shared with your repository, so the ones an agent creates stay there.

OMP's own subagents always work directly in your project.

---

## Fallbacks

OMP's own subagents always use the fallback of their route. Background agents use it only when **Use the fallback model in background agents** is on in Settings. It is off by default.

---

## MCP servers

Add a server from the **Catalog** or with **+ Custom MCP**. Adding, changing or switching on a server in **Prism → MCPs** writes it to OMP's `mcp.json` right away, and switching it off switches it off in OMP too. Deleting it also removes it from OMP, unless it was there before Prism. New OMP sessions use the change; in a running one, enter `/mcp reload`.

**Find installed** takes over servers from OMP's `mcp.json` and changes nothing there. Servers from a shared config reach OMP only when you switch them on. **Update OMP** writes the enabled servers again and leaves entries you made in OMP yourself as they are.

For a server you set up in OMP yourself, `mcp.json` decides: Prism shows what is in it and changes only what you change. If OMP already has a server with the name you want to add, use **Find installed** instead. **Not in OMP** means that such an entry is gone from the file, and **Replaced by OMP** that OMP uses its own browser instead of the server.

If a server needs a key, the list shows **Key missing** and **Add key**. For servers started by a command, **Edit** also has the fields under **Keys**, where **Add variable** adds another name. **Save** next to a key saves only that key, and **Save server** saves everything you typed. A saved key is never shown again. Save a new custom server first, then add its keys.

Assigning a server to routes hides it from the subagents of other routes, unless you turn that off in Settings.

---

## Sharing Configs

**Prism → Share → Export…** gives you your routes with their models and instructions, MCP servers and settings as text. Notes, accounts and saved keys are not part of it, and text that looks like a secret, an email address or a file path is replaced. Read it once before you share it.

**Import…** shows what would change before you confirm. New MCP servers and notes arrive switched off, and the author's instructions are taken over only if you turn that on. Your accounts and keys stay as they are.

---

## Data and undo

Prism keeps its own data in `~/.ai-orchestrator/`:

| Path | Content |
| --- | --- |
| `config.json`, `config.json.bak` | Routes, notes, MCP servers and settings, and the last good copy |
| `secrets.json` | Saved keys of MCP servers |
| `vaults/<project>/` | One folder of Markdown files per project |
| `runs/`, `worktrees/` | Background runs and isolated copies |
| `usage.jsonl`, `route-health.json` | Usage log and current rate limits |
| `backups/` | Copies of files Prism changed |

If `config.json` cannot be read, Prism leaves it alone, works with the last good copy and offers **Restore last good copy**.

In `~/.omp/agent/` Prism writes:

| Path | Content |
| --- | --- |
| `agents/*.md` | One agent file per specialist route, listed in `agents/.prism-managed.json`. Files you wrote or edited are left alone. |
| `AGENTS.md` | The block between `<!-- prism:start -->` and `<!-- prism:end -->` |
| `mcp.json` | The `prism` entry, and the servers you add or change in **Prism → MCPs** with their saved keys |
| `extensions/prism.js` | Loads Prism's OMP extension |
| `skills/prism/SKILL.md` | Prism's skill |

Prism does not add anything to `config.yml`. Older versions did, and the first start after the update removes those model and MCP entries. The first time Prism changes an existing `AGENTS.md`, `mcp.json` or `config.yml`, it keeps a copy as `backups/<file>.before-prism.<time>`.

To undo everything by hand:

1. Apply or discard open isolated copies, then remove the plugin with `tern plugin remove prism`. While it is installed, it writes its files again.
2. In `~/.omp/agent/`, delete `extensions/prism.js`, `skills/prism/`, the agent files listed in `agents/.prism-managed.json`, and that list.
3. Delete the Prism block from `AGENTS.md`, and `prism` plus any servers you no longer want from `mcp.json`.
4. If an older version set `task.eager: preferred` in `config.yml`, remove it if you do not want it. Prism leaves that value alone.
5. Delete `~/.ai-orchestrator/` only if you no longer need your vaults, notes and runs.

---

## Development

The backend source is in `core/mcp-app`:

```bash
cd core/mcp-app
npm ci
npm run build      # writes dist/
npm test
npm run test:live  # needs omp
```

Run the UI scenarios from the repository root with `node tests/ui/run.mjs` (needs `tern`). They use a headless Tern with test data. `node tests/ui/live/run.mjs` also starts real agents from the UI against a local test model, in a temporary home folder (needs `tern` and `omp`). `node tests/update.mjs` updates and removes an installed Prism while it runs, in a separate Tern (needs `tern`).

Commit `dist/` together with source changes, because Tern installs the plugin without a build step. CI checks that both match, runs `npm test` on Linux, Windows and macOS, and type-checks the Luau files.

---

<div align="center">

**Prism v0.3.0** · [Changelog](CHANGELOG.md) · [MIT License](LICENSE)

</div>
