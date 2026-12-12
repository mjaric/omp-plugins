/**
 * `/forge` (no arguments) — the interactive kanban board.
 *
 * Opens on the last snapshot saved in this session when there is one, so the
 * board draws at once. Fresh data then loads behind a "syncing" indicator, and
 * no action is forwarded until it lands: board state must never be changed
 * from stale data. Each chosen action runs after the overlay closes and the
 * board reopens on the saved snapshot with another refresh. Refresh (`r`)
 * re-fetches in place. Outside a TUI the model is printed as a plain listing.
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import type { TUI } from "@oh-my-pi/pi-tui";
import type { SingleProjectConfig } from "../config/forge-toml";
import { getBoardState } from "../github/board";
import type { ForgeGitHubClient } from "../github/client";
import { buildForgePlan } from "../loop/plan";
import { resolveForge } from "../loop/resolve";
import { decideIssue, dispatchAndEmit, reviewAndEmit, type ForgeActionResult } from "./actions";
import { loadIssue, openIssueReader } from "./issue-reader";
import { askFromContext } from "../security/ask";
import {
  buildKanbanModel,
  KANBAN_GLYPHS,
  type KanbanItem,
  type KanbanModel,
  type KanbanSectionId,
  type WorkerInfo,
} from "./kanban-model";
import {
  createKanbanView,
  type KanbanAction,
  type KanbanActionKind,
  type KanbanView,
} from "./kanban-view";
import {
  describeAge,
  KANBAN_CACHE_TYPE,
  readSnapshot,
  type KanbanSnapshot,
} from "./kanban-cache";

interface AsyncJobCanceller {
  /** Present at runtime in interactive sessions; absent from the 19.1 typing. */
  cancelAsyncJob?: (id: string) => boolean;
}

interface Target {
  section: KanbanSectionId;
  item: KanbanItem;
}

