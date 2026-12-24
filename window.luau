local BLOCK_KIND = "prism.hub"
local MOD = if tern.runtime.os == "macos" then "opt+shift" else "alt+shift"

type CmdSpec = {
    id: string,
    title: string,
    desc: string,
    defaultKey: string?,
    tab: string?,
    how: How?,
}

local COMMAND_SPECS: { CmdSpec } = {
    { id = "open", title = "Open Prism", desc = "Open native Prism pane beside the focused pane", defaultKey = MOD .. "+g", tab = "swarm", how = "beside" },
    { id = "swarm", title = "Prism: Swarm & Agents", desc = "Open 3D Swarm Studio for this project", defaultKey = MOD .. "+a", tab = "swarm", how = "beside" },
    { id = "vault", title = "Prism: Vault", desc = "Open this project's Vault & animated link graph", defaultKey = MOD .. "+d", tab = "vault", how = "beside" },
    { id = "providers", title = "Prism: Providers (OMP)", desc = "View OMP AI providers, accounts, and models", defaultKey = MOD .. "+p", tab = "providers", how = "beside" },
    { id = "routing", title = "Prism: Category Routing", desc = "Manage global task-category routing and OMP models", defaultKey = MOD .. "+r", tab = "routing", how = "beside" },
    { id = "disassembler", title = "Prism: Tern Disassembler", desc = "Configure Tern Disassembler & analyze binaries with OMP", defaultKey = MOD .. "+x", tab = "disassembler", how = "beside" },
    { id = "mcps", title = "Prism: MCP Servers", desc = "Manage global MCP servers for OMP", defaultKey = MOD .. "+m", tab = "mcps", how = "beside" },
    { id = "notes", title = "Prism: Persistent Notes", desc = "Manage global rules & style notes", defaultKey = MOD .. "+n", tab = "notes", how = "beside" },
    { id = "settings", title = "Prism: Keybinds & Settings", desc = "Customize Tern keybinds & orchestrator defaults", defaultKey = MOD .. "+k", tab = "settings", how = "beside" },
    { id = "toggle_sidebar", title = "Toggle Prism Sidebar", desc = "Show or hide the native Prism sidebar panel", defaultKey = MOD .. "+b" },
    { id = "open_over", title = "Prism: Open Full Pane (Over)", desc = "Open Prism full-size over the focused pane", defaultKey = MOD .. "+o", tab = "swarm", how = "over" },
    { id = "open_tab", title = "Prism: Open in New Tab", desc = "Open Prism in its own Tern tab", defaultKey = MOD .. "+t", tab = "swarm", how = "tab" },
    { id = "quick_run", title = "Quick Run Agent…", desc = "Prompt and launch a project-scoped worker inline", defaultKey = MOD .. "+q" },
    { id = "quick_vault", title = "Quick Search Vault…", desc = "Pick a note from this project's Vault", defaultKey = MOD .. "+s" },
}

local sidebarOpen = false
local widgetTab = "project"
local lastDisasmBackend = "auto"
local lastMetaSyncAt = 0
local lastWinReqSeq = (function(): number
    local mx = 0
    local okQ, q = pcall(tern.kv.get, "win_req_q")
    if okQ and type(q) == "table" then
        for _, item in q do
            if type(item) == "table" and tonumber(item.seq) then
                local s = tonumber(item.seq) :: number
                if s > mx then mx = s end
            end
        end
    end

    local ok, req = pcall(tern.kv.get, "win_req")
    if ok and type(req) == "table" and tonumber(req.seq) then
        local s = tonumber(req.seq) :: number
        if s > mx then mx = s end
    end

    return mx
end)()
local lastHostDrainAt = 0
local lastSummary: any = { activeRuns = 0, totalRuns = 0, noteCount = 0, projectName = "", routesCount = 22, mcpsCount = 0, notesCount = 0, recentNotes = {}, enabledProviders = {} }
local lastAgents: { any } = {}
local lastCwd = ""
local lastPaneByTab: { [number]: number } = {}
local hubProjects: { [number]: string } = {}

local function normalizeSep(p: string): string
    local s = string.gsub(p, "\\", "/")
    s = string.gsub(s, "/+$", "")
    return s
end

local function homeDir(): string
    return normalizeSep(tern.getenv("USERPROFILE") or tern.getenv("HOME") or "")
end

local function parentDir(p: string): string
    local s = normalizeSep(p)
    local up = string.match(s, "^(.*)/[^/]+$")
    if not up or up == "" or up == s or string.match(up, "^[A-Za-z]:$") then
        return ""
    end

    return up
end

local function resolveProjectRoot(cwd: string?): string
    if not cwd or cwd == "" then
        return ""
    end

    local norm = normalizeSep(cwd)
    local home = homeDir()
    if norm == "" or norm == "~" or (home ~= "" and string.lower(norm) == string.lower(home)) then
        return "general"
    end

    local cur = norm
    for _ = 1, 10 do
        if home ~= "" and string.lower(cur) == string.lower(home) then
            break
        end

        if tern.fs.exists(cur .. "/.git") then
            return cur
        end

        local up = parentDir(cur)
        if up == "" then
            break
        end

        cur = up
    end

    return norm
end

local function isHubPane(p: any): boolean
    return p.block == BLOCK_KIND or string.find(p.title or "", "^Prism") ~= nil or string.find(p.title or "", "^AI Hub") ~= nil
end

local function activeTab(cx: WindowCx): number?
    local fid = cx.session:focused()
    return if fid then cx.session:tab_of(fid) else nil
end

