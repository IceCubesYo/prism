local dom = require("dom")
local U = require("util")
local swarm3d = require("swarm3d")
local h = dom.h

local M = {}

local function isFailedStatus(s: any): boolean
    return s == "error" or s == "denied" or s == "timeout" or s == "stopped"
end

function M.render(st: any, snap: any, model: any, actions: any): { dom.VNode }
    local rs = snap and snap.runsSummary or {}
    local allRuns = if type(rs.runs) == "table" then rs.runs else {}
    local swarms = if type(rs.swarms) == "table" then rs.swarms else {}
    local counts = rs.counts or {}
    local activeCount = tonumber(rs.activeCount) or 0
    local ternAgents = if type(model.ternAgents) == "table" then model.ternAgents else {}
    local readyProvs = U.readyAccounts(snap)
    local mcpsList: { any } = {}
    if type(snap and snap.mcps) == "table" then
        for _, k in U.sortedKeys(snap.mcps) do
            table.insert(mcpsList, snap.mcps[k])
        end
    end

    local statusFilter = st.swarmFilter or "all"
    local q = string.lower(U.trim(st.swarmSearch or ""))
    local runs: { any } = {}
    for _, r in allRuns do
        local okStatus = statusFilter == "all"
            or (statusFilter == "running" and r.status == "running")
            or (statusFilter == "ok" and r.status == "ok")
            or (statusFilter == "failed" and isFailedStatus(r.status))
        local hay = string.lower(tostring(r.taskId or "") .. " " .. tostring(r.category or "") .. " " .. tostring(r.model or "") .. " " .. tostring(r.promptPreview or ""))
        local okQ = q == "" or string.find(hay, q, 1, true) ~= nil
        if okStatus and okQ then
            table.insert(runs, r)
        end
    end

    local totalTok = 0
    for _, r in allRuns do
        if type(r.tokens) == "table" then
            totalTok += (tonumber(r.tokens["in"]) or 0) + (tonumber(r.tokens.cache) or 0) + (tonumber(r.tokens.out) or 0)
        end
    end

    local selTern: any = nil
    local selTernPid = if st.selectedTernPane ~= nil then tostring(st.selectedTernPane) else ""
    if selTernPid ~= "" then
        for _, a in ternAgents do
            if tostring(a.pane) == selTernPid then
                selTern = a
                break
            end
        end

        if not selTern then
            if st.cam.selectedId == "tern:" .. selTernPid then
                st.cam.selectedId = ""
            end

            st.selectedTernPane = nil
            selTernPid = ""
        end
    end

    local selId = st.selectedRunId
    if selTern == nil and (not selId or selId == "") and #allRuns > 0 then
        selId = tostring(allRuns[1].id)
        st.selectedRunId = selId
    end

    local selRun: any = nil
    for _, r in allRuns do
        if tostring(r.id) == selId then
            selRun = r
            break
        end
    end

    local detail = if type(model.runDetail) == "table" and tostring(model.runDetail.id) == selId then model.runDetail else selRun

    local strip = h("div", "sw-stats", { class = "stat-strip" }, {
        h("div", "sw-st-1", { class = "stat-card" }, {
            h("div", "sw-sv-1", { class = if activeCount > 0 then "stat-val is-live" else "stat-val", text = tostring(activeCount) }),
            h("div", "sw-sl-1", { class = "stat-lbl", text = "Running now" }),
        }),
        h("div", "sw-st-2", { class = "stat-card" }, {
            h("div", "sw-sv-2", { class = "stat-val", text = tostring(tonumber(counts.ok) or 0) }),
            h("div", "sw-sl-2", { class = "stat-lbl", text = "Completed" }),
        }),
        h("div", "sw-st-3", { class = "stat-card" }, {
            h("div", "sw-sv-3", { class = "stat-val", text = tostring((tonumber(counts.error) or 0) + (tonumber(counts.stopped) or 0)) }),
            h("div", "sw-sl-3", { class = "stat-lbl", text = "Failed / Stopped" }),
        }),
        h("div", "sw-st-4", { class = "stat-card" }, {
            h("div", "sw-sv-4", { class = "stat-val", text = U.fmtCompact(totalTok) }),
            h("div", "sw-sl-4", { class = "stat-lbl", text = "Project tokens" }),
        }),
        h("div", "sw-st-5", { class = "stat-card" }, {
            h("div", "sw-sv-5", { class = "stat-val", text = tostring(#ternAgents) }),
            h("div", "sw-sl-5", { class = "stat-lbl", text = "Tern panes" }),
        }),
    })

    local ternBarKids: { dom.VNode } = {
        h("span", "ta-lbl", { class = "sec-label", text = "TERN PANES" }),
    }
    if #ternAgents == 0 then
        table.insert(ternBarKids, h("span", "ta-none", { class = "t-dim", text = "No active OMP panes in this window." }))
    else
        for _, a in ternAgents do
            local pid = tostring(a.pane)
            local stateTxt = if a.state == "working" or a.busy == true then "working" elseif a.state == "waiting_input" then "waiting" else tostring(a.state or "idle")
            local title = tostring(a.label or "")
            if title == "" then
                title = tostring(a.command or "omp") .. " #" .. pid
            end

            local lbl = title .. " · " .. stateTxt
            local isSel = selTernPid == pid
            local chipCls = if isSel or stateTxt == "working" then "chip is-active" else "chip"
            local tip = title .. " (pane #" .. pid .. ")" .. (if a.cwd and a.cwd ~= "" then (" · " .. tostring(a.cwd)) else "") .. " — Click to focus in Swarm, click again to jump"
            table.insert(ternBarKids, h("button", "ta-p-" .. pid, {
                class = chipCls,
                text = lbl,
                attrs = { title = tip },
                on = {
                    click = function(u)
                        if tostring(st.selectedTernPane or "") == pid then
                            u.send("focus_pane", "click", pid)
                        else
                            actions.selectTernAgent(u, pid)
                        end
                    end,
                    dblclick = function(u)
                        u.send("focus_pane", "click", pid)
                    end,
                },
            }))
        end
    end

    local ternBar = h("div", "sw-tern-bar", { class = "tern-agents-bar" }, ternBarKids)

    local mode = st.swarmMode or "3d"
    local function modeBtn(id: string, lbl: string): dom.VNode
        return h("button", "sw-m-" .. id, {
            class = if mode == id then "seg-btn is-active" else "seg-btn",
            text = lbl,
            on = { click = function(u)
                st.swarmMode = id
                actions.redraw(u)
            end },
        })
    end

    local function fltBtn(id: string, lbl: string): dom.VNode
        return h("button", "sw-f-" .. id, {
            class = if statusFilter == id then "chip is-active" else "chip",
            text = lbl,
            on = { click = function(u)
                st.swarmFilter = id
                actions.redraw(u)
            end },
        })
    end

    local tbLeft: { dom.VNode } = {
        h("div", "sw-modes", { class = "seg-group" }, {
            modeBtn("3d", "3D Network"),
            modeBtn("cards", "Workspace"),
            modeBtn("table", "Table"),
        }),
    }
    if mode ~= "3d" then
        table.insert(tbLeft, h("div", "sw-flts", { class = "row-inline" }, {
            fltBtn("all", "All"),
            fltBtn("running", "Running"),
            fltBtn("ok", "Done"),
            fltBtn("failed", "Failed"),
        }))
        table.insert(tbLeft, h("input", "sw-q", {
            class = "input input-gsearch",
            field = st.swarmSearch or "",
            fieldStamp = st.searchStamp,
            attrs = { placeholder = "Filter runs…" },
            debounce = 70,
            on = { input = function(u, ev)
                st.swarmSearch = ev.value or ""
                actions.redraw(u)
            end },
        }))
    end

    local toolbar = h("div", "sw-tb", { class = "toolbar" }, {
        h("div", "sw-tb-l", { class = "row-inline wrap" }, tbLeft),
        h("div", "sw-tb-r", { class = "row-inline" }, {
            h("button", "sw-clear", {
                class = "btn btn-sm",
                text = "Clear history",
                on = {
                    click = function(u)
                        u.confirm("sw-clear-confirm", {
                            title = "Clear finished runs?",
                            message = "Removes completed and failed runs for this project. Active agents stay untouched.",
                            confirm = "Clear history",
                            cancel = "Cancel",
                            destructive = true,
                        })
                    end,
                },
            }),
            h("span", "sw-clear-confirm", {
                on = {
                    confirm = function(u, ev)
                        if ev.value == "confirm" then
                            actions.callTool(u, "ai_hub_clear_runs", { project = snap and snap.vault and snap.vault.activeProject or nil })
                        end
                    end,
                },
            }),
        }),
    })

    local leftPane: dom.VNode
    if mode == "3d" then
        local vName = snap and snap.vault and snap.vault.project and snap.vault.project.name or "Vault"
        local vCount = snap and snap.vault and snap.vault.noteCount or 0
        local canvasItems = swarm3d.buildCanvas(st.cam, allRuns, swarms, mcpsList, ternAgents, readyProvs, tostring(vName), tonumber(vCount) or 0)
        leftPane = h("div", "sw-stage", { class = "canvas-wrap swarm-wrap" }, {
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
                        local dy = ev.dy or 0
                        swarm3d.zoomBy(st.cam, if dy > 0 then 0.88 else 1.14)
                        actions.redrawCanvasOnly(u)
                    end,
                },
            }),
            h("div", "sw-hud", { class = "canvas-hud" }, {
                h("div", "sw-hud-l", { class = "canvas-hud-grp" }, {
                    h("span", "sw-leg", { class = "canvas-legend", text = "Click node: Focus · Double-click: Jump/Open · Drag: Orbit · Shift+Drag: Pan · Scroll: Zoom" }),
                }),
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
                        swarm3d.zoomBy(st.cam, 1.2)
                        actions.redrawCanvasOnly(u)
                    end } }),
                    h("button", "sw-c-zo", { class = "btn btn-ghost btn-sm", text = "−", on = { click = function(u)
                        swarm3d.zoomBy(st.cam, 0.82)
                        actions.redrawCanvasOnly(u)
                    end } }),
                }),
            }),
        })
    elseif mode == "cards" then
        local cards: { dom.VNode } = {}
        for _, r in runs do
            local rid = tostring(r.id)
            local isSel = rid == selId
            local stCls = if r.status == "running" then "t-live" elseif r.status == "ok" then "t-ok" else "t-bad"
            if type(st.ctxTargets) == "table" then
                st.ctxTargets["sw-run-" .. rid] = { kind = "swarm-run", run = r }
            end

            table.insert(cards, h("div", "sw-card-" .. rid, {
                class = (if isSel then "card is-selected" else "card") .. (if r.status == "running" then " is-running" else ""),
                motion = { flip = 220, bounce = 0.05 },
                on = { click = function(u)
                    st.selectedRunId = rid
                    actions.selectRun(u, rid)
                end },
            }, {
                h("div", "sw-ct-" .. rid, { class = "tile-top" }, {
                    h("span", "sw-cn-" .. rid, { class = "cell-main truncate", text = tostring(r.taskId or r.category or rid) }),
                    h("span", "sw-cs-" .. rid, { class = "mono " .. stCls, text = tostring(r.status or "") }),
                }),
                h("div", "sw-cm-" .. rid, { class = "cell-sub mono truncate", text = tostring(r.provider or "") .. " · " .. tostring(r.model or "default") .. " · " .. U.fmtDuration(r.durationMs) }),
                h("div", "sw-cp-" .. rid, { class = "cell-sub truncate", text = tostring(r.currentAction or r.promptPreview or "") }),
            }))
        end

        if #cards == 0 then
            table.insert(cards, h("div", "sw-empty-c", { class = "empty-box", text = "No agent runs match in this project. Click + Run agent to launch one." }))
        end

        leftPane = h("div", "sw-stage", { class = "card-grid" }, cards)
    else
        local rows: { dom.VNode } = {
            h("div", "sw-th", { class = "tbl-head g-runs" }, {
                h("span", "sw-th1", { text = "Task" }),
                h("span", "sw-th2", { text = "Category" }),
                h("span", "sw-th3", { text = "Model" }),
                h("span", "sw-th4", { text = "Status" }),
                h("span", "sw-th5", { text = "Time" }),
                h("span", "sw-th6", { text = "Tokens" }),
            }),
        }
        for _, r in runs do
            local rid = tostring(r.id)
            local isSel = rid == selId
            local tok = if type(r.tokens) == "table" then ((tonumber(r.tokens["in"]) or 0) + (tonumber(r.tokens.cache) or 0) + (tonumber(r.tokens.out) or 0)) else 0
            local stCls = if r.status == "running" then "t-live" elseif r.status == "ok" then "t-ok" else "t-bad"
            if type(st.ctxTargets) == "table" then
                st.ctxTargets["sw-run-" .. rid] = { kind = "swarm-run", run = r }
            end

            table.insert(rows, h("div", "sw-tr-" .. rid, {
                class = if isSel then "tbl-row g-runs is-selected" else "tbl-row g-runs",
                on = { click = function(u)
                    st.selectedRunId = rid
                    actions.selectRun(u, rid)
                end },
            }, {
                h("div", "sw-tc1-" .. rid, { class = "cell-main truncate", text = tostring(r.taskId or r.promptPreview or rid) }),
                h("div", "sw-tc2-" .. rid, { class = "cell-sub mono truncate", text = tostring(r.category or "") }),
                h("div", "sw-tc3-" .. rid, { class = "cell-sub mono truncate", text = tostring(r.model or "") }),
                h("div", "sw-tc4-" .. rid, { class = "mono " .. stCls, text = tostring(r.status or "") }),
                h("div", "sw-tc5-" .. rid, { class = "mono cell-sub", text = U.fmtDuration(r.durationMs) }),
                h("div", "sw-tc6-" .. rid, { class = "mono cell-sub", text = U.fmtCompact(tok) }),
            }))
        end

        if #runs == 0 then
            table.insert(rows, h("div", "sw-empty-t", { class = "empty-box", text = "No runs match for this project." }))
        end

        leftPane = h("div", "sw-stage", { class = "tbl stage-scroll" }, rows)
    end

    local inspTab = st.inspTab or "timeline"
    local inspBodyKids: { dom.VNode } = {}
    local inspTitle = "Inspector"
    local inspSub = "Select an agent"
    if selTern ~= nil then
        local tPid = tostring(selTern.pane)
        local tState = if selTern.state == "working" or selTern.busy == true then "working" elseif selTern.state == "waiting_input" then "waiting for input" else tostring(selTern.state or "idle")
        local tModel = tostring(selTern.model or "")
        local tCwd = tostring(selTern.cwd or "")
        local tTab = tostring(selTern.tabName or "")
        local tMsg = tostring(selTern.lastMessage or "")
        inspTitle = tostring(selTern.label or (tostring(selTern.command or "omp") .. " #" .. tPid))
        inspSub = "Tern pane #" .. tPid .. " · " .. tState
        local tCmd = tostring(selTern.command or "omp")
        local tPaneTitle = tostring(selTern.paneTitle or "")
        local tMetaSub = if tTab ~= "" then ("Tab: " .. tTab) elseif tPaneTitle ~= "" and tPaneTitle ~= inspTitle and string.lower(tPaneTitle) ~= string.lower(tCmd) then tPaneTitle else (tCmd .. " · " .. tState)
        table.insert(inspBodyKids, h("div", "sw-ta-meta", { class = "kv-row" }, {
            h("div", "sw-ta-m1", { class = "kv-info" }, {
                h("div", "sw-ta-m1t", { class = "mono truncate", text = if tModel ~= "" then tModel else tostring(selTern.command or "omp") }),
                h("div", "sw-ta-m1d", { class = "cell-sub mono truncate", text = tMetaSub }),
            }),
            h("div", "sw-ta-acts", { class = "row-inline" }, {
                h("button", "sw-ta-jump", {
                    class = "btn btn-primary btn-sm",
                    text = "Focus in Tern",
                    on = { click = function(u) u.send("focus_pane", "click", tPid) end },
                }),
            }),
        }))
        if tCwd ~= "" then
            table.insert(inspBodyKids, h("div", "sw-ta-cwd", { class = "kv-row" }, {
                h("div", "sw-ta-c1", { class = "kv-info" }, {
                    h("div", "sw-ta-cl", { class = "sec-label", text = "WORKSPACE" }),
                    h("div", "sw-ta-cv", { class = "cell-sub mono truncate", text = tCwd }),
                }),
                h("button", "sw-ta-cp", {
                    class = "btn btn-ghost btn-sm",
                    text = "Copy",
                    on = { click = function(u) u.send("copy_text", "click", tCwd) end },
                }),
            }))
        end

        if tMsg ~= "" then
            table.insert(inspBodyKids, h("div", "sw-ta-ml", { class = "sec-label mt-8", text = "LAST ASSISTANT MESSAGE" }))
            table.insert(inspBodyKids, h("pre", "sw-ta-msg", { class = "pre-box", text = tMsg }))
        else
            table.insert(inspBodyKids, h("div", "sw-ta-hint", { class = "cell-sub is-wrap", text = "Double-click this node in the 3D viewer or click Focus in Tern to jump directly to this pane." }))
        end
    elseif not detail then
        table.insert(inspBodyKids, h("div", "sw-in-none", { class = "empty-box", text = "Select an agent node or run to inspect its live steps, output, and prompt." }))
    else
        inspTitle = tostring(detail.taskId or detail.category or detail.id)
        inspSub = tostring(detail.id) .. " · " .. tostring(detail.status or "") .. " · " .. U.fmtDuration(detail.durationMs)
        local rid = tostring(detail.id)
        local tok = detail.tokens or {}
        table.insert(inspBodyKids, h("div", "sw-in-meta", { class = "kv-row" }, {
            h("div", "sw-in-m1", { class = "kv-info" }, {
                h("div", "sw-in-m1t", { class = "mono truncate", text = tostring(detail.provider or "") .. "/" .. tostring(detail.profile or "default") .. " · " .. tostring(detail.model or "default") }),
                h("div", "sw-in-m1d", { class = "cell-sub mono", text = U.fmtCompact(tok["in"]) .. " in / " .. U.fmtCompact(tok.cache) .. " cache / " .. U.fmtCompact(tok.out) .. " out · " .. U.fmtUsd(detail.costUsd) }),
            }),
            h("div", "sw-in-acts", { class = "row-inline" }, {
                if detail.status == "running"
                    then h("button", "sw-in-stop", {
                        class = "btn btn-danger btn-sm",
                        text = "Stop",
                        on = { click = function(u) actions.callTool(u, "ai_hub_stop_run", { id = rid, project = snap and snap.vault and snap.vault.activeProject or nil }) end },
                    })
                    else h("button", "sw-in-rerun", {
                        class = "btn btn-sm",
                        text = "Re-run",
                        on = {
                            click = function(u)
                                st.setDraft("swarm:cat", tostring(detail.category or "auto"))
                                st.setDraft("swarm:task", tostring(detail.taskId or ""))
                                st.setDraft("swarm:prompt", tostring(detail.prompt or detail.promptPreview or ""))
                                actions.openModal(u, "swarm-new")
                            end,
                        },
                    }),
                if detail.sessionId and tostring(detail.sessionId) ~= ""
                    then h("button", "sw-in-sid", {
                        class = "btn btn-ghost btn-sm",
                        text = "Copy ID",
                        on = { click = function(u) u.send("copy_text", "click", tostring(detail.sessionId)) end },
                    })
                    else h("span", "sw-in-s0", {}),
            }),
        }))

        table.insert(inspBodyKids, h("div", "sw-in-tabs", { class = "seg-group" }, {
            h("button", "sw-it-tl", { class = if inspTab == "timeline" then "seg-btn is-active" else "seg-btn", text = "Timeline", on = { click = function(u)
                st.inspTab = "timeline"
                actions.redraw(u)
            end } }),
            h("button", "sw-it-out", { class = if inspTab == "output" then "seg-btn is-active" else "seg-btn", text = "Output", on = { click = function(u)
                st.inspTab = "output"
                actions.redraw(u)
            end } }),
            h("button", "sw-it-pr", { class = if inspTab == "prompt" then "seg-btn is-active" else "seg-btn", text = "Prompt", on = { click = function(u)
                st.inspTab = "prompt"
                actions.redraw(u)
            end } }),
        }))

        if inspTab == "timeline" then
            local steps = if type(detail.steps) == "table" then detail.steps else {}
            if #steps == 0 then
                table.insert(inspBodyKids, h("div", "sw-no-st", { class = "cell-sub", text = tostring(detail.currentAction or "No step trace recorded.") }))
            else
                for i = #steps, math.max(1, #steps - 24), -1 do
                    local sp = steps[i]
                    local at = tostring(sp.at or "")
                    local shortAt = if #at >= 19 then string.sub(at, 12, 19) else at
                    table.insert(inspBodyKids, h("div", "sw-stp-" .. tostring(i), { class = "step-row" }, {
                        h("div", "sw-stpt-" .. tostring(i), { class = "row-inline" }, {
                            h("span", "sw-stpa-" .. tostring(i), { class = "mono t-dim", text = shortAt }),
                            h("span", "sw-stpk-" .. tostring(i), { class = "tag", text = tostring(sp.tool or sp.kind or "step") }),
                        }),
                        h("div", "sw-stpm-" .. tostring(i), { class = "cell-sub", text = tostring(sp.text or sp.detail or "") }),
                    }))
                end
            end
        elseif inspTab == "output" then
            table.insert(inspBodyKids, h("pre", "sw-out-pre", { class = "pre-box", text = tostring(detail.outputTail or "(no output captured)") }))
        else
            table.insert(inspBodyKids, h("pre", "sw-pr-pre", { class = "pre-box", text = tostring(detail.prompt or detail.promptPreview or "(no prompt)") }))
        end
    end

    local inspector = h("div", "sw-insp", {
        class = "inspector",
    }, {
        h("div", "sw-ih", { class = "insp-head" }, {
            h("div", "sw-ih-t", { class = "cell-main truncate", text = inspTitle }),
            h("div", "sw-ih-s", { class = "cell-sub mono", text = inspSub }),
        }),
        h("div", "sw-ib", { class = "insp-body" }, inspBodyKids),
    })

    local split = h("div", "sw-split", { class = "studio-split" }, { leftPane, inspector })
    local out: { dom.VNode } = { strip, ternBar, toolbar, split }

    if st.modal == "swarm-new" then
        local catKeys = U.sortedKeys(snap and snap.categories or {})
        local curCat = st.draft("swarm:cat", "auto")
        local catChips: { dom.VNode } = {
            h("button", "swn-cat-auto", {
                class = if curCat == "auto" then "chip is-active" else "chip",
                text = "auto",
                on = { click = function(u)
                    st.setDraft("swarm:cat", "auto")
                    actions.redraw(u)
                end },
            }),
        }
        for i = 1, math.min(14, #catKeys) do
            local cid = catKeys[i]
            table.insert(catChips, h("button", "swn-cat-" .. cid, {
                class = if curCat == cid then "chip is-active" else "chip",
                text = cid,
                on = { click = function(u)
                    st.setDraft("swarm:cat", cid)
                    actions.redraw(u)
                end },
            }))
        end

        local eff = st.draft("swarm:effort", "balanced")
        table.insert(out, U.modalEl("m-swn", "Run Agent", "Launch a background worker scoped to this project's Vault.", {
            h("div", "swn-cg", { class = "field" }, {
                h("label", "swn-cl", { class = "field-label", text = "Category" }),
                h("div", "swn-cr", { class = "chip-row" }, catChips),
            }),
            h("div", "swn-eg", { class = "field" }, {
                h("label", "swn-el", { class = "field-label", text = "Effort" }),
                h("div", "swn-er", { class = "chip-row" }, {
                    h("button", "swn-ef-fast", { class = if eff == "fast" then "chip is-active" else "chip", text = "fast", on = { click = function(u)
                        st.setDraft("swarm:effort", "fast")
                        actions.redraw(u)
                    end } }),
                    h("button", "swn-ef-bal", { class = if eff == "balanced" then "chip is-active" else "chip", text = "balanced", on = { click = function(u)
                        st.setDraft("swarm:effort", "balanced")
                        actions.redraw(u)
                    end } }),
                    h("button", "swn-ef-deep", { class = if eff == "deep" then "chip is-active" else "chip", text = "deep", on = { click = function(u)
                        st.setDraft("swarm:effort", "deep")
                        actions.redraw(u)
                    end } }),
                }),
            }),
            U.fieldEl("swn-task", "Task label (optional)", st.draft("swarm:task", ""), st.modalStamp, "e.g. refactor-auth", function(v) st.setDraft("swarm:task", v) end),
            U.fieldEl("swn-prompt", "Prompt", st.draft("swarm:prompt", ""), st.modalStamp, "Describe what this agent should investigate or build…", function(v) st.setDraft("swarm:prompt", v) end, { multiline = true }),
        }, {
            h("button", "swn-cancel", { class = "btn btn-sm", text = "Cancel", on = { click = function(u) actions.closeModal(u) end } }),
            h("button", "swn-go", {
                class = "btn btn-primary btn-sm",
                text = "Launch agent",
                on = {
                    click = function(u)
                        local pr = U.trim(st.draft("swarm:prompt", ""))
                        if pr == "" then return end
                        local args: { [string]: any } = {
                            prompt = pr,
                            category = st.draft("swarm:cat", "auto"),
                            effort = st.draft("swarm:effort", "balanced"),
                            project = snap and snap.vault and snap.vault.activeProject or nil,
                            cwd = snap and snap.vault and snap.vault.project and snap.vault.project.workspacePath or nil,
                        }
                        local tid = U.trim(st.draft("swarm:task", ""))
                        if tid ~= "" then args.taskId = tid end
                        actions.closeModal(u)
                        actions.callTool(u, "ai_hub_launch_run", args)
                    end,
                },
            }),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    return out
end

return M
