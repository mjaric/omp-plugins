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

  abortTurn(): void {
    throw new Error("abort is exercised by the dedicated abort suite");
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

  test("abort on an idle session is refused before the runtime is touched", async () => {
    const host = new FakeHost({ idle: true });
    const adapter = new CommandAdapter(host);
    await adapter.handle(
      promptFrame({ generation: 1, action: "abort" }),
    );
    expect(host.receipts).toHaveLength(1);
    expect(host.receipts[0]!.code).toBe("FAILED_PRECONDITION");
    expect(host.sends).toHaveLength(0);
  });
});
describe("CommandAdapter abort (B18.2)", () => {
  function host(overrides: Partial<CommandHost> = {}): {
    host: CommandHost;
    receipts: Array<Record<string, unknown>>;
    calls: { sends: string[]; aborts: number };
  } {
    const receipts: Array<Record<string, unknown>> = [];
    const calls = { sends: [] as string[], aborts: 0 };
    const base: CommandHost = {
      isIdle: () => false,
      currentGeneration: () => 1,
      sendUserMessage: async (text: string) => {
        calls.sends.push(text);
      },
      abortTurn: () => {
        calls.aborts += 1;
      },
      emitReceipt: (frame: Record<string, unknown>) => {
        receipts.push(frame);
      },
    };
    return { host: { ...base, ...overrides }, receipts, calls };
  }

  const command = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    v: 1,
    type: "command",
    request_id: "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
    session_id: "3f2b8c1a-9d4e-4f6b-a1c2-d3e4f5a6b7c8",
    generation: 1,
    action: "abort",
    ...overrides,
  });

  test("a busy session with a current generation is aborted", async () => {
    const fx = host();
    const adapter = new CommandAdapter(fx.host);
    await adapter.handle(command());
    expect(fx.calls.aborts).toBe(1);
    expect(fx.receipts).toHaveLength(1);
    expect(fx.receipts[0]?.["status"]).toBe("accepted");
    expect(fx.receipts[0]?.["code"]).toBeNull();
  });

  test("an idle session is refused without calling the runtime", async () => {
    const fx = host({ isIdle: () => true });
    const adapter = new CommandAdapter(fx.host);
    await adapter.handle(command());
    expect(fx.calls.aborts).toBe(0);
    expect(fx.receipts[0]?.["status"]).toBe("rejected");
    expect(fx.receipts[0]?.["code"]).toBe("FAILED_PRECONDITION");
  });

  test("a stale generation is refused", async () => {
    const fx = host();
    const adapter = new CommandAdapter(fx.host);
    await adapter.handle(command({ generation: 0 }));
    expect(fx.calls.aborts).toBe(0);
    expect(fx.receipts[0]?.["code"]).toBe("FAILED_PRECONDITION");
  });

  test("an unacknowledged abort is uncertain and never retried", async () => {
    const fx = host({
      abortTurn: () => {
        throw new Error("no active turn");
      },
    });
    const adapter = new CommandAdapter(fx.host);
    await adapter.handle(command());
    expect(fx.receipts[0]?.["status"]).toBe("uncertain");
    expect(fx.receipts[0]?.["code"]).toBe("ADMISSION_UNKNOWN");
  });

  test("a duplicate abort re-emits the cached receipt with one abort call", async () => {
    const fx = host();
    const adapter = new CommandAdapter(fx.host);
    await adapter.handle(command());
    await adapter.handle(command());
    expect(fx.calls.aborts).toBe(1);
    expect(fx.receipts).toHaveLength(2);
    expect(fx.receipts[1]?.["status"]).toBe("accepted");
  });

  test("an unknown action is still unimplemented", async () => {
    const fx = host();
    const adapter = new CommandAdapter(fx.host);
    await adapter.handle(command({ action: "restart" }));
    expect(fx.receipts[0]?.["code"]).toBe("UNIMPLEMENTED");
    expect(fx.calls.aborts).toBe(0);
  });
});
