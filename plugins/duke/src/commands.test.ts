/**
 * Task B18.1 — command admission tests for the duke companion plugin.
 *
 * Drives `CommandAdapter` with a fake `CommandHost` that records every call and
 * receipt. No real timers, no process control, no network: the adapter is pure
 * admission logic over the host seam.
 */

import { describe, expect, test } from "bun:test";

import { CommandAdapter, type CommandHost } from "./commands.ts";

interface RecordedReceipt {
  request_id: string;
  session_id: string;
  generation: number;
  status: string;
  code?: string | null;
}

/** Fake host that records send/receipt activity without touching a real session. */
class FakeHost implements CommandHost {
  readonly sends: string[] = [];
  readonly receipts: RecordedReceipt[] = [];
  private readonly idleValue: boolean;
  private readonly generationValue: number;
  private readonly sendBehavior: "resolve" | "reject";

  constructor(opts?: { idle?: boolean; generation?: number; sendBehavior?: "resolve" | "reject" }) {
    this.idleValue = opts?.idle ?? true;
    this.generationValue = opts?.generation ?? 1;
    this.sendBehavior = opts?.sendBehavior ?? "resolve";
  }

  isIdle(): boolean {
    return this.idleValue;
  }

  currentGeneration(): number {
    return this.generationValue;
  }

  async sendUserMessage(text: string): Promise<void> {
    this.sends.push(text);
    if (this.sendBehavior === "reject") {
      throw new Error("send failed: transport error");
    }
  }

  emitReceipt(frame: Record<string, unknown>): void {
    this.receipts.push({
      request_id: frame["request_id"] as string,
      session_id: frame["session_id"] as string,
      generation: frame["generation"] as number,
      status: frame["status"] as string,
      code: frame["code"] as string | null,
    });
  }
}

function promptFrame(overrides?: {
  request_id?: string;
  session_id?: string;
  generation?: number;
  text?: string;
  action?: string;
}): Record<string, unknown> {
  return {
    v: 1,
    type: "command",
    request_id: overrides?.request_id ?? "req-1",
    session_id: overrides?.session_id ?? "sess-1",
    generation: overrides?.generation ?? 1,
    action: overrides?.action ?? "prompt",
    text: overrides?.text ?? "hello world",
  };
}

