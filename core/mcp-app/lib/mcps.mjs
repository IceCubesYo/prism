// AI Orchestrator hub: MCP registry helpers (gallery, local scan, health probe, task routing, client sync).
// Cross-platform, zero hardcoded user paths (everything derives from os.homedir()).
// NOTE: stdout is the JSON-RPC channel of the hub server — never print to it.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { expandHome, readJson, stateDir, writeJsonAtomic } from './files.mjs';
import { findProgram, programCommand, systemProgram } from './programs.mjs';

const IS_WIN = process.platform === 'win32';
const PROVIDERS = ['claude', 'openai', 'gemini', 'custom'];
const log = (...a) => console.error('[ai-hub:mcps]', ...a);
const str = (v, d = '') => (typeof v === 'string' ? v : d);

export const MCP_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
export const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const MCP_CLIENT_VERSION = '3.5.0';
/** MCP ids that must never be imported/scanned (the hub itself). */
export const SELF_IDS = new Set(['prism', 'ai-orchestrator_hub', 'ai-orchestrator-hub', 'ai-orchestrator', 'hub', 'ai-hub', 'ai-vault', 'obsidian-vault', 'ida-pro-mcp']);

// ----------------------------------------------------------------- paths

export const mcpCachePath = () => path.join(stateDir(), 'mcp-cache.json');

// ---------------------------------------------------------------- gallery

const ALL = [...PROVIDERS];
const T = (o) => ({ description: '', group: 'custom', enabled: true, env: {}, secretEnvKeys: [], preferredProvider: '', preferredModel: '', syncTargets: { claude: true, omp: true, codex: false, antigravity: false }, builtin: false, discoveredFrom: 'gallery', ...o });
const http = (url) => ({ transport: 'http', url, command: null, args: [] });
const stdio = (command, args) => ({ transport: 'stdio', url: null, command, args });

export const MCP_GALLERY = [
  T({ id: 'blender', name: 'Blender 3D MCP', description: 'Inspect and modify Blender scenes, meshes, materials and renders.', group: '3d', ...stdio('uvx', ['blender-mcp']), allowedProviders: ['claude', 'openai'], preferredProvider: '', preferredModel: '', categories: ['3d'], triggerKeywords: ['blender', '3d', 'mesh', 'scene', 'material', 'viewport', 'render', 'fbx', 'glb'], usageHint: 'Use Blender MCP to inspect and modify scenes, meshes, materials, and renders directly in Blender.' }),
  T({ id: 'x64dbg-mcp', name: 'x64dbg Live Debugger MCP', description: 'Optional live breakpoints, registers and dynamic memory inspection (static & decompilation are handled natively by Tern Disassembler).', group: 'reversing', ...http('http://127.0.0.1:8888/mcp'), allowedProviders: ['claude', 'openai'], preferredProvider: '', preferredModel: '', categories: ['reversing', 'debugging', 'security'], triggerKeywords: ['x64dbg', 'breakpoint', 'registers', 'live memory', 'dump'], usageHint: 'Use x64dbg MCP only for live dynamic breakpoints/registers; use Tern Disassembler / OMP dsm for static disassembly and decompilation.' }),
  T({ id: 'context7', name: 'Context7 Live Docs MCP', description: 'Up-to-date framework and library documentation.', group: 'dev', ...stdio('npx', ['-y', '@upstash/context7-mcp']), allowedProviders: ['claude', 'openai', 'gemini'], categories: ['coding', 'frontend', 'architecture', 'research'], triggerKeywords: ['docs', 'documentation', 'api reference', 'library', 'sdk', 'context7'], usageHint: 'Use Context7 MCP to look up up-to-date framework/library documentation before coding.' }),
  T({ id: 'github', name: 'GitHub MCP', description: 'Issues, pull request diffs, commits and repository metadata.', group: 'dev', ...stdio('npx', ['-y', '@modelcontextprotocol/server-github']), secretEnvKeys: ['GITHUB_PERSONAL_ACCESS_TOKEN'], allowedProviders: ['claude', 'openai'], categories: ['coding', 'review', 'devops'], triggerKeywords: ['github', 'pull request', 'pr', 'issue', 'repo', 'commit', 'release'], usageHint: 'Use GitHub MCP to inspect issues, PR diffs, commits, and repository metadata.' }),
  T({ id: 'fetch', name: 'Web Fetch MCP', description: 'Retrieve clean markdown from web URLs.', group: 'dev', ...stdio('uvx', ['mcp-server-fetch']), allowedProviders: ['claude', 'openai', 'gemini'], categories: ['research', 'reading'], triggerKeywords: ['fetch', 'webpage', 'url', 'scrape', 'article'], usageHint: 'Use Fetch MCP to retrieve clean markdown from web URLs.' }),
  T({ id: 'sqlite', name: 'SQLite Database MCP', description: 'Inspect schemas and run queries against local SQLite databases.', group: 'data', ...stdio('npx', ['-y', '@modelcontextprotocol/server-sqlite', '--db-path', './app.db']), allowedProviders: ['claude', 'openai', 'gemini'], categories: ['data', 'debugging', 'coding'], triggerKeywords: ['sqlite', 'sql', 'database', 'query', 'schema', 'table'], usageHint: 'Use SQLite MCP to inspect schemas and run read/write queries against local databases.' }),
];

