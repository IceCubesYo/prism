// AI Orchestrator hub: persistent state (config + secrets), built-in Vault wiring, shareable bundle export.
// Cross-platform, zero hardcoded user paths. NOTE: stdout is the JSON-RPC channel — never print to it.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { keepCopy, readJsonState, stateDir, withLock, writeFileAtomic, writeJsonAtomic, writeTextIfChanged } from './files.mjs';
import { normalizeVaultConfig } from './projects.mjs';
export { registerProjectVault } from './projects.mjs';
import { mapProviderToOmp } from './agents.mjs';
import { ompSubagentUsageRows } from './omp-runs.mjs';
import { MCP_GALLERY, normalizeMcp, normalizeMcps, checkMcpHealth, probeMcpHealth, readMcpCache, resolveMcpsForTask, toAttachedMcps, mcpSecretKey, ENV_KEY_RE, MCP_ID_RE } from './mcps.mjs';
import { BROWSER_NOTE, compareWithOmp, ompStateOf, scanLocalMcps, updateOmpMcpFile, usersEnv } from './omp-servers.mjs';
import { readOmpServers } from './omp-names.mjs';
export { MCP_GALLERY, MCP_ID_RE, ENV_KEY_RE, normalizeMcp, probeMcpHealth, resolveMcpsForTask } from './mcps.mjs';
import { readOmpModels } from './omp.mjs';

export const PROVIDER_IDS = ['claude', 'openai', 'gemini', 'custom'];
export const OMP_PROVIDER_RE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/i;
export const EFFORTS = ['fast', 'balanced', 'deep'];
export const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;
export const CATEGORY_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const log = (...a) => console.error('[ai-hub:store]', ...a);

// ------------------------------------------------------------------- paths

export const configPath = () => path.join(stateDir(), 'config.json');
export const secretsPath = () => path.join(stateDir(), 'secrets.json');
export const AUTH_TYPES = ['subscription', 'api_key', 'antigravity'];

export function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// ----------------------------------------------------------------- defaults

/** Legacy v2 Gemini CLI default profile (kept for migrated configs). */
const LEGACY_GEMINI_DEFAULT = { name: 'default', label: 'Gemini (Default)', authType: 'subscription', configDir: null, defaultModel: '', baseUrl: null };
const defaultKey = (id) => DEFAULT_PROFILES[id].name;
const ALL = ['claude', 'openai', 'gemini', 'custom'];
export const CATEGORY_GROUPS = ['engineering', 'analysis', 'research', 'creative', 'automation', 'custom'];
export const DEFAULT_SETTINGS = { defaultConcurrency: 4, defaultTimeoutSeconds: 600, defaultPermissionMode: 'bypassPermissions', defaultEffort: 'balanced', autoFallback: false, logUsage: true, strictMcpScoping: true };

const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
/** Validate/clamp global settings; unknown keys dropped, missing keys fall back to `base`. */
export function normalizeSettings(s, base = DEFAULT_SETTINGS) {
  const x = s && typeof s === 'object' ? s : {};
  return {
    defaultConcurrency: x.defaultConcurrency === undefined ? base.defaultConcurrency : clampInt(x.defaultConcurrency, 1, 8, base.defaultConcurrency),
    defaultTimeoutSeconds: x.defaultTimeoutSeconds === undefined ? base.defaultTimeoutSeconds : clampInt(x.defaultTimeoutSeconds, 30, 3600, base.defaultTimeoutSeconds),
    defaultPermissionMode: typeof x.defaultPermissionMode === 'string' && /^[A-Za-z][A-Za-z0-9_-]{1,39}$/.test(x.defaultPermissionMode) ? x.defaultPermissionMode : base.defaultPermissionMode,
    defaultEffort: EFFORTS.includes(x.defaultEffort) ? x.defaultEffort : (base.defaultEffort ?? 'balanced'),
    autoFallback: typeof x.autoFallback === 'boolean' ? x.autoFallback : base.autoFallback,
    logUsage: typeof x.logUsage === 'boolean' ? x.logUsage : base.logUsage,
    strictMcpScoping: typeof x.strictMcpScoping === 'boolean' ? x.strictMcpScoping : (base.strictMcpScoping ?? true),
  };
}

export const DEFAULT_PROFILES = {
  claude: { name: 'default', label: 'Claude Subscription (Default)', authType: 'subscription', configDir: null, defaultModel: '', baseUrl: null },
  openai: { name: 'default', label: 'ChatGPT / Codex (Default)', authType: 'subscription', configDir: null, defaultModel: '', baseUrl: null },
  gemini: { name: 'current', label: 'Antigravity AI', authType: 'antigravity', configDir: null, defaultModel: '', baseUrl: null },
  custom: { name: 'default', label: 'OpenRouter / Custom API', authType: 'api_key', configDir: null, defaultModel: '', baseUrl: 'https://openrouter.ai/api/v1' },
};

// [id, group, label, description, effort, systemHint]
const BUILTIN_ROWS = [
  ['coding', 'engineering', 'Coding & Implementation', 'Implementing features, refactoring, writing scripts', 'balanced', 'Write minimal, correct, idiomatic code that matches the surrounding style. Read neighbouring files first, avoid unrelated changes, and verify by running tests or the build.'],
  ['debugging', 'engineering', 'Debugging & Root Cause', 'Reproducing bugs, reading stack traces, finding the root cause', 'deep', 'Reproduce first, then isolate the root cause with evidence (logs, traces, bisecting). Fix the cause not the symptom, and explain why the bug happened.'],
  ['architecture', 'engineering', 'Architecture & System Design', 'System design, trade-offs, module boundaries, migrations', 'deep', 'Lay out options with explicit trade-offs, constraints and failure modes. Recommend one design, keep it as simple as the requirements allow, and note migration steps.'],
  ['frontend', 'engineering', 'Frontend & UI/UX', 'UI components, CSS, accessibility, responsive layouts', 'balanced', 'Build accessible, responsive UI that follows the existing design system. Keep state simple, avoid layout shift, and check keyboard and contrast behaviour.'],
  ['testing', 'engineering', 'Testing & QA', 'Unit/integration tests, fixtures, coverage, test failures', 'balanced', 'Write deterministic, focused tests covering happy path, edge cases and regressions. Match the existing test framework and never weaken assertions to make tests pass.'],
  ['devops', 'engineering', 'DevOps, Shell & Infra', 'CI/CD, Docker, shell scripts, deployment, infrastructure', 'balanced', 'Prefer idempotent, least-privilege, reproducible setups. Quote shell variables, never hardcode secrets or user paths, and explain destructive commands before running them.'],
  ['review', 'analysis', 'Code Review & Audit', 'Reviewing diffs and pull requests, quality audits', 'deep', 'Review for correctness, security, edge cases and maintainability. Report findings by severity with file:line references and concrete fixes; skip pure style nits.'],
  ['security', 'analysis', 'Security & Reverse Engineering', 'Vulnerability analysis, threat modelling, reverse engineering', 'deep', 'Work only on authorised targets. Identify vulnerabilities with impact and exploitability, propose mitigations, and never include live credentials in output.'],
  ['data', 'analysis', 'Data, SQL & Math', 'SQL queries, data analysis, statistics, mathematical reasoning', 'deep', 'Show the reasoning step by step, state assumptions, and sanity-check results. Prefer set-based SQL, mention index and null pitfalls, and give exact numbers.'],
  ['performance', 'analysis', 'Performance & Optimization', 'Profiling, latency, memory, algorithmic complexity', 'deep', 'Measure before optimising. Identify the bottleneck with data, estimate the gain, change one thing at a time, and re-measure to confirm the improvement.'],
  ['reading', 'research', 'Reading & Codebase Mapping', 'Reading large files, mapping a codebase, locating code', 'fast', 'Read broadly and report concisely: key files, entry points, data flow and open questions. Quote paths and line numbers; do not modify anything.'],
  ['research', 'research', 'Deep Research & Synthesis', 'Multi-source research, comparisons, literature and docs', 'balanced', 'Gather multiple sources, compare them, and separate facts from speculation. Cite sources, flag uncertainty, and finish with a clear synthesis.'],
  ['summarization', 'research', 'Quick Summaries & Triage', 'Summaries, TL;DRs, log and ticket triage', 'fast', 'Summarise in a few tight bullets: what happened, what matters, what to do next. No filler and no new facts.'],
  ['art', 'creative', 'Art & Image Generation', 'Image generation, concept art, icons, visual assets', 'balanced', 'Produce the requested image or asset with a precise prompt: subject, style, composition, lighting and aspect ratio. Save outputs to a clearly named file.'],
  ['design', 'creative', 'Visual Design & Diagrams', 'Visual design, mockups, diagrams, SVG, branding', 'balanced', 'Deliver clean, consistent visual design with a clear hierarchy. Prefer text-based diagrams (Mermaid/SVG) that can live in the repo.'],
  ['writing', 'creative', 'Writing, Docs & READMEs', 'Documentation, READMEs, prose, notes and explanations', 'balanced', 'Write clear, structured, accurate documentation for the intended reader. Lead with the point, use concrete examples, and keep the tone plain.'],
  ['brainstorming', 'creative', 'Brainstorming & Ideation', 'Idea generation, naming, product concepts, alternatives', 'balanced', 'Generate a diverse set of distinct ideas first, then group and rank the best few with a one-line rationale each.'],
  ['automation', 'automation', 'Agents, Workflows & Scripts', 'Agent workflows, scripting, batch jobs, integrations', 'balanced', 'Build robust, resumable automation: validate inputs, handle failures and retries, log progress, and keep each step idempotent.'],
  ['translation', 'automation', 'Translation & Formatting', 'Translation, localisation, format conversion, cleanup', 'fast', 'Preserve meaning, tone and structure exactly. Keep code, identifiers and placeholders untouched and output only the converted result.'],
  ['reversing', 'analysis', 'Reverse Engineering', 'Tern Disassembler (IDA Pro / Ghidra / Binary Ninja / Static), decompilation, xrefs, structs & binary analysis', 'deep', 'Use Tern Disassembler and OMP\'s built-in binary-analysis tools (read analysis selectors + eval dsm namespace backed by IDA Pro / Ghidra / Binary Ninja / Static) to verify addresses, pseudocode, xrefs, and struct layouts directly. Record verified offsets and findings in the Vault.'],
  ['3d', 'creative', '3D Modeling & Blender', 'Blender scenes, meshes, materials, shaders, spatial assets', 'balanced', 'Use attached 3D/Blender MCP tools to inspect scene hierarchy before mutating geometry or materials.'],
  ['general', 'automation', 'General / Fallback', 'Default fallback for any other task', 'fast', 'Answer directly and concisely. If the task clearly belongs to a specialised area, say so and proceed with best effort.'],
];

