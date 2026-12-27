local dom = require("dom")
local U = require("util")
local inspector = require("run_inspector")
local swarm3d = require("swarm3d")
local setup = require("view_setup")
local h = dom.h

local M = {}

local FAILED: { [string]: boolean } = { error = true, denied = true, timeout = true, stopped = true }
local GROUP_ORDER = { "engineering", "analysis", "research", "creative", "automation" }
local GROUP_NAMES: { [string]: string } = { engineering = "Engineering", analysis = "Analysis", research = "Research", creative = "Creative", automation = "Automation", custom = "Your own" }

local function listOf(value: any): { any }
    return if type(value) == "table" then value else {}
end

local function tokenCount(run: any): number
    local tokens = run.tokens
    if type(tokens) ~= "table" then
        return 0
    end

    return (tonumber(tokens["in"]) or 0) + (tonumber(tokens.cache) or 0) + (tonumber(tokens.out) or 0)
end

local function filterRuns(st: any, runs: { any }): { any }
    local wanted = st.swarmFilter
    local words = string.lower(U.trim(st.swarmSearch))
    local shown: { any } = {}
    for _, run in runs do
        local fits = wanted == "all" or run.status == wanted or (wanted == "failed" and FAILED[tostring(run.status)] == true)
        local searched = string.lower(table.concat({ tostring(run.taskId or ""), tostring(run.category or ""), tostring(run.model or ""), tostring(run.promptPreview or "") }, " "))
        if fits and (words == "" or string.find(searched, words, 1, true)) then
            table.insert(shown, run)
        end
    end

    return shown
end

local function dropClosedPane(st: any, ternAgents: { any })
    if st.selectedTernPane == nil then
        return
    end

    local pane = tostring(st.selectedTernPane)
    for _, agent in ternAgents do
        if tostring(agent.pane) == pane then
            return
        end
    end

    st.selectedTernPane = nil
    if st.cam.selectedId == "tern:" .. pane then
        st.cam.selectedId = ""
    end
end

local function statsEl(summary: any, runs: { any }): dom.VNode
    local counts = summary.counts or {}
    local active = tonumber(summary.activeCount) or 0
    local tokens = 0
    for _, run in runs do
        tokens += tokenCount(run)
    end

    local function stat(id: string, value: string, label: string, isLive: boolean?): dom.VNode
        return h("div", "sw-st-" .. id, { class = "stat-card" }, {
            h("div", "sw-sv-" .. id, { class = if isLive then "stat-val is-live" else "stat-val", text = value }),
            h("div", "sw-sl-" .. id, { class = "stat-lbl", text = label }),
        })
    end

    return h("div", "sw-stats", { class = "stat-strip run-stats" }, {
        stat("1", tostring(active), "Running", active > 0),
        stat("2", tostring(tonumber(counts.ok) or 0), "Done"),
        stat("3", tostring(tonumber(counts.failed) or 0), "Failed or stopped"),
        stat("4", U.fmtCompact(tokens), "Tokens"),
    })
end

local function ternBarEl(st: any, ternAgents: { any }, actions: any): dom.VNode
    local kids: { dom.VNode } = { h("span", "ta-lbl", { class = "sec-label", text = "Tern panes" }) }
    for _, agent in ternAgents do
        local pane = tostring(agent.pane)
        local state = if agent.state == "working" or agent.busy == true then "working" elseif agent.state == "waiting_input" then "needs input" else tostring(agent.state or "idle")
        local name = tostring(agent.label or "")
        if name == "" then
            name = tostring(agent.command or "omp")
        end

        table.insert(kids, h("button", "ta-p-" .. pane, {
            class = if tostring(st.selectedTernPane) == pane then "chip is-active" else "chip",
            text = name .. " · " .. state,
            attrs = { title = name .. (if agent.cwd and agent.cwd ~= "" then " in " .. tostring(agent.cwd) else "") .. ". Double-click opens its pane." },
            on = {
                click = function(u) actions.selectTernAgent(u, pane) end,
                dblclick = function(u) u.send("focus_pane", "click", pane) end,
            },
        }))
    end

    return h("div", "sw-tern-bar", { class = "tern-agents-bar" }, kids)
