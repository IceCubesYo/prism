local dom = require("dom")
local U = require("util")
local h = dom.h

local M = {}

local function formatChord(chord: string?, osName: string?): string
    if type(chord) ~= "string" or chord == "" then
        return ""
    end

    local isMac = osName == "macos"
    local parts: { string } = {}
    for seg in string.gmatch(chord, "[^%+]+") do
        local low = string.lower(U.trim(seg))
        if low == "cmd" or low == "super" or low == "meta" then
            table.insert(parts, if isMac then "⌘" else "Ctrl")
        elseif low == "ctrl" or low == "control" then
            table.insert(parts, if isMac then "⌃" else "Ctrl")
        elseif low == "alt" or low == "opt" or low == "option" then
            table.insert(parts, if isMac then "⌥" else "Alt")
        elseif low == "shift" then
            table.insert(parts, "⇧")
        elseif low == "up" or low == "arrowup" then
            table.insert(parts, "↑")
        elseif low == "down" or low == "arrowdown" then
            table.insert(parts, "↓")
        elseif low == "left" or low == "arrowleft" then
            table.insert(parts, "←")
        elseif low == "right" or low == "arrowright" then
            table.insert(parts, "→")
        elseif low == "enter" or low == "return" then
            table.insert(parts, "↵")
        elseif low == "escape" or low == "esc" then
            table.insert(parts, "Esc")
        elseif low == "backspace" then
            table.insert(parts, "⌫")
        elseif low == "tab" then
            table.insert(parts, "Tab")
        elseif low == "space" then
            table.insert(parts, "Space")
        elseif #low == 1 then
            table.insert(parts, string.upper(low))
        else
            table.insert(parts, string.upper(string.sub(low, 1, 1)) .. string.sub(low, 2))
        end
    end

    return table.concat(parts, " ")
end

local function lookupCmd(model: any, id: string): (boolean, string)
    local pm = model and model.paneMeta
    local cmds = if type(pm) == "table" and type(pm.cmds) == "table" then pm.cmds else nil
    local c = if cmds then cmds[id] else nil
    local osName = tostring((pm and pm.os) or (model and model.os) or "")
    if type(c) == "table" then
        local avail = c.available ~= false
        local key = formatChord(c.key, osName)
        return avail, key
    end

    local isMac = osName == "macos"
    local defaults: { [string]: string } = {
        pip = if isMac then "cmd+alt+shift+p" else "ctrl+alt+shift+p",
        zoom = if isMac then "cmd+shift+r" else "ctrl+shift+r",
        park_pane = if isMac then "cmd+shift+down" else "ctrl+shift+down",
        close_pane = if isMac then "cmd+shift+w" else "ctrl+shift+w",
    }
    return true, formatChord(defaults[id], osName)
end

local function lookupPrismKey(model: any, cmdId: string, fallback: string): string
    local pm = model and model.paneMeta
    local osName = tostring((pm and pm.os) or (model and model.os) or "")
    local kbs = model and model.keybinds
    if type(kbs) == "table" then
        for _, kb in kbs do
            if type(kb) == "table" and tostring(kb.id or "") == cmdId then
                if type(kb.chord) == "string" and kb.chord ~= "" then
                    return formatChord(kb.chord, osName)
                end

                break
            end
        end
    end

    return formatChord(fallback, osName)
end

