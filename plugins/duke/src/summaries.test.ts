import { describe, expect, test } from "bun:test";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { ActivitySummaries, MAX_TRACKED, type ToolActivity } from "./summaries";

interface RecordedEntry {
  entry_id: string;
  revision: number;
  ordinal: number;
  kind: string;
  text: string;
  parent_id: string | null;
  finalized: boolean;
  activity_state: string;
}

interface EmittedFrame {
  v: number;
  type: string;
  session_id: string;
  generation: number;
  entry: RecordedEntry;
}

function makeSummaries() {
  const ordinals = [0, 100, 200, 300, 400, 500, 600];
  let next = 0;
  const s = new ActivitySummaries({
    sessionId: "sess-A",
    generation: 3,
    nextOrdinal: () => ordinals[next++ % ordinals.length]!,
  });
  return s;
}

function record(s: ActivitySummaries, a: ToolActivity): EmittedFrame {
  return s.record(a) as unknown as EmittedFrame;
}

// Canonical IPC event fixture from the daemon repo (BACKEND-SPEC IPC v1).
const IPC_FIXTURE_EVENT = "/Users/mjaric/prj/kadabra-rs/duke/tests/fixtures/ipc/valid/event.json";

describe("ActivitySummaries", () => {
  test("first record emits ordinal from nextOrdinal, revision 1, kind by input, fixed text", () => {
    const s = makeSummaries();
    const frame = record(s, { id: "t1", state: "running", kind: "tool" });
    const entry = frame.entry;
    expect(frame.v).toBe(1);
    expect(frame.type).toBe("event");
    expect(frame.session_id).toBe("sess-A");
    expect(frame.generation).toBe(3);
    expect(entry.entry_id).toBe("sess-A:activity:t1");
    expect(entry.revision).toBe(1);
    expect(entry.ordinal).toBe(0);
    expect(entry.kind).toBe("Tool");
    expect(entry.text).toBe("tool running");
    expect(entry.parent_id).toBeNull();
    expect(entry.finalized).toBe(false);
    expect(entry.activity_state).toBe("running");
  });

  test("second record of same id increments revision and reuses the ordinal", () => {
    const s = makeSummaries();
    s.record({ id: "t1", state: "running", kind: "tool" });
    const frame = record(s, { id: "t1", state: "done", kind: "tool" });
    const entry = frame.entry;
    expect(entry.revision).toBe(2);
    expect(entry.ordinal).toBe(0);
    expect(entry.finalized).toBe(true);
    expect(entry.activity_state).toBe("done");
  });

  test("failed sets finalized true and subagent kind is reported as Subagent", () => {
    const s = makeSummaries();
    s.record({ id: "a1", state: "done", kind: "subagent" });
    const frame = record(s, { id: "a1", state: "failed", kind: "subagent" });
    const entry = frame.entry;
    expect(entry.kind).toBe("Subagent");
    expect(entry.text).toBe("subagent failed");
    expect(entry.finalized).toBe(true);
  });

  test("forget removes tracking; a later record restarts revision with a fresh ordinal", () => {
    const s = makeSummaries();
    s.record({ id: "t1", state: "running", kind: "tool" });
    s.forget("t1");
    expect(s.tracked).toBe(0);
    const frame = record(s, { id: "t1", state: "running", kind: "tool" });
    const entry = frame.entry;
    expect(entry.revision).toBe(1);
    expect(entry.ordinal).toBe(100); // ordinal taken from nextOrdinal on first record of the id
  });

  test("frame entry key set matches the canonical ipc event fixture", () => {
    const s = makeSummaries();
    const frame = record(s, { id: "t9", state: "done", kind: "tool" });
    const entryKeys = Object.keys(frame.entry).sort();
    if (existsSync(IPC_FIXTURE_EVENT)) {
      const fixture = JSON.parse(readFileSync(IPC_FIXTURE_EVENT, "utf8")) as {
        entry: Record<string, unknown>;
      };
      expect(entryKeys).toEqual(Object.keys(fixture.entry).sort());
    } else {
      // Fallback when the daemon repo checkout is not present locally.
      expect(entryKeys).toEqual([
        "activity_state",
        "entry_id",
        "finalized",
        "kind",
        "ordinal",
        "parent_id",
        "revision",
        "text",
      ]);
    }
  });

  test("text never contains '/' and never echoes an id or path", () => {
    const s = makeSummaries();
    const ids = ["abc", "tool-call-42", "/etc/passwd"];
    const states: ToolActivity["state"][] = ["running", "done", "failed"];
    for (const id of ids) {
      for (const state of states) {
        const frame = record(s, { id, state, kind: "tool" });
        const text = frame.entry.text;
        expect(text).not.toContain("/");
        expect(text).not.toContain(id);
        expect(text).not.toContain("sess-A");
      }
    }
  });

  test("129th live activity stays within MAX_TRACKED and evicts a finished id first", () => {
    const s = makeSummaries();
    for (let i = 0; i < MAX_TRACKED; i++) {
      s.record({ id: `act-${i}`, state: i % 2 === 0 ? "done" : "running", kind: "tool" });
    }
    expect(s.tracked).toBe(MAX_TRACKED);
    const frame = record(s, { id: "act-new", state: "running", kind: "tool" });
    expect(s.tracked).toBe(MAX_TRACKED); // bound holds: never grows beyond MAX_TRACKED
    const entry = frame.entry;
    expect(entry.entry_id).toBe("sess-A:activity:act-new");
    // act-0 (oldest finished) was evicted; act-1 (running) still tracked
    s.forget("act-1");
    expect(s.tracked).toBe(MAX_TRACKED - 1);
  });

  test("forget of an unknown id is a no-op", () => {
    const s = makeSummaries();
    s.record({ id: "keep", state: "running", kind: "tool" });
    s.forget("nope");
    expect(s.tracked).toBe(1);
  });
});