/**
 * Kanban view model — the data the interactive board draws.
 *
 * Built from a ForgePlan plus board state so the view stays a pure function of
 * its input: no GitHub calls, no UI. Sections are ordered by who acts next —
 * decisions only a person can make first, then work agents can start, then
 * work in flight, then reviews, then everything waiting.
 */

import type { BoardItem } from "../github/board";
import type { ForgePlan } from "../loop/plan";

/** A subagent working on one issue, as shown in the In progress section. */
export interface WorkerInfo {
  agentId: string;
  /** 1-based: how many times a worker has been spawned for this issue. */
  round: number;
}

export type KanbanSectionId = "decisions" | "startNow" | "inProgress" | "review" | "waiting";

export interface KanbanItem {
  issue: number;
  title: string;
  /** Optional second line: blockers, PR, CI, slice. */
  detail: string | null;
  worker: WorkerInfo | null;
}

export interface KanbanSection {
  id: KanbanSectionId;
  heading: string;
  items: KanbanItem[];
}

export interface MilestoneBar {
  name: string;
  done: number;
  open: number;
}

export interface KanbanModel {
  repo: string;
  sections: KanbanSection[];
  milestone: MilestoneBar | null;
  /** True when nothing is actionable and nothing is in flight. */
  idle: boolean;
}

const GLYPHS: Record<KanbanSectionId, string> = {
  decisions: "\u26D4", // ⛔
  startNow: "\u25D0", // ◐
  inProgress: "\u25B6", // ▶
  review: "\u25C7", // ◇
  waiting: "\u25CB", // ○
};

const HEADING_ORDER: ReadonlyArray<readonly [KanbanSectionId, string]> = [
  ["decisions", "Needs you"],
  ["startNow", "Start now"],
  ["inProgress", "In progress"],
  ["review", "Review"],
  ["waiting", "Waiting"],
];

export const KANBAN_GLYPHS: Readonly<Record<KanbanSectionId, string>> = GLYPHS;

function item(
  issue: number,
  title: string,
  detail: string | null = null,
  worker: WorkerInfo | null = null,
): KanbanItem {
  return { issue, title, detail, worker };
}

function blockedDetail(openBlockers: number[]): string | null {
  return openBlockers.length === 0
    ? null
    : `blocked by ${openBlockers.map((n) => `#${n}`).join(", ")}`;
}

function waitingItems(plan: ForgePlan): KanbanItem[] {
  const blocked = plan.blocked.map((b) => item(b.issue, b.title, blockedDetail(b.openBlockers)));
  const notReady = plan.notReady.map((n) =>
    item(n.issue, n.title, `missing ${n.missing.join(", ")}`),
  );
  const promotable = plan.promotable.map((p) => item(p.issue, p.title, "ready after sync"));
  return [...blocked, ...notReady, ...promotable];
}

/**
 * Build the kanban model. In-progress issues come from `plan.inProgress`
 * (issue numbers); titles fall back to board state.
 */
export function buildKanbanModel(
  plan: ForgePlan,
  state: { items: BoardItem[] },
  workers: ReadonlyMap<number, WorkerInfo>,
): KanbanModel {
  const titleOf = new Map(state.items.map((i) => [i.issueNumber, i.title]));

  const inProgress = plan.inProgress.map((issue) =>
    item(issue, titleOf.get(issue) ?? `Issue #${issue}`, null, workers.get(issue) ?? null),
  );

  const sections: KanbanSection[] = HEADING_ORDER.map(([id, heading]) => {
    switch (id) {
      case "decisions":
        return { id, heading, items: plan.needsDecision.map((d) => item(d.issue, d.title)) };
      case "startNow":
        return {
          id,
          heading,
          items: plan.dispatchable.map((d) => item(d.issue, d.title, d.milestone)),
        };
      case "inProgress":
        return { id, heading, items: inProgress };
      case "review":
        return { id, heading, items: reviewItems(plan) };
      case "waiting":
        return { id, heading, items: waitingItems(plan) };
    }
  });

  const active = plan.milestones.find((m) => !m.complete) ?? null;
  return {
    repo: plan.repo,
    sections: sections.filter((s) => s.items.length > 0),
    milestone: active === null ? null : { name: active.name, done: active.done, open: active.open },
    idle: plan.idle,
  };
}

function reviewItems(plan: ForgePlan): KanbanItem[] {
  const reviewed = plan.reviewable.map((r) =>
    item(r.issue, r.title, `PR #${r.pr} \u00B7 CI ${r.ci === "pass" ? "\u2714" : r.ci}`),
  );
  const rework = plan.rework.map((r) =>
    item(r.issue, r.title, `PR #${r.pr} \u00B7 changes requested`),
  );
  const syncable = plan.syncable.map((s) =>
    item(s.issue, s.title, `PR #${s.pr} \u00B7 CI ${s.ci} \u00B7 awaiting sync`),
  );
  return [...reviewed, ...rework, ...syncable];
}