describe("CommandAdapter prompt admission (B18.1)", () => {
  test("accepted path: idle + matching generation + plain text sends once and emits accepted receipt", async () => {
    const host = new FakeHost({ idle: true, generation: 7 });
    const adapter = new CommandAdapter(host);

    await adapter.handle(promptFrame({ generation: 7, text: "summarize the plan" }));

    expect(host.sends).toEqual(["summarize the plan"]);
    expect(host.receipts).toHaveLength(1);
    expect(host.receipts[0]!.status).toBe("accepted");
    expect(host.receipts[0]!.code).toBeNull();
    expect(host.receipts[0]!.request_id).toBe("req-1");
    expect(host.receipts[0]!.session_id).toBe("sess-1");
    expect(host.receipts[0]!.generation).toBe(7);
  });

  test("stale generation -> rejected FAILED_PRECONDITION, zero sends", async () => {
    const host = new FakeHost({ idle: true, generation: 9 });
    const adapter = new CommandAdapter(host);

    await adapter.handle(promptFrame({ generation: 3, text: "do work" }));

    expect(host.sends).toHaveLength(0);
    expect(host.receipts).toHaveLength(1);
    expect(host.receipts[0]!.status).toBe("rejected");
    expect(host.receipts[0]!.code).toBe("FAILED_PRECONDITION");
    // Receipt carries the current generation, not the stale one from the frame.
    expect(host.receipts[0]!.generation).toBe(9);
  });

  test("busy session -> rejected FAILED_PRECONDITION, zero sends", async () => {
    const host = new FakeHost({ idle: false, generation: 1 });
    const adapter = new CommandAdapter(host);

    await adapter.handle(promptFrame({ generation: 1, text: "do work" }));

    expect(host.sends).toHaveLength(0);
    expect(host.receipts).toHaveLength(1);
    expect(host.receipts[0]!.status).toBe("rejected");
    expect(host.receipts[0]!.code).toBe("FAILED_PRECONDITION");
  });

  test("empty prompt -> rejected INVALID_ARGUMENT, zero sends", async () => {
    const host = new FakeHost({ idle: true, generation: 1 });
    const adapter = new CommandAdapter(host);

    await adapter.handle(promptFrame({ generation: 1, text: "" }));

    expect(host.sends).toHaveLength(0);
    expect(host.receipts).toHaveLength(1);
    expect(host.receipts[0]!.status).toBe("rejected");
    expect(host.receipts[0]!.code).toBe("INVALID_ARGUMENT");
  });

  test("whitespace-only prompt -> rejected INVALID_ARGUMENT, zero sends", async () => {
    const host = new FakeHost({ idle: true, generation: 1 });
    const adapter = new CommandAdapter(host);

    await adapter.handle(promptFrame({ generation: 1, text: "   \t\n  " }));

    expect(host.sends).toHaveLength(0);
    expect(host.receipts).toHaveLength(1);
    expect(host.receipts[0]!.status).toBe("rejected");
    expect(host.receipts[0]!.code).toBe("INVALID_ARGUMENT");
  });

  test("leading-slash prompt -> rejected INVALID_ARGUMENT, zero sends (slash after trim)", async () => {
    const host = new FakeHost({ idle: true, generation: 1 });
    const adapter = new CommandAdapter(host);

    await adapter.handle(promptFrame({ generation: 1, text: "  /compact" }));

    expect(host.sends).toHaveLength(0);
    expect(host.receipts).toHaveLength(1);
    expect(host.receipts[0]!.status).toBe("rejected");
    expect(host.receipts[0]!.code).toBe("INVALID_ARGUMENT");
  });

  test("send rejection -> uncertain ADMISSION_UNKNOWN, exactly one send (no retry)", async () => {
    const host = new FakeHost({ idle: true, generation: 1, sendBehavior: "reject" });
    const adapter = new CommandAdapter(host);

    await adapter.handle(promptFrame({ generation: 1, text: "do work" }));

    expect(host.sends).toHaveLength(1);
    expect(host.receipts).toHaveLength(1);
    expect(host.receipts[0]!.status).toBe("uncertain");
    expect(host.receipts[0]!.code).toBe("ADMISSION_UNKNOWN");
  });

  test("duplicate request id -> cached receipt re-emitted, still exactly one send total", async () => {
    const host = new FakeHost({ idle: true, generation: 1 });
    const adapter = new CommandAdapter(host);

    await adapter.handle(promptFrame({ request_id: "dup-1", generation: 1, text: "first" }));
    await adapter.handle(promptFrame({ request_id: "dup-1", generation: 1, text: "first" }));

    expect(host.sends).toHaveLength(1);
    expect(host.receipts).toHaveLength(2);
    // Both receipts are the cached one: same request, accepted, no re-send.
    expect(host.receipts[1]!.request_id).toBe("dup-1");
    expect(host.receipts[1]!.status).toBe("accepted");
    expect(host.sends).toEqual(["first"]);
  });

  test("cache bounded: 33 distinct ids evicts the oldest, re-sending it calls sendUserMessage again", async () => {
    const host = new FakeHost({ idle: true, generation: 1 });
    const adapter = new CommandAdapter(host, { receiptsCapacity: 32 });

    // Fill the cache to capacity and one past it: 33 distinct request ids.
    for (let i = 1; i <= 33; i++) {
      await adapter.handle(promptFrame({ request_id: `r${i}`, generation: 1, text: `prompt ${i}` }));
    }
    expect(host.sends).toHaveLength(33);

    // r1 was the oldest and has been evicted; re-sending it must send again.
    await adapter.handle(promptFrame({ request_id: "r1", generation: 1, text: "prompt 1 again" }));

    expect(host.sends).toHaveLength(34);
    expect(host.sends[33]).toBe("prompt 1 again");
  });

  test("action abort -> rejected UNIMPLEMENTED in this slice, zero sends", async () => {
    const host = new FakeHost({ idle: true, generation: 1 });
    const adapter = new CommandAdapter(host);

    await adapter.handle(promptFrame({ generation: 1, action: "abort" }));

    expect(host.sends).toHaveLength(0);
    expect(host.receipts).toHaveLength(1);
    expect(host.receipts[0]!.status).toBe("rejected");
    expect(host.receipts[0]!.code).toBe("UNIMPLEMENTED");
  });
});