end

local function clearFilter(st: any, actions: any): (PaneUI) -> ()
    return function(u: PaneUI)
        st.swarmFilter = "all"
        st.swarmSearch = ""
        st.searchStamp += 1
        actions.redraw(u)
    end
end

local function toolbarEl(st: any, snap: any, actions: any): dom.VNode
    local function modeButton(id: string, label: string): dom.VNode
        return h("button", "sw-m-" .. id, {
            class = if st.swarmMode == id then "seg-btn is-active" else "seg-btn",
            text = label,
            on = { click = function(u)
                st.swarmMode = id
                st.inspWide = false
                actions.redraw(u)
            end },
        })
    end

    local function filterChip(id: string, label: string): dom.VNode
        return h("button", "sw-f-" .. id, {
            class = if st.swarmFilter == id then "chip is-active" else "chip",
            text = label,
            on = { click = function(u)
                st.swarmFilter = id
                actions.redraw(u)
            end },
        })
    end

    local tools: { dom.VNode } = {
        h("div", "sw-modes", { class = "seg-group" }, {
            modeButton("3d", "3D"),
            modeButton("cards", "Cards"),
            modeButton("table", "Table"),
        }),
    }
    if st.swarmMode ~= "3d" and not st.inspWide then
        table.insert(tools, h("div", "sw-flts", { class = "row-inline wrap" }, {
            filterChip("all", "All"),
            filterChip("running", "Running"),
            filterChip("ok", "Done"),
            filterChip("failed", "Failed or stopped"),
        }))
        table.insert(tools, h("input", "sw-q", {
            class = "input input-gsearch",
            field = st.swarmSearch,
            fieldStamp = st.searchStamp,
            attrs = { placeholder = "Filter agents", ["aria-label"] = "Filter agents" },
            debounce = 70,
            on = { input = function(u, ev)
                st.swarmSearch = ev.value or ""
                actions.redraw(u)
            end },
        }))
    end

    return h("div", "sw-tb", { class = "toolbar run-toolbar" }, {
        h("div", "sw-tb-l", { class = "row-inline wrap run-tools" }, tools),
        U.buttonEl({ key = "sw-clear", label = inspector.busyLabel(st, "clear", "ai_hub_clear_runs", "Clear history"), tone = "ghost", disabled = inspector.isBusy(st, "clear"), onClick = function(u)
            local question = { title = "Clear finished runs?", message = "Finished background runs of this project are removed from the list. Running agents stay. Runs with changes you have not applied or discarded are kept.", confirm = "Clear history", cancel = "Cancel", destructive = true }
            inspector.ask(u, st, question, function(u2)
                inspector.clearRuns(u2, st, snap, actions)
            end)
        end }),
    })
end

