// AI Orchestrator Vault: a zero-dependency, built-in Markdown memory engine (replaces the external Obsidian app/MCP).
// Notes are plain `.md` files with optional YAML frontmatter, #tags and [[wikilinks]] — still openable in any editor.
// Node >= 18 built-ins only. NOTE: stdout is the JSON-RPC channel — never print to it (log to stderr only).
import fs from 'node:fs';
import path from 'node:path';
import { stateDir, expandHome, hashText, readJson, readText, renameWhenFree, updateSharedFile, withLock, writeFileAtomic, writeJsonAtomic } from './files.mjs';
import { PROJECT_ID_RE, slugifyProject, normalizeWorkspacePath, resolveVaultsRoot, projectVaultDir, resolveProject } from './projects.mjs';

const log = (...a) => console.error('[ai-hub:vault]', ...a);

const MAX_NOTE_BYTES = 5 * 1024 * 1024;
const MAX_FILES = 20000;
const MAX_DEPTH = 24;
const MAX_GHOSTS = 200;
const MAX_SCANNED_LINE = 4096;
const VAULT_MARKER = '.prism-vault';
const VAULT_ENTRIES = new Set([VAULT_MARKER, '00-Overview.md', '01-Active.md', '02-Notes', '03-Sessions', '04-Decisions', '05-Contacts', '99-Templates']);
const SKIP_DIRS = new Set(['node_modules']);
const HIDDEN_TOP = new Set(['.git', '.obsidian', '.trash']);
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;

// ------------------------------------------------------------------- paths

function countMd(root) {
  let n = 0;
  const rec = (dir, depth) => {
    if (depth > MAX_DEPTH || n >= MAX_FILES) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name) || e.isSymbolicLink()) continue;
      if (e.isDirectory()) rec(path.join(dir, e.name), depth + 1);
      else if (e.isFile() && /\.md$/i.test(e.name)) n++;
    }
  };
  rec(root, 0);
  return n;
}

/** Prism made this folder: it has the marker, or the numbered files and folders older versions created without one. */
function looksLikeVault(dir) {
    try {
        return fs.readdirSync(dir).some((name) => VAULT_ENTRIES.has(name));
    } catch {
        return false;
    }
}

function projectRecords(cfg) {
  const reg = cfg?.vault?.projects && typeof cfg.vault.projects === 'object' ? cfg.vault.projects : {};
  const map = new Map();
  for (const [id, p] of Object.entries(reg)) {
    if (!p || typeof p !== 'object') continue;
    map.set(id, { id, name: String(p.name || id), workspacePath: String(p.workspacePath || ''), path: projectVaultDir(cfg, id), lastOpenedAt: String(p.lastOpenedAt || '') });
  }
  const root = resolveVaultsRoot(cfg);
  let ents = []; try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { /* root not created yet */ }
  const isOwnRoot = root === path.join(stateDir(), 'vaults');
  for (const e of ents) {
    if (e.name.startsWith('.') || !e.isDirectory() || map.has(e.name) || !PROJECT_ID_RE.test(e.name)) continue;
    if (!isOwnRoot && !looksLikeVault(path.join(root, e.name))) continue;
    map.set(e.name, { id: e.name, name: e.name, workspacePath: '', path: path.join(root, e.name), lastOpenedAt: '' });
  }
  return map;
}

export function listProjectVaults(cfg) {
  const map = projectRecords(cfg);
  if (!map.size) map.set('general', { id: 'general', name: 'general', workspacePath: '', path: path.join(resolveVaultsRoot(cfg), 'general'), lastOpenedAt: '' });
  const active = cfg?.vault?.activeProject;
  return [...map.values()].map((p) => ({ ...p, noteCount: countMd(p.path) }))
    .sort((a, b) => (b.id === active) - (a.id === active) || (a.lastOpenedAt < b.lastOpenedAt ? 1 : a.lastOpenedAt > b.lastOpenedAt ? -1 : 0) || (a.id < b.id ? -1 : 1));
}

/** Resolve which project vault to use: `{ id, name, workspacePath, path }`. Throws when a given name matches no project. */
export function resolveProjectVault(cfg, projectHint) {
  const hint = typeof projectHint === 'string' ? projectHint.trim() : '';
  const envVault = process.env.AI_ORCHESTRATOR_VAULT;
  if (envVault && envVault.trim() && !hint) {
    const base = path.basename(path.resolve(envVault));
    return { id: process.env.AI_ORCHESTRATOR_PROJECT || slugifyProject(base), name: process.env.AI_ORCHESTRATOR_PROJECT || base, workspacePath: '', path: path.resolve(envVault) };
  }
  const pick = (p) => ({ id: p.id, name: p.name, workspacePath: p.workspacePath, path: p.path });
  const map = projectRecords(cfg);
  const all = [...map.values()];
  if (hint) {
    const lh = hint.toLowerCase();
    const nh = normalizeWorkspacePath(hint);
    const hit = map.get(lh) || all.find((p) => p.workspacePath && normalizeWorkspacePath(p.workspacePath) === nh) || all.find((p) => p.name.toLowerCase() === lh);
    if (hit) return pick(hit);
    if (/[\\/]/.test(hint)) return pick(resolveProject(cfg, hint));
    if (PROJECT_ID_RE.test(lh)) return { id: lh, name: lh === 'general' ? 'General' : lh, workspacePath: '', path: projectVaultDir(cfg, lh) };
    const slug = map.get(slugifyProject(hint));
    if (slug && slug.id !== 'general') return pick(slug);
    throw new Error(`There is no project called "${hint}". Known projects: ${[...map.keys()].join(', ') || 'none yet'}. Pass the project folder or one of these names.`);
  }
  const reg = cfg?.vault?.projects && typeof cfg.vault.projects === 'object' ? cfg.vault.projects : {};
  const id = [cfg?.vault?.activeProject, Object.keys(reg)[0]].find((x) => typeof x === 'string' && PROJECT_ID_RE.test(x)) || 'general';
  return map.has(id) ? pick(map.get(id)) : { id, name: id, workspacePath: '', path: projectVaultDir(cfg, id) };
}

// ------------------------------------------------------------------ conversation -> project map

const CONVERSATION_MAP_MAX = 250;

export function conversationMapPath() {
  return path.join(stateDir(), 'conversation-map.json');
}

/** `{ [conversationId]: { project, workspacePath, updatedAt } }`; `{}` when missing or invalid. */
export function readConversationMap() {
  const m = readJson(conversationMapPath());
  return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
}

export function lookupConversationProject(convId) {
  if (!convId) return null;
  const hit = readConversationMap()[String(convId)];
  return hit && typeof hit === 'object' && hit.project ? { project: String(hit.project), workspacePath: hit.workspacePath || '', updatedAt: hit.updatedAt || '' } : null;
}

export function recordConversationProject(convId, projectId, workspacePath = '') {
    if (!convId || !projectId)
        return;

    withLock(conversationMapPath(), () => {
        const map = readConversationMap();
        map[String(convId)] = { project: String(projectId), workspacePath: String(workspacePath || ''), updatedAt: new Date().toISOString() };
        const newest = Object.entries(map).sort(([, a], [, b]) => String(b?.updatedAt || '').localeCompare(String(a?.updatedAt || '')));
        writeJsonAtomic(conversationMapPath(), Object.fromEntries(newest.slice(0, CONVERSATION_MAP_MAX)));
    });
}

