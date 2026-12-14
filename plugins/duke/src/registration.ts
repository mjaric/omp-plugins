/**
 * Duke session registration lifecycle (plugin task B16).
 *
 * Registers the *main* TUI session with the duke daemon over the local IPC v1
 * Unix socket. Subagent factory sessions are **not** independent duke sessions:
 * `start` is a no-op for `kind === "sub"`, so a subagent never opens a socket.
 *
 * The daemon's identity for a session is (host_id, session_id, generation) — never
 * the PID. This module therefore owns a plugin-generated UUID as the remote
 * `session_id` for the lifetime of the registered session, reports the daemon
 * process PID separately for diagnostics, and lets the daemon assign/advance the
 * `generation` via its `welcome` frame.
 *
 * Lifecycle (BACKEND-SPEC "TUI plugin and IPC v1"):
 * - connect + `hello` (generation 1) on `start` for a main session;
 * - adopt the daemon `generation` from `welcome`;
 * - `heartbeat` every 5s, `bye` on clean shutdown;
 * - on connection loss, reconnect with jittered exponential backoff and
 *   re-register with a fresh `snapshot` (never replay commands);
 * - on `reject`, disable the bridge for this session (no reconnect loop).
 *
 * Nothing here blocks a hook: every entry point returns immediately and the
 * underlying `DukeBridge` drains a bounded outbound queue on its own async loop.
 */

import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { type BridgeScheduler, type BridgeStatus, DukeBridge } from "./connection.ts";
import type { Capability, CommandFrame, SessionState } from "./protocol.ts";
import { resolveSocketPath } from "./socket-path.ts";

/** The capabilities this plugin advertises while it only observes. */
const BASELINE_CAPABILITIES: readonly Capability[] = ["observe"];

/** Identity of the session this plugin would register with the daemon. */
export interface SessionIdentity {
  /** `"main"` for a top-level TUI session; `"sub"` for any spawned subagent. */
  kind: "main" | "sub";
  /** Project working directory (resolved locally by the host). */
  projectPath: string;
  /** Human-readable session title, if the host exposes one. */
  title?: string;
  /** Model identifier, if the host exposes one. */
  model?: string;
  /** Current lifecycle state; polled lazily so snapshots stay fresh. */
  state: () => SessionState;
  /** Whether the session has no pending work; `null` when unknown. */
  settled: () => boolean | null;
}

/** Tunables and observers for the registration bridge. */
export interface RegistrationOptions {
  /** Absolute path to the daemon IPC socket. Defaults to the platform path. */
  socketPath?: string;
  /** Time source; defaults to system timers. Tests inject a virtual clock. */
  scheduler?: BridgeScheduler;
  /** Random source for reconnect jitter; defaults to `Math.random`. */
  random?: () => number;
  /** Heartbeat interval; defaults to 5s. */
  heartbeatIntervalMs?: number;
  /** Handshake timeout; defaults to 10s. */
  handshakeTimeoutMs?: number;
  /** Reconnect backoff floor; defaults to 500ms. */
  backoffBaseMs?: number;
  /** Reconnect backoff ceiling; defaults to 15s. */
  backoffMaxMs?: number;
  /** Outbound queue capacity; defaults to 64 frames. */
  queueCapacity?: number;
  /** Called on every status transition. */
  onStatus?: (status: BridgeStatus, detail?: string) => void;
  /** Called when the daemon accepts the registration. */
  onWelcome?: (sessionId: string, generation: number) => void;
  /** Called when the daemon rejects the registration; disables reconnect. */
  onReject?: (code: string) => void;
  /** Called for each accepted command (generation already validated). */
  onCommand?: (command: CommandFrame) => void;
}

/**
 * Owns the daemon connection for one main session. Construct, `start` with a
 * main identity, and `stop` on shutdown. Subagent identities are ignored.
 */
export class DukeRegistration {
  private readonly opts: RegistrationOptions;
  private bridge: DukeBridge | null = null;
  private sessionId: string | null = null;
  private generationValue = 0;
  private statusValue: BridgeStatus = "idle";
  private enabled = true;

  constructor(opts: RegistrationOptions = {}) {
    this.opts = opts;
  }

  /** Current lifecycle status reported to observers. */
  get status(): BridgeStatus {
    return this.statusValue;
  }

