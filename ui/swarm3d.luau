local inspector = require("run_inspector")

local M = {}

local TAU = math.pi * 2
local CANVAS_W = 2400
local CANVAS_H = 1600
local CX = CANVAS_W * 0.5
local CY = CANVAS_H * 0.5 - 12
local FLOOR_Y = -105
local ORCH_Y = 20
local R_SWARM = 135
local Y_SWARM = 48
local R_AGENT = 225
local R_OUT = 325
local Y_OUT = -30
local GRID_HALF = 420
local GRID_STEP = 70
local NEAR = 12
local DIST_MIN = 240
local DIST_MAX = 1150
local DEF_YAW = -0.58
local DEF_PITCH = 0.42
local DEF_DIST = 610

M.CANVAS_W = CANVAS_W
M.CANVAS_H = CANVAS_H
M.CX = CX
M.CY = CY

export type Cam = {
    yaw: number,
    pitch: number,
    dist: number,
    tx: number,
    ty: number,
    tz: number,
    targetYaw: number,
    targetPitch: number,
    targetDist: number,
    targetTx: number,
    targetTy: number,
    targetTz: number,
    autoOrbit: boolean,
    resting: boolean,
    pulsing: boolean,
    t: number,
    hoverId: string,
    selectedId: string,
    dragging: boolean,
    dragPan: boolean,
    dragMoved: boolean,
    startX: number,
    startY: number,
    lastX: number,
    lastY: number,
    positions: { [string]: { x: number, y: number, z: number } },
    hits: { { id: string, x: number, y: number, r: number, z: number, label: string, sub: string } },
}

function M.newCam(): Cam
    return {
        yaw = DEF_YAW,
        pitch = DEF_PITCH,
        dist = DEF_DIST,
        tx = 0,
        ty = -16,
        tz = 0,
        targetYaw = DEF_YAW,
        targetPitch = DEF_PITCH,
        targetDist = DEF_DIST,
        targetTx = 0,
        targetTy = -16,
        targetTz = 0,
        autoOrbit = true,
        resting = false,
        pulsing = false,
        t = 0,
        hoverId = "",
        selectedId = "",
        dragging = false,
        dragPan = false,
        dragMoved = false,
        startX = 0,
        startY = 0,
        lastX = 0,
        lastY = 0,
        positions = {},
        hits = {},
    }
end

function M.resetCam(cam: Cam)
    cam.targetYaw = DEF_YAW
    cam.targetPitch = DEF_PITCH
    cam.targetDist = DEF_DIST
    cam.targetTx = 0
    cam.targetTy = -16
    cam.targetTz = 0
    cam.autoOrbit = true
    cam.selectedId = ""
end

function M.setTopView(cam: Cam)
    cam.targetYaw = 0
    cam.targetPitch = 1.32
    cam.targetDist = 720
    cam.targetTx = 0
    cam.targetTy = -16
    cam.targetTz = 0
    cam.autoOrbit = false
end

function M.focusNode(cam: Cam, id: string): boolean
    cam.selectedId = id
    local pos = cam.positions and cam.positions[id]
    if not pos then
        return false
    end

    cam.targetTx = math.clamp(pos.x, -420, 420)
    cam.targetTy = math.clamp(pos.y - 6, -120, 140)
    cam.targetTz = math.clamp(pos.z, -420, 420)
    if id == "orch" then
        cam.targetDist = DEF_DIST
    else
        cam.targetDist = math.clamp(math.min(cam.targetDist, 430), DIST_MIN, 480)
    end

    cam.autoOrbit = false
    return true
end

function M.zoomBy(cam: Cam, factor: number)
    cam.targetDist = math.clamp(cam.targetDist / factor, DIST_MIN, DIST_MAX)
end

local function isEasing(cam: Cam): boolean
    local turn = math.max(math.abs(cam.targetYaw - cam.yaw), math.abs(cam.targetPitch - cam.pitch))
    local shift = math.max(math.abs(cam.targetDist - cam.dist), math.abs(cam.targetTx - cam.tx), math.abs(cam.targetTy - cam.ty), math.abs(cam.targetTz - cam.tz))
    return turn > 0.0008 or shift > 0.3
end

function M.frameMs(cam: Cam): number
    if cam.dragging or (cam.autoOrbit and not cam.resting) or isEasing(cam) then
        return 24
    end

    return if cam.pulsing then 80 else 0
end

function M.step(cam: Cam, dt: number)
    cam.t += dt
    if cam.autoOrbit and not cam.dragging and not cam.resting then
        cam.targetYaw += dt * 0.14
    end

    local k = 1 - math.pow(1 - 0.14, dt * 60)
    cam.yaw += (cam.targetYaw - cam.yaw) * k
    cam.pitch += (cam.targetPitch - cam.pitch) * k
    cam.dist += (cam.targetDist - cam.dist) * k
    cam.tx += (cam.targetTx - cam.tx) * k
    cam.ty += (cam.targetTy - cam.ty) * k
    cam.tz += (cam.targetTz - cam.tz) * k
end