/**
 * Validate a vault-relative note path and return it normalized (forward slashes, no leading `/`, `.md` appended when
 * the name has no extension). Throws on traversal, null bytes, absolute/drive paths, dot-folders/files and non-.md files.
 */
export function safeRelPath(relPath) {
  if (typeof relPath !== 'string') throw new Error('Note path must be a string');
  if (/[\u0000-\u001f\u007f]/.test(relPath)) throw new Error('Note paths cannot contain control characters');
  let p = relPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!p) throw new Error('Note path is empty');
  if (/^[a-zA-Z]:/.test(p)) throw new Error(`Absolute paths are not allowed: ${relPath}`);
  const segs = p.split('/').filter((s) => s !== '' && s !== '.');
  if (!segs.length) throw new Error('Note path is empty');
  for (const s of segs) {
    if (s === '..') throw new Error(`Path traversal is not allowed: ${relPath}`);
    if (HIDDEN_TOP.has(s.toLowerCase()) || s.startsWith('.')) throw new Error(`Hidden files/folders are not allowed: ${relPath}`);
  }
  p = segs.join('/');
  const last = segs[segs.length - 1];
  if (!/\.md$/i.test(last)) {
    if (/\.[a-z][a-z0-9]{0,5}$/i.test(last)) throw new Error(`Only .md notes are supported: ${relPath}`);
    p += '.md';
  }
  return p;
}

