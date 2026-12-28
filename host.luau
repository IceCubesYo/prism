local rpc = require("./host/rpc")
local windows = require("./host/windows")
local clockInfo = require("./host/clock")
local disasm = require("./host/disasm")
local workerLens = require("./host/lens")

local SAFETY_REFRESH_MS = 30000
local LIVE_SUMMARY_MS = 10000
local TOOL_TIMEOUT_MS = 120000
local WINDOW_ANSWER_MS = 15000
local ANSWERS_KEPT = 64
local STARTS_RUN: { [string]: boolean } = { ai_hub_launch_run = true, ai_hub_retry_run = true }
local NOT_CONFIRMED = "Tern did not confirm the message. Look at the agent before you send it again."
local NO_WINDOW = "This pane is not connected to a Tern window yet. Try again in a moment."

type RunView = { id: string, shown: string?, transcript: any, changes: any, prompt: any, loading: string?, error: string? }
type Answer = { seq: number, ref: string, ok: boolean, message: string, details: any }

type BlockState = {
    pane: number,
    cx: BlockCx,
    tab: string,
    project: string,
    tabProject: string?,
    nextProject: string?,
    cols: number?,
    rows: number?,
    selectedRunId: string,
    selectedNotePath: string,
    selectedGlobalNoteId: string,
    upload: { string },
    editDoc: any,
    editPath: string,
    editError: { path: string, message: string }?,
    noteError: { path: string, message: string }?,
    editProject: string,
    session: number,
    answers: { Answer },
    awaitingWindow: { [string]: string },
    importPreview: { loading: boolean, error: string?, data: any }?,
    importSeq: number,
    runView: RunView?,
    viewPart: string,
    viewDue: boolean,
    viewLoading: boolean,
    viewSettled: boolean,
    fsBrowser: any,
    browseSeq: number,
    disasmScanDir: string,
    disasmScanBins: any,
    snapshot: any,
    runDetail: any,
    noteDoc: any,
    vaultGraph: any,
    graphStale: boolean,
    vaultSearch: { query: string, loading: boolean, error: string? }?,
    vaultSearchHits: any,
    searchSeq: number,
    routeTest: any,
    exportedConfigJson: string?,
    exportError: string?,
    err: string?,
    loadedAt: number?,
    requestedAt: number,
    loading: boolean,
    loadAgain: boolean,
    loadToken: number,
    announce: boolean,
    dirty: boolean,
    shown: boolean,
}

type SummaryState = { data: any, loadedAt: number?, loading: boolean, again: boolean }

local openBlocks: { [number]: BlockState } = {}
local summaries: { [string]: SummaryState } = {}
local projectIds: { [string]: string } = {}
local idsLoading = false
local idsAgain = false
local watched = ""
local safetyTimer: TimerHandle? = nil
local lastSeq = os.time() * 1000
local setupHidden = tern.kv.get("setup_hidden") == true
local engine: rpc.Client

local function nextSeq(): number
    lastSeq += 1
    return lastSeq
end

local function epochMs(): number
    return os.time() * 1000
end

local function engineInfo(loadedAt: number?): any
    local status = engine.status
    return { state = status.state, error = status.error, hint = status.hint, staleSince = if status.state ~= "ready" then loadedAt else nil }
end

local function optional(text: string): string?
    return if text ~= "" then text else nil
end

local function firstLine(text: any, fallback: string): string
    return string.match(tostring(text or ""), "^([^\r\n]+)") or fallback
end

local function isCurrent(bs: BlockState): boolean
    return openBlocks[bs.pane] == bs
end

local function shownProject(bs: BlockState): string
    return if bs.snapshot then bs.snapshot.vault.activeProject else bs.project
end

local function agentsOf(window: windows.WindowState, project: string): { any }
    local found: { any } = {}
    for _, agent in window.agents do
        if projectIds[agent.cwd] == project then
            table.insert(found, agent)
        end
    end

    return found
end

local function answer(bs: BlockState, ref: string, ok: boolean, message: string, details: any?)
    if ref == "" or not isCurrent(bs) then
        return
    end

    table.insert(bs.answers, { seq = nextSeq(), ref = ref, ok = ok, message = message, details = if type(details) == "table" then details else {} })
    if #bs.answers > ANSWERS_KEPT then
        table.remove(bs.answers, 1)
    end

    bs.cx:render()
end

local function publishStatus(window: windows.WindowState)
    local summary = summaries[window.project or ""]
    local data = if summary then summary.data else nil
    local agentPanes: { number } = {}
    for _, agent in agentsOf(window, if data then tostring(data.projectId) else "") do
        table.insert(agentPanes, agent.pane)
    end

    local hubs: { [string]: string } = {}
    for key in window.panes do
        local bs = openBlocks[tonumber(key) or 0]
        if bs then
            hubs[key] = bs.project
        end
    end

    windows.publish(window, { project = window.project, summary = data, agentPanes = tern.json.array(agentPanes), hubs = hubs, engine = engineInfo(if summary then summary.loadedAt else nil) })
end

local function publishAll()
    for _, window in windows.alive() do
        publishStatus(window)
    end
end

local function loadSummary(project: string)
    local summary = summaries[project]
    if not summary then
        summary = { data = nil, loadedAt = nil, loading = false, again = false }
        summaries[project] = summary
    end

    if summary.loading then
        summary.again = true
        return
    end

    summary.loading = true
    engine.request({ op = "summary", args = { project = optional(project) } }, function(ok, data)
        summary.loading = false
        if ok and type(data) == "table" then
            summary.data = data
            summary.loadedAt = epochMs()
            publishAll()
        end

        if summary.again then
            summary.again = false
            loadSummary(project)
        end
    end)
