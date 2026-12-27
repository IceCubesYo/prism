local dom = require("dom")
local U = require("util")
local setup = require("view_setup")
local h = dom.h

local M = {}

local TITLE_LENGTH = 80
local NOTE_BYTES = 64000

local CODE_ROUTES: { [string]: boolean } = { coding = true, performance = true, review = true, automation = true, reversing = true, ["3d"] = true }

local EFFORTS: { { id: string, label: string } } = {
    { id = "fast", label = "Fast" },
    { id = "balanced", label = "Balanced" },
    { id = "deep", label = "Deep" },
}

local OMP_AGENTS: { [string]: string } = {
    reading = "scout",
    review = "reviewer",
    security = "security-reviewer",
    coding = "task",
    summarization = "sonic",
    debugging = "debugger",
    architecture = "architect",
    frontend = "frontend",
    reversing = "reverser",
    testing = "tester",
    research = "researcher",
    design = "designer",
    performance = "perf",
    devops = "devops",
    data = "data",
    writing = "writer",
    art = "artist",
    ["3d"] = "modeler-3d",
    general = "task",
    automation = "automator",
    brainstorming = "brainstormer",
    translation = "translator",
}

local function ompAgentFor(cid: string): string
    if OMP_AGENTS[cid] then
        return OMP_AGENTS[cid]
    end

    return "prism-" .. cid
end

local ROUTE_GROUPS: { { id: string, label: string } } = {
    { id = "all", label = "All" },
    { id = "engineering", label = "Engineering" },
    { id = "analysis", label = "Analysis" },
    { id = "research", label = "Research" },
    { id = "creative", label = "Creative" },
    { id = "automation", label = "Automation" },
    { id = "custom", label = "Custom" },
}

local function effortLabel(id: any): string
    for _, effort in EFFORTS do
        if effort.id == id then
            return effort.label
        end
    end

    return "Balanced"
end

local function draftKey(id: string, field: string): string
    return "gnote:" .. id .. ":" .. field
end

local function hasDraft(st: any, id: string): boolean
    return st.draft(draftKey(id, "open"), "") == "1"
end

local function noteStates(st: any): { [string]: any }
    st.noteStates = st.noteStates or {}
    return st.noteStates
end

local function dropDraft(st: any, id: string)
    st.clearDraftPrefix("gnote:" .. id .. ":")
    noteStates(st)[id] = nil
end

local function findNote(snap: any, id: string): any
    if type(snap and snap.notes) == "table" then
        for _, note in snap.notes do
            if tostring(note.id) == id then
                return note
            end
        end
    end

    return nil
end

local function isAsSent(st: any, id: string, sent: any): boolean
    return st.draft(draftKey(id, "title"), "") == sent.title and st.draft(draftKey(id, "scope"), "global") == sent.scope and st.draft(draftKey(id, "content"), "") == sent.content
end

local function showSavedNotes(st: any, snap: any)
    for id, state in noteStates(st) do
        local note = if state.savedId then findNote(snap, state.savedId) else nil
        if note and note.updatedAt ~= state.updatedAt then
            if isAsSent(st, id, state.sent) then
                dropDraft(st, id)
            else
                local savedId = state.savedId
                for _, field in { "open", "title", "scope", "content" } do
                    st.setDraft(draftKey(savedId, field), st.draft(draftKey(id, field), ""))
                end

                if savedId ~= id then
                    dropDraft(st, id)
                end

                st.setDraft(draftKey(savedId, "base"), tostring(note.content or ""))
                noteStates(st)[savedId] = nil
            end

            if id == "" and st.noteIsNew then
                st.noteIsNew = false
                st.selectedGlobalNoteId = state.savedId
            end
        end
    end
end

