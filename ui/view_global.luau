local dom = require("dom")
local U = require("util")
local h = dom.h

local M = {}

local OMP_AGENTS: { [string]: string } = {
    reading = "scout",
    review = "reviewer",
    security = "security-reviewer",
    coding = "task",
    summarization = "sonic",
    debugging = "debugger",
    architecture = "architect",
    frontend = "frontend",
    reversing = "reverser",
    testing = "tester",
    research = "researcher",
    design = "designer",
    performance = "perf",
    devops = "devops",
    data = "data",
    writing = "writer",
    art = "artist",
    ["3d"] = "modeler-3d",
    general = "task",
    automation = "automator",
    brainstorming = "brainstormer",
    translation = "translator",
}

local function ompAgentFor(cid: string): string
    if OMP_AGENTS[cid] then
        return OMP_AGENTS[cid]
    end

    return "prism-" .. cid
end

local ROUTE_GROUPS: { { id: string, label: string } } = {
    { id = "all", label = "All" },
    { id = "engineering", label = "Engineering" },
    { id = "analysis", label = "Analysis" },
    { id = "research", label = "Research" },
    { id = "creative", label = "Creative" },
    { id = "automation", label = "Automation" },
    { id = "custom", label = "Custom" },
}

function M.renderProviders(st: any, snap: any, actions: any): { dom.VNode }
    local provs = snap and snap.providers or {}
    local omp = snap and snap.omp or {}
    local ompVer = tostring(omp.version or "")
    local totalModels = tonumber(omp.totalModels) or 0
    local provCount = tonumber(omp.providerCount) or 0
    local out: { dom.VNode } = {}

    table.insert(out, h("div", "pr-omp-ban", { class = "omp-banner mb-14" }, {
        h("div", "pr-obi", { class = "min-w-0" }, {
            h("div", "pr-obt", {
                class = "cell-main",
                text = if omp.installed
                    then ("Linked directly to OMP" .. (if ompVer ~= "" then (" v" .. ompVer) else "") .. " · " .. tostring(provCount) .. " providers · " .. tostring(totalModels) .. " models")
                    else "OMP not detected — install OMP inside Tern Settings › Agents",
            }),
            h("div", "pr-obd", {
                class = "cell-sub",
                text = "OMP manages all OAuth sessions, API keys, token refreshes, and 40+ provider model catalogs. Any account you log into via OMP appears here automatically.",
            }),
        }),
        h("div", "pr-oba", { class = "row-inline" }, {
            h("button", "pr-omp-ref", {
                class = "btn btn-sm",
                text = "Refresh catalog",
                on = { click = function(u) actions.callTool(u, "ai_hub_omp_refresh_models", {}) end },
            }),
        }),
    }))

    local rows: { dom.VNode } = {
        h("div", "pr-th", { class = "tbl-head g-providers" }, {
            h("span", "pr-th1", { text = "OMP Provider & Account" }),
            h("span", "pr-th2", { text = "Status & Quota" }),
            h("span", "pr-th3", { text = "Default model" }),
            h("span", "pr-th4", { class = "t-right", text = "Actions" }),
        }),
    }

    local count = 0
    for _, pid in U.sortedKeys(provs) do
        local p = provs[pid]
        if type(p) == "table" and type(p.profiles) == "table" then
            for _, pr in p.profiles do
                if pr.ready then
                    count += 1
                    local k = pid .. ":" .. tostring(pr.name)
                    local models = if type(pr.models) == "table" then pr.models else {}
                    local defModel = if pr.defaultModel and pr.defaultModel ~= "" then tostring(pr.defaultModel) else "Not set"
                    local credLbl = tostring(pr.credentialType or pr.authType or "omp")
                    local statusTxt = tostring(pr.statusText or pr.email or pr.accountHint or "Connected in OMP")
                    local quotaTag = ""
                    if type(pr.quotas) == "table" and #pr.quotas > 0 then
                        local q0 = pr.quotas[1]
                        quotaTag = tostring(q0.windowLabel or q0.label or "quota") .. ": " .. tostring(tonumber(q0.usedPct) or 0) .. "%"
                    end

                    table.insert(rows, h("div", "pr-r-" .. k, { class = "tbl-row g-providers" }, {
                        h("div", "pr-c1-" .. k, { class = "min-w-0" }, {
                            h("div", "pr-n-" .. k, { class = "cell-main truncate", text = tostring(pr.label or p.displayName or pid) }),
                            h("div", "pr-s-" .. k, { class = "cell-sub mono truncate", text = pid .. " · " .. credLbl .. " · " .. tostring(#models) .. (if #models == 1 then " model" else " models") }),
                        }),
                        h("div", "pr-c2-" .. k, { class = "row-inline min-w-0" }, {
                            h("span", "pr-st-" .. k, { class = "t-ok truncate", text = statusTxt }),
                            if quotaTag ~= "" then h("span", "pr-qt-" .. k, { class = "tag mono", text = quotaTag }) else h("span", "pr-q0-" .. k, {}),
                        }),
                        h("div", "pr-c3-" .. k, { class = "mono cell-sub truncate", text = defModel }),
                        h("div", "pr-c4-" .. k, { class = "cell-acts" }, {
                            h("button", "pr-bm-" .. k, {
                                class = "btn btn-sm",
                                text = "Models (" .. tostring(#models) .. ")",
                                on = {
                                    click = function(u)
                                        st.setDraft("models:target", k)
                                        st.setDraft("models:q", "")
                                        actions.openModal(u, "models")
                                    end,
                                },
                            }),
                        }),
                    }))
                end
            end
        end
    end

    if count == 0 then
        table.insert(rows, h("div", "pr-empty", { class = "empty-box", text = "No OMP accounts linked yet. Sign in via OMP (/login), then click Refresh." }))
    end

    table.insert(out, h("div", "pr-tbl", { class = "tbl" }, rows))

    if st.modal == "models" then
        local tgt = st.draft("models:target", "")
        local pid, profName = string.match(tgt, "^([^:]+):(.+)$")
        local p = pid and provs[pid]
        local foundPr: any = nil
        if type(p) == "table" and type(p.profiles) == "table" then
            for _, pr in p.profiles do
                if tostring(pr.name) == profName then
                    foundPr = pr
                    break
                end
            end
        end

        local models = if foundPr and type(foundPr.models) == "table" then foundPr.models else {}
        local curDef = tostring(foundPr and foundPr.defaultModel or "")
        local mq = string.lower(U.trim(st.draft("models:q", "")))
        local mRows: { dom.VNode } = {}
        local shownM = 0
        for i, mm in models do
            local mid = tostring(mm.id or mm)
            local mname = tostring(mm.name or mid)
            if mq == "" or string.find(string.lower(mid .. " " .. mname), mq, 1, true) then
                shownM += 1
                if shownM <= 120 then
                    local isDef = mid == curDef
                    local metaParts: { string } = {}
                    if mname ~= mid then table.insert(metaParts, mname) end
                    local ctxStr = U.fmtCtx(mm.contextWindow)
                    if ctxStr ~= "" then table.insert(metaParts, ctxStr .. " ctx") end
                    if mm.reasoning then table.insert(metaParts, "thinking") end
                    if type(mm.input) == "table" and U.contains(mm.input, "image") then table.insert(metaParts, "vision") end
                    if mm.pricingStatus == "free" then table.insert(metaParts, "free") end
                    table.insert(mRows, h("div", "mod-r-" .. tostring(i), { class = "kv-row" }, {
                        h("div", "mod-i-" .. tostring(i), { class = "kv-info" }, {
                            h("div", "mod-n-" .. tostring(i), { class = "cell-main mono", text = mid }),
                            h("div", "mod-d-" .. tostring(i), { class = "cell-sub", text = table.concat(metaParts, " · ") }),
                        }),
                        if isDef
                            then h("span", "mod-cur-" .. tostring(i), { class = "tag", text = "Default" })
                            else h("button", "mod-set-" .. tostring(i), {
                                class = "btn btn-ghost btn-sm",
                                text = "Set default",
                                on = {
                                    click = function(u)
                                        if pid then
                                            actions.callTool(u, "ai_hub_set_omp_default_model", { provider = pid, model = mid })
                                        end
                                    end,
                                },
                            }),
                    }))
                end
            end
        end

        if #mRows == 0 then
            table.insert(mRows, h("div", "mod-0", { class = "empty-box", text = "No models match this filter." }))
        end

        table.insert(out, U.modalEl("m-mods", tostring(foundPr and foundPr.label or pid or tgt) .. " · " .. tostring(#models) .. " Models", "Live catalog from OMP — click Set default to change default routing model.", {
            h("input", "mod-search", {
                class = "input",
                field = st.draft("models:q", ""),
                fieldStamp = st.modalStamp,
                attrs = { placeholder = "Filter models…" },
                debounce = 70,
                on = { input = function(u, ev)
                    st.setDraft("models:q", ev.value or "")
                    actions.redraw(u)
                end },
            }),
            h("div", "mod-list", {}, mRows),
        }, {
            h("span", "mod-f0", { class = "t-dim", text = tostring(shownM) .. " matching model(s) synced from OMP." }),
            h("button", "mod-ok", { class = "btn btn-sm", text = "Close", on = { click = function(u) actions.closeModal(u) end } }),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    return out
end

function M.renderRouting(st: any, snap: any, model: any, actions: any): { dom.VNode }
    local cats = snap and snap.categories or {}
    local q = string.lower(U.trim(st.routeSearch or ""))
    local grpFilter = st.routeGroup or "all"
    local testerOpen = st.routeTesterOpen == true

    local grpChips: { dom.VNode } = {}
    for _, g in ROUTE_GROUPS do
        table.insert(grpChips, h("button", "rt-g-" .. g.id, {
            class = if grpFilter == g.id then "chip is-active" else "chip",
            text = g.label,
            on = { click = function(u)
                st.routeGroup = g.id
                actions.redraw(u)
            end },
        }))
    end

    local out: { dom.VNode } = {
        h("div", "rt-tb", { class = "toolbar mb-10" }, {
            h("div", "rt-tb-l", { class = "row-inline wrap" }, {
                h("input", "rt-search", {
                    class = "input max-w-300",
                    field = st.routeSearch or "",
                    fieldStamp = st.searchStamp,
                    attrs = { placeholder = "Filter routes (e.g. coding, reversing, 3d)…" },
                    debounce = 70,
                    on = { input = function(u, ev)
                        st.routeSearch = ev.value or ""
                        actions.redraw(u)
                    end },
                }),
                h("div", "rt-grps", { class = "chip-row" }, grpChips),
            }),
            h("div", "rt-tbr", { class = "row-inline" }, {
                h("button", "rt-tst-btn", {
                    class = if testerOpen then "btn btn-sm is-active" else "btn btn-sm",
                    text = "Test prompt",
                    on = { click = function(u)
                        st.routeTesterOpen = not testerOpen
                        actions.redraw(u)
                    end },
                }),
            }),
        }),
    }

    if testerOpen then
        local tRes = model and model.routeTest
        local tKids: { dom.VNode } = {
            h("div", "rt-trow", { class = "row-inline" }, {
                h("input", "rt-tin", {
                    class = "input",
                    field = st.draft("rt:testPrompt", ""),
                    fieldStamp = st.searchStamp,
                    attrs = { placeholder = "Describe a task to see which category, OMP provider, model, and tools it resolves to…" },
                    debounce = 60,
                    on = {
                        input = function(_u, ev) st.setDraft("rt:testPrompt", ev.value or "") end,
                        submit = function(u)
                            local pr = U.trim(st.draft("rt:testPrompt", ""))
                            if pr ~= "" then u.send("classify_task", "click", pr) end
                        end,
                    },
                }),
                h("button", "rt-tgo", {
                    class = "btn btn-primary btn-sm",
                    text = "Resolve",
                    on = {
                        click = function(u)
                            local pr = U.trim(st.draft("rt:testPrompt", ""))
                            if pr ~= "" then u.send("classify_task", "click", pr) end
                        end,
                    },
                }),
            }),
        }
        if type(tRes) == "table" and tRes.category then
            local r = tRes.resolved or {}
            local tgt = if r.provider then (tostring(r.provider) .. "/" .. tostring(r.model or "default")) else "unresolved"
            local ams: { string } = {}
            if type(tRes.attachedMcps) == "table" then
                for _, m in tRes.attachedMcps do table.insert(ams, tostring(m.id or m)) end
            elseif type(r.attachedMcps) == "table" then
                for _, m in r.attachedMcps do table.insert(ams, tostring(m.id or m)) end
            end

            local toolNote = if tRes.category == "reversing" then "Tern Disassembler + OMP dsm" elseif #ams > 0 then table.concat(ams, ", ") else "none"
            table.insert(tKids, h("div", "rt-tout", { class = "notice-bar" }, {
                h("span", "rt-tline", { class = "mono", text = tostring(tRes.category) .. " → " .. tgt .. " · Tools: " .. toolNote }),
            }))
        end

        table.insert(out, h("div", "rt-tester", { class = "tester-box" }, tKids))
    end

    local rows: { dom.VNode } = {
        h("div", "rt-th", { class = "tbl-head g-routes-full" }, {
            h("span", "rt-th1", { text = "Route" }),
            h("span", "rt-th2", { text = "Primary OMP Model" }),
            h("span", "rt-th3", { text = "Fallback" }),
            h("span", "rt-th4", { text = "Tools / MCPs" }),
            h("span", "rt-th5", { text = "Effort" }),
            h("span", "rt-th6", { class = "t-right", text = "Actions" }),
        }),
    }

    local shown = 0
    for _, cid in U.sortedKeys(cats) do
        local c = cats[cid]
        local cg = tostring(c.group or (if c.builtin then "engineering" else "custom"))
        local matchGrp = grpFilter == "all" or cg == grpFilter
        local p = c.primary or {}
        local res = c.resolved or {}
        local effProv = tostring(res.provider or p.provider or "")
        local effMod = tostring(res.model or p.model or "")
        local modelTxt = if effProv == "" then "No model chosen" elseif effMod == "" then "default" else effMod
        local hay = string.lower(cid .. " " .. tostring(c.label or "") .. " " .. effProv .. " " .. effMod)
        local matchQ = q == "" or string.find(hay, q, 1, true) ~= nil
        if matchGrp and matchQ then
            shown += 1
            local fb = c.fallback
            local attached = if res and type(res.attachedMcps) == "table" then res.attachedMcps else {}
            local mcpNames: { string } = {}
            if cid == "reversing" then
                table.insert(mcpNames, "Tern Disassembler")
            end

            for _, am in attached do table.insert(mcpNames, tostring(am.id)) end
            local fbTxt = if type(fb) == "table" and fb.provider then (tostring(fb.provider) .. " · " .. tostring(fb.model or "default")) else "None (denies)"
            if type(st.ctxTargets) == "table" then
                st.ctxTargets["rt-r-" .. cid] = { kind = "route", id = cid, cat = c }
            end

            local agName = ompAgentFor(cid)
            table.insert(rows, h("div", "rt-r-" .. cid, { class = "tbl-row g-routes-full" }, {
                h("div", "rt-c1-" .. cid, { class = "min-w-0" }, {
                    h("div", "rt-n-" .. cid, { class = "cell-main truncate", text = tostring(c.label or cid) }),
                    h("div", "rt-s-" .. cid, { class = "cell-sub mono truncate", text = cid .. " · agent:" .. agName }),
                }),
                h("div", "rt-c2-" .. cid, { class = "min-w-0" }, {
                    h("div", "rt-m-" .. cid, { class = "mono cell-main truncate", text = modelTxt }),
                    h("div", "rt-p-" .. cid, { class = "cell-sub mono truncate", text = if effProv ~= "" then effProv .. " (OMP)" else "Click Edit to pick one" }),
                }),
                h("div", "rt-c3-" .. cid, { class = "cell-sub mono truncate", text = fbTxt }),
                h("div", "rt-c4-" .. cid, { class = "cell-sub mono truncate", text = if #mcpNames > 0 then table.concat(mcpNames, ", ") else "—" }),
                h("div", "rt-c5-" .. cid, { class = "cell-sub mono", text = tostring(c.effort or "balanced") }),
                h("div", "rt-c6-" .. cid, { class = "cell-acts" }, {
                    h("button", "rt-ed-" .. cid, {
                        class = "btn btn-sm",
                        text = "Edit",
                        on = {
                            click = function(u)
                                st.clearDraftPrefix("rt:")
                                st.setDraft("rt:isNew", "0")
                                st.setDraft("rt:id", cid)
                                st.setDraft("rt:label", tostring(c.label or cid))
                                st.setDraft("rt:builtin", if c.builtin then "1" else "0")
                                st.setDraft("rt:group", cg)
                                st.setDraft("rt:effort", tostring(c.effort or "balanced"))
                                st.setDraft("rt:pp", effProv)
                                st.setDraft("rt:pprof", tostring(res.profile or p.profile or "omp"))
                                st.setDraft("rt:pm", effMod)
                                if type(fb) == "table" and fb.provider then
                                    st.setDraft("rt:fp", tostring(fb.provider))
                                    st.setDraft("rt:fprof", tostring(fb.profile or "omp"))
                                    st.setDraft("rt:fm", tostring(fb.model or ""))
                                else
                                    st.setDraft("rt:fp", "")
                                    st.setDraft("rt:fprof", "")
                                    st.setDraft("rt:fm", "")
                                end

                                st.setDraft("rt:hint", tostring(c.systemHint or ""))
                                local rawMcps: { string } = {}
                                for _, am in attached do table.insert(rawMcps, tostring(am.id)) end
                                st.setDraft("rt:mcps", table.concat(rawMcps, ","))
                                st.setDraft("rt:mq", "")
                                actions.openModal(u, "route-edit")
                            end,
                        },
                    }),
                }),
            }))
        end
    end

    if shown == 0 then
        table.insert(rows, h("div", "rt-empty", { class = "empty-box", text = "No routes match this filter." }))
    end

    table.insert(out, h("div", "rt-tbl", { class = "tbl" }, rows))

    if st.modal == "route-edit" then
        local isNew = st.draft("rt:isNew", "0") == "1"
        local isBuiltin = st.draft("rt:builtin", "0") == "1"
        local ready = U.readyAccounts(snap)
        local pp = st.draft("rt:pp", "")
        local pprof = st.draft("rt:pprof", "omp")
        local pm = st.draft("rt:pm", "")
        local fp = st.draft("rt:fp", "")
        local fprof = st.draft("rt:fprof", "")
        local fm = st.draft("rt:fm", "")
        local eff = st.draft("rt:effort", "balanced")
        local grp = st.draft("rt:group", "custom")
        local selMcps = U.splitCsv(st.draft("rt:mcps", ""))
        local mq = string.lower(U.trim(st.draft("rt:mq", "")))

        local priAcctChips: { dom.VNode } = {}
        for _, a in ready do
            local active = a.provider == pp
            local aid = a.provider .. "-" .. a.profile
            table.insert(priAcctChips, h("button", "rte-pa-" .. aid, {
                class = if active then "chip is-active" else "chip",
                text = a.label,
                on = {
                    click = function(u)
                        st.setDraft("rt:pp", a.provider)
                        st.setDraft("rt:pprof", a.profile)
                        st.setDraft("rt:pm", a.defaultModel)
                        st.setDraft("rt:mq", "")
                        actions.redraw(u)
                    end,
                },
            }))
        end

        local priModels = U.modelsFor(snap, pp, pprof)
        local priModelChips: { dom.VNode } = {}
        local shownPm = 0
        for i, mm in priModels do
            local mid = tostring(mm.id or mm)
            if mq == "" or string.find(string.lower(mid .. " " .. tostring(mm.name or "")), mq, 1, true) then
                shownPm += 1
                if shownPm <= 60 then
                    table.insert(priModelChips, h("button", "rte-pm-" .. tostring(i), {
                        class = if pm == mid then "chip is-active" else "chip",
                        text = mid,
                        on = { click = function(u)
                            st.setDraft("rt:pm", mid)
                            actions.redraw(u)
                        end },
                    }))
                end
            end
        end

        local fbAcctChips: { dom.VNode } = {
            h("button", "rte-fa-none", {
                class = if fp == "" then "chip is-active" else "chip",
                text = "None (deny on limit/error)",
                on = {
                    click = function(u)
                        st.setDraft("rt:fp", "")
                        st.setDraft("rt:fprof", "")
                        st.setDraft("rt:fm", "")
                        actions.redraw(u)
                    end,
                },
            }),
        }
        for _, a in ready do
            local active = a.provider == fp
            local aid = a.provider .. "-" .. a.profile
            table.insert(fbAcctChips, h("button", "rte-fa-" .. aid, {
                class = if active then "chip is-active" else "chip",
                text = a.label,
                on = {
                    click = function(u)
                        st.setDraft("rt:fp", a.provider)
                        st.setDraft("rt:fprof", a.profile)
                        st.setDraft("rt:fm", a.defaultModel)
                        actions.redraw(u)
                    end,
                },
            }))
        end

        local allMcps = snap and snap.mcps or {}
        local mcpChips: { dom.VNode } = {}
        for _, mid in U.sortedKeys(allMcps) do
            local on = U.contains(selMcps, mid)
            table.insert(mcpChips, h("button", "rte-mcp-" .. mid, {
                class = if on then "chip is-active" else "chip",
                text = tostring(allMcps[mid].name or mid),
                on = {
                    click = function(u)
                        local nextList: { string } = {}
                        if on then
                            for _, x in selMcps do if x ~= mid then table.insert(nextList, x) end end
                        else
                            for _, x in selMcps do table.insert(nextList, x) end
                            table.insert(nextList, mid)
                        end

                        st.setDraft("rt:mcps", table.concat(nextList, ","))
                        actions.redraw(u)
                    end,
                },
            }))
        end

        local body: { dom.VNode } = {}
        if isNew then
            table.insert(body, U.fieldEl("rte-lbl", "Route name", st.draft("rt:label", ""), st.modalStamp, "e.g. Smart Contracts", function(v) st.setDraft("rt:label", v) end))
        end

        table.insert(body, h("div", "rte-efg", { class = "field" }, {
            h("label", "rte-efl", { class = "field-label", text = "Effort / Thinking" }),
            h("div", "rte-efr", { class = "chip-row" }, {
                h("button", "rte-ef-fast", { class = if eff == "fast" then "chip is-active" else "chip", text = "fast", on = { click = function(u)
                    st.setDraft("rt:effort", "fast")
                    actions.redraw(u)
                end } }),
                h("button", "rte-ef-bal", { class = if eff == "balanced" then "chip is-active" else "chip", text = "balanced", on = { click = function(u)
                    st.setDraft("rt:effort", "balanced")
                    actions.redraw(u)
                end } }),
                h("button", "rte-ef-deep", { class = if eff == "deep" then "chip is-active" else "chip", text = "deep", on = { click = function(u)
                    st.setDraft("rt:effort", "deep")
                    actions.redraw(u)
                end } }),
            }),
        }))
        table.insert(body, h("div", "rte-pag", { class = "field" }, {
            h("label", "rte-pal", { class = "field-label", text = "Primary OMP Provider" }),
            h("div", "rte-par", { class = "chip-row" }, priAcctChips),
        }))

        local pmFieldKids: { dom.VNode } = {
            h("label", "rte-pml", { class = "field-label", text = "Primary model (" .. tostring(#priModels) .. " available in OMP)" }),
        }
        if #priModels > 14 then
            table.insert(pmFieldKids, h("input", "rte-mq", {
                class = "input",
                field = st.draft("rt:mq", ""),
                fieldStamp = st.modalStamp,
                attrs = { placeholder = "Filter models…" },
                debounce = 70,
                on = { input = function(u, ev)
                    st.setDraft("rt:mq", ev.value or "")
                    actions.redraw(u)
                end },
            }))
        end

        table.insert(pmFieldKids, h("div", "rte-pmr", { class = "chip-row" }, priModelChips))
        table.insert(body, h("div", "rte-pmg", { class = "field" }, pmFieldKids))

        table.insert(body, h("div", "rte-fag", { class = "field" }, {
            h("label", "rte-fal", { class = "field-label", text = "Fallback Provider" }),
            h("div", "rte-far", { class = "chip-row" }, fbAcctChips),
        }))
        if fp ~= "" then
            local fbModels = U.modelsFor(snap, fp, fprof)
            local fbModelChips: { dom.VNode } = {}
            for i = 1, math.min(48, #fbModels) do
                local mm = fbModels[i]
                local mid = tostring(mm.id or mm)
                table.insert(fbModelChips, h("button", "rte-fm-" .. tostring(i), {
                    class = if fm == mid then "chip is-active" else "chip",
                    text = mid,
                    on = { click = function(u)
                        st.setDraft("rt:fm", mid)
                        actions.redraw(u)
                    end },
                }))
            end

            table.insert(body, h("div", "rte-fmg", { class = "field anim-reveal" }, {
                h("label", "rte-fml", { class = "field-label", text = "Fallback model (" .. tostring(#fbModels) .. " available)" }),
                h("div", "rte-fmr", { class = "chip-row" }, fbModelChips),
            }))
        end

        if #mcpChips > 0 then
            table.insert(body, h("div", "rte-mg", { class = "field" }, {
                h("label", "rte-ml", { class = "field-label", text = "Attached MCP tools" }),
                h("div", "rte-mr", { class = "chip-row" }, mcpChips),
            }))
        end

        table.insert(body, U.fieldEl("rte-hint", "System instructions (optional)", st.draft("rt:hint", ""), st.modalStamp, "Short guidance added to every task on this route", function(v) st.setDraft("rt:hint", v) end, { multiline = true }))

        local footRight: { dom.VNode } = {}
        if not isNew and not isBuiltin then
            table.insert(footRight, h("button", "rte-del", {
                class = "btn btn-danger btn-sm",
                text = "Delete route",
                on = {
                    click = function(u)
                        local rid = st.draft("rt:id", "")
                        actions.closeModal(u)
                        actions.callTool(u, "ai_hub_delete_category", { id = rid })
                    end,
                },
            }))
        end

        table.insert(footRight, h("button", "rte-cc", { class = "btn btn-sm", text = "Cancel", on = { click = function(u) actions.closeModal(u) end } }))
        table.insert(footRight, h("button", "rte-go", {
            class = "btn btn-primary btn-sm",
            text = if pp == "" or pm == "" then "Pick a model" elseif fp ~= "" and fm == "" then "Pick a fallback model" elseif isNew then "Create route" else "Save route",
            on = {
                click = function(u)
                    local lbl = U.trim(st.draft("rt:label", ""))
                    local rawId = if isNew then string.lower(string.gsub(lbl, "[^a-zA-Z0-9_-]+", "-")) else st.draft("rt:id", "")
                    local rid = string.gsub(string.gsub(rawId, "^[-_]+", ""), "[-_]+$", "")
                    if rid == "" or pp == "" or pm == "" or (fp ~= "" and fm == "") then return end
                    local safeGrp = if grp ~= "" then grp else "custom"
                    local safeEff = if eff ~= "" then eff else "balanced"
                    local args: { [string]: any } = {
                        id = rid,
                        label = if lbl ~= "" then lbl else rid,
                        group = safeGrp,
                        effort = safeEff,
                        primaryProvider = pp,
                        primaryProfile = pprof,
                        primaryModel = pm,
                        fallbackProvider = if fp ~= "" then fp else U.JSON_NULL,
                        fallbackProfile = if fp ~= "" then fprof else "",
                        fallbackModel = if fp ~= "" then fm else "",
                        systemHint = U.trim(st.draft("rt:hint", "")),
                        mcps = U.asArray(U.splitCsv(st.draft("rt:mcps", ""))),
                    }
                    actions.closeModal(u)
                    actions.callTool(u, "ai_hub_upsert_category", args)
                end,
            },
        }))

        table.insert(out, U.modalEl("m-rte", if isNew then "New Route" else ("Edit Route · " .. st.draft("rt:label", "")), "Routes directly through OMP across all connected accounts.", body, {
            h("span", "rte-sum", { class = "mono cell-sub truncate min-w-0", text = (if pp == "" then "No provider chosen" else pp .. "/" .. (if pm ~= "" then pm else "no model chosen")) .. " → " .. (if fp ~= "" then (fp .. "/" .. (if fm ~= "" then fm else "default")) else "No fallback") }),
            h("div", "rte-fr", { class = "row-inline" }, footRight),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    return out
end

function M.renderMcps(st: any, snap: any, actions: any): { dom.VNode }
    local mcps = snap and snap.mcps or {}
    local out: { dom.VNode } = {
        h("div", "mcp-tb", { class = "toolbar mb-10" }, {
            h("span", "mcp-sub", { class = "cell-sub", text = "Syncs globally to OMP. Binary reversing uses Tern Disassembler natively (no external disassembler needed)." }),
            h("div", "mcp-tbr", { class = "row-inline" }, {
                h("button", "mcp-scan", { class = "btn btn-sm", text = "Scan local", on = { click = function(u) actions.callTool(u, "ai_hub_scan_mcps", {}) end } }),
                h("button", "mcp-sync", { class = "btn btn-sm", text = "Sync all", on = { click = function(u) actions.callTool(u, "ai_hub_sync_mcps", {}) end } }),
            }),
        }),
    }

    local rows: { dom.VNode } = {
        h("div", "mcp-th", { class = "tbl-head g-mcps" }, {
            h("span", "mcp-th1", { text = "Server" }),
            h("span", "mcp-th2", { text = "Status" }),
            h("span", "mcp-th3", { text = "Routes" }),
            h("span", "mcp-th4", { class = "t-right", text = "Actions" }),
        }),
    }

    local keys = U.sortedKeys(mcps)
    for _, mid in keys do
        local m = mcps[mid]
        local statusCls = if m.status == "online" or m.status == "ready" then "t-ok" elseif m.status == "missing" then "t-bad" else "t-dim"
        local statusTxt = tostring(m.status or "unchecked") .. (if m.toolCount then (" · " .. tostring(m.toolCount) .. "t") else "")
        if type(st.ctxTargets) == "table" then
            st.ctxTargets["mcp-r-" .. mid] = { kind = "mcp", id = mid, mcp = m }
        end

        table.insert(rows, h("div", "mcp-r-" .. mid, { class = "tbl-row g-mcps" }, {
            h("div", "mcp-c1-" .. mid, { class = "min-w-0" }, {
                h("div", "mcp-n-" .. mid, { class = "cell-main truncate", text = tostring(m.name or mid) }),
                h("div", "mcp-u-" .. mid, { class = "cell-sub mono truncate", text = tostring(m.url or m.command or mid) }),
            }),
            h("div", "mcp-c2-" .. mid, { class = "mono " .. statusCls, text = statusTxt }),
            h("div", "mcp-c3-" .. mid, { class = "cell-sub mono truncate", text = U.join(m.categories, ", ") }),
            h("div", "mcp-c4-" .. mid, { class = "cell-acts" }, {
                U.switchEl("mcp-sw-" .. mid, st.getOpt("mcp:" .. mid, m.enabled ~= false), function(u)
                    local nextOn = not st.getOpt("mcp:" .. mid, m.enabled ~= false)
                    actions.setOpt(u, "mcp:" .. mid, nextOn)
                    actions.callTool(u, "ai_hub_set_mcp_enabled", { id = mid, enabled = nextOn })
                end),
                h("button", "mcp-ed-" .. mid, {
                    class = "btn btn-ghost btn-sm",
                    text = "Edit",
                    on = {
                        click = function(u)
                            st.clearDraftPrefix("mcp:")
                            st.setDraft("mcp:isNew", "0")
                            st.setDraft("mcp:id", mid)
                            st.setDraft("mcp:name", tostring(m.name or mid))
                            st.setDraft("mcp:tr", tostring(m.transport or "http"))
                            st.setDraft("mcp:url", tostring(m.url or ""))
                            local cmdStr = tostring(m.command or "")
                            if type(m.args) == "table" and #m.args > 0 then
                                cmdStr = cmdStr .. " " .. U.join(m.args, " ")
                            end

                            st.setDraft("mcp:cmd", cmdStr)
                            st.setDraft("mcp:cats", U.join(m.categories, ", "))
                            st.setDraft("mcp:kw", U.join(m.triggerKeywords, ", "))
                            st.setDraft("mcp:hint", tostring(m.usageHint or ""))
                            actions.openModal(u, "mcp-new")
                        end,
                    },
                }),
                h("button", "mcp-pr-" .. mid, { class = "btn btn-ghost btn-sm", text = "Probe", on = { click = function(u) actions.callTool(u, "ai_hub_test_mcp", { id = mid }) end } }),
                h("button", "mcp-dl-" .. mid, { class = "btn btn-ghost btn-sm", text = "Delete", on = { click = function(u) actions.callTool(u, "ai_hub_delete_mcp", { id = mid }) end } }),
            }),
        }))
    end

    if #keys == 0 then
        table.insert(rows, h("div", "mcp-empty", { class = "empty-box", text = "No external MCP servers configured. Click Catalog or + Custom MCP to add one." }))
    end

    table.insert(out, h("div", "mcp-tbl", { class = "tbl" }, rows))

    if st.modal == "mcp-catalog" then
        local gal = if type(snap and snap.mcpGallery) == "table" then snap.mcpGallery else {}
        local tiles: { dom.VNode } = {}
        for _, g in gal do
            local gid = tostring(g.id)
            local installed = mcps[gid] ~= nil
            table.insert(tiles, h("button", "mg-" .. gid, {
                class = "tile",
                on = {
                    click = function(u)
                        if installed then return end
                        actions.closeModal(u)
                        local mcpPayload: { [string]: any } = {
                            id = gid,
                            name = g.name,
                            description = g.description,
                            group = g.group,
                            transport = g.transport,
                            categories = if type(g.categories) == "table" then U.asArray(g.categories) else U.asArray({ "*" }),
                            triggerKeywords = if type(g.triggerKeywords) == "table" then U.asArray(g.triggerKeywords) else U.asArray({}),
                            usageHint = if type(g.usageHint) == "string" then g.usageHint else "",
                            syncTargets = { omp = true },
                        }
                        if g.transport == "http" and type(g.url) == "string" then
                            mcpPayload.url = g.url
                        elseif g.transport == "stdio" then
                            if type(g.command) == "string" then
                                mcpPayload.command = g.command
                            end

                            mcpPayload.args = if type(g.args) == "table" then U.asArray(g.args) else U.asArray({})
                        end

                        actions.callTool(u, "ai_hub_upsert_mcp", mcpPayload)
                    end,
                },
            }, {
                h("div", "mgt-" .. gid, { class = "tile-top" }, {
                    h("span", "mgn-" .. gid, { class = "cell-main truncate", text = tostring(g.name or gid) }),
                    h("span", "mgs-" .. gid, { class = "tag", text = if installed then "Added" else tostring(g.group or "mcp") }),
                }),
                h("div", "mgd-" .. gid, { class = "cell-sub", text = tostring(g.description or "") }),
            }))
        end

        table.insert(out, U.modalEl("m-mcpg", "MCP Catalog", "Add popular MCP servers with smart category routing.", {
            h("div", "mg-grid", { class = "tile-grid" }, tiles),
        }, {
            h("span", "mg-f0", { class = "t-dim", text = "Auto-syncs to OMP (~/.omp/agent/mcp.json)." }),
            h("button", "mg-ok", { class = "btn btn-sm", text = "Close", on = { click = function(u) actions.closeModal(u) end } }),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    if st.modal == "mcp-new" then
        local isNew = st.draft("mcp:isNew", "1") ~= "0"
        local tr = st.draft("mcp:tr", "http")
        table.insert(out, U.modalEl("m-mcpn", if isNew then "Custom MCP Server" else ("Edit MCP · " .. st.draft("mcp:name", "")), "Synced globally to OMP (~/.omp/agent/mcp.json).", {
            U.fieldEl("mn-name", "Name", st.draft("mcp:name", ""), st.modalStamp, "e.g. Blender 3D MCP", function(v) st.setDraft("mcp:name", v) end),
            h("div", "mn-trg", { class = "field" }, {
                h("label", "mn-trl", { class = "field-label", text = "Transport" }),
                h("div", "mn-trr", { class = "chip-row" }, {
                    h("button", "mn-tr-h", { class = if tr == "http" then "chip is-active" else "chip", text = "HTTP", on = { click = function(u)
                        st.setDraft("mcp:tr", "http")
                        actions.redraw(u)
                    end } }),
                    h("button", "mn-tr-s", { class = if tr == "stdio" then "chip is-active" else "chip", text = "Stdio", on = { click = function(u)
                        st.setDraft("mcp:tr", "stdio")
                        actions.redraw(u)
                    end } }),
                }),
            }),
            if tr == "http"
                then U.fieldEl("mn-url", "Server URL", st.draft("mcp:url", ""), st.modalStamp, "http://127.0.0.1:8888/mcp", function(v) st.setDraft("mcp:url", v) end, { mono = true })
                else U.fieldEl("mn-cmd", "Command & args", st.draft("mcp:cmd", ""), st.modalStamp, "npx -y @upstash/context7-mcp", function(v) st.setDraft("mcp:cmd", v) end, { mono = true }),
            U.fieldEl("mn-cats", "Attached categories (comma-separated or *)", st.draft("mcp:cats", "*"), st.modalStamp, "3d, frontend, testing", function(v) st.setDraft("mcp:cats", v) end, { mono = true }),
            U.fieldEl("mn-kw", "Trigger keywords (optional)", st.draft("mcp:kw", ""), st.modalStamp, "blender, mesh, shader", function(v) st.setDraft("mcp:kw", v) end, { mono = true }),
            U.fieldEl("mn-hint", "Usage hint (optional)", st.draft("mcp:hint", ""), st.modalStamp, "When should workers use this MCP?", function(v) st.setDraft("mcp:hint", v) end),
        }, {
            h("button", "mn-cc", { class = "btn btn-sm", text = "Cancel", on = { click = function(u) actions.closeModal(u) end } }),
            h("button", "mn-go", {
                class = "btn btn-primary btn-sm",
                text = if isNew then "Add MCP" else "Save changes",
                on = {
                    click = function(u)
                        local nm = U.trim(st.draft("mcp:name", ""))
                        local rawId = if isNew then string.lower(string.gsub(nm, "[^a-zA-Z0-9_-]+", "-")) else st.draft("mcp:id", "")
                        local id = string.gsub(string.gsub(rawId, "^[-_]+", ""), "[-_]+$", "")
                        if id == "" then return end
                        local cats = U.splitCsv(st.draft("mcp:cats", "*"))
                        if #cats == 0 then
                            cats = { "*" }
                        end

                        local args: { [string]: any } = {
                            id = id,
                            name = if nm ~= "" then nm else id,
                            transport = tr,
                            categories = U.asArray(cats),
                            triggerKeywords = U.asArray(U.splitCsv(st.draft("mcp:kw", ""))),
                            usageHint = U.trim(st.draft("mcp:hint", "")),
                            syncTargets = { omp = true },
                        }
                        if tr == "http" then
                            args.url = U.trim(st.draft("mcp:url", ""))
                        else
                            local parts: { string } = {}
                            for w in string.gmatch(U.trim(st.draft("mcp:cmd", "")), "%S+") do table.insert(parts, w) end
                            args.command = parts[1] or ""
                            local a: { string } = {}
                            for i = 2, #parts do table.insert(a, parts[i]) end
                            args.args = U.asArray(a)
                        end

                        actions.closeModal(u)
                        actions.callTool(u, "ai_hub_upsert_mcp", args)
                    end,
                },
            }),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    return out
end

local function countLines(s: string): number
    if s == "" then return 0 end
    local _, n = string.gsub(s, "\n", "")
    return n + 1
end

local function extractHeadingTitle(md: string): string
    local h1 = string.match(md, "^%s*#%s+([^\r\n]+)")
    if h1 then
        return string.sub(U.trim(h1), 1, 80)
    end

    local first = string.match(md, "^%s*([^\r\n]+)")
    if first then
        local cleaned = string.gsub(first, "^[#*>%-%s]+", "")
        return string.sub(U.trim(cleaned), 1, 80)
    end

    return ""
end

function M.renderNotes(st: any, snap: any, model: any, actions: any): { dom.VNode }
    local notes = if type(snap and snap.notes) == "table" then snap.notes else {}
    local q = string.lower(U.trim(st.noteSearch or ""))
    local activeId = tostring(st.selectedGlobalNoteId or (model and model.selectedGlobalNoteId) or "")
    local activeNote: any = nil
    if not st.noteIsNew then
        for _, n in notes do
            if tostring(n.id) == activeId then
                activeNote = n
                break
            end
        end

        if not activeNote and #notes > 0 then
            activeNote = notes[1]
            activeId = tostring(activeNote.id or "")
            st.selectedGlobalNoteId = activeId
        end
    end

    local listKids: { dom.VNode } = {}
    for _, n in notes do
        local nid = tostring(n.id)
        local title = tostring(n.title or nid)
        local bodyTxt = tostring(n.content or "")
        local hay = string.lower(title .. " " .. tostring(n.scope or "global") .. " " .. string.sub(bodyTxt, 1, 240))
        if q == "" or string.find(hay, q, 1, true) ~= nil then
            local isSel = (not st.noteIsNew) and (nid == activeId)
            local isOn = st.getOpt("note:" .. nid, n.enabled ~= false)
            local metaTxt = tostring(n.scope or "global") .. " · " .. tostring(countLines(bodyTxt)) .. "L · " .. U.fmtBytes(#bodyTxt)
            if type(st.ctxTargets) == "table" then
                st.ctxTargets["nt-row-" .. nid] = { kind = "global-note", note = n }
            end

            table.insert(listKids, h("div", "nt-row-" .. nid, {
                class = if isSel then "note-list-item is-active" else "note-list-item",
            }, {
                h("button", "nt-pick-" .. nid, {
                    class = "note-pick-btn",
                    on = {
                        click = function(u)
                            actions.selectGlobalNote(u, nid)
                        end,
                    },
                }, {
                    h("div", "nt-t-" .. nid, { class = "cell-main truncate", text = title }),
                    h("div", "nt-m-" .. nid, { class = "cell-sub mono truncate", text = metaTxt }),
                }),
                U.switchEl("nt-sw-" .. nid, isOn, function(u)
                    local nextOn = not st.getOpt("note:" .. nid, n.enabled ~= false)
                    actions.setOpt(u, "note:" .. nid, nextOn)
                    actions.callTool(u, "ai_hub_set_note_enabled", { id = nid, enabled = nextOn })
                end),
            }))
        end
    end

    if #listKids == 0 then
        table.insert(listKids, h("div", "nt-empty-l", {
            class = "empty-box",
            text = if #notes == 0 then "No notes yet. Click + New note to write a .md guide." else "No notes match filter.",
        }))
    end

    local leftPane = h("div", "nt-list", { class = "vault-list" }, {
        h("div", "nt-ltop", { class = "vault-list-top" }, {
            h("input", "nt-search", {
                class = "input",
                field = st.noteSearch or "",
                fieldStamp = st.searchStamp,
                attrs = { placeholder = "Filter notes…" },
                debounce = 60,
                on = { input = function(u, ev)
                    st.noteSearch = ev.value or ""
                    actions.redraw(u)
                end },
            }),
        }),
        h("div", "nt-items", { class = "vault-items" }, listKids),
    })

    local rightKids: { dom.VNode } = {}
    if st.noteEditing or st.noteIsNew then
        local editId = if st.noteIsNew then "" else tostring(st.draft("note:id", activeId))
        local draftTitle = st.draft("note:title", "")
        local draftScope = st.draft("note:scope", "global")
        local draftEnabled = st.draft("note:enabled", "1") ~= "0"
        local draftContent = st.draft("note:content", "")
        local lines = countLines(draftContent)
        local bytes = #draftContent

        local catScopes: { { id: string, label: string } } = {
            { id = "global", label = "Global (all)" },
            { id = "coding", label = "coding" },
            { id = "debugging", label = "debugging" },
            { id = "reversing", label = "reversing" },
            { id = "frontend", label = "frontend" },
            { id = "architecture", label = "architecture" },
            { id = "writing", label = "writing" },
        }
        local scopeChips: { dom.VNode } = {}
        for _, sc in catScopes do
            table.insert(scopeChips, h("button", "nte-sc-" .. sc.id, {
                class = if draftScope == sc.id then "chip is-active" else "chip",
                text = sc.label,
                on = { click = function(u)
                    st.setDraft("note:scope", sc.id)
                    actions.redraw(u)
                end },
            }))
        end

        local headActs: { dom.VNode } = {}
        if not st.noteIsNew and activeNote then
            table.insert(headActs, h("div", "nte-seg", { class = "seg-group" }, {
                h("button", "nte-m-rd", {
                    class = "seg-btn",
                    text = "Read",
                    on = { click = function(u)
                        st.noteEditing = false
                        actions.redraw(u)
                    end },
                }),
                h("button", "nte-m-ed", {
                    class = "seg-btn is-active",
                    text = "Edit .md",
                }),
            }))
        end

        table.insert(headActs, h("button", "nte-disc", {
            class = "btn btn-sm",
            text = if st.noteIsNew then "Cancel" else "Discard",
            on = {
                click = function(u)
                    st.noteEditing = false
                    st.noteIsNew = false
                    actions.redraw(u)
                end,
            },
        }))
        table.insert(headActs, h("button", "nte-save", {
            class = "btn btn-primary btn-sm",
            text = if st.noteIsNew then "Create note" else "Save note",
            on = {
                click = function(u)
                    local c = U.trim(st.draft("note:content", ""))
                    if c == "" then return end
                    local t = U.trim(st.draft("note:title", ""))
                    if t == "" then
                        t = extractHeadingTitle(c)
                    end

                    if t == "" then t = "Untitled Note" end
                    st.noteEditing = false
                    st.noteIsNew = false
                    actions.saveGlobalNote(u, editId, t, st.draft("note:scope", "global"), st.draft("note:enabled", "1") ~= "0", c)
                    actions.redraw(u)
                end,
            },
        }))

        table.insert(rightKids, h("div", "nte-hd", { class = "vault-doc-head note-ed-head" }, {
            h("input", "nte-title", {
                class = "input note-title-in",
                field = draftTitle,
                fieldStamp = st.noteEditStamp,
                attrs = { placeholder = "Note title (auto-fills from # Heading if blank)…" },
                debounce = 15,
                on = { input = function(_u, ev) st.setDraft("note:title", ev.value or "") end },
            }),
            h("div", "nte-acts", { class = "row-inline" }, headActs),
        }))

        table.insert(rightKids, h("div", "nte-bar", { class = "note-scope-bar" }, {
            h("span", "nte-scl", { class = "sec-label", text = "SCOPE" }),
            h("div", "nte-scs", { class = "chip-row" }, scopeChips),
        }))

        table.insert(rightKids, h("div", "nte-body", { class = "note-ed-wrap" }, {
            h("textarea", "nte-ta", {
                class = "textarea mono note-ed-ta",
                field = draftContent,
                fieldStamp = st.noteEditStamp,
                attrs = { placeholder = "# Coding Style\n\nWrite Markdown rules, code examples, conventions, or preferences injected into every session and worker…" },
                debounce = 15,
                on = {
                    input = function(_u, ev)
                        st.setDraft("note:content", ev.value or "")
                    end,
                },
            }),
        }))

        table.insert(rightKids, h("div", "nte-foot", { class = "vault-links-bar note-foot-bar" }, {
            h("span", "nte-st", {
                class = "mono t-dim",
                text = "Markdown (.md) · " .. tostring(lines) .. " lines · " .. U.fmtBytes(bytes) .. " / 64 KB",
            }),
            h("span", "nte-hint", {
                class = "t-dim",
                text = "Injected into every session & worker when enabled",
            }),
        }))
    elseif activeNote then
        local nid = tostring(activeNote.id)
        local title = tostring(activeNote.title or nid)
        local bodyTxt = tostring(activeNote.content or "")
        local isOn = st.getOpt("note:" .. nid, activeNote.enabled ~= false)
        local scopeTxt = tostring(activeNote.scope or "global")
        local metaTxt = scopeTxt .. " · " .. tostring(countLines(bodyTxt)) .. " lines · " .. U.fmtBytes(#bodyTxt)

        table.insert(rightKids, h("div", "ntr-hd", { class = "vault-doc-head" }, {
            h("div", "ntr-hl", { class = "min-w-0" }, {
                h("div", "ntr-ti", { class = "cell-main truncate", text = title }),
                h("div", "ntr-su", { class = "cell-sub mono truncate", text = metaTxt }),
            }),
            h("div", "ntr-hr", { class = "row-inline" }, {
                h("div", "ntr-seg", { class = "seg-group" }, {
                    h("button", "ntr-m-rd", { class = "seg-btn is-active", text = "Read" }),
                    h("button", "ntr-m-ed", {
                        class = "seg-btn",
                        text = "Edit .md",
                        on = {
                            click = function(u)
                                st.setDraft("note:id", nid)
                                st.setDraft("note:title", title)
                                st.setDraft("note:scope", scopeTxt)
                                st.setDraft("note:enabled", if isOn then "1" else "0")
                                st.setDraft("note:content", bodyTxt)
                                st.noteIsNew = false
                                st.noteEditing = true
                                st.noteEditStamp += 1
                                actions.redraw(u)
                            end,
                        },
                    }),
                }),
                h("button", "ntr-del", {
                    class = "btn btn-danger btn-sm",
                    text = "Delete",
                    on = {
                        click = function(u)
                            u.confirm("ntr-del-cf", {
                                title = "Delete note?",
                                message = "Removes \"" .. title .. "\" from persistent notes.",
                                confirm = "Delete",
                                cancel = "Cancel",
                                destructive = true,
                            })
                        end,
                    },
                }),
                h("span", "ntr-del-cf", {
                    on = {
                        confirm = function(u, ev)
                            if ev.value == "confirm" then
                                st.selectedGlobalNoteId = ""
                                actions.callTool(u, "ai_hub_delete_note", { id = nid })
                            end
                        end,
                    },
                }),
            }),
        }))

        table.insert(rightKids, h("div", "ntr-body", { class = "vault-doc-body" }, {
            h("div", "ntr-md", { embed = { kind = "native", source = "noteDoc" } }),
        }))
    else
        table.insert(rightKids, h("div", "nt-none", { class = "empty-box", text = "Create a Markdown note (e.g. Coding Style) to inject persistent rules into every session and worker." }))
    end

    local rightPane = h("div", "nt-reader", { class = "vault-reader" }, rightKids)
    return { h("div", "nt-split", { class = "studio-split" }, { leftPane, rightPane }) }
end

return M
