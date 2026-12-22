/**
 * Deterministic docs check — `/forge design check`.
 *
 * Validates the repo-owned `docs/` tree without an LLM: required files,
 * frontmatter status headers, goals (`G<n>` definitions/mentions and
 * REQ→goal citations), `REQ-*` definition/mention integrity, glossary table
 * integrity, implementation-guide slices, ADR numbering and index links,
 * relative Markdown links, and the reverse index in `docs/AGENTS.md`.
 * Fenced code blocks and HTML comments are ignored for REQ/goal scans.
 * `/forge design done` and `handoff` refuse to advance while any check fails.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, posix, relative } from "node:path";
import { ADR_FILE_RE, ADR_INDEX_PATH, ADR_STATUSES } from "./adr";
import { parseFrontmatterStatus } from "./frontmatter";
import { listFilesRecursive } from "./fs";
import { LEDGER_PATH, normalizeTopicId, parseLedger, validateLedger } from "./ledger";
import { isSeparatorCells, parseTableCells } from "./markdown-table";
import {
	AGENTS_PATH,
	cleanCell,
	parseReverseRows,
	reverseIndexSection,
	type ReverseIndexRow,
} from "./reverse-index";

/** Filesystem operations the docs check needs (injectable for tests). */
export interface CheckDocsFs {
	exists(path: string): boolean;
	read(path: string): string;
	/** Absolute paths of every file under `dir`, recursively, sorted. */
	list(dir: string): string[];
}

const realFs: CheckDocsFs = {
	exists: existsSync,
	read: (path) => readFileSync(path, "utf8"),
	list: (dir) => listFilesRecursive(dir),
};

