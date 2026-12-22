local dom = require("dom")
local h = dom.h

local U = {}

function U.fmtCompact(n: any): string
    local v = tonumber(n) or 0
    if v >= 1000000 then
        return string.format("%.1fM", v / 1000000)
    elseif v >= 1000 then
        return string.format("%.1fk", v / 1000)
    end

    return tostring(math.floor(v))
end

function U.fmtCtx(n: any): string
    local v = tonumber(n) or 0
    if v <= 0 then return "" end
    if v >= 1000000 then
        local m = v / 1000000
        if math.abs(m - math.floor(m + 0.5)) < 0.08 then
            return tostring(math.floor(m + 0.5)) .. "M"
        end

        return string.format("%.1fM", m)
    elseif v >= 1000 then
        return tostring(math.floor(v / 1000 + 0.5)) .. "K"
    end

    return tostring(math.floor(v))
end

function U.fmtBytes(n: any): string
    local v = tonumber(n) or 0
    if v >= 1024 * 1024 * 1024 then
        return string.format("%.2f GB", v / (1024 * 1024 * 1024))
    elseif v >= 1024 * 1024 then
        return string.format("%.1f MB", v / (1024 * 1024))
    elseif v >= 1024 then
        return string.format("%.0f KB", v / 1024)
    end

    return tostring(math.floor(v)) .. " B"
end

function U.fmtDuration(ms: any): string
    local v = tonumber(ms) or 0
    if v < 1000 then
        return tostring(math.floor(v)) .. "ms"
    end

    local s = math.floor(v / 1000)
    if s < 60 then
        return string.format("%.1fs", v / 1000)
    end

    local m = s // 60
    return string.format("%dm %ds", m, s % 60)
end

function U.fmtUsd(n: any): string
    local v = tonumber(n) or 0
    if v <= 0 then
        return "—"
    elseif v < 0.01 then
        return "<$0.01"
    end

    return string.format("$%.2f", v)
end

function U.sortedKeys(t: any): { string }
    local out: { string } = {}
    if type(t) ~= "table" then
        return out
    end

    for k, _ in t do
        if type(k) == "string" then
            table.insert(out, k)
        end
    end

    table.sort(out)
    return out
end

local PROV_RANK: { [string]: number } = {
    anthropic = 1,
    ["openai-codex"] = 2,
    openai = 3,
    ["google-ai-ultra"] = 4,
    google = 5,
    ["antigravity-cli"] = 6,
    openrouter = 7,
    xai = 8,
    deepseek = 9,
    groq = 10,
    mistral = 11,
    moonshot = 12,
    ["github-copilot"] = 13,
    stencil = 14,
    custom = 99,
}

function U.sortedProviderKeys(provs: any): { string }
    local keys = U.sortedKeys(provs)
    table.sort(keys, function(a, b)
        local ra = PROV_RANK[a] or 50
        local rb = PROV_RANK[b] or 50
        if ra ~= rb then return ra < rb end
        return a < b
    end)
    return keys
end

function U.trim(s: string?): string
    if not s then
        return ""
    end

    return (string.gsub(string.gsub(s, "^%s+", ""), "%s+$", ""))
end

local ARRAY_TAG = {}

function U.asArray(t: any): any
    local out: { any } = {}
    if type(t) == "table" then
        for i = 1, #t do
            out[i] = t[i]
        end
    end

    return { __tag = ARRAY_TAG, items = out }
end

function U.splitCsv(s: string?): { string }
    local out: { string } = {}
    if not s then
        return out
    end

    for part in string.gmatch(s, "[^,]+") do
        local t = U.trim(part)
        if t ~= "" then
            table.insert(out, t)
        end
    end

    return out
end

function U.join(arr: any, sep: string): string
    if type(arr) ~= "table" then
        return ""
    end

    local out: { string } = {}
    for _, v in arr do
        table.insert(out, tostring(v))
    end

    return table.concat(out, sep)
