/**
 * Agent template installation — `/forge setup` and `/forge update`.
 *
 * Copies the bundled agent templates into the project's `.omp/agents/` so the
 * project owns them from then on (language, layer, framework and ADR rules are
 * edited there). Existing agent files are never overwritten.
 *
 * Filesystem work goes through the injected `Fs` so the module stays testable
 * even where `node:fs` is stubbed process-wide.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** The filesystem operations this module needs. */
export interface AgentFs {
  exists(path: string): boolean;
  listMd(dir: string): string[];
  mkdirp(dir: string): void;
  copy(from: string, to: string): void;
}

const realFs: AgentFs = {
  exists: existsSync,
  listMd: (dir) => readdirSync(dir).filter((f) => f.endsWith(".md")),
  mkdirp: (dir) => {
    mkdirSync(dir, { recursive: true });
  },
  copy: copyFileSync,
};

/** Which agents were installed and which were left alone. */
export interface AgentInstallReport {
  installed: string[];
  skipped: string[];
}

/**
 * Copy `templatesRoot/agents/*.md` into `<cwd>/.omp/agents/`.
 *
 * A file is skipped when the target exists (never overwrite user edits) or the
 * source directory is missing (a packaging gap must not break setup).
 */
export function installAgentTemplates(
  templatesRoot: string,
  cwd: string,
  fs: AgentFs = realFs,
): AgentInstallReport {
  const source = join(templatesRoot, "agents");
  const installed: string[] = [];
  const skipped: string[] = [];
  if (!fs.exists(source)) return { installed, skipped };

  const target = join(cwd, ".omp", "agents");
  for (const file of fs.listMd(source)) {
    const name = file.slice(0, -3);
    const destination = join(target, file);
    if (fs.exists(destination)) {
      skipped.push(name);
      continue;
    }
    fs.mkdirp(target);
    fs.copy(join(source, file), destination);
    installed.push(name);
  }
  return { installed, skipped };
}

/** Human-readable summary of one installation pass. */
export function formatAgentInstallReport(report: AgentInstallReport): string {
  const lines: string[] = [];
  if (report.installed.length > 0) {
    lines.push(`agents installed: ${report.installed.join(", ")}`);
  }
  if (report.skipped.length > 0) {
    lines.push(`agents kept as-is (already in .omp/agents): ${report.skipped.join(", ")}`);
  }
  return lines.length === 0 ? "no agent templates found" : lines.join("\n");
}

/** Labels that route a ticket to the frontend implementer. */
const FRONTEND_LABELS = new Set(["frontend", "react", "ui"]);

/** Labels that signal an architectural consult (`arch`) before implementation. */
export const ARCH_CONSULT_LABELS = new Set(["complex", "migration", "security"]);

/**
 * Which implementer agent to name in an orchestrator contract.
 *
 * Labels route frontend work to `dev-react`; otherwise the repo's manifests
 * pick the stack: `Cargo.toml` → `dev-rs`, Bun/Node → `dev-ts`. Only agents
 * actually installed in `.omp/agents/` are named; without them, `task` keeps
 * working unchanged.
 */
export function implementerAgent(
  cwd: string,
  labels: readonly string[],
  fs: Pick<AgentFs, "exists"> = realFs,
): string {
  const agentsDir = join(cwd, ".omp", "agents");
  const installed = (name: string) => fs.exists(join(agentsDir, `${name}.md`));
  const lowered = labels.map((label) => label.toLowerCase());
  if (lowered.some((label) => FRONTEND_LABELS.has(label)) && installed("dev-react")) {
    return "dev-react";
  }
  if (fs.exists(join(cwd, "Cargo.toml")) && installed("dev-rs")) return "dev-rs";
  const jsStack = ["bun.lock", "bunfig.toml", "package.json"].some((f) => fs.exists(join(cwd, f)));
  if (jsStack && installed("dev-ts")) return "dev-ts";
  return "task";
}

/** Whether an issue's labels ask for an `arch` consult before dispatch. */
export function needsArchConsult(labels: readonly string[]): boolean {
  return labels.some((label) => ARCH_CONSULT_LABELS.has(label.toLowerCase()));
}