local function stageEl(st: any, snap: any, runs: { any }, swarms: { any }, ternAgents: { any }, actions: any): dom.VNode
    local function hideHint(u: PaneUI)
        if not st.stageKnown then
            st.stageKnown = true
            actions.redraw(u)
        end
    end

    local function zoom(u: PaneUI, factor: number)
        swarm3d.zoomBy(st.cam, factor)
        hideHint(u)
        actions.redrawCanvasOnly(u)
    end

    local mcps: { any } = {}
    for _, id in U.sortedKeys(snap.mcps) do
        table.insert(mcps, snap.mcps[id])
    end

    local vaultName = if snap.vault.project then tostring(snap.vault.project.name) else "Vault"
    local canvasItems = swarm3d.buildCanvas(st.cam, runs, swarms, mcps, ternAgents, U.readyAccounts(snap), vaultName, tonumber(snap.vault.noteCount) or 0)
    return h("div", "sw-stage", { class = "canvas-wrap swarm-wrap" }, {
        h("div", "sw-3d-canvas", {
            class = "canvas-stage swarm-stage",
            canvas = canvasItems,
            on = {
                hover = function(u, ev)
                    if st.cam.dragging then return end
                    local hid = tostring(ev.value or "")
                    if st.cam.hoverId ~= hid then
                        st.cam.hoverId = hid
                        actions.redrawCanvasOnly(u)
                    end
                end,
                pointerdown = function(_u, ev)
                    if ev.button == "secondary" then return end
                    st.cam.dragging = true
                    st.cam.dragPan = (ev.shift == true) or (ev.button == "middle")
                    st.cam.dragMoved = false
                    st.cam.startX = ev.x or 0
                    st.cam.startY = ev.y or 0
                    st.cam.lastX = ev.x or 0
                    st.cam.lastY = ev.y or 0
                end,
                pointermove = function(u, ev)
                    local ex, ey = ev.x or 0, ev.y or 0
                    if st.cam.dragging then
                        local dx, dy = ex - st.cam.lastX, ey - st.cam.lastY
                        st.cam.lastX, st.cam.lastY = ex, ey
                        if not st.cam.dragMoved and math.sqrt((ex - st.cam.startX) ^ 2 + (ey - st.cam.startY) ^ 2) > 4 then
                            st.cam.dragMoved = true
                            hideHint(u)
                            st.cam.autoOrbit = false
                        end

                        if st.cam.dragMoved then
                            if st.cam.dragPan then
                                swarm3d.panBy(st.cam, dx, dy)
                            else
                                st.cam.targetYaw -= dx * 0.0085
                                st.cam.targetPitch = math.clamp(st.cam.targetPitch + dy * 0.0065, -0.15, 1.40)
                            end

                            actions.redrawCanvasOnly(u)
                        end
                    else
                        local hid = tostring(ev.value or "")
                        if hid == "" then
                            hid = swarm3d.hitTest(st.cam, ex, ey)
                        end

                        if st.cam.hoverId ~= hid then
                            st.cam.hoverId = hid
                            actions.redrawCanvasOnly(u)
                        end
                    end
                end,
                pointerup = function(u, ev)
                    if not st.cam.dragging then return end
                    local moved = st.cam.dragMoved
                    st.cam.dragging = false
                    if not moved then
                        local hitId = tostring(ev.value or "")
                        if hitId == "" then
                            hitId = swarm3d.hitTest(st.cam, ev.x or 0, ev.y or 0)
                        end

                        if string.sub(hitId, 1, 4) == "run:" then
                            actions.selectRun(u, string.sub(hitId, 5))
                        elseif string.sub(hitId, 1, 5) == "tern:" then
                            actions.selectTernAgent(u, string.sub(hitId, 6))
                        elseif hitId ~= "" then
                            st.selectedTernPane = nil
                            swarm3d.focusNode(st.cam, hitId)
                            actions.redraw(u)
                        elseif st.cam.selectedId ~= "" or st.selectedTernPane ~= nil then
                            st.selectedTernPane = nil
                            st.cam.selectedId = ""
                            actions.redraw(u)
                        end
                    end
                end,
                dblclick = function(u, ev)
                    local hitId = tostring(ev.value or "")
                    if hitId == "" then
                        hitId = swarm3d.hitTest(st.cam, ev.x or 0, ev.y or 0)
                    end

                    if string.sub(hitId, 1, 5) == "tern:" then
                        u.send("focus_pane", "click", string.sub(hitId, 6))
                    elseif hitId == "vault" then
                        actions.setTab(u, "vault")
                    elseif string.sub(hitId, 1, 4) == "mcp:" then
                        actions.setTab(u, "mcps")
                    elseif string.sub(hitId, 1, 5) == "prov:" then
                        actions.setTab(u, "providers")
                    elseif hitId == "orch" then
                        actions.resetSwarmCam(u)
                    end
                end,
                pointercancel = function()
                    st.cam.dragging = false
                end,
                pointerleave = function(u)
                    if not st.cam.dragging and st.cam.hoverId ~= "" then
                        st.cam.hoverId = ""
                        actions.redrawCanvasOnly(u)
                    end
                end,
                wheel = function(u, ev)
                    zoom(u, if (ev.dy or 0) > 0 then 0.88 else 1.14)
                end,
            },
        }),
        h("div", "sw-hud", { class = "canvas-hud" }, {
            h("span", "sw-leg", { class = if st.stageKnown then "stage-hint is-known" else "stage-hint", text = "Drag to turn, scroll to zoom" }),
            h("div", "sw-hud-r", { class = "canvas-hud-grp" }, {
                h("button", "sw-c-rst", { class = "btn btn-ghost btn-sm", text = "Reset", on = { click = function(u)
                    actions.resetSwarmCam(u)
                end } }),
                h("button", "sw-c-top", { class = "btn btn-ghost btn-sm", text = "Top", on = { click = function(u)
                    swarm3d.setTopView(st.cam)
                    actions.redraw(u)
                end } }),
                h("button", "sw-c-orb", { class = if st.cam.autoOrbit then "btn btn-sm is-active" else "btn btn-ghost btn-sm", text = "Orbit", on = { click = function(u)
                    st.cam.autoOrbit = not st.cam.autoOrbit
                    actions.redraw(u)
                end } }),
                h("button", "sw-c-zi", { class = "btn btn-ghost btn-sm", text = "+", on = { click = function(u)
                    zoom(u, 1.2)
                end } }),
                h("button", "sw-c-zo", { class = "btn btn-ghost btn-sm", text = "−", on = { click = function(u)
                    zoom(u, 0.82)
                end } }),
            }),
        }),
    })
