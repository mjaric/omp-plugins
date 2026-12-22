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
