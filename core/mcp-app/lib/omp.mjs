// Native OMP (oh-my-pi) & Tern Disassembler integration bridge — AI Orchestrator v5.2 (Made by icecubes).
// Never decrypts or returns raw credentials; reads public account metadata, live models, quotas, and disassembler state.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { ompAgentDir, readJson, stateDir, writeJsonAtomic } from './files.mjs';
import { quotaLimits, replaceQuotaLimits } from './health.mjs';
import { killChild, killChildrenOnExit, spawnProgram } from './mcps.mjs';
import { findProgram } from './programs.mjs';

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const log = (...a) => console.error('[ai-hub:omp]', ...a);

// Curated popular OMP providers shown in "+ Connect in OMP" picker (plus interactive `omp login` for all 40+)
export const OMP_LOGIN_PROVIDERS = [
  { id: 'anthropic', name: 'Anthropic (Claude)', auth: 'OAuth / API key', desc: 'Claude Opus, Mythos, Sonnet, Haiku via Pro/Max or Console key' },
  { id: 'openai-codex', name: 'ChatGPT / Codex', auth: 'OAuth', desc: 'OpenAI Plus / Pro subscription via Codex OAuth' },
  { id: 'openai', name: 'OpenAI API', auth: 'API key', desc: 'GPT-5, o-series, Codex & image models via OpenAI API key' },
  { id: 'google', name: 'Google Gemini', auth: 'OAuth / API key', desc: 'Gemini Pro / Flash models via Google AI Studio or OAuth' },
  { id: 'antigravity-cli', name: 'Antigravity CLI', auth: 'OAuth', desc: 'Gemini 4 & Claude models via Google Antigravity CLI login' },
  { id: 'openrouter', name: 'OpenRouter', auth: 'API key', desc: '300+ models across Anthropic, OpenAI, Google, Meta, DeepSeek' },
  { id: 'xai', name: 'xAI (Grok)', auth: 'API key', desc: 'Grok reasoning & chat models' },
  { id: 'deepseek', name: 'DeepSeek', auth: 'API key', desc: 'DeepSeek reasoning & coding models' },
  { id: 'groq', name: 'Groq', auth: 'API key', desc: 'Ultra-fast inference for Llama, Qwen, DeepSeek' },
  { id: 'mistral', name: 'Mistral', auth: 'API key', desc: 'Codestral & Mistral flagship models' },
  { id: 'moonshot', name: 'Moonshot (Kimi)', auth: 'API key', desc: 'Kimi K2 & thinking models' },
  { id: 'ollama-cloud', name: 'Ollama Cloud', auth: 'OAuth / API key', desc: 'Cloud-hosted open weights via Ollama' },
  { id: 'github-copilot', name: 'GitHub Copilot', auth: 'OAuth', desc: 'Use your GitHub Copilot subscription models' },
  { id: 'stencil', name: 'Tern / Stencil', auth: 'OAuth', desc: 'Built-in Tern account models (free tier included)' },
];

const PROVIDER_DISPLAY_NAMES = {
  anthropic: 'Anthropic (Claude)',
  'antigravity-cli': 'Antigravity CLI',
  stencil: 'Tern / Stencil',
  'openai-codex': 'ChatGPT / Codex',
  openai: 'OpenAI',
  google: 'Google Gemini',
  'google-ai-ultra': 'Google AI Ultra',
  'google-vertex': 'Google Vertex AI',
  openrouter: 'OpenRouter',
  'github-copilot': 'GitHub Copilot',
  xai: 'xAI (Grok)',
  deepseek: 'DeepSeek',
  groq: 'Groq',
  mistral: 'Mistral',
  moonshot: 'Moonshot (Kimi)',
  'ollama-cloud': 'Ollama Cloud',
  'amazon-bedrock': 'Amazon Bedrock',
  azure: 'Azure OpenAI',
  cerebras: 'Cerebras',
  together: 'Together AI',
  nvidia: 'NVIDIA NIM',
  huggingface: 'Hugging Face',
  kilo: 'Kilo Gateway',
  venice: 'Venice AI',
  zenmux: 'ZenMux',
  zai: 'z.ai (GLM)',
  minimax: 'MiniMax',
  cursor: 'Cursor',
};