end

local function marksEl(key: string, run: any): { dom.VNode }
    local marks: { dom.VNode } = {}
    if type(run.worktree) == "table" and run.worktree.canApply then
        table.insert(marks, h("span", key .. "-r", { class = "run-mark is-review", text = "Changes to review" }))
    elseif type(run.worktree) == "table" and run.worktree.state == "active" then
        table.insert(marks, h("span", key .. "-r", { class = "run-mark", text = "Isolated copy" }))
    end

    if type(run.fallbackFrom) == "table" and #run.fallbackFrom > 0 then
        local left = inspector.modelName(run.fallbackFrom[1].selector)
        table.insert(marks, h("span", key .. "-m", { class = "run-mark is-moved", text = "Moved from " .. left, attrs = { title = tostring(run.fallbackFrom[1].reason or "") } }))
    end

    return marks
end

local function summaryText(run: any): string
    if run.status == "running" then
        return tostring(run.currentAction or "Starting")
    elseif run.status ~= "ok" and type(run.errorReason) == "string" and run.errorReason ~= "" then
        return run.errorReason
    end

    return tostring(run.promptPreview or "")
end

local function cardEl(st: any, run: any, actions: any): dom.VNode
    local id = tostring(run.id)
    local word, wordClass = inspector.statusWord(run.status)
    local kids: { dom.VNode } = {
        h("div", "sw-ct-" .. id, { class = "tile-top" }, {
            h("span", "sw-cn-" .. id, { class = "cell-main truncate", text = inspector.runName(run), attrs = { title = inspector.runName(run) } }),
            h("span", "sw-cs-" .. id, { class = "run-word " .. wordClass, text = word }),
        }),
        h("div", "sw-cm-" .. id, { class = "cell-sub truncate", text = tostring(run.model or "") .. " · " .. U.runDuration(run) }),
        h("div", "sw-cp-" .. id, { class = "run-card-text", text = summaryText(run) }),
    }
    local marks = marksEl("sw-ck-" .. id, run)
    if #marks > 0 then
        table.insert(kids, h("div", "sw-cq-" .. id, { class = "run-marks" }, marks))
    end

    st.ctxTargets["sw-card-" .. id] = { kind = "run", runId = id }
    return h("button", "sw-card-" .. id, {
        class = if st.selectedTernPane == nil and st.selectedRunId == id then "card run-card is-selected" else "card run-card",
        on = { click = function(u) actions.selectRun(u, id) end },
    }, kids)
end

