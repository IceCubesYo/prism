// lib/files.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var BUSY_CODES = /* @__PURE__ */ new Set(["EPERM", "EACCES", "EBUSY"]);
var HOST = os.hostname();
var UNSIGNED_LOCK_MS = 1e3;
var WATCHED_MS = 2e3;
var FOREIGN_LOCK_MS = 60 * 1e3;
var LONGEST_HOLD_MS = 10 * 60 * 1e3;
var SETTLE_MS = 2e3;
var heldLocks = /* @__PURE__ */ new Set();
var unreleasedTokens = /* @__PURE__ */ new Set();
function stateDir() {
  return process.env.AI_ORCHESTRATOR_HOME ? path.resolve(process.env.AI_ORCHESTRATOR_HOME) : path.join(os.homedir(), ".ai-orchestrator");
}
function ompAgentDir() {
  return process.env.PI_CODING_AGENT_DIR ? path.resolve(process.env.PI_CODING_AGENT_DIR) : path.join(os.homedir(), ".omp", "agent");
}
function expandHome(value) {
  if (typeof value !== "string")
    return value;
  const text = value.trim();
  if (text === "~")
    return os.homedir();
  return /^~[\\/]/.test(text) ? path.join(os.homedir(), text.slice(2)) : text;
}
function hashText(text) {
  return crypto.createHash("sha1").update(text).digest("hex").slice(0, 12);
}
function pause(ms) {
  if (typeof Bun !== "undefined")
    Bun.sleepSync(ms);
  else
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function readText(file) {
  try {
    return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return "";
  }
}
function readNow(file) {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    if (error.code === "ENOENT")
      return null;
    throw error;
  }
}
function isBeingReplaced(file) {
  if (process.platform !== "win32")
    return false;
  const folder = path.dirname(file);
  const name = path.basename(file).toLowerCase();
  const isFresh = (entry) => Math.abs(Date.now() - (fs.statSync(path.join(folder, entry), { throwIfNoEntry: false })?.mtimeMs ?? Date.now())) < SETTLE_MS;
  try {
    return fs.readdirSync(folder).some((entry) => entry.toLowerCase() === name || entry.endsWith(".tmp") && entry.toLowerCase().startsWith(`${name}.`) && isFresh(entry));
  } catch {
    return false;
  }
}
function readBytes(file) {
  for (let attempt = 0; ; attempt++) {
    try {
      const bytes = readNow(file);
      if (bytes || attempt >= 10 || !isBeingReplaced(file))
        return bytes;
    } catch (error) {
      if (!BUSY_CODES.has(error.code) || attempt >= 10)
        throw error;
    }
    pause(15);
  }
}
var decode = (bytes) => bytes.toString("utf8").replace(/^\uFEFF/, "");
function parseJsonState(bytes) {
  if (!bytes)
    return { state: "missing", value: null, error: "" };
  const text = decode(bytes);
  try {
    return { state: "ok", value: JSON.parse(text), error: "" };
  } catch (error) {
    return { state: "unreadable", value: null, error: text.trim() ? error.message : "The file is empty" };
  }
}
function readJsonState(file) {
  try {
    return parseJsonState(readBytes(file));
  } catch (error) {
    return { state: "unreadable", value: null, error: error.message };
  }
}
function readSettled(file) {
  const deadline = performance.now() + SETTLE_MS;
  for (; ; ) {
    const bytes = readBytes(file);
    const wasJustEmptied = bytes?.length === 0 && Math.abs(Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now())) < SETTLE_MS;
    if (!wasJustEmptied || performance.now() > deadline)
      return bytes;
    pause(15);
  }
}
function readJson(file, fallback = null) {
  const { state, value } = readJsonState(file);
  return state === "ok" ? value : fallback;
}
function whenFree(action) {
  for (let attempt = 0; ; attempt++) {
    try {
      action();
      return;
    } catch (error) {
      if (!BUSY_CODES.has(error.code) || attempt >= 40)
        throw error;
      pause(15);
    }
  }
}
function renameWhenFree(from, to) {
  whenFree(() => fs.renameSync(from, to));
}
function makeFolder(dir) {
  const state = stateDir();
  const isState = dir === state || dir.startsWith(`${state}${path.sep}`);
  if (isState)
    fs.mkdirSync(state, { recursive: true, mode: 448 });
  fs.mkdirSync(dir, { recursive: true });
}
function linkTarget(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())
    return file;
  return linkTarget(path.resolve(path.dirname(file), fs.readlinkSync(file)));
}
function writeAndClose(handle, text, sync) {
  try {
    fs.writeFileSync(handle, text, "utf8");
    if (sync)
      fs.fsyncSync(handle);
  } finally {
    fs.closeSync(handle);
  }
}
function holds(file, bytes) {
  const current = readNow(file);
  return bytes ? current?.equals(bytes) === true : current === null;
}
function writeFileAtomic(file, text, { mode, sync = false, followLink = false, replaces } = {}) {
  const target = path.resolve(followLink ? linkTarget(file) : file);
  makeFolder(path.dirname(target));
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const permissions = mode ?? fs.statSync(target, { throwIfNoEntry: false })?.mode ?? 438;
  const handle = fs.openSync(temporary, "w", permissions & 511 | 128);
  let isCurrent = true;
  try {
    writeAndClose(handle, text, sync);
    whenFree(() => {
      isCurrent = replaces === void 0 || holds(target, replaces);
      if (isCurrent)
        fs.renameSync(temporary, target);
    });
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
  if (!isCurrent)
    fs.rmSync(temporary, { force: true });
  return isCurrent;
}
function readForUpdate(file) {
  try {
    return readSettled(file);
  } catch (error) {
    throw new Error(`${path.basename(file)} could not be read, so Prism left it alone. (${error.message})`);
  }
}
function updateSharedFile(file, change, { copyLabel, newMode, ...options } = {}) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const bytes = readForUpdate(file);
    const content = change(bytes);
    if (content === void 0)
      return false;
    const copy = copyLabel ? keepCopy(file, copyLabel, bytes) : "";
    if (writeFileAtomic(file, content, { ...options, mode: bytes ? void 0 : newMode, replaces: bytes }))
      return true;
    if (copy)
      fs.rmSync(copy, { force: true });
  }
  throw new Error(`${path.basename(file)} keeps changing, so Prism left it alone. Try again in a moment.`);
}
function writeJsonAtomic(file, value, options) {
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}
`, options);
}
function writeTextIfChanged(file, text, options) {
  const bytes = readBytes(file);
  if (bytes && decode(bytes) === text)
    return false;
  writeFileAtomic(file, text, options);
  return true;
}
function keepCopy(file, label, bytes = readBytes(file)) {
  if (!bytes)
    return "";
  const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
  const copy = path.join(stateDir(), "backups", `${path.basename(file)}.${label}.${stamp}`);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.writeFileSync(copy, bytes, { mode: (fs.statSync(file, { throwIfNoEntry: false })?.mode ?? 384) & 511 });
  return copy;
}
function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
function readLock(lock) {
  try {
    const { mtimeMs } = fs.statSync(lock);
    return { token: fs.readFileSync(lock, "utf8"), writtenAt: mtimeMs };
  } catch {
    return null;
  }
}
function isAbandoned({ token, writtenAt }, watchedMs) {
  if (!token)
    return watchedMs > UNSIGNED_LOCK_MS;
  const age = Date.now() - writtenAt;
  const [owner, , host] = token.split(":");
  if (host !== HOST)
    return watchedMs > WATCHED_MS && age > FOREIGN_LOCK_MS;
  if (unreleasedTokens.has(token) || !isProcessAlive(Number(owner)))
    return true;
  const isFromLastBoot = age > os.uptime() * 1e3;
  return watchedMs > WATCHED_MS && (isFromLastBoot || age > LONGEST_HOLD_MS);
}
function removeAbandonedLock(lock, token) {
  const reaper = `${lock}.reaper`;
  try {
    fs.writeFileSync(reaper, "", { flag: "wx" });
  } catch {
    const startedAt = fs.statSync(reaper, { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
    if (Date.now() - startedAt > FOREIGN_LOCK_MS)
      fs.rmSync(reaper, { force: true });
    return;
  }
  try {
    if (readLock(lock)?.token === token)
      fs.rmSync(lock, { force: true });
  } finally {
    fs.rmSync(reaper, { force: true });
  }
}
function releaseLock(lock, token) {
  try {
    whenFree(() => {
      if (fs.readFileSync(lock, "utf8") === token)
        fs.unlinkSync(lock);
    });
  } catch {
    unreleasedTokens.add(token);
  }
}
function withLock(file, action, { timeoutMs = 5e3 } = {}) {
  const target = path.resolve(file);
  const key = process.platform === "win32" || process.platform === "darwin" ? target.toLowerCase() : target;
  if (heldLocks.has(key))
    return action();
  const lock = path.join(stateDir(), "locks", `${hashText(key)}.lock`);
  const token = `${process.pid}:${crypto.randomBytes(6).toString("hex")}:${HOST}`;
  const deadline = performance.now() + timeoutMs;
  const watched2 = { token: null, since: 0 };
  makeFolder(path.dirname(lock));
  for (; ; ) {
    try {
      fs.writeFileSync(lock, token, { flag: "wx" });
      break;
    } catch (error) {
      if (error.code !== "EEXIST" && !BUSY_CODES.has(error.code))
        throw error;
    }
    if (performance.now() > deadline)
      throw new Error(`${path.basename(file)} is being written by another Prism process. Try again in a moment.`);
    const current = readLock(lock);
    if (current && current.token !== watched2.token)
      Object.assign(watched2, { token: current.token, since: performance.now() });
    if (current && isAbandoned(current, performance.now() - watched2.since))
      removeAbandonedLock(lock, current.token);
    pause(15);
  }
  heldLocks.add(key);
  try {
    return action();
  } finally {
    heldLocks.delete(key);
    releaseLock(lock, token);
  }
}

// lib/omp-names.mjs
import path2 from "node:path";

// lib/json-style.mjs
var isRecord = (value) => !!value && typeof value === "object" && !Array.isArray(value);
function parseUserJson(bytes) {
  const result = parseJsonState(bytes);
  return result.error === "The file is empty" ? parseJsonState(null) : result;
}
function readUserJson(file) {
  try {
    return parseUserJson(readSettled(file));
  } catch (error) {
    return { state: "unreadable", value: null, error: error.message };
  }
}

// lib/omp-names.mjs
var ompMcpPath = () => process.env.AI_ORCHESTRATOR_OMP_MCP_CONFIG || path2.join(ompAgentDir(), "mcp.json");
var mcpIdOf = (name) => name.replace(/[^a-zA-Z0-9_.-]/g, "-").replace(/^[^a-zA-Z0-9]+/, "");
function ompServerName(names, { id, ompName, ompManaged }) {
  const exact = ompName || id;
  if (names.includes(exact))
    return exact;
  return ompName || ompManaged ? "" : names.find((name) => mcpIdOf(name) === id) || "";
}
function readOmpServers() {
  const { state, value } = readUserJson(ompMcpPath());
  if (state === "missing")
    return {};
  return isRecord(value) && isRecord(value.mcpServers ?? {}) ? value : null;
}
var readOmpServerNames = () => Object.keys(readOmpServers()?.mcpServers ?? {});

// lib/programs.mjs
import fs2 from "node:fs";
import path3 from "node:path";
var isWindows = process.platform === "win32";
var WINDOWS_EXTENSIONS = [".com", ".exe", ".bat", ".cmd"];
var BATCH_FILE = /\.(?:cmd|bat)$/i;
var CMD_SPECIAL = /[()\][%!^"`<>&|;, *?]/g;
var LONGEST_SHIM = 64 * 1024;
var SHIM_WORD = '(?:"[^"]*"|[^\\s"&|<>^()]+)';
var SHIM_LINES = [
  /^(?:|::.*|rem\b.*|echo off|setlocal|endlocal|goto (?::?start|:eof)|:(?:find_dp0|start)|call :find_dp0|exit \/b(?: %errorlevel%)?|\)|\) else \()$/i,
  /^if (?:not )?exist "[^"]*" \($/i,
  /^set "?(?:dp0|_prog|pathext|node_exe|np[mx]_cli_js|npm_prefix_js|npm_prefix_np[mx]_cli_js)=[^"&|<>]*"?$/i,
  /^for \/f "delims=" %%f in \('call "%node_exe%" "%(?:npm_prefix_js|np[mx]_cli_js)%"(?: prefix -g)?'\) do \($/i,
  new RegExp(`^(?:endlocal & goto #_undefined_# 2>nul \\|\\| title %comspec% & )?${SHIM_WORD}(?:\\s+${SHIM_WORD})*\\s+%\\*$`, "i")
];
function isFullPath(file) {
  return isWindows ? /^(?:[a-z]:[\\/]|\\\\)/i.test(file) : file.startsWith("/");
}
function isProgramFile(file) {
  if (!fs2.statSync(file, { throwIfNoEntry: false })?.isFile())
    return false;
  if (isWindows)
    return true;
  try {
    fs2.accessSync(file, fs2.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
function withExtensions(file) {
  if (!isWindows || WINDOWS_EXTENSIONS.includes(path3.extname(file).toLowerCase()))
    return [file];
  return WINDOWS_EXTENSIONS.map((extension) => `${file}${extension}`);
}
function findProgram(name, extraDirs = []) {
  if (isFullPath(name))
    return withExtensions(name).find(isProgramFile) || "";
  if (/[\\/:]/.test(name))
    return "";
  const listed = (process.env.PATH || "").split(path3.delimiter).map((dir) => dir.replace(/^"|"$/g, ""));
  const dirs = [...listed, ...extraDirs].filter(isFullPath);
  return dirs.flatMap((dir) => withExtensions(path3.join(dir, name))).find(isProgramFile) || "";
}
function systemProgram(name) {
  return path3.join(process.env.SystemRoot || "C:\\Windows", "System32", name);
}
function readVariables(text) {
  const variables = /* @__PURE__ */ new Map();
  for (const [, quoted, plain] of text.matchAll(/\bset\s+(?:"([^"\r\n]*)"|([^"\r\n&]*))/gi)) {
    const [name, ...value] = (quoted ?? plain).split("=");
    const key = name.trim().toLowerCase();
    variables.set(key, [...variables.get(key) || [], value.join("=").trim()]);
  }
  return variables;
}
function expandToken(token, dir, variables, depth = 0) {
  const local = token.replace(/%~dp0/gi, () => `${dir}\\`);
  const name = /%([^%]+)%/.exec(local)?.[1];
  if (!name)
    return [local];
  if (depth > 4)
    return [];
  return (variables.get(name.toLowerCase()) || []).flatMap((value) => expandToken(local.replace(`%${name}%`, () => value), dir, variables, depth + 1));
}
function resolveShimLine(line, dir, variables) {
  const command = line.slice(0, line.lastIndexOf("%*")).split(/&|\|\|/).at(-1);
  const [program, ...rest] = [...command.matchAll(/"([^"]*)"|([^\s"@]+)/g)].map((match) => expandToken(match[1] ?? match[2], dir, variables));
  const file = (program || []).map((candidate) => findProgram(isFullPath(candidate) ? path3.normalize(candidate) : candidate)).find((candidate) => candidate && !BATCH_FILE.test(candidate));
  const args = rest.map((candidates) => candidates.find((candidate) => !isFullPath(candidate) || fs2.existsSync(candidate)));
  if (!file || args.includes(void 0))
    return null;
  return { file, args: args.map((arg) => isFullPath(arg) ? path3.normalize(arg) : arg) };
}
function resolveShim(shim) {
  const size = fs2.statSync(shim).size;
  const text = size > LONGEST_SHIM ? "" : readText(shim);
  const lines = text.split(/\r?\n/).map((line) => line.trim().replace(/^@/, ""));
  if (!lines.every((line) => SHIM_LINES.some((known) => known.test(line))))
    return null;
  const variables = readVariables(text);
  for (const line of lines) {
    const target = line.includes("%*") ? resolveShimLine(line, path3.dirname(shim), variables) : null;
    if (target)
      return target;
  }
  return null;
}
function quoteForBatch(value) {
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
  return quoted.replace(CMD_SPECIAL, "^$&").replace(CMD_SPECIAL, "^$&");
}
function programCommand(program, args = [], extraDirs = []) {
  const file = findProgram(program, extraDirs);
  if (!file)
    return null;
  if (!isWindows || !BATCH_FILE.test(file))
    return { file, args, options: {} };
  const target = resolveShim(file);
  if (target)
    return { file: target.file, args: [...target.args, ...args], options: {} };
  if (args.some((arg) => /[\r\n\0]/.test(arg)))
    throw new Error(`${file} is a batch file, so it cannot receive text with line breaks.`);
  const line = [file.replace(CMD_SPECIAL, "^$&"), ...args.map(quoteForBatch)].join(" ");
  return { file: systemProgram("cmd.exe"), args: ["/d", "/s", "/c", `"${line}"`], options: { windowsVerbatimArguments: true } };
}

