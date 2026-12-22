/**
 * Decompose readiness gate for `/forge decompose <slice>`.
 *
 * Deterministic (zero LLM): implementation tickets may only be emitted once
 * the slice resolves to one unblocked design topic in `ready-for-spec` or
 * `done`, the docs tree passes the deterministic check, and every ADR and
 * requirement document is `accepted`.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ADR_FILE_RE } from "./adr";
import {
	checkDocs,
	definedReqIds,
	formatCheckDocsIssue,
	listDocsMarkdown,
	type CheckDocsFs,
	type CheckDocsIssue,
} from "./check-docs";
import { parseFrontmatterStatus } from "./frontmatter";
import { listFilesRecursive } from "./fs";
import {
	formatOpenBlockers,
	LEDGER_PATH,
	normalizeTopicId,
	openBlockers,
	parseLedger,
	type DesignTopic,
	type TopicStatus,
} from "./ledger";
import { slugify } from "./notes";

const realFs: CheckDocsFs = {
	exists: existsSync,
	read: (path) => readFileSync(path, "utf8"),
	list: (dir) => listFilesRecursive(dir),
};

const READY_TOPIC_STATUSES: readonly TopicStatus[] = ["ready-for-spec", "done"];
const TOPIC_ID_ARG_RE = /^T-\d+$/i;
const MAX_DOCS_CHECK_ERRORS = 20;

/** Outcome of the decompose readiness gate. */
export interface DecomposeGateResult {
	ok: boolean;
	errors: string[];
	topic?: DesignTopic;
}

/**
 * Resolve a `/forge decompose <slice>` argument to ledger topics.
 *
 * `T-NNN` (case-insensitive) matches by id; anything else matches topics whose
 * slugified title equals the slugified slice. A bare number (`1`) is never
 * treated as a topic id.
 */
export function resolveSliceTopic(
	topics: readonly DesignTopic[],
	slice: string,
): DesignTopic[] {
	const trimmed = slice.trim();
	if (trimmed.length === 0) return [];
	if (TOPIC_ID_ARG_RE.test(trimmed)) {
		const id = normalizeTopicId(trimmed);
		return topics.filter((topic) => topic.id === id);
	}
	const slug = slugify(trimmed);
	return topics.filter((topic) => slugify(topic.title) === slug);
}

function availableTopics(topics: readonly DesignTopic[]): DesignTopic[] {
	return topics.filter(
		(topic) =>
			READY_TOPIC_STATUSES.includes(topic.status) &&
			openBlockers(topic, topics).length === 0,
	);
}

function resolutionErrors(
	topics: readonly DesignTopic[],
	slice: string,
	matches: readonly DesignTopic[],
): string[] {
	const command = "/forge decompose <T-NNN>";
	if (matches.length > 1) {
		const candidates = matches
			.map((topic) => `${topic.id} "${topic.title}" (${topic.status})`)
			.join(", ");
		return [
			`ambiguous slice "${slice}" matches ${matches.length} topics: ${candidates}; ` +
				`use ${command}`,
		];
	}
	const available = availableTopics(topics);
	const list = available
		.map((topic) => `${topic.id} "${topic.title}" (${topic.status})`)
		.join(", ");
	const listed =
		available.length > 0
			? `available: ${list}`
			: "no ready-for-spec or done topics yet — finish a topic with /forge design done <T-NNN>";
	return [`no design topic matches "${slice}" — ${listed}; run ${command}`];
}

type LedgerLoad =
	| { ok: true; topics: DesignTopic[] }
	| { ok: false; errors: string[] };

function loadTopics(cwd: string, fs: CheckDocsFs): LedgerLoad {
	const absolute = join(cwd, LEDGER_PATH);
	if (!fs.exists(absolute)) {
		return {
			ok: false,
			errors: [
				`missing design ledger ${LEDGER_PATH} — add topics with ` +
					"/forge design new <title> (or run /forge setup)",
			],
		};
	}
	try {
		return { ok: true, topics: parseLedger(fs.read(absolute)) };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, errors: [`${LEDGER_PATH}: ${message}`] };
	}
}

