/**
 * Per-topic working note — `docs/design/T-NNN-<slug>.md`.
 *
 * The note is the free-form counterpart to the ledger row: requirements draft,
 * open questions, decisions, parked findings, handoff notes. `/forge design
 * start` creates it when missing and reads its `## Open questions` section to
 * seed the session agenda.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DESIGN_DIR, type DesignTopic } from "./ledger";

/** Filesystem operations the topic note needs (injectable for tests). */
export interface NoteFs {
	exists(path: string): boolean;
	read(path: string): string;
	write(path: string, content: string): void;
	mkdirp(dir: string): void;
}

const realFs: NoteFs = {
	exists: existsSync,
	read: (path) => readFileSync(path, "utf8"),
	write: (path, content) => writeFileSync(path, content),
	mkdirp: (dir) => {
		mkdirSync(dir, { recursive: true });
	},
};

/** Kebab-case slug for a topic title, capped at 60 characters. */
export function slugify(title: string): string {
	const slug = title
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60)
		.replace(/-+$/g, "");
	return slug.length > 0 ? slug : "topic";
}

/** Repo-relative path of a topic's working note. */
export function topicNotePath(topic: Pick<DesignTopic, "id" | "title">): string {
	return `${DESIGN_DIR}/${topic.id}-${slugify(topic.title)}.md`;
}

/** Initial skeleton written when a topic starts without a note. */
export function renderTopicNote(topic: DesignTopic): string {
	return [
		`# ${topic.id} — ${topic.title}`,
		"",
		"## Context",
		"",
		"## Requirements (draft)",
		"",
		"## Open questions",
		"",
		"## Decisions",
		"",
		"## Out of scope / parked",
		"",
		"## Handoff",
		"",
	].join("\n");
}

/** Result of ensuring a topic note exists. */
export interface NoteEnsureResult {
	path: string;
	created: boolean;
	content: string;
}

/** Create the topic note when missing; never overwrite an existing note. */
export function ensureTopicNote(
	cwd: string,
	topic: DesignTopic,
	fs: NoteFs = realFs,
): NoteEnsureResult {
	const path = topicNotePath(topic);
	const absolute = join(cwd, path);
	if (fs.exists(absolute)) {
		return { path, created: false, content: fs.read(absolute) };
	}
	fs.mkdirp(dirname(absolute));
	const content = renderTopicNote(topic);
	fs.write(absolute, content);
	return { path, created: true, content };
}

/** Bullet items under the note's `## Open questions` heading. */
export function parseOpenQuestions(markdown: string): string[] {
	const questions: string[] = [];
	let inSection = false;
	for (const raw of markdown.split("\n")) {
		const line = raw.trim();
		if (/^##\s+/.test(line)) {
			inSection = /^##\s+open questions\s*$/i.test(line);
			continue;
		}
		if (!inSection) continue;
		const bullet = /^[-*]\s+(.+)$/.exec(line);
		if (bullet === null) continue;
		const question = (bullet[1] ?? "").trim();
		if (question.length > 0 && !questions.includes(question)) questions.push(question);
	}
	return questions;
}