local function tabCwd(panes: { PaneInfo }, tab: number?): string
    if tab == nil then
        return ""
    end

    local remembered = lastPaneByTab[tab]
    local fallback = ""
    for _, p in panes do
        if p.tab == tab and not isHubPane(p) and p.cwd and p.cwd ~= "" then
            if p.pane == remembered then
                return p.cwd
            end

            if fallback == "" then
                fallback = p.cwd
            end
        end
    end

    return fallback
end

local function focusedCwd(cx: WindowCx): string
    local fid = cx.session:focused()
    local panes = cx.session:panes()
    for _, p in panes do
        if p.pane == fid and not isHubPane(p) and p.cwd and p.cwd ~= "" then
            return p.cwd
        end
    end

    return tabCwd(panes, activeTab(cx))
end

local function currentProject(cx: WindowCx): string
    local proj = resolveProjectRoot(focusedCwd(cx))
    return if proj ~= "" then proj else lastCwd
end

local function syncHubProjects(cx: WindowCx)
    local panes = cx.session:panes()
    for _, p in panes do
        if isHubPane(p) and p.tab then
            local pane = p.pane
            local proj = resolveProjectRoot(tabCwd(panes, p.tab))
            if proj ~= "" and proj ~= "general" and hubProjects[pane] ~= proj then
                cx.hosts:send(nil, { action = "sync_project", pane = pane, project = proj }):next(function(res)
                    if type(res) == "table" and res.ok then
                        hubProjects[pane] = proj
                    end
                end)
            end
        end
    end
end

local function collectKeybinds(cx: WindowCx): { any }
    local okKeys, effective = pcall(function() return cx.actions:keys() end)
    local okUser, userOverrides = pcall(function() return cx.settings:keybinds() end)
    local byAction: { [string]: string } = {}
    if okKeys and type(effective) == "table" then
        for _, entry in effective do
            if type(entry) == "table" then
                local act = tostring(entry.action or entry.id or "")
                local keys = entry.keys or entry.chord
                if act ~= "" and byAction[act] == nil then
                    if type(keys) == "string" then
                        byAction[act] = keys
                    elseif type(keys) == "table" and type(keys[1]) == "string" then
                        byAction[act] = keys[1]
                    end
                end
            end
        end
    end

    local customByAction: { [string]: string } = {}
    if okUser and type(userOverrides) == "table" then
        for chord, act in userOverrides do
            if type(act) == "string" then
                customByAction[act] = tostring(chord)
            elseif type(act) == "table" and type(act[1]) == "string" then
                customByAction[act[1]] = tostring(chord)
            end
        end
    end

    local out: { any } = {}
    for _, spec in COMMAND_SPECS do
        local actName = "plugin.prism." .. spec.id
        local chord = customByAction[actName] or byAction[actName] or spec.defaultKey or ""
        local isCustom = customByAction[actName] ~= nil
        table.insert(out, {
            id = spec.id,
            title = spec.title,
            chord = chord,
            defaultChord = spec.defaultKey or "",
            customized = isCustom,
        })
    end

    return out
end

local function shortAgentName(raw: any): string
    local s = string.lower(tostring(raw or ""))
    if string.find(s, "omp", 1, true) then return "omp" end
    local base = string.match(tostring(raw or "agent"), "([^/\\]+)$") or "agent"
    return string.sub(base, 1, 18)
end

local function trimStr(s: any): string
    local t = string.gsub(tostring(s or ""), "^%s+", "")
    return (string.gsub(t, "%s+$", ""))
end

local function isGenericAgentTitle(s: string): boolean
    if s == "" then return true end
    local low = string.lower(s)
    if low == "omp" or low == "omp.exe" or low == "agent" or low == "shell" or low == "terminal" or low == "pwsh" or low == "powershell" or low == "cmd" or low == "bash" or low == "zsh" then
        return true
    end

    if string.find(s, "^Prism") or string.find(s, "^AI Hub") then
        return true
    end

    return false
end

local function cleanAgentTitle(raw: string): string
    local s = trimStr(raw)
    s = string.gsub(s, "^[Oo][Mm][Pp]%s*[·:%-—]+%s*", "")
    s = trimStr(s)
    if isGenericAgentTitle(s) then
        return ""
    end

    return s
end

local function folderNameOf(cwd: string): string
    local norm = normalizeSep(cwd)
    if norm == "" then return "" end
    return string.match(norm, "([^/]+)$") or ""
end

local function resolveAgentLabel(tabName: string, paneTitle: string, tabTitle: string, cwd: string, cmd: string, paneId: number): string
    local tn = trimStr(tabName)
    if tn ~= "" and not string.find(tn, "^Prism") then
        return tn
    end

    local pt = cleanAgentTitle(paneTitle)
    if pt ~= "" then
        return pt
    end

    local tt = cleanAgentTitle(tabTitle)
    if tt ~= "" then
        return tt
    end

    local fn = folderNameOf(cwd)
    if fn ~= "" then
        return fn
    end

    return cmd .. " #" .. tostring(paneId)
end

