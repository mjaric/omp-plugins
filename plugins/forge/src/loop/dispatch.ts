/**
 * Issue dispatch — verify blockers, screen the issue, move the card, build
 * the worker prompt.
 *
 * Shared by `/forge dispatch` (slash command) and the `forge_dispatch`
 * agent tool. No LLM call: the returned prompt is handed to the main
 * agent, which spawns the worker as a subagent and only orchestrates.
 *
 * The issue body passes the content gate before anything moves: an issue
 * that fails is never delegated, and its card stays where it was.
 */

import type { SingleProjectConfig } from "../config/forge-toml";
import { moveCard } from "../github/board";
import { getBlockers, getIssueTitleAndBody } from "../github/issue";
import type { ForgeGitHubClient } from "../github/client";
import { screenContent, type Ask } from "../security/content-gate";

export type DispatchResult =
  | { ok: true; prompt: string }
  | { ok: false; error: string };


/** Slugify an issue title into a branch-suffix token. Exported for testing. */
export function slugifyTitle(title: string): string {
	const slug = title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return slug.slice(0, 40) || "task";
}

/** Branch name for a dispatched issue: `impl/<issue>-<title-slug>`. */
export function workerBranch(issueNum: number, title: string): string {
	return `impl/${issueNum}-${slugifyTitle(title)}`;
}

/** Build the worker prompt for an issue (issue body + rules + gate). */
export function buildWorkerPrompt(
	config: SingleProjectConfig,
	issueNum: number,
	title: string,
	body: string,
): string {
	const gate = config.gate.map((g) => `  ${g}`).join("\n");

	return [
		`Implement issue #${issueNum} in repo ${config.repo}.`,
		"",
		body,
		"",
		"## Rules (non-negotiable)",
		`- Work in branch \`${workerBranch(issueNum, title)}\`; never touch main.`,
		"- TDD: write failing tests for each acceptance criterion first.",
		"- Gate before yielding (ALL must pass, zero warnings):",
		gate,
		`- Open a draft PR with "Fixes #${issueNum}". Report PR URL + test names.`,
		"- Docs stay in sync: update every doc the change makes stale (README, AGENTS.md,",
		"  docs/, changelog) in the same PR; report which docs changed, or that none were affected.",
	].join("\n");
}

/**
 * Wrap a worker prompt into an orchestrator instruction: the main agent
 * spawns the worker as a subagent and never implements in-session.
 */
export function orchestratorDispatchPrompt(workerPrompt: string, agent = "task"): string {
	return [
		"You are the orchestrator for this dispatch — do NOT implement it yourself.",
		`Spawn ONE implementer subagent via \`task\`: \`agent: "${agent}"\`, \`isolated: true\`,`,
		"`task` = the worker prompt below verbatim.",
		"",
		"While it runs: supervise via the Agent Hub; on errors steer the worker",
		"(`write agent://<id>`); record durable insights with `retain`/`learn` so later",
		"sessions benefit. Keep the user informed — progress, findings, and blockers.",
		"When it settles, report the draft PR + gate result. Review is a separate",
		"subagent (`forge_review`); merge stays with the human.",
		"",
		"--- Worker prompt ---",
		workerPrompt,
	].join("\n");
}

/**
 * Verify an issue is unblocked, move it to In progress, and return the
 * worker prompt. Refuses (without touching the board) when blockers
 * are open.
 */
export async function dispatchIssue(
  client: ForgeGitHubClient,
  config: SingleProjectConfig,
  issueNum: number,
  ask: Ask | null = null,
): Promise<DispatchResult> {
  const blockers = await getBlockers(client, config.repo, issueNum);
  if (blockers.openBlockers.length > 0) {
    const list = blockers.openBlockers.map((n) => `#${n}`).join(", ");
    return { ok: false, error: `#${issueNum} blocked by open issues: ${list}.` };
  }

  const issue = await getIssueTitleAndBody(client, config.repo, issueNum);
  const screening = await screenContent(issue.body, ask);
  if (!screening.ok) {
    return {
      ok: false,
      error: `#${issueNum} was not delegated: ${screening.reason}. Read it on GitHub before dispatching it.`,
    };
  }

  await moveCard(client, config, issueNum, "in_progress");
  return { ok: true, prompt: buildWorkerPrompt(config, issueNum, issue.title, issue.body) };
}
