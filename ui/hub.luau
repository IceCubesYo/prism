local dom = require("dom")
local U = require("util")
local h = dom.h

local _swarm3d: any = nil
local _vgraph: any = nil
local _ctxmenu: any = nil
local _viewSwarm: any = nil
local _viewVault: any = nil
local _viewDisasm: any = nil
local _viewGlobal: any = nil
local _viewMeta: any = nil

local function getSwarm3d(): any
    if not _swarm3d then _swarm3d = require("swarm3d") end
    return _swarm3d
end

local function getVgraph(): any
    if not _vgraph then _vgraph = require("vaultgraph") end
    return _vgraph
end

local function getCtxMenu(): any
    if not _ctxmenu then _ctxmenu = require("ctxmenu") end
    return _ctxmenu
end

local function getViewSwarm(): any
    if not _viewSwarm then _viewSwarm = require("view_swarm") end
    return _viewSwarm
end

local function getViewVault(): any
    if not _viewVault then _viewVault = require("view_vault") end
    return _viewVault
end

local function getViewDisasm(): any
    if not _viewDisasm then _viewDisasm = require("view_disasm") end
    return _viewDisasm
end

local function getViewGlobal(): any
    if not _viewGlobal then _viewGlobal = require("view_global") end
    return _viewGlobal
end

local function getViewMeta(): any
    if not _viewMeta then _viewMeta = require("view_meta") end
    return _viewMeta
end

local PRISM_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M12 3 21 19.5H3z"/><path d="M12 3v16.5M12 13l9 6.5M12 13 3 19.5"/></svg>'

local PROJECT_TABS = {
    { id = "swarm", label = "Swarm", title = "Swarm & agents", key = "1" },
    { id = "vault", label = "Vault", title = "Vault", key = "2" },
}

local GLOBAL_TABS = {
    { id = "providers", label = "Providers", title = "Providers (OMP)", key = "3" },
    { id = "routing", label = "Routing", title = "Category routing", key = "4" },
    { id = "disassembler", label = "Disassembler", title = "Tern Disassembler", key = "5" },
    { id = "mcps", label = "MCPs", title = "MCP servers", key = "6" },
    { id = "notes", label = "Notes", title = "Persistent notes", key = "7" },
    { id = "usage", label = "Usage", title = "Usage & OMP quotas", key = "8" },
    { id = "settings", label = "Settings", title = "Settings & keybinds", key = "9" },
    { id = "share", label = "Share", title = "Share & about", key = "0" },
}

local renderer = dom.new()
local curModel: any = {}
local animTimer: number? = nil
local animRateMs: number = 0
local closeModalTimer: number? = nil
local viewAnimTimer: number? = nil

local drafts: { [string]: string } = {}
local st: any = {
    tab = "swarm",
    swarmMode = "3d",
    vaultMode = "explorer",
    inspTab = "timeline",
    selectedRunId = "",
    selectedTernPane = nil,
    selectedNotePath = "",
    selectedGlobalNoteId = "",
    noteEditing = false,
    noteIsNew = false,
    noteEditStamp = 1,
    noteSearch = "",
    vaultEditing = false,
    vaultEditStamp = 1,
    vaultSearch = "",
    vaultFolder = "",
    vaultTag = "",
    vaultFullTextActive = false,
    collapsedFolders = {},
    swarmFilter = "all",
    swarmSearch = "",
    routeSearch = "",
    routeGroup = "all",
    routeTesterOpen = false,
    searchStamp = 1,
    daPathStamp = 1,
    fbMode = "fill",
    fbBinOnly = true,
    fbFilter = "",
    fbFilterStamp = 1,
    fbSelected = "",
    modal = nil,
    closingModal = false,
    modalStamp = 1,
    ctxMenu = nil,
    ctxTargets = {},
    opt = {},
    optSeq = 0,
    viewEntering = false,
    cam = nil,
    vgraph = nil,
}

local function ensureCam()
    if not st.cam then st.cam = getSwarm3d().newCam() end
    return st.cam
