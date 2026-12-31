#!/usr/bin/env node
// AI Hub MCP App server (stdio) — AI Orchestrator v4.1, made by icecubes.
// Wraps official provider CLIs (claude / codex / gemini) for OAuth logins and stores API keys privately.
// NOTE: stdout is the JSON-RPC channel — log to stderr only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  PROVIDER_IDS, CATEGORY_RE, EFFORTS,
  loadConfig, updateConfig, restoreConfig, configStatus, onConfigSaved, mapSyncProvider, registerProjectVault,
  resolveCategoryRoute,
  CATEGORY_GROUPS, normalizeSettings, classifyTaskCategory, readUsageRows, readUsageSummary, recentUsage, clearUsageLog,
  sameModel,
  NOTE_ID_RE, upsertNote, deleteNote, setNoteEnabled, mirrorNotesToVault,
  MCP_GALLERY, MCP_ID_RE, ENV_KEY_RE, normalizeMcp, probeMcpHealth, adoptOmpServers,
  buildMcpStates, setOmpManaged, mcpSecretTokens, requireMcpSecretTokens, setMcpSecret, deleteMcpSecrets, importScannedMcps,
} from './lib/store.mjs';
import { exportSanitizedRoutingConfig, importSanitizedRoutingConfig } from './lib/share.mjs';
import {
  listProjectVaults, resolveProjectVault, initVaultStructure, pruneUntouchedTemplates, renderVaultTemplate, linkHint, listVault, readVaultNote, searchVault, getVaultBrief, writeVaultNote,
  patchVaultNote, appendVaultNote, renameVaultNote, deleteVaultNote, buildVaultGraph, importFromDirectory,
  lookupConversationProject, recordConversationProject,
} from './lib/vault.mjs';
import { mcpSizeProblem } from './lib/mcps.mjs';
import { ompServerName, readOmpServerNames } from './lib/omp-names.mjs';
import { BROWSER_NOTE, changeUsersServer, isReplacedByOmp, isUsersServer, putMcpInOmp, scanLocalMcps, syncMcpsToClients, takeMcpFromOmp } from './lib/omp-servers.mjs';
import { listRuns, emptyRuns } from './lib/runs.mjs';
import { registerRunTools } from './lib/run-tools.mjs';
import { buildOmpSnapshot, buildDisassemblerState, engineStatus, isOmpRefreshing, probeOmpIfStale, refreshDisassembler, refreshOmpModels, setOmpConfig, stopOmpDisasmUnit } from './lib/omp.mjs';
import { mapProviderToOmp } from './lib/agents.mjs';
import { expandHome, stateDir } from './lib/files.mjs';
import { activeLimits, buildRouteHealth, clearLimited } from './lib/health.mjs';
import { noteReach } from './lib/notes.mjs';
import { ompSyncStatus, syncPrismToOmp } from './lib/omp-sync.mjs';
import { PROJECT_ID_RE, defaultVaultsRoot, isNeutralDir, normalizeWorkspacePath, resolveProject, resolveVaultsRoot } from './lib/projects.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = '0.3.0';
const VAULT_ONLY = process.argv.includes('--vault-only');
const AUTHOR = 'icecubes';
const log = (...a) => console.error('[ai-hub]', ...a);
const redact = (msg) => String(msg ?? '').replace(/(sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._-]+)/gi, '[redacted]');

/** Works from `mcp-app/server.mjs`, `mcp-app/dist/server.mjs`, or Tern's `core/mcp-app/dist/server.mjs`. */
function findPluginRoot() {
  let d = HERE;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(d, 'plugin.toml')) || fs.existsSync(path.join(d, 'plugin.json'))) return d;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return path.basename(HERE).toLowerCase() === 'dist' ? path.resolve(HERE, '..', '..') : path.resolve(HERE, '..');
}
const PLUGIN_ROOT = findPluginRoot();

if (!VAULT_ONLY)
    onConfigSaved((cfg) => syncPrismToOmp({ cfg, mapProvider: mapSyncProvider, pluginRoot: PLUGIN_ROOT, log }));

// ------------------------------------------------------------------ vault helpers

const vaultInited = new Set();
/** Resolve a project vault (hint optional) and lazily create the starter structure once per process, only if empty. */
function ensureProjectVault(projectHint, config = loadConfig()) {
  const proj = resolveProjectVault(config, projectHint);
  if (!vaultInited.has(proj.path)) {
    vaultInited.add(proj.path);
    try {
      const r = initVaultStructure(proj.path, { projectName: proj.name, workspacePath: proj.workspacePath, pruneTemplates: true });
      if (r.removed && r.removed.length) log(`vault [${proj.id}] cleaned ${r.removed.length} untouched template file(s)`);
    } catch (e) {
      log('vault init failed:', e?.message);
    }
  }
  return { root: proj.path, project: proj };
}

/**
 * Resolve which project a tool call is scoped to. Antigravity passes its conversation id in `extra._meta`; the hooks map
 * conversation -> project, so a new/unmapped conversation never sees another project's Vault.
 */
const convIdOf = (extra) => extra?._meta?.['antigravity.google/conversation_id'] || extra?._meta?.['antigravity.google/root_conversation_id'] || '';

function isPluginDir(dir) {
    const wanted = normalizeWorkspacePath(dir);
    const plugin = normalizeWorkspacePath(PLUGIN_ROOT);
    return wanted === plugin || wanted.startsWith(`${plugin}/`);
}

function registerDirProject(dirHint) {
    const dir = path.resolve(expandHome(dirHint));
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory())
        return '';

    const project = resolveProject(loadConfig(), dir);
    if (project.registered)
        return project.id;

    try {
        return updateConfig((config) => registerProjectVault(config, { id: project.id, workspacePath: project.workspacePath, setActive: false }).id);
    } catch (error) {
        log('auto-register workspace failed:', error.message);
        return project.id;
    }
}

function resolveScopedContext(extra, explicitProject) {
  const convId = convIdOf(extra);
  if (VAULT_ONLY && process.env.AI_ORCHESTRATOR_VAULT) return { projectHint: undefined, scopedToProject: true, unlinkedConversation: false, convId };
  if (explicitProject) {
    const raw = String(explicitProject).trim();
    if (raw === '~' || raw === '$HOME') return { projectHint: 'general', scopedToProject: true, unlinkedConversation: false, convId };
    if (/[\\/]/.test(raw) || /^[A-Za-z]:/.test(raw)) {
      const dirId = registerDirProject(raw);
      if (dirId) return { projectHint: dirId, scopedToProject: true, unlinkedConversation: false, convId };
    }
    return { projectHint: raw, scopedToProject: true, unlinkedConversation: false, convId };
  }
  if (convId) {
    const hit = lookupConversationProject(convId);
    if (hit?.project) return { projectHint: hit.project, scopedToProject: true, unlinkedConversation: false, convId };
    return { projectHint: null, scopedToProject: true, unlinkedConversation: true, convId };
  }
  if (process.env.AI_ORCHESTRATOR_PROJECT) {
    return { projectHint: process.env.AI_ORCHESTRATOR_PROJECT, scopedToProject: true, unlinkedConversation: false, convId: '' };
  }
  // Stdio MCP clients (Claude Code, OMP, Codex in Tern) spawn the server with cwd = project workspace.
  const cwd = process.cwd();
  if (!isNeutralDir(cwd) && !isPluginDir(cwd)) {
    const dirId = registerDirProject(cwd);
    if (dirId) return { projectHint: dirId, scopedToProject: true, unlinkedConversation: false, convId: '' };
  }
  return { projectHint: undefined, scopedToProject: false, unlinkedConversation: false, convId: '' };
}

const SNAPSHOT_NOTES = 600;
const SNAPSHOT_TAGS = 60;
const PINNED_NOTES = new Set(['00-Overview.md', '01-Active.md']);

function newestNotes(notes) {
    if (notes.length <= SNAPSHOT_NOTES)
        return notes;

    const newest = new Set([...notes].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, SNAPSHOT_NOTES));
    return notes.filter((note) => newest.has(note) || PINNED_NOTES.has(note.path));
}

function vaultSnapshot(config, { projectHint, scopedToProject = false, unlinkedConversation = false } = {}) {
  if (unlinkedConversation) {
    return {
      rootPath: resolveVaultsRoot(config), defaultRootPath: defaultVaultsRoot(), activeProject: '', scopedToProject: true, unlinkedConversation: true,
      projects: listProjectVaults(config), project: { id: '', name: 'Unlinked project', workspacePath: '', path: '' },
      path: '', defaultPath: '', exists: false, initialized: false,
      noteCount: 0, folderCount: 0, tagCount: 0, linkCount: 0, folders: [], tags: [], notes: [],
    };
  }
  const { root, project: proj } = ensureProjectVault(projectHint, config);
  const snap = {
    rootPath: resolveVaultsRoot(config), defaultRootPath: defaultVaultsRoot(),
    activeProject: proj.id, scopedToProject: Boolean(scopedToProject), unlinkedConversation: false, projects: listProjectVaults(config),
    project: { id: proj.id, name: proj.name, workspacePath: proj.workspacePath, path: proj.path },
    path: proj.path, defaultPath: path.join(defaultVaultsRoot(), proj.id), exists: fs.existsSync(proj.path), initialized: false,
    noteCount: 0, folderCount: 0, tagCount: 0, linkCount: 0, folders: [], tags: [], notes: [],
  };
  try {
    const list = listVault(root);
    Object.assign(snap, { initialized: list.noteCount > 0, noteCount: list.noteCount, folderCount: list.folderCount, tagCount: list.tagCount, linkCount: list.linkCount, folders: list.folders, tags: list.tags.slice(0, SNAPSHOT_TAGS), notes: newestNotes(list.notes) });
  } catch (e) { log('vault scan failed:', e?.message); }
  return snap;
}

