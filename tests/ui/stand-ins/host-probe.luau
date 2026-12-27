local dom = require("dom")
local U = require("util")
local h = dom.h

local SHARED_CONFIG = "{\"format\":\"ai-orchestrator-routing-v3\",\"categories\":{}}"
local LONG_NOTE = "02-Notes/migration-log.md"

local renderer = dom.new()
local model: any = {}
local loadingSeen = 0
local editedProject = ""
local requests = 0

local function nextRef(label: string): string
    requests += 1
    return label .. "-" .. tostring(requests)
end

local function shownProject(): string
    return model.snapshot.vault.activeProject
end

local function edit(ui: PaneUI, path: string)
    editedProject = shownProject()
    ui.send("edit_note", editedProject, path)
end

local function callTool(ui: PaneUI, tool: string, args: any)
    ui.send("tool", tool, nextRef(tool) .. "\n" .. U.jsonEncode(args))
end

local function sendText(ui: PaneUI, text: string, meta: any)
    meta.ref = nextRef(meta.tool or meta.kind)
    ui.send("text_begin", "click", "")
    for from = 1, #text, 4096 do
        ui.send("text_chunk", "click", string.sub(text, from, from + 4095))
    end

    ui.send("text_commit", "click", U.jsonEncode(meta))
end

local function runNamed(name: string): any
    for _, run in model.snapshot.runsSummary.runs do
        if run.taskId == name then
            return run
        end
    end

    error("no run named " .. name)
end

local actions: { [string]: (PaneUI) -> () } = {
    edit = function(ui)
        edit(ui, LONG_NOTE)
    end,
    editgone = function(ui)
        edit(ui, "02-Notes/not-there.md")
    end,
    readgone = function(ui)
        ui.send("select_note", "click", "02-Notes/not-there.md")
    end,
    read = function(ui)
        ui.send("select_note", "click", "02-Notes/pricing-rules.md")
    end,
    readslow = function(ui)
        ui.send("select_note", "click", "02-Notes/checkout-latency.md")
    end,
    refresh = function(ui)
        ui.send("refresh", "click", "")
    end,
    save = function(ui)
        sendText(ui, model.editDoc.content .. "Added by the probe\n", { kind = "vault_note", project = editedProject, path = LONG_NOTE, baseVersion = model.editDoc.version })
    end,
    conflict = function(ui)
        sendText(ui, "Lost text\n", { kind = "vault_note", project = editedProject, path = LONG_NOTE, baseVersion = "an-older-version" })
    end,
    preview = function(ui)
        sendText(ui, SHARED_CONFIG, { kind = "import_preview", args = {} })
    end,
    badpreview = function(ui)
        sendText(ui, "not json", { kind = "import_preview", args = {} })
    end,
    clearpreview = function(ui)
        ui.send("import_preview_clear", "click", "")
    end,
    import = function(ui)
        sendText(ui, SHARED_CONFIG, { kind = "tool", tool = "ai_hub_import_config", field = "configJson", args = {} })
    end,
    copy = function(ui)
        sendText(ui, "# My version\n", { kind = "vault_note_copy", project = editedProject, path = LONG_NOTE })
    end,
    rename = function(ui)
        sendText(ui, "", { kind = "tool", tool = "vault_rename", args = { from = "02-Notes/by-tool.md", to = "02-Notes/renamed.md" } })
    end,
    remove = function(ui)
        callTool(ui, "vault_delete", { path = "02-Notes/renamed.md" })
    end,
    close = function(ui)
        ui.send("edit_note_close", "click", "")
    end,
    rule = function(ui)
        sendText(ui, "Rule from the probe\n", { kind = "global_note", title = "Probe rule", scope = "global", enabled = true })
    end,
    write = function(ui)
        sendText(ui, "# Written through a tool\n", { kind = "tool", tool = "vault_write", field = "content", args = { path = "02-Notes/by-tool.md" } })
    end,
    transcript = function(ui)
        ui.send("load_run_view", "transcript", runNamed("CartRefactor").id)
    end,
    changes = function(ui)
        ui.send("load_run_view", "changes", runNamed("CartRefactor").id)
    end,
    prompt = function(ui)
        ui.send("load_run_view", "prompt", runNamed("CartRefactor").id)
    end,
    unknown = function(ui)
        ui.send("load_run_view", "transcript", "run-that-does-not-exist")
    end,
    hide = function(ui)
        ui.send("hide_setup", "click", "1")
    end,
    retry = function(ui)
        ui.send("engine_retry", "click", "")
    end,
    message = function(ui)
        sendText(ui, "Hello from the probe", { kind = "message_agent", pane = if model.ternAgents[1] then model.ternAgents[1].pane else 9999 })
    end,
    interrupt = function(ui)
        ui.send("interrupt_pane", "click", tostring(if model.ternAgents[1] then model.ternAgents[1].pane else 9999))
    end,
    open = function(ui)
        ui.send("open_path", "click", model.snapshot.vault.project.workspacePath .. "/README.md")
    end,
    request = function(ui)
        ui.send("open_omp", "click", "")
    end,
    find = function(ui)
        ui.send("vault_search", "click", "slowest step")
    end,
    miss = function(ui)
        ui.send("vault_search", "click", "no such words")
    end,
    empty = function(ui)
        ui.send("vault_search", "click", "")
    end,
    park = function(ui)
        ui.send("pane_cmd", "click", "park_pane")
    end,
    rebind = function(ui)
        ui.send("rebind_key", "click", "swarm|alt+shift+a")
    end,
    signin = function(ui)
        ui.send("omp_login", "click", "anthropic")
    end,
    badsignin = function(ui)
        ui.send("omp_login", "click", "anthropic & calc")
    end,
    watch = function(ui)
        ui.send("load_run_view", "transcript", runNamed("CheckoutBench").id)
    end,
    mark = function(_ui)
        loadingSeen = 0
    end,
    unwatch = function(ui)
        ui.send("load_run_view", "none", "")
    end,
    launch = function(ui)
        callTool(ui, "ai_hub_launch_run", { prompt = "Refresh the README" })
    end,
    failtool = function(ui)
        callTool(ui, "vault_delete", { path = "02-Notes/not-there.md" })
    end,
    retryrun = function(ui)
        sendText(ui, "Cache the tax lookup", { kind = "tool", tool = "ai_hub_retry_run", field = "prompt", args = { id = "run-seed-failed" } })
    end,
    tab = function(ui)
        ui.send("set_tab", "click", "vault")
    end,
}

