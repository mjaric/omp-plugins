/**
 * `/forge design decide <T-NNN> <ADR-ref>` — record explicit human acceptance
 * of an ADR. Deterministic and human-invoked: sets the ADR frontmatter status
 * to `accepted`, updates the ADR index table, upserts the `docs/AGENTS.md`
 * reverse-index row, links the ADR from the ledger topic, and moves a
 * `needs-decision` topic back to `refining`. Idempotent when already accepted.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix, relative } from "node:path";
import {
	ADR_DIR,
	ADR_FILE_RE,
	ADR_INDEX_PATH,
	ADR_STATUSES,
	adrIdFor,
	isAdrStatus,
} from "./adr";
import { parseFrontmatterStatus, replaceFrontmatterStatus } from "./frontmatter";
import { listFilesRecursive } from "./fs";
import {
	findTopic,
	readTopics,
	updateTopic,
	type DesignTopic,
	type LedgerFs,
	type TopicStatus,
} from "./ledger";
import { isSeparatorCells, parseTableCells } from "./markdown-table";
import { AGENTS_PATH, upsertReverseRow } from "./reverse-index";

/** Filesystem operations the decide flow needs (injectable for tests). */
export interface DecideFs extends LedgerFs {
	/** Absolute paths of every file under `dir`, recursively, sorted. */
	list(dir: string): string[];
}

const realFs: DecideFs = {
	exists: existsSync,
	read: (path) => readFileSync(path, "utf8"),
	write: (path, content) => writeFileSync(path, content),
	mkdirp: (dir) => {
		mkdirSync(dir, { recursive: true });
	},
	list: (dir) => listFilesRecursive(dir),
};

const ADR_INDEX_HEADER = ["| ADR | Status | Title |", "| --- | --- | --- |"] as const;