export const galleryEntry = (id) => MCP_GALLERY.find((g) => g.id === id) || null;
const clone = (o) => JSON.parse(JSON.stringify(o));

// ---------------------------------------------------------- normalization

const uniqStrings = (a, max, each = 60) => (Array.isArray(a) ? [...new Set(a.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, each)))].slice(0, max) : []);

/** Repair/validate one MCP entry. Returns null if it cannot be made valid. */
export function normalizeMcp(m, idHint) {
  if (!m || typeof m !== 'object') return null;
  const id = str(m.id) || idHint;
  if (!id || !MCP_ID_RE.test(id) || SELF_IDS.has(id)) return null;
  const transport = m.transport === 'http' || (m.transport !== 'stdio' && typeof m.url === 'string' && m.url) ? 'http' : 'stdio';
  const env = {};
  if (m.env && typeof m.env === 'object' && !Array.isArray(m.env)) for (const [k, v] of Object.entries(m.env)) if (ENV_KEY_RE.test(k) && typeof v === 'string') env[k] = v;
  const secretEnvKeys = uniqStrings(m.secretEnvKeys, 1000, 64).filter((k) => ENV_KEY_RE.test(k));
  for (const k of secretEnvKeys) delete env[k]; // a secret key never keeps a plain value in config.json
  const allowed = uniqStrings(m.allowedProviders, 4).filter((p) => PROVIDERS.includes(p));
  const syncIn = m.syncTargets && typeof m.syncTargets === 'object' ? m.syncTargets : {};
  return {
    id,
    name: str(m.name).trim().slice(0, 60) || id,
    description: str(m.description).slice(0, 300),
    group: str(m.group).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24) || 'custom',
    enabled: typeof m.enabled === 'boolean' ? m.enabled : true,
    transport,
    url: transport === 'http' ? (str(m.url).trim() || null) : null,
    command: transport === 'stdio' ? (str(m.command).trim() || null) : null,
    args: Array.isArray(m.args) ? m.args.filter((a) => typeof a === 'string') : [],
    env, secretEnvKeys,
    allowedProviders: allowed.length ? allowed : [...ALL],
    preferredProvider: PROVIDERS.includes(m.preferredProvider) ? m.preferredProvider : '',
    preferredModel: str(m.preferredModel).trim().slice(0, 100),
    categories: uniqStrings(m.categories, 40, 32).filter((c) => c === '*' || /^[a-z0-9][a-z0-9_-]{0,31}$/.test(c)),
    triggerKeywords: uniqStrings(m.triggerKeywords, 40, 40),
    usageHint: str(m.usageHint).slice(0, 300),
    syncTargets: {
      omp: typeof syncIn.omp === 'boolean' ? syncIn.omp : true,
    },
    builtin: m.builtin === true,
    discoveredFrom: str(m.discoveredFrom).slice(0, 24) || 'manual',
    ...(m.ompManaged === true ? { ompManaged: true } : {}),
    ...(str(m.ompName) ? { ompName: m.ompName } : {}),
  };
}

