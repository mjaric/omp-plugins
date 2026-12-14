/**
 * Plugin-side normalization of assistant text into IPC v1 `event` entries
 * (slice B17.1).
 *
 * A TextNormalizer is bound to one session generation. It accumulates the
 * assistant's text deltas for the current turn and emits on demand — the
 * plugin bridge drives the cadence by calling `takeThrottled`/`finalize`, so
 * there are no timers here. Entries are full-revision and bounded: text never
 * exceeds the 16 KiB protocol cap, and entry ids derive from a monotonic
 * counter plus the session id, never from entry text.
 *
 * `pushDelta` is fed assistant text deltas only; callers must not feed raw
 * tool output or hidden reasoning into it.
 */

import { IPC_VERSION, MAX_TEXT_BYTES } from "./protocol";

/** Session identity a normalization stream is bound to. */
export interface NormalizeInput {
  sessionId: string;
  generation: number;
}

/** One normalized transcript entry as emitted in an IPC v1 `event` frame. */
export interface NormalizedText {
  entryId: string;
  revision: number;
  ordinal: number;
  text: string;
  finalized: boolean;
}

/** Marker appended when a turn's text exceeds the 16 KiB protocol cap. */
const TRUNCATION_MARKER = "…[truncated]";

/** Cap text at the protocol limit, keeping the cut on a UTF-8 code point boundary. */
function capText(text: string): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength <= MAX_TEXT_BYTES) return text;
  const markerBytes = new TextEncoder().encode(TRUNCATION_MARKER).byteLength;
  let end = MAX_TEXT_BYTES - markerBytes;
  while (end > 0) {
    const byte = bytes[end];
    if (byte === undefined || (byte & 0xc0) !== 0x80) break;
    end -= 1;
  }
  return new TextDecoder().decode(bytes.subarray(0, end)) + TRUNCATION_MARKER;
}

export class TextNormalizer {
  private readonly sessionId: string;
  private generation: number;
  /** Monotonic entry counter; entry ids derive from it, never from text. */
  private entrySeq = 0;
  /** Ordinal of the current turn: starts at 1, +1 per finalized turn. */
  private ordinal = 1;
  /** Revisions emitted for the current turn; the first emit is revision 1. */
  private revision = 0;
  private buffer = "";
  /** Whether the current turn holds content and is not yet finalized. */
  private open = false;
  /** Whether content changed since the last emit. */
  private dirty = false;

  constructor(input: NormalizeInput) {
    this.sessionId = input.sessionId;
    this.generation = input.generation;
  }

  /** Accumulate an assistant text delta; emits nothing until the throttle/window closes. */
  pushDelta(delta: string): void {
    if (delta.length === 0) return;
    if (!this.open) {
      this.entrySeq += 1;
      this.revision = 0;
      this.buffer = "";
      this.open = true;
    }
    this.buffer += delta;
    this.dirty = true;
  }

  /** Close the current entry and return the final full-revision entry exactly once. */
  finalize(): NormalizedText | null {
    if (!this.open) return null;
    this.revision += 1;
    const entry = this.buildEntry(true);
    this.open = false;
    this.dirty = false;
    this.buffer = "";
    this.ordinal += 1;
    return entry;
  }

  /** The throttled intermediate revision, or null when nothing changed since the last emit. */
  takeThrottled(): NormalizedText | null {
    if (!this.open || !this.dirty) return null;
    this.revision += 1;
    this.dirty = false;
    return this.buildEntry(false);
  }

  /** Frame builder for a normalized entry, stamped with sessionId + generation. */
  toEventFrame(entry: NormalizedText): Record<string, unknown> {
    return {
      v: IPC_VERSION,
      type: "event",
      session_id: this.sessionId,
      generation: this.generation,
      entry: {
        entry_id: entry.entryId,
        revision: entry.revision,
        ordinal: entry.ordinal,
        kind: "Assistant",
        text: entry.text,
        parent_id: null,
        finalized: entry.finalized,
        activity_state: null,
      },
    };
  }

  /** Increase generation on branch/switch/reset; later frames carry the new generation. */
  setGeneration(generation: number): void {
    // The open entry belongs to the old generation: close it before the bump.
    if (this.open) this.finalize();
    this.generation = generation;
  }

  private buildEntry(finalized: boolean): NormalizedText {
    return {
      entryId: `${this.sessionId}:entry:${this.entrySeq}`,
      revision: this.revision,
      ordinal: this.ordinal,
      text: capText(this.buffer),
      finalized,
    };
  }
}