local function collectTernAgents(cx: WindowCx): { any }
    local out: { any } = {}
    local seen: { [number]: boolean } = {}
    local paneById: { [number]: any } = {}
    local tabById: { [number]: any } = {}

    local tok, tabs = pcall(function() return cx.session:tabs() end)
    if tok and type(tabs) == "table" then
        for _, t in tabs do
            if type(t) == "table" and t.id then
                tabById[t.id] = t
            end
        end
    end

    local pok, panes = pcall(function() return cx.session:panes() end)
    if pok and type(panes) == "table" then
        for _, p in panes do
            if type(p) == "table" and p.pane then
                paneById[p.pane] = p
            end
        end
    end

    local function tabInfoFor(paneId: number, pInfo: any): (string, string)
        local tid = if type(pInfo) == "table" then pInfo.tab else nil
        if tid == nil then
            local okT, found = pcall(function() return cx.session:tab_of(paneId) end)
            if okT then tid = found end
        end

        local t = if tid then tabById[tid] else nil
        if type(t) == "table" then
            return tostring(t.name or ""), tostring(t.title or "")
        end

        return "", ""
    end

    local ok, list = pcall(function() return cx.agents:list() end)
    if ok and type(list) == "table" then
        for _, a in list do
            if type(a) == "table" and a.pane then
                local rawCmd = string.lower(tostring(a.command or ""))
                if not string.find(rawCmd, " login", 1, true) then
                    seen[a.pane] = true
                    local pInfo = paneById[a.pane]
                    local cmd = shortAgentName(a.command or "omp")
                    local cwd = tostring(a.cwd or (pInfo and pInfo.cwd) or "")
                    local paneTitle = tostring(pInfo and pInfo.title or "")
                    local tabName, tabTitle = tabInfoFor(a.pane, pInfo)
                    local label = resolveAgentLabel(tabName, paneTitle, tabTitle, cwd, cmd, a.pane)
                    local lastMsg = if type(a.last_message) == "string" then string.sub(a.last_message, 1, 600) else ""
                    table.insert(out, {
                        pane = a.pane,
                        command = cmd,
                        label = label,
                        tabName = tabName,
                        paneTitle = paneTitle,
                        folder = folderNameOf(cwd),
                        model = if type(a.model) == "string" then a.model else "",
                        lastMessage = lastMsg,
                        cwd = cwd,
                        state = tostring(a.state or "idle"),
                        focused = pInfo and pInfo.focused == true or false,
                    })
                end
            end
        end
    end

    if pok and type(panes) == "table" then
        for _, p in panes do
            if type(p) == "table" and p.pane and not seen[p.pane] then
                local title = tostring(p.title or "")
                local rawProg = string.lower(tostring(p.program or title))
                if not string.find(title, "^Prism") and not string.find(title, "^AI Hub") and not string.find(rawProg, " login", 1, true) then
                    local matched: string? = nil
                    if string.find(rawProg, "omp", 1, true) then
                        matched = "omp"
                    end

                    if matched then
                        seen[p.pane] = true
                        local cwd = tostring(p.cwd or "")
                        local tabName, tabTitle = tabInfoFor(p.pane, p)
                        local label = resolveAgentLabel(tabName, title, tabTitle, cwd, matched, p.pane)
                        table.insert(out, {
                            pane = p.pane,
                            command = matched,
                            label = label,
                            tabName = tabName,
                            paneTitle = title,
                            folder = folderNameOf(cwd),
                            model = "",
                            lastMessage = "",
                            cwd = cwd,
                            state = if p.busy then "working" else "idle",
                            focused = p.focused == true,
                        })
                    end
                end
            end
        end
    end

    local counts: { [string]: number } = {}
    for _, item in out do
        local k = tostring(item.label or "")
        counts[k] = (counts[k] or 0) + 1
    end

    local seenIdx: { [string]: number } = {}
    for _, item in out do
        local k = tostring(item.label or "")
        if (counts[k] or 0) > 1 then
            seenIdx[k] = (seenIdx[k] or 0) + 1
            item.label = k .. " (" .. tostring(seenIdx[k]) .. ")"
        end
    end

    return out
end

local disasmPrefix = "disassembler"

local function collectTernDisasm(cx: WindowCx): { [string]: any }
    local out: { [string]: any } = {
        backend = "auto",
        open_executables = true,
        share_agent_store = true,
        split_pseudocode = true,
        show_bytes = false,
        demangle_names = true,
    }
    local ok, all = pcall(function() return cx.settings:list() end)
    if not ok or type(all) ~= "table" then
        return out
    end

    for k, v in all do
        if type(k) == "string" then
            local pfx, field = string.match(k, "^([^%.]+)%.([a-z_]+)$")
            if pfx and (field == "open_executables" or field == "share_agent_store" or field == "split_pseudocode" or field == "show_bytes" or field == "demangle_names" or (field == "backend" and (pfx == "disassembler" or pfx == "disasm"))) then
                disasmPrefix = pfx
                if v ~= tern.json.null then
                    out[field] = v
                end
            end
        end
    end

    out.prefix = disasmPrefix
    return out
end

local PANE_MENU_CMDS = {
    "split_right",
    "split_down",
    "pip",
    "zoom",
    "move_pane_to_tab",
    "move_pane_to_session",
    "move_pane_to_window",
    "park_pane",
    "close_pane",
    "copy_pane_id",
}