// ------------------------------------------------------------------ snapshot

function syncReport(config) {
    const { problems, kept } = ompSyncStatus();
    const refused = scanLocalMcps(config.mcps).refused.map((message) => ({ target: 'a server from OMP', message }));
    return { problems: [...problems, ...refused], kept };
}

async function buildSnapshot({ projectHint, scopedToProject = false, unlinkedConversation = false, tab } = {}) {
  probeOmpIfStale();
  adoptOmpServers();
  const config = loadConfig();
  const ompSnap = buildOmpSnapshot(config);
  const providers = ompSnap.providers;
  const vault = vaultSnapshot(config, { projectHint, scopedToProject, unlinkedConversation });
  const workspacePath = vault.project.workspacePath;
  if (tab === 'disassembler')
    refreshDisassembler(workspacePath);

  const disassembler = buildDisassemblerState(workspacePath);
  const mcps = await buildMcpStates(config);
  const usageRows = readUsageRows();
  const categories = {};
  for (const [id, c] of Object.entries(config.categories)) {
    const r = resolveCategoryRoute(config, providers, id);
    categories[id] = { id, ...c, resolved: { provider: r.provider, profile: r.profile, authType: r.authType, model: r.model, executionMode: r.executionMode, agentType: r.agentType, ready: r.ready, reason: r.reason, chain: r.chain, attachedMcps: r.attachedMcps, ...(r.mcpPreferredBy ? { mcpPreferredBy: r.mcpPreferredBy } : {}) } };
  }
  return {
    version: VERSION, author: AUTHOR, pluginRoot: PLUGIN_ROOT, stateDir: stateDir(),
    omp: ompSnap.omp,
    disassembler,
    vault,
    providers, categories, mcps, mcpGallery: MCP_GALLERY,
    configStatus: configStatus(),
    engine: engineStatus(),
    ompRefreshing: isOmpRefreshing(),
    routeHealth: buildRouteHealth({ cfg: config, rows: usageRows, limits: activeLimits(), mapProvider: mapSyncProvider }),
    ompSync: syncReport(config),
    settings: config.settings,
    notes: config.notes.map((note) => ({ ...note, reaches: noteReach(note, config) })),
    usage: { ...readUsageSummary(providers, usageRows), recent: recentUsage(vault.activeProject, 50, usageRows) },
    runsSummary: (() => {
      if (unlinkedConversation) return emptyRuns();
      try { const r = listRuns({ project: vault.activeProject, limit: 40 }); return { activeCount: r.activeCount, counts: r.counts, swarms: r.swarms.slice(0, 15), runs: r.runs.slice(0, 40) }; } catch (e) { log('runs scan failed:', e?.message); return emptyRuns(); }
    })(),
  };
}

function describeResolved(route) {
    if (!route.ready)
        return `NOT READY — ${route.reason}`;

    return route.provider ? `${route.provider}/${route.profile} ${route.model ?? ''}`.trim() : "OMP's default model";
}

function summarize(snap, only) {
  const lines = [];
  lines.push(`Prism v${snap.version} — Vault [${snap.vault.project.name}]: ${snap.vault.noteCount} notes (${snap.vault.path}) | ${snap.vault.projects.length} project vault(s)`);
  for (const id of Object.keys(snap.providers || {})) {
    if (only && id !== only) continue;
    const p = snap.providers[id];
    if (!p) continue;
    lines.push(`${p.displayName} (OMP · ${(p.profiles?.[0]?.models || []).length} models)`);
  }
  if (!only) {
    const ms = Object.values(snap.mcps || {});
    if (ms.length) lines.push(`MCPs: ${ms.map((m) => `${m.id}[${m.enabled ? m.status : 'disabled'}${m.toolCount != null ? ` ${m.toolCount}t` : ''}]`).join(', ')}`);
    lines.push('Routes:');
    for (const c of Object.values(snap.categories)) {
      const r = c.resolved;
      lines.push(`  ${c.id}: ${describeResolved(r)}${r.attachedMcps?.length ? ` [mcps: ${r.attachedMcps.map((m) => m.id).join(',')}]` : ''}`);
    }
  }
  return lines.join('\n');
}

// ------------------------------------------------------------------ helpers

const reqExtraStore = new AsyncLocalStorage();
const ok = (text, structured) => ({ content: [{ type: 'text', text }], structuredContent: structured });
const fail = (message, structured = {}) => ({ isError: true, content: [{ type: 'text', text: message }], structuredContent: { error: message, ...structured } });
const guarded = (fn) => async (args, extra) => reqExtraStore.run(extra, async () => {
  try { return await fn(args ?? {}, extra); } catch (e) { log('tool error:', e?.stack || e); return fail(redact(e?.message || e)); }
});
class UserError extends Error {}
const bad = (m) => { throw new UserError(m); };
const guardedUser = (fn) => guarded(async (a, extra) => { try { return await fn(a, extra); } catch (e) { if (e instanceof UserError) return fail(e.message); throw e; } });

/** Mutating tools return the fresh snapshot plus `result: { ok, message, ... }`. */
async function done(message, extra = {}, { isError = false, scope } = {}) {
  const s = scope ?? resolveScopedContext(reqExtraStore.getStore(), undefined);
  const snap = await buildSnapshot({ projectHint: s?.projectHint, scopedToProject: s?.scopedToProject, unlinkedConversation: s?.unlinkedConversation });
  const res = ok(message, { ...snap, result: { ok: !isError, message, ...extra } });
  if (isError) res.isError = true;
  return res;
}

const providerArg = z.string().regex(/^[a-z0-9][a-z0-9_.:-]{0,63}$/i).describe('Provider id (OMP provider id such as anthropic, antigravity-cli, stencil, openai-codex, openrouter, etc.)');

// ------------------------------------------------------------------- server

const vaultServer = new McpServer({ name: VAULT_ONLY ? 'ai-vault' : 'prism', version: VERSION });
const server = VAULT_ONLY ? { registerTool() {}, registerResource() {} } : vaultServer;
const BOTH = { ui: { visibility: ['model', 'app'] } };
const APP_ONLY = { ui: { visibility: ['app'] } };

// 1 -------------------------------------------------------------------------
server.registerTool('open_ai_hub', {
  title: 'Prism snapshot',
  description: 'Return the live Prism snapshot (OMP providers/models, category routing, Disassembler, MCPs, persistent notes, usage, Swarm runs, and project Vault).',
  inputSchema: { tab: z.enum(['providers', 'routing', 'disassembler', 'mcps', 'swarm', 'vault', 'notes', 'usage', 'settings', 'share']).optional().describe('Tab to show first'), project: z.string().optional().describe('Project vault slug or workspace path') },
  _meta: BOTH,
}, guarded(async ({ tab, project }, extra) => {
  const { projectHint, scopedToProject, unlinkedConversation } = resolveScopedContext(extra, project);
  const snap = await buildSnapshot({ projectHint, scopedToProject, unlinkedConversation, tab });
  return ok(summarize(snap), tab ? { ...snap, tab } : snap);
}));

// 2 -------------------------------------------------------------------------
server.registerTool('ai_hub_status', {
  title: 'AI Hub status',
  description: 'Live status of providers, profiles, routing and the Vault. Contains no secrets (API keys appear only as masked hints).',
  inputSchema: { provider: providerArg.optional(), project: z.string().optional().describe('Project vault slug or workspace path (defaults to this conversation\'s project)') },
  annotations: { readOnlyHint: true },
  _meta: BOTH,
}, guarded(async ({ provider, project }, extra) => {
  const { projectHint, scopedToProject, unlinkedConversation } = resolveScopedContext(extra, project);
  const snap = await buildSnapshot({ projectHint, scopedToProject, unlinkedConversation });
  return ok(summarize(snap, provider), snap);
}));

// 3 -------------------------------------------------------------------------
server.registerTool('ai_hub_resolve_route', {
  title: 'Resolve category route',
  description: 'Resolve which provider/profile/auth type/model should handle a task category now (respects enabled toggles, readiness and fallback). Use before delegating work.',
  inputSchema: {
    category: z.string().describe('Category id, e.g. coding, debugging, reversing, 3d, reading, art, writing, review, general'),
    prompt: z.string().max(20000).optional().describe('Task text: lets trigger keywords attach MCPs and promote an MCP-preferred provider'),
    mcps: z.array(z.string()).optional().describe('Explicit MCP ids to attach'),
  },
  annotations: { readOnlyHint: true },
  _meta: BOTH,
}, guardedUser(async ({ category, prompt, mcps }, extra) => {
  const config = loadConfig();
  if (!config.categories[category]) bad(`Unknown category "${category}". Known: ${Object.keys(config.categories).join(', ')}`);
  const s = resolveScopedContext(extra, undefined);
  const snap = await buildSnapshot({ projectHint: s.projectHint, scopedToProject: s.scopedToProject, unlinkedConversation: s.unlinkedConversation });
  const r = resolveCategoryRoute(config, snap.providers, category, { prompt, mcps });
  const details = r.provider && r.ready ? ` (${r.authType}, ${r.executionMode})${r.agentType === 'image-generator' ? ' [agent image-generator]' : ''} [${r.via}]` : '';
  const text = `${category} → ${describeResolved(r)}${details}` + (r.attachedMcps.length ? `\nMCPs: ${r.attachedMcps.map((m) => m.id).join(', ')}` : '');
  return ok(text, { ...snap, route: r });
}));

