import { isLimitError, parseLimitReset } from "./health.mjs";

const REASON_CHARS = 300;
const RESET_PHRASE = /\b(?:try again|retry|resets?|available again)\b(?:[^.;(){}"]|\.(?=\d))*\d(?:[^.;(){}"]|\.(?=\d)|\((?:UTC|GMT|[A-Z][A-Za-z_]+\/[A-Za-z_/]+)\))*/i;

function unwrapError(message) {
    const text = String(message || "").replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ").trim();
    const body = /"message"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(text)?.[1].replace(/\\(.)/g, "$1") || text;
    return body
        .replace(/^Retry budget exhausted after \d+ \w+:\s*/i, "")
        .replace(/^Request failed:\s*/i, "")
        .replace(/^(?:HTTP\s*)?\d{3}\b[\s:,-]*/i, "")
        .replace(/\s*\(type=[^)]*\)/g, "")
        .replace(/[\s;,]*retry-after(?:-ms)?\s*[:=]\s*[\d.]+/gi, "")
        .trim();
}

function describeWait(message) {
    const now = Date.now();
    const reset = parseLimitReset(message, now);
    if (!reset)
        return "";

    const minutes = Math.max(1, Math.round((reset - now) / 60000));
    if (minutes < 60)
        return `try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;

    const hours = Math.round(minutes / 60);
    return `try again in ${hours} ${hours === 1 ? "hour" : "hours"}`;
}

export function shortError(message) {
    const text = unwrapError(message);
    return text.length > REASON_CHARS ? `${text.slice(0, REASON_CHARS - 1)}…` : text || "The agent failed without giving a reason.";
}

export function plainError(message) {
    if (!isLimitError(message))
        return shortError(message);

    const text = unwrapError(message);
    const kind = /usage|quota|credit|spending|exhausted|out of tokens/i.test(text) ? "Usage limit reached" : "Rate limit reached";
    const phrase = RESET_PHRASE.exec(text)?.[0].trim() || describeWait(message);
    return phrase ? `${kind}, ${phrase[0].toLowerCase()}${phrase.slice(1)}.` : `${kind}.`;
}
