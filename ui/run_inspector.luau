local dom = require("dom")
local U = require("util")
local h = dom.h

local M = {}

local STATUS: { [string]: { word: string, class: string } } = {
    running = { word = "Running", class = "t-live" },
    ok = { word = "Done", class = "t-ok" },
    error = { word = "Failed", class = "t-bad" },
    timeout = { word = "Timed out", class = "t-bad" },
    denied = { word = "Not allowed", class = "t-bad" },
    stopped = { word = "Stopped", class = "t-dim" },
    partial = { word = "Partly done", class = "t-warn" },
}

local EFFORTS: { [string]: string } = { low = "fast", medium = "balanced", high = "deep" }
local FILE_STATUS: { [string]: { word: string, class: string } } = {
    added = { word = "Added", class = "t-ok" },
    modified = { word = "Changed", class = "t-acc" },
    deleted = { word = "Deleted", class = "t-bad" },
}

local TABS = {
    { id = "timeline", label = "Timeline" },
    { id = "transcript", label = "Transcript" },
    { id = "changes", label = "Changes" },
    { id = "output", label = "Output" },
    { id = "prompt", label = "Prompt" },
}

local LONG_TEXT = 1200

function M.statusWord(status: any): (string, string)
    local entry = STATUS[tostring(status or "")]
    if entry then
        return entry.word, entry.class
    end

    return tostring(status or "Unknown"), "t-dim"
end

function M.effortName(effort: any): string
    local name = tostring(effort or "")
    return EFFORTS[name] or name
end

function M.runName(run: any): string
    return tostring(run.taskId or run.category or run.id)
end

function M.modelName(selector: any): string
    return (string.gsub(tostring(selector or ""), "^[^/]+/", ""))
end

function M.findSwarm(snap: any, swarmId: any): any
    local summary = snap and snap.runsSummary
    if not swarmId or type(summary) ~= "table" or type(summary.swarms) ~= "table" then
        return nil
    end

    for _, swarm in summary.swarms do
        if swarm.id == swarmId then
            return swarm
        end
    end

    return nil
end

function M.findRun(snap: any, runId: string): any
    local summary = snap and snap.runsSummary
    if type(summary) ~= "table" or type(summary.runs) ~= "table" then
        return nil
    end

    for _, run in summary.runs do
        if tostring(run.id) == runId then
            return run
        end
    end

    return nil
end

function M.swarmName(swarm: any): string
    return if type(swarm.title) == "string" and swarm.title ~= "" then swarm.title else "Swarm"
end

function M.swarmProgress(snap: any, swarm: any): string
    local finished, failed, seen = 0, 0, 0
    for _, run in snap.runsSummary.runs do
        if run.swarmId == swarm.id then
            seen += 1
            if run.status ~= "running" then
                finished += 1
            end

            if run.status == "error" or run.status == "timeout" or run.status == "denied" then
                failed += 1
            end
        end
    end

    local total = math.max(seen, tonumber(swarm.totalTasks) or 0)
    return string.format("%d of %d finished", finished, total) .. (if failed > 0 then string.format(", %d failed", failed) else "")
end

local function projectOf(snap: any): any
    return snap and snap.vault and snap.vault.activeProject or nil
end

local BUSY_LABELS: { [string]: string } = {
    ai_hub_stop_run = "Stopping…",
    ai_hub_retry_run = "Starting…",
    ai_hub_apply_run = "Applying…",
    ai_hub_discard_run = "Discarding…",
    ai_hub_clear_runs = "Clearing…",
}

function M.isBusy(st: any, key: string): boolean
    return st.busy ~= nil and st.busy[key] ~= nil
end

function M.busyLabel(st: any, key: string, tool: string, label: string): string
    return if M.isBusy(st, key) and st.busy[key] == tool then BUSY_LABELS[tool] else label
end

local function callOnce(ui: PaneUI, st: any, actions: any, key: string, tool: string, args: { [string]: any })
    if M.isBusy(st, key) then
        return
    end

    st.busy = st.busy or {}
    st.busy[key] = tool
    actions.callTool(ui, tool, args, function()
        st.busy[key] = nil
    end)
    actions.redraw(ui)
end

function M.runKey(run: any): string
    return "run:" .. tostring(run.id)
end

function M.swarmKey(swarm: any): string
    return "swarm:" .. tostring(swarm.id)
end

