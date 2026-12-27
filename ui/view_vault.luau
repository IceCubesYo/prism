local dom = require("dom")
local U = require("util")
local h = dom.h
local vgraph: any = nil

local M = {}

type Draft = { text: string, baseVersion: string, saved: string, problem: string? }
type Editor = {
    project: string,
    path: string,
    stamp: number,
    loading: boolean,
    staleVersion: string?,
    saved: string,
    baseVersion: string,
    windowsBreaks: boolean,
    state: ("saved" | "failed" | "conflict")?,
    message: string?,
    diskVersion: string,
}

local FOLDER_LABELS: { [string]: string } = {
    [""] = "Root",
    ["01-Active-Context"] = "Active context",
}

local NOTE_FOLDERS = { "", "02-Notes", "03-Sessions", "04-Decisions", "05-Contacts" }

local TEMPLATES: { { id: string, label: string } } = {
    { id = "blank", label = "Blank" },
    { id = "note", label = "Note" },
    { id = "session", label = "Session log" },
    { id = "decision", label = "Decision" },
    { id = "contact", label = "Contact" },
    { id = "worker-report", label = "Agent report" },
    { id = "overview", label = "Overview" },
    { id = "active", label = "Active context" },
}

local function folderLabel(folder: string): string
    if FOLDER_LABELS[folder] then
        return FOLDER_LABELS[folder]
    end

    local words = string.gsub(string.gsub(folder, "^%d+%-", ""), "[-_]+", " ")
    return if words ~= "" then words else folder
end

local function topOf(path: string): string
    local slash = string.find(path, "/", 1, true)
    return if slash then string.sub(path, 1, slash - 1) else ""
end

local function plural(count: number, word: string): string
    return tostring(count) .. " " .. word .. (if count == 1 then "" else "s")
end

local function draftKey(project: string, path: string): string
    return project .. "\n" .. path
end

local function activeProject(snap: any): string
    return tostring(snap and snap.vault and snap.vault.activeProject or "")
end

local function noteAt(snap: any, path: string): any
    local wanted = string.lower(path)
    for _, note in snap.vault.notes do
        if string.lower(note.path) == wanted then
            return note
        end
    end

    return nil
end

local function isShortened(snap: any): boolean
    return #snap.vault.notes < snap.vault.noteCount
end

local function editorText(st: any, editor: Editor): string
    local draft: Draft? = st.vaultDrafts[draftKey(editor.project, editor.path)]
    return if draft then draft.text else editor.saved
end

local function sentSave(st: any, editor: Editor): string?
    return st.vaultSaves[draftKey(editor.project, editor.path)]
end

local function requestNote(ui: PaneUI, st: any, project: string, path: string, staleVersion: string?)
    st.vaultEditor = {
        project = project,
        path = path,
        stamp = 0,
        loading = true,
        staleVersion = staleVersion,
        saved = "",
        baseVersion = "",
        windowsBreaks = false,
        state = nil,
        message = nil,
        diskVersion = "",
    }
    ui.send("edit_note", project, path)
end

function M.openEditor(ui: PaneUI, st: any, snap: any, path: string)
    local editor: Editor? = st.vaultEditor
    local project = activeProject(snap)
    if editor and editor.path == path and editor.project == project then
        return
    end

    requestNote(ui, st, project, path)
end

function M.leaveEditor(ui: PaneUI, st: any, nextPath: string?)
    local editor: Editor? = st.vaultEditor
    if not editor or editor.path == nextPath then
        return
    end

    st.vaultEditor = nil
    ui.send("edit_note_close", "click", "")
end

local function editorAt(st: any, key: string): Editor?
    local editor: Editor? = st.vaultEditor
    return if editor and draftKey(editor.project, editor.path) == key then editor else nil
end

local function settleSave(st: any, key: string, text: string, isCopy: boolean, answer: U.Answer)
    st.vaultSaves[key] = nil
    local draft: Draft? = st.vaultDrafts[key]
    local editor = editorAt(st, key)
    if not answer.ok then
        if draft then
            draft.problem = answer.message
        end

        if editor then
            editor.state = if answer.details.conflict then "conflict" else "failed"
            editor.message = answer.message
            editor.diskVersion = answer.details.version or ""
        end

        return
    end

    if draft and draft.text == text then
        st.vaultDrafts[key] = nil
    elseif draft and not isCopy then
        draft.baseVersion = answer.details.version :: string
        draft.saved = text
        draft.problem = nil
    end

    if editor and isCopy then
        st.vaultEditor = nil
    elseif editor then
        editor.saved = text
        editor.baseVersion = answer.details.version :: string
        editor.state = "saved"
    end
end

local function sendSave(ui: PaneUI, st: any, actions: any, editor: Editor, target: { [string]: any })
    local key = draftKey(editor.project, editor.path)
    local text = editorText(st, editor)
    st.vaultSaves[key] = text
    target.project = editor.project
    target.path = editor.path
    actions.sendText(ui, target, if editor.windowsBreaks then string.gsub(text, "\n", "\r\n") else text, function(_u: PaneUI, answer: U.Answer)
        settleSave(st, key, text, target.kind == "vault_note_copy", answer)
    end)
    actions.redraw(ui)
end

local function saveEditor(ui: PaneUI, st: any, actions: any, baseVersion: string?)
    local editor: Editor? = st.vaultEditor
    if not editor or editor.loading or sentSave(st, editor) then
        return
    end

    local draft: Draft? = st.vaultDrafts[draftKey(editor.project, editor.path)]
    local base = baseVersion or (if draft and editor.state ~= "conflict" then draft.baseVersion else nil)
    if base then
        sendSave(ui, st, actions, editor, { kind = "vault_note", baseVersion = base })
    end
end

local function typed(ui: PaneUI, st: any, actions: any, editor: Editor, text: string)
    local key = draftKey(editor.project, editor.path)
    local draft: Draft? = st.vaultDrafts[key]
    local hadDraft = draft ~= nil
    if text == editor.saved then
        st.vaultDrafts[key] = nil
    elseif draft then
        draft.text = text
        draft.problem = nil
    else
        st.vaultDrafts[key] = { text = text, baseVersion = editor.baseVersion, saved = editor.saved, problem = nil }
    end

    if hadDraft ~= (text ~= editor.saved) or editor.state == "saved" or editor.state == "failed" then
        if editor.state ~= "conflict" then
            editor.state = nil
        end

        actions.redraw(ui)
    end
end

