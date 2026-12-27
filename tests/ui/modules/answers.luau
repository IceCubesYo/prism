local load = ...

type Sent = { key: string, ev: string, value: string }

local function snapshotOf(id: string, runIds: { string }): any
    local runs: { any } = {}
    for _, runId in runIds do
        table.insert(runs, { id = runId, status = "ok", taskId = runId })
    end

    local project = { id = id, name = id, workspacePath = "C:/work/" .. id }
    return {
        vault = { activeProject = id, project = project, noteCount = 0, notes = {} },
        runsSummary = { runs = runs, swarms = {}, activeCount = 0, counts = { all = #runs } },
        notes = { { id = "first", content = "First", enabled = true } },
    }
end

local function newWorld(): any
    local world: any = { now = 1000, timers = {}, requests = {}, toasts = {}, panes = {}, spawned = 0 }
    local block: any = nil
    local hooks: any = {}
    local child: any = nil
    local store: any = {}
    local host = {
        json = tern.json,
        kv = {
            get = function(key: string)
                return store[key]
            end,
            set = function(key: string, value: any)
                store[key] = value
            end,
        },
        plugin = { dir = "C:/plugin" },
        runtime = { os = "windows" },
        ui = {},
        log = { debug = function() end, warn = function() end },
        fs = {
            exists = function()
                return true
            end,
        },
        getenv = function() end,
        now = function()
            return world.now
        end,
        timer = function(ms: number, action: () -> ())
            local entry = { at = world.now + ms, action = action, live = true }
            table.insert(world.timers, entry)
            return {
                cancel = function()
                    entry.live = false
                end,
            }
        end,
        lens = { define = function() end },
        block = {
            define = function(_id: string, definition: any)
                block = definition
            end,
        },
        on = function(name: string, hook: any)
            hooks[name] = hook
        end,
        process = {
            spawn = function(_argv: any, options: any)
                world.spawned += 1
                child = { options = options, close_stdin = function() end, kill = function() end }
                function child.write(_self: any, line: string)
                    table.insert(world.requests, tern.json.decode(line))
                end

                return child
            end,
        },
    }
    local clock = {
        clock = function()
            return world.now / 1000
        end,
    }
    local cache: any = {}
    local function hostModule(name: string): any
        cache[name] = cache[name] or load(host, clock, string.sub(name, 3) .. ".luau")
        return cache[name]
    end
    load(host, clock, "host.luau", hostModule)

    function world.ready()
        child.options.stdout(tern.json.encode({ ready = true }))
        world.flush()
    end

    function world.flush()
        for _, pane in world.panes do
            while pane.dirty do
                pane.dirty = false
                local text = tern.json.encode(block.model(pane.state, pane.cx))
                for _, view in pane.views do
                    view.show(tern.json.decode(text))
                end
            end
        end
    end

    function world.open(id: number, project: string): any
        local pane = world.panes[id] or { views = {} }
        world.panes[id] = pane
        pane.dirty = true
        pane.cx = {
            pane = id,
            cols = 80,
            rows = 40,
            render = function()
                pane.dirty = true
            end,
            toast = function(_self: any, _level: string, title: string)
                table.insert(world.toasts, title)
            end,
            copy = function() end,
        }
        pane.state = block.init(pane.cx, { "swarm", project }, nil)
        world.flush()
        return pane
    end

    function world.view(pane: any, client: number): any
        local view: any = { handling = false, sent = {}, mounted = false }
        local ui: any = setmetatable({}, {
            __index = function()
                return function() end
            end,
        })
        ui.send = function(key: string, ev: string, value: string)
            assert(view.handling, "the pane sent " .. key .. " outside an event")
            table.insert(view.sent, { key = key, ev = ev, value = value })
        end
        local later: { (any) -> () } = {}
        ui.after = function(_ms: number, action: (any) -> ())
            table.insert(later, action)
            return #later
        end
        local modules: any = {}
        local dom: any = nil
        local function render(st: any, _snap: any, _model: any, actions: any): any
            view.st = st
            view.actions = actions
            return {}
        end
        local standIn = setmetatable({ render = render }, {
            __index = function()
                return function()
                    return {}
                end
            end,
        })
        local uiModule: (string) -> any
        uiModule = function(name)
            if name == "dom" or name == "util" then
                modules[name] = modules[name] or load(nil, nil, "ui/" .. name .. ".luau", uiModule)
                return modules[name]
            end

            return standIn
        end
        dom = uiModule("dom")
        local newRenderer = dom.new
        dom.new = function()
            local renderer = newRenderer()
            local dispatch = renderer.dispatch
            renderer.dispatch = function(self: any, target: any, ev: any)
                if ev.key == "test" then
                    view.action(target)
                    return true
                end

                return dispatch(self, target, ev)
            end
            return renderer
        end
        local hub = load(nil, nil, "ui/hub.luau", uiModule)
        dom.new = newRenderer

        function view.show(model: any)
            if view.mounted then
                hub.update(ui, model)
            else
                view.mounted = true
                hub.mount(ui, model)
            end

            while #later > 0 do
                table.remove(later, 1)(ui)
            end
        end

        function view.act(action: (any) -> ())
            view.action = action
            view.handling = true
            hub.event(ui, { key = "test", ev = "click", value = "" })
            view.handling = false
            while #view.sent > 0 do
                local sent: Sent = table.remove(view.sent, 1)
                block.event(pane.state, { key = sent.key, ev = sent.ev, value = sent.value, client = client }, pane.cx)
                pane.dirty = true
            end

            world.flush()
        end

        table.insert(pane.views, view)
        pane.dirty = true
        world.flush()
        return view
    end

    function world.take(name: string): any
        for index, request in world.requests do
            if request.op == name or request.tool == name then
                table.remove(world.requests, index)
                return request
            end
        end

        return nil
    end

    function world.answer(request: any, ok: boolean, data: any, text: string?)
        child.options.stdout(tern.json.encode({ id = request.id, ok = ok, data = data, text = text or "Done", error = if ok then nil else text or "Failed" }))
        world.flush()
    end

    function world.serve(project: string, runIds: { string }, notes: { [string]: boolean }?)
        for _ = 1, 4 do
            local state = world.take("state")
            while state do
                local path = state.args.selectedNotePath
                local doc = if path and (not notes or notes[path]) then { path = path, content = project .. " " .. path } else nil
                world.answer(state, true, { snapshot = snapshotOf(project, runIds), noteDoc = doc })
                state = world.take("state")
            end

            for _, name in { "summary", "watch", "run_detail" } do
                local request = world.take(name)
                while request do
                    world.answer(request, name ~= "run_detail", {})
                    request = world.take(name)
                end
            end
        end
    end

    function world.tell(client: number, data: any): any
        local reply: any = nil
        local ev = { data = data, client = client }
        function ev.reply(_self: any, value: any)
            reply = value
        end

        local direct = hooks.message(ev)
        world.flush()
        return direct or reply, function()
            return reply
        end
    end

    function world.window(client: number, project: string)
        world.tell(client, { action = "update", project = project, agents = {}, panes = { ["1"] = { visible = true, focused = true, project = project } } })
    end

    function world.advance(ms: number)
        world.now += ms
        for _, entry in table.clone(world.timers) do
            if entry.live and entry.at <= world.now then
                entry.live = false
                entry.action()
            end
        end

        world.flush()
    end

    function world.crash()
        child.options.exit({ status = 1 })
        world.flush()
    end

    return world
end

local function start(): (any, any, any)
    local world = newWorld()
    world.window(1, "C:/work/a")
    local pane = world.open(1, "C:/work/a")
    world.window(1, "C:/work/a")
    world.ready()
    local view = world.view(pane, 1)
    world.serve("a", { "run-a" })
    return world, pane, view
end

local function counter(): (any, any)
    local seen: any = { count = 0 }
    return seen, function(_ui: any, answer: any)
        seen.count += 1
        seen.answer = answer
    end
end

local world, pane, view = start()
local good, onGood = counter()
local bad, onBad = counter()
view.act(function(ui)
    view.actions.callTool(ui, "tool_a", { text = "two\nlines" }, onGood)
    view.actions.callToolWithText(ui, "tool_b", {}, "content", "typed", onBad)
end)
local toolA = world.take("tool_a")
local toolB = world.take("tool_b")
assert(tern.json.decode(toolA.argsJson).text == "two\nlines", "arguments arrive whole")
assert(toolB.args.content == "typed", "uploaded text becomes the argument")
world.answer(toolB, false, nil, "No")
world.answer(toolA, true, nil, "Yes")
assert(good.count == 1 and good.answer.ok and bad.count == 1 and not bad.answer.ok, "each request gets its own answer")
assert(bad.answer.message == "No", "a failure explains itself")

local many: { any } = {}
view.act(function(ui)
    for index = 1, 20 do
        local seen, onAnswer = counter()
        many[index] = seen
        view.actions.callTool(ui, "tool_many", {}, onAnswer)
    end
end)
world.crash()
for index, seen in many do
    assert(seen.count == 1 and not seen.answer.ok, "request " .. tostring(index) .. " is answered when the engine stops")
end

world.advance(9000)
world.ready()
world.serve("a", { "run-a" })
for _, seen in many do
    assert(seen.count == 1, "no second answer after the restart")
end

local uploads: { any } = {}
view.act(function(ui)
    for _, target in { { kind = "classify_task" }, { kind = "copy_text" }, { kind = "import_preview", args = {} } } do
        local seen, onAnswer = counter()
        table.insert(uploads, seen)
        view.actions.sendText(ui, target, "text", onAnswer)
    end
end)
world.answer(world.take("ai_hub_classify_task"), true, { category = "coding" })
world.answer(world.take("ai_hub_import_config"), false, nil, "Not a config")
for _, seen in uploads do
    assert(seen.count == 1, "every kind of text is answered")
end

world, pane, view = start()
local moved, onMoved = counter()
view.act(function(ui)
    view.actions.sendText(ui, { kind = "vault_note", project = "a", path = "x.md", baseVersion = "1" }, "text", onMoved)
end)
local save = world.take("vault_save")
world.window(1, "C:/work/b")
world.serve("b", { "run-b" })
world.answer(save, true, { path = "x.md", version = "2" })
assert(pane.state.project == "C:/work/b", "the pane follows its tab")
assert(moved.count == 1 and moved.answer.ok and moved.answer.details.version == "2", "an answer arrives after the pane changed project")
assert(save.args.project == "a", "the save went to the project of the document")

world, pane, view = start()
local orphan, onOrphan = counter()
view.act(function(ui)
    view.actions.callTool(ui, "tool_a", {}, onOrphan)
end)
local late = world.take("tool_a")
world.open(1, "C:/work/a")
assert(orphan.count == 1 and not orphan.answer.ok, "a block that starts again answers what was open")
world.answer(late, true, nil)
assert(orphan.count == 1, "the late reply is not a second answer")

world, pane, view = start()
local left, onLeft = counter()
local right, onRight = counter()
local other = world.view(pane, 2)
view.act(function(ui)
    view.actions.callTool(ui, "tool_a", {}, onLeft)
end)
other.act(function(ui)
    other.actions.callTool(ui, "tool_b", {}, onRight)
end)
world.answer(world.take("tool_b"), true, nil, "for the other window")
assert(left.count == 0 and right.count == 1, "two windows on one pane keep their answers apart")
world.answer(world.take("tool_a"), true, nil)
local again = world.view(pane, 3)
assert(left.count == 1 and right.count == 1 and again.mounted, "a window that opens later does not repeat answers")

world, pane, view = start()
local _, listening = world.tell(1, { action = "listen" })
local first, onFirst = counter()
local second, onSecond = counter()
view.act(function(ui)
    view.actions.sendText(ui, { kind = "message_agent", pane = 8 }, "one", onFirst)
    view.actions.sendText(ui, { kind = "message_agent", pane = 9 }, "two", onSecond)
end)
local delivered = listening().requests[1]
assert(delivered.payload.text == "one", "the window gets the message")
world.tell(1, { action = "pane_answer", pane = 1, ticket = delivered.payload.ticket, ok = true, message = "" })
world.tell(1, { action = "pane_answer", pane = 1, ticket = delivered.payload.ticket, ok = false, message = "again" })
assert(first.count == 1 and first.answer.ok and second.count == 0 and #pane.state.answers == 1, "the window's answer reaches the right message once")
world.advance(16000)
assert(first.count == 1 and second.count == 1 and not second.answer.ok, "a message nobody confirms fails after 15 seconds")

world, pane, view = start()
local note, onNote = counter()
view.act(function(ui)
    view.actions.saveGlobalNote(ui, "", "Title", "global", true, "text", onNote)
end)
world.answer(world.take("ai_hub_upsert_note"), true, { result = { ok = true, id = "title" } })
assert(note.answer.details.id == "title" and pane.state.selectedGlobalNoteId == "title", "a new note reports its id")
view.act(function(ui)
    view.actions.callTool(ui, "ai_hub_launch_run", {})
end)
world.answer(world.take("ai_hub_launch_run"), true, { runId = "run-launched" })
assert(pane.state.selectedRunId == "run-launched", "a launched run is selected")
view.act(function(ui)
    view.actions.callTool(ui, "ai_hub_retry_run", {})
end)
world.answer(world.take("ai_hub_retry_run"), true, { result = { run = { id = "run-retried", runId = "run-retried" } } })
assert(pane.state.selectedRunId == "run-retried", "a retried run is selected")

world, pane, view = start()
view.act(function(ui)
    view.actions.setInspTab(ui, "transcript")
end)
world.answer(world.take("run_transcript"), true, { id = "run-a", entries = {} })
world.window(1, "C:/work/b")
world.serve("b", { "run-b" })
local transcript = world.take("run_transcript")
assert(transcript and transcript.args.id == "run-b", "the open transcript follows to the new project's run")
world.answer(transcript, true, { id = "run-b", entries = {} })
assert(pane.state.runView.loading == nil and pane.state.runView.transcript.id == "run-b", "and finishes loading")
view.act(function(ui)
    view.actions.redraw(ui)
end)
assert(world.take("run_transcript") == nil, "it is not loaded a second time")

world, pane, view = start()
local both = { ["01-Active.md"] = true }
view.act(function(ui)
    view.actions.selectNote(ui, "01-Active.md")
end)
world.answer(world.take("vault_read"), true, { path = "01-Active.md", content = "a" })
world.window(1, "C:/work/b")
world.serve("b", { "run-b" }, both)
assert(view.st.selectedNotePath == "" and pane.state.selectedNotePath == "", "a document of the same path in the other project is not waited for")

view.act(function(ui)
    view.st.vaultFullTextActive = true
    ui.send("vault_search", "click", "words")
end)
world.window(1, "C:/work/c")
world.window(1, "C:/work/b")
world.serve("b", { "run-b" })
assert(not view.st.vaultFullTextActive and pane.state.vaultSearch == nil, "a search ends even when the pane returns to the same project")

world, pane, view = start()
view.act(function(ui)
    ui.send("edit_note", "a", "x.md")
end)
world.answer(world.take("vault_read"), true, { path = "x.md", content = "text", version = "1", lineCount = 1 })
world.window(1, "C:/work/b")
assert(pane.state.project == "C:/work/a" and pane.state.editDoc, "the pane stays while a document is edited")
world.tell(1, { action = "navigate", pane = 1, tab = "vault", project = "C:/work/c", notePath = "" })
world.window(1, "C:/work/b")
assert(pane.state.project == "C:/work/a", "a shortcut does not end the edit either")
local edited, onEdited = counter()
view.act(function(ui)
    view.actions.sendText(ui, { kind = "vault_note", project = "a", path = "x.md", baseVersion = "1" }, "new text\n", onEdited)
end)
save = world.take("vault_save")
assert(save.args.project == "a" and save.args.baseVersion == "1", "the save goes to the document's project")
world.answer(save, true, { path = "x.md", version = "2" })
assert(edited.count == 1 and pane.state.editDoc.version == "2", "the editor gets the new version")
view.act(function(ui)
    ui.send("edit_note_close", "click", "")
end)
assert(pane.state.project == "C:/work/c", "after closing the pane goes where the last jump pointed")

world, pane, view = start()
view.act(function(ui)
    ui.send("edit_note", "a", "gone.md")
end)
world.window(1, "C:/work/b")
world.answer(world.take("vault_read"), false, nil, "Note not found")
assert(pane.state.project == "C:/work/b", "a document that cannot be opened does not hold the pane")

world, pane, view = start()
view.act(function(ui)
    view.actions.selectNote(ui, "gone.md")
end)
world.answer(world.take("vault_read"), true, { path = "gone.md", content = "a" })
view.act(function(ui)
    ui.send("refresh", "click", "")
end)
world.serve("a", { "run-a" }, {})
assert(pane.state.noteError.path == "gone.md" and pane.state.noteDoc == nil, "a document that vanished is reported")
view.act(function(ui)
    ui.send("refresh", "click", "")
end)
world.serve("a", { "run-a" }, { ["gone.md"] = true })
assert(pane.state.noteError == nil, "and comes back")

view.act(function(ui)
    ui.send("export_config", "click", "")
end)
world.answer(world.take("ai_hub_export_config"), false, nil, "Locked")
assert(pane.state.exportError == "Locked", "a failed export says why")
view.act(function(ui)
    ui.send("export_config", "click", "")
end)
assert(pane.state.exportError == nil, "a new export starts clean")
