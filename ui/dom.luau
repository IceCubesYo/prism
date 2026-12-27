export type VNode = {
    k: string,
    tag: string,
    class: string?,
    text: string?,
    field: string?,
    fieldStamp: number?,
    attrs: { [string]: string }?,
    icon: string?,
    svg: string?,
    embed: { kind: "vector" | "diagram" | "math" | "native", source: string }?,
    canvas: { { any } }?,
    split: { first: string, grip: string, second: string, bp: number, column: boolean }?,
    layer: { tier: "modal" | "sheet" | "menu" | "popover" | "tooltip" | "hidden", trap: ("modal" | "stage" | "none")?, focus: string? }?,
    anchor: { target: string, side: string?, gap: number?, margin: number?, sizing: string?, point: { number }?, rect: { number }?, offset: { number }?, dismiss: boolean? }?,
    motion: { flip: number?, bounce: number?, exit: number? }?,
    on: { [string]: (PaneUI, PaneEvent) -> () }?,
    shortcuts: { { chord: string, action: string, label: string?, category: string?, fn: (PaneUI, PaneEvent) -> () } }?,
    debounce: number?,
    follow: boolean?,
    children: { VNode }?,
}

type Mounted = {
    tag: string,
    parent: string,
    class: string?,
    text: string?,
    field: string?,
    fieldStamp: number?,
    attrs: { [string]: string }?,
    icon: string?,
    svg: string?,
    embedKind: string?,
    embedSource: string?,
    layerTier: string?,
    anchorSig: string?,
    splitKey: string?,
    motionSet: boolean,
    bound: { [string]: boolean },
    shortcutChords: { [string]: boolean },
    children: { string },
}

export type Renderer = {
    mounted: { [string]: Mounted },
    handlers: { [string]: { [string]: (PaneUI, PaneEvent) -> () } },
    shortcutFns: { [string]: { [string]: (PaneUI, PaneEvent) -> () } },
    render: (self: Renderer, ui: PaneUI, roots: { VNode }) -> (),
    dispatch: (self: Renderer, ui: PaneUI, ev: PaneEvent) -> boolean,
    reset: (self: Renderer) -> (),
}

local dom = {}

function dom.h(tag: string, key: string, props: { [string]: any }?, children: { VNode }?): VNode
    local p = props or {}
    return {
        k = key,
        tag = tag,
        class = p.class,
        text = p.text,
        field = p.field,
        fieldStamp = p.fieldStamp,
        attrs = p.attrs,
        icon = p.icon,
        svg = p.svg,
        embed = p.embed,
        canvas = p.canvas,
        split = p.split,
        layer = p.layer,
        anchor = p.anchor,
        motion = p.motion,
        on = p.on,
        shortcuts = p.shortcuts,
        debounce = p.debounce,
        follow = p.follow,
        children = children,
    }
end

local function removeSubtree(self: Renderer, ui: PaneUI, key: string)
    local m = self.mounted[key]
    if not m then
        return
    end

    for _, ck in m.children do
        removeSubtree(self, ui, ck)
    end

    self.mounted[key] = nil
    self.handlers[key] = nil
    self.shortcutFns[key] = nil
    pcall(ui.remove, key)
end

