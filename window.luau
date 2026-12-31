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
local VERSION = "0.3.0"
local LISTEN_MS = 120000
local SLOW_SYNC_MS = 30000
local MAX_PAUSE_MS = 30000

local sidebarOpen = false
local widgetTab = "project"
local lastProject = "general"
local lastSummary: any = {}
local lastEngine: any = { state = "starting" }
local lastAgents: { any } = {}
local ownAgentPanes: { number } = {}
local hubProjects: { [string]: string } = {}
local lastDisasmBackend = "auto"
local lastSidebarText = ""
local lastPaneByTab: { [number]: number } = {}
local rootByCwd: { [string]: string } = {}
local loginPanes: { [number]: boolean } = {}
local sentText: { [string]: string } = {}

local listenHost: any = nil
local listenRound = 0
local listenAt = 0
local listenPause = 1000
local requestSeq = 0
local statusVersion = 0
local syncTimer: TimerHandle? = nil
local syncDueAt = 0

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

local function findProjectRoot(cwd: string): string
    local norm = normalizeSep(cwd)
    local home = string.lower(homeDir())
    if norm == "" or norm == "~" or string.find(norm, "^%a:$") or string.lower(norm) == home then
        return "general"
    end

    local folder = norm
    for _ = 1, 10 do
        if string.lower(folder) == home then
            break
        end

        if tern.fs.exists(folder .. "/.git") then
            return folder
        end

        folder = parentDir(folder)
        if folder == "" then
            break
        end
    end

    return norm
end

local function resolveProjectRoot(cwd: string?): string
    if not cwd or cwd == "" then
        return ""
    end

    local known = rootByCwd[cwd]
    if not known then
        known = findProjectRoot(cwd)
        rootByCwd[cwd] = known
    end

    return known
end

local function isHubPane(pane: PaneInfo): boolean
    return pane.block == BLOCK_KIND
end

local function setsProject(pane: PaneInfo): boolean
    if isHubPane(pane) or not pane.cwd or pane.cwd == "" then
        return false
    end

    return pane.kind == "terminal" or pane.kind == "agent" or tern.fs.exists(resolveProjectRoot(pane.cwd) .. "/.git")
end

local function activeTab(cx: WindowCx): number?
    local focused = cx.session:focused()
    return if focused then cx.session:tab_of(focused) else nil
end

local function tabCwd(panes: { PaneInfo }, tab: number?): string
    local fallback = ""
    if tab == nil then
        return fallback
    end

    for _, pane in panes do
        if pane.tab == tab and setsProject(pane) then
            if pane.pane == lastPaneByTab[tab] then
                return pane.cwd :: string
            end

            if fallback == "" then
                fallback = pane.cwd :: string
            end
        end
    end

    return fallback
end

local function focusedCwd(cx: WindowCx): string
    local focused = cx.session:focused()
    local panes = cx.session:panes()
    for _, pane in panes do
        if pane.pane == focused and setsProject(pane) then
            return pane.cwd :: string
        end
    end

    return tabCwd(panes, activeTab(cx))
end

local function currentProject(cx: WindowCx): string
    local ownProject = hubProjects[tostring(cx.session:focused())]
    if ownProject then
        return ownProject
    end

    local project = resolveProjectRoot(focusedCwd(cx))
    if project ~= "" then
        return project
    end

    local tab = activeTab(cx)
    for _, pane in cx.session:panes() do
        local hubProject = hubProjects[tostring(pane.pane)]
        if hubProject and tab and pane.tab == tab then
            return hubProject
        end
    end

    return lastProject
end

local function firstChord(chords: { string }): string
    table.sort(chords, function(a, b)
        return #a < #b or (#a == #b and a < b)
    end)
    return chords[1] or ""
end

local function collectKeybinds(cx: WindowCx): { any }
    local chordsByAction: { [string]: { string } } = {}
    for chord, ids in cx.actions:keys() do
        for _, id in ids do
            chordsByAction[id] = chordsByAction[id] or {}
            table.insert(chordsByAction[id], chord)
        end
    end

    local overrides: { [string]: { string } } = {}
    for chord, action in cx.settings:keybinds() do
        for _, id in if type(action) == "table" then action else { action } do
            overrides[id] = overrides[id] or {}
            table.insert(overrides[id], chord)
        end
    end

    local rows: { any } = {}
    for _, spec in COMMAND_SPECS do
        local action = "plugin.prism." .. spec.id
        local custom = overrides[action]
        local chord = firstChord(custom or chordsByAction[action] or {})
        table.insert(rows, {
            id = spec.id,
            title = spec.title,
            chord = chord,
            defaultChord = spec.defaultKey or "",
            customized = custom ~= nil or chord == "",
        })
    end

    return rows
