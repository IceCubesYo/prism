local M = {}

local TAU = math.pi * 2
local VB_W = 1000
local VB_H = 720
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
local DIST_MIN = 260
local DIST_MAX = 1150
local PITCH_MIN = -0.15
local PITCH_MAX = 1.40
local DEF_YAW = -0.58
local DEF_PITCH = 0.42
local DEF_DIST = 585

M.VB_W = VB_W
M.VB_H = VB_H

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
end

function M.setTopView(cam: Cam)
    cam.targetYaw = 0
    cam.targetPitch = 1.32
    cam.targetDist = 690
    cam.targetTx = 0
    cam.targetTy = -16
    cam.targetTz = 0
    cam.autoOrbit = false
end

function M.zoomBy(cam: Cam, factor: number)
    cam.targetDist = math.clamp(cam.targetDist / factor, DIST_MIN, DIST_MAX)
end

function M.step(cam: Cam, dt: number)
    cam.t += dt
    if cam.autoOrbit and not cam.dragging then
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

function M.toViewBox(px: number, py: number, boxW: number, boxH: number): (number, number)
    local bw = math.max(100, boxW)
    local bh = math.max(100, boxH)
    local s = math.min(bw / VB_W, bh / VB_H)
    local ox = (bw - VB_W * s) * 0.5
    local oy = (bh - VB_H * s) * 0.5
    return (px - ox) / s, (py - oy) / s
end

function M.hitTest(cam: Cam, vx: number, vy: number): string
    for _, h in cam.hits do
        local dx = h.x - vx
        local dy = h.y - vy
        if dx * dx + dy * dy <= h.r * h.r then
            return h.id
        end
    end

    return ""
end

local function escXml(s: string): string
    local r = string.gsub(s, "&", "&amp;")
    r = string.gsub(r, "<", "&lt;")
    r = string.gsub(r, ">", "&gt;")
    r = string.gsub(r, '"', "&quot;")
    return r
end

local function fmt(n: number): string
    return string.format("%.1f", n)
end

local function fmt2(n: number): string
    return string.format("%.2f", n)
end

local function ellip(s: string, maxLen: number): string
    if #s <= maxLen then return s end
    return string.sub(s, 1, math.max(1, maxLen - 1)) .. "…"
end

local function hash01(s: string): number
    local h = 5381
    for i = 1, #s do
        h = (h * 33 + string.byte(s, i)) % 1000003
    end

    return (h % 10000) / 10000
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

local function toneCol(tone: string): string
    if tone == "run" then return "var(--ok)"
    elseif tone == "ok" then return "var(--ok)"
    elseif tone == "accent" then return "var(--accent)"
    elseif tone == "warn" then return "var(--warn)"
    elseif tone == "err" then return "var(--bad)"
    elseif tone == "dim" then return "var(--t3)"
    elseif tone == "muted" then return "var(--t2)"
    end

    return "var(--t1)"
end

