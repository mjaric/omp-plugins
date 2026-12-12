import { describe, expect, it } from "bun:test";
import type { BoardItem, BoardState } from "../github/board";
import type { ForgePlan } from "../loop/plan";
import { buildKanbanModel, type KanbanSectionId, type WorkerInfo } from "./kanban-model";

function plan(overrides: Partial<ForgePlan> = {}): ForgePlan {
  return {
    repo: "acme/app",
    dispatchable: [],
    blocked: [],
    notReady: [],
    promotable: [],
    reviewable: [],
    syncable: [],
    rework: [],
    inProgress: [],
    needsDecision: [],
    milestones: [],
    idle: false,
    ...overrides,
  };
}

function boardItem(issue: number, title: string): BoardItem {
  return {
    itemId: `PVTI_${issue}`,
    issueNumber: issue,
    title,
    state: "OPEN",
    status: "Todo",
    optionId: null,
    role: null,
    slice: null,
    milestone: null,
  };
}

function emptyState(): BoardState {
  return { items: [] };
}

const noWorkers = new Map<number, WorkerInfo>();

describe("buildKanbanModel", () => {
  it("orders sections who-acts-next first and drops empty ones", () => {
    const model = buildKanbanModel(
      plan({
        needsDecision: [{ issue: 1, title: "decide" }],
        dispatchable: [{ issue: 2, title: "start", milestone: null }],
        inProgress: [3],
        reviewable: [{ issue: 4, title: "review", pr: 40, ci: "pass" }],
        rework: [{ issue: 5, title: "rework", pr: 50 }],
        syncable: [{ issue: 7, title: "awaiting sync", pr: 70, ci: "pass" }],
        blocked: [{ issue: 6, title: "blocked", status: "Todo", openBlockers: [1] }],
      }),
      emptyState(),
      noWorkers,
    );

    expect(model.sections.map((s) => s.id)).toEqual<KanbanSectionId[]>([
      "decisions",
      "startNow",
      "inProgress",
      "review",
      "waiting",
    ]);
    expect(model.sections.find((s) => s.id === "review")?.items.map((i) => i.issue)).toEqual([
      4, 5, 7,
    ]);
  });

  it("combines blocked, not-ready and promotable into Waiting", () => {
    const model = buildKanbanModel(
      plan({
        blocked: [{ issue: 10, title: "blocked", status: "Todo", openBlockers: [7, 8] }],
        notReady: [{ issue: 11, title: "unwritten", missing: ["acceptance", "ready-label"] }],
        promotable: [{ issue: 12, title: "promotable" }],
      }),
      emptyState(),
      noWorkers,
    );

    const waiting = model.sections.find((s) => s.id === "waiting");
    expect(waiting?.items.map((i) => i.issue)).toEqual([10, 11, 12]);
    expect(waiting?.items[0]?.detail).toBe("blocked by #7, #8");
    expect(waiting?.items[1]?.detail).toBe("missing acceptance, ready-label");
    expect(waiting?.items[2]?.detail).toBe("ready after sync");
  });

  it("shows the first incomplete milestone and ignores null/complete ones", () => {
    const model = buildKanbanModel(
      plan({
        milestones: [
          { name: "Slice 0", open: 0, done: 3, complete: true },
          { name: "Slice 1", open: 2, done: 5, complete: false },
          { name: "Slice 2", open: 4, done: 0, complete: false },
        ],
      }),
      emptyState(),
      noWorkers,
    );

    expect(model.milestone).toEqual({ name: "Slice 1", done: 5, open: 2 });
  });

  it("has no milestone bar when every milestone is complete", () => {
    const model = buildKanbanModel(
      plan({ milestones: [{ name: "Slice 0", open: 0, done: 3, complete: true }] }),
      emptyState(),
      noWorkers,
    );
    expect(model.milestone).toBeNull();
  });

  it("passes idle through and leaves every section empty", () => {
    const model = buildKanbanModel(plan({ idle: true }), emptyState(), noWorkers);
    expect(model.idle).toBe(true);
    expect(model.sections).toEqual([]);
  });

  it("names in-progress workers and falls back to the board title", () => {
    const workers = new Map<number, WorkerInfo>([[8, { agentId: "worker-8", round: 2 }]]);
    const state: BoardState = {
      items: [boardItem(8, "build the parser")],
    };
    const model = buildKanbanModel(plan({ inProgress: [8, 9] }), state, workers);

    const inProgress = model.sections.find((s) => s.id === "inProgress");
    expect(inProgress?.items).toEqual([
      {
        issue: 8,
        title: "build the parser",
        detail: null,
        worker: { agentId: "worker-8", round: 2 },
      },
      { issue: 9, title: "Issue #9", detail: null, worker: null },
    ]);
  });
});