const MAX_ARGUMENTS = 500;
const MAX_VALUE_CHARS = 32000;

/** A sentence when a definition is too large to keep whole, else "". Prism never stores a shortened command. */
export function mcpSizeProblem({ id, command, url, args, env }) {
    if (args.length > MAX_ARGUMENTS)
        return `${id} has ${args.length} arguments. Prism accepts at most ${MAX_ARGUMENTS}.`;

    const isTooLong = [command || '', url || '', ...args, ...Object.values(env)].some((value) => value.length > MAX_VALUE_CHARS);
    return isTooLong ? `${id} has a value longer than ${MAX_VALUE_CHARS} characters, which Prism does not accept.` : '';
}

export function normalizeMcps(raw) {
  const out = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [id, m] of Object.entries(raw)) { const n = normalizeMcp(m, id); if (n && n.id === id) out[id] = n; }
  }
  return out;
}

export const signature = (m) => (m.transport === 'http' ? `http:${String(m.url || '').replace(/\/+$/, '').toLowerCase()}` : `stdio:${m.command}|${(m.args || []).join(' ')}`);

// ---------------------------------------------------------------- probing

/** Accepts `{tokens}` (secrets.json shape) or a flat tokens map. */
const tokensOf = (secrets) => (secrets && typeof secrets === 'object' ? (secrets.tokens && typeof secrets.tokens === 'object' ? secrets.tokens : secrets) : {});
export const mcpSecretKey = (id, key) => `mcp:${id}:${key}`;

/** Resolved env for an MCP: plain `env` plus its saved secret values. */
export function mcpEnvWithSecrets(mcp, secrets) {
  const t = tokensOf(secrets); const env = { ...(mcp.env || {}) };
  for (const k of mcp.secretEnvKeys || []) { const v = t[mcpSecretKey(mcp.id, k)]; if (typeof v === 'string' && v) env[k] = v; }
  return env;
}

export function readMcpCache() {
  const j = readJson(mcpCachePath());
  return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
}
function cachePut(id, rec) {
  try { const all = readMcpCache(); all[id] = rec; writeJsonAtomic(mcpCachePath(), all); } catch (e) { log('mcp cache write failed:', e?.message); }
}

function tcpCheck(urlStr, ms) {
  return new Promise((resolve) => {
    let u; try { u = new URL(urlStr); } catch { return resolve({ ok: false, error: 'invalid URL' }); }
    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
    const s = net.connect({ host: u.hostname.replace(/^\[|\]$/g, ''), port });
    let settled = false;
    const fin = (r) => { if (!settled) { settled = true; s.destroy(); resolve(r); } };
    s.setTimeout(ms, () => fin({ ok: false, error: 'timeout' }));
    s.once('connect', () => fin({ ok: true }));
    s.once('error', (e) => fin({ ok: false, error: e?.code || e?.message || 'error' }));
  });
}

const mapTools = (list) => (Array.isArray(list) ? list : []).slice(0, 300).filter((t) => t && typeof t.name === 'string').map((t) => ({ name: t.name, ...(typeof t.description === 'string' && t.description ? { description: t.description.replace(/\s+/g, ' ').slice(0, 160) } : {}) }));

