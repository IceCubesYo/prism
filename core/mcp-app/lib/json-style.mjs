import { parseJsonState, readSettled, updateSharedFile } from "./files.mjs";

export const isRecord = (value) => !!value && typeof value === "object" && !Array.isArray(value);

function parseUserJson(bytes) {
    const result = parseJsonState(bytes);
    return result.error === "The file is empty" ? parseJsonState(null) : result;
}

/** Like readJsonState, for a file that belongs to the user: an empty file counts as missing. */
export function readUserJson(file) {
    try {
        return parseUserJson(readSettled(file));
    } catch (error) {
        return { state: "unreadable", value: null, error: error.message };
    }
}

function inStyleOf(raw, value) {
    const isOneLine = raw.trim() && !raw.trim().includes("\n");
    const indent = /\n([ \t]+)"/.exec(raw)?.[1] || (isOneLine ? 0 : 2);
    const text = `${JSON.stringify(value, null, indent)}${raw.trim() && !raw.endsWith("\n") ? "" : "\n"}`;
    const mark = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
    return `${mark}${raw.includes("\r\n") ? text.replaceAll("\n", "\r\n") : text}`;
}

/** updateSharedFile for JSON that belongs to the user. `change` gets the result of readUserJson and returns the new value, or undefined to leave the file alone. Keeps its indentation, line endings and byte order mark, and writes through a link. */
export function updateUserJson(file, change, options) {
    return updateSharedFile(file, (bytes) => {
        const value = change(parseUserJson(bytes));
        return value === undefined ? undefined : inStyleOf(bytes?.toString("utf8") ?? "", value);
    }, { followLink: true, ...options });
}
