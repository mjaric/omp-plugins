/**
 * Session-scoped baseline for the design docs-only gate.
 *
 * `/forge design start` and `resume` record the paths that were already dirty
 * in the working tree (`git status --porcelain`) right before the session
 * starts, as a custom session entry. The gate then refuses only paths that
 * are NEW since that baseline, so unrelated code work in progress does not
 * block a design session.
 *
 * Persistence mirrors the kanban snapshot cache: `pi.appendEntry` writes a
 * custom entry into the session branch and `readBaseline` replays the newest
 * valid one. The baseline is path-level: a file already dirty at start and
 * edited further during the session is not detected.
 */

export const DESIGN_BASELINE_TYPE = "com.mjaric.forge.design-baseline";

/** Dirty paths recorded when a design topic starts. */
export interface DesignBaseline {
	topicId: string;
	paths: string[];
}

function baselineOf(entry: unknown): DesignBaseline | null {
	if (typeof entry !== "object" || entry === null || !("type" in entry)) return null;
	if (entry.type !== "custom" || !("customType" in entry)) return null;
	if (entry.customType !== DESIGN_BASELINE_TYPE || !("data" in entry)) return null;
	const data = entry.data;
	if (typeof data !== "object" || data === null) return null;
	if (!("topicId" in data) || !("paths" in data)) return null;
	if (typeof data.topicId !== "string" || !Array.isArray(data.paths)) return null;
	if (!data.paths.every((path) => typeof path === "string")) return null;
	return { topicId: data.topicId, paths: [...data.paths] };
}

/** Newest valid baseline in a session branch; malformed entries are skipped. */
export function readBaseline(entries: readonly unknown[]): DesignBaseline | null {
	let found: DesignBaseline | null = null;
	for (const entry of entries) {
		const candidate = baselineOf(entry);
		if (candidate !== null) found = candidate;
	}
	return found;
}
