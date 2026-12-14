/**
 * Local IPC v1 connection manager for the duke companion plugin.
 *
 * One `DukeBridge` per registered main TUI session owns a single full-duplex
 * Unix socket to the daemon and speaks the NDJSON frame protocol from
 * BACKEND-SPEC "TUI plugin and IPC v1". The bridge is the only place that
 * touches the socket; the extension factory (index.ts) never blocks a hook on
 * the network — every outbound frame goes through a bounded queue drained by an
 * async loop, and overflow disconnects + re-registers with a snapshot.
 *
 * Timing (heartbeat cadence, handshake timeout, reconnect backoff) is routed
 * through an injectable `BridgeScheduler` so tests can drive it with a
 * deterministic virtual clock instead of wall-clock sleeps.
 */

import net from "node:net";
import {
  buildBye,
  buildHello,
  buildHeartbeat,
  buildReceipt,
  buildSnapshot,
  decodeFrame,
  MAX_FRAME_BYTES,
  type Capability,
  type CommandFrame,
  type DaemonFrame,
  type HelloFrame,
  type PluginFrame,
  type ReceiptStatus,
  type SessionState,
  type SnapshotFrame,
  type SnapshotInput,
} from "./protocol.ts";

/** Registration lifecycle state reported to observers. */
export type BridgeStatus = "idle" | "connecting" | "registered" | "rejected" | "dropped" | "closed";

/** Opaque timer handle; implementations map it to their own scheduler storage. */
export type SchedulerHandle = unknown;

/**
 * Time source for the bridge. Injected so tests can advance time deterministically
 * (a virtual clock) instead of sleeping against wall-clock intervals.
 */
export interface BridgeScheduler {
  now(): number;
  setTimeout(fn: () => void, ms: number): SchedulerHandle;
  clearTimeout(handle: SchedulerHandle): void;
  setInterval(fn: () => void, ms: number): SchedulerHandle;
  clearInterval(handle: SchedulerHandle): void;
}

type Clearable = Parameters<typeof clearTimeout>[0];

/** Default scheduler backed by the platform timers + wall clock. */
export const systemScheduler: BridgeScheduler = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: handle => {
    clearTimeout(handle as Clearable);
  },
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: handle => {
    clearInterval(handle as Clearable);
  },
};

/**
 * Deterministic clock for tests: timers fire only when `advance` moves time past
 * their deadline. Handles are integer ids.
 */
export class VirtualClock implements BridgeScheduler {
  private current = 0;
  private nextHandle = 1;
  private timers = new Map<number, { fn: () => void; nextAt: number; intervalMs?: number }>();

  now(): number {
    return this.current;
  }

  setTimeout(fn: () => void, ms: number): SchedulerHandle {
    const handle = this.nextHandle++;
    this.timers.set(handle, { fn, nextAt: this.current + Math.max(0, ms) });
    return handle;
  }

  clearTimeout(handle: SchedulerHandle): void {
    if (typeof handle === "number") this.timers.delete(handle);
  }

  setInterval(fn: () => void, ms: number): SchedulerHandle {
    const handle = this.nextHandle++;
    this.timers.set(handle, { fn, nextAt: this.current + Math.max(0, ms), intervalMs: Math.max(1, ms) });
    return handle;
  }

  clearInterval(handle: SchedulerHandle): void {
    if (typeof handle === "number") this.timers.delete(handle);
  }

  /** Advance virtual time, firing due timers in chronological order. */
  advance(ms: number): void {
    const target = this.current + Math.max(0, ms);
    // Guard against a zero-interval timer spinning forever.
    let guard = 0;
    for (;;) {
      if (++guard > 100_000) throw new Error("VirtualClock.advance: too many timers fired");
      let bestHandle = -1;
      let bestTimer: { fn: () => void; nextAt: number; intervalMs?: number } | null = null;
      for (const [handle, timer] of this.timers) {
        if (timer.nextAt <= target && (bestTimer === null || timer.nextAt < bestTimer.nextAt)) {
          bestHandle = handle;
          bestTimer = timer;
        }
      }
      if (bestTimer === null) break;
      this.current = bestTimer.nextAt;
      if (bestTimer.intervalMs !== undefined) {
        bestTimer.nextAt += bestTimer.intervalMs;
      } else {
        this.timers.delete(bestHandle);
      }
      bestTimer.fn();
    }
    this.current = target;
  }
}

