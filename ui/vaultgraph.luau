local M = {}

local FLOOR_ALPHA = 0.035
local TAU = math.pi * 2
local CANVAS_W = 2400
local CANVAS_H = 1600
local CX = CANVAS_W * 0.5
local CY = CANVAS_H * 0.5

M.CANVAS_W = CANVAS_W
M.CANVAS_H = CANVAS_H
M.CX = CX
M.CY = CY

local FOLDER_RGB: { { number } } = {
    { 118, 169, 250 },
    { 86, 211, 154 },
    { 244, 178, 92 },
    { 192, 138, 250 },
    { 96, 206, 224 },
    { 246, 126, 122 },
    { 168, 214, 108 },
    { 242, 132, 192 },
}

export type GraphNode = {
    id: string,
    path: string,
    title: string,
    folder: string,
    top: string,
    exists: boolean,
    degree: number,
    tags: { string },
    x: number,
    y: number,
    vx: number,
    vy: number,
    ox: number,
    oy: number,
    fixed: boolean,
    r: number,
    nb: { number },
    phX: number,
    phY: number,
    fqX: number,
    fqY: number,
    amp: number,
    dm: number,
    dx: number,
    dy: number,
    enterAt: number,
    ef: number,
    es: number,
    hoverScale: number,
    dimAlpha: number,
    labelAlpha: number,
    lwant: number,
    sx: number,
    sy: number,
    sr: number,
}

export type GraphState = {
    sig: string,
    w: number,
    h: number,
    hasExactSize: boolean,
    userMovedCam: boolean,
    nodes: { GraphNode },
    byId: { [string]: number },
    edges: { { number } },
    ea: { number },
    tops: { string },
    amb: { { e: number, t0: number, dur: number } },
    nextAmb: number,
    alpha: number,
    viewX: number,
    viewY: number,
    viewK: number,
    targetX: number,
    targetY: number,
    targetK: number,
    t: number,
    drift: boolean,
    driftMix: number,
    showGhost: boolean,
    folderFilter: string,
    hoverIdx: number,
    selectedId: string,
    openPath: string,
    needBloom: boolean,
    needFit: boolean,
    dragging: boolean,
    dragNode: number,
    dragMoved: boolean,
    dragSX: number,
    dragSY: number,
    dragVX: number,
    dragVY: number,
    dragGrabOX: number,
    dragGrabOY: number,
    labelDeg: number,
    flow: number,
    resting: boolean,
    moving: boolean,
}

function M.newState(): GraphState
    return {
        sig = "",
        w = 780,
        h = 560,
        hasExactSize = false,
        userMovedCam = false,
        nodes = {},
        byId = {},
        edges = {},
        ea = {},
        tops = {},
        amb = {},
        nextAmb = 0.30,
        alpha = FLOOR_ALPHA,
        viewX = CX,
        viewY = CY,
        viewK = 1.0,
        targetX = CX,
        targetY = CY,
        targetK = 1.0,
        t = 0,
        drift = true,
        driftMix = 1,
        showGhost = true,
        folderFilter = "",
        hoverIdx = 0,
        selectedId = "",
        openPath = "",
        needBloom = true,
        needFit = true,
        dragging = false,
        dragNode = 0,
        dragMoved = false,
        dragSX = 0,
        dragSY = 0,
        dragVX = 0,
        dragVY = 0,
        dragGrabOX = 0,
        dragGrabOY = 0,
        labelDeg = 2,
        flow = 1,
        resting = false,
        moving = true,
    }
end

local function clamp01(v: number): number
    return if v < 0 then 0 elseif v > 1 then 1 else v
end

local function hexRgba(r: number, g: number, b: number, a: number): string
    local ai = math.clamp(math.floor(a * 255 + 0.5), 0, 255)
    return string.format("#%02x%02x%02x%02x", math.clamp(math.floor(r), 0, 255), math.clamp(math.floor(g), 0, 255), math.clamp(math.floor(b), 0, 255), ai)
end

local function springOut(t: number): number
    local c1 = 1.25
    local c3 = c1 + 1
    local u = t - 1
    return 1 + c3 * u * u * u + c1 * u * u
end

local function topOf(p: string): string
    local slash = string.find(p, "/", 1, true)
    if slash then
        return string.sub(p, 1, slash - 1)
    end

    return ""
end