function assertPortableName(rel) {
    const segment = rel.split('/').find((part) => /[<>:"|?*]|[. ]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part));
    if (segment)
        throw new Error(`"${segment}" cannot be used as a note or folder name because Windows cannot store it. Leave out < > : " | ? * and do not end a name with a dot or space.`);
}

/** Vault path and absolute path of a note, spelled as on disk. The target, with links resolved, always stays inside the vault. */
export function resolveSafePath(vaultRoot, relPath) {
    const rel = safeRelPath(relPath);
    const root = path.resolve(vaultRoot);
    const abs = path.resolve(root, ...rel.split('/'));
    if (!abs.startsWith(root + path.sep))
        throw new Error(`Path escapes the vault: ${relPath}`);

    if (!fs.existsSync(root))
        return { rel, abs };

    let existing = abs;
    while (!fs.existsSync(existing)) {
        existing = path.dirname(existing);
    }

    const realRoot = fs.realpathSync.native(root);
    const onDisk = path.join(fs.realpathSync.native(existing), path.relative(existing, abs));
    const inside = path.relative(realRoot, onDisk);
    if (!inside || path.isAbsolute(inside) || inside.split(path.sep)[0] === '..')
        throw new Error(`Path escapes the vault: ${relPath}`);

    return { rel: toPosix(inside), abs: path.join(root, inside) };
}

const toPosix = (p) => p.split(path.sep).join('/');
const stripMd = (p) => p.replace(/\.md$/i, '');
const baseName = (rel) => stripMd(rel.slice(rel.lastIndexOf('/') + 1));
const folderOf = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const splitLines = (raw) => { const l = raw.split(/\r?\n/); if (l.length > 1 && l[l.length - 1] === '') l.pop(); return l; };

// --------------------------------------------------------------- templates

const VAULT_TEMPLATE_ALIASES = {
  blank: 'blank',
  note: 'note',
  session: 'session',
  'session-log': 'session',
  'worker-report': 'worker-report',
  report: 'worker-report',
  decision: 'decision',
  adr: 'decision',
  contact: 'contact',
  overview: 'overview',
  active: 'active'
};
const BACKEND_TEMPLATES = {
  blank: ({ title }) => `# ${title}

`,
  note: ({ title, date }) => `---
title: ${title}
type: note
updated: ${date}
tags: [note]
---

# ${title}

## Summary

## Details

## Related
`,
  session: ({ title, date }) => `---
title: ${title}
type: session
updated: ${date}
tags: [session]
---

# ${title}

## Goal

## What was done

## Findings

## Next steps

## Related
`,
  'worker-report': ({ title, date }) => `---
title: ${title}
type: worker-report
status: done
updated: ${date}
tags: [worker-report]
---

# ${title}

## Status

## Summary

## Files Changed

## Verification

## Next / Blockers

## Related
`,
  decision: ({ title, date }) => `---
title: ${title}
type: decision
status: accepted
updated: ${date}
tags: [decision, adr]
---

# ADR: ${title}

## Context

## Decision

## Consequences

## Related
`,
  contact: ({ title, date }) => `---
title: ${title}
type: contact
updated: ${date}
tags: [contact]
---

# ${title}

## Role

## Contact

## Notes
`,
  overview: ({ title, date, workspacePath }) => `---
title: ${JSON.stringify(title)}
${workspacePath ? `workspace: ${JSON.stringify(String(workspacePath))}
` : ''}type: overview
updated: ${date}
tags: [overview]
---

# ${title}

## Architecture

## Key Paths

## Notes
`,
  active: ({ title, date }) => `---
title: ${title}
type: active-context
updated: ${date}
tags: [active-context]
---

# ${title}

## Current Focus

## In Progress

## Blockers

## Recent Decisions
`
};

export function listVaultTemplateIds() {
  return Object.keys(BACKEND_TEMPLATES);
}

export function renderVaultTemplate(templateId, opts = {}) {
  const key = VAULT_TEMPLATE_ALIASES[String(templateId || 'note').trim().toLowerCase()];
  if (!key || !BACKEND_TEMPLATES[key]) throw new Error(`Unknown template "${templateId}". Available: ${listVaultTemplateIds().join(', ')}`);
  const date = new Date().toISOString().slice(0, 10);
  const title = String(opts.title || (key === 'active' ? 'Active Context' : key === 'worker-report' ? 'Worker Report' : key === 'session' ? `Session ${date}` : 'Untitled')).replace(/[\r\n]+/g, ' ').trim();
  const base = BACKEND_TEMPLATES[key]({ title, date, workspacePath: opts.workspacePath || '' });
  const body = typeof opts.content === 'string' ? opts.content.trim() : '';
  if (!body) return base;
  if (/^---\r?\n/.test(body)) return body.endsWith("\n") ? body : `${body}
`;
  const fmEnd = base.indexOf("\n---\n");
  if (fmEnd >= 0) {
    const fm = base.slice(0, fmEnd + 5);
    const heading = /^#\s+/.test(body) ? '' : `# ${title}

`;
    return `${fm}
${heading}${body}
`;
  }
  const heading = /^#\s+/.test(body) ? '' : `# ${title}

`;
  return `${heading}${body}
`;
}

const TEMPLATE_NOTES = new Set(['00-Overview.md', '01-Active.md', '02-Notes/_Index.md', '03-Sessions/_Index.md', '04-Decisions/_Index.md', '05-Contacts/_Index.md']);

function isUntouchedBoilerplate(rel, raw) {
  const norm = String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, "\n").trim();
  if (rel.startsWith('99-Templates/')) {
    return norm.includes('updated: {{date}}') || norm.includes('updated: "{{YYYY-MM-DD}}"') || norm.includes('created: "{{YYYY-MM-DD}}"');
  }
  if ((rel === '02-Notes/_Index.md' || rel === '03-Sessions/_Index.md' || rel === '04-Decisions/_Index.md' || rel === '05-Contacts/_Index.md') && norm.length < 280) {
    return norm.includes('(start from [[99-Templates/');
  }
  if (rel === '00-Overview.md' && norm.length < 700) {
    return norm.includes('This Vault holds the shared memory for this project only.') && norm.includes("- Templates live in `99-Templates/`");
  }
  if (rel === '01-Active.md' && norm.length < 340) {
    return norm.includes("## Current Focus\n- _(nothing yet)_") && norm.includes("## In Progress\n- _(nothing yet)_") && norm.includes("## Blockers\n- _(none)_") && norm.includes("## Recent Decisions\n- _(none)_");
  }
  return false;
}

export function pruneUntouchedTemplates(vaultRoot) {
  const root = path.resolve(vaultRoot);
  if (!fs.existsSync(root)) return { vaultPath: root, removed: [] };
  const removed = [];
  const files = walkMd(root);
  for (const abs of files) {
    const rel = path.relative(root, abs).replace(/\\/g, '/');
    if (!TEMPLATE_NOTES.has(rel) && !rel.startsWith('99-Templates/')) continue;
    withVaultLock(root, () => {
      if (!isUntouchedBoilerplate(rel, readText(abs))) return;
      fs.rmSync(abs, { force: true });
      invalidate(abs);
      removed.push(rel);
    });
  }
  for (const d of ['99-Templates', '02-Notes', '03-Sessions', '04-Decisions', '05-Contacts']) {
    const absDir = path.join(root, d);
    try {
      if (fs.existsSync(absDir) && fs.readdirSync(absDir).length === 0) fs.rmdirSync(absDir);
    } catch {
    }
  }
  return { vaultPath: root, removed };
}

export function initVaultStructure(vaultRoot, opts = {}) {
  const root = path.resolve(vaultRoot);
  const isNew = fs.mkdirSync(root, { recursive: true }) !== undefined;
  if (isNew)
    fs.writeFileSync(path.join(root, VAULT_MARKER), 'Prism created this vault.\n');

  const pruned = opts?.pruneTemplates ? pruneUntouchedTemplates(root).removed : [];
  return { vaultPath: root, created: [], existed: 0, removed: pruned };
}

// ------------------------------------------------------------------ parsing

function parseScalar(v) {
  const t = v.trim();
  if (t.length >= 2 && ((t[0] === '"' && t.endsWith('"')) || (t[0] === "'" && t.endsWith("'")))) {
    const inner = t.slice(1, -1);
    return t[0] === '"' ? inner.replace(/\\(["\\nt])/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c)) : inner.replace(/''/g, "'");
  }
  if (t === 'true') return true;
  if (t === 'false') return false;
  return t;
}
function splitInline(s) {
  const out = []; let cur = ''; let q = '';
  for (const ch of s) {
    if (q) { cur += ch; if (ch === q) q = ''; } else if (ch === '"' || ch === "'") { q = ch; cur += ch; } else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter((x) => x !== '').map(parseScalar);
}

/** Parse a leading `--- ... ---` YAML-subset block. `bodyStartLine` is the 1-based line where the body begins. */
export function parseFrontmatter(raw) {
  const src = String(raw ?? '').replace(/^\uFEFF/, '');
  const lines = src.split(/\r?\n/);
  if (lines[0]?.trimEnd() !== '---') return { data: {}, body: src, bodyStartLine: 1 };
  let end = -1;
  for (let i = 1; i < lines.length; i++) { const t = lines[i].trimEnd(); if (t === '---' || t === '...') { end = i; break; } }
  if (end < 0) return { data: {}, body: src, bodyStartLine: 1 };
  const data = {};
  for (let i = 1; i < end; i++) {
    if (lines[i].length > MAX_SCANNED_LINE) continue;
    const m = /^([A-Za-z0-9_][\w .-]*?)\s*:(?:\s+(.*)|\s*)$/.exec(lines[i]);
    if (!m) continue;
    const key = m[1].trim();
    const val = (m[2] ?? '').trim();
    if (val === '' ) {
      const items = [];
      let j = i + 1;
      while (j < end && /^\s*-\s+/.test(lines[j]) ) { items.push(parseScalar(lines[j].replace(/^\s*-\s+/, ''))); j++; }
      if (items.length) { data[key] = items; i = j - 1; } else data[key] = '';
    } else if (val.startsWith('[') && val.endsWith(']')) data[key] = splitInline(val.slice(1, -1));
    else data[key] = parseScalar(val.replace(/\s+#\s.*$/, ''));
  }
  return { data, body: lines.slice(end + 1).join('\n'), bodyStartLine: end + 2 };
}

/** Walk lines after the frontmatter, yielding `{ text, line, inCode }` (fence lines and very long lines count as code, so nothing scans them). */
function* walkLines(raw) {
  const lines = String(raw).replace(/^\uFEFF/, '').split(/\r?\n/);
  const { bodyStartLine } = parseFrontmatter(raw);
  let fence = null;
  for (let i = bodyStartLine - 1; i < lines.length; i++) {
    const text = lines[i];
    const m = FENCE_RE.exec(text);
    if (fence) {
      if (m && m[1][0] === fence.ch && m[1].length >= fence.len && m[2].trim() === '') fence = null;
      yield { text, line: i + 1, inCode: true };
    } else if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
      fence = { ch: m[1][0], len: m[1].length };
      yield { text, line: i + 1, inCode: true };
    } else yield { text, line: i + 1, inCode: text.length > MAX_SCANNED_LINE };
  }
}

export function extractHeadings(raw) {
  const out = [];
  for (const { text, line, inCode } of walkLines(raw)) {
    if (inCode) continue;
    const m = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(text);
    if (m) out.push({ level: m[1].length, text: m[2].trim(), line });
  }
  return out;
}

const maskCode = (s) => s.replace(/(`+)[^`]*?\1/g, (m) => ' '.repeat(m.length));

function normTag(t) { return String(t).trim().replace(/^#/, '').toLowerCase().replace(/[^\p{L}\p{N}_\-/]/gu, ''); }

export function extractTags(raw, frontmatter) {
  const set = new Set();
  const ft = frontmatter?.tags ?? frontmatter?.tag;
  const fmTags = Array.isArray(ft) ? ft : typeof ft === 'string' && ft ? ft.split(/[,\s]+/) : [];
  for (const t of fmTags) { const n = normTag(t); if (n) set.add(n); }
  for (const { text, inCode } of walkLines(raw)) {
    if (inCode || !text.includes('#')) continue;
    const s = maskCode(text).replace(/\[\[[^\]]*\]\]/g, ' ').replace(URL_RE, ' ');
    for (const m of s.matchAll(/(?:^|[\s(,;])#([\p{L}][\p{L}\p{N}_\-/]*)/gu)) { const n = normTag(m[1]); if (n) set.add(n); }
  }
  return [...set];
}

const URL_RE = /\b[a-z][a-z0-9+.-]{0,20}:\/\/\S+/gi;
const WIKI_RE = /\[\[([^\[\]\r\n]+?)\]\]/g;
function parseWikiInner(inner) {
  const s = inner.replace(/\\\|/g, '|');
  const bar = s.indexOf('|');
  const left = bar >= 0 ? s.slice(0, bar) : s;
  const alias = bar >= 0 ? s.slice(bar + 1).trim() : '';
  const hash = left.indexOf('#');
  return { target: (hash >= 0 ? left.slice(0, hash) : left).trim(), heading: hash >= 0 ? left.slice(hash + 1).trim() : '', alias };
}

export function extractWikilinks(raw) {
  const out = [];
  for (const { text, line, inCode } of walkLines(raw)) {
    if (inCode || !text.includes('[[')) continue;
    for (const m of maskCode(text).matchAll(WIKI_RE)) {
      const inner = text.slice(m.index + 2, m.index + m[0].length - 2);
      const p = parseWikiInner(inner);
      if (p.target) out.push({ raw: m[0], ...p, line });
    }
  }
  return out;
}

const MD_LINK_RE = /\[([^\[\]\r\n]*)\]\(<?([^()<>\r\n]+?\.md)(?:#([^()<>\s]*))?>?\)/gi;
const NOTE_MENTION_RE = /(?<![\p{L}\p{N}_.\\/-])[.\\/-]*([\p{L}\p{N}_][\p{L}\p{N}_.\\/-]*\.md)\b/giu;
const decodeTarget = (t) => {
  try {
    return decodeURIComponent(t);
  } catch {
    return t;
  }
};

function extractFileLinks(raw) {
  const out = [];
  for (const { text, line, inCode } of walkLines(raw)) {
    if (inCode || !/\.md\b/i.test(text)) continue;
    const rest = text.replace(WIKI_RE, ' ').replace(MD_LINK_RE, (m, alias, target, heading) => {
      if (!/^[a-z][a-z0-9+.-]*:/i.test(target)) out.push({ kind: 'md', target: decodeTarget(target), heading: heading || '', alias, line });
      return ' ';
    }).replace(URL_RE, ' ');
    for (const m of rest.matchAll(NOTE_MENTION_RE)) out.push({ kind: 'mention', target: m[1], heading: '', alias: '', line });
  }
  return out;
}

function resolveFileLink(link, folder, byPath, resolve) {
  const target = link.target.replace(/\\/g, '/');
  const near = path.posix.normalize(path.posix.join(folder, target));
  if (byPath.has(near)) return near;
  const base = target.slice(target.lastIndexOf('/') + 1);
  return resolve(target) || (/^(readme|index)\.md$/i.test(base) ? null : resolve(base));
}

export function noteTitle(relPath, fm, headings) {
  const t = fm?.title;
  if (typeof t === 'string' && t.trim()) return t.trim();
  if (typeof t === 'number') return String(t);
  const h1 = (headings || []).find((h) => h.level === 1);
  if (h1) return h1.text;
  return baseName(relPath);
}

function cleanPreview(body) {
  let skippedH1 = false;
  const parts = [];
  let len = 0;
  for (const { text, inCode } of walkLines(body)) {
    if (inCode) continue;
    let t = text.trim();
    if (!t) continue;
    if (!skippedH1 && /^#\s/.test(t)) { skippedH1 = true; continue; }
    t = t.replace(/<!--.*?-->/g, '').replace(/^#{1,6}\s+/, '').replace(/^>\s?/, '').replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, '').replace(/^\d+\.\s+/, '')
      .replace(/!?\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_, a, b) => b || a)
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]+/g, '').replace(/\s+/g, ' ').trim();
    if (!t || /^[-=_]{3,}$/.test(t)) continue;
    parts.push(t); len += t.length + 1;
    if (len >= 160) break;
  }
  const s = parts.join(' ');
  return s.length > 140 ? `${s.slice(0, 139).trimEnd()}…` : s;
}

// -------------------------------------------------------------------- scan

const fileCache = new Map(); // abs -> { mtimeMs, size, base, raw }
const scanCache = new Map(); // root -> last scan, reused while no note changed

function walkMd(root) {
  const out = [];
  const rec = (dir, depth) => {
    if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of ents) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name) || e.isSymbolicLink()) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) rec(abs, depth + 1);
      else if (e.isFile() && /\.md$/i.test(e.name)) out.push(abs);
    }
  };
  rec(root, 0);
  return out;
}

function parseNote(rel, raw, st) {
  const { data: frontmatter } = parseFrontmatter(raw);
  const headings = extractHeadings(raw);
  const outgoingRaw = [...extractWikilinks(raw), ...extractFileLinks(raw)];
  const body = parseFrontmatter(raw).body;
  const words = body.replace(/```[\s\S]*?```/g, ' ').match(/[\p{L}\p{N}_'’-]+/gu);
  return {
    path: rel, folder: folderOf(rel), name: baseName(rel), title: noteTitle(rel, frontmatter, headings),
    tags: extractTags(raw, frontmatter), frontmatter, headings, outgoingRaw,
    wordCount: words ? words.length : 0, sizeBytes: st.size, updatedAt: new Date(st.mtimeMs).toISOString(),
    preview: cleanPreview(raw), lineCount: splitLines(raw).length,
  };
}

function buildResolver(notes) {
  const byPath = new Map(); const byLowerPath = new Map(); const byBase = new Map(); const byTitle = new Map();
  const push = (m, k, v) => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
  for (const n of notes) {
    const np = stripMd(n.path);
    byPath.set(np, n.path); byLowerPath.set(np.toLowerCase(), n.path);
    push(byBase, n.name.toLowerCase(), n.path); push(byTitle, n.title.toLowerCase(), n.path);
  }
  const pick = (arr) => (arr && arr.length ? [...arr].sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1))[0] : null);
  const lowerPaths = [...byLowerPath.keys()];
  return (target) => {
    let t = String(target).trim().replace(/\\/g, '/').replace(/^\/+/, '');
    t = stripMd(t);
    if (!t) return null;
    const lt = t.toLowerCase();
    if (byPath.has(t)) return byPath.get(t);
    if (byLowerPath.has(lt)) return byLowerPath.get(lt);
    if (lt.includes('/')) {
      const suffix = lowerPaths.filter((p) => p.endsWith(`/${lt}`)).sort((a, b) => a.length - b.length);
      return suffix.length ? byLowerPath.get(suffix[0]) : null;
    }
    return pick(byBase.get(lt)) || pick(byTitle.get(lt));
  };
}

/** Internal: scan + resolve links. Returns { notes, raws } where raws maps path -> raw text. */
function scanCore(vaultRoot) {
  const root = path.resolve(vaultRoot);
  const files = fs.existsSync(root) ? walkMd(root) : [];
  const seen = new Set();
  const bases = []; const raws = new Map();
  let changed = false;
  for (const abs of files) {
    let st; try { st = fs.statSync(abs); } catch { continue; }
    if (st.size > MAX_NOTE_BYTES) continue;
    seen.add(abs);
    let c = fileCache.get(abs);
    if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size) {
      let raw; try { raw = fs.readFileSync(abs, 'utf8'); } catch { continue; }
      const rel = toPosix(path.relative(root, abs));
      c = { mtimeMs: st.mtimeMs, size: st.size, base: parseNote(rel, raw, st), raw };
      fileCache.set(abs, c);
      changed = true;
    }
    bases.push(c.base); raws.set(c.base.path, c.raw);
  }
  if (fileCache.size > files.length * 2 + 64) for (const k of [...fileCache.keys()]) if (!seen.has(k)) fileCache.delete(k);
  const last = scanCache.get(root);
  if (last && !changed && last.raws.size === raws.size && [...raws.keys()].every((rel) => last.raws.get(rel) === raws.get(rel))) return last;

  const resolve = buildResolver(bases);
  const notes = bases.map((b) => ({ ...b, links: [], backlinks: [] }));
  const byPath = new Map(notes.map((n) => [n.path, n]));
  for (const n of notes) {
    const lines = splitLines(raws.get(n.path));
    for (const l of n.outgoingRaw) {
      const resolvedPath = l.kind ? resolveFileLink(l, n.folder, byPath, resolve) : resolve(l.target);
      if (l.kind === 'mention' && (!resolvedPath || resolvedPath === n.path)) continue;
      n.links.push({ target: l.target, heading: l.heading, resolvedPath, alias: l.alias, line: l.line });
      const dst = resolvedPath && resolvedPath !== n.path ? byPath.get(resolvedPath) : null;
      if (dst) dst.backlinks.push({ sourcePath: n.path, sourceTitle: n.title, line: l.line, snippet: (lines[l.line - 1] || '').trim().slice(0, 200) });
    }
  }
  const scan = { root, notes, raws, resolve, byPath };
  scanCache.set(root, scan);
  return scan;
}

/** Recursively index every `.md` note: metadata, headings, tags, resolved links and backlinks (no bodies). */
export function scanVault(vaultRoot) {
  return scanCore(vaultRoot).notes;
}

const invalidate = (abs) => fileCache.delete(abs);

const STOP_TERMS = new Set(['about', 'after', 'before', 'from', 'into', 'note', 'notes', 'that', 'this', 'through', 'with', 'session', 'summary']);
function noteTerms(note, raw) {
  const terms = new Set();
  for (const w of note.title.toLowerCase().match(/[\p{L}\p{N}_]{4,}/gu) || []) if (!STOP_TERMS.has(w)) terms.add(w);
  for (const m of raw.matchAll(/\b0x[0-9a-f]{5,}\b|\b[A-Za-z]\w*(?:_\w+|[a-z][A-Z]\w*)/g)) terms.add(m[0].toLowerCase());
  return terms;
}

function relatedNotes(vaultRoot, relPath, limit = 5) {
  const { notes, raws, byPath } = scanCore(vaultRoot);
  const note = byPath.get(relPath);
  if (!note) return { linked: false, related: [] };
  const terms = new Map(notes.map((n) => [n.path, noteTerms(n, raws.get(n.path))]));
  const frequency = new Map();
  for (const set of terms.values()) for (const t of set) frequency.set(t, (frequency.get(t) || 0) + 1);
  const known = new Set([...note.links.map((l) => l.resolvedPath), ...note.backlinks.map((b) => b.sourcePath)]);
  const own = terms.get(relPath);
  const related = [];
  for (const n of notes) {
    if (n.path === relPath || known.has(n.path)) continue;
    let score = 0;
    for (const t of terms.get(n.path)) if (own.has(t)) score += Math.log(notes.length / frequency.get(t));
    if (score > 2) related.push({ path: n.path, title: n.title, score });
  }
  related.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1));
  return { linked: note.links.some((l) => l.resolvedPath && l.resolvedPath !== relPath), related: related.slice(0, limit) };
}

export function linkHint(vaultRoot, relPath) {
  const { linked, related } = relatedNotes(vaultRoot, relPath);
  if (linked) return '';
  const list = related.map((r) => '[[' + stripMd(r.path) + ']]').join(', ');
  return "\nThis note links to no other note. " + (list ? 'Possibly related: ' + list + '. Add the ones that truly relate' : 'Link it') + " under a \"## Related\" heading, or link it from its hub note.";
}

// -------------------------------------------------------------------- list

const summarizeNote = (n) => ({
  path: n.path, folder: n.folder, name: n.name, title: n.title, tags: n.tags, wordCount: n.wordCount, updatedAt: n.updatedAt,
  outgoingCount: n.links.length, backlinkCount: n.backlinks.length, preview: n.preview,
});

const inFolder = (n, folder) => {
  const f = String(folder || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!f) return true;
  const nf = n.folder.toLowerCase();
  return nf === f || nf.startsWith(`${f}/`);
};

export function listVault(vaultRoot, { folder } = {}) {
  const { root, notes } = scanCore(vaultRoot);
  const folders = new Map(); const tags = new Map(); let linkCount = 0;
  for (const n of notes) {
    if (n.folder) folders.set(n.folder, (folders.get(n.folder) || 0) + 1);
    for (const t of n.tags) tags.set(t, (tags.get(t) || 0) + 1);
    linkCount += n.links.length;
  }
  return {
    vaultPath: root, noteCount: notes.length, folderCount: folders.size, tagCount: tags.size, linkCount,
    folders: [...folders].map(([name, count]) => ({ name, count })).sort((a, b) => (a.name < b.name ? -1 : 1)),
    tags: [...tags].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1)),
    notes: notes.filter((n) => inFolder(n, folder)).map(summarizeNote).sort((a, b) => (a.path < b.path ? -1 : 1)),
  };
}

// -------------------------------------------------------------------- read

function findHeading(headings, query) {
  const q = String(query).replace(/^#+\s*/, '').trim().toLowerCase();
  if (!q) return null;
  return headings.find((h) => h.text.toLowerCase() === q) || headings.find((h) => h.text.toLowerCase().includes(q)) || null;
}
function sectionRange(headings, h, totalLines) {
  const next = headings.find((x) => x.line > h.line && x.level <= h.level);
  return { start: h.line, end: next ? next.line - 1 : totalLines }; // 1-based inclusive
}

/** Locate a note: exact path first, else wikilink-style resolution (name/title). */
function locate(vaultRoot, relPath, scan) {
  const target = resolveSafePath(vaultRoot, relPath);
  if (fs.existsSync(target.abs) && fs.statSync(target.abs).isFile()) return target;
  const s = scan || scanCore(vaultRoot);
  const hit = s.resolve(String(relPath));
  if (hit) return { rel: hit, abs: path.join(s.root, ...hit.split('/')) };
  throw new Error(`Note not found: ${target.rel}`);
}

export const READING_VIEW = { lineLimit: 5000, byteLimit: 400 * 1024 };

function fitLines(lines, byteLimit) {
    let bytes = 0;
    for (const [index, line] of lines.entries()) {
        bytes += Buffer.byteLength(line) + 1;
        if (bytes > byteLimit)
            return index ? lines.slice(0, index) : [Buffer.from(line).subarray(0, byteLimit).toString('utf8').replace(/\uFFFD+$/, '')];
    }

    return lines;
}

export function indexVault(vaultRoot, limit = 2000) {
    const { notes } = scanCore(vaultRoot);
    const newest = [...notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.path.localeCompare(b.path));
    return { total: notes.length, notes: newest.slice(0, limit).map(({ path: rel, title, folder, tags, updatedAt }) => ({ path: rel, title, folder, tags, updatedAt })) };
}

export function readVaultNote(vaultRoot, relPath, { metadataOnly, heading, lineOffset, lineLimit, byteLimit = Infinity, full } = {}) {
  const s = scanCore(vaultRoot);
  const { rel } = locate(vaultRoot, relPath, s);
  const n = s.byPath.get(rel);
  if (!n) throw new Error(`Note not found: ${rel}`);
  const raw = s.raws.get(rel);
  const lines = splitLines(raw);
  const meta = {
    path: n.path, folder: n.folder, name: n.name, title: n.title, tags: n.tags, frontmatter: n.frontmatter, headings: n.headings,
    links: n.links, backlinks: n.backlinks, lineCount: lines.length, wordCount: n.wordCount, sizeBytes: n.sizeBytes, updatedAt: n.updatedAt,
    version: hashText(raw),
  };
  if (metadataOnly) return meta;
  if (full) return { ...meta, content: raw, startLine: 1, endLine: lines.length, shownLines: lines.length, truncated: false };
  let start = 1; let end = lines.length; let sectionHeading;
  if (heading !== undefined && heading !== null && String(heading).trim()) {
    const h = findHeading(n.headings, heading);
    if (!h) throw new Error(`Heading "${heading}" not found in ${rel}. Available: ${n.headings.map((x) => x.text).slice(0, 30).join(' | ') || '(none)'}`);
    ({ start, end } = sectionRange(n.headings, h, lines.length));
    sectionHeading = h.text;
  }
  const off = Math.max(0, Math.floor(Number(lineOffset) || 0));
  const lim = lineLimit != null && Number(lineLimit) > 0 ? Math.floor(Number(lineLimit)) : Infinity;
  const from = start + off;
  const wanted = lines.slice(from - 1, Math.min(end, lim === Infinity ? end : from + lim - 1));
  const shown = fitLines(wanted, byteLimit);
  const content = shown.join('\n');
  const to = from + shown.length - 1;
  const truncated = to < end || shown.at(-1) !== wanted.at(-1);
  return { ...meta, content, startLine: from, endLine: to, shownLines: shown.length, truncated, ...(sectionHeading ? { heading: sectionHeading } : {}) };
}

// ------------------------------------------------------------------ search

export function searchVault(vaultRoot, { query, folder, tag, project, limit } = {}) {
  const { notes, raws } = scanCore(vaultRoot);
  const lim = Math.min(50, Math.max(1, Math.floor(Number(limit)) || 20));
  const tokens = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const wantTag = tag ? normTag(tag) : '';
  const proj = project ? String(project).trim().toLowerCase() : '';
  const matches = [];
  for (const n of notes) {
    if (folder && !inFolder(n, folder)) continue;
    if (wantTag && !n.tags.some((t) => t === wantTag || t.startsWith(`${wantTag}/`))) continue;
    if (proj) {
      const fp = String(n.frontmatter.project ?? '').toLowerCase();
      const inProjDir = n.path.toLowerCase().startsWith(`02-projects/${proj}/`);
      if (fp !== proj && !inProjDir && !n.tags.includes(`project/${proj}`)) continue;
    }
    let score = 0; const snippets = [];
    if (tokens.length) {
      const title = n.title.toLowerCase(); const p = n.path.toLowerCase();
      const lines = splitLines(raws.get(n.path));
      const lower = lines.map((l) => l.toLowerCase());
      let all = true;
      for (const t of tokens) {
        let s = 0;
        if (title === t) s += 20; else if (title.includes(t)) s += 10;
        if (p.includes(t)) s += 5;
        if (n.tags.some((x) => x.includes(t))) s += 6;
        if (n.headings.some((h) => h.text.toLowerCase().includes(t))) s += 4;
        let hits = 0;
        for (let i = 0; i < lower.length; i++) if (lower[i].includes(t)) { hits++; }
        s += Math.min(hits, 8);
        if (!s) { all = false; break; }
        score += s;
      }
      if (!all) continue;
      if (title === tokens.join(' ')) score += 20;
      for (let i = 0; i < lower.length && snippets.length < 3; i++) {
        if (tokens.some((t) => lower[i].includes(t)) && lines[i].trim()) snippets.push({ line: i + 1, text: lines[i].trim().slice(0, 200) });
      }
    }
    matches.push({ path: n.path, title: n.title, folder: n.folder, tags: n.tags, score, snippets, _t: n.updatedAt });
  }
  matches.sort((a, b) => b.score - a.score || (a._t < b._t ? 1 : a._t > b._t ? -1 : 0) || (a.path < b.path ? -1 : 1));
  return { total: matches.length, matches: matches.slice(0, lim).map(({ _t, ...m }) => m) };
}

// ------------------------------------------------------------------- brief

function headLines(raw, max) {
  const lines = splitLines(raw);
  return { content: lines.slice(0, max).join('\n'), truncated: lines.length > max, totalLines: lines.length };
}

/** One-call, token-efficient digest: active context + overview heads, legacy project INDEX, recent sessions, counts, persistent notes. */
export function getVaultBrief(vaultRoot, { project, notes: persistent } = {}) {
  const { root, notes, raws } = scanCore(vaultRoot);
  const lowerPath = new Map(notes.map((n) => [n.path.toLowerCase(), n]));
  const firstOf = (...cands) => { for (const c of cands) { const n = lowerPath.get(c.toLowerCase()); if (n) return n; } return null; };
  const active = firstOf('01-Active.md', '01-Active-Context/ACTIVE.md');
  const overview = firstOf('00-Overview.md', '00-Dashboard.md');
  const legacyProjects = [...new Set(notes.filter((n) => n.path.startsWith('02-Projects/') && n.path.split('/').length > 2).map((n) => n.path.split('/')[1]))].sort();
  const inDir = (n, d) => n.path.startsWith(d) && n.name !== '_Index';
  const sessions = notes.filter((n) => inDir(n, '03-Sessions/'));
  const brief = {
    vaultPath: root,
    counts: {
      notes: notes.length, projects: legacyProjects.length,
      notesFolder: notes.filter((n) => inDir(n, '02-Notes/')).length,
      decisions: notes.filter((n) => inDir(n, '04-Decisions/')).length,
      contacts: notes.filter((n) => inDir(n, '05-Contacts/') || inDir(n, '04-Contacts/')).length,
      sessions: sessions.length,
    },
    active: active ? { path: active.path, ...headLines(raws.get(active.path), 40) } : null,
    overview: overview ? { path: overview.path, ...headLines(raws.get(overview.path), 30) } : null,
    project: null, projects: legacyProjects,
    recentSessions: sessions.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, 3)
      .map((n) => ({ path: n.path, title: n.title, updatedAt: n.updatedAt, preview: n.preview })),
    templates: listVaultTemplateIds(),
    persistentNotes: (Array.isArray(persistent) ? persistent : []).filter((n) => n && n.enabled !== false && String(n.content || '').trim())
      .map((n) => ({ id: String(n.id || ''), title: String(n.title || n.id || ''), scope: n.scope || 'global', content: String(n.content).trim(), preview: String(n.content).trim().replace(/\s+/g, ' ').slice(0, 140) })),
  };
  const q = String(project || '').trim().toLowerCase();
  if (q) {
    const name = legacyProjects.find((p) => p.toLowerCase() === q) || legacyProjects.find((p) => p.toLowerCase().includes(q));
    const idx = name && notes.find((n) => n.folder.toLowerCase() === `02-projects/${name.toLowerCase()}` && n.name.toLowerCase() === 'index');
    if (idx) brief.project = { name, path: idx.path, ...headLines(raws.get(idx.path), 40) };
  }
  return brief;
}

// ------------------------------------------------------------------ writes

const withVaultLock = (vaultRoot, action) => withLock(path.resolve(vaultRoot), action, { timeoutMs: 10000 });

export class VaultConflict extends Error {
    constructor(rel, version) {
        super(version ? `${rel} was changed by someone else since you opened it, so your version was not saved. Load the current note and apply your edit again.` : `${rel} was deleted or moved since you opened it, so your version was not saved. Save it as a new note to keep it.`);
        this.data = { conflict: true, version };
    }
}

function decodeNote(rel, bytes) {
    const raw = bytes.toString('utf8');
    if (raw.includes('\uFFFD') && !Buffer.from(raw).equals(bytes))
        throw new Error(`${rel} is not saved as UTF-8, so editing it here would damage it. Convert the file to UTF-8 first.`);

    return raw;
}

const checkContent = (c) => {
  if (typeof c !== 'string') throw new Error('Content must be a string');
  if (Buffer.byteLength(c) > MAX_NOTE_BYTES) throw new Error('Note is too large (5 MiB max)');
};
const isFile = (abs) => { try { return fs.statSync(abs).isFile(); } catch { return false; } };

export function writeVaultNote(vaultRoot, relPath, content, { overwrite = true, baseVersion } = {}) {
    checkContent(content);
    const save = () => {
        const { rel, abs } = resolveSafePath(vaultRoot, relPath);
        const existed = fs.existsSync(abs);
        if (existed && !isFile(abs))
            throw new Error(`Not a note file: ${rel}`);

        const current = existed ? fs.readFileSync(abs) : null;
        if (baseVersion !== undefined) {
            const version = existed ? hashText(decodeNote(rel, current)) : '';
            if (version !== baseVersion)
                throw new VaultConflict(rel, version);
        } else if (existed && !overwrite)
            throw new Error(`Note already exists: ${rel} (pass overwrite:true to replace it)`);

        if (!existed)
            assertPortableName(rel);

        const mustMatch = baseVersion !== undefined || !overwrite;
        if (!writeFileAtomic(abs, content, { sync: true, replaces: mustMatch ? current : undefined }))
            return save();

        invalidate(abs);
        return { path: rel, created: !existed, sizeBytes: Buffer.byteLength(content), version: hashText(content) };
    };
    return withVaultLock(vaultRoot, save);
}

function editVaultNote(vaultRoot, relPath, change) {
    return withVaultLock(vaultRoot, () => {
        const { rel, abs } = resolveSafePath(vaultRoot, relPath);
        if (!isFile(abs))
            assertPortableName(rel);

        let result = null;
        updateSharedFile(abs, (bytes) => {
            const next = change(bytes && decodeNote(rel, bytes), rel);
            checkContent(next);
            result = { path: rel, created: !bytes, sizeBytes: Buffer.byteLength(next), version: hashText(next) };
            return next;
        }, { sync: true });
        invalidate(abs);
        return result;
    });
}

export function patchVaultNote(vaultRoot, relPath, oldText, newText) {
    if (typeof oldText !== 'string' || !oldText)
        throw new Error('oldText must be a non-empty string');

    if (typeof newText !== 'string')
        throw new Error('newText must be a string');

    const { created, ...result } = editVaultNote(vaultRoot, relPath, (raw, rel) => {
        if (raw === null)
            throw new Error(`Note not found: ${rel}`);

        const useCrlf = !raw.includes(oldText) && raw.includes('\r\n');
        const [from, to] = useCrlf ? [oldText, newText].map((text) => text.replace(/\r?\n/g, '\r\n')) : [oldText, newText];
        const pieces = raw.split(from);
        if (pieces.length === 1)
            throw new Error(`oldText not found in ${rel} (it must match exactly, including whitespace)`);

        if (pieces.length > 2)
            throw new Error(`oldText is ambiguous: found ${pieces.length - 1} times in ${rel}; include more surrounding context`);

        return pieces.join(to);
    });
    return { ...result, replacements: 1 };
}

function appendUnderHeading(raw, rel, content, heading, eol) {
    const headings = extractHeadings(raw);
    const found = findHeading(headings, heading);
    if (!found)
        throw new Error(`Heading "${heading}" not found in ${rel}. Available: ${headings.map((x) => x.text).slice(0, 30).join(' | ') || '(none)'}`);

    const lines = raw.split(/\r?\n/);
    const { end } = sectionRange(headings, found, lines.length);
    let insertAt = end;
    while (insertAt > found.line && lines[insertAt - 1].trim() === '') {
        insertAt--;
    }

    const added = content.replace(/\r?\n$/, '').split(/\r?\n/);
    if (end < lines.length && insertAt === end)
        added.push('');

    return [...lines.slice(0, insertAt), ...added, ...lines.slice(insertAt)].join(eol);
}

export function appendVaultNote(vaultRoot, relPath, content, { heading } = {}) {
    checkContent(content);
    const section = String(heading ?? '').trim();
    const result = editVaultNote(vaultRoot, relPath, (raw, rel) => {
        const text = content.endsWith('\n') ? content : `${content}\n`;
        if (raw === null) {
            if (section)
                throw new Error(`Note not found: ${rel} (cannot append under a heading to a missing note)`);

            return text;
        }

        const eol = raw.includes('\r\n') ? '\r\n' : '\n';
        if (section)
            return appendUnderHeading(raw, rel, content, section, eol);

        return (raw && !raw.endsWith('\n') ? raw + eol : raw) + text.replace(/\r?\n/g, eol);
    });
    return section ? { ...result, heading: section } : result;
}

/** Rewrite wikilink targets in `raw` via `mapTarget(target) -> newTarget | null`. Skips code. Returns { text, changed }. */
function rewriteWikilinks(raw, mapTarget) {
  const lines = raw.split('\n');
  let changed = 0;
  for (const { text, line, inCode } of walkLines(raw)) {
    if (inCode || !text.includes('[[')) continue;
    const masked = maskCode(text);
    let out = ''; let last = 0;
    for (const m of masked.matchAll(WIKI_RE)) {
      const inner = text.slice(m.index + 2, m.index + m[0].length - 2);
      const p = parseWikiInner(inner);
      if (!p.target) continue;
      const nt = mapTarget(p.target);
      if (!nt || nt === p.target) continue;
      const lead = inner.indexOf(p.target);
      const pos = m.index + 2 + lead;
      out += text.slice(last, pos) + nt; last = pos + p.target.length; changed++;
    }
    if (last) lines[line - 1] = out + text.slice(last) + (lines[line - 1].endsWith('\r') ? '\r' : '');
  }
  return { text: lines.join('\n'), changed };
}

function rewriteMdLinks(raw, mapTarget) {
  const lines = raw.split("\n");
  let changed = 0;
  for (const { line, inCode } of walkLines(raw)) {
    if (inCode) continue;
    lines[line - 1] = lines[line - 1].replace(MD_LINK_RE, (m, alias, target) => {
      const next = mapTarget(decodeTarget(target));
      if (!next) return m;
      changed++;
      const at = m.lastIndexOf(target);
      return m.slice(0, at) + encodeURI(next) + m.slice(at + target.length);
    });
  }
  return { text: lines.join("\n"), changed };
}

export function renameVaultNote(vaultRoot, oldPath, newPath, options) {
    return withVaultLock(vaultRoot, () => moveVaultNote(vaultRoot, oldPath, newPath, options));
}

function renameTarget(vaultRoot, from, newPath) {
    const target = resolveSafePath(vaultRoot, newPath);
    if (target.rel === from.rel) {
        const name = path.posix.basename(safeRelPath(newPath));
        return { rel: path.posix.join(path.posix.dirname(from.rel), name), abs: path.join(path.dirname(from.abs), name) };
    }

    if (fs.existsSync(target.abs))
        throw new Error(`Destination already exists: ${target.rel}`);

    assertPortableName(target.rel);
    return target;
}

function moveVaultNote(vaultRoot, oldPath, newPath, { updateLinks = true } = {}) {
  const s = scanCore(vaultRoot);
  const from = resolveSafePath(vaultRoot, oldPath);
  const to = renameTarget(vaultRoot, from, newPath);
  if (!isFile(from.abs)) throw new Error(`Note not found: ${from.rel}`);
  if (from.rel === to.rel) return { from: from.rel, to: to.rel, updatedFiles: [], updatedLinks: 0 };
  const sources = updateLinks ? s.notes.filter((n) => n.links.some((l) => l.resolvedPath === from.rel)) : [];
  const oldNoExt = stripMd(from.rel); const newNoExt = stripMd(to.rel);
  const oldBase = baseName(from.rel).toLowerCase(); const newBase = baseName(to.rel);
  const newBaseUnique = !s.notes.some((n) => n.path !== from.rel && n.name.toLowerCase() === newBase.toLowerCase());
  const oldTitle = (s.byPath.get(from.rel)?.title || '').toLowerCase();
  const mapTarget = (t) => {
    if (s.resolve(t) !== from.rel) return null;
    const lt = stripMd(t.replace(/\\/g, '/').replace(/^\/+/, '')).toLowerCase();
    if (lt.includes('/') || lt === oldNoExt.toLowerCase()) return newNoExt;
    if (lt === oldBase) return newBaseUnique ? newBase : newNoExt;
    if (lt === oldTitle) return null; // title link: still resolves unless the title was derived from the file name
    return null;
  };
  fs.mkdirSync(path.dirname(to.abs), { recursive: true });
  renameWhenFree(from.abs, to.abs);
  invalidate(from.abs); invalidate(to.abs);
  const updatedFiles = []; let updatedLinks = 0;
  for (const n of sources) {
    const rel = n.path === from.rel ? to.rel : n.path;
    const abs = path.join(s.root, ...rel.split('/'));
    try {
      let changed = 0;
      updateSharedFile(abs, (bytes) => {
        if (!bytes) throw new Error('the note is gone');
        const wiki = rewriteWikilinks(decodeNote(rel, bytes), mapTarget);
        const md = rewriteMdLinks(wiki.text, (t) => resolveFileLink({ target: t }, n.folder, s.byPath, s.resolve) === from.rel ? path.posix.relative(folderOf(rel), to.rel) : null);
        changed = wiki.changed + md.changed;
        return changed ? md.text : undefined;
      }, { sync: true });
      if (changed) { invalidate(abs); updatedFiles.push(rel); updatedLinks += changed; }
    } catch (e) { log('link update failed for', rel, e?.message); }
  }
  return { from: from.rel, to: to.rel, updatedFiles, updatedLinks };
}

export function deleteVaultNote(vaultRoot, relPath) {
    return withVaultLock(vaultRoot, () => {
        const { rel, abs } = resolveSafePath(vaultRoot, relPath);
        if (!isFile(abs))
            throw new Error(`Note not found: ${rel}`);

        fs.unlinkSync(abs);
        invalidate(abs);
        return { path: rel, deleted: true };
    });
}

// ------------------------------------------------------------------- graph

export function buildVaultGraph(vaultRoot) {
  const { notes } = scanCore(vaultRoot);
  const edgeSet = new Set(); const edges = [];
  const ghosts = new Map(); const degree = new Map();
  const bump = (id) => degree.set(id, (degree.get(id) || 0) + 1);
  const addEdge = (a, b) => { const k = `${a}\0${b}`; if (a === b || edgeSet.has(k)) return; edgeSet.add(k); edges.push({ source: a, target: b }); bump(a); bump(b); };
  const ghostEdges = [];
  for (const n of notes) {
    for (const l of n.links) {
      if (l.resolvedPath) { addEdge(n.path, l.resolvedPath); continue; }
      const gid = `ghost:${stripMd(l.target).toLowerCase()}`;
      const g = ghosts.get(gid) || { id: gid, title: stripMd(l.target), refs: new Set() };
      g.refs.add(n.path); ghosts.set(gid, g); ghostEdges.push([n.path, gid]);
    }
  }
  const keep = new Set([...ghosts.values()].sort((a, b) => b.refs.size - a.refs.size || (a.id < b.id ? -1 : 1)).slice(0, MAX_GHOSTS).map((g) => g.id));
  for (const [src, gid] of ghostEdges) if (keep.has(gid)) addEdge(src, gid);
  const nodes = notes.map((n) => ({ id: n.path, path: n.path, title: n.title, folder: n.folder, tags: n.tags, degree: degree.get(n.path) || 0, exists: true }));
  for (const gid of keep) { const g = ghosts.get(gid); nodes.push({ id: gid, path: '', title: g.title, folder: '', tags: [], degree: degree.get(gid) || 0, exists: false }); }
  return { nodes, edges, folders: [...new Set(notes.map((n) => n.folder).filter(Boolean))].sort() };
}

// ------------------------------------------------------------------ import

function copyIntoVault(source, target, overwrite) {
    if (!overwrite && fs.existsSync(target))
        return false;

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    invalidate(target);
    return true;
}

/** Copy `.md` files from an existing folder (e.g. an old Obsidian vault) into the vault, preserving structure. */
export function importFromDirectory(vaultRoot, sourceDir, { overwrite = false } = {}) {
  const root = path.resolve(vaultRoot);
  const src = path.resolve(expandHome(String(sourceDir || '')));
  let st; try { st = fs.statSync(src); } catch { throw new Error(`Source folder not found: ${src}`); }
  if (!st.isDirectory()) throw new Error(`Source is not a folder: ${src}`);
  if (src === root) throw new Error('Source folder is the vault itself');
  fs.mkdirSync(root, { recursive: true });
  let imported = 0; let skipped = 0; const files = [];
  const rec = (dir, depth) => {
    if (depth > MAX_DEPTH) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name) || e.isSymbolicLink()) continue;
      const abs = path.join(dir, e.name);
      if (abs === root) continue; // vault nested inside the source
      if (e.isDirectory()) { rec(abs, depth + 1); continue; }
      if (!e.isFile() || !/\.md$/i.test(e.name)) continue;
      try {
        const dst = resolveSafePath(root, toPosix(path.relative(src, abs)));
        const copied = fs.statSync(abs).size <= MAX_NOTE_BYTES && withVaultLock(root, () => copyIntoVault(abs, dst.abs, overwrite));
        if (!copied) { skipped++; continue; }
        imported++; if (files.length < 1000) files.push(dst.rel);
      } catch (err) { skipped++; log('import skipped', abs, err?.message); }
    }
  };
  rec(src, 0);
  return { imported, skipped, files };
}