end

local function loadProjectIds()
    if idsLoading then
        idsAgain = true
        return
    end

    local folders: { string } = {}
    for _, window in windows.alive() do
        for _, agent in window.agents do
            if agent.cwd ~= "" and not table.find(folders, agent.cwd) then
                table.insert(folders, agent.cwd)
            end
        end
    end

    if #folders == 0 then
        return
    end

    idsLoading = true
    engine.request({ op = "project_ids", args = { folders = folders } }, function(ok, data)
        idsLoading = false
        if ok then
            local changed = false
            for folder, id in data do
                changed = changed or projectIds[folder] ~= id
            end

            projectIds = data
            if changed then
                publishAll()
                for _, bs in openBlocks do
                    bs.cx:render()
                end
            end
        end

        if idsAgain then
            idsAgain = false
            loadProjectIds()
        end
    end)
end

local function windowProjects(): { [string]: boolean }
    local projects: { [string]: boolean } = {}
    for _, window in windows.alive() do
        if window.project then
            projects[window.project] = true
        end
    end

    return projects
end

local function loadSummaries()
    local projects = windowProjects()
    for project in summaries do
        if not projects[project] then
            summaries[project] = nil
        end
    end

    for project in projects do
        loadSummary(project)
    end
end

local function updateWatch()
    if engine.status.state ~= "ready" then
        return
    end

    local wanted: { [string]: boolean } = {}
    for _, bs in openBlocks do
        if bs.shown then
            wanted[bs.project] = true
        end
    end

    local projects: { string } = {}
    for project in wanted do
        if project ~= "" then
            table.insert(projects, project)
        end
    end

    table.sort(projects)
    local signature = table.concat(projects, "\n")
    if signature == watched then
        return
    end

    watched = signature
    engine.request({ op = "watch", args = { projects = tern.json.array(projects) } }, function(ok, _data, message)
        if not ok then
            tern.log.debug("watch failed:", tostring(message))
        end
    end)
end

local function applyState(bs: BlockState, runId: string, notePath: string, data: any)
    bs.snapshot = data.snapshot
    bs.err = nil
    bs.loadedAt = epochMs()
    if bs.selectedRunId == runId then
        bs.runDetail = data.runDetail
    end

    if bs.selectedNotePath == notePath then
        bs.noteDoc = data.noteDoc
        if data.noteDoc then
            bs.noteError = nil
        elseif notePath ~= "" and not bs.noteError then
            bs.noteError = { path = notePath, message = "It was deleted or moved." }
        end
    end

    if data.vaultGraph then
        bs.vaultGraph = data.vaultGraph
    end
end

local RUN_VIEW_OPS: { [string]: string } = { transcript = "run_transcript", changes = "run_changes", prompt = "run_prompt" }

local function requestRunView(id: string, part: string, reply: rpc.Reply)
    engine.request({ op = RUN_VIEW_OPS[part], args = { id = id, limit = if part == "transcript" then 200 else nil } }, reply)
end

local function isRunning(bs: BlockState, id: string): boolean
    local summary = bs.snapshot and bs.snapshot.runsSummary
    if type(summary) == "table" and type(summary.runs) == "table" then
        for _, run in summary.runs do
            if run.id == id then
                return run.status == "running"
            end
        end
    end

    return type(bs.runDetail) == "table" and bs.runDetail.id == id and bs.runDetail.status == "running"
end

local function reloadRunView(bs: BlockState)
    local view = bs.runView
    local part = if view then view.shown else nil
    if not view or not bs.shown or bs.viewLoading or view.loading or (part ~= "transcript" and part ~= "changes") then
        return
    end

    local running = isRunning(bs, view.id)
    if (running and not bs.viewDue) or (not running and bs.viewSettled) then
        return
    end

    bs.viewDue = false
    bs.viewLoading = true
    bs.viewSettled = not running
    requestRunView(view.id, part, function(ok, data)
        bs.viewLoading = false
        if not isCurrent(bs) then
            return
        end

        if bs.runView == view then
            if ok then
                (view :: any)[part] = data
                bs.cx:render()
            else
                bs.viewSettled = false
            end
        end

        if ok then
            reloadRunView(bs)
        end
    end)
end

local function loadRunView(bs: BlockState, part: string, id: string)
    local view = bs.runView
    if part == "none" and view then
        view.shown = nil
    end

    if not RUN_VIEW_OPS[part] or id == "" then
        return
    end

    if not view or view.id ~= id then
        view = { id = id, shown = nil, transcript = nil, changes = nil, prompt = nil, loading = nil, error = nil }
        bs.runView = view
    end

    local current = view :: any
    current.shown = part
    if current.loading == part then
        return
    end

    current.loading = part
    current.error = nil
    bs.viewDue = false
    bs.viewSettled = not isRunning(bs, id)
    requestRunView(id, part, function(ok, data, message)
        if not isCurrent(bs) or bs.runView ~= current then
            return
        end

        if current.loading == part then
            current.loading = nil
        end

        if ok then
            current[part] = data
        else
            current.error = tostring(message or "This could not be loaded")
        end

        bs.cx:render()
        reloadRunView(bs)
    end)
end

