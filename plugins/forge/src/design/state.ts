/**
 * `/forge design state <T-NNN> <status>` — deterministic ledger status edits.
 *
 * Status changes that are metadata (no gate) go through this module instead of
 * hand-editing `docs/design/topics.md`. `done` is deliberately excluded: it
 * closes a topic through `/forge design done`, which runs the gates.
 */

import {
	findTopic,
	readTopics,
	updateTopic,
	type DesignTopic,
	type LedgerFs,
	type TopicStatus,
} from "./ledger";

export const STATE_STATUSES = [
	"captured",
	"refining",
	"needs-decision",
	"parked",
	"ready-for-spec",
] as const;

export type StateStatus = (typeof STATE_STATUSES)[number];

/** Parse a status argument, rejecting `done` (closed via `design done`). */
export function parseStateStatus(raw: string): StateStatus {
	const value = raw.trim().toLowerCase();
	if (value === "done") {
		throw new Error(
			"cannot set a topic to done with /forge design state — use /forge design done <T-NNN> (it runs the gates)",
		);
	}
	if (!(STATE_STATUSES as readonly string[]).includes(value)) {
		throw new Error(
			`unknown status "${raw.trim()}" — allowed: ${STATE_STATUSES.join(", ")}`,
		);
	}
	return value as StateStatus;
}

export interface StateChange {
	topic: DesignTopic;
	previous: TopicStatus;
}

/** Update one ledger topic's status and return the transition. */
export function setTopicState(
	cwd: string,
	rawId: string,
	rawStatus: string,
	fs?: LedgerFs,
): StateChange {
	const status = parseStateStatus(rawStatus);
	const topics = readTopics(cwd, fs);
	const current = findTopic(topics, rawId);
	if (current === undefined) {
		throw new Error(`unknown topic "${rawId}" — run /forge design list`);
	}
	const updated = updateTopic(cwd, current.id, { status }, fs);
	if (updated === null) throw new Error(`failed to update ledger row ${current.id}`);
	return { topic: updated, previous: current.status };
}

/** Render the transition for notifications, e.g. `T-003: refining → needs-decision`. */
export function formatStateChange(change: StateChange): string {
	if (change.previous === change.topic.status) {
		return `${change.topic.id}: ${change.topic.status} (unchanged)`;
	}
	return `${change.topic.id}: ${change.previous} → ${change.topic.status}`;
}