local function rowEl(st: any, run: any, actions: any): dom.VNode
    local id = tostring(run.id)
    local word, wordClass = inspector.statusWord(run.status)
    local name: { dom.VNode } = { h("div", "sw-tn-" .. id, { class = "cell-main truncate", text = inspector.runName(run), attrs = { title = inspector.runName(run) } }) }
    local marks = marksEl("sw-tk-" .. id, run)
    if #marks > 0 then
        table.insert(name, h("div", "sw-tq-" .. id, { class = "run-marks" }, marks))
    end

    st.ctxTargets["sw-tr-" .. id] = { kind = "run", runId = id }
    return h("button", "sw-tr-" .. id, {
        class = if st.selectedTernPane == nil and st.selectedRunId == id then "tbl-row g-swarm is-selected" else "tbl-row g-swarm",
        on = { click = function(u) actions.selectRun(u, id) end },
    }, {
        h("div", "sw-tca-" .. id, { class = "run-cell" }, name),
        h("div", "sw-tcb-" .. id, { class = "run-word " .. wordClass, text = word }),
        h("div", "sw-tcc-" .. id, { class = "cell-sub truncate is-model", text = tostring(run.model or ""), attrs = { title = tostring(run.model or "") } }),
        h("div", "sw-tcd-" .. id, { class = "cell-sub mono", text = U.runDuration(run) }),
        h("div", "sw-tce-" .. id, { class = "cell-sub mono is-tokens", text = U.fmtCompact(tokenCount(run)) }),
    })
end

local function groupHeadEl(st: any, snap: any, swarm: any, actions: any): dom.VNode
    local id = tostring(swarm.id)
    local word, wordClass = inspector.statusWord(swarm.status)
    local kids: { dom.VNode } = {
        h("span", "sw-gn-" .. id, { class = "run-group-name", text = inspector.swarmName(swarm), attrs = { title = inspector.swarmName(swarm) } }),
        h("span", "sw-gs-" .. id, { class = "run-word " .. wordClass, text = word }),
        h("span", "sw-gp-" .. id, { class = "cell-sub", text = inspector.swarmProgress(snap, swarm) }),
    }
    if swarm.status == "running" then
        table.insert(kids, U.buttonEl({ key = "sw-gx-" .. id, label = inspector.busyLabel(st, inspector.swarmKey(swarm), "ai_hub_stop_run", "Stop swarm"), disabled = inspector.isBusy(st, inspector.swarmKey(swarm)), onClick = function(u)
            inspector.ask(u, st, inspector.stopSwarmQuestion(swarm), function(u2) inspector.stopSwarm(u2, st, snap, actions, swarm) end)
        end }))
    end

    st.ctxTargets["sw-group-" .. id] = { kind = "swarm", swarmId = swarm.id }
    return h("div", "sw-group-" .. id, { class = "run-group" }, kids)
end

local function groupedEls(st: any, snap: any, runs: { any }, actions: any, itemEl: (any, any, any) -> dom.VNode): { dom.VNode }
    local order: { string } = {}
    local groups: { [string]: { swarm: any, items: { dom.VNode } } } = {}
    for _, run in runs do
        local swarm = inspector.findSwarm(snap, run.swarmId)
        local id = if swarm then tostring(swarm.id) else ""
        if not groups[id] then
            groups[id] = { swarm = swarm, items = {} }
            table.insert(order, id)
        end

        table.insert(groups[id].items, itemEl(st, run, actions))
    end

    local nodes: { dom.VNode } = {}
    for _, id in order do
        local group = groups[id]
        if group.swarm then
            table.insert(nodes, groupHeadEl(st, snap, group.swarm, actions))
        elseif #order > 1 then
            table.insert(nodes, h("div", "sw-single", { class = "run-group" }, { h("span", "sw-single-n", { class = "run-group-name", text = "Single agents" }) }))
        end

        for _, item in group.items do
            table.insert(nodes, item)
        end
    end

    return nodes
end

