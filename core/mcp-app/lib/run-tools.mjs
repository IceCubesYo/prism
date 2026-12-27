import path from "node:path";
import { z } from "zod";
import { THINK_MAP } from "./agents.mjs";
import { expandHome } from "./files.mjs";
import { normalizeWorkspacePath, slugifyProject } from "./projects.mjs";
import { applyRun, clearFinishedRuns, discardRun, emptyRuns, getRunDetail, launchWorkerRun, listRuns, messageRun, retryRun, stopRun, stopSwarm } from "./runs.mjs";
import { loadConfig } from "./store.mjs";
import { resolveProjectVault } from "./vault.mjs";

export function registerRunTools(server, { resolveScopedContext, ok, bad, guarded, guardedUser, UserError, BOTH, PLUGIN_ROOT, providerArg }) {
  const NO_PROJECT_MSG = 'No project linked to this conversation yet.';
  /** Project id this call is scoped to, or null when the conversation is not linked to any project. */
  const scopedProjectId = (scope) => {
    if (scope.unlinkedConversation) return null;
    const cfg = loadConfig();
    if (scope.projectHint) {
      const h = String(scope.projectHint).trim();
      const matched = resolveProjectVault(cfg, h);
      const normH = normalizeWorkspacePath(h);
      const isHit = matched.id.toLowerCase() === h.toLowerCase()
        || matched.name.toLowerCase() === h.toLowerCase()
        || (matched.workspacePath && normalizeWorkspacePath(matched.workspacePath) === normH);
      return isHit ? matched.id : slugifyProject(path.basename(h));
    }
    return resolveProjectVault(cfg).id;
  };
  const registerRunAction = (name, { title, description, inputSchema, destructive = false }, action) => {
    server.registerTool(name, { title, description, inputSchema: { id: z.string(), project: z.string().optional(), ...inputSchema }, annotations: { destructiveHint: destructive }, _meta: BOTH }, guardedUser(async (args, extra) => {
        const scope = resolveScopedContext(extra, args.project);
        if (scope.unlinkedConversation)
            bad(NO_PROJECT_MSG);

        const project = scopedProjectId(scope);
        let outcome;
        try {
            outcome = await action(args, project);
        } catch (error) {
            bad(error.message);
        }

        const { message, ...run } = outcome;
        const runs = listRuns({ project, limit: 60 });
        return ok(message, { ...runs, result: { ok: true, message, run } });
    }));
  };
  const runsResult = (pid, message, extra = {}) => { const r = listRuns({ project: pid, limit: 60 }); return ok(`${message} (${r.activeCount} running, ${r.counts.all} total)`, { ...r, result: { ok: true, message, ...extra } }); };

  server.registerTool('ai_hub_get_runs', {
    title: 'Live agent runs',
    description: 'List this project\'s live and recent worker runs and swarm batches (running first, then newest). Compact summaries; use ai_hub_get_run_detail for full steps/output.',
    inputSchema: { project: z.string().optional(), status: z.enum(['all', 'running', 'ok', 'failed']).optional(), limit: z.number().int().min(1).max(500).optional() },
    annotations: { readOnlyHint: true },
    _meta: BOTH,
  }, guarded(async (a, extra) => {
    const scope = resolveScopedContext(extra, a.project);
    if (scope.unlinkedConversation) return ok(NO_PROJECT_MSG, emptyRuns());
    const r = listRuns({ project: scopedProjectId(scope), status: a.status, limit: a.limit });
    return ok(`${r.activeCount} running, ${r.counts.all} runs, ${r.counts.swarms} swarm(s).`, r);
  }));

  server.registerTool('ai_hub_get_run_detail', {
    title: 'Run detail',
    description: 'Full detail of one worker run in this project: prompt, all steps and output tail.',
    inputSchema: { id: z.string(), project: z.string().optional() },
    annotations: { readOnlyHint: true },
    _meta: BOTH,
  }, guardedUser(async (a, extra) => {
    const scope = resolveScopedContext(extra, a.project);
    if (scope.unlinkedConversation) bad(NO_PROJECT_MSG);
    let run;
    try { run = getRunDetail(a.id, { project: scopedProjectId(scope) }); } catch (e) { bad(e.message); }
    return ok(`Run ${run.id}: ${run.status}${run.currentAction ? ` — ${run.currentAction}` : ''}`, { run });
  }));

  server.registerTool('ai_hub_stop_run', {
    title: 'Stop run / swarm',
    description: 'Stop one running worker (id) or a whole swarm batch (swarmId) of this project and all its running members.',
    inputSchema: { id: z.string().optional(), swarmId: z.string().optional(), project: z.string().optional() },
    annotations: { destructiveHint: true },
    _meta: BOTH,
  }, guardedUser(async (a, extra) => {
    const { id, swarmId } = a;
    const scope = resolveScopedContext(extra, a.project);
    if (scope.unlinkedConversation) bad(NO_PROJECT_MSG);
    if (!id && !swarmId) bad('Provide id or swarmId.');
    const pid = scopedProjectId(scope);
    try {
      if (swarmId) { const r = await stopSwarm(swarmId, { project: pid }); return runsResult(pid, `Stopped ${r.stoppedCount} running ${r.stoppedCount === 1 ? 'agent' : 'agents'}.`, r); }
      const { message, ...run } = await stopRun(id, { project: pid });
      return runsResult(pid, message, { run });
    } catch (e) { if (e instanceof UserError) throw e; bad(e.message); }
  }));

  server.registerTool('ai_hub_clear_runs', {
    title: 'Clear finished runs',
    description: 'Delete this project\'s finished run and swarm records. Runs with changes that were not applied or discarded are kept.',
    inputSchema: { project: z.string().optional() },
    annotations: { destructiveHint: true },
    _meta: BOTH,
  }, guarded(async (a, extra) => {
    const scope = resolveScopedContext(extra, a.project);
    if (scope.unlinkedConversation) return ok(NO_PROJECT_MSG, { ...emptyRuns(), result: { ok: true, message: NO_PROJECT_MSG } });
    const pid = scopedProjectId(scope);
    const r = await clearFinishedRuns({ project: pid });
    const countRuns = (count) => (count === 1 ? '1 run' : `${count} runs`);
    const held = r.heldFolders.length;
    const unapplied = r.keptRuns - held;
    const reasons = [unapplied ? `${countRuns(unapplied)} with changes you have not applied or discarded` : '', held ? `${countRuns(held)} because a program still uses the isolated copy (${r.heldFolders[0]}); close it and clear again` : ''].filter(Boolean);
    const kept = reasons.length ? ` Kept ${reasons.join(', and ')}.` : '';
    return runsResult(pid, `Cleared ${r.removedRuns} run(s) and ${r.removedSwarms} swarm(s).${kept}`, r);
  }));

  server.registerTool('ai_hub_launch_run', {
    title: 'Launch worker run',
    description: 'Launch a detached worker run in the background; it appears live in this project\'s Swarm tab. With worktree the worker edits an isolated copy of the git repository, and its changes wait to be applied or discarded.',
    inputSchema: {
      prompt: z.string().min(1), category: z.string().optional(), provider: providerArg.optional(), profile: z.string().optional(), model: z.string().optional(),
      effort: z.enum(['fast', 'balanced', 'deep']).optional(), cwd: z.string().optional(), project: z.string().optional(), taskId: z.string().optional(),
      mcps: z.array(z.string()).optional(), vaultNote: z.string().optional(), worktree: z.boolean().optional(),
    },
    _meta: BOTH,
  }, guardedUser(async (a, extra) => {
    const scope = resolveScopedContext(extra, a.project);
    if (scope.unlinkedConversation && !a.project) bad('No project linked to this conversation yet. Link or initialize the project\'s Vault first (or pass `project`).');
    const cfg = loadConfig();
    let proj;
    try { proj = resolveProjectVault(cfg, scope.projectHint); } catch (e) { bad(e.message); }
    let r;
    try { r = launchWorkerRun(PLUGIN_ROOT, { ...a, project: proj.id, cwd: expandHome(a.cwd || proj.workspacePath || '') || undefined }); } catch (e) { bad(e.message); }
    return ok(`Launched ${r.runId} (pid ${r.pid}).`, { ...listRuns({ project: proj.id, limit: 60 }), runId: r.runId, pid: r.pid });
  }));

  registerRunAction('ai_hub_message_run', {
    title: 'Message a running agent',
    description: 'Send a message to a running agent. It reads the message before its next step.',
    inputSchema: { text: z.string().min(1) },
  }, ({ id, text }, project) => messageRun(id, text, { project }));

  registerRunAction('ai_hub_retry_run', {
    title: 'Retry a run',
    description: 'Start a finished run again as a background worker with its full original prompt, category, effort, folder and MCPs. Each can be changed.',
    inputSchema: { prompt: z.string().optional(), category: z.string().optional(), effort: z.enum(Object.keys(THINK_MAP)).optional(), worktree: z.boolean().optional() },
  }, async ({ id, prompt, category, effort, worktree }, project) => {
    const started = await retryRun(PLUGIN_ROOT, id, { project, prompt, category, effort, worktree });
    return { id: started.runId, ...started, message: `Started ${started.runId}.` };
  });

  registerRunAction('ai_hub_apply_run', {
    title: 'Apply the changes of a run',
    description: 'Apply the changes a run made in its isolated copy to the checkout, without staging. Either every file is applied or none.',
    destructive: true,
  }, ({ id }, project) => applyRun(id, { project }));

  registerRunAction('ai_hub_discard_run', {
    title: 'Discard the changes of a run',
    description: 'Delete the changes a run made in its isolated copy.',
    destructive: true,
  }, ({ id }, project) => discardRun(id, { project }));
}
