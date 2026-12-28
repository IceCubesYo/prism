local dom = require("dom")
local U = require("util")
local inspector = require("run_inspector")
local h = dom.h

local M = {}

local INSTALL_URL = "https://omp.sh"
local MODELS_SHOWN = 60
local FIRST_TASK = "Read this project and tell me what it does, how it is organized and where a newcomer should start reading. Name the most important files. Only read: do not change, create or delete anything."

function M.plural(count: number, one: string, many: string): string
    return tostring(count) .. " " .. (if count == 1 then one else many)
end

function M.chipEl(key: string, label: string, active: boolean, onClick: (PaneUI) -> (), title: string?): dom.VNode
    local attrs: { [string]: string } = { ["aria-pressed"] = if active then "true" else "false" }
    if title then
        attrs.title = title
    end

    return h("button", key, { class = if active then "chip is-active" else "chip", text = label, attrs = attrs, on = { click = onClick } })
end

function M.closeButton(st: any, actions: any, key: string, label: string): dom.VNode
    return U.buttonEl({ key = key, label = label, onClick = function(u) actions.closeModal(u) end })
end

export type AfterSave = {
    onDone: (() -> ())?,
    nextStep: ((PaneUI) -> ())?,
    stay: boolean?,
}

local function settle(ui: PaneUI, st: any, actions: any, stamp: number, problem: string?, after: AfterSave)
    if st.sendingStamp == stamp then
        st.sendingStamp = nil
    end

    if problem then
        st.saveError = { stamp = stamp, message = problem }
        return
    end

    if after.onDone then
        after.onDone()
    end

    if st.modal == nil or st.closingModal or st.modalStamp ~= stamp or after.stay then
        return
    end

    if after.nextStep then
        after.nextStep(ui)
    else
        actions.closeModal(ui)
    end
end

function M.sendAll(u: PaneUI, st: any, actions: any, sends: { (U.OnAnswer) -> () }, after: AfterSave?)
    local stamp = st.modalStamp
    local open = #sends
    local problem: string? = nil
    st.sendingStamp = stamp
    st.saveError = nil
    for _, send in sends do
        send(function(ui, answer)
            open -= 1
            if not answer.ok and not problem then
                problem = answer.message
            end

            if open == 0 then
                settle(ui, st, actions, stamp, problem, after or {})
            end
        end)
    end

    actions.redraw(u)
end

function M.sendTool(u: PaneUI, st: any, actions: any, tool: string, args: { [string]: any }, after: AfterSave?)
    M.sendAll(u, st, actions, { function(onAnswer) actions.callTool(u, tool, args, onAnswer) end }, after)
end

function M.sendToolText(u: PaneUI, st: any, actions: any, tool: string, args: { [string]: any }, field: string, text: string, after: AfterSave?)
    M.sendAll(u, st, actions, { function(onAnswer) actions.callToolWithText(u, tool, args, field, text, onAnswer) end }, after)
end

function M.isSending(st: any): boolean
    return st.sendingStamp ~= nil and st.sendingStamp == st.modalStamp
end

function M.addSaveError(st: any, foot: { dom.VNode }, key: string, title: string)
    if st.saveError and st.saveError.stamp == st.modalStamp then
        table.insert(foot, 1, h("div", key, { class = "foot-error" }, { U.noticeEl(key .. "-n", "bad", title, st.saveError.message) }))
    end
end

function M.connectHelp(key: string, snap: any, actions: any): { title: string, detail: string, loading: boolean, buttons: { U.ButtonSpec } }
    local checkAgain: U.ButtonSpec = {
        key = key .. "-again",
        label = "Check again",
        onClick = function(u) actions.callTool(u, "ai_hub_omp_refresh_models", {}) end,
    }
    if snap and snap.ompRefreshing == true then
        return { title = "Reading your providers and models", detail = "Reading providers and models from OMP…", loading = true, buttons = {} }
    end

    if not (snap and snap.omp and snap.omp.installed) then
        local install: U.ButtonSpec = { key = key .. "-install", label = "Get OMP", tone = "primary", onClick = function(u) u.send("open_url", "click", INSTALL_URL) end }
        return { title = "OMP is not installed", detail = "Prism runs every agent through OMP. Install it, then check again.", loading = false, buttons = { install, checkAgain } }
    end

    local signIn: U.ButtonSpec = { key = key .. "-signin", label = "Sign in", tone = "primary", onClick = function(u) u.send("omp_login", "click", "") end }
    return { title = "No model provider connected", detail = "Sign in to a provider through OMP. A terminal opens for it, and your models appear here when you are done.", loading = false, buttons = { signIn, checkAgain } }
end

