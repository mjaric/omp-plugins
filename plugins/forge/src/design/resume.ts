/**
 * `/forge design resume` — pick the topic to start from `docs/design/HANDOFF.md`
 * (`## Next session`), falling back to the next unblocked topic in the ledger
 * (`nextFocus`). The candidate must exist in the ledger and not be `done`.
 */

import { join } from "node:path";
import { designFs, type DesignFs } from "./fs";
import { HANDOFF_PATH } from "./handoff";
import { findTopic, nextFocus, normalizeTopicId, type DesignTopic } from "./ledger";

export type ResumeSource = "handoff" | "next-focus" | "none";

const START_LINE_RE = /\/forge design start\s+(T-\d+)/i;
const TOPIC_LINE_RE = /\bTopic:\s*(T-\d+)/i;

/** Next focus topic id from the `## Next session` section of HANDOFF.md. */
export function parseHandoffNextTopic(markdown: string): string | undefined {
	const lines = markdown.split("\n").map((line) => line.replace(/\r$/, ""));
	let inSection = false;
	let topicLine: string | undefined;
	for (const raw of lines) {
		const line = raw.trim();
		if (/^##\s+/.test(line)) {
			inSection = /^##\s+next session\s*$/i.test(line);
			continue;
		}
		if (!inSection) continue;
		const start = START_LINE_RE.exec(line);
		if (start !== null) return normalizeTopicId(start[1] ?? "");
		const topic = TOPIC_LINE_RE.exec(line);
		if (topic !== null && topicLine === undefined) {
			topicLine = normalizeTopicId(topic[1] ?? "");
		}
	}
	return topicLine;
}

export interface ResumeCandidate {
	topic: DesignTopic | undefined;
	source: ResumeSource;
}

/**
 * Resolve the topic to resume: the HANDOFF.md `## Next session` topic when it
 * exists and is not `done`, otherwise `nextFocus` (next open unblocked topic).
 */
export function resolveResumeTopic(
	cwd: string,
	topics: readonly DesignTopic[],
	fs: Pick<DesignFs, "exists" | "read"> = designFs,
): ResumeCandidate {
	const handoffAbsolute = join(cwd, HANDOFF_PATH);
	if (fs.exists(handoffAbsolute)) {
		const id = parseHandoffNextTopic(fs.read(handoffAbsolute));
		if (id !== undefined) {
			const topic = findTopic(topics, id);
			if (topic !== undefined && topic.status !== "done") {
				return { topic, source: "handoff" };
			}
		}
	}
	const next = nextFocus(topics);
	if (next !== undefined) return { topic: next, source: "next-focus" };
	return { topic: undefined, source: "none" };
}

/** Notification line naming the resumed topic and where it came from. */
export function formatResumeNotice(
	topicId: string,
	source: Exclude<ResumeSource, "none">,
): string {
	return source === "handoff"
		? `forge design: resuming ${topicId} from HANDOFF.md`
		: `forge design: resuming ${topicId} (next unblocked topic)`;
}

/** Guidance shown when HANDOFF.md and nextFocus yield no topic to resume. */
export function formatNoResumeMessage(): string {
	return [
		"forge design: nothing to resume — HANDOFF.md names no available topic",
		"and the ledger has no open unblocked topic.",
		"Run /forge design list, or add one with /forge design new <title>.",
	].join("\n");
}