export function prettyProviderName(id) {
  if (!id) return 'Unknown';
  if (PROVIDER_DISPLAY_NAMES[id]) return PROVIDER_DISPLAY_NAMES[id];
  return String(id)
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

let cachedBin = { at: 0, path: null };

function findOmpBinary({ fresh = false } = {}) {
  if (!fresh && Date.now() - cachedBin.at < 60000) return cachedBin.path;
  const candidates = [];
  if (process.env.OMP_BIN) candidates.push(process.env.OMP_BIN);
  if (IS_WIN) {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(path.join(localApp, 'Tern', 'omp', 'bin', 'omp.exe'));
    candidates.push(path.join(os.homedir(), '.omp', 'bin', 'omp.exe'));
  } else if (IS_MAC) {
    candidates.push(path.join(os.homedir(), 'Library', 'Application Support', 'Tern', 'omp', 'bin', 'omp'));
    candidates.push(path.join(os.homedir(), '.local', 'bin', 'omp'));
  } else {
    candidates.push(path.join(os.homedir(), '.local', 'share', 'tern', 'omp', 'bin', 'omp'));
    candidates.push(path.join(os.homedir(), '.local', 'bin', 'omp'));
  }
  let found = null;
  for (const c of candidates) {
    try { if (c && fs.statSync(c).isFile()) { found = c; break; } } catch { /* next */ }
  }
  cachedBin = { at: Date.now(), path: found || findProgram('omp') };
  return cachedBin.path;
}

function parseIdentityKey(raw) {
  const s = String(raw || '');
  const emailM = s.match(/email:([^|\s]+)/i);
  const acctM = s.match(/account:([^|\s]+)/i);
  const email = emailM ? emailM[1] : null;
  const accountId = acctM ? acctM[1] : null;
  const hint = email || (accountId ? `acct · ${accountId.slice(0, 8)}` : null);
  return { email, accountId, hint };
}

function fmtResetCountdown(tsMs) {
    const t = typeof tsMs === 'number' ? tsMs : Date.parse(String(tsMs || ''));
    if (!Number.isFinite(t) || t <= 0)
        return '';

    const diffMs = t - Date.now();
    if (diffMs <= 60000)
        return diffMs > 0 ? '<1m' : '';

    const totalMin = Math.floor(diffMs / 60000);
    const days = Math.floor(totalMin / 1440);
    const hours = Math.floor((totalMin % 1440) / 60);
    const mins = totalMin % 60;
    if (days > 0)
        return hours > 0 ? `${days}d ${hours}h` : `${days}d`;

    if (hours > 0)
        return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;

    return `${mins}m`;
}

let agyBinCache = { at: 0, path: null };

function findAgyBinary({ fresh = false } = {}) {
    if (!fresh && agyBinCache.at && Date.now() - agyBinCache.at < 60000)
        return agyBinCache.path;

    const chosen = process.env.AGY_BIN;
    let found = chosen ? null : findProgram('agy');
    if (chosen && fs.statSync(chosen, { throwIfNoEntry: false })?.isFile())
        found = chosen;

    if (!found && !chosen) {
        const home = os.homedir();
        const candidates = IS_WIN
            ? [
                path.join(home, '.local', 'bin', 'agy.exe'),
                path.join(home, '.local', 'bin', 'agy.cmd'),
                path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', 'antigravity', 'bin', 'agy.exe'),
                path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', 'antigravity', 'bin', 'agy.cmd'),
                path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'agy.cmd'),
            ]
            : [
                path.join(home, '.local', 'bin', 'agy'),
                '/usr/local/bin/agy',
                '/opt/homebrew/bin/agy',
            ];
        for (const c of candidates) {
            try {
                if (c && fs.statSync(c).isFile()) {
                    found = c;
                    break;
                }
            } catch {
            }
        }
    }

    agyBinCache = { at: Date.now(), path: found || null };
    return agyBinCache.path;
}

function parseAgyQuotas(parsed) {
    const quotas = [];
    const items = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.pools) ? parsed.pools : Array.isArray(parsed?.limits) ? parsed.limits : Array.isArray(parsed?.quotas) ? parsed.quotas : Array.isArray(parsed?.models) ? parsed.models : Array.isArray(parsed?.usage) ? parsed.usage : []);
    const email = parsed?.email || parsed?.account?.email || null;
    const plan = parsed?.plan || parsed?.tier || parsed?.planName || null;
    let idx = 0;
    for (const item of items) {
        if (!item || typeof item !== 'object')
            continue;

        idx += 1;
        const remFrac = Number(item.remaining_fraction ?? item.remainingFraction ?? item.amount?.remainingFraction);
        const usedFracRaw = Number(item.used_fraction ?? item.usedFraction ?? item.amount?.usedFraction);
        const usedFrac = Number.isFinite(usedFracRaw)
            ? usedFracRaw
            : (Number.isFinite(remFrac) ? Math.max(0, Math.min(1, 1 - remFrac)) : NaN);
        if (!Number.isFinite(usedFrac))
            continue;

        const resetsRaw = item.resets_at ?? item.reset_at ?? item.resetsAt ?? item.resetTime ?? item.window?.resetsAt ?? null;
        const resetsMs = typeof resetsRaw === 'number' ? (resetsRaw < 1e12 ? resetsRaw * 1000 : resetsRaw) : Date.parse(String(resetsRaw || ''));
        const idStr = String(item.id || item.pool || item.model || item.name || `pool-${idx}`);
        const lbl = String(item.label || item.displayName || item.name || item.pool || idStr);
        quotas.push({
            provider: 'antigravity-cli',
            email: item.email || email,
            limitId: `agy:${idStr}`,
            label: lbl,
            windowLabel: String(item.window_label || item.windowLabel || item.window?.label || ''),
            usedFraction: usedFrac,
            usedPct: Math.max(0, Math.min(100, Math.round(usedFrac * 100))),
            status: String(item.status || (usedFrac >= 1 ? 'exhausted' : 'ok')),
            resetsAt: Number.isFinite(resetsMs) ? new Date(resetsMs).toISOString() : null,
            plan: plan ? String(plan) : null,
            resetCredits: 0,
            source: 'agy',
        });
    }

    return quotas;
}

