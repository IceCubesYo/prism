local dom = require("dom")
local U = require("util")
local h = dom.h

local MODULES = { "run_inspector", "swarm3d", "view_setup", "view_swarm", "view_vault", "vaultgraph", "view_global", "view_meta", "view_disasm", "ctxmenu" }
local TAB_MODULES: { [string]: { string } } = {
    swarm = { "run_inspector", "swarm3d", "view_setup", "view_swarm" },
    vault = { "view_vault" },
    providers = { "run_inspector", "view_setup", "view_global" },
    routing = { "run_inspector", "view_setup", "view_global" },
    mcps = { "run_inspector", "view_setup", "view_global" },
    notes = { "run_inspector", "view_setup", "view_global" },
    usage = { "run_inspector", "view_setup", "view_meta" },
    settings = { "run_inspector", "view_setup", "view_meta" },
    share = { "run_inspector", "view_setup", "view_meta" },
    disassembler = { "run_inspector", "view_disasm" },
}
local loadedModules: { [string]: boolean } = {}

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
local canvasTimer: number? = nil
local canvasRate = 0
local canvasIdle = 0
local shownCanvas = ""
local clockTimer: number? = nil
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
    noteIsNew = false,
    noteSearch = "",
    vaultEditor = nil,
    vaultEditStamp = 1,
    vaultDrafts = {},
    vaultSaves = {},
    vaultTask = nil,
    vaultTaskError = "",
    vaultQuestion = nil,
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
    if not st.cam then st.cam = require("swarm3d").newCam() end
    return st.cam
end

local function ensureVgraph()
    if not st.vgraph then st.vgraph = require("vaultgraph").newState() end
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

local function missingModule(names: { string }): string?
    for _, name in names do
        if not loadedModules[name] then
            return name
        end
    end

    return nil
end

local RUN_VIEW_PARTS: { [string]: string } = { transcript = "transcript", changes = "changes", prompt = "prompt" }
local requestedView = ""
local sentRunId = ""
local handlingEvent = false
local waiting: { [string]: U.OnAnswer } = {}
local seenAnswer = 0
local refPrefix = ""
local refCount = 0

local function syncSelectedRun(ui: PaneUI)
    if st.tab ~= "swarm" or st.selectedRunId == "" or st.selectedRunId == sentRunId then
        return
    end

    sentRunId = st.selectedRunId
    ui.send("select_run", "click", sentRunId)
end

local function syncRunView(ui: PaneUI)
    local loadsPrompt = st.promptFor ~= nil and st.modal == "swarm-new" and not st.closingModal
    local part = if loadsPrompt then "prompt" else RUN_VIEW_PARTS[st.inspTab]
    local shown = part ~= nil and st.tab == "swarm" and st.selectedTernPane == nil and st.selectedRunId ~= ""
    local wanted = if shown then part .. ":" .. st.selectedRunId else ""
    if wanted == requestedView then
        return
    end

    requestedView = wanted
    if shown then
        ui.send("load_run_view", part, st.selectedRunId)
    else
        ui.send("load_run_view", "none", "")
    end
end

local renderFull: (PaneUI) -> ()

local function parentOf(key: string): string?
    local node = renderer.mounted[key]
    return if node then node.parent else nil
end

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
        local items = require("swarm3d").buildCanvas(ensureCam(), runs, swarms, mcpsList, ternAgents, U.readyAccounts(snap), tostring(vName), tonumber(vCount) or 0)
        pcall(ui.canvas, "sw-3d-canvas", items)
    elseif st.tab == "vault" and st.vaultMode == "graph" and renderer.mounted["vt-graph-canvas"] then
        local vg = require("vaultgraph")
        local vgs = ensureVgraph()
        vg.sync(vgs, curModel.vaultGraph)
        local items = vg.buildCanvas(vgs, st.vaultSearch or "")
        pcall(ui.canvas, "vt-graph-canvas", items)
    end
end

local GRAPH_FRAME_MS = 16
local REST_AFTER_MS = 30000

local function paneShown(): boolean
    return curModel.paneMeta == nil or curModel.paneMeta.visible == true
end

local function visibleCanvas(): string
    if not paneShown() then
        return ""
    elseif st.tab == "swarm" and st.swarmMode == "3d" and renderer.mounted["sw-3d-canvas"] then
        return "swarm"
    elseif st.tab == "vault" and st.vaultMode == "graph" and renderer.mounted["vt-graph-canvas"] then
        return "graph"
    end

    return ""