/** Everything the bridge needs to register one main session. */
export interface BridgeOptions {
  socketPath: string;
  sessionId: string;
  generation: number;
  pid: number;
  projectPath: string;
  title?: string;
  model?: string;
  capabilities: Capability[];
  state: () => SessionState;
  settled: () => boolean | null;
  heartbeatIntervalMs?: number;
  handshakeTimeoutMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  queueCapacity?: number;
  scheduler?: BridgeScheduler;
  random?: () => number;
  onWelcome?: (sessionId: string, generation: number) => void;
  onReject?: (code: string) => void;
  onCommand?: (command: CommandFrame) => void;
  onStatus?: (status: BridgeStatus, detail?: string) => void;
}

const DEFAULT_HEARTBEAT_MS = 5_000;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;
const DEFAULT_BACKOFF_BASE_MS = 500;
const DEFAULT_BACKOFF_MAX_MS = 15_000;
const DEFAULT_QUEUE_CAPACITY = 64;

/**
 * Owns the daemon socket for one main session: hello/welcome handshake, heartbeat,
 * bye on shutdown, jittered-exponential reconnect with snapshot re-registration, and
 * a bounded outbound queue (overflow -> disconnect + re-register, never block a hook).
 */
export class DukeBridge {
  private readonly opts: BridgeOptions;
  private readonly scheduler: BridgeScheduler;
  private readonly random: () => number;
  private readonly capacity: number;
  private readonly heartbeatIntervalMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;

  private socket: net.Socket | null = null;
  private statusValue: BridgeStatus = "idle";
  private generationValue: number;
  private registered = false;
  private everRegistered = false;
  private stopped = false;
  private attempt = 0;

  private incoming = "";
  private queue: PluginFrame[] = [];
  private drainScheduled = false;

  private heartbeatTimer: SchedulerHandle = null;
  private handshakeTimer: SchedulerHandle = null;
  private reconnectTimer: SchedulerHandle = null;

  constructor(opts: BridgeOptions) {
    this.opts = opts;
    this.generationValue = opts.generation;
    this.scheduler = opts.scheduler ?? systemScheduler;
    this.random = opts.random ?? Math.random;
    this.capacity = opts.queueCapacity ?? DEFAULT_QUEUE_CAPACITY;
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS;
    this.handshakeTimeoutMs = opts.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    this.backoffBaseMs = opts.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
    this.backoffMaxMs = opts.backoffMaxMs ?? DEFAULT_BACKOFF_MAX_MS;
  }

  get status(): BridgeStatus {
    return this.statusValue;
  }

  get currentGeneration(): number {
    return this.generationValue;
  }

  get isRegistered(): boolean {
    return this.registered;
  }

  /** Begin connecting + handshake. Returns immediately; never blocks. */
  start(): void {
    if (this.stopped) return;
    this.setStatus("connecting");
    this.connect();
  }

  /** Clean shutdown: send bye, stop timers, close the socket. Returns immediately. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.sendBye();
    this.stopHeartbeat();
    this.clearHandshakeTimer();
    this.clearReconnectTimer();
    this.closeSocket();
    this.setStatus("closed");
  }

  /** Increase generation (branch/switch/reset) and re-register with a snapshot. */
  bumpGeneration(): number {
    this.generationValue += 1;
    if (this.registered) this.enqueue(this.buildSnapshot());
    return this.generationValue;
  }

  // --- connection lifecycle -------------------------------------------------

  private connect(): void {
    this.closeSocket();
    const socket = net.connect(this.opts.socketPath);
    this.socket = socket;
    this.incoming = "";
    socket.on("connect", () => this.onSocketOpen());
    socket.on("data", (chunk: Buffer) => this.onSocketData(chunk));
    socket.on("close", () => this.onSocketClosed());
    socket.on("error", () => this.onSocketError());
  }

  private onSocketOpen(): void {
    if (this.everRegistered) {
      // Reconnect: re-register with current state; never replay commands.
      this.registered = true;
      this.setStatus("registered");
      this.enqueue(this.buildSnapshot());
      this.startHeartbeat();
    } else {
      this.enqueue(this.buildHello());
      this.startHandshakeTimeout();
    }
  }

  private onSocketClosed(): void {
    this.stopHeartbeat();
    if (this.stopped || this.statusValue === "rejected" || this.statusValue === "dropped" || this.statusValue === "closed") {
      return;
    }
    // Connection lost: reconnect with jittered exponential backoff.
    this.scheduleReconnect();
  }

  private onSocketError(): void {
    // A socket error is followed by "close"; the close handler schedules the reconnect.
    // Nothing to do here beyond avoiding an unhandled error.
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    this.clearReconnectTimer();
    this.attempt += 1;
    const delay = this.computeBackoffDelay(this.attempt);
    this.reconnectTimer = this.scheduler.setTimeout(() => {
      this.reconnectTimer = null;
      this.setStatus("connecting");
      this.connect();
    }, delay);
  }