const loadSqlite = () => process.getBuiltinModule?.('node:sqlite');

export function engineStatus() {
    const nodeVersion = process.versions.node;
    if (loadSqlite())
        return { nodeVersion, quotas: 'ok', quotaNote: '' };

    return { nodeVersion, quotas: 'unavailable', quotaNote: `Quotas need Node 22.13 or newer. Prism is running on Node ${nodeVersion}.` };
}

function readOmpAuthState() {
    const dbPath = path.join(ompAgentDir(), 'agent.db');
    const empty = { accounts: [], quotas: [], providerMeta: {}, recentModels: [] };
    const sqlite = loadSqlite();
    if (!sqlite || !fs.existsSync(dbPath))
        return empty;

    let db;
    try {
        db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
        const accounts = [];
        try {
            const rows = db.prepare('SELECT id, provider, credential_type, identity_key, created_at, updated_at FROM auth_credentials WHERE disabled_cause IS NULL ORDER BY id ASC').all();
            for (const r of rows) {
                const idInfo = parseIdentityKey(r.identity_key);
                accounts.push({
                    id: r.id,
                    provider: String(r.provider || ''),
                    credentialType: String(r.credential_type || 'oauth'),
                    email: idInfo.email,
                    accountHint: idInfo.hint,
                    createdAt: r.created_at ? new Date(r.created_at * 1000).toISOString() : null,
                    updatedAt: r.updated_at ? new Date(r.updated_at * 1000).toISOString() : null,
                });
            }
        } catch (e) {
            log('auth_credentials read skipped:', e?.message);
        }

        const quotas = [];
        const seen = new Set();
        const providerMeta = {};

        try {
            const cRows = db.prepare("SELECT key, value, expires_at FROM cache WHERE key LIKE 'usage_cache:%'").all();
            for (const c of cRows) {
                let parsed;
                try {
                    parsed = JSON.parse(String(c.value || ''));
                } catch {
                    continue;
                }

                const rep = parsed && typeof parsed.value === 'object' ? parsed.value : parsed;
                if (!rep || typeof rep !== 'object' || !rep.provider)
                    continue;

                const prov = String(rep.provider);
                const meta = rep.metadata && typeof rep.metadata === 'object' ? rep.metadata : {};
                const credits = rep.resetCredits && typeof rep.resetCredits === 'object' ? rep.resetCredits : {};
                const resetCount = Number(credits.availableCount) || 0;
                const plan = meta.subscriptionPlan ? String(meta.subscriptionPlan) : null;
                const planStatus = meta.planStatus ? String(meta.planStatus) : null;
                const email = meta.email ? String(meta.email) : null;
                const fetchedAtMs = Number(rep.fetchedAt) || 0;
                const limits = Array.isArray(rep.limits) ? rep.limits : [];

                const prevMeta = providerMeta[prov];
                if (!prevMeta || fetchedAtMs >= (prevMeta.fetchedAtMs || 0)) {
                    providerMeta[prov] = {
                        provider: prov,
                        email: email || prevMeta?.email || null,
                        plan: plan || prevMeta?.plan || null,
                        planStatus: planStatus || prevMeta?.planStatus || null,
                        resetCredits: resetCount,
                        fetchedAtMs,
                        fetchedAt: fetchedAtMs ? new Date(fetchedAtMs).toISOString() : null,
                        limitCount: limits.length,
                        polled: true,
                    };
                }

                for (const lim of limits) {
                    if (!lim || typeof lim !== 'object')
                        continue;

                    const limitId = String(lim.id || lim.label || '');
                    const key = `${prov}|${limitId}`;
                    if (!limitId || seen.has(key))
                        continue;

                    seen.add(key);
                    const amt = lim.amount && typeof lim.amount === 'object' ? lim.amount : {};
                    const win = lim.window && typeof lim.window === 'object' ? lim.window : {};
                    const fracRaw = Number(amt.usedFraction);
                    const fracCalc = (Number.isFinite(Number(amt.used)) && Number(amt.limit) > 0) ? (Number(amt.used) / Number(amt.limit)) : NaN;
                    const frac = Number.isFinite(fracRaw) ? fracRaw : (Number.isFinite(fracCalc) ? fracCalc : 0);
                    const resetsMs = Number(win.resetsAt) || 0;
                    quotas.push({
                        provider: prov,
                        email,
                        limitId,
                        label: String(lim.label || limitId),
                        windowLabel: String(win.label || ''),
                        usedFraction: frac,
                        usedPct: Math.max(0, Math.min(100, Math.round(frac * 100))),
                        status: String(lim.status || 'ok'),
                        resetsAt: resetsMs ? new Date(resetsMs).toISOString() : null,
                        resetsIn: fmtResetCountdown(resetsMs),
                        plan,
                        resetCredits: resetCount,
                        source: 'omp',
                        recordedAt: fetchedAtMs ? new Date(fetchedAtMs).toISOString() : null,
                    });
                }
            }
        } catch (e) {
            log('usage_cache read skipped:', e?.message);
        }

        try {
            const qRows = db.prepare('SELECT provider, email, limit_id, label, window_label, used_fraction, status, resets_at, recorded_at FROM usage_history ORDER BY recorded_at DESC LIMIT 80').all();
            for (const q of qRows) {
                const prov = String(q.provider || '');
                const limitId = String(q.limit_id || '');
                const key = `${prov}|${limitId}`;
                if (seen.has(key))
                    continue;

                seen.add(key);
                const frac = Number(q.used_fraction);
                const resetsMs = Number(q.resets_at) || 0;
                const pm = providerMeta[prov] || {};
                quotas.push({
                    provider: prov,
                    email: q.email ? String(q.email) : (pm.email || null),
                    limitId,
                    label: String(q.label || limitId),
                    windowLabel: String(q.window_label || ''),
                    usedFraction: Number.isFinite(frac) ? frac : 0,
                    usedPct: Number.isFinite(frac) ? Math.max(0, Math.min(100, Math.round(frac * 100))) : 0,
                    status: String(q.status || 'ok'),
                    resetsAt: resetsMs ? new Date(resetsMs).toISOString() : null,
                    resetsIn: fmtResetCountdown(resetsMs),
                    plan: pm.plan || null,
                    resetCredits: pm.resetCredits || 0,
                    source: 'omp',
                    recordedAt: q.recorded_at ? new Date(Number(q.recorded_at)).toISOString() : null,
                });
            }
        } catch {
        }

        const recentModels = [];
        try {
            const mRows = db.prepare('SELECT model_key, last_used_at FROM model_usage ORDER BY last_used_at DESC LIMIT 20').all();
            for (const m of mRows) {
                recentModels.push({
                    selector: String(m.model_key || ''),
                    lastUsedAt: m.last_used_at ? new Date(Number(m.last_used_at) * 1000).toISOString() : null,
                });
            }
        } catch {
        }

        return { accounts, quotas, providerMeta, recentModels };
    } catch (e) {
        log('agent.db read error:', e?.message);
        return empty;
    } finally {
        try {
            db?.close();
        } catch {
        }
    }
}