end

local function shownChord(cx: WindowCx, action: string): string
    local found, description = pcall(function()
        return cx.actions:describe(action)
    end)
    local chord = if found and type(description.keys) == "table" then description.keys[1] else nil
    if not chord then
        return ""
    end

    return (string.gsub(chord, "%a[%w_]*", function(word)
        return string.upper(string.sub(word, 1, 1)) .. string.sub(word, 2)
    end))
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
    local tabById: { [number]: TabInfo } = {}
    for _, tab in cx.session:tabs() do
        tabById[tab.id] = tab
    end

    local paneById: { [number]: PaneInfo } = {}
    for _, pane in cx.session:panes() do
        paneById[pane.pane] = pane
    end

    local rows: { any } = {}
    local names: { string } = {}
    local counts: { [string]: number } = {}
    for _, agent in cx.agents:list() do
        if not string.find(string.lower(agent.command or ""), " login", 1, true) then
            local pane = paneById[agent.pane]
            local tab = if pane and pane.tab then tabById[pane.tab] else nil
            local command = shortAgentName(agent.command or "omp")
            local cwd = if agent.cwd ~= "" or not pane then agent.cwd else pane.cwd or ""
            local tabName = if tab and tab.name then tab.name else ""
            local paneTitle = if pane then pane.title else ""
            local label = resolveAgentLabel(tabName, paneTitle, if tab then tab.title else "", cwd, command, agent.pane)
            local name = resolveProjectRoot(cwd) .. "\n" .. label
            counts[name] = (counts[name] or 0) + 1
            table.insert(names, name)
            table.insert(rows, {
                pane = agent.pane,
                command = command,
                label = label,
                tabName = tabName,
                paneTitle = paneTitle,
                folder = folderNameOf(cwd),
                model = agent.model or "",
                lastMessage = string.sub(agent.last_message or "", 1, 600),
                cwd = cwd,
                state = agent.state or "idle",
                focused = pane ~= nil and pane.focused == true,
            })
        end
    end

    local numbers: { [string]: number } = {}
    for index, row in rows do
        local name = names[index]
        if counts[name] > 1 then
            numbers[name] = (numbers[name] or 0) + 1
            row.label ..= " (" .. tostring(numbers[name]) .. ")"
        end
    end

    return rows
end

local function projectAgents(): { any }
    local found: { any } = {}
    for _, agent in lastAgents do
        if table.find(ownAgentPanes, agent.pane) then
            table.insert(found, agent)
        end
    end

    return found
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

local function collectPaneMeta(cx: WindowCx): { [string]: any }
    local panes = cx.session:panes()
    local byPane: { [string]: any } = {}
    local hubs: { PaneInfo } = {}
    for _, pane in panes do
        if isHubPane(pane) then
            table.insert(hubs, pane)
        end
    end

    if #hubs == 0 then
        return byPane
    end

    local commands: { [string]: { available: boolean, key: string } } = {}
    for _, id in PANE_MENU_CMDS do
        local found, description = pcall(function()
            return cx.actions:describe(id)
        end)
        if found then
            commands[id] = { available = description.available ~= false, key = (description.keys or {})[1] or "" }
        end
    end

    local panesInTab: { [number]: number } = {}
    for _, tab in cx.session:tabs() do
        panesInTab[tab.id] = tab.panes
    end

    local shownTab = activeTab(cx)
    for _, pane in hubs do
        local tab = pane.tab
        local layout = if tab then cx.session:layout(tab) else nil
        local zoomed = layout ~= nil and layout.zoomed
        local covered = layout ~= nil and layout.zoomed and layout.focus ~= pane.pane and pane.floating ~= true
        local project = resolveProjectRoot(tabCwd(panes, tab))
        byPane[tostring(pane.pane)] = {
            pane = pane.pane,
            os = tern.runtime.os,
            multi = tab ~= nil and (panesInTab[tab] or 1) > 1,
            zoomed = zoomed,
            floating = pane.floating == true,
            focused = pane.focused == true,
            visible = tab ~= nil and tab == shownTab and pane.parked ~= true and not covered,
            project = if project ~= "general" then project else "",
            cmds = commands,
        }
    end

    return byPane
end

local function summaryForSidebar(): { [string]: any }
    local model: { [string]: any } = {}
    for key, value in lastSummary do
        model[key] = value
    end

    model.ternAgents = projectAgents()
    model.engine = lastEngine
    return model
end

