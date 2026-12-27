import { cleanPrompt, clipText, followFile, isWakeEntry, messageText } from "./omp-runs.mjs";
import { plainError } from "./run-errors.mjs";

const KEPT_READERS = 4;
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 2000;
const MESSAGE_CHARS = 20000;
const RESULT_CHARS = 600;
const RESULT_LINES = 12;
const CALL_CHARS = 300;
const readers = new Map();

function shorten(text, chars, lines = Infinity) {
    const rows = text.trim().split("\n");
    const kept = rows.slice(0, lines).join("\n");
    if (rows.length <= lines && kept.length <= chars)
        return kept;

    return `${kept.slice(0, chars)}\n… shortened`;
}

function describeCall(args = {}) {
    const { i: intent, ...rest } = args;
    const subject = rest.command || rest.path || rest.pattern || rest.query || (Object.keys(rest).length ? JSON.stringify(rest) : "");
    return clipText([intent, typeof subject === "string" ? subject : JSON.stringify(subject)].filter(Boolean).join(": "), CALL_CHARS);
}

function addAssistant(transcript, message, ts) {
    for (const part of message.content || []) {
        if (part?.type === "text" && part.text?.trim())
            transcript.entries.push({ role: "assistant", text: shorten(part.text, MESSAGE_CHARS), tool: "", ok: true, ts });
        else if (part?.type === "toolCall") {
            const entry = { role: "tool", text: describeCall(part.arguments), tool: part.name, ok: true, ts };
            transcript.entries.push(entry);
            transcript.open.set(part.id, entry);
        }
    }

    if (message.stopReason === "error")
        transcript.entries.push({ role: "assistant", text: plainError(message.errorMessage), tool: "", ok: false, ts });
    else if (message.stopReason === "aborted")
        transcript.entries.push({ role: "assistant", text: "Stopped before it finished.", tool: "", ok: false, ts });
}

function addResult(transcript, message, ts) {
    const result = shorten(messageText(message.content), RESULT_CHARS, RESULT_LINES);
    const call = transcript.open.get(message.toolCallId) || { role: "tool", text: "", tool: message.toolName, ok: true, ts };
    if (!transcript.open.delete(message.toolCallId))
        transcript.entries.push(call);

    call.ok = message.isError !== true;
    call.text = [call.text, result].filter(Boolean).join("\n");
}

function readLine(transcript, line) {
    let entry;
    try {
        entry = JSON.parse(line);
    } catch {
        return;
    }

    const { message, timestamp: ts } = entry;
    if (message?.role === "assistant")
        addAssistant(transcript, message, ts);
    else if (message?.role === "toolResult")
        addResult(transcript, message, ts);
    else if (message?.role === "user")
        transcript.entries.push({ role: "user", text: shorten(cleanPrompt(messageText(message.content)), MESSAGE_CHARS), tool: "", ok: true, ts });
    else if (isWakeEntry(entry))
        transcript.entries.push({ role: "tool", text: shorten(messageText(entry.content), RESULT_CHARS, RESULT_LINES), tool: "background job", ok: true, ts });
}

export function readTranscript(file, { limit = DEFAULT_LIMIT } = {}) {
    const reader = followFile(readers, file, () => ({ entries: [], open: new Map() }), readLine);
    if (!reader)
        throw new Error("The transcript of this run no longer exists.");

    readers.delete(file);
    readers.set(file, reader);
    if (readers.size > KEPT_READERS)
        readers.delete(readers.keys().next().value);

    const { entries } = reader.data;
    const count = Math.max(1, Math.min(MAX_LIMIT, Number(limit) || DEFAULT_LIMIT));
    return { entries: entries.slice(-count), total: entries.length, truncated: entries.length > count, file };
}