local function baseName(p: string): string
    local s = string.match(p, "([^/]+)$") or p
    return (string.gsub(s, "%.md$", ""))
end

local function mkRng(id: string): () -> number
    local h = 2166136261
    for i = 1, #id do
        h = (h * 16777619 + string.byte(id, i)) % 2147483647
    end

    return function()
        h = (h * 1103515245 + 12345) % 2147483647
        return (h % 100000) / 100000
    end
end

local function folderRgb(gs: GraphState, folder: string): (number, number, number)
    if folder == "" then
        return 164, 170, 182
    end

    local idx = 1
    for i, t in gs.tops do
        if t == folder then
            idx = i
            break
        end
    end

    local c = FOLDER_RGB[((idx - 1) % #FOLDER_RGB) + 1]
    return c[1], c[2], c[3]
end

local function tickPhysics(gs: GraphState, alpha: number, damp: number, s: number, maxStep: number)
    local nodes = gs.nodes
    local n = #nodes
    local dmp = math.pow(damp, s)
    for i = 1, n do
        local a = nodes[i]
        for j = i + 1, n do
            local b = nodes[j]
            local dx = a.x - b.x
            local dy = a.y - b.y
            local d2 = dx * dx + dy * dy
            if d2 <= 180000 then
                if d2 < 1 then
                    dx = (((i * 7 + j) % 5) - 2)
                    if dx == 0 then dx = 1 end
                    dy = (((i + j * 3) % 5) - 2)
                    if dy == 0 then dy = 1 end
                    d2 = dx * dx + dy * dy
                end

                local d = math.sqrt(d2)
                local f = ((2600 * alpha) / math.max(d2, 34)) * s
                local fx, fy = (dx / d) * f, (dy / d) * f
                a.vx += fx
                a.vy += fy
                b.vx -= fx
                b.vy -= fy
            end
        end
    end

    for _, e in gs.edges do
        local a, b = nodes[e[1]], nodes[e[2]]
        if a and b then
            local dx = b.x - a.x
            local dy = b.y - a.y
            local d = math.sqrt(dx * dx + dy * dy)
            if d < 1 then d = 1 end
            local f = (d - 84) * 0.052 * alpha * s
            local fx, fy = (dx / d) * f, (dy / d) * f
            a.vx += fx
            a.vy += fy
            b.vx -= fx
            b.vy -= fy
        end
    end

    for _, a in nodes do
        a.vx -= a.x * 0.015 * alpha * s
        a.vy -= a.y * 0.015 * alpha * s
        if a.fixed then
            a.vx = 0
            a.vy = 0
        else
            a.vx *= dmp
            a.vy *= dmp
            a.x += math.clamp(a.vx * s, -maxStep, maxStep)
            a.y += math.clamp(a.vy * s, -maxStep, maxStep)
        end
    end
end

function M.setSize(gs: GraphState, w: number, h: number)
    if w < 80 or h < 80 then
        return
    end

    local dw = math.abs(w - gs.w)
    local dh = math.abs(h - gs.h)
    local wasExact = gs.hasExactSize
    if wasExact and dw < 2 and dh < 2 then
        return
    end

    local oldW, oldH = gs.w, gs.h
    gs.w = w
    gs.h = h
    gs.hasExactSize = true
    if #gs.nodes > 0 then
        if not wasExact or not gs.userMovedCam then
            M.fitView(gs, not wasExact)
        else

            local shiftX = (w - oldW) * 0.5
            local shiftY = (h - oldH) * 0.5
            gs.viewX += shiftX
            gs.targetX += shiftX
            gs.viewY += shiftY
            gs.targetY += shiftY
        end
    end
end

function M.startBloom(gs: GraphState)
    local sum: { [string]: { number } } = {}
    for _, n in gs.nodes do
        local s = sum[n.top]
        if not s then
            s = { 0, 0, 0 }
            sum[n.top] = s
        end

        s[1] += n.x
        s[2] += n.y
        s[3] += 1
    end

    local topIndex: { [string]: number } = {}
    for i, t in gs.tops do topIndex[t] = i end
    for i, n in gs.nodes do
        local s = sum[n.top]
        if s and s[3] > 0 then
            n.ox = s[1] / s[3]
            n.oy = s[2] / s[3]
        else
            n.ox = 0
            n.oy = 0
        end

        local ti = (topIndex[n.top] or 1) - 1
        n.enterAt = gs.t + math.min(0.36, ti * 0.045 + ((i - 1) % 24) * 0.012)
        n.ef = 0
        n.es = 0
        n.labelAlpha = 0
    end

    gs.needBloom = false
end

function M.fitView(gs: GraphState, snap: boolean)
    if #gs.nodes == 0 then
        return
    end

    local x0, y0, x1, y1 = 1e9, 1e9, -1e9, -1e9
    for _, n in gs.nodes do
        if n.x < x0 then x0 = n.x end
        if n.y < y0 then y0 = n.y end
        if n.x > x1 then x1 = n.x end
        if n.y > y1 then y1 = n.y end
    end

    local bw = math.max(90, x1 - x0)
    local bh = math.max(90, y1 - y0)
    local k = math.clamp(math.min((gs.w - 130) / bw, (gs.h - 120) / bh), 0.25, 1.85)
    gs.targetK = k
    gs.targetX = CX - ((x0 + x1) * 0.5) * k
    gs.targetY = CY - ((y0 + y1) * 0.5) * k
    if snap then
        gs.viewK = gs.targetK
        gs.viewX = gs.targetX
        gs.viewY = gs.targetY
    end

    gs.needFit = false
end

function M.zoomAt(gs: GraphState, px: number, py: number, factor: number)
    gs.userMovedCam = true
    local k = math.clamp(gs.targetK * factor, 0.16, 4.2)
    local wx = (px - gs.targetX) / gs.targetK
    local wy = (py - gs.targetY) / gs.targetK
    gs.targetK = k
    gs.targetX = px - wx * k
    gs.targetY = py - wy * k
end

function M.focusNode(gs: GraphState, idx: number)
    local n = gs.nodes[idx]
    if not n then return end
    gs.selectedId = n.id
    local k = gs.targetK
    gs.targetX = CX - n.x * k
    gs.targetY = CY - n.y * k
end

function M.parseHitNode(val: string?): number
    if type(val) ~= "string" or string.sub(val, 1, 2) ~= "n:" then
        return 0
    end

    return tonumber(string.sub(val, 3)) or 0
end

function M.hitTest(gs: GraphState, px: number, py: number): number
    local best = 0
    local bestD2 = 1e18
    for i = #gs.nodes, 1, -1 do
        local n = gs.nodes[i]
        if n.ef > 0.2 then
            local r = math.max(16, n.sr + 8)
            local dx = n.sx - px
            local dy = n.sy - py
            local d2 = dx * dx + dy * dy
            if d2 <= r * r and d2 < bestD2 then
                best = i
                bestD2 = d2
            end
        end
    end

    return best
end

function M.sync(gs: GraphState, rawGraph: any)
    if type(rawGraph) ~= "table" or type(rawGraph.nodes) ~= "table" then
        return
    end

    if gs.dragging then
        return
    end

    local rawNodes = rawGraph.nodes
    local rawEdges = rawGraph.edges or {}
    local sig = tostring(#rawNodes) .. ":" .. tostring(#rawEdges) .. ":" .. tostring(rawNodes[1] and rawNodes[1].id or "")
        .. ":" .. (if gs.showGhost then "1" else "0") .. ":" .. gs.folderFilter
    if sig == gs.sig then
        return
    end

    gs.sig = sig

    local prevMap: { [string]: GraphNode } = {}
    for _, old in gs.nodes do prevMap[old.id] = old end

    local topSeen: { [string]: boolean } = {}
    local tops: { string } = {}
    for _, rn in rawNodes do
        if rn.exists ~= false then
            local tp = topOf(tostring(rn.path or rn.id))
            if tp ~= "" and not topSeen[tp] then
                topSeen[tp] = true
                table.insert(tops, tp)
            end
        end
    end

    table.sort(tops)
    gs.tops = tops

    local filtered: { any } = {}
    local keepSet: { [string]: boolean } = {}
    if gs.folderFilter ~= "" then
        for _, rn in rawNodes do
            if rn.exists ~= false and topOf(tostring(rn.path or rn.id)) == gs.folderFilter then
                keepSet[tostring(rn.id)] = true
            end
        end

        local linked: { [string]: boolean } = {}
        for _, re in rawEdges do
            local s, t = tostring(re.source or ""), tostring(re.target or "")
            if keepSet[s] then linked[t] = true end
            if keepSet[t] then linked[s] = true end
        end

        for _, rn in rawNodes do
            local id = tostring(rn.id)
            local ex = rn.exists ~= false
            if (ex or gs.showGhost) and (keepSet[id] or linked[id]) then
                table.insert(filtered, rn)
            end
        end
    else
        for _, rn in rawNodes do
            if rn.exists ~= false or gs.showGhost then
                table.insert(filtered, rn)
            end
        end
    end

    table.sort(filtered, function(a, b) return tostring(a.id) < tostring(b.id) end)

    local nodes: { GraphNode } = {}
    local byId: { [string]: number } = {}
    for i, rn in filtered do
        local id = tostring(rn.id)
        local path = tostring(rn.path or (if rn.exists ~= false then id else ""))
        local exists = rn.exists ~= false
        local old = prevMap[id]
        local ang = (i - 1) * 2.399963
        local rad = 24 * math.sqrt(i)
        local rnd = mkRng(id)
        local x = if old then old.x else math.cos(ang) * rad
        local y = if old then old.y else math.sin(ang) * rad
        local deg = tonumber(rn.degree) or 0
        local tags: { string } = {}
        if type(rn.tags) == "table" then
            for _, tg in rn.tags do table.insert(tags, tostring(tg)) end
        end

        local gn: GraphNode = {
            id = id,
            path = path,
            title = tostring(rn.title or rn.label or baseName(id)),
            folder = tostring(rn.folder or ""),
            top = if exists then topOf(path) else "",
            exists = exists,
            degree = deg,
            tags = tags,
            x = x,
            y = y,
            vx = 0,
            vy = 0,
            ox = x,
            oy = y,
            fixed = false,
            r = 4.8 + math.min(9.0, math.sqrt(math.max(0, deg)) * 2.1),
            nb = {},
            phX = rnd() * TAU,
            phY = rnd() * TAU,
            fqX = 0.58 + rnd() * 0.52,
            fqY = 0.54 + rnd() * 0.52,
            amp = (3.8 + rnd() * 3.4) / (1 + math.max(0, deg) * 0.18),
            dm = 1,
            dx = 0,
            dy = 0,
            enterAt = 0,
            ef = 1,
            es = 1,
            hoverScale = if old then old.hoverScale else 1,
            dimAlpha = if old then old.dimAlpha else 1,
            labelAlpha = if old then old.labelAlpha else 0,
            lwant = 0,
            sx = 0,
            sy = 0,
            sr = 6,
        }
        table.insert(nodes, gn)
        byId[id] = i
    end

    local edges: { { number } } = {}
    local ea: { number } = {}
    local seenE: { [string]: boolean } = {}
    for _, re in rawEdges do
        local ai = byId[tostring(re.source or "")]
        local bi = byId[tostring(re.target or "")]
        if ai and bi and ai ~= bi then
            local ek = if ai < bi then (tostring(ai) .. ":" .. tostring(bi)) else (tostring(bi) .. ":" .. tostring(ai))
            if not seenE[ek] then
                seenE[ek] = true
                table.insert(edges, { ai, bi })
                table.insert(ea, 0)
                table.insert(nodes[ai].nb, bi)
                table.insert(nodes[bi].nb, ai)
            end
        end
    end

    gs.nodes = nodes
    gs.byId = byId
    gs.edges = edges
    gs.ea = ea
    gs.hoverIdx = 0
    gs.amb = {}

    local degs: { number } = {}
    for _, n in nodes do table.insert(degs, n.degree) end
    table.sort(degs)
    gs.labelDeg = math.max(2, degs[math.max(1, math.floor(#degs * 0.8))] or 2)

    local iters = math.clamp(360000 // math.max(1, #nodes * #nodes), 12, 105)
    for i = 1, iters do
        tickPhysics(gs, math.max(0.035, 1 - i / iters), 0.62, 1, 28)
    end

    gs.alpha = FLOOR_ALPHA
    gs.userMovedCam = false
    gs.needBloom = true
    gs.needFit = true
end

function M.step(gs: GraphState, dt: number, searchQuery: string)
    if #gs.nodes == 0 then return end
    if gs.needFit then M.fitView(gs, true) end
    if gs.needBloom then M.startBloom(gs) end

    gs.t += dt
    local s = dt * 60
    local function kf(rate: number): number
        return 1 - math.exp(-rate * dt)
    end

    local decay = if gs.dragging and gs.dragNode > 0 then 0.988 else 0.974
    local floor = if gs.resting then 0 else FLOOR_ALPHA
    gs.alpha = floor + (math.max(gs.alpha, floor) - floor) * math.pow(decay, s)
    if gs.alpha > FLOOR_ALPHA + 0.004 or #gs.nodes <= 200 then
        tickPhysics(gs, gs.alpha, 0.87, s, 16)
    end

    local change = 0
    local function ease(value: number, target: number, rate: number): number
        local gap = target - value
        if math.abs(gap) < 0.004 then
            return target
        end

        change = math.max(change, math.abs(gap))
        return value + gap * rate
    end

    gs.driftMix = ease(gs.driftMix, if gs.drift and not gs.resting then 1 else 0, kf(3.0))
    gs.flow = ease(gs.flow, if gs.resting then 0 else 1, kf(3.0))

    local hov = if gs.hoverIdx >= 1 and gs.hoverIdx <= #gs.nodes then gs.hoverIdx else 0
    local dragN = if gs.dragging and gs.dragNode >= 1 and gs.dragNode <= #gs.nodes then gs.dragNode else 0
    local sel = if gs.selectedId ~= "" then (gs.byId[gs.selectedId] or 0) else 0
    local openIdx = if gs.openPath ~= "" then (gs.byId[gs.openPath] or 0) else 0

    local q = string.lower(searchQuery or "")
    local qset: { [number]: boolean }? = nil
    if q ~= "" then
        local qs: { [number]: boolean } = {}
        for i, n in gs.nodes do
            if string.find(string.lower(n.title), q, 1, true) or string.find(string.lower(n.path), q, 1, true) then
                qs[i] = true
            end
        end

        qset = qs
    end

    local focusIdx = if dragN > 0 then dragN elseif hov > 0 then hov elseif qset then 0 else sel
    local hl: { [number]: boolean }? = nil
    if focusIdx > 0 then
        local hset: { [number]: boolean } = { [focusIdx] = true }
        for _, nb in gs.nodes[focusIdx].nb do hset[nb] = true end
        hl = hset
    end

    local kh, kd, kl, km = kf(15), kf(10), kf(12), kf(10)
    for i, n in gs.nodes do
        n.ef = clamp01((gs.t - n.enterAt) / 0.42)
        n.es = if n.ef >= 1 then 1 else springOut(n.ef)
        local hs = if i == dragN then 1.38 elseif i == hov then 1.32 elseif i == sel then 1.18 else 1.0
        n.hoverScale = ease(n.hoverScale, hs, kh)
        local dtgt = if hl then (if hl[i] then 1 else 0.2) elseif qset then (if qset[i] then 1 else 0.2) else 1
        n.dimAlpha = ease(n.dimAlpha, dtgt, kd)
        n.labelAlpha = ease(n.labelAlpha, n.lwant, kl)
        n.dm = ease(n.dm, if n.fixed then 0 else 1, km)
        change = math.max(change, 1 - n.ef, math.abs(n.vx), math.abs(n.vy))
        local amp = n.amp * n.dm * gs.driftMix
        n.dx = amp * math.sin(n.fqX * gs.t + n.phX)
        n.dy = amp * math.sin(n.fqY * gs.t + n.phY)
    end

    local ke = kf(11)
    for ei, e in gs.edges do
        local a, b = e[1], e[2]
        local tgt = if a == dragN or b == dragN or a == hov or b == hov then 1.0
            elseif a == sel or b == sel or a == openIdx or b == openIdx then 0.78
            else 0
        gs.ea[ei] = ease(gs.ea[ei], tgt, ke)
        change = math.max(change, gs.ea[ei] * gs.flow)
    end

    local keepAmb: { { e: number, t0: number, dur: number } } = {}
    for _, pl in gs.amb do
        if gs.t - pl.t0 < pl.dur and pl.e <= #gs.edges then
            table.insert(keepAmb, pl)
        end
    end

    gs.amb = keepAmb
    if not gs.resting and gs.driftMix > 0.35 and #gs.edges > 0 and gs.t >= gs.nextAmb and #gs.amb < 5 then
        local idx = (math.floor(gs.t * 173 + #gs.amb * 7) % #gs.edges) + 1
        table.insert(gs.amb, { e = idx, t0 = gs.t, dur = 1.9 + ((idx % 5) * 0.26) })
        gs.nextAmb = gs.t + 0.42 + ((idx % 4) * 0.18)
    end

    local kc = 1 - math.pow(1 - 0.18, s)
    gs.viewX = ease(gs.viewX, gs.targetX, kc)
    gs.viewY = ease(gs.viewY, gs.targetY, kc)
    gs.viewK = ease(gs.viewK, gs.targetK, kc)
    local pulsing = sel > 0 and gs.flow > 0
    gs.moving = gs.dragging or pulsing or gs.driftMix > 0 or #gs.amb > 0 or change > 0.02
end

function M.buildCanvas(gs: GraphState, searchQuery: string): { { any } }
    local items: { { any } } = {}
    local nodes = gs.nodes
    if #nodes == 0 then
        table.insert(items, {
            "text",
            CX - 190,
            CY,
            "No project docs yet — add notes and connect them with [[wikilinks]] to populate the graph.",
            size = 13,
            weight = 500,
            ink = "--t3",
        })
        return items
    end

    local rk = math.clamp(math.sqrt(gs.viewK), 0.78, 1.55)
    for _, n in nodes do
        n.sx = (n.ox + (n.x - n.ox) * n.es) * gs.viewK + gs.viewX + n.dx
        n.sy = (n.oy + (n.y - n.oy) * n.es) * gs.viewK + gs.viewY + n.dy
        n.sr = n.r * rk * n.hoverScale * math.max(0.05, n.es)
    end

    local dragN = if gs.dragging and gs.dragNode >= 1 and gs.dragNode <= #nodes then gs.dragNode else 0
    local hov = if gs.hoverIdx >= 1 and gs.hoverIdx <= #nodes then gs.hoverIdx else 0
    local sel = if gs.selectedId ~= "" then (gs.byId[gs.selectedId] or 0) else 0
    local q = string.lower(searchQuery or "")
    local qset: { [number]: boolean }? = nil
    if q ~= "" then
        local qs: { [number]: boolean } = {}
        for i, n in nodes do
            if string.find(string.lower(n.title), q, 1, true) or string.find(string.lower(n.path), q, 1, true) then
                qs[i] = true
            end
        end

        qset = qs
    end

    local focusIdx = if dragN > 0 then dragN elseif hov > 0 then hov elseif qset then 0 else sel
    local hl: { [number]: boolean }? = nil
    if focusIdx > 0 then
        local hset: { [number]: boolean } = { [focusIdx] = true }
        for _, nb in nodes[focusIdx].nb do hset[nb] = true end
        hl = hset
    end

    local function addSegment(x1: number, y1: number, x2: number, y2: number, lw: number, col: string)
        local dx, dy = x2 - x1, y2 - y1
        local d = math.sqrt(dx * dx + dy * dy)
        if d < 0.5 then return end
        local ux, uy = dx / d, dy / d
        table.insert(items, {
            "transform",
            { ux, uy, -uy, ux, x1, y1 },
            {
                { "rect", 0, -lw * 0.5, d, lw, radius = lw * 0.5, fill = col },
            },
        })
    end

    for ei, e in gs.edges do
        local A, B = nodes[e[1]], nodes[e[2]]
        local fade = math.min(A.ef, B.ef)
        if fade > 0.02 then
            local ea = gs.ea[ei] or 0
            local isFaint = math.min(A.dimAlpha, B.dimAlpha) * fade < 0.6
            local col = if isFaint then "--l2" elseif ea > 0.25 then "--t3" else "--l4"
            local lw = 1.15 + 0.65 * ea
            addSegment(A.sx, A.sy, B.sx, B.sy, lw, col)
        end
    end

    local function addComet(x1: number, y1: number, x2: number, y2: number, u: number, r: number, g: number, b: number, op: number, len: number, w: number)
        if op < 0.04 then return end
        local dx, dy = x2 - x1, y2 - y1
        local d = math.sqrt(dx * dx + dy * dy)
        if d < 14 then return end
        local ux, uy = dx / d, dy / d
        local tailStart = math.max(0, d * u - len * 2.2)
        local coreStart = math.max(0, d * u - len)
        local headEnd = math.min(d, d * u + len * 0.75)
        local tailLen = headEnd - tailStart
        local coreLen = headEnd - coreStart
        local hr = w * 0.85
        local cometItems: { { any } } = {}
        if tailLen > 1 then
            table.insert(cometItems, { "rect", tailStart, -(w + 2.8) * 0.5, tailLen, w + 2.8, radius = (w + 2.8) * 0.5, fill = hexRgba(r, g, b, op * 0.26) })
        end

        if coreLen > 1 then
            table.insert(cometItems, { "rect", coreStart, -w * 0.5, coreLen, w, radius = w * 0.5, fill = hexRgba(r, g, b, op * 0.95) })
        end

        table.insert(cometItems, { "rect", headEnd - hr, -hr, hr * 2, hr * 2, radius = hr, fill = hexRgba(math.min(255, r + 45), math.min(255, g + 45), math.min(255, b + 45), op) })
        table.insert(items, {
            "transform",
            { ux, uy, -uy, ux, x1, y1 },
            cometItems,
        })
    end

    for ei, e in gs.edges do
        local ea = gs.ea[ei] or 0
        if ea * gs.flow > 0.04 then
            local A, B = nodes[e[1]], nodes[e[2]]
            local fade = math.min(A.ef, B.ef)
            if fade > 0.02 then
                local dist = math.sqrt((B.sx - A.sx) ^ 2 + (B.sy - A.sy) ^ 2)
                local cnt = if dist > 165 then 2 else 1
                for k = 0, cnt - 1 do
                    local u = (gs.t * 0.50 + ei * 0.37 + k * 0.5) % 1
                    local op = 0.96 * ea * gs.flow * fade * math.sqrt(math.max(0, math.sin(math.pi * u)))
                    addComet(A.sx, A.sy, B.sx, B.sy, u, 245, 184, 72, op, 9.0, 2.3)
                end
            end
        end
    end

    for _, pl in gs.amb do
        local e = gs.edges[pl.e]
        if e then
            local A, B = nodes[e[1]], nodes[e[2]]
            local u = clamp01((gs.t - pl.t0) / pl.dur)
            local op = 0.78 * math.sin(math.pi * u) * math.min(A.ef, B.ef) * math.min(A.dimAlpha, B.dimAlpha)
            addComet(A.sx, A.sy, B.sx, B.sy, u, 140, 156, 190, op, 7.5, 1.9)
        end
    end

    for i, n in nodes do
        if n.ef > 0.02 and n.sx > -200 and n.sy > -200 and n.sx < CANVAS_W + 200 and n.sy < CANVAS_H + 200 then
            local al = n.dimAlpha * math.min(1, n.ef * 1.6)
            local r, g, b = folderRgb(gs, n.top)
            local sr = n.sr
            local hitName = "n:" .. tostring(i)

            if i == dragN or i == hov or i == sel or n.degree >= 3 then
                local glowR = sr + (if i == dragN then 12 elseif i == hov or i == sel then 9 else 5)
                local glowA = al * (if i == dragN then 0.24 elseif i == hov or i == sel then 0.18 else 0.09)
                table.insert(items, {
                    "rect",
                    n.sx - glowR,
                    n.sy - glowR,
                    glowR * 2,
                    glowR * 2,
                    radius = glowR,
                    fill = hexRgba(r, g, b, glowA),
                })
            end

            if n.exists then
                table.insert(items, {
                    "rect",
                    n.sx - sr,
                    n.sy - sr,
                    sr * 2,
                    sr * 2,
                    radius = sr,
                    fill = hexRgba(r, g, b, al),
                    stroke = "--bg-1",
                    width = 1.4,
                })
            else

                table.insert(items, {
                    "rect",
                    n.sx - sr,
                    n.sy - sr,
                    sr * 2,
                    sr * 2,
                    radius = sr,
                    fill = "--bg-1",
                })
                local dashCol = if al > 0.6 then "--t3" else "--l3"
                for k = 0, 7 do
                    local a0 = (k * TAU) / 8
                    local a1 = a0 + (TAU / 16)
                    addSegment(n.sx + math.cos(a0) * sr, n.sy + math.sin(a0) * sr, n.sx + math.cos(a1) * sr, n.sy + math.sin(a1) * sr, 1.4, dashCol)
                end
            end

            if i == dragN then
                local dr = sr + 5.5
                table.insert(items, {
                    "rect",
                    n.sx - dr,
                    n.sy - dr,
                    dr * 2,
                    dr * 2,
                    radius = dr,
                    stroke = "--accent",
                    width = 1.8,
                })
            elseif i == sel then
                local pulse = math.sin(gs.t * 2.8) * 1.4 * gs.flow
                local r1 = sr + 4.0 + pulse
                local r2 = sr + 8.8 - pulse
                table.insert(items, {
                    "rect",
                    n.sx - r1,
                    n.sy - r1,
                    r1 * 2,
                    r1 * 2,
                    radius = r1,
                    stroke = "--accent",
                    width = 1.5,
                })
                table.insert(items, {
                    "rect",
                    n.sx - r2,
                    n.sy - r2,
                    r2 * 2,
                    r2 * 2,
                    radius = r2,
                    stroke = hexRgba(245, 184, 72, al * 0.42),
                    width = 1.1,
                })
            elseif n.hoverScale > 1.03 then
                local r1 = sr + 4.0
                table.insert(items, {
                    "rect",
                    n.sx - r1,
                    n.sy - r1,
                    r1 * 2,
                    r1 * 2,
                    radius = r1,
                    stroke = "--t2",
                    width = 1.3,
                })
            end

            local hr = math.max(16, sr + 8)
            table.insert(items, {
                "rect",
                n.sx - hr,
                n.sy - hr,
                hr * 2,
                hr * 2,
                radius = hr,
                hit = hitName,
            })
        end
    end

    local order: { number } = {}
    for i = 1, #nodes do table.insert(order, i) end
    table.sort(order, function(a, b)
        local pa = if a == dragN or a == hov or a == sel then 3 elseif hl and hl[a] then 2 elseif qset and qset[a] then 2 else 0
        local pb = if b == dragN or b == hov or b == sel then 3 elseif hl and hl[b] then 2 elseif qset and qset[b] then 2 else 0
        if pa ~= pb then return pa > pb end
        return nodes[a].degree > nodes[b].degree
    end)

    local boxes: { { number } } = {}
    local function overlaps(x0: number, y0: number, x1: number, y1: number): boolean
        for _, r in boxes do
            if x0 < r[3] + 6 and x1 + 6 > r[1] and y0 < r[4] + 3 and y1 + 3 > r[2] then
                return true
            end
        end

        return false
    end

    for _, i in order do
        local n = nodes[i]
        local pri = i == dragN or i == hov or i == sel or (hl ~= nil and hl[i] == true) or (qset ~= nil and qset[i] == true)
        local want = n.ef >= 0.85 and n.sx > -100 and n.sy > -100 and n.sx < CANVAS_W + 100 and n.sy < CANVAS_H + 100
        if want and not pri and (hl ~= nil or qset ~= nil) then
            want = false
        end

        local lbl = if #n.title > 28 then string.sub(n.title, 1, 27) .. "…" else n.title
        local tw = #lbl * 6.4
        local bx = n.sx - tw * 0.5
        local by = n.sy + n.sr + 14
        if want and not pri and overlaps(bx, by - 11, bx + tw, by + 4) then
            want = false
        end

        if want then
            table.insert(boxes, { bx, by - 11, bx + tw, by + 4 })
        end

        n.lwant = if want then 1 else 0
        if n.labelAlpha > 0.03 then
            table.insert(items, {
                "text",
                bx,
                by,
                lbl,
                size = 11,
                weight = if pri then 600 else 500,
                ink = if n.labelAlpha < 0.5 or n.dimAlpha < 0.6 then "--t4" elseif pri then "--t1" else "--t2",
            })
        end
    end

    if hov > 0 and dragN == 0 then
        local n = nodes[hov]
        local tipTxt = n.title .. " · " .. (if n.exists then (if n.top ~= "" then n.top else "Root") else "unresolved") .. " · " .. tostring(n.degree) .. (if n.degree == 1 then " link" else " links")
        local tw = #tipTxt * 6.3 + 20
        local tx = math.clamp(n.sx - tw * 0.5, 24, CANVAS_W - tw - 24)
        local ty = math.clamp(n.sy - n.sr - 36, 24, CANVAS_H - 36)
        table.insert(items, {
            "rect",
            tx,
            ty,
            tw,
            25,
            radius = 6,
            fill = "--bg-4",
            stroke = "--l3",
            width = 1,
        })
        table.insert(items, {
            "text",
            tx + 10,
            ty + 16,
            tipTxt,
            size = 11,
            weight = 500,
            ink = "--t1",
        })
    end

    return items
end

return M