local function updateSidebar()
    if not sidebarOpen then
        return
    end

    local model = summaryForSidebar()
    local text = tern.json.encode(model)
    if text ~= lastSidebarText then
        lastSidebarText = text
        tern.ui.update("prism-sidebar", model)
    end
end

local function syncWindow(cx: WindowCx)
    lastProject = currentProject(cx)
    lastAgents = collectTernAgents(cx)
    local panes = collectPaneMeta(cx)
    local sections: { [string]: any } = { project = lastProject, panes = panes, agents = lastAgents }
    if next(panes) ~= nil then
        local disasmSettings = collectTernDisasm(cx)
        lastDisasmBackend = tostring(disasmSettings.backend or "auto")
        sections.keybinds = collectKeybinds(cx)
        sections.disasm = disasmSettings
    end

    local update: { [string]: any } = {}
    for name, value in sections do
        local text = tern.json.encode(value)
        if sentText[name] ~= text then
            sentText[name] = text
            update[name] = value
        end
    end

    if update.agents then
        updateSidebar()
        tern.chrome.refresh()
    end

    if next(update) == nil then
        return
    end

    update.action = "update"
    update.window = cx:window_key()
    cx.hosts:send(nil, update):next(function(_answer, err)
        if err then
            sentText = {}
        end
    end)
end

local function scheduleSync(delay: number)
    local dueAt = tern.now() + delay
    if syncTimer then
        if syncDueAt <= dueAt then
            return
        end

        syncTimer:cancel()
    end

    syncDueAt = dueAt
    syncTimer = tern.timer(delay, function(cx)
        syncTimer = nil
        if cx then
            syncWindow(cx)
        end
    end)
end

local function findHubForTab(cx: WindowCx, tab: number?, project: string): (number?, boolean)
    local parked: number? = nil
    for _, pane in cx.session:panes() do
        if isHubPane(pane) then
            if pane.parked == true then
                if hubProjects[tostring(pane.pane)] == project then
                    parked = parked or pane.pane
                end
            elseif tab ~= nil and pane.tab == tab then
                return pane.pane, false
            end
        end
    end

    return parked, parked ~= nil
end

local function openNativeHub(cx: WindowCx, tab: string, how: How?, notePath: string?, project: string?)
    local target = project or currentProject(cx)
    local existing, isParked = findHubForTab(cx, activeTab(cx), target)
    if existing and (how == nil or how == "beside") then
        if isParked then
            cx.layout:unpark(existing)
        else
            cx.layout:focus(existing)
        end

        scheduleSync(0)
        cx.hosts:send(nil, { action = "navigate", pane = existing, tab = tab, project = target, notePath = notePath or "" })
        return
    end

    local args: { string } = { tab, target }
    if notePath and notePath ~= "" then
        table.insert(args, notePath)
    end

    if cx:new_block(BLOCK_KIND, args, how or "beside", { focus = true, ratio = 0.56 }) == nil then
        cx:toast("error", "Prism could not open", "Run “Reload plugins” from the command palette and try again.")
    end
end

local function retryEngine(cx: WindowCx)
    cx.hosts:send(nil, { action = "restart_engine" }, { timeout_ms = 60000 }):next(function(answer, err, cx2)
        if not cx2 then
            return
        end

        if type(answer) == "table" and answer.ok then
            cx2:toast("success", "Prism engine is running")
        else
            local reason = if type(answer) == "table" then answer else {}
            cx2:toast("error", tostring(reason.error or err or "The Prism engine did not start"), reason.hint)
        end
    end)
end

local function runQuickAgent(cx: WindowCx)
    local project = currentProject(cx)
    local folder = focusedCwd(cx)
    local cwd = if folder ~= "" and resolveProjectRoot(folder) == project then folder else nil
    cx:prompt({
        placeholder = "What should the agent do?",
        icon = "prism",
        action = "launch",
    }):next(function(text, _err, cx2)
        if not text or not string.find(text, "%S") or not cx2 then
            return
        end

        cx2:toast("info", "Starting agent", text)
        cx2.hosts:send(nil, { action = "quick_run", prompt = text, category = "auto", project = project, cwd = cwd }, { timeout_ms = 150000 }):next(function(answer, err, cx3)
            if not cx3 then
                return
            end

            if type(answer) == "table" and answer.ok then
                local chord = shownChord(cx3, "plugin.prism.swarm")
                cx3:toast("success", "Agent started", "Open Swarm & Agents" .. (if chord ~= "" then " (" .. chord .. ")" else "") .. " to follow it.")
            else
                cx3:toast("error", "Agent not started", tostring((type(answer) == "table" and answer.error) or err or ""))
            end
        end)
    end)
end

