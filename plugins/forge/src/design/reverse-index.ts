/**
 * Reverse index helpers for `docs/AGENTS.md` (`## Reverse index` table).
 *
 * Shared by the deterministic docs check and `/forge design decide`, which
 * upserts the `ADR-NNNN` row after the human accepts an ADR.
 */

import { isSeparatorCells, parseTableCells } from "./markdown-table";

export const AGENTS_PATH = "docs/AGENTS.md";

export interface ReverseIndexRow {
	id: string;
	kind: string;
	definition: string;
	line: number;
}

export interface SectionLine {
	text: string;
	line: number;
}

export interface ReverseIndexSection {
	headingLine: number;
	lines: SectionLine[];
}

/** Locate the `## Reverse index` section; null when it is missing. */
export function reverseIndexSection(markdown: string): ReverseIndexSection | null {
	const all = markdown.split("\n");
	let headingIndex = -1;
	for (let index = 0; index < all.length; index++) {
		if (/^##\s+reverse index\s*$/i.test((all[index] ?? "").trim())) {
			headingIndex = index;
			break;
		}
	}
	if (headingIndex === -1) return null;
	const lines: SectionLine[] = [];
	for (let index = headingIndex + 1; index < all.length; index++) {
		const text = all[index] ?? "";
		if (/^#{1,6}\s+/.test(text.trim())) break;
		lines.push({ text, line: index + 1 });
	}
	return { headingLine: headingIndex + 1, lines };
}

/** Normalize a reverse-index cell (strip code ticks, spaces, leading `./`). */
export function cleanCell(value: string): string {
	return value.trim().replace(/^`+|`+$/g, "").trim().replace(/^\.\//, "");
}

/** Parse the table rows inside the reverse-index section. */
export function parseReverseRows(sectionLines: readonly SectionLine[]): ReverseIndexRow[] {
	const rows: ReverseIndexRow[] = [];
	for (const { text, line } of sectionLines) {
		const cells = parseTableCells(text);
		if (cells === null || cells.length < 3) continue;
		if (isSeparatorCells(cells)) continue;
		const id = cleanCell(cells[0] ?? "");
		if (id.toLowerCase() === "id") continue;
		rows.push({
			id,
			kind: cleanCell(cells[1] ?? ""),
			definition: cleanCell(cells[2] ?? ""),
			line,
		});
	}
	return rows;
}

export interface ReverseIndexEntry {
	id: string;
	kind: string;
	definition: string;
}

export interface ReverseIndexUpdate {
	markdown: string;
	action: "added" | "updated";
}

interface TableRange {
	headerLine: number;
	endLine: number;
}

function findReverseTable(section: ReverseIndexSection): TableRange | null {
	for (let index = 0; index < section.lines.length; index++) {
		const current = section.lines[index];
		if (current === undefined) continue;
		const cells = parseTableCells(current.text);
		if (cells === null || cells.length < 3) continue;
		if (cleanCell(cells[0] ?? "").toLowerCase() !== "id") continue;
		let endLine = current.line;
		for (let cursor = index + 1; cursor < section.lines.length; cursor++) {
			const candidate = section.lines[cursor];
			if (candidate === undefined || parseTableCells(candidate.text) === null) break;
			endLine = candidate.line;
		}
		return { headerLine: current.line, endLine };
	}
	return null;
}

/**
 * Replace the row for `entry.id` or append a new one after the last table row.
 * Throws when the reverse-index section or its table is missing.
 */
export function upsertReverseRow(
	markdown: string,
	entry: ReverseIndexEntry,
	path: string = AGENTS_PATH,
): ReverseIndexUpdate {
	const lines = markdown.split("\n");
	const section = reverseIndexSection(markdown);
	if (section === null) {
		throw new Error(
			`${path}: missing "## Reverse index" section — restore it (or run /forge setup) first`,
		);
	}
	const table = findReverseTable(section);
	if (table === null) {
		throw new Error(
			`${path}: "## Reverse index" table is missing — restore it (or run /forge setup) first`,
		);
	}
	const row = `| ${entry.id} | ${entry.kind} | ${entry.definition} |`;
	const startIndex = table.headerLine;
	const endIndex = table.endLine;
	for (let index = startIndex; index < endIndex; index++) {
		const cells = parseTableCells(lines[index] ?? "");
		if (cells === null || cells.length < 3) continue;
		if (isSeparatorCells(cells)) continue;
		if (cleanCell(cells[0] ?? "") !== entry.id) continue;
		lines[index] = row;
		return { markdown: lines.join("\n"), action: "updated" };
	}
	lines.splice(endIndex, 0, row);
	return { markdown: lines.join("\n"), action: "added" };
}
