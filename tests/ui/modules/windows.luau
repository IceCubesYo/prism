local load = ...

local now = 0
local windows = load({
    now = function()
        return now
    end,
    json = tern.json,
})

local function message(client: number, data: any): any
    local ev = { client = client, data = data, answers = {} }
    function ev.reply(_self: any, value: any)
        table.insert(ev.answers, value)
    end

    return ev
end

local function open(client: number, project: string, meta: any): any
    windows.update(message(client, { project = project, panes = { ["7"] = meta } }))
    local ev = message(client, {})
    windows.listen(ev)
    return ev
end

local left = open(1, "/left", { visible = false, focused = false })
local right = open(2, "/right", { visible = true, focused = true })
assert(windows.isVisible(7), "a pane shown in one of two windows is visible")

assert(windows.post(7, 1, "zoom", "7"), "the sending window takes the request")
assert(#left.answers == 1 and left.answers[1].requests[1].action == "zoom", "the request reaches the sender")
assert(#right.answers == 0, "the other window does not run it")

assert(windows.post(7, nil, "park", "7"), "a request without a sender is taken")
assert(#right.answers == 1 and right.answers[1].requests[1].action == "park", "it goes to the window showing the pane")

local seq = right.answers[1].requests[1].seq
local repeated = message(2, { after = seq - 1 })
windows.listen(repeated)
assert(#repeated.answers == 1 and repeated.answers[1].requests[1].seq == seq, "an answer that got lost is sent again")

local settled = message(2, { after = seq })
windows.listen(settled)
assert(#settled.answers == 0, "a confirmed request is not sent again")

local window = windows.owner(7)
windows.publish(window, { project = "/right", summary = { activeRuns = 1 } })
assert(#settled.answers == 1 and settled.answers[1].status.summary.activeRuns == 1, "a changed status is pushed")
local informed = message(2, { after = seq, have = settled.answers[1].version })
windows.listen(informed)
windows.publish(window, { project = "/right", summary = { activeRuns = 1 } })
assert(#informed.answers == 0, "an unchanged status is not pushed")

local stranger = message(3, {})
windows.listen(stranger)
assert(stranger.answers[1].resync, "an unknown window is asked to report first")

now += 200000
assert(#windows.alive() == 0, "windows that stopped listening are forgotten")
assert(not windows.post(7, 2, "zoom", "7"), "nobody is left to take a request")