function builtinCategories() {
  const out = {};
  for (const [id, group, label, description, effort, systemHint] of BUILTIN_ROWS) {
    out[id] = { label, group, description, primary: null, fallback: null, allowedProviders: [...ALL], effort, systemHint, builtin: true };
  }
  return out;
}

export function defaultConfig() {
  const providers = {};
  for (const id of PROVIDER_IDS) {
    const k = defaultKey(id);
    providers[id] = { enabled: id === 'claude' || id === 'gemini', activeProfile: k, profiles: { [k]: { ...DEFAULT_PROFILES[id] } } };
  }
  return { version: 5.2, v2_1_migrated: true, v3_0_migrated: true, v3_5_migrated: true, v4_0_migrated: true, v4_1_migrated: true, v5_2_migrated: true, vault: { rootPath: '', activeProject: 'general', projects: {} }, settings: { ...DEFAULT_SETTINGS }, ompDefaults: {}, providers, categories: builtinCategories(), mcps: {}, notes: [] };
}

const str = (v, d = '') => (typeof v === 'string' ? v : d);
const SHORT_MODEL_PROVIDERS = new Set(['claude', 'anthropic', 'gemini', 'google', 'antigravity-cli']);
const SHORT_MODELS = new Set(['sonnet', 'opus', 'haiku', 'pro', 'flash', 'flash_lite', 'image-generator', 'Gemini Neon (XHigh)']);
export const sameModel = (a, b) => a?.provider === b?.provider && (a?.model || '') === (b?.model || '');
export const isShortRoute = (r) => !!r && SHORT_MODEL_PROVIDERS.has(r.provider) && SHORT_MODELS.has(r.model);
const hasShortRoutes = (cfg) => Object.values(cfg.categories || {}).some((c) => isShortRoute(c?.primary) || isShortRoute(c?.fallback));
function normRoute(r, fallbackRoute) {
  if (r === null || isShortRoute(r)) return null;
  if (!r || typeof r !== 'object' || typeof r.provider !== 'string' || !OMP_PROVIDER_RE.test(r.provider)) return fallbackRoute ?? null;
  return { provider: r.provider, profile: str(r.profile), model: str(r.model) };
}

// ------------------------------------------------------- persistent notes (v3.7)

export const NOTE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const NOTE_SCOPE_RE = /^(global|[a-z0-9][a-z0-9_-]{0,31})$/;

export function freeNoteId(notes, wanted) {
    let id = wanted;
    for (let suffix = 2; notes.some((note) => note.id === id); suffix++) {
        id = `${wanted.slice(0, 44)}-${suffix}`;
    }

    return id;
}

