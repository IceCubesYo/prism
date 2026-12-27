local load = ...

type Child = { alive: boolean, options: any, sent: { any } }

local clock = 0
local timers: { any } = {}
local children: { Child } = {}
local nodeVersion: string? = "v22.1.0"
local override: string? = nil
local scriptExists = true

local function timer(ms: number, action: () -> ()): any
    local entry = { at = clock + ms, action = action, live = true }
    table.insert(timers, entry)
    return {
        cancel = function()
            entry.live = false
        end,
    }
end

local function advance(ms: number)
    local target = clock + ms
    while true do
        local due: any = nil
        for _, entry in timers do
            if entry.live and entry.at <= target and (due == nil or entry.at < due.at) then
                due = entry
            end
        end

        if not due then
            break
        end

        clock = math.max(clock, due.at)
        due.live = false
        due.action()
    end

    clock = target
end

local fake = {
    timer = timer,
    json = tern.json,
    log = { debug = function() end, warn = function() end },
    plugin = { dir = "/plugin" },
    now = function()
        return clock
    end,
    getenv = function()
        return override
    end,
    fs = {
        exists = function()
            return scriptExists
        end,
    },
    process = {
        run = function(_argv: any, _options: any, done: (any) -> ())
            if not nodeVersion then
                error("not found")
            end

            done({ status = 0, stdout = nodeVersion .. "\n" })
        end,
        spawn = function(_argv: any, options: any): any
            if not nodeVersion then
                error("not found")
            end

            local child: any = { alive = true, options = options, sent = {} }
            function child.write(_self: any, text: string)
                table.insert(child.sent, tern.json.decode(text))
            end

            function child.close_stdin() end

            function child.kill()
                child.alive = false
            end

            table.insert(children, child)
            return child
        end,
    },
}
local rpc = load(fake, {
    clock = function()
        return clock / 1000
    end,
})

local areasSeen = 0
local function connect(): any
    children = {}
    timers = {}
    local client = rpc.new("/plugin/engine.mjs", function() end, function()
        areasSeen += 1
    end)
    client.start()
    return client
end

local function newest(): any
    return children[#children]
end

local function say(child: any, message: any)
    child.options.stdout(tern.json.encode(message))
end

local function crash(child: any, line: string)
    child.alive = false
    child.options.stderr(line)
    child.options.exit({ status = 1 })
end

local function ask(client: any): any
    local answer: any = { count = 0 }
    client.request({ op = "state" }, function(ok, data, message)
        answer.count += 1
        answer.ok = ok
        answer.data = data
        answer.message = message
    end)
    return answer
end

local function has(text: any, words: string): boolean
    return string.find(tostring(text), words, 1, true) ~= nil
end

local client = connect()
local early = ask(client)
assert(client.status.state == "starting" and early.count == 0, "requests wait while the engine starts")
say(newest(), { ready = true })
assert(client.status.state == "ready" and #newest().sent == 1, "waiting requests go out when it is ready")
say(newest(), { id = newest().sent[1].id, ok = true, data = 5 })
assert(early.ok and early.data == 5 and early.count == 1, "an answer reaches its request once")
say(newest(), { event = "changed", areas = { "vault" } })
assert(areasSeen == 1, "changes are passed on")

local first = newest()
local lost = ask(client)
client.restart()
assert(not first.alive and lost.count == 1 and not lost.ok, "a restart stops the old engine and answers its requests")
say(first, { ready = true })
first.options.exit({ status = 0 })
assert(client.status.state == "starting" and #children == 2, "the old engine cannot touch the new one")

client = connect()
local held = ask(client)
crash(newest(), "TypeError: broken engine")
assert(client.status.state == "failed" and has(client.status.error, "TypeError: broken engine"), "a crash at start shows its error")
assert(held.count == 1 and not held.ok and ask(client).count == 1, "requests are answered after a failure")
for _ = 1, 10 do
    advance(10000)
    if newest().alive then
        crash(newest(), "TypeError: broken engine")
    end
end

assert(#children == 5, "retries stop after 5 attempts, got " .. tostring(#children))
client.restart()
say(newest(), { ready = true })
assert(#children == 6 and client.status.state == "ready", "Try again starts over")

advance(70000)
crash(newest(), "Error: later")
assert(client.status.state == "starting" and client.status.error == nil, "one crash after a stable run restarts quietly")
advance(1000)
say(newest(), { ready = true })
assert(client.status.state == "ready", "and recovers")

client = connect()
advance(16000)
assert(client.status.state == "failed" and has(client.status.error, "15 seconds") and not children[1].alive, "a silent start fails after 15 seconds")

client = connect()
say(newest(), { ready = true })
local slow = ask(client)
advance(46000)
assert(slow.count == 1 and client.status.state == "ready", "a slow request gives up without failing the engine")
say(newest(), { id = newest().sent[2].id, ok = true })
advance(20000)
assert(client.status.state == "ready", "an engine that answers the probe stays")
ask(client)
advance(57000)
assert(has(client.status.error, "stopped answering") or client.status.state == "starting", "an engine that ignores the probe is replaced")
assert(not children[1].alive, "and stopped")

nodeVersion = "v18.4.0"
client = connect()
crash(newest(), "SyntaxError: unexpected token")
advance(60000)
assert(has(client.status.error, "18.4.0 is too old") and #children == 1, "an old Node is named and not retried")

nodeVersion = nil
client = connect()
assert(client.status.error == "Node.js was not found" and has(client.status.hint, "Install Node 20 or newer"), "a missing Node is named")
override = "/custom/node"
client = connect()
assert(has(client.status.error, "/custom/node") and has(client.status.hint, "AI_ORCHESTRATOR_NODE"), "a wrong AI_ORCHESTRATOR_NODE is named")

nodeVersion = "v22.1.0"
override = nil
scriptExists = false
client = connect()
assert(has(client.status.error, "engine file is missing") and #children == 0, "a missing engine file is named")
