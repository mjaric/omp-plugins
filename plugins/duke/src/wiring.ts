/**
 * Extension wiring (slice B17.3): connects omp session events to the daemon bridge.
 *
 * Every handler is non-blocking: it validates, updates local state and enqueues at most one
 * frame through the registration's bounded queue. Subagent sessions never register; only the
 * main session owns a bridge, a text normalizer and a command adapter.
 *
 * Frame identity: event and receipt frames carry the plugin-owned remote session id
 * (`registration.registeredSessionId`), not the TUI session id, because the daemon keys the
 * registration by that UUID (BACKEND-SPEC "TUI plugin and IPC v1").
 */

import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";

import { CommandAdapter } from "./commands.ts";
import { TextNormalizer, type NormalizedText } from "./normalize.ts";
import { DukeRegistration } from "./registration.ts";
import { ActivitySummaries } from "./summaries.ts";

/** Minimal session facts the wiring needs (also the test seam). */
export interface WiringContext {
  sessionId: string;
  isIdle: () => boolean;
  cwd: string;
  model?: string;
  sendUserMessage: (text: string) => Promise<void>;
  abortTurn: () => void;
}

/** Outbound sink plus lifecycle control the wiring drives (implemented by the registration). */
export interface WiringRegistration {
  start: (identity: {
    kind: "main" | "sub";
    projectPath: string;
    model?: string;
    state: () => "Idle" | "Working";
    settled: () => boolean | null;
  }) => void;
  stop: () => void;
  send: (frame: Record<string, unknown>) => boolean;
  registeredSessionId: string | null;
}

/** Tunables (tests inject a clock and shrink the window). */
export interface WiringOptions {
  /** Milliseconds between throttled text revisions (SYSTEM-SPEC: 100–200ms). */
  throttleMs?: number;
  /** Monotonic clock in milliseconds; defaults to `Date.now`. */
  now?: () => number;
}

/** One installed wiring per extension host. */
export class DukeWiring {
  private readonly registration: WiringRegistration;
  private readonly throttleMs: number;
  private readonly now: () => number;
  private normalizer: TextNormalizer | null = null;
  private summaries: ActivitySummaries | null = null;
  private commands: CommandAdapter | null = null;
  private ordinal = 0;
  private lastEmit = 0;

  constructor(registration: WiringRegistration, options: WiringOptions = {}) {
    this.registration = registration;
    this.throttleMs = options.throttleMs ?? 150;
    this.now = options.now ?? Date.now;
  }

  /** Install the extension handlers. Returns the wiring for tests to drive directly. */
  static install(
    pi: ExtensionAPI,
    registration?: DukeRegistration,
    options?: WiringOptions,
  ): DukeWiring {
    const wiring = new DukeWiring(registration ?? new DukeRegistration(), options);
    wiring.bind(pi);
    return wiring;
  }

  /** The plugin-owned remote session id frames are stamped with. */
  frameSessionId(): string {
    return this.registration.registeredSessionId ?? "";
  }

  /** Start the bridge for a main session and reset per-session state. */
  startSession(ctx: WiringContext): void {
    this.registration.start({
      kind: "main",
      projectPath: ctx.cwd,
      ...(ctx.model !== undefined ? { model: ctx.model } : {}),
      state: () => (ctx.isIdle() ? "Idle" : "Working"),
      settled: () => ctx.isIdle(),
    });
    const sessionId = ctx.sessionId;
    this.lastEmit = this.now();
    this.normalizer = new TextNormalizer({ sessionId, generation: 1 });
    this.summaries = new ActivitySummaries({
      sessionId,
      generation: 1,
      nextOrdinal: () => {
        this.ordinal += 1;
        return this.ordinal;
      },
    });
    this.commands = new CommandAdapter({
      isIdle: ctx.isIdle,
      currentGeneration: () => 1,
      sendUserMessage: ctx.sendUserMessage,
      abortTurn: ctx.abortTurn,
      emitReceipt: frame => {
        this.emit(this.withSession(frame));
      },
    });
  }

