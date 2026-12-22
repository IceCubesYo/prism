local dom = require("dom")
local U = require("util")
local vgraph = require("vaultgraph")
local h = dom.h

local M = {}

local FOLDER_LABELS: { [string]: string } = {
    [""] = "Dashboard",
    ["02-Notes"] = "Notes",
    ["03-Sessions"] = "Sessions",
    ["04-Decisions"] = "Decisions",
    ["05-Contacts"] = "Contacts",
    ["99-Templates"] = "Templates",
    ["01-Active-Context"] = "Active Context",
}

local TEMPLATES: { { id: string, label: string } } = {
    { id = "blank", label = "Blank" },
    { id = "note", label = "Note" },
    { id = "session", label = "Session Log" },
    { id = "adr", label = "Decision ADR" },
    { id = "contact", label = "Contact" },
    { id = "report", label = "Worker Report" },
}

local function folderLabel(k: string): string
    if FOLDER_LABELS[k] then return FOLDER_LABELS[k] end
    local s = string.gsub(k, "^%d+%-", "")
    s = string.gsub(s, "[-_]+", " ")
    return if s ~= "" then s else k
end

local function topOf(p: string): string
    local slash = string.find(p, "/", 1, true)
    return if slash then string.sub(p, 1, slash - 1) else ""
end

local function templateBody(tpl: string, title: string): string
    local t = if title ~= "" then title else "Untitled"
    if tpl == "note" then
        return "---\ntitle: " .. t .. "\ntype: note\ntags: [note]\n---\n\n# " .. t .. "\n\n"
    elseif tpl == "session" then
        return "---\ntitle: " .. t .. "\ntype: session-log\ntags: [session]\n---\n\n# " .. t .. "\n\n## Goal\n\n## Progress\n\n## Decisions\n\n## Next\n"
    elseif tpl == "adr" then
        return "---\ntitle: " .. t .. "\ntype: decision\nstatus: proposed\ntags: [decision]\n---\n\n# ADR: " .. t .. "\n\n## Context\n\n## Decision\n\n## Consequences\n"
    elseif tpl == "contact" then
        return "---\ntitle: " .. t .. "\ntype: contact\ntags: [contact]\n---\n\n# " .. t .. "\n\n## Role\n\n## Contact\n\n## Notes\n"
    elseif tpl == "report" then
        return "---\ntitle: " .. t .. "\ntype: worker-report\nstatus: done\ntags: [report]\n---\n\n# " .. t .. "\n\n## Summary\n\n## Files Changed\n\n## Verification\n\n## Next\n"
    end

    return "# " .. t .. "\n\n"
end

