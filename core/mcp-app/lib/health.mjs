import path from "node:path";
import { routeSelector } from "./agents.mjs";
import { readJson, stateDir, withLock, writeJsonAtomic } from "./files.mjs";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const DEFAULT_LIMIT_MS = 15 * MINUTE;
const LONGEST_LIMIT_MS = 35 * DAY;
const STATS_WINDOW_MS = 30 * DAY;
const LIMIT_WINDOW_MS = 7 * DAY;
const KEEP_ROUTE_MS = 14 * DAY;
const SWAP_MIN_RUNS = 5;
const SWAP_MIN_POINTS = 15;
const SWAP_MIN_LIMITS = 3;
const LIMIT_ERROR = new RegExp(
    [
        "(?:^|\\b(?:https?(?:/[\\d.]+)?|status(?:[ _-]?code)?|code|failed:|error:)[\"']?\\s*[:=(]*\\s*[\"']?)429\\b(?!:\\d|\\s*(?:ms|s|tokens|bytes|lines)\\b)",
        "(?<![\\w/.-])rate[ _-]?limit(?!er|s?\\.\\w|s?/)",
        "(?<![\\w/.-])(?:usage|spending)[ _-]?limit(?!s?\\.\\w|s?/)",
        "\\b(?:session|hourly|daily|weekly|monthly|\\d+[- ]?h(?:our)?) limit (?:has been |was )?(?:reached|exceeded|hit)\\b",
        "\\b(?:hit|reached|exceeded) your (?!(?:context|token|output|file)\\b)(?:[\\w-]+ ){0,2}limit",
        "too many requests",
        "insufficient[ _]quota",
        "exceeded your (?:\\w+ ){0,3}quota",
        "quota[ _]exhausted",
        "quota exceeded for (?:quota )?(?:metric|model|requests)",
        "(?:usage|api|request|token|model|plan|current) quota",
        "quota (?:will )?resets?",
        "credit balance",
        "out of (?:tokens|credits)",
        "resource[ _]exhausted",
    ].join("|"),
    "i",
);
const LIMIT_HIT = /\blimit (?:has been |was )?(?:reached|exceeded|hit)|\b(?:hit|reached|exceeded) (?:your|the) [^.;\n]{0,40}?(?:limit|quota)|quota exceeded/i;
const UNIT = "(?:weeks?|w|days?|d|hours?|hrs?|h|milliseconds?|ms|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])";
const DURATION = new RegExp(`(?:again|retry|resets?|available|wait)\\D{0,40}?((?:\\d+(?:\\.\\d+)?\\s*${UNIT}[\\s,]*(?:and\\s+)?)+)`, "gi");
const DURATION_PART = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNIT})`, "gi");
const HEADER_MS = /retry-after-ms["']?\s*[:=]\s*["']?(\d+)/gi;
const HEADER_SECONDS = /retry-after["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)/gi;
const EPOCH = /(?:limit reached\||resets?(?:[ _-]?at)?\D{0,4})(\d{13}|\d{10})(?!\d)/gi;
const ISO_TIME = /(?:resets?|again|until|available)\D{0,12}(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)\s*(Z|UTC|GMT|[+-]\d\d:?\d\d)?/gi;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const CLOCK = new RegExp(`(?:resets?|again|until|available)\\s+(?:at\\s+|on\\s+)?(?:(${MONTHS.join("|")})[a-z]*\\.?\\s+(\\d{1,2})(?:,|\\s+at)?\\s+(?:at\\s+)?)?(\\d{1,2})(?::(\\d\\d))?\\s*([ap]m)?(?![\\w:-])(?:\\s*\\(?(UTC|GMT|[A-Z][A-Za-z_]+\\/[A-Za-z_/]+)\\)?)?`, "gi");

const healthFile = () => path.join(stateDir(), "route-health.json");

export function isLimitError(text) {
    return LIMIT_ERROR.test(String(text || ""));
}

function unitLength(unit) {
    const name = unit.toLowerCase();
    if (name === "ms" || name.startsWith("milli"))
        return 1;

    return { w: 7 * DAY, d: DAY, h: HOUR, m: MINUTE, s: SECOND }[name[0]];
}

function durationLength(text) {
    return [...text.matchAll(DURATION_PART)].reduce((total, [, amount, unit]) => total + Number(amount) * unitLength(unit), 0);
}

function zoneOffset(time, zone) {
    if (!zone)
        return -new Date(time).getTimezoneOffset() * MINUTE;

    try {
        const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(time);
        const read = (type) => Number(parts.find((part) => part.type === type).value);
        return Date.UTC(read("year"), read("month") - 1, read("day"), read("hour"), read("minute")) - Math.floor(time / MINUTE) * MINUTE;
    } catch {
        return zoneOffset(time, "");
    }
}

function clockTime([, month, day, hourText, minute, half, zone], now) {
    const hour = half ? (Number(hourText) % 12) + (half.toLowerCase() === "pm" ? 12 : 0) : Number(hourText);
    if ((!half && !minute) || hour > 23 || Number(minute || 0) > 59)
        return 0;

    const today = new Date(now + zoneOffset(now, zone));
    const wall = (year, monthIndex, date) => {
        const time = Date.UTC(year, monthIndex, date, hour, Number(minute || 0));
        return time - zoneOffset(time - zoneOffset(time, zone), zone);
    };
    if (month) {
        const monthIndex = MONTHS.indexOf(month.toLowerCase());
        const time = wall(today.getUTCFullYear(), monthIndex, Number(day));
        return time > now ? time : wall(today.getUTCFullYear() + 1, monthIndex, Number(day));
    }

    const time = wall(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    return time > now ? time : wall(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1);
}

function isoTime([, date, time, zone]) {
    const suffix = !zone || /^[+-]/.test(zone) ? zone || "" : "Z";
    return Date.parse(`${date}T${time}${suffix}`) || 0;
}

function resetOfHitLimit(source, resets) {
    const hit = LIMIT_HIT.exec(source);
    if (!hit)
        return [];

    const after = hit.index + hit[0].length;
    const other = source.slice(after).search(/\blimit/i);
    const end = other < 0 ? source.length : after + other;
    return resets.filter((reset) => reset.index >= hit.index && reset.index < end);
}

export function parseLimitReset(text, now = Date.now()) {
    const source = String(text || "");
    const find = (pattern, timeOf) => [...source.matchAll(pattern)].map((match) => ({ index: match.index, time: timeOf(match) }));
    const resets = [
        ...find(HEADER_MS, (match) => now + Number(match[1])),
        ...find(HEADER_SECONDS, (match) => now + Number(match[1]) * SECOND),
        ...find(DURATION, (match) => now + durationLength(match[1])),
        ...find(EPOCH, (match) => Number(match[1].padEnd(13, "0"))),
        ...find(ISO_TIME, isoTime),
        ...find(CLOCK, (match) => clockTime(match, now)),
    ].filter(({ time }) => time > now && time <= now + LONGEST_LIMIT_MS);
    const own = resetOfHitLimit(source, resets);
    const times = (own.length ? own : resets).map((reset) => reset.time);
    return times.length ? Math.round(Math.min(...times)) : 0;
}

function readHealth(now) {
    const stored = readJson(healthFile(), null);
    const isActive = ([, entry]) => entry?.until > now;
    return { limits: Object.fromEntries(Object.entries(stored?.limits || {}).filter(isActive)), dismissed: Object.fromEntries(Object.entries(stored?.dismissed || {}).filter(isActive)) };
}

function writeHealth(limits, dismissed) {
    writeJsonAtomic(healthFile(), { version: 1, limits, dismissed });
}

export function activeLimits(now = Date.now()) {
    return readHealth(now).limits;
}

export function markLimited(selector, { until = 0, reason = "", now = Date.now() } = {}) {
    withLock(healthFile(), () => {
        const { limits, dismissed } = readHealth(now);
        const end = until || Math.max(now + DEFAULT_LIMIT_MS, limits[selector]?.until || 0);
        limits[selector] = { until: end, reason: String(reason).slice(0, 400), seenAt: now };
        writeHealth(limits, dismissed);
    });
}

function limitKeys(selector, limits) {
    const slash = selector.indexOf("/");
    const model = selector.slice(slash + 1).toLowerCase();
    const prefix = `${selector.slice(0, slash)}/*`;
    const families = Object.keys(limits).filter((pattern) => pattern.startsWith(prefix) && pattern.length > prefix.length && model.includes(pattern.slice(prefix.length, -1)));
    return [selector, ...families, prefix].filter((key) => limits[key]);
}

export function clearLimited(selector, { before = 0 } = {}) {
    const clearedKeys = (limits) => {
        if (!before)
            return limitKeys(selector, limits);

        return limits[selector]?.seenAt < before ? [selector] : [];
    };
    if (!clearedKeys(activeLimits()).length)
        return false;

    return withLock(healthFile(), () => {
        const { limits, dismissed } = readHealth(Date.now());
        const keys = clearedKeys(limits);
        for (const key of keys) {
            if (limits[key].source === "quota")
                dismissed[key] = { until: limits[key].until };

            delete limits[key];
        }

        if (keys.length)
            writeHealth(limits, dismissed);

        return keys.length > 0;
    });
}

export function replaceQuotaLimits(patterns, now = Date.now()) {
    const isQuota = ([, limit]) => limit.source === "quota";
    const wantedLimits = (dismissed) => Object.entries(patterns).filter(([pattern, { until }]) => until > now && !(until < dismissed[pattern]?.until + MINUTE));
    const isCurrent = ({ limits, dismissed }) => {
        const wanted = wantedLimits(dismissed);
        const same = wanted.every(([pattern, limit]) => limits[pattern]?.reason === limit.reason && Math.abs(limits[pattern].until - limit.until) < MINUTE);
        return same && Object.entries(limits).filter(isQuota).length === wanted.length;
    };
    if (isCurrent(readHealth(now)))
        return;

    withLock(healthFile(), () => {
        const health = readHealth(now);
        if (isCurrent(health))
            return;

        const observed = Object.entries(health.limits).filter((entry) => !isQuota(entry));
        const quota = wantedLimits(health.dismissed).map(([pattern, { until, reason }]) => [pattern, { until, reason, seenAt: health.limits[pattern]?.seenAt || now, source: "quota" }]);
        writeHealth(Object.fromEntries([...observed, ...quota]), health.dismissed);
    });
}

function quotaPattern(provider, limitId) {
    const parts = String(limitId || "").split(":");
    const family = parts[0] === provider ? parts[2] : parts[1];
    return family ? `${provider}/*${family.toLowerCase()}*` : `${provider}/*`;
}

export function quotaLimits(quotas, accountCounts, now = Date.now()) {
    const limits = {};
    for (const quota of quotas) {
        const until = quota.resetsAt ? new Date(quota.resetsAt).getTime() : 0;
        if (quota.usedFraction < 1 || !(until > now) || accountCounts?.[quota.provider] > 1)
            continue;

        const pattern = quotaPattern(quota.provider, quota.limitId);
        if (until > (limits[pattern]?.until || 0))
            limits[pattern] = { until, reason: `${quota.label || quota.limitId} is used up` };
    }

    return limits;
}

export function limitFor(selector, limits) {
    return selector && limits ? limits[limitKeys(selector, limits)[0]] || null : null;
}

export function orderCandidates(candidates, limits) {
    const open = [];
    const limited = [];
    const skipped = [];
    for (const candidate of candidates) {
        const limit = limitFor(candidate.selector, limits);
        if (limit) {
            limited.push(candidate);
            skipped.push({ selector: candidate.selector, until: limit.until, reason: limit.reason });
        } else
            open.push(candidate);
    }

    return { candidates: [...open, ...limited], skipped };
}

function median(values) {
    if (!values.length)
        return null;

    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function modelStats(selector, rows, now) {
    const stats = { selector, runs: 0, ok: 0, failed: 0, limited: 0, p50Ms: null, avgCostUsd: null };
    const durations = [];
    const costs = [];
    let recentLimits = 0;
    const countLimit = (time) => {
        stats.limited++;
        if (time >= now - LIMIT_WINDOW_MS)
            recentLimits++;
    };
    for (const row of rows) {
        for (const left of row.abandoned.filter((item) => item.selector === selector)) {
            stats.runs++;
            stats.failed++;
            if (left.limitHit)
                countLimit(row.time);
        }

        if (row.selector !== selector)
            continue;

        stats.runs++;
        if (Number.isFinite(row.costUsd))
            costs.push(row.costUsd);

        if (row.ok) {
            stats.ok++;
            if (row.durationMs > 0)
                durations.push(row.durationMs);
        } else {
            stats.failed++;
            if (row.limitHit)
                countLimit(row.time);
        }
    }

    stats.p50Ms = median(durations);
    if (costs.length)
        stats.avgCostUsd = costs.reduce((total, cost) => total + cost, 0) / costs.length;

    return { stats, recentLimits };
}

function suggestSwap(primary, fallback) {
    if (primary.stats.runs < SWAP_MIN_RUNS || fallback.stats.runs < SWAP_MIN_RUNS)
        return null;

    const lead = (fallback.stats.ok * primary.stats.runs - primary.stats.ok * fallback.stats.runs) * 100;
    const runs = primary.stats.runs * fallback.stats.runs;
    const describe = ({ stats }) => `${stats.selector} finished ${stats.ok} of ${stats.runs} runs`;
    if (lead >= SWAP_MIN_POINTS * runs)
        return { kind: "swap", reason: `In the last 30 days ${describe(fallback)}, while ${describe(primary)}.` };

    if (lead >= 0 && primary.recentLimits >= SWAP_MIN_LIMITS)
        return { kind: "swap", reason: `${primary.stats.selector} hit its usage limit ${primary.recentLimits} times in the last 7 days, and in the last 30 days ${describe(fallback)}, while ${describe(primary)}.` };

    return null;
}

function limitSelector(route, defaults, mapProvider) {
    return routeSelector(route, defaults, mapProvider) || (route?.provider ? `${mapProvider(route.provider)}/` : "");
}

export function buildRouteHealth({ cfg, rows, limits, mapProvider = (provider) => provider, now = Date.now() }) {
    const providers = new Map();
    const mapOnce = (provider) => {
        if (!providers.has(provider))
            providers.set(provider, mapProvider(provider));

        return providers.get(provider);
    };
    const defaults = cfg.ompDefaults || {};
    const recent = new Map();
    for (const row of rows) {
        const time = new Date(row.ts).getTime();
        if (row.status === "stopped" || !(time >= now - STATS_WINDOW_MS))
            continue;

        if (!recent.has(row.category))
            recent.set(row.category, []);

        recent.get(row.category).push({ time, selector: routeSelector(row, {}, mapOnce), ok: row.status === "ok", limitHit: row.limitHit === true, durationMs: row.durationMs, costUsd: row.costUsd, abandoned: row.abandoned || [] });
    }

    const health = {};
    for (const [id, category] of Object.entries(cfg.categories || {})) {
        const primarySelector = routeSelector(category?.primary, defaults, mapOnce);
        const fallbackSelector = routeSelector(category?.fallback, defaults, mapOnce);
        const selectors = [...new Set([category?.primary, category?.fallback].map((route) => limitSelector(route, defaults, mapOnce)))].filter(Boolean);
        const own = recent.get(id) || [];
        const primary = primarySelector ? modelStats(primarySelector, own, now) : null;
        const fallback = fallbackSelector && fallbackSelector !== primarySelector ? modelStats(fallbackSelector, own, now) : null;
        const limited = orderCandidates(selectors.map((selector) => ({ selector })), limits).skipped.filter((entry) => entry.until > now);
        const kept = now - Date.parse(category?.suggestionKeptAt) < KEEP_ROUTE_MS;
        health[id] = { primary: primary?.stats || null, fallback: fallback?.stats || null, limited, suggestion: primary && fallback && !kept ? suggestSwap(primary, fallback) : null };
    }

    return health;
}
