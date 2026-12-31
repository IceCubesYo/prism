export type EngineStatus = { state: "starting" | "ready" | "failed", error: string?, hint: string? }
export type Reply = (ok: boolean, data: any, message: string?) -> ()
export type Client = {
    status: EngineStatus,
    start: () -> (),
    restart: () -> (),
    stop: () -> (),
    request: (message: { [string]: any }, reply: Reply, timeoutMs: number?) -> (),
}

type Failure = { error: string, hint: string, final: boolean? }
type Deadline = { cancel: () -> () }
type Request = { id: number, message: { [string]: any }, reply: Reply, timeoutMs: number, deadline: Deadline? }
type Link = { child: Child?, ready: boolean, probing: boolean, errorLines: { string } }

local M = {}

local START_TIMEOUT_MS = 15000
local ANSWER_TIMEOUT_MS = 45000
local PROBE_TIMEOUT_MS = 10000
local STABLE_MS = 60000
local MAX_ATTEMPTS = 5
local MIN_NODE_MAJOR = 20
local INSTALL_HINT = "Install Node 20 or newer, or set AI_ORCHESTRATOR_NODE to its path, then press Try again."
local RETRY_HINT = "Press Try again. If it happens again, reinstall Prism."

local function afterRealTime(ms: number, action: () -> ()): Deadline
    local startedAt = os.clock()
    local timer: TimerHandle
    local function arm(delay: number)
        timer = tern.timer(delay, function()
            local left = ms - (os.clock() - startedAt) * 1000
            if left > 1 then
                arm(left)
            else
                action()
            end
        end)
    end
    arm(ms)
    return {
        cancel = function()
            timer:cancel()
        end,
    }
end

local function nodeOverride(): string?
    local override = tern.getenv("AI_ORCHESTRATOR_NODE")
    return if override and override ~= "" then override else nil
end

local function nodeMissing(): Failure
    local override = nodeOverride()
    if override then
        return { error = "Node.js was not found at " .. override, hint = "AI_ORCHESTRATOR_NODE points there. Set it to Node 20 or newer, or remove it, then restart Tern.", final = true }
    end

    return { error = "Node.js was not found", hint = INSTALL_HINT, final = true }
end

local function lastErrorLine(lines: { string }): string
    for index = #lines, 1, -1 do
        if string.find(lines[index], "Error", 1, true) and not string.find(lines[index], "^%s+at ") then
            return lines[index]
        end
    end

    return ""
end

local function lastLine(lines: { string }): string
    for index = #lines, 1, -1 do
        if not string.find(lines[index], "^Node%.js v") and not string.find(lines[index], "^%s+at ") then
            return lines[index]
        end
    end

    return ""
end

local function describe(sentence: string, detail: string): string
    return if detail == "" then sentence else sentence .. ": " .. string.sub(detail, 1, 300)
end