const PROBE_EVERY_MS = 5 * 60 * 1000;
const PROBE_DELAY_MS = 150;
const UNITS_EVERY_MS = 3000;
const BINARIES_EVERY_MS = 10000;
const CACHE_VERSION = 1;
const ompCachePath = () => path.join(stateDir(), 'omp-cache.json');
const activeChildren = new Set();
let known = null;
let modelIndex = { models: null, byProvider: {} };
let modelsRead = false;
let probing = null;
let probedAt = -Infinity;
let changeListener = null;

killChildrenOnExit(activeChildren);

export function onOmpChanged(listener) {
    changeListener = listener;
}

function knownOmp() {
    if (!known) {
        const saved = readJson(ompCachePath());
        const usable = saved?.version === CACHE_VERSION && saved.agentDir === ompAgentDir();
        known = usable ? saved.data : { version: '', models: [], config: {}, agyQuotas: [] };
    }

    return known;
}

function publishOmp(part) {
    const firstModels = !modelsRead && 'models' in part;
    const next = { ...knownOmp(), ...part };
    const differs = !isDeepStrictEqual(next, known);
    modelsRead ||= firstModels;
    if (differs) {
        known = next;
        try {
            writeJsonAtomic(ompCachePath(), { version: CACHE_VERSION, agentDir: ompAgentDir(), data: known }, { mode: 0o600 });
        } catch (error) {
            log('could not save the OMP lists:', error.message);
        }
    }

    if (differs || firstModels)
        changeListener?.();
}