export function noteSlug(title) {
  const s = String(title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
  return s || 'note';
}

/** Validate one note; returns null if unusable. */
export function normalizeNote(n, forcedId) {
  if (!n || typeof n !== 'object') return null;
  const id = str(forcedId ?? n.id).trim();
  if (!NOTE_ID_RE.test(id)) return null;
  const scope = str(n.scope, 'global').trim() || 'global';
  return {
    id,
    title: str(n.title).trim().slice(0, 80) || id,
    scope: NOTE_SCOPE_RE.test(scope) ? scope : 'global',
    content: str(n.content).slice(0, 64000),
    enabled: n.enabled !== false,
    updatedAt: Number.isFinite(Date.parse(str(n.updatedAt))) ? new Date(n.updatedAt).toISOString() : new Date().toISOString(),
  };
}

export function normalizeNotes(raw) {
  const out = [];
  const seen = new Set();
  for (const n of Array.isArray(raw) ? raw : []) {
    const note = normalizeNote(n);
    if (note && !seen.has(note.id)) { seen.add(note.id); out.push(note); }
  }
  return out;
}

/** Create or update a note (id generated from the title when omitted). Returns the saved note. */
export function upsertNote(input) {
  const i = input && typeof input === 'object' ? input : {};
  if (!str(i.title).trim() && !str(i.id).trim()) throw new Error('Note title is required');
  if (!str(i.content).trim()) throw new Error('Note content is required');
  if (str(i.id).trim() && !NOTE_ID_RE.test(str(i.id).trim())) throw new Error('Note id must match /^[a-z0-9][a-z0-9_-]{0,47}$/');
  if (i.scope !== undefined && !NOTE_SCOPE_RE.test(str(i.scope).trim())) throw new Error('Note scope must be "global" or a category id');
  const given = Object.fromEntries(Object.entries(i).filter(([, value]) => value !== undefined));
  let saved;
  updateConfig((cfg) => {
    const id = str(i.id).trim() || freeNoteId(cfg.notes, noteSlug(i.title));
    const prev = cfg.notes.find((n) => n.id === id);
    saved = normalizeNote({ ...(prev || {}), ...given, id, updatedAt: new Date().toISOString() });
    if (!saved) throw new Error('Invalid note');
    cfg.notes = prev ? cfg.notes.map((n) => (n.id === id ? saved : n)) : [...cfg.notes, saved];
  });
  return saved;
}

export function deleteNote(id) {
  let found = false;
  updateConfig((cfg) => { const n = (cfg.notes || []).filter((x) => x.id !== id); found = n.length !== (cfg.notes || []).length; cfg.notes = n; });
  if (!found) throw new Error(`Note "${id}" not found`);
}

export function setNoteEnabled(id, enabled) {
  let found = false;
  updateConfig((cfg) => { for (const n of cfg.notes || []) if (n.id === id) { n.enabled = !!enabled; n.updatedAt = new Date().toISOString(); found = true; } });
  if (!found) throw new Error(`Note "${id}" not found`);
}

/** Write enabled notes to `<state>/PERSISTENT-NOTES.md` (global, never inside a project vault). Never throws; returns the file path or null. */
export function mirrorNotesToVault(config) {
  try {
    const cfg = config && typeof config === 'object' ? config : loadConfig();
    const enabled = (cfg.notes || []).filter((n) => n.enabled !== false && str(n.content).trim());
    const scopes = ['global', ...[...new Set(enabled.map((n) => n.scope).filter((s) => s !== 'global'))].sort()];
    const lines = ['---', 'title: Persistent Session Notes', 'type: active-context', `updated: ${new Date().toISOString()}`, 'tags: [system/notes, orchestrator]', '---', '', '# Persistent Session Notes', '', '> Managed by Prism (Notes tab). Edits here are overwritten.', ''];
    if (!enabled.length) lines.push('_No enabled notes._', '');
    for (const s of scopes) {
      const group = enabled.filter((n) => n.scope === s);
      if (!group.length) continue;
      lines.push(`## ${s === 'global' ? 'Global' : `Category: ${s}`}`, '');
      for (const n of group) lines.push(`### ${n.title}`, `<!-- id: ${n.id} -->`, '', n.content.trim(), '');
    }
    const file = path.join(stateDir(), 'PERSISTENT-NOTES.md');
    writeFileAtomic(file, lines.join('\n'));
    return file;
  } catch { return null; }
}

/** Repair/complete a loaded config so the rest of the code can trust its shape. */
export function normalizeConfig(raw) {
  const base = defaultConfig();
  const cfg = raw && typeof raw === 'object' ? raw : {};
  const out = { version: 5.2, ...(cfg.v2_1_migrated ? { v2_1_migrated: true } : {}), ...(cfg.v3_0_migrated ? { v3_0_migrated: true } : {}), ...(cfg.v3_5_migrated ? { v3_5_migrated: true } : {}), ...(cfg.v4_0_migrated ? { v4_0_migrated: true } : {}), ...(cfg.v4_1_migrated ? { v4_1_migrated: true } : {}), ...(cfg.v5_2_migrated ? { v5_2_migrated: true } : {}), settings: normalizeSettings(cfg.settings), vault: normalizeVaultConfig(cfg.vault), ompDefaults: {}, providers: {}, categories: {}, mcps: {} };
  if (cfg.ompDefaults && typeof cfg.ompDefaults === 'object' && !Array.isArray(cfg.ompDefaults)) {
    for (const [pk, mv] of Object.entries(cfg.ompDefaults)) {
      if (OMP_PROVIDER_RE.test(pk) && typeof mv === 'string' && mv.trim()) out.ompDefaults[pk] = mv.trim().slice(0, 128);
    }
  }
  if (cfg.migratedFrom) out.migratedFrom = cfg.migratedFrom;
  for (const id of PROVIDER_IDS) {
    const src = cfg.providers?.[id] ?? {};
    const profiles = {};
    for (const [k, p] of Object.entries(src.profiles && typeof src.profiles === 'object' ? src.profiles : {})) {
      if (!p || typeof p !== 'object' || (k !== 'default' && !NAME_RE.test(k))) continue;
      const def = DEFAULT_PROFILES[id];
      let authType = AUTH_TYPES.includes(p.authType) ? p.authType : def.authType;
      if (authType === 'antigravity' && id !== 'gemini') authType = def.authType;
      if (id === 'gemini' && k === 'default' && !AUTH_TYPES.includes(p.authType)) authType = 'subscription';
      profiles[k] = {
        name: k,
        label: str(p.label) || (k === defaultKey(id) ? def.label : k === 'default' ? LEGACY_GEMINI_DEFAULT.label : k),
        authType: id === 'custom' ? 'api_key' : authType,
        configDir: (k === 'default' || authType === 'antigravity') ? null : (typeof p.configDir === 'string' && p.configDir ? p.configDir : null),
        defaultModel: str(p.defaultModel),
        baseUrl: typeof p.baseUrl === 'string' && p.baseUrl ? p.baseUrl : null,
        ...(p.lastTest && typeof p.lastTest === 'object' ? { lastTest: { ok: !!p.lastTest.ok, message: str(p.lastTest.message), at: str(p.lastTest.at) } } : {}),
      };
    }
    // gemini may legitimately have no 'default'/'current'; every other provider always keeps 'default'.
    if (id === 'gemini' ? !Object.keys(profiles).length : !profiles.default) profiles[defaultKey(id)] = { ...DEFAULT_PROFILES[id] };
    // v3.6: Antigravity AI is always available (the plugin runs inside Antigravity): keep the built-in `current` profile.
    if (id === 'gemini') profiles.current = { ...DEFAULT_PROFILES.gemini, ...(profiles.current?.lastTest ? { lastTest: profiles.current.lastTest } : {}), authType: 'antigravity', configDir: null, label: DEFAULT_PROFILES.gemini.label, defaultModel: profiles.current?.defaultModel || DEFAULT_PROFILES.gemini.defaultModel };
    out.providers[id] = {
      enabled: id === 'gemini' ? true : (typeof src.enabled === 'boolean' ? src.enabled : base.providers[id].enabled),
      activeProfile: profiles[src.activeProfile] ? src.activeProfile : (profiles[defaultKey(id)] ? defaultKey(id) : Object.keys(profiles)[0]),
      profiles,
    };
  }
  const srcCats = cfg.categories && typeof cfg.categories === 'object' ? cfg.categories : {};
  for (const [id, c] of Object.entries({ ...base.categories, ...srcCats })) {
    if (!CATEGORY_RE.test(id) || !c || typeof c !== 'object') continue;
    const b = base.categories[id];
    const primary = normRoute(c.primary, null);
    if (!primary && !b && c.primary !== null && !isShortRoute(c.primary)) continue;
    const allowed = Array.isArray(c.allowedProviders) ? c.allowedProviders.filter((p, i, a) => PROVIDER_IDS.includes(p) && a.indexOf(p) === i) : [];
    const hint = typeof c.systemHint === 'string' ? c.systemHint.slice(0, 600) : (b?.systemHint ?? '');
    out.categories[id] = {
      label: str(c.label) || b?.label || id,
      group: CATEGORY_GROUPS.includes(c.group) ? c.group : (b?.group ?? 'custom'),
      description: str(c.description) || b?.description || '',
      primary,
      fallback: isShortRoute(c.primary) ? null : c.fallback === undefined ? (b?.fallback ?? null) : normRoute(c.fallback, null),
      allowedProviders: allowed.length ? allowed : [...(b?.allowedProviders ?? ALL)],
      effort: EFFORTS.includes(c.effort) ? c.effort : (b?.effort ?? 'balanced'),
      ...(hint ? { systemHint: hint } : {}),
      ...(Date.parse(str(c.suggestionKeptAt)) ? { suggestionKeptAt: c.suggestionKeptAt } : {}),
      builtin: !!b,
    };
  }
  // v3.5 MCP registry. The Vault is built in (not an MCP entry); normalizeMcps drops the retired obsidian-vault id.
  out.mcps = normalizeMcps(cfg.mcps);
  // v3.7 persistent session notes.
  out.notes = normalizeNotes(cfg.notes);
  return out;
}

// ----------------------------------------------------------------- config IO

const MIGRATIONS = ['v2_1_migrated', 'v3_0_migrated', 'v3_5_migrated', 'v4_0_migrated', 'v4_1_migrated', 'v5_2_migrated'];
const configBackupPath = () => `${configPath()}.bak`;
const isRecord = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const isCurrentConfig = (raw) => MIGRATIONS.every((flag) => raw[flag]) && !hasShortRoutes(raw);

function readRecord(file) {
    const { state, value, error } = readJsonState(file);
    if (state === 'ok' && !isRecord(value))
        return { state: 'unreadable', value: null, error: 'it holds no settings' };

    return { state, value, error: error.replace(/\s+/g, ' ').trim() };
}

export function configStatus() {
    const { state, error } = readRecord(configPath());
    const backup = configBackupPath();
    const backupAt = readRecord(backup).state === 'ok' ? fs.statSync(backup).mtime.toISOString() : '';
    return { state: state === 'unreadable' ? 'unreadable' : 'ok', error, path: configPath(), backupAt };
}

function assertConfigReadable() {
    const { state, error, path: file, backupAt } = configStatus();
    if (state === 'ok')
        return;

    const waysOut = backupAt ? 'Fix the file, or restore the last good copy in Prism.' : 'Fix the file, or delete it to start with default settings. Prism has no last good copy to restore.';
    throw new Error(`Prism could not read ${file} (${error}), so nothing was saved. ${waysOut}`);
}

function migrateVault(raw, vault) {
    const old = str(raw.vault?.path).trim() || path.join(stateDir(), 'vault');
    if (!vault.projects.general && fs.statSync(old, { throwIfNoEntry: false })?.isDirectory())
        vault.projects.general = { id: 'general', name: 'general', workspacePath: '', path: old, lastOpenedAt: new Date().toISOString() };
}

function migrateToOmpProviders(cfg) {
    for (const category of Object.values(cfg.categories)) {
        for (const route of [category.primary, category.fallback]) {
            if (route?.provider === 'claude')
                Object.assign(route, { provider: 'anthropic', profile: 'omp' });
        }
    }

    const reversing = cfg.categories.reversing;
    if (/IDA Pro MCP|reversing MCPs/i.test(reversing.systemHint || '')) {
        const { systemHint, description } = builtinCategories().reversing;
        Object.assign(reversing, { systemHint, description });
    }
}

function migrateConfig(raw) {
    const cfg = normalizeConfig(raw);
    if (!raw.v4_1_migrated)
        attempt('old vault lookup failed', () => migrateVault(raw, cfg.vault));

    if (!raw.v5_2_migrated)
        migrateToOmpProviders(cfg);

    for (const flag of MIGRATIONS) {
        cfg[flag] = true;
    }

    return cfg;
}

function dropRetiredOmpServer() {
    updateOmpMcpFile(({ mcpServers }) => {
        delete mcpServers['ida-pro-mcp'];
    });
}

function attempt(label, action) {
    try {
        action();
    } catch (error) {
        log(`${label}:`, error.message);
    }
}

let lastGoodConfig = '';

function keepLastGoodConfig(raw) {
    const text = `${JSON.stringify(raw, null, 2)}\n`;
    if (text === lastGoodConfig)
        return;

    writeTextIfChanged(configBackupPath(), text, { sync: true });
    lastGoodConfig = text;
}

function writeConfig(cfg) {
    assertConfigReadable();
    const previous = readRecord(configPath());
    if (previous.state === 'ok')
        writeTextIfChanged(configBackupPath(), `${JSON.stringify(previous.value, null, 2)}\n`, { sync: true });

    const next = normalizeConfig(cfg);
    writeJsonAtomic(configPath(), next, { sync: true });
    return next;
}

function createOrMigrateConfig() {
    const { state, value } = readRecord(configPath());
    if (state === 'unreadable' || (state === 'ok' && isCurrentConfig(value)))
        return loadConfig();

    const cfg = state === 'ok' ? migrateConfig(value) : normalizeConfig(defaultConfig());
    if (!value?.v3_5_migrated)
        attempt('local MCP scan failed', () => importScannedMcps(cfg));

    if (state === 'ok' && !value.v5_2_migrated && value.mcps?.['ida-pro-mcp'])
        attempt('retired MCP cleanup failed', dropRetiredOmpServer);

    return writeConfig(cfg);
}

export function loadConfig() {
    const { state, value } = readRecord(configPath());
    if (state === 'ok' && isCurrentConfig(value)) {
        attempt('could not keep a copy of the settings', () => keepLastGoodConfig(value));
        return normalizeConfig(value);
    }

    if (state === 'unreadable') {
        const backup = readRecord(configBackupPath());
        return backup.state === 'ok' ? migrateConfig(backup.value) : normalizeConfig(defaultConfig());
    }

    try {
        return withLock(configPath(), createOrMigrateConfig);
    } catch (error) {
        log('could not save the settings file:', error.message);
        return value ? migrateConfig(value) : normalizeConfig(defaultConfig());
    }
}

/** Scan local client configs and add unknown MCPs to `cfg.mcps` (mutates). Saves discovered secret env values. Returns `{ imported, refused }`. */
export function importScannedMcps(cfg) {
    const { found, secrets, refused } = scanLocalMcps(cfg.mcps || {});
    if (Object.keys(secrets).length) {
        updateSecrets((tokens) => {
            for (const [id, values] of Object.entries(secrets)) {
                for (const [key, value] of Object.entries(values)) {
                    tokens[mcpSecretKey(id, key)] = value;
                }
            }
        });
    }

    cfg.mcps = { ...(cfg.mcps || {}), ...found };
    return { imported: Object.keys(found), refused };
}

/** For servers the user set up in OMP, mcp.json decides: take their connection, keys and on/off into Prism's settings. */
export function adoptOmpServers() {
    attempt("could not compare the MCP servers with OMP", () => {
        const { state } = readRecord(configPath());
        const stored = readRecord(secretsPath());
        if (state !== 'ok' || stored.state === 'unreadable')
            return;

        const { mcps, tokens } = compareWithOmp(loadConfig().mcps, secretsOf(stored.value));
        if (Object.keys(tokens).length)
            updateSecrets((all) => Object.assign(all, tokens));

        if (Object.keys(mcps).length)
            updateConfig((config) => Object.assign(config.mcps, compareWithOmp(config.mcps, mcpSecretTokens()).mcps));
    });
}

export function mapSyncProvider(pid) {
  if (pid === 'claude') return 'anthropic';
  return pid === 'openai' || pid === 'gemini' ? mapProviderToOmp(pid, Object.keys(readOmpModels().byProvider)) : pid;
}

let configSavedListener = null;

export function onConfigSaved(listener) {
    configSavedListener = listener;
}

function announceSavedConfig(cfg) {
    attempt('OMP sync after saving failed', () => configSavedListener?.(cfg));
}

export function updateConfig(change) {
    let result;
    const saved = withLock(configPath(), () => {
        assertConfigReadable();
        const cfg = loadConfig();
        result = change(cfg);
        return writeConfig(cfg);
    });
    announceSavedConfig(saved);
    return result === undefined ? saved : result;
}

export function restoreConfig() {
    const restored = withLock(configPath(), () => {
        const { state, path: file, backupAt } = configStatus();
        if (state === 'ok')
            throw new Error('Your settings file is readable, so there is nothing to restore.');

        if (!backupAt)
            throw new Error(`Prism has no last good copy of ${file}. Fix the file, or delete it to start with default settings.`);

        const brokenCopy = keepCopy(file, 'unreadable');
        writeJsonAtomic(file, readRecord(configBackupPath()).value, { sync: true });
        return { backupAt, brokenCopy };
    });
    announceSavedConfig(loadConfig());
    return restored;
}

// --------------------------------------------------------------------- secrets

const secretsOf = (value) => (isRecord(value?.tokens) ? value.tokens : {});

function assertSecretsReadable(state) {
    if (state === 'unreadable')
        throw new Error(`Prism could not read the saved MCP secrets in ${secretsPath()}, so nothing was changed. Fix the file, or delete it and enter the secrets again.`);
}

function updateSecrets(change) {
    withLock(secretsPath(), () => {
        const { state, value } = readRecord(secretsPath());
        assertSecretsReadable(state);
        const tokens = { ...secretsOf(value) };
        change(tokens);
        if (!isDeepStrictEqual(tokens, secretsOf(value)))
            writeJsonAtomic(secretsPath(), { ...value, tokens }, { mode: 0o600, sync: true });
    });
}

export function maskToken(t) {
  const s = String(t ?? '');
  if (s.length < 12) return s ? '***' : null;
  return `${s.slice(0, 3)}...${s.slice(-4)}`;
}

// ---------------------------------------------------------------- MCP secrets

/** Raw tokens map for internal use (probe/sync). NEVER return this from a tool. */
export const mcpSecretTokens = () => secretsOf(readRecord(secretsPath()).value);

export function requireMcpSecretTokens() {
    const { state, value } = readRecord(secretsPath());
    assertSecretsReadable(state);
    return secretsOf(value);
}

export function setMcpSecret(id, key, value) {
    updateSecrets((tokens) => {
        if (value)
            tokens[mcpSecretKey(id, key)] = value;
        else
            delete tokens[mcpSecretKey(id, key)];
    });
}

export function deleteMcpSecrets(id) {
    updateSecrets((tokens) => {
        for (const key of Object.keys(tokens).filter((name) => name.startsWith(`mcp:${id}:`))) {
            delete tokens[key];
        }
    });
}
/** `{ ENV_KEY: { hasValue, hint } }` — masked only, never the raw value. */
export function mcpSecretEnvStatus(mcp, tokens = mcpSecretTokens()) {
  const out = {};
  for (const k of mcp.secretEnvKeys || []) { const t = tokens[mcpSecretKey(mcp.id, k)]; out[k] = { hasValue: typeof t === 'string' && !!t, hint: typeof t === 'string' && t ? maskToken(t) : null }; }
  return out;
}

/** Remember for each given server whether Prism created its entry in OMP's mcp.json. */
export function setOmpManaged(managedById) {
    const { mcps } = loadConfig();
    const changed = Object.entries(managedById).filter(([id, managed]) => mcps[id] && (mcps[id].ompManaged === true) !== managed);
    if (!changed.length)
        return;

    updateConfig((config) => {
        for (const [id, managed] of changed.filter(([key]) => config.mcps[key])) {
            config.mcps[id].ompManaged = managed;
        }
    });
}

const OMP_NOTES = { replaced: BROWSER_NOTE, missing: "OMP does not have this server in its mcp.json." };

export async function buildMcpStates(config) {
    const tokens = mcpSecretTokens();
    const cache = readMcpCache();
    const doc = readOmpServers();
    const states = await Promise.all(Object.values(config.mcps || {}).map(async (mcp) => {
        const health = mcp.enabled ? await checkMcpHealth(mcp) : { ...cache[mcp.id], status: 'unknown', statusMessage: 'Disabled' };
        const own = usersEnv(doc, mcp, tokens);
        const keys = own ? Object.fromEntries(Object.entries(own).map(([key, value]) => [mcpSecretKey(mcp.id, key), value])) : tokens;
        const omp = ompStateOf(doc, mcp);
        return [mcp.id, { ...mcp, status: health.status, statusMessage: health.statusMessage, toolCount: health.toolCount ?? null, tools: health.tools ?? [], lastCheckedAt: health.lastCheckedAt ?? null, secretEnvStatus: mcpSecretEnvStatus(mcp, keys), omp, ompNote: OMP_NOTES[omp] || '' }];
    }));
    return Object.fromEntries(states);
}

// --------------------------------------------------------------------- routing

const executionModeFor = (authType) => (authType === 'antigravity' ? 'antigravity_native' : authType === 'api_key' ? 'api' : 'cli');
const agentTypeFor = (model) => (model === 'image-generator' ? 'image-generator' : 'self');

const profileNotReadyReason = (p) => (p.authType === 'subscription'
  ? (p.loggedIn ? 'not ready' : 'not signed in')
  : (!p.hasToken ? 'no API key saved' : p.lastTestOk === false ? `last key test failed${p.lastTestMessage ? ` (${p.lastTestMessage})` : ''}` : 'not ready'));

/**
 * Resolve a category to a concrete provider/profile/model. Strict signed-in routing:
 * only `primary` then the configured `fallback` are ever tried (each must be enabled AND profile `ready`).
 * A route without any model is ready and leaves the choice to OMP. Otherwise returns `{ ready:false, denied:true }` with a `reason`.
 */
function resolveCategoryRouteInner(config, providerStates, categoryId) {
  const c = config?.categories?.[categoryId];
  const none = (extra = {}) => ({ category: categoryId, provider: null, profile: null, authType: null, model: null, executionMode: null, agentType: null, ready: false, via: null, reason: '', ...extra });
  if (!c) return none({ reason: `Unknown category "${categoryId}"` });
  if (!c.primary?.provider && !c.fallback?.provider) return none({ ready: true, via: 'omp-default', reason: "No model is chosen for this route, so agents use OMP's default model." });
  const availableIds = Object.keys(providerStates || {});
  const attempt = (r, via) => {
    if (!r?.provider) return { hit: null, why: 'not configured' };
    const pid = mapProviderToOmp(r.provider, availableIds);
    const ps = providerStates?.[pid];
    if (!ps) return { hit: null, why: 'not linked in OMP' };
    if (!ps.enabled) return { hit: null, why: 'disabled' };
    const name = ps.source === 'omp' ? (ps.activeProfile || 'omp') : (r.profile || ps.activeProfile);
    const prof = ps.profiles?.find((p) => p.name === name) || (ps.source === 'omp' ? ps.profiles?.[0] : null);
    if (!prof) return { hit: null, why: `profile "${name}" not found` };
    if (!prof.ready) return { hit: null, why: profileNotReadyReason(prof) };
    const model = r.model || prof.defaultModel || null;
    return { hit: { category: categoryId, provider: pid, profile: prof.name, authType: prof.authType, model, executionMode: ps.source === 'omp' ? 'omp' : executionModeFor(prof.authType), agentType: agentTypeFor(model), ready: true, via, reason: `${via} route: ${pid}/${model || prof.defaultModel || 'default'} (${ps.source === 'omp' ? 'OMP' : prof.authType})` } };
  };
  const p1 = attempt(c.primary, 'primary');
  if (p1.hit) return p1.hit;
  const hasFb = !!c.fallback?.provider;
  const p2 = hasFb ? attempt(c.fallback, 'fallback') : null;
  if (p2?.hit) { p2.hit.reason += ` — ${c.primary?.provider}: ${p1.why}`; return p2.hit; }
  const p = c.primary;
  const ps = providerStates?.[p?.provider];
  const name = p?.profile || ps?.activeProfile || null;
  const prof = ps?.profiles?.find((x) => x.name === name);
  const reason = hasFb
    ? `Denied: ${p?.provider} unavailable (${p1.why}); fallback ${c.fallback.provider} also unavailable (${p2.why}).`
    : `Denied: ${p?.provider} is unavailable (${p1.why}) and no fallback is configured.`;
  return none({
    provider: p?.provider ?? null, profile: name, authType: prof?.authType ?? null, model: p?.model || prof?.defaultModel || null,
    executionMode: prof ? executionModeFor(prof.authType) : null, agentType: agentTypeFor(p?.model || prof?.defaultModel),
    denied: true, reason,
  });
}

/** Ordered hop list (primary, optional fallback) with live readiness for UI pills. */
export function buildRouteChain(config, providerStates, categoryId, hit = null) {
  const c = config?.categories?.[categoryId];
  if (!c) return [];
  const hops = [];
  const availableIds = Object.keys(providerStates || {});
  const add = (role, r) => {
    if (!r?.provider) return;
    const pid = mapProviderToOmp(r.provider, availableIds);
    const ps = providerStates?.[pid];
    const profile = ps?.source === 'omp' ? (ps.activeProfile || 'omp') : (r.profile || ps?.activeProfile || '');
    const prof = ps?.profiles?.find((p) => p.name === profile) || (ps?.source === 'omp' ? ps?.profiles?.[0] : null);
    const enabled = !!ps?.enabled;
    hops.push({ role, provider: pid, profile, model: r.model || prof?.defaultModel || '', ready: enabled && !!prof?.ready, enabled, selected: false });
  };
  add('primary', c.primary);
  add('fallback', c.fallback);
  if (hit?.ready) { const h = hops.find((x) => x.provider === hit.provider && x.profile === hit.profile); if (h) h.selected = true; }
  return hops;
}

/**
 * Resolve a category route and attach the MCPs that apply to it.
 * `opts`: `{ prompt, provider (caller forced --provider: skip MCP preference), mcps (explicit MCP ids) }`.
 * A specifically matched MCP (category / keyword / explicit) with a `preferredProvider` that is enabled, allowed and ready
 * promotes that provider (and `preferredModel`) as the route (`via: 'mcp'`, `mcpPreferredBy`). `attachedMcps` is then
 * filtered by the final provider's MCP `allowedProviders`.
 */
export function resolveCategoryRoute(config, providerStates, categoryId, opts = {}) {
  let r = resolveCategoryRouteInner(config, providerStates, categoryId);
  let mcpPreferredBy = null;
  const c = config?.categories?.[categoryId];
  if (c && !opts.provider) {
    // Only let an MCP's preferredProvider override a ready explicit category primary when
    // the MCP was explicitly requested (--mcp) or triggered by a prompt keyword.
    // Passive category attachments never hijack the user's explicit category primary route!
    const cand = resolveMcpsForTask(config, categoryId, opts.prompt, null, opts.mcps).filter(
      (m) => m.preferredProvider && m.preferredProvider !== r.provider && (m.promptTriggered || !r.ready),
    );
    for (const m of cand) {
      if (!providerStates?.[m.preferredProvider]?.enabled) continue;
      const alt = { ...config, categories: { ...config.categories, [categoryId]: { ...c, primary: { provider: m.preferredProvider, profile: '', model: m.preferredModel || '' }, fallback: c.primary } } };
      const hit = resolveCategoryRouteInner(alt, providerStates, categoryId);
      if (hit.ready && hit.provider === m.preferredProvider) { r = { ...hit, via: 'mcp', reason: `mcp route: ${hit.provider}/${hit.profile} preferred by ${m.id}` }; mcpPreferredBy = m.id; break; }
    }
  }
  r.chain = buildRouteChain(config, providerStates, categoryId, r);
  r.attachedMcps = toAttachedMcps(resolveMcpsForTask(config, categoryId, opts.prompt, r.provider, opts.mcps));
  if (mcpPreferredBy) r.mcpPreferredBy = mcpPreferredBy;
  return r;
}

// ------------------------------------------------------- task classifier

// [term, weight] — terms match at a word start (so "implement" also matches "implementation").
const KEYWORDS = {
  coding: [['implement', 2], ['write a function', 3], ['write code', 3], ['refactor', 3], ['function', 1], ['class', 1], ['method', 1], ['api endpoint', 2], ['endpoint', 1], ['feature', 1], ['add support', 2], ['code', 1], ['script', 1], ['python', 1], ['javascript', 1], ['typescript', 1], ['rust', 1], ['golang', 1], ['java', 1], ['c++', 1], ['module', 1], ['parse', 1], ['algorithm', 1]],
  debugging: [['debug', 3], ['bug', 2], ['root cause', 4], ['stack trace', 4], ['traceback', 3], ['exception', 2], ['crash', 3], ['segfault', 3], ['not working', 2], ['broken', 2], ['fails', 1], ['failing', 1], ['error', 1], ['regression', 2], ['why does', 1], ['unexpected', 1], ['reproduce', 2], ['null pointer', 3], ['deadlock', 3], ['memory leak', 3]],
  architecture: [['architecture', 4], ['system design', 4], ['design doc', 3], ['trade-off', 2], ['tradeoff', 2], ['microservice', 3], ['monolith', 2], ['scalab', 2], ['design pattern', 3], ['module boundar', 3], ['data model', 2], ['schema design', 3], ['migration plan', 3], ['high-level design', 3], ['rfc', 2], ['event-driven', 2]],
  frontend: [['frontend', 4], ['front-end', 4], ['react', 3], ['vue', 3], ['svelte', 3], ['angular', 2], ['css', 3], ['html', 2], ['tailwind', 3], ['component', 2], ['ui', 2], ['ux', 2], ['responsive', 2], ['dark mode', 2], ['layout', 1], ['button', 1], ['accessib', 2], ['dom', 1], ['webpage', 2], ['landing page', 2]],
  testing: [['unit test', 4], ['integration test', 4], ['e2e', 3], ['test case', 3], ['write tests', 4], ['add tests', 4], ['pytest', 3], ['jest', 3], ['vitest', 3], ['mock', 2], ['coverage', 2], ['fixture', 2], ['qa', 2], ['test suite', 3], ['flaky', 2], ['regression test', 3], ['tdd', 2], ['test', 1]],
  devops: [['docker', 3], ['kubernetes', 3], ['k8s', 3], ['ci/cd', 4], ['pipeline', 2], ['github actions', 4], ['terraform', 3], ['ansible', 3], ['deploy', 3], ['nginx', 2], ['bash', 2], ['shell script', 3], ['powershell', 2], ['systemd', 2], ['helm', 2], ['infrastructure', 2], ['devops', 4], ['dockerfile', 3], ['cron', 1], ['aws', 1], ['server config', 2]],
  review: [['code review', 4], ['review this', 3], ['review the', 2], ['review my', 3], ['pull request', 3], ['pr review', 4], ['audit', 3], ['critique', 2], ['look over', 1], ['check this diff', 3], ['diff', 1], ['best practices', 1], ['code quality', 2], ['lgtm', 2]],
  security: [['security', 3], ['vulnerab', 4], ['exploit', 4], ['cve', 3], ['reverse engineer', 4], ['disassembl', 3], ['decompil', 3], ['malware', 3], ['pentest', 4], ['penetration', 3], ['xss', 3], ['sql injection', 4], ['csrf', 3], ['threat model', 4], ['ctf', 3], ['binary', 1], ['ida pro', 3], ['ghidra', 3], ['obfuscat', 2], ['authentication bypass', 3], ['crypto', 1]],
  data: [['sql', 3], ['query', 1], ['database', 2], ['postgres', 2], ['mysql', 2], ['sqlite', 2], ['dataset', 2], ['dataframe', 3], ['pandas', 3], ['statistic', 3], ['regression analysis', 3], ['probability', 2], ['matrix', 2], ['equation', 2], ['calculate', 1], ['proof', 2], ['math', 3], ['integral', 2], ['csv', 2], ['join', 1], ['aggregate', 2], ['spreadsheet', 2]],
  performance: [['performance', 3], ['optimi', 3], ['slow', 2], ['latency', 3], ['throughput', 3], ['profil', 3], ['benchmark', 3], ['bottleneck', 4], ['speed up', 3], ['faster', 2], ['memory usage', 3], ['cpu usage', 3], ['cache', 1], ['big-o', 2], ['complexity', 1], ['flame graph', 3], ['hot path', 3]],
  reading: [['read through', 3], ['read the', 1], ['explain this code', 3], ['explain the code', 3], ['codebase', 3], ['map the', 2], ['find where', 2], ['where is', 1], ['how does this work', 3], ['walk me through', 2], ['understand', 1], ['overview of', 2], ['locate', 1], ['file structure', 2], ['trace through', 2], ['what does', 1]],
  research: [['research', 4], ['investigate', 2], ['compare', 2], ['comparison', 2], ['literature', 3], ['survey', 2], ['state of the art', 3], ['pros and cons', 3], ['alternatives', 2], ['whitepaper', 3], ['deep dive', 3], ['find out', 1], ['sources', 2], ['evaluate options', 3], ['market', 1], ['documentation for', 1]],
  summarization: [['summar', 4], ['tl;dr', 4], ['tldr', 4], ['recap', 3], ['condense', 3], ['digest', 2], ['key points', 3], ['brief overview', 2], ['triage', 3], ['shorten', 2], ['boil down', 3], ['in a nutshell', 2], ['abstract', 1], ['meeting notes', 2]],
  art: [['image', 2], ['generate an image', 4], ['draw', 3], ['illustrat', 3], ['concept art', 4], ['artwork', 3], ['painting', 3], ['icon', 2], ['logo', 2], ['photo', 2], ['picture', 2], ['wallpaper', 3], ['render', 1], ['sprite', 2], ['texture', 2], ['midjourney', 3], ['stable diffusion', 3], ['character design', 3], ['sketch', 2]],
  design: [['mockup', 4], ['wireframe', 4], ['diagram', 3], ['flowchart', 3], ['mermaid', 4], ['svg', 3], ['figma', 3], ['visual design', 4], ['branding', 3], ['color palette', 3], ['typography', 3], ['infographic', 3], ['slide deck', 2], ['poster', 2], ['design system', 3], ['sequence diagram', 4]],
  writing: [['write a readme', 4], ['readme', 3], ['documentation', 3], ['docs', 2], ['docstring', 3], ['changelog', 3], ['blog post', 3], ['article', 2], ['essay', 2], ['email', 2], ['release notes', 3], ['proofread', 3], ['rewrite', 2], ['tutorial', 2], ['write up', 2], ['wording', 2], ['commit message', 2], ['describe', 1]],
  brainstorming: [['brainstorm', 4], ['ideas for', 3], ['come up with', 3], ['suggest', 1], ['ideation', 3], ['naming', 2], ['name for', 2], ['what could', 1], ['creative ways', 3], ['options for', 1], ['concepts for', 2], ['possibilities', 2], ['think of', 1]],
  automation: [['automat', 4], ['workflow', 3], ['agent', 2], ['cron job', 3], ['scheduler', 2], ['batch', 2], ['webhook', 3], ['bot', 2], ['orchestrat', 3], ['n8n', 3], ['zapier', 3], ['mcp server', 3], ['pipeline script', 2], ['scrape', 3], ['scraper', 3], ['rpa', 2]],
  reversing: [['reverse engineer', 5], ['ida pro', 5], ['ida mcp', 5], ['ida ', 2], ['ghidra', 5], ['x64dbg', 5], ['decompil', 5], ['disassembl', 5], ['disasm', 4], ['xref', 4], ['vtable', 4], ['sub_', 3], ['struct layout', 3], ['binary', 2], ['breakpoint', 2], ['pe header', 3], ['unpack', 2], ['reversing', 4], ['offsets', 2], ['firmware', 2]],
  '3d': [['blender', 5], ['3d', 3], ['mesh', 3], ['fbx', 3], ['glb', 3], ['gltf', 3], ['shader', 2], ['sculpt', 3], ['rigging', 3], ['uv map', 3], ['viewport', 2], ['geometry nodes', 4], ['modeling', 1], ['bpy', 4]],
  translation: [['translat', 4], ['localiz', 3], ['localis', 3], ['i18n', 3], ['into english', 3], ['into spanish', 3], ['into french', 3], ['into german', 3], ['into japanese', 3], ['into chinese', 3], ['convert to', 2], ['convert this', 2], ['reformat', 3], ['format as', 2], ['to json', 2], ['to yaml', 2], ['to markdown', 2], ['transcode', 2]],
};

const STOP = new Set(['this', 'that', 'with', 'from', 'your', 'have', 'will', 'into', 'about', 'tasks', 'task', 'anything', 'other', 'general', 'such', 'than', 'then', 'them', 'they', 'what', 'when', 'where', 'which', 'also', 'more', 'most', 'some', 'only', 'work', 'category', 'default']);
const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RE_CACHE = new Map();
const reFor = (t) => { let r = RE_CACHE.get(t); if (!r) { r = new RegExp('(?<![a-z0-9])' + escRe(t), 'i'); RE_CACHE.set(t, r); } return r; };

/**
 * Deterministic weighted keyword classifier. Considers the 22 built-ins plus custom category ids/labels/descriptions.
 * Returns { category, confidence: 'high'|'medium'|'low', matchedKeywords } and falls back to "general".
 */
export function classifyTaskCategory(prompt, categories = {}, config = null) {
  const r = classifyBase(prompt, categories);
  if (config?.mcps) r.attachedMcps = toAttachedMcps(resolveMcpsForTask(config, r.category, prompt, null));
  return r;
}

function classifyBase(prompt, categories = {}) {
  const text = String(prompt ?? '').slice(0, 20000).toLowerCase();
  const fallback = categories.general ? 'general' : (Object.keys(categories)[0] ?? 'general');
  if (!text.trim()) return { category: fallback, confidence: 'low', matchedKeywords: [] };
  const scored = [];
  const ids = Object.keys(categories).length ? Object.keys(categories) : Object.keys(KEYWORDS);
  for (const id of ids) {
    let score = 0; const hits = [];
    const terms = KEYWORDS[id] ? [...KEYWORDS[id]] : [];
    if (categories[id] && !KEYWORDS[id]) {
      terms.push([id.replace(/[-_]+/g, ' '), 4]);
      const words = new Set(String(categories[id].label ?? '').concat(' ', categories[id].description ?? '').toLowerCase().split(/[^a-z0-9+#]+/).filter((w) => w.length >= 4 && !STOP.has(w)));
      for (const w of words) terms.push([w, 1.5]);
    }
    for (const [t, w] of terms) if (reFor(t).test(text)) { score += w; hits.push(t); }
    if (score > 0) scored.push({ id, score, hits, order: ids.indexOf(id) });
  }
  if (!scored.length) return { category: fallback, confidence: 'low', matchedKeywords: [] };
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  const [top, second] = scored;
  const margin = top.score - (second?.score ?? 0);
  const confidence = top.score >= 6 && margin >= 2 ? 'high' : top.score >= 3 ? 'medium' : 'low';
  if (confidence === 'low' && top.score < 2 && categories.general) return { category: 'general', confidence: 'low', matchedKeywords: top.hits.slice(0, 8) };
  return { category: top.id, confidence, matchedKeywords: top.hits.slice(0, 8) };
}

// ------------------------------------------------------------- usage analytics

export const usagePath = () => path.join(stateDir(), 'usage.jsonl');
const MAX_USAGE_READ = 16 * 1024 * 1024;
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);

/** Append one compact JSONL record (best effort; never throws). */
export function appendUsageEntry(entry) {
  try {
    fs.mkdirSync(stateDir(), { recursive: true });
    fs.appendFileSync(usagePath(), JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', 'utf8');
    return true;
  } catch (e) { log('usage append failed:', e?.message); return false; }
}

const ACCOUNT_ORDER = ['gemini', 'claude', 'openai', 'custom'];
const costNum = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

function readUsageTail(file, size) {
    if (size <= MAX_USAGE_READ)
        return fs.readFileSync(file, 'utf8');

    const handle = fs.openSync(file, 'r');
    try {
        const buffer = Buffer.alloc(MAX_USAGE_READ);
        fs.readSync(handle, buffer, 0, MAX_USAGE_READ, size - MAX_USAGE_READ);
        const text = buffer.toString('utf8');
        return text.slice(text.indexOf('\n') + 1);
    } finally {
        fs.closeSync(handle);
    }
}

function parseUsageRow(line) {
    let entry;
    try {
        entry = JSON.parse(line);
    } catch {
        return null;
    }

    if (!isRecord(entry))
        return null;

    return { ...entry, ts: str(entry.ts), category: str(entry.category) || 'unknown', provider: str(entry.provider) || 'unknown', model: str(entry.model), status: str(entry.status) || 'unknown', limitHit: entry.limitHit === true, durationMs: num(entry.durationMs), costUsd: entry.costUsd === undefined ? null : costNum(entry.costUsd), sessionId: str(entry.sessionId) || null, abandoned: Array.isArray(entry.abandoned) ? entry.abandoned : [] };
}

let usageLog = { key: '', rows: [], sessionIds: new Set() };
let usageRows = { key: '', rows: [] };
let usageSummary = { rows: null, key: '', value: null };

function readUsageLog() {
    const file = usagePath();
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    const key = stat ? `${file}:${stat.size}:${stat.mtimeMs}` : '';
    if (key !== usageLog.key) {
        const rows = stat ? readUsageTail(file, stat.size).split('\n').map(parseUsageRow).filter(Boolean) : [];
        usageLog = { key, rows, sessionIds: new Set(rows.map((row) => row.sessionId).filter(Boolean)) };
    }

    return usageLog;
}

export function readUsageRows() {
    const log = readUsageLog();
    const native = ompSubagentUsageRows({ cfg: loadConfig(), seenSessionIds: log.sessionIds });
    const key = `${log.key}|${native.map((row) => `${row.sessionId}:${row.project}:${row.status}:${row.ts}:${row.durationMs}:${row.costUsd}`).join('|')}`;
    if (key !== usageRows.key)
        usageRows = { key, rows: [...log.rows, ...native] };

    return usageRows.rows;
}

function usageAccounts(providerStates) {
    const ids = [...ACCOUNT_ORDER, ...Object.keys(providerStates).filter((id) => !ACCOUNT_ORDER.includes(id))];
    const profiles = ids.flatMap((id) => (providerStates[id]?.profiles ?? []).filter((profile) => profile.ready && profile.authType !== 'antigravity').map((profile) => ({ id, profile })));
    const rank = ({ id, profile }) => {
        if (id === 'gemini')
            return profile.name === 'current' ? 0 : 3;

        return { claude: 1, openai: 2 }[id] ?? 4;
    };
    profiles.sort((a, b) => rank(a) - rank(b));
    return profiles.map(({ id, profile }) => ({ key: `${id}:${profile.name}`, provider: id, profile: profile.name, label: profile.label || profile.name, authType: profile.authType, planTier: profile.planTier ?? null, email: profile.email ?? null }));
}

const runOutcome = (status) => ({ ok: 'okRuns', denied: 'deniedRuns', stopped: 'stoppedRuns' })[status] || 'errorRuns';
const roundCost = (value) => Math.round(value * 1e6) / 1e6;
const emptyUsage = () => ({ okRuns: 0, deniedRuns: 0, stoppedRuns: 0, errorRuns: 0, avgDurationMs: 0 });

function summarizeUsageRow(row) {
    const { ts, category, provider, model, status, sessionId, durationMs, limitHit } = row;
    return { ts, category, provider, profile: str(row.profile), model, status, durationMs, inputTokens: num(row.inputTokens), cacheReadTokens: num(row.cacheReadTokens), outputTokens: num(row.outputTokens), sessionId, vaultNote: str(row.vaultNote) || null, fallbackUsed: row.fallbackUsed === true, costUsd: costNum(row.costUsd), ...(row.errorReason ? { errorReason: str(row.errorReason).slice(0, 200) } : {}), ...(limitHit ? { limitHit: true } : {}), promptPreview: str(row.promptPreview).slice(0, 200), ...(Array.isArray(row.mcps) && row.mcps.length ? { mcps: row.mcps.filter((id) => typeof id === 'string').slice(0, 20) } : {}) };
}

function summarizeUsage(rows, accountList, today) {
    const summary = { totalRuns: rows.length, totalCostUsd: 0, byAccount: [], ...emptyUsage(), nativeRuns: 0, fallbackRuns: 0, successRate: 0, totalInputTokens: 0, totalCacheReadTokens: 0, totalOutputTokens: 0, byProvider: {}, byCategory: {} };
    const accounts = new Map(accountList.map((account) => [account.key, { ...account, runsTotal: 0, runsToday: 0, ...emptyUsage(), inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, lastUsedAt: null, lastError: null, limitHitAt: null, totalMs: 0 }]));
    const providerIds = [...new Set(accountList.map((account) => account.provider))];
    const categoryMs = {};
    let totalMs = 0;
    for (const row of rows) {
        const ok = row.status === 'ok';
        const outcome = runOutcome(row.status);
        const input = num(row.inputTokens);
        const cached = num(row.cacheReadTokens);
        const output = num(row.outputTokens);
        const cost = costNum(row.costUsd);
        totalMs += row.durationMs;
        summary.totalCostUsd += cost;
        summary[outcome]++;
        summary.nativeRuns += row.executionMode === 'antigravity_native' ? 1 : 0;
        summary.fallbackRuns += row.fallbackUsed === true ? 1 : 0;
        summary.totalInputTokens += input;
        summary.totalCacheReadTokens += cached;
        summary.totalOutputTokens += output;

        const mapped = mapProviderToOmp(row.provider, providerIds);
        const account = accounts.get(`${row.provider}:${str(row.profile)}`) || accounts.get(`${mapped}:omp`) || accounts.get(`${mapped}:default`);
        if (account) {
            account.runsTotal++;
            account[outcome]++;
            account.totalMs += row.durationMs;
            account.costUsd += cost;
            account.inputTokens += input;
            account.cacheReadTokens += cached;
            account.outputTokens += output;
            account.totalTokens += input + output;
            account.lastUsedAt = row.ts || account.lastUsedAt;
            account.runsToday += row.ts && new Date(row.ts).toDateString() === today ? 1 : 0;
            account.lastError = ok ? account.lastError : str(row.errorReason).slice(0, 200) || account.lastError;
            account.limitHitAt = !ok && row.limitHit ? row.ts || null : account.limitHitAt;
        }

        const provider = (summary.byProvider[row.provider] ??= { runs: 0, ok: 0, tokens: 0, cacheTokens: 0 });
        provider.runs++;
        provider.ok += ok ? 1 : 0;
        provider.tokens += input + output;
        provider.cacheTokens += cached;

        const category = (summary.byCategory[row.category] ??= { runs: 0, ok: 0, avgMs: 0 });
        category.runs++;
        category.ok += ok ? 1 : 0;
        categoryMs[row.category] = (categoryMs[row.category] ?? 0) + row.durationMs;
    }

    for (const [id, category] of Object.entries(summary.byCategory)) {
        category.avgMs = Math.round(categoryMs[id] / category.runs);
    }

    const judged = summary.totalRuns - summary.stoppedRuns;
    summary.successRate = judged ? Math.round((summary.okRuns / judged) * 100) : 0;
    summary.avgDurationMs = summary.totalRuns ? Math.round(totalMs / summary.totalRuns) : 0;
    summary.totalCostUsd = roundCost(summary.totalCostUsd);
    summary.byAccount = [...accounts.values()].map(({ totalMs: accountMs, ...account }) => ({ ...account, costUsd: roundCost(account.costUsd), avgDurationMs: account.runsTotal ? Math.round(accountMs / account.runsTotal) : 0 }));
    return summary;
}

/** Usage analytics. `byAccount` lists every ready profile in `providerStates`, even with zero runs. */
export function readUsageSummary(providerStates = {}, rows = readUsageRows()) {
    const accounts = usageAccounts(providerStates);
    const today = new Date().toDateString();
    const key = JSON.stringify([today, accounts]);
    if (usageSummary.rows !== rows || usageSummary.key !== key)
        usageSummary = { rows, key, value: summarizeUsage(rows, accounts, today) };

    return usageSummary.value;
}

export function recentUsage(project, limit = 50, rows = readUsageRows()) {
    return rows.filter((row) => row.project === project).sort((a, b) => (a.ts < b.ts ? 1 : -1)).slice(0, limit).map(summarizeUsageRow);
}

export function clearUsageLog() {
  fs.mkdirSync(stateDir(), { recursive: true });
  fs.writeFileSync(usagePath(), '', 'utf8');
}

export function secureStateFolder() {
    if (process.platform === 'win32')
        return;

    const stat = fs.lstatSync(stateDir(), { throwIfNoEntry: false });
    if (stat?.isDirectory() && stat.uid === process.getuid() && stat.mode & 0o077)
        attempt('could not make the state folder private', () => fs.chmodSync(stateDir(), 0o700));
}
