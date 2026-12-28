#!/usr/bin/env node
// Private stdio NDJSON RPC bridge for Tern's native host.luau — AI Orchestrator v5.0 (Made by icecubes).
// ZERO TCP ports, ZERO HTTP servers, ZERO website URLs.
// Connects in-process to the MCP server (server.mjs) over InMemoryTransport.
globalThis.__AI_HUB_EMBEDDED__ = true;

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { configStatus, loadConfig, mapSyncProvider, secureStateFolder } from './lib/store.mjs';
import { onMcpHealthChanged } from './lib/mcps.mjs';
import { resolveProject } from './lib/projects.mjs';
import { buildOmpSnapshot, onOmpChanged, probeOmpIfStale, scanWorkspaceBinaries } from './lib/omp.mjs';
import { READING_VIEW, buildVaultGraph, indexVault, readVaultNote, writeVaultNote } from './lib/vault.mjs';
import { listRuns, getRunDetail } from './lib/runs.mjs';
import { runOps } from './lib/run-ops.mjs';
import { syncPrismToOmp } from './lib/omp-sync.mjs';
import { createChangeFeed } from './lib/watch.mjs';
import {
  vaultServer,
  buildSnapshot,
  resolveScopedContext,
  ensureProjectVault,
  VERSION,
  PLUGIN_ROOT,
} from './server.mjs';

const log = (...a) => console.error('[ai-hub:rpc]', ...a);

const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const mcpClient = new Client({ name: 'ai-hub-rpc', version: VERSION }, { capabilities: {} });
await vaultServer.connect(serverTransport);
await mcpClient.connect(clientTransport);

const BROWSE_BIN_EXTS = new Set(['.exe', '.dll', '.sys', '.so', '.dylib', '.elf', '.wasm', '.i64', '.idb', '.bndb', '.pdb', '.dmp']);

function listSystemDrives() {
    if (process.platform !== 'win32')
        return [{ label: '/', path: '/' }];

    const drives = [];
    for (let code = 67; code <= 90; code++) {
        const root = `${String.fromCharCode(code)}:\\`;
        try {
            if (fs.existsSync(root))
                drives.push({ label: `${String.fromCharCode(code)}:`, path: root });
        } catch {
        }
    }

    return drives;
}

function buildBreadcrumbs(dirPath) {
    const clean = path.resolve(dirPath);
    const parsed = path.parse(clean);
    const root = parsed.root || '/';
    const rel = clean.slice(root.length);
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    const rootLabel = root.replace(/[\\/]+$/, '') || '/';
    const crumbs = [{ label: rootLabel, path: root }];
    let acc = root;
    for (const part of parts) {
        acc = path.join(acc, part);
        crumbs.push({ label: part, path: acc });
    }

    return crumbs;
}