function runProgram(bin, args, timeoutMs) {
    return new Promise((resolve) => {
        let child;
        try {
            child = spawnProgram(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (error) {
            resolve({ ok: false, stdout: '', message: error.message });
            return;
        }

        const output = { stdout: '', stderr: '' };
        const finish = (code, problem = '') => {
            clearTimeout(timer);
            activeChildren.delete(child);
            const message = (problem || output.stderr || output.stdout).trim().split(/\r?\n/)[0];
            resolve({ ok: code === 0, stdout: output.stdout, message });
        };
        const timer = setTimeout(() => {
            killChild(child);
            finish(-1, `no answer within ${timeoutMs / 1000} seconds`);
        }, timeoutMs);
        activeChildren.add(child);
        for (const stream of ['stdout', 'stderr']) {
            child[stream].setEncoding('utf8').on('data', (chunk) => {
                output[stream] += chunk;
            });
        }

        child.on('error', (error) => finish(-1, error.message));
        child.on('close', (code) => finish(code));
    });
}

async function readProgramJson(bin, args, timeoutMs) {
    const { stdout, message } = await runProgram(bin, args, timeoutMs);
    try {
        return JSON.parse(stdout.replace(/^\uFEFF/, ''));
    } catch {
        log(`${path.basename(bin)} ${args.join(' ')} failed:`, message);
        return null;
    }
}

function parseModel(raw) {
    const provider = String(raw.provider || '');
    const id = String(raw.id || '');
    return {
        id,
        selector: String(raw.selector || (provider ? `${provider}/${id}` : id)),
        name: String(raw.name || id),
        provider,
        kind: String(raw.kind || 'chat'),
        contextWindow: Number(raw.contextWindow) || 0,
        maxTokens: Number(raw.maxTokens) || 0,
        reasoning: !!raw.reasoning,
        thinking: Array.isArray(raw.thinking) ? raw.thinking : [],
        input: Array.isArray(raw.input) ? raw.input : ['text'],
        cost: raw.cost || null,
        pricingStatus: String(raw.pricingStatus || ''),
    };
}

async function probeVersion(bin) {
    const { ok, stdout } = await runProgram(bin, ['--version'], 10000);
    if (ok)
        publishOmp({ version: /\b\d+\.\d+\.\d+(?:[-+][A-Za-z0-9._-]+)?\b/.exec(stdout)?.[0] || stdout.trim().split(/\r?\n/)[0].slice(0, 32) });
}

async function probeModels(bin) {
    const parsed = await readProgramJson(bin, ['models', '--json'], 30000);
    const list = Array.isArray(parsed) ? parsed : parsed?.models;
    publishOmp({ models: Array.isArray(list) ? list.map(parseModel) : knownOmp().models });
}

async function probeConfig(bin) {
    const parsed = await readProgramJson(bin, ['config', 'list', '--json'], 15000);
    if (!parsed)
        return;

    const entries = Object.entries(parsed).filter(([key]) => ALLOWED_OMP_CONFIG_KEYS.has(key) || key === 'browser.enabled');
    publishOmp({ config: Object.fromEntries(entries.map(([key, entry]) => [key, entry && typeof entry === 'object' && 'value' in entry ? entry.value : entry])) });
}

async function probeAgyQuotas() {
    const bin = findAgyBinary({ fresh: true });
    const parsed = bin ? await readProgramJson(bin, ['usage', '--json'], 15000) : [];
    if (parsed)
        publishOmp({ agyQuotas: parseAgyQuotas(parsed) });
}

async function probe() {
    const bin = findOmpBinary({ fresh: true });
    const ompProbes = bin ? [probeModels(bin), probeVersion(bin), probeConfig(bin)] : [publishOmp({ version: '', models: [], config: {} })];
    await Promise.all([...ompProbes, probeAgyQuotas()]);
    recordQuotaLimits();
}

function recordQuotaLimits() {
    const { quotas, providers } = buildOmpSnapshot().omp;
    const accountCounts = Object.fromEntries(providers.map(({ id, accountCount }) => [id, accountCount]));
    try {
        replaceQuotaLimits(quotaLimits(quotas, accountCounts));
    } catch (error) {
        log('could not save the quota limits:', error.message);
    }
}

export function probeOmp({ delayMs = 0 } = {}) {
    probing ??= delay(delayMs).then(probe).finally(() => {
        probing = null;
        probedAt = performance.now();
    });
    return probing;
}

/** Starting OMP's programs blocks for a moment, so it waits until the first answer is out. */
export function probeOmpIfStale() {
    if (performance.now() - probedAt > PROBE_EVERY_MS)
        void probeOmp({ delayMs: PROBE_DELAY_MS });
}

export const isOmpRefreshing = () => !modelsRead;

export function readOmpModels() {
    const { models } = knownOmp();
    if (modelIndex.models !== models) {
        const byProvider = {};
        for (const model of models.filter((entry) => entry.provider)) {
            (byProvider[model.provider] ??= []).push(model);
        }

        modelIndex = { models, byProvider };
    }

    return modelIndex;
}

function requireOmp() {
    const bin = findOmpBinary({ fresh: true });
    if (!bin)
        throw new Error('OMP was not found on this computer. Install it, then try again.');

    return bin;
}

export async function refreshOmpModels() {
    const { ok, message } = await runProgram(requireOmp(), ['models', 'refresh'], 60000);
    if (!ok)
        throw new Error(`OMP could not refresh its model list: ${message}`);

    await probing;
    await probeOmp();
    const { models, byProvider } = readOmpModels();
    return { totalModels: models.length, providerCount: Object.keys(byProvider).length };
}

export function buildOmpSnapshot(config) {
    const binary = findOmpBinary();
    const { version, agyQuotas } = knownOmp();
    const auth = readOmpAuthState();
    const agyInstalled = !!findAgyBinary();
    const { models, byProvider } = readOmpModels();
    const defaults = config?.ompDefaults && typeof config.ompDefaults === 'object' ? config.ompDefaults : {};
    const ownQuotas = new Set(auth.quotas.map((quota) => `${quota.provider}|${quota.limitId}`));
    const extraQuotas = agyQuotas.filter((quota) => !ownQuotas.has(`${quota.provider}|${quota.limitId}`));
    const allQuotas = [...auth.quotas, ...extraQuotas.map((quota) => ({ ...quota, resetsIn: fmtResetCountdown(quota.resetsAt) }))];

    const providerIds = [];
    const seen = new Set();
    for (const a of auth.accounts) {
        if (a.provider && !seen.has(a.provider)) {
            seen.add(a.provider);
            providerIds.push(a.provider);
        }
    }

    for (const p of Object.keys(byProvider)) {
        if (p && !seen.has(p)) {
            seen.add(p);
            providerIds.push(p);
        }
    }

    const providers = {};
    const ompProviders = [];
    const quotaProviders = [];

    for (const pid of providerIds) {
        const provModels = byProvider[pid] || [];
        const accts = auth.accounts.filter((a) => a.provider === pid);
        const quotas = allQuotas.filter((q) => q.provider === pid);
        const pMeta = (auth.providerMeta && auth.providerMeta[pid]) || {};
        const primaryAcct = accts[0] || null;
        const credType = primaryAcct?.credentialType || 'oauth';
        const pickedDefault = defaults[pid] || '';
        const displayName = prettyProviderName(pid);
        const statusParts = [];
        if (primaryAcct?.email)
            statusParts.push(primaryAcct.email);
        else if (primaryAcct?.accountHint)
            statusParts.push(primaryAcct.accountHint);
        else
            statusParts.push(credType === 'api_key' ? 'API key in OMP' : 'Linked in OMP');

        if (accts.length > 1)
            statusParts.push(`${accts.length} accounts`);

        const profObj = {
            name: 'omp',
            label: displayName,
            authType: credType === 'api_key' ? 'api_key' : 'subscription',
            credentialType: credType,
            source: 'omp',
            ready: provModels.length > 0 || accts.length > 0,
            loggedIn: accts.length > 0 || provModels.length > 0,
            email: primaryAcct?.email || null,
            accountHint: primaryAcct?.accountHint || null,
            accountCount: accts.length,
            statusText: statusParts.join(' · '),
            defaultModel: pickedDefault,
            models: provModels,
            quotas,
            active: true,
        };

        providers[pid] = {
            id: pid,
            displayName,
            subtitle: `Managed by OMP (${credType})`,
            enabled: true,
            source: 'omp',
            activeProfile: 'omp',
            cliInstalled: !!binary,
            cliVersion: version || null,
            supportsSubscription: true,
            supportsApiKey: true,
            quotas,
            profiles: [profObj],
        };

        ompProviders.push({
            id: pid,
            displayName,
            credentialType: credType,
            email: primaryAcct?.email || null,
            accountHint: primaryAcct?.accountHint || null,
            accountCount: accts.length,
            modelCount: provModels.length,
            defaultModel: pickedDefault,
            quotas,
        });

        let statusLabel = 'No quota feed';
        let statusDetail = credType === 'api_key' ? 'Pay-as-you-go API key' : 'No usage endpoint in OMP';
        if (quotas.length > 0) {
            statusLabel = `${quotas.length} active`;
            statusDetail = pMeta.plan || primaryAcct?.email || '';
        } else if (pid === 'antigravity-cli') {
            statusLabel = 'No quota feed';
            statusDetail = agyInstalled ? 'Sign in via agy CLI' : 'Install agy CLI for live pools';
        } else if (pid === 'stencil') {
            statusLabel = 'No active limits';
            statusDetail = pMeta.planStatus === 'none' ? 'Free tier · no plan caps' : 'No limits reported by Stencil';
        } else if (pMeta.polled) {
            statusLabel = 'No active limits';
            statusDetail = primaryAcct?.email || 'No limits reported';
        }

        quotaProviders.push({
            provider: pid,
            displayName,
            email: primaryAcct?.email || pMeta.email || null,
            plan: pMeta.plan || null,
            planStatus: pMeta.planStatus || null,
            resetCredits: Number(pMeta.resetCredits) || 0,
            limitCount: quotas.length,
            hasQuotas: quotas.length > 0,
            statusLabel,
            statusDetail,
            source: quotas[0]?.source || 'omp',
        });
    }

    return {
        omp: {
            installed: !!binary,
            binary: binary || '',
            version,
            totalModels: models.length,
            providerCount: ompProviders.length,
            accountCount: auth.accounts.length,
            providers: ompProviders,
            accounts: auth.accounts,
            quotas: allQuotas,
            quotaProviders,
            agyCliInstalled: agyInstalled,
            recentModels: auth.recentModels,
            loginCatalog: OMP_LOGIN_PROVIDERS,
        },
        providers,
    };
}

// ----------------------------------------------------------------- OMP Config & Disassembler

const ALLOWED_OMP_CONFIG_KEYS = new Set([
  'disassembler.backend',
  'disassembler.maxOpen',
  'disassembler.idleCloseSec',
  'ida.installDir',
  'ida.python',
  'ghidra.installDir',
  'ghidra.python',
  'binja.installDir',
  'binja.python',
  'defaultThinkingLevel',
]);

/** While OMP's own browser is on, OMP leaves out browser servers from mcp.json. */
export const ompBrowserEnabled = () => String(knownOmp().config['browser.enabled'] ?? true) !== 'false';

export async function setOmpConfig(key, value) {
    if (!ALLOWED_OMP_CONFIG_KEYS.has(key))
        throw new Error(`Unsupported OMP config key: ${key}`);

    const bin = requireOmp();
    const text = String(value ?? '');
    const { ok, message } = await runProgram(bin, text ? ['config', 'set', key, text] : ['config', 'reset', key], 15000);
    if (!ok)
        throw new Error(`OMP did not accept ${key}: ${message}`);

    await probeConfig(bin);
    return { key, value: text };
}

function detectIdaInstall(cfgDir) {
  const candidates = [];
  if (cfgDir) candidates.push(cfgDir);
  if (process.env.IDADIR) candidates.push(process.env.IDADIR);
  if (IS_WIN) {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    try {
      for (const name of fs.readdirSync(pf)) {
        if (/^IDA\s+(?:Professional|Pro|Home|Free)/i.test(name)) {
          candidates.push(path.join(pf, name));
        }
      }
    } catch { /* ignore */ }
  } else if (IS_MAC) {
    try {
      for (const name of fs.readdirSync('/Applications')) {
        if (/^IDA/i.test(name)) candidates.push(path.join('/Applications', name));
      }
    } catch { /* ignore */ }
  } else {
    for (const root of ['/opt', path.join(os.homedir(), 'ida')]) {
      try {
        for (const name of fs.readdirSync(root)) {
          if (/^ida/i.test(name)) candidates.push(path.join(root, name));
        }
      } catch { /* ignore */ }
    }
  }
  for (const dir of candidates) {
    try {
      if (!fs.statSync(dir).isDirectory()) continue;
      const verM = path.basename(dir).match(/(\d+(?:\.\d+)+)/);
      return { installed: true, status: 'ready', version: verM ? verM[1] : 'installed', path: dir };
    } catch { /* next */ }
  }
  return { installed: false, status: 'not_found', version: '', path: '' };
}

function detectGhidraInstall(cfgDir) {
  const candidates = [];
  if (cfgDir) candidates.push(cfgDir);
  if (process.env.GHIDRA_INSTALL_DIR) candidates.push(process.env.GHIDRA_INSTALL_DIR);
  const ompDir = ompAgentDir();
  for (const base of [ompDir, path.join(ompDir, 'disasm'), path.join(os.homedir(), '.omp')]) {
    try {
      for (const name of fs.readdirSync(base)) {
        if (/^ghidra/i.test(name)) candidates.push(path.join(base, name));
      }
    } catch { /* ignore */ }
  }
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'Ghidra', 'application.properties'))) {
        const verM = path.basename(dir).match(/(\d+(?:\.\d+)+)/);
        return { installed: true, status: 'ready', version: verM ? verM[1] : 'installed', path: dir };
      }
    } catch { /* next */ }
  }
  return { installed: false, status: 'auto-provision', version: '12.2', path: '' };
}

