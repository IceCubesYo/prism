export type RecentFile = { path: string, name: string, ext: string, dir: string }

local M = {}

local KEY = "disasm_recent"
local MAX_RECENT = 8

local function trim(text: string): string
    return (string.gsub(string.gsub(text, "^%s+", ""), "%s+$", ""))
end

function M.recent(): { RecentFile }
    local saved = tern.kv.get(KEY)
    return if type(saved) == "table" then saved else {}
end

function M.forget(path: string)
    local kept: { RecentFile } = {}
    for _, item in M.recent() do
        if string.lower(item.path) ~= string.lower(path) then
            table.insert(kept, item)
        end
    end

    tern.kv.set(KEY, tern.json.array(kept))
end

function M.remember(path: string)
    local clean = trim(path)
    if clean == "" then
        return
    end

    local name = string.match(clean, "([^/\\]+)$") or clean
    local files: { RecentFile } = {
        { path = clean, name = name, ext = string.lower(string.match(name, "%.([^.]+)$") or ""), dir = string.match(clean, "^(.*)[/\\][^/\\]+$") or "" },
    }
    for _, item in M.recent() do
        if #files < MAX_RECENT and string.lower(item.path) ~= string.lower(clean) then
            table.insert(files, item)
        end
    end

    tern.kv.set(KEY, tern.json.array(files))
end

return M