end

local function wantedFrameMs(): number
    local shown = visibleCanvas()
    if shown == "swarm" then
        return require("swarm3d").frameMs(ensureCam())
    elseif shown == "graph" then
        return if ensureVgraph().moving then GRAPH_FRAME_MS else 0
    end

    return 0
end

local syncCanvasTimer: (PaneUI) -> ()

local function restCanvas(resting: boolean)
    if not resting then
        canvasIdle = 0
    end

    if st.cam then
        st.cam.resting = resting
    end

    if st.vgraph then
        st.vgraph.resting = resting
    end
end

local function stepCanvas(ui: PaneUI)
    local shown = visibleCanvas()
    canvasIdle += canvasRate
    if canvasIdle >= REST_AFTER_MS then
        restCanvas(true)
    end

    if shown == "swarm" then
        require("swarm3d").step(ensureCam(), canvasRate / 1000)
        redrawCanvasOnly(ui)
    elseif shown == "graph" then
        require("vaultgraph").step(ensureVgraph(), canvasRate / 1000, st.vaultSearch)
        redrawCanvasOnly(ui)
    end

    syncCanvasTimer(ui)
end

syncCanvasTimer = function(ui: PaneUI)
    local shown = visibleCanvas()
    if shown ~= shownCanvas then
        shownCanvas = shown
        restCanvas(false)
    end

    local wanted = wantedFrameMs()
    if wanted == canvasRate then
        return
    end

    if canvasTimer ~= nil then
        ui.cancel(canvasTimer)
        canvasTimer = nil
    end

    canvasRate = wanted
    if wanted > 0 then
        canvasTimer = ui.every(wanted, stepCanvas)
    end
end

local function wakeCanvas(ui: PaneUI)
    if st.vgraph then
        st.vgraph.moving = true
    end

    syncCanvasTimer(ui)
end

local function touchCanvas(ui: PaneUI)
    restCanvas(false)
    wakeCanvas(ui)
end