function M.resolveTarget(st: any, rawTarget: string?, rawValue: string?): any
    local t = tostring(rawTarget or "")
    local val = tostring(rawValue or "")
    if t == "sw-3d-canvas" then
        local hit = if val ~= "" then val else tostring((st.cam and st.cam.hoverId) or "")
        if string.sub(hit, 1, 5) == "tern:" then
            return { kind = "tern-agent", pane = string.sub(hit, 6) }
        elseif string.sub(hit, 1, 4) == "run:" then
            local rid = string.sub(hit, 5)
            return { kind = "swarm-3d-run", runId = rid }
        end

        return { kind = "swarm-3d" }
    end

    local tap = string.match(t, "^ta%-p%-(.+)$")
    if tap then
        return { kind = "tern-agent", pane = tap }
    end

    if t == "" or type(st.ctxTargets) ~= "table" then
        return nil
    end

    if st.ctxTargets[t] then
        return st.ctxTargets[t]
    end

    local vn = string.match(t, "^vt%-n[tp]?%-(.+)$")
    if vn and st.ctxTargets["vt-n-" .. vn] then
        return st.ctxTargets["vt-n-" .. vn]
    end

    local vf = string.match(t, "^vt%-ft[ts]?%-(.+)$")
    if vf and st.ctxTargets["vt-ft-" .. vf] then
        return st.ctxTargets["vt-ft-" .. vf]
    end

    local swc = string.match(t, "^sw%-c[a-z]+%-(.+)$")
    if swc and st.ctxTargets["sw-run-" .. swc] then
        return st.ctxTargets["sw-run-" .. swc]
    end

    local swt = string.match(t, "^sw%-t[a-z0-9]+%-(.+)$")
    if swt and st.ctxTargets["sw-run-" .. swt] then
        return st.ctxTargets["sw-run-" .. swt]
    end

    local nt = string.match(t, "^nt%-[a-z]+%-(.+)$")
    if nt and st.ctxTargets["nt-row-" .. nt] then
        return st.ctxTargets["nt-row-" .. nt]
    end

    local rt = string.match(t, "^rt%-[a-z0-9]+%-(.+)$")
    if rt and st.ctxTargets["rt-r-" .. rt] then
        return st.ctxTargets["rt-r-" .. rt]
    end

    local mc = string.match(t, "^mcp%-[a-z0-9]+%-(.+)$")
    if mc and st.ctxTargets["mcp-r-" .. mc] then
        return st.ctxTargets["mcp-r-" .. mc]
    end

    if t == "vt-graph-canvas" then
        return { kind = "vault-graph" }
    end

    return nil
end

local function closeAndRun(st: any, actions: any, fn: (PaneUI) -> ()): (PaneUI) -> ()
    return function(u: PaneUI)
        st.ctxMenu = nil
        fn(u)
        actions.redraw(u)
    end
end

