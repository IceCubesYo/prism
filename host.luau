local rpcChild: Child? = nil
local rpcReady = false
local unloading = false
local restartAttempts = 0
local nextReqId = 0

type PendingReq = {
    cb: (boolean, any, string?) -> (),
}
local pending: { [number]: PendingReq } = {}
local queued: { { id: number, payload: { [string]: any }, cb: (boolean, any, string?) -> () } } = {}

type BlockState = {
    pane: number,
    cx: BlockCx,
    tab: string,
    project: string,
    cols: number?,
    rows: number?,
    selectedRunId: string,
    selectedNotePath: string,
    selectedGlobalNoteId: string,
    noteChunks: { string },
    fsBrowser: any,
    disasmScanDir: string,
    disasmScanBins: any,
    snapshot: any,
    runDetail: any,
    noteDoc: any,
    vaultGraph: any,
    vaultSearchHits: any,
    routeTest: any,
    exportedConfigJson: string?,
    err: string?,
}

local openBlocks: { [number]: BlockState } = {}
local windowMeta: { keybinds: { any }, ternAgents: { any }, ternAgentsByPane: { [string]: { any } }, ternDisasm: { [string]: any }, paneMeta: any, paneMetaByPane: { [string]: any } } = { keybinds = {}, ternAgents = {}, ternAgentsByPane = {}, ternDisasm = {}, paneMeta = nil, paneMetaByPane = {} }
local hostSummary = { activeRuns = 0, totalRuns = 0, projectName = "", noteCount = 0 }
local winReqSeq = (function(): number
    local ok, req = pcall(tern.kv.get, "win_req")
    if ok and type(req) == "table" and tonumber(req.seq) then
        return tonumber(req.seq) :: number
    end

    return 0
end)()
local pollTimer: TimerHandle? = nil

local function rpcScript(): string
    return tern.plugin.dir .. "/core/mcp-app/dist/hub-rpc.mjs"
end

local function nodeBin(): string
    local envNode = tern.getenv("AI_ORCHESTRATOR_NODE")
    if envNode and envNode ~= "" then
        return envNode
    end

    return "node"
end

local function flushQueue()
    if not rpcReady or not rpcChild then
        return
    end

    local q = queued
    queued = {}
    for _, item in q do
        pending[item.id] = { cb = item.cb }
        local ok = pcall(function()
            (rpcChild :: Child):write(tern.json.encode(item.payload) .. "\n")
        end)
        if not ok then
            pending[item.id] = nil
            item.cb(false, nil, "Failed to write to RPC worker")
        end
    end
end

local startRpc: () -> ()

local function rpcCall(op: string, args: { [string]: any }?, cb: (boolean, any, string?) -> ())
    nextReqId += 1
    local id = nextReqId
    local payload: { [string]: any } = { id = id, op = op, args = args or {} }
    if rpcReady and rpcChild then
        pending[id] = { cb = cb }
        local ok = pcall(function()
            (rpcChild :: Child):write(tern.json.encode(payload) .. "\n")
        end)
        if not ok then
            pending[id] = nil
            cb(false, nil, "RPC write failed")
        end
    else
        table.insert(queued, { id = id, payload = payload, cb = cb })
        startRpc()
    end
end

local function rpcTool(tool: string, args: { [string]: any }?, cb: (boolean, any, string?) -> ())
    nextReqId += 1
    local id = nextReqId
    local payload: { [string]: any } = { id = id, tool = tool, args = args or {} }
    if rpcReady and rpcChild then
        pending[id] = { cb = cb }
        local ok = pcall(function()
            (rpcChild :: Child):write(tern.json.encode(payload) .. "\n")
        end)
        if not ok then
            pending[id] = nil
            cb(false, nil, "RPC write failed")
        end
    else
        table.insert(queued, { id = id, payload = payload, cb = cb })
        startRpc()
    end
end