function M.panBy(cam: Cam, dx: number, dy: number)
    local k = cam.dist / 640
    local sy, cy = math.sin(cam.targetYaw), math.cos(cam.targetYaw)
    cam.targetTx = math.clamp(cam.targetTx - cy * dx * k - sy * dy * k, -480, 480)
    cam.targetTz = math.clamp(cam.targetTz + sy * dx * k - cy * dy * k, -480, 480)
end

function M.hitTest(cam: Cam, px: number, py: number): string
    for _, h in cam.hits do
        local dx = h.x - px
        local dy = h.y - py
        if dx * dx + dy * dy <= h.r * h.r then
            return h.id
        end
    end

    return ""
end

local function fmt(n: number): string
    return tostring(math.floor(n * 100 + 0.5))
end

local function ellip(s: string, maxLen: number): string
    if #s <= maxLen then return s end
    return string.sub(s, 1, math.max(1, maxLen - 1)) .. "…"
end

local function shortModel(raw: any): string
    local s = tostring(raw or "")
    if s == "" then return "" end
    local slash = string.find(s, "/", 1, true)
    if slash then
        s = string.sub(s, slash + 1)
    end

    s = string.gsub(s, "^claude%-", "")
    return s
end

local function hash01(s: string): number
    local h = 5381
    for i = 1, #s do
        h = (h * 33 + string.byte(s, i)) % 1000003
    end

    return (h % 10000) / 10000
end

local function hexRgba(r: number, g: number, b: number, a: number): string
    local ai = math.clamp(math.floor(a * 255 + 0.5), 0, 255)
    return string.format("#%02x%02x%02x%02x", math.clamp(math.floor(r), 0, 255), math.clamp(math.floor(g), 0, 255), math.clamp(math.floor(b), 0, 255), ai)
end

local function toneRgb(tone: string): (number, number, number)
    if tone == "run" then
        return 168, 106, 244
    elseif tone == "ok" then
        return 62, 198, 138
    elseif tone == "accent" then
        return 76, 166, 232
    elseif tone == "warn" then
        return 240, 178, 78
    elseif tone == "err" then
        return 238, 102, 102
    elseif tone == "dim" then
        return 132, 142, 158
    elseif tone == "muted" then
        return 148, 158, 176
    end

    return 184, 194, 210
end

type Mesh = { v: { { number } }, f: { { number } }, e: { { number } } }

local function mkMesh(v: { { number } }, f: { { number } }): Mesh
    local seen: { [number]: boolean } = {}
    local e: { { number } } = {}
    for _, face in f do
        local n = #face
        for i = 1, n do
            local a = face[i]
            local b = face[if i < n then i + 1 else 1]
            local k = if a < b then (a * 64 + b) else (b * 64 + a)
            if not seen[k] then
                seen[k] = true
                table.insert(e, { a, b })
            end
        end
    end

    return { v = v, f = f, e = e }
end

local CUBE = mkMesh(
    { { -1, -1, -1 }, { 1, -1, -1 }, { 1, 1, -1 }, { -1, 1, -1 }, { -1, -1, 1 }, { 1, -1, 1 }, { 1, 1, 1 }, { -1, 1, 1 } },
    { { 1, 2, 3, 4 }, { 5, 8, 7, 6 }, { 1, 5, 6, 2 }, { 4, 3, 7, 8 }, { 1, 4, 8, 5 }, { 2, 6, 7, 3 } }
)

local OCTA = mkMesh(
    { { 1, 0, 0 }, { -1, 0, 0 }, { 0, 1, 0 }, { 0, -1, 0 }, { 0, 0, 1 }, { 0, 0, -1 } },
    { { 3, 1, 5 }, { 3, 5, 2 }, { 3, 2, 6 }, { 3, 6, 1 }, { 4, 5, 1 }, { 4, 2, 5 }, { 4, 6, 2 }, { 4, 1, 6 } }
)

local DIAMOND: Mesh = (function()
    local v: { { number } } = { { 0, 1.32, 0 }, { 0, -1.32, 0 } }
    for k = 0, 5 do
        local a = (k * TAU) / 6
        table.insert(v, { math.cos(a) * 0.9, 0, math.sin(a) * 0.9 })
    end

    local f: { { number } } = {}
    for k = 0, 5 do
        local n1 = 3 + k
        local n2 = 3 + ((k + 1) % 6)
        table.insert(f, { 1, n1, n2 })
        table.insert(f, { 2, n2, n1 })
    end

    return mkMesh(v, f)
end)()

local PRISM: Mesh = (function()
    local v: { { number } } = {}
    for k = 0, 5 do
        local a = (k * TAU) / 6
        table.insert(v, { math.cos(a), -0.44, math.sin(a) })
    end

    for k = 0, 5 do
        local a = (k * TAU) / 6
        table.insert(v, { math.cos(a), 0.44, math.sin(a) })
    end

    local f: { { number } } = { { 12, 11, 10, 9, 8, 7 }, { 1, 2, 3, 4, 5, 6 } }
    for k = 1, 6 do
        local nk = (k % 6) + 1
        table.insert(f, { k, nk, 6 + nk, 6 + k })
    end

    return mkMesh(v, f)
end)()

local Lx, Ly, Lz = 0.42, 0.78, 0.46