  /** Feed one assistant text delta; emits at most one revision per throttle window. */
  pushDelta(delta: string): void {
    this.normalizer?.pushDelta(delta);
    const elapsed = this.now() - this.lastEmit;
    if (elapsed < this.throttleMs) return;
    const entry = this.normalizer?.takeThrottled() ?? null;
    if (entry !== null) {
      this.lastEmit = this.now();
      this.emitEntry(entry);
    }
  }

  /** Close the current text entry and emit the final revision once. */
  finishMessage(): void {
    const entry = this.normalizer?.finalize() ?? null;
    if (entry !== null) this.emitEntry(entry);
  }

  /** Record a tool/subagent activity event and emit its summary frame. */
  recordTool(id: string, kind: "tool" | "subagent", state: "running" | "done" | "failed"): void {
    const frame = this.summaries?.record({ id, kind, state }) ?? null;
    if (frame !== null) this.emit(this.withSession(frame));
  }

  /** Handle one daemon command frame (prompt/abort) through the adapter. */
  async handleCommand(frame: Record<string, unknown>): Promise<void> {
    await this.commands?.handle(frame);
  }

  /** Clean shutdown: flush open text, then close the bridge. */
  shutdown(): void {
    this.finishMessage();
    this.registration.stop();
    this.normalizer = null;
    this.summaries = null;
    this.commands = null;
  }

  private emitEntry(entry: NormalizedText): void {
    const frame = this.normalizer?.toEventFrame(entry);
    if (frame !== undefined) this.emit(this.withSession(frame));
  }

  private withSession(frame: Record<string, unknown>): Record<string, unknown> {
    return { ...frame, session_id: this.frameSessionId() };
  }

  private emit(frame: Record<string, unknown>): void {
    // A false result means the bridge overflowed and will re-register with a snapshot; the
    // hook must not block or retry.
    this.registration.send(frame);
  }

  private bind(pi: ExtensionAPI): void {
    const contextOf = (ctx: ExtensionContext): WiringContext => ({
      sessionId: ctx.sessionManager.getSessionId(),
      isIdle: () => ctx.isIdle(),
      cwd: ctx.cwd,
      ...(ctx.model?.id !== undefined ? { model: ctx.model.id } : {}),
      sendUserMessage: text => pi.sendUserMessage(text),
      abortTurn: () => ctx.abort(),
    });

    pi.on("session_start", (_event, ctx) => {
      if (ctx.agent.kind !== "main") return;
      this.startSession(contextOf(ctx));
    });

    pi.on("message_update", (event, ctx) => {
      if (ctx.agent.kind !== "main") return;
      const delta = event.assistantMessageEvent;
      if (delta?.type !== "text_delta") return;
      this.pushDelta(delta.delta);
    });

    pi.on("message_end", (_event, ctx) => {
      if (ctx.agent.kind !== "main") return;
      this.finishMessage();
    });

    pi.on("tool_execution_start", (event, ctx) => {
      if (ctx.agent.kind !== "main") return;
      this.recordTool(String(event.toolCallId ?? event.toolName ?? "tool"), "tool", "running");
    });

    pi.on("tool_execution_end", (event, ctx) => {
      if (ctx.agent.kind !== "main") return;
      const failed = event.isError === true;
      this.recordTool(
        String(event.toolCallId ?? event.toolName ?? "tool"),
        "tool",
        failed ? "failed" : "done",
      );
    });

    pi.on("session_shutdown", (_event, ctx) => {
      if (ctx.agent.kind !== "main") return;
      this.shutdown();
    });
  }
}

/** Install the duke wiring for an omp extension host. */
export function installDukeWiring(pi: ExtensionAPI, registration?: DukeRegistration): DukeWiring {
  const wiring = DukeWiring.install(pi, registration);
  pi.setLabel("duke");
  return wiring;
}