  /** The plugin-owned remote session id, if a main session is registered. */
  get registeredSessionId(): string | null {
    return this.sessionId;
  }

  /** The current generation (adopted from the daemon `welcome`). */
  get generation(): number {
    return this.generationValue;
  }

  /** Whether a main session is currently connected and registered. */
  get isRegistered(): boolean {
    return this.bridge !== null && this.bridge.isRegistered;
  }

  /**
   * Register a session with the daemon.
   *
   * Only `kind === "main"` connects; a `"sub"` identity is a no-op so subagent
   * factory sessions never become independent duke sessions. Returns immediately.
   */
  start(identity: SessionIdentity): void {
    if (identity.kind !== "main") {
      // Subagent factory registrations are not independent duke sessions.
      return;
    }
    if (!this.enabled) {
      // A previous reject disabled the bridge; keep it disabled for this session.
      return;
    }
    void identity; // fields consumed below
    const id = randomUUID();
    this.sessionId = id;
    this.generationValue = 1;
    this.bridge = new DukeBridge({
      socketPath: this.opts.socketPath ?? defaultSocketPath(),
      sessionId: id,
      generation: 1,
      pid: process.pid,
      projectPath: identity.projectPath,
      ...(identity.title !== undefined ? { title: identity.title } : {}),
      ...(identity.model !== undefined ? { model: identity.model } : {}),
      capabilities: [...BASELINE_CAPABILITIES],
      state: identity.state,
      settled: identity.settled,
      ...(this.opts.heartbeatIntervalMs !== undefined
        ? { heartbeatIntervalMs: this.opts.heartbeatIntervalMs }
        : {}),
      ...(this.opts.handshakeTimeoutMs !== undefined
        ? { handshakeTimeoutMs: this.opts.handshakeTimeoutMs }
        : {}),
      ...(this.opts.backoffBaseMs !== undefined ? { backoffBaseMs: this.opts.backoffBaseMs } : {}),
      ...(this.opts.backoffMaxMs !== undefined ? { backoffMaxMs: this.opts.backoffMaxMs } : {}),
      ...(this.opts.queueCapacity !== undefined ? { queueCapacity: this.opts.queueCapacity } : {}),
      ...(this.opts.scheduler !== undefined ? { scheduler: this.opts.scheduler } : {}),
      ...(this.opts.random !== undefined ? { random: this.opts.random } : {}),
      onStatus: (status, detail) => {
        this.statusValue = status;
        this.opts.onStatus?.(status, detail);
      },
      onWelcome: (sid, generation) => {
        this.generationValue = generation;
        this.opts.onWelcome?.(sid, generation);
      },
      onReject: code => {
        // A reject disables the bridge for this session: no reconnect loop.
        this.enabled = false;
        this.statusValue = "rejected";
        this.opts.onReject?.(code);
      },
      onCommand: command => {
        this.opts.onCommand?.(command);
      },
    });
    this.statusValue = "connecting";
    this.bridge.start();
  }

  /**
   * Enqueue one frame for the daemon through the bridge's bounded queue.
   *
   * Returns `false` when there is no bridge or the queue overflowed (the bridge then
   * reconnects and re-registers with a snapshot). Never blocks the caller.
   */
  send(frame: Record<string, unknown>): boolean {
    return this.bridge?.send(frame) ?? false;
  }

  /** Increase the generation (branch/switch/reset) and re-register with a snapshot. */
  bumpGeneration(): number {
    if (this.bridge) {
      this.generationValue = this.bridge.bumpGeneration();
    }
    return this.generationValue;
  }

  /** Clean shutdown: send `bye`, close the socket. Returns immediately. */
  stop(): void {
    if (this.bridge) {
      this.bridge.stop();
      this.bridge = null;
      this.sessionId = null;
      this.generationValue = 0;
      this.statusValue = "closed";
    }
  }

}

/** Resolve the default platform socket path (overridable via `DUKE_SOCKET`). */
function defaultSocketPath(): string {
  return resolveSocketPath({
    platform: process.platform,
    home: homedir(),
    ...(process.env['XDG_STATE_HOME'] !== undefined
      ? { xdgStateHome: process.env['XDG_STATE_HOME'] }
      : {}),
    ...(process.env['DUKE_SOCKET'] !== undefined
      ? { dukeSocket: process.env['DUKE_SOCKET'] }
      : {}),
  });
}