local function selectRun(bs: BlockState, id: string)
    bs.selectedRunId = id
    local view = bs.runView
    if not view or view.id ~= id then
        bs.runView = nil
        loadRunView(bs, bs.viewPart, id)
    end

    engine.request({ op = "run_detail", args = { id = id } }, function(ok, data)
        if isCurrent(bs) and bs.selectedRunId == id and ok then
            bs.runDetail = data
            bs.cx:render()
        end
    end)
end

local function keepSelection(bs: BlockState, requestedRunId: string)
    if bs.selectedRunId ~= requestedRunId then
        return
    end

    local summary = bs.snapshot and bs.snapshot.runsSummary
    local runs = if type(summary) == "table" and type(summary.runs) == "table" then summary.runs else {}
    for _, run in runs do
        if run.id == requestedRunId then
            return
        end
    end

    if requestedRunId ~= "" and type(bs.runDetail) == "table" and bs.runDetail.id == requestedRunId then
        return
    end

    if runs[1] then
        selectRun(bs, runs[1].id)
    else
        bs.selectedRunId = ""
        bs.runDetail = nil
        bs.runView = nil
    end
end

local function loadBlock(bs: BlockState)
    bs.dirty = false
    if bs.loading then
        bs.loadAgain = true
        return
    end

    bs.loading = true
    bs.requestedAt = tern.now()
    bs.loadToken += 1
    local token = bs.loadToken
    local runId = bs.selectedRunId
    local notePath = bs.selectedNotePath
    local includeGraph = bs.tab == "vault" and bs.graphStale
    if includeGraph then
        bs.graphStale = false
    end

    local args = { project = optional(bs.project), selectedRunId = optional(runId), selectedNotePath = optional(notePath), includeGraph = includeGraph, tab = bs.tab }
    engine.request({ op = "state", args = args }, function(ok, data, message)
        if not isCurrent(bs) or bs.loadToken ~= token then
            return
        end

        bs.loading = false
        local loaded = ok and type(data) == "table"
        if loaded then
            applyState(bs, runId, notePath, data)
            keepSelection(bs, runId)
        else
            bs.err = tostring(message or "Prism could not load this project")
            bs.graphStale = bs.graphStale or includeGraph
        end

        if bs.announce then
            bs.announce = false
            if loaded then
                bs.cx:toast("info", "Prism", "Refreshed")
            else
                bs.cx:toast("error", "Refresh failed", tostring(bs.err))
            end
        end

        bs.cx:render()
        reloadRunView(bs)
        if bs.loadAgain then
            bs.loadAgain = false
            loadBlock(bs)
        end
    end)
end

local function refreshBlock(bs: BlockState, vaultChanged: boolean)
    bs.graphStale = bs.graphStale or vaultChanged
    if bs.shown then
        loadBlock(bs)
    else
        bs.dirty = true
    end
end

local function refreshBlocks(vaultChanged: boolean)
    for _, bs in openBlocks do
        refreshBlock(bs, vaultChanged)
    end
end

local function updateShown()
    for _, bs in openBlocks do
        local shown = windows.isVisible(bs.pane)
        local appeared = shown and not bs.shown
        bs.shown = shown
        if appeared and (bs.dirty or tern.now() - bs.requestedAt >= SAFETY_REFRESH_MS) then
            loadBlock(bs)
        end
    end

    updateWatch()
end

local function hasUnwatchedLiveRuns(): boolean
    if watched ~= "" then
        return false
    end

    for _, summary in summaries do
        if summary.data and (tonumber(summary.data.activeRuns) or 0) > 0 then
            return true
        end
    end

    return false
end

local function scheduleSafetyRefresh()
    if safetyTimer or (next(openBlocks) == nil and next(windows.alive()) == nil) then
        return
    end

    safetyTimer = tern.timer(if hasUnwatchedLiveRuns() then LIVE_SUMMARY_MS else SAFETY_REFRESH_MS, function()
        safetyTimer = nil
        updateShown()
        for _, bs in openBlocks do
            bs.viewDue = true
            if bs.shown and tern.now() - bs.requestedAt >= SAFETY_REFRESH_MS / 2 then
                loadBlock(bs)
            end
        end

        loadSummaries()
        loadProjectIds()
        scheduleSafetyRefresh()
    end)
end

local function onEngineStatus(status: rpc.EngineStatus)
    if status.state == "ready" then
        watched = ""
        updateWatch()
        refreshBlocks(true)
        loadSummaries()
        loadProjectIds()
    end

    publishAll()
    for _, bs in openBlocks do
        bs.cx:render()
    end
end

local function onEngineChanged(areas: { string })
    if table.find(areas, "runs") then
        for _, bs in openBlocks do
            bs.viewDue = true
        end
    end

    if table.find(areas, "config") then
        loadProjectIds()
    end

    refreshBlocks(table.find(areas, "vault") ~= nil)
    loadSummaries()
end

engine = rpc.new(tern.plugin.dir .. "/core/mcp-app/dist/hub-rpc.mjs", onEngineStatus, onEngineChanged)

local function closeEdit(bs: BlockState)
    bs.editDoc = nil
    bs.editError = nil
    bs.editPath = ""
end

local function setProject(bs: BlockState, project: string)
    if bs.project == project then
        return
    end

    bs.project = project
    bs.selectedRunId = ""
    bs.selectedNotePath = ""
    bs.runDetail = nil
    closeEdit(bs)
    bs.noteDoc = nil
    bs.noteError = nil
    bs.runView = nil
    bs.vaultGraph = nil
    bs.vaultSearch = nil
    bs.vaultSearchHits = nil
    bs.searchSeq += 1
    bs.graphStale = true
    bs.loading = false
    bs.loadAgain = false
    bs.loadToken += 1
    updateWatch()
    publishAll()
