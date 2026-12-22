/**
 * Template refresh — the drift check behind `/forge setup` and `/forge update`.
 *
 * Installed skills and agents belong to the project; the bundled templates
 * evolve. This module compares the two so the command can offer, per file,
 * to take the new template. Project-owned helper content (`rules/`,
 * `references/`) is never compared and never touched.
 */

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** File operations the refresh needs (injectable for tests). */
export interface RefreshFs {
  exists(path: string): boolean;
  listMd(dir: string): string[];
  read(path: string): string;
  write(path: string, content: string): void;
}

const realFs: RefreshFs = {
  exists: existsSync,
  listMd: (dir) =>
    readdirSync(dir)
      .filter((name) => name.endsWith(".md"))
      .sort(),
  read: (path) => readFileSync(path, "utf8"),
  write: (path, content) => writeFileSync(path, content),
};

/** An installed file whose content differs from its bundled template. */
export interface DriftFile {
  /** Human label, project-relative: "skills/sdlc/SKILL.md", "agents/dev-rs.md". */
  asset: string;
  templatePath: string;
  targetPath: string;
}

/** Bundled template dir → project skill dir name (mirrors install-skills). */
const SKILL_TARGETS: Record<string, string> = {
  "sdlc-skill": "sdlc",
  "design-skill": "design",
  "retrospect-skill": "forge-retrospect",
};

/**
 * List installed files that differ from the bundled templates.
 *
 * Only files existing on BOTH sides are compared — a missing file is the
 * installer's job (`installed`, never drift). Byte-exact comparison: any
 * project edit, even front matter, shows up as drift and stays unless the
 * user accepts the template.
 */
export function findDrift(templatesRoot: string, cwd: string, fs: RefreshFs = realFs): DriftFile[] {
  const drifted: DriftFile[] = [];

  for (const [templateDir, skillName] of Object.entries(SKILL_TARGETS)) {
    const pair = driftedPair(
      join(templatesRoot, templateDir, "SKILL.md"),
      join(cwd, ".omp", "skills", skillName, "SKILL.md"),
      `skills/${skillName}/SKILL.md`,
      fs,
    );
    if (pair !== null) drifted.push(pair);
  }

  const agentsSource = join(templatesRoot, "agents");
  if (!fs.exists(agentsSource)) return drifted;
  for (const file of fs.listMd(agentsSource)) {
    const pair = driftedPair(
      join(agentsSource, file),
      join(cwd, ".omp", "agents", file),
      `agents/${file}`,
      fs,
    );
    if (pair !== null) drifted.push(pair);
  }
  return drifted;
}

/** The drift entry for one template/target pair, null when absent or equal. */
function driftedPair(
  templatePath: string,
  targetPath: string,
  asset: string,
  fs: RefreshFs,
): DriftFile | null {
  if (!fs.exists(templatePath) || !fs.exists(targetPath)) return null;
  if (fs.read(templatePath) === fs.read(targetPath)) return null;
  return { asset, templatePath, targetPath };
}

/** Copy one drifted template over its installed file. */
export function applyDrift(file: DriftFile, fs: RefreshFs = realFs): void {
  fs.write(file.targetPath, fs.read(file.templatePath));
}

/** One-line summary shown before asking. */
export function formatDriftList(drift: readonly DriftFile[]): string {
  if (drift.length === 0) return "forge update: installed files match the templates.";
  const names = drift.map((file) => file.asset).join(", ");
  return `forge update: ${String(drift.length)} installed file(s) differ from the plugin templates: ${names}`;
}