local function rpcToolRaw(tool: string, argsJson: string, cb: (boolean, any, string?) -> ())
    nextReqId += 1
    local id = nextReqId
    local payload: { [string]: any } = { id = id, tool = tool, argsJson = argsJson }
    if rpcReady and rpcChild then
        pending[id] = { cb = cb }
        local ok = pcall(function()
            (rpcChild :: Child):write(tern.json.encode(payload) .. "\n")
        end)
        if not ok then
            pending[id] = nil
            cb(false, nil, "RPC write failed")
        end
    else
        table.insert(queued, { id = id, payload = payload, cb = cb })
        startRpc()
    end
end

local function stopRpc()
    local ch = rpcChild
    rpcChild = nil
    rpcReady = false
    if ch then
        pcall(function() ch:close_stdin() end)
        pcall(function() ch:kill() end)
    end
end

startRpc = function()
    if unloading or rpcChild ~= nil then
        return
    end

    local script = rpcScript()
    if not tern.fs.exists(script) then
        tern.log.error("hub-rpc.mjs missing:", script)
        return
    end

    local ok, ch = pcall(tern.process.spawn, { nodeBin(), script }, {
        cwd = tern.plugin.dir,
        split = "lines",
        stdout = function(line)
            local dok, msg = pcall(tern.json.decode, line)
            if not dok or type(msg) ~= "table" then
                return
            end

            if msg.ready then
                rpcReady = true
                restartAttempts = 0
                flushQueue()
                return
            end

            local id = tonumber(msg.id)
            if id and pending[id] then
                local p = pending[id]
                pending[id] = nil
                p.cb(msg.ok == true, msg.data, msg.error or msg.text)
            end
        end,
        stderr = function(line)
            tern.log.debug("hub-rpc:", line)
        end,
        exit = function(res)
            tern.log.warn("hub-rpc exited:", res.status)
            rpcChild = nil
            rpcReady = false
            local old = pending
            pending = {}
            for _, p in old do
                p.cb(false, nil, "RPC process restarted")
            end

            if not unloading then
                restartAttempts += 1
                if restartAttempts <= 5 then
                    tern.timer(math.min(8000, restartAttempts * 1200), startRpc)
                end
            end
        end,
    })
    if ok then
        rpcChild = ch
    else
        tern.log.error("Failed spawning hub-rpc:", tostring(ch))
    end
end

type WinReq = { seq: number, action: string, payload: string, pane: number? }
local hostWinReqs: { WinReq } = {}

local function emitWindowReq(pane: number, action: string, payload: string)
    local okQ, prevQ = pcall(tern.kv.get, "win_req_q")
    local queue: { WinReq } = {}
    if okQ and type(prevQ) == "table" then
        for _, item in prevQ do
            if type(item) == "table" and tonumber(item.seq) then
                local s = tonumber(item.seq) :: number
                if s > winReqSeq then
                    winReqSeq = s
                end

                table.insert(queue, { seq = s, action = tostring(item.action or ""), payload = tostring(item.payload or ""), pane = tonumber(item.pane) })
            end
        end
    end

    local ok, prev = pcall(tern.kv.get, "win_req")
    if ok and type(prev) == "table" and tonumber(prev.seq) then
        local ps = tonumber(prev.seq) :: number
        if ps > winReqSeq then
            winReqSeq = ps
        end
    end

    winReqSeq += 1
    local entry: WinReq = { seq = winReqSeq, action = action, payload = payload, pane = pane }
    table.insert(queue, entry)
    while #queue > 12 do
        table.remove(queue, 1)
    end

    table.insert(hostWinReqs, entry)
    while #hostWinReqs > 16 do
        table.remove(hostWinReqs, 1)
    end

    pcall(tern.kv.set, "win_req_q", queue)
    pcall(tern.kv.set, "win_req", entry)
end

local function loadRecentDisasm(): { { path: string, name: string, ext: string, dir: string } }
    local ok, saved = pcall(tern.kv.get, "disasm_recent")
    if ok and type(saved) == "table" then
        return saved
    end

    return {}
end

local function splitFileParts(fp: string): (string, string, string)
    local clean = string.gsub(fp, "^%s+", "")
    clean = string.gsub(clean, "%s+$", "")
    local name = string.match(clean, "([^/\\]+)$") or clean
    local ext = string.match(name, "%.([^.]+)$") or ""
    local dir = string.match(clean, "^(.*)[/\\][^/\\]+$") or ""
    return name, string.lower(ext), dir