// lib/projects.mjs
import fs3 from "node:fs";
import os2 from "node:os";
import path4 from "node:path";
var PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
var ROOT_SEARCH_DEPTH = 24;
function slugifyProject(name) {
  const slug = String(name ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-_]+|[-_]+$/g, "").slice(0, 48).replace(/[-_]+$/, "");
  return slug || "general";
}
function normalizeWorkspacePath(value) {
  if (typeof value !== "string" || !value.trim())
    return "";
  const normalized = path4.resolve(expandHome(value)).replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  return process.platform === "win32" || process.platform === "darwin" ? normalized.toLowerCase() : normalized;
}
function defaultVaultsRoot() {
  return process.env.AI_ORCHESTRATOR_VAULTS_ROOT ? path4.resolve(process.env.AI_ORCHESTRATOR_VAULTS_ROOT) : path4.join(stateDir(), "vaults");
}
function resolveVaultsRoot(cfg) {
  const custom = expandHome(typeof cfg?.vault?.rootPath === "string" ? cfg.vault.rootPath : "");
  return custom ? path4.resolve(custom) : defaultVaultsRoot();
}
function projectVaultDir(cfg, projectId) {
  const custom = cfg?.vault?.projects?.[projectId]?.path;
  return typeof custom === "string" && custom.trim() ? path4.resolve(expandHome(custom)) : path4.join(resolveVaultsRoot(cfg), projectId);
}
function isNeutralDir(dir) {
  const wanted = normalizeWorkspacePath(dir);
  if (!wanted)
    return true;
  const driveRoot = normalizeWorkspacePath(path4.parse(path4.resolve(expandHome(dir))).root);
  return wanted === normalizeWorkspacePath(os2.homedir()) || wanted === driveRoot || /\/windows\/system32(\/|$)/.test(wanted);
}
function repositoryRoot(dir) {
  const marker = path4.join(dir, ".git");
  let stat;
  try {
    stat = fs3.statSync(marker);
  } catch {
    return "";
  }
  if (stat.isDirectory())
    return dir;
  const target = /^gitdir:\s*(.+)$/m.exec(readText(marker))?.[1]?.trim();
  const linked = target ? /^(.+)[\\/]\.git[\\/]worktrees[\\/][^\\/]+[\\/]?$/.exec(path4.resolve(dir, target)) : null;
  return linked && fs3.existsSync(linked[1]) ? linked[1] : dir;
}
function findProjectRoot(dir) {
  const start = path4.resolve(expandHome(dir));
  let current = start;
  for (let depth = 0; depth < ROOT_SEARCH_DEPTH && !isNeutralDir(current); depth++) {
    const root = repositoryRoot(current);
    if (root)
      return { root, isRepo: true };
    current = path4.dirname(current);
  }
  return { root: start, isRepo: false };
}
function registeredProjects(cfg) {
  const projects = cfg?.vault?.projects && typeof cfg.vault.projects === "object" ? cfg.vault.projects : {};
  return Object.entries(projects).filter(([, project]) => project && typeof project === "object").map(([id, project]) => ({ id, name: String(project.name || id), workspacePath: String(project.workspacePath || "") }));
}
function projectIdForRoot(cfg, root) {
  const base = slugifyProject(path4.basename(root));
  const wanted = normalizeWorkspacePath(root);
  const owner = registeredProjects(cfg).find((project) => project.id === base)?.workspacePath || "";
  if (base !== "general" && (!owner || normalizeWorkspacePath(owner) === wanted))
    return base;
  return `${base.slice(0, 41)}-${hashText(wanted).slice(0, 6)}`;
}
function resolveProject(cfg, cwd) {
  const describe = (project, registered) => ({ ...project, path: projectVaultDir(cfg, project.id), registered });
  if (isNeutralDir(cwd))
    return describe({ id: "general", name: "General", workspacePath: "" }, true);
  const { root, isRepo } = findProjectRoot(cwd);
  const wanted = normalizeWorkspacePath(root);
  const projects = registeredProjects(cfg).filter((project) => project.workspacePath);
  const exact = projects.find((project) => normalizeWorkspacePath(project.workspacePath) === wanted);
  if (exact)
    return describe(exact, true);
  if (!isRepo) {
    const parents = projects.filter((project) => !isNeutralDir(project.workspacePath) && wanted.startsWith(`${normalizeWorkspacePath(project.workspacePath)}/`));
    parents.sort((a, b) => normalizeWorkspacePath(b.workspacePath).length - normalizeWorkspacePath(a.workspacePath).length);
    if (parents.length)
      return describe(parents[0], true);
  }
  return describe({ id: projectIdForRoot(cfg, root), name: path4.basename(root) || "project", workspacePath: root }, false);
}
function normalizeVaultConfig(vault) {
  const source = vault && typeof vault === "object" ? vault : {};
  const textOf = (value) => typeof value === "string" ? value.trim() : "";
  const projects = {};
  for (const [id, project] of Object.entries(source.projects && typeof source.projects === "object" ? source.projects : {})) {
    if (PROJECT_ID_RE.test(id) && project && typeof project === "object")
      projects[id] = { id, name: textOf(project.name).slice(0, 80) || id, workspacePath: textOf(project.workspacePath), path: textOf(project.path), lastOpenedAt: textOf(project.lastOpenedAt) };
  }
  return { rootPath: textOf(source.rootPath), activeProject: PROJECT_ID_RE.test(textOf(source.activeProject)) ? source.activeProject : "general", projects };
}
function freeProjectId(projects, wanted) {
  let id = wanted;
  for (let suffix = 2; projects[id]; suffix++) {
    id = `${wanted.slice(0, 44)}-${suffix}`;
  }
  return id;
}
function registerProjectVault(cfg, { id = "", name = "", workspacePath = "", path: vaultPath = "", setActive = true }) {
  cfg.vault = normalizeVaultConfig(cfg.vault);
  const { projects } = cfg.vault;
  const [wantedId, wantedName, workspace, folder] = [id, name, workspacePath, vaultPath].map((value) => String(value ?? "").trim());
  const asked = slugifyProject(wantedId || wantedName || path4.basename(workspace));
  const taken = projects[asked];
  const sameWorkspace = workspace ? Object.values(projects).find((project2) => normalizeWorkspacePath(project2.workspacePath) === normalizeWorkspacePath(workspace)) : null;
  const canReuse = taken && wantedId && (!workspace || !taken.workspacePath);
  let project = sameWorkspace || (canReuse ? taken : null);
  if (!project) {
    const free = freeProjectId(projects, taken && workspace ? projectIdForRoot(cfg, workspace) : asked);
    project = { id: free, name: path4.basename(workspace) || free, workspacePath: "", path: "", lastOpenedAt: "" };
    projects[free] = project;
  }
  project.workspacePath ||= workspace;
  project.name = wantedName || project.name;
  project.path = folder || project.path;
  project.lastOpenedAt = (/* @__PURE__ */ new Date()).toISOString();
  if (setActive)
    cfg.vault.activeProject = project.id;
  return project;
}
function registerFolder(cwd) {
  const file = path4.join(stateDir(), "config.json");
  return withLock(file, () => {
    const { state, value: config } = readJsonState(file);
    if (state !== "ok" || !config || typeof config !== "object")
      return null;
    const project = resolveProject(config, cwd);
    if (project.registered)
      return project;
    const previous = config.vault;
    registerProjectVault(config, { id: project.id, workspacePath: project.workspacePath, setActive: false });
    config.vault = { ...previous, ...config.vault };
    writeJsonAtomic(file, config, { sync: true });
    return resolveProject(config, cwd);
  });
}

