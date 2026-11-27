/**
 * Board status vocabulary resolution.
 *
 * Boards do not agree on column names: a five-column board uses
 * Backlog / Ready / In progress / In review / Done, while a four-column board
 * uses Todo / Blocked / In progress / Done. Forge works in canonical roles and
 * resolves each role to the board's own option id, then back to the label the
 * board actually shows. Comparing raw labels against hardcoded literals silently
 * classifies nothing on a board that spells them differently.
 */

import type { StatusOptions } from "../config/forge-toml";

/** Canonical board roles forge reasons about, independent of column spelling. */
export type StatusRole = "backlog" | "ready" | "inProgress" | "inReview" | "done";

/** Role → configured option id. */
export function roleOptionId(options: StatusOptions, role: StatusRole): string {
	switch (role) {
		case "backlog":
			return options.backlog;
		case "ready":
			return options.ready;
		case "inProgress":
			return options.inProgress;
		case "inReview":
			return options.inReview;
		case "done":
			return options.done;
	}
}

/**
 * Roles sharing one option id, in precedence order.
 *
 * A four-column board maps backlog, ready and in review onto the same column.
 * The first role is the one a card in that column is treated as, so a collapsed
 * board still makes progress: items enter as backlog and are promoted in place.
 */
export function rolesForOptionId(options: StatusOptions, optionId: string): StatusRole[] {
	const order: StatusRole[] = ["ready", "inProgress", "inReview", "backlog", "done"];
	return order.filter((role) => roleOptionId(options, role) === optionId);
}

/** Whether two roles share a column on this board (a collapsed vocabulary). */
export function rolesShareColumn(
	options: StatusOptions,
	a: StatusRole,
	b: StatusRole,
): boolean {
	return roleOptionId(options, a) === roleOptionId(options, b);
}

/** Config key spellings accepted for each role in `status_options`. */
const CONFIG_KEYS: Record<StatusRole, string> = {
	backlog: "backlog",
	ready: "ready",
	inProgress: "in_progress",
	inReview: "in_review",
	done: "done",
};

/** Resolve a configured role name (snake_case or spaced) to its option id. */
export function statusNameToId(options: StatusOptions, status: string): string {
	const normalized = status.toLowerCase().replace(/[-\s]/g, "_");
	for (const role of Object.keys(CONFIG_KEYS) as StatusRole[]) {
		if (CONFIG_KEYS[role] === normalized) return roleOptionId(options, role);
	}
	return status;
}
