/**
 * Local snapshot cache for the kanban board.
 *
 * The board needs GitHub to answer before it can draw, which takes seconds.
 * The last good model is therefore kept in the session file through
 * `appendEntry` and replayed on the next open, so the board draws at once and
 * only the refresh waits on the network.
 */

import type { KanbanModel } from "./kanban-model";

export const KANBAN_CACHE_TYPE = "com.mjaric.forge.kanban-snapshot";

/** One stored snapshot. `repo` keeps several projects apart in one session. */
export interface KanbanSnapshot {
  repo: string;
  model: KanbanModel;
  /** Epoch ms of the GitHub data the model was built from. */
  savedAt: number;
}

function snapshotOf(entry: unknown, repo: string): KanbanSnapshot | null {
  if (typeof entry !== "object" || entry === null || !("type" in entry)) return null;
  if (entry.type !== "custom" || !("customType" in entry)) return null;
  if (entry.customType !== KANBAN_CACHE_TYPE || !("data" in entry)) return null;
  const data = entry.data;
  if (typeof data !== "object" || data === null || !("repo" in data)) return null;
  if (data.repo !== repo || !("model" in data) || !("savedAt" in data)) return null;
  if (typeof data.savedAt !== "number") return null;
  const model = data.model;
  if (typeof model !== "object" || model === null || !("sections" in model)) return null;
  if (!Array.isArray(model.sections)) return null;
  return { repo, model: model as KanbanModel, savedAt: data.savedAt };
}

/** The newest usable snapshot for `repo`; malformed entries are skipped. */
export function readSnapshot(entries: readonly unknown[], repo: string): KanbanSnapshot | null {
  let found: KanbanSnapshot | null = null;
  for (const entry of entries) {
    const candidate = snapshotOf(entry, repo);
    if (candidate !== null && (found === null || candidate.savedAt > found.savedAt)) {
      found = candidate;
    }
  }
  return found;
}

/** Render the age shown next to the board while fresh data is loading. */
export function describeAge(savedAt: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - savedAt) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