// lib/agents.mjs
import fs4 from "node:fs";
import path5 from "node:path";
var BUILTIN_CATEGORY_TO_AGENT = {
  reading: "scout",
  review: "reviewer",
  security: "security-reviewer",
  coding: "task",
  summarization: "sonic"
};
var SPECIALIST_SPECS = {
  debugging: {
    agent: "debugger",
    readOnly: false,
    spawns: ["scout"],
    summary: "Root-cause debugging specialist for bugs, crashes, leaks, regressions, and minimal verified fixes."
  },
  architecture: {
    agent: "architect",
    readOnly: true,
    spawns: ["scout"],
    summary: "System architecture and design specialist for module boundaries, schemas, and trade-off analysis."
  },
  frontend: {
    agent: "frontend",
    readOnly: false,
    spawns: ["scout"],
    summary: "Frontend and UI/UX specialist for components, layouts, styling, accessibility, and responsive flows."
  },
  reversing: {
    agent: "reverser",
    readOnly: false,
    spawns: ["scout"],
    summary: "Reverse engineering specialist using Tern Disassembler and OMP native binary-analysis tools (read selectors + eval dsm namespace)."
  },
  testing: {
    agent: "tester",
    readOnly: false,
    spawns: ["scout"],
    summary: "Testing and QA specialist for deterministic unit/integration tests, edge cases, and verification."
  },
  research: {
    agent: "researcher",
    readOnly: true,
    spawns: ["scout"],
    summary: "Deep multi-source research and synthesis specialist with evidence-backed conclusions."
  },
  design: {
    agent: "designer",
    readOnly: false,
    spawns: [],
    summary: "Visual design specialist for diagrams, SVG, mockups, color systems, and typography."
  },
  performance: {
    agent: "perf",
    readOnly: false,
    spawns: ["scout"],
    summary: "Performance optimization specialist for profiling, latency, memory, and throughput bottlenecks."
  },
  devops: {
    agent: "devops",
    readOnly: false,
    spawns: [],
    summary: "DevOps, shell, CI/CD, Docker, and deployment automation specialist."
  },
  data: {
    agent: "data",
    readOnly: false,
    spawns: [],
    summary: "Data, SQL, statistics, and numerical verification specialist."
  },
  writing: {
    agent: "writer",
    readOnly: false,
    spawns: [],
    summary: "Documentation, README, changelog, and technical prose specialist."
  },
  art: {
    agent: "artist",
    readOnly: false,
    spawns: [],
    summary: "Visual asset, illustration, and image generation specialist."
  },
  "3d": {
    agent: "modeler-3d",
    readOnly: false,
    spawns: [],
    summary: "3D modeling, shaders, and Blender MCP specialist."
  },
  automation: {
    agent: "automator",
    readOnly: false,
    spawns: [],
    summary: "Agent workflow, scripting, batch job, and integration specialist."
  },
  brainstorming: {
    agent: "brainstormer",
    readOnly: true,
    spawns: [],
    summary: "Idea generation, naming, product concept, and alternatives specialist."
  },
  translation: {
    agent: "translator",
    readOnly: false,
    spawns: [],
    summary: "Translation, localisation, and format conversion specialist."
  }
};
var EXTRA_CATEGORY_TO_AGENT = {
  general: "task"
};
var AGENT_TO_CATEGORY = {};
for (const [cat, ag] of Object.entries(BUILTIN_CATEGORY_TO_AGENT)) {
  AGENT_TO_CATEGORY[ag] = cat;
}
for (const [cat, spec] of Object.entries(SPECIALIST_SPECS)) {
  AGENT_TO_CATEGORY[spec.agent] = cat;
}
var THINK_MAP = {
  fast: "low",
  balanced: "medium",
  deep: "high",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
  off: "off",
  minimal: "minimal"
};
function routeSelector(routeObj, ompDefaults, mapProvider) {
  if (!routeObj || !routeObj.provider)
    return "";
  const prov = mapProvider(routeObj.provider);
  const model = String(routeObj.model || ompDefaults[prov] || "").trim();
  if (!model)
    return "";
  return model.includes("/") ? model : `${prov}/${model}`;
}
function agentNameForCategory(categoryId) {
  if (BUILTIN_CATEGORY_TO_AGENT[categoryId])
    return BUILTIN_CATEGORY_TO_AGENT[categoryId];
  if (SPECIALIST_SPECS[categoryId])
    return SPECIALIST_SPECS[categoryId].agent;
  if (EXTRA_CATEGORY_TO_AGENT[categoryId])
    return EXTRA_CATEGORY_TO_AGENT[categoryId];
  const slug = String(categoryId || "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return slug ? `prism-${slug}` : "task";
}
function categoryForAgent(agentName) {
  const key = String(agentName || "").trim().toLowerCase();
  if (!key)
    return "coding";
  if (AGENT_TO_CATEGORY[key])
    return AGENT_TO_CATEGORY[key];
  if (key.startsWith("prism-"))
    return key.slice(6) || "general";
  return "coding";
}
function mapProviderToOmp(providerId, availableIds) {
  const available = new Set(availableIds || []);
  if (!providerId || available.has(providerId))
    return providerId || "";
  const aliases = { claude: ["anthropic"], anthropic: ["claude"], openai: ["openai-codex", "openai"], gemini: ["google", "antigravity-cli"] };
  return (aliases[providerId] || []).find((alias) => available.has(alias)) || providerId;
}
function routedCategory(cfg, agentName) {
  const matches = Object.keys(cfg.categories || {}).filter((id) => cfg.categories[id] && agentNameForCategory(id) === agentName);
  return matches.find((id) => !EXTRA_CATEGORY_TO_AGENT[id]) || matches[0] || "";
}
function thinkingLevel(effort) {
  return THINK_MAP[String(effort || "balanced").toLowerCase()] || "medium";
}
function routeCandidates(cfg, categoryId, mapProvider) {
  const category = cfg.categories?.[categoryId];
  const selectors = [category?.primary, category?.fallback].map((route) => routeSelector(route, cfg.ompDefaults || {}, mapProvider));
  return [...new Set(selectors)].filter(Boolean).map((selector) => ({ selector, level: thinkingLevel(category.effort) }));
}
function agentRecordFile() {
  return path5.join(ompAgentDir(), "agents", ".prism-managed.json");
}
function ownsAgentFile(name, files = null) {
  let text = "";
  try {
    text = fs4.readFileSync(path5.join(ompAgentDir(), "agents", name), "utf8");
  } catch {
    return false;
  }
  const record = files ? { state: "ok", value: { files } } : readJsonState(agentRecordFile());
  const hasPrismLine = text.includes("Prism routed specialist for category");
  if (record.state === "unreadable")
    return hasPrismLine;
  const owned = record.value?.files;
  return Array.isArray(owned) ? owned.includes(name) && hasPrismLine : owned?.[name] === hashText(text);
}

// lib/notes.mjs
import path6 from "node:path";
var CODE_CATEGORIES = /* @__PURE__ */ new Set(["coding", "performance", "review", "automation", "reversing", "3d"]);
function scopeReaches(scope, categoryId, cfg) {
  if (scope === "global" || scope === categoryId)
    return true;
  return scope === "coding" && (CODE_CATEGORIES.has(categoryId) || cfg.categories?.[categoryId]?.group === "engineering");
}
var noteScope = (note) => note.scope || "global";
function noteReach(note, cfg) {
  return Object.keys(cfg.categories || {}).filter((id) => scopeReaches(noteScope(note), id, cfg));
}
function notesForRoute(cfg, categoryId) {
  const notes = (Array.isArray(cfg.notes) ? cfg.notes : []).filter((note) => note && note.enabled !== false && String(note.content || "").trim());
  const wanted = categoryId ? notes.filter((note) => scopeReaches(noteScope(note), categoryId, cfg)) : notes;
  const rank = (note) => {
    if (noteScope(note) === "global")
      return 2;
    return noteScope(note) === categoryId ? 0 : 1;
  };
  return [...wanted].sort((a, b) => rank(a) - rank(b));
}
function renderNotes(notes, { total, each }) {
  const file = path6.join(stateDir(), "PERSISTENT-NOTES.md");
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
    const text = content.length > room ? `${content.slice(0, room)}
[cut here: read ${file} for the rest of this note]` : content;
    remaining -= Math.min(content.length, room);
    sections.push(`## User note [${noteScope(note)}]: ${title}
${text}`);
  }
  if (left.length)
    sections.push(`## User notes left out for length
${left.map((title) => `- ${title}`).join("\n")}
[read ${file} for these notes]`);
  return sections.join("\n\n");
}

