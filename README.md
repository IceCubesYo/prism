<div align="center">

<img src="icons/prism.svg" width="56" height="56" alt="Prism" />

# Prism

**Multi-AI orchestrator, 3D Swarm Studio, Vault Link Graph, and Disassembler hub built natively for [Tern](https://stencil.so/tern).**

`v0.2.1` · `Built for Tern & OMP`

<br/>

<img src="docs/screenshots/hero-tern.png" alt="Prism running natively beside OMP inside Tern" width="100%" />

</div>

---

## Overview

**Prism** runs right inside Tern as a native pane, sidebar, and status-bar widget with customizable keyboard shortcuts and built-in Markdown viewing and editing. Everything runs locally with no browser tabs, open ports, or extra setup.

Every feature is cleanly split between **per-project isolation** and **global workspace settings**:

| Scope | Tabs | Storage |
| --- | --- | --- |
| **This Project** *(isolated per workspace)* | **Swarm** (3D Agent Network, Workspace, Table, Inspector) · **Vault** (Markdown Explorer + 60 FPS Physics Link Graph) | `~/.ai-orchestrator/vaults/<project>/` |
| **Global** *(shared across every project)* | **Providers (OMP)** · **Routing** · **Disassembler** · **MCPs** · **Notes** · **Usage & Quotas** · **Settings & Keybinds** · **Share** | `~/.ai-orchestrator/config.json` & `~/.omp/agent/` |

---

## Highlights

- **Native OMP Subagent Routing** — Every route in **Prism → Routing** syncs directly into OMP's native subagents (`scout`, `reviewer`, `security-reviewer`, `task`, `sonic`, `debugger`, `architect`, `frontend`, `reverser`, `tester`, `researcher`, `designer`, `perf`, `devops`, `data`, `writer`, `artist`, `modeler-3d`, `brainstormer`, `automator`, `translator`) with model overrides, fallback chains, thinking levels, and per-agent MCPs.
- **Automatic Orchestration & Memory** — The model you select in OMP receives your live routing table and the project's Vault memory in every new chat and after compaction. Compaction summaries are saved to the Vault automatically.
- **Live 3D Swarm Studio & Usage** — Streams both native OMP `task` subagents and headless worker runs live into the orbitable 3D network, Workspace, Table, Inspector, and Usage stats.
- **Lean Direct Per-Project Vault & Link Graph** — Registers a lean 9-tool Vault MCP directly in OMP (under OMP's namespace cap) with backend-owned templates so project vaults hold only real project notes, decisions, sessions, and worker reports.
- **Tern Disassembler Hub** — Built-in file and folder browser (`.exe`, `.dll`, `.i64`, `.idb`, `.bndb`, `.so`, `.elf`, `.wasm`), recent files, folder scanner, and synced engine controls for **IDA Pro**, **Ghidra**, **Binary Ninja**, and **Static** mode.
- **Persistent Markdown Notes** — Full-height split `.md` workspace (read preview + monospace editor, up to 64 KB per note) automatically included in every session for your coding style, conventions, and rules.
- **Live Account Quotas & Usage** — Tracks run history and syncs live quota bars, reset timers, plan tiers, and saved resets straight from OMP.
- **Deep Tern Integration** — 14 customizable shortcuts synced with **Settings › Keyboard**, a toggleable sidebar panel, and an optional bottom-bar widget you can place via Tern's **Edit widgets…**.

---

## Screenshots

<table>
  <tr>
    <td width="50%">
      <strong>3D Swarm Studio</strong><br/>
      <img src="docs/screenshots/swarm-3d.png" alt="3D Swarm Studio" />
    </td>
    <td width="50%">
      <strong>60 FPS Vault Link Graph</strong><br/>
      <img src="docs/screenshots/vault-graph.png" alt="Vault Link Graph" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>Category Routing (OMP Models)</strong><br/>
      <img src="docs/screenshots/routing.png" alt="Category Routing" />
    </td>
    <td width="50%">
      <strong>Tern Disassembler + Native Browser</strong><br/>
      <img src="docs/screenshots/disassembler.png" alt="Tern Disassembler" />
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>Persistent Markdown Notes</strong><br/>
      <img src="docs/screenshots/notes.png" alt="Persistent Notes" />
    </td>
    <td width="50%">
      <strong>Native Tern Keybinds & Settings</strong><br/>
      <img src="docs/screenshots/settings.png" alt="Settings and Keybinds" />
    </td>
  </tr>
</table>

---

## Install

### Requirements
- **[Tern](https://stencil.so/tern)** (with built-in **OMP**)
- **Node.js 20+**

### Install Inside Tern (Recommended)

1. Open **Tern** → **Settings › Plugins**
2. Under **Install...**, paste:
   ```text
   github.com/IceCubesYo/prism
   ```
3. Click **`+ Install`**

That's it — the first time Prism loads, it automatically sets up its MCP server, skill, and rules for **OMP** (`~/.omp/agent/`).

*(Optional CLI equivalent: `tern plugin install https://github.com/IceCubesYo/prism`)*

### Optional: Add the Prism Widget to Tern's Bottom Bar

Prism does not force a button onto your status bar automatically. To add the **Prism** widget with live agent counts and quick-jump buttons:

1. Open Tern's command palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run **Edit widgets…** (or right-click the bottom bar → **Edit widgets…**).
2. Drag **Prism** onto your widget bar.

---

## Keybinds

All keybinds sync live with **Tern Settings › Keyboard** and **Prism → Settings**.

| Action | Windows / Linux | macOS |
| --- | --- | --- |
| **Open Prism** | `Alt+Shift+G` | `Opt+Shift+G` |
| **Swarm & Agents (3D Studio)** | `Alt+Shift+A` | `Opt+Shift+A` |
| **Vault & Link Graph** | `Alt+Shift+D` | `Opt+Shift+D` |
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

Inside a focused Prism pane: press `1`–`9` / `0` to jump between tabs, `r` to refresh, and `Esc` to close modals.

---

## Sharing Configs

Open **Prism → Share** to export or import your routing rules and MCP templates as JSON. Account credentials, tokens, and local secrets are never included in exports.

---

<div align="center">

**Prism v0.2.1** · [Changelog](CHANGELOG.md) · [MIT License](LICENSE)

</div>