/** Resolve an ADR reference to exactly one `docs/adr/NNNN-*.md` path. */
export function resolveAdrRef(ref: string, adrPaths: readonly string[]): string {
	const raw = ref.trim().replaceAll("\\", "/").replace(/^\.\//, "");
	if (raw.length === 0) throw new Error("ADR reference is empty");
	if (raw.toLowerCase() === "readme.md" || raw === ADR_INDEX_PATH) {
		throw new Error("ADR reference must name an ADR file, not the index README.md");
	}
	const numeric = /^(?:ADR-)?(\d{4})$/i.exec(raw);
	let matches: string[];
	if (numeric !== null) {
		const number = numeric[1] ?? "";
		matches = adrPaths.filter((path) => ADR_FILE_RE.exec(path)?.[1] === number);
	} else if (raw.startsWith(`${ADR_DIR}/`)) {
		const normalized = posix.normalize(raw);
		matches = adrPaths.filter((path) => path === normalized);
	} else if (!raw.includes("/")) {
		matches = adrPaths.filter((path) => posix.basename(path) === raw);
	} else {
		matches = [];
	}
	if (matches.length === 0) {
		throw new Error(`ADR not found: "${ref}" (expected ${ADR_DIR}/NNNN-*.md, ADR-NNNN, or NNNN)`);
	}
	if (matches.length > 1) {
		throw new Error(`ambiguous ADR reference "${ref}" matches ${matches.join(", ")}`);
	}
	return matches[0] ?? "";
}

/** H1 title of an ADR (number prefix stripped); falls back to the filename slug. */
export function extractAdrTitle(markdown: string, adrPath: string): string {
	for (const raw of bodyLines(markdown)) {
		const match = /^#\s+(.+?)\s*$/.exec(raw.trim());
		if (match === null) continue;
		const heading = (match[1] ?? "").trim();
		const stripped = heading.replace(/^(?:ADR-)?\d{4}\s*(?:[—–:-]\s*)?/, "").trim();
		if (stripped.length > 0) return stripped.replaceAll("|", "/");
	}
	const stem = posix.basename(adrPath).replace(/^\d{4}-/, "").replace(/\.md$/, "");
	const words = stem.replaceAll("-", " ").trim();
	return (words.length > 0 ? words : posix.basename(adrPath)).replaceAll("|", "/");
}

function bodyLines(markdown: string): string[] {
	const lines = markdown.split("\n").map((line) => line.replace(/\r$/, ""));
	if (lines[0]?.trim() !== "---") return lines;
	for (let index = 1; index < lines.length; index++) {
		if (lines[index]?.trim() === "---") return lines.slice(index + 1);
	}
	return lines;
}

interface AdrIndexEntry {
	adrId: string;
	adrFile: string;
	title: string;
}

interface AdrIndexUpdate {
	markdown: string;
	action: "added" | "updated";
}

interface LineRange {
	start: number;
	end: number;
}

function indexSectionRange(lines: readonly string[]): LineRange | null {
	const heading = lines.findIndex((line) => /^##\s+index\s*$/i.test(line.trim()));
	if (heading === -1) return null;
	let end = lines.length;
	for (let index = heading + 1; index < lines.length; index++) {
		if (/^#{1,6}\s+/.test((lines[index] ?? "").trim())) {
			end = index;
			break;
		}
	}
	return { start: heading + 1, end };
}

function indexTableRange(lines: readonly string[], range: LineRange): LineRange | null {
	for (let index = range.start; index < range.end; index++) {
		const cells = parseTableCells(lines[index] ?? "");
		if (cells === null || cells.length < 3) continue;
		if ((cells[0] ?? "").trim().toLowerCase() !== "adr") continue;
		let end = index + 1;
		while (end < range.end && parseTableCells(lines[end] ?? "") !== null) end++;
		return { start: index, end };
	}
	return null;
}

function rowLinksAdr(line: string, adrFile: string): boolean {
	for (const match of line.matchAll(/\]\(([^)]+)\)/g)) {
		const rawTarget = (match[1] ?? "").trim();
		const unwrapped =
			rawTarget.startsWith("<") && rawTarget.endsWith(">")
				? rawTarget.slice(1, -1)
				: rawTarget;
		const target = (unwrapped.split(/\s+/)[0] ?? "").split("#")[0] ?? "";
		const normalized = target.replaceAll("\\", "/").replace(/^\.\//, "");
		if (normalized.length === 0) continue;
		if (normalized === adrFile || normalized === `${ADR_DIR}/${adrFile}`) return true;
		if (posix.basename(normalized) === adrFile) return true;
	}
	return false;
}

function insertIndexTable(lines: string[], range: LineRange, row: string): string {
	let insertAt = range.end;
	if (insertAt === lines.length && (lines[lines.length - 1] ?? "").trim() === "") {
		insertAt = lines.length - 1;
	}
	const block = [...ADR_INDEX_HEADER, row];
	const before = insertAt > 0 ? (lines[insertAt - 1] ?? "").trim() : "";
	const after = insertAt < lines.length ? (lines[insertAt] ?? "").trim() : "";
	const prefix = before.length > 0 ? [""] : [];
	const suffix = after.length > 0 ? [""] : [];
	lines.splice(insertAt, 0, ...prefix, ...block, ...suffix);
	return lines.join("\n");
}

function upsertAdrIndex(readme: string, entry: AdrIndexEntry): AdrIndexUpdate {
	const lines = readme.split("\n");
	const title = entry.title.trim().replaceAll("|", "/");
	const row = `| [${entry.adrId}](${entry.adrFile}) | accepted | ${title} |`;
	const range = indexSectionRange(lines);
	if (range === null) {
		const base = readme.trimEnd();
		const head = base.length === 0 ? [] : [base, ""];
		const block = [...head, "## Index", "", ...ADR_INDEX_HEADER, row, ""];
		return { markdown: block.join("\n"), action: "added" };
	}
	const table = indexTableRange(lines, range);
	if (table === null) {
		return { markdown: insertIndexTable(lines, range, row), action: "added" };
	}
	for (let index = table.start + 1; index < table.end; index++) {
		const line = lines[index] ?? "";
		const cells = parseTableCells(line);
		if (cells === null || cells.length < 3 || isSeparatorCells(cells)) continue;
		if (!rowLinksAdr(line, entry.adrFile)) continue;
		cells[1] = "accepted";
		lines[index] = `| ${cells.join(" | ")} |`;
		return { markdown: lines.join("\n"), action: "updated" };
	}
	lines.splice(table.end, 0, row);
	return { markdown: lines.join("\n"), action: "added" };
}

function listAdrPaths(cwd: string, fs: DecideFs): string[] {
	const absoluteDir = join(cwd, ADR_DIR);
	if (!fs.exists(absoluteDir)) return [];
	return fs
		.list(absoluteDir)
		.map((absolute) => relative(cwd, absolute).replaceAll("\\", "/").replace(/^\.\//, ""))
		.filter((path) => ADR_FILE_RE.test(path))
		.sort();
}

function validateAdrStatus(adrPath: string, markdown: string): string {
	const info = parseFrontmatterStatus(markdown);
	const allowed = ADR_STATUSES.join(", ");
	if (!info.hasFrontmatter) {
		throw new Error(`${adrPath}: missing YAML frontmatter (status must be one of: ${allowed})`);
	}
	if (info.status === undefined) {
		throw new Error(`${adrPath}: frontmatter missing status (allowed: ${allowed})`);
	}
	if (!isAdrStatus(info.status)) {
		throw new Error(`${adrPath}: invalid status "${info.status}" (allowed: ${allowed})`);
	}
	return info.status;
}

function requireFile(cwd: string, path: string, fs: DecideFs, hint: string): string {
	const absolute = join(cwd, path);
	if (!fs.exists(absolute)) throw new Error(`${path} is missing — ${hint}`);
	return fs.read(absolute);
}

export interface DecideResult {
	topic: DesignTopic;
	previousStatus: TopicStatus;
	adrId: string;
	adrPath: string;
	alreadyAccepted: boolean;
	indexAction: "added" | "updated";
	reverseIndexAction: "added" | "updated";
	linkAdded: boolean;
}

/**
 * Record human acceptance of an ADR for a ledger topic. Validates and computes
 * every file change before writing any of them.
 */
export function decideTopic(
	cwd: string,
	rawTopicId: string,
	adrRef: string,
	fs: DecideFs = realFs,
): DecideResult {
	const topics = readTopics(cwd, fs);
	const topic = findTopic(topics, rawTopicId);
	if (topic === undefined) {
		throw new Error(`unknown topic "${rawTopicId}" — add it with /forge design new <title>`);
	}
	const adrPaths = listAdrPaths(cwd, fs);
	const adrPath = resolveAdrRef(adrRef, adrPaths);
	const adrAbsolute = join(cwd, adrPath);
	const adrMarkdown = requireFile(cwd, adrPath, fs, "restore the ADR file first");
	const status = validateAdrStatus(adrPath, adrMarkdown);
	const alreadyAccepted = status === "accepted";
	const updatedAdr = alreadyAccepted ? adrMarkdown : replaceFrontmatterStatus(adrMarkdown, "accepted");
	if (updatedAdr === null) {
		throw new Error(`${adrPath}: frontmatter missing status (allowed: ${ADR_STATUSES.join(", ")})`);
	}
	const number = ADR_FILE_RE.exec(adrPath)?.[1] ?? "";
	const adrId = adrIdFor(number);
	const adrFile = posix.basename(adrPath);
	const title = extractAdrTitle(adrMarkdown, adrPath);
	const readme = requireFile(
		cwd,
		ADR_INDEX_PATH,
		fs,
		"create the ADR index (or run /forge setup) first",
	);
	const indexUpdate = upsertAdrIndex(readme, { adrId, adrFile, title });
	const agents = requireFile(
		cwd,
		AGENTS_PATH,
		fs,
		"restore the docs rules (or run /forge setup) first",
	);
	const reverseUpdate = upsertReverseRow(agents, { id: adrId, kind: "ADR", definition: adrPath });
	const links = topic.links.includes(adrPath) ? topic.links : [...topic.links, adrPath];
	const statusAfter: TopicStatus = topic.status === "needs-decision" ? "refining" : topic.status;

	if (!alreadyAccepted) fs.write(adrAbsolute, updatedAdr);
	if (indexUpdate.markdown !== readme) fs.write(join(cwd, ADR_INDEX_PATH), indexUpdate.markdown);
	if (reverseUpdate.markdown !== agents) fs.write(join(cwd, AGENTS_PATH), reverseUpdate.markdown);
	const updatedTopic = updateTopic(cwd, topic.id, { status: statusAfter, links }, fs);
	if (updatedTopic === null) throw new Error(`failed to update ledger row ${topic.id}`);
	return {
		topic: updatedTopic,
		previousStatus: topic.status,
		adrId,
		adrPath,
		alreadyAccepted,
		indexAction: indexUpdate.action,
		reverseIndexAction: reverseUpdate.action,
		linkAdded: links.length > topic.links.length,
	};
}

/** Human-readable summary of a `decide` run. */
export function formatDecideSummary(result: DecideResult): string {
	const head = result.alreadyAccepted
		? `forge design: ${result.adrId} was already accepted.`
		: `forge design: ${result.adrId} accepted.`;
	const ledgerStatus =
		result.previousStatus === result.topic.status
			? `${result.topic.id} status: ${result.topic.status}`
			: `${result.topic.id}: ${result.previousStatus} → ${result.topic.status}`;
	const linked = result.linkAdded ? " (ADR linked)" : "";
	return [
		head,
		`  ADR: ${result.adrPath} (status: accepted)`,
		`  ${ADR_INDEX_PATH}: index row ${result.indexAction}`,
		`  ${AGENTS_PATH}: reverse-index row ${result.reverseIndexAction}`,
		`  ledger: ${ledgerStatus}${linked}`,
	].join("\n");
}
