/** ADR file and status constants shared by the docs check and `decide`. */

export const ADR_DIR = "docs/adr";
export const ADR_INDEX_PATH = "docs/adr/README.md";
export const ADR_FILE_RE = /^docs\/adr\/(\d{4})-[^/]+\.md$/;
export const ADR_STATUSES = ["proposed", "accepted"] as const;

export type AdrStatus = (typeof ADR_STATUSES)[number];

/** True when `value` is a valid ADR frontmatter status. */
export function isAdrStatus(value: string): value is AdrStatus {
	return (ADR_STATUSES as readonly string[]).includes(value);
}

/** Canonical reverse-index id for an ADR number (`0003` -> `ADR-0003`). */
export function adrIdFor(number: string): string {
	return `ADR-${number}`;
}

/** Next free ADR number (`max + 1`, zero-padded to four digits; `0001` when none). */
export function nextAdrNumber(adrPaths: readonly string[]): string {
	let max = 0;
	for (const path of adrPaths) {
		const match = ADR_FILE_RE.exec(path);
		if (match === null) continue;
		const number = Number.parseInt(match[1] ?? "0", 10);
		if (number > max) max = number;
	}
	return String(max + 1).padStart(4, "0");
}