function detectBinjaInstall(cfgDir) {
  const candidates = [];
  if (cfgDir) candidates.push(cfgDir);
  if (process.env.BN_INSTALL_DIR) candidates.push(process.env.BN_INSTALL_DIR);
  if (IS_WIN) {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(path.join(localApp, 'Vector35', 'BinaryNinja'));
    candidates.push('C:\\Program Files\\Vector35\\BinaryNinja');
  } else if (IS_MAC) {
    candidates.push('/Applications/Binary Ninja.app');
  }
  for (const dir of candidates) {
    try {
      if (fs.statSync(dir).isDirectory()) {
        return { installed: true, status: 'ready', version: 'installed', path: dir };
      }
    } catch { /* next */ }
  }
  return { installed: false, status: 'not_found', version: '', path: '' };
}

const disasmUnits = { list: [], at: 0, reading: null };
const workspaceBinaries = new Map();

async function readDisasmUnits() {
    const bin = findOmpBinary();
    const parsed = bin ? await readProgramJson(bin, ['ps', '--all', '--json'], 10000) : { reports: [] };
    if (!Array.isArray(parsed?.reports))
        return;

    const found = parsed.reports.flatMap((report) => (Array.isArray(report?.units) ? report.units : []).map((unit) => ({ report, unit })));
    const units = found.filter(({ unit }) => /disasm|ida|ghidra|binja/i.test(unit.kind || '') || /disasm/i.test(unit.key || '')).map(({ report, unit }) => ({
        id: String(unit.id || unit.key || ''),
        key: String(unit.key || ''),
        kind: String(unit.kind || ''),
        label: String(unit.label || unit.key || unit.id || ''),
        status: String(unit.status || unit.state || 'running'),
        pid: Number(unit.pid) || 0,
        scope: String(report.scope?.path || report.scope?.kind || 'global'),
    }));
    if (isDeepStrictEqual(units, disasmUnits.list))
        return;

    disasmUnits.list = units;
    changeListener?.();
}