end

function U.contains(arr: any, val: string): boolean
    if type(arr) ~= "table" then
        return false
    end

    for _, v in arr do
        if tostring(v) == val then
            return true
        end
    end

    return false
end

function U.readyAccounts(snap: any): { { provider: string, profile: string, label: string, models: { any }, defaultModel: string } }
    local out = {}
    local provs = snap and snap.providers
    if type(provs) ~= "table" then
        return out
    end

    for _, pid in U.sortedProviderKeys(provs) do
        local p = provs[pid]
        if type(p) == "table" and p.enabled and type(p.profiles) == "table" then
            for _, pr in p.profiles do
                if pr.ready then
                    local models = if type(pr.models) == "table" and #pr.models > 0 then pr.models else {}
                    local def = tostring(pr.defaultModel or (models[1] and models[1].id) or (p.suggestedModels and p.suggestedModels[1]) or "")
                    local disp = tostring(pr.label or p.displayName or pid)
                    local lbl = disp .. " (" .. tostring(#models) .. ")"
                    table.insert(out, {
                        provider = pid,
                        profile = tostring(pr.name),
                        label = lbl,
                        models = models,
                        defaultModel = def,
                    })
                end
            end
        end
    end

    return out
end

function U.modelsFor(snap: any, provider: string, profile: string?): { any }
    local p = snap and snap.providers and snap.providers[provider]
    if type(p) ~= "table" then
        return {}
    end

    if type(p.profiles) == "table" then
        for _, pr in p.profiles do
            if (not profile or profile == "" or pr.name == profile) and type(pr.models) == "table" and #pr.models > 0 then
                return pr.models
            end
        end

        for _, pr in p.profiles do
            if type(pr.models) == "table" and #pr.models > 0 then
                return pr.models
            end
        end
    end

    local out = {}
    if type(p.suggestedModels) == "table" then
        for _, id in p.suggestedModels do
            table.insert(out, { id = tostring(id), name = tostring(id) })
        end
    end

    return out
end

function U.switchEl(key: string, on: boolean, onClick: (PaneUI, PaneEvent) -> ()): dom.VNode
    return h("button", key, {
        class = if on then "sw is-on" else "sw",
        attrs = { role = "switch", ["aria-checked"] = if on then "true" else "false" },
        on = { click = onClick },
    }, {
        h("span", key .. "-k", { class = "sw-knob" }),
    })
end

function U.modalEl(key: string, title: string, sub: string, bodyNodes: { dom.VNode }, footNodes: { dom.VNode }, onClose: (PaneUI, PaneEvent) -> (), closing: boolean?, cardClass: string?): dom.VNode
    local scrimCls = if closing then "modal-scrim is-leaving" else "modal-scrim is-entering"
    local cCls = if cardClass and cardClass ~= "" then ("modal-card " .. cardClass) else "modal-card"
    return h("div", key .. "-scrim", {
        class = scrimCls,
        layer = { tier = "modal", trap = "modal" },
        on = {
            click = function(u, ev)
                if ev.target == key .. "-scrim" then
                    onClose(u, ev)
                end
            end,
            dismiss = onClose,
        },
    }, {
        h("div", key .. "-card", { class = cCls }, {
            h("div", key .. "-hd", { class = "modal-head" }, {
                h("div", key .. "-ht", { class = "min-w-0" }, {
                    h("div", key .. "-ti", { class = "modal-title truncate", text = title }),
                    if sub ~= "" then h("div", key .. "-su", { class = "modal-sub truncate", text = sub }) else h("span", key .. "-su0", {}),
                }),
                h("button", key .. "-x", { class = "btn btn-ghost btn-sm", text = "×", on = { click = onClose } }),
            }),
            h("div", key .. "-bd", { class = "modal-body" }, bodyNodes),
            h("div", key .. "-ft", { class = "modal-foot" }, footNodes),
        }),
    })
end

function U.fieldEl(key: string, label: string, val: string, stamp: number, placeholder: string, onInput: (string) -> (), opts: { multiline: boolean?, mono: boolean?, password: boolean?, hint: string? }?): dom.VNode
    local o = opts or {}
    local tag = if o.multiline then "textarea" else "input"
    local cls = (if o.multiline then "textarea" else "input") .. (if o.mono then " mono" else "")
    local attrs: { [string]: string } = { placeholder = placeholder }
    if not o.multiline then
        attrs.type = if o.password then "password" else "text"
    end

    local kids: { dom.VNode } = {
        h("label", key .. "-l", { class = "field-label", text = label }),
        h(tag, key .. "-i", {
            class = cls,
            field = val,
            fieldStamp = stamp,
            attrs = attrs,
            debounce = 60,
            on = {
                input = function(_u, ev)
                    onInput(ev.value or "")
                end,
            },
        }),
    }
    if o.hint and o.hint ~= "" then
        table.insert(kids, h("div", key .. "-h", { class = "field-hint", text = o.hint }))
    end

    return h("div", key, { class = "field" }, kids)
end

function U.meterEl(key: string, pct: number, tone: string?): dom.VNode
    local clamped = math.clamp(math.floor(pct + 0.5), 0, 100)
    local tens = math.floor(clamped / 10)
    local ones = clamped % 10
    local fillCls = "bar-fill p-t" .. tostring(tens) .. " p-o" .. tostring(ones)
    if clamped == 0 then
        fillCls = fillCls .. " is-zero"
    else
        fillCls = fillCls .. " is-nonzero"
    end

    if tone and tone ~= "" then
        fillCls = fillCls .. " is-" .. tone
    end

    return h("div", key, { class = "bar-track" }, {
        h("div", key .. "-f", { class = fillCls }),
    })
end

U.JSON_NULL = {} :: any

local function escapeJsonStr(s: string): string
    local r = string.gsub(s, "\\", "\\\\")
    r = string.gsub(r, '"', '\\"')
    r = string.gsub(r, "\n", "\\n")
    r = string.gsub(r, "\r", "\\r")
    r = string.gsub(r, "\t", "\\t")
    r = string.gsub(r, "[%z\1-\31]", function(c)
        return string.format("\\u%04x", string.byte(c))
    end)
    return '"' .. r .. '"'
end

function U.jsonEncode(v: any): string
    if v == nil or v == U.JSON_NULL then
        return "null"
    end

    local tv = type(v)
    if tv == "boolean" then
        return if v then "true" else "false"
    elseif tv == "number" then
        if v ~= v or v == math.huge or v == -math.huge then return "0" end
        return tostring(v)
    elseif tv == "string" then
        return escapeJsonStr(v)
    elseif tv == "table" then
        if v.__tag == ARRAY_TAG then
            local items = v.items
            local parts: { string } = {}
            if type(items) == "table" then
                for i = 1, #items do
                    table.insert(parts, U.jsonEncode(items[i]))
                end
            end

            return "[" .. table.concat(parts, ",") .. "]"
        end

        local n = #v
        local isArr = true
        local count = 0
        for k, _ in v do
            count += 1
            if type(k) ~= "number" or k < 1 or k > n or math.floor(k) ~= k then
                isArr = false
                break
            end
        end

        if isArr and count > 0 then
            local parts: { string } = {}
            for i = 1, n do
                table.insert(parts, U.jsonEncode(v[i]))
            end

            return "[" .. table.concat(parts, ",") .. "]"
        else
            local parts: { string } = {}
            for k, val in v do
                if type(k) == "string" then
                    table.insert(parts, escapeJsonStr(k) .. ":" .. U.jsonEncode(val))
                end
            end

            return "{" .. table.concat(parts, ",") .. "}"
        end
    end

    return "null"
end

return U