  private computeBackoffDelay(attempt: number): number {
    // Exponential backoff bounded to [backoffBaseMs, backoffMaxMs], with jitter.
    const upper = Math.min(this.backoffMaxMs, this.backoffBaseMs * Math.pow(2, attempt));
    return this.backoffBaseMs + this.random() * (upper - this.backoffBaseMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      this.scheduler.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  // --- handshake -------------------------------------------------------------

  private startHandshakeTimeout(): void {
    this.clearHandshakeTimer();
    this.handshakeTimer = this.scheduler.setTimeout(() => {
      this.handshakeTimer = null;
      // Daemon never answered: treat as a failed registration and stop.
      this.stop();
      this.setStatus("rejected", "handshake timeout");
    }, this.handshakeTimeoutMs);
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer !== null) {
      this.scheduler.clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }

  // --- heartbeat -------------------------------------------------------------

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = this.scheduler.setInterval(() => {
      this.sendHeartbeat();
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      this.scheduler.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private sendHeartbeat(): void {
    if (this.stopped || !this.registered) return;
    this.enqueue(buildHeartbeat(this.opts.sessionId, this.generationValue));
  }

  // --- incoming frame handling ----------------------------------------------

  private onSocketData(chunk: Buffer): void {
    this.incoming += chunk.toString("utf8");
    // Enforce the 256 KiB frame cap on the accumulated buffer.
    if (Buffer.byteLength(this.incoming, "utf8") > MAX_FRAME_BYTES) {
      this.handleDrop("frame-too-large", `incoming buffer exceeds ${MAX_FRAME_BYTES}B`);
      return;
    }
    let newlineIndex: number;
    while ((newlineIndex = this.incoming.indexOf("\n")) !== -1) {
      const line = this.incoming.slice(0, newlineIndex);
      this.incoming = this.incoming.slice(newlineIndex + 1);
      this.handleIncomingLine(line);
      if (this.stopped || this.statusValue === "dropped") return;
    }
  }

  private handleIncomingLine(line: string): void {
    const outcome = decodeFrame(line);
    if (outcome.status === "ok") {
      this.handleDaemonFrame(outcome.frame);
    } else if (outcome.status === "drop") {
      this.handleDrop(outcome.code, outcome.detail);
    }
    // "ignored": unknown frame type; non-mutating, so ignore.
  }

  private handleDaemonFrame(frame: DaemonFrame): void {
    if (frame.type === "welcome") {
      this.handleWelcome(frame);
    } else if (frame.type === "reject") {
      this.handleReject(frame);
    } else if (frame.type === "command") {
      this.handleCommand(frame);
    }
  }

  private handleWelcome(frame: { session_id: string; generation: number }): void {
    if (frame.session_id !== this.opts.sessionId) {
      this.handleDrop("malformed", "welcome session_id mismatch");
      return;
    }
    this.clearHandshakeTimer();
    this.registered = true;
    this.everRegistered = true;
    this.attempt = 0;
    this.generationValue = frame.generation;
    this.startHeartbeat();
    this.setStatus("registered");
    this.opts.onWelcome?.(frame.session_id, frame.generation);
  }

  private handleReject(frame: { code: string }): void {
    this.clearHandshakeTimer();
    this.stopHeartbeat();
    this.registered = false;
    this.setStatus("rejected", frame.code);
    this.opts.onReject?.(frame.code);
    // A reject disables the bridge for this session: no reconnect loop.
    this.closeSocket();
  }

  private handleCommand(frame: CommandFrame): void {
    // Check the exact current generation before acting (stale generation -> reject).
    if (frame.generation !== this.generationValue) {
      this.sendReceipt(frame.request_id, "rejected", "stale-generation");
      return;
    }
    this.opts.onCommand?.(frame);
  }

  private sendReceipt(requestId: string, status: ReceiptStatus, code?: string): void {
    const input: { request_id: string; session_id: string; generation: number; status: ReceiptStatus; code: string | null } = {
      request_id: requestId,
      session_id: this.opts.sessionId,
      generation: this.generationValue,
      status,
      // The daemon receipt contract carries `code` (null when accepted,
      // matching tests/fixtures/ipc/receipt.json).
      code: code ?? null,
    };
    this.enqueue(buildReceipt(input));
  }

  private handleDrop(code: string, detail: string): void {
    this.stopHeartbeat();
    this.clearHandshakeTimer();
    this.clearReconnectTimer();
    this.registered = false;
    this.closeSocket();
    this.setStatus("dropped", detail);
  }

  // --- outbound frames -------------------------------------------------------

  private buildHello(): HelloFrame {
    const input: Parameters<typeof buildHello>[0] = {
      session_id: this.opts.sessionId,
      generation: this.generationValue,
      pid: this.opts.pid,
      project_path: this.opts.projectPath,
      capabilities: this.opts.capabilities,
      state: this.opts.state(),
      settled: this.opts.settled(),
    };
    if (this.opts.title !== undefined) input.title = this.opts.title;
    if (this.opts.model !== undefined) input.model = this.opts.model;
    return buildHello(input);
  }

  private buildSnapshot(): SnapshotFrame {
    const input: SnapshotInput = {
      session_id: this.opts.sessionId,
      generation: this.generationValue,
      state: this.opts.state(),
      settled: this.opts.settled(),
    };
    if (this.opts.title !== undefined) input.title = this.opts.title;
    if (this.opts.model !== undefined) input.model = this.opts.model;
    return buildSnapshot(input);
  }

  private sendBye(): void {
    const socket = this.socket;
    if (socket && !socket.destroyed && this.registered) {
      // Best effort, non-blocking: buffer the bye then initiate a clean end.
      socket.write(JSON.stringify(buildBye(this.opts.sessionId, this.generationValue)) + "\n");
      socket.end();
    }
  }

  /**
   * Enqueue one plugin frame (event/receipt/snapshot) through the bounded queue.
   *
   * Never blocks a caller: a full queue disconnects and re-registers with a snapshot, and
   * the call returns `false` so the producing hook can drop its work instead of growing.
   */
  send(frame: Record<string, unknown>): boolean {
    return this.enqueue(frame as unknown as PluginFrame);
  }

  // --- bounded queue + async drain ------------------------------------------

  private enqueue(frame: PluginFrame): boolean {
    if (this.stopped) return false;
    if (this.queue.length >= this.capacity) {
      // Overflow: never grow the queue. Disconnect, then re-register with a snapshot.
      this.handleOverflow();
      return false;
    }
    this.queue.push(frame);
    this.scheduleDrain();
    return true;
  }

  private handleOverflow(): void {
    // Drop pending frames (never grow the queue), disconnect, re-register.
    this.queue.length = 0;
    this.stopHeartbeat();
    this.clearReconnectTimer();
    this.closeSocket();
    this.registered = false;
    this.everRegistered = true;
    this.attempt = 0;
    this.setStatus("connecting");
    this.connect();
  }

  private scheduleDrain(): void {
    if (this.drainScheduled) return;
    this.drainScheduled = true;
    // Drain on a microtask so the producing hook is never blocked on I/O.
    void Promise.resolve().then(() => this.runDrain());
  }

  private async runDrain(): Promise<void> {
    try {
      while (!this.stopped && this.queue.length > 0) {
        const frame = this.queue[0];
        if (!frame) break;
        const socket = this.socket;
        if (!socket || socket.destroyed) break;
        const ok = this.rawWrite(frame);
        if (ok) {
          this.queue.shift();
        } else {
          // Socket buffer full: apply backpressure, retry after drain.
          await this.waitForSocketDrain();
        }
      }
    } finally {
      this.drainScheduled = false;
      // If frames landed while we were exiting and the socket is usable, re-pump.
      const socket = this.socket;
      if (this.queue.length > 0 && !this.stopped && socket && !socket.destroyed) {
        this.scheduleDrain();
      }
    }
  }

  private rawWrite(frame: PluginFrame): boolean {
    const socket = this.socket;
    if (!socket || socket.destroyed) return false;
    return socket.write(JSON.stringify(frame) + "\n", "utf8");
  }

  private waitForSocketDrain(): Promise<void> {
    const socket = this.socket;
    if (!socket || socket.destroyed) {
      return Promise.resolve();
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    const settle = () => {
      socket.off("drain", onDrain);
      socket.off("close", onClose);
      socket.off("error", onError);
      resolve();
    };
    const onDrain = () => settle();
    const onClose = () => settle();
    const onError = () => settle();
    socket.once("drain", onDrain);
    socket.once("close", onClose);
    socket.once("error", onError);
    return promise;
  }

  // --- status ----------------------------------------------------------------

  private setStatus(status: BridgeStatus, detail?: string): void {
    this.statusValue = status;
    this.opts.onStatus?.(status, detail);
  }

  private closeSocket(): void {
    const socket = this.socket;
    if (socket && !socket.destroyed) {
      socket.removeAllListeners();
      socket.destroy();
    }
    this.socket = null;
    this.incoming = "";
  }
}