local function collectPaneMeta(cx: WindowCx): (any, { [string]: any })
    local cmds: { [string]: { available: boolean, key: string } } = {}
    for _, id in PANE_MENU_CMDS do
        local okD, desc = pcall(function() return cx.actions:describe(id) end)
        if okD and type(desc) == "table" then
            local k = ""
            if type(desc.keys) == "table" and type(desc.keys[1]) == "string" then
                k = desc.keys[1]
            end

            cmds[id] = { available = desc.available ~= false, key = k }
        end
    end

    local tabsById: { [number]: any } = {}
    local okT, tabs = pcall(function() return cx.session:tabs() end)
    if okT and type(tabs) == "table" then
        for _, t in tabs do
            if type(t) == "table" and t.id then
                tabsById[t.id] = t
            end
        end
    end

    local byPane: { [string]: any } = {}
    local firstMeta: any = { os = tern.runtime.os, multi = false, zoomed = false, floating = false, cmds = cmds }
    local okP, panes = pcall(function() return cx.session:panes() end)
    if okP and type(panes) == "table" then
        for _, p in panes do
            if type(p) == "table" and p.pane and (p.block == BLOCK_KIND or string.find(p.title or "", "^Prism")) then
                local tabId = p.tab
                if tabId == nil then
                    local okTab, tid = pcall(function() return cx.session:tab_of(p.pane) end)
                    if okTab then tabId = tid end
                end

                local tInfo = if tabId then tabsById[tabId] else nil
                local multi = if tInfo and tonumber(tInfo.panes) then (tonumber(tInfo.panes) :: number) > 1 else false
                local zoomed = false
                if tabId then
                    local okL, lay = pcall(function() return cx.session:layout(tabId) end)
                    if okL and type(lay) == "table" and lay.zoomed == true then
                        zoomed = true
                    end
                end

                local entry = {
                    pane = p.pane,
                    os = tern.runtime.os,
                    multi = multi,
                    zoomed = zoomed,
                    floating = p.floating == true,
                    focused = p.focused == true,
                    cmds = cmds,
                }
                byPane[tostring(p.pane)] = entry
                if firstMeta.pane == nil then
                    firstMeta = entry
                end
            end
        end
    end

    return firstMeta, byPane
end

local function syncMetaToHost(cx: WindowCx)
    lastAgents = collectTernAgents(cx)
    local kbs = collectKeybinds(cx)
    local td = collectTernDisasm(cx)
    local pMeta, pMetaByPane = collectPaneMeta(cx)
    lastDisasmBackend = tostring(td.backend or "auto")
    cx.hosts:send(nil, { action = "sync_window_meta", keybinds = kbs, ternAgents = lastAgents, ternDisasm = td, paneMeta = pMeta, paneMetaByPane = pMetaByPane })
end

local function findOpenHubPane(cx: WindowCx): (number?, boolean)
    local okP, panes = pcall(function() return cx.session:panes() end)
    if not okP or type(panes) ~= "table" then
        return nil, false
    end

    local parkedId: number? = nil
    for _, p in panes do
        if type(p) == "table" and p.pane and (p.block == BLOCK_KIND or string.find(p.title or "", "^Prism")) then
            if p.parked == true then
                if parkedId == nil then
                    parkedId = p.pane
                end
            else
                return p.pane, false
            end
        end
    end

    if parkedId ~= nil then
        return parkedId, true
    end

    return nil, false
end

local function findHubForTab(cx: WindowCx, tab: number?): (number?, boolean)
    local parkedId: number? = nil
    for _, p in cx.session:panes() do
        if isHubPane(p) then
            if p.parked == true then
                parkedId = parkedId or p.pane
            elseif tab ~= nil and p.tab == tab then
                return p.pane, false
            end
        end
    end

    return parkedId, parkedId ~= nil
end

local function openNativeHub(cx: WindowCx, tab: string, how: How?, notePath: string?, project: string?)
    local proj = project or currentProject(cx)
    syncMetaToHost(cx)

    local existing, isParked = findHubForTab(cx, activeTab(cx))
    if existing and (how == nil or how == "beside") then
        if isParked then
            pcall(function() cx.layout:unpark(existing) end)
            syncMetaToHost(cx)
        else
            cx.layout:focus(existing)
        end

        hubProjects[existing] = nil
        cx.hosts:send(nil, { action = "navigate", pane = existing, tab = tab, project = proj, notePath = notePath or "" })
        return
    end

    local args: { string } = { tab, proj }
    if notePath and notePath ~= "" then
        table.insert(args, notePath)
    end

    local pane = cx:new_block(BLOCK_KIND, args, how or "beside", { focus = true, ratio = 0.56 })
    if pane == nil then
        cx:toast("error", "Prism unavailable", "Reload plugins (tern plugin reload prism).")
    end
end

local function updateSidebarModel()
    if not sidebarOpen then
        return
    end

    local m: { [string]: any } = {}
    for k, v in lastSummary do m[k] = v end
    m.ternAgents = lastAgents
    pcall(tern.ui.update, "prism-sidebar", m)
end

local function runQuickAgent(cx: WindowCx)
    local rawCwd = focusedCwd(cx)
    local proj = resolveProjectRoot(rawCwd)
    cx:prompt({
        placeholder = "Prompt for background agent (auto-routed & Vault-scoped)…",
        icon = "prism",
        action = "launch",
    }):next(function(text, _err, cx2)
        if not text or text == "" or not cx2 then
            return
        end

        cx2:toast("info", "Launching agent…", text)
        cx2.hosts:send(nil, { action = "quick_run", prompt = text, category = "auto", project = proj, cwd = rawCwd }):next(function(res, _e, cx3)
            if not cx3 then return end
            if type(res) == "table" and res.ok then
                cx3:toast("success", "Agent started", "Open Swarm Studio (Alt+Shift+A) to watch live.")
            else
                cx3:toast("error", "Launch failed", tostring(type(res) == "table" and res.error or "Error"))
            end
        end)
    end)
end