end

local function recordRecentDisasm(fp: string)
    local clean = string.gsub(fp, "^%s+", "")
    clean = string.gsub(clean, "%s+$", "")
    if clean == "" then
        return
    end

    local name, ext, dir = splitFileParts(clean)
    local lowerClean = string.lower(clean)
    local list = loadRecentDisasm()
    local nextList: { { path: string, name: string, ext: string, dir: string } } = {
        { path = clean, name = name, ext = ext, dir = dir },
    }
    for _, item in list do
        if type(item) == "table" and type(item.path) == "string" and string.lower(item.path) ~= lowerClean then
            table.insert(nextList, item)
            if #nextList >= 8 then
                break
            end
        end
    end

    pcall(tern.kv.set, "disasm_recent", nextList)
end

local function removeRecentDisasm(fp: string)
    local lowerClean = string.lower(fp)
    local list = loadRecentDisasm()
    local nextList: { { path: string, name: string, ext: string, dir: string } } = {}
    for _, item in list do
        if type(item) == "table" and type(item.path) == "string" and string.lower(item.path) ~= lowerClean then
            table.insert(nextList, item)
        end
    end

    pcall(tern.kv.set, "disasm_recent", nextList)
end

local function loadBrowseDir(bs: BlockState, targetDir: string)
    local ws = bs.snapshot and bs.snapshot.vault and bs.snapshot.vault.project and bs.snapshot.vault.project.workspacePath
    local projDir = if type(ws) == "string" then ws else ""
    rpcCall("browse_fs", { dir = targetDir, projectDir = projDir }, function(ok, data)
        if openBlocks[bs.pane] ~= bs then
            return
        end

        if ok and type(data) == "table" then
            bs.fsBrowser = data
        end

        bs.cx:render()
    end)
end

local function refreshBlock(bs: BlockState, includeGraph: boolean?)
    rpcCall("state", {
        project = if bs.project ~= "" then bs.project else nil,
        selectedRunId = if bs.selectedRunId ~= "" then bs.selectedRunId else nil,
        selectedNotePath = if bs.selectedNotePath ~= "" then bs.selectedNotePath else nil,
        includeGraph = includeGraph ~= false,
    }, function(ok, data, err)
        if openBlocks[bs.pane] ~= bs then
            return
        end

        if ok and type(data) == "table" then
            bs.snapshot = data.snapshot
            bs.runDetail = data.runDetail
            bs.noteDoc = data.noteDoc
            if data.vaultGraph then
                bs.vaultGraph = data.vaultGraph
            end

            bs.err = nil
            local rs = data.snapshot and data.snapshot.runsSummary
            if type(rs) == "table" then
                hostSummary.activeRuns = tonumber(rs.activeCount) or 0
                hostSummary.totalRuns = tonumber(rs.counts and rs.counts.all) or 0
            end

            local vt = data.snapshot and data.snapshot.vault
            if type(vt) == "table" then
                hostSummary.noteCount = tonumber(vt.noteCount) or 0
                hostSummary.projectName = tostring(vt.project and vt.project.name or "")
            end

            tern.chrome.refresh()
        else
            bs.err = tostring(err or "Could not load Prism state")
        end

        bs.cx:render()
    end)
end

local function refreshAllBlocks()
    for _, bs in openBlocks do
        refreshBlock(bs, true)
    end
end

local function schedulePoll()
    if unloading then
        return
    end

    if next(openBlocks) == nil then
        if pollTimer then
            pollTimer:cancel()
            pollTimer = nil
        end

        return
    end

    if pollTimer then
        return
    end

    local ms = if hostSummary.activeRuns > 0 then 2000 else 3000
    pollTimer = tern.timer(ms, function()
        pollTimer = nil
        if next(openBlocks) == nil then
            return
        end

        for _, bs in openBlocks do
            local hasPending = bs.snapshot and bs.snapshot.pendingLogin ~= nil
            if bs.tab == "swarm" or hasPending or hostSummary.activeRuns > 0 then
                refreshBlock(bs, false)
            end
        end

        schedulePoll()
    end)
