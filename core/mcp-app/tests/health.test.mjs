import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { activeLimits, buildRouteHealth, clearLimited, isLimitError, limitFor, markLimited, orderCandidates, parseLimitReset, quotaLimits, replaceQuotaLimits } from "../lib/health.mjs";

const HOUR = 3600000;
const DAY = 24 * HOUR;
const now = Date.UTC(2026, 9, 1, 12, 0, 0);
let base = "";
let previousState = "";

before(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "prism-health-")));
    previousState = process.env.AI_ORCHESTRATOR_HOME || "";
    process.env.AI_ORCHESTRATOR_HOME = base;
});

after(() => {
    if (previousState)
        process.env.AI_ORCHESTRATOR_HOME = previousState;
    else
        delete process.env.AI_ORCHESTRATOR_HOME;

    fs.rmSync(base, { recursive: true, force: true });
});

test("limit errors are told apart from other failures", () => {
    const limits = ["429 You have hit your usage limit. (type=usage_limit_reached)", "rate_limit_error", "insufficient_quota", "5-hour limit reached", "RESOURCE_EXHAUSTED", "Your credit balance is too low", "HTTP 429", "status code: 429", "Request failed: 429 {}", "Rate limit reached for gpt-x in organization org-1 on tokens per min (TPM): Limit 30000", "You've hit your usage limit. Upgrade to Pro", "You've reached your weekly limit", "Claude AI usage limit reached|1798400000", "429 Too Many Requests retry-after: 30", "You exceeded your current quota, please check your plan and billing details", "Quota exceeded for quota metric 'Generate Content API requests per minute'"];
    const others = ["500 Internal server error", "Maximum context length exceeded", "overloaded_error", "finished in 429 ms", "", undefined, "Error: Cannot find module './x' at file.js:429", "bash: line 429: syntax error", "TypeError at src/app.ts:429:13", "ENOSPC: no space left on device, quota exceeded for user", "The session limit of open file handles was reached", "context_length_exceeded: This model's maximum context length is 200000 tokens", "Request too large: max tokens per request is 429 tokens over", "MCP server stub exited (code 1); see rate-limit.log", "Cannot find package 'express-rate-limit'", "rateLimiter is not a function", "401 Unauthorized: invalid api key. Retry after you sign in again in 2 minutes"];
    assert.deepEqual(limits.filter((text) => !isLimitError(text)), []);
    assert.deepEqual(others.filter((text) => isLimitError(text)), []);
});

test("reset times are read from the usual wordings", () => {
    const cases = [
        ["Request failed: 429 You have hit your usage limit. Try again in 2 hours. (type=usage_limit_reached)", now + 2 * HOUR],
        ["Try again in 1 hour and 30 minutes", now + 1.5 * HOUR],
        ["Your quota will reset after 1h2m3s", now + 3723000],
        ["Resets in 3 days", now + 3 * DAY],
        ["Please wait 45 seconds", now + 45000],
        ["Rate limit reached retry-after-ms=3600000", now + HOUR],
        ["retry-after: 120", now + 120000],
        ["resets at 2026-10-01T15:30:00Z", now + 3.5 * HOUR],
        ["resets 3pm (UTC)", now + 3 * HOUR],
        ["resets at 11:00 (UTC)", now + 23 * HOUR],
        ["resets 3pm (Europe/Berlin)", now + HOUR],
        ["resets Oct 5 at 3:15pm (UTC)", now + 4 * DAY + 3.25 * HOUR],
        [`usage limit reached|${(now + HOUR) / 1000}`, now + HOUR],
        ["5-hour limit reached. Resets at 3pm (UTC). Your weekly limit resets Oct 5 at 9am (UTC).", now + 3 * HOUR],
        ["Weekly limit reached, resets Oct 5 at 9am (UTC). Your 5-hour limit resets at 3pm (UTC).", now + 3 * DAY + 21 * HOUR],
        ["Your weekly limit resets in 5 days, your session limit resets in 1 hour", now + HOUR],
        ["Rate limit reached for gpt-x on tokens per min (TPM): Limit 30000, Used 28000. Please try again in 4s.", now + 4000],
        ["You've hit your usage limit. Upgrade to Pro or try again in 3 days 4 hours 22 minutes.", now + 3 * DAY + 4 * HOUR + 22 * 60000],
        ["You exceeded your current quota. Please retry in 34.07s", now + 34070],
        ["Request failed: 500", 0],
        ["Try again in 90 days", 0],
        ["resets at 2026-09-30T00:00:00Z", 0],
    ];
    for (const [text, expected] of cases) {
        assert.equal(parseLimitReset(text, now), expected, text);
    }
});

