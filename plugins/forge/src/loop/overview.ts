/**
 * `/forge overview` — one deterministic line per project.
 *
 * Counts board items by canonical role and adds progress for the first
 * milestone with open (non-done) items, so a multi-repo workspace can read
 * portfolio status at a glance without an LLM.
 */

/** Minimal board item shape the overview needs (BoardItem is assignable). */
export interface OverviewItem {
	status: string;
	role: string | null;
	milestone: string | null;
}

export interface ActiveMilestone {
	name: string;
	done: number;
	total: number;
}

type RoleKey = "backlog" | "ready" | "inProgress" | "inReview" | "done";

const ROLE_BY_STATUS: Record<string, RoleKey> = {
	backlog: "backlog",
	todo: "backlog",
	ready: "ready",
	in_progress: "inProgress",
	inprogress: "inProgress",
	in_review: "inReview",
	inreview: "inReview",
	done: "done",
};

function normalizeRole(item: OverviewItem): RoleKey | null {
	const raw = item.role ?? item.status;
	const key = raw.trim().toLowerCase().replace(/[-\s]/g, "_");
	return ROLE_BY_STATUS[key] ?? null;
}

function emptyCounts(): Record<RoleKey, number> {
	return { backlog: 0, ready: 0, inProgress: 0, inReview: 0, done: 0 };
}

/** First milestone (by item order) that still has open, non-done items. */
export function activeMilestone(items: readonly OverviewItem[]): ActiveMilestone | null {
	const order: string[] = [];
	const stats = new Map<string, { done: number; total: number }>();
	for (const item of items) {
		const name = item.milestone?.trim() ?? "";
		if (name.length === 0) continue;
		let entry = stats.get(name);
		if (entry === undefined) {
			entry = { done: 0, total: 0 };
			stats.set(name, entry);
			order.push(name);
		}
		entry.total += 1;
		if (normalizeRole(item) === "done") entry.done += 1;
	}
	for (const name of order) {
		const entry = stats.get(name);
		if (entry !== undefined && entry.total > entry.done) {
			return { name, done: entry.done, total: entry.total };
		}
	}
	return null;
}

/** One overview line: role counts plus active milestone progress. */
export function formatOverviewLine(repo: string, items: readonly OverviewItem[]): string {
	const counts = emptyCounts();
	for (const item of items) {
		const role = normalizeRole(item);
		if (role !== null) counts[role] += 1;
	}
	const active = activeMilestone(items);
	const milestoneText =
		active === null ? "no active milestone" : `${active.name} ${active.done}/${active.total}`;
	return (
		`${repo}: ${items.length} total — ` +
		`${counts.backlog} backlog, ${counts.ready} ready, ` +
		`${counts.inProgress} in progress, ${counts.inReview} in review, ${counts.done} done` +
		` · ${milestoneText}`
	);
}