function M.connectEl(key: string, snap: any, actions: any): dom.VNode
    local help = M.connectHelp(key, snap, actions)
    if help.loading then
        return U.loadingEl(key, help.detail)
    end

    return U.emptyEl(key, help.title, help.detail, help.buttons)
end

local function connectedAccount(accounts: { any }, provider: string): any
    for _, account in accounts do
        if account.provider == provider then
            return account
        end
    end

    return nil
end

function M.modelPicker(st: any, snap: any, actions: any, spec: { key: string, prefix: string, label: string, noneLabel: string? }): { dom.VNode }
    local accounts = U.readyAccounts(snap)
    local provider = st.draft(spec.prefix .. "p", "")
    local chosen = st.draft(spec.prefix .. "m", "")
    local queryKey = spec.prefix .. "q"
    local query = string.lower(U.trim(st.draft(queryKey, "")))
    local providerChips: { dom.VNode } = {}
    local function pickAccount(u: PaneUI, nextProvider: string, profile: string, modelId: string)
        st.setDraft(spec.prefix .. "p", nextProvider)
        st.setDraft(spec.prefix .. "prof", profile)
        st.setDraft(spec.prefix .. "m", modelId)
        st.setDraft(queryKey, "")
        actions.redraw(u)
    end

    if spec.noneLabel then
        table.insert(providerChips, M.chipEl(spec.key .. "-none", spec.noneLabel, provider == "", function(u) pickAccount(u, "", "", "") end))
    end

    for _, account in accounts do
        table.insert(providerChips, M.chipEl(spec.key .. "-a-" .. account.provider, account.label, account.provider == provider, function(u) pickAccount(u, account.provider, account.profile, account.defaultModel) end))
    end

    local providerField: { dom.VNode } = {
        h("div", spec.key .. "-pl", { class = "field-label", text = spec.label }),
        h("div", spec.key .. "-pr", { class = "chip-row" }, providerChips),
    }
    if provider ~= "" and not connectedAccount(accounts, provider) then
        table.insert(providerField, h("div", spec.key .. "-pw", { class = "field-hint t-warn", text = provider .. " is not connected. Sign in to it in OMP, or choose another provider." }))
    end

    local out: { dom.VNode } = { h("div", spec.key .. "-pf", { class = "field" }, providerField) }
    if provider == "" then
        return out
    end

    local models = U.modelsFor(snap, provider, st.draft(spec.prefix .. "prof", ""))
    local chips: { dom.VNode } = {}
    local matching = 0
    local chosenShown = chosen == ""
    local function addModel(modelId: string, position: number?)
        chosenShown = chosenShown or modelId == chosen
        local chip = M.chipEl(spec.key .. "-m-" .. modelId, modelId, modelId == chosen, function(u)
            st.setDraft(spec.prefix .. "m", modelId)
            actions.redraw(u)
        end)
        table.insert(chips, position or #chips + 1, chip)
    end

    for _, entry in models do
        local modelId = tostring(entry.id or entry)
        if query == "" or string.find(string.lower(modelId .. " " .. tostring(entry.name or "")), query, 1, true) then
            matching += 1
            if matching <= MODELS_SHOWN then
                addModel(modelId, nil)
            end
        end
    end

    if not chosenShown then
        addModel(chosen, 1)
    end

    local modelField: { dom.VNode } = { h("div", spec.key .. "-ml", { class = "field-label", text = "Model" }) }
    if #models > 14 then
        table.insert(modelField, h("input", spec.key .. "-q-" .. provider, {
            class = "input",
            field = st.draft(queryKey, ""),
            fieldStamp = st.modalStamp,
            attrs = { placeholder = "Filter " .. tostring(#models) .. " models…", ["aria-label"] = "Filter models" },
            debounce = 70,
            on = {
                input = function(u, ev)
                    st.setDraft(queryKey, ev.value or "")
                    actions.redraw(u)
                end,
            },
        }))
    end

    table.insert(modelField, h("div", spec.key .. "-mr", { class = "chip-row" }, chips))
    if matching > MODELS_SHOWN then
        table.insert(modelField, h("div", spec.key .. "-mh", { class = "field-hint", text = "Showing the first " .. tostring(MODELS_SHOWN) .. " of " .. tostring(matching) .. ". Type to narrow the list." }))
    elseif matching == 0 and query ~= "" then
        table.insert(modelField, h("div", spec.key .. "-mh", { class = "field-hint", text = "No model matches this filter." }))
    elseif #models == 0 then
        table.insert(modelField, h("div", spec.key .. "-mh", { class = "field-hint", text = "OMP lists no models for this provider." }))
    end

    table.insert(out, h("div", spec.key .. "-mf", { class = "field" }, modelField))
    return out
end

local function hasPrimary(category: any): boolean
    return type(category.primary) == "table" and tostring(category.primary.provider or "") ~= ""
end

function M.routeCounts(snap: any): (number, number)
    local filled = 0
    local total = 0
    if type(snap and snap.categories) == "table" then
        for _, category in snap.categories do
            total += 1
            if hasPrimary(category) then
                filled += 1
            end
        end
    end

    return filled, total
end

function M.openFillRoutes(u: PaneUI, st: any, snap: any, actions: any)
    local accounts = U.readyAccounts(snap)
    st.clearDraftPrefix("fill:")
    if #accounts == 1 then
        st.setDraft("fill:p", accounts[1].provider)
        st.setDraft("fill:prof", accounts[1].profile)
        st.setDraft("fill:m", accounts[1].defaultModel)
    end

    actions.openModal(u, "fill-routes")
end

function M.fillRoutesModal(st: any, snap: any, actions: any): dom.VNode
    local filled, total = M.routeCounts(snap)
    local empty = total - filled
    local provider = st.draft("fill:p", "")
    local modelId = st.draft("fill:m", "")
    local sending = M.isSending(st)
    local body: { dom.VNode } = {}
    if #U.readyAccounts(snap) == 0 then
        table.insert(body, M.connectEl("fr-none", snap, actions))
    else
        body = M.modelPicker(st, snap, actions, { key = "fr", prefix = "fill:", label = "Provider" })
    end

    local foot: { dom.VNode } = {
        h("span", "fr-sum", { class = "foot-note", text = if modelId ~= "" then "Routes that already have a model stay as they are." else "Choose a model." }),
        h("div", "fr-acts", { class = "row-inline" }, {
            M.closeButton(st, actions, "fr-cancel", "Cancel"),
            U.buttonEl({
                key = "fr-go",
                label = if sending then "Saving…" else "Use for " .. M.plural(empty, "route", "routes"),
                tone = "primary",
                disabled = sending or provider == "" or modelId == "" or empty == 0,
                onClick = function(u) M.sendTool(u, st, actions, "ai_hub_fill_routes", { provider = provider, model = modelId }) end,
            }),
        }),
    }
    M.addSaveError(st, foot, "fr-err", "Routes not changed")
    return U.modalEl("m-fill", "One model for all empty routes", M.plural(empty, "route has", "routes have") .. " no model yet. You can change each of them later.", body, foot, function(u) actions.closeModal(u) end, st.closingModal)
end

type Step = {
    id: string,
    title: string,
    detail: string,
    done: boolean,
    loading: boolean,
    buttons: { U.ButtonSpec },
}

local function builtinCounts(snap: any): (number, number)
    local filled = 0
    local total = 0
    for _, category in snap.categories or {} do
        if category.builtin then
            total += 1
            if hasPrimary(category) then
                filled += 1
            end
        end
    end

    return filled, total
end

local function hasRunAgents(snap: any): boolean
    local runs = snap.runsSummary and snap.runsSummary.runs
    return (type(runs) == "table" and #runs > 0) or (tonumber(snap.usage and snap.usage.totalRuns) or 0) > 0
end

local function providerStep(snap: any, actions: any): Step
    local accounts = U.readyAccounts(snap)
    if #accounts > 0 then
        local names: { string } = {}
        for _, account in accounts do
            table.insert(names, account.label)
        end

        return { id = "provider", title = "Connect a model provider", detail = "Connected: " .. table.concat(names, ", "), done = true, loading = false, buttons = {} }
    end

    local help = M.connectHelp("setup", snap, actions)
    local title = if help.loading or snap.omp and snap.omp.installed then "Connect a model provider" else help.title
    return { id = "provider", title = title, detail = help.detail, done = false, loading = help.loading, buttons = help.buttons }
end

local function routesStep(st: any, snap: any, actions: any): Step
    local filled, total = builtinCounts(snap)
    local complete = filled == total
    local progress = tostring(filled) .. " of " .. tostring(total) .. " routes have a model."
    local detail = "A route is a kind of task, such as coding or review. Start with one model for all of them and change single routes later."
    if complete then
        detail = "All " .. tostring(total) .. " routes have a model."
    elseif filled > 0 then
        detail = progress .. " The others use OMP's default model."
    end

    return {
        id = "routes",
        title = "Choose models",
        detail = detail,
        done = complete or (filled > 0 and hasRunAgents(snap)),
        loading = false,
        buttons = {
            { key = "setup-fill", label = "Use one model for all", tone = "primary", onClick = function(u) M.openFillRoutes(u, st, snap, actions) end },
            { key = "setup-routes", label = "Set routes one by one", onClick = function(u) actions.setTab(u, "routing") end },
        },
    }
end

local function firstRunStep(st: any, snap: any, actions: any): Step
    return {
        id = "run",
        title = "Run the first agent",
        detail = "Start with a safe task: the agent reads the project and tells you what it does. It changes nothing.",
        done = hasRunAgents(snap),
        loading = false,
        buttons = {
            {
                key = "setup-run",
                label = "Prepare the first task",
                tone = "primary",
                onClick = function(u)
                    inspector.openPreset(u, st, actions, { id = "first", category = "reading", effort = "fast", task = "project-tour", prompt = FIRST_TASK })
                end,
            },
        },
    }
end

local function steps(st: any, snap: any, actions: any): { Step }
    return { providerStep(snap, actions), routesStep(st, snap, actions), firstRunStep(st, snap, actions) }
end

function M.isDone(st: any, snap: any, actions: any): boolean
    for _, step in steps(st, snap, actions) do
        if not step.done then
            return false
        end
    end

    return true
end

local function hideButton(): dom.VNode
    return U.buttonEl({ key = "setup-hide", label = "Hide setup", tone = "ghost", title = "Settings brings it back", onClick = function(u) u.send("hide_setup", "click", "1") end })
end

local function stepEl(index: number, step: Step, isNext: boolean): dom.VNode
    local key = "setup-s-" .. step.id
    local text: { dom.VNode } = {
        h("div", key .. "-t", { class = "setup-step-title", text = step.title }),
        h("div", key .. "-d", { class = if step.loading then "setup-step-detail is-loading" else "setup-step-detail", text = step.detail }),
    }
    if isNext and #step.buttons > 0 then
        local buttons: { dom.VNode } = {}
        for _, spec in step.buttons do
            table.insert(buttons, U.buttonEl(spec))
        end

        table.insert(text, h("div", key .. "-a", { class = "setup-step-acts" }, buttons))
    end

    local class = "setup-step"
    if step.done then
        class = "setup-step is-done"
    elseif isNext then
        class = "setup-step is-next"
    end

    return h("li", key, { class = class, attrs = if isNext then { ["aria-current"] = "step" } else {} }, {
        h("span", key .. "-n", { class = "setup-mark", text = if step.done then "✓" else tostring(index), attrs = { ["aria-label"] = if step.done then "Done" else "Step " .. tostring(index) } }),
        h("div", key .. "-b", { class = "setup-step-text" }, text),
    })
end

function M.render(st: any, snap: any, model: any, actions: any): dom.VNode?
    local hasRuns = hasRunAgents(snap)
    local settled = snap.ompRefreshing ~= true and model.engine ~= nil and model.engine.state == "ready"
    if model.setupHidden or (hasRuns and not settled) then
        return nil
    end

    local list = steps(st, snap, actions)
    local nextIndex = 0
    local doneCount = 0
    for index, step in list do
        if step.done then
            doneCount += 1
        elseif nextIndex == 0 then
            nextIndex = index
        end
    end

    if nextIndex == 0 then
        return nil
    end

    local kids: { dom.VNode } = {}
    local progress = tostring(doneCount) .. " of " .. tostring(#list) .. " done"
    if hasRuns then
        local step = list[nextIndex]
        local lineActs: { dom.VNode } = {}
        if #step.buttons > 0 then
            table.insert(lineActs, U.buttonEl(step.buttons[1]))
        end

        table.insert(lineActs, hideButton())
        table.insert(kids, h("div", "setup-line", { class = "setup-line" }, {
            h("span", "setup-line-t", { class = "setup-line-title", text = "Next: " .. step.title }),
            h("span", "setup-line-d", { class = "setup-line-detail truncate", text = step.detail, attrs = { title = step.detail } }),
            h("div", "setup-line-a", { class = "row-inline" }, lineActs),
        }))
    else
        local items: { dom.VNode } = {}
        for index, step in list do
            table.insert(items, stepEl(index, step, index == nextIndex))
        end

        table.insert(kids, h("section", "setup-card", { class = "setup-card", attrs = { ["aria-label"] = "Setup" } }, {
            h("div", "setup-hd", { class = "setup-head" }, {
                h("div", "setup-ht", { class = "min-w-0" }, {
                    h("div", "setup-ti", { class = "setup-title", text = "Set up Prism" }),
                    h("div", "setup-su", { class = "setup-sub", text = "Prism sends each task to an agent with the model you chose for it. " .. progress .. "." }),
                }),
                hideButton(),
            }),
            h("ol", "setup-list", { class = "setup-list" }, items),
        }))
    end

    if st.modal == "fill-routes" then
        table.insert(kids, M.fillRoutesModal(st, snap, actions))
    end

    return h("div", "setup", { class = if hasRuns then "setup is-line" else "setup" }, kids)
end

return M