local function reconcileNode(self: Renderer, ui: PaneUI, parent: string, node: VNode, seen: { [string]: boolean })
    local k = node.k
    seen[k] = true
    local prev = self.mounted[k]

    if prev and (prev.tag ~= node.tag or prev.parent ~= parent) then
        removeSubtree(self, ui, k)
        prev = nil
    end

    if not prev then
        ui.el(k, parent, node.tag)
        prev = {
            tag = node.tag,
            parent = parent,
            class = nil,
            text = nil,
            field = nil,
            fieldStamp = nil,
            attrs = {},
            icon = nil,
            svg = nil,
            embedKind = nil,
            embedSource = nil,
            layerTier = nil,
            anchorSig = nil,
            splitKey = nil,
            motionSet = false,
            bound = {},
            shortcutChords = {},
            children = {},
        }
        self.mounted[k] = prev
    end

    local m = prev :: Mounted

    if node.class ~= m.class then
        ui.classes(k, node.class or "")
        m.class = node.class
    end

    if node.text ~= m.text then
        ui.text(k, node.text or "")
        m.text = node.text
    end

    if node.field ~= nil and (m.field == nil or (node.fieldStamp ~= nil and node.fieldStamp ~= m.fieldStamp)) then
        if node.field == m.field then
            ui.field(k, node.field .. " ")
        end

        ui.field(k, node.field)
        m.field = node.field
        m.fieldStamp = node.fieldStamp
    end

    local nextAttrs = node.attrs or {}
    local prevAttrs = m.attrs or {}
    for ak, _ in prevAttrs do
        if nextAttrs[ak] == nil then
            ui.unset(k, ak)
        end
    end

    for ak, av in nextAttrs do
        if prevAttrs[ak] ~= av then
            ui.attr(k, ak, av)
        end
    end

    local copiedAttrs: { [string]: string } = {}
    for ak, av in nextAttrs do
        copiedAttrs[ak] = av
    end

    m.attrs = copiedAttrs

    if node.icon ~= m.icon then
        if node.icon and node.icon ~= "" then
            pcall(ui.icon, k, node.icon)
        end

        m.icon = node.icon
    end

    if node.svg ~= m.svg then
        if node.svg and node.svg ~= "" then
            pcall(ui.svg, k, node.svg)
        end

        m.svg = node.svg
    end

    if node.embed then
        if m.embedKind ~= node.embed.kind or m.embedSource ~= node.embed.source then
            pcall(ui.embed, k, node.embed.kind, node.embed.source)
            m.embedKind = node.embed.kind
            m.embedSource = node.embed.source
        end
    end

    if node.debounce and not m.bound["__debounce"] then
        ui.debounce(k, node.debounce)
        m.bound["__debounce"] = true
    end

    if node.follow and not m.bound["__follow"] then
        ui.follow(k)
        m.bound["__follow"] = true
    end

    if node.motion and not m.motionSet then
        ui.motion(k, node.motion)
        m.motionSet = true
    end

    if node.on then
        self.handlers[k] = node.on
        for evName, _ in node.on do
            if not m.bound[evName] then
                if evName ~= "hit" and evName ~= "hover" and evName ~= "confirm" and evName ~= "menu" and evName ~= "resize" and evName ~= "shortcut" then
                    pcall(ui.bind, k, evName :: any)
                end

                m.bound[evName] = true
            end
        end
    else
        self.handlers[k] = nil
    end

    if node.shortcuts then
        local fns: { [string]: (PaneUI, PaneEvent) -> () } = {}
        local activeChords: { [string]: boolean } = {}
        for _, sc in node.shortcuts do
            fns[sc.action] = sc.fn
            activeChords[sc.chord] = true
            if not m.shortcutChords[sc.chord] then
                ui.shortcut(k, sc.chord, sc.action, if sc.label then { label = sc.label, category = sc.category } else nil)
                m.shortcutChords[sc.chord] = true
            end
        end

        for oldChord, _ in m.shortcutChords do
            if not activeChords[oldChord] then
                ui.shortcut(k, oldChord, nil)
                m.shortcutChords[oldChord] = nil
            end
        end

        self.shortcutFns[k] = fns
    else
        if next(m.shortcutChords) ~= nil then
            for oldChord, _ in m.shortcutChords do
                ui.shortcut(k, oldChord, nil)
            end

            m.shortcutChords = {}
        end

        self.shortcutFns[k] = nil
    end

    local nextChildren = node.children or {}
    local nextOrder: { string } = {}
    local nextSet: { [string]: boolean } = {}
    for _, ch in nextChildren do
        table.insert(nextOrder, ch.k)
        nextSet[ch.k] = true
    end

    for _, oldK in m.children do
        if not nextSet[oldK] then
            removeSubtree(self, ui, oldK)
        end
    end

    for _, ch in nextChildren do
        reconcileNode(self, ui, k, ch, seen)
    end

    local orderChanged = #m.children ~= #nextOrder
    if not orderChanged then
        for i = 1, #nextOrder do
            if m.children[i] ~= nextOrder[i] then
                orderChanged = true
                break
            end
        end
    end

    if orderChanged and #nextOrder > 1 then
        for i = #nextOrder, 1, -1 do
            local beforeK = if i < #nextOrder then nextOrder[i + 1] else nil
            pcall(ui.insert, nextOrder[i], k, beforeK)
        end
    end

    m.children = nextOrder

    if node.split then
        local sp = node.split
        local sk = sp.first .. "|" .. sp.grip .. "|" .. sp.second .. "|" .. tostring(sp.column)
        if m.splitKey ~= sk then
            pcall(ui.split, k, sp.first, sp.grip, sp.second, sp.bp, sp.column)
            m.splitKey = sk
        end
    end

    if node.layer then
        if m.layerTier ~= node.layer.tier then
            pcall(ui.layer, k, node.layer.tier, { trap = node.layer.trap, focus = node.layer.focus })
            m.layerTier = node.layer.tier
        end
    elseif m.layerTier ~= nil then
        pcall(ui.layer, k, "hidden")
        m.layerTier = nil
    end

    if node.anchor then
        local a = node.anchor
        local pt = if type(a.point) == "table" then (tostring(a.point[1] or 0) .. "," .. tostring(a.point[2] or 0)) else ""
        local rc = if type(a.rect) == "table" then (tostring(a.rect[1] or 0) .. "," .. tostring(a.rect[2] or 0) .. "," .. tostring(a.rect[3] or 0) .. "," .. tostring(a.rect[4] or 0)) else ""
        local off = if type(a.offset) == "table" then (tostring(a.offset[1] or 0) .. "," .. tostring(a.offset[2] or 0)) else ""
        local sig = tostring(a.target) .. "|" .. tostring(a.side or "") .. "|" .. tostring(a.gap or "") .. "|" .. tostring(a.margin or "") .. "|" .. tostring(a.sizing or "") .. "|" .. pt .. "|" .. rc .. "|" .. off .. "|" .. tostring(a.dismiss ~= false)
        if m.anchorSig ~= sig then
            pcall(ui.anchor, k, a.target, {
                side = a.side,
                gap = a.gap,
                margin = a.margin,
                sizing = a.sizing,
                point = a.point,
                rect = a.rect,
                offset = a.offset,
                dismiss = a.dismiss,
            })
            m.anchorSig = sig
        end
    else
        m.anchorSig = nil
    end

    if node.canvas then
        pcall(ui.canvas, k, node.canvas)
    end