local function fillEditor(st: any, editor: Editor, doc: any)
    local content = tostring(doc.content or "")
    local key = draftKey(editor.project, editor.path)
    local draft: Draft? = st.vaultDrafts[key]
    st.vaultEditStamp += 1
    editor.loading = false
    editor.state = nil
    editor.stamp = st.vaultEditStamp
    editor.windowsBreaks = string.find(content, "\r\n", 1, true) ~= nil
    editor.saved = string.gsub(content, "\r\n", "\n")
    editor.baseVersion = tostring(doc.version or "")
    if not draft then
        return
    elseif draft.text == editor.saved then
        st.vaultDrafts[key] = nil
    elseif draft.baseVersion ~= editor.baseVersion then
        editor.state = "conflict"
        editor.diskVersion = editor.baseVersion
    end
end

local function openForGood(st: any, editor: Editor, message: string)
    local draft: Draft? = st.vaultDrafts[draftKey(editor.project, editor.path)]
    editor.loading = false
    editor.message = message
    if draft then
        st.vaultEditStamp += 1
        editor.stamp = st.vaultEditStamp
        editor.saved = draft.saved
        editor.baseVersion = draft.baseVersion
        editor.state = "conflict"
        editor.diskVersion = ""
    else
        editor.state = "failed"
        editor.stamp = 0
    end
end

function M.settle(_ui: PaneUI, st: any, model: any, _actions: any)
    local snap = model.snapshot
    if not snap then
        return
    end

    local editor: Editor? = st.vaultEditor
    if editor and editor.project ~= activeProject(snap) then
        st.vaultEditor = nil
        editor = nil
    end

    if editor and editor.loading then
        local doc = model.editDoc
        if doc == nil then
            editor.staleVersion = nil
        end

        if doc and doc.path == editor.path and doc.version ~= editor.staleVersion then
            fillEditor(st, editor, doc)
        elseif model.editError and model.editError.path == editor.path then
            openForGood(st, editor, model.editError.message)
        end
    end

    local search = model.vaultSearch
    if search and search.query == U.trim(st.vaultSearch) then
        st.vaultSearchSeen = true
    elseif not search and st.vaultSearchSeen then
        st.vaultSearchSeen = false
        st.vaultFullTextActive = false
    end
end

local function closesEditor(st: any, project: string, path: string): boolean
    local editor: Editor? = st.vaultEditor
    if not editor or editor.project ~= project then
        return false
    end

    return editor.path == path or (editor.stamp == 0 and not editor.loading)
end

local function settleDialog(ui: PaneUI, st: any, actions: any, dialog: number, path: string, answer: U.Answer)
    if st.vaultTask == dialog then
        st.vaultTask = nil
    end

    if st.modalStamp ~= dialog or not st.modal or st.closingModal then
        return
    elseif answer.ok then
        st.vaultMode = "explorer"
        actions.closeModal(ui)
    elseif string.find(answer.message, "already exists", 1, true) then
        st.vaultTaskError = "A document already exists at " .. path .. ". Pick another name."
    else
        st.vaultTaskError = answer.message
    end
end

local function sendDelete(ui: PaneUI, st: any, actions: any, project: string, path: string)
    actions.callTool(ui, "vault_delete", { project = project, path = path }, function(_u: PaneUI, answer: U.Answer)
        if not answer.ok then
            return
        end

        st.vaultDrafts[draftKey(project, path)] = nil
        if closesEditor(st, project, path) then
            st.vaultEditor = nil
        end
    end)
end

function M.startNewNote(st: any, title: string)
    st.vaultTaskError = ""
    st.setDraft("vn:title", title)
    st.setDraft("vn:folder", "02-Notes")
    st.setDraft("vn:tpl", "note")
end

function M.askDelete(ui: PaneUI, st: any, path: string)
    st.vaultQuestion = { project = st.vaultProject, kind = "delete", path = path }
    ui.confirm("vt-confirm", {
        title = "Delete " .. path .. "?",
        message = "The document is removed from this project's Vault, together with any unsaved changes. This cannot be undone.",
        confirm = "Delete",
        cancel = "Cancel",
        destructive = true,
    })
end

local function askDiscard(ui: PaneUI, st: any, path: string)
    st.vaultQuestion = { project = st.vaultProject, kind = "discard", path = path }
    ui.confirm("vt-confirm", {
        title = "Discard your changes?",
        message = "Your unsaved changes to " .. path .. " will be lost.",
        confirm = "Discard changes",
        cancel = "Keep editing",
        destructive = true,
    })
end

local function askReload(ui: PaneUI, st: any, path: string)
    st.vaultQuestion = { project = st.vaultProject, kind = "reload", path = path }
    ui.confirm("vt-confirm", {
        title = "Load the new version?",
        message = "Your unsaved changes to " .. path .. " will be replaced by the version on disk.",
        confirm = "Load new version",
        cancel = "Keep editing",
        destructive = true,
    })
end

local function closeEditor(ui: PaneUI, st: any, actions: any)
    local editor: Editor = st.vaultEditor
    local draft: Draft? = st.vaultDrafts[draftKey(editor.project, editor.path)]
    local save = sentSave(st, editor)
    if draft and not (save == draft.text) then
        askDiscard(ui, st, editor.path)
        return
    end

    M.leaveEditor(ui, st)
    actions.redraw(ui)
end

local function answerQuestion(ui: PaneUI, st: any, actions: any)
    local question = st.vaultQuestion
    local project = question.project
    if question.kind == "delete" then
        sendDelete(ui, st, actions, project, question.path)
        return
    end

    local editor: Editor? = st.vaultEditor
    st.vaultDrafts[draftKey(project, question.path)] = nil
    if question.kind == "reload" and editor then
        requestNote(ui, st, project, question.path, editor.baseVersion)
    else
        M.leaveEditor(ui, st)
    end

    actions.redraw(ui)
end

local function renderToolbar(st: any, vault: any, actions: any): dom.VNode
    local isGraph = st.vaultMode == "graph"
    local left: { dom.VNode } = {
        h("div", "vt-modes", { class = "seg-group" }, {
            h("button", "vt-m-exp", {
                class = if isGraph then "seg-btn" else "seg-btn is-active",
                text = "Documents",
                on = {
                    click = function(u)
                        st.vaultMode = "explorer"
                        actions.redraw(u)
                    end,
                },
            }),
            h("button", "vt-m-gr", {
                class = if isGraph then "seg-btn is-active" else "seg-btn",
                text = "Link graph",
                on = {
                    click = function(u)
                        if not isGraph then
                            actions.toggleVaultMode(u)
                        end
                    end,
                },
            }),
        }),
    }
    local filters: { string } = {}
    if st.vaultFolder ~= "" then
        table.insert(filters, folderLabel(st.vaultFolder))
    end

    if st.vaultTag ~= "" then
        table.insert(filters, "#" .. st.vaultTag)
    end

    if #filters > 0 and not isGraph then
        table.insert(left, h("button", "vt-clr-flt", {
            class = "chip is-active",
            text = table.concat(filters, " · ") .. " ×",
            attrs = { title = "Clear the filter" },
            on = {
                click = function(u)
                    st.vaultFolder = ""
                    st.vaultTag = ""
                    actions.redraw(u)
                end,
            },
        }))
    end

    return h("div", "vt-tb", { class = "toolbar" }, {
        h("div", "vt-tbl", { class = "row-inline wrap" }, left),
        h("div", "vt-tbr", { class = "row-inline" }, {
            h("span", "vt-meta", { class = "sec-meta vault-meta", text = plural(vault.noteCount, "document") .. " · " .. plural(vault.linkCount, "link") .. " · " .. plural(vault.tagCount, "tag") }),
            U.buttonEl({ key = "vt-pman", label = "Vault settings", tone = "ghost", onClick = function(u) actions.openModal(u, "vault-manage") end }),
        }),
    })