function refreshDisasmUnits() {
    disasmUnits.reading ??= readDisasmUnits().finally(() => {
        disasmUnits.reading = null;
        disasmUnits.at = Date.now();
    });
    return disasmUnits.reading;
}

export function refreshDisassembler(workspaceDir) {
    if (Date.now() - disasmUnits.at > UNITS_EVERY_MS)
        void refreshDisasmUnits();

    if (Date.now() - (workspaceBinaries.get(workspaceDir)?.at || 0) > BINARIES_EVERY_MS)
        workspaceBinaries.set(workspaceDir, { at: Date.now(), list: scanWorkspaceBinaries(workspaceDir) });
}

export async function stopOmpDisasmUnit(id) {
    const { ok, message } = await runProgram(requireOmp(), ['ps', 'stop', String(id)], 15000);
    if (!ok)
        throw new Error(`OMP could not stop ${id}: ${message}`);

    await disasmUnits.reading;
    await refreshDisasmUnits();
}

const BIN_EXTS = new Set(['.exe', '.dll', '.sys', '.so', '.dylib', '.elf', '.wasm', '.i64', '.idb', '.bndb']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.next', '.cache', '.omp', '.claude']);

export function scanWorkspaceBinaries(workspaceDir, limit = 20) {
  if (!workspaceDir || !fs.existsSync(workspaceDir)) return [];
  const root = path.resolve(workspaceDir);
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3 || found.length >= limit) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (found.length >= limit) break;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(path.join(dir, e.name), depth + 1);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (!BIN_EXTS.has(ext)) continue;
        const full = path.join(dir, e.name);
        try {
          const st = fs.statSync(full);
          found.push({
            name: e.name,
            relPath: path.relative(root, full).replace(/\\/g, '/'),
            fullPath: full,
            ext: ext.slice(1),
            sizeBytes: st.size,
            isDatabase: ext === '.i64' || ext === '.idb' || ext === '.bndb',
            mtimeMs: st.mtimeMs,
          });
        } catch { /* ignore */ }
      }
    }
  };
  walk(root, 0);
  found.sort((a, b) => (b.isDatabase - a.isDatabase) || (b.mtimeMs - a.mtimeMs));
  return found;
}