function M.stopRun(ui: PaneUI, st: any, snap: any, actions: any, run: any)
    callOnce(ui, st, actions, M.runKey(run), "ai_hub_stop_run", { id = run.id, project = projectOf(snap) })
end

function M.retryRun(ui: PaneUI, st: any, snap: any, actions: any, run: any)
    callOnce(ui, st, actions, M.runKey(run), "ai_hub_retry_run", { id = run.id, project = projectOf(snap) })
end

function M.applyRun(ui: PaneUI, st: any, snap: any, actions: any, run: any)
    callOnce(ui, st, actions, M.runKey(run), "ai_hub_apply_run", { id = run.id, project = projectOf(snap) })
end

function M.discardRun(ui: PaneUI, st: any, snap: any, actions: any, run: any)
    callOnce(ui, st, actions, M.runKey(run), "ai_hub_discard_run", { id = run.id, project = projectOf(snap) })
end

function M.stopSwarm(ui: PaneUI, st: any, snap: any, actions: any, swarm: any)
    callOnce(ui, st, actions, M.swarmKey(swarm), "ai_hub_stop_run", { swarmId = swarm.id, project = projectOf(snap) })
end

function M.clearRuns(ui: PaneUI, st: any, snap: any, actions: any)
    callOnce(ui, st, actions, "clear", "ai_hub_clear_runs", { project = projectOf(snap) })
end

function M.discardQuestion(run: any): any
    return { title = "Discard the isolated copy?", message = "Everything “" .. M.runName(run) .. "” changed there and you have not applied is deleted. Your project stays as it is.", confirm = "Discard", cancel = "Cancel", destructive = true }
end

function M.stopSwarmQuestion(swarm: any): any
    return { title = "Stop this swarm?", message = "Every running agent in “" .. M.swarmName(swarm) .. "” stops. Finished agents keep their results.", confirm = "Stop swarm", cancel = "Cancel", destructive = true }
end

function M.ask(ui: PaneUI, st: any, question: any, onConfirm: (PaneUI) -> ())
    st.askConfirmed = onConfirm
    ui.confirm("sw-ask", question)
end

function M.askAnchor(st: any): dom.VNode
    return h("span", "sw-ask", {
        on = {
            confirm = function(u, ev)
                local onConfirm = st.askConfirmed
                st.askConfirmed = nil
                if ev.value == "confirm" and onConfirm then
                    onConfirm(u)
                end
            end,
        },
    })
end

export type LaunchPreset = {
    id: string,
    prompt: string?,
    category: string,
    effort: string,
    task: string?,
    isolated: boolean?,
    retryId: string?,
    retryName: string?,
}

local OWN_SLOT = "swarm:"

local function showLaunch(ui: PaneUI, st: any, actions: any, slot: string, retryId: string?, retryName: string?)
    st.launch = { slot = slot, retryId = retryId, retryName = retryName }
    st.promptFor = if st.draft(slot .. "wait", "") == "1" then retryId else nil
    actions.openModal(ui, "swarm-new")
end

function M.openLaunch(ui: PaneUI, st: any, actions: any)
    if st.draft(OWN_SLOT .. "launched", "") == "1" then
        st.clearDraftPrefix(OWN_SLOT)
    end

    showLaunch(ui, st, actions, OWN_SLOT)
end

function M.openPreset(ui: PaneUI, st: any, actions: any, preset: LaunchPreset)
    local slot = "launch:" .. preset.id .. ":"
    if st.draft(slot .. "edited", "") ~= "1" or st.draft(slot .. "launched", "") == "1" then
        st.clearDraftPrefix(slot)
        st.setDraft(slot .. "prompt", preset.prompt or "")
        st.setDraft(slot .. "cat", preset.category)
        st.setDraft(slot .. "effort", preset.effort)
        st.setDraft(slot .. "task", preset.task or "")
        st.setDraft(slot .. "isolated", if preset.isolated then "1" else "0")
        st.setDraft(slot .. "wait", if preset.retryId then "1" else "0")
    end

    showLaunch(ui, st, actions, slot, preset.retryId, preset.retryName)
end

function M.openReverse(ui: PaneUI, st: any, actions: any, filePath: string)
    local preset: LaunchPreset = { id = "reverse:" .. filePath, category = "reversing", effort = "deep" }
    if filePath ~= "" then
        preset.task = "reverse-" .. (string.match(filePath, "([^/\\]+)$") or "binary")
        preset.prompt = "Analyze `" .. filePath .. "` using OMP's built-in disassembler (read analysis selectors and eval dsm namespace). Map key functions, strings, imports, and entry flow, and save verified findings in the project Vault."
    end

    actions.setTab(ui, "swarm")
    M.openPreset(ui, st, actions, preset)