end

local function followTabProject(bs: BlockState)
    local project = bs.nextProject
    if not project or bs.editPath ~= "" then
        return
    end

    bs.nextProject = nil
    if project ~= bs.project then
        setProject(bs, project)
        refreshBlock(bs, true)
    end
end

local function selectNote(bs: BlockState, path: string)
    local project = bs.project
    bs.selectedNotePath = path
    bs.noteError = nil
    engine.request({ op = "vault_read", args = { project = optional(project), path = path } }, function(ok, data, message)
        if not isCurrent(bs) or bs.selectedNotePath ~= path or bs.project ~= project then
            return
        end

        if ok then
            bs.noteDoc = data
        else
            bs.noteError = { path = path, message = tostring(message or "This note could not be read") }
            bs.cx:toast("error", "Note not opened", tostring(message or path))
        end

        bs.cx:render()
    end)
end

local function followNoteChange(bs: BlockState, tool: string, data: any)
    if tool ~= "vault_write" and tool ~= "vault_rename" and tool ~= "vault_delete" then
        return
    end

    local isEditingOther = bs.editPath ~= "" and bs.editPath ~= (data.from or data.path)
    if tool == "vault_write" or (tool == "vault_rename" and not isEditingOther) then
        closeEdit(bs)
        selectNote(bs, data.path or data.to)
        followTabProject(bs)
    elseif tool == "vault_delete" then
        if bs.selectedNotePath == data.path then
            bs.selectedNotePath = ""
            bs.noteDoc = nil
            bs.noteError = nil
        end

        if not isEditingOther then
            closeEdit(bs)
            followTabProject(bs)
        end
    end
end

local function startedRunId(data: any): string
    local result = if type(data.result) == "table" then data.result else {}
    return tostring(if type(result.run) == "table" then result.run.runId else data.runId)
end

local function clearImportPreview(bs: BlockState)
    bs.importPreview = nil
    bs.importSeq += 1
end

local function previewImport(bs: BlockState, ref: string, args: { [string]: any }, text: string)
    bs.importSeq += 1
    local seq = bs.importSeq
    bs.importPreview = { loading = true }
    args.configJson = text
    args.preview = true
    engine.request({ tool = "ai_hub_import_config", args = args }, function(ok, data, message)
        answer(bs, ref, ok, tostring(message or ""))
        if not isCurrent(bs) or bs.importSeq ~= seq then
            return
        end

        bs.importPreview = { loading = false, error = if ok then nil else tostring(message or "This config could not be read"), data = if ok then data else nil }
        bs.cx:render()
    end, TOOL_TIMEOUT_MS)
end

local function runTool(bs: BlockState, message: { [string]: any }, done: ((boolean, any, string) -> ())?)
    local project = bs.project
    engine.request(message, function(ok, data, text)
        if ok and isCurrent(bs) and bs.project == project then
            if STARTS_RUN[message.tool] then
                selectRun(bs, startedRunId(data))
            end

            followNoteChange(bs, message.tool, data)
        end

        if ok and message.tool == "ai_hub_import_config" then
            clearImportPreview(bs)
        end

        if isCurrent(bs) then
            bs.cx:toast(if ok then "success" else "error", "Prism", if ok then firstLine(text, "Done") else tostring(text or "The action failed"))
        end

        if done then
            done(ok, data, tostring(text or ""))
        end

        refreshBlocks(true)
    end, TOOL_TIMEOUT_MS)
end

local function isEditing(bs: BlockState, project: string, path: string): boolean
    return bs.editPath == path and bs.editProject == project
end

local function saveVaultNote(bs: BlockState, meta: any, content: string)
    engine.request({ op = "vault_save", args = { project = meta.project, path = meta.path, content = content, baseVersion = meta.baseVersion } }, function(ok, data, message)
        if not isCurrent(bs) then
            return
        end

        if ok and bs.editDoc and isEditing(bs, meta.project, meta.path) then
            local _, breaks = string.gsub(content, "\n", "")
            bs.editDoc = { path = meta.path, content = content, version = data.version, lineCount = breaks + (if string.sub(content, -1) == "\n" then 0 else 1) }
        end

        answer(bs, meta.ref, ok, if ok then "Saved" else tostring(message or "The note was not saved"), data)
        if ok then
            refreshBlocks(true)
        end
    end)
end

local function saveNoteCopy(bs: BlockState, meta: any, content: string, attempt: number)
    local copyPath = string.gsub(meta.path, "%.md$", "") .. "-copy" .. (if attempt > 1 then "-" .. tostring(attempt) else "") .. ".md"
    engine.request({ op = "vault_save", args = { project = meta.project, path = copyPath, content = content, baseVersion = "" } }, function(ok, data, message)
        if not isCurrent(bs) then
            return
        end

        if not ok and type(data) == "table" and data.conflict then
            saveNoteCopy(bs, meta, content, attempt + 1)
            return
        end

        if ok and isEditing(bs, meta.project, meta.path) then
            closeEdit(bs)
            selectNote(bs, data.path)
            followTabProject(bs)
        end

        answer(bs, meta.ref, ok, if ok then "Saved as " .. data.path else tostring(message or "The copy was not saved"), data)
        if ok then
            refreshBlocks(true)
        end
    end)
end

