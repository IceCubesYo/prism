export type RecentFile = { path: string, name: string, ext: string, dir: string }

local M = {}

local MAX_RECENT = 8

local function trim(text: string): string
    return (string.gsub(string.gsub(text, "^%s+", ""), "%s+$", ""))
end

local function keyOf(project: string): string
    return "disasm_recent:" .. project
end

function M.recent(project: string): { RecentFile }
    local saved = tern.kv.get(keyOf(project))
    return if type(saved) == "table" then saved else {}
end

function M.forget(project: string, path: string)
    local kept: { RecentFile } = {}
    for _, item in M.recent(project) do
        if string.lower(item.path) ~= string.lower(path) then
            table.insert(kept, item)
        end
    end

    tern.kv.set(keyOf(project), tern.json.array(kept))
end

function M.remember(project: string, path: string)
    local clean = trim(path)
    if clean == "" then
        return
    end

    local name = string.match(clean, "([^/\\]+)$") or clean
    local files: { RecentFile } = {
        { path = clean, name = name, ext = string.lower(string.match(name, "%.([^.]+)$") or ""), dir = string.match(clean, "^(.*)[/\\][^/\\]+$") or "" },
    }
    for _, item in M.recent(project) do
        if #files < MAX_RECENT and string.lower(item.path) ~= string.lower(clean) then
            table.insert(files, item)
        end
    end

    tern.kv.set(keyOf(project), tern.json.array(files))
end

tern.kv.set("disasm_recent", nil)

return M