function assertConnected(states, provider) {
    if (!isOmpRefreshing() && !states[provider]?.profiles.some((profile) => profile.ready))
        bad(`Cannot route to ${provider}: sign in to it in OMP first.`);
}

// 4 -------------------------------------------------------------------------
server.registerTool('ai_hub_upsert_category', {
  title: 'Create/update category',
  description: 'Create or update a task-routing category (primary route, optional fallback, effort). Primary/fallback must be signed-in AIs.',
  inputSchema: {
    id: z.string().describe('Category id: lowercase letters/digits/_/-'),
    label: z.string(), description: z.string().optional(),
    primaryProvider: providerArg, primaryProfile: z.string().optional(), primaryModel: z.string().optional(),
    fallbackProvider: providerArg.nullable().optional(), fallbackProfile: z.string().optional(), fallbackModel: z.string().optional(),
    allowedProviders: z.array(providerArg).optional().describe('Deprecated and ignored (routing only uses primary + fallback)'), effort: z.enum(['fast', 'balanced', 'deep']).optional(),
    group: z.enum(['engineering', 'analysis', 'research', 'creative', 'automation', 'custom']).optional().describe('Category group (default: keep existing, else custom)'),
    systemHint: z.string().max(600).optional().describe('Short instruction prepended to delegated tasks in this category; empty string clears it'),
    mcps: z.array(z.string()).optional().describe('Explicit non-global MCP ids to attach to this category (updates matching MCP entries atomically)'),
  },
  _meta: BOTH,
}, guardedUser(async (a) => {
  if (!CATEGORY_RE.test(a.id)) bad('Invalid category id (lowercase letters/digits/_/-, max 32 chars)');
  if (!a.label.trim()) bad('label is required');
  const cfg = loadConfig();
  const prev = cfg.categories[a.id];
  const fbProv = a.fallbackProvider === undefined ? (prev?.fallback?.provider ?? null) : a.fallbackProvider;
  const ompSnap = buildOmpSnapshot(cfg);
  const states = ompSnap.providers;
  const availIds = Object.keys(states);
  const normPriProv = mapProviderToOmp(a.primaryProvider, availIds);
  const normFbProv = fbProv ? mapProviderToOmp(fbProv, availIds) : null;
  for (const provider of [normPriProv, normFbProv].filter(Boolean)) {
    assertConnected(states, provider);
  }
  updateConfig((c) => {
    const hint = a.systemHint === undefined ? prev?.systemHint : a.systemHint.trim();
    c.categories[a.id] = {
      label: a.label.trim().slice(0, 60),
      group: CATEGORY_GROUPS.includes(a.group) ? a.group : (prev?.group ?? 'custom'),
      description: (a.description ?? prev?.description ?? '').slice(0, 200),
      primary: { provider: normPriProv, profile: states[normPriProv]?.source === 'omp' ? 'omp' : (a.primaryProfile ?? ''), model: a.primaryModel ?? (prev?.primary?.provider === normPriProv ? prev.primary.model : '') },
      fallback: normFbProv ? { provider: normFbProv, profile: states[normFbProv]?.source === 'omp' ? 'omp' : (a.fallbackProfile ?? ''), model: a.fallbackModel ?? (prev?.fallback?.provider === normFbProv ? prev.fallback.model : '') } : null,
      allowedProviders: prev?.allowedProviders ?? [...PROVIDER_IDS],
      effort: EFFORTS.includes(a.effort) ? a.effort : (prev?.effort ?? 'balanced'),
      ...(hint ? { systemHint: hint.slice(0, 600) } : {}),
      builtin: !!prev?.builtin,
    };
    const saved = c.categories[a.id];
    if (prev?.suggestionKeptAt && sameModel(prev.primary, saved.primary) && sameModel(prev.fallback, saved.fallback))
      saved.suggestionKeptAt = prev.suggestionKeptAt;
    if (Array.isArray(a.mcps) && c.mcps && typeof c.mcps === 'object') {
      const want = new Set(a.mcps.map((x) => String(x || '').trim()).filter(Boolean));
      for (const m of Object.values(c.mcps)) {
        if (!m || !Array.isArray(m.categories)) continue;
        if (m.categories.includes('*')) continue; // global MCPs stay global
        const has = m.categories.includes(a.id);
        if (want.has(m.id) && !has) m.categories = [...m.categories, a.id];
        else if (!want.has(m.id) && has) m.categories = m.categories.filter((cat) => cat !== a.id);
      }
    }
  });
  return done(`${prev ? 'Updated' : 'Created'} the route "${a.label.trim()}".`, { id: a.id, created: !prev });
}));

server.registerTool('ai_hub_fill_routes', {
    title: 'Fill empty routes',
    description: 'Set one OMP provider and model as the primary model of every route that has none. Routes that already have a primary model stay as they are.',
    inputSchema: { provider: providerArg, model: z.string().trim().min(1).max(128) },
    _meta: BOTH,
}, guardedUser(async ({ provider, model }) => {
    const states = buildOmpSnapshot(loadConfig()).providers;
    const target = mapProviderToOmp(provider, Object.keys(states));
    const modelId = model.startsWith(`${target}/`) ? model.slice(target.length + 1) : model;
    assertConnected(states, target);
    if (!isOmpRefreshing() && !states[target].profiles[0].models.some((entry) => entry.id === modelId))
        bad(`${states[target].displayName} has no model called "${modelId}" in OMP.`);

    const isEmpty = (category) => !category.primary?.provider;
    if (!Object.values(loadConfig().categories).some(isEmpty))
        return done('Every route already has a primary model, so nothing changed.', { filled: [] });

    const filled = [];
    updateConfig((config) => {
        for (const [id, category] of Object.entries(config.categories).filter(([, entry]) => isEmpty(entry))) {
            category.primary = { provider: target, profile: 'omp', model: modelId };
            filled.push(id);
        }
    });
    return done(`Set ${target}/${modelId} as the primary model of ${filled.length} route${filled.length === 1 ? '' : 's'}.`, { filled });
}));

server.registerTool('ai_hub_swap_route', {
    title: 'Swap primary and fallback',
    description: 'Swap the primary and fallback model of one route.',
    inputSchema: { id: z.string() },
    _meta: BOTH,
}, guardedUser(async ({ id }) => {
    let label = '';
    updateConfig((config) => {
        const category = config.categories[id];
        if (!category)
            bad(`Unknown route "${id}".`);

        if (!category.primary || !category.fallback)
            bad(`${category.label} needs both a primary and a fallback model before they can be swapped.`);

        [category.primary, category.fallback] = [category.fallback, category.primary];
        delete category.suggestionKeptAt;
        label = `${category.label} now uses ${category.primary.provider}/${category.primary.model || 'default'} first and ${category.fallback.provider}/${category.fallback.model || 'default'} as its fallback.`;
    });
    return done(label, { id });
}));

server.registerTool('ai_hub_keep_route', {
    title: 'Keep route as it is',
    description: 'Keep the primary and fallback model of one route and hide its swap suggestion for 14 days.',
    inputSchema: { id: z.string() },
    _meta: BOTH,
}, guardedUser(async ({ id }) => {
    let label = '';
    updateConfig((config) => {
        const category = config.categories[id];
        if (!category)
            bad(`Unknown route "${id}".`);

        category.suggestionKeptAt = new Date().toISOString();
        label = category.label;
    });
    return done(`${label} stays as it is. Prism will not suggest a swap for 14 days.`, { id });
}));

server.registerTool('ai_hub_clear_limit', {
    title: 'Use a rate-limited model anyway',
    description: 'Forget that a model is rate-limited, so routes try it again right away.',
    inputSchema: { selector: z.string().min(3).max(200).describe('provider/model, for example anthropic/claude-x') },
    _meta: BOTH,
}, guardedUser(async ({ selector }) => {
    const cleared = clearLimited(selector);
    const name = selector.endsWith('/') ? `${selector.slice(0, -1)}'s default model` : selector;
    return done(cleared ? `${name} is no longer marked as rate-limited.` : `${name} was not marked as rate-limited.`, { selector, cleared });
}));

server.registerTool('ai_hub_restore_config', {
    title: 'Restore settings',
    description: 'Put the last good copy of the Prism settings file back when config.json cannot be read. The unreadable file is kept in the backups folder.',
    inputSchema: {},
    _meta: BOTH,
}, guardedUser(async () => {
    const { backupAt, brokenCopy } = restoreConfig();
    return done(`Restored your settings from ${new Date(backupAt).toLocaleString()}. The unreadable file was kept as ${brokenCopy}.`, { backupAt, brokenCopy });
}));

