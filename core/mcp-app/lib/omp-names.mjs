import path from "node:path";
import { ompAgentDir } from "./files.mjs";
import { isRecord, readUserJson } from "./json-style.mjs";

export const ompMcpPath = () => process.env.AI_ORCHESTRATOR_OMP_MCP_CONFIG || path.join(ompAgentDir(), "mcp.json");

export const mcpIdOf = (name) => name.replace(/[^a-zA-Z0-9_.-]/g, "-").replace(/^[^a-zA-Z0-9]+/, "");

/** The name OMP uses for a server of Prism, or "" when none of `names` belongs to it. */
export function ompServerName(names, { id, ompName, ompManaged }) {
    const exact = ompName || id;
    if (names.includes(exact))
        return exact;

    return ompName || ompManaged ? "" : names.find((name) => mcpIdOf(name) === id) || "";
}

/** OMP's mcp.json, `{}` when there is none and null when it cannot be used. */
export function readOmpServers() {
    const { state, value } = readUserJson(ompMcpPath());
    if (state === "missing")
        return {};

    return isRecord(value) && isRecord(value.mcpServers ?? {}) ? value : null;
}

export const readOmpServerNames = () => Object.keys(readOmpServers()?.mcpServers ?? {});