local function facts(): { string }
    local edit = model.editDoc
    local answered = model.answers[#model.answers]
    local view = model.runView
    local meta = model.paneMeta
    local lines = {
        "engine=" .. model.engine.state .. " stale=" .. tostring(model.engine.staleSince ~= nil),
        "loaded=" .. tostring(model.snapshot ~= nil) .. " tab=" .. model.tab,
        "visible=" .. tostring(meta and meta.visible) .. " setupHidden=" .. tostring(model.setupHidden),
        "edit=" .. (if edit then edit.path .. " lines=" .. tostring(edit.lineCount) .. " end=" .. tostring(string.find(edit.content, "END OF LOG", 1, true) ~= nil) .. " versioned=" .. tostring(edit.version ~= nil) else "none"),
        "answer=" .. (if answered then answered.ref .. " ok=" .. tostring(answered.ok) .. " conflict=" .. tostring(answered.details.conflict) .. " id=" .. tostring(answered.details.id) .. " explained=" .. tostring(answered.message ~= "") else "none") .. " answers=" .. tostring(#model.answers) .. " of " .. tostring(requests) .. ";",
        "project=" .. (if model.snapshot then shownProject() else "none") .. " editing=" .. editedProject,
        "agents=" .. tostring(#model.ternAgents) .. " keybinds=" .. tostring(#model.keybinds),
    }
    table.insert(lines, "editError=" .. (if model.editError then model.editError.path else "none") .. " noteError=" .. (if model.noteError then model.noteError.path else "none") .. " note=" .. tostring(model.noteDoc and model.noteDoc.path) .. " chosen=" .. model.selectedNotePath .. ";")
    table.insert(lines, "clock now=" .. tostring(model.clock.now > 1700000000 and model.clock.now % 1 == 0) .. " offset=" .. tostring(model.clock.offset))
    local import = model.importPreview
    table.insert(lines, "import=" .. (if import then "loading=" .. tostring(import.loading) .. " failed=" .. tostring(import.error ~= nil) .. " data=" .. tostring(import.data ~= nil) else "none"))
    local search = model.vaultSearch
    table.insert(lines, "search=" .. (if search then search.query .. " loading=" .. tostring(search.loading) .. " error=" .. tostring(search.error) else "none") .. " hits=" .. (if model.vaultSearchHits then tostring(#model.vaultSearchHits) else "none"))
    table.insert(lines, "selected=" .. model.selectedRunId .. " detail=" .. tostring(model.runDetail and model.runDetail.id) .. " output=" .. (if model.nativeLeaves.runOutput then model.nativeLeaves.runOutput.text else "none"))
    if view and view.transcript then
        local entries = view.transcript.entries
        table.insert(lines, "shown=" .. tostring(view.shown) .. " last=" .. entries[#entries].text .. " loadings=" .. tostring(loadingSeen))
    end

    if view then
        table.insert(lines, "view of=" .. view.id .. " shown=" .. tostring(view.shown))
        table.insert(lines, "view transcript=" .. tostring(view.transcript ~= nil) .. " changes=" .. tostring(view.changes ~= nil) .. " prompt=" .. tostring(view.prompt ~= nil) .. " loading=" .. tostring(view.loading) .. " failed=" .. tostring(view.error ~= nil))
        table.insert(lines, "diff=" .. tostring(model.nativeLeaves.runDiff ~= nil))
    end

    return lines
end

local function render(ui: PaneUI)
    local rows: { any } = {}
    for index, line in facts() do
        table.insert(rows, h("p", "fact-" .. tostring(index), { text = line }))
    end

    for _, name in U.sortedKeys(actions) do
        table.insert(rows, h("button", "do-" .. name, {
            class = "do-" .. name,
            text = name,
            on = {
                click = function(target)
                    actions[name](target)
                end,
            },
        }))
    end

    renderer:render(ui, { h("div", "probe", { class = "probe" .. (if model.snapshot then " is-loaded" else "") }, rows) })
end

return {
    mount = function(ui: PaneUI, first: any)
        model = first
        render(ui)
    end,
    update = function(ui: PaneUI, latest: any)
        model = latest
        if model.runView and model.runView.loading then
            loadingSeen += 1
        end

        render(ui)
    end,
    event = function(ui: PaneUI, ev: PaneEvent)
        renderer:dispatch(ui, ev)
    end,
    unmount = function()
        renderer:reset()
    end,
}
