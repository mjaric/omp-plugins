import { describe, expect, it } from "bun:test";
import type { KanbanAction } from "./kanban-view";
import { createKanbanView } from "./kanban-view";
import type { KanbanItem, KanbanModel, KanbanSection } from "./kanban-model";
import type { Theme, ThemeColor } from "@oh-my-pi/pi-tui";

function fakeTheme(): Theme {
  return {
    fg: (_color: ThemeColor, text: string) => text,
    bold: (text: string) => text,
  } as unknown as Theme;
}

function item(issue: number, title: string, worker: KanbanItem["worker"] = null): KanbanItem {
  return { issue, title, detail: null, worker };
}

function section(id: KanbanSection["id"], heading: string, items: KanbanItem[]): KanbanSection {
  return { id, heading, items };
}

function board(sections: KanbanSection[], overrides: Partial<KanbanModel> = {}): KanbanModel {
  return { repo: "acme/app", sections, milestone: null, idle: false, ...overrides };
}

const cursorRow = (rows: string[]): string | undefined =>
  rows.find((row) => row.includes("\u203A"));

describe("createKanbanView", () => {
  it("draws sections in model order, omitting none the model dropped", () => {
    const model = board([
      section("decisions", "Needs you", [item(1, "pick storage")]),
      section("startNow", "Start now", [item(2, "wire auth")]),
      section("review", "Review", [item(3, "ship parser")]),
    ]);
    const view = createKanbanView(model, fakeTheme(), { onAction: () => {}, onRefresh: () => {}, onClose: () => {} });
    const rows = view.render(80).join("\n");

    expect(rows).not.toContain("In progress");
    expect(rows).not.toContain("Waiting");
    expect(rows.indexOf("Needs you")).toBeLessThan(rows.indexOf("Start now"));
    expect(rows.indexOf("Start now")).toBeLessThan(rows.indexOf("Review"));
  });

  it("moves the cursor with arrows and wraps at both ends", () => {
    const model = board([
      section("startNow", "Start now", [item(1, "one"), item(2, "two"), item(3, "three")]),
    ]);
    const view = createKanbanView(model, fakeTheme(), { onAction: () => {}, onRefresh: () => {}, onClose: () => {} });

    expect(cursorRow(view.render(80))).toContain("#1");
    view.handleInput("\u001b[B");
    expect(cursorRow(view.render(80))).toContain("#2");
    view.handleInput("down");
    expect(cursorRow(view.render(80))).toContain("#3");
    view.handleInput("j");
    expect(cursorRow(view.render(80))).toContain("#1");
    view.handleInput("\u001b[A");
    expect(cursorRow(view.render(80))).toContain("#3");
    view.handleInput("k");
    expect(cursorRow(view.render(80))).toContain("#2");
  });

  it("maps Enter to the primary action of each section", () => {
    const actions: KanbanAction[] = [];
    const model = board([
      section("decisions", "Needs you", [item(11, "decide me")]),
      section("startNow", "Start now", [item(12, "start me")]),
      section("inProgress", "In progress", [item(13, "running")]),
      section("review", "Review", [item(14, "review me")]),
      section("waiting", "Waiting", [item(15, "blocked")]),
    ]);
    const view = createKanbanView(model, fakeTheme(), {
      onAction: (action) => actions.push(action),
      onRefresh: () => {},
      onClose: () => {},
    });

    for (let step = 0; step < 5; step += 1) {
      view.handleInput("\r");
      view.handleInput("\u001b[B");
    }

    expect(actions).toEqual([
      { action: "decide", issue: 11 },
      { action: "dispatch", issue: 12 },
      { action: "show", issue: 13 },
      { action: "review", issue: 14 },
      { action: "show", issue: 15 },
    ]);
  });

  it("emits cancel only for an item with a tracked worker", () => {
    const actions: KanbanAction[] = [];
    const model = board([
      section("inProgress", "In progress", [
        item(21, "no worker"),
        item(22, "has worker", { agentId: "worker-1", round: 1 }),
      ]),
    ]);
    const view = createKanbanView(model, fakeTheme(), {
      onAction: (action) => actions.push(action),
      onRefresh: () => {},
      onClose: () => {},
    });

    view.handleInput("x");
    expect(actions).toEqual([]);
    view.handleInput("\u001b[B");
    view.handleInput("x");
    expect(actions).toEqual([{ action: "cancel", issue: 22 }]);
  });

  it("asks the owner to refresh on r without acting", () => {
    const actions: KanbanAction[] = [];
    let refreshes = 0;
    const model = board([section("startNow", "Start now", [item(1, "one")])]);
    const view = createKanbanView(model, fakeTheme(), {
      onAction: (action) => actions.push(action),
      onClose: () => {},
      onRefresh: () => {
        refreshes += 1;
      },
    });

    view.handleInput("r");
    expect(refreshes).toBe(1);
    expect(actions).toEqual([]);
  });

  it("truncates a long title to the terminal width", () => {
    const longTitle = "a very long issue title that cannot possibly fit into a narrow terminal";
    const model = board([section("startNow", "Start now", [item(1, longTitle)])]);
    const view = createKanbanView(model, fakeTheme(), { onAction: () => {}, onRefresh: () => {}, onClose: () => {} });

    const titleRow = view.render(40).find((row) => row.includes("#1"));
    expect(titleRow).toBeDefined();
    expect(Bun.stringWidth(titleRow ?? "")).toBeLessThanOrEqual(40);
    expect(titleRow).toContain("\u2026");
  });

  it("draws the idle line when the plan is idle", () => {
    const view = createKanbanView(board([], { idle: true }), fakeTheme(), {
      onAction: () => {},
      onRefresh: () => {},
      onClose: () => {},
    });
    const rows = view.render(80).join("\n");
    expect(rows).toContain("Board is idle — nothing to start, review or decide.");
    expect(rows).toContain("esc close");
  });

  it("replaces the drawn model on setModel and clamps the cursor", () => {
    const view = createKanbanView(
      board([section("startNow", "Start now", [item(1, "one"), item(2, "two"), item(3, "three")])]),
      fakeTheme(),
      { onAction: () => {}, onRefresh: () => {}, onClose: () => {} },
    );

    view.handleInput("\u001b[B");
    view.handleInput("\u001b[B");
    view.setModel(board([section("review", "Review", [item(9, "only")])]));

    const rows = view.render(80).join("\n");
    expect(rows).toContain("Review");
    expect(rows).not.toContain("Start now");
    expect(cursorRow(view.render(80))).toContain("#9");
  });
});