end

tern.block.define("hub", {
    init = function(cx: BlockCx, args: { string }, saved: any): BlockState
        local tab = if args and args[1] and args[1] ~= "" then args[1]
            elseif type(saved) == "table" and type(saved.tab) == "string" then saved.tab
            else "swarm"
        local proj = if args and args[2] and args[2] ~= "" then args[2]
            elseif type(saved) == "table" and type(saved.project) == "string" and saved.project ~= "" then saved.project
            else (cx.cwd or "")
        local notePath = if args and args[3] and args[3] ~= "" then args[3] else ""
        local bs: BlockState = {
            pane = cx.pane,
            cx = cx,
            tab = tab,
            project = proj,
            selectedRunId = "",
            selectedNotePath = notePath,
            selectedGlobalNoteId = "",
            noteChunks = {},
            fsBrowser = nil,
            disasmScanDir = "",
            disasmScanBins = nil,
            snapshot = nil,
            runDetail = nil,
            noteDoc = nil,
            vaultGraph = nil,
            vaultSearchHits = nil,
            routeTest = nil,
            exportedConfigJson = nil,
            err = nil,
        }
        openBlocks[cx.pane] = bs
        refreshBlock(bs, true)
        schedulePoll()
        return bs
    end,
    title = function(bs: BlockState): string?
        local pname = bs.snapshot and bs.snapshot.vault and bs.snapshot.vault.project and bs.snapshot.vault.project.name
        if type(pname) == "string" and pname ~= "" then
            return "Prism · " .. pname
        end

        return "Prism"
    end,
    save = function(bs: BlockState): any
        return { tab = bs.tab, project = bs.project, selectedNotePath = bs.selectedNotePath }
    end,
    resize = function(bs: BlockState, cols: number, rows: number, cx: BlockCx)
        bs.cols = cols
        bs.rows = rows
        cx:render()
    end,
    model = function(bs: BlockState, cx: BlockCx): any
        local rawMd = if bs.noteDoc and type(bs.noteDoc.content) == "string" then bs.noteDoc.content else ""
        local mdText = string.gsub(rawMd, "^%-%-%-\r?\n.-\r?\n%-%-%-\r?\n*", "")
        local activeNoteId = bs.selectedGlobalNoteId
        local globalNoteMd = ""
        local notesList = bs.snapshot and bs.snapshot.notes
        if type(notesList) == "table" and #notesList > 0 then
            local found: any = nil
            if activeNoteId ~= "" then
                for _, n in notesList do
                    if tostring(n.id) == activeNoteId then
                        found = n
                        break
                    end
                end
            end

            if not found then
                found = notesList[1]
                activeNoteId = tostring(found.id or "")
            end

            globalNoteMd = tostring(found.content or "")
        end

        return {
            pane = bs.pane,
            os = tern.runtime.os,
            paneMeta = (windowMeta.paneMetaByPane and windowMeta.paneMetaByPane[tostring(bs.pane)]) or windowMeta.paneMeta,
            tab = bs.tab,
            cols = bs.cols or cx.cols,
            rows = bs.rows or cx.rows,
            projectName = bs.snapshot and bs.snapshot.vault and bs.snapshot.vault.project and bs.snapshot.vault.project.name or "",
            selectedNotePath = bs.selectedNotePath,
            selectedGlobalNoteId = activeNoteId,
            snapshot = bs.snapshot,
            runDetail = bs.runDetail,
            noteDoc = bs.noteDoc,
            vaultGraph = bs.vaultGraph,
            vaultSearchHits = bs.vaultSearchHits,
            routeTest = bs.routeTest,
            exportedConfigJson = bs.exportedConfigJson or "",
            ternAgents = windowMeta.ternAgentsByPane[tostring(bs.pane)] or windowMeta.ternAgents,
            ternDisasm = windowMeta.ternDisasm,
            fsBrowser = bs.fsBrowser,
            recentDisasm = loadRecentDisasm(),
            disasmScanDir = bs.disasmScanDir,
            disasmScanBins = bs.disasmScanBins,
            keybinds = windowMeta.keybinds,
            error = bs.err,
            nativeLeaves = {
                vaultDoc = { kind = "markdown", text = mdText },
                noteDoc = { kind = "markdown", text = globalNoteMd },
            },
        }
    end,
    event = function(bs: BlockState, ev: PaneEvent, cx: BlockCx)
        local k = ev.key
        local v = ev.value or ""
        if k == "set_tab" then
            bs.tab = v
            if v == "swarm" or v == "vault" or v == "usage" then
                refreshBlock(bs, v == "vault")
            end

            schedulePoll()
        elseif k == "refresh" then
            refreshBlock(bs, true)
            cx:toast("info", "Prism", "Refreshed")
        elseif k == "select_run" then
            bs.selectedRunId = v
            rpcCall("run_detail", { id = v }, function(ok, data)
                if openBlocks[bs.pane] ~= bs then return end
                if ok then
                    bs.runDetail = data
                    bs.cx:render()
                end
            end)
        elseif k == "select_global_note" then
            bs.selectedGlobalNoteId = v
            bs.cx:render()
        elseif k == "note_chunk_begin" then
            bs.noteChunks = {}
        elseif k == "note_chunk" then
            table.insert(bs.noteChunks, v)
        elseif k == "note_chunk_commit" then
            local dok, meta = pcall(tern.json.decode, v)
            if dok and type(meta) == "table" then
                local content = table.concat(bs.noteChunks, "")
                bs.noteChunks = {}
                local args: { [string]: any } = {
                    title = tostring(meta.title or ""),
                    content = content,
                    scope = tostring(meta.scope or "global"),
                    enabled = meta.enabled ~= false,
                }
                if type(meta.id) == "string" and meta.id ~= "" then
                    args.id = meta.id
                end

                rpcTool("ai_hub_upsert_note", args, function(ok, data, text)
                    if not ok then
                        cx:toast("error", "Save note", tostring(text or "Failed"))
                    else
                        if type(data) == "table" and type(data.id) == "string" and data.id ~= "" then
                            bs.selectedGlobalNoteId = data.id
                        end

                        local first = string.match(tostring(text or "Saved"), "^([^\n]+)") or "Saved"
                        cx:toast("success", "Prism", first)
                    end

                    refreshAllBlocks()
                end)
            end
        elseif k == "select_note" then
            bs.selectedNotePath = v
            rpcCall("vault_read", { project = bs.project ~= "" and bs.project or nil, path = v }, function(ok, data)
                if openBlocks[bs.pane] ~= bs then return end
                if ok then
                    bs.noteDoc = data
                    bs.cx:render()
                end
            end)
        elseif k == "tool" then
            local toolName = ev.ev
            local rawJson = if v ~= "" then v else "{}"
            rpcToolRaw(toolName, rawJson, function(ok, _data, text)
                if not ok then
                    cx:toast("error", toolName, tostring(text or "Action failed"))
                else
                    local first = string.match(tostring(text or "Saved"), "^([^\n]+)") or "Done"
                    cx:toast("success", "Prism", first)
                end

                refreshAllBlocks()
            end)
        elseif k == "vault_search" then
            rpcTool("vault_search", { project = if bs.project ~= "" then bs.project else nil, query = v, limit = 30 }, function(ok, data, _err)
                if openBlocks[bs.pane] ~= bs then return end
                bs.vaultSearchHits = if ok and type(data) == "table" and type(data.matches) == "table" then data.matches else {}
                bs.cx:render()
            end)
        elseif k == "classify_task" then
            rpcTool("ai_hub_classify_task", { prompt = v }, function(ok, data, err)
                if openBlocks[bs.pane] ~= bs then return end
                if ok and type(data) == "table" then
                    bs.routeTest = data
                else
                    cx:toast("error", "Test prompt", tostring(err or "Failed"))
                end

                bs.cx:render()
            end)
        elseif k == "export_config" then
            rpcTool("ai_hub_export_config", {}, function(ok, data, text)
                if openBlocks[bs.pane] ~= bs then return end
                if ok then
                    bs.exportedConfigJson = tostring((type(data) == "table" and data.configJson) or text or "")
                else
                    cx:toast("error", "Export JSON", tostring(text or "Failed"))
                end

                bs.cx:render()
            end)
        elseif k == "copy_text" then
            if v ~= "" then
                cx:copy(v)
                cx:toast("info", "Copied", "Copied to clipboard.")
            end
        elseif k == "copy_pane_id" then
            local pidTxt = tostring(bs.pane)
            cx:copy(pidTxt)
            cx:toast("info", "Copied pane ID", "#" .. pidTxt)
        elseif k == "pane_cmd" then
            if v ~= "" then
                emitWindowReq(bs.pane, "pane_cmd", tostring(bs.pane) .. "|" .. v)
            end
        elseif k == "restart_rpc" then
            restartAttempts = 0
            stopRpc()
            startRpc()
            cx:toast("info", "Prism engine restarted")
            refreshAllBlocks()
        elseif k == "open_url" then
            if v ~= "" then cx:open(v) end
        elseif k == "browse_fs" then
            loadBrowseDir(bs, v)
        elseif k == "select_disasm_folder" then
            if v ~= "" then
                bs.disasmScanDir = v
                rpcCall("scan_disasm_dir", { dir = v }, function(scanOk, data)
                    if openBlocks[bs.pane] ~= bs then
                        return
                    end

                    if scanOk and type(data) == "table" and type(data.binaries) == "table" then
                        bs.disasmScanBins = data.binaries
                        bs.cx:toast("info", "Scanned folder", tostring(#data.binaries) .. " binary file(s) found")
                    else
                        bs.disasmScanBins = {}
                    end

                    bs.cx:render()
                end)
            end
        elseif k == "reset_disasm_folder" then
            bs.disasmScanDir = ""
            bs.disasmScanBins = nil
            bs.cx:render()
        elseif k == "record_recent_disasm" then
            if v ~= "" then
                recordRecentDisasm(v)
                bs.cx:render()
            end
        elseif k == "remove_recent_disasm" then
            if v ~= "" then
                removeRecentDisasm(v)
                bs.cx:render()
            end
        elseif k == "open_disasm_file" then
            if v ~= "" then
                if not tern.fs.exists(v) then
                    cx:toast("error", "File not found", v)
                else
                    recordRecentDisasm(v)
                    emitWindowReq(bs.pane, k, v)
                    bs.cx:render()
                end
            end
        elseif k == "focus_pane" or k == "rebind_key" or k == "unbind_key" or k == "reset_key" or k == "open_tern_settings" then
            emitWindowReq(bs.pane, k, v)
        elseif k == "set_tern_disasm" then
            emitWindowReq(bs.pane, "set_tern_disasm", tostring(ev.ev or "") .. "|" .. v)
        end
    end,
    unmount = function(_bs: BlockState, cx: BlockCx)
        openBlocks[cx.pane] = nil
        windowMeta.paneMetaByPane[tostring(cx.pane)] = nil
        windowMeta.ternAgentsByPane[tostring(cx.pane)] = nil
        schedulePoll()
    end,
})

local ui = tern.ui
type LensState = { lines: { string }, status: number?, cmd: string }

local workerLens: LensDef<LensState> = {
    open = function(run, _cx)
        return { lines = {}, status = nil, cmd = tostring(run.line or "") }
    end,
    line = function(s, l)
        if #s.lines < 80 then
            table.insert(s.lines, l.text)
        end
    end,
    finish = function(s, status)
        s.status = status
    end,
    view = function(s)
        if #s.lines == 0 then
            return nil
        end

        local tone = if s.status == nil then "accent" elseif s.status == 0 then "success" else "error"
        local badgeTxt = if s.status == nil then "running" elseif s.status == 0 then "done" else ("exit " .. tostring(s.status))
        local preview: { Node } = {}
        local shown = math.min(8, #s.lines)
        for i = 1, shown do
            table.insert(preview, ui.text(s.lines[i]))
        end

        if #s.lines > shown then
            table.insert(preview, ui.overflow(#s.lines - shown))
        end

        return ui.card({ ui.span("Prism", "strong"), ui.span(" · "), ui.span(badgeTxt, tone) }, preview, { tone = tone })
    end,
}
tern.lens.define("worker", workerLens)

tern.on("message", function(ev: HostMessage)
    local d = ev.data
    if type(d) ~= "table" then
        return nil
    end

    if d.action == "summary" then
        rpcCall("summary", { project = d.project }, function(ok, data)
            if ok and type(data) == "table" then
                hostSummary.activeRuns = tonumber(data.activeRuns) or 0
                hostSummary.totalRuns = tonumber(data.totalRuns) or 0
                hostSummary.noteCount = tonumber(data.noteCount) or 0
                hostSummary.projectName = tostring(data.projectName or "")
                tern.chrome.refresh()
                ev:reply(data)
            else
                ev:reply({ activeRuns = 0, totalRuns = 0, noteCount = 0, projectName = "" })
            end
        end)
        return nil
    elseif d.action == "sync_window_meta" then
        if type(d.keybinds) == "table" then windowMeta.keybinds = d.keybinds end
        if type(d.ternAgents) == "table" then windowMeta.ternAgents = d.ternAgents end
        if type(d.ternDisasm) == "table" then windowMeta.ternDisasm = d.ternDisasm end
        if type(d.paneMeta) == "table" then windowMeta.paneMeta = d.paneMeta end
        if type(d.paneMetaByPane) == "table" then
            for paneKey, meta in d.paneMetaByPane do
                windowMeta.paneMetaByPane[paneKey] = meta
                windowMeta.ternAgentsByPane[paneKey] = windowMeta.ternAgents
            end
        end
        for _, bs in openBlocks do
            bs.cx:render()
        end

        return { ok = true }
    elseif d.action == "sync_project" then
        local proj = tostring(d.project or "")
        local paneId = tonumber(d.pane)
        local bs = if paneId then openBlocks[paneId] else nil
        if not bs or proj == "" then
            return { ok = false }
        end

        if bs.project ~= proj then
            bs.project = proj
            bs.selectedRunId = ""
            bs.selectedNotePath = ""
            bs.vaultSearchHits = nil
            refreshBlock(bs, true)
        end

        return { ok = true }
    elseif d.action == "navigate" then
        local paneId = tonumber(d.pane)
        local bs = if paneId then openBlocks[paneId] else nil
        if bs then
            if type(d.tab) == "string" and d.tab ~= "" then bs.tab = d.tab end
            if type(d.project) == "string" and d.project ~= "" then bs.project = d.project end
            if type(d.notePath) == "string" and d.notePath ~= "" then bs.selectedNotePath = d.notePath end
            refreshBlock(bs, true)
            return { ok = true }
        end

        return { ok = false }
    elseif d.action == "quick_run" then
        rpcTool("ai_hub_launch_run", {
            prompt = tostring(d.prompt or ""),
            category = tostring(d.category or "auto"),
            project = if type(d.project) == "string" and d.project ~= "" then d.project else nil,
            cwd = if type(d.cwd) == "string" and d.cwd ~= "" then d.cwd else nil,
        }, function(ok, data, err)
            if ok then refreshAllBlocks() end
            ev:reply({ ok = ok, data = data, error = err })
        end)
        return nil
    elseif d.action == "drain_win_reqs" then
        local afterSeq = tonumber(d.after) or 0
        local outReqs: { WinReq } = {}
        for _, item in hostWinReqs do
            if item.seq > afterSeq then
                table.insert(outReqs, item)
            end
        end

        return { reqs = outReqs }
    elseif d.action == "restart_rpc" then
        restartAttempts = 0
        stopRpc()
        startRpc()
        return { ok = true }
    end

    return nil
end)

tern.on("unload", function()
    unloading = true
    if pollTimer then
        pollTimer:cancel()
        pollTimer = nil
    end

    stopRpc()
end)

startRpc()