/** Mutable board state shared by the overlay and the refresh. */
interface BoardState {
  model: KanbanModel;
  snapshot: KanbanSnapshot | null;
  /** Set when the last refresh failed, until the view has shown it. */
  error: string | null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function notifyResult(ctx: ExtensionCommandContext, result: ForgeActionResult): void {
  if (ctx.hasUI) ctx.ui.notify(result.message, result.ok ? "info" : "warning");
}

/** Build the drawn model from fresh plan + board state. */
async function loadModel(
  client: ForgeGitHubClient,
  config: SingleProjectConfig,
  workers: ReadonlyMap<number, WorkerInfo>,
): Promise<KanbanModel> {
  const [plan, state] = await Promise.all([
    buildForgePlan(client, config),
    getBoardState(client, config),
  ]);
  return buildKanbanModel(plan, state, workers);
}

/** Plain-text fallback for hosts without a TUI. */
export function formatKanbanPlain(model: KanbanModel): string {
  const running = model.sections.find((section) => section.id === "inProgress")?.items.length ?? 0;
  const open = model.sections.reduce((total, section) => total + section.items.length, 0);
  const lines = [`Forge \u00B7 ${model.repo} \u2014 ${running} running \u00B7 ${open} open`];
  if (model.milestone !== null) {
    const { name, done, open: openCount } = model.milestone;
    lines.push(`${name}: ${done} done, ${openCount} open`);
  }
  if (model.idle) {
    lines.push("", "Board is idle \u2014 nothing to start, review or decide.");
    return lines.join("\n");
  }
  for (const section of model.sections) {
    lines.push("", `${KANBAN_GLYPHS[section.id]} ${section.heading} (${section.items.length})`);
    for (const item of section.items) {
      lines.push(`  #${item.issue} ${item.title}`);
      if (item.detail !== null) lines.push(`    ${item.detail}`);
      if (item.worker !== null) {
        lines.push(`    worker ${item.worker.agentId} \u00B7 round ${item.worker.round}`);
      }
    }
  }
  return lines.join("\n");
}

function emptyModel(repo: string): KanbanModel {
  return { repo, sections: [], milestone: null, idle: false };
}

function findTarget(model: KanbanModel, issue: number): Target | null {
  for (const section of model.sections) {
    const item = section.items.find((candidate) => candidate.issue === issue);
    if (item !== undefined) return { section: section.id, item };
  }
  return null;
}

function cancelTrackedWorker(ctx: ExtensionCommandContext, agentId: string): boolean {
  // omp 19.1 exposes cancelAsyncJob at runtime but omits it from the context type.
  const extended: AsyncJobCanceller = ctx as unknown as AsyncJobCanceller;
  const cancel = extended.cancelAsyncJob;
  if (typeof cancel !== "function") return false;
  return cancel.call(ctx, agentId);
}

async function cancelWorker(
  ctx: ExtensionCommandContext,
  workers: Map<number, WorkerInfo>,
  issue: number,
): Promise<void> {
  const worker = workers.get(issue);
  if (worker === undefined) {
    if (ctx.hasUI) {
      ctx.ui.notify(
        `forge: no subagent tracked for #${issue} — cancel it from the Agent Hub.`,
        "warning",
      );
    }
    return;
  }
  const confirmed = await ctx.ui.confirm(
    `Cancel worker for #${issue}?`,
    `Stop subagent ${worker.agentId}; the card stays In progress.`,
  );
  if (!confirmed) return;
  if (!cancelTrackedWorker(ctx, worker.agentId)) {
    if (ctx.hasUI) {
      ctx.ui.notify(
        `forge: could not cancel ${worker.agentId} — it may already have finished.`,
        "warning",
      );
    }
    return;
  }
  workers.delete(issue);
  if (ctx.hasUI)
    ctx.ui.notify(`forge: cancel requested for ${worker.agentId} (#${issue}).`, "info");
}

async function decideFromBoard(
  ctx: ExtensionCommandContext,
  client: ForgeGitHubClient,
  config: SingleProjectConfig,
  issue: number,
): Promise<void> {
  const text = await ctx.ui.input(`Decision for #${issue}`, "What was decided?");
  if (text === undefined) return;
  const decision = text.trim();
  if (decision.length === 0) return;
  notifyResult(ctx, await decideIssue(client, config, issue, decision));
}

/** Actions offered on Enter for one item, most useful first. */
export function offeredActions(target: Target): Array<{ label: string; action: KanbanActionKind }> {
  const show = { label: "Show issue", action: "show" as const };
  switch (target.section) {
    case "decisions":
      return [{ label: "Decide…", action: "decide" }, show];
    case "startNow":
      return [{ label: "Start worker", action: "dispatch" }, show];
    case "inProgress": {
      if (target.item.worker === null) return [show];
      return [{ label: "Cancel worker…", action: "cancel" }, show];
    }
    case "review":
      return [{ label: "Run review", action: "review" }, show];
    case "waiting":
      return [show];
  }
}

async function chooseAction(
  ctx: ExtensionCommandContext,
  model: KanbanModel,
  issue: number,
): Promise<KanbanAction | undefined> {
  const target = findTarget(model, issue);
  const offered =
    target === null ? [{ label: "Show issue", action: "show" as const }] : offeredActions(target);
  const picked = await ctx.ui.select(
    `#${issue} — choose next step`,
    offered.map((entry) => ({ value: entry.action, label: entry.label })),
  );
  if (picked === undefined) return undefined;
  const chosen = offered.find((entry) => entry.label === picked);
  return chosen === undefined ? undefined : { action: chosen.action, issue };
}

async function performAction(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  client: ForgeGitHubClient,
  config: SingleProjectConfig,
  workers: Map<number, WorkerInfo>,
  model: KanbanModel,
  action: KanbanAction,
): Promise<boolean> {
  switch (action.action) {
    case "dispatch":
      notifyResult(ctx, await dispatchAndEmit(pi, ctx, client, config, action.issue));
      // The worker contract starts a turn; the board must not hold the session.
      return false;
    case "review":
      notifyResult(ctx, await reviewAndEmit(pi, ctx, client, config, action.issue));
      // The reviewer contract starts a turn; the board must not hold the session.
      return false;
    case "decide":
      await decideFromBoard(ctx, client, config, action.issue);
      return true;
    case "cancel":
      await cancelWorker(ctx, workers, action.issue);
      return true;
    case "show": {
      if (ctx.hasUI) ctx.ui.notify(`forge: loading #${action.issue}…`, "info");
      const content = await loadIssue(
        client,
        config,
        action.issue,
        askFromContext(ctx, (m) => pi.logger.warn(`[forge] ${m}`)),
      );
      await openIssueReader(ctx, content);
      return true;
    }
  }
}

/** One refresh; the view shows the syncing state until the data lands. */
async function refreshModel(
  view: KanbanView,
  tui: TUI,
  state: BoardState,
  load: () => Promise<KanbanModel>,
  isClosed: () => boolean,
  save: (snapshot: KanbanSnapshot) => void,
): Promise<void> {
  const note = state.snapshot === null ? "No saved board yet." : `Saved ${describeAge(state.snapshot.savedAt, Date.now())}`;
  view.setSyncState("syncing", note);
  tui.requestRender();
  try {
    const model = await load();
    state.model = model;
    state.snapshot = { repo: model.repo, model, savedAt: Date.now() };
    save(state.snapshot);
  } catch (error) {
    state.error = `Sync failed: ${errorMessage(error)}`;
  }
  // After Esc the overlay is gone; a late repaint would draw over the transcript.
  if (isClosed()) return;
  if (state.error === null) {
    view.setModel(state.model);
    view.setSyncState("idle");
  } else {
    view.setSyncState("failed", state.error);
    state.error = null;
  }
  tui.requestRender();
}

/**
 * Open the kanban board. Returns when the user closes the overlay (Esc).
 */
export async function openKanban(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  workers: Map<number, WorkerInfo> = new Map(),
): Promise<void> {
  const resolved = resolveForge(ctx.cwd);
  if (resolved.ok === false) {
    if (ctx.hasUI) ctx.ui.notify(`forge: ${resolved.error}`, "error");
    return;
  }
  const { client, config } = resolved;
  const load = (): Promise<KanbanModel> => loadModel(client, config, workers);

  if (ctx.mode !== "tui") {
    let model: KanbanModel;
    try {
      model = await load();
    } catch (error) {
      if (ctx.hasUI) ctx.ui.notify(`forge: ${errorMessage(error)}`, "error");
      return;
    }
    if (ctx.hasUI) ctx.ui.notify(formatKanbanPlain(model), "info");
    return;
  }

  const saved = readSnapshot(ctx.sessionManager.getBranch(), config.repo);
  const state: BoardState = { model: saved?.model ?? emptyModel(config.repo), snapshot: saved, error: null };
  let pending: Promise<void> | null = null;
  let closed = false;
  const isClosed = (): boolean => closed;
  const save = (snapshot: KanbanSnapshot): void => pi.appendEntry(KANBAN_CACHE_TYPE, snapshot);

  for (;;) {
    const action = await ctx.ui.custom<KanbanAction | undefined>(
      (tui, theme, _keybindings, done) => {
        const view = createKanbanView(state.model, theme, {
          onAction: (next) => {
            if (pending === null) done(next);
          },
          onClose: () => {
            closed = true;
            done(undefined);
          },
          onRefresh: () => {
            if (pending !== null || closed) return;
            pending = refreshModel(view, tui, state, load, isClosed, save).finally(() => {
              pending = null;
            });
          },
        });
        pending = refreshModel(view, tui, state, load, isClosed, save).finally(() => {
          pending = null;
        });
        return view;
      },
      { overlay: true },
    );
    if (action === undefined) return;

    let chosen: KanbanAction | undefined;
    try {
      chosen = await chooseAction(ctx, state.model, action.issue);
    } catch (error) {
      if (ctx.hasUI) ctx.ui.notify(`forge: ${errorMessage(error)}`, "error");
      return;
    }
    if (chosen === undefined) continue;
    try {
      const keepOpen = await performAction(pi, ctx, client, config, workers, state.model, chosen);
      if (!keepOpen) return;
    } catch (error) {
      if (ctx.hasUI) ctx.ui.notify(`forge: ${errorMessage(error)}`, "error");
      return;
    }
  }
}
