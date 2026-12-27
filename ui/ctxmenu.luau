local dom = require("dom")
local U = require("util")
local inspector = require("run_inspector")
local global = require("view_global")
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

function M.resolveTarget(st: any, rawTarget: string?, rawValue: string?, parentOf: (string) -> string?): any
    local t = tostring(rawTarget or "")
    local val = tostring(rawValue or "")
    if t == "sw-3d-canvas" then
        local hit = if val ~= "" then val else tostring((st.cam and st.cam.hoverId) or "")
        if string.sub(hit, 1, 5) == "tern:" then
            return { kind = "tern-agent", pane = string.sub(hit, 6) }
        elseif string.sub(hit, 1, 4) == "run:" then
            return { kind = "run", runId = string.sub(hit, 5) }
        elseif string.sub(hit, 1, 6) == "swarm:" then
            return { kind = "swarm", swarmId = string.sub(hit, 7) }
        end

        return { kind = "swarm-3d" }
    end

    local tap = string.match(t, "^ta%-p%-(.+)$")
    if tap then
        return { kind = "tern-agent", pane = tap }
    end

    if t == "vt-graph-canvas" then
        return { kind = "vault-graph" }
    end

    local key: string? = t
    while key and not st.ctxTargets[key] do
        key = parentOf(key)
    end

    return if key then st.ctxTargets[key] else nil
end

local function closeAndRun(st: any, actions: any, fn: (PaneUI) -> ()): (PaneUI) -> ()
    return function(u: PaneUI)
        st.ctxMenu = nil
        fn(u)
        actions.redraw(u)
    end
end

local function askFirst(st: any, actions: any, question: any, onConfirm: (PaneUI) -> ()): (PaneUI) -> ()
    return function(u: PaneUI)
        st.ctxMenu = { onConfirm = onConfirm }
        actions.redraw(u)
        u.confirm("ctx-ask", question)
    end
end