function M.renderProviders(st: any, snap: any, actions: any): { dom.VNode }
    local provs = snap and snap.providers or {}
    local omp = snap and snap.omp or {}
    local version = tostring(omp.version or "")
    local refreshing = snap and snap.ompRefreshing == true
    local out: { dom.VNode } = {}
    local rows: { dom.VNode } = {
        h("div", "pr-th", { class = "tbl-head g-providers" }, {
            h("span", "pr-th1", { text = "Provider and account" }),
            h("span", "pr-th2", { text = "Status" }),
            h("span", "pr-th3", { text = "Default model" }),
            h("span", "pr-th4", { class = "t-right", text = "Models" }),
        }),
    }

    local count = 0
    for _, pid in U.sortedKeys(provs) do
        local p = provs[pid]
        if type(p) == "table" and type(p.profiles) == "table" then
            for _, pr in p.profiles do
                if pr.ready then
                    count += 1
                    local k = pid .. ":" .. tostring(pr.name)
                    local models = if type(pr.models) == "table" then pr.models else {}
                    local defModel = if pr.defaultModel and pr.defaultModel ~= "" then tostring(pr.defaultModel) else "Not set"
                    local statusTxt = tostring(pr.statusText or pr.email or pr.accountHint or "Connected")
                    local quotaTag = ""
                    if type(pr.quotas) == "table" and #pr.quotas > 0 then
                        local q0 = pr.quotas[1]
                        quotaTag = tostring(q0.windowLabel or q0.label or "quota") .. ": " .. tostring(tonumber(q0.usedPct) or 0) .. "%"
                    end

                    table.insert(rows, h("div", "pr-r-" .. k, { class = "tbl-row g-providers" }, {
                        h("div", "pr-c1-" .. k, { class = "min-w-0" }, {
                            h("div", "pr-n-" .. k, { class = "cell-main truncate", text = tostring(pr.label or p.displayName or pid) }),
                            h("div", "pr-s-" .. k, { class = "cell-sub truncate", text = pid }),
                        }),
                        h("div", "pr-c2-" .. k, { class = "row-inline min-w-0" }, {
                            h("span", "pr-st-" .. k, { class = "t-ok truncate", text = statusTxt, attrs = { title = statusTxt } }),
                            if quotaTag ~= "" then h("span", "pr-qt-" .. k, { class = "tag", text = quotaTag }) else h("span", "pr-q0-" .. k, {}),
                        }),
                        h("div", "pr-c3-" .. k, { class = "cell-sub truncate", text = defModel, attrs = { title = defModel } }),
                        h("div", "pr-c4-" .. k, { class = "cell-acts" }, {
                            U.buttonEl({
                                key = "pr-bm-" .. k,
                                label = setup.plural(#models, "model", "models"),
                                onClick = function(u)
                                    st.setDraft("models:target", k)
                                    st.setDraft("models:q", "")
                                    actions.openModal(u, "models")
                                end,
                            }),
                        }),
                    }))
                end
            end
        end
    end

    if count == 0 then
        table.insert(out, setup.connectEl("pr-none", snap, actions))
    else
        table.insert(out, h("div", "pr-omp-ban", { class = "toolbar mb-10" }, {
            h("span", "pr-obd", { class = "cell-sub is-wrap", text = if refreshing then "Reading providers and models from OMP…" else "Accounts you sign in to through OMP" .. (if version ~= "" then " " .. version else "") .. " appear here by themselves." }),
            h("div", "pr-oba", { class = "row-inline" }, {
                U.buttonEl({ key = "pr-omp-ref", label = "Check again", disabled = refreshing, onClick = function(u) actions.callTool(u, "ai_hub_omp_refresh_models", {}) end }),
            }),
        }))
        table.insert(out, h("div", "pr-tbl", { class = "tbl" }, rows))
    end

    if st.modal == "models" then
        local tgt = st.draft("models:target", "")
        local pid, profName = string.match(tgt, "^([^:]+):(.+)$")
        local p = pid and provs[pid]
        local foundPr: any = nil
        if type(p) == "table" and type(p.profiles) == "table" then
            for _, pr in p.profiles do
                if tostring(pr.name) == profName then
                    foundPr = pr
                    break
                end
            end
        end

        local models = if foundPr and type(foundPr.models) == "table" then foundPr.models else {}
        local curDef = tostring(foundPr and foundPr.defaultModel or "")
        local mq = string.lower(U.trim(st.draft("models:q", "")))
        local mRows: { dom.VNode } = {}
        local shownM = 0
        for i, mm in models do
            local mid = tostring(mm.id or mm)
            local mname = tostring(mm.name or mid)
            if mq == "" or string.find(string.lower(mid .. " " .. mname), mq, 1, true) then
                shownM += 1
                if shownM <= 120 then
                    local isDef = mid == curDef
                    local metaParts: { string } = {}
                    if mname ~= mid then table.insert(metaParts, mname) end
                    local ctxStr = U.fmtCtx(mm.contextWindow)
                    if ctxStr ~= "" then table.insert(metaParts, ctxStr .. " ctx") end
                    if mm.reasoning then table.insert(metaParts, "thinking") end
                    if type(mm.input) == "table" and U.contains(mm.input, "image") then table.insert(metaParts, "vision") end
                    if mm.pricingStatus == "free" then table.insert(metaParts, "free") end
                    table.insert(mRows, h("div", "mod-r-" .. tostring(i), { class = "kv-row" }, {
                        h("div", "mod-i-" .. tostring(i), { class = "kv-info" }, {
                            h("div", "mod-n-" .. tostring(i), { class = "cell-main mono", text = mid }),
                            h("div", "mod-d-" .. tostring(i), { class = "cell-sub", text = table.concat(metaParts, " · ") }),
                        }),
                        if isDef
                            then h("span", "mod-cur-" .. tostring(i), { class = "tag", text = "Default" })
                            else h("button", "mod-set-" .. tostring(i), {
                                class = "btn btn-ghost btn-sm",
                                text = "Set default",
                                on = {
                                    click = function(u)
                                        if pid then
                                            actions.callTool(u, "ai_hub_set_omp_default_model", { provider = pid, model = mid })
                                        end
                                    end,
                                },
                            }),
                    }))
                end
            end
        end

        if #mRows == 0 then
            table.insert(mRows, h("div", "mod-0", { class = "empty-box", text = "No model matches this filter." }))
        end

        table.insert(out, U.modalEl("m-mods", "Models of " .. tostring(foundPr and foundPr.label or pid or tgt), "The default model is used where no other model is set.", {
            h("input", "mod-search", {
                class = "input",
                field = st.draft("models:q", ""),
                fieldStamp = st.modalStamp,
                attrs = { placeholder = "Filter models…" },
                debounce = 70,
                on = { input = function(u, ev)
                    st.setDraft("models:q", ev.value or "")
                    actions.redraw(u)
                end },
            }),
            h("div", "mod-list", {}, mRows),
        }, {
            h("span", "mod-f0", { class = "foot-note", text = if shownM > 120 then "Showing the first 120 of " .. tostring(shownM) .. ". Type to narrow the list." else setup.plural(shownM, "model", "models") }),
            h("button", "mod-ok", { class = "btn btn-sm", text = "Close", on = { click = function(u) actions.closeModal(u) end } }),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    return out
end


local function roundDuration(ms: any): string
    local seconds = (tonumber(ms) or 0) / 1000
    if seconds < 1 then
        return "under 1 s"
    elseif seconds < 60 then
        return string.format("%d s", math.floor(seconds + 0.5))
    elseif seconds < 3600 then
        return string.format("%d min", math.floor(seconds / 60 + 0.5))
    end

    return string.format("%.1f h", seconds / 3600)
end

local function healthText(stats: any): string
    local runs = tonumber(stats and stats.runs) or 0
    if runs == 0 then
        return ""
    end

    local parts = { setup.plural(runs, "run", "runs"), string.format("%d%% done", math.floor(100 * (tonumber(stats.ok) or 0) / runs + 0.5)) }
    if tonumber(stats.p50Ms) then
        table.insert(parts, roundDuration(stats.p50Ms))
    end

    return table.concat(parts, ", ")
end

local function healthDetail(stats: any): string
    local runs = tonumber(stats and stats.runs) or 0
    if runs == 0 then
        return "No runs with this model on this route in the last 30 days."
    end

    local text = "Last 30 days: " .. setup.plural(runs, "run", "runs") .. ", " .. tostring(stats.ok) .. " done, " .. tostring(stats.failed) .. " failed"
    if (tonumber(stats.limited) or 0) > 0 then
        text ..= " (" .. tostring(stats.limited) .. " at a usage limit)"
    end

    text ..= "."
    local typical: { string } = {}
    if tonumber(stats.p50Ms) then
        table.insert(typical, roundDuration(stats.p50Ms))
    end

    if (tonumber(stats.avgCostUsd) or 0) > 0 then
        table.insert(typical, U.fmtUsd(stats.avgCostUsd))
    end

    if #typical > 0 then
        text ..= " A typical run takes " .. table.concat(typical, " and costs ") .. "."
    end

    return text
end

local function modelName(selector: string): string
    local provider = string.match(selector, "^([^/]+)/$")
    if provider then
        return provider .. "'s default model"
    end

    return string.match(selector, "^[^/]+/(.+)$") or selector
end

local function savedModel(saved: any, stats: any): { provider: string, model: string }?
    if type(saved) ~= "table" or tostring(saved.provider or "") == "" then
        return nil
    end

    local provider, modelId = string.match(tostring(stats and stats.selector or ""), "^([^/]+)/(.+)$")
    if provider and modelId then
        return { provider = provider, model = modelId }
    end

    return { provider = tostring(saved.provider), model = tostring(saved.model or "") }
end

local function routeModels(snap: any, cid: string): ({ provider: string, model: string }?, { provider: string, model: string }?)
    local category = snap.categories[cid]
    local health = snap.routeHealth and snap.routeHealth[cid] or {}
    return savedModel(category.primary, health.primary), savedModel(category.fallback, health.fallback)
end

local function routeLabel(snap: any, cid: string): string
    local category = snap and snap.categories and snap.categories[cid]
    return tostring(category and category.label or cid)
end

local function limitTarget(saved: any, stats: any): any
    if stats then
        return stats
    end

    local provider = type(saved) == "table" and tostring(saved.provider or "") or ""
    return if provider ~= "" and tostring(saved.model or "") == "" then { selector = provider .. "/" } else nil
end

local function limitOf(health: any, which: any): any
    if type(health.limited) == "table" and which then
        for _, entry in health.limited do
            if entry.selector == which.selector then
                return entry
            end
        end
    end

    return nil
end

local function limitClock(entry: any): string
    return U.clockTime(math.floor((tonumber(entry["until"]) or 0) / 1000))
end

function M.openRoute(u: PaneUI, st: any, snap: any, cid: string?, actions: any)
    st.clearDraftPrefix("rt:")
    if not cid then
        st.setDraft("rt:isNew", "1")
        st.setDraft("rt:group", "custom")
        st.setDraft("rt:effort", "balanced")
        actions.openModal(u, "route-edit")
        return
    end

    local category = snap.categories[cid]
    local primary, fallback = routeModels(snap, cid)
    st.setDraft("rt:isNew", "0")
    st.setDraft("rt:id", cid)
    st.setDraft("rt:label", tostring(category.label or cid))
    st.setDraft("rt:builtin", if category.builtin then "1" else "0")
    st.setDraft("rt:group", tostring(category.group or "custom"))
    st.setDraft("rt:effort", tostring(category.effort or "balanced"))
    st.setDraft("rt:hint", tostring(category.systemHint or ""))
    if primary then
        st.setDraft("rt:pp", primary.provider)
        st.setDraft("rt:pm", primary.model)
    end

    if fallback then
        st.setDraft("rt:fp", fallback.provider)
        st.setDraft("rt:fm", fallback.model)
    end

    local servers: { string } = {}
    for _, mid in U.sortedKeys(snap.mcps) do
        if U.contains(snap.mcps[mid].categories, cid) then
            table.insert(servers, mid)
        end
    end

    st.setDraft("rt:mcps", table.concat(servers, ","))
    actions.openModal(u, "route-edit")
end

local function toggleCsv(csv: string, id: string): string
    local items = U.splitCsv(csv)
    local at = table.find(items, id)
    if at then
        table.remove(items, at)
    else
        table.insert(items, id)
    end

    return table.concat(items, ",")
end

local function slugFrom(name: string): string
    local lowered = string.lower(name)
    local dashed = string.gsub(lowered, "[^a-z0-9_-]+", "-")
    local head = string.gsub(dashed, "^[-_]+", "")
    local slug = string.gsub(string.sub(head, 1, 32), "[-_]+$", "")
    return slug
end

local function limitNotices(st: any, snap: any, actions: any): { dom.VNode }
    local bySelector: { [string]: any } = {}
    for _, cid in U.sortedKeys(snap.routeHealth) do
        local health = snap.routeHealth[cid]
        local category = snap.categories[cid] or {}
        local fallback = limitTarget(category.fallback, health.fallback)
        local primaryLimit = limitOf(health, limitTarget(category.primary, health.primary))
        local fallbackLimit = limitOf(health, fallback)
        for _, entry in health.limited or {} do
            local group = bySelector[entry.selector] or { entry = entry, moved = {}, alone = {} }
            bySelector[entry.selector] = group
            if primaryLimit == entry and fallback and not fallbackLimit then
                table.insert(group.moved, routeLabel(snap, cid))
            elseif primaryLimit == entry then
                table.insert(group.alone, routeLabel(snap, cid))
            end
        end
    end

    local out: { dom.VNode } = {}
    for _, selector in U.sortedKeys(bySelector) do
        local group = bySelector[selector]
        local parts: { string } = { tostring(group.entry.reason or "") }
        if #group.moved > 0 then
            table.insert(parts, "Until then Prism starts with the fallback model on: " .. table.concat(group.moved, ", ") .. ".")
            if not (snap.settings and snap.settings.autoFallback) then
                table.insert(parts, "Background agents do this only when you turn on “Use the fallback model in background agents” in Settings.")
            end
        end

        if #group.alone > 0 then
            table.insert(parts, "These have no other model and keep trying it: " .. table.concat(group.alone, ", ") .. ".")
        end

        if #group.moved == 0 and #group.alone == 0 then
            table.insert(parts, "Routes only use it as their fallback, so they start as usual.")
        end

        table.insert(out, U.noticeEl("rt-lim-" .. selector, "warn", modelName(selector) .. " is limited until " .. limitClock(group.entry), table.concat(parts, " "), {
            { key = "rt-lim-go-" .. selector, label = "Use anyway", onClick = function(u) actions.callTool(u, "ai_hub_clear_limit", { selector = selector }) end },
        }))
    end

    return out
end

local function openSyncButton(key: string, actions: any): U.ButtonSpec
    return { key = key, label = "Show", tone = "ghost", onClick = function(u) actions.openModal(u, "omp-sync") end }
end

local function splitProblems(snap: any): ({ any }, { any })
    local failed: { any } = {}
    local refused: { any } = {}
    for _, problem in snap.ompSync and snap.ompSync.problems or {} do
        table.insert(if problem.target == "a server from OMP" then refused else failed, problem)
    end

    return failed, refused
end

local function refusedNotice(key: string, refused: { any }): dom.VNode
    local messages: { string } = {}
    for _, problem in refused do
        table.insert(messages, tostring(problem.message))
    end

    local title = if #refused == 1 then "Prism could not add a server from OMP" else "Prism could not add " .. tostring(#refused) .. " servers from OMP"
    return U.noticeEl(key, "warn", title, table.concat(messages, " "), nil)
end

local function problemNotices(snap: any, actions: any): { dom.VNode }
    local problems, refused = splitProblems(snap)
    local notices: { dom.VNode } = {}
    if #refused > 0 then
        table.insert(notices, refusedNotice("rt-refused", refused))
    end

    if #problems == 1 then
        table.insert(notices, U.noticeEl("rt-prob", "warn", "Prism could not update " .. tostring(problems[1].target) .. " in OMP", tostring(problems[1].message), nil))
    elseif #problems > 1 then
        table.insert(notices, U.noticeEl("rt-prob", "warn", "Prism could not update " .. tostring(#problems) .. " parts of OMP", "Some routes or servers may not apply yet.", { openSyncButton("rt-prob-go", actions) }))
    end

    return notices
end

local function keptEl(count: number, actions: any): dom.VNode
    return h("div", "rt-kept", { class = "quiet-line" }, {
        h("span", "rt-kept-t", { text = "Prism left " .. tostring(count) .. " of your own OMP settings as you set them. They win over routes." }),
        U.buttonEl(openSyncButton("rt-kept-go", actions)),
    })
end

local function syncModal(st: any, snap: any, actions: any): dom.VNode
    local sync = snap.ompSync or {}
    local body: { dom.VNode } = {}
    local function addList(key: string, title: string, items: { any }, field: string)
        if #items == 0 then
            return
        end

        local rows: { dom.VNode } = { h("div", key .. "-l", { class = "field-label", text = title }) }
        for index, item in items do
            local rowKey = key .. "-" .. tostring(index)
            table.insert(rows, h("div", rowKey, { class = "sync-item" }, {
                h("div", rowKey .. "-t", { class = "cell-main mono", text = tostring(item.target) }),
                h("div", rowKey .. "-d", { class = "cell-sub is-wrap", text = tostring(item[field] or "") }),
            }))
        end

        table.insert(body, h("div", key, { class = "field" }, rows))
    end

    local failed, refused = splitProblems(snap)
    addList("sy-p", "Not updated", failed, "message")
    addList("sy-r", "Not added to Prism", refused, "message")
    addList("sy-k", "Kept as you set them", sync.kept or {}, "detail")
    if #body == 0 then
        table.insert(body, U.emptyEl("sy-0", "Nothing to report", "OMP uses your routes as they are set here.", nil))
    end

    return U.modalEl("m-sync", "Routes and your OMP settings", "Where OMP does not follow Prism, and why.", body, {
        h("span", "sy-f", { class = "foot-note", text = "Files are in OMP's own folder, .omp/agent." }),
        setup.closeButton(st, actions, "sy-ok", "Close"),
    }, function(u) actions.closeModal(u) end, st.closingModal)
end

local function routeModal(st: any, snap: any, actions: any): dom.VNode
    local isNew = st.draft("rt:isNew", "0") == "1"
    local isBuiltin = st.draft("rt:builtin", "0") == "1"
    local routeId = st.draft("rt:id", "")
    local label = U.trim(st.draft("rt:label", ""))
    local effort = st.draft("rt:effort", "balanced")
    local sending = setup.isSending(st)
    local pp, pm = st.draft("rt:pp", ""), st.draft("rt:pm", "")
    local fp, fm = st.draft("rt:fp", ""), st.draft("rt:fm", "")
    local savedId = if isNew then slugFrom(label) else routeId
    local body: { dom.VNode } = {}
    if isNew then
        table.insert(body, U.fieldEl("rte-lbl", "Name", st.draft("rt:label", ""), st.modalStamp, "e.g. Smart contracts", function(value, u)
            st.setDraft("rt:label", value)
            actions.redraw(u)
        end))
    end

    if #U.readyAccounts(snap) == 0 then
        table.insert(body, setup.connectEl("rte-none", snap, actions))
    else
        table.insert(body, h("div", "rte-intro", { class = "field-hint", text = "OMP's own subagents use the primary model, the fallback and the effort from here too." }))
        local health = snap.routeHealth and snap.routeHealth[routeId] or {}
        for _, node in setup.modelPicker(st, snap, actions, { key = "rte-p", prefix = "rt:p", label = "Primary model from" }) do
            table.insert(body, node)
        end

        if health.primary and health.primary.selector == pp .. "/" .. pm then
            table.insert(body, h("div", "rte-ph", { class = "field-hint", text = healthDetail(health.primary) }))
        end

        for _, node in setup.modelPicker(st, snap, actions, { key = "rte-f", prefix = "rt:f", label = "Fallback model from", noneLabel = "No fallback" }) do
            table.insert(body, node)
        end

        if fp == "" then
            table.insert(body, h("div", "rte-fh", { class = "field-hint", text = "Without a fallback the agent stops when its model fails." }))
        elseif health.fallback and health.fallback.selector == fp .. "/" .. fm then
            table.insert(body, h("div", "rte-fh", { class = "field-hint", text = healthDetail(health.fallback) }))
        end
    end

    local effortChips: { dom.VNode } = {}
    for _, entry in EFFORTS do
        table.insert(effortChips, setup.chipEl("rte-ef-" .. entry.id, entry.label, effort == entry.id, function(u)
            st.setDraft("rt:effort", entry.id)
            actions.redraw(u)
        end))
    end

    table.insert(body, h("div", "rte-efg", { class = "field" }, {
        h("div", "rte-efl", { class = "field-label", text = "Effort" }),
        h("div", "rte-efr", { class = "chip-row" }, effortChips),
    }))

    local chosenServers = U.splitCsv(st.draft("rt:mcps", ""))
    local serverChips: { dom.VNode } = {}
    for _, mid in U.sortedKeys(snap.mcps) do
        local server = snap.mcps[mid]
        if not U.contains(server.categories, "*") then
            table.insert(serverChips, setup.chipEl("rte-mcp-" .. mid, tostring(server.name or mid), U.contains(chosenServers, mid), function(u)
                st.setDraft("rt:mcps", toggleCsv(st.draft("rt:mcps", ""), mid))
                actions.redraw(u)
            end))
        end
    end

    if #serverChips > 0 then
        table.insert(body, h("div", "rte-mg", { class = "field" }, {
            h("div", "rte-ml", { class = "field-label", text = "MCP servers" }),
            h("div", "rte-mr", { class = "chip-row" }, serverChips),
            h("div", "rte-mh", { class = "field-hint", text = "Servers for all routes are always included." }),
        }))
    end

    table.insert(body, U.fieldEl("rte-hint", "Instructions (optional)", st.draft("rt:hint", ""), st.modalStamp, "Short guidance added to every task on this route", function(value) st.setDraft("rt:hint", value) end, { multiline = true, hint = "Up to 600 characters." }))

    local missing = ""
    if isNew and label == "" then
        missing = "Enter a name."
    elseif savedId == "" then
        missing = "The name needs a letter from a to z or a digit."
    elseif isNew and snap.categories[savedId] then
        missing = "There is already a route called " .. routeLabel(snap, savedId) .. "."
    elseif pp == "" or pm == "" then
        missing = "Choose a primary model."
    elseif fp ~= "" and fm == "" then
        missing = "Choose a fallback model."
    end

    local acts: { dom.VNode } = {}
    if not isNew and not isBuiltin then
        table.insert(acts, U.buttonEl({
            key = "rte-del",
            label = "Delete route",
            tone = "danger",
            onClick = function(u)
                u.confirm("rte-del-cf", { title = "Delete the route “" .. label .. "”?", message = "Its models and instructions are lost. Tasks for it go to other routes.", confirm = "Delete route", cancel = "Cancel", destructive = true })
            end,
        }))
        table.insert(acts, h("span", "rte-del-cf", {
            on = {
                confirm = function(u, ev)
                    if ev.value == "confirm" then
                        setup.sendTool(u, st, actions, "ai_hub_delete_category", { id = routeId })
                    end
                end,
            },
        }))
    end

    table.insert(acts, setup.closeButton(st, actions, "rte-cc", "Cancel"))
    table.insert(acts, U.buttonEl({
        key = "rte-go",
        label = if sending then "Saving…" elseif isNew then "Create route" else "Save route",
        tone = "primary",
        disabled = sending or missing ~= "",
        onClick = function(u)
            setup.sendTool(u, st, actions, "ai_hub_upsert_category", {
                id = savedId,
                label = if label ~= "" then label else savedId,
                group = st.draft("rt:group", "custom"),
                effort = effort,
                primaryProvider = pp,
                primaryProfile = st.draft("rt:pprof", "omp"),
                primaryModel = pm,
                fallbackProvider = if fp ~= "" then fp else U.JSON_NULL,
                fallbackProfile = if fp ~= "" then st.draft("rt:fprof", "omp") else "",
                fallbackModel = fm,
                systemHint = U.trim(st.draft("rt:hint", "")),
                mcps = U.asArray(U.splitCsv(st.draft("rt:mcps", ""))),
            })
        end,
    }))
    local foot: { dom.VNode } = {
        h("span", "rte-sum", { class = "foot-note", text = missing }),
        h("div", "rte-fr", { class = "row-inline" }, acts),
    }
    setup.addSaveError(st, foot, "rte-err", "Route not saved")
    return U.modalEl("m-rte", if isNew then "New route" else label, if isNew then "Prism sends matching tasks to the models you choose here." else "Models, effort and servers for this route.", body, foot, function(u) actions.closeModal(u) end, st.closingModal)
end

local function testerEl(st: any, snap: any, model: any, actions: any): dom.VNode
    local function resolve(u: PaneUI)
        local prompt = U.trim(st.draft("route-test", ""))
        if prompt ~= "" then
            actions.sendText(u, { kind = "classify_task" }, prompt)
        end
    end

    local kids: { dom.VNode } = {
        h("div", "rt-trow", { class = "row-inline" }, {
            h("input", "rt-tin", {
                class = "input",
                field = st.draft("route-test", ""),
                fieldStamp = st.searchStamp,
                attrs = { placeholder = "Describe a task to see which route and model it gets", ["aria-label"] = "Task to test" },
                on = {
                    input = function(_u, ev) st.setDraft("route-test", ev.value or "") end,
                    submit = resolve,
                },
            }),
            U.buttonEl({ key = "rt-tgo", label = "Test", onClick = resolve }),
        }),
    }
    local result = model.routeTest
    if type(result) == "table" and result.category then
        local resolved = result.resolved or {}
        local servers: { string } = {}
        for _, server in result.attachedMcps or resolved.attachedMcps or {} do
            table.insert(servers, tostring(server.id or server))
        end

        local modelText = if resolved.provider then tostring(resolved.model or "its default model") .. " from " .. tostring(resolved.provider) else "OMP's default model"
        local serverText = if #servers > 0 then ", with " .. table.concat(servers, ", ") else ""
        table.insert(kids, h("div", "rt-tline", { class = "tester-result", attrs = { role = "status" } }, {
            h("span", "rt-tcat", { class = "cell-main", text = routeLabel(snap, tostring(result.category)) }),
            h("span", "rt-tmod", { class = "cell-sub is-wrap", text = modelText .. serverText }),
        }))
    end

    return h("div", "rt-tester", { class = "tester-box" }, kids)
end

local function modelCell(key: string, class: string, name: string, target: { provider: string, model: string }?, stats: any, limit: any, none: string, noneDetail: string): dom.VNode
    local caption = h("div", key .. "-k", { class = "cell-key", text = name })
    if not target then
        return h("div", key, { class = class }, {
            caption,
            h("div", key .. "-m", { class = "cell-main is-none truncate", text = none }),
            h("div", key .. "-s", { class = "cell-sub truncate", text = noneDetail, attrs = { title = noneDetail } }),
        })
    end

    local modelText = if target.model ~= "" then target.model else "Provider default"
    local top: { dom.VNode } = { h("span", key .. "-m", { class = "cell-main truncate", text = modelText, attrs = { title = target.provider .. "/" .. target.model } }) }
    if limit then
        table.insert(top, h("span", key .. "-l", { class = "tag is-warn", text = "Limited", attrs = { title = "Limited until " .. limitClock(limit) .. ". " .. tostring(limit.reason or "") } }))
    end

    local health = healthText(stats)
    return h("div", key, { class = class }, {
        caption,
        h("div", key .. "-t", { class = "row-inline min-w-0" }, top),
        h("div", key .. "-s", { class = "cell-sub truncate", text = if health ~= "" then health else target.provider, attrs = { title = target.provider .. ". " .. healthDetail(stats) } }),
    })
end

function M.renderRouting(st: any, snap: any, model: any, actions: any): { dom.VNode }
    local cats = snap.categories or {}
    local query = string.lower(U.trim(st.routeSearch or ""))
    local groupFilter = st.routeGroup or "all"
    local testerOpen = st.routeTesterOpen == true
    local groupChips: { dom.VNode } = {}
    for _, group in ROUTE_GROUPS do
        table.insert(groupChips, setup.chipEl("rt-g-" .. group.id, group.label, groupFilter == group.id, function(u)
            st.routeGroup = group.id
            actions.redraw(u)
        end))
    end

    local out: { dom.VNode } = {}
    local notices = problemNotices(snap, actions)
    for _, node in limitNotices(st, snap, actions) do
        table.insert(notices, node)
    end

    local filled, total = setup.routeCounts(snap)
    if filled < total then
        local connected = #U.readyAccounts(snap) > 0
        local button: U.ButtonSpec = { key = "rt-fill", label = "Use one model for them", onClick = function(u) setup.openFillRoutes(u, st, snap, actions) end }
        local buttons = if connected then { button } else setup.connectHelp("rt-conn", snap, actions).buttons
        table.insert(notices, U.noticeEl("rt-empty-n", "plain", tostring(total - filled) .. " of " .. tostring(total) .. " routes have no model", "Agents on these routes use OMP's default model.", buttons))
    end

    local keptCount = if snap.ompSync and snap.ompSync.kept then #snap.ompSync.kept else 0
    if keptCount > 0 then
        table.insert(notices, keptEl(keptCount, actions))
    end

    if #notices > 0 then
        table.insert(out, h("div", "rt-notices", { class = "notice-stack" }, notices))
    end

    table.insert(out, h("div", "rt-tb", { class = "toolbar mb-10" }, {
        h("div", "rt-tb-l", { class = "row-inline wrap min-w-0" }, {
            h("input", "rt-search", {
                class = "input max-w-300",
                field = st.routeSearch or "",
                fieldStamp = st.searchStamp,
                attrs = { placeholder = "Filter routes…", ["aria-label"] = "Filter routes" },
                debounce = 70,
                on = {
                    input = function(u, ev)
                        st.routeSearch = ev.value or ""
                        actions.redraw(u)
                    end,
                },
            }),
            h("div", "rt-grps", { class = "chip-row" }, groupChips),
        }),
        h("button", "rt-tst-btn", {
            class = if testerOpen then "btn btn-sm is-active" else "btn btn-sm",
            text = "Test a task",
            attrs = { ["aria-expanded"] = if testerOpen then "true" else "false" },
            on = {
                click = function(u)
                    st.routeTesterOpen = not testerOpen
                    actions.redraw(u)
                end,
            },
        }),
    }))
    if testerOpen then
        table.insert(out, testerEl(st, snap, model, actions))
    end

    local rows: { dom.VNode } = {
        h("div", "rt-th", { class = "tbl-head g-routes-full" }, {
            h("span", "rt-th1", { text = "Route" }),
            h("span", "rt-th2", { text = "Primary model" }),
            h("span", "rt-th3", { text = "Fallback" }),
            h("span", "rt-th4", { class = "col-tools", text = "MCP servers" }),
            h("span", "rt-th5", { class = "col-effort", text = "Effort" }),
            h("span", "rt-th6", {}),
        }),
    }
    local shown = 0
    for _, cid in U.sortedKeys(cats) do
        local category = cats[cid]
        local health = snap.routeHealth and snap.routeHealth[cid] or {}
        local primary, fallback = routeModels(snap, cid)
        local group = tostring(category.group or "custom")
        local hay = string.lower(cid .. " " .. tostring(category.label or "") .. " " .. (if primary then primary.provider .. " " .. primary.model else "") .. " " .. (if fallback then fallback.provider .. " " .. fallback.model else ""))
        local matches = (groupFilter == "all" or group == groupFilter) and (query == "" or string.find(hay, query, 1, true) ~= nil)
        if matches then
            shown += 1
            st.ctxTargets["rt-r-" .. cid] = { kind = "route", id = cid, cat = category }
            local servers: { string } = {}
            if cid == "reversing" then
                table.insert(servers, "Disassembler")
            end

            for _, server in category.resolved and category.resolved.attachedMcps or {} do
                table.insert(servers, tostring(server.name or server.id))
            end

            local serverText = if #servers > 0 then table.concat(servers, ", ") else "None"
            table.insert(rows, h("div", "rt-r-" .. cid, { class = "tbl-row g-routes-full" }, {
                h("div", "rt-c1-" .. cid, { class = "min-w-0 col-route" }, {
                    h("div", "rt-n-" .. cid, { class = "cell-main truncate", text = routeLabel(snap, cid), attrs = { title = tostring(category.description or "") } }),
                    h("div", "rt-s-" .. cid, { class = "cell-sub truncate", text = "Agent " .. ompAgentFor(cid) }),
                }),
                modelCell("rt-c2-" .. cid, "min-w-0 col-primary", "Primary", primary, health.primary, limitOf(health, limitTarget(primary, health.primary)), "No model", "OMP's default"),
                modelCell("rt-c3-" .. cid, "min-w-0 col-fallback", "Fallback", fallback, health.fallback, limitOf(health, limitTarget(fallback, health.fallback)), "None", if primary then "Stops if the model fails" else ""),
                h("div", "rt-c4-" .. cid, { class = "cell-sub truncate col-tools", text = serverText, attrs = { title = serverText } }),
                h("div", "rt-c5-" .. cid, { class = "cell-sub col-effort", text = effortLabel(category.effort) }),
                h("div", "rt-c6-" .. cid, { class = "cell-acts" }, {
                    U.buttonEl({ key = "rt-ed-" .. cid, label = "Edit", title = "Edit " .. routeLabel(snap, cid), onClick = function(u) M.openRoute(u, st, snap, cid, actions) end }),
                }),
            }))
            if health.suggestion then
                st.ctxTargets["rt-sug-" .. cid] = st.ctxTargets["rt-r-" .. cid]
                table.insert(rows, h("div", "rt-sug-" .. cid, { class = "row-note" }, {
                    U.noticeEl("rt-sugn-" .. cid, "info", "Consider swapping the two models of " .. routeLabel(snap, cid), tostring(health.suggestion.reason) .. " Prism never swaps them by itself.", {
                        { key = "rt-swap-" .. cid, label = "Swap", onClick = function(u) actions.callTool(u, "ai_hub_swap_route", { id = cid }) end },
                        { key = "rt-keep-" .. cid, label = "Keep", tone = "ghost", title = "Hide this for 14 days", onClick = function(u) actions.callTool(u, "ai_hub_keep_route", { id = cid }) end },
                    }),
                }))
            end
        end
    end

    if shown == 0 then
        table.insert(rows, U.emptyEl("rt-none", "No route matches", "Change the filter or the group.", {
            {
                key = "rt-none-go",
                label = "Show all routes",
                onClick = function(u)
                    st.routeSearch = ""
                    st.routeGroup = "all"
                    st.searchStamp += 1
                    actions.redraw(u)
                end,
            },
        }))
    end

    table.insert(out, h("div", "rt-tbl", { class = "tbl" }, rows))
    if st.modal == "route-edit" then
        table.insert(out, routeModal(st, snap, actions))
    elseif st.modal == "fill-routes" then
        table.insert(out, setup.fillRoutesModal(st, snap, actions))
    elseif st.modal == "omp-sync" then
        table.insert(out, syncModal(st, snap, actions))
    end

    return out
end

local function joinCommand(command: string, args: any): string
    local parts: { string } = {}
    local function add(word: string)
        local quoted = word == "" or string.find(word, "[%s\"]") ~= nil
        table.insert(parts, if quoted then '"' .. string.gsub(word, '"', '\\"') .. '"' else word)
    end

    if command ~= "" then
        add(command)
    end

    if type(args) == "table" then
        for _, word in args do
            add(tostring(word))
        end
    end

    return table.concat(parts, " ")
end

local function splitCommand(text: string): { string }
    local words: { string } = {}
    local word = ""
    local started = false
    local quoted = false
    local index = 1
    while index <= #text do
        local char = string.sub(text, index, index)
        if quoted and char == "\\" and string.sub(text, index + 1, index + 1) == '"' then
            word ..= '"'
            index += 1
        elseif char == '"' then
            quoted = not quoted
            started = true
        elseif not quoted and string.find(char, "%s") then
            if started then
                table.insert(words, word)
            end

            word = ""
            started = false
        else
            word ..= char
            started = true
        end

        index += 1
    end

    if started then
        table.insert(words, word)
    end

    return words
end

local function openServer(u: PaneUI, st: any, mid: string, server: any, actions: any)
    local command = joinCommand(tostring(server.command or ""), server.args)
    st.clearDraftPrefix("mcp:")
    st.setDraft("mcp:isNew", "0")
    st.setDraft("mcp:id", mid)
    st.setDraft("mcp:name", tostring(server.name or mid))
    st.setDraft("mcp:tr", tostring(server.transport or "http"))
    st.setDraft("mcp:url", tostring(server.url or ""))
    st.setDraft("mcp:cmd", command)
    st.setDraft("mcp:savedCmd", command)
    st.setDraft("mcp:cats", U.join(server.categories, ","))
    st.setDraft("mcp:kw", U.join(server.triggerKeywords, ", "))
    st.setDraft("mcp:hint", tostring(server.usageHint or ""))
    actions.openModal(u, "mcp-new")
end

local function missingKeys(server: any): { string }
    local status = server.secretEnvStatus or {}
    local missing: { string } = {}
    for _, name in server.secretEnvKeys or {} do
        if not (status[name] and status[name].hasValue) then
            table.insert(missing, tostring(name))
        end
    end

    return missing
end

local function openKeys(u: PaneUI, st: any, mid: string, actions: any)
    st.clearDraftPrefix("mcp:")
    st.setDraft("mcp:id", mid)
    actions.openModal(u, "mcp-keys")
end

local function typedKeys(st: any): any
    if not st.typedKeys or st.typedKeys.stamp ~= st.modalStamp then
        st.typedKeys = { stamp = st.modalStamp, cleared = {}, values = {}, removable = {} }
    end

    return st.typedKeys
end

local function pendingKeys(st: any): { string }
    local pending: { string } = {}
    for _, name in U.sortedKeys(typedKeys(st).values) do
        if U.trim(typedKeys(st).values[name]) ~= "" then
            table.insert(pending, name)
        end
    end

    return pending
end

local function keySend(u: PaneUI, st: any, actions: any, mid: string, name: string): (U.OnAnswer) -> ()
    local typed = typedKeys(st)
    local value = U.trim(typed.values[name])
    return function(onAnswer)
        actions.callToolWithText(u, "ai_hub_set_mcp_secret", { id = mid, key = name }, "value", value, function(ui, answer)
            if answer.ok and U.trim(typed.values[name]) == value then
                typed.values[name] = nil
                typed.cleared[name] = (typed.cleared[name] or 0) + 1
            end

            onAnswer(ui, answer)
        end)
    end
end

local function keyRow(st: any, actions: any, mid: string, name: string, saved: boolean): dom.VNode
    local key = "mk-" .. name
    local typed = typedKeys(st)
    local sending = setup.isSending(st)
    local empty = U.trim(typed.values[name]) == ""
    local function send(u: PaneUI)
        if U.trim(typed.values[name]) ~= "" and not setup.isSending(st) then
            setup.sendAll(u, st, actions, { keySend(u, st, actions, mid, name) }, { stay = true })
        end
    end

    local acts: { dom.VNode } = { U.buttonEl({ key = key .. "-save", label = "Save", title = "Save " .. name, disabled = sending or empty, onClick = send }) }
    typed.removable[name] = typed.removable[name] or saved
    if typed.removable[name] then
        table.insert(acts, U.buttonEl({
            key = key .. "-rm",
            label = "Remove",
            tone = "ghost",
            disabled = sending or not saved,
            onClick = function(u)
                st.keyToRemove = name
                u.confirm("mk-rm-cf", { title = "Remove the saved key?", message = name .. " is deleted. The server may stop working until you save a new value.", confirm = "Remove", cancel = "Cancel", destructive = true })
            end,
        }))
    end

    return h("div", key, { class = "key-row" }, {
        h("div", key .. "-t", { class = "row-inline" }, {
            h("span", key .. "-n", { class = "cell-sub mono is-wrap", text = name }),
            h("span", key .. "-s", { class = if saved then "tag" else "tag is-warn", text = if saved then "Saved" else "Missing" }),
        }),
        h("div", key .. "-l", { class = "row-inline" }, {
            h("input", key .. "-i", {
                class = "input mono",
                field = "",
                fieldStamp = typed.cleared[name] or 0,
                attrs = { type = "password", placeholder = if saved then "Paste a new value to replace it" else "Paste the key", ["aria-label"] = name, autocomplete = "off" },
                debounce = 15,
                on = {
                    input = function(u, ev)
                        typed.values[name] = ev.value or ""
                        actions.redraw(u)
                    end,
                    submit = send,
                },
            }),
            h("div", key .. "-a", { class = "row-inline" }, acts),
        }),
    })
end

local function keyNodes(st: any, actions: any, mid: string, server: any): { dom.VNode }
    local status = server.secretEnvStatus or {}
    local names: { string } = {}
    for _, name in server.secretEnvKeys or {} do
        table.insert(names, tostring(name))
    end

    for _, name in U.splitCsv(st.draft("mcp:extraKeys", "")) do
        if not table.find(names, name) then
            table.insert(names, name)
        end
    end

    local out: { dom.VNode } = {}
    for _, name in names do
        table.insert(out, keyRow(st, actions, mid, name, status[name] ~= nil and status[name].hasValue == true))
    end

    local newName = U.trim(st.draft("mcp:newKey", ""))
    local usable = string.find(newName, "^[A-Za-z_][A-Za-z0-9_]*$") ~= nil and table.find(names, newName) == nil
    local function add(u: PaneUI)
        if not usable then
            return
        end

        st.setDraft("mcp:extraKeys", st.draft("mcp:extraKeys", "") .. "," .. newName)
        st.setDraft("mcp:newKey", "")
        actions.redraw(u)
    end

    table.insert(out, h("div", "mk-new", { class = "row-inline" }, {
        h("input", "mk-new-i", {
            class = "input mono",
            field = st.draft("mcp:newKey", ""),
            fieldStamp = #names,
            attrs = { placeholder = "Another variable, e.g. API_KEY", ["aria-label"] = "Name of another variable" },
            debounce = 15,
            on = {
                input = function(u, ev)
                    st.setDraft("mcp:newKey", ev.value or "")
                    actions.redraw(u)
                end,
                submit = add,
            },
        }),
        U.buttonEl({ key = "mk-new-go", label = "Add variable", disabled = not usable, onClick = add }),
    }))
    table.insert(out, h("div", "mk-hint", { class = "field-hint", text = "The server gets these as environment variables. A saved value is never shown again." }))
    table.insert(out, h("span", "mk-rm-cf", {
        on = {
            confirm = function(u, ev)
                if ev.value == "confirm" and st.keyToRemove then
                    setup.sendToolText(u, st, actions, "ai_hub_set_mcp_secret", { id = mid, key = st.keyToRemove }, "value", "", { stay = true })
                end

                st.keyToRemove = nil
            end,
        },
    }))
    return out
end

local function closeServerDialog(u: PaneUI, st: any, actions: any)
    st.typedKeys = nil
    actions.closeModal(u)
end

local function keysModal(st: any, snap: any, actions: any): dom.VNode
    local mid = st.draft("mcp:id", "")
    local server = snap.mcps[mid]
    local missing = if server then missingKeys(server) else {}
    local body: { dom.VNode } = { U.loadingEl("mk-load", "Adding the server…") }
    if server then
        body = keyNodes(st, actions, mid, server)
    end

    local pending = pendingKeys(st)
    local sending = setup.isSending(st)
    local note = ""
    if server then
        note = if #missing > 0 then "The server needs " .. setup.plural(#missing, "key", "keys") .. " to work." else "All keys are saved."
    end

    local foot: { dom.VNode } = {
        h("span", "mk-f", { class = "foot-note", text = note }),
        U.buttonEl({
            key = "mk-ok",
            label = if sending then "Saving…" elseif #pending > 0 then "Save and close" elseif #missing > 0 then "Later" else "Done",
            tone = if server and (#pending > 0 or #missing == 0) then "primary" else nil,
            disabled = sending,
            onClick = function(u)
                if #pending == 0 then
                    closeServerDialog(u, st, actions)
                    return
                end

                local sends: { (U.OnAnswer) -> () } = {}
                for _, name in pending do
                    table.insert(sends, keySend(u, st, actions, mid, name))
                end

                setup.sendAll(u, st, actions, sends)
            end,
        }),
    }
    setup.addSaveError(st, foot, "mk-err", "Key not saved")
    local title = if server then "Keys for " .. tostring(server.name or mid) else "Keys"
    return U.modalEl("m-mcpk", title, "Prism passes them to the server when an agent uses it.", body, foot, function(u) closeServerDialog(u, st, actions) end, st.closingModal)
end

local function catalogModal(st: any, snap: any, actions: any): dom.VNode
    local sending = setup.isSending(st)
    local tiles: { dom.VNode } = {}
    for _, g in snap.mcpGallery or {} do
        local gid = tostring(g.id)
        local installed = snap.mcps[gid] ~= nil
        local tileClass = if installed or sending then "tile is-disabled" else "tile"
        table.insert(tiles, h("button", "mg-" .. gid, {
            class = tileClass,
            attrs = { title = tostring(g.name or gid), ["aria-disabled"] = if installed or sending then "true" else "false" },
            on = {
                click = function(u)
                    if installed or sending then
                        return
                    end

                    local payload: { [string]: any } = {
                        id = gid,
                        name = g.name,
                        description = g.description,
                        group = g.group,
                        transport = g.transport,
                        categories = U.asArray(g.categories or { "*" }),
                        triggerKeywords = U.asArray(g.triggerKeywords),
                        usageHint = tostring(g.usageHint or ""),
                        secretEnvKeys = U.asArray(g.secretEnvKeys),
                        syncTargets = { omp = true },
                    }
                    if g.transport == "http" then
                        payload.url = g.url
                    else
                        payload.command = g.command
                        payload.args = U.asArray(g.args)
                    end

                    local needsKey = type(g.secretEnvKeys) == "table" and #g.secretEnvKeys > 0
                    setup.sendTool(u, st, actions, "ai_hub_upsert_mcp", payload, {
                        nextStep = if needsKey then function(ui) openKeys(ui, st, gid, actions) end else nil,
                    })
                end,
            },
        }, {
            h("div", "mgt-" .. gid, { class = "tile-top" }, {
                h("span", "mgn-" .. gid, { class = "cell-main truncate", text = tostring(g.name or gid) }),
                h("span", "mgs-" .. gid, { class = "tag", text = if installed then "Added" else tostring(g.group or "mcp") }),
            }),
            h("div", "mgd-" .. gid, { class = "cell-sub is-wrap", text = tostring(g.description or "") }),
        }))
    end

    local foot: { dom.VNode } = {
        h("span", "mg-f0", { class = "foot-note", text = if sending then "Adding the server…" else "Prism adds the server to OMP as well." }),
        setup.closeButton(st, actions, "mg-ok", "Close"),
    }
    setup.addSaveError(st, foot, "mg-err", "Server not added")
    return U.modalEl("m-mcpg", "MCP catalog", "Choose a server to add it.", { h("div", "mg-grid", { class = "tile-grid" }, tiles) }, foot, function(u) actions.closeModal(u) end, st.closingModal)
end

local function serverModal(st: any, snap: any, actions: any): dom.VNode
    local isNew = st.draft("mcp:isNew", "1") ~= "0"
    local transport = st.draft("mcp:tr", "http")
    local name = U.trim(st.draft("mcp:name", ""))
    local savedId = if isNew then slugFrom(name) else st.draft("mcp:id", "")
    local address = U.trim(st.draft(if transport == "http" then "mcp:url" else "mcp:cmd", ""))
    local sending = setup.isSending(st)
    local routes = U.splitCsv(st.draft("mcp:cats", "*"))
    local everywhere = #routes == 0 or U.contains(routes, "*")
    local function field(key: string, label: string, draft: string, placeholder: string, options: any): dom.VNode
        return U.fieldEl(key, label, st.draft(draft, ""), st.modalStamp, placeholder, function(value, u)
            st.setDraft(draft, value)
            actions.redraw(u)
        end, options)
    end

    local routeChips: { dom.VNode } = {
        setup.chipEl("mn-r-all", "All routes", everywhere, function(u)
            st.setDraft("mcp:cats", "*")
            actions.redraw(u)
        end),
    }
    for _, cid in U.sortedKeys(snap.categories) do
        table.insert(routeChips, setup.chipEl("mn-r-" .. cid, routeLabel(snap, cid), not everywhere and U.contains(routes, cid), function(u)
            st.setDraft("mcp:cats", if everywhere then cid else toggleCsv(st.draft("mcp:cats", ""), cid))
            actions.redraw(u)
        end))
    end

    local function transportChip(id: string, label: string): dom.VNode
        return setup.chipEl("mn-tr-" .. id, label, transport == id, function(u)
            st.setDraft("mcp:tr", id)
            actions.redraw(u)
        end)
    end

    local missing = ""
    if name == "" and isNew then
        missing = "Enter a name."
    elseif savedId == "" then
        missing = "The name needs a letter from a to z or a digit."
    elseif isNew and snap.mcps[savedId] then
        missing = "There is already a server called " .. tostring(snap.mcps[savedId].name or savedId) .. "."
    elseif address == "" then
        missing = if transport == "http" then "Enter the server's address." else "Enter the command that starts the server."
    end

    local body: { dom.VNode } = {
        field("mn-name", "Name", "mcp:name", "e.g. Blender", nil),
        h("div", "mn-trg", { class = "field" }, {
            h("div", "mn-trl", { class = "field-label", text = "Connection" }),
            h("div", "mn-trr", { class = "chip-row" }, { transportChip("http", "Web address"), transportChip("stdio", "Command") }),
        }),
        if transport == "http"
            then field("mn-url", "Address", "mcp:url", "http://127.0.0.1:8888/mcp", { mono = true })
            else field("mn-cmd", "Command", "mcp:cmd", "npx -y @upstash/context7-mcp", { mono = true, hint = "Put quotes around a part that contains spaces." }),
        h("div", "mn-rg", { class = "field" }, {
            h("div", "mn-rl", { class = "field-label", text = "Routes" }),
            h("div", "mn-rr", { class = "chip-row" }, routeChips),
        }),
        field("mn-kw", "Keywords (optional)", "mcp:kw", "blender, mesh, shader", { hint = "A task that contains one of these words gets the server on any route." }),
        field("mn-hint", "When to use it (optional)", "mcp:hint", "One line for the agent", nil),
    }
    local savedServer = if isNew then nil else snap.mcps[savedId]
    if savedServer and (transport == "stdio" or #(savedServer.secretEnvKeys or {}) > 0) then
        local keys: { dom.VNode } = { h("div", "mn-kl", { class = "field-label", text = "Keys" }) }
        for _, node in keyNodes(st, actions, savedId, savedServer) do
            table.insert(keys, node)
        end

        table.insert(body, 4, h("div", "mn-kg", { class = "field" }, keys))
    elseif isNew and transport == "stdio" then
        table.insert(body, 4, h("div", "mn-kh", { class = "field-hint", text = "If the server needs a key, add it with Edit after saving." }))
    end

    local foot: { dom.VNode } = {
        h("span", "mn-sum", { class = "foot-note", text = missing }),
        h("div", "mn-acts", { class = "row-inline" }, {
            U.buttonEl({ key = "mn-cc", label = "Cancel", onClick = function(u) closeServerDialog(u, st, actions) end }),
            U.buttonEl({
                key = "mn-go",
                label = if sending then "Saving…" elseif isNew then "Add server" else "Save server",
                tone = "primary",
                disabled = sending or missing ~= "",
                onClick = function(u)
                    local args: { [string]: any } = {
                        id = savedId,
                        name = if name ~= "" then name else savedId,
                        transport = transport,
                        categories = if everywhere then U.asArray({ "*" }) else U.asArray(routes),
                        triggerKeywords = U.asArray(U.splitCsv(st.draft("mcp:kw", ""))),
                        usageHint = U.trim(st.draft("mcp:hint", "")),
                        syncTargets = { omp = true },
                    }
                    if transport == "http" then
                        args.url = address
                    elseif address ~= st.draft("mcp:savedCmd", "") then
                        local words = splitCommand(address)
                        args.command = table.remove(words, 1) or ""
                        args.args = U.asArray(words)
                    end

                    local sends: { (U.OnAnswer) -> () } = { function(onAnswer) actions.callTool(u, "ai_hub_upsert_mcp", args, onAnswer) end }
                    for _, keyName in pendingKeys(st) do
                        table.insert(sends, keySend(u, st, actions, savedId, keyName))
                    end

                    setup.sendAll(u, st, actions, sends)
                end,
            }),
        }),
    }
    setup.addSaveError(st, foot, "mn-err", "Not saved")
    return U.modalEl("m-mcpn", if isNew then "New MCP server" else name, if isNew then "Prism adds it to OMP as well." else "Prism changes it in OMP as well.", body, foot, function(u) closeServerDialog(u, st, actions) end, st.closingModal)
end

local SERVER_STATUS: { [string]: { text: string, class: string } } = {
    online = { text = "Ready", class = "t-ok" },
    ready = { text = "Ready", class = "t-ok" },
    offline = { text = "Not reachable", class = "t-bad" },
    missing = { text = "Command not found", class = "t-bad" },
    unknown = { text = "Did not answer as expected", class = "t-warn" },
    disabled = { text = "Off", class = "t-dim" },
}

local OMP_STATUS: { [string]: string } = {
    replaced = "Replaced by OMP",
    missing = "Not in OMP",
}

function M.renderMcps(st: any, snap: any, _model: any, actions: any): { dom.VNode }
    local mcps = snap.mcps or {}
    local out: { dom.VNode } = {}
    local failed, refused = splitProblems(snap)
    if #refused > 0 then
        table.insert(out, h("div", "mcp-ref-w", { class = "notice-stack" }, { refusedNotice("mcp-ref", refused) }))
    end

    for _, problem in failed do
        if problem.target == "mcp.json" then
            table.insert(out, h("div", "mcp-prob-w", { class = "notice-stack" }, {
                U.noticeEl("mcp-prob", "warn", "Prism could not update OMP's mcp.json", tostring(problem.message) .. " Until it is fixed, OMP does not see changes made here.", nil),
            }))
        end
    end

    table.insert(out, h("div", "mcp-tb", { class = "toolbar mb-10" }, {
        h("span", "mcp-sub", { class = "cell-sub is-wrap", text = "Servers you add here are available in new OMP sessions too. Reverse engineering uses Tern's Disassembler and needs none." }),
        h("div", "mcp-tbr", { class = "row-inline" }, {
            U.buttonEl({ key = "mcp-scan", label = "Find installed", title = "Add the servers OMP already has to this list", onClick = function(u) actions.callTool(u, "ai_hub_scan_mcps", {}) end }),
            U.buttonEl({ key = "mcp-sync", label = "Update OMP", title = "Write these servers to OMP again", onClick = function(u) actions.callTool(u, "ai_hub_sync_mcps", {}) end }),
        }),
    }))

    local keys = U.sortedKeys(mcps)
    local rows: { dom.VNode } = {
        h("div", "mcp-th", { class = "tbl-head g-mcps" }, {
            h("span", "mcp-th1", { text = "Server" }),
            h("span", "mcp-th2", { text = "Status" }),
            h("span", "mcp-th3", { class = "col-tools", text = "Routes" }),
            h("span", "mcp-th4", { class = "t-right", text = "On" }),
        }),
    }
    for _, mid in keys do
        local server = mcps[mid]
        local status = SERVER_STATUS[tostring(server.status)] or { text = "Not tested", class = "t-dim" }
        local toolCount = tonumber(server.toolCount) or 0
        local statusText = status.text .. (if toolCount > 0 then ", " .. setup.plural(toolCount, "tool", "tools") else "")
        local names: { string } = {}
        for _, cid in server.categories or {} do
            table.insert(names, if cid == "*" then "All routes" else routeLabel(snap, tostring(cid)))
        end

        local address = if server.url then tostring(server.url) else joinCommand(tostring(server.command or ""), server.args)
        local title = tostring(server.name or mid)
        local missing = missingKeys(server)
        local needsKey = #missing > 0
        local routesText = if #names > 0 then table.concat(names, ", ") else "Only by keyword"
        local ompText = if server.enabled ~= false then OMP_STATUS[tostring(server.omp)] else nil
        local statusLine: { dom.VNode } = {}
        if needsKey then
            table.insert(statusLine, h("div", "mcp-st-" .. mid, { class = "truncate t-warn", text = "Key missing", attrs = { title = "Missing: " .. table.concat(missing, ", ") } }))
        elseif not ompText then
            table.insert(statusLine, h("div", "mcp-st-" .. mid, { class = "truncate " .. status.class, text = statusText, attrs = { title = tostring(server.statusMessage or statusText) } }))
        end

        if ompText then
            table.insert(statusLine, h("div", "mcp-om-" .. mid, { class = "truncate t-warn", text = ompText }))
            table.insert(statusLine, h("div", "mcp-on-" .. mid, { class = "cell-sub is-wrap", text = tostring(server.ompNote) }))
        end

        st.ctxTargets["mcp-r-" .. mid] = { kind = "mcp", id = mid, mcp = server }
        table.insert(rows, h("div", "mcp-r-" .. mid, { class = "tbl-row g-mcps" }, {
            h("div", "mcp-c1-" .. mid, { class = "min-w-0" }, {
                h("div", "mcp-n-" .. mid, { class = "cell-main truncate", text = title }),
                h("div", "mcp-u-" .. mid, { class = "cell-sub mono truncate", text = address, attrs = { title = address } }),
            }),
            h("div", "mcp-c2-" .. mid, { class = "min-w-0" }, statusLine),
            h("div", "mcp-c3-" .. mid, { class = "cell-sub truncate col-tools", text = routesText, attrs = { title = routesText } }),
            h("div", "mcp-c4-" .. mid, { class = "cell-acts" }, {
                if needsKey
                    then U.buttonEl({ key = "mcp-key-" .. mid, label = "Add key", onClick = function(u) openKeys(u, st, mid, actions) end })
                    else U.buttonEl({ key = "mcp-pr-" .. mid, label = "Test", tone = "ghost", onClick = function(u) actions.callTool(u, "ai_hub_test_mcp", { id = mid }) end }),
                U.buttonEl({ key = "mcp-ed-" .. mid, label = "Edit", tone = "ghost", onClick = function(u) openServer(u, st, mid, server, actions) end }),
                U.buttonEl({
                    key = "mcp-dl-" .. mid,
                    label = "Delete",
                    tone = "ghost",
                    onClick = function(u)
                        st.serverToDelete = mid
                        u.confirm("mcp-dl-cf", { title = "Delete the server “" .. title .. "”?", message = "Prism forgets it and its saved keys. Prism also removes it from OMP, unless it was there before Prism.", confirm = "Delete server", cancel = "Cancel", destructive = true })
                    end,
                }),
                U.switchEl("mcp-sw-" .. mid, st.getOpt("mcp:" .. mid, server.enabled ~= false), function(u)
                    local nextOn = not st.getOpt("mcp:" .. mid, server.enabled ~= false)
                    actions.setOpt(u, "mcp:" .. mid, nextOn)
                    actions.callTool(u, "ai_hub_set_mcp_enabled", { id = mid, enabled = nextOn })
                end),
            }),
        }))
    end

    if #keys == 0 then
        table.insert(out, U.emptyEl("mcp-empty", "No MCP servers yet", "Servers give agents more tools, such as GitHub or a database.", {
            { key = "mcp-empty-cat", label = "Open the catalog", onClick = function(u) actions.openModal(u, "mcp-catalog") end },
        }))
    else
        table.insert(out, h("div", "mcp-tbl", { class = "tbl" }, rows))
    end

    table.insert(out, h("span", "mcp-dl-cf", {
        on = {
            confirm = function(u, ev)
                if ev.value == "confirm" and st.serverToDelete then
                    actions.callTool(u, "ai_hub_delete_mcp", { id = st.serverToDelete })
                end

                st.serverToDelete = nil
            end,
        },
    }))
    if st.modal == "mcp-catalog" then
        table.insert(out, catalogModal(st, snap, actions))
    elseif st.modal == "mcp-new" then
        table.insert(out, serverModal(st, snap, actions))
    elseif st.modal == "mcp-keys" then
        table.insert(out, keysModal(st, snap, actions))
    else
        st.typedKeys = nil
    end

    return out
end

local function countLines(s: string): number
    if s == "" then
        return 0
    end

    local _, breaks = string.gsub(s, "\n", "")
    return breaks + 1
end

local function cutTitle(text: string): string
    local stop = utf8.offset(text, TITLE_LENGTH + 1)
    return if stop then string.sub(text, 1, stop - 1) else text
end

local function titleFrom(content: string): string
    local heading = string.match(content, "^%s*#%s+([^\r\n]+)")
    local line = heading or string.match(content, "^%s*([^\r\n]+)") or ""
    local plain = string.gsub(line, "^[#*>%-%s]+", "")
    return cutTitle(U.trim(plain))
end

local function draftReach(snap: any, scope: string): { string }
    local reach: { string } = {}
    for _, cid in U.sortedKeys(snap.categories) do
        local isCode = scope == "coding" and (CODE_ROUTES[cid] or snap.categories[cid].group == "engineering")
        if scope == "global" or scope == cid or isCode then
            table.insert(reach, cid)
        end
    end

    return reach
end

local function scopeName(snap: any, scope: string): string
    if scope == "global" then
        return "Every agent"
    elseif scope == "coding" then
        return "Code work"
    end

    return routeLabel(snap, scope)
end

local function reachText(snap: any, scope: string, reach: { string }): string
    if scope == "global" then
        return "Reaches every agent, on all " .. tostring(#reach) .. " routes and in the main conversation."
    elseif #reach == 0 then
        return "Reaches no route, because the route it was written for is gone. Choose another scope."
    end

    local names: { string } = {}
    for _, cid in reach do
        table.insert(names, routeLabel(snap, cid))
    end

    local lead = if scope == "coding" then "Reaches the routes that write or review code: " else "Reaches one route: "
    return lead .. table.concat(names, ", ") .. ". The main conversation gets it too."
end

local function isUnsaved(st: any, note: any): boolean
    local id = if note then tostring(note.id) else ""
    if not hasDraft(st, id) then
        return false
    end

    local title = st.draft(draftKey(id, "title"), "")
    local content = st.draft(draftKey(id, "content"), "")
    if not note then
        return U.trim(title) ~= "" or U.trim(content) ~= ""
    end

    return title ~= tostring(note.title or "") or content ~= tostring(note.content or "") or st.draft(draftKey(id, "scope"), "global") ~= tostring(note.scope or "global")
end

local function openDraft(st: any, id: string, title: string, scope: string, content: string)
    if hasDraft(st, id) then
        return
    end

    st.setDraft(draftKey(id, "open"), "1")
    st.setDraft(draftKey(id, "title"), title)
    st.setDraft(draftKey(id, "scope"), scope)
    st.setDraft(draftKey(id, "content"), content)
    st.setDraft(draftKey(id, "base"), content)
end

function M.newNote(st: any)
    openDraft(st, "", "", "global", "")
    st.noteIsNew = true
end

function M.editNote(st: any, note: any)
    local id = tostring(note.id)
    openDraft(st, id, tostring(note.title or id), tostring(note.scope or "global"), tostring(note.content or ""))
    st.selectedGlobalNoteId = id
    st.noteIsNew = false
end

function M.askDeleteNote(ui: PaneUI, st: any, note: any)
    st.noteToDelete = tostring(note.id)
    ui.confirm("nt-del-cf", { title = "Delete the note “" .. tostring(note.title or note.id) .. "”?", message = "Agents no longer get it. This cannot be undone.", confirm = "Delete note", cancel = "Cancel", destructive = true })
end

local function noteList(st: any, snap: any, actions: any, activeId: string): dom.VNode
    local notes = snap.notes or {}
    local query = string.lower(U.trim(st.noteSearch or ""))
    local items: { dom.VNode } = {}
    if hasDraft(st, "") then
        local draftTitle = U.trim(st.draft(draftKey("", "title"), ""))
        table.insert(items, h("div", "nt-row-new", { class = if st.noteIsNew then "note-list-item is-active" else "note-list-item" }, {
            h("button", "nt-pick-new", {
                class = "note-pick-btn",
                on = {
                    click = function(u)
                        st.noteIsNew = true
                        actions.redraw(u)
                    end,
                },
            }, {
                h("div", "nt-t-new", { class = "cell-main truncate", text = if draftTitle ~= "" then draftTitle else "New note" }),
                h("div", "nt-m-new", { class = "cell-sub truncate", text = "Not saved yet" }),
            }),
        }))
    end

    local shown = 0
    for _, note in notes do
        local nid = tostring(note.id)
        local title = tostring(note.title or nid)
        local scope = tostring(note.scope or "global")
        local content = tostring(note.content or "")
        if query == "" or string.find(string.lower(title .. " " .. scopeName(snap, scope) .. " " .. content), query, 1, true) then
            shown += 1
            local enabled = st.getOpt("note:" .. nid, note.enabled ~= false)
            local selected = not st.noteIsNew and nid == activeId
            st.ctxTargets["nt-row-" .. nid] = { kind = "global-note", note = note }
            local state = noteStates(st)[nid]
            local unsaved = isUnsaved(st, note)
            local detail = if state and state.sent then "Saving…" elseif unsaved then "Unsaved changes" else scopeName(snap, scope)
            table.insert(items, h("div", "nt-row-" .. nid, { class = if selected then "note-list-item is-active" else "note-list-item" }, {
                h("button", "nt-pick-" .. nid, {
                    class = "note-pick-btn",
                    attrs = { ["aria-current"] = if selected then "true" else "false" },
                    on = { click = function(u) actions.selectGlobalNote(u, nid) end },
                }, {
                    h("div", "nt-t-" .. nid, { class = "cell-main truncate", text = title, attrs = { title = title } }),
                    h("div", "nt-m-" .. nid, { class = if unsaved then "cell-sub t-warn truncate" else "cell-sub truncate", text = detail }),
                }),
                U.switchEl("nt-sw-" .. nid, enabled, function(u)
                    actions.setOpt(u, "note:" .. nid, not enabled)
                    actions.callTool(u, "ai_hub_set_note_enabled", { id = nid, enabled = not enabled })
                end),
            }))
        end
    end

    if shown == 0 and #notes > 0 then
        table.insert(items, U.emptyEl("nt-empty-l", "No note matches", nil, nil))
    end

    return h("div", "nt-list", { class = "vault-list" }, {
        h("div", "nt-ltop", { class = "vault-list-top" }, {
            h("input", "nt-search", {
                class = "input",
                field = st.noteSearch or "",
                fieldStamp = st.searchStamp,
                attrs = { placeholder = "Filter notes…", ["aria-label"] = "Filter notes" },
                debounce = 60,
                on = {
                    input = function(u, ev)
                        st.noteSearch = ev.value or ""
                        actions.redraw(u)
                    end,
                },
            }),
        }),
        h("div", "nt-items", { class = "vault-items" }, items),
    })
end

local function scopePicker(st: any, snap: any, actions: any, id: string): dom.VNode
    local scope = st.draft(draftKey(id, "scope"), "global")
    local oneRoute = scope ~= "global" and scope ~= "coding"
    local function choice(key: string, label: string, active: boolean, value: string): dom.VNode
        return setup.chipEl("nte-" .. key .. "-" .. id, label, active, function(u)
            st.setDraft(draftKey(id, "scope"), value)
            actions.redraw(u)
        end)
    end

    local kids: { dom.VNode } = {
        h("div", "nte-scs", { class = "note-scope-line" }, {
            h("span", "nte-scl", { class = "field-label", text = "Who gets it" }),
            h("div", "nte-sck", { class = "chip-row" }, {
                choice("all", "Every agent", scope == "global", "global"),
                choice("code", "Code work", scope == "coding", "coding"),
                choice("one", "One route", oneRoute, if oneRoute then scope else ""),
            }),
        }),
    }
    if oneRoute then
        local routes: { dom.VNode } = {}
        for _, cid in U.sortedKeys(snap.categories) do
            if cid ~= "coding" then
                table.insert(routes, choice("r-" .. cid, routeLabel(snap, cid), scope == cid, cid))
            end
        end

        table.insert(kids, h("div", "nte-scr", { class = "chip-row" }, routes))
    end

    table.insert(kids, h("div", "nte-reach", { class = "field-hint", text = if scope == "" then "Choose the route." else reachText(snap, scope, draftReach(snap, scope)) }))
    return h("div", "nte-bar", { class = "note-scope-bar" }, kids)
end

local function noteEditor(st: any, snap: any, actions: any, note: any): { dom.VNode }
    local id = if note then tostring(note.id) else ""
    local content = st.draft(draftKey(id, "content"), "")
    local scope = st.draft(draftKey(id, "scope"), "global")
    local state = noteStates(st)[id] or {}
    local saving = state.sent ~= nil
    local waiting = saving and not state.savedId
    local unsaved = isUnsaved(st, note)
    local function discard(u: PaneUI)
        dropDraft(st, id)
        st.noteIsNew = false
        actions.redraw(u)
    end

    local function save(u: PaneUI)
        local title = U.trim(st.draft(draftKey(id, "title"), ""))
        if title == "" then
            title = titleFrom(st.draft(draftKey(id, "content"), ""))
        end

        if title == "" then
            title = "Untitled note"
        end

        local sent = { title = st.draft(draftKey(id, "title"), ""), scope = scope, content = st.draft(draftKey(id, "content"), "") }
        local request: any = { sent = sent, updatedAt = if note then note.updatedAt else nil, savedId = nil }
        noteStates(st)[id] = request
        actions.saveGlobalNote(u, id, title, scope, if note then st.getOpt("note:" .. id, note.enabled ~= false) else true, sent.content, function(_ui, answer)
            if answer.ok then
                request.savedId = answer.details.id
            elseif noteStates(st)[id] == request then
                noteStates(st)[id] = { error = answer.message }
            end
        end)
        actions.redraw(u)
    end

    local titleAttrs: { [string]: string } = { placeholder = "Title (or the first line of the note)", ["aria-label"] = "Title", maxlength = tostring(TITLE_LENGTH) }
    local textAttrs: { [string]: string } = { placeholder = "# Coding style\n\nRules, conventions or preferences in Markdown", ["aria-label"] = "Note" }
    if saving and not note then
        titleAttrs.readonly = "true"
        textAttrs.readonly = "true"
    end

    local acts: { dom.VNode } = {}
    if unsaved and not saving then
        table.insert(acts, h("span", "nte-un", { class = "tag is-warn", text = "Unsaved" }))
    end

    table.insert(acts, U.buttonEl({
        key = "nte-disc",
        label = if unsaved then "Discard" else "Close",
        disabled = waiting,
        onClick = function(u)
            if not unsaved then
                discard(u)
                return
            end

            u.confirm("nte-disc-cf", { title = if note then "Discard your changes?" else "Discard this note?", message = "The text you typed is lost.", confirm = "Discard", cancel = "Keep editing", destructive = true })
        end,
    }))
    table.insert(acts, h("span", "nte-disc-cf", {
        on = {
            confirm = function(u, ev)
                if ev.value == "confirm" then
                    discard(u)
                end
            end,
        },
    }))
    table.insert(acts, U.buttonEl({
        key = "nte-save",
        label = if waiting then "Saving…" elseif note then "Save note" else "Create note",
        tone = "primary",
        disabled = saving or not unsaved or scope == "" or U.trim(content) == "" or #content > NOTE_BYTES,
        onClick = save,
    }))
    local kids: { dom.VNode } = {
        h("div", "nte-hd", { class = "vault-doc-head note-ed-head" }, {
            h("input", "nte-title-" .. id, {
                class = "input note-title-in",
                field = st.draft(draftKey(id, "title"), ""),
                attrs = titleAttrs,
                debounce = 15,
                on = {
                    input = function(u, ev)
                        st.setDraft(draftKey(id, "title"), ev.value or "")
                        actions.redraw(u)
                    end,
                },
            }),
            h("div", "nte-acts", { class = "row-inline" }, acts),
        }),
        scopePicker(st, snap, actions, id),
    }
    if state.error then
        table.insert(kids, h("div", "nte-err-w", { class = "note-notice" }, { U.noticeEl("nte-err", "bad", "Note not saved", state.error .. " Your text is still here.", nil) }))
    elseif note and not saving and tostring(note.content or "") ~= st.draft(draftKey(id, "base"), "") then
        table.insert(kids, h("div", "nte-new-w", { class = "note-notice" }, { U.noticeEl("nte-new", "warn", "This note changed while you were editing", "Saving replaces the newer text with yours.", nil) }))
    end

    table.insert(kids, h("div", "nte-body", { class = "note-ed-wrap" }, {
        h("textarea", "nte-ta-" .. id, {
            class = "textarea mono note-ed-ta",
            field = content,
            attrs = textAttrs,
            on = {
                input = function(u, ev)
                    st.setDraft(draftKey(id, "content"), ev.value or "")
                    actions.redraw(u)
                end,
            },
        }),
    }))
    local tooLong = #content > NOTE_BYTES
    table.insert(kids, h("div", "nte-foot", { class = "vault-links-bar note-foot-bar" }, {
        h("span", "nte-st", { class = if tooLong then "cell-sub t-bad" else "cell-sub", text = setup.plural(countLines(content), "line", "lines") .. ", " .. U.fmtBytes(#content) .. (if tooLong then ". The limit is 62 KB, shorten it to save." else " of 62 KB") }),
    }))
    return kids
end

local function noteReader(st: any, snap: any, actions: any, note: any): { dom.VNode }
    local id = tostring(note.id)
    local title = tostring(note.title or id)
    local scope = tostring(note.scope or "global")
    local content = tostring(note.content or "")
    local enabled = st.getOpt("note:" .. id, note.enabled ~= false)
    return {
        h("div", "ntr-hd", { class = "vault-doc-head" }, {
            h("div", "ntr-hl", { class = "min-w-0" }, {
                h("div", "ntr-ti", { class = "cell-main truncate", text = title, attrs = { title = title } }),
                h("div", "ntr-su", { class = "cell-sub truncate", text = scopeName(snap, scope) .. ", " .. setup.plural(countLines(content), "line", "lines") }),
            }),
            h("div", "ntr-hr", { class = "row-inline" }, {
                U.buttonEl({
                    key = "ntr-edit",
                    label = "Edit",
                    onClick = function(u)
                        M.editNote(st, note)
                        actions.redraw(u)
                    end,
                }),
                U.buttonEl({ key = "ntr-del", label = "Delete", tone = "ghost", onClick = function(u) M.askDeleteNote(u, st, note) end }),
            }),
        }),
        h("div", "ntr-reach", { class = "note-scope-bar" }, {
            h("div", "ntr-reach-t", { class = "field-hint", text = if enabled then reachText(snap, scope, note.reaches or {}) else "This note is off, so no agent gets it." }),
        }),
        h("div", "ntr-body", { class = "vault-doc-body" }, {
            h("div", "ntr-md", { embed = { kind = "native", source = "noteDoc" } }),
        }),
    }
end

function M.renderNotes(st: any, snap: any, _model: any, actions: any): { dom.VNode }
    local notes = snap.notes or {}
    showSavedNotes(st, snap)
    local activeNote: any = nil
    if not st.noteIsNew then
        activeNote = findNote(snap, tostring(st.selectedGlobalNoteId or "")) or notes[1]
    end

    local activeId = if activeNote then tostring(activeNote.id) else ""
    local rightKids: { dom.VNode }
    if st.noteIsNew or (activeNote and hasDraft(st, activeId)) then
        rightKids = noteEditor(st, snap, actions, activeNote)
    elseif activeNote then
        rightKids = noteReader(st, snap, actions, activeNote)
    else
        rightKids = {
            U.emptyEl("nt-none", "No notes yet", "A note is a rule or preference that agents get with every task, such as your coding style.", {
                {
                    key = "nt-none-go",
                    label = "Write a note",
                    onClick = function(u)
                        M.newNote(st)
                        actions.redraw(u)
                    end,
                },
            }),
        }
    end

    local panes: { dom.VNode } = {}
    if #notes > 0 or hasDraft(st, "") then
        table.insert(panes, noteList(st, snap, actions, activeId))
    end

    table.insert(panes, h("div", "nt-reader", { class = "vault-reader" }, rightKids))
    table.insert(panes, h("span", "nt-del-cf", {
        on = {
            confirm = function(u, ev)
                local id = st.noteToDelete
                st.noteToDelete = nil
                if ev.value == "confirm" and id then
                    actions.callTool(u, "ai_hub_delete_note", { id = id }, function(_ui, answer)
                        if answer.ok then
                            dropDraft(st, id)
                        end
                    end)
                end
            end,
        },
    }))
    return { h("div", "nt-split", { class = "studio-split" }, panes) }
end

return M