// 14 ------------------------------------------------------------------------
server.registerTool('ai_hub_delete_category', {
  title: 'Delete category',
  description: 'Delete a custom routing category. Built-in categories cannot be deleted.',
  inputSchema: { id: z.string() },
  annotations: { destructiveHint: true },
  _meta: BOTH,
}, guardedUser(async ({ id }) => {
  const cfg = loadConfig();
  const c = cfg.categories[id];
  if (!c) bad(`Unknown category "${id}"`);
  if (c.builtin) bad(`"${id}" is a built-in category and cannot be deleted`);
  updateConfig((x) => {
    delete x.categories[id];
    if (x.mcps && typeof x.mcps === 'object') {
      for (const m of Object.values(x.mcps)) {
        if (m && Array.isArray(m.categories)) m.categories = m.categories.filter((cat) => cat !== id);
      }
    }
  });
  return done(`Deleted the route "${c.label}".`, { deleted: id });
}));

// 19 ------------------------------------------------------------------------
server.registerTool('ai_hub_classify_task', {
  title: 'Classify task',
  description: 'Deterministically classify a task prompt into a routing category (no LLM call) and resolve its route. Returns category, confidence, matched keywords and the resolved provider/model.',
  inputSchema: { prompt: z.string().min(1).max(20000) },
  annotations: { readOnlyHint: true },
  _meta: BOTH,
}, guardedUser(async ({ prompt }) => {
  const config = loadConfig();
  const cls = classifyTaskCategory(prompt, config.categories, config);
  const snap = await buildSnapshot();
  const resolved = resolveCategoryRoute(config, snap.providers, cls.category, { prompt });
  cls.attachedMcps = resolved.attachedMcps;
  const text = `${cls.category} (${cls.confidence} confidence${cls.matchedKeywords.length ? `; matched: ${cls.matchedKeywords.join(', ')}` : ''}) → ${describeResolved(resolved)}${resolved.attachedMcps.length ? `; MCPs: ${resolved.attachedMcps.map((m) => m.id).join(', ')}` : ''}`;
  return ok(text, { ...snap, ...cls, resolved, snapshot: snap });
}));

// 20 ------------------------------------------------------------------------
server.registerTool('ai_hub_update_settings', {
  title: 'Update global settings',
  description: 'Update global orchestration settings: default concurrency (1-8), timeout seconds (30-3600), permission mode, auto-fallback, usage logging, strict MCP scoping.',
  inputSchema: {
    defaultConcurrency: z.number().int().min(1).max(8).optional(),
    defaultTimeoutSeconds: z.number().int().min(30).max(3600).optional(),
    defaultPermissionMode: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{1,39}$/).optional(),
    defaultEffort: z.enum(['fast', 'balanced', 'deep']).optional(),
    autoFallback: z.boolean().optional(),
    logUsage: z.boolean().optional(),
    strictMcpScoping: z.boolean().optional().describe('true: attach only MCPs matching the task category/keywords; false: attach every enabled MCP'),
  },
  _meta: BOTH,
}, guardedUser(async (a) => {
  const patch = Object.fromEntries(Object.entries(a).filter(([k, v]) => v !== undefined && k in normalizeSettings({})));
  if (!Object.keys(patch).length) bad('Provide at least one setting to update');
  updateConfig((c) => { c.settings = normalizeSettings({ ...c.settings, ...patch }); });
  return done('Settings updated.', { updated: Object.keys(patch) });
}));

// 21 ------------------------------------------------------------------------
server.registerTool('ai_hub_get_usage', {
  title: 'Usage analytics',
  description: 'Summarise the usage log of all projects: runs, success rate, tokens and per-provider/category stats, plus the recent runs of this project.',
  inputSchema: { limit: z.number().int().min(1).max(500).optional().describe('Recent runs to include (default 50)'), project: z.string().optional() },
  annotations: { readOnlyHint: true },
  _meta: BOTH,
}, guarded(async ({ limit, project }, extra) => {
  const snap = await buildSnapshot(resolveScopedContext(extra, project));
  const usage = { ...snap.usage, recent: recentUsage(snap.vault.activeProject, limit) };
  const text = `Usage: ${usage.totalRuns} runs, ${usage.successRate}% ok, avg ${usage.avgDurationMs} ms, tokens in/cache/out ${usage.totalInputTokens}/${usage.totalCacheReadTokens}/${usage.totalOutputTokens}, ${usage.fallbackRuns} via fallback, ${usage.deniedRuns} denied, $${usage.totalCostUsd.toFixed(4)} cost, ${usage.byAccount.length} signed-in AI(s).`;
  return ok(text, { ...snap, usage });
}));

// 22 ------------------------------------------------------------------------
server.registerTool('ai_hub_clear_usage', {
  title: 'Clear usage log',
  description: 'Truncate the usage log (usage.jsonl). Irreversible.',
  inputSchema: {},
  annotations: { destructiveHint: true },
  _meta: BOTH,
}, guarded(async () => {
  clearUsageLog();
  return done('Usage log cleared.', { cleared: true });
}));

// 23 ------------------------------------------------------------------------
server.registerTool('ai_hub_export_config', {
  title: 'Export routing config',
  description: 'Export a sanitized, shareable routing config (categories + settings only; no accounts, API keys, emails or file paths) as a JSON string.',
  inputSchema: {},
  annotations: { readOnlyHint: true },
  _meta: BOTH,
}, guarded(async () => {
  const exported = exportSanitizedRoutingConfig(loadConfig());
  const configJson = JSON.stringify(exported, null, 2);
  const snap = await buildSnapshot();
  return ok(configJson, { ...snap, configJson, result: { ok: true, message: `Exported ${Object.keys(exported.categories).length} categories.`, configJson } });
}));

// 24 ------------------------------------------------------------------------
server.registerTool('ai_hub_import_config', {
  title: 'Import routing config',
  description: 'Merge a shared routing config JSON (format ai-orchestrator-routing-v3) into routes and settings. New MCP servers and notes arrive disabled; your own texts, MCP servers, accounts, keys and permission mode are never changed unless includeInstructions is set.',
  inputSchema: {
    configJson: z.string().min(2).max(524288),
    replaceCustom: z.boolean().optional().describe('Also remove custom categories absent from the import (default false)'),
    includeInstructions: z.boolean().optional().describe('Also take over the instruction texts in the file (default false). Agents follow these texts, so read them in a preview first'),
    preview: z.boolean().optional().describe('Change nothing and return what the import would do'),
  },
  _meta: BOTH,
}, guardedUser(async ({ configJson, replaceCustom = false, includeInstructions = false, preview = false }) => {
  const merge = (config) => {
    try {
      return importSanitizedRoutingConfig(config, configJson, { replaceCustom, includeInstructions });
    } catch (error) {
      return bad(error.message);
    }
  };
  if (preview) {
    const plan = merge(loadConfig());
    return ok(`This file has ${plan.routes.length} routes, ${plan.mcps.length} MCP servers and ${plan.notes.length} notes to import.`, plan);
  }

  const plan = updateConfig(merge);
  const extras = [[plan.mcps.length, 'disabled MCP servers'], [plan.notes.length, 'disabled notes'], [plan.removed.length, 'custom routes removed'], [plan.skipped.length, 'entries skipped']].filter(([count]) => count);
  return done(`Imported ${plan.routes.length} route${plan.routes.length === 1 ? '' : 's'}${extras.map(([count, what]) => `, ${count} ${what}`).join('')}.`, plan);
}));

// 25-31 MCP hub ---------------------------------------------------------------

const csv = (a) => (Array.isArray(a) ? a : undefined);
const mcpIdArg = z.string().describe('MCP id: letters/digits/_/-/., max 64 chars');
function getMcp(cfg, id) {
  const m = cfg.mcps?.[id];
  if (!m) bad(`Unknown MCP "${id}". Known: ${Object.keys(cfg.mcps || {}).join(', ') || 'none'}`);
  return m;
}

const OMP_RELOAD = 'New sessions use it, or enter /mcp reload.';

const browserNote = (mcp) => (mcp.enabled && isReplacedByOmp(mcp) ? ` ${BROWSER_NOTE}` : '');

function describeWrite(state, done, mcp) {
    return {
        added: `${done} and added it to OMP. ${OMP_RELOAD}`,
        updated: `${done} and updated it in OMP. ${OMP_RELOAD}`,
        unchanged: `${done}. OMP already has it.`,
        taken: `${done} here. OMP has your own entry for ${mcp.id}, which was left as it is.`,
        absent: `${done}.`,
        same: `${done}.`,
    }[state];
}

function addToOmp(mcp, done, options) {
    try {
        const state = putMcpInOmp(mcp, requireMcpSecretTokens(), options);
        if (state !== 'absent' && state !== 'taken')
            setOmpManaged({ [mcp.id]: true });

        return describeWrite(state, done, mcp);
    } catch (error) {
        return `${done}, but OMP was not updated: ${error.message}`;
    }
}

function changeInOmp(mcp, change) {
    try {
        return changeUsersServer(mcp, change);
    } catch (error) {
        return bad(`${error.message.replace(/\.$/, '')}. Nothing was saved.`);
    }
}

function removeFromOmp(mcp, secrets, done) {
    let state;
    try {
        state = takeMcpFromOmp(mcp, secrets);
        if (state === 'removed')
            setOmpManaged({ [mcp.id]: false });
    } catch (error) {
        return `${done}, but OMP was not updated: ${error.message}`;
    }

    return {
        removed: `${done} here and in OMP. ${OMP_RELOAD}`,
        kept: `${done} here. OMP still has its own entry for ${mcp.id} in mcp.json. Remove it there if agents should no longer use it.`,
        absent: `${done}.`,
    }[state];
}

