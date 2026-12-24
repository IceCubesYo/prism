local dom = require("dom")
local U = require("util")
local h = dom.h

local M = {}

local FOLDER_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>'
local FILE_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>'

local IDLE_OPTS: { { sec: number, label: string } } = {
    { sec = 300, label = "5m" },
    { sec = 900, label = "15m" },
    { sec = 1800, label = "30m" },
    { sec = 0, label = "Never" },
}

local function splitPath(fp: string): (string, string, string)
    local name = string.match(fp, "([^/\\]+)$") or fp
    local ext = string.match(name, "%.([^.]+)$") or ""
    local dir = string.match(fp, "^(.*)[/\\][^/\\]+$") or ""
    return name, string.upper(ext), dir
end

local function launchAnalyzeModal(st: any, actions: any, u: any, fp: string)
    local name = string.match(fp, "([^/\\]+)$") or "binary"
    st.clearDraftPrefix("swarm:")
    st.setDraft("swarm:cat", "reversing")
    st.setDraft("swarm:effort", "deep")
    st.setDraft("swarm:task", "reverse-" .. name)
    st.setDraft("swarm:prompt", "Analyze `" .. fp .. "` using OMP's built-in disassembler (read analysis selectors and eval dsm namespace). Map key functions, strings, imports, and entry flow, and save verified findings in the project Vault.")
    actions.setTab(u, "swarm")
    actions.openModal(u, "swarm-new")
end

local function openBrowserModal(st: any, actions: any, u: any, mode: string, startHint: string)
    st.fbMode = mode
    st.fbFilter = ""
    st.fbFilterStamp += 1
    st.fbSelected = ""
    if mode ~= "folder" then
        st.fbBinOnly = true
    end

    u.send("browse_fs", "click", startHint or "")
    actions.openModal(u, "disasm-browse")
end

local function commitPickedFile(st: any, actions: any, u: any, fp: string, mode: string)
    if fp == "" then
        return
    end

    st.setDraft("da:path", fp)
    st.daPathStamp += 1
    if mode == "open" then
        actions.closeModal(u)
        u.send("open_disasm_file", "click", fp)
    elseif mode == "analyze" then
        u.send("record_recent_disasm", "click", fp)
        launchAnalyzeModal(st, actions, u, fp)
    else
        u.send("record_recent_disasm", "click", fp)
        actions.closeModal(u)
    end
end