async function readRpcResponse(res, id) {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('text/event-stream')) {
    const text = await res.text();
    let j; try { j = JSON.parse(text); } catch { throw new Error(`non-JSON response (HTTP ${res.status})`); }
    const m = Array.isArray(j) ? j.find((x) => x?.id === id) : j;
    if (!m) throw new Error('no matching JSON-RPC response');
    return m;
  }
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buf += dec.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/); buf = done ? '' : lines.pop();
      for (const l of lines) {
        const m = l.match(/^data:\s*(.*)$/);
        if (!m || !m[1]) continue;
        let j; try { j = JSON.parse(m[1]); } catch { continue; }
        if (j && j.id === id) return j;
      }
      if (done) throw new Error('stream ended without a response');
    }
  } finally { try { await reader.cancel(); } catch { /* ignore */ } }
}

async function httpFetchTools(url, timeoutMs) {
  const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), timeoutMs);
  const base = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  let session = null; let n = 0;
  const post = async (body, wantId) => {
    const headers = { ...base, ...(session ? { 'mcp-session-id': session, 'mcp-protocol-version': '2025-06-18' } : {}) };
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ac.signal });
    if (!res.ok && res.status >= 400) { try { await res.body?.cancel(); } catch { /* ignore */ } throw new Error(`HTTP ${res.status}`); }
    if (wantId === undefined) { try { await res.body?.cancel(); } catch { /* ignore */ } return null; }
    const sid = res.headers.get('mcp-session-id'); if (sid) session = sid;
    const m = await readRpcResponse(res, wantId);
    if (m.error) throw new Error(m.error.message || 'JSON-RPC error');
    return m.result;
  };
  try {
    const id1 = ++n;
    const init = await post({ jsonrpc: '2.0', id: id1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ai-orchestrator-hub', version: MCP_CLIENT_VERSION } } }, id1);
    try { await post({ jsonrpc: '2.0', method: 'notifications/initialized' }); } catch { /* optional */ }
    const tools = []; let cursor;
    for (let page = 0; page < 5; page++) {
      const id = ++n;
      const r = await post({ jsonrpc: '2.0', id, method: 'tools/list', params: cursor ? { cursor } : {} }, id);
      tools.push(...mapTools(r?.tools));
      cursor = r?.nextCursor; if (!cursor) break;
    }
    return { serverName: init?.serverInfo?.name || null, tools };
  } catch (e) {
    throw new Error(ac.signal.aborted ? `timed out after ${timeoutMs} ms` : (e?.cause?.code || e?.message || String(e)));
  } finally { clearTimeout(timer); }
}

const taskkillArgs = (children) => ['/T', '/F', ...children.flatMap(({ pid }) => ['/PID', String(pid)])];

export function killChild(child) {
    if (IS_WIN && child.pid)
        spawn(systemProgram('taskkill.exe'), taskkillArgs([child]), { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
    else
        child.kill();
}

export function killChildrenOnExit(children) {
    process.once('exit', () => {
        const running = [...children].filter(({ pid }) => pid);
        if (IS_WIN && running.length)
            spawnSync(systemProgram('taskkill.exe'), taskkillArgs(running), { windowsHide: true, stdio: 'ignore', timeout: 3000 });
        else {
            for (const child of running) {
                child.kill();
            }
        }
    });
}

export function spawnProgram(program, args, options = {}) {
    const command = programCommand(program, args);
    if (!command)
        throw new Error(`${program} was not found`);

    return spawn(command.file, command.args, { windowsHide: true, ...options, ...command.options });
}

function stdioFetchTools(mcp, exe, env, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnProgram(exe, mcp.args || [], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { return reject(e); }
    let buf = ''; let errTail = ''; let settled = false; let serverName = null; const tools = [];
    const send = (o) => { try { child.stdin.write(JSON.stringify(o) + '\n'); } catch { /* ignore */ } };
    const finish = (err, val) => { if (settled) return; settled = true; clearTimeout(timer); killChild(child); err ? reject(err) : resolve(val); };
    const timer = setTimeout(() => finish(new Error(`timed out after ${timeoutMs} ms${errTail ? ` (${errTail.trim().slice(-120)})` : ''}`)), timeoutMs);
    child.on('error', (e) => finish(e));
    child.on('exit', (code) => finish(new Error(`exited early (code ${code})${errTail ? `: ${errTail.trim().slice(-120)}` : ''}`)));
    child.stderr.on('data', (d) => { errTail = (errTail + d).slice(-400); });
    child.stdin.on('error', () => {});
    child.stdout.on('data', (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line.startsWith('{')) continue;
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 1) {
          if (m.error) return finish(new Error(m.error.message || 'initialize failed'));
          serverName = m.result?.serverInfo?.name || null;
          send({ jsonrpc: '2.0', method: 'notifications/initialized' });
          send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
        } else if (m.id === 2) {
          if (m.error) return finish(new Error(m.error.message || 'tools/list failed'));
          tools.push(...mapTools(m.result?.tools));
          return finish(null, { serverName, tools });
        }
      }
    });
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'ai-orchestrator-hub', version: MCP_CLIENT_VERSION } } });
  });
}