local function askVault(cx: WindowCx, message: { [string]: any }, show: (data: any, cx: WindowCx) -> ())
    cx.hosts:send(nil, message, { timeout_ms = 60000 }):next(function(answer, err, cx2)
        if not cx2 then
            return
        end

        if type(answer) == "table" and answer.ok and type(answer.data) == "table" then
            show(answer.data, cx2)
        else
            local reason = if type(answer) == "table" then answer else {}
            cx2:toast("error", tostring(reason.error or err or "The vault could not be read"), reason.hint)
        end
    end)
end

local searchNoteText: (cx: WindowCx, project: string, query: string?) -> ()

local function showMatches(cx: WindowCx, project: string, query: string, matches: { any })
    local items: { PickItem } = {}
    for _, match in matches do
        local snippet = if type(match.snippets) == "table" and match.snippets[1] then tostring(match.snippets[1].text or "") else ""
        table.insert(items, { label = tostring(match.title or match.path) .. " · " .. tostring(match.path), detail = string.sub(string.gsub(snippet, "%s+", " "), 1, 160), path = match.path })
    end

    table.insert(items, { label = if #items == 0 then "No note contains “" .. query .. "”. Search again…" else "Search again…", icon = "search" })
    cx:pick({
        items = items,
        placeholder = tostring(#matches) .. (if #matches == 1 then " note matches “" else " notes match “") .. query .. "”",
        icon = "file",
        action = "open",
    }):next(function(choice, _err, cx2)
        if not choice or not cx2 then
            return
        end

        if choice.path then
            openNativeHub(cx2, "vault", "beside", choice.path, project)
        else
            searchNoteText(cx2, project, query)
        end
    end)
end

searchNoteText = function(cx: WindowCx, project: string, query: string?)
    cx:prompt({
        value = query,
        placeholder = "Words to find in this project's notes",
        icon = "search",
        action = "search",
    }):next(function(text, _err, cx2)
        if not text or not string.find(text, "%S") or not cx2 then
            return
        end

        askVault(cx2, { action = "vault_search", project = project, query = text }, function(data, cx3)
            showMatches(cx3, project, text, if type(data.matches) == "table" then data.matches else {})
        end)
    end)
end

local function noteLabel(note: any): string
    local label = tostring(note.title or note.path) .. " · " .. tostring(note.path)
    if type(note.tags) == "table" then
        for _, tag in note.tags do
            label ..= " #" .. tostring(tag)
        end
    end

    return label
end

local function runQuickVaultSearch(cx: WindowCx)
    local project = currentProject(cx)
    askVault(cx, { action = "vault_index", project = project }, function(data, cx2)
        local items: { PickItem } = { { label = "Search note text…", icon = "search" } }
        for _, note in data.notes do
            table.insert(items, { label = noteLabel(note), path = note.path })
        end

        cx2:pick({
            items = items,
            placeholder = "Open a note from " .. tostring(data.projectName or "this project"),
            icon = "file",
            action = "open",
        }):next(function(choice, _err, cx3)
            if not choice or not cx3 then
                return
            end

            if choice.path then
                openNativeHub(cx3, "vault", "beside", choice.path, project)
            else
                searchNoteText(cx3, project, nil)
            end
        end)
    end)
end

local function toggleSidebar(cx: WindowCx)
    if sidebarOpen then
        sidebarOpen = false
        tern.ui.unmount("prism-sidebar")
        cx:toast("info", "Prism sidebar hidden")
        return
    end

    local model = summaryForSidebar()
    local mounted, err = pcall(tern.ui.mount, "prism-sidebar", {
        ui = "sidebar",
        slot = "sidebar.panel",
        model = model,
        event = function(ev, cx2)
            if ev.key == "open_tab" then
                openNativeHub(cx2, ev.value, "beside")
            elseif ev.key == "open_note" then
                openNativeHub(cx2, "vault", "beside", ev.value)
            elseif ev.key == "focus_pane" then
                local pane = tonumber(ev.value)
                if pane then
                    cx2.layout:focus(pane)
                end
            elseif ev.key == "quick_run" then
                runQuickAgent(cx2)
            elseif ev.key == "quick_vault" then
                runQuickVaultSearch(cx2)
            elseif ev.key == "engine_retry" then
                retryEngine(cx2)
            end
        end,
        closed = function()
            sidebarOpen = false
        end,
    })
    if not mounted then
        cx:toast("error", "Prism sidebar could not open", tostring(err))
        return
    end

    sidebarOpen = true
    lastSidebarText = tern.json.encode(model)
    local chord = shownChord(cx, "toggle_sidebar")
    cx:toast("info", "Prism sidebar shown", if chord ~= "" then "If Tern's sidebar is hidden, press " .. chord .. "." else nil)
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
    description = "Stop the Prism engine and start it again",
    icon = "prism",
    group = "Prism",
    run = retryEngine,
})

local function errorText(raw: any): string
    local line = string.match(tostring(raw), "^([^\r\n]+)") or ""
    local message = string.gsub(line, "^.-%.luau:%d+: ", "")
    return (string.gsub(message, "^runtime error: ", ""))
end

local function runPaneCommand(cx: WindowCx, pane: number, command: string)
    if cx.session:focused() ~= pane then
        cx.layout:focus(pane)
    end

    if command == "focus_self" then
        return
    elseif command == "toggle_sidebar" then
        toggleSidebar(cx)
    elseif command == "quick_run" then
        runQuickAgent(cx)
    elseif command == "quick_vault" then
        runQuickVaultSearch(cx)
    elseif command == "split_right" then
        cx.layout:split(pane, "right")
    elseif command == "split_down" then
        cx.layout:split(pane, "down")
    elseif command == "park_pane" then
        cx.layout:park(pane)
    elseif command == "close_pane" then
        cx.layout:close(pane)
    elseif command == "pip" then
        local info = cx.session:pane(pane)
        if info and info.floating then
            cx.layout:dock(pane)
        else
            cx:command("pip")
        end
    elseif string.sub(command, 1, 9) == "pip_dock:" then
        cx.layout:dock(pane, nil, string.sub(command, 10) :: any)
    elseif string.sub(command, 1, 11) == "pip_corner:" then
        cx.layout:float(pane, nil, string.sub(command, 12) :: any)
    elseif command ~= "" then
        cx:action(command)
    end
end

local function currentKeybind(cx: WindowCx, id: string): any
    for _, row in collectKeybinds(cx) do
        if row.id == id then
            return row
        end
    end

    return { id = id, chord = "", defaultChord = "" }
end

local function agentLabel(pane: number): string
    for _, agent in lastAgents do
        if agent.pane == pane then
            return agent.label
        end
    end

    return "Pane " .. tostring(pane)
end

local function messageAgent(cx: WindowCx, pane: number, text: string): (boolean, string)
    local label = agentLabel(pane)
    local asked, result = pcall(function()
        return cx.agents:try_ask(pane, text)
    end)
    local problem = ""
    if not asked then
        problem = errorText(result)
    elseif result.status == "accepted" then
        cx:toast("success", "Message sent", label)
        return true, ""
    elseif result.status == "queued" then
        cx:toast("info", "Message waiting", label .. " gets it as soon as it is ready.")
        return true, ""
    elseif result.status == "busy" then
        problem = label .. " still has a message waiting. Try again in a moment."
    else
        problem = "The agent in " .. label .. " has ended."
    end

    cx:toast("warning", "Message not sent", problem)
    return false, problem
end

local function openPath(cx: WindowCx, path: string)
    if pcall(tern.fs.list, path) then
        cx:open(path)
    else
        cx:open(path, "beside")
    end
end

local function ompCommand(cx: WindowCx, arguments: string): string
    local shell = string.lower(tostring(cx.settings:get("shell") or ""))
    local program = string.match(shell, "([^/\\]+)$") or ""
    local usesCmd = tern.runtime.os == "windows" and (program == "cmd" or string.find(program, "^cmd%.exe") ~= nil)
    return (if usesCmd then "set NoDefaultCurrentDirectoryInExePath=1&&" else "") .. "omp" .. arguments
end

local requestHandlers: { [string]: (cx: WindowCx, payload: any, pane: number) -> () } = {}

function requestHandlers.focus_pane(cx, payload)
    local pane = tonumber(payload)
    if pane then
        cx.layout:focus(pane)
    end
end

function requestHandlers.pane_cmd(cx, payload, pane)
    runPaneCommand(cx, pane, payload)
end

function requestHandlers.message_agent(cx, payload, pane)
    local isSent, problem = messageAgent(cx, payload.pane, payload.text)
    cx.hosts:send(nil, { action = "pane_answer", pane = pane, ticket = payload.ticket, ok = isSent, message = problem })
end

function requestHandlers.interrupt_pane(cx, payload)
    local pane = tonumber(payload) or 0
    local stopped, reason = pcall(function()
        cx.agents:interrupt(pane)
    end)
    if stopped then
        cx:toast("info", "Interrupted", agentLabel(pane))
    else
        cx:toast("error", "Agent not interrupted", errorText(reason))
    end
end

function requestHandlers.open_omp(cx, payload, pane)
    if cx.layout:split(pane, "right", { command = ompCommand(cx, ""), cwd = payload.cwd }) == nil then
        cx:toast("error", "OMP could not open", "Its pane could not be created.")
    end
end

function requestHandlers.omp_login(cx, payload, pane)
    local command = ompCommand(cx, " login" .. (if payload.provider ~= "" then " " .. payload.provider else ""))
    local login = cx.layout:split(pane, "right", { command = command, cwd = payload.cwd })
    if login then
        loginPanes[login] = true
    else
        cx:toast("error", "Sign-in could not open", "Its pane could not be created.")
    end
end

function requestHandlers.open_path(cx, payload)
    openPath(cx, payload)
end

function requestHandlers.open_disasm_file(cx, payload)
    openPath(cx, payload)
end

function requestHandlers.open_tern_settings(cx)
    cx:command("preferences")
end

function requestHandlers.set_tern_disasm(cx, payload)
    local field, text = string.match(payload, "^([^|]+)|(.*)$")
    if not field then
        return
    end

    local value: any = text
    if text == "true" or text == "false" then
        value = text == "true"
    end

    local saved, reason = pcall(function()
        cx.settings:set(disasmPrefix .. "." .. field, value)
    end)
    if saved then
        cx:toast("success", "Disassembler", field .. " → " .. tostring(text))
    else
        cx:toast("error", "Setting not changed", errorText(reason))
    end
end

function requestHandlers.rebind_key(cx, payload)
    local id = string.match(payload, "^([^|]+)") or ""
    local bind = currentKeybind(cx, id)
    local chord = bind.chord
    cx:prompt({
        value = chord,
        placeholder = "Type a shortcut, for example alt+shift+g",
        icon = "prism",
        action = "bind",
    }):next(function(newChord, _err, cx2)
        if not newChord or newChord == "" or not cx2 then
            return
        end

        local bound, reason = pcall(function()
            cx2.settings:bind(newChord, "plugin.prism." .. id)
        end)
        if not bound then
            cx2:toast("error", "Shortcut not changed", errorText(reason))
            return
        end

        if chord ~= "" and chord ~= newChord then
            cx2.settings:reset(chord)
            if chord == bind.defaultChord then
                cx2.settings:unbind(chord)
            end
        end

        cx2:toast("success", "Shortcut changed", id .. " → " .. newChord)
        scheduleSync(100)
    end)
end

function requestHandlers.unbind_key(cx, payload)
    local id = string.match(payload, "^([^|]+)") or ""
    local chord = currentKeybind(cx, id).chord
    if chord ~= "" then
        cx.settings:unbind(chord)
        cx:toast("info", "Shortcut removed", id)
    end
end

function requestHandlers.reset_key(cx, payload)
    local id = string.match(payload, "^([^|]+)") or ""
    local bind = currentKeybind(cx, id)
    for _, chord in { bind.chord, bind.defaultChord } do
        if chord ~= "" then
            cx.settings:reset(chord)
        end
    end

    cx:toast("info", "Shortcut reset", id .. " → " .. bind.defaultChord)
end

local function runRequest(cx: WindowCx, request: any)
    local handler = requestHandlers[request.action]
    if not handler or cx.session:pane(request.pane) == nil then
        return
    end

    local done, reason = pcall(handler, cx, request.payload, request.pane)
    if not done then
        cx:toast("error", "Prism could not do that", errorText(reason))
    end
end

local function applyStatus(answer: any)
    statusVersion = answer.version
    local status = answer.status
    if tern.json.encode(status.hubs) ~= tern.json.encode(hubProjects) then
        hubProjects = status.hubs
        scheduleSync(0)
    end

    if status.project ~= lastProject then
        return
    end

    ownAgentPanes = status.agentPanes
    lastEngine = status.engine
    lastSummary = if type(status.summary) == "table" then status.summary else {}
    updateSidebar()
    tern.chrome.refresh()
end

local listen: (cx: WindowCx) -> ()

local function listenAfterPause(pause: number)
    local round = listenRound
    tern.timer(pause, function(cx)
        if cx and listenRound == round then
            syncWindow(cx)
            listen(cx)
        end
    end)
end

listen = function(cx: WindowCx)
    listenRound += 1
    listenAt = tern.now()
    listenHost = cx.hosts:current().id
    local round = listenRound
    local startedAt = listenAt
    cx.hosts:send(nil, { action = "listen", window = cx:window_key(), after = requestSeq, have = statusVersion }, { timeout_ms = LISTEN_MS }):next(function(answer, _err, cx2)
        if listenRound ~= round then
            return
        end

        if type(answer) ~= "table" or answer.resync or not cx2 then
            sentText = {}
            local timedOut = tern.now() - startedAt >= LISTEN_MS - 1000
            listenPause = if timedOut then 1000 else math.min(MAX_PAUSE_MS, listenPause * 2)
            listenAfterPause(listenPause)
            return
        end

        listenPause = 1000
        if answer.version then
            applyStatus(answer)
        end

        local requests: { any } = answer.requests
        if #requests > 0 then
            requestSeq = requests[#requests].seq
        end

        listen(cx2)
        for _, request in requests do
            runRequest(cx2, request)
        end

        if #requests > 0 then
            scheduleSync(100)
        end
    end)
end

local function slowSync(cx: WindowCx?)
    tern.timer(SLOW_SYNC_MS, slowSync)
    if not cx then
        return
    end

    rootByCwd = {}
    syncWindow(cx)
    if tern.now() - listenAt > LISTEN_MS + MAX_PAUSE_MS + SLOW_SYNC_MS then
        listen(cx)
    end
end

tern.files.button({
    id = "open_prism",
    title = "Open Prism",
    icon = "prism",
    run = function(files, cx)
        openNativeHub(cx, "swarm", "beside", nil, if files.root ~= "" then resolveProjectRoot(files.root) else nil)
    end,
})

for _, name in { "float_moved", "zoom_changed", "pane_created", "pane_closed", "tab_created", "tab_closed", "agent_state" } do
    tern.on(name, function()
        scheduleSync(80)
    end)
end

tern.on("pane_closed", function(ev, cx)
    if loginPanes[ev.pane] then
        loginPanes[ev.pane] = nil
        cx.hosts:send(nil, { action = "omp_login_closed" })
    end
end)

tern.on("cwd", function()
    scheduleSync(200)
end)

tern.on("title", function()
    scheduleSync(2000)
end)

tern.on("focus", function(ev, cx)
    local pane = cx.session:pane(ev.pane)
    if pane and setsProject(pane) then
        lastPaneByTab[ev.tab] = ev.pane
    end

    if cx.hosts:current().id ~= listenHost then
        sentText = {}
        syncWindow(cx)
        listen(cx)
    else
        scheduleSync(80)
    end
end)

local function plural(count: any, one: string, many: string): string
    local number = tonumber(count)
    if not number then
        return "Unknown"
    end

    return tostring(number) .. " " .. (if number == 1 then one else many)
end

local function disasmLabel(backend: string): string
    local names: { [string]: string } = { ida = "IDA Pro", ghidra = "Ghidra", binja = "Binary Ninja", binaryninja = "Binary Ninja", static = "Static" }
    return names[string.lower(backend)] or "Auto"
end

local function liveRuns(): number
    return if lastEngine.state == "ready" then tonumber(lastSummary.activeRuns) or 0 else 0
end

local function globalCard(card: { WidgetCardRow })
    table.insert(card, { heading = true, text = "Workspace", label = "All projects" })
    table.insert(card, { id = "providers", label = "Providers", text = plural(lastSummary.readyProvidersCount, "OMP account", "OMP accounts"), actions = { { id = "providers", label = "Open" } } })
    table.insert(card, { id = "routing", label = "Routing", text = plural(lastSummary.routesCount, "route", "routes"), actions = { { id = "routing", label = "Edit" } } })
    table.insert(card, { id = "disassembler", label = "Disassembler", text = disasmLabel(lastDisasmBackend), actions = { { id = "disassembler", label = "Open" } } })
    table.insert(card, { id = "mcps", label = "MCPs", text = plural(lastSummary.mcpsCount, "server", "servers"), actions = { { id = "mcps", label = "Open" } } })
    table.insert(card, { id = "notes", label = "Notes", text = plural(lastSummary.notesCount, "active note", "active notes"), actions = { { id = "notes", label = "Edit" } } })
    table.insert(card, { id = "settings", label = "Prism", text = "v" .. VERSION, tone = "muted", actions = { { id = "settings", label = "Settings" }, { id = "share", label = "Share" } } })
end

local function projectCard(card: { WidgetCardRow })
    local live = liveRuns()
    local runs = plural(lastSummary.totalRuns, "run", "runs")
    local runsText = if lastEngine.state ~= "ready" then runs else (if live > 0 then tostring(live) .. " live · " .. runs else "Idle · " .. runs)
    table.insert(card, { heading = true, text = "This project", label = tostring(lastSummary.projectName or folderNameOf(lastProject)) })
    table.insert(card, { id = "swarm", label = "Swarm", text = runsText, tone = if live > 0 then "accent" else "muted", actions = { { id = "swarm", label = "Open" } } })
    local newest = if live > 0 and type(lastSummary.recentRuns) == "table" then lastSummary.recentRuns[1] else nil
    if newest and newest.status == "running" then
        local model = tostring(newest.model or "")
        table.insert(card, { label = "Active", text = tostring(newest.category or "agent") .. (if model ~= "" then " · " .. model else ""), tone = "accent" })
    end

    table.insert(card, { id = "vault", label = "Vault", text = plural(lastSummary.noteCount, "doc", "docs"), actions = { { id = "vault", label = "Open" }, { id = "quick_vault", label = "Search" } } })
    local agentCount = #projectAgents()
    if agentCount > 0 then
        table.insert(card, { id = "agents", label = "Panes", text = plural(agentCount, "agent pane", "agent panes"), tone = "ok", actions = { { id = "focus_agent", label = "Focus" } } })
    end

    table.insert(card, { id = "quick", label = "Quick", text = "", actions = { { id = "quick_run", label = "Run agent" }, { id = "usage", label = "Usage" }, { id = "sidebar", label = "Sidebar" } } })
end

tern.chrome.widget("hub", {
    name = "Prism",
    description = "Project Swarm & Vault status with quick jump controls",
    icon = "prism",
    styles = { "text", "ring", "bar" },
    render = function(_pane)
        local live = liveRuns()
        local docs = tonumber(lastSummary.noteCount) or 0
        local failed = lastEngine.state == "failed"
        local text = "Prism"
        if failed then
            text = "Prism stopped"
        elseif live > 0 then
            text = "Prism · " .. tostring(live) .. " live"
        elseif docs > 0 then
            text = "Prism · " .. plural(docs, "doc", "docs")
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
        if failed then
            table.insert(card, { id = "engine", label = "Engine", text = tostring(lastEngine.error), tone = "error", actions = { { id = "engine_retry", label = "Try again" } } })
        end

        if widgetTab == "global" then
            globalCard(card)
        else
            projectCard(card)
        end

        return {
            text = text,
            tone = if failed then "error" elseif live > 0 then "accent" else nil,
            value = math.min(1, live / 4),
            command = "plugin.prism.open",
            card = card,
        }
    end,
})

tern.chrome.status(function(_pane)
    local live = liveRuns()
    local failed = lastEngine.state == "failed"
    return {
        {
            text = if failed then "Prism stopped" elseif live > 0 then tostring(live) .. " Prism live" else "Prism",
            icon = "prism",
            tone = if failed then "error" elseif live > 0 then "accent" else "muted",
            command = "plugin.prism.open",
        },
    }
end)

tern.on("widget_action", function(ev, cx)
    if ev.widget ~= "hub" then
        return false
    end

    if ev.row == "tab" then
        widgetTab = if ev.act == "global" then "global" else "project"
        tern.chrome.refresh()
    elseif ev.act == "sidebar" then
        toggleSidebar(cx)
    elseif ev.act == "quick_run" then
        runQuickAgent(cx)
    elseif ev.act == "quick_vault" then
        runQuickVaultSearch(cx)
    elseif ev.act == "engine_retry" then
        retryEngine(cx)
    elseif ev.act == "focus_agent" then
        local agent = projectAgents()[1]
        if agent then
            cx.layout:focus(agent.pane)
        end
    else
        openNativeHub(cx, ev.act, "beside")
    end

    return true
end)

tern.carly.context(function(_cx)
    if lastEngine.state ~= "ready" then
        return "Prism v" .. VERSION .. " is installed, but its engine is not running: " .. tostring(lastEngine.error or "starting") .. "."
    end

    return string.format(
        "Prism v%s active (OMP-linked providers + Tern Disassembler): project=%s (%d vault docs, %d active agents, %d global routes). Use plugins['prism'].open(tab) to open native Prism.",
        VERSION,
        tostring(lastSummary.projectName or "general"),
        tonumber(lastSummary.noteCount) or 0,
        liveRuns(),
        tonumber(lastSummary.routesCount) or 0
    )
end)

tern.carly.export("open", {
    sig = "open(tab?: string) -> boolean",
    doc = "Open the native Prism pane in Tern (tabs: swarm, vault, providers, routing, disassembler, mcps, notes, usage, settings, share).",
}, function(tab, cx)
    openNativeHub(cx, if type(tab) == "string" and tab ~= "" then tab else "swarm", "beside")
    return true
end)

tern.timer(0, function(cx)
    if cx then
        syncWindow(cx)
        listen(cx)
    end
end)
tern.timer(SLOW_SYNC_MS, slowSync)
