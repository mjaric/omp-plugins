/**
 * Docs scaffold installation — `/forge setup` and `/forge update`.
 *
 * Copies `templates/docs-scaffold/` into the project root, preserving each
 * file's repo-relative path: `docs/AGENTS.md` (rules + reverse index), vision,
 * glossary, ADR index, the implementation guide, and the implementation issue
 * template under `.github/ISSUE_TEMPLATE/`. Existing files are never
 * overwritten — the project owns docs from then on. The design ledger itself
 * is ensured by `/forge design` (and setup calls `ensureLedger` too).
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** Filesystem operations the installer needs (injectable for tests). */
export interface DocsScaffoldFs {
	exists(path: string): boolean;
	/** Files under `dir`, relative to it, sorted. */
	listFiles(dir: string): string[];
	mkdirp(dir: string): void;
	copy(from: string, to: string): void;
}

const realFs: DocsScaffoldFs = {
	exists: existsSync,
	listFiles: (dir) => listFiles(dir),
	mkdirp: (dir) => {
		mkdirSync(dir, { recursive: true });
	},
	copy: copyFileSync,
};

/** Recursive list of files under `dir`, as paths relative to it. */
function listFiles(dir: string, prefix = ""): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const relative = prefix.length > 0 ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			files.push(...listFiles(join(dir, entry.name), relative));
		} else if (entry.isFile()) {
			files.push(relative);
		}
	}
	return files.sort();
}

/** Which docs files were installed and which were left alone. */
export interface DocsScaffoldReport {
	installed: string[];
	skipped: string[];
}

/** Copy scaffold files into `<cwd>/<relative path>`, never overwriting existing files. */
export function installDocsScaffold(
	templatesRoot: string,
	cwd: string,
	fs: DocsScaffoldFs = realFs,
): DocsScaffoldReport {
	const source = join(templatesRoot, "docs-scaffold");
	const installed: string[] = [];
	const skipped: string[] = [];
	if (!fs.exists(source)) return { installed, skipped };

	for (const relative of fs.listFiles(source)) {
		const target = join(cwd, relative);
		if (fs.exists(target)) {
			skipped.push(relative);
			continue;
		}
		fs.mkdirp(dirname(target));
		fs.copy(join(source, relative), target);
		installed.push(relative);
	}
	return { installed, skipped };
}

/** Human-readable summary of one docs scaffold installation pass. */
export function formatDocsScaffoldReport(report: DocsScaffoldReport): string {
	const parts: string[] = [];
	if (report.installed.length > 0) {
		parts.push(`created: ${report.installed.join(", ")}`);
	}
	if (report.skipped.length > 0) {
		parts.push(`kept existing: ${report.skipped.join(", ")}`);
	}
	return `forge docs scaffold: ${parts.length > 0 ? parts.join("; ") : "no docs templates found"}.`;
}