/**
 * Probe one MCP. `fetchTools:false` (hub open): http = 250 ms TCP check, stdio = executable exists (never spawned).
 * `fetchTools:true` (ai_hub_test_mcp): full `initialize` + `tools/list` (http 3.5 s, stdio 4 s) and the tool list is cached
 * in ~/.ai-orchestrator/mcp-cache.json. Returns `{ status, statusMessage, toolCount, tools, lastCheckedAt }`.
 */
export async function probeMcpHealth(mcp, secrets, { fetchTools = false } = {}) {
  const cached = readMcpCache()[mcp.id];
  const keep = cached && Array.isArray(cached.tools) ? { toolCount: cached.toolCount ?? cached.tools.length, tools: cached.tools } : { toolCount: null, tools: [] };
  const now = new Date().toISOString();
  let r;
  try {
    if (mcp.transport === 'http') {
      if (!mcp.url) r = { status: 'missing', statusMessage: 'No URL configured', ...keep };
      else if (!fetchTools) {
        const t = await tcpCheck(mcp.url, 250);
        r = t.ok ? { status: 'online', statusMessage: 'Port reachable', ...keep } : { status: 'offline', statusMessage: `Not reachable (${t.error})`, ...keep };
      } else {
        try {
          const x = await httpFetchTools(mcp.url, 3500);
          r = { status: 'online', statusMessage: `${x.serverName ? `${x.serverName}: ` : ''}${x.tools.length} tool${x.tools.length === 1 ? '' : 's'}`, toolCount: x.tools.length, tools: x.tools };
        } catch (e) {
          const t = await tcpCheck(mcp.url, 250);
          r = { status: t.ok ? 'unknown' : 'offline', statusMessage: t.ok ? `Reachable but MCP handshake failed (${e.message})` : `Not reachable (${e.message})`, ...keep };
        }
      }
    } else {
      const exe = findProgram(expandHome(mcp.command || ''));
      if (!exe) r = { status: 'missing', statusMessage: mcp.command ? `Executable "${mcp.command}" not found` : 'No command configured', ...keep };
      else if (!fetchTools) r = { status: 'ready', statusMessage: 'Executable found', ...keep };
      else {
        try {
          const x = await stdioFetchTools(mcp, exe, mcpEnvWithSecrets(mcp, secrets), 4000);
          r = { status: 'ready', statusMessage: `${x.serverName ? `${x.serverName}: ` : ''}${x.tools.length} tool${x.tools.length === 1 ? '' : 's'}`, toolCount: x.tools.length, tools: x.tools };
        } catch (e) { r = { status: 'unknown', statusMessage: `Executable found, handshake failed (${e.message})`, ...keep }; }
      }
    }
  } catch (e) { r = { status: 'unknown', statusMessage: String(e?.message || e).slice(0, 160), ...keep }; }
  r.lastCheckedAt = now;
  if (fetchTools || !cached || cached.status !== r.status) cachePut(mcp.id, r);
  if (fetchTools) healthChecks.set(mcp.id, { key: signature(mcp), at: Date.now(), result: r });
  return r;
}

