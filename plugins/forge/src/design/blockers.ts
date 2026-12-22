/**
 * `/forge design block <T-NNN> <blocker-id>` and `/forge design unblock
 * <T-NNN> [blocker-id]` — deterministic `Blocked by` edits on the design
 * ledger. Every precondition (topic existence, blocker existence, self-block,
 * duplicate, resolved blocker, cycle) is validated before the ledger is
 * written.
 */

import { designFs } from "./fs";
import {
	findTopic,
	normalizeBlockerId,
	readTopics,
	validateLedger,
	writeTopics,
	type DesignTopic,
	type LedgerFs,
} from "./ledger";

function requireTopic(topics: readonly DesignTopic[], rawId: string): DesignTopic {
	const topic = findTopic(topics, rawId);
	if (topic === undefined) {
		throw new Error(`unknown topic "${rawId}" — run /forge design list`);
	}
	return topic;
}

function introducedErrors(
	before: readonly DesignTopic[],
	after: readonly DesignTopic[],
): string[] {
	const existing = new Set(validateLedger(before));
	return validateLedger(after).filter((error) => !existing.has(error));
}

export interface BlockResult {
	topic: DesignTopic;
	blocker: string;
}

/** Add `blocker-id` to a topic's `Blocked by` list, rejecting cycles/duplicates. */
export function blockTopic(
	cwd: string,
	rawTopicId: string,
	rawBlockerId: string,
	fs: LedgerFs = designFs,
): BlockResult {
	const topics = readTopics(cwd, fs);
	const topic = requireTopic(topics, rawTopicId);
	const blocker = findTopic(topics, rawBlockerId);
	if (blocker === undefined) {
		throw new Error(
			`unknown blocker topic "${rawBlockerId}" — add it with /forge design new <title>`,
		);
	}
	if (blocker.id === topic.id) throw new Error(`cannot block ${topic.id} by itself`);
	if (topic.blockedBy.some((ref) => normalizeBlockerId(ref) === blocker.id)) {
		throw new Error(`${topic.id} is already blocked by ${blocker.id}`);
	}
	if (blocker.status === "done") {
		throw new Error(`${blocker.id} is done — already resolved; no blocker added`);
	}
	const updated: DesignTopic = { ...topic, blockedBy: [...topic.blockedBy, blocker.id] };
	const prospective = topics.map((item) => (item.id === updated.id ? updated : item));
	const errors = introducedErrors(topics, prospective);
	if (errors.length > 0) {
		throw new Error(`cannot block ${topic.id} by ${blocker.id}: ${errors.join("; ")}`);
	}
	writeTopics(cwd, prospective, fs);
	return { topic: updated, blocker: blocker.id };
}

export interface UnblockResult {
	topic: DesignTopic;
	removed: string[];
	changed: boolean;
}

/** Remove one blocker (or all blockers when no id is given) from a topic. */
export function unblockTopic(
	cwd: string,
	rawTopicId: string,
	rawBlockerId: string | undefined,
	fs: LedgerFs = designFs,
): UnblockResult {
	const topics = readTopics(cwd, fs);
	const topic = requireTopic(topics, rawTopicId);
	const requested = (rawBlockerId ?? "").trim();
	const target = requested.length > 0 ? normalizeBlockerId(requested) : undefined;
	const removed =
		target === undefined
			? [...topic.blockedBy]
			: topic.blockedBy.filter((ref) => normalizeBlockerId(ref) === target);
	if (target !== undefined && removed.length === 0) {
		const current = topic.blockedBy.length > 0 ? topic.blockedBy.join(", ") : "none";
		throw new Error(
			`${topic.id} is not blocked by "${requested}" (current blockers: ${current})`,
		);
	}
	if (removed.length === 0) return { topic, removed: [], changed: false };
	const blockedBy =
		target === undefined
			? []
			: topic.blockedBy.filter((ref) => normalizeBlockerId(ref) !== target);
	const updated: DesignTopic = { ...topic, blockedBy };
	const prospective = topics.map((item) => (item.id === updated.id ? updated : item));
	const errors = introducedErrors(topics, prospective);
	if (errors.length > 0) {
		throw new Error(`cannot unblock ${topic.id}: ${errors.join("; ")}`);
	}
	writeTopics(cwd, prospective, fs);
	return { topic: updated, removed, changed: true };
}

/** Human-readable summary of a `block` run. */
export function formatBlockSummary(result: BlockResult): string {
	return `forge design: ${result.topic.id} blocked by ${result.blocker}`;
}

/** Human-readable summary of an `unblock` run. */
export function formatUnblockSummary(result: UnblockResult): string {
	if (!result.changed) return `forge design: ${result.topic.id} has no blockers.`;
	if (result.topic.blockedBy.length === 0) {
		if (result.removed.length === 1) {
			return `forge design: ${result.topic.id} unblocked ${result.removed[0]}`;
		}
		return `forge design: ${result.topic.id} blockers cleared (${result.removed.join(", ")})`;
	}
	const removed = result.removed.join(", ");
	const remaining = result.topic.blockedBy.join(", ");
	return `forge design: ${result.topic.id} unblocked ${removed} (remaining: ${remaining})`;
}