end

function M.editAndRetry(ui: PaneUI, st: any, actions: any, run: any)
    local id = tostring(run.id)
    if st.selectedRunId ~= id or st.selectedTernPane ~= nil then
        actions.selectRun(ui, id)
    end

    M.openPreset(ui, st, actions, { id = "retry:" .. id, category = tostring(run.category or "auto"), effort = M.effortName(run.effort), isolated = type(run.worktree) == "table", retryId = id, retryName = M.runName(run) })
end

function M.takeFullPrompt(st: any, model: any)
    local view = model.runView
    if st.promptFor == nil or type(view) ~= "table" or view.id ~= st.promptFor or type(view.prompt) ~= "table" then
        return
    end

    st.setDraft(st.launch.slot .. "prompt", tostring(view.prompt.prompt or ""))
    st.setDraft(st.launch.slot .. "wait", "0")
    st.promptFor = nil
    st.modalStamp += 1
end

local function factEl(key: string, label: string, value: string, title: string?): dom.VNode
    return h("div", key, { class = "run-fact", attrs = if title then { title = title } else nil }, {
        h("span", key .. "-l", { class = "run-fact-l", text = label }),
        h("span", key .. "-v", { class = "run-fact-v", text = value }),
    })
end

local function tokensText(tokens: any): string
    if type(tokens) ~= "table" then
        return "none yet"
    end

    return U.fmtCompact(tokens["in"]) .. " in, " .. U.fmtCompact(tokens.cache) .. " cached, " .. U.fmtCompact(tokens.out) .. " out"
end

local function expandButton(st: any, actions: any): dom.VNode
    return U.buttonEl({
        key = "ri-wide",
        label = if st.inspWide then "Show list" else "Expand",
        tone = "ghost",
        title = if st.inspWide then "Show the list of agents again" else "Use the whole width for this agent",
        onClick = function(u)
            st.inspWide = not st.inspWide
            actions.redraw(u)
        end,
    })
end

local function headEl(name: string, word: string, wordClass: string, since: string, facts: { dom.VNode }, buttons: { dom.VNode }, st: any, actions: any): dom.VNode
    return h("div", "ri-head", { class = "run-head" }, {
        h("div", "ri-top", { class = "run-head-top" }, {
            h("div", "ri-id", { class = "run-head-id" }, {
                h("div", "ri-name", { class = "run-name", text = name }),
                h("span", "ri-word", { class = "run-word " .. wordClass, text = word }),
                h("span", "ri-dur", { class = "run-dur", text = since }),
            }),
            expandButton(st, actions),
        }),
        h("div", "ri-facts", { class = "run-facts" }, facts),
        h("div", "ri-acts", { class = "run-acts" }, buttons),
    })
end

local function runHead(st: any, snap: any, actions: any, run: any): dom.VNode
    local word, wordClass = M.statusWord(run.status)
    local category = if type(snap.categories) == "table" then snap.categories[tostring(run.category)] else nil
    local routeLabel = if category and category.label then tostring(category.label) else tostring(run.category or "auto")
    local modelText = tostring(run.model or "chosen at start")
    local facts = {
        factEl("ri-route", "Route", routeLabel),
        factEl("ri-model", "Model", modelText .. (if run.provider then " via " .. tostring(run.provider) else "")),
    }
    if run.effort and run.effort ~= "" then
        table.insert(facts, factEl("ri-effort", "Effort", M.effortName(run.effort)))
    end

    table.insert(facts, factEl("ri-tokens", "Tokens", tokensText(run.tokens)))
    table.insert(facts, factEl("ri-cost", "Cost", U.fmtUsd(run.costUsd)))

    local busy = M.isBusy(st, M.runKey(run))
    local buttons: { dom.VNode } = {}
    if run.canStop then
        table.insert(buttons, U.buttonEl({ key = "ri-stop", label = M.busyLabel(st, M.runKey(run), "ai_hub_stop_run", "Stop"), tone = "danger", disabled = busy, onClick = function(u) M.stopRun(u, st, snap, actions, run) end }))
    end

    if run.canRetry then
        if run.status == "ok" then
            table.insert(buttons, U.buttonEl({ key = "ri-retry", label = M.busyLabel(st, M.runKey(run), "ai_hub_retry_run", "Retry"), title = "Run the same prompt again", disabled = busy, onClick = function(u) M.retryRun(u, st, snap, actions, run) end }))
        end

        table.insert(buttons, U.buttonEl({ key = "ri-edit", label = "Edit and retry", onClick = function(u) M.editAndRetry(u, st, actions, run) end }))
    end

    if type(run.vaultNote) == "string" and run.vaultNote ~= "" then
        table.insert(buttons, U.buttonEl({ key = "ri-report", label = "Open report", title = run.vaultNote, onClick = function(u) actions.openNote(u, run.vaultNote) end }))
    end

    table.insert(buttons, U.buttonEl({ key = "ri-copy", label = "Copy id", tone = "ghost", title = tostring(run.id), onClick = function(u) u.send("copy_text", "click", tostring(run.id)) end }))
    return headEl(M.runName(run), word, wordClass, U.runDuration(run), facts, buttons, st, actions)