end

function dom.new(): Renderer
    local rootChildren: { string } = {}
    local r: any = {
        mounted = {},
        handlers = {},
        shortcutFns = {},
    }

    function r:render(ui: PaneUI, roots: { VNode })
        local seen: { [string]: boolean } = {}
        local nextRoots: { string } = {}
        local nextSet: { [string]: boolean } = {}
        for _, node in roots do
            table.insert(nextRoots, node.k)
            nextSet[node.k] = true
        end

        for _, oldK in rootChildren do
            if not nextSet[oldK] then
                removeSubtree(self, ui, oldK)
            end
        end

        for _, node in roots do
            reconcileNode(self, ui, "", node, seen)
        end

        if #nextRoots > 1 then
            local changed = #rootChildren ~= #nextRoots
            if not changed then
                for i = 1, #nextRoots do
                    if rootChildren[i] ~= nextRoots[i] then
                        changed = true
                        break
                    end
                end
            end

            if changed then
                for i = #nextRoots, 1, -1 do
                    local beforeK = if i < #nextRoots then nextRoots[i + 1] else nil
                    pcall(ui.insert, nextRoots[i], "", beforeK)
                end
            end
        end

        rootChildren = nextRoots
    end

    function r:dispatch(ui: PaneUI, ev: PaneEvent): boolean
        if ev.ev == "shortcut" then
            local sf = self.shortcutFns[ev.key]
            if sf and sf[ev.value] then
                sf[ev.value](ui, ev)
                return true
            end

            return false
        end

        local h = self.handlers[ev.key]
        if h and ev.ev == "submit" and h.input then
            h.input(ui, ev)
            h = self.handlers[ev.key]
        end

        if h and h[ev.ev] then
            h[ev.ev](ui, ev)
            return true
        end

        return false
    end

    function r:reset()
        self.mounted = {}
        self.handlers = {}
        self.shortcutFns = {}
        rootChildren = {}
    end

    return r :: Renderer
end

return dom
