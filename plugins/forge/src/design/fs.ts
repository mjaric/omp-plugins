/**
 * Filesystem helpers shared by design modules (injectable in tests).
 *
 * `DesignFs` is the widest surface a design command needs: the ledger's
 * read/write/mkdirp plus recursive listing for ADR and requirement scans.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LedgerFs } from "./ledger";

/** Filesystem operations design commands need (injectable for tests). */
export interface DesignFs extends LedgerFs {
	/** Absolute paths of every file under `dir`, recursively, sorted. */
	list(dir: string): string[];
}

/** Real filesystem bound to the `DesignFs` interface. */
export const designFs: DesignFs = {
	exists: existsSync,
	read: (path) => readFileSync(path, "utf8"),
	write: (path, content) => writeFileSync(path, content),
	mkdirp: (dir) => {
		mkdirSync(dir, { recursive: true });
	},
	list: (dir) => listFilesRecursive(dir),
};

/** Read a repo-relative file, throwing with a hint when it is missing. */
export function readRequiredFile(
	cwd: string,
	path: string,
	fs: DesignFs,
	hint: string,
): string {
	const absolute = join(cwd, path);
	if (!fs.exists(absolute)) throw new Error(`${path} is missing — ${hint}`);
	return fs.read(absolute);
}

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
