export type PaneRequest = { seq: number, at: number, pane: number, action: string, payload: any }
export type WindowState = {
    id: string,
    listener: HostMessage?,
    seenAt: number,
    updatedAt: number,
    project: string?,
    panes: { [string]: any },
    agents: { any },
    keybinds: { any },
    disasm: { [string]: any },
    requests: { PaneRequest },
    status: any,
    statusText: string,
    version: number,
    have: number,
}

local M = {}

local LISTEN_MS = 125000
local GAP_MS = 40000
local REQUEST_LIFETIME_MS = 10000

local windows: { [string]: WindowState } = {}
local lastSeq = os.time() * 1000

local function nextSeq(): number
    lastSeq += 1
    return lastSeq
end

local function windowId(ev: HostMessage): string
    return if ev.client then tostring(ev.client) else "key:" .. tostring(ev.data.window or "")
end

local function touch(ev: HostMessage): WindowState
    local id = windowId(ev)
    local window = windows[id]
    if not window then
        window = { id = id, listener = nil, seenAt = 0, updatedAt = 0, project = nil, panes = {}, agents = {}, keybinds = {}, disasm = {}, requests = {}, status = nil, statusText = "", version = 0, have = 0 }
        windows[id] = window
    end

    window.seenAt = tern.now()
    return window
end

local function isAlive(window: WindowState): boolean
    return tern.now() - window.seenAt < (if window.listener then LISTEN_MS else GAP_MS)
end

local function flush(window: WindowState)
    local listener = window.listener
    if not listener then
        return
    end

    local now = tern.now()
    local due: { PaneRequest } = {}
    for _, request in window.requests do
        if now - request.at < REQUEST_LIFETIME_MS then
            table.insert(due, request)
        end
    end

    window.requests = due
    local statusChanged = window.status ~= nil and window.have ~= window.version
    if #due == 0 and not statusChanged and window.project ~= nil then
        return
    end

    window.listener = nil
    window.seenAt = now
    listener:reply({
        requests = tern.json.array(due),
        status = if statusChanged then window.status else nil,
        version = if statusChanged then window.version else nil,
        resync = window.project == nil,
    })
end

function M.listen(ev: HostMessage)
    local window = touch(ev)
    local after = tonumber(ev.data.after)
    local kept: { PaneRequest } = {}
    if after then
        for _, request in window.requests do
            if request.seq > after then
                table.insert(kept, request)
            end
        end
    end

    window.requests = kept
    window.have = tonumber(ev.data.have) or 0
    window.listener = ev
    flush(window)
end

function M.update(ev: HostMessage): WindowState
    local window = touch(ev)
    local data = ev.data
    window.updatedAt = tern.now()
    if type(data.project) == "string" then
        window.project = data.project
    end

    if type(data.panes) == "table" then
        window.panes = data.panes
    end

    if type(data.agents) == "table" then
        window.agents = data.agents
    end

    if type(data.keybinds) == "table" then
        window.keybinds = data.keybinds
    end

    if type(data.disasm) == "table" then
        window.disasm = data.disasm
    end

    return window
end

function M.alive(): { WindowState }
    local found: { WindowState } = {}
    for id, window in windows do
        if isAlive(window) then
            table.insert(found, window)
        else
            windows[id] = nil
        end
    end

    return found
end

function M.owner(pane: number): WindowState?
    local key = tostring(pane)
    local best: WindowState? = nil
    local bestRank = -1
    for _, window in M.alive() do
        local meta = window.panes[key]
        if meta then
            local rank = (if meta.visible then 2 else 0) + (if meta.focused then 1 else 0)
            if rank > bestRank or (rank == bestRank and best and window.updatedAt > best.updatedAt) then
                best = window
                bestRank = rank
            end
        end
    end

    return best
end

function M.isVisible(pane: number): boolean
    local owner = M.owner(pane)
    if owner then
        return owner.panes[tostring(pane)].visible == true
    end

    return next(M.alive()) ~= nil
end

function M.post(pane: number, client: number?, action: string, payload: any): boolean
    local sender = if client then windows[tostring(client)] else nil
    local target = if sender and isAlive(sender) then sender else M.owner(pane)
    if not target then
        return false
    end

    table.insert(target.requests, { seq = nextSeq(), at = tern.now(), pane = pane, action = action, payload = payload })
    flush(target)
    return true
end

function M.publish(window: WindowState, status: any)
    local text = tern.json.encode(status)
    if text == window.statusText then
        return
    end

    window.status = status
    window.statusText = text
    window.version = nextSeq()
    flush(window)
end

return M