local function runQuickVaultSearch(cx: WindowCx)
    local notes = if type(lastSummary.recentNotes) == "table" then lastSummary.recentNotes else {}
    if #notes == 0 then
        openNativeHub(cx, "vault", "beside")
        return
    end

    local items: { PickItem } = {}
    for _, n in notes do
        table.insert(items, {
            id = tostring(n.path),
            label = tostring(n.title or n.path),
            detail = tostring(n.path),
        })
    end

    cx:pick({
        items = items,
        placeholder = "Open Vault doc in " .. tostring(lastSummary.projectName or "this project") .. "…",
        icon = "file",
        action = "open",
    }):next(function(choice, _err, cx2)
        if not choice or not cx2 then
            return
        end

        openNativeHub(cx2, "vault", "beside", tostring(choice.id))
    end)
end

local function toggleSidebar(cx: WindowCx)
    if sidebarOpen then
        sidebarOpen = false
        pcall(tern.ui.unmount, "prism-sidebar")
        cx:toast("info", "Prism sidebar hidden")
        return
    end

    sidebarOpen = true
    syncMetaToHost(cx)
    local m: { [string]: any } = {}
    for k, v in lastSummary do m[k] = v end
    m.ternAgents = lastAgents
    local ok, err = pcall(tern.ui.mount, "prism-sidebar", {
        ui = "sidebar",
        slot = "sidebar.panel",
        model = m,
        event = function(ev, cx2)
            if ev.key == "open_tab" then
                openNativeHub(cx2, ev.value, "beside")
            elseif ev.key == "open_note" then
                openNativeHub(cx2, "vault", "beside", ev.value)
            elseif ev.key == "focus_pane" then
                local pid = tonumber(ev.value)
                if pid then cx2.layout:focus(pid) end
            elseif ev.key == "quick_run" then
                runQuickAgent(cx2)
            elseif ev.key == "quick_vault" then
                runQuickVaultSearch(cx2)
            end
        end,
        closed = function()
            sidebarOpen = false
        end,
    })
    if not ok then
        sidebarOpen = false
        cx:toast("warning", "Sidebar panel", tostring(err))
    else
        cx:toast("info", "Prism sidebar mounted", "If Tern's sidebar is hidden, press Ctrl+Shift+\\ (Side Tabs).")
    end
end

for _, spec in COMMAND_SPECS do
    tern.command({
        id = spec.id,
        title = spec.title,
        description = spec.desc,
        icon = "prism",
        group = "Prism",
        keys = if spec.defaultKey then { spec.defaultKey } else nil,
        run = function(cx)
            if spec.id == "toggle_sidebar" then
                toggleSidebar(cx)
            elseif spec.id == "quick_run" then
                runQuickAgent(cx)
            elseif spec.id == "quick_vault" then
                runQuickVaultSearch(cx)
            else
                openNativeHub(cx, spec.tab or "swarm", spec.how or "beside")
            end
        end,
    })
end

tern.command({
    id = "restart_backend",
    title = "Prism: Restart Background Engine",
    description = "Restart the private stdio Prism engine",
    icon = "prism",
    group = "Prism",
    run = function(cx)
        cx.hosts:send(nil, { action = "restart_rpc" }):next(function(_r, err, cx2)
            if not cx2 then return end
            if err then cx2:toast("error", "Restart failed", tostring(err)) else cx2:toast("info", "Prism engine restarted") end
        end)
    end,
})