local function listEl(st: any, snap: any, runs: { any }, actions: any): dom.VNode
    if #runs == 0 then
        return h("div", "sw-stage", { class = "run-stage stage-scroll" }, {
            U.emptyEl("sw-nomatch", "No agent matches", "Nothing in this project fits the filter.", { { key = "sw-unfilter", label = "Clear filter", onClick = clearFilter(st, actions) } }),
        })
    end

    if st.swarmMode == "cards" then
        return h("div", "sw-stage", { class = "run-stage card-grid run-cards" }, groupedEls(st, snap, runs, actions, cardEl))
    end

    local rows = groupedEls(st, snap, runs, actions, rowEl)
    table.insert(rows, 1, h("div", "sw-th", { class = "tbl-head g-swarm" }, {
        h("span", "sw-th1", { text = "Agent" }),
        h("span", "sw-th2", { text = "Status" }),
        h("span", "sw-th3", { class = "is-model", text = "Model" }),
        h("span", "sw-th4", { text = "Time" }),
        h("span", "sw-th5", { class = "is-tokens", text = "Tokens" }),
    }))
    return h("div", "sw-stage", { class = "run-stage stage-scroll run-table" }, rows)
end

local function changeChoice(st: any, name: string, value: string)
    st.setDraft(st.launch.slot .. name, value)
    st.setDraft(st.launch.slot .. "edited", "1")
end

local function choiceChip(st: any, actions: any, key: string, draft: string, chosen: string, value: string, label: string, title: string?): dom.VNode
    local isOn = chosen == value
    return h("button", key, {
        class = if isOn then "chip is-active" else "chip",
        text = label,
        attrs = { ["aria-pressed"] = if isOn then "true" else "false", title = title or label },
        on = { click = function(u)
            changeChoice(st, draft, value)
            actions.redraw(u)
        end },
    })
end

local function routeGroups(categories: any): { { name: string, ids: { string } } }
    local byGroup: { [string]: { string } } = {}
    for _, id in U.sortedKeys(categories) do
        local group = tostring(categories[id].group or "custom")
        group = if GROUP_NAMES[group] then group else "custom"
        byGroup[group] = byGroup[group] or {}
        table.insert(byGroup[group], id)
    end

    local groups: { { name: string, ids: { string } } } = {}
    for _, group in { "custom", table.unpack(GROUP_ORDER) } do
        if byGroup[group] then
            table.insert(groups, { name = GROUP_NAMES[group], ids = byGroup[group] })
        end
    end

    return groups
end

local function routeEl(st: any, snap: any, actions: any): dom.VNode
    local chosen = st.draft(st.launch.slot .. "cat", "auto")
    local categories = snap.categories
    local rows: { dom.VNode } = {
        h("div", "swn-auto", { class = "route-row" }, { choiceChip(st, actions, "swn-cat-auto", "cat", chosen, "auto", "Auto", "Prism picks the route that fits your prompt") }),
    }
    for index, group in routeGroups(categories) do
        local chips: { dom.VNode } = {}
        for _, id in group.ids do
            local category = categories[id]
            table.insert(chips, choiceChip(st, actions, "swn-cat-" .. id, "cat", chosen, id, id, tostring(category.label or id)))
        end

        table.insert(rows, h("div", "swn-g-" .. tostring(index), { class = "route-row" }, {
            h("span", "swn-gl-" .. tostring(index), { class = "route-group", text = group.name }),
            h("div", "swn-gc-" .. tostring(index), { class = "chip-row" }, chips),
        }))
    end

    local category = categories[chosen]
    local hint = "Prism picks the route that fits your prompt."
    if category then
        local modelName = if type(category.primary) == "table" then tostring(category.primary.model or "") else ""
        hint = tostring(category.description or category.label or chosen) .. ". " .. (if modelName ~= "" then "Runs on " .. modelName .. "." else "This route has no model yet.")
    end

    table.insert(rows, h("div", "swn-chint", { class = "field-hint", text = hint }))
    table.insert(rows, 1, h("div", "swn-cl", { class = "field-label", text = "Route" }))
    return h("div", "swn-cg", { class = "field" }, rows)
end