const HEALTH_FRESH_MS = 30000;
const healthChecks = new Map();
let healthListener = null;

export function onMcpHealthChanged(listener) {
    healthListener = listener;
}

async function refreshHealth(check, mcp) {
    const before = await check.result;
    check.result = await probeMcpHealth(mcp);
    if (check.result.status !== before.status)
        healthListener?.();
}

export async function checkMcpHealth(mcp) {
    const key = signature(mcp);
    const saved = healthChecks.has(mcp.id) ? null : readMcpCache()[mcp.id];
    if (saved)
        healthChecks.set(mcp.id, { key, at: 0, result: saved });

    const check = healthChecks.get(mcp.id);
    if (check?.key !== key) {
        const result = probeMcpHealth(mcp);
        healthChecks.set(mcp.id, { key, at: Date.now(), result });
        return result;
    }

    if (Date.now() - check.at > HEALTH_FRESH_MS) {
        check.at = Date.now();
        void refreshHealth(check, mcp);
    }

    return check.result;
}

// ------------------------------------------------------- task resolution

const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const kwRe = new Map();
function keywordHit(text, kw) {
  const k = kw.trim().toLowerCase();
  if (!k) return false;
  let re = kwRe.get(k);
  if (!re) { re = new RegExp(`(?<![a-z0-9])${escRe(k)}(?![a-z0-9])`, 'i'); kwRe.set(k, re); }
  return re.test(text);
}

/**
 * Which MCPs apply to a task. Matches enabled MCPs by explicit id, category (`*` or the category id) or trigger keyword.
 * When `settings.strictMcpScoping === false` every enabled MCP is attached (matches still drive provider preference).
 * `providerId` (optional) filters by `allowedProviders`. Returns an array of
 * `{ id, name, transport, reason, preferredProvider, preferredModel, usageHint, specific }`
 * where `specific` marks non-wildcard matches (those may promote their preferred provider).
 */
export function resolveMcpsForTask(config, categoryId, promptText, providerId, explicitMcpIds) {
  const mcps = config?.mcps && typeof config.mcps === 'object' ? config.mcps : {};
  const strict = config?.settings?.strictMcpScoping !== false;
  const text = String(promptText ?? '').slice(0, 20000).toLowerCase();
  const explicit = new Set(Array.isArray(explicitMcpIds) ? explicitMcpIds : []);
  const out = [];
  for (const m of Object.values(mcps)) {
    if (!m || !m.enabled) continue;
    let reason = ''; let specific = false; let promptTriggered = false;
    const kw = text && (m.triggerKeywords || []).find((k) => keywordHit(text, k));
    if (explicit.has(m.id)) { reason = 'explicit'; specific = true; promptTriggered = true; }
    else if (kw) { reason = `keyword:${kw}`; specific = true; promptTriggered = true; }
    else if (categoryId && m.categories?.includes(categoryId)) { reason = `category:${categoryId}`; specific = true; }
    else if (m.categories?.includes('*')) reason = 'category:*';
    else if (!strict) reason = 'unscoped';
    if (!reason) continue;
    out.push({ id: m.id, name: m.name, transport: m.transport, reason, preferredProvider: m.preferredProvider || '', preferredModel: m.preferredModel || '', usageHint: m.usageHint || '', specific, promptTriggered });
  }
  return out;
}

/** Public `attachedMcps` shape (drops internal fields). */
export const toAttachedMcps = (matches) => matches.map(({ id, name, transport, reason, preferredProvider, usageHint }) => ({ id, name, transport, reason, preferredProvider, usageHint }));