function M.buildCanvas(cam: Cam, runs: { any }, swarms: { any }, mcps: { any }, ternAgents: { any }, readyProviders: { any }, vaultName: string, noteCount: number): { { any } }
    local cy, sy = math.cos(cam.yaw), math.sin(cam.yaw)
    local cp, sp = math.cos(cam.pitch), math.sin(cam.pitch)
    local ex = cam.tx + cam.dist * cp * sy
    local ey = cam.ty + cam.dist * sp
    local ez = cam.tz + cam.dist * cp * cy
    local fx, fy, fz = cam.tx - ex, cam.ty - ey, cam.tz - ez
    local fl = math.sqrt(fx * fx + fy * fy + fz * fz)
    if fl < 1e-4 then fl = 1 end
    fx, fy, fz = fx / fl, fy / fl, fz / fl

    local rx, ry, rz = -fz, 0, fx
    local rl = math.sqrt(rx * rx + rz * rz)
    if rl < 1e-4 then rx, rz, rl = 1, 0, 1 end
    rx, rz = rx / rl, rz / rl

    local ux = ry * fz - rz * fy
    local uy = rz * fx - rx * fz
    local uz = rx * fy - ry * fx

    local focal = 560

    local function project(x: number, y: number, z: number): (boolean, number, number, number, number)
        local dx, dy, dz = x - ex, y - ey, z - ez
        local pz = dx * fx + dy * fy + dz * fz
        if pz < NEAR then
            return false, 0, 0, pz, 0
        end

        local ps = focal / pz
        local sx = CX + (dx * rx + dy * ry + dz * rz) * ps
        local sy2 = CY - (dx * ux + dy * uy + dz * uz) * ps
        return true, sx, sy2, pz, ps
    end

    type Node3 = {
        id: string,
        kind: string,
        label: string,
        sub: string,
        action: string,
        tone: string,
        x: number,
        y: number,
        z: number,
        size: number,
        seed: number,
        parent: string?,
        active: boolean,
        isolated: boolean?,
        flat: boolean?,
        vis: boolean,
        px: number,
        py: number,
        pz: number,
        ps: number,
    }

    local nodes: { Node3 } = {}
    local byId: { [string]: Node3 } = {}
    local positions: { [string]: { x: number, y: number, z: number } } = {}

    local function addNode(n: Node3)
        local ok, px, py, pz, ps = project(n.x, n.y, n.z)
        n.vis, n.px, n.py, n.pz, n.ps = ok, px, py, pz, ps
        table.insert(nodes, n)
        byId[n.id] = n
        positions[n.id] = { x = n.x, y = n.y, z = n.z }
    end

    local runningCount = 0
    for _, r in runs do
        if r.status == "running" then runningCount += 1 end
    end

    for _, a in ternAgents do
        if a.state == "working" or a.busy == true then runningCount += 1 end
    end

    cam.pulsing = runningCount > 0

    addNode({
        id = "orch",
        kind = "orch",
        label = "Orchestrator",
        sub = if runningCount > 0 then (tostring(runningCount) .. " active") else "Prism",
        action = "",
        tone = if runningCount > 0 then "run" else "accent",
        x = 0,
        y = ORCH_Y + math.sin(cam.t * 1.5) * 4,
        z = 0,
        size = 24,
        seed = 0.1,
        parent = nil,
        active = runningCount > 0,
        vis = false, px = 0, py = 0, pz = 0, ps = 0,
    })

    addNode({
        id = "vault",
        kind = "vault",
        label = ellip(if vaultName ~= "" then vaultName else "Vault", 20),
        sub = tostring(noteCount) .. " docs",
        action = "",
        tone = "accent",
        x = -R_OUT * 0.84,
        y = Y_OUT + math.sin(cam.t * 1.1 + 1.2) * 4,
        z = R_OUT * 0.52,
        size = 17,
        seed = 0.35,
        parent = "orch",
        active = true,
        vis = false, px = 0, py = 0, pz = 0, ps = 0,
    })

    local mcpCap = math.min(8, #mcps)
    for i = 1, mcpCap do
        local m = mcps[i]
        local ang = -0.82 + (i - 1) * (1.7 / math.max(1, mcpCap))
        local online = m.status == "online" or m.status == "ready"
        addNode({
            id = "mcp:" .. tostring(m.id),
            kind = "mcp",
            label = ellip(tostring(m.name or m.id), 20),
            sub = if online then ("ready" .. (if m.toolCount then (" · " .. tostring(m.toolCount) .. "t") else "")) else tostring(m.status or "mcp"),
            action = "",
            tone = if online then "ok" else "dim",
            x = math.cos(ang) * R_OUT,
            y = Y_OUT - 6 + math.sin(cam.t * 1.25 + i * 0.9) * 3.5,
            z = math.sin(ang) * R_OUT,
            size = 14,
            seed = hash01("mcp:" .. tostring(m.id)),
            parent = "orch",
            active = online,
            vis = false, px = 0, py = 0, pz = 0, ps = 0,
        })
    end

    local swCap = math.min(6, #swarms)
    for i = 1, swCap do
        local sw = swarms[i]
        local ang = (TAU / math.max(1, swCap)) * (i - 1) + 0.35
        local live = sw.status == "running"
        addNode({
            id = "swarm:" .. tostring(sw.id),
            kind = "swarm",
            label = ellip(inspector.swarmName(sw), 24),
            sub = (inspector.statusWord(sw.status)),
            action = "",
            tone = if live then "run" elseif sw.status == "error" then "err" elseif sw.status == "stopped" then "dim" else "accent",
            x = math.cos(ang) * R_SWARM,
            y = Y_SWARM + math.sin(cam.t * 1.4 + i) * 4,
            z = math.sin(ang) * R_SWARM,
            size = 16,
            seed = hash01("sw:" .. tostring(sw.id)),
            parent = "orch",
            active = live,
            vis = false, px = 0, py = 0, pz = 0, ps = 0,
        })
    end

    local runCap = math.min(18, #runs)
    if runCap > 0 then
        for i = 1, runCap do
            local r = runs[i]
            local ang = (TAU / math.max(1, runCap)) * (i - 1) + 0.25
            local rad = R_AGENT + (i % 2) * 34
            local live = r.status == "running"
            local elev = if live then 68 else (12 + ((i % 3) - 1) * 28)
            local par = if r.swarmId and byId["swarm:" .. tostring(r.swarmId)] then ("swarm:" .. tostring(r.swarmId)) else "orch"
            local t = if live then "run"
                elseif r.status == "error" or r.status == "denied" or r.status == "timeout" then "err"
                elseif r.status == "stopped" then "dim"
                else "ok"
            local model = shortModel(r.model or r.provider or "")
            local toReview = type(r.worktree) == "table" and r.worktree.canApply == true
            local sub = if toReview then "Changes to review" elseif live or r.status == "ok" then model else (inspector.statusWord(r.status)) .. " · " .. model
            addNode({
                id = "run:" .. tostring(r.id),
                kind = "agent",
                label = ellip(tostring(r.taskId or r.category or r.id), 20),
                sub = ellip(sub, 26),
                action = if live then ellip(tostring(r.currentAction or "working…"), 26) else "",
                tone = t,
                x = math.cos(ang) * rad,
                y = elev + math.sin(cam.t * (if live then 2.4 else 1.0) + i * 0.8) * (if live then 7 else 3.5),
                z = math.sin(ang) * rad,
                size = if live then 16 else 13,
                seed = hash01("run:" .. tostring(r.id)),
                parent = par,
                active = live,
                isolated = type(r.worktree) == "table" and (r.worktree.state == "active" or toReview),
                flat = r.status == "stopped",
                vis = false, px = 0, py = 0, pz = 0, ps = 0,
            })
        end
    else
        local provCap = math.min(6, #readyProviders)
        for i = 1, provCap do
            local a = readyProviders[i]
            local ang = 0.55 + (i - 1) * (TAU / math.max(2, provCap))
            addNode({
                id = "prov:" .. tostring(a.provider) .. ":" .. tostring(a.profile),
                kind = "provider",
                label = ellip(tostring(a.provider) .. "/" .. tostring(a.profile), 20),
                sub = ellip(shortModel(if a.defaultModel and a.defaultModel ~= "" then a.defaultModel else "standby"), 22),
                action = "",
                tone = "muted",
                x = math.cos(ang) * (R_AGENT * 0.92),
                y = 18 + math.sin(cam.t * 1.1 + i * 1.4) * 5,
                z = math.sin(ang) * (R_AGENT * 0.92),
                size = 12,
                seed = hash01("prov:" .. tostring(i)),
                parent = "orch",
                active = false,
                vis = false, px = 0, py = 0, pz = 0, ps = 0,
            })
        end
    end

    local taCap = math.min(8, #ternAgents)
    for i = 1, taCap do
        local a = ternAgents[i]
        local ang = 0.14 + (i - 1) * (TAU / math.max(4, taCap + 1)) * 0.78
        local working = a.state == "working" or a.busy == true
        local waiting = a.state == "waiting_input"
        local displayLbl = tostring(a.label or "")
        if displayLbl == "" then
            displayLbl = tostring(a.command or "omp") .. " #" .. tostring(a.pane)
        end

        local mShort = shortModel(a.model)
        local stateStr = if working then "working" elseif waiting then "waiting" else tostring(a.state or "idle")
        local subTxt = if mShort ~= "" then (mShort .. " · " .. stateStr) else (tostring(a.command or "omp") .. " · " .. stateStr)
        local actionTxt = if working then "working in Tern" elseif waiting then "needs input" else ""
        local toneStr = if working then "run" elseif waiting then "warn" else "accent"
        addNode({
            id = "tern:" .. tostring(a.pane),
            kind = "tern_agent",
            label = ellip(displayLbl, 22),
            sub = ellip(subTxt, 24),
            action = actionTxt,
            tone = toneStr,
            x = math.cos(ang) * 195,
            y = 84 + math.sin(cam.t * 1.65 + i) * 5,
            z = math.sin(ang) * 195,
            size = 16,
            seed = hash01("tern:" .. tostring(a.pane)),
            parent = "orch",
            active = working or waiting,
            vis = false, px = 0, py = 0, pz = 0, ps = 0,
        })
    end

    cam.positions = positions

    local focusId = if cam.hoverId ~= "" then cam.hoverId elseif cam.selectedId ~= "" then cam.selectedId else ""
    local focusSet: { [string]: boolean }? = nil
    if focusId ~= "" and byId[focusId] then
        local fs: { [string]: boolean } = { [focusId] = true, orch = true }
        local cur: Node3? = byId[focusId]
        while cur and cur.parent do
            fs[cur.parent] = true
            cur = byId[cur.parent]
        end

        for _, n in nodes do
            if n.parent == focusId then fs[n.id] = true end
        end

        focusSet = fs
    end

    local function nodeAlpha(n: Node3): number
        if focusSet and not focusSet[n.id] then
            return 0.30
        end

        return 1.0
    end

    local items: { { any } } = {}

    local nSteps = math.floor(GRID_HALF / GRID_STEP)
    local gridD: { { string } } = { {}, {}, {}, {} }
    for i = -nSteps, nSteps do
        local v = i * GRID_STEP
        for j = -nSteps, nSteps - 1 do
            local u0, u1 = j * GRID_STEP, (j + 1) * GRID_STEP

            local ok1, x1, y1 = project(u0, FLOOR_Y, v)
            local ok2, x2, y2 = project(u1, FLOOR_Y, v)
            if ok1 and ok2 then
                local dist = math.sqrt(((u0 + u1) * 0.5) ^ 2 + v * v)
                local bi = math.clamp(math.floor((1 - math.min(1, dist / 580)) * 4) + 1, 1, 4)
                table.insert(gridD[bi], "M" .. fmt(x1) .. " " .. fmt(y1) .. "L" .. fmt(x2) .. " " .. fmt(y2))
            end

            local ok3, x3, y3 = project(v, FLOOR_Y, u0)
            local ok4, x4, y4 = project(v, FLOOR_Y, u1)
            if ok3 and ok4 then
                local dist = math.sqrt(v * v + ((u0 + u1) * 0.5) ^ 2)
                local bi = math.clamp(math.floor((1 - math.min(1, dist / 580)) * 4) + 1, 1, 4)
                table.insert(gridD[bi], "M" .. fmt(x3) .. " " .. fmt(y3) .. "L" .. fmt(x4) .. " " .. fmt(y4))
            end
        end
    end

    local gridOpac = { 0.08, 0.14, 0.22, 0.30 }
    for bi = 1, 4 do
        if #gridD[bi] > 0 then
            table.insert(items, { "path", table.concat(gridD[bi], ""), stroke = hexRgba(136, 148, 166, gridOpac[bi]), width = 1 })
        end
    end

    local function arcPath3D(cx2: number, cy2: number, cz2: number, rad: number, tilt: number, spin: number, a0: number, a1: number, steps: number): (string, number?, number?)
        local ct, st2 = math.cos(tilt), math.sin(tilt)
        local cs, sn = math.cos(spin), math.sin(spin)
        local parts: { string } = {}
        local pen = false
        local lx: number?, ly: number? = nil, nil
        for i = 0, steps do
            local a = a0 + ((a1 - a0) * i) / steps
            local x = math.cos(a) * rad
            local z = math.sin(a) * rad
            local y1 = -z * st2
            local z1 = z * ct
            local x2 = x * cs + z1 * sn
            local z2 = -x * sn + z1 * cs
            local ok, sx, sy3 = project(cx2 + x2, cy2 + y1, cz2 + z2)
            if ok then
                table.insert(parts, (if pen then "L" else "M") .. fmt(sx) .. " " .. fmt(sy3))
                pen = true
                lx, ly = sx, sy3
            else
                pen = false
            end
        end

        return table.concat(parts, ""), lx, ly
    end

    for _, ring in { { R_SWARM, 0.20 }, { R_AGENT + 15, 0.15 }, { R_OUT, 0.22 } } do
        local d = arcPath3D(0, FLOOR_Y, 0, ring[1], 0, 0, 0, TAU, 48)
        if d ~= "" then
            table.insert(items, { "path", d, stroke = hexRgba(136, 148, 166, ring[2]), width = 1 })
        end
    end

    local dropParts: { string } = {}
    for _, n in nodes do
        if n.vis then
            local okf, fx2, fy2 = project(n.x, FLOOR_Y, n.z)
            if okf then
                local al = nodeAlpha(n)
                table.insert(dropParts, "M" .. fmt(n.px) .. " " .. fmt(n.py) .. "L" .. fmt(fx2) .. " " .. fmt(fy2))
                local ry2 = math.max(1.2, 3.0 * math.max(0.25, math.sin(math.abs(cam.pitch))))
                table.insert(items, { "rect", fx2 - 3.2, fy2 - ry2, 6.4, ry2 * 2, radius = ry2, fill = hexRgba(136, 148, 166, 0.42 * al) })
            end
        end
    end

    if #dropParts > 0 then
        table.insert(items, { "path", table.concat(dropParts, ""), stroke = hexRgba(136, 148, 166, 0.20), width = 1 })
    end

    local function evalBez(ax: number, ay: number, az: number, cx2: number, cy2: number, cz2: number, bx: number, by: number, bz: number, t: number): (number, number, number)
        local u = 1 - t
        local a2, b2, c2 = u * u, 2 * u * t, t * t
        return a2 * ax + b2 * cx2 + c2 * bx, a2 * ay + b2 * cy2 + c2 * by, a2 * az + b2 * cz2 + c2 * bz
    end

    for _, n in nodes do
        if n.parent then
            local par = byId[n.parent]
            if par and par.vis and n.vis then
                local lineage = focusSet ~= nil and focusSet[n.id] == true and focusSet[par.id] == true
                local dimmed = focusSet ~= nil and not lineage
                local mx = (par.x + n.x) * 0.5
                local my = math.max(par.y, n.y) + 38
                local mz = (par.z + n.z) * 0.5
                local segParts: { string } = {}
                local pen = false
                for s = 0, 12 do
                    local bx, by, bz = evalBez(par.x, par.y, par.z, mx, my, mz, n.x, n.y, n.z, s / 12)
                    local okp, sx, sy3 = project(bx, by, bz)
                    if okp then
                        table.insert(segParts, (if pen then "L" else "M") .. fmt(sx) .. " " .. fmt(sy3))
                        pen = true
                    else
                        pen = false
                    end
                end

                local lr, lg, lb
                if n.active then
                    if n.kind == "vault" then
                        lr, lg, lb = 76, 166, 232
                    else
                        lr, lg, lb = toneRgb(n.tone)
                    end
                elseif lineage then
                    lr, lg, lb = 76, 166, 232
                else
                    lr, lg, lb = 136, 148, 166
                end

                local ea = if n.active then (if dimmed then 0.22 else 0.85)
                    elseif lineage then 0.90
                    else (if dimmed then 0.14 else 0.42)
                local ew = if n.active or lineage then 1.6 else 1.1
                if #segParts > 1 then
                    table.insert(items, { "path", table.concat(segParts, ""), stroke = hexRgba(lr, lg, lb, ea), width = ew })
                end

                if cam.pulsing and (n.active or lineage) then
                    local speed = if n.kind == "vault" or n.kind == "mcp" then 0.22 else 0.34
                    local pktCount = if (n.kind == "agent" or n.kind == "tern_agent") and n.active then 3 else 2
                    for pi = 0, pktCount - 1 do
                        local baseU = (cam.t * speed + pi / pktCount + n.seed) % 1
                        for tr = 2, 0, -1 do
                            local tu = (baseU - tr * 0.022) % 1
                            local bx, by, bz = evalBez(par.x, par.y, par.z, mx, my, mz, n.x, n.y, n.z, tu)
                            local okp, sx, sy3 = project(bx, by, bz)
                            if okp then
                                local r = if tr == 0 then 3.2 elseif tr == 1 then 2.2 else 1.4
                                local pa = ea * (if tr == 0 then 1.0 elseif tr == 1 then 0.55 else 0.28)
                                table.insert(items, { "rect", sx - r, sy3 - r, r * 2, r * 2, radius = r, fill = hexRgba(lr, lg, lb, pa) })
                            end
                        end
                    end
                end
            end
        end
    end

    local function drawMesh(m: Mesh, ox: number, oy: number, oz: number, sx0: number, sy0: number, sz0: number, spin: number, tilt: number, r: number, g: number, b: number, fillA: number, edgeA: number, lw: number)
        local cs, sn = math.cos(spin), math.sin(spin)
        local ct, st2 = math.cos(tilt), math.sin(tilt)
        local wx: { number } = {}
        local wy: { number } = {}
        local wz: { number } = {}
        local sxs: { number } = {}
        local sys: { number } = {}
        local zd: { number } = {}
        local zsum = 0
        for i, v in m.v do
            local x, y, z = v[1] * sx0, v[2] * sy0, v[3] * sz0
            local x1, z1 = x * cs + z * sn, -x * sn + z * cs
            local y2, z2 = y * ct - z1 * st2, y * st2 + z1 * ct
            wx[i], wy[i], wz[i] = ox + x1, oy + y2, oz + z2
            local ok, px, py, pz = project(wx[i], wy[i], wz[i])
            if not ok then return end
            sxs[i], sys[i], zd[i] = px, py, pz
            zsum += pz
        end

        local zavg = zsum / #m.v

        if fillA > 0.005 then
            local fOrder: { { i: number, z: number } } = {}
            for i, face in m.f do
                local zs = 0
                for _, vi in face do zs += zd[vi] end
                table.insert(fOrder, { i = i, z = zs / #face })
            end

            table.sort(fOrder, function(a, b2) return a.z > b2.z end)
            for _, fo in fOrder do
                local face = m.f[fo.i]
                local a, b2, c = face[1], face[2], face[3]
                local ux1, uy1, uz1 = wx[b2] - wx[a], wy[b2] - wy[a], wz[b2] - wz[a]
                local vx1, vy1, vz1 = wx[c] - wx[a], wy[c] - wy[a], wz[c] - wz[a]
                local nx = uy1 * vz1 - uz1 * vy1
                local ny = uz1 * vx1 - ux1 * vz1
                local nz = ux1 * vy1 - uy1 * vx1
                local nl = math.sqrt(nx * nx + ny * ny + nz * nz)
                if nl < 1e-4 then nl = 1 end
                local lam = math.abs((nx / nl) * Lx + (ny / nl) * Ly + (nz / nl) * Lz)
                local pts: { string } = {}
                for idx, vi in face do
                    table.insert(pts, (if idx == 1 then "M" else "L") .. fmt(sxs[vi]) .. " " .. fmt(sys[vi]))
                end

                table.insert(pts, "Z")
                local fa = math.min(0.85, fillA * (0.35 + 1.0 * lam))
                table.insert(items, { "path", table.concat(pts, ""), fill = hexRgba(r, g, b, fa) })
            end
        end

        local backD: { string } = {}
        local frontD: { string } = {}
        for _, e in m.e do
            local a, b2 = e[1], e[2]
            local seg = "M" .. fmt(sxs[a]) .. " " .. fmt(sys[a]) .. "L" .. fmt(sxs[b2]) .. " " .. fmt(sys[b2])
            if (zd[a] + zd[b2]) * 0.5 > zavg then
                table.insert(backD, seg)
            else
                table.insert(frontD, seg)
            end
        end

        if #backD > 0 then
            table.insert(items, { "path", table.concat(backD, ""), stroke = hexRgba(r, g, b, edgeA * 0.36), width = lw })
        end

        if #frontD > 0 then
            table.insert(items, { "path", table.concat(frontD, ""), stroke = hexRgba(r, g, b, edgeA), width = lw })
        end
    end

    local visNodes: { Node3 } = {}
    for _, n in nodes do
        if n.vis then table.insert(visNodes, n) end
    end

    table.sort(visNodes, function(a, b) return a.pz > b.pz end)

    for _, n in visNodes do
        local al = nodeAlpha(n)
        local cr, cg, cb = toneRgb(n.tone)
        local sz = n.size
        if n.kind == "orch" then
            drawMesh(CUBE, n.x, n.y, n.z, sz, sz, sz, cam.t * 0.36 + 0.6, 0.50, 152, 164, 182, 0.12 * al, 0.88 * al, 1.5)
            drawMesh(CUBE, n.x, n.y, n.z, sz * 0.45, sz * 0.45, sz * 0.45, -cam.t * 0.85, 0.50 + cam.t * 0.22, cr, cg, cb, 0.32 * al, 0.94 * al, 1.25)
        elseif n.kind == "swarm" then
            drawMesh(OCTA, n.x, n.y, n.z, sz, sz * 1.15, sz, cam.t * 0.52 + n.seed * 6, 0.30, cr, cg, cb, 0.20 * al, 0.94 * al, 1.4)
        elseif n.kind == "vault" then
            for layer = -1, 1 do
                drawMesh(CUBE, n.x, n.y + layer * sz * 0.6, n.z, sz, sz * 0.17, sz, cam.t * 0.26 + (layer + 1) * 0.22, 0.0, cr, cg, cb, 0.16 * al, 0.90 * al, 1.25)
            end
        elseif n.kind == "mcp" or n.kind == "tern_agent" then
            drawMesh(PRISM, n.x, n.y, n.z, sz, sz, sz, cam.t * (if n.kind == "tern_agent" then 0.42 else 0.28) + n.seed * 6, 0.34, cr, cg, cb, (if n.kind == "tern_agent" then 0.24 else 0.14) * al, 0.92 * al, 1.35)
            if n.kind == "tern_agent" and n.active then
                local a0 = cam.t * 1.4
                local d, ex2, ey2 = arcPath3D(n.x, n.y, n.z, sz * 1.75, 0.85, cam.t * 0.4, a0, a0 + 3.8, 20)
                if d ~= "" then
                    table.insert(items, { "path", d, stroke = hexRgba(cr, cg, cb, 0.9 * al), width = 1.4 })
                end

                if ex2 and ey2 then
                    table.insert(items, { "rect", ex2 - 2.4, ey2 - 2.4, 4.8, 4.8, radius = 2.4, fill = hexRgba(cr, cg, cb, al) })
                end
            end
        else
            local standby = n.kind == "provider"
            local spin = cam.t * (if n.active then 1.05 else 0.32) + n.seed * 6
            if n.isolated then
                drawMesh(CUBE, n.x, n.y, n.z, sz * 1.25, sz * 1.55, sz * 1.25, 0.6, 0.0, cr, cg, cb, 0.05 * al, 0.55 * al, 1)
            end

            drawMesh(DIAMOND, n.x, n.y, n.z, sz, if n.flat then sz * 0.4 else sz, sz, spin, 0.18, cr, cg, cb, (if standby then 0.08 else 0.20) * al, (if standby then 0.60 else 0.94) * al, 1.3)
            if n.active then
                for _, rg in { { 1.0, 1.55, 1.55, 0 }, { -0.75, 1.88, -1.18, 2.1 } } do
                    local a0 = cam.t * rg[3] + rg[4]
                    local d, ex2, ey2 = arcPath3D(n.x, n.y, n.z, sz * rg[2] + 4, rg[1], cam.t * 0.4, a0, a0 + 3.7, 20)
                    if d ~= "" then
                        table.insert(items, { "path", d, stroke = hexRgba(cr, cg, cb, 0.9 * al), width = 1.35 })
                    end

                    if ex2 and ey2 then
                        table.insert(items, { "rect", ex2 - 2.2, ey2 - 2.2, 4.4, 4.4, radius = 2.2, fill = hexRgba(cr, cg, cb, al) })
                    end
                end
            end
        end

        local isSel = n.id == cam.selectedId
        local isHov = n.id == cam.hoverId
        if isSel or isHov then
            local rr = sz * 1.95 + 7
            local retParts: { string } = {}
            for i = 0, 3 do
                local a0 = cam.t * 0.45 + (i * TAU) / 4
                local d = arcPath3D(n.x, n.y, n.z, rr, 0.22, 0, a0, a0 + 0.92, 10)
                if d ~= "" then table.insert(retParts, d) end
            end

            if #retParts > 0 then
                table.insert(items, {
                    "path",
                    table.concat(retParts, ""),
                    stroke = if isSel then "--accent" else hexRgba(76, 166, 232, 0.72),
                    width = if isSel then 1.8 else 1.25,
                })
            end
        end

        local hr = math.max(22, n.size * n.ps * 1.45)
        table.insert(items, { "rect", n.px - hr, n.py - hr, hr * 2, hr * 2, radius = hr, hit = n.id })
    end

    local labelOrder: { { n: Node3, pr: number } } = {}
    for _, n in visNodes do
        local pr = if n.id == cam.selectedId or n.id == cam.hoverId then 100
            elseif n.kind == "orch" then 90
            elseif n.active then 82
            elseif n.kind == "tern_agent" then 76
            elseif n.kind == "swarm" then 70
            elseif n.kind == "vault" then 64
            elseif n.kind == "mcp" then 54
            elseif n.kind == "provider" then 36
            else 44
        table.insert(labelOrder, { n = n, pr = pr })
    end

    table.sort(labelOrder, function(a, b)
        if a.pr ~= b.pr then return a.pr > b.pr end
        return a.n.pz < b.n.pz
    end)

    local placed: { { number } } = {}
    local function overlaps(x0: number, y0: number, x1: number, y1: number): boolean
        for _, r in placed do
            if x0 < r[3] + 5 and x1 + 5 > r[1] and y0 < r[4] + 3 and y1 + 3 > r[2] then
                return true
            end
        end

        return false
    end

    for _, item in labelOrder do
        local n = item.n
        local al = nodeAlpha(n)
        local sr = n.size * n.ps * (if n.kind == "orch" then 1.50 else 1.25)
        local big = n.kind == "orch"
        local isHi = n.id == cam.selectedId or n.id == cam.hoverId
        local lw = #n.label * (if big then 7.2 else 6.4)
        local sw = #n.sub * 5.6
        local hasPill = n.active and n.action ~= ""
        local pw = if hasPill then (#n.action * 5.8 + 24) else 0
        local bw = math.max(lw, sw, pw)
        local bh = (if big then 16 else 14) + (if n.sub ~= "" then 13 else 0) + (if hasPill then 22 else 0)
        local topY = n.py + sr + 8
        local x0, y0, x1, y1 = n.px - bw * 0.5, topY, n.px + bw * 0.5, topY + bh
        if item.pr >= 95 or not overlaps(x0, y0, x1, y1) then
            table.insert(placed, { x0, y0, x1, y1 })
            local ty = topY + (if big then 12 else 11)
            local fs = if big then 12.5 else 11.5
            local fw = if big or isHi then 600 else 500
            table.insert(items, {
                "rect",
                x0 - 5,
                y0 - 2,
                bw + 10,
                bh + 4,
                radius = 6,
                fill = if isHi then "--bg-2" else hexRgba(0, 0, 0, 0),
                stroke = if isHi then "--l2" else nil,
                width = if isHi then 1 else nil,
                hit = n.id,
            })
            table.insert(items, {
                "text",
                n.px - lw * 0.5,
                ty,
                n.label,
                size = fs,
                weight = fw,
                ink = if al > 0.6 then "--t1" else "--t3",
                hit = n.id,
            })
            if n.sub ~= "" then
                ty += 13
                table.insert(items, {
                    "text",
                    n.px - sw * 0.5,
                    ty,
                    n.sub,
                    size = 10.5,
                    weight = 450,
                    ink = "--t3",
                    hit = n.id,
                })
            end

            if hasPill then
                local py2 = ty + 6
                local px2 = n.px - pw * 0.5
                local pr, pg, pb = toneRgb(n.tone)
                table.insert(items, { "rect", px2, py2, pw, 18, radius = 9, fill = "--bg-4", stroke = "--l2", width = 1, hit = n.id })
                local pulse = 0.55 + 0.45 * math.sin(cam.t * 4.2 + n.seed * 8)
                table.insert(items, { "rect", px2 + 6.4, py2 + 6.4, 5.2, 5.2, radius = 2.6, fill = hexRgba(pr, pg, pb, al * pulse) })
                table.insert(items, { "text", px2 + 16, py2 + 12.5, n.action, size = 10, weight = 500, ink = "--t2", hit = n.id })
            end
        end
    end

    local hits: { { id: string, x: number, y: number, r: number, z: number, label: string, sub: string } } = {}
    for _, n in visNodes do
        local hr = math.max(22, n.size * n.ps * 1.45)
        table.insert(hits, { id = n.id, x = n.px, y = n.py, r = hr, z = n.pz, label = n.label, sub = n.sub })
    end

    table.sort(hits, function(a, b) return a.z < b.z end)
    cam.hits = hits

    return items
end

return M
