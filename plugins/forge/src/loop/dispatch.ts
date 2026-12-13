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
		"  docs/, changelog) in the same PR; report which docs changed, or none were affected.",
		"- NEVER assume and NEVER make an architectural decision. On ambiguity return",
		"  `NEEDS-CLARIFICATION: <question> | checked: <sources>`; on an architectural",
		"  decision `NEEDS-DECISION: <decision> | why | options`; on a non-atomic ticket",
		"  `NEEDS-SPLIT: <proposed children>`. Then STOP — do no further work on the issue.",
		"- Requirements come from the ticket's acceptance section and the spec only.",
		"  Do not invent requirements.",
	].join("\n");
}

/**
 * Wrap a worker prompt into an orchestrator instruction: the main agent
 * spawns the worker as a subagent and never implements in-session.
 * `arch` routes the ticket through the architect first.
 */
export function orchestratorDispatchPrompt(
	workerPrompt: string,
	agent = "task",
	arch = false,
): string {
	const head = arch
		? [
			"You are the orchestrator for this dispatch — do NOT implement it yourself.",
			"The labels ask for an architectural consult: spawn ONE `arch` subagent (slow role)",
			"with the worker prompt below. It assesses options and drafts the decision record;",
			"present its assessment to the user — the USER decides. Only after the decision is",
			"recorded (issue comment, ADR if architectural) spawn the implementer.",
			"",
		]
		: [
			"You are the orchestrator for this dispatch — do NOT implement it yourself.",
			`Spawn ONE implementer subagent via \`task\`: \`agent: "${agent}"\`, \`isolated: true\`,`,
			"`task` = the worker prompt below verbatim.",
			"",
		];
	return [
		...head,
		"While it runs: supervise via the Agent Hub; on errors steer the worker",
		"(`write agent://<id>`); record durable insights with `retain`/`learn` so later",
		"sessions benefit. Keep the user informed — progress, findings, and blockers.",
		"When it settles, report the draft PR + gate result. Review is a separate",
		"subagent (`forge_review`); merge stays with the human.",
		"",
		"ESCALATION PROTOCOL — the worker stops with one of these:",
		"- NEEDS-CLARIFICATION: answer from the spec/ADRs and cite the source (`write agent://<id>`",
		"  to resume the parked worker); only escalate to the user when the sources do not answer.",
		"- NEEDS-DECISION: do NOT decide yourself. Spawn ONE `arch` subagent (slow role) for an",
		"  assessment with options and tradeoffs, present it to the user — the user decides and",
		"  may propose their own solution. Record the decision (issue comment; ADR via the",
		"  architect's draft when architectural), then resume or re-dispatch under it.",
		"- NEEDS-SPLIT: the ticket is not atomic — run `/forge split <issue>` instead of forcing it.",
		"- A spec gap the decision exposes feeds back to refinement: update the spec/model and",
		"  the tickets before continuing. Never let an escalation die silently.",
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
