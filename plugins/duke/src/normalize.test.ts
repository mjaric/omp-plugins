/**
 * Slice B17.1 tests: plugin-side normalization of assistant text into IPC
 * `event` frames.
 *
 * No real timers — TextNormalizer emits on demand (`takeThrottled` /
 * `finalize`), so the tests drive the cadence explicitly. Frame shape is
 * checked against the canonical IPC v1 event fixture
 * (`tests/fixtures/ipc/valid/event.json` in the daemon repo): same top-level
 * and entry key sets, with `parent_id` and `activity_state` null.
 */

import { describe, expect, test } from "bun:test";

import type { NormalizeInput } from "./normalize";
import { TextNormalizer } from "./normalize";

const SESSION_ID = "3f2b8c1a-9d4e-4f6b-a1c2-d3e4f5a6b7c8";
const MAX_TEXT_BYTES = 16 * 1024;

function input(sessionId = "sess-1", generation = 1): NormalizeInput {
  return { sessionId, generation };
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

describe("TextNormalizer", () => {
  test("takeThrottled returns null when nothing changed since the last emit", () => {
    const normalizer = new TextNormalizer(input());
    expect(normalizer.takeThrottled()).toBeNull();
    normalizer.pushDelta("Hello");
    const first = normalizer.takeThrottled();
    expect(first).not.toBeNull();
    expect(first?.text).toBe("Hello");
    expect(first?.finalized).toBe(false);
    expect(first?.revision).toBe(1);
    expect(normalizer.takeThrottled()).toBeNull();
  });

  test("deltas accumulate into one entry and revisions increment per emit", () => {
    const normalizer = new TextNormalizer(input());
    normalizer.pushDelta("Hello");
    normalizer.pushDelta(" world");
    const first = normalizer.takeThrottled();
    expect(first?.text).toBe("Hello world");
    normalizer.pushDelta("!");
    const second = normalizer.takeThrottled();
    expect(second).not.toBeNull();
    expect(second?.text).toBe("Hello world!");
    expect(second?.revision).toBe(2);
    expect(second?.entryId).toBe(first?.entryId);
    expect(second?.ordinal).toBe(first?.ordinal);
  });

  test("finalize returns the complete text exactly once, then null", () => {
    const normalizer = new TextNormalizer(input());
    normalizer.pushDelta("Complete");
    const entry = normalizer.finalize();
    expect(entry?.text).toBe("Complete");
    expect(entry?.finalized).toBe(true);
    expect(normalizer.finalize()).toBeNull();
    expect(normalizer.takeThrottled()).toBeNull();
  });

  test("a new turn gets a new entry id and the next ordinal", () => {
    const normalizer = new TextNormalizer(input());
    normalizer.pushDelta("turn one");
    const first = normalizer.finalize();
    expect(first?.ordinal).toBe(1);
    normalizer.pushDelta("turn two");
    const second = normalizer.takeThrottled();
    expect(second?.entryId).not.toBe(first?.entryId);
    expect(second?.ordinal).toBe(2);
    expect(second?.revision).toBe(1);
  });

  test("entry ids are unique per turn and never derive from text", () => {
    const normalizer = new TextNormalizer(input());
    normalizer.pushDelta("same text");
    const a = normalizer.finalize();
    normalizer.pushDelta("same text");
    const b = normalizer.finalize();
    expect(a?.entryId).not.toBe(b?.entryId);
    expect(a?.entryId).toContain("sess-1");
  });

  test("toEventFrame matches the canonical event fixture field-for-field", () => {
    const normalizer = new TextNormalizer(input(SESSION_ID, 1));
    normalizer.pushDelta("Running the test suite now.");
    const entry = normalizer.finalize();
    expect(entry).not.toBeNull();
    const frame = normalizer.toEventFrame(entry!);
    const topKeys = Object.keys(frame).sort();
    expect(topKeys).toEqual(["entry", "generation", "session_id", "type", "v"]);
    expect(frame["v"]).toBe(1);
    expect(frame["type"]).toBe("event");
    expect(frame["session_id"]).toBe(SESSION_ID);
    expect(frame["generation"]).toBe(1);
    const entryFields = frame["entry"] as Record<string, unknown>;
    expect(Object.keys(entryFields).sort()).toEqual([
      "activity_state",
      "entry_id",
      "finalized",
      "kind",
      "ordinal",
      "parent_id",
      "revision",
      "text",
    ]);
    expect(entryFields["entry_id"]).toBe(entry?.entryId);
    expect(entryFields["revision"]).toBe(entry?.revision);
    expect(entryFields["ordinal"]).toBe(entry?.ordinal);
    expect(entryFields["kind"]).toBe("Assistant");
    expect(entryFields["text"]).toBe("Running the test suite now.");
    expect(entryFields["parent_id"]).toBeNull();
    expect(entryFields["finalized"]).toBe(true);
    expect(entryFields["activity_state"]).toBeNull();
  });

  test("setGeneration stamps later frames with the new generation and closes the open entry first", () => {
    const normalizer = new TextNormalizer(input(SESSION_ID, 1));
    normalizer.pushDelta("old generation draft");
    normalizer.setGeneration(2);
    // The pre-bump entry was finalized by the switch: nothing remains to emit.
    expect(normalizer.finalize()).toBeNull();
    expect(normalizer.takeThrottled()).toBeNull();
    normalizer.pushDelta("new generation draft");
    const entry = normalizer.finalize();
    expect(entry?.ordinal).toBe(2);
    const frame = normalizer.toEventFrame(entry!);
    expect(frame["generation"]).toBe(2);
    expect(frame["session_id"]).toBe(SESSION_ID);
  });

  test("a 20 KiB delta is truncated to at most 16 KiB bytes with the truncation marker", () => {
    const normalizer = new TextNormalizer(input());
    normalizer.pushDelta("a".repeat(20 * 1024));
    const entry = normalizer.finalize();
    expect(entry).not.toBeNull();
    const text = entry!.text;
    expect(byteLength(text)).toBeLessThanOrEqual(MAX_TEXT_BYTES);
    expect(text.endsWith("…[truncated]")).toBe(true);
    expect(text.startsWith("aaa")).toBe(true);
  });

  test("truncation on a multi-byte boundary never splits a code point", () => {
    const normalizer = new TextNormalizer(input());
    normalizer.pushDelta("😀".repeat(9000)); // 36000 bytes, over the 16 KiB cap
    const entry = normalizer.finalize();
    expect(entry).not.toBeNull();
    const text = entry!.text;
    expect(byteLength(text)).toBeLessThanOrEqual(MAX_TEXT_BYTES);
    expect(text.includes("\uFFFD")).toBe(false);
    expect(text.endsWith("…[truncated]")).toBe(true);
  });
});