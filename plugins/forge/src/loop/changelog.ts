/**
 * `/forge changelog` — deterministic changelog draft from Done board items.
 *
 * Reads the board state (no LLM, no mutations) and renders a Keep a
 * Changelog-style `## [Unreleased]` section with one bullet per Done issue,
 * sorted by issue number. An optional milestone filter narrows the draft to
 * one milestone (by number `N` matching `Slice N …`, or by exact title).
 */

/** Minimal board item shape the changelog needs (BoardItem is assignable). */
export interface ChangelogBoardItem {
	issueNumber: number;
	title: string;
	role: string | null;
	milestone: string | null;
}

export interface ChangelogOptions {
	/** Milestone number (`1`) or exact milestone title. */
	milestone?: string;
}

export interface ChangelogFormatOptions extends ChangelogOptions {
	repo?: string;
}

const DONE_HEADING = ["## [Unreleased]", "", "### Done", ""];

/** True when `milestone` matches a filter: numeric `Slice N` prefix or exact title. */
export function matchesMilestone(milestone: string | null, filter: string): boolean {
	const trimmedFilter = filter.trim();
	if (trimmedFilter.length === 0) return true;
	if (milestone === null) return false;
	const title = milestone.trim();
	if (title === trimmedFilter) return true;
	if (!/^\d+$/.test(trimmedFilter)) return false;
	const prefix = `Slice ${trimmedFilter}`;
	if (!title.startsWith(prefix)) return false;
	const next = title.charAt(prefix.length);
	return next === "" || !/[0-9]/.test(next);
}

/** Render the changelog markdown draft, or "" when no Done item matches. */
export function buildChangelog(
	items: readonly ChangelogBoardItem[],
	options: ChangelogOptions = {},
): string {
	const filter = (options.milestone ?? "").trim();
	const entries = items
		.filter((item) => item.role === "done" && matchesMilestone(item.milestone, filter))
		.map((item) => ({
			issueNumber: item.issueNumber,
			title: item.title.trim(),
			milestone: item.milestone?.trim() ?? "",
		}))
		.sort((a, b) => a.issueNumber - b.issueNumber || a.title.localeCompare(b.title));
	if (entries.length === 0) return "";
	const lines = [...DONE_HEADING];
	for (const entry of entries) {
		const suffix = entry.milestone.length > 0 ? ` (${entry.milestone})` : "";
		lines.push(`- #${entry.issueNumber} ${entry.title}${suffix}`);
	}
	return lines.join("\n");
}

/** Format a draft, turning an empty draft into an actionable message. */
export function formatChangelog(
	markdown: string,
	options: ChangelogFormatOptions = {},
): string {
	if (markdown.length > 0) return markdown;
	const milestone = (options.milestone ?? "").trim();
	if (milestone.length > 0) return `No done issues found for milestone "${milestone}".`;
	const repo = (options.repo ?? "").trim();
	if (repo.length > 0) return `No done issues found for ${repo}.`;
	return "No done issues found.";
}
