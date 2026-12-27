import assert from "node:assert/strict";
import { test } from "node:test";
import { noteReach, notesForRoute, renderNotes } from "../lib/notes.mjs";

const cfg = {
    categories: { coding: { group: "engineering" }, debugging: { group: "engineering" }, review: { group: "analysis" }, writing: { group: "creative" }, "my-lang": { group: "engineering" }, "3d": { group: "creative" } },
    notes: [
        { id: "g", title: "Global", scope: "global", content: "global text" },
        { id: "c", title: "Code", scope: "coding", content: "coding text" },
        { id: "d", title: "Debug", scope: "debugging", content: "debug text" },
        { id: "off", title: "Off", scope: "global", content: "off", enabled: false },
        { id: "blank", title: "Blank", scope: "global", content: "  " },
    ],
};
const ids = (category) => notesForRoute(cfg, category).map((note) => note.id);

test("each route gets its own notes, code routes also coding notes, global last", () => {
    assert.deepEqual(ids("debugging"), ["d", "c", "g"]);
    assert.deepEqual(ids("coding"), ["c", "g"]);
    assert.deepEqual(ids("review"), ["c", "g"]);
    assert.deepEqual(ids("my-lang"), ["c", "g"]);
    assert.deepEqual(ids("writing"), ["g"]);
    assert.deepEqual(ids(""), ["c", "d", "g"]);
    assert.deepEqual(notesForRoute({}, "coding"), []);
});

test("reach lists the routes for the Notes tab", () => {
    assert.deepEqual(noteReach(cfg.notes[0], cfg), Object.keys(cfg.categories));
    assert.deepEqual(noteReach(cfg.notes[1], cfg), ["coding", "debugging", "review", "my-lang", "3d"]);
    assert.deepEqual(noteReach(cfg.notes[2], cfg), ["debugging"]);
});

test("a note over budget is cut with a pointer and a dropped one is named", () => {
    const notes = [{ id: "a", title: "A", scope: "coding", content: "a".repeat(50) }, { id: "b", title: "B", content: "b".repeat(50) }, { id: "c", title: "C", content: "c" }];
    const text = renderNotes(notes, { total: 60, each: 40 });
    assert.match(text, /\[coding\]: A\na{40}\n\[cut here: read .*PERSISTENT-NOTES\.md/);
    assert.match(text, /\[global\]: B\nb{20}\n\[cut here/);
    assert.match(text, /left out for length\n- C\n\[read .*PERSISTENT-NOTES\.md/);
    assert.equal(renderNotes([], { total: 60, each: 40 }), "");
});