end

local function filesText(worktree: any): string
    local count = tonumber(worktree.files) or 0
    return if count == 1 then "1 file" else tostring(count) .. " files"
end

local function quietLine(key: string, text: string, button: dom.VNode?): dom.VNode
    return h("div", key, { class = "run-line" }, {
        h("span", key .. "-t", { class = "run-line-t", text = text }),
        button,
    } :: { any })
end

local function isolatedEl(st: any, snap: any, actions: any, run: any): dom.VNode?
    local worktree = run.worktree
    if type(worktree) ~= "table" then
        return nil
    end

    local message = tostring(worktree.message or "")
    if worktree.state == "active" then
        return quietLine("ri-iso", "Works in an isolated copy. Your project stays untouched until you apply its changes.")
    elseif worktree.state == "discarded" then
        return quietLine("ri-iso", "The changes from its isolated copy were discarded.")
    end

    local key = M.runKey(run)
    local busy = M.isBusy(st, key)
    local buttons: { U.ButtonSpec } = {}
    if worktree.canApply then
        table.insert(buttons, { key = "ri-apply", label = M.busyLabel(st, key, "ai_hub_apply_run", "Apply to project"), tone = "primary", disabled = busy, onClick = function(u) M.applyRun(u, st, snap, actions, run) end })
        table.insert(buttons, { key = "ri-review", label = "Review changes", onClick = function(u) actions.setInspTab(u, "changes") end })
    end

    if worktree.canDiscard then
        table.insert(buttons, { key = "ri-discard", label = M.busyLabel(st, key, "ai_hub_discard_run", if worktree.canApply then "Discard" else "Discard copy"), disabled = busy, onClick = function(u)
            M.ask(u, st, M.discardQuestion(run), function(u2) M.discardRun(u2, st, snap, actions, run) end)
        end })
    end

    if worktree.state == "ready" then
        local counts = string.format("%s to review, +%d −%d", filesText(worktree), tonumber(worktree.additions) or 0, tonumber(worktree.deletions) or 0)
        return U.noticeEl("ri-iso", "info", counts, message, buttons)
    elseif worktree.state == "failed" then
        return U.noticeEl("ri-iso", "warn", "The isolated copy did not work", message, buttons)
    end

    return quietLine("ri-iso", message, if #buttons > 0 then U.buttonEl(buttons[1]) else nil)
end

local function eventEls(st: any, snap: any, actions: any, run: any): { dom.VNode }
    local events: { dom.VNode } = {}
    if run.status ~= "running" and run.status ~= "ok" then
        local word = M.statusWord(run.status)
        local buttons: { U.ButtonSpec }? = nil
        if run.canRetry then
            buttons = { { key = "ri-why-retry", label = M.busyLabel(st, M.runKey(run), "ai_hub_retry_run", "Retry"), title = "Run the same prompt again", disabled = M.isBusy(st, M.runKey(run)), onClick = function(u) M.retryRun(u, st, snap, actions, run) end } }
        end

        local reason = tostring(run.errorReason or "")
        if run.status == "stopped" then
            table.insert(events, U.noticeEl("ri-why", "plain", "Stopped", if reason ~= "" then reason else "It was stopped before it finished.", buttons))
        else
            table.insert(events, U.noticeEl("ri-why", "bad", word, if reason ~= "" then reason else "The agent gave no reason. The transcript may tell more.", buttons))
        end
    end

    if type(run.fallbackFrom) == "table" and #run.fallbackFrom > 0 then
        local reasons: { string } = {}
        for _, left in run.fallbackFrom do
            table.insert(reasons, M.modelName(left.selector) .. ": " .. tostring(left.reason or "no reason given"))
        end

        local verb = if run.status == "running" then "Now runs on " else "Ran on "
        table.insert(events, U.noticeEl("ri-moved", "warn", "Moved from " .. M.modelName(run.fallbackFrom[1].selector) .. " to " .. tostring(run.model), table.concat(reasons, "\n") .. "\n" .. verb .. tostring(run.model) .. "."))
    end

    local isolated = isolatedEl(st, snap, actions, run)
    if isolated then
        table.insert(events, isolated)
    end

    local swarm = M.findSwarm(snap, run.swarmId)
    if swarm then
        local button = if swarm.status == "running" then U.buttonEl({ key = "ri-stopswarm", label = M.busyLabel(st, M.swarmKey(swarm), "ai_hub_stop_run", "Stop swarm"), disabled = M.isBusy(st, M.swarmKey(swarm)), onClick = function(u)
            M.ask(u, st, M.stopSwarmQuestion(swarm), function(u2) M.stopSwarm(u2, st, snap, actions, swarm) end)
        end }) else nil
        table.insert(events, quietLine("ri-swarm", "Part of “" .. M.swarmName(swarm) .. "”, " .. M.swarmProgress(snap, swarm) .. ".", button))
    end

    return events
end

local function timeText(stamp: any): string
    local epoch = U.isoTime(stamp)
    return if epoch then U.clockTime(epoch) else ""
end

local function timelineEls(run: any): { dom.VNode }
    local steps = if type(run.steps) == "table" then run.steps else run.lastSteps
    if type(steps) ~= "table" or #steps == 0 then
        local detail = if run.status == "running" then "Its first step appears here as soon as it uses a tool." else "This agent used no tools."
        return { U.emptyEl("ri-nosteps", if run.status == "running" then "No steps yet" else "No steps", detail) }
    end

    local rows: { dom.VNode } = {}
    for index = #steps, 1, -1 do
        local step = steps[index]
        local key = "ri-step-" .. tostring(index)
        local tool = tostring(step.tool or "")
        table.insert(rows, h("div", key, { class = "step-line" }, {
            h("span", key .. "-t", { class = "step-time", text = timeText(step.ts) }),
            h("span", key .. "-k", { class = "step-tool", text = if tool ~= "" then tool else tostring(step.kind or "") }),
            h("span", key .. "-s", { class = "step-text", text = tostring(step.summary or "") }),
        }))
    end

    return rows
end

local function longText(st: any, actions: any, key: string, class: string, text: string): { dom.VNode }
    local isOpen = st.openRows[key] == true
    if #text <= LONG_TEXT then
        return { h("div", key .. "-x", { class = class, text = text }) }
    end

    local shown = if isOpen then text else U.textChunks(text, LONG_TEXT)[1] .. "…"
    return {
        h("div", key .. "-x", { class = class, text = shown }),
        U.buttonEl({ key = key .. "-more", label = if isOpen then "Show less" else "Show all", tone = "ghost", onClick = function(u)
            st.openRows[key] = not isOpen
            actions.redraw(u)
        end }),
    }
end

local function toolEntry(st: any, actions: any, key: string, entry: any): dom.VNode
    local text = tostring(entry.text or "")
    local call, result = string.match(text, "^([^\n]*)\n(.*)$")
    local isOpen = st.openRows[key] == true
    local failed = entry.ok == false
    local kids: { dom.VNode } = {
        h("button", key .. "-b", {
            class = "tr-tool-btn",
            attrs = { ["aria-expanded"] = if isOpen then "true" else "false", title = call or text },
            on = { click = function(u)
                st.openRows[key] = not isOpen
                actions.redraw(u)
            end },
        }, {
            h("span", key .. "-c", { class = if isOpen then "tr-chev is-open" else "tr-chev", icon = "chev-r" }),
            h("span", key .. "-n", { class = "step-tool", text = tostring(entry.tool or "tool") }),
            h("span", key .. "-s", { class = "tr-call", text = call or text }),
            h("span", key .. "-f", { class = "tr-failed", text = if failed then "Failed" else "" }),
        }),
    }
    if isOpen then
        table.insert(kids, h("pre", key .. "-r", { class = "pre-box", text = if result and result ~= "" then result else "No result was recorded." }))
    end

    return h("div", key, { class = if failed then "tr-tool is-failed" else "tr-tool" }, kids)
end

local function transcriptEls(st: any, actions: any, run: any, transcript: any): { dom.VNode }
    local entries = if type(transcript.entries) == "table" then transcript.entries else {}
    local rows: { dom.VNode } = {}
    if #entries == 0 then
        return { U.emptyEl("ri-notrans", "Nothing said yet", "The conversation of this agent appears here.") }
    end

    local total = tonumber(transcript.total) or #entries
    if transcript.truncated then
        table.insert(rows, quietLine("ri-cut", string.format("Showing the last %d of %d entries.", #entries, total), U.buttonEl({ key = "ri-openfile", label = "Open file", onClick = function(u)
            u.send("open_path", "click", tostring(transcript.file))
        end })))
    end

    local offset = total - #entries
    for index, entry in entries do
        local key = "ri-tr-" .. tostring(run.id) .. "-" .. tostring(offset + index)
        local text = tostring(entry.text or "")
        if entry.role == "tool" then
            table.insert(rows, toolEntry(st, actions, key, entry))
        elseif entry.role == "user" then
            local kids = longText(st, actions, key, "tr-text", text)
            table.insert(kids, 1, h("div", key .. "-h", { class = "tr-who", text = if offset + index == 1 then "Task" else "Message to the agent" }))
            table.insert(rows, h("div", key, { class = "tr-user" }, kids))
        else
            table.insert(rows, h("div", key, { class = if entry.ok == false then "tr-agent is-failed" else "tr-agent" }, longText(st, actions, key, "tr-text", text)))
        end
    end

    return rows