local function renderBrowseModal(st: any, model: any, actions: any): dom.VNode
    local fb = if type(model and model.fsBrowser) == "table" then model.fsBrowser else nil
    local mode = tostring(st.fbMode or "fill")
    local isFolderMode = mode == "folder"
    local curDir = tostring(fb and fb.dir or "")
    local parentDir = tostring(fb and fb.parentDir or "")
    local places = if fb and type(fb.places) == "table" then fb.places else {}
    local drives = if fb and type(fb.drives) == "table" then fb.drives else {}
    local crumbs = if fb and type(fb.breadcrumbs) == "table" then fb.breadcrumbs else {}
    local entries = if fb and type(fb.entries) == "table" then fb.entries else {}
    local filterQ = string.lower(U.trim(st.fbFilter or ""))
    local selPath = tostring(st.fbSelected or "")

    local function navigateDir(u: any, dirPath: string)
        st.fbSelected = ""
        st.fbFilter = ""
        st.fbFilterStamp += 1
        u.send("browse_fs", "click", dirPath)
        actions.redraw(u)
    end

    local placesNodes: { dom.VNode } = {}
    for i, p in places do
        local pp = tostring(p.path or "")
        local isCur = string.lower(pp) == string.lower(curDir)
        table.insert(placesNodes, h("button", "fb-pl-" .. tostring(i), {
            class = if isCur then "fb-place is-active" else "fb-place",
            text = tostring(p.label or pp),
            on = { click = function(u) navigateDir(u, pp) end },
        }))
    end

    for i, drv in drives do
        local dp = tostring(drv.path or "")
        local isCur = string.lower(dp) == string.lower(curDir)
        table.insert(placesNodes, h("button", "fb-dr-" .. tostring(i), {
            class = if isCur then "fb-place is-drive is-active" else "fb-place is-drive",
            text = tostring(drv.label or dp),
            on = { click = function(u) navigateDir(u, dp) end },
        }))
    end

    local crumbNodes: { dom.VNode } = {
        h("button", "fb-up", {
            class = if parentDir ~= "" then "btn btn-sm fb-up-btn" else "btn btn-sm fb-up-btn is-disabled",
            text = "↑ Up",
            on = {
                click = function(u)
                    if parentDir ~= "" then
                        navigateDir(u, parentDir)
                    end
                end,
            },
        }),
    }
    local crumbItems: { dom.VNode } = {}
    for i, c in crumbs do
        if i > 1 then
            table.insert(crumbItems, h("span", "fb-cs-" .. tostring(i), { class = "fb-crumb-sep", text = "›" }))
        end

        local cp = tostring(c.path or "")
        local isLast = i == #crumbs
        table.insert(crumbItems, h("button", "fb-cb-" .. tostring(i), {
            class = if isLast then "fb-crumb is-last" else "fb-crumb",
            text = tostring(c.label or cp),
            on = { click = function(u) if not isLast then navigateDir(u, cp) end end },
        }))
    end

    table.insert(crumbNodes, h("div", "fb-crumbs", { class = "fb-crumbs" }, crumbItems))

    local toolRow: { dom.VNode } = {
        h("input", "fb-flt", {
            class = "input mono fb-filter-in",
            field = st.fbFilter or "",
            fieldStamp = st.fbFilterStamp,
            attrs = { placeholder = "Filter current folder…" },
            debounce = 50,
            on = {
                input = function(u, ev)
                    st.fbFilter = ev.value or ""
                    actions.redraw(u)
                end,
                submit = function(u)
                    local q = U.trim(st.fbFilter or "")
                    if q ~= "" and string.find(q, "[/\\:]") then
                        navigateDir(u, q)
                    end
                end,
            },
        }),
    }
    if not isFolderMode then
        table.insert(toolRow, h("div", "fb-tog", { class = "seg-group" }, {
            h("button", "fb-tb-bin", {
                class = if st.fbBinOnly then "seg-btn is-active" else "seg-btn",
                text = "Binaries",
                on = {
                    click = function(u)
                        st.fbBinOnly = true
                        actions.redraw(u)
                    end,
                },
            }),
            h("button", "fb-tb-all", {
                class = if not st.fbBinOnly then "seg-btn is-active" else "seg-btn",
                text = "All files",
                on = {
                    click = function(u)
                        st.fbBinOnly = false
                        actions.redraw(u)
                    end,
                },
            }),
        }))
    end

    local listRows: { dom.VNode } = {}
    if not fb then
        table.insert(listRows, h("div", "fb-load", { class = "fb-empty", text = "Loading folder…" }))
    elseif fb.error and tostring(fb.error) ~= "" then
        table.insert(listRows, h("div", "fb-err", { class = "fb-empty t-bad", text = tostring(fb.error) }))
    else
        local shown = 0
        for i, ent in entries do
            local eName = tostring(ent.name or "")
            local ePath = tostring(ent.path or "")
            local isDir = ent.isDir == true
            local isBin = ent.isBinary == true
            local passType = isDir or (not isFolderMode and (not st.fbBinOnly or isBin))
            local passFilter = filterQ == "" or string.find(string.lower(eName), filterQ, 1, true) ~= nil
            if passType and passFilter then
                shown += 1
                if isDir then
                    table.insert(listRows, h("button", "fb-r-" .. tostring(i), {
                        class = "fb-row is-dir",
                        on = { click = function(u) navigateDir(u, ePath) end },
                    }, {
                        h("span", "fb-ri-" .. tostring(i), { class = "fb-ico is-dir", svg = FOLDER_SVG }),
                        h("span", "fb-rn-" .. tostring(i), { class = "fb-name truncate", text = eName }),
                        h("span", "fb-rc-" .. tostring(i), { class = "fb-chev", text = "›" }),
                    }))
                else
                    local isSel = string.lower(selPath) == string.lower(ePath)
                    local extUp = string.upper(tostring(ent.ext or ""))
                    local quickLabel = if mode == "open" then "Open" elseif mode == "analyze" then "Analyze" else "Select"
                    table.insert(listRows, h("div", "fb-r-" .. tostring(i), { class = if isSel then "fb-row is-file is-sel" else "fb-row is-file" }, {
                        h("button", "fb-rb-" .. tostring(i), {
                            class = "fb-row-main",
                            on = {
                                click = function(u)
                                    st.fbSelected = ePath
                                    actions.redraw(u)
                                end,
                            },
                        }, {
                            h("span", "fb-ri-" .. tostring(i), { class = if isBin then "fb-ico is-bin" else "fb-ico", svg = FILE_SVG }),
                            h("span", "fb-rn-" .. tostring(i), { class = "fb-name truncate", text = eName }),
                            if extUp ~= "" then h("span", "fb-re-" .. tostring(i), { class = if isBin then "tag is-accent" else "tag", text = extUp }) else h("span", "fb-re0-" .. tostring(i), { class = "hidden" }),
                            h("span", "fb-rs-" .. tostring(i), { class = "mono fb-size", text = U.fmtBytes(ent.sizeBytes) }),
                        }),
                        h("button", "fb-rq-" .. tostring(i), {
                            class = if isSel then "btn btn-primary btn-sm fb-quick" else "btn btn-ghost btn-sm fb-quick",
                            text = quickLabel,
                            on = { click = function(u) commitPickedFile(st, actions, u, ePath, mode) end },
                        }),
                    }))
                end
            end
        end

        if shown == 0 then
            local emptyTxt = if filterQ ~= "" then ("No matches for \"" .. tostring(st.fbFilter) .. "\" in this folder.")
                elseif isFolderMode then "No subfolders here — click Scan This Folder below to scan this directory."
                elseif st.fbBinOnly then "No binaries or databases in this folder. Switch to All files or open a subfolder."
                else "This folder is empty."
            table.insert(listRows, h("div", "fb-empty", { class = "fb-empty", text = emptyTxt }))
        end
    end

    local title = if isFolderMode then "Choose Folder to Scan"
        elseif mode == "open" then "Open Binary in Tern Disassembler"
        elseif mode == "analyze" then "Choose Binary to Analyze with OMP"
        else "Choose Binary or Database"
    local sub = if curDir ~= "" then curDir else "Loading directory…"

    local footLeft: dom.VNode
    if isFolderMode then
        local bCnt = tonumber(fb and fb.binaryCount) or 0
        local fCnt = tonumber(fb and fb.folderCount) or 0
        footLeft = h("span", "fb-fl", { class = "cell-sub mono truncate", text = tostring(fCnt) .. " folder(s) · " .. tostring(bCnt) .. " binary file(s) here" })
    elseif selPath ~= "" then
        local sn, se = splitPath(selPath)
        footLeft = h("div", "fb-fl", { class = "row-inline min-w-0" }, {
            h("span", "fb-fl-tag", { class = "tag", text = if se ~= "" then se else "FILE" }),
            h("span", "fb-fln", { class = "cell-main truncate", text = sn }),
        })
    else
        local bCnt = tonumber(fb and fb.binaryCount) or 0
        footLeft = h("span", "fb-fl", { class = "cell-sub truncate", text = if bCnt > 0 then (tostring(bCnt) .. " binary file(s) in this folder") else "Click a folder to open or pick a file" })
    end

    local footRight: { dom.VNode } = {
        h("button", "fb-cancel", {
            class = "btn btn-sm",
            text = "Cancel",
            on = { click = function(u) actions.closeModal(u) end },
        }),
    }
    if isFolderMode then
        table.insert(footRight, h("button", "fb-confirm", {
            class = "btn btn-primary btn-sm",
            text = "Scan This Folder",
            on = {
                click = function(u)
                    if curDir ~= "" then
                        actions.closeModal(u)
                        u.send("select_disasm_folder", "click", curDir)
                    end
                end,
            },
        }))
    else
        if mode == "fill" and selPath ~= "" then
            table.insert(footRight, h("button", "fb-open-now", {
                class = "btn btn-sm",
                text = "Open in Tern",
                on = { click = function(u) commitPickedFile(st, actions, u, selPath, "open") end },
            }))
        end

        local ctaTxt = if mode == "open" then "Open in Tern" elseif mode == "analyze" then "Analyze with OMP" else "Use File"
        table.insert(footRight, h("button", "fb-confirm", {
            class = if selPath ~= "" then "btn btn-primary btn-sm" else "btn btn-primary btn-sm is-disabled",
            text = ctaTxt,
            on = {
                click = function(u)
                    if selPath ~= "" then
                        commitPickedFile(st, actions, u, selPath, mode)
                    end
                end,
            },
        }))
    end

    local bodyNodes: { dom.VNode } = {
        h("div", "fb-places", { class = "fb-places" }, placesNodes),
        h("div", "fb-nav", { class = "fb-nav-row" }, crumbNodes),
        h("div", "fb-tools", { class = "fb-tool-row" }, toolRow),
        h("div", "fb-list", { class = "fb-list" }, listRows),
    }

    local footNodes: { dom.VNode } = {
        h("div", "fb-flw", { class = "min-w-0 fb-foot-left" }, { footLeft }),
        h("div", "fb-frw", { class = "row-inline" }, footRight),
    }

    return U.modalEl("da-fb-modal", title, sub, bodyNodes, footNodes, function(u) actions.closeModal(u) end, st.closingModal, "is-wide")