local function buildRows(st: any, snap: any, model: any, actions: any): { any }
    local cm = st.ctxMenu
    local tgt = cm and cm.target
    local rows: { any } = {}

    local function addItem(id: string, icon: string, label: string, keys: string?, fn: (PaneUI) -> (), opts: { danger: boolean?, disabled: boolean?, question: any? }?)
        table.insert(rows, {
            kind = "item",
            id = id,
            icon = icon,
            label = label,
            keys = keys or "",
            danger = opts and opts.danger == true or false,
            disabled = opts and opts.disabled == true or false,
            fn = if opts and opts.question then askFirst(st, actions, opts.question, fn) else closeAndRun(st, actions, fn),
        })
    end

    local function addSwarmRows(swarm: any)
        if swarm.status == "running" then
            addItem("g-stop", "stop", "Stop swarm", "", function(u)
                inspector.stopSwarm(u, st, snap, actions, swarm)
            end, { danger = true, disabled = inspector.isBusy(st, inspector.swarmKey(swarm)), question = inspector.stopSwarmQuestion(swarm) })
        end
    end

    local function addRunRows(run: any)
        local rid = tostring(run.id)
        local busy = inspector.isBusy(st, inspector.runKey(run))
        if st.selectedRunId ~= rid or st.selectedTernPane ~= nil then
            addItem("s-insp", "eye", "Show this agent", "", function(u)
                actions.selectRun(u, rid)
            end)
        end

        local worktree = if type(run.worktree) == "table" then run.worktree else {}
        if worktree.canApply then
            addItem("s-apply", "check", "Apply changes to project", "", function(u)
                inspector.applyRun(u, st, snap, actions, run)
            end, { disabled = busy })
        end

        if worktree.canDiscard then
            addItem("s-discard", "trash", if worktree.canApply then "Discard changes" else "Discard isolated copy", "", function(u)
                inspector.discardRun(u, st, snap, actions, run)
            end, { danger = true, disabled = busy, question = inspector.discardQuestion(run) })
        end

        if run.canRetry then
            addItem("s-retry", "play", "Retry", "", function(u)
                inspector.retryRun(u, st, snap, actions, run)
            end, { disabled = busy })
            addItem("s-edit", "pen", "Edit and retry", "", function(u)
                inspector.editAndRetry(u, st, actions, run)
            end)
        end

        if type(run.vaultNote) == "string" and run.vaultNote ~= "" then
            addItem("s-report", "file", "Open report", "", function(u)
                actions.openNote(u, run.vaultNote)
            end)
        end

        addItem("s-copy", "copy", "Copy id", "", function(u)
            u.send("copy_text", "click", rid)
        end)
        if run.canStop then
            addItem("s-stop", "stop", "Stop agent", "", function(u)
                inspector.stopRun(u, st, snap, actions, run)
            end, { danger = true, disabled = busy })
        end

        local swarm = inspector.findSwarm(snap, run.swarmId)
        if swarm then
            addSwarmRows(swarm)
        end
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
                actions.openNote(u, docPath)
            end)
            addItem("v-edit", "pen", "Edit Markdown", "", function(u)
                actions.editNote(u, docPath)
            end)
            addItem("v-copy", "copy", "Copy note path", "", function(u)
                u.send("copy_text", "click", docPath)
            end)
            addItem("v-del", "trash", "Delete document", "", function(u)
                actions.deleteNote(u, docPath)
            end, { danger = true })
            addSep()
        elseif tgt.kind == "run" then
            local run = inspector.findRun(snap, tostring(tgt.runId))
            if run then
                addRunRows(run)
            end

            addSep()
        elseif tgt.kind == "swarm" then
            local swarm = inspector.findSwarm(snap, tgt.swarmId)
            if swarm then
                addSwarmRows(swarm)
            end

            addSep()
        elseif tgt.kind == "global-note" and type(tgt.note) == "table" then
            local n = tgt.note
            local nid = tostring(n.id or "")
            local isOn = st.getOpt("note:" .. nid, n.enabled ~= false)
            addItem("n-edit", "pen", "Edit note", "", function(u)
                actions.selectGlobalNote(u, nid)
                global.editNote(st, n)
            end)
            addItem("n-tog", if isOn then "slash-circle" else "check", if isOn then "Disable note" else "Enable note", "", function(u)
                local nextOn = not isOn
                actions.setOpt(u, "note:" .. nid, nextOn)
                actions.callTool(u, "ai_hub_set_note_enabled", { id = nid, enabled = nextOn })
            end)
            addItem("n-del", "trash", "Delete note", "", function(u)
                global.askDeleteNote(u, st, n)
            end, { danger = true })
            addSep()
        elseif tgt.kind == "route" and type(tgt.id) == "string" and type(tgt.cat) == "table" then
            local cid = tgt.id
            addItem("r-edit", "sliders", "Edit route · " .. cid, "", function(u)
                global.openRoute(u, st, snap, cid, actions)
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

    if st.tab == "swarm" then
        addItem("p-run", "play", "Run agent", quickRunKey, function(u)
            if snap then
                inspector.openLaunch(u, st, actions)
            else
                u.send("pane_cmd", "click", "quick_run")
            end
        end)
    elseif st.tab == "vault" then
        addItem("p-vnew", "file-plus", "New Vault doc", "", function(u)
            actions.newNote(u, "")
        end)
        addItem("p-vmode", "diagram", if st.vaultMode == "graph" then "Documents view" else "Link Graph view", "", function(u)
            actions.toggleVaultMode(u)
        end)
    elseif st.tab == "disassembler" then
        addItem("p-rev", "binary", "Reverse with OMP", "", function(u)
            inspector.openReverse(u, st, actions, U.trim(st.draft("da:path", "")))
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
            global.newNote(st)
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
                { id = "corner-tl", icon = "pip-tl", title = "Top left", cmd = "pip_corner:tl" },
                { id = "corner-tr", icon = "pip-tr", title = "Top right", cmd = "pip_corner:tr" },
                { id = "corner-bl", icon = "pip-bl", title = "Bottom left", cmd = "pip_corner:bl" },
                { id = "corner-br", icon = "pip", title = "Bottom right", cmd = "pip_corner:br" },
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
        u.send("engine_retry", "click", "")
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

    if cm.onConfirm then
        return {
            h("span", "ctx-ask", {
                on = {
                    confirm = function(u, ev)
                        st.ctxMenu = nil
                        if ev.value == "confirm" then
                            cm.onConfirm(u)
                        end

                        actions.redraw(u)
                    end,
                },
            }),
        }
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
                    click = if row.disabled then nil else row.fn,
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