local function isCanvasControl(key: string): boolean
    for _, prefix in { "sw-3d-canvas", "sw-c-", "vt-graph-canvas", "vt-g" } do
        if string.sub(key, 1, #prefix) == prefix then
            return true
        end
    end

    return false
end

local function engineReady(): boolean
    return curModel.engine == nil or curModel.engine.state == "ready"
end

local function syncClockTimer(ui: PaneUI)
    local summary = curModel.snapshot and curModel.snapshot.runsSummary
    local wanted = st.tab == "swarm" and paneShown() and engineReady() and summary ~= nil and (tonumber(summary.activeCount) or 0) > 0
    if wanted and clockTimer == nil then
        clockTimer = ui.every(1000, function(u)
            U.tickClock(1)
            renderFull(u)
        end)
    elseif not wanted and clockTimer ~= nil then
        ui.cancel(clockTimer)
        clockTimer = nil
    end
end

local actions: any = {}

function actions.redraw(ui: PaneUI)
    renderFull(ui)
end

function actions.redrawCanvasOnly(ui: PaneUI)
    redrawCanvasOnly(ui)
    wakeCanvas(ui)
end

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
    st.typedKeys = nil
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
    ui.focus("hub-shell")
end

function actions.selectRun(ui: PaneUI, rid: string)
    st.selectedTernPane = nil
    st.selectedRunId = rid
    if st.swarmMode == "3d" then
        require("swarm3d").focusNode(ensureCam(), "run:" .. rid)
    end

    renderFull(ui)
end

function actions.selectTernAgent(ui: PaneUI, paneId: string)
    st.selectedTernPane = paneId
    st.selectedRunId = ""
    if st.swarmMode == "3d" then
        require("swarm3d").focusNode(ensureCam(), "tern:" .. paneId)
    end

    renderFull(ui)
end

function actions.selectNote(ui: PaneUI, path: string)
    require("view_vault").leaveEditor(ui, st, path)
    st.selectedNotePath = path
    ui.send("select_note", "click", path)
    renderFull(ui)
end

local function showDocuments(ui: PaneUI)
    st.vaultMode = "explorer"
    if st.tab ~= "vault" then
        actions.setTab(ui, "vault")
    end
end

function actions.openNote(ui: PaneUI, path: string)
    showDocuments(ui)
    actions.selectNote(ui, path)
end

function actions.editNote(ui: PaneUI, path: string)
    actions.openNote(ui, path)
    require("view_vault").openEditor(ui, st, curModel.snapshot, path)
    renderFull(ui)
end

function actions.deleteNote(ui: PaneUI, path: string)
    require("view_vault").askDelete(ui, st, path)
end

function actions.newNote(ui: PaneUI, title: string)
    require("view_vault").startNewNote(st, title)
    actions.openModal(ui, "vault-new")
end

function actions.selectGlobalNote(ui: PaneUI, nid: string)
    st.selectedGlobalNoteId = nid
    st.noteIsNew = false
    ui.send("select_global_note", "click", nid)
    renderFull(ui)
end

local function expectAnswer(onAnswer: U.OnAnswer?): string
    if not onAnswer then
        return ""
    end

    refCount += 1
    local ref = refPrefix .. tostring(refCount)
    waiting[ref] = onAnswer
    return ref
end

local function dropWaiting(ui: PaneUI)
    local lost = waiting
    waiting = {}
    seenAnswer = 0
    for _, onAnswer in lost do
        onAnswer(ui, { ok = false, message = "Prism was reloaded before it could answer. Check the result before you try again.", details = {} })
    end
end

local function deliverAnswers(ui: PaneUI)
    for _, answer in curModel.answers do
        if answer.seq > seenAnswer then
            seenAnswer = answer.seq
            local onAnswer = waiting[answer.ref]
            waiting[answer.ref] = nil
            if onAnswer then
                onAnswer(ui, answer)
            end
        end
    end
end

function actions.sendText(ui: PaneUI, target: { [string]: any }, content: string, onAnswer: U.OnAnswer?)
    target.ref = expectAnswer(onAnswer)
    ui.send("text_begin", "click", "")
    for _, chunk in U.textChunks(content, 4096) do
        ui.send("text_chunk", "click", chunk)
    end

    ui.send("text_commit", "click", U.jsonEncode(target))
end

function actions.saveGlobalNote(ui: PaneUI, id: string, title: string, scope: string, enabled: boolean, content: string, onAnswer: U.OnAnswer)
    actions.sendText(ui, { kind = "global_note", id = if id ~= "" then id else nil, title = title, scope = scope, enabled = enabled }, content, onAnswer)
end

function actions.callToolWithText(ui: PaneUI, toolName: string, args: { [string]: any }, field: string, content: string, onAnswer: U.OnAnswer?)
    actions.sendText(ui, { kind = "tool", tool = toolName, field = field, args = args }, content, onAnswer)
end

function actions.copyText(ui: PaneUI, content: string)
    actions.sendText(ui, { kind = "copy_text" }, content)
end

function actions.setInspTab(ui: PaneUI, tab: string)
    st.inspTab = tab
    renderFull(ui)
end

function actions.reloadRunView(ui: PaneUI)
    requestedView = ""
    syncRunView(ui)
end

function actions.callTool(ui: PaneUI, toolName: string, args: { [string]: any }, onAnswer: U.OnAnswer?)
    ui.send("tool", toolName, expectAnswer(onAnswer) .. "\n" .. U.jsonEncode(args))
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
    require("swarm3d").resetCam(ensureCam())
    renderFull(ui)
end

function actions.topSwarmCam(ui: PaneUI)
    require("swarm3d").setTopView(ensureCam())
    renderFull(ui)
end

function actions.toggleSwarmOrbit(ui: PaneUI)
    local cam = ensureCam()
    cam.autoOrbit = not cam.autoOrbit
    touchCanvas(ui)
    renderFull(ui)
end

function actions.fitVaultGraph(ui: PaneUI)
    require("vaultgraph").fitView(ensureVgraph(), false)
    touchCanvas(ui)
end

function actions.toggleVaultDrift(ui: PaneUI)
    local vg = ensureVgraph()
    vg.drift = not vg.drift
    touchCanvas(ui)
    renderFull(ui)
end

function actions.toggleVaultGhost(ui: PaneUI)
    local vg = ensureVgraph()
    vg.showGhost = not vg.showGhost
    vg.sig = ""
    require("vaultgraph").sync(vg, curModel.vaultGraph)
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
    if not snap then
        return {}
    end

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
    local active = if engineReady() then tonumber(rs.activeCount) or 0 else 0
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

local function retryEngine(ui: PaneUI)
    ui.send("engine_retry", "click", "")
end

local function skeletonEl(key: string, count: number, class: string): dom.VNode
    local parts: { dom.VNode } = {}
    for index = 1, count do
        table.insert(parts, h("div", key .. "-" .. tostring(index), { class = "skel" }))
    end

    return h("div", key, { class = class }, parts)
end

local function loadingEl(): dom.VNode
    local shape: { dom.VNode }
    if st.tab == "swarm" then
        shape = { skeletonEl("boot-stats", 4, "stat-strip skel-stats"), skeletonEl("boot-stage", 2, "skel-split is-stage") }
    elseif st.tab == "vault" or st.tab == "notes" then
        shape = { skeletonEl("boot-bar", 1, "skel-bar"), skeletonEl("boot-docs", 2, "skel-split") }
    else
        shape = { skeletonEl("boot-rows", 7, "skel-rows") }
    end

    return h("div", "boot-wait", { class = "boot", attrs = { role = "status", ["aria-label"] = "Loading this project" } }, shape)
end

local function bootEl(): dom.VNode
    local engine = curModel.engine or {}
    if engine.state == "failed" then
        return U.emptyEl("boot-failed", tostring(engine.error or "The Prism engine did not start"), engine.hint, {
            { key = "boot-retry", label = "Try again", tone = "primary", onClick = retryEngine },
        })
    elseif engine.state ~= "starting" and curModel.error then
        return U.emptyEl("boot-error", "This project could not be loaded", tostring(curModel.error), {
            { key = "boot-refresh", label = "Try again", tone = "primary", onClick = function(u) u.send("refresh", "click", "") end },
        })
    end

    return loadingEl()
end

local function engineNotice(engine: any): dom.VNode
    local since = tonumber(engine.staleSince)
    local age = if since then "Prism shows data from " .. U.clockTime(since // 1000) .. ". " else ""
    if engine.state == "starting" then
        return U.noticeEl("nt-engine", "info", "The Prism engine is starting", age)
    end

    local reason = tostring(engine.error or "The engine stopped")
    local detail = if engine.hint then reason .. ". " .. engine.hint else reason .. "."
    return U.noticeEl("nt-engine", "bad", "The Prism engine is not running", age .. detail, {
        { key = "nt-engine-retry", label = "Try again", onClick = retryEngine },
    })
end

local function configNotice(status: any, isShort: boolean): dom.VNode
    local backupTime = U.isoTime(status.backupAt)
    local source = if backupTime then "the last good copy from " .. U.clockTime(backupTime) else "default settings"
    local buttons: { U.ButtonSpec } = {}
    if backupTime then
        table.insert(buttons, {
            key = "nt-config-restore",
            label = "Restore last good copy",
            onClick = function(u)
                u.confirm("nt-config", {
                    title = "Restore the last good copy?",
                    message = "Your settings go back to the copy from " .. U.clockTime(backupTime) .. ". The unreadable file is kept in the backups folder.",
                    confirm = "Restore",
                    cancel = "Cancel",
                })
            end,
        })
    end

    table.insert(buttons, { key = "nt-config-open", label = "Open file", tone = "ghost", onClick = function(u) u.send("open_path", "click", tostring(status.path)) end })
    local problem = if isShort then "" else " The problem: " .. tostring(status.error)
    local notice = U.noticeEl("nt-config", "warn", "Prism cannot read its settings file", "Nothing was overwritten. Prism uses " .. source .. " until the file is fixed." .. problem, buttons)
    notice.on = {
        confirm = function(u, ev)
            if ev.value == "confirm" then
                actions.callTool(u, "ai_hub_restore_config", {})
            end
        end,
    }
    return notice
end

local function noticeEls(snap: any): { dom.VNode }
    local notices: { dom.VNode } = {}
    if not engineReady() then
        table.insert(notices, engineNotice(curModel.engine))
    end

    if snap.configStatus and snap.configStatus.state == "unreadable" then
        table.insert(notices, configNotice(snap.configStatus, #notices > 0))
    end

    return notices
end

renderFull = function(ui: PaneUI)
    st.ctxTargets = {}
    local snap = curModel and curModel.snapshot
    local cnt = tabCounts(snap)
    local projName = tostring(snap and snap.vault and snap.vault.project and snap.vault.project.name or curModel.projectName or "")
    local activeRuns = if snap and engineReady() then tonumber(snap.runsSummary and snap.runsSummary.activeCount) or 0 else 0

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
            on = {
                click = function(u)
                    actions.setTab(u, t.id)
                    u.focus("nav-" .. t.id)
                end,
            },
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
    if not snap then
        topActs = {}
    elseif st.tab == "swarm" then
        local counts = snap.runsSummary and snap.runsSummary.counts or {}
        local setupLeads = not curModel.setupHidden and (tonumber(counts.all) or 0) == 0
        table.insert(topActs, h("button", "act-run", {
            class = if setupLeads then "btn btn-sm" else "btn btn-primary btn-sm",
            text = "+ Run agent",
            on = {
                click = function(u)
                    require("run_inspector").openLaunch(u, st, actions)
                end,
            },
        }))
    elseif st.tab == "vault" then
        table.insert(topActs, h("button", "act-vnew", {
            class = "btn btn-primary btn-sm",
            text = "+ New document",
            on = { click = function(u) actions.newNote(u, "") end },
        }))
    elseif st.tab == "disassembler" then
        table.insert(topActs, h("button", "act-da-an", {
            class = "btn btn-primary btn-sm",
            text = "+ Reverse with OMP",
            on = {
                click = function(u)
                    require("run_inspector").openReverse(u, st, actions, U.trim(st.draft("da:path", "")))
                end,
            },
        }))
    elseif st.tab == "routing" then
        table.insert(topActs, h("button", "act-rnew", {
            class = "btn btn-primary btn-sm",
            text = "+ New route",
            on = {
                click = function(u)
                    require("view_global").openRoute(u, st, curModel.snapshot, nil, actions)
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
                    require("view_global").newNote(st)
                    renderFull(u)
                end,
            },
        }))
    end

    if snap then
        table.insert(topActs, h("button", "act-ref", {
            class = "btn btn-sm",
            text = "Refresh",
            on = { click = function(u) u.send("refresh", "click", "") end },
        }))
    end

    local bodyKids: { dom.VNode } = {}
    if not snap then
        bodyKids = { bootEl() }
    elseif missingModule(TAB_MODULES[st.tab]) then
        bodyKids = { loadingEl() }
    elseif st.tab == "swarm" then
        ensureCam()
        bodyKids = require("view_swarm").render(st, snap, curModel, actions)
    elseif st.tab == "vault" then
        if st.vaultMode == "graph" then
            ensureVgraph()
        end

        bodyKids = require("view_vault").render(st, snap, curModel, actions)
    elseif st.tab == "providers" then
        bodyKids = require("view_global").renderProviders(st, snap, actions)
    elseif st.tab == "routing" then
        bodyKids = require("view_global").renderRouting(st, snap, curModel, actions)
    elseif st.tab == "disassembler" then
        bodyKids = require("view_disasm").render(st, snap, curModel, actions)
    elseif st.tab == "mcps" then
        bodyKids = require("view_global").renderMcps(st, snap, curModel, actions)
    elseif st.tab == "notes" then
        bodyKids = require("view_global").renderNotes(st, snap, curModel, actions)
    elseif st.tab == "usage" then
        bodyKids = require("view_meta").renderUsage(st, snap, actions)
    elseif st.tab == "settings" then
        bodyKids = require("view_meta").renderSettings(st, snap, curModel, actions)
    else
        bodyKids = require("view_meta").renderShare(st, snap, curModel, actions)
    end

    local scopeText = if not isProjectTab then "Global · all projects" elseif projName ~= "" then "Project · " .. projName else ""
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
                contextmenu = function(u, ev)
                    st.ctxMenu = {
                        x = ev.x or 0,
                        y = ev.y or 0,
                        target = require("ctxmenu").resolveTarget(st, ev.target, ev.value, parentOf),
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
                    h("span", "hub-vr", { class = "mono", text = if snap then "v" .. tostring(snap.version) else "" }),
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
                h("div", "hub-nt", { class = "hub-notices" }, if snap then noticeEls(snap) else {}),
                h("div", "hub-bd", { class = bodyClass }, bodyKids),
            }),
        }),
    }

    if st.ctxMenu ~= nil then
        for _, mn in require("ctxmenu").render(st, snap, curModel, actions) do
            table.insert(rootNodes, mn)
        end
    end

    renderer:render(ui, rootNodes)
    if handlingEvent then
        syncSelectedRun(ui)
        syncRunView(ui)
    end

    wakeCanvas(ui)
    syncClockTimer(ui)
