local dom = require("dom")
local h = dom.h

local PRISM_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M12 3 21 19.5H3z"/><path d="M12 3v16.5M12 13l9 6.5M12 13 3 19.5"/></svg>'

local MENU_ROWS = {
    { id = "swarm", label = "Swarm & Agents" },
    { id = "vault", label = "Vault & Link Graph" },
    { id = "providers", label = "Providers (OMP)" },
    { id = "routing", label = "Category Routing" },
    { id = "disassembler", label = "Tern Disassembler" },
    { id = "mcps", label = "MCP Servers" },
    { id = "notes", label = "Persistent Notes" },
    { id = "usage", label = "Usage & Quotas" },
    { id = "settings", label = "Settings & Keybinds" },
    "-",
    { id = "toggle_sidebar", label = "Toggle Sidebar" },
    { id = "quick_run", label = "Quick Run Agent…" },
    { id = "quick_vault", label = "Quick Search Vault…" },
}

local renderer = dom.new()
local curModel: any = {}

local function render(ui: PaneUI)
    local m = curModel or {}
    local active = tonumber(m.activeRuns) or 0
    local isOpen = m.hubOpen == true
    local lbl = if active > 0 then (tostring(active) .. " live") else "Prism"
    local cls = "pb-btn"
    if active > 0 then
        cls = cls .. " is-live"
    elseif isOpen then
        cls = cls .. " is-open"
    end

    local tip = if active > 0
        then ("Prism — " .. tostring(active) .. " running agent(s) · Click to toggle · Right-click for menu")
        else "Toggle Prism (Alt+Shift+G) · Right-click for tabs"

    renderer:render(ui, {
        h("button", "pb-main", {
            class = cls,
            attrs = { title = tip },
            on = {
                click = function(u)
                    u.send("toggle_hub", "click", "")
                end,
                contextmenu = function(u, ev)
                    u.menu("pb-main", MENU_ROWS, { x = ev.clientX, y = ev.clientY })
                end,
                menu = function(u, ev)
                    local v = tostring(ev.value or "")
                    if v == "" then
                        return
                    end

                    if v == "toggle_sidebar" or v == "quick_run" or v == "quick_vault" then
                        u.send(v, "click", "")
                    else
                        u.send("open_tab", "click", v)
                    end
                end,
            },
        }, {
            h("span", "pb-ico", { class = "pb-ico", svg = PRISM_SVG }),
            h("span", "pb-lbl", { class = "pb-lbl", text = lbl }),
        }),
    })
end

return {
    mount = function(ui: PaneUI, model: any)
        curModel = model or {}
        render(ui)
    end,
    update = function(ui: PaneUI, model: any)
        curModel = model or {}
        render(ui)
    end,
    event = function(ui: PaneUI, ev: PaneEvent)
        renderer:dispatch(ui, ev)
    end,
    unmount = function()
        renderer:reset()
    end,
}