local function saveGlobalNote(bs: BlockState, meta: any, content: string)
    local args = { id = meta.id, title = meta.title, content = content, scope = meta.scope, enabled = meta.enabled }
    local selected = bs.selectedGlobalNoteId
    runTool(bs, { tool = "ai_hub_upsert_note", args = args }, function(ok, data, message)
        local id = if ok then data.result.id else nil
        if ok and bs.selectedGlobalNoteId == selected then
            bs.selectedGlobalNoteId = id
        end

        answer(bs, meta.ref, ok, message, { id = id })
    end)
end

local function answerFromWindow(bs: BlockState, ticket: string, ok: boolean, message: string): boolean
    local ref = bs.awaitingWindow[ticket]
    if not ref then
        return false
    end

    bs.awaitingWindow[ticket] = nil
    answer(bs, ref, ok, message)
    return true
end

local function messageAgent(bs: BlockState, ev: PaneEvent, meta: any, text: string)
    local ticket = tostring(nextSeq())
    if not windows.post(bs.pane, ev.client, "message_agent", { pane = meta.pane, text = text, ticket = ticket }) then
        bs.cx:toast("error", "Message not sent", NO_WINDOW)
        answer(bs, meta.ref, false, NO_WINDOW)
        return
    end

    bs.awaitingWindow[ticket] = meta.ref
    tern.timer(WINDOW_ANSWER_MS, function()
        if isCurrent(bs) and answerFromWindow(bs, ticket, false, NOT_CONFIRMED) then
            bs.cx:toast("error", "Message not confirmed", NOT_CONFIRMED)
        end
    end)
end

local function classifyTask(bs: BlockState, ref: string, prompt: string)
    engine.request({ tool = "ai_hub_classify_task", args = { prompt = prompt } }, function(ok, data, message)
        if not isCurrent(bs) then
            return
        end

        if ok and type(data) == "table" then
            bs.routeTest = data
        else
            bs.cx:toast("error", "Prompt not tested", tostring(message or ""))
        end

        answer(bs, ref, ok, tostring(message or ""))
        bs.cx:render()
    end, TOOL_TIMEOUT_MS)
end

local function copyText(bs: BlockState, text: string)
    if text ~= "" then
        bs.cx:copy(text)
        bs.cx:toast("info", "Copied")
    end
end

local uploads: { [string]: (bs: BlockState, meta: any, text: string, ev: PaneEvent) -> () } = {
    vault_note = saveVaultNote,
    global_note = saveGlobalNote,
}

function uploads.vault_note_copy(bs, meta, text)
    saveNoteCopy(bs, meta, text, 1)
end

function uploads.import_preview(bs, meta, text)
    previewImport(bs, meta.ref, meta.args, text)
end

function uploads.message_agent(bs, meta, text, ev)
    messageAgent(bs, ev, meta, text)
end

function uploads.classify_task(bs, meta, text)
    classifyTask(bs, meta.ref, text)
end

function uploads.copy_text(bs, meta, text)
    copyText(bs, text)
    answer(bs, meta.ref, true, "Copied")
end

function uploads.tool(bs, meta, text)
    local args = meta.args
    if meta.field then
        args[meta.field] = text
    end

    runTool(bs, { tool = meta.tool, args = args }, function(ok, _data, message)
        answer(bs, meta.ref, ok, message)
    end)
end

local function projectFolder(bs: BlockState): string?
    local project = bs.snapshot and bs.snapshot.vault and bs.snapshot.vault.project
    if project and type(project.workspacePath) == "string" and project.workspacePath ~= "" then
        return project.workspacePath
    end

    return if string.find(bs.project, "[/\\]") then bs.project else nil
end

local function askWindow(bs: BlockState, ev: PaneEvent, action: string, payload: any)
    if not windows.post(bs.pane, ev.client, action, payload) then
        bs.cx:toast("error", "Prism", NO_WINDOW)
    end
end

local function restartEngine(report: (boolean) -> ())
    engine.restart()
    engine.request({ op = "ping" }, function(ok)
        report(ok)
    end)
end

