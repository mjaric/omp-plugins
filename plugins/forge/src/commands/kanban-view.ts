/**
 * Interactive kanban view — a host `custom` overlay component.
 *
 * The view is a pure function of a {@link KanbanModel}: keys only move the
 * cursor or ask the owner to refresh/act. Closing is the host's job (`esc`),
 * so the view never draws a frame it cannot leave.
 *
 * While the owner reports a sync in progress (or failed), the view still
 * draws the last model and lets the cursor move, but it does not forward
 * actions: nothing may change board state from possibly stale data.
 */

import type { Theme, ThemeColor } from "@oh-my-pi/pi-tui";
import {
  KANBAN_GLYPHS,
  type KanbanItem,
  type KanbanModel,
  type KanbanSectionId,
} from "./kanban-model";

export type KanbanActionKind = "dispatch" | "review" | "decide" | "cancel" | "show";

/** What Enter (or the worker cancel key) asks the owner to do. */
export interface KanbanAction {
  action: KanbanActionKind;
  issue: number;
}

/** Freshness of the drawn data. Actions are forwarded only while `idle`. */
export type SyncState = "idle" | "syncing" | "failed";

export interface KanbanViewOptions {
  onAction(action: KanbanAction): void;
  onRefresh(): void;
  /** Called on Esc; only the owner can close the overlay. */
  onClose(): void;
}

/** The host component: rows to draw, raw key input, and fresh data. */
export interface KanbanView {
  render(width: number): string[];
  handleInput(data: string): void;
  /** Replace the drawn model after a refresh; the cursor is clamped. */
  setModel(model: KanbanModel): void;
  /** Show whether the drawn data is fresh; actions wait for `idle`. */
  setSyncState(state: SyncState, note?: string): void;
}

const SECTION_COLORS: Record<KanbanSectionId, ThemeColor> = {
  decisions: "error",
  startNow: "accent",
  inProgress: "warning",
  review: "accent",
  waiting: "muted",
};

const PRIMARY_ACTION: Record<KanbanSectionId, KanbanActionKind> = {
  decisions: "decide",
  startNow: "dispatch",
  inProgress: "show",
  review: "review",
  waiting: "show",
};

/**
 * Keys in every form the terminal sends them: the legacy escape sequence and
 * the Kitty keyboard protocol's code-point form (`esc` arrives as ESC + "27u").
 */
const UP_KEYS = new Set(["\u001b[A", "\u001b[1;5A", "up", "k", "\u001b[97u", "\u001b[107u"]);
const DOWN_KEYS = new Set(["\u001b[B", "\u001b[1;5B", "down", "j", "\u001b[106u", "\u001b[74u"]);
const ENTER_KEYS = new Set(["\r", "\n", "enter", "\u001b[13u"]);
const ESC_KEYS = new Set(["\u001b", "escape", "esc", "\u001b[27u"]);
const FOOTER = "\u2191\u2193 move \u00B7 enter open \u00B7 r refresh \u00B7 esc close";
const FOOTER_SYNCING = "\u2191\u2193 move \u00B7 syncing\u2026 actions wait for fresh data \u00B7 esc close";
const FOOTER_FAILED = "\u2191\u2193 move \u00B7 sync failed \u00B7 r retry \u00B7 esc close";
const IDLE_LINE = "Board is idle \u2014 nothing to start, review or decide.";
const LOADING_LINE = "Loading board\u2026";

interface CursorTarget {
  section: KanbanSectionId;
  item: KanbanItem;
}

function targetsOf(model: KanbanModel): CursorTarget[] {
  const targets: CursorTarget[] = [];
  for (const section of model.sections) {
    for (const item of section.items) {
      targets.push({ section: section.id, item });
    }
  }
  return targets;
}

function sectionCount(model: KanbanModel, id: KanbanSectionId): number {
  return model.sections.find((candidate) => candidate.id === id)?.items.length ?? 0;
}

function widthOf(text: string): number {
  return Bun.stringWidth(text);
}

/** Cut `text` to `max` columns, marking the cut with an ellipsis. */
export function truncate(text: string, max: number): string {
  if (max <= 0) return "";
  if (widthOf(text) <= max) return text;
  if (max === 1) return "\u2026";
  let out = "";
  for (const char of text) {
    if (widthOf(`${out}${char}`) > max - 1) break;
    out += char;
  }
  return `${out}\u2026`;
}

const BAR_CELLS = 10;

function headerLines(
  theme: Theme,
  model: KanbanModel,
  sync: { state: SyncState; note: string | null },
  width: number,
): string[] {
  const leftPlain = `Forge \u00B7 ${model.repo}`;
  let rightPlain = `${sectionCount(model, "inProgress")} running \u00B7 ${openCount(model)} open`;
  let right = theme.fg("dim", rightPlain);
  if (sync.state === "syncing") {
    rightPlain = "syncing\u2026";
    right = theme.fg("warning", rightPlain);
  } else if (sync.state === "failed") {
    rightPlain = "sync failed";
    right = theme.fg("error", rightPlain);
  }
  const gap = width - widthOf(leftPlain) - widthOf(rightPlain);
  const lines =
    gap < 2
      ? [truncate(leftPlain, width)]
      : [`${theme.bold(leftPlain)}${" ".repeat(gap)}${right}`];
  if (sync.note !== null) lines.push(theme.fg("dim", truncate(sync.note, width)));
  return lines;
}