// lib/health.mjs
import path7 from "node:path";
var SECOND = 1e3;
var MINUTE = 60 * SECOND;
var HOUR = 60 * MINUTE;
var DAY = 24 * HOUR;
var DEFAULT_LIMIT_MS = 15 * MINUTE;
var LONGEST_LIMIT_MS = 35 * DAY;
var STATS_WINDOW_MS = 30 * DAY;
var LIMIT_WINDOW_MS = 7 * DAY;
var KEEP_ROUTE_MS = 14 * DAY;
var SWAP_MIN_RUNS = 5;
var SWAP_MIN_POINTS = 15;
var SWAP_MIN_LIMITS = 3;
var LIMIT_ERROR = new RegExp(
  [
    `(?:^|\\b(?:https?(?:/[\\d.]+)?|status(?:[ _-]?code)?|code|failed:|error:)["']?\\s*[:=(]*\\s*["']?)429\\b(?!:\\d|\\s*(?:ms|s|tokens|bytes|lines)\\b)`,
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
    "resource[ _]exhausted"
  ].join("|"),
  "i"
);
var LIMIT_HIT = /\blimit (?:has been |was )?(?:reached|exceeded|hit)|\b(?:hit|reached|exceeded) (?:your|the) [^.;\n]{0,40}?(?:limit|quota)|quota exceeded/i;
var UNIT = "(?:weeks?|w|days?|d|hours?|hrs?|h|milliseconds?|ms|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])";
var DURATION = new RegExp(`(?:again|retry|resets?|available|wait)\\D{0,40}?((?:\\d+(?:\\.\\d+)?\\s*${UNIT}[\\s,]*(?:and\\s+)?)+)`, "gi");
var DURATION_PART = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNIT})`, "gi");
var HEADER_MS = /retry-after-ms["']?\s*[:=]\s*["']?(\d+)/gi;
var HEADER_SECONDS = /retry-after["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)/gi;
var EPOCH = /(?:limit reached\||resets?(?:[ _-]?at)?\D{0,4})(\d{13}|\d{10})(?!\d)/gi;
var ISO_TIME = /(?:resets?|again|until|available)\D{0,12}(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)\s*(Z|UTC|GMT|[+-]\d\d:?\d\d)?/gi;
var MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
var CLOCK = new RegExp(`(?:resets?|again|until|available)\\s+(?:at\\s+|on\\s+)?(?:(${MONTHS.join("|")})[a-z]*\\.?\\s+(\\d{1,2})(?:,|\\s+at)?\\s+(?:at\\s+)?)?(\\d{1,2})(?::(\\d\\d))?\\s*([ap]m)?(?![\\w:-])(?:\\s*\\(?(UTC|GMT|[A-Z][A-Za-z_]+\\/[A-Za-z_/]+)\\)?)?`, "gi");
var healthFile = () => path7.join(stateDir(), "route-health.json");
function isLimitError(text) {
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
  const hour = half ? Number(hourText) % 12 + (half.toLowerCase() === "pm" ? 12 : 0) : Number(hourText);
  if (!half && !minute || hour > 23 || Number(minute || 0) > 59)
    return 0;
  const today = new Date(now + zoneOffset(now, zone));
  const wall = (year, monthIndex, date) => {
    const time2 = Date.UTC(year, monthIndex, date, hour, Number(minute || 0));
    return time2 - zoneOffset(time2 - zoneOffset(time2, zone), zone);
  };
  if (month) {
    const monthIndex = MONTHS.indexOf(month.toLowerCase());
    const time2 = wall(today.getUTCFullYear(), monthIndex, Number(day));
    return time2 > now ? time2 : wall(today.getUTCFullYear() + 1, monthIndex, Number(day));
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
function parseLimitReset(text, now = Date.now()) {
  const source = String(text || "");
  const find = (pattern, timeOf) => [...source.matchAll(pattern)].map((match) => ({ index: match.index, time: timeOf(match) }));
  const resets = [
    ...find(HEADER_MS, (match) => now + Number(match[1])),
    ...find(HEADER_SECONDS, (match) => now + Number(match[1]) * SECOND),
    ...find(DURATION, (match) => now + durationLength(match[1])),
    ...find(EPOCH, (match) => Number(match[1].padEnd(13, "0"))),
    ...find(ISO_TIME, isoTime),
    ...find(CLOCK, (match) => clockTime(match, now))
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
function activeLimits(now = Date.now()) {
  return readHealth(now).limits;
}
function markLimited(selector, { until = 0, reason = "", now = Date.now() } = {}) {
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
function clearLimited(selector, { before = 0 } = {}) {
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
function replaceQuotaLimits(patterns, now = Date.now()) {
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
function quotaLimits(quotas, accountCounts, now = Date.now()) {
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
function limitFor(selector, limits) {
  return selector && limits ? limits[limitKeys(selector, limits)[0]] || null : null;
}
function orderCandidates(candidates, limits) {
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
function buildRouteHealth({ cfg, rows, limits, mapProvider = (provider) => provider, now = Date.now() }) {
  const providers = /* @__PURE__ */ new Map();
  const mapOnce = (provider) => {
    if (!providers.has(provider))
      providers.set(provider, mapProvider(provider));
    return providers.get(provider);
  };
  const defaults = cfg.ompDefaults || {};
  const recent = /* @__PURE__ */ new Map();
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

// lib/control.mjs
import crypto2 from "node:crypto";
import fs5 from "node:fs";
import path8 from "node:path";
var COMMAND_MAX_AGE_MS = 3e4;
var LEFTOVER_MAX_AGE_MS = 12e4;
var REPLY_POLL_MS = 60;
var SIGN_OF_LIFE_MS = 15e3;
var SESSION_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
var signedAt = /* @__PURE__ */ new Map();
var NO_REPLY_MESSAGE = "The agent did not respond.";
function controlDir() {
  return path8.join(stateDir(), "control");
}
function claimedFile(id) {
  return path8.join(controlDir(), `${id}.claimed`);
}
function replyFile(id) {
  return path8.join(controlDir(), `${id}.reply.json`);
}
function listControlFiles() {
  try {
    return fs5.readdirSync(controlDir());
  } catch {
    return [];
  }
}
function removeLeftovers() {
  for (const name of listControlFiles()) {
    const file = path8.join(controlDir(), name);
    const modifiedAt = fs5.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
    if (Date.now() - modifiedAt > LEFTOVER_MAX_AGE_MS)
      fs5.rmSync(file, { force: true });
  }
}
function aliveFile(sessionId) {
  return path8.join(controlDir(), `${sessionId}.alive`);
}
function signLife(sessionId) {
  if (performance.now() - (signedAt.get(sessionId) ?? -Infinity) < SIGN_OF_LIFE_MS)
    return;
  signedAt.set(sessionId, performance.now());
  try {
    writeFileAtomic(aliveFile(sessionId), "");
    removeLeftovers();
  } catch {
  }
}
function lastSignOfLife(sessionId) {
  return fs5.statSync(aliveFile(sessionId), { throwIfNoEntry: false })?.mtimeMs ?? 0;
}
async function sendControl({ op, sessionId, text = "" }, { timeoutMs = 6e3 } = {}) {
  if (!SESSION_ID_RE.test(String(sessionId || "")))
    return { ok: false, message: "This agent has no session to talk to yet. Try again in a moment." };
  removeLeftovers();
  const id = crypto2.randomBytes(8).toString("hex");
  const command = path8.join(controlDir(), `${sessionId}.${id}.json`);
  const deadline = Date.now() + timeoutMs;
  writeJsonAtomic(command, { op, text: String(text), createdAt: Date.now() });
  try {
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, REPLY_POLL_MS));
      const reply = readJson(replyFile(id));
      if (reply)
        return { ok: reply.ok === true, message: String(reply.message || "") };
    }
    return { ok: false, noReply: true, message: NO_REPLY_MESSAGE };
  } finally {
    for (const file of [command, claimedFile(id), replyFile(id)]) {
      fs5.rmSync(file, { force: true });
    }
  }
}
function takeControls(sessionId) {
  signLife(sessionId);
  const commands = [];
  const prefix = `${sessionId}.`;
  for (const name of listControlFiles()) {
    if (!name.startsWith(prefix) || !name.endsWith(".json"))
      continue;
    const id = name.slice(prefix.length, -".json".length);
    const claimed = claimedFile(id);
    try {
      fs5.renameSync(path8.join(controlDir(), name), claimed);
    } catch {
      continue;
    }
    const command = readJson(claimed);
    if (command && Date.now() - Number(command.createdAt) <= COMMAND_MAX_AGE_MS)
      commands.push({ id, op: command.op, text: command.text || "", createdAt: Number(command.createdAt) });
    else
      fs5.rmSync(claimed, { force: true });
  }
  return commands.sort((a, b) => a.createdAt - b.createdAt).map(({ id, op, text }) => ({ id, op, text }));
}
function finishControl(id, { ok, message = "" }) {
  if (!fs5.existsSync(claimedFile(id)))
    return;
  writeJsonAtomic(replyFile(id), { ok: ok === true, message: String(message) });
  fs5.rmSync(claimedFile(id), { force: true });
}

// lib/worktree.mjs
import crypto3 from "node:crypto";
import { execFile as execFile2 } from "node:child_process";
import fs7 from "node:fs";
import path10 from "node:path";

// lib/run-files.mjs
import { execFile } from "node:child_process";
import fs6 from "node:fs";
import os3 from "node:os";
import path9 from "node:path";
var RUN_FILE_RE = /^run-[A-Za-z0-9_-]+\.json$/;
var SWARM_FILE_RE = /^swarm-[A-Za-z0-9_-]+\.json$/;
var STORED_PROMPT_CHARS = 8e3;
var HEARTBEAT_MS = 15 * 1e3;
var OLD_STORED_PROMPT_CHARS = 4e3;
var FRESH_MS = 60 * 1e3;
var WATCH_MS = HEARTBEAT_MS + 5e3;
var BOOT_SLACK_MS = 10 * 1e3;
var START_SLACK_MS = 2e3;
var LONG_ANSWER_MS = 30 * 60 * 1e3;
var watched = /* @__PURE__ */ new Map();
function runsDir() {
  return path9.join(stateDir(), "runs");
}
function sessionsDir() {
  return path9.join(runsDir(), "sessions");
}
function recordFile(id) {
  return path9.join(runsDir(), `${id}.json`);
}
function promptFile(id) {
  return path9.join(runsDir(), `${id}.prompt.txt`);
}
function systemPromptFile(id) {
  return path9.join(runsDir(), `${id}.system.txt`);
}
function savePrompt(id, text) {
  writeFileAtomic(promptFile(id), text);
}
function readPrompt(run) {
  try {
    return fs6.readFileSync(promptFile(run.id), "utf8");
  } catch {
    const stored = String(run.prompt || "");
    return stored.length === OLD_STORED_PROMPT_CHARS || stored.length >= STORED_PROMPT_CHARS ? "" : stored;
  }
}
function sessionIdOfFile(name) {
  return /_([A-Za-z0-9-]+)\.jsonl$/.exec(name)?.[1] || "";
}
function indexSessions(dir = sessionsDir()) {
  const files = /* @__PURE__ */ new Map();
  let names = [];
  try {
    names = fs6.readdirSync(dir);
  } catch {
    return files;
  }
  for (const name of names) {
    const id = sessionIdOfFile(name);
    if (id)
      files.set(id, path9.join(dir, name));
  }
  return files;
}
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}
function sessionIdsOf(run) {
  return [...run?.sessionIds || [], run?.sessionId].filter(Boolean);
}
function lastSessionActivity(run) {
  const ids = [...new Set(sessionIdsOf(run))];
  if (!ids.length)
    return 0;
  const files = indexSessions();
  const written = [run.sessionFile, ...ids.map((id) => files.get(id))].filter(Boolean).map((file) => fs6.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0);
  return Math.max(0, ...written, ...ids.map(lastSignOfLife));
}
function hasFreshHeartbeat(record) {
  return Date.now() - (Date.parse(record.updatedAt || record.startedAt) || 0) <= FRESH_MS;
}
function hasActiveSession(run) {
  return Date.now() - lastSessionActivity(run) <= FRESH_MS;
}
function mayStillWrite(run) {
  if (!run)
    return false;
  if (!sessionIdsOf(run).length)
    return run.status === "running" && isPidAlive(run.childPid);
  const quietMs = Date.now() - lastSessionActivity(run);
  return quietMs <= FRESH_MS || isPidAlive(run.childPid) && quietMs <= LONG_ANSWER_MS;
}
function runLiveness(record) {
  if (![record.pid, record.childPid, record.launcherPid].some(isPidAlive))
    return "dead";
  const reported = Date.parse(record.updatedAt || record.startedAt) || 0;
  const beat = isPidAlive(record.childPid) ? Math.max(reported, lastSessionActivity(record)) : reported;
  if (beat < Date.now() - os3.uptime() * 1e3 - BOOT_SLACK_MS)
    return "dead";
  if (Date.now() - beat <= FRESH_MS) {
    watched.delete(record.id);
    return "live";
  }
  if (record.status === "running" && !sessionIdsOf(record).length && isPidAlive(record.childPid))
    return "unproven";
  const seen = watched.get(record.id);
  if (seen?.beat !== beat) {
    watched.set(record.id, { beat, since: performance.now() });
    return "unsure";
  }
  return performance.now() - seen.since > WATCH_MS ? "dead" : "unsure";
}
function runQuery(file, args) {
  return new Promise((resolve) => execFile(file, args, { windowsHide: true, timeout: 1e4 }, (error, stdout) => resolve(error ? "" : stdout.trim())));
}
async function processStartedAt(pid) {
  if (process.platform === "win32") {
    const powershell = path9.join(path9.dirname(systemProgram("x")), "WindowsPowerShell", "v1.0", "powershell.exe");
    return Date.parse(await runQuery(powershell, ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`])) || 0;
  }
  return Date.parse(await runQuery(findProgram("ps"), ["-o", "lstart=", "-p", String(pid)])) || 0;
}
async function isAgentProcess(run) {
  const startedAt = isPidAlive(run.childPid) ? await processStartedAt(run.childPid) : 0;
  return startedAt > 0 && startedAt <= Date.parse(run.updatedAt) + START_SLACK_MS;
}
async function waitForExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (isPidAlive(pid) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}
function signalGroup(pid, signal) {
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, signal);
    } catch {
    }
  }
}
async function killTree(pid) {
  if (!isPidAlive(pid))
    return;
  if (process.platform === "win32") {
    await new Promise((resolve) => execFile(systemProgram("taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 8e3 }, resolve));
    await waitForExit(pid, 3e3);
    return;
  }
  signalGroup(pid, "SIGTERM");
  await waitForExit(pid, 3e3);
  signalGroup(pid, "SIGKILL");
  await waitForExit(pid, 1e3);
}

// lib/worktree.mjs
var STATE_SUFFIX = ".worktree.json";
var CLAIM_REFRESH_MS = 10 * 1e3;
var CLAIM_FRESH_MS = 60 * 1e3;
var MAX_NESTED_REPOSITORIES = 50;
var REMOVE_ATTEMPTS = 3;
var REMOVE_PAUSE_MS = 250;
var GITLINK_MODE = "160000";
var NOTHING_LOST = /(?:^|\/)(?:\.DS_Store|Thumbs\.db|desktop\.ini)$|\.py[co]$/;
var NAMED_FILES = 5;
var GIT_LOCATION_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_NAMESPACE"];
var AUTHOR = { GIT_AUTHOR_NAME: "Prism", GIT_AUTHOR_EMAIL: "prism@localhost", GIT_COMMITTER_NAME: "Prism", GIT_COMMITTER_EMAIL: "prism@localhost" };
function worktreesDir() {
  return path10.join(stateDir(), "worktrees");
}
function stateFile(runId) {
  return path10.join(runsDir(), `${runId}${STATE_SUFFIX}`);
}
function patchFile(runId) {
  return path10.join(runsDir(), `${runId}.patch`);
}
function gitEnvironment(extra) {
  const env = { ...process.env };
  for (const name of GIT_LOCATION_VARIABLES) {
    delete env[name];
  }
  return { ...env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", ...extra };
}
function git(cwd, args, { env = {}, input } = {}) {
  const program = findProgram("git");
  if (!program)
    return Promise.reject(Object.assign(new Error("Git is not installed or not on PATH."), { missing: true, stderr: "" }));
  const config = ["core.fsmonitor=false", `core.hooksPath=${path10.join(worktreesDir(), "no-hooks")}`, "core.safecrlf=false", "core.longpaths=true", "core.quotePath=false"];
  const flags = config.flatMap((entry) => ["-c", entry]);
  const options = { cwd, env: gitEnvironment(env), windowsHide: true, maxBuffer: 256 * 1024 * 1024 };
  return new Promise((resolve, reject) => {
    const child = execFile2(program, [...flags, ...args], options, (error, stdout, stderr) => {
      if (!error) {
        resolve(stdout);
        return;
      }
      const failure = new Error(stderr.trim().split("\n").at(-1).replace(/^(?:fatal|error): /, "") || error.message);
      failure.stderr = stderr;
      reject(failure);
    });
    child.stdin.on("error", () => {
    });
    child.stdin.end(input);
  });
}
function readWorktree(runId) {
  return readJson(stateFile(runId));
}
function saveWorktree(record) {
  writeJsonAtomic(stateFile(record.runId), record);
  return record;
}
function updateWorktree(runId, change) {
  return withLock(stateFile(runId), () => {
    const record = readWorktree(runId);
    return record ? saveWorktree({ ...record, ...change }) : null;
  });
}
function worktreeSummary(record) {
  if (!record)
    return null;
  return { state: record.state, files: record.changed.length, additions: record.additions, deletions: record.deletions, message: record.message, canApply: record.state === "ready", canDiscard: isDiscardable(record) };
}
async function locateRepository(cwd) {
  try {
    const [root, prefix, index] = (await git(cwd, ["rev-parse", "--show-toplevel", "--show-prefix", "--git-path", "index"])).split("\n");
    return { repo: path10.resolve(root), prefix, index: path10.resolve(cwd, index) };
  } catch (error) {
    if (error.missing)
      throw new Error("Git is not installed or not on PATH, so Prism cannot make an isolated copy. Install git or run without the worktree option.");
    if (/not a git repository|must be run in a work tree/i.test(error.stderr))
      throw new Error(`${cwd} is not a git repository, so Prism cannot make an isolated copy. Run "git init" there first or run without the worktree option.`);
    throw new Error(`Git could not open ${cwd}: ${error.message}`);
  }
}
function without(paths) {
  return ["--", ".", ...paths.map((name) => `:(exclude,literal)${name}`)];
}
function copyIndex(from, to) {
  const writtenAt = Math.floor(fs7.statSync(from).mtimeMs / 1e3);
  fs7.copyFileSync(from, to);
  fs7.utimesSync(to, writtenAt, writtenAt);
}
async function snapshotTree(cwd, sourceIndex, temporaryIndex, { env: location = {}, excluded = [] } = {}) {
  if (fs7.existsSync(sourceIndex))
    copyIndex(sourceIndex, temporaryIndex);
  const env = { ...location, GIT_INDEX_FILE: temporaryIndex };
  try {
    await git(cwd, ["add", "-A", ...without(excluded)], { env });
    return (await git(cwd, ["write-tree"], { env })).trim();
  } catch (error) {
    error.emptyRepository = /'(.+?)\/?' does not have a commit checked out/.exec(error.stderr || "")?.[1] || "";
    throw error;
  } finally {
    fs7.rmSync(temporaryIndex, { force: true });
    fs7.rmSync(`${temporaryIndex}.lock`, { force: true });
  }
}
async function snapshotCommit(repo, index, runId) {
  let tree = "";
  try {
    tree = await snapshotTree(repo, index, path10.join(worktreesDir(), `${runId}.index`));
  } catch (error) {
    if (!error.emptyRepository)
      throw error;
    throw new Error(`The folder ${error.emptyRepository} is a git repository of its own without any commit, so git cannot copy it. Commit there, add it to .gitignore, or delete its .git folder, then try again.`);
  }
  const head = await git(repo, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).catch(() => "");
  const parents = head.trim() ? ["-p", head.trim()] : [];
  return (await git(repo, ["commit-tree", tree, ...parents, "-m", `Prism snapshot for ${runId}`], { env: AUTHOR })).trim();
}
async function listLines(cwd, args) {
  return (await git(cwd, args).catch(() => "")).split("\n").filter(Boolean);
}
async function listOwnRefs(repo) {
  const branches = await listLines(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
  const stashes = await listLines(repo, ["stash", "list", "--format=%H%x09%gs"]);
  return { branches, stashes };
}
function removeTemporaryIndexes(runId) {
  for (const name of fs7.existsSync(worktreesDir()) ? fs7.readdirSync(worktreesDir()) : []) {
    if (name.startsWith(`${runId}.`))
      fs7.rmSync(path10.join(worktreesDir(), name), { force: true });
  }
}
async function removeFolder(dir) {
  for (let attempt = 1; attempt <= REMOVE_ATTEMPTS && fs7.existsSync(dir); attempt++) {
    if (attempt > 1)
      await new Promise((resolve) => setTimeout(resolve, REMOVE_PAUSE_MS));
    await fs7.promises.rm(dir, { recursive: true, force: true }).catch(() => {
    });
  }
}
async function releaseCheckout(record) {
  if (record.dir) {
    await removeFolder(record.dir);
    removeTemporaryIndexes(record.runId);
  }
  if (record.repo && fs7.existsSync(record.repo)) {
    await git(record.repo, ["worktree", "remove", "--force", "--force", record.dir]).catch(() => {
    });
    await git(record.repo, ["update-ref", "-d", record.ref]).catch(() => {
    });
  }
  return !record.dir || !fs7.existsSync(record.dir);
}
async function releaseAndRecord(record) {
  const leftover = !await releaseCheckout(record);
  return updateWorktree(record.runId, { leftover });
}
async function createWorktree({ runId, cwd }) {
  const record = { runId, state: "active", repo: "", dir: "", gitDir: "", ref: `refs/prism/${runId}`, commit: "", pid: process.pid, changed: [], additions: 0, deletions: 0, message: "Working in an isolated copy.", kept: [], leftover: false, before: { branches: [], stashes: [] }, createdAt: (/* @__PURE__ */ new Date()).toISOString() };
  try {
    const { repo, prefix, index } = await locateRepository(cwd);
    record.repo = repo;
    record.dir = path10.join(worktreesDir(), runId);
    fs7.mkdirSync(worktreesDir(), { recursive: true });
    saveWorktree(record);
    record.before = await listOwnRefs(repo);
    record.commit = await snapshotCommit(repo, index, runId);
    await git(repo, ["update-ref", record.ref, record.commit]);
    await git(repo, ["worktree", "add", "--detach", record.dir, record.commit]);
    record.gitDir = (await git(record.dir, ["rev-parse", "--absolute-git-dir"])).trim();
    saveWorktree(record);
    const workingDir = path10.resolve(record.dir, prefix);
    fs7.mkdirSync(workingDir, { recursive: true });
    return { cwd: workingDir, dir: record.dir };
  } catch (error) {
    const leftover = !await releaseCheckout(record);
    saveWorktree({ ...record, state: "failed", leftover, message: error.message });
    throw error;
  }
}
function parseRawDiff(rawText) {
  const fields = rawText.split("\0");
  const files = [];
  const links = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [oldMode, newMode, , , kind] = fields[index].slice(1).split(" ");
    const status = kind === "A" ? "added" : kind === "D" ? "deleted" : "modified";
    if (oldMode === GITLINK_MODE || newMode === GITLINK_MODE)
      links.push(fields[index + 1]);
    else
      files.push({ path: fields[index + 1], status, additions: 0, deletions: 0 });
  }
  return { files, links };
}
function addCounts(files, numbersText) {
  const byPath = new Map(files.map((file) => [file.path, file]));
  for (const row of numbersText.split("\0")) {
    const [additions, deletions, ...name] = row.split("	");
    const file = byPath.get(name.join("	"));
    if (file)
      Object.assign(file, { additions: Number(additions) || 0, deletions: Number(deletions) || 0 });
  }
}
async function collectTree(record, token) {
  const env = { GIT_DIR: record.gitDir, GIT_WORK_TREE: record.dir };
  const excluded = [];
  for (; ; ) {
    try {
      const tree = await snapshotTree(record.dir, path10.join(record.gitDir, "index"), `${record.dir}.${token}.index`, { env, excluded });
      return { tree, excluded };
    } catch (error) {
      if (!error.emptyRepository || excluded.length >= MAX_NESTED_REPOSITORIES || excluded.includes(error.emptyRepository))
        throw error;
      excluded.push(error.emptyRepository);
    }
  }
}
async function filledSubmodules(record) {
  const rows = (await git(record.repo, ["ls-tree", "-r", "-z", record.commit])).split("\0");
  const names = rows.filter((row) => row.startsWith(`${GITLINK_MODE} `)).map((row) => row.slice(row.indexOf("	") + 1));
  return names.filter((name) => {
    const dir = path10.join(record.dir, name);
    return fs7.existsSync(dir) && fs7.readdirSync(dir).length > 0;
  });
}
async function sortIgnored(record, changed) {
  const env = { GIT_DIR: record.gitDir, GIT_WORK_TREE: record.dir };
  const listed = await git(record.dir, ["ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z"], { env });
  if (!listed)
    return { work: [], output: [] };
  const matches = (await git(record.dir, ["check-ignore", "-v", "-z", "--stdin"], { env, input: listed })).split("\0");
  const editedRules = new Set(changed.map((file) => file.path).filter((name) => path10.posix.basename(name) === ".gitignore"));
  const work = [];
  const output = [];
  for (let index = 0; index + 3 < matches.length; index += 4) {
    const source = matches[index];
    const name = matches[index + 3];
    if (NOTHING_LOST.test(name))
      continue;
    if (name.endsWith("/") && !editedRules.has(source))
      output.push(name);
    else
      work.push(name);
  }
  return { work, output };
}
async function collectChanges(record, token) {
  const { tree, excluded } = await collectTree(record, token);
  const compare = ["diff-tree", "-r", "--no-renames", "--no-ext-diff", "--no-textconv"];
  const { files, links } = parseRawDiff(await git(record.repo, [...compare, "--raw", "-z", record.commit, tree]));
  const range = [record.commit, tree, ...without(links)];
  addCounts(files, await git(record.repo, [...compare, "--numstat", "-z", ...range]));
  const patch = path10.join(runsDir(), `${record.runId}.${token}.patch`);
  if (files.length)
    await git(record.repo, [...compare, "-p", "--binary", "--full-index", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", `--output=${patch}`, ...range]);
  const { work, output } = await sortIgnored(record, files);
  const nested = [.../* @__PURE__ */ new Set([...excluded, ...links, ...await filledSubmodules(record)])];
  const after = await listOwnRefs(record.repo);
  const branches = after.branches.filter((name) => !record.before.branches.includes(name));
  const stashes = after.stashes.filter((stash) => !record.before.stashes.includes(stash)).map((stash) => stash.split("	")[1]);
  return { changed: files, patch, kept: [...nested, ...work], output, branches, stashes };
}
function countFiles(count) {
  return count === 1 ? "1 file" : `${count} files`;
}
function nameSome(names) {
  const named = names.slice(0, NAMED_FILES).join(", ");
  return names.length > NAMED_FILES ? `${named} and ${names.length - NAMED_FILES} more` : named;
}
function describeCollected(record, { changed, kept, output, branches, stashes }) {
  const parts = [changed.length ? `${countFiles(changed.length)} changed. Review the changes, then apply or discard them.` : kept.length ? "The agent's work could not be collected as a patch." : "The agent changed no files."];
  if (kept.length)
    parts.push(`Not included: ${nameSome(kept)}. Git does not track these, so the isolated copy stays at ${record.dir} until you discard this run.`);
  if (output.length)
    parts.push(`Files in folders that git ignores were left out: ${nameSome(output)}.`);
  if (branches.length)
    parts.push(`New branches in your repository since this run started: ${nameSome(branches)}.`);
  if (stashes.length)
    parts.push(`New stashes in your repository since this run started: ${nameSome(stashes)}.`);
  return parts.join(" ");
}
function claimWorktree(runId, isWanted) {
  return withLock(stateFile(runId), () => {
    const record = readWorktree(runId);
    if (!record || !isWanted(record))
      return { record, token: "", busy: false };
    const { claim, ...rest } = record;
    if (claim && isPidAlive(claim.pid) && Date.now() - claim.at < CLAIM_FRESH_MS)
      return { record, token: "", busy: true };
    const token = crypto3.randomBytes(6).toString("hex");
    saveWorktree({ ...rest, claim: { token, pid: process.pid, at: Date.now() } });
    return { record: rest, token, busy: false };
  });
}
async function keepClaim(runId, token, action) {
  const refresh = setInterval(() => {
    try {
      withLock(stateFile(runId), () => {
        const record = readWorktree(runId);
        if (record?.claim?.token === token)
          saveWorktree({ ...record, claim: { ...record.claim, at: Date.now() } });
      });
    } catch {
    }
  }, CLAIM_REFRESH_MS);
  try {
    return await action();
  } finally {
    clearInterval(refresh);
  }
}
function settleClaim(token, next, patch = "") {
  return withLock(stateFile(next.runId), () => {
    const current = readWorktree(next.runId);
    if (current?.claim?.token !== token) {
      if (patch)
        fs7.rmSync(patch, { force: true });
      return { record: current, settled: false };
    }
    if (patch)
      renameWhenFree(patch, patchFile(next.runId));
    return { record: saveWorktree(next), settled: true };
  });
}
function hasKeptCopy(record) {
  return Boolean(record.gitDir) && (record.state === "failed" || record.kept.length > 0) && fs7.existsSync(record.dir);
}
function isDiscardable(record) {
  return record.state === "ready" || hasKeptCopy(record);
}
function hasPendingWork(record) {
  return Boolean(record) && (record.state === "active" || record.state === "ready" || hasKeptCopy(record));
}
async function collectAndSettle(record, token) {
  let collected = null;
  try {
    collected = await collectChanges(record, token);
  } catch (error) {
    const place = fs7.existsSync(record.dir) ? ` The files are still in ${record.dir}.` : "";
    return settleClaim(token, { ...record, state: "failed", message: `The changes could not be collected: ${error.message}${place}` });
  }
  const { changed, kept, patch } = collected;
  const total = (name) => changed.reduce((sum, file) => sum + file[name], 0);
  const state = changed.length ? "ready" : kept.length ? "failed" : "unchanged";
  const next = { ...record, state, changed, kept, additions: total("additions"), deletions: total("deletions"), leftover: !kept.length, message: describeCollected(record, collected) };
  return settleClaim(token, next, changed.length ? patch : "");
}
async function finishWorktree(runId) {
  const isActive = (record2) => record2.state === "active";
  let claim = claimWorktree(runId, isActive);
  while (claim.busy) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    claim = claimWorktree(runId, isActive);
  }
  let { record } = claim;
  if (claim.token) {
    const unfinished = { ...record, state: "unchanged", leftover: true, message: "Stopped before the isolated copy was ready." };
    ({ record } = record.gitDir ? await keepClaim(runId, claim.token, () => collectAndSettle(record, claim.token)) : settleClaim(claim.token, unfinished));
  }
  return worktreeSummary(record?.leftover ? await releaseAndRecord(record) : record);
}
function rememberFiles(repo, changed) {
  return changed.map(({ path: name }) => {
    const file = path10.join(repo, name);
    const stat = fs7.lstatSync(file, { throwIfNoEntry: false });
    try {
      return { name, file, existed: Boolean(stat), mode: stat?.mode, content: stat?.isFile() ? fs7.readFileSync(file) : null };
    } catch (error) {
      throw new Error(`Nothing was applied. ${name} could not be read (${error.code}). Close the program that uses it and try again.`);
    }
  });
}
function restoreFile({ file, existed, mode, content }) {
  if (!existed) {
    fs7.rmSync(file, { force: true });
    return;
  }
  if (!content || fs7.existsSync(file) && fs7.readFileSync(file).equals(content))
    return;
  fs7.mkdirSync(path10.dirname(file), { recursive: true });
  fs7.writeFileSync(file, content, { mode });
}
function restoreFiles(runId, remembered) {
  const rescue = path10.join(stateDir(), "backups", runId);
  const failed = [];
  for (const entry of remembered) {
    try {
      restoreFile(entry);
    } catch {
      failed.push(entry.name);
      if (entry.content) {
        const copy = path10.join(rescue, entry.name);
        fs7.mkdirSync(path10.dirname(copy), { recursive: true });
        fs7.writeFileSync(copy, entry.content);
      }
    }
  }
  return { failed, rescue };
}
function conflictMessage(changed, stderr) {
  const lines = stderr.split("\n");
  const files = changed.map((file) => file.path).filter((name) => lines.some((line) => line.startsWith(`error: ${name}: `) || line.startsWith(`error: patch failed: ${name}:`)));
  if (!files.length)
    return `Nothing was applied. Git reported: ${lines.find(Boolean)?.replace(/^error: /, "") || "unknown error"}`;
  return `Nothing was applied. These files changed in your checkout since the run started: ${nameSome(files)}.`;
}
async function applyPatch(record) {
  const patch = patchFile(record.runId);
  if (!fs7.existsSync(record.repo))
    throw new Error(`Nothing was applied. ${record.repo} no longer exists.`);
  const flags = ["apply", "--whitespace=nowarn"];
  await git(record.repo, [...flags, "--check", patch]).catch((error) => {
    throw new Error(conflictMessage(record.changed, error.stderr || error.message));
  });
  const remembered = rememberFiles(record.repo, record.changed);
  try {
    await git(record.repo, [...flags, patch]);
  } catch (error) {
    const { failed, rescue } = restoreFiles(record.runId, remembered);
    if (failed.length)
      throw new Error(`The changes were not applied: ${error.message} Every other file is back as it was, but these could not be restored: ${nameSome(failed)}. Their previous content is in ${rescue}.`);
    throw new Error(`Nothing was applied. Git could not write the files: ${error.message}`);
  }
}
var NOT_READY = {
  active: "This run is still working in its isolated copy. Wait for it to finish or stop it first.",
  applied: "These changes were already applied.",
  discarded: "These changes were already discarded.",
  unchanged: "This run changed no files.",
  failed: "This run has no changes to apply."
};
async function applyWorktree(runId) {
  const { record, token, busy } = claimWorktree(runId, ({ state }) => state === "ready");
  if (!record)
    throw new Error("This run did not use an isolated copy, so its changes are already in your checkout.");
  if (!token)
    throw new Error(busy ? "Prism is already working on these changes." : NOT_READY[record.state]);
  try {
    await keepClaim(runId, token, () => applyPatch(record));
  } catch (error) {
    settleClaim(token, record);
    throw error;
  }
  const rest = hasKeptCopy(record) ? ` Not included: ${nameSome(record.kept)}. The isolated copy is still at ${record.dir}.` : "";
  const message = `Applied ${countFiles(record.changed.length)} to your checkout. Nothing was staged.${rest}`;
  return worktreeSummary(settleClaim(token, { ...record, state: "applied", message }).record);
}
async function discardWorktree(runId) {
  const { record, token, busy } = claimWorktree(runId, isDiscardable);
  if (!record)
    throw new Error("This run did not use an isolated copy, so there is nothing to discard.");
  if (!token)
    throw new Error(busy ? "Prism is already working on these changes." : NOT_READY[record.state]);
  const wasApplied = record.state === "applied";
  const change = wasApplied ? { message: "The changes were applied, and the isolated copy was removed." } : { state: "discarded", message: "The changes were discarded." };
  if (!wasApplied)
    fs7.rmSync(patchFile(runId), { force: true });
  settleClaim(token, { ...record, ...change, kept: [], leftover: true });
  return worktreeSummary(await releaseAndRecord(record));
}
async function dropWorktree(runId) {
  if (readWorktree(runId)?.state === "active" && mayStillWrite(readJson(recordFile(runId))))
    return false;
  await finishWorktree(runId);
  const record = readWorktree(runId);
  if (hasPendingWork(record))
    return false;
  if (record?.leftover)
    return false;
  fs7.rmSync(patchFile(runId), { force: true });
  fs7.rmSync(stateFile(runId), { force: true });
  return true;
}
function listWorktreeIds() {
  try {
    return fs7.readdirSync(runsDir()).filter((name) => name.endsWith(STATE_SUFFIX)).map((name) => name.slice(0, -STATE_SUFFIX.length));
  } catch {
    return [];
  }
}
async function sweepWorktrees() {
  for (const runId of listWorktreeIds()) {
    const record = readWorktree(runId);
    if (!record)
      continue;
    const run = readJson(recordFile(runId));
    const isWorking = record.pid === process.pid || run?.status === "running" && runLiveness(run) !== "dead" || mayStillWrite(run);
    if (record.leftover || record.state === "active" && !isWorking)
      await finishWorktree(runId);
  }
}

// lib/run-cleanup.mjs
import fs8 from "node:fs";
import path11 from "node:path";
var KEEP_RUNS = 80;
var KEEP_SWARMS = 30;
var ORPHAN_FILE_AGE_MS = 60 * 1e3;
var ORPHAN_SESSION_AGE_MS = 60 * 60 * 1e3;
var RUN_SIDE_FILE_RE = /^(run-[A-Za-z0-9_-]+)\.(?:prompt\.txt|system\.txt|(?:[0-9a-f]+\.)?patch|worktree\.json)$/;
function listRunsDir() {
  try {
    return fs8.readdirSync(runsDir());
  } catch {
    return [];
  }
}
function ageOf(file) {
  const modifiedAt = fs8.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  return modifiedAt === void 0 ? 0 : Date.now() - modifiedAt;
}
function removeSession(file) {
  fs8.rmSync(file, { force: true });
  fs8.rmSync(file.slice(0, -".jsonl".length), { recursive: true, force: true });
}
function removeSessions(removedIds) {
  const referenced = /* @__PURE__ */ new Set();
  for (const name of listRunsDir()) {
    if (!RUN_FILE_RE.test(name))
      continue;
    for (const id of sessionIdsOf(readJson(path11.join(runsDir(), name)))) {
      referenced.add(id);
    }
  }
  for (const [id, file] of indexSessions()) {
    if (!referenced.has(id) && (removedIds.has(id) || ageOf(file) > ORPHAN_SESSION_AGE_MS))
      removeSession(file);
  }
}
function removeTextFiles(id) {
  fs8.rmSync(promptFile(id), { force: true });
  fs8.rmSync(systemPromptFile(id), { force: true });
  for (const name of listRunsDir()) {
    if (name.startsWith(`${id}.`) && /\.[0-9a-f]+\.patch$/.test(name))
      fs8.rmSync(path11.join(runsDir(), name), { force: true });
  }
}
async function removeOrphanFiles() {
  const names = listRunsDir();
  const recorded = new Set(names.filter((name) => RUN_FILE_RE.test(name)).map((name) => name.slice(0, -".json".length)));
  const orphans = /* @__PURE__ */ new Set();
  for (const name of names) {
    const id = RUN_SIDE_FILE_RE.exec(name)?.[1];
    if (id && !recorded.has(id) && ageOf(path11.join(runsDir(), name)) > ORPHAN_FILE_AGE_MS)
      orphans.add(id);
  }
  for (const id of orphans) {
    if (await dropWorktree(id))
      removeTextFiles(id);
  }
}
async function removeRuns(runs) {
  const sessions = /* @__PURE__ */ new Set();
  const kept = [];
  for (const run of runs) {
    if (!await dropWorktree(run.id)) {
      kept.push(run);
      continue;
    }
    for (const id of sessionIdsOf(run)) {
      sessions.add(id);
    }
    removeTextFiles(run.id);
    fs8.rmSync(recordFile(run.id), { force: true });
  }
  await removeOrphanFiles();
  removeSessions(sessions);
  return kept.map((run) => {
    const worktree = readWorktree(run.id);
    return { ...run, heldFolder: worktree?.leftover && !hasPendingWork(worktree) ? worktree.dir : "" };
  });
}
function finishedBeyond(pattern, keep) {
  const finished = [];
  for (const name of listRunsDir()) {
    if (!pattern.test(name))
      continue;
    const file = path11.join(runsDir(), name);
    const record = readJson(file);
    if (record && record.status !== "running")
      finished.push({ record, file, age: ageOf(file) });
  }
  return finished.sort((a, b) => a.age - b.age).slice(keep);
}
async function pruneRuns() {
  await sweepWorktrees();
  await removeRuns(finishedBeyond(RUN_FILE_RE, KEEP_RUNS).map(({ record }) => record));
  for (const { file } of finishedBeyond(SWARM_FILE_RE, KEEP_SWARMS)) {
    fs8.rmSync(file, { force: true });
  }
}

// lib/run-errors.mjs
var REASON_CHARS = 300;
var RESET_PHRASE = /\b(?:try again|retry|resets?|available again)\b(?:[^.;(){}"]|\.(?=\d))*\d(?:[^.;(){}"]|\.(?=\d)|\((?:UTC|GMT|[A-Z][A-Za-z_]+\/[A-Za-z_/]+)\))*/i;
function unwrapError(message) {
  const text = String(message || "").replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ").trim();
  const body = /"message"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(text)?.[1].replace(/\\(.)/g, "$1") || text;
  return body.replace(/^Retry budget exhausted after \d+ \w+:\s*/i, "").replace(/^Request failed:\s*/i, "").replace(/^(?:HTTP\s*)?\d{3}\b[\s:,-]*/i, "").replace(/\s*\(type=[^)]*\)/g, "").replace(/[\s;,]*retry-after(?:-ms)?\s*[:=]\s*[\d.]+/gi, "").trim();
}
function describeWait(message) {
  const now = Date.now();
  const reset = parseLimitReset(message, now);
  if (!reset)
    return "";
  const minutes = Math.max(1, Math.round((reset - now) / 6e4));
  if (minutes < 60)
    return `try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.round(minutes / 60);
  return `try again in ${hours} ${hours === 1 ? "hour" : "hours"}`;
}
function shortError(message) {
  const text = unwrapError(message);
  return text.length > REASON_CHARS ? `${text.slice(0, REASON_CHARS - 1)}\u2026` : text || "The agent failed without giving a reason.";
}
function plainError(message) {
  if (!isLimitError(message))
    return shortError(message);
  const text = unwrapError(message);
  const kind = /usage|quota|credit|spending|exhausted|out of tokens/i.test(text) ? "Usage limit reached" : "Rate limit reached";
  const phrase = RESET_PHRASE.exec(text)?.[0].trim() || describeWait(message);
  return phrase ? `${kind}, ${phrase[0].toLowerCase()}${phrase.slice(1)}.` : `${kind}.`;
}
export {
  BUILTIN_CATEGORY_TO_AGENT,
  EXTRA_CATEGORY_TO_AGENT,
  HEARTBEAT_MS,
  NO_REPLY_MESSAGE,
  PROJECT_ID_RE,
  RUN_FILE_RE,
  SPECIALIST_SPECS,
  STORED_PROMPT_CHARS,
  SWARM_FILE_RE,
  THINK_MAP,
  activeLimits,
  agentNameForCategory,
  agentRecordFile,
  applyWorktree,
  buildRouteHealth,
  categoryForAgent,
  clearLimited,
  createWorktree,
  defaultVaultsRoot,
  discardWorktree,
  dropWorktree,
  expandHome,
  findProgram,
  findProjectRoot,
  finishControl,
  finishWorktree,
  hasActiveSession,
  hasFreshHeartbeat,
  hasKeptCopy,
  hasPendingWork,
  hashText,
  indexSessions,
  isAgentProcess,
  isLimitError,
  isNeutralDir,
  isPidAlive,
  keepCopy,
  killTree,
  lastSignOfLife,
  limitFor,
  listWorktreeIds,
  mapProviderToOmp,
  markLimited,
  mayStillWrite,
  mcpIdOf,
  normalizeVaultConfig,
  normalizeWorkspacePath,
  noteReach,
  notesForRoute,
  ompAgentDir,
  ompMcpPath,
  ompServerName,
  orderCandidates,
  ownsAgentFile,
  parseJsonState,
  parseLimitReset,
  patchFile,
  pause,
  plainError,
  programCommand,
  projectIdForRoot,
  projectVaultDir,
  promptFile,
  pruneRuns,
  quotaLimits,
  readJson,
  readJsonState,
  readOmpServerNames,
  readOmpServers,
  readPrompt,
  readSettled,
  readText,
  readWorktree,
  recordFile,
  registerFolder,
  registerProjectVault,
  removeRuns,
  renameWhenFree,
  renderNotes,
  replaceQuotaLimits,
  resolveProject,
  resolveVaultsRoot,
  routeCandidates,
  routeSelector,
  routedCategory,
  runLiveness,
  runsDir,
  savePrompt,
  sendControl,
  sessionIdOfFile,
  sessionIdsOf,
  sessionsDir,
  shortError,
  slugifyProject,
  stateDir,
  sweepWorktrees,
  systemProgram,
  systemPromptFile,
  takeControls,
  thinkingLevel,
  updateSharedFile,
  withLock,
  worktreeSummary,
  writeFileAtomic,
  writeJsonAtomic,
  writeTextIfChanged
};
