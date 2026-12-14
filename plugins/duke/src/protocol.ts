/**
 * Local IPC v1 wire contract (BACKEND-SPEC "TUI plugin and IPC v1").
 *
 * Newline-delimited JSON frames on a per-user Unix socket. Every frame carries
 * `v: 1` and a `type`; remaining fields are per-type. This module is the single
 * source of truth for the plugin side of the contract: typed frame shapes,
 * builders for plugin->daemon frames, and `decodeFrame` for daemon->plugin
 * frames. The Rust side owns the canonical schema/fixtures (duke task B14);
 * the field names below mirror the spec prose exactly and must stay in sync
 * with it.
 *
 * Limits enforced here (BACKEND-SPEC / SYSTEM-SPEC NFR-02):
 * - max frame size 256 KiB (overflow => disconnect + re-register)
 * - max entry/prompt text 16 KiB
 * - session generation starts at 1; session ids are opaque UUID strings
 */

/** Protocol version for local IPC v1 frames. */
export const IPC_VERSION = 1 as const;

/** Maximum serialized frame size: 256 KiB. Larger frames are a protocol error. */
export const MAX_FRAME_BYTES = 256 * 1024;

/** Maximum text payload (entry text / prompt text): 16 KiB. */
export const MAX_TEXT_BYTES = 16 * 1024;

/**
 * Session lifecycle state. Wire form is the PascalCase vocabulary mirrored from
 * the daemon domain `SessionState` enum (docs/ipc/v1/schema.json
 * $defs.sessionState and tests/fixtures/ipc), e.g. `WaitingInput`. Precedence
 * (SYSTEM-SPEC): Exited/Failed > Unreachable > WaitingInput > Working >
 * WaitingAsync > Idle; unknown is `Unspecified`.
 */
export const SESSION_STATES = [
  "Unspecified",
  "Starting",
  "Idle",
  "WaitingAsync",
  "Working",
  "WaitingInput",
  "Unreachable",
  "Exited",
  "Failed",
] as const;
export type SessionState = (typeof SESSION_STATES)[number];

/**
 * Session capability bits, mirrored from the daemon domain `Capability` enum.
 * A TUI session registered by this plugin advertises `observe`; `prompt` and
 * `abort` are only advertised once the command adapter has verified safe,
 * guard-equivalent delivery (duke task B18). The daemon rejects unadvertised
 * actions.
 */
