/**
 * REQ ↔ issue ↔ named-test traceability for the delivery loop.
 *
 * Issues follow the implementation-task template: the `## Acceptance`
 * section has one checkbox bullet per requirement id, each naming at least
 * one test:
 *
 *   - [ ] `REQ-UI-001`: verified by `test_name`
 *
 * The parser accepts the id with or without backticks and one or more
 * backticked test names after `verified by` (separated by commas and/or
 * `and`). A bullet that mentions a REQ id without a backticked name after
 * `verified by` is reported as missing a named test. Lines outside
 * `## Acceptance` and fenced code blocks are ignored.
 *
 * Defined requirements come from `` `[REQ-...]` `` definitions in
 * `docs/requirements/**\/*.md` (the same helper `/forge design check` uses),
 * with an injectable filesystem for tests. When no requirement docs exist,
 * the report still lists issue references and marks docs unavailable instead
 * of reporting every id as undefined.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	definedReqIds,
	listDocsMarkdown,
	REQ_ID_SOURCE,
	type CheckDocsFs,
} from "../design/check-docs";
import { listFilesRecursive } from "../design/fs";

/** Directory holding normative requirement definitions. */
export const REQUIREMENTS_PREFIX = "docs/requirements/";

const TRACE_REQ_RE = new RegExp(
	"(?<![A-Za-z0-9_-])" + REQ_ID_SOURCE + "(?![A-Za-z0-9_-])",
	"g",
);
const ACCEPTANCE_HEADING_RE = /^#{1,6}\s*Acceptance\b/i;
const ANY_HEADING_RE = /^#{1,6}\s+/;
const BULLET_RE = /^\s*[-*]\s+(?:\[[ xX]\]\s*)?(.*)$/;
const VERIFIED_BY_RE = /verified\s+by\s+(.+)$/i;
const BACKTICK_TOKEN_RE = /`([^`]+)`/g;
const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})/;
const FENCE_CLOSE_RE = /^\s*(`{3,}|~{3,})\s*$/;

const realTraceFs: CheckDocsFs = {
	exists: existsSync,
	read: (path) => readFileSync(path, "utf8"),
	list: (dir) => listFilesRecursive(dir),
};

/** One REQ bullet parsed from an issue's `## Acceptance` section. */
export interface RequirementTraceRef {
	reqId: string;
	tests: string[];
	hasTest: boolean;
}

interface FenceState {
	char: string;
	length: number;
}

function openingFence(line: string): FenceState | null {
	const match = FENCE_OPEN_RE.exec(line);
	if (match === null) return null;
	const marker = match[1] ?? "";
	return { char: marker[0] ?? "`", length: marker.length };
}

function closesFence(line: string, fence: FenceState): boolean {
	const match = FENCE_CLOSE_RE.exec(line);
	if (match === null) return false;
	const marker = match[1] ?? "";
	return (marker[0] ?? "") === fence.char && marker.length >= fence.length;
}

function testsAfterVerifiedBy(text: string): string[] {
	const match = VERIFIED_BY_RE.exec(text);
	if (match === null) return [];
	const tests: string[] = [];
	for (const token of (match[1] ?? "").matchAll(BACKTICK_TOKEN_RE)) {
		const name = (token[1] ?? "").trim();
		if (name.length > 0 && !tests.includes(name)) tests.push(name);
	}
	return tests;
}

function bulletEntries(text: string): RequirementTraceRef[] {
	const ids: string[] = [];
	for (const match of text.matchAll(TRACE_REQ_RE)) {
		const id = match[0];
		if (!ids.includes(id)) ids.push(id);
	}
	if (ids.length === 0) return [];
	const tests = testsAfterVerifiedBy(text);
	const hasTest = tests.length > 0;
	return ids.map((reqId) => ({ reqId, tests: [...tests], hasTest }));
}

/**
 * Parse REQ bullets from the `## Acceptance` section of an issue body.
 * Fenced code and other sections are ignored; bullets without a REQ id are
 * ignored (e.g. the gate criterion).
 */
