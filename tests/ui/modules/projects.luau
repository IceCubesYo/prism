local load = ...

local newWorld = load(tern, nil, "tests/ui/stand-ins/world.luau")(load)

local IDS = { ["C:/work/a"] = "a", ["C:/work/a/src"] = "a", ["C:/work/b"] = "b", ["C:/work/new"] = "new" }

local function agentIn(pane: number, cwd: string): any
    return { pane = pane, cwd = cwd, label = "agent " .. tostring(pane), state = "idle" }
end

local function panesOf(agents: { any }): string
    local panes: { string } = {}
    for _, agent in agents do
        table.insert(panes, tostring(if type(agent) == "table" then agent.pane else agent))
    end

    return table.concat(panes, " ")
end

local world = newWorld()
local hubs = { ["1"] = { visible = true, focused = true, project = "C:/work/a" }, ["2"] = { visible = true, focused = false, project = "C:/work/b" } }
local agents = { agentIn(11, "C:/work/a"), agentIn(12, "C:/work/a/src"), agentIn(13, "C:/work/b"), agentIn(14, "C:/work/new"), agentIn(15, "") }

local function report(project: string)
    world.tell(1, { action = "update", project = project, agents = agents, panes = hubs })
end

local version = 0
local function readStatus(): any
    local _, listening = world.tell(1, { action = "listen", have = version })
    local status = listening().status
    version = listening().version
    return status
end

report("C:/work/a")
local left = world.open(1, "C:/work/a")
local right = world.open(2, "C:/work/b")
world.ready()
world.serve(IDS, {})
assert(#world.model(left).ternAgents == 0 and #world.model(right).ternAgents == 0, "an agent whose project is not known yet is not shown")
assert(#readStatus().agentPanes == 0, "nor reported to the window")

local asked = world.take("project_ids")
table.sort(asked.args.folders)
assert(table.concat(asked.args.folders, " ") == "C:/work/a C:/work/a/src C:/work/b C:/work/new", "each known folder is looked up once")
world.answer(asked, true, IDS)
world.answer(world.take("project_ids"), true, IDS)
assert(panesOf(world.model(left).ternAgents) == "11 12", "a pane shows the agents of its project, also from a subfolder")
assert(panesOf(world.model(right).ternAgents) == "13", "the other pane shows only its own")

local status = readStatus()
assert(panesOf(status.agentPanes) == "11 12", "the window learns which agents belong to the focused project")
assert(status.hubs["1"] == "C:/work/a" and status.hubs["2"] == "C:/work/b", "and which project each pane shows")
report("C:/work/b")
world.serve(IDS, {})
assert(panesOf(readStatus().agentPanes) == "13", "they follow the focus")

table.insert(agents, agentIn(16, "C:/work/b"))
report("C:/work/b")
assert(world.take("project_ids") == nil, "a known folder is not looked up again")
assert(panesOf(world.model(right).ternAgents) == "13 16" and panesOf(readStatus().agentPanes) == "13 16", "a new agent appears at once")

world.announce({ "runs" })
assert(world.take("project_ids") == nil, "changed runs do not move a folder")
world.announce({ "config" })
IDS["C:/work/new"] = "a"
world.answer(world.take("project_ids"), true, IDS)
assert(panesOf(world.model(left).ternAgents) == "11 12 14", "a folder that joins a project brings its agents")

world.serve(IDS, {})
world.tell(1, { action = "navigate", pane = 2, tab = "swarm", project = "C:/work/a", notePath = "" })
world.serve(IDS, {})
assert(panesOf(world.model(right).ternAgents) == "11 12 14" and readStatus().hubs["2"] == "C:/work/a", "a pane that changes project changes its agents")
world.tell(1, { action = "navigate", pane = 2, tab = "swarm", project = "C:/work/b", notePath = "" })
world.serve(IDS, {})

local view = world.view(left, 1)
view.act(function(ui)
    ui.send("record_recent_disasm", "click", "C:/bin/tool.exe")
end)
assert(#world.model(left).recentDisasm == 1 and #world.model(right).recentDisasm == 0, "recent binaries stay in their project")
view.act(function(ui)
    ui.send("remove_recent_disasm", "click", "C:/bin/tool.exe")
end)
assert(#world.model(left).recentDisasm == 0, "and can be removed there")

assert(world.open(3, "").state.project == "general", "a pane without a folder shows the general project, not the last one used")
