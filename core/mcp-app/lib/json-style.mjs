import fs from "node:fs";
import { readJsonState, writeFileAtomic } from "./files.mjs";

export const isRecord = (value) => !!value && typeof value === "object" && !Array.isArray(value);

function readRaw(file) {
    try {
        return fs.readFileSync(file, "utf8");
    } catch {
        return "";
    }
}

/** Like readJsonState, for a file that belongs to the user: an empty file counts as missing. */
export function readUserJson(file) {
    const result = readJsonState(file);
    return result.error === "The file is empty" ? { state: "missing", value: null, error: "" } : result;
}

/** Write JSON into a file that belongs to the user: keeps its indentation, line endings and byte order mark, and writes through a link. */
export function rewriteUserJson(file, value, options) {
    const raw = readRaw(file);
    const isOneLine = raw.trim() && !raw.trim().includes("\n");
    const indent = /\n([ \t]+)"/.exec(raw)?.[1] || (isOneLine ? 0 : 2);
    const text = `${JSON.stringify(value, null, indent)}${raw.trim() && !raw.endsWith("\n") ? "" : "\n"}`;
    const mark = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
    writeFileAtomic(file, `${mark}${raw.includes("\r\n") ? text.replaceAll("\n", "\r\n") : text}`, { followLink: true, ...options });
}