local function executeWinRequest(cx: WindowCx, req: any)
    local act = tostring(req.action or "")
    local payload = tostring(req.payload or "")

    if act == "focus_pane" then
        local pid = tonumber(payload)
        if pid then
            pcall(function() cx.layout:focus(pid) end)
        end
    elseif act == "pane_cmd" then
        local paneStr, cmd = string.match(payload, "^([^|]+)|(.*)$")
        if not cmd then
            cmd = payload
        end

        local pid = tonumber(paneStr)
        if pid and cx.session:focused() ~= pid then
            pcall(function() cx.layout:focus(pid) end)
        end

        if cmd == "focus_self" then
            if pid then
                pcall(function() cx.layout:focus(pid) end)
            end
        elseif cmd == "toggle_sidebar" then
            toggleSidebar(cx)
        elseif cmd == "quick_run" then
            runQuickAgent(cx)
        elseif cmd == "quick_vault" then
            runQuickVaultSearch(cx)
        elseif cmd == "split_right" then
            local okS = if pid then pcall(function() cx.layout:split(pid, "right") end) else false
            if not okS then
                pcall(function() cx:command("split_right") end)
            end
        elseif cmd == "split_down" then
            local okS = if pid then pcall(function() cx.layout:split(pid, "down") end) else false
            if not okS then
                pcall(function() cx:command("split_down") end)
            end
        elseif cmd == "park_pane" then
            local okP = if pid then pcall(function() cx.layout:park(pid) end) else false
            if not okP then
                pcall(function() cx:command("park_pane") end)
            end
        elseif cmd == "close_pane" then
            local okC = if pid then pcall(function() cx.layout:close(pid) end) else false
            if not okC then
                pcall(function() cx:command("close_pane") end)
            end
        elseif cmd == "pip" and pid then
            local okP, pinfo = pcall(function() return cx.session:pane(pid) end)
            if okP and type(pinfo) == "table" and pinfo.floating == true then
                local okD = pcall(function() cx.layout:dock(pid) end)
                if not okD then
                    pcall(function() cx:command("pip") end)
                end
            else
                local okF = pcall(function() cx:command("pip") end)
                if not okF then
                    pcall(function() cx.layout:float(pid) end)
                end
            end
        elseif string.sub(cmd, 1, 9) == "pip_dock:" and pid then
            local dir = string.sub(cmd, 10)
            local okD = pcall(function() cx.layout:dock(pid, nil, dir :: any) end)
            if not okD then
                pcall(function() cx:command(cmd) end)
            end
        elseif string.sub(cmd, 1, 11) == "pip_corner:" and pid then
            local corner = string.sub(cmd, 12)
            local okC = pcall(function() cx.layout:float(pid, nil, corner :: any) end)
            if not okC then
                pcall(function() cx:command(cmd) end)
            end
        elseif cmd == "move_pane_to_tab" then
            local okM = pcall(function() cx:command("move_pane_to_tab") end)
            if not okM and pid then
                pcall(function() cx.layout:move_to_new_tab(pid) end)
            end
        elseif cmd and cmd ~= "" then
            local okCmd, errCmd = pcall(function() cx:command(cmd) end)
            if not okCmd then
                local okAct, errAct = pcall(function() cx:action(cmd) end)
                if not okAct then
                    tern.log.warn("pane_cmd failed:", cmd, tostring(errCmd), tostring(errAct))
                end
            end
        end

        lastMetaSyncAt = tern.now()
        syncMetaToHost(cx)
    elseif act == "open_tern_settings" then
        pcall(function() cx:command("preferences") end)
    elseif act == "open_disasm_file" then
        if payload ~= "" then
            local baseName = string.match(payload, "([^/\\]+)$") or payload
            local okOpen, errOpen = pcall(function()
                cx:open(payload, "beside")
            end)
            if okOpen then
                cx:toast("info", "Tern Disassembler", "Opening " .. baseName)
            else
                cx:toast("error", "Open failed", tostring(errOpen))
            end
        end
    elseif act == "set_tern_disasm" then
        local field, rawVal = string.match(payload, "^([^|]+)|(.*)$")
        if field and field ~= "" then
            local val: any = rawVal
            if rawVal == "true" then val = true elseif rawVal == "false" then val = false end
            local key = disasmPrefix .. "." .. field
            local okSet, errSet = pcall(function() cx.settings:set(key, val) end)
            if okSet then
                cx:toast("success", "Disassembler", field .. " → " .. tostring(rawVal))
            else
                local alt = if disasmPrefix == "disassembler" then "disasm" else "disassembler"
                local ok2 = pcall(function() cx.settings:set(alt .. "." .. field, val) end)
                if ok2 then
                    disasmPrefix = alt
                    cx:toast("success", "Disassembler", field .. " → " .. tostring(rawVal))
                else
                    tern.log.warn("set_tern_disasm failed:", tostring(errSet))
                end
            end

            syncMetaToHost(cx)
        end
    elseif act == "rebind_key" then
        local cmdId, curChord = string.match(payload, "^([^|]+)|(.*)$")
        if not cmdId then
            cmdId = payload
            curChord = ""
            for _, kb in collectKeybinds(cx) do
                if kb.id == cmdId then
                    curChord = tostring(kb.chord or "")
                    break
                end
            end
        end

        if not cmdId or cmdId == "" then return end
        local actionName = "plugin.prism." .. cmdId
        cx:prompt({
            value = curChord or "",
            placeholder = "Type chord, e.g. alt+shift+g or ctrl+shift+k",
            icon = "prism",
            action = "bind",
        }):next(function(newChord, _err, cx2)
            if not newChord or newChord == "" or not cx2 then return end
            if curChord and curChord ~= "" and curChord ~= newChord then
                pcall(function() cx2.settings:reset(curChord) end)
            end

            local bok, berr = pcall(function() cx2.settings:bind(newChord, actionName) end)
            if bok then
                cx2:toast("success", "Keybind updated", cmdId .. " → " .. newChord)
            else
                cx2:toast("error", "Invalid shortcut", tostring(berr))
            end

            syncMetaToHost(cx2)
        end)
    elseif act == "unbind_key" then
        local cmdId, curChord = string.match(payload, "^([^|]+)|(.*)$")
        if not cmdId then
            cmdId = payload
            curChord = ""
            for _, kb in collectKeybinds(cx) do
                if kb.id == cmdId then
                    curChord = tostring(kb.chord or "")
                    break
                end
            end
        end

        if curChord and curChord ~= "" then
            pcall(function() cx.settings:unbind(curChord) end)
            cx:toast("info", "Unbound", tostring(cmdId))
            syncMetaToHost(cx)
        end
    elseif act == "reset_key" then
        local cmdId, curChord, defChord = string.match(payload, "^([^|]+)|([^|]*)|(.*)$")
        if not cmdId then
            cmdId = payload
            curChord = ""
            defChord = ""
            for _, kb in collectKeybinds(cx) do
                if kb.id == cmdId then
                    curChord = tostring(kb.chord or "")
                    defChord = tostring(kb.defaultChord or "")
                    break
                end
            end
        end

        if curChord and curChord ~= "" then
            pcall(function() cx.settings:reset(curChord) end)
        end

        if defChord and defChord ~= "" then
            pcall(function() cx.settings:reset(defChord) end)
        end

        cx:toast("info", "Keybind reset", tostring(cmdId) .. " → " .. tostring(defChord))
        syncMetaToHost(cx)
    end
end

local function applyWinReqList(cx: WindowCx, items: any)
    if type(items) ~= "table" then
        return
    end

    local todo: { any } = {}
    for _, item in items do
        if type(item) == "table" and tonumber(item.seq) then
            local s = tonumber(item.seq) :: number
            if s > lastWinReqSeq then
                table.insert(todo, item)
            end
        end
    end

    table.sort(todo, function(a, b)
        return (tonumber(a.seq) or 0) < (tonumber(b.seq) or 0)
    end)

    for _, item in todo do
        local s = tonumber(item.seq) :: number
        if s > lastWinReqSeq then
            lastWinReqSeq = s
            local source = tonumber(item.pane)
            if source == nil or cx.session:pane(source) ~= nil then
                pcall(executeWinRequest, cx, item)
            end
        end
    end