end

local function changesEls(model: any, run: any, changes: any): { dom.VNode }
    local files = if type(changes.files) == "table" then changes.files else {}
    local note = tostring(changes.note or "")
    if #files == 0 then
        local detail = if note ~= "" then note elseif run.status == "running" then "Changed files appear here while the agent works." else "This agent changed no files."
        return { U.emptyEl("ri-nochanges", "No changed files", detail) }
    end

    local rows: { dom.VNode } = {}
    if note ~= "" and type(run.worktree) ~= "table" then
        table.insert(rows, h("div", "ri-chnote", { class = "run-hint", text = note }))
    end

    local list: { dom.VNode } = {}
    for index, file in files do
        local key = "ri-file-" .. tostring(index)
        local status = FILE_STATUS[tostring(file.status)] or FILE_STATUS.modified
        table.insert(list, h("div", key, { class = "file-line" }, {
            h("span", key .. "-s", { class = "file-status " .. status.class, text = status.word }),
            h("span", key .. "-p", { class = "file-path", text = tostring(file.path), attrs = { title = tostring(file.path) } }),
            h("span", key .. "-a", { class = "file-num t-ok", text = "+" .. tostring(file.additions or 0) }),
            h("span", key .. "-d", { class = "file-num t-bad", text = "−" .. tostring(file.deletions or 0) }),
        }))
    end

    table.insert(rows, h("div", "ri-files", { class = "file-list" }, list))
    if model.nativeLeaves and model.nativeLeaves.runDiff then
        table.insert(rows, h("div", "ri-diff", { class = "run-leaf", embed = { kind = "native", source = "runDiff" } }))
    end

    if changes.truncated then
        table.insert(rows, h("div", "ri-chcut", { class = "run-hint", text = "The diff is too long to show in full. The file list above is complete." }))
    end

    return rows
