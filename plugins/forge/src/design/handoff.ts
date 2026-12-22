/**
 * Design handoff — `docs/design/HANDOFF.md`.
 *
 * Written by `/forge design handoff T-NNN` before the session ends. The next
 * session reads it to pick up the next topic; the omp session transcript is
 * not the durable state (the ledger and the topic note are).
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DESIGN_DIR, nextFocus, type DesignTopic } from "./ledger";
import { topicNotePath } from "./notes";

export const HANDOFF_PATH = `${DESIGN_DIR}/HANDOFF.md`;

/** Filesystem operations the handoff writer needs (injectable for tests). */
export interface HandoffFs {
	write(path: string, content: string): void;
	mkdirp(dir: string): void;
}

const realFs: HandoffFs = {
	write: (path, content) => writeFileSync(path, content),
	mkdirp: (dir) => {
		mkdirSync(dir, { recursive: true });
	},
};

/** Render the handoff document for the topic that just ended. */
export function renderHandoff(
	topic: DesignTopic,
	topics: readonly DesignTopic[],
	next: DesignTopic | undefined,
): string {
	const lines = [
		"# Design handoff",
		"",
		`Last focus: ${topic.id} — ${topic.title} (${topic.status})`,
		`Next step: ${topic.nextStep.length > 0 ? topic.nextStep : "—"}`,
		`Links: ${topic.links.length > 0 ? topic.links.join(", ") : topicNotePath(topic)}`,
		"",
		"## Next session",
		"",
	];
	if (next !== undefined) {
		lines.push(
			"Open a new session (`/new`), then run:",
			"",
			`    /forge design start ${next.id}`,
			"",
			`Topic: ${next.id} — ${next.title} (${next.status})`,
		);
	} else {
		lines.push(
			"No open topic. Open a new session (`/new`) and add one with `/forge design new <title>`.",
		);
	}
	const open = topics.filter((item) => item.status !== "done");
	lines.push("", "## Open topics", "");
	if (open.length === 0) {
		lines.push("None — the ledger has no open topics.");
	} else {
		lines.push("| ID | Topic | Status | Next step |", "| --- | --- | --- | --- |");
		for (const item of open) {
			const nextStep = item.nextStep.length > 0 ? item.nextStep : "—";
			const title = item.title.replaceAll("|", "/");
			const next = nextStep.replaceAll("|", "/");
			lines.push(`| ${item.id} | ${title} | ${item.status} | ${next} |`);
		}
	}
	lines.push(
		"",
		"Do not carry this session's transcript into the next focus: the ledger and the topic note",
		"are the durable state.",
		"",
	);
	return lines.join("\n");
}

/** Write HANDOFF.md and report the suggested next topic. */
export function writeHandoff(
	cwd: string,
	topic: DesignTopic,
	topics: readonly DesignTopic[],
	fs: HandoffFs = realFs,
): { path: string; next: DesignTopic | undefined } {
	const next = nextFocus(topics, topic.id);
	const absolute = join(cwd, HANDOFF_PATH);
	fs.mkdirp(dirname(absolute));
	fs.write(absolute, renderHandoff(topic, topics, next));
	return { path: HANDOFF_PATH, next };
}