function browseFilesystem({ dir, projectDir, mustExist = false }) {
    if (mustExist && !fs.existsSync(dir))
        throw new Error(`${dir} does not exist.`);

    const home = os.homedir();
    const drives = listSystemDrives();
    const places = [];
    const seenPlaces = new Set();
    const addPlace = (label, p) => {
        if (!p)
            return;

        try {
            const abs = path.resolve(p);
            const key = abs.toLowerCase();
            if (seenPlaces.has(key) || !fs.statSync(abs).isDirectory())
                return;

            seenPlaces.add(key);
            places.push({ label, path: abs });
        } catch {
        }
    };
    addPlace('Project', projectDir);
    addPlace('Home', home);
    addPlace('Desktop', path.join(home, 'Desktop'));
    addPlace('Downloads', path.join(home, 'Downloads'));
    addPlace('Documents', path.join(home, 'Documents'));

    let target = String(dir || '').trim();
    if (target) {
        try {
            const st = fs.statSync(target);
            if (!st.isDirectory())
                target = path.dirname(target);
        } catch {
            const parent = path.dirname(target);
            try {
                if (parent && fs.statSync(parent).isDirectory())
                    target = parent;
                else
                    target = '';
            } catch {
                target = '';
            }
        }
    }

    if (!target)
        target = (projectDir && fs.existsSync(projectDir)) ? projectDir : home;

    const absDir = path.resolve(target);
    const parentCandidate = path.dirname(absDir);
    const parentDir = parentCandidate && parentCandidate !== absDir ? parentCandidate : '';
    const breadcrumbs = buildBreadcrumbs(absDir);

    const folders = [];
    const files = [];
    let error = '';
    try {
        const ents = fs.readdirSync(absDir, { withFileTypes: true });
        for (const e of ents) {
            const fullPath = path.join(absDir, e.name);
            let isDir = e.isDirectory();
            let sizeBytes = 0;
            if (!isDir && e.isSymbolicLink()) {
                try {
                    const st = fs.statSync(fullPath);
                    isDir = st.isDirectory();
                    sizeBytes = st.size || 0;
                } catch {
                    continue;
                }
            }

            if (isDir) {
                folders.push({ name: e.name, path: fullPath, isDir: true, ext: '', isBinary: false, sizeBytes: 0 });
            } else {
                const ext = path.extname(e.name).toLowerCase();
                const isBinary = BROWSE_BIN_EXTS.has(ext);
                try {
                    sizeBytes = fs.statSync(fullPath).size || 0;
                } catch {
                }

                files.push({ name: e.name, path: fullPath, isDir: false, ext: ext.replace(/^\./, ''), isBinary, sizeBytes });
            }
        }
    } catch (e) {
        error = String(e?.message || 'Cannot open folder');
    }

    folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    files.sort((a, b) => {
        if (a.isBinary !== b.isBinary)
            return a.isBinary ? -1 : 1;

        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    const entries = [...folders.slice(0, 220), ...files.slice(0, 260)];
    return {
        dir: absDir,
        parentDir,
        breadcrumbs,
        places,
        drives,
        entries,
        folderCount: folders.length,
        fileCount: files.length,
        binaryCount: files.filter((f) => f.isBinary).length,
        error,
    };
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function openProject(hint) {
    const scope = resolveScopedContext(undefined, hint || undefined);
    return { scope, ...ensureProjectVault(scope.projectHint) };
}

function buildSummary({ project: projectHint }) {
  const { root, project } = openProject(projectHint);
  const cfg = loadConfig();
  let noteCount = 0;
  let recentNotes = [];
  try {
    const index = indexVault(root, 12);
    noteCount = index.total;
    recentNotes = index.notes.map((n) => ({
      path: n.path,
      title: n.title || path.basename(n.path, '.md'),
      folder: n.folder || '',
    }));
  } catch { /* ignore */ }
  let activeRuns = 0;
  let totalRuns = 0;
  let recentRuns = [];
  try {
    const r = listRuns({ project: project.id, limit: 20 });
    activeRuns = r.activeCount;
    totalRuns = r.counts.all;
    recentRuns = (r.runs || []).slice(0, 8).map((x) => ({
      id: x.id,
      status: x.status,
      category: x.category || 'general',
      model: x.model || '',
      provider: x.provider || '',
      taskId: x.taskId || '',
      promptPreview: x.promptPreview || '',
      currentAction: x.currentAction || '',
      durationMs: x.durationMs || 0,
    }));
  } catch { /* ignore */ }
  let readyProvidersCount = 0;
  let enabledProviders = [];
  try {
    const ompSnap = buildOmpSnapshot(cfg);
    readyProvidersCount = ompSnap.omp.providerCount;
    enabledProviders = ompSnap.omp.providers.map((p) => p.id);
  } catch { /* ignore */ }
  return {
    version: VERSION,
    projectId: project.id,
    projectName: project.name,
    workspacePath: project.workspacePath || '',
    vaultPath: root,
    noteCount,
    recentNotes,
    activeRuns,
    totalRuns,
    recentRuns,
    enabledProviders,
    readyProvidersCount,
    routesCount: Object.keys(cfg.categories || {}).length,
    mcpsCount: Object.keys(cfg.mcps || {}).length,
    notesCount: (cfg.notes || []).filter((n) => n.enabled).length,
  };
}

function readRunDetail(id, projectId) {
    let run;
    try {
        run = getRunDetail(id, { project: projectId });
    } catch {
        return null;
    }

    const { steps = [], outputTail = '', prompt = '' } = run;
    return { ...run, steps: steps.slice(-60), outputTail: outputTail.slice(-12000), prompt: prompt.slice(0, 8000) };
}

function readNoteDoc(root, notePath) {
    let note;
    try {
        note = readVaultNote(root, notePath, READING_VIEW);
    } catch {
        return null;
    }

    const { path: rel, title, content, frontmatter, lineCount, shownLines, truncated, wordCount, tags, links, backlinks, version } = note;
    return { path: rel, title, content, frontmatter, lineCount, shownLines, truncated, wordCount, tags, links: links.slice(0, 40), backlinks: backlinks.slice(0, 40), version };
}

const GRAPH_NODES = 120;
const GRAPH_EDGES = 260;

function readGraph(root) {
    const { nodes, edges } = buildVaultGraph(root);
    const shown = nodes.length > GRAPH_NODES ? [...nodes].sort((a, b) => b.degree - a.degree).slice(0, GRAPH_NODES) : nodes;
    const ids = new Set(shown.map((node) => node.id));
    return {
        isPartial: shown.length < nodes.length,
        nodes: shown.map((node) => ({ ...node, path: node.path || node.id, label: node.title })),
        edges: edges.filter(({ source, target }) => ids.has(source) && ids.has(target)).slice(0, GRAPH_EDGES),
    };
}

async function buildFullState({ project: projectHint, selectedRunId, selectedNotePath, includeGraph, tab }) {
    const { scope, root, project } = openProject(projectHint);
    const snapshot = await buildSnapshot({ ...scope, tab });
    const runId = selectedRunId || snapshot.runsSummary.runs[0]?.id;
    const notePath = selectedNotePath || snapshot.vault.notes[0]?.path;
    return {
        version: VERSION,
        snapshot,
        runDetail: runId ? readRunDetail(runId, project.id) : null,
        noteDoc: notePath ? readNoteDoc(root, notePath) : null,
        vaultGraph: includeGraph === false ? null : readGraph(root),
    };
}

function syncOmp() {
    const cfg = configStatus().state === 'ok' ? loadConfig() : null;
    syncPrismToOmp({ cfg, mapProvider: mapSyncProvider, pluginRoot: PLUGIN_ROOT, log });
}

const PROBE_CHECK_MS = 60000;
let probeTimer = null;
const changes = createChangeFeed({
    send: (areas) => send({ event: 'changed', areas }),
    describeProject: (hint) => {
        const { root, project } = openProject(hint);
        return { id: project.id, root };
    },
    readConfig: loadConfig,
    onSettingsFile: syncOmp,
});
onMcpHealthChanged(() => changes.notify('config'));
onOmpChanged(() => {
    syncOmp();
    changes.notify('omp');
});

function watchProjects({ projects = [] }) {
    const watching = changes.watch(projects);
    clearInterval(probeTimer);
    if (watching) {
        probeOmpIfStale();
        probeTimer = setInterval(probeOmpIfStale, PROBE_CHECK_MS);
    }

    return { watching };
}

const operations = {
    ping: () => ({ version: VERSION, pid: process.pid }),
    summary: buildSummary,
    state: buildFullState,
    vault_read: ({ project, path: notePath = '', full }) => readVaultNote(openProject(project).root, notePath, full ? { full } : READING_VIEW),
    vault_save: ({ project, path: notePath, content, baseVersion = '' }) => {
        const saved = writeVaultNote(openProject(project).root, notePath, content, { baseVersion });
        return { path: saved.path, version: saved.version };
    },
    vault_index: ({ project: hint }) => {
        const { root, project } = openProject(hint);
        return { projectName: project.name, ...indexVault(root) };
    },
    watch: watchProjects,
    project_ids: ({ folders }) => {
        const cfg = loadConfig();
        return Object.fromEntries(folders.map((folder) => [folder, resolveProject(cfg, folder).id]));
    },
    scan_disasm_dir: ({ dir = '' }) => ({ dir: dir.trim(), binaries: scanWorkspaceBinaries(dir.trim(), 40) }),
    browse_fs: browseFilesystem,
    ...runOps,
};

async function callTool(name, args) {
    const result = await mcpClient.callTool({ name, arguments: args });
    const text = result.content.filter((part) => part.type === 'text').map((part) => part.text).join('\n').trim();
    return { ok: !result.isError, text, data: result.structuredContent || null, error: result.isError ? text || 'Tool failed' : undefined };
}

async function answer({ op, tool, args, argsJson }) {
    if (tool)
        return callTool(tool, argsJson === undefined ? args || {} : JSON.parse(argsJson));

    if (!Object.hasOwn(operations, op))
        return { ok: false, error: `Unknown op: ${op}` };

    return { ok: true, data: await operations[op](args || {}) };
}

async function handle(request) {
    try {
        send({ id: request.id, ...await answer(request) });
    } catch (error) {
        send({ id: request.id, ok: false, error: error.message, data: error.data });
    }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const s = line.trim();
  if (!s) return;
  let req;
  try { req = JSON.parse(s); } catch { return; }
  void handle(req);
});
rl.on('close', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

secureStateFolder();
syncOmp();
send({ ready: true, version: VERSION, pid: process.pid });
log(`stdio RPC ready (v${VERSION}, pid ${process.pid})`);
probeOmpIfStale();
