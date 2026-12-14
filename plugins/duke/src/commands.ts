/**
 * Command admission for the duke companion plugin (task B18.1: `prompt`).
 *
 * The daemon may send `command` frames to the plugin; this adapter validates each
 * command against the local session and emits exactly one `receipt` frame per
 * command. It is the plugin-side guard equivalent of the daemon's SendPrompt
 * admission (docs/spec/SYSTEM-SPEC.md "State and API semantics"): the frame's
 * generation must match the session's current generation, the session must be idle
 * before a prompt is submitted, and a prompt must be a non-empty plain prompt
 * (never a slash command, including a leading slash after trim).
 *
 * Admission outcomes map onto the daemon's receipt contract (SYSTEM-SPEC
 * "Error mapping"):
 * - stale generation or busy session -> rejected / FAILED_PRECONDITION
 * - empty or slash prompt            -> rejected / INVALID_ARGUMENT
 * - non-prompt action (this slice)   -> rejected / UNIMPLEMENTED
 * - send throws / outcome unknown    -> uncertain / ADMISSION_UNKNOWN (never retried)
 *
 * `abort` (B18.2) is admitted only while the session is busy: aborting an idle
 * session is a no-op the runtime cannot acknowledge, so it is refused rather than
 * reported as a successful abort.
 *
 * No network, no timers, no process control live here: `CommandHost` is the only
 * seam and the connection bridge owns the outbound queue.
 */

import { IPC_VERSION, type ReceiptStatus } from "./protocol.ts";

/** The local session surface the command adapter is allowed to use. */
export interface CommandHost {
  isIdle: () => boolean;
  currentGeneration: () => number;
  sendUserMessage: (text: string) => Promise<void>;
  /** Abort the active turn; throws when the runtime cannot acknowledge it. */
  abortTurn: () => void;
  emitReceipt: (frame: Record<string, unknown>) => void;
}

/** Default receipt-cache bound: dedupe a burst of requests, stay bounded in memory. */
const DEFAULT_RECEIPTS_CAPACITY = 32;

/**
 * Handles one daemon `command` frame at a time and always emits exactly one
 * `receipt` frame. A duplicate `request_id` is answered from a bounded cache
 * (insertion-order eviction) without re-invoking the session; a send whose outcome
 * is unknown is reported `uncertain` and never retried.
 */
export class CommandAdapter {
  private readonly host: CommandHost;
  private readonly receiptsCapacity: number;
  /** request_id -> most recent receipt; Map preserves insertion order for eviction. */
  private readonly receiptCache = new Map<string, Record<string, unknown>>();

  constructor(host: CommandHost, opts?: { receiptsCapacity?: number }) {
    this.host = host;
    this.receiptsCapacity = Math.max(0, opts?.receiptsCapacity ?? DEFAULT_RECEIPTS_CAPACITY);
  }

  /**
   * Validate and act on one daemon command frame, then emit exactly one receipt.
   * Resolves after the receipt is emitted. A rejected send is reported `uncertain`
   * with code `ADMISSION_UNKNOWN` and is never retried automatically.
   */
  async handle(frame: Record<string, unknown>): Promise<void> {
    const requestId = typeof frame["request_id"] === "string" ? (frame["request_id"] as string) : "";
    const sessionId = typeof frame["session_id"] === "string" ? (frame["session_id"] as string) : "";

    // Duplicate request_id: re-emit the cached receipt; never re-execute the command.
    if (requestId !== "") {
      const cached = this.receiptCache.get(requestId);
      if (cached !== undefined) {
        this.host.emitReceipt(cached);
        return;
      }
    }

    const action = frame["action"];
    const generation = typeof frame["generation"] === "number" ? (frame["generation"] as number) : undefined;
    const textField = frame["text"];

    let status: ReceiptStatus;
    let code: string | null = null;

    if (action === "abort") {
      // Abort acts on an active turn: refuse when the session is already idle, and refuse
      // a stale generation exactly like a prompt.
      if (generation !== this.host.currentGeneration() || this.host.isIdle()) {
        status = "rejected";
        code = "FAILED_PRECONDITION";
      } else {
        try {
          this.host.abortTurn();
          status = "accepted";
        } catch {
          // The runtime cannot acknowledge the abort: report uncertain, never retry.
          status = "uncertain";
          code = "ADMISSION_UNKNOWN";
        }
      }
    } else if (action !== "prompt") {
      // Any other action is not part of local IPC v1.
      status = "rejected";
      code = "UNIMPLEMENTED";
    } else if (generation !== this.host.currentGeneration()) {
      // Stale generation: the session was replaced/branched/reset; the command is invalid.
      status = "rejected";
      code = "FAILED_PRECONDITION";
    } else if (!this.host.isIdle()) {
      // Busy session: do not queue; reject so the controller can retry when idle.
      status = "rejected";
      code = "FAILED_PRECONDITION";
    } else {
      // Validate on the trimmed form but send the user's original text: trimming the
      // payload would silently alter the prompt content.
      const raw = typeof textField === "string" ? textField : "";
      const trimmed = raw.trim();
      if (trimmed === "" || trimmed.startsWith("/")) {
        // Empty/whitespace prompt or slash-command expansion: invalid argument.
        status = "rejected";
        code = "INVALID_ARGUMENT";
      } else {
        try {
          await this.host.sendUserMessage(raw);
          status = "accepted";
        } catch {
          // Send outcome is unknown after a throw: report uncertain; never retry.
          status = "uncertain";
          code = "ADMISSION_UNKNOWN";
        }
      }
    }

    const receipt: Record<string, unknown> = {
      v: IPC_VERSION,
      type: "receipt",
      request_id: requestId,
      session_id: sessionId,
      generation: this.host.currentGeneration(),
      status,
      code,
    };
    this.remember(requestId, receipt);
    this.host.emitReceipt(receipt);
  }

  /** Store a receipt, evicting the least recently inserted entry once past capacity. */
  private remember(requestId: string, receipt: Record<string, unknown>): void {
    if (this.receiptsCapacity <= 0 || requestId === "") return;
    this.receiptCache.set(requestId, receipt);
    while (this.receiptCache.size > this.receiptsCapacity) {
      const oldest = this.receiptCache.keys().next().value;
      if (oldest === undefined) break;
      this.receiptCache.delete(oldest);
    }
  }
}