export function parseRequirementTraces(body: string): RequirementTraceRef[] {
	const entries: RequirementTraceRef[] = [];
	let inAcceptance = false;
	let fence: FenceState | null = null;
	for (const rawLine of body.split("\n")) {
		const line = rawLine.replace(/\r$/, "");
		if (fence !== null) {
			if (closesFence(line, fence)) fence = null;
			continue;
		}
		const opening = openingFence(line);
		if (opening !== null) {
			fence = opening;
			continue;
		}
		const trimmed = line.trim();
		if (ANY_HEADING_RE.test(trimmed)) {
			inAcceptance = ACCEPTANCE_HEADING_RE.test(trimmed);
			continue;
		}
		if (!inAcceptance) continue;
		const bullet = BULLET_RE.exec(line);
		if (bullet === null) continue;
		entries.push(...bulletEntries(bullet[1] ?? ""));
	}
	return entries;
}

/** Requirement definitions found under `docs/requirements/**\/*.md`. */
export interface DefinedRequirements {
	/** False when no requirement Markdown files exist (docs not set up). */
	available: boolean;
	/** REQ id → repo-relative defining file (first definition wins). */
	byId: Map<string, string>;
}

/** Scan requirement docs for `` `[REQ-...]` `` definitions. */
export function collectDefinedRequirements(
	cwd: string,
	fs: CheckDocsFs = realTraceFs,
): DefinedRequirements {
	const paths = listDocsMarkdown(cwd, fs).filter((path) =>
		path.startsWith(REQUIREMENTS_PREFIX),
	);
	if (paths.length === 0) return { available: false, byId: new Map() };
	const byId = new Map<string, string>();
	for (const path of paths) {
		for (const reqId of definedReqIds(fs.read(join(cwd, path)))) {
			if (!byId.has(reqId)) byId.set(reqId, path);
		}
	}
	return { available: true, byId };
}

/** Issue data needed by the trace (title is carried for callers/future use). */
export interface TraceIssueInput {
	number: number;
	title: string;
	body: string;
	status?: string;
}

/** One issue referencing a requirement. */
export interface TraceIssueRef {
	number: number;
	status?: string;
	tests: string[];
	hasTest: boolean;
}

/** Trace row for one referenced requirement id. */
export interface TraceRow {
	reqId: string;
	definedPath?: string;
	issues: TraceIssueRef[];
}

export interface TraceUndefinedRef {
	reqId: string;
	issues: number[];
}

export interface TraceUncovered {
	reqId: string;
	path: string;
}

export interface TraceMissingTest {
	reqId?: string;
	issue: number;
	tests: string[];
}

export interface TraceReport {
	docsAvailable: boolean;
	rows: TraceRow[];
	undefinedRefs: TraceUndefinedRef[];
	uncovered: TraceUncovered[];
	missingTests: TraceMissingTest[];
}

export interface BuildTraceOptions {
	/** Override `defined.available` when the caller knows better. */
	docsAvailable?: boolean;
}

interface IssueRefState {
	number: number;
	status?: string;
	tests: string[];
	hasTest: boolean;
}

function stateFor(issue: TraceIssueInput, trace: RequirementTraceRef): IssueRefState {
	const state: IssueRefState = {
		number: issue.number,
		tests: [...trace.tests],
		hasTest: trace.hasTest,
	};
	if (issue.status !== undefined) state.status = issue.status;
	return state;
}

function mergeTrace(state: IssueRefState, trace: RequirementTraceRef): void {
	for (const test of trace.tests) {
		if (!state.tests.includes(test)) state.tests.push(test);
	}
	state.hasTest = state.hasTest && trace.hasTest;
}

function collectReferences(
	issues: readonly TraceIssueInput[],
): Map<string, Map<number, IssueRefState>> {
	const references = new Map<string, Map<number, IssueRefState>>();
	for (const issue of issues) {
		for (const trace of parseRequirementTraces(issue.body)) {
			let byIssue = references.get(trace.reqId);
			if (byIssue === undefined) {
				byIssue = new Map();
				references.set(trace.reqId, byIssue);
			}
			const existing = byIssue.get(issue.number);
			if (existing === undefined) byIssue.set(issue.number, stateFor(issue, trace));
			else mergeTrace(existing, trace);
		}
	}
	return references;
}

