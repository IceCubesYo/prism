import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expandHome, hashText, readJsonState, readText, stateDir, withLock, writeJsonAtomic } from "./files.mjs";

export const PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const ROOT_SEARCH_DEPTH = 24;

export function slugifyProject(name) {
    const slug = String(name ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-_]+|[-_]+$/g, "").slice(0, 48).replace(/[-_]+$/, "");
    return slug || "general";
}

export function normalizeWorkspacePath(value) {
    if (typeof value !== "string" || !value.trim())
        return "";

    const normalized = path.resolve(expandHome(value)).replace(/\\/g, "/").replace(/\/+$/, "") || "/";
    return process.platform === "win32" || process.platform === "darwin" ? normalized.toLowerCase() : normalized;
}

export function defaultVaultsRoot() {
    return process.env.AI_ORCHESTRATOR_VAULTS_ROOT ? path.resolve(process.env.AI_ORCHESTRATOR_VAULTS_ROOT) : path.join(stateDir(), "vaults");
}

export function resolveVaultsRoot(cfg) {
    const custom = expandHome(typeof cfg?.vault?.rootPath === "string" ? cfg.vault.rootPath : "");
    return custom ? path.resolve(custom) : defaultVaultsRoot();
}

export function projectVaultDir(cfg, projectId) {
    const custom = cfg?.vault?.projects?.[projectId]?.path;
    return typeof custom === "string" && custom.trim() ? path.resolve(expandHome(custom)) : path.join(resolveVaultsRoot(cfg), projectId);
}

export function isNeutralDir(dir) {
    const wanted = normalizeWorkspacePath(dir);
    if (!wanted)
        return true;

    const driveRoot = normalizeWorkspacePath(path.parse(path.resolve(expandHome(dir))).root);
    return wanted === normalizeWorkspacePath(os.homedir()) || wanted === driveRoot || /\/windows\/system32(\/|$)/.test(wanted);
}

function repositoryRoot(dir) {
    const marker = path.join(dir, ".git");
    let stat;
    try {
        stat = fs.statSync(marker);
    } catch {
        return "";
    }

    if (stat.isDirectory())
        return dir;

    const target = /^gitdir:\s*(.+)$/m.exec(readText(marker))?.[1]?.trim();
    const linked = target ? /^(.+)[\\/]\.git[\\/]worktrees[\\/][^\\/]+[\\/]?$/.exec(path.resolve(dir, target)) : null;
    return linked && fs.existsSync(linked[1]) ? linked[1] : dir;
}

export function findProjectRoot(dir) {
    const start = path.resolve(expandHome(dir));
    let current = start;
    for (let depth = 0; depth < ROOT_SEARCH_DEPTH && !isNeutralDir(current); depth++) {
        const root = repositoryRoot(current);
        if (root)
            return { root, isRepo: true };

        current = path.dirname(current);
    }

    return { root: start, isRepo: false };
}

function registeredProjects(cfg) {
    const projects = cfg?.vault?.projects && typeof cfg.vault.projects === "object" ? cfg.vault.projects : {};
    return Object.entries(projects).filter(([, project]) => project && typeof project === "object").map(([id, project]) => ({ id, name: String(project.name || id), workspacePath: String(project.workspacePath || "") }));
}

export function projectIdForRoot(cfg, root) {
    const base = slugifyProject(path.basename(root));
    const wanted = normalizeWorkspacePath(root);
    const owner = registeredProjects(cfg).find((project) => project.id === base)?.workspacePath || "";
    if (base !== "general" && (!owner || normalizeWorkspacePath(owner) === wanted))
        return base;

    return `${base.slice(0, 41)}-${hashText(wanted).slice(0, 6)}`;
}

export function resolveProject(cfg, cwd) {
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

    return describe({ id: projectIdForRoot(cfg, root), name: path.basename(root) || "project", workspacePath: root }, false);
}

export function normalizeVaultConfig(vault) {
    const source = vault && typeof vault === "object" ? vault : {};
    const textOf = (value) => (typeof value === "string" ? value.trim() : "");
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

export function registerProjectVault(cfg, { id = "", name = "", workspacePath = "", path: vaultPath = "", setActive = true }) {
    cfg.vault = normalizeVaultConfig(cfg.vault);
    const { projects } = cfg.vault;
    const [wantedId, wantedName, workspace, folder] = [id, name, workspacePath, vaultPath].map((value) => String(value ?? "").trim());
    const asked = slugifyProject(wantedId || wantedName || path.basename(workspace));
    const taken = projects[asked];
    const sameWorkspace = workspace ? Object.values(projects).find((project) => normalizeWorkspacePath(project.workspacePath) === normalizeWorkspacePath(workspace)) : null;
    const canReuse = taken && wantedId && (!workspace || !taken.workspacePath);
    let project = sameWorkspace || (canReuse ? taken : null);
    if (!project) {
        const free = freeProjectId(projects, taken && workspace ? projectIdForRoot(cfg, workspace) : asked);
        project = { id: free, name: path.basename(workspace) || free, workspacePath: "", path: "", lastOpenedAt: "" };
        projects[free] = project;
    }

    project.workspacePath ||= workspace;
    project.name = wantedName || project.name;
    project.path = folder || project.path;
    project.lastOpenedAt = new Date().toISOString();
    if (setActive)
        cfg.vault.activeProject = project.id;

    return project;
}

export function registerFolder(cwd) {
    const file = path.join(stateDir(), "config.json");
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
