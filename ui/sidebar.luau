local dom = require("dom")
local h = dom.h

local renderer = dom.new()
local curModel: any = {}

local function render(ui: PaneUI)
    local m = curModel or {}
    local projName = tostring(m.projectName or "Active project")
    local activeRuns = tonumber(m.activeRuns) or 0
    local totalRuns = tonumber(m.totalRuns) or 0
    local noteCount = tonumber(m.noteCount) or 0
    local routesCount = tonumber(m.routesCount) or 0
    local mcpsCount = tonumber(m.mcpsCount) or 0
    local notesCount = tonumber(m.notesCount) or 0
    local recentNotes = if type(m.recentNotes) == "table" then m.recentNotes else {}
    local ternAgents = if type(m.ternAgents) == "table" then m.ternAgents else {}

    local noteNodes: { dom.VNode } = {}
    for i = 1, math.min(6, #recentNotes) do
        local n = recentNotes[i]
        local p = tostring(n.path or "")
        table.insert(noteNodes, h("button", "sb-note-" .. tostring(i), {
            class = "sb-doc-btn",
            text = tostring(n.title or p),
            attrs = { title = p },
            on = {
                click = function(u)
                    u.send("open_note", "click", p)
                end,
            },
        }))
    end

    local agentNodes: { dom.VNode } = {}
    for i = 1, math.min(5, #ternAgents) do
        local a = ternAgents[i]
        local paneId = tostring(a.pane or "")
        local agTitle = tostring(a.label or "")
        if agTitle == "" then
            agTitle = tostring(a.command or "omp") .. " #" .. paneId
        end

        table.insert(agentNodes, h("button", "sb-ag-" .. paneId, {
            class = "sb-doc-btn",
            attrs = { title = tostring(a.cwd or agTitle) },
            on = {
                click = function(u)
                    u.send("focus_pane", "click", paneId)
                end,
            },
        }, {
            h("span", "sb-ag-n-" .. paneId, { class = "sb-ag-name", text = agTitle }),
            h("span", "sb-ag-s-" .. paneId, { class = if a.state == "working" then "sb-live" else "sb-dim", text = tostring(a.state or "idle") }),
        }))
    end

    local function navRow(id: string, label: string, countText: string, live: boolean?): dom.VNode
        return h("button", "sb-nav-" .. id, {
            class = "sb-nav-btn",
            on = {
                click = function(u)
                    u.send("open_tab", "click", id)
                end,
            },
        }, {
            h("span", "sb-nl-" .. id, { text = label }),
            h("span", "sb-nc-" .. id, { class = if live then "sb-live" else "sb-dim", text = countText }),
        })
    end

    local children: { dom.VNode } = {
        h("div", "sb-head", { class = "sb-head" }, {
            h("div", "sb-title-col", {}, {
                h("div", "sb-title", { class = "sb-title", text = "Prism" }),
                h("div", "sb-sub", { class = "sb-sub", text = "v1.0.5" }),
            }),
            h("button", "sb-open-btn", {
                class = "sb-btn sb-btn-primary",
                text = "Open Prism",
                on = {
                    click = function(u)
                        u.send("open_tab", "click", "swarm")
                    end,
                },
            }),
        }),

        h("div", "sb-sec-proj", { class = "sb-sec" }, {
            h("span", "sb-sp-l", { text = "THIS PROJECT" }),
            h("span", "sb-sp-v", { class = "sb-sec-val", text = projName }),
        }),
        navRow("swarm", "Swarm & Agents", if activeRuns > 0 then (tostring(activeRuns) .. " live") else tostring(totalRuns), activeRuns > 0),
        navRow("vault", "Vault", tostring(noteCount) .. " docs", false),

        h("div", "sb-quick", { class = "sb-quick" }, {
            h("button", "sb-run-btn", {
                class = "sb-btn",
                text = "+ Run agent",
                on = {
                    click = function(u)
                        u.send("quick_run", "click", "")
                    end,
                },
            }),
            h("button", "sb-search-btn", {
                class = "sb-btn",
                text = "Search vault",
                on = {
                    click = function(u)
                        u.send("quick_vault", "click", "")
                    end,
                },
            }),
        }),
    }

    if #agentNodes > 0 then
        table.insert(children, h("div", "sb-sec-live", { class = "sb-sec" }, { h("span", "sb-sl-l", { text = "TERN AGENTS" }) }))
        table.insert(children, h("div", "sb-ag-list", { class = "sb-list" }, agentNodes))
    end

    if #noteNodes > 0 then
        table.insert(children, h("div", "sb-sec-docs", { class = "sb-sec" }, { h("span", "sb-sd-l", { text = "RECENT VAULT DOCS" }) }))
        table.insert(children, h("div", "sb-doc-list", { class = "sb-list" }, noteNodes))
    end

    table.insert(children, h("div", "sb-sec-glob", { class = "sb-sec" }, {
        h("span", "sb-sg-l", { text = "GLOBAL" }),
        h("span", "sb-sg-v", { class = "sb-sec-val", text = "All projects" }),
    }))
    local provCnt = if m.readyProvidersCount ~= nil then tonumber(m.readyProvidersCount) or 0 else #(m.enabledProviders or {})
    table.insert(children, navRow("providers", "Providers (OMP)", tostring(provCnt), false))
    table.insert(children, navRow("routing", "Routing", tostring(routesCount), false))
    table.insert(children, navRow("disassembler", "Disassembler", "", false))
    table.insert(children, navRow("mcps", "MCPs", tostring(mcpsCount), false))
    table.insert(children, navRow("notes", "Notes", tostring(notesCount), false))
    table.insert(children, navRow("usage", "Usage", "", false))
    table.insert(children, navRow("settings", "Keybinds & Settings", "", false))

    renderer:render(ui, {
        h("div", "sb-root", { class = "sb-root" }, children),
    })
end

return {
    mount = function(ui: PaneUI, model: any)
        curModel = model or {}
        render(ui)
    end,
    update = function(ui: PaneUI, model: any)
        curModel = model or {}
        render(ui)
    end,
    event = function(ui: PaneUI, ev: PaneEvent)
        renderer:dispatch(ui, ev)
    end,
    unmount = function(_ui: PaneUI)
        renderer:reset()
    end,
}
