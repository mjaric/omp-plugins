import { describe, expect, it } from "bun:test";
import { issueNumberFromTask, recordTaskResults } from "./workers";
import type { WorkerInfo } from "../commands/kanban-model";

describe("issueNumberFromTask", () => {
  it("finds the issue named once, even when repeated", () => {
    expect(issueNumberFromTask("Implement issue #12 in repo acme/app. Fixes #12.")).toBe(12);
  });

  it("returns null when no issue is named", () => {
    expect(issueNumberFromTask("Review the diff and report findings")).toBeNull();
  });

  it("returns null when several different issues are named", () => {
    expect(issueNumberFromTask("Rework #3 after the review of #4")).toBeNull();
  });

  it("does not treat a bare hash as an issue", () => {
    expect(issueNumberFromTask("fix # heading")).toBeNull();
  });
});

describe("recordTaskResults", () => {
  it("records the agent id and round for a single-issue task", () => {
    const workers = new Map<number, WorkerInfo>();
    const recorded = recordTaskResults(workers, {
      results: [
        { id: "worker-1", agent: "task", task: "Implement issue #7. Fixes #7." },
        { id: "review-1", agent: "reviewer", task: "Review the diff and report findings" },
      ],
    });
    expect(recorded).toBe(1);
    expect(workers.get(7)).toEqual({ agentId: "worker-1", round: 1 });
    expect(workers.size).toBe(1);
  });

  it("increments the round on a re-spawn and ignores malformed details", () => {
    const workers = new Map<number, WorkerInfo>();
    workers.set(7, { agentId: "worker-1", round: 1 });
    recordTaskResults(workers, {
      results: [{ id: "worker-2", task: "Take another run at #7" }],
    });
    recordTaskResults(workers, null);
    recordTaskResults(workers, { results: [{ id: 42, task: "#7" }] });
    expect(workers.get(7)).toEqual({ agentId: "worker-2", round: 2 });
  });
});
