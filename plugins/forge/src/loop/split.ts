/**
 * Split contract — turn one oversized issue into independently reviewable ones.
 *
 * The rule that matters: a child must be implementable without reading the
 * whole slice. One service, one requirement group, one review. Pure so the
 * wording is testable.
 */

import type { SingleProjectConfig } from "../config/forge-toml";

/** The parent issue as read from GitHub. */
export interface SplitSource {
  number: number;
  title: string;
  body: string;
  labels: string[];
  milestone: string | null;
}

/** Requirement ids (`REQ-*`) named in the parent's acceptance section. */
export function requirementIds(body: string, prefix: string): string[] {
  const found = new Set<string>();
  const pattern = new RegExp(`\\b${prefix}-[A-Z0-9]+-\\d+\\b`, "g");
  for (const match of body.matchAll(pattern)) found.add(match[0]);
  return [...found];
}

/**
 * Instruction for the orchestrator: create the children, rewire dependencies,
 * retire the parent. The agent does the GitHub work; forge only sets the rules.
 */
export function buildSplitContract(
  source: SplitSource,
  config: SingleProjectConfig,
  hint?: string,
): string {
  const ids = requirementIds(source.body, config.specIdPrefix ?? "REQ");
  const sliceLabels = source.labels.filter((label) => label.startsWith("slice-"));
  const lines = [
    `Split issue #${source.number} (${source.title}) in ${config.repo} into smaller issues.`,
    "",
    "You are the orchestrator: read the parent, plan the split, then create the issues with `gh`.",
    "Do NOT implement anything.",
    "",
    "SPLIT RULE",
    "- One child per independently reviewable unit: one service, one workflow, or one requirement group.",
    "- A child must be implementable without reading the whole slice. If it still needs 3+ projects",
    "  of context, split it again.",
    "- Every child keeps the parent's milestone and slice labels, plus `impl`.",
    "- Each child gets its own acceptance: the named tests for the requirements it owns, plus the gate.",
    `- Requirements to distribute: ${ids.length > 0 ? ids.join(", ") : "(none found — derive them from the scope)"}`,
    `- Gate every child must pass: ${config.gate.join(", ")}`,
    "",
    "DEPENDENCIES",
    "- Wire `--blocked-by` between children where one needs another's output.",
    "- Issues that were blocked by the parent must be re-pointed at the specific child they need.",
    "",
    "PARENT",
    "- After the children exist, comment on the parent listing them, then close it.",
    "- Never leave the parent dispatchable: it is a tracker, not work.",
  ];
  if (sliceLabels.length > 0) lines.push(`- Slice labels to reuse: ${sliceLabels.join(", ")}`);
  if (source.milestone !== null) lines.push(`- Milestone to reuse: ${source.milestone}`);
  if (hint !== undefined && hint.trim().length > 0) lines.push("", `USER HINT: ${hint.trim()}`);
  lines.push(
    "",
    "Report: child numbers with their requirement ids, the dependency graph, and what you closed.",
    "",
    "--- Parent issue body ---",
    source.body,
  );
  return lines.join("\n");
}