function M.buildSvg(cam: Cam, runs: { any }, swarms: { any }, mcps: { any }, ternAgents: { any }, readyProviders: { any }, vaultName: string, noteCount: number): string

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

    local focal = math.min(VB_W, VB_H) * 0.94
    local hcx, hcy = VB_W * 0.5, VB_H * 0.47

    local function project(x: number, y: number, z: number): (boolean, number, number, number, number)
        local dx, dy, dz = x - ex, y - ey, z - ez
        local pz = dx * fx + dy * fy + dz * fz
        if pz < NEAR then
            return false, 0, 0, pz, 0
        end

        local ps = focal / pz
        local sx = hcx + (dx * rx + dy * ry + dz * rz) * ps
        local sy2 = hcy - (dx * ux + dy * uy + dz * uz) * ps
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
        dashed: boolean,
        vis: boolean,
        px: number,
        py: number,
        pz: number,
        ps: number,
    }

    local nodes: { Node3 } = {}
    local byId: { [string]: Node3 } = {}

    local function addNode(n: Node3)
        local ok, px, py, pz, ps = project(n.x, n.y, n.z)
        n.vis, n.px, n.py, n.pz, n.ps = ok, px, py, pz, ps
        table.insert(nodes, n)
        byId[n.id] = n
    end

    local runningCount = 0
    for _, r in runs do
        if r.status == "running" then runningCount += 1 end
    end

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
        size = 26,
        seed = 0.1,
        parent = nil,
        active = runningCount > 0,
        dashed = false,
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
        size = 18,
        seed = 0.35,
        parent = "orch",
        active = true,
        dashed = false,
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
            size = 15,
            seed = hash01("mcp:" .. tostring(m.id)),
            parent = "orch",
            active = online,
            dashed = not online,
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
            label = "Swarm " .. string.sub(tostring(sw.id), -4),
            sub = tostring(sw.status or "done"),
            action = "",
            tone = if live then "run" elseif sw.status == "error" then "err" else "accent",
            x = math.cos(ang) * R_SWARM,
            y = Y_SWARM + math.sin(cam.t * 1.4 + i) * 4,
            z = math.sin(ang) * R_SWARM,
            size = 17,
            seed = hash01("sw:" .. tostring(sw.id)),
            parent = "orch",
            active = live,
            dashed = false,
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
            addNode({
                id = "run:" .. tostring(r.id),
                kind = "agent",
                label = ellip(tostring(r.taskId or r.category or r.id), 20),
                sub = ellip(tostring(r.model or r.provider or ""), 22),
                action = if live then ellip(tostring(r.currentAction or "working…"), 28) else "",
                tone = t,
                x = math.cos(ang) * rad,
                y = elev + math.sin(cam.t * (if live then 2.4 else 1.0) + i * 0.8) * (if live then 7 else 3.5),
                z = math.sin(ang) * rad,
                size = if live then 17 else 14,
                seed = hash01("run:" .. tostring(r.id)),
                parent = par,
                active = live,
                dashed = false,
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
                sub = ellip(tostring(a.defaultModel or "standby"), 22),
                action = "",
                tone = "muted",
                x = math.cos(ang) * (R_AGENT * 0.92),
                y = 18 + math.sin(cam.t * 1.1 + i * 1.4) * 5,
                z = math.sin(ang) * (R_AGENT * 0.92),
                size = 13,
                seed = hash01("prov:" .. tostring(i)),
                parent = "orch",
                active = false,
                dashed = true,
                vis = false, px = 0, py = 0, pz = 0, ps = 0,
            })
        end
    end

    local taCap = math.min(6, #ternAgents)
    for i = 1, taCap do
        local a = ternAgents[i]
        local ang = math.pi * 0.78 + (i - 1) * 0.65
        local working = a.state == "working" or a.busy == true
        addNode({
            id = "tern:" .. tostring(a.pane),
            kind = "tern_agent",
            label = tostring(a.command or "agent") .. " #" .. tostring(a.pane),
            sub = if working then "working" else tostring(a.state or "idle"),
            action = if working then "active in Tern" else "",
            tone = if working then "run" else "accent",
            x = math.cos(ang) * 185,
            y = 92 + math.sin(cam.t * 1.7 + i) * 5,
            z = math.sin(ang) * 185,
            size = 16,
            seed = hash01("tern:" .. tostring(a.pane)),
            parent = "orch",
            active = working,
            dashed = false,
            vis = false, px = 0, py = 0, pz = 0, ps = 0,
        })
    end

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
            return 0.28
        end

        return 1.0
    end

    local buf: { string } = {
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 720" width="100%" height="100%" preserveAspectRatio="xMidYMid meet">',
    }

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

    local gridOpac = { 0.13, 0.24, 0.36, 0.48 }
    for bi = 1, 4 do
        if #gridD[bi] > 0 then
            table.insert(buf, '<path d="' .. table.concat(gridD[bi], "") .. '" fill="none" stroke="var(--l3)" stroke-width="1" stroke-opacity="' .. fmt2(gridOpac[bi]) .. '"/>')
        end
    end

    local function arcPath3D(cx: number, cy2: number, cz: number, rad: number, tilt: number, spin: number, a0: number, a1: number, steps: number): (string, number?, number?)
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
            local ok, sx, sy3 = project(cx + x2, cy2 + y1, cz + z2)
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

    for _, ring in { { R_SWARM, 0.30 }, { R_AGENT + 15, 0.22 }, { R_OUT, 0.32 } } do
        local d = arcPath3D(0, FLOOR_Y, 0, ring[1], 0, 0, 0, TAU, 56)
        if d ~= "" then
            table.insert(buf, '<path d="' .. d .. '" fill="none" stroke="var(--l3)" stroke-width="1" stroke-opacity="' .. fmt2(ring[2]) .. '"/>')
        end
    end

    for _, n in nodes do
        if n.vis then
            local okf, fx2, fy2 = project(n.x, FLOOR_Y, n.z)
            if okf then
                local al = nodeAlpha(n)
                table.insert(buf, '<path d="M' .. fmt(n.px) .. ' ' .. fmt(n.py) .. 'L' .. fmt(fx2) .. ' ' .. fmt(fy2) .. '" fill="none" stroke="var(--l3)" stroke-width="1" stroke-dasharray="2 3" stroke-opacity="' .. fmt2(0.32 * al) .. '"/>')
                local ry2 = 3.4 * math.max(0.25, math.sin(math.abs(cam.pitch)))
                table.insert(buf, '<ellipse cx="' .. fmt(fx2) .. '" cy="' .. fmt(fy2) .. '" rx="3.4" ry="' .. fmt(ry2) .. '" fill="var(--t3)" fill-opacity="' .. fmt2(0.55 * al) .. '"/>')
            end
        end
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
                for s = 0, 14 do
                    local bx, by, bz = evalBez(par.x, par.y, par.z, mx, my, mz, n.x, n.y, n.z, s / 14)
                    local okp, sx, sy3 = project(bx, by, bz)
                    if okp then
                        table.insert(segParts, (if pen then "L" else "M") .. fmt(sx) .. " " .. fmt(sy3))
                        pen = true
                    else
                        pen = false
                    end
                end

                local col = if n.active then (if n.kind == "vault" then "var(--accent)" else "var(--ok)")
                    elseif lineage then "var(--accent)"
                    else "var(--l3)"
                local ea = if n.active then (if dimmed then 0.25 else 0.88)
                    elseif lineage then 0.92
                    else (if dimmed then 0.16 else 0.48)
                local ew = if n.active or lineage then "1.6" else "1.1"
                local dash = if n.dashed or (n.kind == "mcp" and not n.active) then ' stroke-dasharray="3 4"' else ""
                if #segParts > 1 then
                    table.insert(buf, '<path d="' .. table.concat(segParts, "") .. '" fill="none" stroke="' .. col .. '" stroke-width="' .. ew .. '" stroke-opacity="' .. fmt2(ea) .. '"' .. dash .. '/>')
                end

                if n.active or lineage then
                    local speed = if n.kind == "vault" or n.kind == "mcp" then 0.22 else 0.34
                    local pktCount = if n.kind == "agent" and n.active then 3 else 2
                    for pi = 0, pktCount - 1 do
                        local baseU = (cam.t * speed + pi / pktCount + n.seed) % 1
                        for tr = 2, 0, -1 do
                            local tu = (baseU - tr * 0.022) % 1
                            local bx, by, bz = evalBez(par.x, par.y, par.z, mx, my, mz, n.x, n.y, n.z, tu)
                            local okp, sx, sy3 = project(bx, by, bz)
                            if okp then
                                local r = if tr == 0 then 3.2 elseif tr == 1 then 2.3 else 1.5
                                local pa = ea * (if tr == 0 then 1.0 elseif tr == 1 then 0.55 else 0.28)
                                table.insert(buf, '<circle cx="' .. fmt(sx) .. '" cy="' .. fmt(sy3) .. '" r="' .. fmt(r) .. '" fill="' .. col .. '" fill-opacity="' .. fmt2(pa) .. '"/>')
                            end
                        end
                    end
                end
            end
        end
    end

    local function drawMesh(m: Mesh, ox: number, oy: number, oz: number, sx0: number, sy0: number, sz0: number, spin: number, tilt: number, edgeCol: string, fillCol: string, fillA: number, edgeA: number, lw: number, dashed: boolean)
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

            table.sort(fOrder, function(a, b) return a.z > b.z end)
            for _, fo in fOrder do
                local face = m.f[fo.i]
                local a, b, c = face[1], face[2], face[3]
                local ux1, uy1, uz1 = wx[b] - wx[a], wy[b] - wy[a], wz[b] - wz[a]
                local vx1, vy1, vz1 = wx[c] - wx[a], wy[c] - wy[a], wz[c] - wz[a]
                local nx = uy1 * vz1 - uz1 * vy1
                local ny = uz1 * vx1 - ux1 * vz1
                local nz = ux1 * vy1 - uy1 * vx1
                local nl = math.sqrt(nx * nx + ny * ny + nz * nz)
                if nl < 1e-4 then nl = 1 end
                local lam = math.abs((nx / nl) * Lx + (ny / nl) * Ly + (nz / nl) * Lz)
                local pts: { string } = {}
                for _, vi in face do
                    table.insert(pts, fmt(sxs[vi]) .. "," .. fmt(sys[vi]))
                end

                local fa = math.min(0.85, fillA * (0.35 + 1.0 * lam))
                table.insert(buf, '<polygon points="' .. table.concat(pts, " ") .. '" fill="' .. fillCol .. '" fill-opacity="' .. fmt2(fa) .. '"/>')
            end
        end

        local backD: { string } = {}
        local frontD: { string } = {}
        for _, e in m.e do
            local a, b = e[1], e[2]
            local seg = "M" .. fmt(sxs[a]) .. " " .. fmt(sys[a]) .. "L" .. fmt(sxs[b]) .. " " .. fmt(sys[b])
            if (zd[a] + zd[b]) * 0.5 > zavg then
                table.insert(backD, seg)
            else
                table.insert(frontD, seg)
            end
        end

        local dashAttr = if dashed then ' stroke-dasharray="3 3"' else ""
        if #backD > 0 then
            table.insert(buf, '<path d="' .. table.concat(backD, "") .. '" fill="none" stroke="' .. edgeCol .. '" stroke-width="' .. fmt2(lw) .. '" stroke-opacity="' .. fmt2(edgeA * 0.38) .. '" stroke-linecap="round"' .. dashAttr .. '/>')
        end

        if #frontD > 0 then
            table.insert(buf, '<path d="' .. table.concat(frontD, "") .. '" fill="none" stroke="' .. edgeCol .. '" stroke-width="' .. fmt2(lw) .. '" stroke-opacity="' .. fmt2(edgeA) .. '" stroke-linecap="round"' .. dashAttr .. '/>')
        end
    end

    local visNodes: { Node3 } = {}
    for _, n in nodes do
        if n.vis then table.insert(visNodes, n) end
    end

    table.sort(visNodes, function(a, b) return a.pz > b.pz end)

    for _, n in visNodes do
        local al = nodeAlpha(n)
        local col = toneCol(n.tone)
        local sz = n.size
        if n.kind == "orch" then
            drawMesh(CUBE, n.x, n.y, n.z, sz, sz, sz, cam.t * 0.36 + 0.6, 0.50, "var(--t1)", "var(--t1)", 0.08 * al, 0.92 * al, 1.5, false)
            local core = if n.active then "var(--ok)" else "var(--accent)"
            drawMesh(CUBE, n.x, n.y, n.z, sz * 0.44, sz * 0.44, sz * 0.44, -cam.t * 0.85, 0.50 + cam.t * 0.22, core, core, 0.28 * al, 0.92 * al, 1.2, false)
        elseif n.kind == "swarm" then
            drawMesh(OCTA, n.x, n.y, n.z, sz, sz * 1.15, sz, cam.t * 0.52 + n.seed * 6, 0.30, col, col, 0.16 * al, 0.95 * al, 1.4, false)
        elseif n.kind == "vault" then
            for layer = -1, 1 do
                drawMesh(CUBE, n.x, n.y + layer * sz * 0.6, n.z, sz, sz * 0.17, sz, cam.t * 0.26 + (layer + 1) * 0.22, 0.0, col, col, 0.13 * al, 0.90 * al, 1.25, false)
            end
        elseif n.kind == "mcp" or n.kind == "tern_agent" then
            drawMesh(PRISM, n.x, n.y, n.z, sz, sz, sz, cam.t * (if n.kind == "tern_agent" then 0.42 else 0.28) + n.seed * 6, 0.34, col, col, (if n.kind == "tern_agent" then 0.22 else 0.13) * al, 0.92 * al, 1.35, false)
            if n.kind == "tern_agent" and n.active then
                local a0 = cam.t * 1.4
                local d, ex2, ey2 = arcPath3D(n.x, n.y, n.z, sz * 1.75, 0.85, cam.t * 0.4, a0, a0 + 3.8, 22)
                if d ~= "" then
                    table.insert(buf, '<path d="' .. d .. '" fill="none" stroke="var(--ok)" stroke-width="1.4" stroke-opacity="' .. fmt2(0.9 * al) .. '" stroke-linecap="round"/>')
                end

                if ex2 and ey2 then
                    table.insert(buf, '<circle cx="' .. fmt(ex2) .. '" cy="' .. fmt(ey2) .. '" r="2.4" fill="var(--ok)" fill-opacity="' .. fmt2(al) .. '"/>')
                end
            end
        else

            local standby = n.kind == "provider"
            local spin = cam.t * (if n.active then 1.05 else 0.32) + n.seed * 6
            drawMesh(DIAMOND, n.x, n.y, n.z, sz, sz, sz, spin, 0.18, col, col, (if standby then 0.07 else 0.18) * al, (if standby then 0.62 else 0.95) * al, 1.3, standby)
            if n.active then

                for _, rg in { { 1.0, 1.55, 1.55, 0 }, { -0.75, 1.88, -1.18, 2.1 } } do
                    local a0 = cam.t * rg[3] + rg[4]
                    local d, ex2, ey2 = arcPath3D(n.x, n.y, n.z, sz * rg[2] + 4, rg[1], cam.t * 0.4, a0, a0 + 3.7, 22)
                    if d ~= "" then
                        table.insert(buf, '<path d="' .. d .. '" fill="none" stroke="var(--ok)" stroke-width="1.35" stroke-opacity="' .. fmt2(0.9 * al) .. '" stroke-linecap="round"/>')
                    end

                    if ex2 and ey2 then
                        table.insert(buf, '<circle cx="' .. fmt(ex2) .. '" cy="' .. fmt(ey2) .. '" r="2.2" fill="var(--ok)" fill-opacity="' .. fmt2(al) .. '"/>')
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
                table.insert(buf, '<path d="' .. table.concat(retParts, "") .. '" fill="none" stroke="var(--accent)" stroke-width="' .. (if isSel then "1.8" else "1.25") .. '" stroke-opacity="' .. (if isSel then "1.0" else "0.70") .. '" stroke-linecap="round"/>')
            end
        end
    end

    local labelOrder: { { n: Node3, pr: number } } = {}
    for _, n in visNodes do
        local pr = if n.id == cam.selectedId or n.id == cam.hoverId then 100
            elseif n.kind == "orch" then 90
            elseif n.active then 82
            elseif n.kind == "swarm" then 72
            elseif n.kind == "tern_agent" then 68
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
            if x0 < r[3] + 4 and x1 + 4 > r[1] and y0 < r[4] + 3 and y1 + 3 > r[2] then
                return true
            end
        end

        return false
    end

    for _, item in labelOrder do
        local n = item.n
        local al = nodeAlpha(n)
        local sr = n.size * n.ps * (if n.kind == "orch" then 1.55 else 1.25)
        local big = n.kind == "orch"
        local lw = #n.label * (if big then 7.2 else 6.4)
        local sw = #n.sub * 5.6
        local hasPill = n.active and n.action ~= ""
        local pw = if hasPill then (#n.action * 5.8 + 22) else 0
        local bw = math.max(lw, sw, pw)
        local bh = (if big then 15 else 13) + (if n.sub ~= "" then 13 else 0) + (if hasPill then 22 else 0)
        local topY = n.py + sr + 8
        local x0, y0, x1, y1 = n.px - bw * 0.5, topY, n.px + bw * 0.5, topY + bh
        if item.pr >= 80 or not overlaps(x0, y0, x1, y1) then
            table.insert(placed, { x0, y0, x1, y1 })
            local ty = topY + (if big then 12 else 11)
            local fs = if big then "13" else "11.5"
            local fw = if big or n.id == cam.selectedId or n.id == cam.hoverId then "600" else "500"
            table.insert(buf, '<text x="' .. fmt(n.px) .. '" y="' .. fmt(ty) .. '" text-anchor="middle" font-size="' .. fs .. '" font-weight="' .. fw .. '" fill="var(--t1)" fill-opacity="' .. fmt2(al) .. '" stroke="var(--bg-1)" stroke-width="3.5" paint-order="stroke">' .. escXml(n.label) .. '</text>')
            if n.sub ~= "" then
                ty += 13
                table.insert(buf, '<text x="' .. fmt(n.px) .. '" y="' .. fmt(ty) .. '" text-anchor="middle" font-size="10.5" fill="var(--t3)" fill-opacity="' .. fmt2(al * 0.92) .. '" stroke="var(--bg-1)" stroke-width="3" paint-order="stroke">' .. escXml(n.sub) .. '</text>')
            end

            if hasPill then
                local py2 = ty + 6
                local px2 = n.px - pw * 0.5
                table.insert(buf, '<rect x="' .. fmt(px2) .. '" y="' .. fmt(py2) .. '" width="' .. fmt(pw) .. '" height="18" rx="9" fill="var(--bg-4)" fill-opacity="' .. fmt2(0.95 * al) .. '" stroke="var(--l2)" stroke-width="1"/>')
                local pulse = 0.55 + 0.45 * math.sin(cam.t * 4.2 + n.seed * 8)
                table.insert(buf, '<circle cx="' .. fmt(px2 + 9) .. '" cy="' .. fmt(py2 + 9) .. '" r="2.6" fill="var(--ok)" fill-opacity="' .. fmt2(al * pulse) .. '"/>')
                table.insert(buf, '<text x="' .. fmt(px2 + 17) .. '" y="' .. fmt(py2 + 12.5) .. '" font-size="10" fill="var(--t2)" fill-opacity="' .. fmt2(al) .. '">' .. escXml(n.action) .. '</text>')
            end
        end
    end

    local gx, gy, glen = 44, VB_H - 76, 18
    local axes = {
        { x = rx, y = -ux, d = fx, lbl = "x", col = "var(--bad)" },
        { x = ry, y = -uy, d = fy, lbl = "y", col = "var(--ok)" },
        { x = rz, y = -uz, d = fz, lbl = "z", col = "var(--accent)" },
    }
    table.sort(axes, function(a, b) return a.d > b.d end)
    for _, ax in axes do
        local tx2, ty2 = gx + ax.x * glen, gy + ax.y * glen
        table.insert(buf, '<path d="M' .. fmt(gx) .. ' ' .. fmt(gy) .. 'L' .. fmt(tx2) .. ' ' .. fmt(ty2) .. '" stroke="' .. ax.col .. '" stroke-width="1.4" stroke-opacity="0.85" stroke-linecap="round"/>')
        table.insert(buf, '<text x="' .. fmt(gx + ax.x * (glen + 8)) .. '" y="' .. fmt(gy + ax.y * (glen + 8) + 3) .. '" text-anchor="middle" font-size="9.5" font-weight="600" fill="' .. ax.col .. '">' .. ax.lbl .. '</text>')
    end

    local hits: { { id: string, x: number, y: number, r: number, z: number, label: string, sub: string } } = {}
    for _, n in visNodes do
        local hr = math.max(18, n.size * n.ps * 1.35)
        table.insert(hits, { id = n.id, x = n.px, y = n.py, r = hr, z = n.pz, label = n.label, sub = n.sub })
    end

    table.sort(hits, function(a, b) return a.z < b.z end)
    cam.hits = hits

    table.insert(buf, "</svg>")
    return table.concat(buf)
end

return M