export function buildDisassemblerState(workspaceDir) {
  const cfg = knownOmp().config;
  const ida = detectIdaInstall(cfg['ida.installDir']);
  const ghidra = detectGhidraInstall(cfg['ghidra.installDir']);
  const binja = detectBinjaInstall(cfg['binja.installDir']);
  const activeBackend = String(cfg['disassembler.backend'] || 'auto');
  const resolvedBackend = activeBackend !== 'auto'
    ? activeBackend
    : (ida.installed ? 'ida' : ghidra.installed ? 'ghidra' : 'static');
  return {
    backend: activeBackend,
    resolvedBackend,
    maxOpen: Number(cfg['disassembler.maxOpen']) || 4,
    idleCloseSec: cfg['disassembler.idleCloseSec'] !== undefined ? Number(cfg['disassembler.idleCloseSec']) : 900,
    storeDir: ompAgentDir(),
    backends: [
      { id: 'ida', name: 'IDA Pro', ...ida, detail: ida.installed ? `IDA ${ida.version} (${ida.path})` : 'Not found (checks $IDADIR & standard install paths)' },
      { id: 'ghidra', name: 'Ghidra', ...ghidra, detail: ghidra.installed ? `Ghidra ${ghidra.version} (${ghidra.path})` : 'Auto-provisions Ghidra 12.2 + Temurin JDK 25 on first use' },
      { id: 'binja', name: 'Binary Ninja', ...binja, detail: binja.installed ? `Binary Ninja (${binja.path})` : 'Not found (opt-in; checks $BN_INSTALL_DIR)' },
      { id: 'static', name: 'Static Engine', installed: true, status: 'ready', version: 'built-in', path: '', detail: 'Instant built-in ELF, PE, Mach-O & WebAssembly disassembly' },
    ],
    openUnits: disasmUnits.list,
    workspaceBinaries: workspaceBinaries.get(workspaceDir)?.list ?? [],
  };
}