local function scanDisasmFolder(bs: BlockState, dir: string)
    bs.disasmScanDir = dir
    engine.request({ op = "scan_disasm_dir", args = { dir = dir } }, function(ok, data, message)
        if not isCurrent(bs) or bs.disasmScanDir ~= dir then
            return
        end

        bs.disasmScanBins = if ok and type(data) == "table" and type(data.binaries) == "table" then data.binaries else {}
        if ok then
            bs.cx:toast("info", "Scanned folder", tostring(#bs.disasmScanBins) .. " binary file(s) found")
        else
            bs.cx:toast("error", "Folder not scanned", tostring(message or dir))
        end

        bs.cx:render()
    end)
end

local handlers: { [string]: (bs: BlockState, value: string, ev: PaneEvent) -> () } = {}

function handlers.set_tab(bs, value)
    bs.tab = value
    loadBlock(bs)
end

function handlers.refresh(bs)
    bs.announce = true
    bs.graphStale = true
    loadBlock(bs)
end

function handlers.select_run(bs, value)
    selectRun(bs, value)
end

function handlers.load_run_view(bs, value, ev)
    bs.viewPart = ev.ev
    loadRunView(bs, ev.ev, value)
end

function handlers.select_note(bs, value)
    selectNote(bs, value)
end

function handlers.select_global_note(bs, value)
    bs.selectedGlobalNoteId = value
end

function handlers.edit_note(bs, value, ev)
    local project = ev.ev
    bs.editDoc = nil
    bs.editError = nil
    bs.editPath = value
    bs.editProject = project
    engine.request({ op = "vault_read", args = { project = project, path = value, full = true } }, function(ok, data, message)
        if not isCurrent(bs) or bs.editPath ~= value or bs.editProject ~= project then
            return
        end

        if ok and type(data) == "table" then
            bs.editDoc = { path = value, content = data.content, version = data.version, lineCount = data.lineCount }
        else
            bs.editPath = ""
            bs.editError = { path = value, message = tostring(message or "This note could not be read") }
            followTabProject(bs)
        end

        bs.cx:render()
    end)
end

function handlers.edit_note_close(bs)
    closeEdit(bs)
    followTabProject(bs)
end

function handlers.text_begin(bs)
    bs.upload = {}
end

function handlers.text_chunk(bs, value)
    table.insert(bs.upload, value)
end

function handlers.text_commit(bs, value, ev)
    local meta = tern.json.decode(value)
    local text = table.concat(bs.upload)
    bs.upload = {}
    uploads[meta.kind](bs, meta, text, ev)
end

function handlers.import_preview_clear(bs)
    clearImportPreview(bs)
end

function handlers.tool(bs, value, ev)
    local ref, argsJson = string.match(value, "^([^\n]*)\n(.*)$")
    runTool(bs, { tool = ev.ev, argsJson = argsJson }, function(ok, _data, message)
        answer(bs, ref :: string, ok, message)
    end)
end

function handlers.vault_search(bs, value)
    bs.searchSeq += 1
    local seq = bs.searchSeq
    if not bs.vaultSearch or bs.vaultSearch.query ~= value then
        bs.vaultSearchHits = nil
    end

    if not string.find(value, "%S") then
        bs.vaultSearch = nil
        return
    end

    bs.vaultSearch = { query = value, loading = true }
    engine.request({ tool = "vault_search", args = { project = optional(bs.project), query = value, limit = 30 } }, function(ok, data, message)
        if not isCurrent(bs) or bs.searchSeq ~= seq then
            return
        end

        bs.vaultSearch = { query = value, loading = false, error = if ok then nil else tostring(message or "The search failed") }
        bs.vaultSearchHits = if ok and type(data) == "table" and type(data.matches) == "table" then data.matches else {}

        bs.cx:render()
    end)
end

function handlers.export_config(bs)
    bs.exportedConfigJson = nil
    bs.exportError = nil
    bs.cx:render()
    engine.request({ tool = "ai_hub_export_config", args = {} }, function(ok, data, text)
        if not isCurrent(bs) then
            return
        end

        if ok then
            bs.exportedConfigJson = tostring((type(data) == "table" and data.configJson) or text or "")
        else
            bs.exportError = tostring(text or "The export failed")
            bs.cx:toast("error", "Configuration not exported", bs.exportError)
        end

        bs.cx:render()
    end, TOOL_TIMEOUT_MS)
end

function handlers.copy_text(bs, value)
    copyText(bs, value)
end

function handlers.copy_pane_id(bs)
    bs.cx:copy(tostring(bs.pane))
    bs.cx:toast("info", "Copied pane ID", "#" .. tostring(bs.pane))
end

function handlers.engine_retry(bs)
    restartEngine(function(ok)
        if not isCurrent(bs) then
            return
        end

        if ok then
            bs.cx:toast("success", "Prism engine is running")
        else
            bs.cx:toast("error", engine.status.error or "The Prism engine did not start", engine.status.hint)
        end
    end)
end

handlers.restart_rpc = handlers.engine_retry

function handlers.hide_setup(_bs, value)
    setupHidden = value == "1"
    tern.kv.set("setup_hidden", setupHidden)
    for _, bs in openBlocks do
        bs.cx:render()
    end
end

function handlers.open_url(bs, value)
    if value ~= "" then
        bs.cx:open(value)
    end
end

function handlers.browse_fs(bs, value, ev)
    bs.browseSeq += 1
    local seq = bs.browseSeq
    engine.request({ op = "browse_fs", args = { dir = value, projectDir = projectFolder(bs) or "", mustExist = ev.ev == "submit" } }, function(ok, data, message)
        if not isCurrent(bs) or bs.browseSeq ~= seq then
            return
        end

        if ok and type(data) == "table" then
            bs.fsBrowser = data
        else
            bs.fsBrowser = bs.fsBrowser or { error = tostring(message or "This folder could not be read") }
            bs.cx:toast("error", "Folder not opened", tostring(message or value))
        end

        bs.cx:render()
    end)
end

function handlers.select_disasm_folder(bs, value)
    if value ~= "" then
        scanDisasmFolder(bs, value)
    end
end

function handlers.reset_disasm_folder(bs)
    bs.disasmScanDir = ""
    bs.disasmScanBins = nil
end

function handlers.record_recent_disasm(bs, value)
    disasm.remember(shownProject(bs), value)
end

function handlers.remove_recent_disasm(bs, value)
    disasm.forget(shownProject(bs), value)
end

function handlers.open_disasm_file(bs, value, ev)
    if not tern.fs.exists(value) then
        bs.cx:toast("error", "File not found", value)
        return
    end

    disasm.remember(shownProject(bs), value)
    askWindow(bs, ev, "open_disasm_file", value)
end

function handlers.open_path(bs, value, ev)
    if tern.fs.exists(value) then
        askWindow(bs, ev, "open_path", value)
    else
        bs.cx:toast("error", "File not found", value)
    end
end

function handlers.open_omp(bs, _value, ev)
    askWindow(bs, ev, "open_omp", { cwd = projectFolder(bs) })
end

function handlers.omp_login(bs, value, ev)
    if string.find(value, "[^%w%-_%.]") then
        bs.cx:toast("error", "Sign-in not started", "“" .. value .. "” is not a provider name.")
        return
    end

    askWindow(bs, ev, "omp_login", { cwd = projectFolder(bs), provider = value })
end

function handlers.set_tern_disasm(bs, value, ev)
    askWindow(bs, ev, "set_tern_disasm", ev.ev .. "|" .. value)
end

for _, action in { "pane_cmd", "interrupt_pane", "focus_pane", "rebind_key", "unbind_key", "reset_key", "open_tern_settings" } do
    handlers[action] = function(bs, value, ev)
        askWindow(bs, ev, action, value)
    end
end

local function globalNote(bs: BlockState): (string, string)
    local notes = bs.snapshot and bs.snapshot.notes
    if type(notes) ~= "table" or #notes == 0 then
        return bs.selectedGlobalNoteId, ""
    end

    for _, note in notes do
        if tostring(note.id) == bs.selectedGlobalNoteId then
            return bs.selectedGlobalNoteId, tostring(note.content or "")
        end
    end

    return tostring(notes[1].id or ""), tostring(notes[1].content or "")
end

local function projectName(bs: BlockState): string
    local project = bs.snapshot and bs.snapshot.vault and bs.snapshot.vault.project
    return if project and type(project.name) == "string" then project.name else ""
end

local function savedText(saved: any, key: string, launch: string?): string
    if type(saved) == "table" and type(saved[key]) == "string" and saved[key] ~= "" then
        return saved[key]
    end

    return launch or ""
end

tern.block.define("hub", {
    init = function(cx: BlockCx, args: { string }, saved: any): BlockState
        local tab = savedText(saved, "tab", args[1])
        local project = savedText(saved, "project", if args[2] and args[2] ~= "" then args[2] else cx.cwd)
        local bs: BlockState = {
            pane = cx.pane,
            cx = cx,
            tab = if tab ~= "" then tab else "swarm",
            project = if project ~= "" then project else "general",
            tabProject = nil,
            nextProject = nil,
            selectedRunId = "",
            selectedNotePath = savedText(saved, "selectedNotePath", args[3]),
            selectedGlobalNoteId = "",
            upload = {},
            editDoc = nil,
            editPath = "",
            editError = nil,
            noteError = nil,
            editProject = "",
            session = nextSeq(),
            answers = {},
            awaitingWindow = {},
            importPreview = nil,
            importSeq = 0,
            runView = nil,
            viewPart = "none",
            viewDue = false,
            viewLoading = false,
            viewSettled = true,
            fsBrowser = nil,
            browseSeq = 0,
            disasmScanDir = "",
            disasmScanBins = nil,
            snapshot = nil,
            runDetail = nil,
            noteDoc = nil,
            vaultGraph = nil,
            graphStale = true,
            vaultSearch = nil,
            vaultSearchHits = nil,
            searchSeq = 0,
            routeTest = nil,
            exportedConfigJson = nil,
            exportError = nil,
            err = nil,
            loadedAt = nil,
            requestedAt = 0,
            loading = false,
            loadAgain = false,
            loadToken = 0,
            announce = false,
            dirty = false,
            shown = windows.isVisible(cx.pane),
        }
        openBlocks[cx.pane] = bs
        loadBlock(bs)
        updateWatch()
        publishAll()
        scheduleSafetyRefresh()
        return bs
    end,
    title = function(bs: BlockState): string?
        local name = projectName(bs)
        return if name ~= "" then "Prism · " .. name else "Prism"
    end,
    save = function(bs: BlockState): any
        return { tab = bs.tab, project = bs.project, selectedNotePath = bs.selectedNotePath }
    end,
    resize = function(bs: BlockState, cols: number, rows: number)
        bs.cols = cols
        bs.rows = rows
    end,
    model = function(bs: BlockState, cx: BlockCx): any
        local noteText = if bs.noteDoc and type(bs.noteDoc.content) == "string" then bs.noteDoc.content else ""
        local noteBody = string.gsub(noteText, "^%-%-%-\r?\n.-\r?\n%-%-%-\r?\n*", "")
        local globalNoteId, globalNoteText = globalNote(bs)
        local owner = windows.owner(bs.pane)
        local diff = if bs.runView and type(bs.runView.changes) == "table" then bs.runView.changes.diff else nil
        local output = if type(bs.runDetail) == "table" then bs.runDetail.outputTail else nil
        local status = engine.status
        return {
            pane = bs.pane,
            os = tern.runtime.os,
            paneMeta = if owner then owner.panes[tostring(bs.pane)] else nil,
            tab = bs.tab,
            cols = bs.cols or cx.cols,
            rows = bs.rows or cx.rows,
            clock = clockInfo(),
            engine = engineInfo(bs.loadedAt),
            projectName = projectName(bs),
            selectedRunId = bs.selectedRunId,
            selectedNotePath = bs.selectedNotePath,
            selectedGlobalNoteId = globalNoteId,
            snapshot = bs.snapshot,
            runDetail = bs.runDetail,
            runView = bs.runView,
            noteDoc = bs.noteDoc,
            noteError = bs.noteError,
            editDoc = bs.editDoc,
            editError = bs.editError,
            session = bs.session,
            answers = bs.answers,
            importPreview = bs.importPreview,
            vaultGraph = bs.vaultGraph,
            vaultSearch = bs.vaultSearch,
            vaultSearchHits = bs.vaultSearchHits,
            routeTest = bs.routeTest,
            exportedConfigJson = bs.exportedConfigJson or "",
            exportError = bs.exportError,
            setupHidden = setupHidden,
            ternAgents = if owner then agentsOf(owner, shownProject(bs)) else {},
            ternDisasm = if owner then owner.disasm else {},
            fsBrowser = bs.fsBrowser,
            recentDisasm = disasm.recent(shownProject(bs)),
            disasmScanDir = bs.disasmScanDir,
            disasmScanBins = bs.disasmScanBins,
            keybinds = if owner then owner.keybinds else {},
            error = if status.state == "failed" then tostring(status.error) .. ". " .. tostring(status.hint) else bs.err,
            nativeLeaves = {
                vaultDoc = { kind = "markdown", text = noteBody },
                noteDoc = { kind = "markdown", text = globalNoteText },
                runOutput = if type(output) == "string" and output ~= "" then { kind = "markdown", text = output } else nil,
                runDiff = if type(diff) == "string" and diff ~= "" then { kind = "diff", text = diff } else nil,
            },
        }
    end,
    event = function(bs: BlockState, ev: PaneEvent)
        local handler = handlers[ev.key]
        if handler then
            handler(bs, ev.value or "", ev)
        end
    end,
    unmount = function(_bs: BlockState, cx: BlockCx)
        openBlocks[cx.pane] = nil
        updateWatch()
    end,
})

tern.lens.define("worker", workerLens)

local function onWindowUpdate(ev: HostMessage): any
    local window = windows.update(ev)
    if type(ev.data.project) == "string" then
        loadSummary(ev.data.project)
    end

    for _, agent in window.agents do
        if agent.cwd ~= "" and not projectIds[agent.cwd] then
            loadProjectIds()
            break
        end
    end

    publishStatus(window)
    for key, meta in window.panes do
        local bs = openBlocks[tonumber(key) or 0]
        if bs then
            local first = bs.tabProject == nil
            local moved = meta.project ~= bs.tabProject
            bs.tabProject = meta.project
            if moved and not first and meta.project ~= "" then
                bs.nextProject = meta.project
                followTabProject(bs)
            end

            bs.cx:render()
        end
    end

    updateShown()
    return { ok = true }
end

local function onNavigate(data: any): any
    local bs = openBlocks[tonumber(data.pane) or 0]
    if not bs then
        return { ok = false }
    end

    if type(data.tab) == "string" and data.tab ~= "" then
        bs.tab = data.tab
    end

    local project = tostring(data.project or "")
    local notePath = tostring(data.notePath or "")
    local isElsewhere = project ~= "" and project ~= bs.project
    if isElsewhere and bs.editPath ~= "" then
        bs.nextProject = project
        if notePath ~= "" then
            bs.cx:toast("warning", "Document not opened", "Close the editor first. It still has " .. bs.editPath .. " from another project open.")
        end
    else
        if isElsewhere then
            setProject(bs, project)
        end

        if notePath ~= "" then
            selectNote(bs, notePath)
            if bs.editPath ~= "" and bs.editPath ~= notePath then
                bs.cx:toast("info", "Document selected", "Close the editor to read it.")
            end
        end
    end

    loadBlock(bs)
    bs.cx:render()
    return { ok = true }
end

local function answerWith(ev: HostMessage, message: { [string]: any })
    engine.request(message, function(ok, data, text)
        ev:reply({ ok = ok, data = data, error = if ok then nil else tostring(text or "The action failed"), hint = engine.status.hint })
    end)
end

tern.on("message", function(ev: HostMessage)
    local data = ev.data
    if data.action == "listen" then
        windows.listen(ev)
        scheduleSafetyRefresh()
        return nil
    elseif data.action == "update" then
        return onWindowUpdate(ev)
    elseif data.action == "navigate" then
        return onNavigate(data)
    elseif data.action == "quick_run" then
        engine.request({ tool = "ai_hub_launch_run", args = { prompt = data.prompt, category = data.category, project = data.project, cwd = data.cwd } }, function(ok, started, text)
            ev:reply({ ok = ok, error = if ok then nil else tostring(text or "The action failed") })
            for _, bs in openBlocks do
                if ok and bs.shown and bs.project == data.project then
                    selectRun(bs, startedRunId(started))
                end
            end

            refreshBlocks(false)
            loadSummaries()
        end, TOOL_TIMEOUT_MS)
        return nil
    elseif data.action == "pane_answer" then
        local bs = openBlocks[tonumber(data.pane) or 0]
        if bs then
            answerFromWindow(bs, tostring(data.ticket), data.ok == true, tostring(data.message or ""))
        end

        return { ok = true }
    elseif data.action == "omp_login_closed" then
        engine.request({ tool = "ai_hub_omp_refresh_models", args = {} }, function()
            refreshBlocks(false)
        end, TOOL_TIMEOUT_MS)
        return { ok = true }
    elseif data.action == "vault_index" then
        answerWith(ev, { op = "vault_index", args = { project = data.project } })
        return nil
    elseif data.action == "vault_search" then
        answerWith(ev, { tool = "vault_search", args = { project = data.project, query = data.query, limit = 50 } })
        return nil
    elseif data.action == "restart_engine" then
        restartEngine(function(ok)
            ev:reply({ ok = ok, error = engine.status.error, hint = engine.status.hint })
        end)
        return nil
    end

    return nil
end)

tern.on("unload", function()
    if safetyTimer then
        safetyTimer:cancel()
        safetyTimer = nil
    end

    engine.stop()
end)

engine.start()
