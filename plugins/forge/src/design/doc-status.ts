/**
 * `/forge design review <path>` and `/forge design accept <path>` — the
 * document review lifecycle for content docs (`docs/vision.md`,
 * `docs/glossary.md`, files under `docs/requirements/`): `draft -> review ->
 * accepted`. Only the frontmatter `status:` value changes. ADRs and role
 * files are rejected with a pointer to the command that owns them.
 */

import { join, posix } from "node:path";
import { ADR_FILE_RE } from "./adr";
import { CONTENT_STATUSES } from "./check-docs";
import { parseFrontmatterStatus, replaceFrontmatterStatus } from "./frontmatter";
import { designFs, type DesignFs } from "./fs";

export type ContentStatus = (typeof CONTENT_STATUSES)[number];

/** True when `value` is a valid content-doc frontmatter status. */
export function isContentStatus(value: string): value is ContentStatus {
	return (CONTENT_STATUSES as readonly string[]).includes(value);
}

function normalizeDocPath(rawPath: string): string {
	const trimmed = rawPath.trim().replaceAll("\\", "/");
	if (trimmed.length === 0) throw new Error("content doc path is empty");
	if (posix.isAbsolute(trimmed) || /^[A-Za-z]:\//.test(trimmed)) {
		throw new Error(`${rawPath}: path must be repo-relative under docs/`);
	}
	const normalized = posix.normalize(trimmed).replace(/^\.\//, "");
	if (normalized === ".." || normalized.startsWith("../")) {
		throw new Error(`${rawPath}: path must stay inside the repo under docs/`);
	}
	return normalized;
}

/** True when `path` is a content doc that carries the review lifecycle status. */
export function isContentDocPath(path: string): boolean {
	if (path === "docs/vision.md" || path === "docs/glossary.md") return true;
	return (
		path.startsWith("docs/requirements/") &&
		path.endsWith(".md") &&
		path.length > "docs/requirements/".length
	);
}

function assertContentDocPath(path: string, rawPath: string): void {
	if (isContentDocPath(path)) return;
	if (ADR_FILE_RE.test(path)) {
		throw new Error(
			`${path}: ADRs use /forge design decide <T-NNN> <ADR-ref> (status: proposed|accepted)`,
		);
	}
	if (path.startsWith("docs/adr/")) {
		throw new Error(
			`${path}: ADR role files carry no review status — ` +
				"ADRs use /forge design decide <T-NNN> <ADR-ref>",
		);
	}
	if (path.startsWith("docs/design/")) {
		throw new Error(
			`${path}: design files are working state — topic status lives in ` +
				"docs/design/topics.md; use /forge design state <T-NNN> <status>",
		);
	}
	if (!path.startsWith("docs/")) {
		throw new Error(
			`${rawPath}: only content docs under docs/ are supported ` +
				"(docs/vision.md, docs/glossary.md, docs/requirements/**/*.md)",
		);
	}
	throw new Error(
		`${path}: not a content doc with a review status — only docs/vision.md, ` +
			"docs/glossary.md, and docs/requirements/**/*.md; ADRs use /forge design decide",
	);
}

interface LoadedContentDoc {
	path: string;
	absolute: string;
	markdown: string;
	status: ContentStatus;
}

function loadContentDoc(
	cwd: string,
	rawPath: string,
	fs: DesignFs,
): LoadedContentDoc {
	const path = normalizeDocPath(rawPath);
	assertContentDocPath(path, rawPath);
	const absolute = join(cwd, path);
	if (!fs.exists(absolute)) {
		throw new Error(`${path} is missing — check the path (or create the doc first)`);
	}
	const markdown = fs.read(absolute);
	const info = parseFrontmatterStatus(markdown);
	const allowed = CONTENT_STATUSES.join(", ");
	if (!info.hasFrontmatter) {
		throw new Error(`${path}: missing YAML frontmatter (status must be one of: ${allowed})`);
	}
	if (info.status === undefined) {
		throw new Error(`${path}: frontmatter missing status (allowed: ${allowed})`);
	}
	if (!isContentStatus(info.status)) {
		throw new Error(`${path}: invalid status "${info.status}" (allowed: ${allowed})`);
	}
	return { path, absolute, markdown, status: info.status };
}

export interface DocStatusResult {
	path: string;
	previous: ContentStatus;
	status: ContentStatus;
	changed: boolean;
}

function writeContentStatus(
	doc: LoadedContentDoc,
	status: ContentStatus,
	fs: DesignFs,
): void {
	const next = replaceFrontmatterStatus(doc.markdown, status);
	if (next === null) {
		throw new Error(
			`${doc.path}: frontmatter missing status (allowed: ${CONTENT_STATUSES.join(", ")})`,
		);
	}
	fs.write(doc.absolute, next);
}

/** Move a content doc from `draft` to `review` (idempotent when already `review`). */
export function reviewDocument(
	cwd: string,
	rawPath: string,
	fs: DesignFs = designFs,
): DocStatusResult {
	const doc = loadContentDoc(cwd, rawPath, fs);
	if (doc.status === "accepted") {
		throw new Error(
			`${doc.path} is already accepted — /forge design review does not demote accepted docs`,
		);
	}
	if (doc.status === "review") {
		return { path: doc.path, previous: "review", status: "review", changed: false };
	}
	writeContentStatus(doc, "review", fs);
	return { path: doc.path, previous: doc.status, status: "review", changed: true };
}

/** Human acceptance gate: requires `review`, sets `accepted` (idempotent). */
export function acceptDocument(
	cwd: string,
	rawPath: string,
	fs: DesignFs = designFs,
): DocStatusResult {
	const doc = loadContentDoc(cwd, rawPath, fs);
	if (doc.status === "draft") {
		throw new Error(
			`${doc.path}: status is draft — run /forge design review ${doc.path} first`,
		);
	}
	if (doc.status === "accepted") {
		return { path: doc.path, previous: "accepted", status: "accepted", changed: false };
	}
	writeContentStatus(doc, "accepted", fs);
	return { path: doc.path, previous: "review", status: "accepted", changed: true };
}

/** Human-readable summary of a review/accept run. */
export function formatDocStatusSummary(result: DocStatusResult): string {
	if (!result.changed) return `forge design: ${result.path} is already ${result.status}.`;
	return `forge design: ${result.path}: ${result.previous} → ${result.status}`;
}