end

local function loadModules(ui: PaneUI)
    local name = missingModule(TAB_MODULES[st.tab]) or missingModule(MODULES)
    if not name then
        return
    end

    require(name)
    loadedModules[name] = true
    if table.find(TAB_MODULES[st.tab], name) and not missingModule(TAB_MODULES[st.tab]) then
        renderFull(ui)
    end

    ui.after(1, loadModules)
end

local function shownProject(): string
    local snap = curModel.snapshot
    return if snap then tostring(snap.vault.activeProject) else ""
end

local function settleVault(ui: PaneUI)
    if loadedModules.view_vault then
        require("view_vault").settle(ui, st, curModel, actions)
    end
end

return {
    mount = function(ui: PaneUI, model: any)
        curModel = model or {}
        U.setClock(curModel.clock.now, curModel.clock.offset)
        refPrefix = tostring(math.random(1, 2 ^ 30)) .. string.gsub(tostring({}), "[^%w]", "") .. "-"
        for _, answer in curModel.answers do
            seenAnswer = math.max(seenAnswer, answer.seq)
        end

        if type(curModel.tab) == "string" and curModel.tab ~= "" then
            st.tab = curModel.tab
        end

        if type(curModel.selectedRunId) == "string" and curModel.selectedRunId ~= "" then
            st.selectedRunId = curModel.selectedRunId
            sentRunId = st.selectedRunId
        end

        if type(curModel.selectedNotePath) == "string" and curModel.selectedNotePath ~= "" then
            st.selectedNotePath = curModel.selectedNotePath
        end

        if type(curModel.selectedGlobalNoteId) == "string" and curModel.selectedGlobalNoteId ~= "" then
            st.selectedGlobalNoteId = curModel.selectedGlobalNoteId
        end

        settleVault(ui)
        renderFull(ui)
        ui.after(1, loadModules)
    end,
    update = function(ui: PaneUI, model: any)
        local prevTab = curModel and curModel.tab
        local prevProject = shownProject()
        local prevRun = curModel and curModel.selectedRunId
        local prevNote = curModel and curModel.selectedNotePath
        local prevSession = curModel.session
        local wasSearching = curModel.vaultSearch ~= nil
        curModel = model or {}
        U.setClock(curModel.clock.now, curModel.clock.offset)
        if curModel.session ~= prevSession then
            dropWaiting(ui)
        end

        deliverAnswers(ui)
        if type(curModel.selectedRunId) == "string" and curModel.selectedRunId ~= "" and curModel.selectedRunId ~= prevRun then
            st.selectedRunId = curModel.selectedRunId
            st.selectedTernPane = nil
            sentRunId = st.selectedRunId
            requestedView = string.gsub(requestedView, ":.*$", ":" .. sentRunId)
        end

        if type(curModel.tab) == "string" and curModel.tab ~= "" and curModel.tab ~= prevTab and curModel.tab ~= st.tab then
            st.tab = curModel.tab
            st.typedKeys = nil
        end

        if curModel.selectedNotePath ~= prevNote then
            st.selectedNotePath = curModel.selectedNotePath
        end

        settleVault(ui)

        if type(curModel.selectedGlobalNoteId) == "string" and curModel.selectedGlobalNoteId ~= "" and not st.noteIsNew then
            st.selectedGlobalNoteId = curModel.selectedGlobalNoteId
        end

        if wasSearching and curModel.vaultSearch == nil then
            st.vaultFullTextActive = false
        end

        if prevProject ~= "" and shownProject() ~= prevProject then
            st.vaultFullTextActive = false
            if st.vgraph then
                st.vgraph.sig = ""
                st.vgraph.needBloom = true
                st.vgraph.needFit = true
            end
        end

        if st.tab == "vault" and st.vaultMode == "graph" and st.vgraph and st.vgraph.dragging then
            return
        end

        renderFull(ui)
    end,
    event = function(ui: PaneUI, ev: PaneEvent)
        handlingEvent = true
        renderer:dispatch(ui, ev)
        if isCanvasControl(ev.key) then
            touchCanvas(ui)
        end

        handlingEvent = false
    end,
    unmount = function(ui: PaneUI)
        if canvasTimer ~= nil then
            ui.cancel(canvasTimer)
            canvasTimer = nil
            canvasRate = 0
        end

        if clockTimer ~= nil then
            ui.cancel(clockTimer)
            clockTimer = nil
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