end

local function promptEls(actions: any, prompt: any): { dom.VNode }
    local text = tostring(prompt.prompt or "")
    return {
        quietLine("ri-prhead", "The full prompt of this run.", U.buttonEl({ key = "ri-prcopy", label = "Copy", onClick = function(u) actions.copyText(u, text) end })),
        h("pre", "ri-prompt", { class = "pre-box", text = text }),
    }
end

local function outputEls(model: any, run: any): { dom.VNode }
    local hasLeaf = model.nativeLeaves and model.nativeLeaves.runOutput and type(model.runDetail) == "table" and model.runDetail.id == run.id
    if not hasLeaf then
        local detail = if run.status == "running" then "The latest text of this agent appears here." else "This agent ended without an answer. The transcript shows what it did."
        return { U.emptyEl("ri-noout", "No output", detail) }
    end

    local rows: { dom.VNode } = {}
    if run.status == "running" then
        table.insert(rows, h("div", "ri-outhint", { class = "run-hint", text = "Still working. This is its latest text." }))
    end

    table.insert(rows, h("div", "ri-out", { class = "run-leaf", embed = { kind = "native", source = "runOutput" } }))
    return rows
end

local function loadedEls(st: any, model: any, actions: any, run: any, tab: string): { dom.VNode }
    local view = if type(model.runView) == "table" and model.runView.id == run.id then model.runView else nil
    local part = if view then view[tab] else nil
    if type(part) == "table" then
        if tab == "transcript" then
            return transcriptEls(st, actions, run, part)
        elseif tab == "changes" then
            return changesEls(model, run, part)
        end

        return promptEls(actions, part)
    end

    if tab == "transcript" and run.hasTranscript == false then
        local detail = if run.status == "running" then "The agent is starting. Its conversation appears here in a moment." else "No conversation was kept for this run."
        return { U.emptyEl("ri-notrans", "No transcript", detail) }
    end

    if view and view.error and not view.loading then
        return { U.noticeEl("ri-loadbad", "bad", "This could not be loaded", tostring(view.error), {
            { key = "ri-reload", label = "Try again", onClick = function(u) actions.reloadRunView(u) end },
        }) }
    end

    return { U.loadingEl("ri-loading", "Loading the " .. tab .. "…") }
