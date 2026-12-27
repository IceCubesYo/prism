import path from "node:path";
import { stateDir } from "./files.mjs";

const CODE_CATEGORIES = new Set(["coding", "performance", "review", "automation", "reversing", "3d"]);

function scopeReaches(scope, categoryId, cfg) {
    if (scope === "global" || scope === categoryId)
        return true;

    return scope === "coding" && (CODE_CATEGORIES.has(categoryId) || cfg.categories?.[categoryId]?.group === "engineering");
}

const noteScope = (note) => note.scope || "global";

export function noteReach(note, cfg) {
    return Object.keys(cfg.categories || {}).filter((id) => scopeReaches(noteScope(note), id, cfg));
}

export function notesForRoute(cfg, categoryId) {
    const notes = (Array.isArray(cfg.notes) ? cfg.notes : []).filter((note) => note && note.enabled !== false && String(note.content || "").trim());
    const wanted = categoryId ? notes.filter((note) => scopeReaches(noteScope(note), categoryId, cfg)) : notes;
    const rank = (note) => {
        if (noteScope(note) === "global")
            return 2;

        return noteScope(note) === categoryId ? 0 : 1;
    };
    return [...wanted].sort((a, b) => rank(a) - rank(b));
}

export function renderNotes(notes, { total, each }) {
    const file = path.join(stateDir(), "PERSISTENT-NOTES.md");
    const sections = [];
    const left = [];
    let remaining = total;
    for (const note of notes) {
        const title = note.title || note.id;
        const content = String(note.content).trim();
        const room = Math.min(each, remaining);
        if (room <= 0) {
            left.push(title);
            continue;
        }

        const text = content.length > room ? `${content.slice(0, room)}\n[cut here: read ${file} for the rest of this note]` : content;
        remaining -= Math.min(content.length, room);
        sections.push(`## User note [${noteScope(note)}]: ${title}\n${text}`);
    }

    if (left.length)
        sections.push(`## User notes left out for length\n${left.map((title) => `- ${title}`).join("\n")}\n[read ${file} for these notes]`);

    return sections.join("\n\n");
}