end

function M.render(st: any, snap: any, model: any, actions: any): { dom.VNode }
    local d = snap and snap.disassembler or {}
    local td = if type(model and model.ternDisasm) == "table" then model.ternDisasm else {}
    local backends = if type(d.backends) == "table" then d.backends else {}
    local openUnits = if type(d.openUnits) == "table" then d.openUnits else {}
    local customDir = tostring(model and model.disasmScanDir or "")
    local bins = if customDir ~= "" and type(model and model.disasmScanBins) == "table" then model.disasmScanBins
        elseif type(d.workspaceBinaries) == "table" then d.workspaceBinaries
        else {}
    local recent = if type(model and model.recentDisasm) == "table" then model.recentDisasm else {}

    local activeBe = tostring(d.backend or td.backend or "auto")
    local resolvedBe = tostring(d.resolvedBackend or activeBe)
    local maxOpen = tonumber(d.maxOpen) or 4
    local idleSec = if d.idleCloseSec ~= nil then (tonumber(d.idleCloseSec) or 900) else 900
    local openExec = st.getOpt("da:open_executables", td.open_executables ~= false)
    local shareStore = st.getOpt("da:share_agent_store", td.share_agent_store ~= false)
    local splitPseudo = st.getOpt("da:split_pseudocode", td.split_pseudocode ~= false)
    local showBytes = st.getOpt("da:show_bytes", td.show_bytes == true)
    local demangle = st.getOpt("da:demangle_names", td.demangle_names ~= false)

    local revCat = snap and snap.categories and snap.categories.reversing or nil
    local revRes = revCat and revCat.resolved or {}
    local revModel = tostring(revRes.model or (revCat and revCat.primary and revCat.primary.model) or "No model chosen")
    local revProv = tostring(revRes.provider or (revCat and revCat.primary and revCat.primary.provider) or "set in Routing")

    local resolvedLabel = resolvedBe
    for _, b in backends do
        if tostring(b.id) == resolvedBe then
            resolvedLabel = tostring(b.name) .. (if b.version and b.version ~= "" then (" " .. tostring(b.version)) else "")
            break
        end
    end

    local curPath = U.trim(st.draft("da:path", ""))
    local out: { dom.VNode } = {}

    local launcherKids: { dom.VNode } = {
        h("div", "da-lh", { class = "da-launch-head" }, {
            h("div", "da-lht", { class = "min-w-0" }, {
                h("div", "da-lhl", { class = "sec-label", text = "Open or analyze a binary" }),
                h("div", "da-lhs", { class = "cell-sub", text = "Pick an executable or disassembler database (.exe, .dll, .i64, .idb, .bndb, .so, .elf, .wasm)" }),
            }),
            h("button", "da-lh-rt", {
                class = "btn btn-ghost btn-sm",
                text = resolvedLabel .. " · " .. revModel,
                on = { click = function(u) actions.setTab(u, "routing") end },
            }),
        }),
        h("div", "da-pick-row", { class = "da-pick-row" }, {
            h("button", "da-browse", {
                class = "btn btn-sm da-browse-btn",
                on = {
                    click = function(u)
                        openBrowserModal(st, actions, u, "fill", curPath)
                    end,
                },
            }, {
                h("span", "da-bico", { class = "btn-ico", svg = FOLDER_SVG }),
                h("span", "da-btxt", { text = "Browse…" }),
            }),
            h("div", "da-in-wrap", { class = "da-input-wrap" }, {
                h("input", "da-open-in", {
                    class = "input mono da-path-in",
                    field = st.draft("da:path", ""),
                    fieldStamp = st.daPathStamp,
                    attrs = { placeholder = "Click Browse… or paste a path to .exe / .dll / .i64 / .idb / .bndb" },
                    debounce = 60,
                    on = {
                        input = function(u, ev)
                            st.setDraft("da:path", ev.value or "")
                            actions.redraw(u)
                        end,
                        submit = function(u)
                            local p = U.trim(st.draft("da:path", ""))
                            if p ~= "" then
                                u.send("open_disasm_file", "click", p)
                            else
                                openBrowserModal(st, actions, u, "open", "")
                            end
                        end,
                    },
                }),
                if curPath ~= ""
                    then h("button", "da-clr", {
                        class = "da-clear-btn",
                        text = "×",
                        on = {
                            click = function(u)
                                st.setDraft("da:path", "")
                                st.daPathStamp += 1
                                actions.redraw(u)
                            end,
                        },
                    })
                    else h("span", "da-clr0", { class = "hidden" }),
            }),
            h("button", "da-open-go", {
                class = "btn btn-primary btn-sm",
                text = "Open in Tern",
                on = {
                    click = function(u)
                        local p = U.trim(st.draft("da:path", ""))
                        if p ~= "" then
                            u.send("open_disasm_file", "click", p)
                        else
                            openBrowserModal(st, actions, u, "open", "")
                        end
                    end,
                },
            }),
        }),
    }

    if curPath ~= "" then
        local fName, fExt, fDir = splitPath(curPath)
        table.insert(launcherKids, h("div", "da-sel", { class = "da-selected" }, {
            h("span", "da-sel-tag", { class = "tag", text = if fExt ~= "" then fExt else "FILE" }),
            h("span", "da-sel-nm", { class = "cell-main truncate", text = fName }),
            h("span", "da-sel-dr", { class = "cell-sub mono truncate", text = fDir }),
        }))
    end

    if #recent > 0 then
        local chips: { dom.VNode } = {
            h("span", "da-rec-l", { class = "da-rec-lbl", text = "Recent" }),
        }
        for i, item in recent do
            local rPath = tostring(item.path or "")
            local rName = tostring(item.name or rPath)
            local rExt = string.upper(tostring(item.ext or ""))
            local isSel = string.lower(curPath) == string.lower(rPath)
            table.insert(chips, h("div", "da-rc-" .. tostring(i), { class = if isSel then "da-recent-chip is-active" else "da-recent-chip" }, {
                h("button", "da-rcb-" .. tostring(i), {
                    class = "da-recent-pick",
                    on = {
                        click = function(u)
                            st.setDraft("da:path", rPath)
                            st.daPathStamp += 1
                            actions.redraw(u)
                        end,
                    },
                }, {
                    h("span", "da-rcn-" .. tostring(i), { class = "truncate", text = rName }),
                    if rExt ~= "" then h("span", "da-rce-" .. tostring(i), { class = "da-recent-ext", text = rExt }) else h("span", "da-rce0-" .. tostring(i), { class = "hidden" }),
                }),
                h("button", "da-rcx-" .. tostring(i), {
                    class = "da-recent-rm",
                    text = "×",
                    on = { click = function(u) u.send("remove_recent_disasm", "click", rPath) end },
                }),
            }))
        end

        table.insert(launcherKids, h("div", "da-rec", { class = "da-recent" }, chips))
    end

    table.insert(out, h("div", "da-open-bar", { class = "da-launcher mb-14" }, launcherKids))

    if #openUnits > 0 then
        table.insert(out, h("div", "da-u-hd", { class = "sec-head" }, {
            h("span", "da-u-l", { class = "sec-label", text = "Running Disassembler Units (" .. tostring(#openUnits) .. ")" }),
        }))
        local uRows: { dom.VNode } = {
            h("div", "da-u-th", { class = "tbl-head g-disasm-unit" }, {
                h("span", "da-uh1", { text = "Unit" }),
                h("span", "da-uh2", { text = "Status" }),
                h("span", "da-uh3", { text = "PID" }),
                h("span", "da-uh4", { class = "t-right", text = "Action" }),
            }),
        }
        for i, unit in openUnits do
            local uid = tostring(unit.id or i)
            table.insert(uRows, h("div", "da-ur-" .. tostring(i), { class = "tbl-row g-disasm-unit" }, {
                h("div", "da-un-" .. tostring(i), { class = "min-w-0" }, {
                    h("div", "da-ut-" .. tostring(i), { class = "cell-main truncate", text = tostring(unit.label or uid) }),
                    h("div", "da-us-" .. tostring(i), { class = "cell-sub mono truncate", text = tostring(unit.scope or "") }),
                }),
                h("div", "da-ust-" .. tostring(i), { class = "mono t-live", text = tostring(unit.status or "running") }),
                h("div", "da-up-" .. tostring(i), { class = "mono cell-sub", text = if (tonumber(unit.pid) or 0) > 0 then tostring(unit.pid) else "—" }),
                h("div", "da-ua-" .. tostring(i), { class = "cell-acts" }, {
                    h("button", "da-ustop-" .. tostring(i), {
                        class = "btn btn-danger btn-sm",
                        text = "Stop",
                        on = { click = function(u) actions.callTool(u, "ai_hub_stop_disasm_unit", { id = uid }) end },
                    }),
                }),
            }))
        end

        table.insert(out, h("div", "da-u-tbl", { class = "tbl mb-14" }, uRows))
    end

    local folderLabel = if customDir ~= "" then customDir else tostring(snap and snap.vault and snap.vault.project and snap.vault.project.name or "Active project")
    local binHeadActs: { dom.VNode } = {
        h("span", "da-bin-m", { class = "sec-meta truncate", text = folderLabel }),
    }
    if #bins > 0 or customDir ~= "" then
        table.insert(binHeadActs, h("button", "da-scan-dir", {
            class = "btn btn-ghost btn-sm",
            on = { click = function(u) openBrowserModal(st, actions, u, "folder", customDir) end },
        }, {
            h("span", "da-sd-ico", { class = "btn-ico", svg = FOLDER_SVG }),
            h("span", "da-sd-txt", { text = "Browse Folder…" }),
        }))
    end

    if customDir ~= "" then
        table.insert(binHeadActs, h("button", "da-scan-rst", {
            class = "btn btn-ghost btn-sm",
            text = "Project folder",
            on = { click = function(u) u.send("reset_disasm_folder", "click", "") end },
        }))
    end

    table.insert(out, h("div", "da-bin-hd", { class = "sec-head" }, {
        h("span", "da-bin-l", { class = "sec-label", text = "Binaries & Databases (" .. tostring(#bins) .. ")" }),
        h("div", "da-bin-hr", { class = "row-inline" }, binHeadActs),
    }))

    if #bins > 0 then
        local binRows: { dom.VNode } = {
            h("div", "da-bin-th", { class = "tbl-head g-disasm-bin" }, {
                h("span", "da-bnh1", { text = "File" }),
                h("span", "da-bnh2", { text = "Type" }),
                h("span", "da-bnh3", { class = "t-right", text = "Size" }),
                h("span", "da-bnh4", { class = "t-right", text = "Actions" }),
            }),
        }
        for i, b in bins do
            local fp = tostring(b.fullPath or "")
            local rp = tostring(b.relPath or b.name or fp)
            table.insert(binRows, h("div", "da-br-" .. tostring(i), { class = "tbl-row g-disasm-bin" }, {
                h("button", "da-bc1-" .. tostring(i), {
                    class = "da-bin-pick min-w-0",
                    on = {
                        click = function(u)
                            st.setDraft("da:path", fp)
                            st.daPathStamp += 1
                            actions.redraw(u)
                        end,
                    },
                }, {
                    h("div", "da-bnm-" .. tostring(i), { class = "cell-main truncate", text = tostring(b.name or rp) }),
                    h("div", "da-brp-" .. tostring(i), { class = "cell-sub mono truncate", text = rp }),
                }),
                h("span", "da-bc2-" .. tostring(i), { class = "tag", text = string.upper(tostring(b.ext or "bin")) }),
                h("div", "da-bc3-" .. tostring(i), { class = "mono cell-sub t-right", text = U.fmtBytes(b.sizeBytes) }),
                h("div", "da-bc4-" .. tostring(i), { class = "cell-acts" }, {
                    h("button", "da-bo-" .. tostring(i), {
                        class = "btn btn-sm",
                        text = "Open",
                        on = { click = function(u) u.send("open_disasm_file", "click", fp) end },
                    }),
                    h("button", "da-ban-" .. tostring(i), {
                        class = "btn btn-ghost btn-sm",
                        text = "Analyze",
                        on = { click = function(u) launchAnalyzeModal(st, actions, u, fp) end },
                    }),
                }),
            }))
        end

        table.insert(out, h("div", "da-bin-tbl", { class = "tbl mb-14" }, binRows))
    else
        table.insert(out, h("div", "da-bin-0", { class = "da-empty-bar mb-14" }, {
            h("span", "da-bin-0t", { class = "cell-sub", text = "No executables or databases in " .. folderLabel .. ". Click Browse… above or scan another folder." }),
            h("button", "da-bin-0b", {
                class = "btn btn-sm",
                on = { click = function(u) openBrowserModal(st, actions, u, "folder", customDir) end },
            }, {
                h("span", "da-b0-ico", { class = "btn-ico", svg = FOLDER_SVG }),
                h("span", "da-b0-txt", { text = "Scan Folder…" }),
            }),
        }))
    end

    table.insert(out, h("div", "da-stats", { class = "stat-strip mb-14" }, {
        h("div", "da-s1", { class = "stat-card" }, {
            h("div", "da-v1", { class = "stat-val is-ok is-compact truncate", text = resolvedLabel }),
            h("div", "da-l1", { class = "stat-lbl", text = "Active engine (" .. activeBe .. ")" }),
        }),
        h("div", "da-s2", { class = "stat-card" }, {
            h("div", "da-v2", { class = "stat-val is-compact", text = if shareStore then "Shared" else "Tern only" }),
            h("div", "da-l2", { class = "stat-lbl", text = "OMP DB store (~/.omp/agent)" }),
        }),
        h("div", "da-s3", { class = "stat-card" }, {
            h("div", "da-v3", { class = if #openUnits > 0 then "stat-val is-live is-compact" else "stat-val is-compact", text = tostring(#openUnits) }),
            h("div", "da-l3", { class = "stat-lbl", text = "Open DB units" }),
        }),
        h("div", "da-s5", { class = "stat-card" }, {
            h("div", "da-v5", { class = "stat-val mono is-compact truncate", text = revModel }),
            h("div", "da-l5", { class = "stat-lbl", text = "Reversing model (" .. revProv .. ")" }),
        }),
    }))

    table.insert(out, h("div", "da-be-hd", { class = "sec-head" }, {
        h("span", "da-be-l", { class = "sec-label", text = "Disassembler Engine (Tern + OMP)" }),
        h("div", "da-be-hr", { class = "row-inline" }, {
            h("button", "da-be-auto", {
                class = if activeBe == "auto" then "btn btn-sm is-active" else "btn btn-ghost btn-sm",
                text = if activeBe == "auto" then "Auto (active)" else "Use Auto",
                on = {
                    click = function(u)
                        u.send("set_tern_disasm", "backend", "auto")
                        actions.callTool(u, "ai_hub_set_disasm_config", { key = "disassembler.backend", value = "auto" })
                    end,
                },
            }),
            h("button", "da-tern-pref", {
                class = "btn btn-ghost btn-sm",
                text = "Tern Settings",
                on = { click = function(u) u.send("open_tern_settings", "click", "") end },
            }),
        }),
    }))

    local beRows: { dom.VNode } = {
        h("div", "da-be-th", { class = "tbl-head g-disasm-be" }, {
            h("span", "da-bh1", { text = "Backend" }),
            h("span", "da-bh2", { text = "Status" }),
            h("span", "da-bh3", { text = "Details" }),
            h("span", "da-bh4", { class = "t-right", text = "Select" }),
        }),
    }
    for _, b in backends do
        local bid = tostring(b.id)
        local stStr = tostring(b.status or "not_found")
        local stCls = if stStr == "ready" then "t-ok" elseif stStr == "auto-provision" then "t-warn" else "t-dim"
        local stTxt = if stStr == "ready" then ("Ready" .. (if b.version and b.version ~= "" then (" · " .. tostring(b.version)) else ""))
            elseif stStr == "auto-provision" then "Auto-provision"
            else "Not found"
        local isSel = activeBe == bid or (activeBe == "auto" and resolvedBe == bid)
        table.insert(beRows, h("div", "da-be-r-" .. bid, { class = "tbl-row g-disasm-be" }, {
            h("div", "da-bn-" .. bid, { class = "cell-main truncate", text = tostring(b.name or bid) }),
            h("div", "da-bs-" .. bid, { class = "mono " .. stCls, text = stTxt }),
            h("div", "da-bd-" .. bid, { class = "cell-sub mono truncate", text = tostring(b.detail or "") }),
            h("div", "da-ba-" .. bid, { class = "cell-acts" }, {
                if isSel and activeBe == bid
                    then h("span", "da-bcur-" .. bid, { class = "tag", text = "Pinned" })
                    elseif isSel and activeBe == "auto"
                        then h("span", "da-bauto-" .. bid, { class = "tag", text = "Auto active" })
                    else h("button", "da-buse-" .. bid, {
                        class = "btn btn-ghost btn-sm",
                        text = "Pin",
                        on = {
                            click = function(u)
                                u.send("set_tern_disasm", "backend", bid)
                                actions.callTool(u, "ai_hub_set_disasm_config", { key = "disassembler.backend", value = bid })
                            end,
                        },
                    }),
            }),
        }))
    end

    table.insert(out, h("div", "da-be-tbl", { class = "tbl" }, beRows))

    table.insert(out, h("div", "da-cfg-hd", { class = "sec-head" }, {
        h("span", "da-cfg-l", { class = "sec-label", text = "Workspace & View Settings" }),
        h("span", "da-cfg-m", { class = "sec-meta", text = "Synced to Tern + OMP" }),
    }))

    table.insert(out, h("div", "da-r-oe", { class = "kv-row" }, {
        h("div", "da-ri-oe", { class = "kv-info" }, {
            h("div", "da-rt-oe", { class = "kv-title", text = "Open executables in Disassembler workspace" }),
            h("div", "da-rd-oe", { class = "kv-desc", text = "Open ELF, Mach-O, PE, WebAssembly binaries and .i64/.idb/.bndb databases natively in Tern." }),
        }),
        U.switchEl("da-sw-oe", openExec, function(u)
            local nextOn = not openExec
            actions.setOpt(u, "da:open_executables", nextOn)
            u.send("set_tern_disasm", "open_executables", if nextOn then "true" else "false")
        end),
    }))

    table.insert(out, h("div", "da-r-sh", { class = "kv-row" }, {
        h("div", "da-ri-sh", { class = "kv-info" }, {
            h("div", "da-rt-sh", { class = "kv-title", text = "Share database store with OMP (~/.omp/agent)" }),
            h("div", "da-rd-sh", { class = "kv-desc", text = "Reuse .i64, Ghidra projects, and .bndb databases alongside OMP reversing agents." }),
        }),
        U.switchEl("da-sw-sh", shareStore, function(u)
            local nextOn = not shareStore
            actions.setOpt(u, "da:share_agent_store", nextOn)
            u.send("set_tern_disasm", "share_agent_store", if nextOn then "true" else "false")
        end),
    }))

    table.insert(out, h("div", "da-r-sp", { class = "kv-row" }, {
        h("div", "da-ri-sp", { class = "kv-info" }, {
            h("div", "da-rt-sp", { class = "kv-title", text = "Split pseudocode view" }),
            h("div", "da-rd-sp", { class = "kv-desc", text = "Show decompiled pseudocode beside disassembly in Tern Disassembler." }),
        }),
        U.switchEl("da-sw-sp", splitPseudo, function(u)
            local nextOn = not splitPseudo
            actions.setOpt(u, "da:split_pseudocode", nextOn)
            u.send("set_tern_disasm", "split_pseudocode", if nextOn then "true" else "false")
        end),
    }))

    table.insert(out, h("div", "da-r-dm", { class = "kv-row" }, {
        h("div", "da-ri-dm", { class = "kv-info" }, {
            h("div", "da-rt-dm", { class = "kv-title", text = "Demangle C++ / Rust symbols" }),
            h("div", "da-rd-dm", { class = "kv-desc", text = "Display demangled symbol names in disassembly and xrefs." }),
        }),
        U.switchEl("da-sw-dm", demangle, function(u)
            local nextOn = not demangle
            actions.setOpt(u, "da:demangle_names", nextOn)
            u.send("set_tern_disasm", "demangle_names", if nextOn then "true" else "false")
        end),
    }))

    table.insert(out, h("div", "da-r-sb", { class = "kv-row" }, {
        h("div", "da-ri-sb", { class = "kv-info" }, {
            h("div", "da-rt-sb", { class = "kv-title", text = "Show instruction bytes" }),
            h("div", "da-rd-sb", { class = "kv-desc", text = "Display raw opcode hex bytes beside each instruction." }),
        }),
        U.switchEl("da-sw-sb", showBytes, function(u)
            local nextOn = not showBytes
            actions.setOpt(u, "da:show_bytes", nextOn)
            u.send("set_tern_disasm", "show_bytes", if nextOn then "true" else "false")
        end),
    }))

    table.insert(out, h("div", "da-r-mo", { class = "kv-row" }, {
        h("div", "da-ri-mo", { class = "kv-info" }, {
            h("div", "da-rt-mo", { class = "kv-title", text = "Max open OMP databases per project" }),
            h("div", "da-rd-mo", { class = "kv-desc", text = "Concurrent live databases kept warm in the OMP daemon." }),
        }),
        h("div", "da-rc-mo", { class = "seg-group" }, {
            h("button", "da-mo-2", { class = if maxOpen == 2 then "seg-btn is-active" else "seg-btn", text = "2", on = { click = function(u) actions.callTool(u, "ai_hub_set_disasm_config", { key = "disassembler.maxOpen", value = 2 }) end } }),
            h("button", "da-mo-4", { class = if maxOpen == 4 then "seg-btn is-active" else "seg-btn", text = "4", on = { click = function(u) actions.callTool(u, "ai_hub_set_disasm_config", { key = "disassembler.maxOpen", value = 4 }) end } }),
            h("button", "da-mo-6", { class = if maxOpen == 6 then "seg-btn is-active" else "seg-btn", text = "6", on = { click = function(u) actions.callTool(u, "ai_hub_set_disasm_config", { key = "disassembler.maxOpen", value = 6 }) end } }),
            h("button", "da-mo-8", { class = if maxOpen == 8 then "seg-btn is-active" else "seg-btn", text = "8", on = { click = function(u) actions.callTool(u, "ai_hub_set_disasm_config", { key = "disassembler.maxOpen", value = 8 }) end } }),
        }),
    }))

    local idleSegs: { dom.VNode } = {}
    for _, io in IDLE_OPTS do
        table.insert(idleSegs, h("button", "da-id-" .. tostring(io.sec), {
            class = if idleSec == io.sec then "seg-btn is-active" else "seg-btn",
            text = io.label,
            on = { click = function(u) actions.callTool(u, "ai_hub_set_disasm_config", { key = "disassembler.idleCloseSec", value = io.sec }) end },
        }))
    end

    table.insert(out, h("div", "da-r-id", { class = "kv-row" }, {
        h("div", "da-ri-id", { class = "kv-info" }, {
            h("div", "da-rt-id", { class = "kv-title", text = "Save & close idle databases after" }),
            h("div", "da-rd-id", { class = "kv-desc", text = "Persists .i64 / Ghidra DB before releasing memory." }),
        }),
        h("div", "da-rc-id", { class = "seg-group" }, idleSegs),
    }))

    if st.modal == "disasm-browse" then
        table.insert(out, renderBrowseModal(st, model, actions))
    end

    return out
end

return M