function openCount(model: KanbanModel): number {
  return model.sections.reduce((total, section) => total + section.items.length, 0);
}

function milestoneLine(theme: Theme, model: KanbanModel, width: number): string | null {
  if (model.milestone === null) return null;
  const { name, done, open } = model.milestone;
  const total = done + open;
  const filled = total === 0 ? 0 : Math.round((done / total) * BAR_CELLS);
  const bar = `${"\u25B0".repeat(filled)}${"\u25B1".repeat(BAR_CELLS - filled)}`;
  const plain = `${name} ${bar} ${done}/${total}`;
  if (widthOf(plain) > width) return truncate(plain, width);
  return `${theme.fg("muted", name)} ${theme.fg("success", bar)} ${theme.fg("dim", `${done}/${total}`)}`;
}

function itemLines(theme: Theme, item: KanbanItem, current: boolean, width: number): string[] {
  const mark = current ? theme.fg("accent", "\u203A") : " ";
  const number = `#${item.issue}`;
  const prefixWidth = widthOf(`  ${number} `);
  const title = truncate(item.title, Math.max(0, width - prefixWidth));
  const lines = [`${mark} ${theme.fg("dim", number)} ${title}`];
  if (item.detail !== null) {
    lines.push(theme.fg("dim", truncate(`  ${item.detail}`, width)));
  }
  if (item.worker !== null) {
    const worker = `  worker ${item.worker.agentId} \u00B7 round ${item.worker.round}`;
    lines.push(theme.fg("dim", truncate(worker, width)));
  }
  return lines;
}

function footerLine(theme: Theme, sync: SyncState, cancelable: boolean, width: number): string {
  let plain = FOOTER;
  if (sync === "syncing") plain = FOOTER_SYNCING;
  else if (sync === "failed") plain = FOOTER_FAILED;
  else if (cancelable) plain = `${FOOTER} \u00B7 x cancel`;
  return theme.fg("dim", truncate(plain, width));
}

function boardLines(
  theme: Theme,
  model: KanbanModel,
  cursor: number,
  sync: { state: SyncState; note: string | null },
  width: number,
): string[] {
  const targets = targetsOf(model);
  const lines = [...headerLines(theme, model, sync, width)];
  const milestone = milestoneLine(theme, model, width);
  if (milestone !== null) lines.push(milestone);
  lines.push("");

  if (targets.length === 0 && sync.state === "syncing") {
    lines.push(theme.fg("warning", truncate(LOADING_LINE, width)));
  } else if (model.idle) {
    lines.push(theme.fg("muted", truncate(IDLE_LINE, width)));
  } else {
    let index = 0;
    for (const section of model.sections) {
      const heading = `${KANBAN_GLYPHS[section.id]} ${section.heading} (${section.items.length})`;
      lines.push(theme.fg(SECTION_COLORS[section.id], truncate(heading, width)));
      for (const item of section.items) {
        lines.push(...itemLines(theme, item, index === cursor, width));
        index += 1;
      }
      lines.push("");
    }
  }

  const current = targets[cursor];
  const cancelable = current !== undefined && current.item.worker !== null;
  lines.push(footerLine(theme, sync.state, cancelable, width));
  return lines;
}

/**
 * Build the interactive view. `model` is read on every render, so the owner
 * can hand a fresh model in with {@link KanbanView.setModel} after a refresh.
 */
export function createKanbanView(
  model: KanbanModel,
  theme: Theme,
  options: KanbanViewOptions,
): KanbanView {
  let current = model;
  let cursor = 0;
  let sync: { state: SyncState; note: string | null } = { state: "idle", note: null };

  return {
    render(width: number): string[] {
      return boardLines(theme, current, cursor, sync, width);
    },

    setModel(next: KanbanModel): void {
      current = next;
      const length = targetsOf(next).length;
      cursor = length === 0 ? 0 : Math.min(cursor, length - 1);
    },

    setSyncState(state: SyncState, note?: string): void {
      sync = { state, note: note ?? null };
    },

    handleInput(data: string): void {
      if (ESC_KEYS.has(data)) {
        options.onClose();
        return;
      }
      if (data === "r") {
        options.onRefresh();
        return;
      }
      const targets = targetsOf(current);
      if (targets.length === 0) return;

      if (UP_KEYS.has(data)) {
        cursor = (cursor - 1 + targets.length) % targets.length;
        return;
      }
      if (DOWN_KEYS.has(data)) {
        cursor = (cursor + 1) % targets.length;
        return;
      }
      if (sync.state !== "idle") return;

      const target = targets[Math.min(cursor, targets.length - 1)];
      if (target === undefined) return;
      if (ENTER_KEYS.has(data)) {
        options.onAction({ action: PRIMARY_ACTION[target.section], issue: target.item.issue });
        return;
      }
      if (data === "x" && target.item.worker !== null) {
        options.onAction({ action: "cancel", issue: target.item.issue });
      }
    },
  };
}
