local load: any = nil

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

    function world.close(pane: any)
        block.unmount(pane.state, pane.cx)
        world.panes[pane.cx.pane] = nil
        pane.cx.toast = function()
            error("the pane is closed")
        end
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

    function world.model(pane: any): any
        return tern.json.decode(tern.json.encode(block.model(pane.state, pane.cx)))
    end

    function world.announce(areas: { string })
        child.options.stdout(tern.json.encode({ event = "changed", areas = areas }))
        world.flush()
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

    function world.serve(ids: any, runIds: { string }, notes: { [string]: boolean }?)
        for _ = 1, 4 do
            local state = world.take("state")
            while state do
                local project = if type(ids) == "table" then ids[state.args.project] else ids
                local path = state.args.selectedNotePath
                local doc = if path and (not notes or notes[path]) then { path = path, content = project .. " " .. path } else nil
                world.answer(state, true, { snapshot = snapshotOf(project, runIds), noteDoc = doc })
                state = world.take("state")
            end

            for _, name in { "summary", "watch", "run_detail" } do
                local request = world.take(name)
                while request do
                    world.answer(request, name ~= "run_detail", { projectId = if type(ids) == "table" then ids[request.args.project] else nil })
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

return function(loader: any): () -> any
    load = loader
    return newWorld
end
