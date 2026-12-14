/**
 * B17.2 — Tool/subagent activity summaries as full-revision IPC event frames.
 *
 * Every recorded activity maps to a `TranscriptEntry`-shaped event frame for the
 * registered session. The text is a fixed state summary only: never tool
 * parameters, output, file paths or model text (BACKEND-SPEC: no secrets or
 * hidden reasoning reach the wire).
 */

import { IPC_VERSION } from "./protocol";

/** Maximum number of activities tracked at once; older ids are evicted beyond this bound. */
export const MAX_TRACKED = 128;

/** Session context an ActivitySummaries instance reports frames for. */
export interface SummaryInput {
  sessionId: string;
  generation: number;
  nextOrdinal: () => number;
}

/** One tool or subagent lifecycle observation. */
export interface ToolActivity {
  id: string;
  state: "running" | "done" | "failed";
  kind: "tool" | "subagent";
}

interface TrackedActivity {
  kind: "tool" | "subagent";
  state: "running" | "done" | "failed";
  revision: number;
  ordinal: number;
  order: number;
}

/**
 * Tracks tool/subagent activities for one session and emits full-revision
 * `event` frames on every record. Entry ids are stable per activity id
 * (`${sessionId}:activity:${id}`); revisions increment per record; ordinals are
 * assigned only on first record of an id. Tracked state is bounded by
 * MAX_TRACKED: finished ids are evicted first, then the oldest id.
 */
export class ActivitySummaries {
  #sessionId: string;
  #generation: number;
  #nextOrdinal: () => number;
  #tracked: Map<string, TrackedActivity> = new Map();
  #order = 0;

  constructor(input: SummaryInput) {
    this.#sessionId = input.sessionId;
    this.#generation = input.generation;
    this.#nextOrdinal = input.nextOrdinal;
  }

  /** Number of tracked activities (bounded by MAX_TRACKED). */
  get tracked(): number {
    return this.#tracked.size;
  }

  /**
   * Record a tool/subagent start/update/end; returns the full-revision event
   * frame to emit, or null when there is nothing to emit.
   */
  record(activity: ToolActivity): Record<string, unknown> | null {
    let entry = this.#tracked.get(activity.id);
    if (entry === undefined) {
      this.#makeRoom();
      entry = {
        kind: activity.kind,
        state: activity.state,
        revision: 1,
        ordinal: this.#nextOrdinal(),
        order: this.#order++,
      };
      this.#tracked.set(activity.id, entry);
    } else {
      entry.state = activity.state;
      entry.revision += 1;
    }
    return {
      v: IPC_VERSION,
      type: "event",
      session_id: this.#sessionId,
      generation: this.#generation,
      entry: {
        entry_id: `${this.#sessionId}:activity:${activity.id}`,
        revision: entry.revision,
        ordinal: entry.ordinal,
        kind: entry.kind === "subagent" ? "Subagent" : "Tool",
        text: `${entry.kind} ${entry.state}`,
        parent_id: null,
        finalized: entry.state !== "running",
        activity_state: entry.state,
      },
    };
  }

  /** Drop state for a finished id; further records of it start a fresh revision. */
  forget(id: string): void {
    this.#tracked.delete(id);
  }

  /** Evict the oldest finished id first, then the oldest id, to stay within MAX_TRACKED. */
  #makeRoom(): void {
    if (this.#tracked.size < MAX_TRACKED) return;
    let victim: string | undefined;
    let victimOrder = Number.POSITIVE_INFINITY;
    for (const [id, entry] of this.#tracked) {
      if (entry.state === "done" || entry.state === "failed") {
        if (entry.order < victimOrder) {
          victim = id;
          victimOrder = entry.order;
        }
      }
    }
    if (victim === undefined) {
      for (const [id, entry] of this.#tracked) {
        if (entry.order < victimOrder) {
          victim = id;
          victimOrder = entry.order;
        }
      }
    }
    if (victim !== undefined) this.#tracked.delete(victim);
  }
}