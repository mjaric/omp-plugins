/**
 * Board vocabulary normalization — the plan for giving every forge role its
 * own Status column, and the manual instructions when the owner declines.
 *
 * Pure planning lives here; GitHub writes live in github/board.ts and the
 * confirm/apply flow in commands/board-fix.ts. Existing option ids are never
 * touched: updateProjectV2Field preserves an option's id when its input
 * carries that id, so cards, views and every linked repo's config keep
 * working. A role whose column name is absent first REUSES the column it
 * already sits in by renaming it (id, cards and first-option position
 * survive — the board's default status keeps working); only a role with no
 * column to claim gets a new option. Letter case alone is never "fixed":
 * all matching is case-insensitive, so renaming for case would be churn.
 */

import type { StatusOptions } from "../config/forge-toml";
import type { BoardItem, StatusFieldInfo } from "../github/board";
import { roleOptionId, rolesForOptionId, type StatusRole } from "../github/status-vocabulary";

/** One column the normalization would create or claim by renaming. */
export interface MissingColumn {
	role: StatusRole;
	/** Canonical column name, e.g. "In review". */
	name: string;
	/** Column the role currently uses (its configured option id). */
	currentOptionId: string;
	currentColumnName: string;
	/**
	 * rename: currentColumnName becomes `name`, keeping its id and cards.
	 * add: a brand-new option is created (no existing column to claim).
	 */
	action: "add" | "rename";
}

/** A card whose role needs a different column after normalization. */
export interface CardMigration {
	itemId: string;
	issueNumber: number;
	repo: string;
	fromColumn: string;
	toColumn: string;
	toOptionId: string;
}

/** What normalization would change; empty missing = board already canonical. */
export interface NormalizePlan {
	missing: MissingColumn[];
}

/** Canonical display name per role (also the name a column gets). */
export const CANONICAL_COLUMN_NAMES: Record<StatusRole, string> = {
	backlog: "Backlog",
	ready: "Ready",
	inProgress: "In progress",
	inReview: "In review",
	done: "Done",
};

const ROLE_ORDER: StatusRole[] = ["backlog", "ready", "inProgress", "inReview", "done"];

/**
 * Which roles lack a dedicated column, and how each gets one.
 *
 * A role needs work when no option matches its canonical name
 * (case-insensitive) or it shares its configured option with another role.
 * Exactly ONE role per existing column may claim it by RENAMING (the first
 * in role order — backlog before ready before in review): its id, cards and
 * position survive, so a board whose initial state is Todo/In progress/Done
 * ends with Backlog as the first option (the default for new items). The
 * other roles sharing that column get new options; a role pointing at a
 * nonexistent id also gets a new option (the config fix remaps stale ids
 * first, so that is rare).
 */
export function planNormalization(
	options: StatusOptions,
	fieldInfo: StatusFieldInfo,
): NormalizePlan {
	const missing: MissingColumn[] = [];
	const claimed = new Set<string>();
	for (const role of ROLE_ORDER) {
		const id = roleOptionId(options, role);
		const dedicated = fieldInfo.options.some(
			(o) => o.name.toLowerCase() === CANONICAL_COLUMN_NAMES[role].toLowerCase(),
		);
		const shared = rolesForOptionId(options, id).length > 1;
		if (dedicated && !shared) continue;
		const current = fieldInfo.options.find((o) => o.id === id);
		const canClaim = current !== undefined && !claimed.has(id);
		if (canClaim) claimed.add(id);
		missing.push({
			role,
			name: CANONICAL_COLUMN_NAMES[role],
			currentOptionId: id,
			currentColumnName: current?.name ?? id,
			action: canClaim ? "rename" : "add",
		});
	}
	return { missing };
}

/**
 * Cards to move once the missing columns exist.
 *
 * Only this repo's items are touched (a board can span repos). A card moves
 * when its current column is shared by several roles and its primary role
 * is one of the roles getting a dedicated column. Renamed columns keep
 * their id, so cards in them do not move. Items with no status stay where
 * they are — forge never invents a state for them.
 */
export function planMigrations(
	items: BoardItem[],
	options: StatusOptions,
	plan: NormalizePlan,
	newIds: Partial<Record<StatusRole, string>>,
	repo: string,
): CardMigration[] {
	const migrations: CardMigration[] = [];
	for (const item of items) {
		if (item.optionId === null || item.role === null) continue;
		if (rolesForOptionId(options, item.optionId).length < 2) continue;
		const target = plan.missing.find((m) => m.role === item.role);
		if (target === undefined) continue;
		const toOptionId = newIds[target.role];
		if (toOptionId === undefined) continue;
		if (toOptionId === item.optionId) continue; // renamed column: card stays
		migrations.push({
			itemId: item.itemId,
			issueNumber: item.issueNumber,
			repo,
			fromColumn: item.status,
			toColumn: target.name,
			toOptionId,
		});
	}
	return migrations;
}

/** Manual steps when the owner declines the automatic change. */
export function normalizationInstructions(
	plan: NormalizePlan,
	fieldInfo: StatusFieldInfo,
): string {
	const lines = [
		"Board left unchanged. To give every forge role a visible column:",
		`1. Open the board's Status field settings (field id ${fieldInfo.fieldId}).`,
	];
	let step = 2;
	for (const m of plan.missing) {
		lines.push(
			m.action === "rename"
				? `${step}. Rename "${m.currentColumnName}" to "${m.name}" (keeps its cards; ${m.role}).`
				: `${step}. Add a "${m.name}" option (${m.role} has no column to claim).`,
		);
		step++;
	}
	lines.push(
		`${step}. Re-run \`/forge setup\` (or \`/forge doctor\` and accept the config fix)`,
		"   so status_options points at the right columns.",
		`${step + 1}. Move existing cards to their new columns, or run \`/forge doctor fix\` —`,
		"   it migrates this repo's cards automatically.",
		"",
		"Until then forge keeps working: the roles stay mapped to the shared",
		"column internally; only the board's visual states are collapsed.",
	);
	return lines.join("\n");
}
