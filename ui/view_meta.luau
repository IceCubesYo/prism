local dom = require("dom")
local U = require("util")
local setup = require("view_setup")
local h = dom.h

local M = {}

local PERM_MODES: { { id: string, label: string } } = {
    { id = "bypassPermissions", label = "Everything" },
    { id = "acceptEdits", label = "Edit files" },
    { id = "default", label = "Ask each time" },
}

local RUN_STATUS: { [string]: { text: string, class: string, failed: boolean } } = {
    ok = { text = "Done", class = "t-ok", failed = false },
    error = { text = "Failed", class = "t-bad", failed = true },
    timeout = { text = "Timed out", class = "t-bad", failed = true },
    denied = { text = "Not started", class = "t-bad", failed = true },
    stopped = { text = "Stopped", class = "t-dim", failed = false },
}

local function routeName(snap: any, id: string): string
    local category = snap.categories and snap.categories[id]
    return tostring(category and category.label or id)
end

local function barRows(prefix: string, entries: { { name: string, runs: number, meta: string } }): { dom.VNode }
    local maxRuns = 1
    for _, e in entries do
        if e.runs > maxRuns then maxRuns = e.runs end
    end

    local out: { dom.VNode } = {}
    for i, e in entries do
        local pct = math.clamp(math.floor((e.runs / maxRuns) * 100), 4, 100)
        table.insert(out, h("div", prefix .. "-br-" .. tostring(i), { class = "bar-row" }, {
            h("div", prefix .. "-bt-" .. tostring(i), { class = "bar-row-top" }, {
                h("span", prefix .. "-bn-" .. tostring(i), { class = "cell-main truncate", text = e.name }),
                h("span", prefix .. "-bm-" .. tostring(i), { class = "mono t-dim", text = tostring(e.runs) .. " · " .. e.meta }),
            }),
            U.meterEl(prefix .. "-bk-" .. tostring(i), pct),
        }))
    end

    if #out == 0 then
        table.insert(out, h("div", prefix .. "-b0", { class = "cell-sub", text = "No runs yet." }))
    end

    return out
end