function compareIds(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

function toIssueRef(state: IssueRefState): TraceIssueRef {
	const ref: TraceIssueRef = {
		number: state.number,
		tests: [...state.tests],
		hasTest: state.hasTest,
	};
	if (state.status !== undefined) ref.status = state.status;
	return ref;
}

function appendMissingTests(row: TraceRow, missing: TraceMissingTest[]): void {
	for (const ref of row.issues) {
		if (ref.hasTest) continue;
		missing.push({ reqId: row.reqId, issue: ref.number, tests: [...ref.tests] });
	}
}

/**
 * Build the trace report: one row per REQ id referenced by issues, plus
 * undefined references, uncovered definitions, and missing named tests.
 * Undefined/uncovered checks only run when requirement docs are available.
 */
export function buildTrace(
	issues: readonly TraceIssueInput[],
	defined: DefinedRequirements,
	options: BuildTraceOptions = {},
): TraceReport {
	const docsAvailable = options.docsAvailable ?? defined.available;
	const references = collectReferences(issues);
	const rows: TraceRow[] = [];
	const undefinedRefs: TraceUndefinedRef[] = [];
	const missingTests: TraceMissingTest[] = [];
	for (const reqId of [...references.keys()].sort(compareIds)) {
		const byIssue = references.get(reqId);
		if (byIssue === undefined) continue;
		const issueRefs = [...byIssue.values()]
			.sort((a, b) => a.number - b.number)
			.map(toIssueRef);
		const row: TraceRow = { reqId, issues: issueRefs };
		const definedPath = docsAvailable ? defined.byId.get(reqId) : undefined;
		if (definedPath !== undefined) row.definedPath = definedPath;
		rows.push(row);
		if (docsAvailable && definedPath === undefined) {
			undefinedRefs.push({ reqId, issues: issueRefs.map((ref) => ref.number) });
		}
		appendMissingTests(row, missingTests);
	}
	const uncovered: TraceUncovered[] = [];
	if (docsAvailable) {
		for (const [reqId, path] of defined.byId) {
			if (!references.has(reqId)) uncovered.push({ reqId, path });
		}
		uncovered.sort((a, b) => compareIds(a.reqId, b.reqId));
	}
	missingTests.sort(
		(a, b) => a.issue - b.issue || compareIds(a.reqId ?? "", b.reqId ?? ""),
	);
	return { docsAvailable, rows, undefinedRefs, uncovered, missingTests };
}

function formatRow(row: TraceRow): string[] {
	const lines = [`${row.reqId}  (${row.definedPath ?? "undefined"})`];
	for (const issue of row.issues) {
		const status = issue.status === undefined ? "" : `  ${issue.status}`;
		const tests = issue.tests.length === 0 ? "none" : issue.tests.join(", ");
		lines.push(`  #${issue.number}${status}  tests: ${tests}`);
	}
	return lines;
}

function formatSection(title: string, items: readonly string[]): string[] {
	if (items.length === 0) return [`${title}: none`];
	return [`${title}:`, ...items.map((item) => `  ${item}`)];
}

/** Render a trace report for the TUI. */
export function formatTrace(report: TraceReport, repo: string): string {
	const lines: string[] = [`Forge trace — ${repo}`];
	if (!report.docsAvailable) {
		lines.push(
			"Requirement docs unavailable (no docs/requirements/**/*.md) — " +
				"undefined/uncovered checks skipped.",
		);
	}
	lines.push("");
	if (report.rows.length === 0) {
		lines.push("No REQ references found in issue acceptance bullets.");
	} else {
		for (const row of report.rows) lines.push(...formatRow(row));
	}
	lines.push("");
	const skipped = "skipped — requirement docs unavailable";
	const uncovered = report.docsAvailable
		? report.uncovered.map((entry) => `${entry.reqId}  (${entry.path})`)
		: [skipped];
	const undefinedRefs = report.docsAvailable
		? report.undefinedRefs.map(
				(entry) => `${entry.reqId}  ${entry.issues.map((n) => `#${n}`).join(", ")}`,
			)
		: [skipped];
	const missing = report.missingTests.map((entry) =>
		entry.reqId === undefined ? `#${entry.issue}` : `#${entry.issue}  ${entry.reqId}`,
	);
	lines.push(...formatSection("Uncovered requirements", uncovered));
	lines.push(...formatSection("Undefined references", undefinedRefs));
	lines.push(...formatSection("Missing named tests", missing));
	return lines.join("\n");
}
