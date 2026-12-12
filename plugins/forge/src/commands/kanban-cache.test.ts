import { describe, expect, it } from "bun:test";
import { KANBAN_CACHE_TYPE, describeAge, readSnapshot } from "./kanban-cache";
import type { KanbanModel } from "./kanban-model";

const model: KanbanModel = { repo: "acme/app", sections: [], milestone: null, idle: true };

function entry(repo: string, savedAt: number, overrides: Record<string, unknown> = {}): unknown {
  return {
    type: "custom",
    customType: KANBAN_CACHE_TYPE,
    data: { repo, model, savedAt, ...overrides },
  };
}

describe("readSnapshot", () => {
  it("returns the newest snapshot for the repo", () => {
    const found = readSnapshot([entry("acme/app", 10), entry("acme/app", 30), entry("acme/app", 20)], "acme/app");
    expect(found?.savedAt).toBe(30);
  });

  it("ignores other repos and unrelated entries", () => {
    const found = readSnapshot([entry("other/app", 30), { type: "custom", customType: "x", data: {} }], "acme/app");
    expect(found).toBeNull();
  });

  it("skips malformed snapshots", () => {
    const bad = [
      entry("acme/app", 1, { savedAt: "yesterday" }),
      entry("acme/app", 2, { model: { sections: "nope" } }),
      entry("acme/app", 3, { repo: 7 }),
      null,
      "text",
    ];
    expect(readSnapshot(bad, "acme/app")).toBeNull();
  });
});

describe("describeAge", () => {
  it("renders seconds, minutes, hours and days", () => {
    expect(describeAge(0, 45_000)).toBe("45s ago");
    expect(describeAge(0, 5 * 60_000)).toBe("5m ago");
    expect(describeAge(0, 3 * 3_600_000)).toBe("3h ago");
    expect(describeAge(0, 2 * 86_400_000)).toBe("2d ago");
  });
});