function M.renderUsage(st: any, snap: any, actions: any): { dom.VNode }
    local u = snap and snap.usage or {}
    local accounts = if type(u.byAccount) == "table" then u.byAccount else {}
    local recent = if type(u.recent) == "table" then u.recent else {}
    local totalRuns = tonumber(u.totalRuns) or 0
    local sr = tonumber(u.successRate) or 100
    if sr > 0 and sr <= 1 then sr = math.floor(sr * 100 + 0.5) end

    local out: { dom.VNode } = {
        h("div", "us-hd", { class = "sec-head is-first mb-10" }, {
            h("span", "us-hl", { class = "sec-label", text = "Usage in all projects" }),
            h("div", "us-hr", { class = "row-inline" }, {
                h("button", "us-clr", {
                    class = "btn btn-danger btn-sm",
                    text = "Clear log",
                    on = {
                        click = function(ui)
                            ui.confirm("us-clr-cf", {
                                title = "Clear usage log?",
                                message = "The recorded runs of background agents are deleted. Runs of OMP's own agents stay, because Prism reads them from their sessions.",
                                confirm = "Clear log",
                                cancel = "Cancel",
                                destructive = true,
                            })
                        end,
                    },
                }),
                h("span", "us-clr-cf", {
                    on = {
                        confirm = function(ui, ev)
                            if ev.value == "confirm" then
                                actions.callTool(ui, "ai_hub_clear_usage", {})
                            end
                        end,
                    },
                }),
            }),
        }),
        h("div", "us-stats", { class = "stat-strip mb-14" }, {
            h("div", "us-s1", { class = "stat-card" }, {
                h("div", "us-v1", { class = "stat-val", text = tostring(totalRuns) }),
                h("div", "us-l1", { class = "stat-lbl", text = "Total runs" }),
            }),
            h("div", "us-s2", { class = "stat-card" }, {
                h("div", "us-v2", { class = "stat-val", text = tostring(math.floor(sr)) .. "%" }),
                h("div", "us-l2", { class = "stat-lbl", text = "Runs done" }),
            }),
            h("div", "us-s3", { class = "stat-card" }, {
                h("div", "us-v3", { class = "stat-val", text = U.fmtCompact(u.totalCacheReadTokens) }),
                h("div", "us-l3", { class = "stat-lbl", text = "Cached tokens" }),
            }),
            h("div", "us-s4", { class = "stat-card" }, {
                h("div", "us-v4", { class = "stat-val", text = tostring(tonumber(u.deniedRuns) or 0) }),
                h("div", "us-l4", { class = "stat-lbl", text = "Not started" }),
            }),
            h("div", "us-s5", { class = "stat-card" }, {
                h("div", "us-v5", { class = "stat-val", text = if (tonumber(u.totalCostUsd) or 0) > 0 then U.fmtUsd(u.totalCostUsd) else U.fmtDuration(u.avgDurationMs) }),
                h("div", "us-l5", { class = "stat-lbl", text = if (tonumber(u.totalCostUsd) or 0) > 0 then "Estimated cost" else "Average run" }),
            }),
        }),
    }

    local omp = snap and snap.omp or {}
    local quotas = if type(omp.quotas) == "table" then omp.quotas else {}
    local quotaProviders = if type(omp.quotaProviders) == "table" then omp.quotaProviders else {}
    local missingQuotaProviders: { any } = {}
    for _, qp in quotaProviders do
        if type(qp) == "table" and not qp.hasQuotas then
            table.insert(missingQuotaProviders, qp)
        end
    end

    local engine = snap and snap.engine or {}
    local quotasMissing = engine.quotas == "unavailable"
    if quotasMissing or #quotas > 0 or #missingQuotaProviders > 0 then
        table.insert(out, h("div", "us-qhd", { class = "sec-head" }, {
            h("span", "us-qhl", { class = "sec-label", text = "Account quotas" }),
            h("span", "us-qhm", { class = "sec-meta", text = "Read from OMP" }),
        }))
    end

    if quotasMissing then
        table.insert(out, h("div", "us-qna", { class = "mt-10 mb-14" }, { U.noticeEl("us-qna-n", "plain", "Quotas cannot be read", tostring(engine.quotaNote or ""), nil) }))
    elseif #quotas > 0 or #missingQuotaProviders > 0 then
        local qCards: { dom.VNode } = {}
        local shownCredits: { [string]: boolean } = {}
        for i, q in quotas do
            local pct = math.clamp(tonumber(q.usedPct) or 0, 0, 100)
            local tone = if pct >= 85 then "bad" elseif pct >= 60 then "warn" else ""
            local pctCls = if pct >= 85 then "mono t-bad" elseif pct >= 60 then "mono t-warn" else "mono t-dim"
            local provKey = tostring(q.provider or "")
            local subParts: { string } = {}
            if provKey ~= "" then
                table.insert(subParts, provKey)
            end

            if q.plan and tostring(q.plan) ~= "" then
                table.insert(subParts, tostring(q.plan))
            elseif q.email and tostring(q.email) ~= "" then
                table.insert(subParts, tostring(q.email))
            end

            if q.resetsIn and tostring(q.resetsIn) ~= "" then
                table.insert(subParts, "resets in " .. tostring(q.resetsIn))
            end

            local rc = tonumber(q.resetCredits) or 0
            if rc > 0 and not shownCredits[provKey] then
                shownCredits[provKey] = true
                local creditTxt = if rc == 1 then "1 saved reset" else (tostring(rc) .. " saved resets")
                table.insert(subParts, creditTxt)
            end

            table.insert(qCards, h("div", "us-qc-" .. tostring(i), { class = "quota-card" }, {
                h("div", "us-qt-" .. tostring(i), { class = "bar-row-top" }, {
                    h("span", "us-ql-" .. tostring(i), { class = "cell-main truncate", text = tostring(q.label or q.provider or "Quota") }),
                    h("span", "us-qp-" .. tostring(i), { class = pctCls, text = tostring(pct) .. "% used" }),
                }),
                U.meterEl("us-qb-" .. tostring(i), pct, tone),
                h("div", "us-qs-" .. tostring(i), { class = "cell-sub mono truncate", text = U.join(subParts, " · ") }),
            }))
        end

        for i, qp in missingQuotaProviders do
            local subParts: { string } = {}
            if qp.provider and tostring(qp.provider) ~= "" then
                table.insert(subParts, tostring(qp.provider))
            end

            if qp.statusDetail and tostring(qp.statusDetail) ~= "" then
                table.insert(subParts, tostring(qp.statusDetail))
            elseif qp.email and tostring(qp.email) ~= "" then
                table.insert(subParts, tostring(qp.email))
            end

            table.insert(qCards, h("div", "us-qm-" .. tostring(i), { class = "quota-card is-muted" }, {
                h("div", "us-qmt-" .. tostring(i), { class = "bar-row-top" }, {
                    h("span", "us-qml-" .. tostring(i), { class = "cell-main truncate", text = tostring(qp.displayName or qp.provider or "Account") }),
                    h("span", "us-qmp-" .. tostring(i), { class = "mono t-dim", text = tostring(qp.statusLabel or "No quota feed") }),
                }),
                h("div", "us-qmb-" .. tostring(i), { class = "bar-track is-muted" }),
                h("div", "us-qms-" .. tostring(i), { class = "cell-sub mono truncate", text = U.join(subParts, " · ") }),
            }))
        end

        table.insert(out, h("div", "us-qgrid", { class = "quota-grid mb-14" }, qCards))
    end

    table.insert(out, h("div", "us-ahd", { class = "sec-head" }, {
        h("span", "us-ahl", { class = "sec-label", text = "Connected accounts" }),
        h("span", "us-ahm", { class = "sec-meta col-tokens", text = "Tokens in / cached / out" }),
    }))
    local acctRows: { dom.VNode } = {
        h("div", "us-th", { class = "tbl-head g-usage-acct" }, {
            h("span", "us-th1", { text = "Account" }),
            h("span", "us-th2", { class = "col-tokens", text = "Today" }),
            h("span", "us-th3", { text = "Total" }),
            h("span", "us-th4", { class = "t-right col-tokens", text = "Tokens" }),
            h("span", "us-th5", { class = "t-right", text = "Cost" }),
            h("span", "us-th6", { text = "Status" }),
        }),
    }
    local shownAccts = 0
    for i, a in accounts do
        local runsCnt = tonumber(a.runsTotal) or tonumber(a.runs) or 0
        shownAccts += 1
        local tokTxt = U.fmtCompact(a.inputTokens) .. "/" .. U.fmtCompact(a.cacheReadTokens) .. "/" .. U.fmtCompact(a.outputTokens)
        local stTxt = if a.limitHitAt then "Limit reached" elseif (tonumber(a.deniedRuns) or 0) > 0 then (tostring(a.deniedRuns) .. " not started") elseif a.lastUsedAt then "Used" else "Not used yet"
        local stCls = if a.limitHitAt or (tonumber(a.deniedRuns) or 0) > 0 then "t-bad" else "t-ok"
        table.insert(acctRows, h("div", "us-r-" .. tostring(i), { class = "tbl-row g-usage-acct" }, {
            h("div", "us-c1-" .. tostring(i), { class = "min-w-0" }, {
                h("div", "us-n1-" .. tostring(i), { class = "cell-main truncate", text = tostring(a.label or (tostring(a.provider) .. "/" .. tostring(a.profile))) }),
                h("div", "us-s1-" .. tostring(i), { class = "cell-sub mono truncate", text = tostring(a.provider or "") .. "/" .. tostring(a.profile or "default") }),
            }),
            h("div", "us-c2-" .. tostring(i), { class = "mono cell-sub col-tokens", text = tostring(tonumber(a.runsToday) or 0) }),
            h("div", "us-c3-" .. tostring(i), { class = "cell-sub", text = tostring(runsCnt), attrs = { title = "Runs in total" } }),
            h("div", "us-c4-" .. tostring(i), { class = "mono cell-sub t-right col-tokens", text = tokTxt }),
            h("div", "us-c5-" .. tostring(i), { class = "mono cell-sub t-right", text = U.fmtUsd(a.costUsd) }),
            h("div", "us-c6-" .. tostring(i), { class = stCls, text = stTxt }),
        }))
    end

    if shownAccts == 0 then
        table.insert(acctRows, h("div", "us-empty", { class = "empty-box", text = if snap.ompRefreshing then "Reading your accounts from OMP…" else "No account connected yet." }))
    end

    table.insert(out, h("div", "us-tbl", { class = "tbl" }, acctRows))

    if totalRuns > 0 then
        local provEntries: { { name: string, runs: number, meta: string } } = {}
        if type(u.byProvider) == "table" then
            for k, v in u.byProvider do
                if type(v) == "table" then
                    table.insert(provEntries, { name = tostring(k), runs = tonumber(v.runs) or 0, meta = U.fmtCompact(v.tokens) .. " tok" })
                end
            end

            table.sort(provEntries, function(a, b) return a.runs > b.runs end)
        end

        local catEntries: { { name: string, runs: number, meta: string } } = {}
        if type(u.byCategory) == "table" then
            for k, v in u.byCategory do
                if type(v) == "table" then
                    table.insert(catEntries, { name = routeName(snap, tostring(k)), runs = tonumber(v.runs) or 0, meta = U.fmtDuration(v.avgMs) })
                end
            end

            table.sort(catEntries, function(a, b) return a.runs > b.runs end)
        end

        local topCats: { { name: string, runs: number, meta: string } } = {}
        for i = 1, math.min(6, #catEntries) do table.insert(topCats, catEntries[i]) end

        table.insert(out, h("div", "us-brk", { class = "break-grid" }, {
            h("div", "us-b1", { class = "break-col" }, {
                h("div", "us-b1h", { class = "sec-label", text = "By provider" }),
                h("div", "us-b1l", { class = "bar-list" }, barRows("bp", provEntries)),
            }),
            h("div", "us-b2", { class = "break-col" }, {
                h("div", "us-b2h", { class = "sec-label", text = "Most used routes" }),
                h("div", "us-b2l", { class = "bar-list" }, barRows("bc", topCats)),
            }),
        }))
    end

    if #recent > 0 then
        table.insert(out, h("div", "us-rhd", { class = "sec-head" }, {
            h("span", "us-rhl", { class = "sec-label", text = "Recent runs in this project (" .. tostring(#recent) .. ")" }),
            h("span", "us-rhm", { class = "sec-meta col-tokens", text = "Tokens in / cached / out" }),
        }))
        local runRows: { dom.VNode } = {
            h("div", "ur-th", { class = "tbl-head g-usage-runs" }, {
                h("span", "ur-th1", { text = "Time" }),
                h("span", "ur-th2", { text = "State" }),
                h("span", "ur-th3", { text = "Route and model" }),
                h("span", "ur-th4", { class = "col-tools", text = "MCP servers" }),
                h("span", "ur-th5", { class = "t-right col-tokens", text = "Tokens" }),
                h("span", "ur-th6", { class = "t-right", text = "Time taken" }),
                h("span", "ur-th7", {}),
            }),
        }
        for i = 1, math.min(25, #recent) do
            local r = recent[i]
            local tsStr = tostring(r.ts or "")
            local startedAt = U.isoTime(r.ts)
            local shortTs = if startedAt then U.clockTime(startedAt) else tsStr
            local status = RUN_STATUS[tostring(r.status or "ok")] or RUN_STATUS.error
            local reason = tostring(r.errorReason or "")
            local reasonId = tsStr .. ":" .. tostring(r.sessionId or i)
            local reasonOpen = reason ~= "" and status.failed and st.openReason == reasonId
            local mcpsTxt = if type(r.mcps) == "table" and #r.mcps > 0 then U.join(r.mcps, ", ") else "None"
            local tokTxt = U.fmtCompact(r.inputTokens) .. "/" .. U.fmtCompact(r.cacheReadTokens) .. "/" .. U.fmtCompact(r.outputTokens)
            table.insert(runRows, h("div", "ur-r-" .. tostring(i), { class = "tbl-row g-usage-runs" }, {
                h("span", "ur-c1-" .. tostring(i), { class = "mono t-dim truncate", text = shortTs }),
                if status.failed and reason ~= ""
                    then h("button", "ur-cb-" .. tostring(i), {
                        class = "link-btn " .. status.class,
                        text = status.text,
                        attrs = { title = if reasonOpen then "Hide the reason" else "Show the reason", ["aria-expanded"] = if reasonOpen then "true" else "false" },
                        on = {
                            click = function(ui)
                                st.openReason = if reasonOpen then nil else reasonId
                                actions.redraw(ui)
                            end,
                        },
                    })
                    else h("span", "ur-c2-" .. tostring(i), { class = status.class, text = status.text }),
                h("div", "ur-c3-" .. tostring(i), { class = "min-w-0" }, {
                    h("div", "ur-ca-" .. tostring(i), { class = "truncate", text = routeName(snap, tostring(r.category or "")) }),
                    h("div", "ur-cm-" .. tostring(i), { class = "cell-sub mono truncate", text = tostring(r.provider or "") .. "/" .. tostring(r.model or "") }),
                }),
                h("span", "ur-c4-" .. tostring(i), { class = "cell-sub truncate col-tools", text = mcpsTxt }),
                h("span", "ur-c5-" .. tostring(i), { class = "mono cell-sub t-right col-tokens", text = tokTxt }),
                h("span", "ur-c6-" .. tostring(i), { class = "mono cell-sub t-right", text = U.fmtDuration(r.durationMs) }),
                h("div", "ur-c7-" .. tostring(i), { class = "cell-acts" }, {
                    if r.sessionId and tostring(r.sessionId) ~= ""
                        then h("button", "ur-cp-" .. tostring(i), {
                            class = "btn btn-ghost btn-sm",
                            text = "Copy ID",
                            on = { click = function(ui) ui.send("copy_text", "click", tostring(r.sessionId)) end },
                        })
                        else h("span", "ur-c0-" .. tostring(i), {}),
                }),
            }))
            if reasonOpen then
                table.insert(runRows, h("div", "ur-e-" .. tostring(i), { class = "row-reason", text = reason }))
            end
        end

        table.insert(out, h("div", "ur-tbl", { class = "tbl" }, runRows))
    end

    return out
end

function M.renderSettings(st: any, snap: any, model: any, actions: any): { dom.VNode }
    local s = snap and snap.settings or {}
    local keybinds = if type(model.keybinds) == "table" then model.keybinds else {}
    local v = snap and snap.vault or {}
    local out: { dom.VNode } = {}

    table.insert(out, h("div", "set-def-hd", { class = "sec-head is-first" }, {
        h("span", "set-def-l", { class = "sec-label", text = "Running agents" }),
    }))
    local conc = tonumber(s.defaultConcurrency) or 4
    local tmo = tonumber(s.defaultTimeoutSeconds) or 600
    local perm = tostring(s.defaultPermissionMode or "bypassPermissions")
    local defEff = tostring(s.defaultEffort or "balanced")

    table.insert(out, h("div", "set-conc", { class = "kv-row" }, {
        h("div", "set-conci", { class = "kv-info" }, {
            h("div", "set-conct", { class = "kv-title", text = "Agents at the same time" }),
            h("div", "set-concd", { class = "kv-desc", text = "How many agents of one swarm run in parallel." }),
        }),
        h("div", "set-concc", { class = "seg-group" }, {
            h("button", "sc-2", { class = if conc == 2 then "seg-btn is-active" else "seg-btn", text = "2", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultConcurrency = 2 }) end } }),
            h("button", "sc-4", { class = if conc == 4 then "seg-btn is-active" else "seg-btn", text = "4", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultConcurrency = 4 }) end } }),
            h("button", "sc-6", { class = if conc == 6 then "seg-btn is-active" else "seg-btn", text = "6", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultConcurrency = 6 }) end } }),
            h("button", "sc-8", { class = if conc == 8 then "seg-btn is-active" else "seg-btn", text = "8", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultConcurrency = 8 }) end } }),
        }),
    }))

    table.insert(out, h("div", "set-tmo", { class = "kv-row" }, {
        h("div", "set-tmoi", { class = "kv-info" }, {
            h("div", "set-tmot", { class = "kv-title", text = "Time limit" }),
            h("div", "set-tmod", { class = "kv-desc", text = "Prism stops a background agent that runs longer." }),
        }),
        h("div", "set-tmoc", { class = "seg-group" }, {
            h("button", "st-180", { class = if tmo == 180 then "seg-btn is-active" else "seg-btn", text = "3 min", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultTimeoutSeconds = 180 }) end } }),
            h("button", "st-600", { class = if tmo == 600 then "seg-btn is-active" else "seg-btn", text = "10 min", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultTimeoutSeconds = 600 }) end } }),
            h("button", "st-1200", { class = if tmo == 1200 then "seg-btn is-active" else "seg-btn", text = "20 min", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultTimeoutSeconds = 1200 }) end } }),
            h("button", "st-3600", { class = if tmo == 3600 then "seg-btn is-active" else "seg-btn", text = "60 min", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultTimeoutSeconds = 3600 }) end } }),
        }),
    }))

    local permBtns: { dom.VNode } = {}
    for _, pm in PERM_MODES do
        table.insert(permBtns, h("button", "sp-" .. pm.id, {
            class = if perm == pm.id then "seg-btn is-active" else "seg-btn",
            text = pm.label,
            on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultPermissionMode = pm.id }) end },
        }))
    end

    table.insert(out, h("div", "set-perm", { class = "kv-row" }, {
        h("div", "set-permi", { class = "kv-info" }, {
            h("div", "set-permt", { class = "kv-title", text = "Permissions" }),
            h("div", "set-permd", { class = "kv-desc", text = "What background agents may do without asking." }),
        }),
        h("div", "set-permc", { class = "seg-group" }, permBtns),
    }))

    table.insert(out, h("div", "set-eff", { class = "kv-row" }, {
        h("div", "set-effi", { class = "kv-info" }, {
            h("div", "set-efft", { class = "kv-title", text = "Default effort" }),
            h("div", "set-effd", { class = "kv-desc", text = "How much an agent thinks when you do not choose for a run." }),
        }),
        h("div", "set-effc", { class = "seg-group" }, {
            h("button", "se-fast", { class = if defEff == "fast" then "seg-btn is-active" else "seg-btn", text = "Fast", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultEffort = "fast" }) end } }),
            h("button", "se-bal", { class = if defEff == "balanced" then "seg-btn is-active" else "seg-btn", text = "Balanced", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultEffort = "balanced" }) end } }),
            h("button", "se-deep", { class = if defEff == "deep" then "seg-btn is-active" else "seg-btn", text = "Deep", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultEffort = "deep" }) end } }),
        }),
    }))

    table.insert(out, h("div", "set-smcp", { class = "kv-row" }, {
        h("div", "set-smcpi", { class = "kv-info" }, {
            h("div", "set-smcpt", { class = "kv-title", text = "Only give agents the MCP servers of their route" }),
            h("div", "set-smcpd", { class = "kv-desc", text = "When on, an agent does not see servers that are assigned only to other routes. It always keeps the servers for all routes and the ones from OMP's own config." }),
        }),
        U.switchEl("set-smcpsw", st.getOpt("set:strictMcpScoping", s.strictMcpScoping ~= false), function(u)
            local nextOn = not st.getOpt("set:strictMcpScoping", s.strictMcpScoping ~= false)
            actions.setOpt(u, "set:strictMcpScoping", nextOn)
            actions.callTool(u, "ai_hub_update_settings", { strictMcpScoping = nextOn })
        end),
    }))

    table.insert(out, h("div", "set-afb", { class = "kv-row" }, {
        h("div", "set-afbi", { class = "kv-info" }, {
            h("div", "set-afbt", { class = "kv-title", text = "Use the fallback model in background agents" }),
            h("div", "set-afbd", { class = "kv-desc", text = "For background agents that Prism starts itself. OMP's own subagents always use the fallback set on their route." }),
        }),
        U.switchEl("set-afbsw", st.getOpt("set:autoFallback", s.autoFallback == true), function(u)
            local nextOn = not st.getOpt("set:autoFallback", s.autoFallback == true)
            actions.setOpt(u, "set:autoFallback", nextOn)
            actions.callTool(u, "ai_hub_update_settings", { autoFallback = nextOn })
        end),
    }))

    table.insert(out, h("div", "set-logu", { class = "kv-row" }, {
        h("div", "set-logui", { class = "kv-info" }, {
            h("div", "set-logut", { class = "kv-title", text = "Record usage" }),
            h("div", "set-logud", { class = "kv-desc", text = "Keeps runs, tokens and costs on this computer. The Usage tab and the advice on routes need it." }),
        }),
        U.switchEl("set-logusw", st.getOpt("set:logUsage", s.logUsage ~= false), function(u)
            local nextOn = not st.getOpt("set:logUsage", s.logUsage ~= false)
            actions.setOpt(u, "set:logUsage", nextOn)
            actions.callTool(u, "ai_hub_update_settings", { logUsage = nextOn })
        end),
    }))

    local omp = snap and snap.omp or {}
    table.insert(out, h("div", "set-cli-hd", { class = "sec-head" }, {
        h("span", "set-cli-l", { class = "sec-label", text = "OMP" }),
    }))
    table.insert(out, h("div", "set-cli-omp", { class = "kv-row" }, {
        h("div", "set-clii-omp", { class = "kv-info" }, {
            h("div", "set-clit-omp", { class = "kv-title", text = "OMP program" }),
            h("div", "set-clid-omp", { class = "kv-desc mono", text = if omp.installed then tostring(omp.binary) else "Prism runs every agent through OMP." }),
        }),
        h("div", "set-clic-omp", { class = "kv-ctrl" }, {
            h("span", "set-clis-omp", { class = if omp.installed then "t-ok" else "t-bad", text = if omp.installed then ("Version " .. tostring(omp.version or "") .. ", " .. tostring(omp.totalModels or 0) .. " models") else "Not installed" }),
            h("button", "set-clir-omp", { class = "btn btn-sm", text = "Check again", on = { click = function(u) actions.callTool(u, "ai_hub_omp_refresh_models", {}) end } }),
        }),
    }))

    table.insert(out, h("div", "set-vt-hd", { class = "sec-head" }, {
        h("span", "set-vt-l", { class = "sec-label", text = "Vault" }),
    }))
    table.insert(out, h("div", "set-vt-r", { class = "kv-row" }, {
        h("div", "set-vti", { class = "kv-info" }, {
            h("div", "set-vtt", { class = "kv-title", text = "Folder for all Vaults" }),
            h("div", "set-vtd", { class = "kv-desc mono", text = tostring(v.rootPath or "~/.ai-orchestrator/vaults") }),
        }),
        h("div", "set-vtc", { class = "kv-ctrl" }, {
            h("button", "set-vt-init", { class = "btn btn-sm", text = "Clean templates", on = { click = function(u) actions.callTool(u, "vault_update_settings", { project = v.activeProject, cleanTemplates = true }) end } }),
            h("button", "set-vt-imp", { class = "btn btn-sm", text = "Import folder…", on = { click = function(u) actions.openModal(u, "vault-import") end } }),
        }),
    }))

    local setupDone = setup.isDone(st, snap, actions)
    local setupHidden = model.setupHidden == true
    table.insert(out, h("div", "set-gd-hd", { class = "sec-head" }, {
        h("span", "set-gd-l", { class = "sec-label", text = "Setup" }),
    }))
    table.insert(out, h("div", "set-gd-r", { class = "kv-row is-setup" }, {
        h("div", "set-gdi", { class = "kv-info" }, {
            h("div", "set-gdt", { class = "kv-title", text = "Setup guide" }),
            h("div", "set-gdd", { class = "kv-desc", text = if setupDone then "Every step is done, so there is nothing to show." elseif setupHidden then "Hidden. It shows the next step on the Swarm tab." else "Shown on the Swarm tab until every step is done." }),
        }),
        if setupDone
            then h("span", "set-gd0", { class = "tag", text = "Done" })
            else U.buttonEl({
                key = "set-gdb",
                label = if setupHidden then "Show setup guide" else "Hide setup guide",
                onClick = function(u) u.send("hide_setup", "click", if setupHidden then "0" else "1") end,
            }),
    }))

    table.insert(out, h("div", "set-kb-hd", { class = "sec-head" }, {
        h("span", "set-kb-l", { class = "sec-label", text = "Keyboard shortcuts" }),
        h("button", "set-kb-open", {
            class = "btn btn-ghost btn-sm",
            text = "Open Tern settings",
            on = { click = function(u) u.send("open_tern_settings", "click", "") end },
        }),
    }))

    local kbRows: { dom.VNode } = {
        h("div", "kb-th", { class = "tbl-head g-keys" }, {
            h("span", "kb-th1", { text = "Action" }),
            h("span", "kb-th2", { text = "Shortcut" }),
            h("span", "kb-th3", { class = "t-right", text = "Change" }),
        }),
    }
    for _, kb in keybinds do
        local aid = tostring(kb.id)
        local chord = tostring(kb.chord or "")
        local isCustom = kb.customized == true
        table.insert(kbRows, h("div", "kb-r-" .. aid, { class = "tbl-row g-keys" }, {
            h("div", "kb-c1-" .. aid, { class = "min-w-0" }, {
                h("div", "kb-n-" .. aid, { class = "cell-main truncate", text = tostring(kb.title or aid) }),
            }),
            h("div", "kb-c2-" .. aid, { class = "row-inline" }, {
                if chord ~= "" then h("span", "kb-k-" .. aid, { class = "kbd", text = chord }) else h("span", "kb-u-" .. aid, { class = "t-dim", text = "No shortcut" }),
                if isCustom then h("span", "kb-tg-" .. aid, { class = "tag", text = "Custom" }) else h("span", "kb-t0-" .. aid, {}),
            }),
            h("div", "kb-c3-" .. aid, { class = "cell-acts" }, {
                h("button", "kb-rb-" .. aid, { class = "btn btn-sm", text = "Change", on = { click = function(u) u.send("rebind_key", "click", aid) end } }),
                if chord ~= ""
                    then h("button", "kb-ub-" .. aid, { class = "btn btn-ghost btn-sm", text = "Remove", on = { click = function(u) u.send("unbind_key", "click", aid) end } })
                    else h("span", "kb-u0-" .. aid, {}),
                if isCustom
                    then h("button", "kb-rs-" .. aid, { class = "btn btn-ghost btn-sm", text = "Reset", on = { click = function(u) u.send("reset_key", "click", aid) end } })
                    else h("span", "kb-r0-" .. aid, {}),
            }),
        }))
    end

    table.insert(out, h("div", "kb-tbl", { class = "tbl" }, kbRows))

    if st.modal == "vault-import" then
        local source = U.trim(st.draft("vi:path", ""))
        table.insert(out, U.modalEl("m-vimp", "Import a folder", "Copies every Markdown file, such as an Obsidian vault, into this project's Vault.", {
            U.fieldEl("vi-path", "Folder path", st.draft("vi:path", ""), st.modalStamp, "C:\\path\\to\\obsidian-vault", function(val, u)
                st.setDraft("vi:path", val)
                actions.redraw(u)
            end, { mono = true, hint = "The original files stay as they are." }),
        }, {
            h("button", "vi-cc", { class = "btn btn-sm", text = "Cancel", on = { click = function(u) actions.closeModal(u) end } }),
            U.buttonEl({
                key = "vi-go",
                label = "Import documents",
                tone = "primary",
                disabled = source == "",
                onClick = function(u)
                    actions.closeModal(u)
                    actions.callTool(u, "vault_update_settings", { project = v.activeProject, importFrom = source })
                end,
            }),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    return out
end

local function reviewSection(key: string, title: string, note: string?, rows: { dom.VNode }): dom.VNode
    local kids: { dom.VNode } = { h("div", key .. "-t", { class = "field-label", text = title }) }
    if note then
        table.insert(kids, h("div", key .. "-n", { class = "field-hint", text = note }))
    end

    for _, row in rows do
        table.insert(kids, row)
    end

    return h("div", key, { class = "field" }, kids)
end

local function reviewRow(key: string, title: string, detail: string, mono: boolean?): dom.VNode
    return h("div", key, { class = "sync-item" }, {
        h("div", key .. "-t", { class = "cell-main is-wrap", text = title }),
        if detail ~= "" then h("div", key .. "-d", { class = if mono then "cell-sub mono is-wrap" else "cell-sub is-wrap", text = detail }) else h("span", key .. "-d0", {}),
    })
end

local function withInstructions(st: any, actions: any, key: string, row: dom.VNode, text: string): dom.VNode
    if text == "" then
        return row
    end

    local openKey = "sh:open:" .. key
    local open = st.draft(openKey, "") == "1"
    local kids = row.children :: { dom.VNode }
    table.insert(kids, h("button", key .. "-b", {
        class = "link-btn cell-sub",
        text = if open then "Hide the author's instructions" else "Show the author's instructions",
        attrs = { ["aria-expanded"] = if open then "true" else "false" },
        on = {
            click = function(u)
                st.setDraft(openKey, if open then "" else "1")
                actions.redraw(u)
            end,
        },
    }))
    if open then
        table.insert(kids, h("div", key .. "-i", { class = "pre-box", text = text }))
    end

    return row
end

local function newMark(item: any): string
    return if item.isNew then " (new)" else ""
end

local function sentence(text: string): string
    return string.upper(string.sub(text, 1, 1)) .. string.sub(text, 2) .. "."
end

local function reviewNodes(st: any, actions: any, data: any): { dom.VNode }
    local out: { dom.VNode } = {}
    local function add(key: string, title: string, note: string?, items: { any }?, toRow: (number, any) -> dom.VNode)
        if not items or #items == 0 then
            return
        end

        local rows: { dom.VNode } = {}
        for index, item in items do
            table.insert(rows, toRow(index, item))
        end

        table.insert(out, reviewSection(key, title .. " (" .. tostring(#items) .. ")", note, rows))
    end

    add("shr-x", "Routes that are deleted", nil, data.removed, function(index, route)
        return reviewRow("shr-x-" .. tostring(index), tostring(route.label or route.id), "", nil)
    end)
    add("shr-r", "Routes", nil, data.routes, function(index, route)
        local primary = tostring(route.primary or "")
        local fallback = tostring(route.fallback or "")
        local detail = (if primary ~= "" then primary else "No model") .. (if fallback ~= "" then ", then " .. fallback else "")
        local key = "shr-r-" .. tostring(index)
        return withInstructions(st, actions, key, reviewRow(key, tostring(route.label or route.id) .. newMark(route), detail, nil), tostring(route.instructions or ""))
    end)
    add("shr-m", "MCP servers", "They arrive switched off. Turn a server on only if you trust what it runs.", data.mcps, function(index, server)
        local key = "shr-m-" .. tostring(index)
        return withInstructions(st, actions, key, reviewRow(key, tostring(server.label or server.id) .. newMark(server), tostring(server.run or ""), true), tostring(server.instructions or ""))
    end)
    add("shr-n", "Notes", "They arrive switched off. Read them before you turn them on.", data.notes, function(index, note)
        return reviewRow("shr-n-" .. tostring(index), tostring(note.title), "", nil)
    end)
    add("shr-s", "Settings", nil, data.settings, function(index, setting)
        return reviewRow("shr-s-" .. tostring(index), tostring(setting), "", nil)
    end)
    add("shr-k", "Left out", nil, data.skipped, function(index, item)
        return reviewRow("shr-k-" .. tostring(index), tostring(item.what), sentence(tostring(item.reason)), nil)
    end)
    return out
end

local function hasInstructions(data: any): boolean
    for _, items in { data.routes or {}, data.mcps or {} } do
        for _, item in items do
            if tostring(item.instructions or "") ~= "" then
                return true
            end
        end
    end

    return false
end

local function switchRow(key: string, title: string, detail: string, on: boolean, onClick: (PaneUI) -> ()): dom.VNode
    return h("div", key, { class = "kv-row" }, {
        h("div", key .. "-i", { class = "kv-info" }, {
            h("div", key .. "-t", { class = "kv-title", text = title }),
            h("div", key .. "-d", { class = "kv-desc", text = detail }),
        }),
        U.switchEl(key .. "-sw", on, onClick),
    })
end

local function importModal(st: any, model: any, actions: any): dom.VNode
    local replace = st.draft("sh:replace", "0") == "1"
    local takeInstructions = st.draft("sh:instructions", "0") == "1"
    local reviewing = st.draft("sh:step", "paste") == "review"
    local sending = setup.isSending(st)
    local text = U.trim(st.draft("sh:json", ""))
    local preview = model.importPreview
    local failed = reviewing and preview ~= nil and not preview.loading and preview.error ~= nil
    local data = if reviewing and preview ~= nil and not preview.loading and not failed then preview.data else nil
    local function back(u: PaneUI)
        st.setDraft("sh:step", "paste")
        st.saveError = nil
        u.send("import_preview_clear", "click", "")
        actions.redraw(u)
    end

    local function import(u: PaneUI)
        setup.sendToolText(u, st, actions, "ai_hub_import_config", { replaceCustom = replace, includeInstructions = takeInstructions }, "configJson", text, {
            onDone = function()
                if U.trim(st.draft("sh:json", "")) == text then
                    st.clearDraftPrefix("sh:")
                end
            end,
        })
    end

    local body: { dom.VNode } = {}
    local acts: { dom.VNode } = {}
    if not reviewing then
        body = {
            U.fieldEl("shi-ta", "Export text", st.draft("sh:json", ""), st.modalStamp, "Paste the text here", function(value, u)
                st.setDraft("sh:json", value)
                actions.redraw(u)
            end, { multiline = true, mono = true }),
            switchRow("shi-rep", "Delete my other custom routes", "Custom routes that are not part of the import are removed.", replace, function(u)
                st.setDraft("sh:replace", if replace then "0" else "1")
                actions.redraw(u)
            end),
        }
        acts = {
            setup.closeButton(st, actions, "shi-left", "Cancel"),
            U.buttonEl({
                key = "shi-go",
                label = "Review",
                tone = "primary",
                disabled = text == "",
                onClick = function(u)
                    st.setDraft("sh:step", "review")
                    st.setDraft("sh:instructions", "0")
                    st.clearDraftPrefix("sh:open:")
                    actions.sendText(u, { kind = "import_preview", args = { replaceCustom = replace } }, text)
                    actions.redraw(u)
                end,
            }),
        }
    else
        if failed then
            table.insert(body, U.emptyEl("shr-bad", "This text cannot be imported", tostring(preview.error), nil))
        elseif not data then
            table.insert(body, U.loadingEl("shr-load", "Reading the text…"))
        else
            body = reviewNodes(st, actions, data)
            if #body == 0 then
                table.insert(body, U.emptyEl("shr-none", "Nothing would change", "The text holds nothing that Prism can take over.", nil))
            end

            if hasInstructions(data) then
                table.insert(body, switchRow("shr-ins", "Also take over the author's instructions", "Agents follow them on every task of these routes and with these servers. Read them first.", takeInstructions, function(u)
                    st.setDraft("sh:instructions", if takeInstructions then "0" else "1")
                    actions.redraw(u)
                end))
            end
        end

        acts = {
            U.buttonEl({ key = "shi-left", label = "Back", disabled = sending, onClick = back }),
            U.buttonEl({
                key = "shi-go",
                label = if sending then "Importing…" else "Import",
                tone = "primary",
                disabled = sending or data == nil,
                onClick = function(u)
                    if not replace then
                        import(u)
                        return
                    end

                    u.confirm("shi-cf", { title = "Import and delete your other custom routes?", message = "Custom routes that are not part of the import are deleted. This cannot be undone.", confirm = "Import and delete", cancel = "Cancel", destructive = true })
                end,
            }),
            h("span", "shi-cf", {
                on = {
                    confirm = function(u, ev)
                        if ev.value == "confirm" then
                            import(u)
                        end
                    end,
                },
            }),
        }
    end

    local foot: { dom.VNode } = {
        h("span", "shi-f", { class = "foot-note", text = if data then "Nothing has changed yet." else "You see what would change before anything is imported." }),
        h("div", "shi-fr", { class = "row-inline" }, acts),
    }
    setup.addSaveError(st, foot, "shi-err", "Not imported")
    return U.modalEl("m-shimp", if reviewing then "Review the import" else "Import", if reviewing then "This is what the text would change." else "Your accounts and keys stay as they are.", body, foot, function(u) actions.closeModal(u) end, st.closingModal, "is-wide")
end

function M.renderShare(st: any, _snap: any, model: any, actions: any): { dom.VNode }
    local exported = tostring(model.exportedConfigJson or "")
    local out: { dom.VNode } = {
        h("div", "sh-hd2", { class = "sec-head is-first" }, {
            h("span", "sh-h2l", { class = "sec-label", text = "Share your setup" }),
        }),
        h("div", "sh-r2", { class = "kv-row" }, {
            h("div", "sh-i2", { class = "kv-info" }, {
                h("div", "sh-t2", { class = "kv-title", text = "Export" }),
                h("div", "sh-d2", { class = "kv-desc", text = "Your routes with their models, MCP servers without secrets, and settings, as text. Notes, accounts and keys are not part of it." }),
            }),
            h("button", "sh-b2", {
                class = "btn btn-sm",
                text = "Export…",
                on = {
                    click = function(u)
                        st.exportBefore = exported
                        u.send("export_config", "click", "")
                        actions.openModal(u, "share-export")
                    end,
                },
            }),
        }),
        h("div", "sh-r3", { class = "kv-row" }, {
            h("div", "sh-i3", { class = "kv-info" }, {
                h("div", "sh-t3", { class = "kv-title", text = "Import" }),
                h("div", "sh-d3", { class = "kv-desc", text = "Paste an export from someone else. You see what would change before anything is imported." }),
            }),
            h("button", "sh-b3", {
                class = "btn btn-sm",
                text = "Import…",
                on = {
                    click = function(u)
                        st.setDraft("sh:step", "paste")
                        u.send("import_preview_clear", "click", "")
                        actions.openModal(u, "share-import")
                    end,
                },
            }),
        }),
        h("div", "sh-hd3", { class = "sec-head" }, {
            h("span", "sh-h3l", { class = "sec-label", text = "About" }),
        }),
        h("div", "sh-ab", { class = "kv-row" }, {
            h("div", "sh-abi", { class = "kv-info" }, {
                h("div", "sh-abt", { class = "kv-title", text = "Prism for Tern" }),
                h("div", "sh-abd", { class = "kv-desc", text = "Version 0.3.0 · Made by icecubes" }),
            }),
        }),
    }

    if st.modal == "share-export" then
        local ready = exported ~= "" and exported ~= st.exportBefore
        local body: { dom.VNode } = { U.loadingEl("she-load", "Preparing the text…") }
        if ready then
            body = { U.fieldEl("she-ta", "Export text", exported, st.modalStamp, "", function() end, { multiline = true, mono = true }) }
        elseif model.exportError then
            body = { U.emptyEl("she-bad", "The export did not work", tostring(model.exportError), nil) }
        end

        table.insert(out, U.modalEl("m-shexp", "Export", "Routes, models, MCP servers without secrets, and settings.", body, {
            h("span", "she-f0", { class = "foot-note", text = "Notes, accounts and keys are not part of it." }),
            h("div", "she-fr", { class = "row-inline" }, {
                setup.closeButton(st, actions, "she-cc", "Close"),
                U.buttonEl({ key = "she-cp", label = "Copy", tone = "primary", disabled = not ready, onClick = function(u) actions.copyText(u, exported) end }),
            }),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    if st.modal == "share-import" then
        table.insert(out, importModal(st, model, actions))
    end

    return out
end

return M
