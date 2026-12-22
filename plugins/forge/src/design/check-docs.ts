/**
 * Deterministic docs check — `/forge design check`.
 *
 * Validates the repo-owned `docs/` tree without an LLM: required files,
 * frontmatter status headers, `REQ-*` definition/mention integrity, ADR
 * numbering and index links, relative Markdown links, and the reverse index
 * in `docs/AGENTS.md`. `/forge design done` and `handoff` refuse to advance
 * while any check fails.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, posix, relative } from "node:path";
import { ADR_FILE_RE, ADR_INDEX_PATH, ADR_STATUSES } from "./adr";
import { parseFrontmatterStatus } from "./frontmatter";
import { listFilesRecursive } from "./fs";
import { LEDGER_PATH, parseLedger, validateLedger } from "./ledger";
import {
	AGENTS_PATH,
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

/** Requirement ids defined (`\`[REQ-...]\``) in a Markdown document. */
export function definedReqIds(markdown: string): string[] {
	const ids: string[] = [];
	for (const line of markdown.split("\n")) {
		for (const match of line.matchAll(DEF_REQ_RE)) ids.push(match[1] ?? "");
	}
	return ids;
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
	if (path === "docs/vision.md" || path === "docs/glossary.md") {
		return { statuses: CONTENT_STATUSES };
	}
	if (path.startsWith("docs/requirements/") && path.endsWith(".md")) {
		return { statuses: CONTENT_STATUSES };
	}
	if (ADR_FILE_RE.test(path)) return { statuses: ADR_STATUSES };
	return null;
}

function checkStatuses(snapshot: DocsSnapshot, errors: CheckDocsIssue[]): void {
	const candidates = new Set<string>([...snapshot.paths, "docs/vision.md", "docs/glossary.md"]);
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

function collectReqDefinitions(
	snapshot: DocsSnapshot,
	errors: CheckDocsIssue[],
): Map<string, ReqDefinition> {
	const definitions = new Map<string, ReqDefinition>();
	for (const path of snapshot.paths) {
		const lines = readDoc(snapshot, path).split("\n");
		for (let index = 0; index < lines.length; index++) {
			const matches = (lines[index] ?? "").matchAll(DEF_REQ_RE);
			for (const match of matches) {
				const id = match[1] ?? "";
				const line = index + 1;
				const existing = definitions.get(id);
				if (existing !== undefined) {
					const where = `${existing.path}:${existing.line}`;
					errors.push(issue(path, `duplicate definition of ${id} (first in ${where})`, line));
					continue;
				}
				if (!path.startsWith("docs/requirements/")) {
					errors.push(issue(path, `definition of ${id} must live under docs/requirements/`, line));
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
		const lines = readDoc(snapshot, path).split("\n");
		for (let index = 0; index < lines.length; index++) {
			for (const match of (lines[index] ?? "").matchAll(MENTION_REQ_RE)) {
				const id = match[0];
				if (!definitions.has(id)) {
					errors.push(issue(path, `undefined requirement id ${id}`, index + 1));
				}
			}
		}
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
	let inFence = false;
	const lines = markdown.split("\n");
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index] ?? "";
		if (/^\s*(```|~~~)/.test(line)) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;
		for (const match of line.matchAll(/!?\[[^\]]*\]\(([^)]*)\)/g)) {
			const target = parseLinkTarget(match[1] ?? "");
			if (target.length > 0) links.push({ target, line: index + 1 });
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
	const definitions = collectReqDefinitions(snapshot, errors);
	checkReqMentions(snapshot, definitions, errors);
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
