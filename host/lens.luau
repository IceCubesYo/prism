local ui = tern.ui

type LensState = { lines: { string }, status: number?, cmd: string }

local workerLens: LensDef<LensState> = {
    open = function(run, _cx)
        return { lines = {}, status = nil, cmd = tostring(run.line or "") }
    end,
    line = function(s, l)
        if #s.lines < 80 then
            table.insert(s.lines, l.text)
        end
    end,
    finish = function(s, status)
        s.status = status
    end,
    view = function(s)
        if #s.lines == 0 then
            return nil
        end

        local tone = if s.status == nil then "accent" elseif s.status == 0 then "success" else "error"
        local badgeTxt = if s.status == nil then "running" elseif s.status == 0 then "done" else ("exit " .. tostring(s.status))
        local preview: { Node } = {}
        local shown = math.min(8, #s.lines)
        for i = 1, shown do
            table.insert(preview, ui.text(s.lines[i]))
        end

        if #s.lines > shown then
            table.insert(preview, ui.overflow(#s.lines - shown))
        end

        return ui.card({ ui.span("Prism", "strong"), ui.span(" · "), ui.span(badgeTxt, tone) }, preview, { tone = tone })
    end,
}

return workerLens