function M.render(st: any, snap: any, model: any, actions: any): { dom.VNode }
    local vault = snap and snap.vault or {}
    local notes = if type(vault.notes) == "table" then vault.notes else {}
    local tags = if type(vault.tags) == "table" then vault.tags else {}
    local doc = model and model.noteDoc or nil
    local mode = st.vaultMode or "explorer"
    local q = string.lower(U.trim(st.vaultSearch or ""))
    local folderFilter = st.vaultFolder or ""
    local tagFilter = st.vaultTag or ""
    local projName = tostring(vault.project and vault.project.name or vault.activeProject or "Vault")
    local vaultPath = tostring(vault.path or vault.vaultPath or "")

    local activeFilterLbl = ""
    if folderFilter ~= "" then activeFilterLbl = "Folder: " .. folderLabel(folderFilter) end
    if tagFilter ~= "" then
        activeFilterLbl = (if activeFilterLbl ~= "" then (activeFilterLbl .. " · ") else "") .. "#" .. tagFilter
    end

    local tbLeftKids: { dom.VNode } = {
        h("div", "vt-modes", { class = "seg-group" }, {
            h("button", "vt-m-exp", {
                class = if mode == "explorer" then "seg-btn is-active" else "seg-btn",
                text = "Documents",
                on = { click = function(u)
                    st.vaultMode = "explorer"
                    actions.redraw(u)
                end },
            }),
            h("button", "vt-m-gr", {
                class = if mode == "graph" then "seg-btn is-active" else "seg-btn",
                text = "Link Graph",
                on = {
                    click = function(u)
                        st.vaultMode = "graph"
                        st.vgraph.needBloom = true
                        st.vgraph.needFit = true
                        actions.redraw(u)
                    end,
                },
            }),
        }),
    }
    if activeFilterLbl ~= "" then
        table.insert(tbLeftKids, h("button", "vt-clr-flt", {
            class = "chip is-active",
            text = activeFilterLbl .. " ×",
            on = {
                click = function(u)
                    st.vaultFolder = ""
                    st.vaultTag = ""
                    actions.redraw(u)
                end,
            },
        }))
    end

    local toolbar = h("div", "vt-tb", { class = "toolbar" }, {
        h("div", "vt-tbl", { class = "row-inline" }, tbLeftKids),
        h("div", "vt-tbr", { class = "row-inline" }, {
            h("span", "vt-meta", { class = "sec-meta", text = tostring(vault.noteCount or 0) .. " docs · " .. tostring(vault.linkCount or 0) .. " links · " .. tostring(vault.tagCount or 0) .. " tags" }),
            h("button", "vt-pman", {
                class = "btn btn-ghost btn-sm",
                text = "Vault settings",
                on = {
                    click = function(u)
                        actions.openModal(u, "vault-manage")
                    end,
                },
            }),
        }),
    })

    local bodyNode: dom.VNode
    if mode == "graph" then
        vgraph.sync(st.vgraph, model.vaultGraph)
        st.vgraph.openPath = if doc and doc.path then tostring(doc.path) else ""
        if st.vgraph.needFit then vgraph.fitView(st.vgraph, true) end
        if st.vgraph.needBloom then vgraph.startBloom(st.vgraph) end
        local canvasItems = vgraph.buildCanvas(st.vgraph, st.vaultSearch or "")

        local legKids: { dom.VNode } = {
            h("button", "vt-gl-all", {
                class = if st.vgraph.folderFilter == "" then "chip is-active" else "chip",
                text = "All folders",
                on = {
                    click = function(u)
                        st.vgraph.folderFilter = ""
                        st.vgraph.sig = ""
                        vgraph.sync(st.vgraph, model.vaultGraph)
                        actions.redraw(u)
                    end,
                },
            }),
        }
        for i, tp in st.vgraph.tops do
            local active = st.vgraph.folderFilter == tp
            table.insert(legKids, h("button", "vt-gl-" .. tostring(i), {
                class = if active then "chip is-active" else "chip",
                text = folderLabel(tp),
                on = {
                    click = function(u)
                        st.vgraph.folderFilter = if active then "" else tp
                        st.vgraph.sig = ""
                        vgraph.sync(st.vgraph, model.vaultGraph)
                        actions.redraw(u)
                    end,
                },
            }))
        end

        local selIdx = if st.vgraph.selectedId ~= "" then (st.vgraph.byId[st.vgraph.selectedId] or 0) else 0
        local selNode = if selIdx > 0 then st.vgraph.nodes[selIdx] else nil
        local selBarKids: { dom.VNode }
        if selNode then
            local info = selNode.title .. " · " .. (if selNode.exists then selNode.path else "unresolved wikilink") .. " · " .. tostring(selNode.degree) .. (if selNode.degree == 1 then " link" else " links")
            selBarKids = {
                h("span", "vt-gs-inf", { class = "cell-sub mono min-w-0 truncate", text = info }),
                h("div", "vt-gs-acts", { class = "row-inline" }, {
                    if selNode.exists
                        then h("button", "vt-gs-open", {
                            class = "btn btn-primary btn-sm",
                            text = "Open document",
                            on = {
                                click = function(u)
                                    st.selectedNotePath = selNode.path
                                    st.vaultMode = "explorer"
                                    st.vaultEditing = false
                                    actions.selectNote(u, selNode.path)
                                end,
                            },
                        })
                        else h("button", "vt-gs-mk", {
                            class = "btn btn-primary btn-sm",
                            text = "Create note",
                            on = {
                                click = function(u)
                                    st.setDraft("vn:title", selNode.title)
                                    st.setDraft("vn:folder", "02-Notes")
                                    st.setDraft("vn:tpl", "note")
                                    actions.openModal(u, "vault-new")
                                end,
                            },
                        }),
                    h("button", "vt-gs-clr", {
                        class = "btn btn-ghost btn-sm",
                        text = "Deselect",
                        on = { click = function(u)
                            st.vgraph.selectedId = ""
                            actions.redraw(u)
                        end },
                    }),
                }),
            }
        else
            selBarKids = {
                h("span", "vt-gs-hint", { class = "t-dim", text = "Click a node to focus · Double-click to open · Drag a node to tug physics · Drag background to pan · Scroll to zoom" }),
            }
        end

        bodyNode = h("div", "vt-graph-shell", { class = "graph-shell" }, {

            h("div", "vt-gtop", { class = "graph-tools" }, {
                h("div", "vt-gleg", { class = "chip-row" }, legKids),
                h("div", "vt-gctrl", { class = "row-inline" }, {
                    h("input", "vt-gsearch", {
                        class = "input input-gsearch",
                        field = st.vaultSearch or "",
                        fieldStamp = st.searchStamp,
                        attrs = { placeholder = "Highlight doc…" },
                        debounce = 70,
                        on = { input = function(u, ev)
                            st.vaultSearch = ev.value or ""
                            actions.redrawCanvasOnly(u)
                        end },
                    }),
                    h("button", "vt-g-ghost", {
                        class = if st.vgraph.showGhost then "btn btn-sm is-active" else "btn btn-ghost btn-sm",
                        text = "Unresolved",
                        on = {
                            click = function(u)
                                st.vgraph.showGhost = not st.vgraph.showGhost
                                st.vgraph.sig = ""
                                vgraph.sync(st.vgraph, model.vaultGraph)
                                actions.redraw(u)
                            end,
                        },
                    }),
                    h("button", "vt-g-drift", {
                        class = if st.vgraph.drift then "btn btn-sm is-active" else "btn btn-ghost btn-sm",
                        text = "Drift",
                        on = { click = function(u)
                            st.vgraph.drift = not st.vgraph.drift
                            actions.redraw(u)
                        end },
                    }),
                    h("button", "vt-g-fit", {
                        class = "btn btn-ghost btn-sm",
                        text = "Fit",
                        on = { click = function(u)
                            vgraph.fitView(st.vgraph, false)
                            actions.redrawCanvasOnly(u)
                        end },
                    }),
                    h("button", "vt-g-zi", {
                        class = "btn btn-ghost btn-sm",
                        text = "+",
                        on = { click = function(u)
                            vgraph.zoomAt(st.vgraph, vgraph.CX, vgraph.CY, 1.28)
                            actions.redrawCanvasOnly(u)
                        end },
                    }),
                    h("button", "vt-g-zo", {
                        class = "btn btn-ghost btn-sm",
                        text = "−",
                        on = { click = function(u)
                            vgraph.zoomAt(st.vgraph, vgraph.CX, vgraph.CY, 0.78)
                            actions.redrawCanvasOnly(u)
                        end },
                    }),
                }),
            }),

            h("div", "vt-graph-wrap", { class = "canvas-wrap canvas-framed graph-wrap" }, {
                h("div", "vt-graph-canvas", {
                    class = if st.vgraph.dragging then "canvas-stage graph-stage is-dragging" else "canvas-stage graph-stage",
                    canvas = canvasItems,
                    on = {
                        hover = function(u, ev)
                            if st.vgraph.dragging then return end
                            local hi = vgraph.parseHitNode(ev.value)
                            if st.vgraph.hoverIdx ~= hi then
                                st.vgraph.hoverIdx = hi
                                actions.redrawCanvasOnly(u)
                            end
                        end,
                        pointerdown = function(u, ev)
                            if ev.button == "secondary" then return end
                            local px, py = ev.x or 0, ev.y or 0
                            local hitIdx = vgraph.parseHitNode(ev.value)
                            if hitIdx == 0 then
                                hitIdx = vgraph.hitTest(st.vgraph, px, py)
                            end

                            st.vgraph.dragging = true
                            st.vgraph.dragNode = hitIdx
                            st.vgraph.dragMoved = false
                            st.vgraph.dragSX = px
                            st.vgraph.dragSY = py
                            st.vgraph.dragVX = st.vgraph.viewX
                            st.vgraph.dragVY = st.vgraph.viewY
                            if hitIdx > 0 and st.vgraph.nodes[hitIdx] then
                                local n = st.vgraph.nodes[hitIdx]
                                n.fixed = true
                                st.vgraph.hoverIdx = hitIdx
                                st.vgraph.dragGrabOX = n.sx - px
                                st.vgraph.dragGrabOY = n.sy - py
                                st.vgraph.alpha = math.max(st.vgraph.alpha, 0.25)
                                actions.redrawCanvasOnly(u)
                            else
                                st.vgraph.dragGrabOX = 0
                                st.vgraph.dragGrabOY = 0
                            end
                        end,
                        pointermove = function(u, ev)
                            local px, py = ev.x or 0, ev.y or 0
                            if st.vgraph.dragging then
                                local dx, dy = px - st.vgraph.dragSX, py - st.vgraph.dragSY
                                if not st.vgraph.dragMoved and math.sqrt(dx * dx + dy * dy) < 3 then
                                    return
                                end

                                st.vgraph.dragMoved = true
                                if st.vgraph.dragNode > 0 then
                                    local n = st.vgraph.nodes[st.vgraph.dragNode]
                                    if n then
                                        local tx = px + st.vgraph.dragGrabOX
                                        local ty = py + st.vgraph.dragGrabOY
                                        n.x = (tx - st.vgraph.viewX - n.dx) / st.vgraph.viewK
                                        n.y = (ty - st.vgraph.viewY - n.dy) / st.vgraph.viewK
                                        n.ox, n.oy, n.vx, n.vy = n.x, n.y, 0, 0
                                        st.vgraph.alpha = math.max(st.vgraph.alpha, 0.48)
                                    end
                                else
                                    st.vgraph.userMovedCam = true
                                    st.vgraph.viewX = st.vgraph.dragVX + dx
                                    st.vgraph.viewY = st.vgraph.dragVY + dy
                                    st.vgraph.targetX = st.vgraph.viewX
                                    st.vgraph.targetY = st.vgraph.viewY
                                end

                                actions.redrawCanvasOnly(u)
                            else
                                local hi = vgraph.parseHitNode(ev.value)
                                if hi == 0 then
                                    hi = vgraph.hitTest(st.vgraph, px, py)
                                end

                                if st.vgraph.hoverIdx ~= hi then
                                    st.vgraph.hoverIdx = hi
                                    actions.redrawCanvasOnly(u)
                                end
                            end
                        end,
                        pointerup = function(u, ev)
                            if not st.vgraph.dragging then return end
                            local dn = st.vgraph.dragNode
                            local moved = st.vgraph.dragMoved
                            st.vgraph.dragging = false
                            st.vgraph.dragNode = 0
                            if dn > 0 and st.vgraph.nodes[dn] then
                                st.vgraph.nodes[dn].fixed = false
                                if not moved then
                                    vgraph.focusNode(st.vgraph, dn)
                                    actions.redraw(u)
                                else

                                    st.vgraph.alpha = math.max(st.vgraph.alpha, 0.76)
                                    actions.redrawCanvasOnly(u)
                                end
                            elseif not moved and st.vgraph.selectedId ~= "" then
                                st.vgraph.selectedId = ""
                                actions.redraw(u)
                            end
                        end,
                        pointercancel = function(u)
                            if st.vgraph.dragging then
                                local dn = st.vgraph.dragNode
                                st.vgraph.dragging = false
                                st.vgraph.dragNode = 0
                                if dn > 0 and st.vgraph.nodes[dn] then
                                    st.vgraph.nodes[dn].fixed = false
                                end

                                actions.redrawCanvasOnly(u)
                            end
                        end,
                        pointerleave = function(u)
                            if not st.vgraph.dragging and st.vgraph.hoverIdx ~= 0 then
                                st.vgraph.hoverIdx = 0
                                actions.redrawCanvasOnly(u)
                            end
                        end,
                        dblclick = function(u, ev)
                            local hi = vgraph.parseHitNode(ev.value)
                            if hi == 0 then
                                hi = vgraph.hitTest(st.vgraph, ev.x or 0, ev.y or 0)
                            end

                            if hi > 0 and st.vgraph.nodes[hi] then
                                local n = st.vgraph.nodes[hi]
                                if n.exists then
                                    st.selectedNotePath = n.path
                                    st.vaultMode = "explorer"
                                    st.vaultEditing = false
                                    actions.selectNote(u, n.path)
                                else
                                    st.setDraft("vn:title", n.title)
                                    st.setDraft("vn:folder", "02-Notes")
                                    st.setDraft("vn:tpl", "note")
                                    actions.openModal(u, "vault-new")
                                end
                            end
                        end,
                        wheel = function(u, ev)
                            local dy = ev.dy or 0
                            vgraph.zoomAt(st.vgraph, ev.x or vgraph.CX, ev.y or vgraph.CY, if dy > 0 then 0.86 else 1.16)
                            actions.redrawCanvasOnly(u)
                        end,
                    },
                }),
            }),

            h("div", "vt-gbar", { class = "graph-sel-bar" }, selBarKids),
        })
    else

        local curPath = if doc and doc.path then tostring(doc.path) else (st.selectedNotePath or "")
        local treeKids: { dom.VNode } = {}

        if type(model.vaultSearchHits) == "table" and st.vaultFullTextActive then
            local hits = model.vaultSearchHits
            table.insert(treeKids, h("div", "vt-ft-hd", { class = "vault-tree-hd" }, {
                h("span", "vt-ft-c", { class = "sec-label", text = "BODY MATCHES · " .. tostring(#hits) }),
                h("button", "vt-ft-x", {
                    class = "btn btn-ghost btn-sm",
                    text = "Clear",
                    on = { click = function(u)
                        st.vaultFullTextActive = false
                        actions.redraw(u)
                    end },
                }),
            }))
            for i, m in hits do
                local mp = tostring(m.path or "")
                local snip = if type(m.snippets) == "table" and m.snippets[1] then tostring(m.snippets[1].text or mp) else mp
                if type(st.ctxTargets) == "table" then
                    st.ctxTargets["vt-ft-" .. tostring(i)] = { kind = "vault-doc", path = mp, title = tostring(m.title or mp) }
                end

                table.insert(treeKids, h("button", "vt-ft-" .. tostring(i), {
                    class = if mp == curPath then "vault-item is-active" else "vault-item",
                    on = { click = function(u)
                        st.selectedNotePath = mp
                        st.vaultEditing = false
                        actions.selectNote(u, mp)
                    end },
                }, {
                    h("div", "vt-ftt-" .. tostring(i), { class = "cell-main truncate", text = tostring(m.title or mp) }),
                    h("div", "vt-fts-" .. tostring(i), { class = "cell-sub mono truncate", text = snip }),
                }))
            end

            if #hits == 0 then
                table.insert(treeKids, h("div", "vt-ft-0", { class = "empty-box", text = "No note bodies matched." }))
            end
        else

            local groups: { [string]: { any } } = {}
            local groupKeys: { string } = {}
            for _, n in notes do
                local p = tostring(n.path or "")
                local t = tostring(n.title or p)
                local tp = topOf(p)
                local matchFolder = folderFilter == "" or tp == folderFilter
                local matchTag = tagFilter == "" or U.contains(n.tags, tagFilter)
                local hay = string.lower(t .. " " .. p .. " " .. U.join(n.tags, " "))
                local matchQ = q == "" or string.find(hay, q, 1, true) ~= nil
                if matchFolder and matchTag and matchQ then
                    if not groups[tp] then
                        groups[tp] = {}
                        table.insert(groupKeys, tp)
                    end

                    table.insert(groups[tp], n)
                end
            end

            table.sort(groupKeys, function(a, b)
                if a == "" then return true end
                if b == "" then return false end
                return a < b
            end)

            local filtering = q ~= "" or folderFilter ~= "" or tagFilter ~= ""
            for gi, gk in groupKeys do
                local list = groups[gk]
                local isOpen = filtering or not st.collapsedFolders[gk]
                local safeG = "g" .. tostring(gi)
                table.insert(treeKids, h("div", "vt-fg-" .. safeG, { class = "vault-folder-row" }, {
                    h("button", "vt-fbtn-" .. safeG, {
                        class = "vault-folder-btn",
                        on = {
                            click = function(u)
                                st.collapsedFolders[gk] = not st.collapsedFolders[gk]
                                actions.redraw(u)
                            end,
                        },
                    }, {
                        h("span", "vt-fch-" .. safeG, { class = if isOpen then "vault-chev is-open" else "vault-chev", text = "›" }),
                        h("span", "vt-fnm-" .. safeG, { class = "vault-folder-name", text = folderLabel(gk) }),
                        h("span", "vt-fcnt-" .. safeG, { class = "mono t-dim", text = tostring(#list) }),
                    }),
                    if gk ~= ""
                        then h("button", "vt-fon-" .. safeG, {
                            class = "btn btn-ghost btn-sm vault-only-btn",
                            text = if folderFilter == gk then "All" else "Only",
                            on = {
                                click = function(u)
                                    st.vaultFolder = if folderFilter == gk then "" else gk
                                    actions.redraw(u)
                                end,
                            },
                        })
                        else h("span", "vt-f0-" .. safeG, {}),
                }))
                if isOpen then
                    for ni, n in list do
                        local p = tostring(n.path or "")
                        local t = tostring(n.title or p)
                        local nk = safeG .. "-" .. tostring(ni)
                        if type(st.ctxTargets) == "table" then
                            st.ctxTargets["vt-n-" .. nk] = { kind = "vault-doc", path = p, title = t }
                        end

                        table.insert(treeKids, h("button", "vt-n-" .. nk, {
                            class = if p == curPath then "vault-item is-active" else "vault-item",
                            on = {
                                click = function(u)
                                    st.selectedNotePath = p
                                    st.vaultEditing = false
                                    actions.selectNote(u, p)
                                end,
                            },
                        }, {
                            h("div", "vt-nt-" .. nk, { class = "cell-main truncate", text = t }),
                            h("div", "vt-np-" .. nk, { class = "cell-sub mono truncate", text = p }),
                        }))
                    end
                end
            end

            if #groupKeys == 0 then
                table.insert(treeKids, h("div", "vt-empty", { class = "empty-box", text = if filtering then "No docs match. Press Enter to search note bodies." else "Vault is empty. Click + New doc." }))
            end
        end

        local tagChips: { dom.VNode } = {}
        for ti = 1, math.min(12, #tags) do
            local tgObj = tags[ti]
            local tname = if type(tgObj) == "table" then tostring(tgObj.tag or "") else tostring(tgObj)
            local tcnt = if type(tgObj) == "table" and tgObj.count then (" " .. tostring(tgObj.count)) else ""
            if tname ~= "" then
                table.insert(tagChips, h("button", "vt-tg-" .. tostring(ti), {
                    class = if tagFilter == tname then "chip is-active" else "chip",
                    text = "#" .. tname .. tcnt,
                    on = {
                        click = function(u)
                            st.vaultTag = if tagFilter == tname then "" else tname
                            st.vaultFullTextActive = false
                            actions.redraw(u)
                        end,
                    },
                }))
            end
        end

        local leftKids: { dom.VNode } = {
            h("div", "vt-ltop", { class = "vault-list-top" }, {
                h("div", "vt-srow", { class = "row-inline" }, {
                    h("input", "vt-search", {
                        class = "input",
                        field = st.vaultSearch or "",
                        fieldStamp = st.searchStamp,
                        attrs = { placeholder = "Filter or Enter for full-text…" },
                        debounce = 70,
                        on = {
                            input = function(u, ev)
                                st.vaultSearch = ev.value or ""
                                st.vaultFullTextActive = false
                                actions.redraw(u)
                            end,
                            submit = function(u)
                                local sq = U.trim(st.vaultSearch or "")
                                if #sq >= 2 then
                                    st.vaultFullTextActive = true
                                    u.send("vault_search", "click", sq)
                                end
                            end,
                        },
                    }),
                }),
            }),
            h("div", "vt-items", { class = "vault-items" }, treeKids),
        }
        if #tagChips > 0 then
            table.insert(leftKids, h("div", "vt-tags-foot", { class = "vault-tags-foot" }, {
                h("div", "vt-tgl", { class = "sec-label mb-4", text = "TAGS" }),
                h("div", "vt-tgr", { class = "chip-row" }, tagChips),
            }))
        end

        local leftPane = h("div", "vt-list", { class = "vault-list" }, leftKids)

        local readerKids: { dom.VNode } = {}
        if not doc then
            table.insert(readerKids, h("div", "vt-nodoc", { class = "empty-box", text = "Select a Vault document or click + New doc." }))
        else
            local dp = tostring(doc.path)
            local editing = st.vaultEditing == true
            table.insert(readerKids, h("div", "vt-dh", { class = "vault-doc-head" }, {
                h("div", "vt-dhl", { class = "min-w-0" }, {
                    h("div", "vt-dht", { class = "cell-main truncate", text = tostring(doc.title or dp) }),
                    h("div", "vt-dhp", { class = "cell-sub mono truncate", text = dp .. " · " .. tostring(doc.lineCount or 0) .. " lines" .. (if doc.wordCount then (" · " .. tostring(doc.wordCount) .. "w") else "") }),
                }),
                h("div", "vt-dhr", { class = "row-inline" }, {
                    if editing
                        then h("button", "vt-save", {
                            class = "btn btn-primary btn-sm",
                            text = "Save",
                            on = {
                                click = function(u)
                                    local body = st.draft("vault:edit", tostring(doc.content or ""))
                                    st.vaultEditing = false
                                    actions.callTool(u, "vault_write", {
                                        project = vault.activeProject,
                                        path = dp,
                                        content = body,
                                        overwrite = true,
                                    })
                                end,
                            },
                        })
                        else h("button", "vt-edit", {
                            class = "btn btn-sm",
                            text = "Edit",
                            on = {
                                click = function(u)
                                    st.vaultEditing = true
                                    st.vaultEditStamp += 1
                                    st.setDraft("vault:edit", tostring(doc.content or ""))
                                    actions.redraw(u)
                                end,
                            },
                        }),
                    if not editing
                        then h("button", "vt-ren", {
                            class = "btn btn-ghost btn-sm",
                            text = "Rename",
                            on = {
                                click = function(u)
                                    st.setDraft("vren:from", dp)
                                    st.setDraft("vren:to", dp)
                                    st.setDraft("vren:links", "1")
                                    actions.openModal(u, "vault-rename")
                                end,
                            },
                        })
                        else h("button", "vt-cancel-ed", {
                            class = "btn btn-ghost btn-sm",
                            text = "Cancel",
                            on = { click = function(u)
                                st.vaultEditing = false
                                actions.redraw(u)
                            end },
                        }),
                    if not editing
                        then h("button", "vt-del", {
                            class = "btn btn-ghost btn-sm",
                            text = "Delete",
                            on = {
                                click = function(u)
                                    u.confirm("vt-del-confirm", {
                                        title = "Delete " .. dp .. "?",
                                        message = "Permanently removes this markdown document from this project's Vault.",
                                        confirm = "Delete",
                                        cancel = "Cancel",
                                        destructive = true,
                                    })
                                end,
                            },
                        })
                        else h("span", "vt-d0", {}),
                    h("span", "vt-del-confirm", {
                        on = {
                            confirm = function(u, ev)
                                if ev.value == "confirm" then
                                    st.selectedNotePath = ""
                                    actions.callTool(u, "vault_delete", { project = vault.activeProject, path = dp })
                                end
                            end,
                        },
                    }),
                }),
            }))

            if not editing and type(doc.frontmatter) == "table" then
                local propKids: { dom.VNode } = {}
                for _, pk in U.sortedKeys(doc.frontmatter) do
                    if pk ~= "title" then
                        local pv = doc.frontmatter[pk]
                        local txt = if type(pv) == "table" then U.join(pv, ", ") else tostring(pv)
                        if txt ~= "" then
                            table.insert(propKids, h("span", "vt-pr-" .. pk, { class = "prop-pill" }, {
                                h("span", "vt-prk-" .. pk, { class = "prop-k", text = pk }),
                                h("span", "vt-prv-" .. pk, { class = "prop-v mono", text = txt }),
                            }))
                        end
                    end
                end

                if #propKids > 0 then
                    table.insert(readerKids, h("div", "vt-props", { class = "vault-props-bar" }, propKids))
                end
            end

            if editing then
                table.insert(readerKids, h("div", "vt-ed-wrap", { class = "vault-doc-body" }, {
                    h("textarea", "vt-ed-ta", {
                        class = "textarea mono vault-ed-ta",
                        field = st.draft("vault:edit", tostring(doc.content or "")),
                        fieldStamp = st.vaultEditStamp,
                        debounce = 70,
                        on = { input = function(_u, ev) st.setDraft("vault:edit", ev.value or "") end },
                    }),
                }))
            else
                table.insert(readerKids, h("div", "vt-md-wrap", { class = "vault-doc-body" }, {
                    h("div", "vt-md-embed", { embed = { kind = "native", source = "vaultDoc" } }),
                }))
            end

            local linkChips: { dom.VNode } = {}
            if type(doc.backlinks) == "table" and #doc.backlinks > 0 then
                table.insert(linkChips, h("span", "vt-bl-lbl", { class = "sec-label", text = "BACKLINKS" }))
                for i, bl in doc.backlinks do
                    local sp = tostring(bl.sourcePath or bl)
                    table.insert(linkChips, h("button", "vt-bl-" .. tostring(i), {
                        class = "chip",
                        text = sp,
                        on = { click = function(u)
                            st.selectedNotePath = sp
                            st.vaultEditing = false
                            actions.selectNote(u, sp)
                        end },
                    }))
                end
            end

            if type(doc.links) == "table" and #doc.links > 0 then
                table.insert(linkChips, h("span", "vt-ol-lbl", { class = "sec-label", text = "LINKS" }))
                for i, lk in doc.links do
                    local rp = tostring(lk.resolvedPath or "")
                    local tgt = tostring(lk.target or rp)
                    if rp ~= "" then
                        table.insert(linkChips, h("button", "vt-ol-" .. tostring(i), {
                            class = "chip",
                            text = tgt,
                            on = { click = function(u)
                                st.selectedNotePath = rp
                                st.vaultEditing = false
                                actions.selectNote(u, rp)
                            end },
                        }))
                    elseif tgt ~= "" then
                        table.insert(linkChips, h("button", "vt-ou-" .. tostring(i), {
                            class = "chip chip-dashed",
                            text = "+ " .. tgt,
                            on = {
                                click = function(u)
                                    st.setDraft("vn:title", tgt)
                                    st.setDraft("vn:folder", "02-Notes")
                                    st.setDraft("vn:tpl", "note")
                                    actions.openModal(u, "vault-new")
                                end,
                            },
                        }))
                    end
                end
            end

            if #linkChips > 0 then
                table.insert(readerKids, h("div", "vt-links", { class = "vault-links-bar" }, linkChips))
            end
        end

        local rightPane = h("div", "vt-reader", { class = "vault-reader" }, readerKids)
        bodyNode = h("div", "vt-split", { class = "studio-split" }, { leftPane, rightPane })
    end

    local out: { dom.VNode } = { toolbar, bodyNode }

    if st.modal == "vault-new" then
        local curTpl = st.draft("vn:tpl", "note")
        local curFld = st.draft("vn:folder", "02-Notes")
        local tplChips: { dom.VNode } = {}
        for _, tp in TEMPLATES do
            table.insert(tplChips, h("button", "vnt-" .. tp.id, {
                class = if curTpl == tp.id then "chip is-active" else "chip",
                text = tp.label,
                on = { click = function(u)
                    st.setDraft("vn:tpl", tp.id)
                    actions.redraw(u)
                end },
            }))
        end

        local fldChips: { dom.VNode } = {}
        for _, fk in { "", "02-Notes", "03-Sessions", "04-Decisions", "05-Contacts" } do
            table.insert(fldChips, h("button", "vnf-" .. (if fk == "" then "root" else fk), {
                class = if curFld == fk then "chip is-active" else "chip",
                text = folderLabel(fk),
                on = { click = function(u)
                    st.setDraft("vn:folder", fk)
                    actions.redraw(u)
                end },
            }))
        end

        local title = U.trim(st.draft("vn:title", ""))
        local slug = string.gsub(title, '[\\/:*?"<>|]+', "-")
        local previewPath = if slug ~= "" then ((if curFld ~= "" then (curFld .. "/") else "") .. slug .. ".md") else "Enter a title…"

        table.insert(out, U.modalEl("m-vnew", "New Vault Doc", "Creates a markdown document in " .. projName .. "'s isolated Vault.", {
            U.fieldEl("vn-title", "Title", st.draft("vn:title", ""), st.modalStamp, "e.g. Auth Token Architecture", function(v) st.setDraft("vn:title", v) end),
            h("div", "vn-fg", { class = "field" }, {
                h("label", "vn-fl", { class = "field-label", text = "Folder" }),
                h("div", "vn-fr", { class = "chip-row" }, fldChips),
                h("div", "vn-fp", { class = "field-hint mono", text = "Path: " .. previewPath }),
            }),
            h("div", "vn-tg", { class = "field" }, {
                h("label", "vn-tl", { class = "field-label", text = "Template" }),
                h("div", "vn-tr", { class = "chip-row" }, tplChips),
            }),
        }, {
            h("button", "vn-cancel", { class = "btn btn-sm", text = "Cancel", on = { click = function(u) actions.closeModal(u) end } }),
            h("button", "vn-go", {
                class = "btn btn-primary btn-sm",
                text = "Create document",
                on = {
                    click = function(u)
                        local t = U.trim(st.draft("vn:title", ""))
                        if t == "" then return end
                        local sl = string.gsub(t, '[\\/:*?"<>|]+', "-")
                        local fl = st.draft("vn:folder", "02-Notes")
                        local p = (if fl ~= "" then (fl .. "/") else "") .. sl .. ".md"
                        local body = templateBody(st.draft("vn:tpl", "note"), t)
                        st.selectedNotePath = p
                        st.vaultMode = "explorer"
                        actions.closeModal(u)
                        actions.callTool(u, "vault_write", { project = vault.activeProject, path = p, content = body, overwrite = false })
                    end,
                },
            }),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    if st.modal == "vault-rename" then
        local fromP = st.draft("vren:from", "")
        local updLinks = st.draft("vren:links", "1") ~= "0"
        table.insert(out, U.modalEl("m-vren", "Rename Document", fromP, {
            U.fieldEl("vr-to", "New path", st.draft("vren:to", fromP), st.modalStamp, "02-Notes/new-name.md", function(v) st.setDraft("vren:to", v) end, { mono = true }),
            h("div", "vr-lk", { class = "kv-row" }, {
                h("div", "vr-lki", { class = "kv-info" }, {
                    h("div", "vr-lkt", { class = "kv-title", text = "Update wikilinks" }),
                    h("div", "vr-lkd", { class = "kv-desc", text = "Rewrite [[links]] across other notes in this Vault." }),
                }),
                U.switchEl("vr-lksw", updLinks, function(u)
                    st.setDraft("vren:links", if updLinks then "0" else "1")
                    actions.redraw(u)
                end),
            }),
        }, {
            h("button", "vr-cc", { class = "btn btn-sm", text = "Cancel", on = { click = function(u) actions.closeModal(u) end } }),
            h("button", "vr-go", {
                class = "btn btn-primary btn-sm",
                text = "Rename",
                on = {
                    click = function(u)
                        local toP = U.trim(st.draft("vren:to", ""))
                        if toP == "" or toP == fromP then return end
                        if string.sub(toP, -3) ~= ".md" then toP ..= ".md" end
                        st.selectedNotePath = toP
                        actions.closeModal(u)
                        actions.callTool(u, "vault_rename", { project = vault.activeProject, from = fromP, to = toP, updateLinks = updLinks })
                    end,
                },
            }),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    if st.modal == "vault-manage" then
        table.insert(out, U.modalEl("m-vman", "Project Vault Settings", projName .. " · " .. vaultPath, {
            h("div", "vm-init-row", { class = "kv-row" }, {
                h("div", "vm-ii", { class = "kv-info" }, {
                    h("div", "vm-it", { class = "kv-title", text = "Starter folders & templates" }),
                    h("div", "vm-id", { class = "kv-desc", text = "Creates any missing folders (02-Notes, 03-Sessions, 04-Decisions, 05-Contacts, 99-Templates). Never overwrites." }),
                }),
                h("button", "vm-ibtn", {
                    class = "btn btn-sm",
                    text = "Initialize",
                    on = {
                        click = function(u)
                            actions.callTool(u, "vault_update_settings", { project = vault.activeProject, initVault = true })
                        end,
                    },
                }),
            }),
            U.fieldEl("vm-imp", "Import folder (e.g. an Obsidian vault)", st.draft("vm:imp", ""), st.modalStamp, "Absolute path to folder with .md files", function(v) st.setDraft("vm:imp", v) end, { mono = true, hint = "Files are copied into this project's Vault; originals are never modified." }),
        }, {
            h("button", "vm-cc", { class = "btn btn-sm", text = "Close", on = { click = function(u) actions.closeModal(u) end } }),
            h("button", "vm-go", {
                class = "btn btn-primary btn-sm",
                text = "Import notes",
                on = {
                    click = function(u)
                        local p = U.trim(st.draft("vm:imp", ""))
                        if p == "" then return end
                        actions.closeModal(u)
                        actions.callTool(u, "vault_update_settings", { project = vault.activeProject, importFrom = p })
                    end,
                },
            }),
        }, function(u) actions.closeModal(u) end, st.closingModal))
    end

    return out
end

return M