function formatDocsCheckFailure(errors: readonly CheckDocsIssue[]): string {
	const shown = errors
		.slice(0, MAX_DOCS_CHECK_ERRORS)
		.map((error) => `  ${formatCheckDocsIssue(error)}`);
	const hidden = errors.length - shown.length;
	if (hidden > 0) {
		shown.push(`  … and ${hidden} more — run /forge design check for the full list`);
	}
	const count = errors.length;
	const header = `docs check failed (${count} issue${count === 1 ? "" : "s"}):`;
	return [header, ...shown].join("\n");
}

function readinessTopicErrors(
	topic: DesignTopic,
	topics: readonly DesignTopic[],
): string[] {
	const errors: string[] = [];
	if (!READY_TOPIC_STATUSES.includes(topic.status)) {
		const hint =
			`/forge design state ${topic.id} ready-for-spec ` +
			`(or /forge design done ${topic.id})`;
		errors.push(
			`topic ${topic.id} "${topic.title}" is ${topic.status} — finish design ` +
				`refinement, then run ${hint}`,
		);
	}
	const blockers = openBlockers(topic, topics);
	if (blockers.length > 0) {
		const list = formatOpenBlockers(blockers);
		errors.push(
			`topic ${topic.id} "${topic.title}" is blocked by ${list} — resolve its ` +
				"blockers with /forge design done <T-NNN> before decomposing",
		);
	}
	return errors;
}

function adrStatusErrors(
	cwd: string,
	paths: readonly string[],
	fs: CheckDocsFs,
): string[] {
	const errors: string[] = [];
	for (const path of paths) {
		if (!ADR_FILE_RE.test(path)) continue;
		const status = parseFrontmatterStatus(fs.read(join(cwd, path))).status ?? "missing";
		if (status === "accepted") continue;
		errors.push(`ADR ${path} is not accepted (status: ${status})`);
	}
	return errors;
}

function requirementStatusErrors(
	cwd: string,
	paths: readonly string[],
	fs: CheckDocsFs,
): string[] {
	const errors: string[] = [];
	for (const path of paths) {
		const status = parseFrontmatterStatus(fs.read(join(cwd, path))).status ?? "missing";
		if (status === "accepted") continue;
		errors.push(`requirement document ${path} is not accepted (status: ${status})`);
	}
	return errors;
}

/**
 * Check whether `/forge decompose <slice>` may emit implementation tickets.
 * Deterministic: ledger, docs check, topic resolution/status/blockers, and
 * accepted ADR/requirement documents.
 */
export function checkDecomposeReadiness(
	cwd: string,
	slice: string,
	fs: CheckDocsFs = realFs,
): DecomposeGateResult {
	const ledger = loadTopics(cwd, fs);
	if (!ledger.ok) return { ok: false, errors: ledger.errors };
	if (slice.trim().length === 0) {
		return {
			ok: false,
			errors: [
				"empty slice argument — pass a design topic id (T-NNN) or title; " +
					"run /forge decompose <T-NNN>",
			],
		};
	}

	const report = checkDocs(cwd, fs);
	if (!report.ok) {
		return { ok: false, errors: [formatDocsCheckFailure(report.errors)] };
	}

	const matches = resolveSliceTopic(ledger.topics, slice);
	const topic = matches.length === 1 ? matches[0] : undefined;
	if (topic === undefined) {
		return { ok: false, errors: resolutionErrors(ledger.topics, slice, matches) };
	}

	const paths = listDocsMarkdown(cwd, fs);
	const requirementPaths = paths.filter(
		(path) => path.startsWith("docs/requirements/") && path.endsWith(".md"),
	);
	const errors = [
		...readinessTopicErrors(topic, ledger.topics),
		...adrStatusErrors(cwd, paths, fs),
		...requirementStatusErrors(cwd, requirementPaths, fs),
	];
	const hasReq = requirementPaths.some(
		(path) => definedReqIds(fs.read(join(cwd, path))).length > 0,
	);
	if (!hasReq) {
		errors.push(
			"no REQ definitions under docs/requirements/ — promote at least one " +
				"accepted requirement before decomposing",
		);
	}
	return { ok: errors.length === 0, errors, topic };
}
