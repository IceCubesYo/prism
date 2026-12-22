# Changelog

All notable changes to **Prism** are documented here.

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