end

local function graphSelection(st: any, graph: any, isPartial: boolean, actions: any): { dom.VNode }
    local node = graph.nodes[graph.byId[graph.selectedId] or 0]
    if not node then
        local scope = if isPartial then "These are the " .. tostring(#graph.nodes) .. " most linked documents. " else ""
        return { h("span", "vt-gs-hint", { class = "t-dim", text = scope .. "Click a document to select it, double-click to open it. Drag to move, scroll to zoom." }) }
    end

    local place = if node.exists then node.path else "no document yet"
    local info = node.title .. " · " .. place .. " · " .. plural(node.degree, "link")
    local open = if node.exists
        then U.buttonEl({ key = "vt-gs-open", label = "Open document", tone = "primary", onClick = function(u) actions.openNote(u, node.path) end })
        else U.buttonEl({ key = "vt-gs-mk", label = "Create document", tone = "primary", onClick = function(u) actions.newNote(u, node.title) end })
    return {
        h("span", "vt-gs-inf", { class = "cell-sub min-w-0 truncate", text = info, attrs = { title = info } }),
        h("div", "vt-gs-acts", { class = "row-inline" }, {
            open,
            U.buttonEl({
                key = "vt-gs-clr",
                label = "Deselect",
                tone = "ghost",
                onClick = function(u)
                    graph.selectedId = ""
                    actions.redraw(u)
                end,
            }),
        }),
    }
end

local function graphFolders(graph: any, rawGraph: any, actions: any): { dom.VNode }
    local function folderChip(key: string, label: string, folder: string): dom.VNode
        local isActive = graph.folderFilter == folder
        return h("button", key, {
            class = if isActive then "chip is-active" else "chip",
            text = label,
            on = {
                click = function(u)
                    graph.folderFilter = if isActive then "" else folder
                    graph.sig = ""
                    vgraph.sync(graph, rawGraph)
                    actions.redraw(u)
                end,
            },
        })
    end

    local chips: { dom.VNode } = { folderChip("vt-gl-all", "All folders", "") }
    for index, folder in graph.tops do
        table.insert(chips, folderChip("vt-gl-" .. tostring(index), folderLabel(folder), folder))
    end

    return chips
end

local function graphTools(st: any, graph: any, actions: any): { dom.VNode }
    local function toggle(key: string, label: string, isOn: boolean, title: string, onClick: (PaneUI) -> ()): dom.VNode
        return h("button", key, { class = if isOn then "btn btn-sm is-active" else "btn btn-ghost btn-sm", text = label, attrs = { title = title, ["aria-pressed"] = tostring(isOn) }, on = { click = onClick } })
    end

    local function zoom(factor: number): (PaneUI) -> ()
        return function(u: PaneUI)
            vgraph.zoomAt(graph, vgraph.CX, vgraph.CY, factor)
            actions.redrawCanvasOnly(u)
        end
    end

    return {
        h("input", "vt-gsearch", {
            class = "input input-gsearch",
            field = st.vaultSearch,
            fieldStamp = st.searchStamp,
            attrs = { placeholder = "Highlight a document", ["aria-label"] = "Highlight a document" },
            debounce = 70,
            on = {
                input = function(u, ev)
                    st.vaultSearch = ev.value or ""
                    st.vaultFullTextActive = false
                    actions.redrawCanvasOnly(u)
                end,
            },
        }),
        toggle("vt-g-ghost", "Missing", graph.showGhost, "Show links to documents that do not exist yet", actions.toggleVaultGhost),
        toggle("vt-g-drift", "Drift", graph.drift, "Let the graph move gently", actions.toggleVaultDrift),
        U.buttonEl({ key = "vt-g-fit", label = "Fit", tone = "ghost", title = "Fit the graph to the view", onClick = actions.fitVaultGraph }),
        U.buttonEl({ key = "vt-g-zi", label = "+", tone = "ghost", title = "Zoom in", onClick = zoom(1.28) }),
        U.buttonEl({ key = "vt-g-zo", label = "−", tone = "ghost", title = "Zoom out", onClick = zoom(0.78) }),
    }
end

local function graphCanvas(graph: any, st: any, actions: any): dom.VNode
    local canvasItems = vgraph.buildCanvas(graph, st.vaultSearch)
    return h("div", "vt-graph-wrap", { class = "canvas-wrap canvas-framed graph-wrap" }, {
            h("div", "vt-graph-canvas", {
                class = if graph.dragging then "canvas-stage graph-stage is-dragging" else "canvas-stage graph-stage",
                canvas = canvasItems,
                on = {
                    hover = function(u, ev)
                        if graph.dragging then return end
                        local hi = vgraph.parseHitNode(ev.value)
                        if graph.hoverIdx ~= hi then
                            graph.hoverIdx = hi
                            actions.redrawCanvasOnly(u)
                        end
                    end,
                    pointerdown = function(u, ev)
                        if ev.button == "secondary" then return end
                        local px, py = ev.x or 0, ev.y or 0
                        local hitIdx = vgraph.parseHitNode(ev.value)
                        if hitIdx == 0 then
                            hitIdx = vgraph.hitTest(graph, px, py)
                        end

                        graph.dragging = true
                        graph.dragNode = hitIdx
                        graph.dragMoved = false
                        graph.dragSX = px
                        graph.dragSY = py
                        graph.dragVX = graph.viewX
                        graph.dragVY = graph.viewY
                        if hitIdx > 0 and graph.nodes[hitIdx] then
                            local n = graph.nodes[hitIdx]
                            n.fixed = true
                            graph.hoverIdx = hitIdx
                            graph.dragGrabOX = n.sx - px
                            graph.dragGrabOY = n.sy - py
                            graph.alpha = math.max(graph.alpha, 0.25)
                            actions.redrawCanvasOnly(u)
                        else
                            graph.dragGrabOX = 0
                            graph.dragGrabOY = 0
                        end
                    end,
                    pointermove = function(u, ev)
                        local px, py = ev.x or 0, ev.y or 0
                        if graph.dragging then
                            local dx, dy = px - graph.dragSX, py - graph.dragSY
                            if not graph.dragMoved and math.sqrt(dx * dx + dy * dy) < 3 then
                                return
                            end

                            graph.dragMoved = true
                            if graph.dragNode > 0 then
                                local n = graph.nodes[graph.dragNode]
                                if n then
                                    local tx = px + graph.dragGrabOX
                                    local ty = py + graph.dragGrabOY
                                    n.x = (tx - graph.viewX - n.dx) / graph.viewK
                                    n.y = (ty - graph.viewY - n.dy) / graph.viewK
                                    n.ox, n.oy, n.vx, n.vy = n.x, n.y, 0, 0
                                    graph.alpha = math.max(graph.alpha, 0.48)
                                end
                            else
                                graph.userMovedCam = true
                                graph.viewX = graph.dragVX + dx
                                graph.viewY = graph.dragVY + dy
                                graph.targetX = graph.viewX
                                graph.targetY = graph.viewY
                            end

                            actions.redrawCanvasOnly(u)
                        else
                            local hi = vgraph.parseHitNode(ev.value)
                            if hi == 0 then
                                hi = vgraph.hitTest(graph, px, py)
                            end

                            if graph.hoverIdx ~= hi then
                                graph.hoverIdx = hi
                                actions.redrawCanvasOnly(u)
                            end
                        end
                    end,
                    pointerup = function(u, ev)
                        if not graph.dragging then return end
                        local dn = graph.dragNode
                        local moved = graph.dragMoved
                        graph.dragging = false
                        graph.dragNode = 0
                        if dn > 0 and graph.nodes[dn] then
                            graph.nodes[dn].fixed = false
                            if not moved then
                                vgraph.focusNode(graph, dn)
                                actions.redraw(u)
                            else
                                graph.alpha = math.max(graph.alpha, 0.76)
                                actions.redrawCanvasOnly(u)
                            end
                        elseif not moved and graph.selectedId ~= "" then
                            graph.selectedId = ""
                            actions.redraw(u)
                        end
                    end,
                    pointercancel = function(u)
                        if graph.dragging then
                            local dn = graph.dragNode
                            graph.dragging = false
                            graph.dragNode = 0
                            if dn > 0 and graph.nodes[dn] then
                                graph.nodes[dn].fixed = false
                            end

                            actions.redrawCanvasOnly(u)
                        end
                    end,
                    pointerleave = function(u)
                        if not graph.dragging and graph.hoverIdx ~= 0 then
                            graph.hoverIdx = 0
                            actions.redrawCanvasOnly(u)
                        end
                    end,
                    dblclick = function(u, ev)
                        local hi = vgraph.parseHitNode(ev.value)
                        if hi == 0 then
                            hi = vgraph.hitTest(graph, ev.x or 0, ev.y or 0)
                        end

                        if hi > 0 and graph.nodes[hi] then
                            local n = graph.nodes[hi]
                            if n.exists then
                                actions.openNote(u, n.path)
                            else
                                actions.newNote(u, n.title)
                            end
                        end
                    end,
                    wheel = function(u, ev)
                        local dy = ev.dy or 0
                        vgraph.zoomAt(graph, ev.x or vgraph.CX, ev.y or vgraph.CY, if dy > 0 then 0.86 else 1.16)
                        actions.redrawCanvasOnly(u)
                    end,
                },
            }),
        })
end

local function renderGraph(st: any, model: any, actions: any): dom.VNode
    vgraph = vgraph or require("vaultgraph")
    local graph = st.vgraph
    if not model.vaultGraph then
        return U.loadingEl("vt-graph-load", "Reading the links in this Vault")
    elseif #model.vaultGraph.nodes == 0 then
        return U.emptyEl("vt-graph-none", "No documents to connect yet", "Documents that link to each other with [[name]] show up here.", {
            { key = "vt-graph-new", label = "New document", tone = "primary", onClick = function(u) actions.newNote(u, "") end },
        })
    end

    vgraph.sync(graph, model.vaultGraph)
    graph.openPath = if model.noteDoc then model.noteDoc.path else ""
    if graph.needFit then
        vgraph.fitView(graph, true)
    end

    if graph.needBloom then
        vgraph.startBloom(graph)
    end

    return h("div", "vt-graph-shell", { class = "graph-shell" }, {
        h("div", "vt-gtop", { class = "graph-tools" }, {
            h("div", "vt-gleg", { class = "chip-row" }, graphFolders(graph, model.vaultGraph, actions)),
            h("div", "vt-gctrl", { class = "row-inline wrap" }, graphTools(st, graph, actions)),
        }),
        graphCanvas(graph, st, actions),
        h("div", "vt-gbar", { class = "graph-sel-bar" }, graphSelection(st, graph, model.vaultGraph.isPartial == true, actions)),
    })
end

local function documentRow(st: any, snap: any, key: string, path: string, title: string, sub: string, isOpen: boolean, actions: any): dom.VNode
    st.ctxTargets[key] = { kind = "vault-doc", path = path, title = title }
    local top: { dom.VNode } = { h("span", key .. "-t", { class = "cell-main truncate", text = title }) }
    if st.vaultDrafts[draftKey(activeProject(snap), path)] then
        table.insert(top, h("span", key .. "-u", { class = "vault-unsaved", text = "Unsaved" }))
    end

    return h("button", key, {
        class = if isOpen then "vault-item is-active" else "vault-item",
        attrs = { title = path },
        on = { click = function(u) actions.selectNote(u, path) end },
    }, {
        h("div", key .. "-h", { class = "vault-item-top" }, top),
        h("div", key .. "-p", { class = "cell-sub truncate", text = sub }),
    })
end

local function clearSearch(ui: PaneUI, st: any, actions: any)
    st.vaultSearch = ""
    st.vaultFullTextActive = false
    st.searchStamp += 1
    ui.send("vault_search", "click", "")
    actions.redraw(ui)
end

local function searchText(ui: PaneUI, st: any, actions: any)
    local query = U.trim(st.vaultSearch)
    if query ~= "" then
        st.vaultFullTextActive = true
        ui.send("vault_search", "click", query)
        actions.redraw(ui)
    end
end

local function searchRows(st: any, snap: any, model: any, openPath: string, actions: any): { dom.VNode }
    local query = U.trim(st.vaultSearch)
    local search = model.vaultSearch
    local back: U.ButtonSpec = { key = "vt-ft-x", label = "Show all", tone = "ghost", onClick = function(u) clearSearch(u, st, actions) end }
    if not search or search.query ~= query or search.loading then
        return { U.loadingEl("vt-ft-load", "Searching the text of all documents") }
    elseif search.error then
        return { U.emptyEl("vt-ft-err", "The search did not finish", search.error, { { key = "vt-ft-retry", label = "Retry", onClick = function(u) searchText(u, st, actions) end }, back }) }
    end

    local hits = model.vaultSearchHits
    if #hits == 0 then
        return { U.emptyEl("vt-ft-0", "Nothing found for “" .. query .. "”", "Every word must appear in the document.", { back }) }
    end

    local rows: { dom.VNode } = {
        h("div", "vt-ft-hd", { class = "vault-tree-hd" }, {
            h("span", "vt-ft-c", { class = "t-dim", text = (if #hits == 30 then "First 30 matches" else if #hits == 1 then "1 match" else tostring(#hits) .. " matches") }),
            U.buttonEl(back),
        }),
    }
    for index, hit in hits do
        local snippet = hit.snippets and hit.snippets[1]
        table.insert(rows, documentRow(st, snap, "vt-ft-" .. tostring(index), hit.path, hit.title, if snippet then snippet.text else hit.path, hit.path == openPath, actions))
    end

    return rows
end

local function folderRow(st: any, key: string, folder: string, count: string, isOpen: boolean, actions: any): dom.VNode
    local isFiltered = st.vaultFolder == folder
    local kids: { dom.VNode } = {
        h("button", key .. "-b", {
            class = "vault-folder-btn",
            attrs = { ["aria-expanded"] = tostring(isOpen) },
            on = {
                click = function(u)
                    st.collapsedFolders[folder] = not st.collapsedFolders[folder]
                    actions.redraw(u)
                end,
            },
        }, {
            h("span", key .. "-c", { class = if isOpen then "vault-chev is-open" else "vault-chev", text = "›" }),
            h("span", key .. "-n", { class = "vault-folder-name", text = folderLabel(folder) }),
            h("span", key .. "-q", { class = "mono t-dim", text = count }),
        }),
    }
    if folder ~= "" then
        table.insert(kids, h("button", key .. "-o", {
            class = "btn btn-ghost btn-sm vault-only-btn",
            text = if isFiltered then "All" else "Only",
            attrs = { title = if isFiltered then "Show all folders" else "Show only this folder" },
            on = {
                click = function(u)
                    st.vaultFolder = if isFiltered then "" else folder
                    actions.redraw(u)
                end,
            },
        }))
    end

    return h("div", key, { class = "vault-folder-row" }, kids)
end

local function documentRows(st: any, snap: any, openPath: string, actions: any): { dom.VNode }
    local query = string.lower(U.trim(st.vaultSearch))
    local isFiltering = query ~= "" or st.vaultFolder ~= "" or st.vaultTag ~= ""
    local groups: { [string]: { any } } = {}
    local folders: { string } = {}
    for _, note in snap.vault.notes do
        local folder = topOf(note.path)
        local inScope = (st.vaultFolder == "" or folder == st.vaultFolder) and (st.vaultTag == "" or U.contains(note.tags, st.vaultTag))
        local words = string.lower(note.title .. " " .. note.path .. " " .. U.join(note.tags, " "))
        if inScope and (query == "" or string.find(words, query, 1, true)) then
            if not groups[folder] then
                groups[folder] = {}
                table.insert(folders, folder)
            end

            table.insert(groups[folder], note)
        end
    end

    if #folders == 0 and isFiltering then
        local buttons: { U.ButtonSpec } = {}
        if query ~= "" then
            table.insert(buttons, { key = "vt-empty-find", label = "Search the text", onClick = function(u) searchText(u, st, actions) end })
        end

        table.insert(buttons, {
            key = "vt-empty-all",
            label = "Show all",
            tone = "ghost",
            onClick = function(u)
                st.vaultFolder = ""
                st.vaultTag = ""
                clearSearch(u, st, actions)
            end,
        })
        return { U.emptyEl("vt-empty", "No document matches", "The filter looks at titles, paths and tags.", buttons) }
    elseif #folders == 0 then
        return { U.emptyEl("vt-none", "No documents yet", "Agents save what they find here, and you can write your own.", { { key = "vt-none-new", label = "New document", onClick = function(u) actions.newNote(u, "") end } }) }
    end

    table.sort(folders)
    local rows: { dom.VNode } = {}
    if isShortened(snap) then
        table.insert(rows, h("div", "vt-shortened", { class = "vault-hint", text = string.format("These are the %d documents changed last, of %d. Type and press Enter to search all of them.", #snap.vault.notes, snap.vault.noteCount) }))
    end

    for folderIndex, folder in folders do
        local isOpen = isFiltering or not st.collapsedFolders[folder]
        table.insert(rows, folderRow(st, "vt-fg-" .. tostring(folderIndex), folder, if isShortened(snap) then "" else tostring(#groups[folder]), isOpen, actions))
        for noteIndex, note in if isOpen then groups[folder] else {} do
            table.insert(rows, documentRow(st, snap, "vt-n-" .. tostring(folderIndex) .. "-" .. tostring(noteIndex), note.path, note.title, note.path, note.path == openPath, actions))
        end
    end

    return rows
end

local function tagChips(st: any, tags: { any }, actions: any): { dom.VNode }
    local chips: { dom.VNode } = {}
    for index = 1, math.min(12, #tags) do
        local tag = tostring(tags[index].tag)
        local isActive = st.vaultTag == tag
        table.insert(chips, h("button", "vt-tg-" .. tostring(index), {
            class = if isActive then "chip is-active" else "chip",
            text = "#" .. tag .. " " .. tostring(tags[index].count),
            on = {
                click = function(u)
                    st.vaultTag = if isActive then "" else tag
                    st.vaultFullTextActive = false
                    actions.redraw(u)
                end,
            },
        }))
    end

    return chips
end

local function renderList(st: any, snap: any, model: any, openPath: string, actions: any): dom.VNode
    local rows = if st.vaultFullTextActive then searchRows(st, snap, model, openPath, actions) else documentRows(st, snap, openPath, actions)
    local kids: { dom.VNode } = {
        h("div", "vt-ltop", { class = "vault-list-top" }, {
            h("input", "vt-search", {
                class = "input",
                field = st.vaultSearch,
                fieldStamp = st.searchStamp,
                attrs = { placeholder = "Filter or search text", ["aria-label"] = "Filter documents, Enter searches their text" },
                on = {
                    input = function(u, ev)
                        local text = ev.value or ""
                        if text ~= st.vaultSearch then
                            st.vaultSearch = text
                            st.vaultFullTextActive = false
                            actions.redraw(u)
                        end
                    end,
                    submit = function(u) searchText(u, st, actions) end,
                },
            }),
        }),
        h("div", "vt-items", { class = "vault-items" }, rows),
    }
    if #snap.vault.tags > 0 then
        table.insert(kids, h("div", "vt-tags-foot", { class = "vault-tags-foot" }, {
            h("div", "vt-tgr", { class = "chip-row" }, tagChips(st, snap.vault.tags, actions)),
        }))
    end

    return h("div", "vt-list", { class = "vault-list" }, kids)
end

local function documentHead(title: string, path: string, facts: string, acts: { dom.VNode }): dom.VNode
    return h("div", "vt-dh", { class = "vault-doc-head" }, {
        h("div", "vt-dhl", { class = "min-w-0" }, {
            h("div", "vt-dht", { class = "cell-main truncate", text = title, attrs = { title = title } }),
            h("div", "vt-dhp", { class = "cell-sub truncate", text = path .. facts, attrs = { title = path } }),
        }),
        h("div", "vt-dhr", { class = "row-inline" }, acts),
    })
end

local function conflictNotice(st: any, editor: Editor, actions: any): dom.VNode
    local isBusy = sentSave(st, editor) ~= nil
    local isGone = editor.diskVersion == ""
    local buttons: { U.ButtonSpec } = {
        {
            key = "vt-cf-mine",
            label = "Save mine anyway",
            disabled = isBusy,
            onClick = function(u) saveEditor(u, st, actions, editor.diskVersion) end,
        },
    }
    if not isGone then
        table.insert(buttons, { key = "vt-cf-load", label = "Load the new version", disabled = isBusy, onClick = function(u) askReload(u, st, editor.path) end })
    end

    table.insert(buttons, {
        key = "vt-cf-copy",
        label = "Save as a copy",
        disabled = isBusy,
        onClick = function(u)
            sendSave(u, st, actions, editor, { kind = "vault_note_copy" })
        end,
    })
    if isGone then
        return U.noticeEl("vt-conflict", "warn", "This document was deleted or moved since you started editing", "Your text is still here. Nothing was saved yet.", buttons)
    end

    return U.noticeEl("vt-conflict", "warn", "This document changed on disk since you started editing", "Your text is still here. Nothing was overwritten.", buttons)
end

local function renderEditor(st: any, snap: any, model: any, editor: Editor, actions: any): { dom.VNode }
    local note = noteAt(snap, editor.path)
    local title = if note then note.title else editor.path
    local close = U.buttonEl({ key = "vt-close-ed", label = "Close", tone = "ghost", onClick = function(u) closeEditor(u, st, actions) end })
    if editor.loading then
        return { documentHead(title, editor.path, "", { close }), U.loadingEl("vt-ed-load", "Opening the full text") }
    elseif editor.stamp == 0 then
        return {
            documentHead(title, editor.path, "", { close }),
            U.emptyEl("vt-ed-err", "This document could not be opened for editing", editor.message, {
                { key = "vt-ed-retry", label = "Try again", onClick = function(u)
                    requestNote(u, st, editor.project, editor.path)
                    actions.redraw(u)
                end },
            }),
        }
    end

    local isDirty = st.vaultDrafts[draftKey(editor.project, editor.path)] ~= nil
    local isSaving = sentSave(st, editor) ~= nil
    local status = if isSaving then "Saving" elseif isDirty then "Unsaved changes" elseif editor.state == "saved" then "Saved" else ""
    local kids: { dom.VNode } = {
        documentHead(title, editor.path, "", {
            h("span", "vt-ed-status", { class = if isDirty then "vault-status is-unsaved" else "vault-status", text = status, attrs = { role = "status" } }),
            U.buttonEl({ key = "vt-save", label = "Save", tone = "primary", disabled = isSaving or not isDirty or editor.state == "conflict", onClick = function(u) saveEditor(u, st, actions) end }),
            close,
        }),
    }
    if editor.state == "conflict" then
        table.insert(kids, conflictNotice(st, editor, actions))
    elseif editor.state == "failed" then
        table.insert(kids, U.noticeEl("vt-save-err", "bad", "Not saved", editor.message))
    end

    table.insert(kids, h("div", "vt-ed-wrap", { class = "vault-doc-body is-editing" }, {
        h("textarea", "vt-ed-ta", {
            class = "textarea mono vault-ed-ta",
            field = editorText(st, editor),
            fieldStamp = editor.stamp,
            attrs = { ["aria-label"] = "Text of " .. title, spellcheck = "false" },
            on = { input = function(u, ev) typed(u, st, actions, editor, ev.value or "") end },
            shortcuts = {
                { chord = if model.os == "macos" then "cmd+s" else "ctrl+s", action = "vault_save", label = "Prism: Save document", category = "Prism", fn = function(u) saveEditor(u, st, actions) end },
            },
        }),
    }))
    return kids
end

local function propertyEls(frontmatter: any): { dom.VNode }
    local pills: { dom.VNode } = {}
    for _, name in U.sortedKeys(frontmatter) do
        local value = frontmatter[name]
        local text = if type(value) == "table" then U.join(value, ", ") else tostring(value)
        if name ~= "title" and text ~= "" then
            table.insert(pills, h("span", "vt-pr-" .. name, { class = "prop-pill" }, {
                h("span", "vt-prk-" .. name, { class = "prop-k", text = name }),
                h("span", "vt-prv-" .. name, { class = "prop-v", text = text }),
            }))
        end
    end

    return pills
end

local function linkEls(doc: any, actions: any): { dom.VNode }
    local chips: { dom.VNode } = {}
    local function linkChip(key: string, text: string, path: string)
        table.insert(chips, h("button", key, { class = "chip vault-link", text = text, attrs = { title = path }, on = { click = function(u) actions.selectNote(u, path) end } }))
    end

    if #doc.backlinks > 0 then
        table.insert(chips, h("span", "vt-bl-lbl", { class = "t-dim", text = "Linked from" }))
    end

    for index, link in doc.backlinks do
        linkChip("vt-bl-" .. tostring(index), link.sourcePath, link.sourcePath)
    end

    if #doc.links > 0 then
        table.insert(chips, h("span", "vt-ol-lbl", { class = "t-dim", text = "Links to" }))
    end

    for index, link in doc.links do
        if link.resolvedPath then
            linkChip("vt-ol-" .. tostring(index), link.target, link.resolvedPath)
        else
            table.insert(chips, h("button", "vt-ou-" .. tostring(index), { class = "chip chip-dashed vault-link", text = "+ " .. link.target, attrs = { title = "Create this document" }, on = { click = function(u) actions.newNote(u, link.target) end } }))
        end
    end

    return chips
end

local function filePath(vault: any, path: string): string
    local separator = if string.find(vault.path, "\\", 1, true) then "\\" else "/"
    return vault.path .. separator .. string.gsub(path, "/", separator)
end

local function readerNotices(st: any, snap: any, doc: any, actions: any): { dom.VNode }
    local notices: { dom.VNode } = {}
    local draft: Draft? = st.vaultDrafts[draftKey(activeProject(snap), doc.path)]
    if draft then
        table.insert(notices, U.noticeEl("vt-draft", if draft.problem then "warn" else "info", "You have unsaved changes to this document", draft.problem, {
            { key = "vt-draft-go", label = "Continue editing", onClick = function(u) actions.editNote(u, doc.path) end },
            { key = "vt-draft-x", label = "Discard changes", tone = "ghost", onClick = function(u) askDiscard(u, st, doc.path) end },
        }))
    end

    if doc.truncated then
        table.insert(notices, U.noticeEl("vt-cut", "plain", "Showing the first " .. tostring(doc.shownLines) .. " of " .. tostring(doc.lineCount) .. " lines", nil, {
            { key = "vt-cut-edit", label = "Edit full text", onClick = function(u) actions.editNote(u, doc.path) end },
            { key = "vt-cut-open", label = "Open file", tone = "ghost", onClick = function(u) u.send("open_path", "click", filePath(snap.vault, doc.path)) end },
        }))
    end

    return notices
end

local function renderDocument(st: any, snap: any, doc: any, actions: any): { dom.VNode }
    local facts = " · " .. plural(doc.lineCount, "line") .. " · " .. plural(doc.wordCount, "word")
    local kids: { dom.VNode } = {
        documentHead(doc.title, doc.path, facts, {
            U.buttonEl({ key = "vt-edit", label = "Edit", onClick = function(u) actions.editNote(u, doc.path) end }),
            U.buttonEl({
                key = "vt-ren",
                label = "Rename",
                tone = "ghost",
                onClick = function(u)
                    st.vaultTaskError = ""
                    st.setDraft("vren:from", doc.path)
                    st.setDraft("vren:to", doc.path)
                    st.setDraft("vren:links", "1")
                    actions.openModal(u, "vault-rename")
                end,
            }),
            U.buttonEl({ key = "vt-del", label = "Delete", tone = "ghost", onClick = function(u) M.askDelete(u, st, doc.path) end }),
        }),
    }
    for _, notice in readerNotices(st, snap, doc, actions) do
        table.insert(kids, notice)
    end

    local properties = propertyEls(doc.frontmatter)
    if #properties > 0 then
        table.insert(kids, h("div", "vt-props", { class = "vault-props-bar" }, properties))
    end

    table.insert(kids, h("div", "vt-md-wrap", { class = "vault-doc-body" }, {
        h("div", "vt-md-embed", { embed = { kind = "native", source = "vaultDoc" } }),
    }))
    local links = linkEls(doc, actions)
    if #links > 0 then
        table.insert(kids, h("div", "vt-links", { class = "vault-links-bar" }, links))
    end

    return kids
end

local function renderReader(st: any, snap: any, model: any, actions: any): dom.VNode
    local doc = model.noteDoc
    local wanted = st.selectedNotePath
    local problem = model.noteError
    local kids: { dom.VNode }
    if st.vaultEditor then
        kids = renderEditor(st, snap, model, st.vaultEditor, actions)
    elseif problem and problem.path == wanted then
        kids = { U.emptyEl("vt-doc-err", "This document could not be opened", problem.message, { { key = "vt-doc-retry", label = "Try again", onClick = function(u) actions.selectNote(u, wanted) end } }) }
    elseif doc and (wanted == "" or doc.path == wanted) then
        kids = renderDocument(st, snap, doc, actions)
    elseif wanted ~= "" then
        kids = { U.loadingEl("vt-doc-load", "Opening the document") }
    elseif #snap.vault.notes == 0 then
        kids = { U.emptyEl("vt-nodoc", "Nothing to read yet", "Documents you write or agents save open here.") }
    else
        kids = { U.emptyEl("vt-nodoc", "No document open", "Pick one from the list.") }
    end

    return h("div", "vt-reader", { class = "vault-reader" }, kids)
end

local function taskErrorEl(st: any): { dom.VNode }
    return if st.vaultTaskError ~= "" then { h("div", "vt-task-err", { class = "field-hint t-bad", text = st.vaultTaskError, attrs = { role = "alert" } }) } else {}
end

local function newNotePath(st: any): string
    local name = string.gsub(U.trim(st.draft("vn:title", "")), '[\\/:*?"<>|]+', "-")
    local folder = st.draft("vn:folder", "02-Notes")
    return (if folder ~= "" then folder .. "/" else "") .. name .. ".md"
end

local function startDialogTask(ui: PaneUI, st: any, actions: any, tool: string, args: { [string]: any }, path: string, onDone: () -> ())
    local dialog = st.modalStamp
    st.vaultTask = dialog
    st.vaultTaskError = ""
    actions.callTool(ui, tool, args, function(u: PaneUI, answer: U.Answer)
        if answer.ok then
            onDone()
        end

        settleDialog(u, st, actions, dialog, path, answer)
    end)
    actions.redraw(ui)
end

local function createNote(ui: PaneUI, st: any, snap: any, actions: any)
    local title = U.trim(st.draft("vn:title", ""))
    local path = newNotePath(st)
    if noteAt(snap, path) then
        st.vaultTaskError = "A document already exists at " .. path .. ". Pick another name."
        actions.redraw(ui)
        ui.focus("vn-title-i")
        return
    end

    local project = activeProject(snap)
    startDialogTask(ui, st, actions, "vault_write", { project = project, path = path, title = title, template = st.draft("vn:tpl", "note"), overwrite = false }, path, function()
        local editor: Editor? = st.vaultEditor
        if editor and editor.project == project then
            st.vaultEditor = nil
        end
    end)
end

local function choiceChips(prefix: string, choices: { { id: string, label: string } }, chosen: string, onChoose: (PaneUI, string) -> ()): { dom.VNode }
    local chips: { dom.VNode } = {}
    for _, choice in choices do
        table.insert(chips, h("button", prefix .. (if choice.id == "" then "root" else choice.id), {
            class = if choice.id == chosen then "chip is-active" else "chip",
            text = choice.label,
            attrs = { ["aria-pressed"] = tostring(choice.id == chosen) },
            on = { click = function(u) onChoose(u, choice.id) end },
        }))
    end

    return chips
end

local function renderNewNote(st: any, snap: any, actions: any): dom.VNode
    local isBusy = st.vaultTask == st.modalStamp
    local hasTitle = U.trim(st.draft("vn:title", "")) ~= ""
    local folders: { { id: string, label: string } } = {}
    for _, folder in NOTE_FOLDERS do
        table.insert(folders, { id = folder, label = folderLabel(folder) })
    end

    local function choose(name: string): (PaneUI, string) -> ()
        return function(u: PaneUI, id: string)
            st.setDraft(name, id)
            st.vaultTaskError = ""
            actions.redraw(u)
        end
    end

    local titleField = U.fieldEl("vn-title", "Title", st.draft("vn:title", ""), st.modalStamp, "For example: Sign-in design", function(value, u)
        st.setDraft("vn:title", value)
        st.vaultTaskError = ""
        actions.redraw(u)
    end)
    local body: { dom.VNode } = {
        titleField,
        h("div", "vn-fg", { class = "field" }, {
            h("div", "vn-fl", { class = "field-label", text = "Folder" }),
            h("div", "vn-fr", { class = "chip-row" }, choiceChips("vnf-", folders, st.draft("vn:folder", "02-Notes"), choose("vn:folder"))),
            h("div", "vn-fp", { class = "field-hint", text = if hasTitle then "Saved as " .. newNotePath(st) else "The file is named after the title." }),
        }),
        h("div", "vn-tg", { class = "field" }, {
            h("div", "vn-tl", { class = "field-label", text = "Template" }),
            h("div", "vn-tr", { class = "chip-row" }, choiceChips("vnt-", TEMPLATES, st.draft("vn:tpl", "note"), choose("vn:tpl"))),
        }),
    }
    for _, node in taskErrorEl(st) do
        table.insert(body, 2, node)
    end

    return U.modalEl("m-vnew", "New document", "In the Vault of " .. snap.vault.project.name, body, {
        U.buttonEl({ key = "vn-cancel", label = "Cancel", onClick = actions.closeModal }),
        U.buttonEl({ key = "vn-go", label = if isBusy then "Creating" else "Create document", tone = "primary", disabled = isBusy or not hasTitle, onClick = function(u) createNote(u, st, snap, actions) end }),
    }, actions.closeModal, st.closingModal, nil, "vn-title-i")
end

local function renameNote(ui: PaneUI, st: any, snap: any, actions: any)
    local from = st.draft("vren:from", "")
    local to = U.trim(st.draft("vren:to", ""))
    if string.lower(string.sub(to, -3)) ~= ".md" then
        to ..= ".md"
    end

    local project = activeProject(snap)
    startDialogTask(ui, st, actions, "vault_rename", { project = project, from = from, to = to, updateLinks = st.draft("vren:links", "1") == "1" }, to, function()
        local key = draftKey(project, from)
        local draft: Draft? = st.vaultDrafts[key]
        if draft then
            st.vaultDrafts[key] = nil
            st.vaultDrafts[draftKey(project, to)] = draft
        end

        if closesEditor(st, project, from) then
            st.vaultEditor = nil
        end
    end)
end

local function renderRename(st: any, snap: any, actions: any): dom.VNode
    local isBusy = st.vaultTask == st.modalStamp
    local from = st.draft("vren:from", "")
    local to = U.trim(st.draft("vren:to", ""))
    local updatesLinks = st.draft("vren:links", "1") == "1"
    local body: { dom.VNode } = {
        U.fieldEl("vr-to", "New path", to, st.modalStamp, "02-Notes/new-name.md", function(value, u)
            st.setDraft("vren:to", value)
            st.vaultTaskError = ""
            actions.redraw(u)
        end),
        h("div", "vr-lk", { class = "kv-row" }, {
            h("div", "vr-lki", { class = "kv-info" }, {
                h("div", "vr-lkt", { class = "kv-title", text = "Update links" }),
                h("div", "vr-lkd", { class = "kv-desc", text = "Other documents that link here follow the new name." }),
            }),
            U.switchEl("vr-lksw", updatesLinks, function(u)
                st.setDraft("vren:links", if updatesLinks then "0" else "1")
                actions.redraw(u)
            end),
        }),
    }
    for _, node in taskErrorEl(st) do
        table.insert(body, 2, node)
    end

    return U.modalEl("m-vren", "Rename document", from, body, {
        U.buttonEl({ key = "vr-cc", label = "Cancel", onClick = actions.closeModal }),
        U.buttonEl({ key = "vr-go", label = if isBusy then "Renaming" else "Rename", tone = "primary", disabled = isBusy or to == "" or to == from, onClick = function(u) renameNote(u, st, snap, actions) end }),
    }, actions.closeModal, st.closingModal, nil, "vr-to-i")
end

local function renderSettings(st: any, snap: any, actions: any): dom.VNode
    local vault = snap.vault
    local source = U.trim(st.draft("vm:imp", ""))
    return U.modalEl("m-vman", "Vault settings", vault.project.name .. " · " .. vault.path, {
        h("div", "vm-init-row", { class = "kv-row" }, {
            h("div", "vm-ii", { class = "kv-info" }, {
                h("div", "vm-it", { class = "kv-title", text = "Remove unused templates" }),
                h("div", "vm-id", { class = "kv-desc", text = "Deletes template files from older versions that nobody changed." }),
            }),
            U.buttonEl({ key = "vm-ibtn", label = "Remove", onClick = function(u) actions.callTool(u, "vault_update_settings", { project = vault.activeProject, cleanTemplates = true }) end }),
        }),
        U.fieldEl("vm-imp", "Import a folder, for example an Obsidian vault", st.draft("vm:imp", ""), st.modalStamp, "Full path of a folder with .md files", function(value, u)
            st.setDraft("vm:imp", value)
            actions.redraw(u)
        end, { hint = "The files are copied. The originals stay as they are." }),
    }, {
        U.buttonEl({ key = "vm-cc", label = "Close", onClick = actions.closeModal }),
        U.buttonEl({
            key = "vm-go",
            label = "Import documents",
            tone = "primary",
            disabled = source == "",
            onClick = function(u)
                actions.closeModal(u)
                actions.callTool(u, "vault_update_settings", { project = vault.activeProject, importFrom = source })
            end,
        }),
    }, actions.closeModal, st.closingModal)
end

function M.render(st: any, snap: any, model: any, actions: any): { dom.VNode }
    st.vaultProject = activeProject(snap)
    local openPath = if st.selectedNotePath ~= "" then st.selectedNotePath elseif model.noteDoc then model.noteDoc.path else ""
    local body = if st.vaultMode == "graph"
        then renderGraph(st, model, actions)
        else h("div", "vt-split", { class = "studio-split" }, { renderList(st, snap, model, openPath, actions), renderReader(st, snap, model, actions) })
    local nodes: { dom.VNode } = {
        renderToolbar(st, snap.vault, actions),
        body,
        h("span", "vt-confirm", {
            on = {
                confirm = function(u, ev)
                    if ev.value == "confirm" then
                        answerQuestion(u, st, actions)
                    end
                end,
            },
        }),
    }
    if st.modal == "vault-new" then
        table.insert(nodes, renderNewNote(st, snap, actions))
    elseif st.modal == "vault-rename" then
        table.insert(nodes, renderRename(st, snap, actions))
    elseif st.modal == "vault-manage" then
        table.insert(nodes, renderSettings(st, snap, actions))
    end

    return nodes
end

return M