end

local function withoutNewline(ev: PaneEvent): string
    local text = ev.value or ""
    local caret = ev.caret or #text
    if string.sub(text, caret, caret) == "\n" then
        return string.sub(text, 1, caret - 1) .. string.sub(text, caret + 1)
    end

    return text
end

local function composerEl(st: any, actions: any, id: string, placeholder: string, send: (PaneUI, string, U.OnAnswer) -> ()): dom.VNode
    local draftKey = "msg:" .. id
    local message = st.messages[id] or { stamp = 1 }
    st.messages[id] = message
    local function submit(u: PaneUI, text: string)
        st.setDraft(draftKey, text)
        message.stamp += 1
        if U.trim(text) == "" then
            st.setDraft(draftKey, "")
        elseif not message.sending then
            message.sending = true
            message.problem = nil
            send(u, text, function(_ui, answer)
                message.sending = false
                if not answer.ok then
                    message.problem = answer.message
                elseif st.draft(draftKey, "") == text then
                    st.setDraft(draftKey, "")
                    message.stamp += 1
                end
            end)
        end

        actions.redraw(u)
    end

    local row = h("div", "ri-msg", { class = "run-msg" }, {
        h("textarea", "ri-msg-i-" .. id, {
            class = "textarea run-msg-in",
            field = st.draft(draftKey, ""),
            fieldStamp = message.stamp,
            attrs = { placeholder = placeholder, ["aria-label"] = placeholder, rows = "1" },
            on = {
                keydown = function(_u, ev)
                    st.msgEnter = ev.value == "Enter" and not ev.shift
                end,
                input = function(u, ev)
                    if st.msgEnter then
                        st.msgEnter = false
                        submit(u, withoutNewline(ev))
                        return
                    end

                    st.setDraft(draftKey, ev.value or "")
                end,
            },
        }),
        U.buttonEl({ key = "ri-msg-send", label = if message.sending then "Sending" else "Send", disabled = message.sending, title = "Enter sends, Shift+Enter starts a new line", onClick = function(u)
            submit(u, st.draft(draftKey, ""))
        end }),
    })
    if not message.problem then
        return h("div", "ri-msg-box", { class = "run-msg-box" }, { row })
    end

    return h("div", "ri-msg-box", { class = "run-msg-box" }, {
        h("div", "ri-msg-bad", { class = "run-msg-bad", text = "Not sent. " .. message.problem, attrs = { role = "alert" } }),
        row,
    })
end

local function runComposer(st: any, snap: any, actions: any, run: any): dom.VNode
    local id = tostring(run.id)
    return composerEl(st, actions, id, "Message " .. M.runName(run), function(u, text, onAnswer)
        actions.callToolWithText(u, "ai_hub_message_run", { id = id, project = projectOf(snap) }, "text", text, onAnswer)
    end)
end