local function buildRows(st: any, snap: any, model: any, actions: any): { any }
    local cm = st.ctxMenu
    local tgt = cm and cm.target
    local rows: { any } = {}

    local function addItem(id: string, icon: string, label: string, keys: string?, fn: (PaneUI) -> (), opts: { danger: boolean?, disabled: boolean? }?)
        table.insert(rows, {
            kind = "item",
            id = id,
            icon = icon,
            label = label,
            keys = keys or "",
            danger = opts and opts.danger == true or false,
            disabled = opts and opts.disabled == true or false,
            fn = fn,
        })
    end

    local function addSep()
        if #rows > 0 and rows[#rows].kind ~= "sep" then
            table.insert(rows, { kind = "sep", id = "sep-" .. tostring(#rows + 1) })
        end
    end

    if type(tgt) == "table" then
        if tgt.kind == "vault-doc" and type(tgt.path) == "string" and tgt.path ~= "" then
            local docPath = tgt.path
            addItem("v-open", "file", "Open document", "", function(u)
                st.selectedNotePath = docPath
                st.vaultMode = "explorer"
                st.vaultEditing = false
                actions.selectNote(u, docPath)
            end)
            addItem("v-edit", "pen", "Edit Markdown", "", function(u)
                st.selectedNotePath = docPath
                st.vaultMode = "explorer"
                st.vaultEditing = true
                st.vaultEditStamp += 1
                actions.selectNote(u, docPath)
            end)
            addItem("v-copy", "copy", "Copy note path", "", function(u)
                u.send("copy_text", "click", docPath)
            end)
            addItem("v-del", "trash", "Delete document", "", function(u)
                actions.callTool(u, "vault_delete", {
                    project = snap and snap.vault and snap.vault.activeProject or nil,
                    path = docPath,
                })
            end, { danger = true })
            addSep()
        elseif tgt.kind == "swarm-run" and type(tgt.run) == "table" then
            local r = tgt.run
            local rid = tostring(r.id or "")
            addItem("s-insp", "eye", "Inspect run", "", function(u)
                st.selectedRunId = rid
                actions.selectRun(u, rid)
            end)
            if r.status == "running" then
                addItem("s-stop", "stop", "Stop agent", "", function(u)
                    actions.callTool(u, "ai_hub_stop_run", {
                        id = rid,
                        project = snap and snap.vault and snap.vault.activeProject or nil,
                    })
                end, { danger = true })
            else
                addItem("s-rerun", "play", "Re-run agent", "", function(u)
                    st.setDraft("swarm:cat", tostring(r.category or "auto"))
                    st.setDraft("swarm:task", tostring(r.taskId or ""))
                    st.setDraft("swarm:prompt", tostring(r.prompt or r.promptPreview or ""))
                    actions.openModal(u, "swarm-new")
                end)
            end

            addItem("s-copy", "copy", "Copy run ID", "", function(u)
                u.send("copy_text", "click", rid)
            end)
            addSep()
        elseif tgt.kind == "global-note" and type(tgt.note) == "table" then
            local n = tgt.note
            local nid = tostring(n.id or "")
            local isOn = st.getOpt("note:" .. nid, n.enabled ~= false)
            addItem("n-edit", "pen", "Edit note", "", function(u)
                st.selectedGlobalNoteId = nid
                st.setDraft("note:id", nid)
                st.setDraft("note:title", tostring(n.title or nid))
                st.setDraft("note:scope", tostring(n.scope or "global"))
                st.setDraft("note:enabled", if isOn then "1" else "0")
                st.setDraft("note:content", tostring(n.content or ""))
                st.noteIsNew = false
                st.noteEditing = true
                st.noteEditStamp += 1
            end)
            addItem("n-tog", if isOn then "slash-circle" else "check", if isOn then "Disable note" else "Enable note", "", function(u)
                local nextOn = not isOn
                actions.setOpt(u, "note:" .. nid, nextOn)
                actions.callTool(u, "ai_hub_set_note_enabled", { id = nid, enabled = nextOn })
            end)
            addItem("n-del", "trash", "Delete note", "", function(u)
                actions.callTool(u, "ai_hub_delete_note", { id = nid })
            end, { danger = true })
            addSep()
        elseif tgt.kind == "route" and type(tgt.id) == "string" and type(tgt.cat) == "table" then
            local cid = tgt.id
            local c = tgt.cat
            addItem("r-edit", "sliders", "Edit route · " .. cid, "", function(u)
                local p = c.primary or {}
                local res = c.resolved or {}
                local fb = c.fallback
                local attached = if res and type(res.attachedMcps) == "table" then res.attachedMcps else {}
                st.clearDraftPrefix("rt:")
                st.setDraft("rt:isNew", "0")
                st.setDraft("rt:id", cid)
                st.setDraft("rt:label", tostring(c.label or cid))
                st.setDraft("rt:builtin", if c.builtin then "1" else "0")
                st.setDraft("rt:group", tostring(c.group or (if c.builtin then "engineering" else "custom")))
                st.setDraft("rt:effort", tostring(c.effort or "balanced"))
                st.setDraft("rt:pp", tostring(res.provider or p.provider or "anthropic"))
                st.setDraft("rt:pprof", tostring(res.profile or p.profile or "omp"))
                st.setDraft("rt:pm", tostring(res.model or p.model or ""))
                if type(fb) == "table" and fb.provider then
                    st.setDraft("rt:fp", tostring(fb.provider))
                    st.setDraft("rt:fprof", tostring(fb.profile or "omp"))
                    st.setDraft("rt:fm", tostring(fb.model or ""))
                else
                    st.setDraft("rt:fp", "")
                    st.setDraft("rt:fprof", "")
                    st.setDraft("rt:fm", "")
                end

                st.setDraft("rt:hint", tostring(c.systemHint or ""))
                local rawMcps: { string } = {}
                for _, am in attached do
                    table.insert(rawMcps, tostring(am.id))
                end

                st.setDraft("rt:mcps", table.concat(rawMcps, ","))
                st.setDraft("rt:mq", "")
                actions.openModal(u, "route-edit")
            end)
            addSep()
        elseif tgt.kind == "mcp" and type(tgt.id) == "string" and type(tgt.mcp) == "table" then
            local mid = tgt.id
            local m = tgt.mcp
            local isOn = st.getOpt("mcp:" .. mid, m.enabled ~= false)
            addItem("m-test", "play", "Test " .. tostring(m.name or mid), "", function(u)
                actions.callTool(u, "ai_hub_test_mcp", { id = mid })
            end)
            addItem("m-tog", "plug", if isOn then "Disable MCP" else "Enable MCP", "", function(u)
                local nextOn = not isOn
                actions.setOpt(u, "mcp:" .. mid, nextOn)
                actions.callTool(u, "ai_hub_set_mcp_enabled", { id = mid, enabled = nextOn })
            end)
            addSep()
        elseif tgt.kind == "tern-agent" and type(tgt.pane) == "string" and tgt.pane ~= "" then
            local tPid = tgt.pane
            addItem("ta-foc", "crosshair", "Focus in Swarm view", "", function(u)
                actions.selectTernAgent(u, tPid)
            end)
            addItem("ta-jmp", "terminal", "Jump to Tern pane", "", function(u)
                u.send("focus_pane", "click", tPid)
            end)
            addSep()
        elseif tgt.kind == "swarm-3d-run" and type(tgt.runId) == "string" and tgt.runId ~= "" then
            local rid = tgt.runId
            addItem("s3-foc", "crosshair", "Focus run in Swarm view", "", function(u)
                actions.selectRun(u, rid)
            end)
            addItem("s3-copy", "copy", "Copy run ID", "", function(u)
                u.send("copy_text", "click", rid)
            end)
            addSep()
        elseif tgt.kind == "swarm-3d" then
            addItem("c3-rst", "refresh", "Reset 3D camera", "", function(u)
                actions.resetSwarmCam(u)
            end)
            addItem("c3-top", "compass", "Top-down view", "", function(u)
                actions.topSwarmCam(u)
            end)
            addItem("c3-orb", "play", if st.cam and st.cam.autoOrbit then "Pause Auto-Orbit" else "Resume Auto-Orbit", "", function(u)
                actions.toggleSwarmOrbit(u)
            end)
            addSep()
        elseif tgt.kind == "vault-graph" then
            addItem("vg-fit", "fit", "Fit graph to view", "", function(u)
                actions.fitVaultGraph(u)
            end)
            addItem("vg-dr", "wave", if st.vgraph and st.vgraph.drift then "Pause graph drift" else "Resume graph drift", "", function(u)
                actions.toggleVaultDrift(u)
            end)
            addItem("vg-gh", "eye", if st.vgraph and st.vgraph.showGhost then "Hide unresolved links" else "Show unresolved links", "", function(u)
                actions.toggleVaultGhost(u)
            end)
            addSep()
        end
    end

    local quickRunKey = lookupPrismKey(model, "quick_run", "alt+shift+q")
    local quickVaultKey = lookupPrismKey(model, "quick_vault", "alt+shift+s")
    local sidebarKey = lookupPrismKey(model, "toggle_sidebar", "alt+shift+b")

    if st.tab == "swarm" then
        addItem("p-run", "play", "Run agent", quickRunKey, function(u)
            if snap then
                st.clearDraftPrefix("swarm:")
                actions.openModal(u, "swarm-new")
            else
                u.send("pane_cmd", "click", "quick_run")
            end
        end)
    elseif st.tab == "vault" then
        addItem("p-vnew", "file-plus", "New Vault doc", "", function(u)
            st.clearDraftPrefix("vn:")
            st.setDraft("vn:tpl", "note")
            st.setDraft("vn:folder", "02-Notes")
            actions.openModal(u, "vault-new")
        end)
        addItem("p-vmode", "diagram", if st.vaultMode == "graph" then "Documents view" else "Link Graph view", "", function(u)
            actions.toggleVaultMode(u)
        end)
    elseif st.tab == "disassembler" then
        addItem("p-rev", "binary", "Reverse with OMP", "", function(u)
            local curPath = U.trim(st.draft("da:path", ""))
            st.clearDraftPrefix("swarm:")
            st.setDraft("swarm:cat", "reversing")
            st.setDraft("swarm:effort", "deep")
            if curPath ~= "" then
                local fname = string.match(curPath, "([^/\\]+)$") or "binary"
                st.setDraft("swarm:task", "reverse-" .. fname)
                st.setDraft("swarm:prompt", "Analyze `" .. curPath .. "` using OMP's built-in disassembler (read analysis selectors and eval dsm namespace). Map key functions, strings, imports, and entry flow, and save verified findings in the project Vault.")
            end

            actions.setTab(u, "swarm")
            actions.openModal(u, "swarm-new")
        end)
    elseif st.tab == "routing" then
        addItem("p-rnew", "plus", "New route", "", function(u)
            st.clearDraftPrefix("rt:")
            st.setDraft("rt:isNew", "1")
            st.setDraft("rt:group", "custom")
            st.setDraft("rt:effort", "balanced")
            st.setDraft("rt:fp", "")
            st.setDraft("rt:fprof", "")
            st.setDraft("rt:fm", "")
            local ready = U.readyAccounts(snap)
            if ready[1] then
                st.setDraft("rt:pp", ready[1].provider)
                st.setDraft("rt:pprof", ready[1].profile)
                st.setDraft("rt:pm", ready[1].defaultModel)
            end

            actions.openModal(u, "route-edit")
        end)
        addItem("p-rtst", "search", if st.routeTesterOpen then "Hide route tester" else "Test prompt routing", "", function()
            st.routeTesterOpen = not st.routeTesterOpen
        end)
    elseif st.tab == "mcps" then
        addItem("p-mnew", "plus", "Add custom MCP", "", function(u)
            st.clearDraftPrefix("mcp:")
            st.setDraft("mcp:isNew", "1")
            st.setDraft("mcp:tr", "http")
            st.setDraft("mcp:cats", "*")
            actions.openModal(u, "mcp-new")
        end)
        addItem("p-mcat", "package", "MCP catalog", "", function(u)
            actions.openModal(u, "mcp-catalog")
        end)
    elseif st.tab == "notes" then
        addItem("p-nnew", "file-plus", "New note", "", function()
            st.clearDraftPrefix("note:")
            st.setDraft("note:id", "")
            st.setDraft("note:title", "")
            st.setDraft("note:scope", "global")
            st.setDraft("note:enabled", "1")
            st.setDraft("note:content", "")
            st.noteIsNew = true
            st.noteEditing = true
            st.noteEditStamp += 1
        end)
    else
        addItem("p-qrun", "play", "Quick run agent", quickRunKey, function(u)
            u.send("pane_cmd", "click", "quick_run")
        end)
        addItem("p-qvlt", "search", "Search Vault", quickVaultKey, function(u)
            u.send("pane_cmd", "click", "quick_vault")
        end)
    end

    addItem("p-ref", "refresh", "Refresh", "R", function(u)
        u.send("refresh", "click", "")
    end)
    addItem("p-sb", "sidebar", "Toggle sidebar", sidebarKey, function(u)
        u.send("pane_cmd", "click", "toggle_sidebar")
    end)

    local projPath = tostring(snap and snap.vault and snap.vault.project and (snap.vault.project.workspacePath or snap.vault.project.path) or "")
    if projPath ~= "" then
        addItem("p-cproj", "folder", "Copy project path", "", function(u)
            u.send("copy_text", "click", projPath)
        end)
    end

    addItem("p-cpid", "copy", "Copy pane ID", "", function(u)
        u.send("copy_pane_id", "click", "")
    end)

    addSep()

    local pm = model and model.paneMeta
    local multi = if type(pm) == "table" and pm.multi ~= nil then (pm.multi == true) else true
    local zoomed = type(pm) == "table" and pm.zoomed == true
    local floating = type(pm) == "table" and pm.floating == true

    if floating then
        local _, pipKey = lookupCmd(model, "pip")
        addItem("pip", "pip-exit", "Return to split", pipKey, function(u)
            u.send("pane_cmd", "click", "pip")
        end)
        table.insert(rows, {
            kind = "inline",
            id = "dock",
            icon = "columns",
            label = "Dock",
            buttons = {
                { id = "dock-left", icon = "dock-left", title = "Dock left", cmd = "pip_dock:left" },
                { id = "dock-right", icon = "dock-right", title = "Dock right", cmd = "pip_dock:right" },
                { id = "dock-up", icon = "dock-up", title = "Dock top", cmd = "pip_dock:up" },
                { id = "dock-down", icon = "dock-down", title = "Dock bottom", cmd = "pip_dock:down" },
            },
        })
        table.insert(rows, {
            kind = "inline",
            id = "corner",
            icon = "pip",
            label = "Corner",
            buttons = {
                { id = "corner-tl", icon = "pip-tl", title = "Top left", cmd = "pip_corner:top_left" },
                { id = "corner-tr", icon = "pip-tr", title = "Top right", cmd = "pip_corner:top_right" },
                { id = "corner-bl", icon = "pip-bl", title = "Bottom left", cmd = "pip_corner:bottom_left" },
                { id = "corner-br", icon = "pip", title = "Bottom right", cmd = "pip_corner:bottom_right" },
            },
        })
        local _, zoomKey = lookupCmd(model, "zoom")
        addItem("zoom", "expand", "Expand", zoomKey, function(u)
            u.send("pane_cmd", "click", "zoom")
        end)
    else
        table.insert(rows, {
            kind = "inline",
            id = "split",
            icon = "columns",
            label = "Split",
            buttons = {
                { id = "split-right", icon = "split", title = "Split right", cmd = "split_right" },
                { id = "split-down", icon = "split-down", title = "Split down", cmd = "split_down" },
            },
        })

        if multi then
            local pipAvail, pipKey = lookupCmd(model, "pip")
            if pipAvail then
                addItem("pip", "pip", "Picture in picture", pipKey, function(u)
                    u.send("pane_cmd", "click", "pip")
                end)
            end
        end

        if multi or zoomed then
            local zoomAvail, zoomKey = lookupCmd(model, "zoom")
            if zoomAvail then
                addItem("zoom", if zoomed then "shrink" else "expand", if zoomed then "Restore" else "Zoom", zoomKey, function(u)
                    u.send("pane_cmd", "click", "zoom")
                end)
            end
        end

        local moveSubs: { any } = {}
        local tabAvail, tabKey = lookupCmd(model, "move_pane_to_tab")
        if tabAvail then
            table.insert(moveSubs, { id = "mv-tab", icon = "tabs-h", label = "To tab", keys = tabKey, cmd = "move_pane_to_tab" })
        end

        local sesAvail, sesKey = lookupCmd(model, "move_pane_to_session")
        if sesAvail then
            table.insert(moveSubs, { id = "mv-ses", icon = "layers", label = "To session", keys = sesKey, cmd = "move_pane_to_session" })
        end

        local winAvail, winKey = lookupCmd(model, "move_pane_to_window")
        if winAvail then
            table.insert(moveSubs, { id = "mv-win", icon = "monitor", label = "To window", keys = winKey, cmd = "move_pane_to_window" })
        end

        if #moveSubs > 0 then
            table.insert(rows, {
                kind = "sub",
                id = "move",
                icon = "arrow-right",
                label = "Move",
                items = moveSubs,
            })
        end

        local parkAvail, parkKey = lookupCmd(model, "park_pane")
        if parkAvail then
            addItem("park", "cards", "Park", parkKey, function(u)
                u.send("pane_cmd", "click", "park_pane")
            end)
        end
    end

    addSep()

    addItem("restart", "rewind", "Restart engine", "", function(u)
        u.send("restart_rpc", "click", "")
    end)

    addSep()

    local _, closeKey = lookupCmd(model, "close_pane")
    addItem("close", "x", "Close", closeKey, function(u)
        u.send("pane_cmd", "click", "close_pane")
    end)

    return rows
end

function M.render(st: any, snap: any, model: any, actions: any): { dom.VNode }
    local cm = st.ctxMenu
    if type(cm) ~= "table" then
        return {}
    end

    local rows = buildRows(st, snap, model, actions)
    local menuKids: { dom.VNode } = {}
    local subItems: { any }? = nil

    for _, row in rows do
        if row.kind == "sep" then
            table.insert(menuKids, h("div", "ctx-" .. row.id, { class = "ctx-sep" }))
        elseif row.kind == "inline" then
            local btnKids: { dom.VNode } = {}
            for _, b in row.buttons do
                table.insert(btnKids, h("button", "ctx-ib-" .. b.id, {
                    class = "ctx-ibtn",
                    attrs = { title = b.title, ["data-ctx-id"] = b.id },
                    on = {
                        click = closeAndRun(st, actions, function(u)
                            u.send("pane_cmd", "click", b.cmd)
                        end),
                    },
                }, {
                    h("span", "ctx-ibi-" .. b.id, { class = "ctx-ico", icon = b.icon }),
                }))
            end

            table.insert(menuKids, h("div", "ctx-mi-" .. row.id, {
                class = "ctx-mi-row",
                on = {
                    pointerenter = function(u)
                        if st.ctxMenu and st.ctxMenu.subOpen then
                            st.ctxMenu.subOpen = false
                            actions.redraw(u)
                        end
                    end,
                },
            }, {
                h("span", "ctx-ic-" .. row.id, { class = "ctx-ico", icon = row.icon }),
                h("span", "ctx-lb-" .. row.id, { class = "ctx-lbl", text = row.label }),
                h("div", "ctx-ia-" .. row.id, { class = "ctx-inline-acts" }, btnKids),
            }))
        elseif row.kind == "sub" then
            local isOpen = cm.subOpen == true
            if isOpen then
                subItems = row.items
            end

            table.insert(menuKids, h("button", "ctx-mi-" .. row.id, {
                class = if isOpen then "ctx-mi is-open" else "ctx-mi",
                attrs = { ["data-ctx-id"] = row.id },
                on = {
                    pointerenter = function(u)
                        if st.ctxMenu and not st.ctxMenu.subOpen then
                            st.ctxMenu.subOpen = true
                            actions.redraw(u)
                        end
                    end,
                    click = function(u)
                        if st.ctxMenu and not st.ctxMenu.subOpen then
                            st.ctxMenu.subOpen = true
                            actions.redraw(u)
                        end
                    end,
                },
            }, {
                h("span", "ctx-ic-" .. row.id, { class = "ctx-ico", icon = row.icon }),
                h("span", "ctx-lb-" .. row.id, { class = "ctx-lbl", text = row.label }),
                h("span", "ctx-ch-" .. row.id, { class = "ctx-chev", icon = "chev-r" }),
            }))
        else
            local cls = "ctx-mi"
            if row.danger then cls = cls .. " is-danger" end
            if row.disabled then cls = cls .. " is-disabled" end
            local kids: { dom.VNode } = {
                h("span", "ctx-ic-" .. row.id, { class = "ctx-ico", icon = row.icon }),
                h("span", "ctx-lb-" .. row.id, { class = "ctx-lbl", text = row.label }),
            }
            if row.keys and row.keys ~= "" then
                table.insert(kids, h("span", "ctx-kb-" .. row.id, { class = "ctx-keys", text = row.keys }))
            end

            table.insert(menuKids, h("button", "ctx-mi-" .. row.id, {
                class = cls,
                attrs = { ["data-ctx-id"] = row.id },
                on = {
                    pointerenter = function(u)
                        if st.ctxMenu and st.ctxMenu.subOpen then
                            st.ctxMenu.subOpen = false
                            actions.redraw(u)
                        end
                    end,
                    click = if row.disabled then nil else closeAndRun(st, actions, row.fn),
                },
            }, kids))
        end
    end

    local function closeMenu(u: PaneUI)
        if st.ctxMenu ~= nil then
            st.ctxMenu = nil
            actions.redraw(u)
        end
    end

    local hasSub = type(subItems) == "table" and #subItems > 0

    local out: { dom.VNode } = {
        h("div", "ctx-pop", {
            class = "ctx-pop",
            attrs = { role = "menu", tabindex = "0" },
            layer = { tier = "menu", trap = "stage", focus = "ctx-pop" },
            anchor = {
                target = "ctx-pin",
                side = "below",
                gap = 0,
                margin = 8,
                sizing = "menu",
                point = { math.floor(tonumber(cm.x) or 0), math.floor(tonumber(cm.y) or 0) },
                dismiss = not hasSub,
            },
            shortcuts = {
                { chord = "escape", action = "ctx_close", fn = closeMenu },
            },
            on = {
                dismiss = closeMenu,
                contextmenu = closeMenu,
            },
        }, menuKids),
    }

    if hasSub and subItems then
        local subKids: { dom.VNode } = {}
        for _, si in subItems do
            local sk: { dom.VNode } = {
                h("span", "ctx-ic-" .. si.id, { class = "ctx-ico", icon = si.icon }),
                h("span", "ctx-lb-" .. si.id, { class = "ctx-lbl", text = si.label }),
            }
            if si.keys and si.keys ~= "" then
                table.insert(sk, h("span", "ctx-kb-" .. si.id, { class = "ctx-keys", text = si.keys }))
            end

            table.insert(subKids, h("button", "ctx-mi-" .. si.id, {
                class = "ctx-mi",
                attrs = { ["data-ctx-id"] = si.id },
                on = {
                    click = closeAndRun(st, actions, function(u)
                        u.send("pane_cmd", "click", si.cmd)
                    end),
                },
            }, sk))
        end

        table.insert(out, h("div", "ctx-sub", {
            class = "ctx-pop ctx-sub",
            attrs = { role = "menu", tabindex = "0" },
            layer = { tier = "menu", trap = "none" },
            anchor = {
                target = "ctx-mi-move",
                side = "right",
                gap = 2,
                margin = 8,
                sizing = "menu",
                dismiss = true,
            },
            shortcuts = {
                { chord = "escape", action = "ctx_sub_close", fn = closeMenu },
            },
            on = {
                dismiss = closeMenu,
                contextmenu = closeMenu,
            },
        }, subKids))
    end

    return out
end

return M
