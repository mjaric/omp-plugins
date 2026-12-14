/**
 * Wiring tests (slice B17.3).
 *
 * A fake registration sink records every frame; a fake omp host drives the handlers
 * directly. No sockets, no timers: the wiring only validates, accumulates and enqueues.
 */

import { beforeEach, describe, expect, test } from "bun:test";

import { DukeWiring, type WiringContext, type WiringRegistration } from "./wiring.ts";

interface Recorder extends WiringRegistration {
  frames: Array<Record<string, unknown>>;
  starts: number;
  stops: number;
  sent: string[];
  aborts: number;
  full: boolean;
}

function recorder(): Recorder {
  const frames: Array<Record<string, unknown>> = [];
  const sent: string[] = [];
  let stops = 0;
  let starts = 0;
  let aborts = 0;
  const registration: Recorder = {
    frames,
    sent,
    starts: 0,
    stops: 0,
    aborts: 0,
    full: false,
    start: () => {
      starts += 1;
      registration.starts = starts;
    },
    stop: () => {
      stops += 1;
      registration.stops = stops;
    },
    send: (frame: Record<string, unknown>) => {
      if (registration.full) return false;
      frames.push(frame);
      return true;
    },
    get registeredSessionId() {
      return "3f2b8c1a-9d4e-4f6b-a1c2-d3e4f5a6b7c8";
    },
    sendUserMessage: (text: string) => {
      sent.push(text);
    },
    abortTurn: () => {
      aborts += 1;
      registration.aborts = aborts;
    },
  } as Recorder;
  return registration;
}

function context(overrides: Partial<WiringContext> = {}): WiringContext {
  return {
    sessionId: "tui-session-1",
    isIdle: () => true,
    cwd: "/tmp/project",
    sendUserMessage: async () => {},
    abortTurn: () => {},
    ...overrides,
  };
}

function eventFrames(registration: Recorder): Array<Record<string, unknown>> {
  return registration.frames.filter(frame => frame["type"] === "event");
}

describe("DukeWiring", () => {
  let registration: Recorder;
  let wiring: DukeWiring;
  let clock: number;

  beforeEach(() => {
    registration = recorder();
    clock = 1_000;
    wiring = new DukeWiring(registration, { throttleMs: 150, now: () => clock });
  });

  test("a main session starts the bridge once", () => {
    wiring.startSession(context());
    expect(registration.starts).toBe(1);
  });

  test("event frames carry the plugin session id, not the TUI id", () => {
    wiring.startSession(context());
    wiring.pushDelta("hello world");
    wiring.finishMessage();
    const frames = eventFrames(registration);
    expect(frames.length).toBeGreaterThanOrEqual(1);
    for (const frame of frames) {
      expect(frame["session_id"]).toBe("3f2b8c1a-9d4e-4f6b-a1c2-d3e4f5a6b7c8");
    }
  });

  test("deltas are throttled and the final revision is emitted exactly once", () => {
    wiring.startSession(context());
    wiring.pushDelta("part one, ");
    wiring.pushDelta("part two, ");
    wiring.pushDelta("part three");
    // Inside one throttle window nothing is emitted.
    expect(eventFrames(registration).length).toBe(0);
    clock += 200;
    wiring.pushDelta(" and the end");
    expect(eventFrames(registration).length).toBe(1);
    wiring.finishMessage();
    const finalFrames = eventFrames(registration);
    const last = finalFrames[finalFrames.length - 1]!;
    const entry = last["entry"] as Record<string, unknown>;
    expect(entry["text"]).toBe("part one, part two, part three and the end");
    expect(entry["finalized"]).toBe(true);
    wiring.finishMessage();
    expect(eventFrames(registration).length).toBe(finalFrames.length);
  });

  test("tool activity becomes an event frame with no parameters", () => {
    wiring.startSession(context());
    wiring.recordTool("call-1", "tool", "running");
    wiring.recordTool("call-1", "tool", "done");
    const frames = eventFrames(registration);
    expect(frames.length).toBe(2);
    const first = frames[0]!["entry"] as Record<string, unknown>;
    const second = frames[1]!["entry"] as Record<string, unknown>;
    expect(first["kind"]).toBe("Tool");
    expect(first["activity_state"]).toBe("running");
    expect(second["activity_state"]).toBe("done");
    expect(String(first["text"])).not.toContain("/");
    expect(String(first["text"])).not.toContain("call-1");
  });

  test("a prompt command sends the original text and emits one receipt", async () => {
    const sent: string[] = [];
    const proxy = recorder();
    const localWiring = new DukeWiring(proxy);
    localWiring.startSession(
      context({
        sendUserMessage: async (text: string) => {
          sent.push(text);
        },
      }),
    );
    await localWiring.handleCommand({
      v: 1,
      type: "command",
      request_id: "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
      session_id: "3f2b8c1a-9d4e-4f6b-a1c2-d3e4f5a6b7c8",
      generation: 1,
      action: "prompt",
      text: "  keep my leading spaces  ",
    });
    expect(sent).toEqual(["  keep my leading spaces  "]);
    const receipts = proxy.frames.filter(frame => frame["type"] === "receipt");
    expect(receipts.length).toBe(1);
    expect(receipts[0]!["status"]).toBe("accepted");
  });

  test("an abort command reaches the runtime once", async () => {
    let aborts = 0;
    const proxy = recorder();
    const localWiring = new DukeWiring(proxy);
    localWiring.startSession(
      context({
        isIdle: () => false,
        abortTurn: () => {
          aborts += 1;
        },
      }),
    );
    await localWiring.handleCommand({
      v: 1,
      type: "command",
      request_id: "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e",
      session_id: "3f2b8c1a-9d4e-4f6b-a1c2-d3e4f5a6b7c8",
      generation: 1,
      action: "abort",
    });
    expect(aborts).toBe(1);
  });

  test("shutdown flushes open text and stops the bridge exactly once", () => {
    wiring.startSession(context());
    wiring.pushDelta("unfinished");
    wiring.shutdown();
    expect(registration.stops).toBe(1);
    const frames = eventFrames(registration);
    const last = frames[frames.length - 1]!;
    const entry = last["entry"] as Record<string, unknown>;
    expect(entry["text"]).toBe("unfinished");
    expect(entry["finalized"]).toBe(true);
  });

  test("a full queue never throws from a handler", () => {
    registration.full = true;
    wiring.startSession(context());
    expect(() => wiring.pushDelta("delta")).not.toThrow();
    expect(() => wiring.finishMessage()).not.toThrow();
    expect(() => wiring.recordTool("call-2", "subagent", "running")).not.toThrow();
    expect(registration.frames.length).toBe(0);
  });
});