local function effortEl(st: any, actions: any): dom.VNode
    local chosen = st.draft(st.launch.slot .. "effort", "")
    local chips = {
        choiceChip(st, actions, "swn-ef-route", "effort", chosen, "", if st.launch.retryId then "as before" else "set by the route"),
        choiceChip(st, actions, "swn-ef-fast", "effort", chosen, "fast", "fast"),
        choiceChip(st, actions, "swn-ef-balanced", "effort", chosen, "balanced", "balanced"),
        choiceChip(st, actions, "swn-ef-deep", "effort", chosen, "deep", "deep"),
    }
    if chosen ~= "" and chosen ~= "fast" and chosen ~= "balanced" and chosen ~= "deep" then
        table.insert(chips, choiceChip(st, actions, "swn-ef-other", "effort", chosen, chosen, chosen))
    end

    return h("div", "swn-eg", { class = "field" }, {
        h("div", "swn-el", { class = "field-label", text = "Effort" }),
        h("div", "swn-er", { class = "chip-row" }, chips),
    })
end

local function isolatedEl(st: any, actions: any): dom.VNode
    local isOn = st.draft(st.launch.slot .. "isolated", "0") == "1"
    return h("div", "swn-iso", { class = "run-switch" }, {
        h("div", "swn-iso-t", { class = "run-switch-text" }, {
            h("div", "swn-iso-l", { class = "field-label", text = "Work in an isolated copy" }),
            h("div", "swn-iso-h", { class = "field-hint", text = "The agent edits a separate copy of the git repository and you decide what to apply. Files ignored by git, such as node_modules, are not copied." }),
        }),
        U.switchEl("swn-iso-s", isOn, function(u)
            changeChoice(st, "isolated", if isOn then "0" else "1")
            actions.redraw(u)
        end),
    })
end

local function launch(u: PaneUI, st: any, snap: any, actions: any)
    local slot = st.launch.slot
    local retryId = st.launch.retryId
    local prompt = st.draft(slot .. "prompt", "")
    local args: { [string]: any } = { project = snap.vault.activeProject, category = st.draft(slot .. "cat", "auto"), worktree = st.draft(slot .. "isolated", "0") == "1" }
    local effort = st.draft(slot .. "effort", "")
    if effort ~= "" then
        args.effort = effort
    end

    if retryId then
        args.id = retryId
    else
        local task = U.trim(st.draft(slot .. "task", ""))
        if task ~= "" then
            args.taskId = task
        end

        args.cwd = snap.vault.project and snap.vault.project.workspacePath or nil
    end

    local stamp = st.modalStamp
    local function forgetLaunched()
        if st.draft(slot .. "prompt", "") ~= prompt then
            return
        end

        if st.modal == "swarm-new" and st.launch.slot == slot and st.modalStamp ~= stamp then
            st.clearDraftPrefix(slot)
            st.modalStamp += 1
        else
            st.setDraft(slot .. "launched", "1")
        end
    end

    local function send(onAnswer: U.OnAnswer)
        actions.callToolWithText(u, if retryId then "ai_hub_retry_run" else "ai_hub_launch_run", args, "prompt", prompt, function(ui, answer)
            st.launching[slot] = nil
            onAnswer(ui, answer)
        end)
    end

    st.launching[slot] = true
    setup.sendAll(u, st, actions, { send }, { onDone = forgetLaunched })
    if retryId then
        actions.reloadRunView(u)
    end
end

local function promptEl(st: any, model: any, actions: any): dom.VNode
    local slot = st.launch.slot
    if st.draft(slot .. "wait", "") == "1" then
        local view = model.runView
        if type(view) == "table" and view.id == st.launch.retryId and view.error and not view.loading then
            return U.noticeEl("swn-noprompt", "bad", "The full prompt could not be loaded", tostring(view.error), {
                { key = "swn-reload", label = "Try again", onClick = function(u) actions.reloadRunView(u) end },
            })
        end

        return U.loadingEl("swn-loading", "Loading the full prompt…")
    end

    return U.fieldEl("swn-prompt", "Prompt", st.draft(slot .. "prompt", ""), st.modalStamp, "What should this agent find out or build?", function(value, u)
        local wasEmpty = U.trim(st.draft(slot .. "prompt", "")) == ""
        changeChoice(st, "prompt", value)
        if wasEmpty ~= (U.trim(value) == "") then
            actions.redraw(u)
        end
    end, { multiline = true })