test("limits are stored, default to 15 minutes and expire", () => {
    markLimited("mock/a", { until: now + HOUR, reason: "limit", now });
    markLimited("mock/b", { until: 0, reason: "limit", now });
    markLimited("mock/a", { until: 0, reason: "again", now: now + 1000 });
    assert.equal(activeLimits(now)["mock/a"].until, now + HOUR);
    assert.equal(activeLimits(now)["mock/b"].until, now + 15 * 60000);
    assert.deepEqual(Object.keys(activeLimits(now + 20 * 60000)), ["mock/a"]);
    fs.writeFileSync(path.join(base, "route-health.json"), "{broken");
    assert.deepEqual(activeLimits(now), {});
    markLimited("mock/c", { until: now + HOUR, reason: "limit", now });
    assert.deepEqual(Object.keys(activeLimits(now)), ["mock/c"]);
});

test("only a limit seen before the given time is cleared", () => {
    const seenAt = Date.now() - 1000;
    markLimited("mock/clear", { until: Date.now() + HOUR, reason: "limit", now: seenAt });
    assert.equal(clearLimited("mock/clear", { before: seenAt }), false);
    assert.ok(activeLimits()["mock/clear"]);
    assert.equal(clearLimited("mock/clear", { before: seenAt + 1 }), true);
    assert.equal(activeLimits()["mock/clear"], undefined);
    assert.equal(clearLimited("mock/clear"), false);
});

test("quota limits are replaced as a set and leave observed limits alone", () => {
    const file = path.join(base, "route-health.json");
    fs.rmSync(file, { force: true });
    replaceQuotaLimits({}, now);
    assert.equal(fs.existsSync(file), false);
    markLimited("anthropic/a", { until: now + HOUR, reason: "seen", now });
    replaceQuotaLimits({ "anthropic/*fable*": { until: now + DAY, reason: "used up" }, "openai/*": { until: now + DAY, reason: "used up" } }, now);
    assert.deepEqual(activeLimits(now)["openai/*"], { until: now + DAY, reason: "used up", seenAt: now, source: "quota" });
    assert.equal(limitFor("anthropic/claude-fable-5", activeLimits(now)).source, "quota");
    assert.equal(limitFor("anthropic/a", activeLimits(now)).reason, "seen");
    assert.equal(limitFor("anthropic/b", activeLimits(now)), null);

    fs.utimesSync(file, 1000, 1000);
    replaceQuotaLimits({ "openai/*": { until: now + DAY + 5, reason: "used up" }, "anthropic/*fable*": { until: now + DAY, reason: "used up" } }, now + 1000);
    assert.equal(fs.statSync(file).mtimeMs, 1000000);
    replaceQuotaLimits({ "openai/*": { until: now + DAY, reason: "used up" } }, now);
    assert.deepEqual(Object.keys(activeLimits(now)).sort(), ["anthropic/a", "openai/*"]);
    replaceQuotaLimits({}, now);
    assert.deepEqual(Object.keys(activeLimits(now)), ["anthropic/a"]);
});

test("clearing a selector lifts every limit on it and keeps a dismissed quota off until its reset", () => {
    fs.rmSync(path.join(base, "route-health.json"), { force: true });
    const time = Date.now();
    const quota = { "anthropic/*": { until: time + DAY, reason: "used up" }, "anthropic/*fable*": { until: time + DAY, reason: "used up" }, "openai/*": { until: time + DAY, reason: "used up" } };
    replaceQuotaLimits(quota, time);
    markLimited("anthropic/claude-fable", { until: time + HOUR, reason: "limit", now: time - 1000 });
    assert.equal(clearLimited("anthropic/claude-fable", { before: time }), true);
    assert.equal(limitFor("anthropic/claude-fable", activeLimits()).source, "quota");
    assert.equal(clearLimited("anthropic/claude-fable", { before: time }), false);
    assert.equal(clearLimited("anthropic/claude-fable"), true);
    assert.deepEqual(Object.keys(activeLimits()), ["openai/*"]);
    assert.equal(clearLimited("anthropic/claude-fable"), false);

    replaceQuotaLimits({ ...quota, "anthropic/*": { until: time + DAY + 5000, reason: "used up" } }, time);
    assert.deepEqual(Object.keys(activeLimits()), ["openai/*"]);
    markLimited("anthropic/claude-fable", { until: time + HOUR, reason: "limit", now: time });
    replaceQuotaLimits(quota, time);
    assert.deepEqual(Object.keys(activeLimits()).sort(), ["anthropic/claude-fable", "openai/*"]);
    replaceQuotaLimits({ "anthropic/*": { until: time + 8 * DAY, reason: "used up" } }, time + DAY + 1);
    assert.deepEqual(Object.keys(activeLimits(time + DAY + 1)), ["anthropic/*"]);
});