server.registerTool('ai_hub_upsert_mcp', {
  title: 'Create/update MCP',
  description: 'Register or update an MCP server in the hub registry (http URL or stdio command), with routing metadata: categories ("*" = all), trigger keywords, allowed/preferred AI provider and model, usage hint, and which clients to sync to. Secret env vars go in secretEnvKeys and are set with the app (never put secrets in env).',
  inputSchema: {
    id: mcpIdArg, name: z.string().optional(), description: z.string().max(300).optional(), group: z.string().max(24).optional(),
    enabled: z.boolean().optional(), transport: z.enum(['http', 'stdio']),
    url: z.string().optional().describe('http transport: Streamable HTTP endpoint'), command: z.string().optional().describe('stdio transport: executable'),
    args: z.array(z.string()).optional(), env: z.record(z.string()).optional().describe('Non-secret environment variables only'),
    secretEnvKeys: z.array(z.string()).optional(),
    allowedProviders: z.array(providerArg).optional(), preferredProvider: providerArg.or(z.literal('')).optional(), preferredModel: z.string().max(100).optional(),
    categories: z.array(z.string()).optional(), triggerKeywords: z.array(z.string()).optional(), usageHint: z.string().max(300).optional(),
    syncTargets: z.object({ omp: z.boolean().optional() }).optional(),
  },
  _meta: BOTH,
}, guardedUser(async (a) => {
  if (!MCP_ID_RE.test(a.id) || /^ai-orchestrator|^(hub|ai-hub)$/i.test(a.id)) bad('Invalid MCP id (letters/digits/_/-/., max 64 chars; the hub itself cannot be registered)');
  if (a.transport === 'http') {
    let u; try { u = new URL(a.url ?? ''); } catch { bad('http MCPs need a valid url'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') bad('url must start with http:// or https://');
  }
  for (const k of a.secretEnvKeys ?? []) if (!ENV_KEY_RE.test(k)) bad(`Invalid secret env key "${k}"`);
  for (const k of Object.keys(a.env ?? {})) if (!ENV_KEY_RE.test(k)) bad(`Invalid env key "${k}"`);
  for (const c of a.categories ?? []) if (c !== '*' && !CATEGORY_RE.test(c)) bad(`Invalid category "${c}"`);
  const cfg = loadConfig();
  const prev = cfg.mcps[a.id];
  if (a.transport === 'stdio' && !(a.command ?? prev?.command)?.trim()) bad('stdio MCPs need a command');
  const merged = normalizeMcp({
    ...(prev ?? {}),
    ...Object.fromEntries(Object.entries({
      name: a.name, description: a.description, group: a.group, enabled: a.enabled, transport: a.transport, url: a.url, command: a.command, args: csv(a.args), env: a.env,
      secretEnvKeys: csv(a.secretEnvKeys), allowedProviders: csv(a.allowedProviders), preferredProvider: a.preferredProvider, preferredModel: a.preferredModel,
      categories: csv(a.categories), triggerKeywords: csv(a.triggerKeywords), usageHint: a.usageHint,
      syncTargets: a.syncTargets ?? (a.enabled && !prev?.enabled ? { omp: true } : undefined),
    }).filter(([, v]) => v !== undefined)),
    id: a.id, builtin: prev?.builtin === true, discoveredFrom: prev?.discoveredFrom ?? 'manual',
  });
  if (!merged) bad('Invalid MCP definition');
  const problem = mcpSizeProblem(merged);
  if (problem) bad(`${problem} Nothing was saved.`);
  const takenName = prev ? '' : ompServerName(readOmpServerNames(), { id: a.id });
  if (takenName) bad(`OMP already has a server called ${takenName}. Press Find installed to use it here. Nothing was saved.`);
  const secrets = mcpSecretTokens();
  const enabled = a.enabled === undefined || a.enabled === prev?.enabled ? undefined : a.enabled;
  if (prev && isUsersServer(prev, secrets)) {
    const state = changeInOmp(prev, { next: merged, secrets, enabled });
    updateConfig((c) => { c.mcps[a.id] = merged; });
    const saved = enabled === false ? `Switched ${a.id} off here and in OMP. ${OMP_RELOAD}` : describeWrite(state, `Saved ${a.id}`, merged);
    return done(`${saved}${enabled ? browserNote(merged) : ''}`, { id: a.id, created: false });
  }

  updateConfig((c) => { c.mcps[a.id] = merged; });
  let message = `Saved ${a.id}.`;
  if (!merged.enabled && prev?.enabled)
    message = removeFromOmp(prev, secrets, `Switched ${a.id} off`);
  else if (!merged.enabled || merged.syncTargets.omp)
    message = addToOmp(merged, `Saved ${a.id}`, { previous: prev && { mcp: prev, secrets }, onlyExisting: !merged.enabled, enable: merged.enabled && !prev?.enabled });

  return done(`${message}${prev?.enabled ? '' : browserNote(merged)}`, { id: a.id, created: !prev });
}));

server.registerTool('ai_hub_delete_mcp', {
  title: 'Delete MCP',
  description: 'Remove an MCP server from Prism, delete its saved secrets and remove its entry from OMP when Prism created it.',
  inputSchema: { id: mcpIdArg },
  annotations: { destructiveHint: true },
  _meta: BOTH,
}, guardedUser(async ({ id }) => {
  const m = getMcp(loadConfig(), id);
  if (m.builtin) bad(`"${id}" is built in and cannot be deleted (disable it instead)`);
  const secrets = mcpSecretTokens();
  updateConfig((c) => {
    deleteMcpSecrets(id);
    delete c.mcps[id];
  });
  return done(removeFromOmp(m, secrets, `Deleted ${id}`), { deleted: id });
}));

server.registerTool('ai_hub_set_mcp_enabled', {
  title: 'Enable/disable MCP',
  description: 'Turn an MCP server on or off, for routing and in OMP.',
  inputSchema: { id: mcpIdArg, enabled: z.boolean() },
  _meta: BOTH,
}, guardedUser(async ({ id, enabled }) => {
  const known = getMcp(loadConfig(), id);
  const secrets = mcpSecretTokens();
  const isUsers = isUsersServer(known, secrets);
  const state = isUsers ? changeInOmp(known, { secrets, enabled }) : '';
  const mcp = updateConfig((c) => {
    c.mcps[id].enabled = enabled;
    if (enabled)
      c.mcps[id].syncTargets = { omp: true };

    return c.mcps[id];
  });
  let message = `Switched ${id} on. It has no command or address yet, so OMP does not get it.`;
  if (!enabled)
    message = isUsers ? `Switched ${id} off here and in OMP. ${OMP_RELOAD}` : removeFromOmp(mcp, secrets, `Switched ${id} off`);
  else if (mcp.command || mcp.url)
    message = isUsers ? describeWrite(state, `Switched ${id} on`, mcp) : addToOmp(mcp, `Switched ${id} on`, { enable: true });

  return done(`${message}${browserNote(mcp)}`, { id, enabled });
}));

const noteIdArg = z.string().regex(NOTE_ID_RE).describe('Note id (slug: a-z, 0-9, _ or -; max 48 chars)');
const noteTitle = (id) => loadConfig().notes.find((note) => note.id === id)?.title ?? id;

server.registerTool('ai_hub_upsert_note', {
  title: 'Create/update persistent note',
  description: 'Create or update a persistent session note injected into every session (scope "global") or every worker of one category (scope = category id). Id is generated from the title when omitted.',
  inputSchema: {
    id: noteIdArg.optional(), title: z.string().min(1).max(80),
    scope: z.string().max(32).optional().describe('"global" (default) or a category id'),
    content: z.string().min(1).max(64000), enabled: z.boolean().optional(),
  },
  _meta: BOTH,
}, guardedUser(async ({ id, title, scope, content, enabled }) => {
  if (scope && scope !== 'global' && !CATEGORY_RE.test(scope)) bad('scope must be "global" or a category id');
  let note;
  try { note = upsertNote({ id, title, scope, content, enabled }); } catch (e) { bad(e.message); }
  mirrorNotesToVault(loadConfig());
  return done(`Saved the note "${note.title}".`, { id: note.id });
}));

server.registerTool('ai_hub_delete_note', {
  title: 'Delete persistent note',
  description: 'Remove a persistent session note.',
  inputSchema: { id: noteIdArg },
  _meta: BOTH,
}, guardedUser(async ({ id }) => {
  const title = noteTitle(id);
  try { deleteNote(id); } catch (e) { bad(e.message); }
  mirrorNotesToVault(loadConfig());
  return done(`Deleted the note "${title}".`, { deleted: id });
}));

server.registerTool('ai_hub_set_note_enabled', {
  title: 'Enable/disable persistent note',
  description: 'Turn a persistent session note on or off without deleting it.',
  inputSchema: { id: noteIdArg, enabled: z.boolean() },
  _meta: BOTH,
}, guardedUser(async ({ id, enabled }) => {
  try { setNoteEnabled(id, enabled); } catch (e) { bad(e.message); }
  mirrorNotesToVault(loadConfig());
  return done(`Switched the note "${noteTitle(id)}" ${enabled ? 'on' : 'off'}.`, { id, enabled });
}));

server.registerTool('ai_hub_set_mcp_secret', {
  title: 'Save MCP secret',
  description: 'Save (or, with an empty value, delete) a secret environment variable for an MCP. App-only so secrets never enter model context; the value is never returned.',
  inputSchema: { id: mcpIdArg, key: z.string().describe('Environment variable name, e.g. GITHUB_PERSONAL_ACCESS_TOKEN'), value: z.string().max(4096) },
  _meta: APP_ONLY,
}, guardedUser(async ({ id, key, value }) => {
  const m = getMcp(loadConfig(), id);
  if (!ENV_KEY_RE.test(key)) bad('Invalid environment variable name');
  const v = value.trim();
  if (v && /[\u0000-\u001f]/.test(v)) bad('Secret must not contain control characters');
  const previous = { mcp: m, secrets: mcpSecretTokens() };
  const isUsers = isUsersServer(m, previous.secrets);
  const state = isUsers ? changeInOmp(m, { secrets: previous.secrets, secret: { key, value: v } }) : '';
  if (m.secretEnvKeys.includes(key))
    setMcpSecret(id, key, v);
  else {
    updateConfig((c) => {
      setMcpSecret(id, key, v);
      c.mcps[id].secretEnvKeys.push(key);
      delete c.mcps[id].env[key];
    });
  }
  const message = `${v ? 'Saved' : 'Removed'} the key for ${id}`;
  return done(isUsers ? describeWrite(state, message, m) : addToOmp(getMcp(loadConfig(), id), message, { previous, onlyExisting: true }), { id, key });
}));

server.registerTool('ai_hub_test_mcp', {
  title: 'Test MCP',
  description: 'Live-test an MCP: http = MCP initialize + tools/list (3.5s); stdio = executable check plus a short initialize + tools/list handshake (4s). Caches status and the tool list.',
  inputSchema: { id: mcpIdArg },
  _meta: BOTH,
}, guardedUser(async ({ id }) => {
  const m = getMcp(loadConfig(), id);
  const r = await probeMcpHealth(m, mcpSecretTokens(), { fetchTools: true });
  return done(`${id}: ${r.status} — ${r.statusMessage}`, { id, status: r.status, toolCount: r.toolCount }, { isError: r.status === 'offline' || r.status === 'missing' });
}));

server.registerTool('ai_hub_scan_mcps', {
  title: 'Scan local MCPs',
  description: 'Scan OMP (~/.omp/agent/mcp.json) for MCP servers not yet in Prism and import them with smart routing defaults.',
  inputSchema: {},
  _meta: BOTH,
}, guarded(async () => {
  const { imported, refused } = updateConfig((c) => importScannedMcps(c));
  const res = await done(`${imported.length ? `Imported ${imported.length} MCP${imported.length === 1 ? '' : 's'}: ${imported.join(', ')}.` : 'No new MCPs found.'}${refused.map((problem) => ` ${problem}`).join('')}`, { imported, refused });
  res.structuredContent = { ...res.structuredContent, imported, snapshot: { ...res.structuredContent } };
  return res;
}));

server.registerTool('ai_hub_sync_mcps', {
  title: 'Sync MCPs to clients',
  description: 'Merge enabled MCPs into OMP (~/.omp/agent/mcp.json). Other servers are never overwritten.',
  inputSchema: { ids: z.array(mcpIdArg).optional().describe('Only these MCPs (default: all enabled)') },
  _meta: BOTH,
}, guardedUser(async ({ ids }) => {
  adoptOmpServers();
  const cfg = loadConfig();
  for (const id of ids ?? []) getMcp(cfg, id);
  const r = syncMcpsToClients(cfg, requireMcpSecretTokens(), ids);
  if (!r.errors.length)
    setOmpManaged(Object.fromEntries(r.synced.map((entry) => [entry.id, true])));

  const msg = `Synced ${r.synced.length} MCP${r.synced.length === 1 ? '' : 's'}${r.synced.length ? ` (${r.synced.map((x) => `${x.id}→${x.targets.join('+')}`).join(', ')})` : ''}${r.errors.length ? `; errors: ${r.errors.map((e) => `${e.target}: ${e.message}`).join('; ')}` : ''}${r.skipped.length ? `; skipped: ${r.skipped.map((x) => `${x.id} (${x.reason})`).join(', ')}` : ''}.${r.synced.length ? ` ${OMP_RELOAD}` : ''}${r.synced.map((entry) => cfg.mcps[entry.id]).filter((mcp) => isReplacedByOmp(mcp)).map((mcp) => ` ${mcp.id}: ${BROWSER_NOTE}`).join('')}`;
  const res = await done(msg, { synced: r.synced, skipped: r.skipped, errors: r.errors }, { isError: !r.synced.length && r.errors.length > 0 });
  res.structuredContent = { ...res.structuredContent, synced: r.synced, snapshot: { ...res.structuredContent } };
  return res;
}));

server.registerTool('ai_hub_omp_refresh_models', {
  title: 'Refresh OMP model catalog',
  description: 'Run `omp models refresh` and reload live OMP accounts, quotas, and available models.',
  inputSchema: {},
  _meta: BOTH,
}, guardedUser(async () => {
  const r = await refreshOmpModels();
  return done(`OMP catalog refreshed: ${r.totalModels} models across ${r.providerCount} providers.`, r);
}));

server.registerTool('ai_hub_set_omp_default_model', {
  title: 'Set default model for OMP provider',
  description: 'Set the default routing model for a connected OMP provider.',
  inputSchema: { provider: providerArg, model: z.string().min(1).max(128) },
  _meta: BOTH,
}, guardedUser(async ({ provider, model }) => {
  updateConfig((c) => {
    c.ompDefaults = { ...(c.ompDefaults || {}), [provider]: model.trim() };
  });
  return done(`Default model for ${provider} set to ${model.trim()}.`, { provider, model: model.trim() });
}));

server.registerTool('ai_hub_set_disasm_config', {
  title: 'Update OMP Disassembler setting',
  description: 'Update an OMP disassembler configuration setting (disassembler.backend, disassembler.maxOpen, disassembler.idleCloseSec, ida.installDir, ghidra.installDir, binja.installDir).',
  inputSchema: { key: z.string().min(1).max(64), value: z.union([z.string(), z.number(), z.boolean(), z.null()]) },
  _meta: BOTH,
}, guardedUser(async ({ key, value }) => {
  const r = await setOmpConfig(key, value);
  return done(`Updated ${key} = ${r.value || 'auto'}.`, r);
}));

server.registerTool('ai_hub_stop_disasm_unit', {
  title: 'Stop open OMP Disassembler unit',
  description: 'Stop a running background disassembler database unit in OMP daemon (`omp ps stop <id>`).',
  inputSchema: { id: z.string().min(1).max(128) },
  _meta: BOTH,
}, guardedUser(async ({ id }) => {
  await stopOmpDisasmUnit(id);
  return done(`Stopped disassembler unit ${id}.`, { id });
}));

if (!VAULT_ONLY)
    registerRunTools(server, { resolveScopedContext, ok, bad, guarded, guardedUser, UserError, BOTH, PLUGIN_ROOT, providerArg });

// -------------------------------------------------------------------- vault tools
// Built-in Vault (Markdown memory). The 7 lean tools are shared with `--vault-only` workers; the rest are Hub-only.

const vtool = (name, def, fn) => vaultServer.registerTool(name, { ...def, _meta: BOTH }, guarded(async (a, extra) => {
  try { return await fn(a, extra); } catch (e) { return fail(redact(e?.message || e), e?.data); }
}));
const RO = { readOnlyHint: true };
const vpath = z.string().min(1).describe('Vault-relative note path, e.g. "02-Notes/Foo" (.md optional; no "..")');
const projectArg = z.string().optional().describe("Current workspace directory path (e.g. C:/path/to/repo) or project slug — pass your cwd to target this project's Vault");
/** Worker vault servers (--vault-only) pinned via AI_ORCHESTRATOR_VAULT ignore any project hint: strictly sandboxed. */
const vroot = (hint) => ensureProjectVault(VAULT_ONLY && process.env.AI_ORCHESTRATOR_VAULT ? undefined : hint).root;
const UNLINKED_MSG = 'No project vault is linked to this conversation yet. Pass `project` (slug or workspace path), or use vault_create_project / vault_switch_project to bind one. Refusing to read or write another project\'s vault.';
/** `{ root }` for this conversation's project vault, or `{ res }` (a helpful reply) when none is linked yet. */
const vscope = (project, extra) => {
  const scope = resolveScopedContext(extra, project);
  if (scope.unlinkedConversation) return { res: ok(UNLINKED_MSG, { unlinkedConversation: true, message: UNLINKED_MSG }) };
  return { root: vroot(scope.projectHint) };
};
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

vtool('vault_brief', {
  title: 'Vault brief',
  description: 'ONE-CALL session digest of the built-in Vault: ACTIVE.md, the project INDEX.md (when `project` matches), 3 latest sessions, counts and enabled persistent notes. Call this first instead of reading many notes.',
  inputSchema: { project: projectArg },
  annotations: RO,
}, async ({ project }, extra) => {
  const s = vscope(project, extra); if (s.res) return s.res;
  const cfg = loadConfig();
  const b = getVaultBrief(s.root, { project, notes: cfg.notes || [] });
  const out = [`Vault ${b.vaultPath}: ${b.counts.notes} notes (${b.counts.notesFolder} in 02-Notes), ${b.counts.decisions} decisions, ${b.counts.contacts} contacts, ${b.counts.sessions} sessions.`];
  if (b.counts.notes === 0) out.push(`Empty project vault (backend templates available via vault_write --template: ${(b.templates || []).join(', ')}).`);
  if (b.overview) out.push(`\n## ${b.overview.path}${b.overview.truncated ? ' (first 30 lines)' : ''}\n${b.overview.content}`);
  if (b.active) out.push(`\n## ${b.active.path}${b.active.truncated ? ' (first 40 lines)' : ''}\n${b.active.content}`);
  if (b.project) out.push(`\n## Project ${b.project.name}${b.project.path ? ` — ${b.project.path}` : ''}\n${b.project.content || b.project.note || ''}`);
  if (b.recentSessions.length) out.push(`\n## Recent sessions\n${b.recentSessions.map((s) => `- ${s.path} — ${s.title}: ${s.preview}`).join('\n')}`);
  if (b.persistentNotes.length) out.push(`\n## Persistent notes\n${b.persistentNotes.map((n) => `### [${n.scope}] ${n.title}\n${n.content || n.preview}`).join('\n\n')}`);
  return ok(out.join('\n'), b);
});

vtool('vault_list', {
  title: 'List Vault notes',
  description: 'List note metadata (path, title, tags, links, preview — never full bodies), folders and tags. Optionally restrict to a folder.',
  inputSchema: { project: projectArg, folder: z.string().optional().describe('Folder prefix, e.g. "02-Notes"'), limit: z.number().int().min(1).max(1000).optional().describe('Max notes returned (default 200)') },
  annotations: RO,
}, async ({ project, folder, limit }, extra) => {
  const s = vscope(project, extra); if (s.res) return s.res;
  const l = listVault(s.root, { folder });
  const max = limit ?? 200;
  const truncated = l.notes.length > max;
  const notes = l.notes.slice(0, max);
  const text = [`${l.noteCount} notes, ${l.folderCount} folders, ${l.tagCount} tags, ${l.linkCount} links${folder ? `; ${l.notes.length} under "${folder}"` : ''}${truncated ? `; showing ${max}` : ''}.`,
    ...notes.map((n) => `${n.path} — ${n.title}${n.tags.length ? ` [${n.tags.map((t) => `#${t}`).join(' ')}]` : ''} (${n.wordCount}w, ↩${n.backlinkCount})`)].join('\n');
  return ok(text, { ...l, notes, truncated });
});

vtool('vault_search', {
  title: 'Search Vault',
  description: 'Ranked search over titles, paths, tags, headings and note bodies (all terms must match). Filter by folder, tag or project. Returns matching lines as snippets.',
  inputSchema: {
    query: z.string().optional().describe('Space-separated terms (AND). Omit to just filter.'), folder: z.string().optional(), tag: z.string().optional(),
    project: projectArg, limit: z.number().int().min(1).max(50).optional().describe('Default 20, max 50'),
  },
  annotations: RO,
}, async ({ project, ...a }, extra) => {
  const s = vscope(project, extra); if (s.res) return s.res;
  const r = searchVault(s.root, a);
  const text = [`${r.total} match${r.total === 1 ? '' : 'es'}${r.total > r.matches.length ? ` (showing ${r.matches.length})` : ''}.`,
    ...r.matches.map((m) => `${m.path} — ${m.title} (score ${m.score})${m.snippets.map((s) => `\n    L${s.line}: ${clip(s.text, 140)}`).join('')}`)].join('\n');
  return ok(text, r);
});

vtool('vault_read', {
  title: 'Read Vault note',
  description: 'Read a note surgically: `metadataOnly` (headings, links, backlinks, size — no content), `heading` (one section only), or `lineOffset`/`lineLimit` (offset = lines to skip). Prefer these over full reads.',
  inputSchema: {
    project: projectArg, path: vpath, metadataOnly: z.boolean().optional(), heading: z.string().optional().describe('Section heading (case-insensitive); returns until the next heading of equal/higher level'),
    lineOffset: z.number().int().min(0).optional(), lineLimit: z.number().int().min(1).optional(),
  },
  annotations: RO,
}, async ({ project, path: p, ...opts }, extra) => {
  const s = vscope(project, extra); if (s.res) return s.res;
  const n = readVaultNote(s.root, p, opts);
  if (opts.metadataOnly) {
    const text = [`${n.path} — ${n.title} (${n.lineCount} lines, ${n.wordCount} words)`, n.tags.length ? `tags: ${n.tags.join(', ')}` : '',
      `headings:\n${n.headings.map((h) => `${'  '.repeat(h.level - 1)}L${h.line} ${h.text}`).join('\n') || '  (none)'}`,
      `links: ${n.links.map((l) => `${l.target}${l.resolvedPath ? '' : ' (unresolved)'}`).join(', ') || '(none)'}`,
      `backlinks: ${n.backlinks.map((b) => b.sourcePath).join(', ') || '(none)'}`].filter(Boolean).join('\n');
    return ok(text, n);
  }
  return ok(`${n.path} L${n.startLine}-${n.endLine} of ${n.lineCount}${n.truncated ? ' (truncated)' : ''}${n.heading ? ` §${n.heading}` : ''} version ${n.version}\n${n.content}`, n);
});

vtool('vault_write', {
  title: 'Write Vault note',
  description: "Create or replace a whole note (atomic; parent folders auto-created). Optionally pass `template` (blank, note, session, worker-report, decision, contact, overview, active) and `title` to render from backend templates. Link related notes with [[note-name]] so later sessions can follow them. Use vault_patch/vault_append for small edits.",
  inputSchema: {
    project: projectArg,
    path: vpath,
    content: z.string().max(5 * 1024 * 1024).optional().describe("Markdown body or full document (optional when `template` is set)"),
    template: z.string().optional().describe('Backend template: blank, note, session, worker-report, decision, contact, overview, active'),
    title: z.string().optional().describe("Document title used with `template`"),
    overwrite: z.boolean().optional().describe('Default true'),
    baseVersion: z.string().optional().describe('`version` from vault_read: the write is refused when the note changed since then')
  }
}, async ({ project, path: p, content, template, title, overwrite, baseVersion }, extra) => {
  const s = vscope(project, extra);
  if (s.res) return s.res;
  let body = typeof content === 'string' ? content : '';
  if (template) {
    const fallbackTitle = path.basename(String(p || 'Untitled'), '.md').replace(/[-_]+/g, ' ').trim();
    body = renderVaultTemplate(template, { title: title || fallbackTitle, content: body });
  } else if (typeof content !== 'string') {
    throw new Error("Provide `content` or `template`.");
  }
  const r = writeVaultNote(s.root, p, body, { overwrite: overwrite !== false, baseVersion });
  return ok(`${r.created ? 'Created' : 'Updated'} ${r.path} (${r.sizeBytes} bytes).${linkHint(s.root, r.path)}`, r);
});

vtool('vault_patch', {
  title: 'Patch Vault note',
  description: 'Replace one exact occurrence of oldText with newText in a note. Fails if oldText is missing or ambiguous (add context).',
  inputSchema: { project: projectArg, path: vpath, oldText: z.string().min(1), newText: z.string() },
}, async ({ project, path: p, oldText, newText }, extra) => {
  const s = vscope(project, extra); if (s.res) return s.res;
  const r = patchVaultNote(s.root, p, oldText, newText);
  return ok(`Patched ${r.path}.`, r);
});

vtool('vault_append', {
  title: 'Append to Vault note',
  description: 'Append text to the end of a note, or to the end of a `heading` section. Creates the note if missing (when no heading is given).',
  inputSchema: { project: projectArg, path: vpath, content: z.string().min(1), heading: z.string().optional().describe('Insert at the end of this section instead of the end of the file') },
}, async ({ project, path: p, content, heading }, extra) => {
  const s = vscope(project, extra); if (s.res) return s.res;
  const r = appendVaultNote(s.root, p, content, { heading });
  return ok(`${r.created ? 'Created' : 'Appended to'} ${r.path}${r.heading ? ` under "${r.heading}"` : ''}.${linkHint(s.root, r.path)}`, r);
});

vtool('vault_rename', {
  title: 'Rename/move Vault note',
  description: 'Move a note and (by default) rewrite [[wikilinks]] that pointed to it across the Vault.',
  inputSchema: { project: projectArg, from: vpath, to: vpath, updateLinks: z.boolean().optional().describe('Default true') }
}, async ({ project, from, to, updateLinks }, extra) => {
  const s = vscope(project, extra);
  if (s.res) return s.res;
  const r = renameVaultNote(s.root, from, to, { updateLinks: updateLinks !== false });
  return ok(`Moved ${r.from} → ${r.to}; updated ${r.updatedLinks} link${r.updatedLinks === 1 ? '' : 's'} in ${r.updatedFiles.length} file${r.updatedFiles.length === 1 ? '' : 's'}.`, r);
});

vtool('vault_delete', {
  title: 'Delete Vault note',
  description: 'Permanently delete a .md note from the Vault.',
  inputSchema: { project: projectArg, path: vpath },
  annotations: { destructiveHint: true }
}, async ({ project, path: p }, extra) => {
  const s = vscope(project, extra);
  if (s.res) return s.res;
  const r = deleteVaultNote(s.root, p);
  return ok(`Deleted ${r.path}.`, r);
});

if (!VAULT_ONLY) {
  vtool('vault_graph', {
    title: 'Vault link graph',
    description: 'Nodes and edges of the Vault wikilink graph (unresolved links appear as ghost nodes with exists:false).',
    inputSchema: { project: projectArg },
    annotations: RO,
  }, async ({ project }, extra) => {
    const s = vscope(project, extra); if (s.res) return s.res;
    const g = buildVaultGraph(s.root);
    return ok(`${g.nodes.length} nodes (${g.nodes.filter((n) => !n.exists).length} ghost), ${g.edges.length} edges, ${g.folders.length} folders.`, g);
  });

  const inside = (parent, child) => { const p = path.resolve(parent); const c = path.resolve(child); return c !== p && c.startsWith(p + path.sep); };

  vtool('vault_switch_project', {
    title: 'Switch project vault',
    description: 'Make another project vault (slug, name, workspace path or folder under the vaults root) the active one.',
    inputSchema: { project: z.string().min(1) },
  }, async ({ project }, extra) => {
    const cfg = loadConfig();
    const p = resolveProjectVault(cfg, project);
    const hint = project.trim();
    const known = listProjectVaults(cfg).some((x) => x.id === p.id) && (p.id === hint.toLowerCase() || p.name.toLowerCase() === hint.toLowerCase() || /[\\/]/.test(hint));
    const isDir = /[\\/]/.test(hint) && fs.existsSync(path.resolve(expandHome(hint)));
    if (!known && !isDir) bad(`Unknown project vault "${project}"`);
    updateConfig((c) => { registerProjectVault(c, { id: p.id, name: p.name, workspacePath: p.workspacePath, path: c.vault.projects[p.id]?.path || '' }); });
    const convId = convIdOf(extra);
    if (convId) recordConversationProject(convId, p.id, loadConfig().vault.projects[p.id]?.workspacePath || p.workspacePath || '');
    return await done(`Active project vault: ${p.id}.`, { activeProject: p.id }, convId ? { scope: { projectHint: p.id, scopedToProject: true } } : {});
  });

  vtool('vault_create_project', {
    title: 'Create project vault',
    description: 'Register a new clean per-project Vault (templates live in the backend) or import an existing folder of .md notes and make it active.',
    inputSchema: { name: z.string().min(1).max(80), id: z.string().optional(), workspacePath: z.string().optional(), path: z.string().optional(), importFrom: z.string().optional(), overwrite: z.boolean().optional() },
  }, async ({ name, id, workspacePath, path: vp, importFrom, overwrite }, extra) => {
    if (id && !PROJECT_ID_RE.test(id.trim())) bad('id must match /^[a-z0-9][a-z0-9_-]{0,47}$/');
    const vpath2 = vp && vp.trim() ? path.resolve(expandHome(vp)) : '';
    if (vpath2 && fs.existsSync(vpath2) && !fs.statSync(vpath2).isDirectory()) bad('Vault path must be a folder');
    let rec;
    updateConfig((c) => { rec = registerProjectVault(c, { id: id?.trim(), name: name.trim(), workspacePath: workspacePath?.trim(), path: vpath2 }); });
    const root = resolveProjectVault(loadConfig(), rec.id).path;
    let imp = null;
    if (importFrom && importFrom.trim()) imp = importFromDirectory(root, importFrom, { overwrite: !!overwrite });
    initVaultStructure(root, { projectName: rec.name, workspacePath: rec.workspacePath, onlyIfEmpty: !!imp });
    vaultInited.add(root);
    const convId = convIdOf(extra);
    if (convId) recordConversationProject(convId, rec.id, rec.workspacePath || '');
    return await done(`Created project vault "${rec.id}" at ${root}${imp ? `; imported ${imp.imported}, skipped ${imp.skipped}` : ''}.`, { id: rec.id, ...(imp ? { imported: imp.imported, skipped: imp.skipped } : {}) }, convId ? { scope: { projectHint: rec.id, scopedToProject: true } } : {});
  });

  vtool('vault_delete_project', {
    title: 'Delete project vault',
    description: 'Unregister a project vault. With deleteFiles:true its folder is also deleted, but only when it lives inside the vaults root.',
    inputSchema: { id: z.string().min(1), deleteFiles: z.boolean().optional() },
    annotations: { destructiveHint: true },
  }, async ({ id, deleteFiles }) => {
    const cfg = loadConfig();
    const pid = id.trim().toLowerCase();
    const proj = listProjectVaults(cfg).find((p) => p.id === pid);
    if (!proj) bad(`Unknown project vault "${id}"`);
    const removed = deleteFiles === true;
    if (removed && !Object.hasOwn(cfg.vault.projects, pid)) bad(`"${pid}" is not a registered project, so Prism will not delete its folder. Delete ${proj.path} yourself if you do not need it.`);
    if (removed && !inside(resolveVaultsRoot(cfg), proj.path)) bad(`Refusing to delete files outside the vaults root: ${proj.path}`);
    let next = 'general';
    updateConfig((c) => {
      delete c.vault.projects[pid];
      if (c.vault.activeProject === pid) {
        const rest = listProjectVaults(c).filter((p) => p.id !== pid);
        c.vault.activeProject = rest[0]?.id || 'general';
      }
      next = c.vault.activeProject;
    });
    if (removed)
      fs.rmSync(proj.path, { recursive: true, force: true });

    vaultInited.delete(proj.path);
    return await done(`Removed project vault "${pid}"${removed ? ' and deleted its files' : ' (files kept)'}; active: ${next}.`, { deleted: pid, filesDeleted: removed });
  });

  vtool('vault_update_settings', {
    title: 'Vault settings',
    description: 'Set the vaults root ("" = default ~/.ai-orchestrator/vaults) or a custom folder for one project ("" = <root>/<id>), clean untouched legacy template files (never touches edited notes), and optionally import .md files from an existing folder.',
    inputSchema: { rootPath: z.string().optional().describe('Folder holding all project vaults; "" resets to the default'), project: z.string().optional(), path: z.string().optional().describe('Custom vault folder for the project; "" resets to <rootPath>/<id>'), initVault: z.boolean().optional(), cleanTemplates: z.boolean().optional().describe('Remove untouched legacy starter/template files from this vault'), importFrom: z.string().optional().describe('Folder to copy .md notes from'), overwrite: z.boolean().optional().describe('Overwrite existing notes while importing (default false)') },
  }, async ({ rootPath, project, path: p, initVault, cleanTemplates, importFrom, overwrite }) => {
    if (rootPath !== undefined) {
      const v = rootPath.trim() ? path.resolve(expandHome(rootPath)) : '';
      if (v && fs.existsSync(v) && !fs.statSync(v).isDirectory()) bad('Vaults root must be a folder');
      updateConfig((c) => { c.vault.rootPath = v && v !== defaultVaultsRoot() ? v : ''; });
    }
    const cfg0 = loadConfig();
    const proj = resolveProjectVault(cfg0, project || cfg0.vault.activeProject);
    if (p !== undefined) {
      const v = p.trim() ? path.resolve(expandHome(p)) : '';
      if (v && fs.existsSync(v) && !fs.statSync(v).isDirectory()) bad('Vault path must be a folder');
      updateConfig((c) => { const r = registerProjectVault(c, { id: proj.id, name: proj.name, workspacePath: proj.workspacePath, setActive: false }); r.path = v; });
    }
    vaultInited.clear();
    const cfg = loadConfig();
    const { root, project: pr } = ensureProjectVault(proj.id, cfg);
    let cleaned = { removed: [] };
    if (cleanTemplates || initVault) cleaned = pruneUntouchedTemplates(root);
    let imp = null;
    if (importFrom && importFrom.trim()) imp = importFromDirectory(root, importFrom, { overwrite: !!overwrite });
    const parts = [`Vault [${pr.id}] at ${root}`];
    if (cleanTemplates || initVault) parts.push(`cleaned ${cleaned.removed.length} untouched template file(s)`);
    if (imp) parts.push(`imported ${imp.imported}, skipped ${imp.skipped}`);
    return await done(parts.join(': ') + '.', { created: [], removed: cleaned.removed, ...imp ? { imported: imp.imported, skipped: imp.skipped } : {} });
  });
}

export { vaultServer, buildSnapshot, resolveScopedContext, ensureProjectVault, VERSION, PLUGIN_ROOT };

// ---------------------------------------------------------------------- main

const IS_STDIO_ENTRY = !globalThis.__AI_HUB_EMBEDDED__
  && path.basename(process.argv[1] || '').toLowerCase() === 'server.mjs';

if (IS_STDIO_ENTRY) {
  process.on('SIGINT', () => process.exit(0));
  process.on('SIGTERM', () => process.exit(0));
  process.stdin.on('close', () => process.exit(0));

  await vaultServer.connect(new StdioServerTransport());
  try { ensureProjectVault(); } catch (e) { log('vault init skipped:', e?.message); }
  log(`ready (v${VERSION}${VAULT_ONLY ? ', vault-only' : ''}, state ${stateDir()})`);
}
