/**
 * Docs-only path gate for design sessions.
 *
 * A design session never changes code or manifests — every write stays under
 * `docs/`. `changedPaths` reads `git status --porcelain`;
 * `outOfScopeDesignChanges` returns any path outside `docs/`.
 * `outOfScopeSinceBaseline` ignores paths that were already dirty when the
 * session started (a path-level baseline: a file dirty at start and edited
 * further is not detected). `/forge design done`, `handoff`, and `park`
 * refuse while an out-of-scope path is new since the session baseline (or
 * anywhere in the working tree when no baseline was recorded).
 */

/** Prefix every design-session write must stay under. */
export const ALLOWED_DESIGN_PREFIX = "docs/";

/** True when a repo-relative path belongs to the design docs. */
export function isAllowedDesignPath(path: string): boolean {
	const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
	return normalized.startsWith(ALLOWED_DESIGN_PREFIX);
}

/** Paths in the working tree that a design session must not touch. */
export function outOfScopeDesignChanges(paths: readonly string[]): string[] {
	return paths.filter((path) => !isAllowedDesignPath(path));
}

/**
 * Out-of-scope paths that appeared since the session baseline. Paths already
 * dirty at `start`/`resume` are ignored; docs changes are always allowed.
 */
export function outOfScopeSinceBaseline(
	baselinePaths: readonly string[],
	currentPaths: readonly string[],
): string[] {
	const baseline = new Set(baselinePaths);
	return outOfScopeDesignChanges(currentPaths.filter((path) => !baseline.has(path)));
}

/** Parse `git status --porcelain` output into repo-relative paths. */
export function parsePorcelain(output: string): string[] {
	const paths: string[] = [];
	for (const line of output.split("\n")) {
		if (line.length < 4) continue;
		let path = line.slice(3).trim();
		const arrow = path.indexOf(" -> ");
		if (arrow !== -1) path = path.slice(arrow + 4);
		path = path.replace(/^"|"$/g, "");
		if (path.length > 0 && !paths.includes(path)) paths.push(path);
	}
	return paths;
}

/** Changed paths in the repo at `cwd`; [] outside a git repo. */
export async function changedPaths(cwd: string): Promise<string[]> {
	const proc = Bun.spawn(["git", "status", "--porcelain"], {
		cwd,
		stdout: "pipe",
		stderr: "ignore",
	});
	const output = await new Response(proc.stdout).text();
	const exitCode = await proc.exited;
	if (exitCode !== 0) return [];
	return parsePorcelain(output);
}