function M.new(script: string, onStatus: (EngineStatus) -> (), onChanged: ({ string }) -> ()): Client
    local client = { status = { state = "starting" } :: EngineStatus } :: Client
    local link: Link? = nil
    local waiting: { [number]: Request } = {}
    local queue: { Request } = {}
    local nextId = 0
    local attempts = 0
    local readyAt = 0
    local stopped = false
    local startDeadline: Deadline? = nil
    local retryTimer: TimerHandle? = nil
    local spawnEngine: () -> ()
    local fail: (Failure) -> ()

    local function setStatus(state: "starting" | "ready" | "failed", failure: Failure?)
        client.status = { state = state, error = if failure then failure.error else nil, hint = if failure then failure.hint else nil }
        onStatus(client.status)
    end

    local function rejectWaiting(reason: string)
        local lost = waiting
        waiting = {}
        for _, request in lost do
            if request.deadline then
                request.deadline.cancel()
            end

            request.reply(false, nil, reason)
        end
    end

    local function rejectQueue(reason: string)
        local lost = queue
        queue = {}
        for _, request in lost do
            request.reply(false, nil, reason)
        end
    end

    local function dropLink()
        local old = link
        link = nil
        if startDeadline then
            startDeadline.cancel()
            startDeadline = nil
        end

        if old and old.child then
            local child = old.child :: Child
            pcall(function()
                child:close_stdin()
                child:kill()
            end)
        end
    end

    local transmit: (Link, Request) -> ()

    local function probe(current: Link)
        current.probing = true
        nextId += 1
        local reply: Reply = function(ok)
            current.probing = false
            if link == current and not ok then
                fail({ error = "The Prism engine stopped answering", hint = "Press Try again to start it again." })
            end
        end
        transmit(current, { id = nextId, message = { op = "ping" }, reply = reply, timeoutMs = PROBE_TIMEOUT_MS })
    end

    transmit = function(current: Link, request: Request)
        local payload = table.clone(request.message)
        payload.id = request.id
        waiting[request.id] = request
        request.deadline = afterRealTime(request.timeoutMs, function()
            if waiting[request.id] ~= request then
                return
            end

            waiting[request.id] = nil
            request.reply(false, nil, "The Prism engine did not answer within " .. tostring(request.timeoutMs // 1000) .. " seconds")
            if link == current and not current.probing then
                probe(current)
            end
        end)
        local child = current.child :: Child
        local written = pcall(function()
            child:write(tern.json.encode(payload) .. "\n")
        end)
        if not written and waiting[request.id] == request then
            waiting[request.id] = nil
            if request.deadline then
                request.deadline.cancel()
            end

            request.reply(false, nil, "The Prism engine stopped before it could answer")
        end
    end

    fail = function(failure: Failure)
        if link and link.ready and tern.now() - readyAt >= STABLE_MS then
            attempts = 0
        end

        dropLink()
        tern.log.warn("Prism engine:", failure.error)
        local silent = attempts == 0
        local retry = not failure.final and attempts < MAX_ATTEMPTS
        if silent and retry then
            setStatus("starting")
        else
            setStatus("failed", failure)
            rejectQueue(failure.error)
        end

        rejectWaiting(failure.error)
        if retry and link == nil and retryTimer == nil then
            local delay = math.min(8000, 500 * 2 ^ attempts)
            retryTimer = tern.timer(delay, function()
                retryTimer = nil
                spawnEngine()
            end)
        end
    end

    local function diagnoseStart(current: Link)
        if startDeadline then
            startDeadline.cancel()
            startDeadline = nil
        end

        local function conclude(status: number, output: string)
            if link ~= current then
                return
            end

            local version = string.match(output, "v(%d+%.%d+%.%d+)")
            local major = if version then tonumber(string.match(version, "^%d+")) else nil
            if status ~= 0 or not major then
                fail(nodeMissing())
            elseif major < MIN_NODE_MAJOR then
                fail({ error = "Node.js " .. tostring(version) .. " is too old for Prism", hint = INSTALL_HINT, final = true })
            else
                local detail = lastErrorLine(current.errorLines)
                fail({ error = describe("The Prism engine stopped while starting", if detail ~= "" then detail else lastLine(current.errorLines)), hint = RETRY_HINT })
            end
        end
        local started = pcall(tern.process.run, { nodeOverride() or "node", "--version" }, { timeout_ms = 5000 }, function(result: ProcessResult)
            conclude(result.status, result.stdout)
        end)
        if not started then
            conclude(-1, "")
        end
    end

    local function becomeReady(current: Link)
        current.ready = true
        readyAt = tern.now()
        if startDeadline then
            startDeadline.cancel()
            startDeadline = nil
        end

        setStatus("ready")
        local held = queue
        queue = {}
        for _, request in held do
            transmit(current, request)
        end
    end

    local function receive(current: Link, line: string)
        local decoded, message = pcall(tern.json.decode, line)
        if not decoded or type(message) ~= "table" then
            return
        end

        if message.ready then
            becomeReady(current)
            return
        end

        if message.event == "changed" then
            onChanged(if type(message.areas) == "table" then message.areas else {})
            return
        end

        local request = waiting[tonumber(message.id) or 0]
        if not request then
            return
        end

        waiting[request.id] = nil
        if request.deadline then
            request.deadline.cancel()
        end

        request.reply(message.ok == true, message.data, message.error or message.text)
    end

    spawnEngine = function()
        if stopped or link then
            return
        end

        attempts += 1
        if not tern.fs.exists(script) then
            fail({ error = "The Prism engine file is missing", hint = "Reinstall Prism, then press Try again.", final = true })
            return
        end

        local current: Link = { child = nil, ready = false, probing = false, errorLines = {} }
        link = current
        local spawned, child = pcall(tern.process.spawn, { nodeOverride() or "node", script }, {
            cwd = tern.getenv("USERPROFILE") or tern.getenv("HOME"),
            split = "lines",
            stdout = function(line: string)
                if link == current then
                    receive(current, line)
                end
            end,
            stderr = function(line: string)
                tern.log.debug("hub-rpc:", line)
                if string.find(line, "%S") then
                    table.insert(current.errorLines, line)
                    if #current.errorLines > 40 then
                        table.remove(current.errorLines, 1)
                    end
                end
            end,
            exit = function()
                if link ~= current then
                    return
                end

                if not current.ready then
                    diagnoseStart(current)
                    return
                end

                fail({ error = describe("The Prism engine stopped unexpectedly", lastErrorLine(current.errorLines)), hint = RETRY_HINT })
            end,
        })
        if not spawned then
            diagnoseStart(current)
            return
        end

        current.child = child
        startDeadline = afterRealTime(START_TIMEOUT_MS, function()
            startDeadline = nil
            if link == current and not current.ready then
                fail({ error = "The Prism engine did not start within 15 seconds", hint = RETRY_HINT })
            end
        end)
    end

    function client.start()
        spawnEngine()
    end

    function client.restart()
        if retryTimer then
            retryTimer:cancel()
            retryTimer = nil
        end

        dropLink()
        attempts = 0
        setStatus("starting")
        rejectWaiting("The Prism engine was restarted")
        spawnEngine()
    end

    function client.stop()
        stopped = true
        if retryTimer then
            retryTimer:cancel()
            retryTimer = nil
        end

        dropLink()
        rejectWaiting("Prism is reloading")
        rejectQueue("Prism is reloading")
    end

    function client.request(message: { [string]: any }, reply: Reply, timeoutMs: number?)
        if stopped or client.status.state == "failed" then
            reply(false, nil, client.status.error or "Prism is reloading")
            return
        end

        nextId += 1
        local request: Request = { id = nextId, message = message, reply = reply, timeoutMs = timeoutMs or ANSWER_TIMEOUT_MS }
        if link and link.ready then
            transmit(link, request)
        else
            table.insert(queue, request)
        end
    end

    return client
end

return M