describe("escape", () => {
  it("asks the owner to close and takes no action", () => {
    const actions: KanbanAction[] = [];
    let closed = 0;
    const view = createKanbanView(
      board([section("startNow", "Start now", [item(1, "one")])]),
      fakeTheme(),
      { onAction: (action) => actions.push(action), onRefresh: () => {}, onClose: () => { closed += 1; } },
    );
    view.handleInput("\u001b");
    view.handleInput("\u001b[27u");
    expect(closed).toBe(2);
    expect(actions).toEqual([]);
  });
});

describe("sync state", () => {
  const options = () => {
    const actions: KanbanAction[] = [];
    return { actions, onAction: (action: KanbanAction) => actions.push(action), onRefresh: () => {}, onClose: () => {} };
  };

  it("forwards actions only while idle", () => {
    const opts = options();
    const view = createKanbanView(
      board([section("startNow", "Start now", [item(1, "one")])]),
      fakeTheme(),
      opts,
    );

    view.setSyncState("syncing", "Saved 5m ago");
    view.handleInput("\r");
    expect(opts.actions).toEqual([]);

    view.setSyncState("failed", "Sync failed: offline");
    view.handleInput("\r");
    expect(opts.actions).toEqual([]);

    view.setSyncState("idle");
    view.handleInput("\r");
    expect(opts.actions).toEqual([{ action: "dispatch", issue: 1 }]);
  });

  it("still moves the cursor while syncing and keeps r working", () => {
    const opts = { ...options(), refreshes: 0 };
    const view = createKanbanView(
      board([section("startNow", "Start now", [item(1, "one"), item(2, "two")])]),
      fakeTheme(),
      { onAction: opts.onAction, onRefresh: () => { opts.refreshes += 1; }, onClose: () => {} },
    );
    view.setSyncState("syncing", "Saved 5m ago");

    view.handleInput("\u001b[B");
    view.handleInput("r");

    expect(cursorRow(view.render(80))).toContain("#2");
    expect(opts.refreshes).toBe(1);
  });

  it("shows the syncing indicator, the saved age and a waiting footer", () => {
    const view = createKanbanView(
      board([section("startNow", "Start now", [item(1, "one")])]),
      fakeTheme(),
      options(),
    );
    view.setSyncState("syncing", "Saved 5m ago");
    const rows = view.render(100).join("\n");

    expect(rows).toContain("syncing…");
    expect(rows).toContain("Saved 5m ago");
    expect(rows).toContain("actions wait for fresh data");
    expect(rows).not.toContain("x cancel");
  });

  it("shows a failure hint and offers a retry", () => {
    const view = createKanbanView(
      board([section("startNow", "Start now", [item(1, "one")])]),
      fakeTheme(),
      options(),
    );
    view.setSyncState("failed", "Sync failed: offline");
    const rows = view.render(100).join("\n");

    expect(rows).toContain("sync failed");
    expect(rows).toContain("r retry");
  });

  it("draws a loading line instead of the idle line on an empty first sync", () => {
    const view = createKanbanView(board([], { idle: true }), fakeTheme(), options());
    view.setSyncState("syncing", "No saved board yet.");
    const rows = view.render(80).join("\n");

    expect(rows).toContain("Loading board…");
    expect(rows).not.toContain("Board is idle");
  });
});