end

local function ensureVgraph()
    if not st.vgraph then st.vgraph = getVgraph().newState() end
    return st.vgraph
end

function st.draft(k: string, fb: string?): string
    if drafts[k] ~= nil then
        return drafts[k]
    end

    return fb or ""
end

function st.setDraft(k: string, v: string)
    drafts[k] = v
end

function st.clearDraftPrefix(prefix: string)
    for k, _ in drafts do
        if string.sub(k, 1, #prefix) == prefix then
            drafts[k] = nil
        end
    end
end

function st.getOpt(k: string, fallback: boolean): boolean
    local entry = st.opt[k]
    if entry ~= nil then
        return entry.val == true
    end

    return fallback
end

local renderFull: (PaneUI) -> ()

local function redrawCanvasOnly(ui: PaneUI)
    local snap = curModel and curModel.snapshot
    if not snap then
        return
    end

    if st.tab == "swarm" and st.swarmMode == "3d" and renderer.mounted["sw-3d-canvas"] then
        local rs = snap.runsSummary or {}
        local runs = if type(rs.runs) == "table" then rs.runs else {}
        local swarms = if type(rs.swarms) == "table" then rs.swarms else {}
        local ternAgents = if type(curModel.ternAgents) == "table" then curModel.ternAgents else {}
        local mcpsList: { any } = {}
        if type(snap.mcps) == "table" then
            for _, k in U.sortedKeys(snap.mcps) do
                table.insert(mcpsList, snap.mcps[k])
            end
        end

        local vName = snap.vault and snap.vault.project and snap.vault.project.name or "Vault"
        local vCount = snap.vault and snap.vault.noteCount or 0
        local items = getSwarm3d().buildCanvas(ensureCam(), runs, swarms, mcpsList, ternAgents, U.readyAccounts(snap), tostring(vName), tonumber(vCount) or 0)
        pcall(ui.canvas, "sw-3d-canvas", items)
    elseif st.tab == "vault" and st.vaultMode == "graph" and renderer.mounted["vt-graph-canvas"] then
        local vg = getVgraph()
        local vgs = ensureVgraph()
        vg.sync(vgs, curModel.vaultGraph)
        local items = vg.buildCanvas(vgs, st.vaultSearch or "")
        pcall(ui.canvas, "vt-graph-canvas", items)
    end
end

local function syncAnimTimer(ui: PaneUI)
    local wantMs = if st.tab == "vault" and st.vaultMode == "graph" then 16
        elseif st.tab == "swarm" and st.swarmMode == "3d" then 24
        else 0
    if wantMs > 0 and (animTimer == nil or animRateMs ~= wantMs) then
        if animTimer ~= nil then
            pcall(ui.cancel, animTimer)
        end

        animRateMs = wantMs
        local dt = wantMs / 1000
        animTimer = ui.every(wantMs, function(u)
            if st.tab == "swarm" and st.swarmMode == "3d" then
                getSwarm3d().step(ensureCam(), dt)
                redrawCanvasOnly(u)
            elseif st.tab == "vault" and st.vaultMode == "graph" then
                getVgraph().step(ensureVgraph(), dt, st.vaultSearch or "")
                redrawCanvasOnly(u)
            end
        end)
    elseif wantMs == 0 and animTimer ~= nil then
        pcall(ui.cancel, animTimer)
        animTimer = nil
        animRateMs = 0
    end
end

local actions: any = {}

function actions.redraw(ui: PaneUI)
    renderFull(ui)
    syncAnimTimer(ui)
end

actions.redrawCanvasOnly = redrawCanvasOnly

function actions.openModal(ui: PaneUI, modalId: string)
    if closeModalTimer ~= nil then
        pcall(ui.cancel, closeModalTimer)
        closeModalTimer = nil
    end

    st.ctxMenu = nil
    st.closingModal = false
    st.modal = modalId
    st.modalStamp += 1
    renderFull(ui)
end

function actions.closeModal(ui: PaneUI)
    if st.modal == nil or st.closingModal then
        return
    end

    st.closingModal = true
    renderFull(ui)
    if closeModalTimer ~= nil then
        pcall(ui.cancel, closeModalTimer)
    end

    closeModalTimer = ui.after(165, function(u2)
        closeModalTimer = nil
        st.modal = nil
        st.closingModal = false
        renderFull(u2)
    end)
end

function actions.setTab(ui: PaneUI, t: string)
    if closeModalTimer ~= nil then
        pcall(ui.cancel, closeModalTimer)
        closeModalTimer = nil
    end

    st.tab = t
    st.modal = nil
    st.ctxMenu = nil
    st.closingModal = false
    st.viewEntering = true
    if t == "vault" and st.vaultMode == "graph" then
        local vgs = ensureVgraph()
        vgs.needBloom = true
        vgs.needFit = true
    end

    if viewAnimTimer ~= nil then
        pcall(ui.cancel, viewAnimTimer)
    end

    viewAnimTimer = ui.after(200, function(u2)
        viewAnimTimer = nil
        st.viewEntering = false
        renderFull(u2)
    end)
    ui.send("set_tab", "click", t)
    renderFull(ui)
    syncAnimTimer(ui)
end

function actions.selectRun(ui: PaneUI, rid: string)
    st.selectedTernPane = nil
    st.selectedRunId = rid
    if st.swarmMode == "3d" then
        getSwarm3d().focusNode(ensureCam(), "run:" .. rid)
    end

    ui.send("select_run", "click", rid)
    renderFull(ui)
end

function actions.selectTernAgent(ui: PaneUI, paneId: string)
    st.selectedTernPane = paneId
    st.selectedRunId = ""
    if st.swarmMode == "3d" then
        getSwarm3d().focusNode(ensureCam(), "tern:" .. paneId)
    end

    renderFull(ui)
end

function actions.selectNote(ui: PaneUI, p: string)
    st.selectedNotePath = p
    ui.send("select_note", "click", p)
    renderFull(ui)
end

function actions.selectGlobalNote(ui: PaneUI, nid: string)
    st.selectedGlobalNoteId = nid
    st.noteIsNew = false
    st.noteEditing = false
    ui.send("select_global_note", "click", nid)
    renderFull(ui)
end

function actions.saveGlobalNote(ui: PaneUI, id: string, title: string, scope: string, enabled: boolean, content: string)
    ui.send("note_chunk_begin", "click", "")
    local chunkSize = 4096
    local pos = 1
    local len = #content
    while pos <= len do
        local stopAt = math.min(len, pos + chunkSize - 1)
        ui.send("note_chunk", "click", string.sub(content, pos, stopAt))
        pos = stopAt + 1
    end

    local meta: { [string]: any } = { title = title, scope = scope, enabled = enabled }
    if id ~= "" then
        meta.id = id
    end

    ui.send("note_chunk_commit", "click", U.jsonEncode(meta))
end

function actions.callTool(ui: PaneUI, toolName: string, args: { [string]: any })
    ui.send("tool", toolName, U.jsonEncode(args or {}))
end

function actions.setOpt(ui: PaneUI, k: string, val: boolean)
    st.optSeq += 1
    local seq = st.optSeq
    st.opt[k] = { val = val, seq = seq }
    renderFull(ui)
    ui.after(2500, function(u2)
        local cur = st.opt[k]
        if cur and cur.seq == seq then
            st.opt[k] = nil
            renderFull(u2)
        end
    end)
end

function actions.resetSwarmCam(ui: PaneUI)
    st.selectedTernPane = nil
    getSwarm3d().resetCam(ensureCam())
    renderFull(ui)
end

function actions.topSwarmCam(ui: PaneUI)
    getSwarm3d().setTopView(ensureCam())
    renderFull(ui)
end

function actions.toggleSwarmOrbit(ui: PaneUI)
    local cam = ensureCam()
    cam.autoOrbit = not cam.autoOrbit
    renderFull(ui)
end

function actions.fitVaultGraph(ui: PaneUI)
    getVgraph().fitView(ensureVgraph(), false)
    redrawCanvasOnly(ui)
end

function actions.toggleVaultDrift(ui: PaneUI)
    local vg = ensureVgraph()
    vg.drift = not vg.drift
    renderFull(ui)
end

function actions.toggleVaultGhost(ui: PaneUI)
    local vg = ensureVgraph()
    vg.showGhost = not vg.showGhost
    vg.sig = ""
    getVgraph().sync(vg, curModel.vaultGraph)
    renderFull(ui)
end

function actions.toggleVaultMode(ui: PaneUI)
    if st.vaultMode == "graph" then
        st.vaultMode = "explorer"
    else
        st.vaultMode = "graph"
        local vgs = ensureVgraph()
        vgs.needBloom = true
        vgs.needFit = true
    end

    actions.redraw(ui)
end

local function tabCounts(snap: any): { [string]: string }
    local provReady = 0
    if type(snap and snap.providers) == "table" then
        for _, p in snap.providers do
            if type(p) == "table" and type(p.profiles) == "table" then
                for _, pr in p.profiles do
                    if pr.ready then provReady += 1 end
                end
            end
        end
    end

    local rs = snap and snap.runsSummary or {}
    local active = tonumber(rs.activeCount) or 0
    local totalR = tonumber(rs.counts and rs.counts.all) or 0
    local routes = 0
    if type(snap and snap.categories) == "table" then
        for _ in snap.categories do routes += 1 end
    end

    local mcps = 0
    if type(snap and snap.mcps) == "table" then
        for _ in snap.mcps do mcps += 1 end
    end

    local notesOn = 0
    if type(snap and snap.notes) == "table" then
        for _, n in snap.notes do
            local nid = tostring(n.id or "")
            if st.getOpt("note:" .. nid, n.enabled ~= false) then
                notesOn += 1
            end
        end
    end

    local disasmBadge = ""
    if type(snap and snap.disassembler) == "table" then
        local ou = snap.disassembler.openUnits
        if type(ou) == "table" and #ou > 0 then
            disasmBadge = tostring(#ou) .. " open"
        else
            disasmBadge = tostring(snap.disassembler.resolvedBackend or snap.disassembler.backend or "auto")
        end
    end

    return {
        swarm = if active > 0 then (tostring(active) .. " live") else tostring(totalR),
        vault = tostring(tonumber(snap and snap.vault and snap.vault.noteCount) or 0),
        providers = tostring(provReady),
        routing = tostring(routes),
        disassembler = disasmBadge,
        mcps = tostring(mcps),
        notes = tostring(notesOn),
        usage = tostring(tonumber(snap and snap.usage and snap.usage.totalRuns) or 0),
        settings = "",
        share = "",
    }
end

renderFull = function(ui: PaneUI)
    st.ctxTargets = {}
    local snap = curModel and curModel.snapshot
    local cnt = tabCounts(snap)
    local projName = tostring(snap and snap.vault and snap.vault.project and snap.vault.project.name or curModel.projectName or "Active project")
    local activeRuns = tonumber(snap and snap.runsSummary and snap.runsSummary.activeCount) or 0

    local curDef = PROJECT_TABS[1]
    local isProjectTab = false
    for _, t in PROJECT_TABS do
        if t.id == st.tab then
            curDef = t
            isProjectTab = true
            break
        end
    end

    if not isProjectTab then
        for _, t in GLOBAL_TABS do
            if t.id == st.tab then
                curDef = t
                break
            end
        end
    end

    local function navBtn(t: { id: string, label: string, title: string, key: string }): dom.VNode
        local isAct = t.id == st.tab
        local isLive = t.id == "swarm" and activeRuns > 0
        return h("button", "nav-" .. t.id, {
            class = if isAct then "hub-nav-btn is-active" else "hub-nav-btn",
            on = { click = function(u) actions.setTab(u, t.id) end },
        }, {
            h("span", "nav-l-" .. t.id, { text = t.label }),
            h("span", "nav-c-" .. t.id, { class = if isLive then "hub-nav-cnt is-live" else "hub-nav-cnt", text = cnt[t.id] or "" }),
        })
    end

    local navKids: { dom.VNode } = {
        h("div", "sec-proj", { class = "hub-sec-hd is-first" }, {
            h("span", "sec-pl", { text = "This project" }),
            h("span", "sec-ps", { class = "hub-sec-sub", text = projName }),
        }),
    }
    for _, t in PROJECT_TABS do table.insert(navKids, navBtn(t)) end
    table.insert(navKids, h("div", "sec-glob", { class = "hub-sec-hd" }, {
        h("span", "sec-gl", { text = "Global" }),
    }))
    for _, t in GLOBAL_TABS do table.insert(navKids, navBtn(t)) end

    local topActs: { dom.VNode } = {}
    if st.tab == "swarm" then
        table.insert(topActs, h("button", "act-run", {
            class = "btn btn-primary btn-sm",
            text = "+ Run agent",
            on = {
                click = function(u)
                    st.clearDraftPrefix("swarm:")
                    actions.openModal(u, "swarm-new")
                end,
            },
        }))
    elseif st.tab == "vault" then
        table.insert(topActs, h("button", "act-vnew", {
            class = "btn btn-primary btn-sm",
            text = "+ New doc",
            on = {
                click = function(u)
                    st.clearDraftPrefix("vn:")
                    st.setDraft("vn:tpl", "note")
                    st.setDraft("vn:folder", "02-Notes")
                    actions.openModal(u, "vault-new")
                end,
            },
        }))
    elseif st.tab == "disassembler" then
        table.insert(topActs, h("button", "act-da-an", {
            class = "btn btn-primary btn-sm",
            text = "+ Reverse with OMP",
            on = {
                click = function(u)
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
                end,
            },
        }))
    elseif st.tab == "routing" then
        table.insert(topActs, h("button", "act-rnew", {
            class = "btn btn-primary btn-sm",
            text = "+ New route",
            on = {
                click = function(u)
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
                end,
            },
        }))
    elseif st.tab == "mcps" then
        table.insert(topActs, h("button", "act-mcat", {
            class = "btn btn-sm",
            text = "Catalog",
            on = { click = function(u) actions.openModal(u, "mcp-catalog") end },
        }))
        table.insert(topActs, h("button", "act-mnew", {
            class = "btn btn-primary btn-sm",
            text = "+ Custom MCP",
            on = {
                click = function(u)
                    st.clearDraftPrefix("mcp:")
                    st.setDraft("mcp:isNew", "1")
                    st.setDraft("mcp:tr", "http")
                    st.setDraft("mcp:cats", "*")
                    actions.openModal(u, "mcp-new")
                end,
            },
        }))
    elseif st.tab == "notes" then
        table.insert(topActs, h("button", "act-nnew", {
            class = "btn btn-primary btn-sm",
            text = "+ New note",
            on = {
                click = function(u)
                    st.clearDraftPrefix("note:")
                    st.setDraft("note:id", "")
                    st.setDraft("note:title", "")
                    st.setDraft("note:scope", "global")
                    st.setDraft("note:enabled", "1")
                    st.setDraft("note:content", "")
                    st.noteIsNew = true
                    st.noteEditing = true
                    st.noteEditStamp += 1
                    renderFull(u)
                end,
            },
        }))
    end

    table.insert(topActs, h("button", "act-ref", {
        class = "btn btn-sm",
        text = "Refresh",
        on = { click = function(u) u.send("refresh", "click", "") end },
    }))

    local bodyKids: { dom.VNode } = {}
    if not snap then
        table.insert(bodyKids, h("div", "boot-wait", { class = "empty-box", text = tostring(curModel.error or "Loading Prism…") }))
    elseif st.tab == "swarm" then
        ensureCam()
        bodyKids = getViewSwarm().render(st, snap, curModel, actions)
    elseif st.tab == "vault" then
        ensureVgraph()
        bodyKids = getViewVault().render(st, snap, curModel, actions)
    elseif st.tab == "providers" then
        bodyKids = getViewGlobal().renderProviders(st, snap, actions)
    elseif st.tab == "routing" then
        bodyKids = getViewGlobal().renderRouting(st, snap, curModel, actions)
    elseif st.tab == "disassembler" then
        bodyKids = getViewDisasm().render(st, snap, curModel, actions)
    elseif st.tab == "mcps" then
        bodyKids = getViewGlobal().renderMcps(st, snap, actions)
    elseif st.tab == "notes" then
        bodyKids = getViewGlobal().renderNotes(st, snap, curModel, actions)
    elseif st.tab == "usage" then
        bodyKids = getViewMeta().renderUsage(st, snap, actions)
    elseif st.tab == "settings" then
        bodyKids = getViewMeta().renderSettings(st, snap, curModel, actions)
    else
        bodyKids = getViewMeta().renderShare(st, snap, curModel, actions)
    end

    local scopeText = if isProjectTab then ("Project · " .. projName) else "Global · all projects"
    local isStudio = st.tab == "swarm" or st.tab == "vault" or st.tab == "notes"
    local bodyClass = (if isStudio then "hub-body is-studio" else "hub-body") .. (if st.viewEntering then " is-entering" else "")

    local paneShortcuts = {
        { chord = "1", action = "tab_swarm", label = "Prism: Swarm tab", category = "Prism", fn = function(u) actions.setTab(u, "swarm") end },
        { chord = "2", action = "tab_vault", label = "Prism: Vault tab", category = "Prism", fn = function(u) actions.setTab(u, "vault") end },
        { chord = "3", action = "tab_providers", label = "Prism: Providers (OMP) tab", category = "Prism", fn = function(u) actions.setTab(u, "providers") end },
        { chord = "4", action = "tab_routing", label = "Prism: Routing tab", category = "Prism", fn = function(u) actions.setTab(u, "routing") end },
        { chord = "5", action = "tab_disassembler", label = "Prism: Tern Disassembler tab", category = "Prism", fn = function(u) actions.setTab(u, "disassembler") end },
        { chord = "6", action = "tab_mcps", label = "Prism: MCPs tab", category = "Prism", fn = function(u) actions.setTab(u, "mcps") end },
        { chord = "7", action = "tab_notes", label = "Prism: Notes tab", category = "Prism", fn = function(u) actions.setTab(u, "notes") end },
        { chord = "8", action = "tab_usage", label = "Prism: Usage tab", category = "Prism", fn = function(u) actions.setTab(u, "usage") end },
        { chord = "9", action = "tab_settings", label = "Prism: Settings & Keybinds tab", category = "Prism", fn = function(u) actions.setTab(u, "settings") end },
        { chord = "0", action = "tab_share", label = "Prism: Share tab", category = "Prism", fn = function(u) actions.setTab(u, "share") end },
        { chord = "r", action = "hub_refresh", label = "Prism: Refresh", category = "Prism", fn = function(u) u.send("refresh", "click", "") end },
        { chord = "escape", action = "hub_escape", fn = function(u)
            if st.ctxMenu ~= nil then
                st.ctxMenu = nil
                renderFull(u)
            elseif st.modal then
                actions.closeModal(u)
            end
        end },
    }

    local rootNodes: { dom.VNode } = {
        h("div", "hub-shell", {
            class = "hub-shell",
            attrs = { tabindex = "0" },
            shortcuts = paneShortcuts,
            on = {
                pointerdown = function(u, ev)
                    if st.ctxMenu ~= nil and ev.button == "primary" then
                        st.ctxMenu = nil
                        renderFull(u)
                    end
                end,
                contextmenu = function(u, ev)
                    st.ctxMenu = {
                        x = ev.x or 0,
                        y = ev.y or 0,
                        target = getCtxMenu().resolveTarget(st, ev.target, ev.value),
                        subOpen = false,
                    }
                    renderFull(u)
                end,
            },
        }, {
            h("div", "ctx-pin", { class = "ctx-pin" }),
            h("aside", "hub-rail", { class = "hub-rail" }, {
                h("div", "hub-rh", { class = "hub-rail-head" }, {
                    h("span", "hub-ico", { class = "hub-logo", svg = PRISM_SVG }),
                    h("span", "hub-br", { class = "hub-brand", text = "Prism" }),
                }),
                h("nav", "hub-nav", { class = "hub-nav" }, navKids),
                h("div", "hub-rf", { class = "hub-rail-foot" }, {
                    h("span", "hub-vr", { class = "mono", text = "v1.0.4" }),
                }),
            }),
            h("div", "hub-main", { class = "hub-main" }, {
                h("div", "hub-tb", { class = "hub-topbar" }, {
                    h("div", "hub-tl", { class = "hub-top-left" }, {
                        h("div", "hub-ti", { class = "hub-title", text = curDef.title }),
                        h("div", "hub-sc", { class = "hub-scope", text = scopeText }),
                    }),
                    h("div", "hub-ta", { class = "hub-top-acts" }, topActs),
                }),
                h("div", "hub-bd", { class = bodyClass }, bodyKids),
            }),
        }),
    }

    if st.ctxMenu ~= nil then
        for _, mn in getCtxMenu().render(st, snap, curModel, actions) do
            table.insert(rootNodes, mn)
        end
    end

    renderer:render(ui, rootNodes)
end

return {
    mount = function(ui: PaneUI, model: any)
        curModel = model or {}
        if type(curModel.tab) == "string" and curModel.tab ~= "" then
            st.tab = curModel.tab
        end

        if type(curModel.selectedNotePath) == "string" and curModel.selectedNotePath ~= "" then
            st.selectedNotePath = curModel.selectedNotePath
        end

        if type(curModel.selectedGlobalNoteId) == "string" and curModel.selectedGlobalNoteId ~= "" then
            st.selectedGlobalNoteId = curModel.selectedGlobalNoteId
        end

        renderFull(ui)
        syncAnimTimer(ui)
    end,
    update = function(ui: PaneUI, model: any)
        local prevTab = curModel and curModel.tab
        local prevProj = curModel and curModel.projectName
        curModel = model or {}
        if type(curModel.tab) == "string" and curModel.tab ~= "" and curModel.tab ~= prevTab then
            st.tab = curModel.tab
        end

        if type(curModel.selectedNotePath) == "string" and curModel.selectedNotePath ~= "" then
            st.selectedNotePath = curModel.selectedNotePath
        end

        if type(curModel.selectedGlobalNoteId) == "string" and curModel.selectedGlobalNoteId ~= "" and not st.noteIsNew then
            st.selectedGlobalNoteId = curModel.selectedGlobalNoteId
        end

        if prevProj and curModel.projectName and prevProj ~= curModel.projectName and st.vgraph then
            st.vgraph.sig = ""
            st.vgraph.needBloom = true
            st.vgraph.needFit = true
        end

        if st.tab == "vault" and st.vaultMode == "graph" and st.vgraph and st.vgraph.dragging then
            return
        end

        renderFull(ui)
        syncAnimTimer(ui)
    end,
    event = function(ui: PaneUI, ev: PaneEvent)
        renderer:dispatch(ui, ev)
    end,
    unmount = function(ui: PaneUI)
        if animTimer ~= nil then
            ui.cancel(animTimer)
            animTimer = nil
            animRateMs = 0
        end

        if closeModalTimer ~= nil then
            ui.cancel(closeModalTimer)
            closeModalTimer = nil
        end

        if viewAnimTimer ~= nil then
            ui.cancel(viewAnimTimer)
            viewAnimTimer = nil
        end

        renderer:reset()
    end,
}