local function renderPane(st: any, actions: any, agent: any): { dom.VNode }
    local pane = tostring(agent.pane)
    local isWorking = agent.state == "working" or agent.busy == true
    local isWaiting = agent.state == "waiting_input"
    local label = tostring(agent.label or "")
    local facts: { dom.VNode } = {}
    if agent.model and agent.model ~= "" then
        table.insert(facts, factEl("ri-model", "Model", tostring(agent.model)))
    end

    if agent.tabName and agent.tabName ~= "" then
        table.insert(facts, factEl("ri-tab", "Tab", tostring(agent.tabName)))
    end

    if agent.cwd and agent.cwd ~= "" then
        table.insert(facts, factEl("ri-cwd", "Folder", tostring(agent.cwd)))
    end

    local buttons = { U.buttonEl({ key = "ri-focus", label = "Focus in Tern", onClick = function(u) u.send("focus_pane", "click", pane) end }) }
    if isWorking then
        table.insert(buttons, U.buttonEl({ key = "ri-interrupt", label = "Interrupt", tone = "danger", title = "Stop what it is doing now. The agent stays open.", onClick = function(u) u.send("interrupt_pane", "click", pane) end }))
    end

    local word = if isWorking then "Working" elseif isWaiting then "Needs your input" else "Idle"
    local wordClass = if isWorking then "t-live" elseif isWaiting then "t-warn" else "t-dim"
    local message = tostring(agent.lastMessage or "")
    local body = if message ~= ""
        then { h("div", "ri-lastl", { class = "run-hint", text = "Its last message" }), h("div", "ri-last", { class = "tr-text", text = message }) }
        else { U.emptyEl("ri-nolast", "No message yet", "This agent runs in its own Tern pane. Focus it to follow along.") }
    return {
        headEl(if label ~= "" then label else tostring(agent.command or "Agent"), word, wordClass, "in a Tern pane", facts, buttons, st, actions),
        h("div", "ri-body-pane-" .. pane, { class = "run-body" }, body),
        composerEl(st, actions, "pane-" .. pane, "Message " .. (if label ~= "" then label else "this agent"), function(u, text, onAnswer)
            actions.sendText(u, { kind = "message_agent", pane = agent.pane }, text, onAnswer)
        end),
    }
end

local function renderRun(st: any, snap: any, model: any, actions: any, run: any): { dom.VNode }
    local tab = st.inspTab
    local tabButtons: { dom.VNode } = {}
    for _, entry in TABS do
        table.insert(tabButtons, h("button", "ri-tab-" .. entry.id, {
            class = if tab == entry.id then "seg-btn is-active" else "seg-btn",
            text = entry.label,
            attrs = { role = "tab", ["aria-selected"] = if tab == entry.id then "true" else "false" },
            on = { click = function(u) actions.setInspTab(u, entry.id) end },
        }))
    end

    local body = if tab == "timeline" then timelineEls(run) elseif tab == "output" then outputEls(model, run) else loadedEls(st, model, actions, run, tab)
    local nodes: { dom.VNode } = { runHead(st, snap, actions, run) }
    local events = eventEls(st, snap, actions, run)
    if #events > 0 then
        table.insert(nodes, h("div", "ri-events", { class = "run-events" }, events))
    end

    table.insert(nodes, h("div", "ri-tabs", { class = "run-tabs", attrs = { role = "tablist" } }, tabButtons))
    table.insert(nodes, h("div", "ri-body-" .. tab .. "-" .. tostring(run.id), { class = "run-body is-" .. tab, follow = tab == "transcript" }, body))
    if run.canMessage then
        table.insert(nodes, runComposer(st, snap, actions, run))
    end

    return nodes
end

function M.render(st: any, snap: any, model: any, actions: any): dom.VNode
    st.openRows = st.openRows or {}
    st.messages = st.messages or {}

    local kids: { dom.VNode }? = nil
    if st.selectedTernPane ~= nil then
        for _, agent in model.ternAgents do
            if tostring(agent.pane) == tostring(st.selectedTernPane) then
                kids = renderPane(st, actions, agent)
            end
        end
    else
        local summary = M.findRun(snap, st.selectedRunId)
        local isLoaded = type(model.runDetail) == "table" and tostring(model.runDetail.id) == st.selectedRunId
        local run = if summary and isLoaded then model.runDetail else summary
        if run then
            kids = renderRun(st, snap, model, actions, run)
        end
    end

    return h("div", "sw-insp", { class = "inspector run-insp" }, kids or { U.emptyEl("ri-none", "No agent selected", "Pick an agent to see its timeline, transcript and changes.") })
end

return M