end

local function processWinRequests(cx: WindowCx)
    local okQ, q = pcall(tern.kv.get, "win_req_q")
    if okQ and type(q) == "table" and #q > 0 then
        applyWinReqList(cx, q)
        return
    end

    local ok, req = pcall(tern.kv.get, "win_req")
    if ok and type(req) == "table" and tonumber(req.seq) then
        applyWinReqList(cx, { req })
    end
end

tern.files.button({
    id = "open_prism",
    title = "Open Prism",
    icon = "prism",
    run = function(files, cx)
        local root = tostring(files and files.root or "")
        openNativeHub(cx, "swarm", "beside", nil, if root ~= "" then resolveProjectRoot(root) else nil)
    end,
})

local function pollWindow(cx: WindowCx?)
    local delay = 3500
    if cx then
        local okH, hubPane = pcall(findOpenHubPane, cx)
        local hasHub = okH and hubPane ~= nil
        delay = if hasHub then 50 else 1500
        pcall(processWinRequests, cx)

        local now = tern.now()
        if hasHub and (now - lastHostDrainAt) >= 220 then
            lastHostDrainAt = now
            pcall(function()
                cx.hosts:send(nil, { action = "drain_win_reqs", after = lastWinReqSeq }, { timeout_ms = 1200 }):next(function(res, _err, cx2)
                    if cx2 and type(res) == "table" and type(res.reqs) == "table" and #res.reqs > 0 then
                        applyWinReqList(cx2, res.reqs)
                    end
                end)
            end)
        end

        local due = (now - lastMetaSyncAt) >= 2500
        if due then
            lastMetaSyncAt = now
            pcall(function()
                local proj = currentProject(cx)
                if proj ~= lastCwd or hasHub or sidebarOpen then
                    lastCwd = proj
                    syncMetaToHost(cx)
                    syncHubProjects(cx)
                    cx.hosts:send(nil, { action = "summary", project = proj }):next(function(data)
                        if type(data) == "table" then
                            lastSummary = data
                            updateSidebarModel()
                            tern.chrome.refresh()
                        end
                    end)
                end
            end)
        end
    end

    tern.timer(delay, pollWindow)
end

tern.on("float_moved", function(_ev, cx)
    if findOpenHubPane(cx) ~= nil then
        lastMetaSyncAt = tern.now()
        syncMetaToHost(cx)
    end
end)

tern.on("zoom_changed", function(_ev, cx)
    if findOpenHubPane(cx) ~= nil then
        lastMetaSyncAt = tern.now()
        syncMetaToHost(cx)
    end
end)

tern.on("pane_created", function(_ev, cx)
    if findOpenHubPane(cx) ~= nil then
        lastMetaSyncAt = tern.now()
        syncMetaToHost(cx)
    end
end)

tern.on("pane_closed", function(ev, cx)
    hubProjects[ev.pane] = nil
    if findOpenHubPane(cx) ~= nil then
        lastMetaSyncAt = tern.now()
        syncMetaToHost(cx)
    end
end)

tern.on("focus", function(ev, cx)
    local info = cx.session:pane(ev.pane)
    if info and not isHubPane(info) then
        lastPaneByTab[ev.tab] = ev.pane
    end

    syncHubProjects(cx)
    local proj = currentProject(cx)
    if proj ~= lastCwd then
        lastCwd = proj
        syncMetaToHost(cx)
        cx.hosts:send(nil, { action = "summary", project = proj }):next(function(data)
            if type(data) == "table" then
                lastSummary = data
                updateSidebarModel()
                tern.chrome.refresh()
            end
        end)
    end
end)

local function plural(n: number, one: string, many: string): string
    return tostring(n) .. " " .. (if n == 1 then one else many)
end

local function disasmLabel(backend: string): string
    local b = string.lower(backend)
    if b == "ida" then return "IDA Pro" end
    if b == "ghidra" then return "Ghidra" end
    if b == "binja" or b == "binaryninja" then return "Binary Ninja" end
    if b == "static" then return "Static" end
    return "Auto"
end

