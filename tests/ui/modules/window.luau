local load = ...

local now = 0
local focused = 1
local timers: { any } = {}
local done: { string } = {}
local sent: { any } = {}
local commands: { [string]: any } = {}
local hooks: { [string]: { any } } = {}
local widget: any = nil
local sidebar: any = nil
local repositories = { ["C:/work/a/.git"] = true, ["C:/work/b/.git"] = true }
local tabs = { { id = 1, name = "main", title = "", panes = 2 }, { id = 2, name = "main", title = "", panes = 1 }, { id = 3, name = "", title = "", panes = 1 } }
local panes: { any } = {
    { pane = 1, tab = 1, kind = "terminal", cwd = "C:/work/a", title = "" },
    { pane = 2, tab = 1, kind = "terminal", cwd = "C:/work/a", title = "" },
    { pane = 3, tab = 2, kind = "terminal", cwd = "C:/work/b", title = "" },
    { pane = 5, tab = 3, block = "prism.hub", cwd = "", title = "" },
    { pane = 6, parked = true, block = "prism.hub", cwd = "", title = "" },
}
local agents = {
    { pane = 1, command = "omp", cwd = "C:/work/a", state = "idle" },
    { pane = 2, command = "omp", cwd = "", state = "working" },
    { pane = 3, command = "omp", cwd = "C:/work/b", state = "idle" },
}

local function find(id: number): any
    for _, pane in panes do
        if pane.pane == id then
            return pane
        end
    end

    return nil
end

local function note(name: string): (any, any) -> ()
    return function(_self: any, value: any)
        table.insert(done, name .. " " .. tostring(value))
    end
end

local function nothing() end

local cx: any = {
    session = {
        focused = function()
            return focused
        end,
        panes = function()
            return panes
        end,
        tabs = function()
            return tabs
        end,
        tab_of = function(_self: any, id: number)
            return find(id).tab
        end,
        pane = function(_self: any, id: number)
            return find(id)
        end,
        layout = nothing,
    },
    agents = {
        list = function()
            return agents
        end,
    },
    actions = {
        keys = function()
            return {}
        end,
        describe = function()
            return { available = true, keys = {} }
        end,
    },
    settings = {
        keybinds = function()
            return {}
        end,
        list = function()
            return {}
        end,
    },
    hosts = {
        current = function()
            return { id = "here" }
        end,
        send = function(_self: any, _host: any, message: any)
            local request: any = { message = message }
            function request.next(_request: any, action: any)
                request.reply = action
            end

            table.insert(sent, request)
            return request
        end,
    },
    layout = { focus = note("focus"), unpark = note("unpark") },
    window_key = function()
        return "window"
    end,
    new_block = function(_self: any, _kind: string, args: { string })
        table.insert(done, "open " .. args[2])
        return 9
    end,
    toast = nothing,
}

load({
    json = tern.json,
    runtime = { os = "windows" },
    getenv = function(name: string)
        return if name == "USERPROFILE" then "C:/Users/me" else nil
    end,
    now = function()
        return now
    end,
    timer = function(ms: number, action: (any) -> ())
        local entry = { at = now + ms, action = action, live = true }
        table.insert(timers, entry)
        return {
            cancel = function()
                entry.live = false
            end,
        }
    end,
    fs = {
        exists = function(path: string)
            return repositories[path] == true
        end,
    },
    ui = {
        mount = function(_id: string, spec: any)
            sidebar = spec.model
        end,
        update = function(_id: string, model: any)
            sidebar = model
        end,
    },
    command = function(spec: any)
        commands[spec.id] = spec
    end,
    files = { button = nothing },
    on = function(name: string, hook: any)
        hooks[name] = hooks[name] or {}
        table.insert(hooks[name], hook)
    end,
    chrome = {
        widget = function(_id: string, spec: any)
            widget = spec
        end,
        status = nothing,
        refresh = nothing,
    },
    carly = { context = nothing, export = nothing },
}, nil, "window.luau")

local function advance(ms: number)
    now += ms
    for _, entry in table.clone(timers) do
        if entry.live and entry.at <= now then
            entry.live = false
            entry.action(cx)
        end
    end
end

local function last(action: string): any
    for index = #sent, 1, -1 do
        if sent[index].message.action == action then
            return sent[index]
        end
    end

    return nil
end

local function lastReported(section: string): any
    for index = #sent, 1, -1 do
        if sent[index].message[section] ~= nil then
            return sent[index].message[section]
        end
    end

    return nil
end

local version = 0
local function tellStatus(project: string, agentPanes: { number }, hubs: { [string]: string })
    version += 1
    last("listen").reply({ version = version, requests = {}, status = { project = project, agentPanes = agentPanes, hubs = hubs, summary = { projectName = project }, engine = { state = "ready" } } }, nil, cx)
    advance(100)
end

local function focus(pane: number)
    focused = pane
    for _, hook in hooks.focus do
        hook({ pane = pane, tab = find(pane).tab }, cx)
    end

    advance(100)
end

local function agentRow(): string
    for _, row in widget.render().card do
        if row.id == "agents" then
            return row.text
        end
    end

    return "none"
end

local function pressFocus(): string
    for _, hook in hooks.widget_action do
        hook({ widget = "hub", row = "agents", act = "focus_agent" }, cx)
    end

    return done[#done]
end

local HUBS = { ["5"] = "C:/work/c", ["6"] = "C:/work/a" }

advance(0)
assert(lastReported("project") == "C:/work/a", "the focused terminal decides the project")
local reported = lastReported("agents")
assert(#reported == 3, "the host gets every agent, because it knows the projects")
assert(reported[2].cwd == "C:/work/a", "an agent without a folder has the one of its pane")
assert(reported[1].label == "main (1)" and reported[2].label == "main (2)" and reported[3].label == "main", "equal names are counted within a project")
assert(agentRow() == "none", "no agent is shown before the host has said whose it is")

tellStatus("C:/work/a", { 1, 2 }, HUBS)
assert(agentRow() == "2 agent panes" and pressFocus() == "focus 1", "the card shows the agents of this project")
commands.toggle_sidebar.run(cx)
assert(#sidebar.ternAgents == 2 and sidebar.ternAgents[1].pane == 1, "so does the sidebar")

focus(3)
assert(lastReported("project") == "C:/work/b", "another tab is another project")
tellStatus("C:/work/a", { 1, 2 }, HUBS)
tellStatus("C:/work/b", { 3 }, HUBS)
assert(agentRow() == "1 agent pane" and pressFocus() == "focus 3", "the card leaves the other project behind")
assert(#sidebar.ternAgents == 1 and sidebar.ternAgents[1].pane == 3, "and so does the sidebar")

commands.swarm.run(cx)
assert(done[#done] == "open C:/work/b", "a parked pane of another project is left alone")
focus(1)
commands.swarm.run(cx)
assert(done[#done] == "unpark 6" and last("navigate").message.project == "C:/work/a", "a parked pane of this project is used again")

focus(5)
assert(lastReported("project") == "C:/work/c", "a pane alone in its tab keeps its own project")
commands.vault.run(cx)
assert(last("navigate").message.pane == 5 and last("navigate").message.project == "C:/work/c", "a shortcut does not send it to the tab used before")

find(3).cwd = "C:\\"
focus(3)
assert(lastReported("project") == "general", "the root of a drive is no project")