export const CAPABILITIES = [
  "observe",
  "prompt",
  "abort",
  "forge-dispatch",
  "forge-list",
  "answer-input",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** Pending-input kind (daemon domain `InputKind`, PascalCase on the wire). */
export const INPUT_KINDS = ["Unspecified", "Approval", "Question", "Other"] as const;
export type InputKind = (typeof INPUT_KINDS)[number];

/** Operation admission receipt status (BACKEND-SPEC command/receipt). */
export const RECEIPT_STATUSES = ["accepted", "rejected", "uncertain"] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

/** Command action a controller may request. */
export const COMMAND_ACTIONS = ["prompt", "abort"] as const;
export type CommandAction = (typeof COMMAND_ACTIONS)[number];

/** Envelope shared by every frame. */
export interface FrameEnvelope {
  v: typeof IPC_VERSION;
  type: string;
}

/** Sanitized pending input awaiting a response (never secrets/hidden reasoning). */
export interface PendingInputInfo {
  input_id: string;
  kind: InputKind;
  title: string;
  local_only: boolean;
}

// ---------------------------------------------------------------------------
// plugin -> daemon
// ---------------------------------------------------------------------------

export interface HelloFrame extends FrameEnvelope {
  type: "hello";
  session_id: string;
  generation: number;
  pid: number;
  project_path: string;
  title?: string;
  model?: string;
  capabilities: Capability[];
  state: SessionState;
  settled: boolean | null;
}

export interface SnapshotFrame extends FrameEnvelope {
  type: "snapshot";
  session_id: string;
  generation: number;
  state: SessionState;
  settled: boolean | null;
  title?: string;
  model?: string;
  pending_input?: PendingInputInfo;
}

export interface TranscriptEntry {
  entry_id: string;
  revision: number;
  ordinal: number;
  kind: string;
  text: string;
  parent_id?: string;
  finalized: boolean;
  activity_state: string;
}

export interface EventFrame extends FrameEnvelope {
  type: "event";
  session_id: string;
  generation: number;
  entry: TranscriptEntry;
}

export interface HeartbeatFrame extends FrameEnvelope {
  type: "heartbeat";
  session_id: string;
  generation: number;
}

export interface ByeFrame extends FrameEnvelope {
  type: "bye";
  session_id: string;
  generation: number;
}

export interface ReceiptFrame extends FrameEnvelope {
  type: "receipt";
  request_id: string;
  session_id: string;
  generation: number;
  status: ReceiptStatus;
  code?: string | null;
}

// ---------------------------------------------------------------------------
// daemon -> plugin
// ---------------------------------------------------------------------------

export interface WelcomeFrame extends FrameEnvelope {
  type: "welcome";
  session_id: string;
  generation: number;
}

export interface RejectFrame extends FrameEnvelope {
  type: "reject";
  code: string;
}

export interface CommandFrame extends FrameEnvelope {
  type: "command";
  request_id: string;
  session_id: string;
  generation: number;
  action: CommandAction;
  text?: string;
}

/** Every frame type the daemon may send to the plugin. */
export type DaemonFrame = WelcomeFrame | RejectFrame | CommandFrame;

/** Every frame type the plugin may send to the daemon. */
export type PluginFrame = HelloFrame | SnapshotFrame | EventFrame | HeartbeatFrame | ByeFrame | ReceiptFrame;

// ---------------------------------------------------------------------------
// Builders (plugin -> daemon)
// ---------------------------------------------------------------------------

export interface HelloInput {
  session_id: string;
  generation: number;
  pid: number;
  project_path: string;
  title?: string;
  model?: string;
  capabilities: Capability[];
  state: SessionState;
  settled: boolean | null;
}

export interface SnapshotInput {
  session_id: string;
  generation: number;
  state: SessionState;
  settled: boolean | null;
  title?: string;
  model?: string;
  pending_input?: PendingInputInfo;
}

export interface ReceiptInput {
  request_id: string;
  session_id: string;
  generation: number;
  status: ReceiptStatus;
  code?: string | null;
}

function frame<T extends FrameEnvelope>(type: T["type"], fields: Omit<T, "v" | "type">): T {
  return { v: IPC_VERSION, type, ...fields } as T;
}

export function buildHello(input: HelloInput): HelloFrame {
  return frame<HelloFrame>("hello", { ...input });
}

export function buildSnapshot(input: SnapshotInput): SnapshotFrame {
  return frame<SnapshotFrame>("snapshot", { ...input });
}

export function buildEvent(sessionId: string, generation: number, entry: TranscriptEntry): EventFrame {
  return frame<EventFrame>("event", { session_id: sessionId, generation, entry });
}

export function buildHeartbeat(sessionId: string, generation: number): HeartbeatFrame {
  return frame<HeartbeatFrame>("heartbeat", { session_id: sessionId, generation });
}

export function buildBye(sessionId: string, generation: number): ByeFrame {
  return frame<ByeFrame>("bye", { session_id: sessionId, generation });
}

export function buildReceipt(input: ReceiptInput): ReceiptFrame {
  return frame<ReceiptFrame>("receipt", { ...input });
}

// ---------------------------------------------------------------------------
// decodeFrame (daemon -> plugin)
// ---------------------------------------------------------------------------

export type DecodeErrorCode = "bad-version" | "frame-too-large" | "malformed";

export type DecodeOutcome =
  | { status: "ok"; frame: DaemonFrame }
  | { status: "ignored"; type: string }
  | { status: "drop"; code: DecodeErrorCode; detail: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isGeneration(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isSessionState(value: unknown): value is SessionState {
  return typeof value === "string" && (SESSION_STATES as readonly string[]).includes(value);
}

/**
 * Decode one daemon->plugin frame line.
 *
 * Enforces the wire limits: a frame larger than 256 KiB is `frame-too-large`,
 * a wrong/missing `v` is `bad-version`, and a malformed identity or command
 * frame is `malformed`. Unknown frame types are reported as `ignored` (the
 * caller must not mutate on them). The caller drops the connection on any
 * `drop` outcome.
 *
 * Accepts the raw line text (without the trailing newline) or its bytes.
 */
export function decodeFrame(raw: string | Uint8Array): DecodeOutcome {
  let text: string;
  if (typeof raw === "string") {
    text = raw;
  } else {
    if (raw.byteLength > MAX_FRAME_BYTES) {
      return { status: "drop", code: "frame-too-large", detail: `frame ${raw.byteLength}B > ${MAX_FRAME_BYTES}B` };
    }
    text = new TextDecoder().decode(raw);
  }

  if (new TextEncoder().encode(text).byteLength > MAX_FRAME_BYTES) {
    return { status: "drop", code: "frame-too-large", detail: `frame exceeds ${MAX_FRAME_BYTES}B` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { status: "drop", code: "malformed", detail: "frame is not valid JSON" };
  }

  if (!isObject(parsed)) {
    return { status: "drop", code: "malformed", detail: "frame is not a JSON object" };
  }

  const record = parsed;
  if (record["v"] !== IPC_VERSION) {
    return { status: "drop", code: "bad-version", detail: `v must be ${IPC_VERSION}` };
  }

  const type = record["type"];
  if (type === "welcome") {
    if (!isNonEmptyString(record["session_id"]) || !isGeneration(record["generation"])) {
      return { status: "drop", code: "malformed", detail: "welcome frame missing session_id/generation" };
    }
    return { status: "ok", frame: { v: IPC_VERSION, type: "welcome", session_id: record["session_id"], generation: record["generation"] } };
  }

  if (type === "reject") {
    if (!isNonEmptyString(record["code"])) {
      return { status: "drop", code: "malformed", detail: "reject frame missing code" };
    }
    return { status: "ok", frame: { v: IPC_VERSION, type: "reject", code: record["code"] } };
  }

  if (type === "command") {
    const sessionId = record["session_id"];
    const generation = record["generation"];
    const requestId = record["request_id"];
    const action = record["action"];
    const textField = record["text"];
    if (!isNonEmptyString(sessionId) || !isGeneration(generation) || !isNonEmptyString(requestId)) {
      return { status: "drop", code: "malformed", detail: "command frame missing identity" };
    }
    if (action !== "prompt" && action !== "abort") {
      return { status: "drop", code: "malformed", detail: "command action must be prompt or abort" };
    }
    if (action === "prompt") {
      if (!isNonEmptyString(textField)) {
        return { status: "drop", code: "malformed", detail: "prompt command missing text" };
      }
      if (new TextEncoder().encode(textField).byteLength > MAX_TEXT_BYTES) {
        return { status: "drop", code: "malformed", detail: `prompt text exceeds ${MAX_TEXT_BYTES}B` };
      }
    }
    const command: CommandFrame = {
      v: IPC_VERSION,
      type: "command",
      session_id: sessionId,
      generation,
      request_id: requestId,
      action,
    };
    if (textField !== undefined) command.text = textField as string;
    return { status: "ok", frame: command };
  }

  // Unknown type: ignore (non-mutating); never drop solely for an unknown type.
  return { status: "ignored", type: typeof type === "string" ? type : "<non-string>" };
}