end

local function launchDialog(st: any, snap: any, model: any, actions: any): dom.VNode
    st.launching = st.launching or {}
    inspector.takeFullPrompt(st, model)
    local slot = st.launch.slot
    local isRetry = st.launch.retryId ~= nil
    local isWaiting = st.draft(slot .. "wait", "") == "1"
    local isEmpty = not isWaiting and U.trim(st.draft(slot .. "prompt", "")) == ""
    local isSending = st.launching[slot] == true
    local function close(u: PaneUI)
        actions.closeModal(u)
    end

    local body: { dom.VNode } = { promptEl(st, model, actions), routeEl(st, snap, actions), effortEl(st, actions), isolatedEl(st, actions) }
    if not isRetry then
        table.insert(body, U.fieldEl("swn-task", "Name (optional)", st.draft(slot .. "task", ""), st.modalStamp, "refactor-auth", function(value) changeChoice(st, "task", value) end))
    end

    local title = if isRetry then "Edit and retry " .. tostring(st.launch.retryName) else "Run agent"
    local sub = if isRetry then "Starts a new run. The old one stays in the list." else "Works in the background on this project."
    local goLabel = if isSending then "Starting…" elseif isRetry then "Start new run" else "Launch agent"
    local foot: { dom.VNode } = {
        h("div", "swn-why", { class = "field-hint", text = if isEmpty then "Write a prompt to start the agent." else "" }),
        h("div", "swn-acts", { class = "row-inline" }, {
            U.buttonEl({ key = "swn-cancel", label = "Cancel", onClick = close }),
            U.buttonEl({ key = "swn-go", label = goLabel, tone = "primary", disabled = isEmpty or isWaiting or isSending or st.closingModal, onClick = function(u) launch(u, st, snap, actions) end }),
        }),
    }
    setup.addSaveError(st, foot, "swn-err", "The agent was not started")
    return U.modalEl("m-swn", title, sub, body, foot, close, st.closingModal, nil, if isWaiting then nil else "swn-prompt-i")
end

function M.render(st: any, snap: any, model: any, actions: any): { dom.VNode }
    local summary = snap.runsSummary or {}
    local runs = listOf(summary.runs)
    local ternAgents = listOf(model.ternAgents)
    dropClosedPane(st, ternAgents)

    local nodes: { dom.VNode } = {}
    local setupEl = setup.render(st, snap, model, actions)
    if setupEl then
        table.insert(nodes, setupEl)
    end

    if #ternAgents > 0 then
        table.insert(nodes, ternBarEl(st, ternAgents, actions))
    end

    if #runs > 0 then
        table.insert(nodes, statsEl(summary, runs))
        table.insert(nodes, toolbarEl(st, snap, actions))
    elseif not setupEl and #ternAgents == 0 then
        table.insert(nodes, U.emptyEl("sw-none", "No agents have run in this project", "Start one here, or let OMP start them while you work. They all show up on this page.", {
            { key = "sw-first", label = "Run agent", tone = "primary", onClick = function(u)
                inspector.openLaunch(u, st, actions)
            end },
        }))
    end

    if #runs > 0 or (#ternAgents > 0 and not setupEl) then
        local stage = if st.swarmMode == "3d" or #runs == 0 then stageEl(st, snap, runs, listOf(summary.swarms), ternAgents, actions) else listEl(st, snap, filterRuns(st, runs), actions)
        local panel = inspector.render(st, snap, model, actions)
        table.insert(nodes, h("div", "sw-split", { class = "run-split" }, if st.inspWide then { panel } else { stage, panel }))
    end

    table.insert(nodes, inspector.askAnchor(st))
    if st.modal == "swarm-new" then
        table.insert(nodes, launchDialog(st, snap, model, actions))
    end

    return nodes
end

return M
