/** Minimal Markdown pipe-table cell parsing shared by design doc helpers. */

/** Cells of a pipe-table row, or null when the line is not a table row. */
export function parseTableCells(line: string): string[] | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("|")) return null;
	const inner = trimmed.endsWith("|") ? trimmed.slice(1, -1) : trimmed.slice(1);
	return inner.split("|").map((cell) => cell.trim());
}

/** True when cells form a `| --- | --- |` separator row. */
export function isSeparatorCells(cells: readonly string[]): boolean {
	return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell));
}
