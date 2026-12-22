/** Real-filesystem helpers shared by design modules (injectable in tests). */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Absolute paths of every file under `dir`, recursively, sorted. */
export function listFilesRecursive(dir: string): string[] {
	if (!existsSync(dir)) return [];
	const files: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const absolute = join(dir, entry.name);
		if (entry.isDirectory()) files.push(...listFilesRecursive(absolute));
		else if (entry.isFile()) files.push(absolute);
	}
	return files.sort();
}
