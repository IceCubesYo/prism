local dom = require("dom")
local U = require("util")
local h = dom.h

local M = {}

local PERM_MODES: { { id: string, label: string } } = {
    { id = "bypassPermissions", label = "Bypass (auto)" },
    { id = "acceptEdits", label = "Accept edits" },
    { id = "default", label = "Ask each time" },
}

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

function M.renderUsage(_st: any, snap: any, actions: any): { dom.VNode }
    local u = snap and snap.usage or {}
    local accounts = if type(u.byAccount) == "table" then u.byAccount else {}
    local recent = if type(u.recent) == "table" then u.recent else {}
    local totalRuns = tonumber(u.totalRuns) or 0
    local sr = tonumber(u.successRate) or 100
    if sr > 0 and sr <= 1 then sr = math.floor(sr * 100 + 0.5) end

    local out: { dom.VNode } = {
        h("div", "us-hd", { class = "sec-head is-first mb-10" }, {
            h("span", "us-hl", { class = "sec-label", text = "Global Usage Analytics" }),
            h("div", "us-hr", { class = "row-inline" }, {
                h("button", "us-clr", {
                    class = "btn btn-danger btn-sm",
                    text = "Clear log",
                    on = {
                        click = function(ui)
                            ui.confirm("us-clr-cf", {
                                title = "Clear usage log?",
                                message = "Resets ~/.ai-orchestrator/usage.jsonl metrics and recent history.",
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
                h("div", "us-l2", { class = "stat-lbl", text = "Success rate" }),
            }),
            h("div", "us-s3", { class = "stat-card" }, {
                h("div", "us-v3", { class = "stat-val", text = U.fmtCompact(u.totalCacheReadTokens) }),
                h("div", "us-l3", { class = "stat-lbl", text = "Cached tokens" }),
            }),
            h("div", "us-s4", { class = "stat-card" }, {
                h("div", "us-v4", { class = "stat-val", text = tostring(tonumber(u.deniedRuns) or 0) }),
                h("div", "us-l4", { class = "stat-lbl", text = "Denied" }),
            }),
            h("div", "us-s5", { class = "stat-card" }, {
                h("div", "us-v5", { class = "stat-val", text = if (tonumber(u.totalCostUsd) or 0) > 0 then U.fmtUsd(u.totalCostUsd) else U.fmtDuration(u.avgDurationMs) }),
                h("div", "us-l5", { class = "stat-lbl", text = if (tonumber(u.totalCostUsd) or 0) > 0 then "Est. cost" else "Avg latency" }),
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

    if #quotas > 0 or #missingQuotaProviders > 0 then
        local syncLabel = if omp.agyCliInstalled then "Synced from OMP · agy CLI" else "Synced from OMP"
        table.insert(out, h("div", "us-qhd", { class = "sec-head" }, {
            h("span", "us-qhl", { class = "sec-label", text = "Live Account Quotas" }),
            h("span", "us-qhm", { class = "sec-meta", text = syncLabel }),
        }))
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
        h("span", "us-ahl", { class = "sec-label", text = "Signed-in AI Accounts" }),
        h("span", "us-ahm", { class = "sec-meta", text = "in / cache / out tokens" }),
    }))
    local acctRows: { dom.VNode } = {
        h("div", "us-th", { class = "tbl-head g-usage-acct" }, {
            h("span", "us-th1", { text = "AI Account" }),
            h("span", "us-th2", { text = "Today" }),
            h("span", "us-th3", { text = "Total" }),
            h("span", "us-th4", { class = "t-right", text = "Tokens" }),
            h("span", "us-th5", { class = "t-right", text = "Cost" }),
            h("span", "us-th6", { text = "Status" }),
        }),
    }
    local shownAccts = 0
    for i, a in accounts do
        local runsCnt = tonumber(a.runsTotal) or tonumber(a.runs) or 0
        shownAccts += 1
        local tokTxt = U.fmtCompact(a.inputTokens) .. "/" .. U.fmtCompact(a.cacheReadTokens) .. "/" .. U.fmtCompact(a.outputTokens)
        local stTxt = if a.limitHitAt then "Limit hit" elseif (tonumber(a.deniedRuns) or 0) > 0 then ("Denied (" .. tostring(a.deniedRuns) .. ")") elseif a.lastUsedAt then "Active" else "Ready"
        local stCls = if a.limitHitAt or (tonumber(a.deniedRuns) or 0) > 0 then "t-bad" else "t-ok"
        table.insert(acctRows, h("div", "us-r-" .. tostring(i), { class = "tbl-row g-usage-acct" }, {
            h("div", "us-c1-" .. tostring(i), { class = "min-w-0" }, {
                h("div", "us-n1-" .. tostring(i), { class = "cell-main truncate", text = tostring(a.label or (tostring(a.provider) .. "/" .. tostring(a.profile))) }),
                h("div", "us-s1-" .. tostring(i), { class = "cell-sub mono truncate", text = tostring(a.provider or "") .. "/" .. tostring(a.profile or "default") }),
            }),
            h("div", "us-c2-" .. tostring(i), { class = "mono cell-sub", text = tostring(tonumber(a.runsToday) or 0) }),
            h("div", "us-c3-" .. tostring(i), { class = "mono cell-sub", text = tostring(runsCnt) }),
            h("div", "us-c4-" .. tostring(i), { class = "mono cell-sub t-right", text = tokTxt }),
            h("div", "us-c5-" .. tostring(i), { class = "mono cell-sub t-right", text = U.fmtUsd(a.costUsd) }),
            h("div", "us-c6-" .. tostring(i), { class = stCls, text = stTxt }),
        }))
    end

    if shownAccts == 0 then
        table.insert(acctRows, h("div", "us-empty", { class = "empty-box", text = "No signed-in AI accounts yet." }))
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
                    table.insert(catEntries, { name = tostring(k), runs = tonumber(v.runs) or 0, meta = U.fmtDuration(v.avgMs) })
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
                h("div", "us-b2h", { class = "sec-label", text = "Top categories" }),
                h("div", "us-b2l", { class = "bar-list" }, barRows("bc", topCats)),
            }),
        }))
    end

    if #recent > 0 then
        table.insert(out, h("div", "us-rhd", { class = "sec-head" }, {
            h("span", "us-rhl", { class = "sec-label", text = "Recent runs (" .. tostring(#recent) .. ")" }),
            h("span", "us-rhm", { class = "sec-meta", text = "in / cache / out" }),
        }))
        local runRows: { dom.VNode } = {
            h("div", "ur-th", { class = "tbl-head g-usage-runs" }, {
                h("span", "ur-th1", { text = "Time" }),
                h("span", "ur-th2", { text = "State" }),
                h("span", "ur-th3", { text = "Category / Model" }),
                h("span", "ur-th4", { text = "MCPs" }),
                h("span", "ur-th5", { class = "t-right", text = "Tokens" }),
                h("span", "ur-th6", { class = "t-right", text = "Dur" }),
                h("span", "ur-th7", { class = "t-right", text = "ID" }),
            }),
        }
        for i = 1, math.min(25, #recent) do
            local r = recent[i]
            local tsStr = tostring(r.ts or "")
            local shortTs = if #tsStr >= 16 then string.gsub(string.sub(tsStr, 6, 16), "T", " ") else tsStr
            local stStr = tostring(r.status or "ok")
            local stCls = if stStr == "ok" then "t-ok" elseif stStr == "error" or stStr == "denied" then "t-bad" else "t-dim"
            local mcpsTxt = if type(r.mcps) == "table" and #r.mcps > 0 then U.join(r.mcps, ", ") else "—"
            local tokTxt = U.fmtCompact(r.inputTokens) .. "/" .. U.fmtCompact(r.cacheReadTokens) .. "/" .. U.fmtCompact(r.outputTokens)
            table.insert(runRows, h("div", "ur-r-" .. tostring(i), { class = "tbl-row g-usage-runs" }, {
                h("span", "ur-c1-" .. tostring(i), { class = "mono t-dim truncate", text = shortTs }),
                h("span", "ur-c2-" .. tostring(i), { class = "mono " .. stCls, text = stStr }),
                h("div", "ur-c3-" .. tostring(i), { class = "min-w-0" }, {
                    h("div", "ur-ca-" .. tostring(i), { class = "mono truncate", text = tostring(r.category or "") }),
                    h("div", "ur-cm-" .. tostring(i), { class = "cell-sub mono truncate", text = tostring(r.provider or "") .. "/" .. tostring(r.model or "") }),
                }),
                h("span", "ur-c4-" .. tostring(i), { class = "mono cell-sub truncate", text = mcpsTxt }),
                h("span", "ur-c5-" .. tostring(i), { class = "mono cell-sub t-right", text = tokTxt }),
                h("span", "ur-c6-" .. tostring(i), { class = "mono cell-sub t-right", text = U.fmtDuration(r.durationMs) }),
                h("div", "ur-c7-" .. tostring(i), { class = "cell-acts" }, {
                    if r.sessionId and tostring(r.sessionId) ~= ""
                        then h("button", "ur-cp-" .. tostring(i), {
                            class = "btn btn-ghost btn-sm",
                            text = "Copy",
                            on = { click = function(ui) ui.send("copy_text", "click", tostring(r.sessionId)) end },
                        })
                        else h("span", "ur-c0-" .. tostring(i), { class = "t-dim", text = "—" }),
                }),
            }))
        end

        table.insert(out, h("div", "ur-tbl", { class = "tbl" }, runRows))
    end

    return out
end

function M.renderSettings(st: any, snap: any, model: any, actions: any): { dom.VNode }
    local s = snap and snap.settings or {}
    local keybinds = if type(model.keybinds) == "table" then model.keybinds else {}
    local provs = snap and snap.providers or {}
    local v = snap and snap.vault or {}
    local out: { dom.VNode } = {}

    table.insert(out, h("div", "set-kb-hd", { class = "sec-head is-first" }, {
        h("span", "set-kb-l", { class = "sec-label", text = "Tern Keybinds (synced with Settings › Keyboard)" }),
        h("button", "set-kb-open", {
            class = "btn btn-ghost btn-sm",
            text = "Open Tern Settings",
            on = { click = function(u) u.send("open_tern_settings", "click", "") end },
        }),
    }))

    local kbRows: { dom.VNode } = {
        h("div", "kb-th", { class = "tbl-head g-keys" }, {
            h("span", "kb-th1", { text = "Action" }),
            h("span", "kb-th2", { text = "Shortcut" }),
            h("span", "kb-th3", { class = "t-right", text = "Customize" }),
        }),
    }
    for _, kb in keybinds do
        local aid = tostring(kb.id)
        local chord = tostring(kb.chord or "")
        local isCustom = kb.customized == true
        table.insert(kbRows, h("div", "kb-r-" .. aid, { class = "tbl-row g-keys" }, {
            h("div", "kb-c1-" .. aid, { class = "min-w-0" }, {
                h("div", "kb-n-" .. aid, { class = "cell-main truncate", text = tostring(kb.title or aid) }),
                h("div", "kb-d-" .. aid, { class = "cell-sub mono truncate", text = "plugin.prism." .. aid }),
            }),
            h("div", "kb-c2-" .. aid, { class = "row-inline" }, {
                if chord ~= "" then h("span", "kb-k-" .. aid, { class = "kbd", text = chord }) else h("span", "kb-u-" .. aid, { class = "t-dim", text = "Unbound" }),
                if isCustom then h("span", "kb-tg-" .. aid, { class = "tag", text = "Custom" }) else h("span", "kb-t0-" .. aid, {}),
            }),
            h("div", "kb-c3-" .. aid, { class = "cell-acts" }, {
                h("button", "kb-rb-" .. aid, { class = "btn btn-sm", text = "Rebind", on = { click = function(u) u.send("rebind_key", "click", aid) end } }),
                if chord ~= ""
                    then h("button", "kb-ub-" .. aid, { class = "btn btn-ghost btn-sm", text = "Unbind", on = { click = function(u) u.send("unbind_key", "click", aid) end } })
                    else h("span", "kb-u0-" .. aid, {}),
                if isCustom
                    then h("button", "kb-rs-" .. aid, { class = "btn btn-ghost btn-sm", text = "Reset", on = { click = function(u) u.send("reset_key", "click", aid) end } })
                    else h("span", "kb-r0-" .. aid, {}),
            }),
        }))
    end

    table.insert(out, h("div", "kb-tbl", { class = "tbl" }, kbRows))

    table.insert(out, h("div", "set-def-hd", { class = "sec-head" }, {
        h("span", "set-def-l", { class = "sec-label", text = "Orchestrator Defaults (Global)" }),
    }))
    local conc = tonumber(s.defaultConcurrency) or 4
    local tmo = tonumber(s.defaultTimeoutSeconds) or 600
    local perm = tostring(s.defaultPermissionMode or "bypassPermissions")
    local defEff = tostring(s.defaultEffort or "balanced")

    table.insert(out, h("div", "set-conc", { class = "kv-row" }, {
        h("div", "set-conci", { class = "kv-info" }, {
            h("div", "set-conct", { class = "kv-title", text = "Swarm concurrency" }),
            h("div", "set-concd", { class = "kv-desc", text = "Parallel workers per swarm run (1–8)." }),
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
            h("div", "set-tmot", { class = "kv-title", text = "Worker timeout" }),
            h("div", "set-tmod", { class = "kv-desc", text = "Maximum duration per delegated worker." }),
        }),
        h("div", "set-tmoc", { class = "seg-group" }, {
            h("button", "st-180", { class = if tmo == 180 then "seg-btn is-active" else "seg-btn", text = "3m", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultTimeoutSeconds = 180 }) end } }),
            h("button", "st-600", { class = if tmo == 600 then "seg-btn is-active" else "seg-btn", text = "10m", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultTimeoutSeconds = 600 }) end } }),
            h("button", "st-1200", { class = if tmo == 1200 then "seg-btn is-active" else "seg-btn", text = "20m", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultTimeoutSeconds = 1200 }) end } }),
            h("button", "st-3600", { class = if tmo == 3600 then "seg-btn is-active" else "seg-btn", text = "60m", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultTimeoutSeconds = 3600 }) end } }),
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
            h("div", "set-permt", { class = "kv-title", text = "Default permission mode" }),
            h("div", "set-permd", { class = "kv-desc", text = "Permission mode passed to spawned workers." }),
        }),
        h("div", "set-permc", { class = "seg-group" }, permBtns),
    }))

    table.insert(out, h("div", "set-eff", { class = "kv-row" }, {
        h("div", "set-effi", { class = "kv-info" }, {
            h("div", "set-efft", { class = "kv-title", text = "Default effort" }),
            h("div", "set-effd", { class = "kv-desc", text = "Default reasoning tier when launching workers." }),
        }),
        h("div", "set-effc", { class = "seg-group" }, {
            h("button", "se-fast", { class = if defEff == "fast" then "seg-btn is-active" else "seg-btn", text = "fast", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultEffort = "fast" }) end } }),
            h("button", "se-bal", { class = if defEff == "balanced" then "seg-btn is-active" else "seg-btn", text = "balanced", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultEffort = "balanced" }) end } }),
            h("button", "se-deep", { class = if defEff == "deep" then "seg-btn is-active" else "seg-btn", text = "deep", on = { click = function(u) actions.callTool(u, "ai_hub_update_settings", { defaultEffort = "deep" }) end } }),
        }),
    }))

    table.insert(out, h("div", "set-smcp", { class = "kv-row" }, {
        h("div", "set-smcpi", { class = "kv-info" }, {
            h("div", "set-smcpt", { class = "kv-title", text = "Strict per-category MCP scoping" }),
            h("div", "set-smcpd", { class = "kv-desc", text = "Workers only load ai-vault + category-matched MCPs (saves tokens)." }),
        }),
        U.switchEl("set-smcpsw", st.getOpt("set:strictMcpScoping", s.strictMcpScoping ~= false), function(u)
            local nextOn = not st.getOpt("set:strictMcpScoping", s.strictMcpScoping ~= false)
            actions.setOpt(u, "set:strictMcpScoping", nextOn)
            actions.callTool(u, "ai_hub_update_settings", { strictMcpScoping = nextOn })
        end),
    }))

    table.insert(out, h("div", "set-afb", { class = "kv-row" }, {
        h("div", "set-afbi", { class = "kv-info" }, {
            h("div", "set-afbt", { class = "kv-title", text = "Automatic failover" }),
            h("div", "set-afbd", { class = "kv-desc", text = "Retry on fallback AI when configured (when fallback is None, denials report cleanly)." }),
        }),
        U.switchEl("set-afbsw", st.getOpt("set:autoFallback", s.autoFallback == true), function(u)
            local nextOn = not st.getOpt("set:autoFallback", s.autoFallback == true)
            actions.setOpt(u, "set:autoFallback", nextOn)
            actions.callTool(u, "ai_hub_update_settings", { autoFallback = nextOn })
        end),
    }))

    table.insert(out, h("div", "set-logu", { class = "kv-row" }, {
        h("div", "set-logui", { class = "kv-info" }, {
            h("div", "set-logut", { class = "kv-title", text = "Log usage analytics" }),
            h("div", "set-logud", { class = "kv-desc", text = "Record local worker stats in ~/.ai-orchestrator/usage.jsonl." }),
        }),
        U.switchEl("set-logusw", st.getOpt("set:logUsage", s.logUsage ~= false), function(u)
            local nextOn = not st.getOpt("set:logUsage", s.logUsage ~= false)
            actions.setOpt(u, "set:logUsage", nextOn)
            actions.callTool(u, "ai_hub_update_settings", { logUsage = nextOn })
        end),
    }))

    local omp = snap and snap.omp or {}
    table.insert(out, h("div", "set-cli-hd", { class = "sec-head" }, {
        h("span", "set-cli-l", { class = "sec-label", text = "OMP Unified Runtime (Tern)" }),
    }))
    table.insert(out, h("div", "set-cli-omp", { class = "kv-row" }, {
        h("div", "set-clii-omp", { class = "kv-info" }, {
            h("div", "set-clit-omp", { class = "kv-title", text = "OMP (oh-my-pi)" }),
            h("div", "set-clid-omp", { class = "kv-desc mono", text = tostring(omp.binary or "Managed by Tern Settings › Agents") }),
        }),
        h("div", "set-clic-omp", { class = "kv-ctrl" }, {
            h("span", "set-clis-omp", { class = if omp.installed then "mono t-ok" else "mono t-bad", text = if omp.installed then ("Linked · v" .. tostring(omp.version or "") .. " · " .. tostring(omp.totalModels or 0) .. " models") else "Not installed" }),
            h("button", "set-clir-omp", { class = "btn btn-sm", text = "Refresh catalog", on = { click = function(u) actions.callTool(u, "ai_hub_omp_refresh_models", {}) end } }),
        }),
    }))

    table.insert(out, h("div", "set-vt-hd", { class = "sec-head" }, {
        h("span", "set-vt-l", { class = "sec-label", text = "Vault Storage" }),
    }))
    table.insert(out, h("div", "set-vt-r", { class = "kv-row" }, {
        h("div", "set-vti", { class = "kv-info" }, {
            h("div", "set-vtt", { class = "kv-title", text = "Vaults root directory" }),
            h("div", "set-vtd", { class = "kv-desc mono", text = tostring(v.rootPath or "~/.ai-orchestrator/vaults") }),
        }),
        h("div", "set-vtc", { class = "kv-ctrl" }, {
            h("button", "set-vt-init", { class = "btn btn-sm", text = "Clean templates", on = { click = function(u) actions.callTool(u, "vault_update_settings", { project = v.activeProject, cleanTemplates = true }) end } }),
            h("button", "set-vt-imp", { class = "btn btn-sm", text = "Import folder…", on = { click = function(u) actions.openModal(u, "vault-import") end } }),
        }),
    }))

    if st.modal == "vault-import" then
        table.insert(out, U.modalEl("m-vimp", "Import Markdown Folder", "Copies every .md file (e.g. an old Obsidian vault) into this project's Vault.", {
            U.fieldEl("vi-path", "Folder path", st.draft("vi:path", ""), st.modalStamp, "C:\\path\\to\\obsidian-vault", function(val) st.setDraft("vi:path", val) end, { mono = true, hint = "Original files are never moved or modified." }),
        }, {
            h("button", "vi-cc", { class = "btn btn-sm", text = "Cancel", on = { click = function(u) actions.closeModal(u) end } }),
            h("button", "vi-go", {
                class = "btn btn-primary btn-sm",
                text = "Import notes",
                on = {
                    click = function(u)
                        local p = U.trim(st.draft("vi:path", ""))
                        if p == "" then return end
                        actions.closeModal(u)
                        actions.callTool(u, "vault_update_settings", { project = v.activeProject, importFrom = p })
                    end,
                },
            }),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    return out
end

function M.renderShare(st: any, snap: any, model: any, actions: any): { dom.VNode }
    local expJson = model and model.exportedConfigJson or ""
    local out: { dom.VNode } = {
        h("div", "sh-hd2", { class = "sec-head is-first" }, {
            h("span", "sh-h2l", { class = "sec-label", text = "Routing & MCP Config (Secret-Free JSON)" }),
        }),
        h("div", "sh-r2", { class = "kv-row" }, {
            h("div", "sh-i2", { class = "kv-info" }, {
                h("div", "sh-t2", { class = "kv-title", text = "Export configuration JSON" }),
                h("div", "sh-d2", { class = "kv-desc", text = "Share category routes, settings, and sanitized MCP templates (keys & emails scrubbed)." }),
            }),
            h("button", "sh-b2", {
                class = "btn btn-primary btn-sm",
                text = "Export JSON",
                on = {
                    click = function(u)
                        u.send("export_config", "click", "")
                        actions.openModal(u, "share-export")
                    end,
                },
            }),
        }),
        h("div", "sh-r3", { class = "kv-row" }, {
            h("div", "sh-i3", { class = "kv-info" }, {
                h("div", "sh-t3", { class = "kv-title", text = "Import configuration JSON" }),
                h("div", "sh-d3", { class = "kv-desc", text = "Paste a friend's routing & MCP JSON without touching your own accounts or secrets." }),
            }),
            h("button", "sh-b3", {
                class = "btn btn-sm",
                text = "Import JSON",
                on = {
                    click = function(u)
                        st.setDraft("sh:json", "")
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
                h("div", "sh-abd", { class = "kv-desc", text = "Version 0.2.1 · Made by icecubes" }),
            }),
        }),
    }

    if st.modal == "share-export" then
        table.insert(out, U.modalEl("m-shexp", "Exported Configuration JSON", "Secret-free. Safe to share with friends.", {
            U.fieldEl("she-ta", "Configuration JSON", if expJson ~= "" then expJson else "Generating…", st.modalStamp + (if expJson ~= "" then 1000 else 0), "", function(_v) end, { multiline = true, mono = true }),
        }, {
            h("span", "she-f0", { class = "t-dim", text = "Keys, emails, and local paths are scrubbed." }),
            h("div", "she-fr", { class = "row-inline" }, {
                h("button", "she-cc", { class = "btn btn-sm", text = "Close", on = { click = function(u) actions.closeModal(u) end } }),
                h("button", "she-cp", { class = "btn btn-primary btn-sm", text = "Copy JSON", on = { click = function(u) if expJson ~= "" then u.send("copy_text", "click", expJson) end end } }),
            }),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    if st.modal == "share-import" then
        local rep = st.draft("sh:replace", "0") == "1"
        table.insert(out, U.modalEl("m-shimp", "Import Configuration JSON", "Adds routes and MCP templates without touching your accounts or secrets.", {
            U.fieldEl("shi-ta", "Paste JSON", st.draft("sh:json", ""), st.modalStamp, '{"format":"ai-orchestrator-routing-v3", ...}', function(v) st.setDraft("sh:json", v) end, { multiline = true, mono = true }),
            h("div", "shi-rep", { class = "kv-row" }, {
                h("div", "shi-ri", { class = "kv-info" }, {
                    h("div", "shi-rt", { class = "kv-title", text = "Replace existing custom routes" }),
                }),
                U.switchEl("shi-sw", rep, function(u)
                    st.setDraft("sh:replace", if rep then "0" else "1")
                    actions.redraw(u)
                end),
            }),
        }, {
            h("button", "shi-cc", { class = "btn btn-sm", text = "Cancel", on = { click = function(u) actions.closeModal(u) end } }),
            h("button", "shi-go", {
                class = "btn btn-primary btn-sm",
                text = "Apply import",
                on = {
                    click = function(u)
                        local raw = U.trim(st.draft("sh:json", ""))
                        if raw == "" then return end
                        actions.closeModal(u)
                        actions.callTool(u, "ai_hub_import_config", { configJson = raw, replaceCustom = rep })
                    end,
                },
            }),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    return out
end

return M