tern.chrome.widget("hub", {
    name = "Prism",
    description = "Project Swarm & Vault status with quick jump controls",
    icon = "prism",
    styles = { "text", "ring", "bar" },
    render = function(_pane)
        local active = tonumber(lastSummary.activeRuns) or 0
        local total = tonumber(lastSummary.totalRuns) or 0
        local docs = tonumber(lastSummary.noteCount) or 0
        local proj = tostring(lastSummary.projectName or "")
        if proj == "" then proj = "Project" end
        local providers = tonumber(lastSummary.readyProvidersCount) or 0
        local routes = tonumber(lastSummary.routesCount) or 22
        local mcps = tonumber(lastSummary.mcpsCount) or 0
        local notes = tonumber(lastSummary.notesCount) or 0

        local barText = "Prism"
        if active > 0 then
            barText = if docs > 0 then (tostring(active) .. " live · " .. plural(docs, "doc", "docs")) else ("Prism · " .. tostring(active) .. " live")
        elseif docs > 0 then
            barText = "Prism · " .. plural(docs, "doc", "docs")
        end

        local card: { WidgetCardRow } = {
            {
                id = "tab",
                tabs = true,
                actions = {
                    { id = "project", label = "Project", selected = widgetTab == "project" },
                    { id = "global", label = "Global", selected = widgetTab == "global" },
                },
            },
        }

        if widgetTab == "global" then
            table.insert(card, { heading = true, text = "Workspace", label = "All projects" })
            table.insert(card, {
                id = "providers",
                label = "Providers",
                text = if providers > 0 then plural(providers, "OMP account", "OMP accounts") else "OMP linked",
                actions = { { id = "providers", label = "Open" } },
            })
            table.insert(card, {
                id = "routing",
                label = "Routing",
                text = plural(routes, "route", "routes"),
                actions = { { id = "routing", label = "Edit" } },
            })
            table.insert(card, {
                id = "disassembler",
                label = "Disassembler",
                text = disasmLabel(lastDisasmBackend),
                actions = { { id = "disassembler", label = "Open" } },
            })
            table.insert(card, {
                id = "mcps",
                label = "MCPs",
                text = if mcps > 0 then plural(mcps, "server", "servers") else "None",
                tone = if mcps > 0 then nil else "muted",
                actions = { { id = "mcps", label = "Open" } },
            })
            table.insert(card, {
                id = "notes",
                label = "Notes",
                text = if notes > 0 then plural(notes, "active note", "active notes") else "None",
                tone = if notes > 0 then nil else "muted",
                actions = { { id = "notes", label = "Edit" } },
            })
            table.insert(card, {
                id = "settings",
                label = "Prism",
                text = "v1.1.0",
                tone = "muted",
                actions = {
                    { id = "settings", label = "Settings" },
                    { id = "share", label = "Share" },
                },
            })
        else
            table.insert(card, { heading = true, text = "This project", label = proj })
            table.insert(card, {
                id = "swarm",
                label = "Swarm",
                text = if active > 0 then (tostring(active) .. " live · " .. plural(total, "run", "runs")) else ("Idle · " .. plural(total, "run", "runs")),
                tone = if active > 0 then "accent" else "muted",
                actions = { { id = "swarm", label = "Open" } },
            })
            if type(lastSummary.recentRuns) == "table" and #lastSummary.recentRuns > 0 then
                local top = lastSummary.recentRuns[1]
                if type(top) == "table" and tostring(top.status or "") == "running" then
                    local cat = tostring(top.category or "agent")
                    local mod = tostring(top.model or "")
                    table.insert(card, {
                        label = "Active",
                        text = if mod ~= "" then (cat .. " · " .. mod) else cat,
                        tone = "accent",
                    })
                end
            end
            table.insert(card, {
                id = "vault",
                label = "Vault",
                text = plural(docs, "doc", "docs"),
                actions = {
                    { id = "vault", label = "Open" },
                    { id = "quick_vault", label = "Search" },
                },
            })
            if #lastAgents > 0 then
                table.insert(card, {
                    id = "agents",
                    label = "Panes",
                    text = plural(#lastAgents, "agent pane", "agent panes"),
                    tone = "ok",
                    actions = { { id = "focus_agent", label = "Focus" } },
                })
            end
            table.insert(card, {
                id = "quick",
                label = "Quick",
                text = "",
                actions = {
                    { id = "quick_run", label = "Run agent" },
                    { id = "usage", label = "Usage" },
                    { id = "sidebar", label = "Sidebar" },
                },
            })
        end

        return {
            text = barText,
            tone = if active > 0 then "accent" else nil,
            value = if active > 0 then math.min(1, active / 4) else 0,
            command = "plugin.prism.open",
            card = card,
        }
    end,
})

tern.chrome.status(function(_pane)
    local active = tonumber(lastSummary.activeRuns) or 0
    return {
        {
            text = if active > 0 then (tostring(active) .. " Prism live") else "Prism",
            icon = "prism",
            tone = if active > 0 then "accent" else "muted",
            command = "plugin.prism.open",
        },
    }
end)

tern.on("widget_action", function(ev, cx)
    if ev.widget ~= "hub" then return false end
    if ev.row == "tab" then
        widgetTab = if ev.act == "global" then "global" else "project"
        tern.chrome.refresh()
        return true
    elseif ev.act == "sidebar" then
        toggleSidebar(cx)
        return true
    elseif ev.act == "quick_run" then
        runQuickAgent(cx)
        return true
    elseif ev.act == "focus_agent" then
        if #lastAgents > 0 and lastAgents[1].pane then
            pcall(function() cx.layout:focus(lastAgents[1].pane) end)
        end
        return true
    elseif ev.act == "quick_vault" then
        runQuickVaultSearch(cx)
        return true
    end

    openNativeHub(cx, ev.act, "beside")
    return true
end)

tern.carly.context(function(_cx)
    return string.format(
        "Prism v1.1.0 active (OMP-linked providers + Tern Disassembler): project=%s (%d vault docs, %d active agents, %d global routes). Use plugins['prism'].open(tab) to open native Prism.",
        tostring(lastSummary.projectName or "general"),
        tonumber(lastSummary.noteCount) or 0,
        tonumber(lastSummary.activeRuns) or 0,
        tonumber(lastSummary.routesCount) or 22
    )
end)

tern.carly.export("open", {
    sig = "open(tab?: string) -> boolean",
    doc = "Open the native Prism pane in Tern (tabs: swarm, vault, providers, routing, disassembler, mcps, notes, usage, settings, share).",
}, function(tab, cx)
    openNativeHub(cx, if type(tab) == "string" and tab ~= "" then tab else "swarm", "beside")
    return true
end)

tern.timer(400, pollWindow)