/** Repo-relative sorted Markdown paths under `docs/`. */
export function listDocsMarkdown(cwd: string, fs: CheckDocsFs = realFs): string[] {
	const absoluteDocs = join(cwd, "docs");
	const listed = fs.exists(absoluteDocs) ? fs.list(absoluteDocs) : [];
	return listed
		.map((absolute) => relative(cwd, absolute).replaceAll("\\", "/").replace(/^\.\//, ""))
		.filter((path) => path.endsWith(".md"))
		.sort();
}

export interface CheckDocsIssue {
	path: string;
	message: string;
	line?: number;
}

export interface CheckDocsReport {
	ok: boolean;
	errors: CheckDocsIssue[];
}

const REQUIRED_DOCS = [
	"docs/AGENTS.md",
	"docs/vision.md",
	"docs/glossary.md",
	"docs/adr/README.md",
] as const;

export const CONTENT_STATUSES = ["draft", "review", "accepted"] as const;

/** Requirement id shape: `REQ-<DOMAIN>-<NNN>` with an optional lowercase suffix. */
export const REQ_ID_SOURCE = "REQ-[A-Z0-9]+-\\d{3,}[a-z]?";
/** Anchored match for a single requirement id. */
export const REQ_ID_RE = /^REQ-[A-Z0-9]+-\d{3,}[a-z]?$/;
/** Domain segment of a requirement id (`REQ-UI-001` -> `UI`). */
export const REQ_DOMAIN_RE = /^REQ-([A-Z0-9]+)-\d{3,}[a-z]?$/;

const DEF_REQ_RE = new RegExp("`\\[(" + REQ_ID_SOURCE + ")\\]`", "g");
const MENTION_REQ_RE = new RegExp("(?<![A-Za-z0-9_-])" + REQ_ID_SOURCE + "(?![A-Za-z0-9_-])", "g");

export const VISION_PATH = "docs/vision.md";
export const GLOSSARY_PATH = "docs/glossary.md";
export const GUIDE_PATH = "docs/99-implementation-guide.md";

const GOAL_DEF_RE = /^\s*(?:[-*]\s+|###\s+)\*{0,2}(G\d+)\b/;
/** Goal mention token shape: `G<digits>` as a standalone word. */
export const GOAL_MENTION_SOURCE = "G\\d+";
export const GOAL_MENTION_RE = new RegExp(
	"(?<![A-Za-z0-9_])" + GOAL_MENTION_SOURCE + "(?![A-Za-z0-9_])",
	"g",
);
const TOPIC_ARG_RE = /^T-\d+$/i;
const PLACEHOLDER_CELL_RE = /<[^>]+>|\bT-NNN\b/;

interface ScannableLine {
	line: number;
	text: string;
}

interface FenceState {
	char: string;
	length: number;
}

function openingFence(line: string): FenceState | null {
	const match = /^\s*(`{3,}|~{3,})/.exec(line);
	if (match === null) return null;
	const marker = match[1] ?? "";
	return { char: marker[0] ?? "`", length: marker.length };
}

function isClosingFence(line: string, fence: FenceState): boolean {
	const match = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
	if (match === null) return false;
	const marker = match[1] ?? "";
	return (marker[0] ?? "") === fence.char && marker.length >= fence.length;
}

function stripHtmlComments(line: string, state: { inComment: boolean }): string {
	let text = line;
	let visible = "";
	while (text.length > 0) {
		if (state.inComment) {
			const end = text.indexOf("-->");
			if (end === -1) return visible;
			text = text.slice(end + 3);
			state.inComment = false;
			continue;
		}
		const start = text.indexOf("<!--");
		if (start === -1) return visible + text;
		visible += text.slice(0, start);
		text = text.slice(start + 4);
		state.inComment = true;
	}
	return visible;
}

/**
 * Lines outside fenced code blocks with HTML comments stripped. Unclosed
 * fences consume the rest of the document; original line numbers are kept.
 */
function scannableLines(markdown: string): ScannableLine[] {
	const result: ScannableLine[] = [];
	const comment = { inComment: false };
	let fence: FenceState | null = null;
	const lines = markdown.split("\n");
	for (let index = 0; index < lines.length; index++) {
		const raw = (lines[index] ?? "").replace(/\r$/, "");
		if (fence !== null) {
			if (isClosingFence(raw, fence)) fence = null;
			continue;
		}
		const opening = openingFence(raw);
		if (opening !== null) {
			fence = opening;
			continue;
		}
		result.push({ line: index + 1, text: stripHtmlComments(raw, comment) });
	}
	return result;
}

/** Requirement ids defined (`\`[REQ-...]\``) in a Markdown document. */
export function definedReqIds(markdown: string): string[] {
	const ids: string[] = [];
	for (const { text } of scannableLines(markdown)) {
		for (const match of text.matchAll(DEF_REQ_RE)) ids.push(match[1] ?? "");
	}
	return ids;
}

/** Goal tokens (`G<n>`) mentioned in a piece of text. */
export function mentionedGoalIds(text: string): string[] {
	return [...text.matchAll(GOAL_MENTION_RE)].map((match) => match[0]);
}

/** Goal ids defined as `- G1 — ...` bullets or `### G1 ...` headings. */
export function definedGoalIds(markdown: string): string[] {
	return collectGoalDefinitions(markdown).map((goal) => goal.id);
}

interface GoalDefinition {
	id: string;
	line: number;
}

function collectGoalDefinitions(markdown: string): GoalDefinition[] {
	const goals: GoalDefinition[] = [];
	for (const { line, text } of scannableLines(markdown)) {
		const match = GOAL_DEF_RE.exec(text);
		if (match?.[1] !== undefined) goals.push({ id: match[1], line });
	}
	return goals;
}

interface DocsSnapshot {
	cwd: string;
	fs: CheckDocsFs;
	paths: string[];
	contents: Map<string, string>;
}

function loadSnapshot(cwd: string, fs: CheckDocsFs): DocsSnapshot {
	const paths = listDocsMarkdown(cwd, fs);
	const contents = new Map<string, string>();
	for (const path of paths) contents.set(path, fs.read(join(cwd, path)));
	return { cwd, fs, paths, contents };
}

function issue(path: string, message: string, line?: number): CheckDocsIssue {
	return line === undefined ? { path, message } : { path, message, line };
}

function exists(snapshot: DocsSnapshot, path: string): boolean {
	return snapshot.fs.exists(join(snapshot.cwd, path));
}

function readDoc(snapshot: DocsSnapshot, path: string): string {
	return snapshot.contents.get(path) ?? snapshot.fs.read(join(snapshot.cwd, path));
}

function checkRequiredDocs(snapshot: DocsSnapshot, errors: CheckDocsIssue[]): void {
	for (const path of REQUIRED_DOCS) {
		if (!exists(snapshot, path)) errors.push(issue(path, "missing required docs file"));
	}
}

interface StatusRule {
	statuses: readonly string[];
}

function statusRuleFor(path: string): StatusRule | null {
	if (path === VISION_PATH || path === GLOSSARY_PATH) {
		return { statuses: CONTENT_STATUSES };
	}
	if (path.startsWith("docs/requirements/") && path.endsWith(".md")) {
		return { statuses: CONTENT_STATUSES };
	}
	if (ADR_FILE_RE.test(path)) return { statuses: ADR_STATUSES };
	return null;
}

function checkStatuses(snapshot: DocsSnapshot, errors: CheckDocsIssue[]): void {
	const candidates = new Set<string>([...snapshot.paths, VISION_PATH, GLOSSARY_PATH]);
	for (const path of [...candidates].sort()) {
		const rule = statusRuleFor(path);
		if (rule === null || !exists(snapshot, path)) continue;
		const info = parseFrontmatterStatus(readDoc(snapshot, path));
		const allowed = rule.statuses.join(", ");
		if (!info.hasFrontmatter) {
			errors.push(issue(path, `missing YAML frontmatter (allowed status: ${allowed})`));
		} else if (info.status === undefined) {
			errors.push(issue(path, `frontmatter missing status (allowed: ${allowed})`));
		} else if (!rule.statuses.includes(info.status)) {
			errors.push(issue(path, `invalid status "${info.status}" (allowed: ${allowed})`));
		}
	}
}

interface ReqDefinition {
	id: string;
	path: string;
	line: number;
}

function collectGoals(snapshot: DocsSnapshot, errors: CheckDocsIssue[]): Set<string> {
	const defined = new Set<string>();
	const firstLines = new Map<string, number>();
	if (!exists(snapshot, VISION_PATH)) return defined;
	for (const goal of collectGoalDefinitions(readDoc(snapshot, VISION_PATH))) {
		const first = firstLines.get(goal.id);
		if (first !== undefined) {
			const where = `${VISION_PATH}:${first}`;
			errors.push(issue(VISION_PATH, `duplicate goal id ${goal.id} (first in ${where})`, goal.line));
			continue;
		}
		firstLines.set(goal.id, goal.line);
		defined.add(goal.id);
	}
	return defined;
}

function checkGoalMentions(
	snapshot: DocsSnapshot,
	goals: ReadonlySet<string>,
	errors: CheckDocsIssue[],
): void {
	for (const path of snapshot.paths) {
		for (const { line, text } of scannableLines(readDoc(snapshot, path))) {
			for (const id of mentionedGoalIds(text)) {
				if (!goals.has(id)) errors.push(issue(path, `undefined goal id ${id}`, line));
			}
		}
	}
}

function collectReqDefinitions(
	snapshot: DocsSnapshot,
	goals: ReadonlySet<string>,
	errors: CheckDocsIssue[],
): Map<string, ReqDefinition> {
	const definitions = new Map<string, ReqDefinition>();
	for (const path of snapshot.paths) {
		for (const { line, text } of scannableLines(readDoc(snapshot, path))) {
			for (const match of text.matchAll(DEF_REQ_RE)) {
				const id = match[1] ?? "";
				const existing = definitions.get(id);
				if (existing !== undefined) {
					const where = `${existing.path}:${existing.line}`;
					errors.push(issue(path, `duplicate definition of ${id} (first in ${where})`, line));
					continue;
				}
				if (!path.startsWith("docs/requirements/")) {
					errors.push(issue(path, `definition of ${id} must live under docs/requirements/`, line));
				}
				if (!mentionedGoalIds(text).some((goalId) => goals.has(goalId))) {
					const message = `requirement ${id} must cite at least one defined goal (G<n>)`;
					errors.push(issue(path, message, line));
				}
				definitions.set(id, { id, path, line });
			}
		}
	}
	return definitions;
}

function checkReqMentions(
	snapshot: DocsSnapshot,
	definitions: Map<string, ReqDefinition>,
	errors: CheckDocsIssue[],
): void {
	for (const path of snapshot.paths) {
		for (const { line, text } of scannableLines(readDoc(snapshot, path))) {
			for (const match of text.matchAll(MENTION_REQ_RE)) {
				const id = match[0];
				if (!definitions.has(id)) {
					errors.push(issue(path, `undefined requirement id ${id}`, line));
				}
			}
		}
	}
}

function validateGlossaryRow(
	cells: readonly string[],
	line: number,
	seen: Map<string, number>,
	errors: CheckDocsIssue[],
): void {
	const term = cleanCell(cells[0] ?? "");
	const definition = cleanCell(cells[1] ?? "");
	if (term.length === 0) {
		errors.push(issue(GLOSSARY_PATH, "glossary row has an empty Term", line));
		return;
	}
	if (definition.length === 0) {
		errors.push(issue(GLOSSARY_PATH, `glossary term "${term}" has an empty Definition`, line));
	}
	const key = term.toLowerCase();
	const first = seen.get(key);
	if (first !== undefined) {
		const message = `duplicate glossary term "${term}" (first in ${GLOSSARY_PATH}:${first})`;
		errors.push(issue(GLOSSARY_PATH, message, line));
		return;
	}
	seen.set(key, line);
}

function checkGlossary(snapshot: DocsSnapshot, errors: CheckDocsIssue[]): void {
	if (!exists(snapshot, GLOSSARY_PATH)) return;
	const seen = new Map<string, number>();
	let headerSeen = false;
	for (const { line, text } of scannableLines(readDoc(snapshot, GLOSSARY_PATH))) {
		const cells = parseTableCells(text);
		if (cells === null) {
			if (headerSeen) break;
			continue;
		}
		if (isSeparatorCells(cells)) continue;
		if (!headerSeen) {
			const first = cleanCell(cells[0] ?? "").toLowerCase();
			const second = cleanCell(cells[1] ?? "").toLowerCase();
			headerSeen = first === "term" && second === "definition";
			continue;
		}
		validateGlossaryRow(cells, line, seen, errors);
	}
}

interface SliceColumns {
	slice: number;
	topic: number;
	scope: number;
	gate: number;
}

function sliceColumns(cells: readonly string[]): SliceColumns | null {
	const byName = new Map<string, number>();
	cells.forEach((cell, index) => byName.set(cleanCell(cell).toLowerCase(), index));
	const slice = byName.get("slice");
	const topic = byName.get("design topic");
	const scope = byName.get("scope");
	const gate = byName.get("gate");
	if (slice === undefined || topic === undefined || scope === undefined || gate === undefined) {
		return null;
	}
	return { slice, topic, scope, gate };
}

function slicesSection(markdown: string): ScannableLine[] {
	const lines = scannableLines(markdown);
	const start = lines.findIndex(({ text }) => /^##\s+slices\s*$/i.test(text.trim()));
	if (start === -1) return [];
	const result: ScannableLine[] = [];
	for (let index = start + 1; index < lines.length; index++) {
		const entry = lines[index];
		if (entry === undefined) continue;
		if (/^#{1,6}\s+/.test(entry.text.trim())) break;
		result.push(entry);
	}
	return result;
}

type SliceLedger =
	| { status: "missing" }
	| { status: "invalid" }
	| { status: "ok"; ids: Set<string> };

function sliceLedger(snapshot: DocsSnapshot): SliceLedger {
	if (!exists(snapshot, LEDGER_PATH)) return { status: "missing" };
	try {
		const topics = parseLedger(readDoc(snapshot, LEDGER_PATH));
		return { status: "ok", ids: new Set(topics.map((topic) => topic.id)) };
	} catch {
		return { status: "invalid" };
	}
}

/** One concrete row of the implementation-guide Slices table. */
export interface ImplementationSliceRow {
	slice: string;
	topic: string;
	scope: string;
	gate: string;
	line: number;
}

/** Rows of the implementation-guide Slices table, placeholders excluded. */
export function parseImplementationSlices(markdown: string): ImplementationSliceRow[] {
	let columns: SliceColumns | null = null;
	const rows: ImplementationSliceRow[] = [];
	for (const { line, text } of slicesSection(markdown)) {
		const cells = parseTableCells(text);
		if (cells === null || isSeparatorCells(cells)) continue;
		if (columns === null) {
			columns = sliceColumns(cells);
			continue;
		}
		const row = parseSliceRow(cells, columns, line);
		if (isPlaceholderSliceRow(row)) continue;
		rows.push(row);
	}
	return rows;
}

function checkSliceTopic(
	row: ImplementationSliceRow,
	label: string,
	ledger: SliceLedger,
	errors: CheckDocsIssue[],
): void {
	if (row.topic.length === 0) return;
	if (!TOPIC_ARG_RE.test(row.topic)) {
		const message = `${label} has invalid Design topic "${row.topic}" (expected T-NNN)`;
		errors.push(issue(GUIDE_PATH, message, row.line));
		return;
	}
	const id = normalizeTopicId(row.topic);
	if (ledger.status === "missing") {
		const message = `${label} references design topic ${id} but ${LEDGER_PATH} is missing`;
		errors.push(issue(GUIDE_PATH, message, row.line));
		return;
	}
	if (ledger.status === "invalid") return;
	if (!ledger.ids.has(id)) {
		errors.push(issue(GUIDE_PATH, `${label} references unknown design topic ${id}`, row.line));
	}
}

function checkSliceScopeReqs(
	row: ImplementationSliceRow,
	label: string,
	definitions: Map<string, ReqDefinition>,
	errors: CheckDocsIssue[],
): void {
	for (const match of row.scope.matchAll(MENTION_REQ_RE)) {
		const id = match[0];
		if (definitions.has(id)) continue;
		const message = `${label} references undefined requirement id ${id}`;
		errors.push(issue(GUIDE_PATH, message, row.line));
	}
}

function validateSliceRow(
	row: ImplementationSliceRow,
	ledger: SliceLedger,
	definitions: Map<string, ReqDefinition>,
	seen: Map<string, number>,
	errors: CheckDocsIssue[],
): void {
	const label = row.slice.length > 0 ? `slice "${row.slice}"` : "implementation guide row";
	if (row.slice.length === 0) {
		errors.push(issue(GUIDE_PATH, "implementation guide row has an empty Slice", row.line));
	}
	if (row.topic.length === 0) {
		errors.push(issue(GUIDE_PATH, `${label} has an empty Design topic`, row.line));
	}
	if (row.scope.length === 0) {
		errors.push(issue(GUIDE_PATH, `${label} has an empty Scope`, row.line));
	}
	if (row.gate.length === 0) {
		errors.push(issue(GUIDE_PATH, `${label} has an empty Gate`, row.line));
	}
	if (row.slice.length > 0) {
		const key = row.slice.toLowerCase();
		const first = seen.get(key);
		if (first !== undefined) {
			const message = `duplicate slice "${row.slice}" (first in ${GUIDE_PATH}:${first})`;
			errors.push(issue(GUIDE_PATH, message, row.line));
		} else {
			seen.set(key, row.line);
		}
	}
	checkSliceTopic(row, label, ledger, errors);
	checkSliceScopeReqs(row, label, definitions, errors);
}

function parseSliceRow(
	cells: readonly string[],
	columns: SliceColumns,
	line: number,
): ImplementationSliceRow {
	return {
		slice: cleanCell(cells[columns.slice] ?? ""),
		topic: cleanCell(cells[columns.topic] ?? ""),
		scope: cleanCell(cells[columns.scope] ?? ""),
		gate: cleanCell(cells[columns.gate] ?? ""),
		line,
	};
}

function isPlaceholderSliceRow(row: ImplementationSliceRow): boolean {
	return [row.slice, row.topic, row.scope, row.gate].some((cell) =>
		PLACEHOLDER_CELL_RE.test(cell),
	);
}

function checkSlices(
	snapshot: DocsSnapshot,
	definitions: Map<string, ReqDefinition>,
	errors: CheckDocsIssue[],
): void {
	if (!exists(snapshot, GUIDE_PATH)) return;
	const ledger = sliceLedger(snapshot);
	const seen = new Map<string, number>();
	for (const row of parseImplementationSlices(readDoc(snapshot, GUIDE_PATH))) {
		validateSliceRow(row, ledger, definitions, seen, errors);
	}
}

interface AdrFile {
	path: string;
	number: string;
}

interface AdrCollection {
	files: AdrFile[];
	byNumber: Map<string, string>;
}

function collectAdrFiles(snapshot: DocsSnapshot, errors: CheckDocsIssue[]): AdrCollection {
	const files: AdrFile[] = [];
	const byNumber = new Map<string, string>();
	for (const path of snapshot.paths) {
		const match = ADR_FILE_RE.exec(path);
		if (match === null) continue;
		const number = match[1] ?? "";
		const existing = byNumber.get(number);
		if (existing !== undefined) {
			errors.push(issue(path, `duplicate ADR number ${number} (also ${existing})`));
			continue;
		}
		byNumber.set(number, path);
		files.push({ path, number });
	}
	return { files, byNumber };
}

function checkAdrIndexLinks(
	snapshot: DocsSnapshot,
	adrFiles: readonly AdrFile[],
	errors: CheckDocsIssue[],
): void {
	if (!exists(snapshot, ADR_INDEX_PATH)) return;
	const readme = readDoc(snapshot, ADR_INDEX_PATH);
	for (const adr of adrFiles) {
		const basename = posix.basename(adr.path);
		if (!readme.includes(basename) && !readme.includes(adr.path)) {
			errors.push(issue(ADR_INDEX_PATH, `ADR ${adr.path} is not linked from the index`));
		}
	}
}

interface LinkRef {
	target: string;
	line: number;
}

function parseLinkTarget(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed.length === 0) return "";
	const angle = /^<([^>]*)>/.exec(trimmed);
	if (angle !== null) return (angle[1] ?? "").trim();
	const space = trimmed.search(/\s/);
	return space === -1 ? trimmed : trimmed.slice(0, space).trim();
}

function extractLinks(markdown: string): LinkRef[] {
	const links: LinkRef[] = [];
	for (const { line, text } of scannableLines(markdown)) {
		for (const match of text.matchAll(/!?\[[^\]]*\]\(([^)]*)\)/g)) {
			const target = parseLinkTarget(match[1] ?? "");
			if (target.length > 0) links.push({ target, line });
		}
	}
	return links;
}

function isExternalOrAnchor(target: string): boolean {
	const lower = target.toLowerCase();
	return (
		lower.startsWith("http://") ||
		lower.startsWith("https://") ||
		lower.startsWith("mailto:") ||
		lower.startsWith("//") ||
		lower.startsWith("#")
	);
}

function resolveLinkPath(fromPath: string, target: string): string | null {
	const hash = target.indexOf("#");
	const withoutAnchor = hash === -1 ? target : target.slice(0, hash);
	if (withoutAnchor.length === 0) return null;
	const base = withoutAnchor.startsWith("/")
		? withoutAnchor.slice(1)
		: posix.join(posix.dirname(fromPath), withoutAnchor);
	const normalized = posix.normalize(base).replace(/\/+$/, "");
	if (normalized === "" || normalized === ".") return ".";
	if (normalized === ".." || normalized.startsWith("../")) return null;
	return normalized.replace(/^\.\//, "");
}

function checkLinks(snapshot: DocsSnapshot, errors: CheckDocsIssue[]): void {
	for (const path of snapshot.paths) {
		for (const link of extractLinks(readDoc(snapshot, path))) {
			if (isExternalOrAnchor(link.target)) continue;
			const resolved = resolveLinkPath(path, link.target);
			if (resolved === null) {
				errors.push(issue(path, `link target escapes the repository: ${link.target}`, link.line));
			} else if (resolved !== "." && !exists(snapshot, resolved)) {
				const where = `${link.target} (resolved to ${resolved})`;
				errors.push(issue(path, `broken link: ${where}`, link.line));
			}
		}
	}
}

function validateReverseRow(
	snapshot: DocsSnapshot,
	row: ReverseIndexRow,
	definitions: Map<string, ReqDefinition>,
	adrs: AdrCollection,
	errors: CheckDocsIssue[],
): void {
	if (row.definition.length === 0 || !exists(snapshot, row.definition)) {
		errors.push(issue(AGENTS_PATH, `reverse-index path does not exist: ${row.definition}`, row.line));
	}
	if (row.kind === "REQ") {
		const def = definitions.get(row.id);
		if (def === undefined) {
			errors.push(issue(AGENTS_PATH, `unknown REQ id in reverse index: ${row.id}`, row.line));
		} else if (row.definition !== def.path) {
			const stale = `${row.definition} (expected ${def.path})`;
			errors.push(issue(AGENTS_PATH, `stale definition for ${row.id}: ${stale}`, row.line));
		}
		return;
	}
	if (row.kind === "ADR") {
		validateAdrRow(row, adrs, errors);
		return;
	}
	errors.push(issue(AGENTS_PATH, `unknown reverse-index kind "${row.kind}" for ${row.id}`, row.line));
}

function validateAdrRow(
	row: ReverseIndexRow,
	adrs: AdrCollection,
	errors: CheckDocsIssue[],
): void {
	const number = /^ADR-(\d{4})$/.exec(row.id)?.[1];
	if (number === undefined) {
		const expected = `${row.id} (expected ADR-NNNN)`;
		errors.push(issue(AGENTS_PATH, `invalid ADR id in reverse index: ${expected}`, row.line));
		return;
	}
	const adrPath = adrs.byNumber.get(number);
	if (adrPath === undefined) {
		errors.push(issue(AGENTS_PATH, `unknown ADR id in reverse index: ${row.id}`, row.line));
	} else if (row.definition !== adrPath) {
		const stale = `${row.definition} (expected ${adrPath})`;
		errors.push(issue(AGENTS_PATH, `stale definition for ${row.id}: ${stale}`, row.line));
	}
}

function checkReverseIndex(
	snapshot: DocsSnapshot,
	definitions: Map<string, ReqDefinition>,
	adrs: AdrCollection,
	errors: CheckDocsIssue[],
): void {
	if (!exists(snapshot, AGENTS_PATH)) return;
	const section = reverseIndexSection(readDoc(snapshot, AGENTS_PATH));
	if (section === null) {
		errors.push(issue(AGENTS_PATH, 'missing "## Reverse index" section'));
		return;
	}
	const rows = parseReverseRows(section.lines);
	const seenReq = new Set<string>();
	const seenAdr = new Set<string>();
	for (const row of rows) {
		validateReverseRow(snapshot, row, definitions, adrs, errors);
		const seen = row.kind === "REQ" ? seenReq : row.kind === "ADR" ? seenAdr : null;
		if (seen === null) continue;
		if (seen.has(row.id)) {
			errors.push(issue(AGENTS_PATH, `duplicate reverse-index row for ${row.id}`, row.line));
		}
		seen.add(row.id);
	}
	for (const def of [...definitions.values()].sort((a, b) => a.id.localeCompare(b.id))) {
		if (!seenReq.has(def.id)) {
			const row = `| ${def.id} | REQ | ${def.path} |`;
			errors.push(issue(AGENTS_PATH, `reverse index missing row: ${row}`));
		}
	}
	for (const adr of adrs.files) {
		if (!seenAdr.has(`ADR-${adr.number}`)) {
			const row = `| ADR-${adr.number} | ADR | ${adr.path} |`;
			errors.push(issue(AGENTS_PATH, `reverse index missing row: ${row}`));
		}
	}
}

function checkLedger(snapshot: DocsSnapshot, errors: CheckDocsIssue[]): void {
	if (!exists(snapshot, LEDGER_PATH)) return;
	let messages: string[];
	try {
		messages = validateLedger(parseLedger(readDoc(snapshot, LEDGER_PATH)));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		errors.push(issue(LEDGER_PATH, `ledger parse error: ${message}`));
		return;
	}
	for (const message of messages) errors.push(issue(LEDGER_PATH, message));
}

/** Run every deterministic docs check against `cwd`'s `docs/` tree. */
export function checkDocs(cwd: string, fs: CheckDocsFs = realFs): CheckDocsReport {
	const snapshot = loadSnapshot(cwd, fs);
	const errors: CheckDocsIssue[] = [];
	checkRequiredDocs(snapshot, errors);
	checkLedger(snapshot, errors);
	checkStatuses(snapshot, errors);
	const goals = collectGoals(snapshot, errors);
	checkGoalMentions(snapshot, goals, errors);
	const definitions = collectReqDefinitions(snapshot, goals, errors);
	checkReqMentions(snapshot, definitions, errors);
	checkGlossary(snapshot, errors);
	checkSlices(snapshot, definitions, errors);
	const adrs = collectAdrFiles(snapshot, errors);
	checkAdrIndexLinks(snapshot, adrs.files, errors);
	checkLinks(snapshot, errors);
	checkReverseIndex(snapshot, definitions, adrs, errors);
	return { ok: errors.length === 0, errors };
}

/** One report line for a docs issue: `path[:line]: message`. */
export function formatCheckDocsIssue(error: CheckDocsIssue): string {
	const location = error.line === undefined ? error.path : `${error.path}:${error.line}`;
	return `${location}: ${error.message}`;
}

/** Human-readable report: `OK` or one `path[:line]: message` line per issue. */
export function formatCheckDocsReport(report: CheckDocsReport): string {
	if (report.ok) return "forge docs check: OK";
	const count = report.errors.length;
	const lines = [`forge docs check: ${count} issue${count === 1 ? "" : "s"}`];
	for (const error of report.errors) lines.push(`  ${formatCheckDocsIssue(error)}`);
	return lines.join("\n");
}