test("used up quotas block a provider or one model family, only with a single account", () => {
    const resetsAt = new Date(now + DAY).toISOString();
    const quotas = [
        { provider: "anthropic", limitId: "anthropic:7d:fable", label: "Fable", usedFraction: 1, resetsAt },
        { provider: "anthropic", limitId: "anthropic:7d", usedFraction: 0.99, resetsAt },
        { provider: "openai", limitId: "openai:5h", usedFraction: 1.2, resetsAt },
        { provider: "google", limitId: "google:7d", usedFraction: 1, resetsAt },
        { provider: "xai", limitId: "xai:7d", usedFraction: 1, resetsAt: null },
    ];
    const limits = quotaLimits(quotas, { anthropic: 1, google: 2 }, now);
    assert.deepEqual(Object.keys(limits).sort(), ["anthropic/*fable*", "openai/*"]);
    assert.equal(limitFor("anthropic/claude-Fable-5", limits).until, now + DAY);
    assert.equal(limitFor("anthropic/claude-opus-5", limits), null);
    assert.equal(limitFor("openai/gpt", limits).until, now + DAY);
    assert.equal(limitFor("openai-codex/gpt", limits), null);
});

test("limited candidates move last and keep their order", () => {
    const candidates = ["x/a", "y/b", "x/c", "z/d"].map((selector) => ({ selector, level: "high" }));
    const { candidates: ordered, skipped } = orderCandidates(candidates, { "x/*": { until: 5, reason: "r", seenAt: 1 } });
    assert.deepEqual(ordered.map((candidate) => candidate.selector), ["y/b", "z/d", "x/a", "x/c"]);
    assert.deepEqual(skipped, [{ selector: "x/a", until: 5, reason: "r" }, { selector: "x/c", until: 5, reason: "r" }]);
});

function rowsOf(count, model, status, extra = {}) {
    return Array.from({ length: count }, () => ({ ts: new Date(now - DAY).toISOString(), category: "coding", provider: "claude", model, status, limitHit: false, durationMs: 1000, costUsd: 0.5, abandoned: [], ...extra }));
}

const cfg = { categories: { coding: { primary: { provider: "claude", model: "a" }, fallback: { provider: "claude", model: "b" } }, empty: { primary: null, fallback: null } } };
const mapProvider = (provider) => (provider === "claude" ? "anthropic" : provider);
const healthOf = (rows, limits = {}) => buildRouteHealth({ cfg, rows, limits, mapProvider, now }).coding;

test("route health counts abandoned models, skips stopped and old rows", () => {
    const rows = [
        ...rowsOf(2, "a", "ok"),
        ...rowsOf(1, "a", "stopped"),
        ...rowsOf(1, "a", "ok", { ts: new Date(now - 40 * DAY).toISOString() }),
        ...rowsOf(1, "b", "ok", { durationMs: 4000, abandoned: [{ selector: "anthropic/a", limitHit: true }] }),
    ];
    const health = healthOf(rows, { "anthropic/a": { until: now + HOUR, reason: "limit", seenAt: now } });
    assert.deepEqual(health.primary, { selector: "anthropic/a", runs: 3, ok: 2, failed: 1, limited: 1, p50Ms: 1000, avgCostUsd: 0.5 });
    assert.deepEqual(health.fallback, { selector: "anthropic/b", runs: 1, ok: 1, failed: 0, limited: 0, p50Ms: 4000, avgCostUsd: 0.5 });
    assert.deepEqual(health.limited, [{ selector: "anthropic/a", until: now + HOUR, reason: "limit" }]);
    assert.equal(health.suggestion, null);
    assert.deepEqual(buildRouteHealth({ cfg, rows, limits: {}, mapProvider, now }).empty, { primary: null, fallback: null, limited: [], suggestion: null });
});

test("a swap is suggested only with enough runs and a clear reason", () => {
    const bad = [...rowsOf(16, "a", "ok"), ...rowsOf(4, "a", "error"), ...rowsOf(20, "b", "ok")];
    assert.equal(healthOf(bad).suggestion.kind, "swap");
    assert.match(healthOf(bad).suggestion.reason, /anthropic\/b finished 20 of 20 runs, while anthropic\/a finished 16 of 20 runs/);
    assert.equal(healthOf([...rowsOf(1, "a", "ok"), ...rowsOf(3, "a", "error"), ...rowsOf(9, "b", "ok")]).suggestion, null);
    assert.equal(healthOf([...rowsOf(18, "a", "ok"), ...rowsOf(2, "a", "error"), ...rowsOf(20, "b", "ok")]).suggestion, null);
    const limited = [...rowsOf(37, "a", "ok"), ...rowsOf(3, "a", "error", { limitHit: true }), ...rowsOf(5, "b", "ok")];
    assert.match(healthOf(limited).suggestion.reason, /hit its usage limit 3 times/);
    assert.equal(healthOf(limited.map((row) => ({ ...row, ts: new Date(now - 10 * DAY).toISOString() }))).suggestion, null);
});

test("a limit on a provider's default model is shown for its route and can be cleared", () => {
    const routes = { categories: { design: { primary: { provider: "mock", model: "" }, fallback: { provider: "mock", model: "b" } } } };
    const read = () => buildRouteHealth({ cfg: routes, rows: [], limits: activeLimits() }).design.limited.map((entry) => entry.selector);
    markLimited("mock/", { until: Date.now() + HOUR, reason: "limit" });
    assert.deepEqual(read(), ["mock/"]);
    assert.equal(clearLimited("mock/"), true);
    assert.deepEqual(read(), []);
});
