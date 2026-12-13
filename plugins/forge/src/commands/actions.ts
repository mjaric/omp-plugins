/**
 * Shared action bodies for `/forge dispatch|review|decide` and the kanban
 * board. Every caller emits the same contract and reports the same message.
 *
 * Each action takes the command context so GitHub-authored text can be
 * screened by the session model before it reaches an agent.
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import type { SingleProjectConfig } from "../config/forge-toml";
import { getBoardState } from "../github/board";
import type { ForgeGitHubClient } from "../github/client";
import { closeIssueWithComment, getBlockers, getIssueDetail } from "../github/issue";
import {
  assembleReviewContract,
  buildReviewerPrompt,
  formatReviewContract,
  UnsafeReviewContentError,
} from "../github/pr";
import { dispatchIssue, orchestratorDispatchPrompt } from "../loop/dispatch";
import { askFromContext } from "../security/ask";
import { implementerAgent, needsArchConsult } from "../loop/install-agents";

export interface ForgeActionResult {
  ok: boolean;
  /** Ready to show through `ctx.ui.notify`. */
  message: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Dispatch an issue and emit the orchestrator worker contract. */
export async function dispatchAndEmit(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  client: ForgeGitHubClient,
  config: SingleProjectConfig,
  issueNumber: number,
): Promise<ForgeActionResult> {
  const result = await dispatchIssue(client, config, issueNumber, askFromContext(ctx, (m) => pi.logger.warn(`[forge] ${m}`)));
  if (result.ok === false) {
    return { ok: false, message: `forge dispatch: ${result.error}` };
  }

  const detail = await getIssueDetail(client, config.repo, issueNumber);
  const agent = implementerAgent(ctx.cwd, detail.labels);
  const text = orchestratorDispatchPrompt(result.prompt, agent, needsArchConsult(detail.labels));
  pi.sendMessage(
    { content: [{ type: "text", text }] },
    { triggerTurn: true, deliverAs: "nextTurn" },
  );
  return {
    ok: true,
    message: `forge dispatch: #${issueNumber} moved to In progress, worker contract emitted — main agent orchestrates.`,
  };
}

/** Assemble the reviewer contract and emit the orchestrator prompt. */
export async function reviewAndEmit(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  client: ForgeGitHubClient,
  config: SingleProjectConfig,
  number: number,
): Promise<ForgeActionResult> {
  let full;
  try {
    full = await assembleReviewContract(client, config.repo, number, askFromContext(ctx, (m) => pi.logger.warn(`[forge] ${m}`)));
  } catch (error) {
    if (error instanceof UnsafeReviewContentError) return { ok: false, message: `forge review: ${error.message}` };
    throw error;
  }
  const contract = formatReviewContract(full, full.feedback);
  const prompt = buildReviewerPrompt(contract, full.pr ?? number);

  pi.sendMessage(
    { content: [{ type: "text", text: prompt }] },
    { triggerTurn: true, deliverAs: "nextTurn" },
  );
  return {
    ok: true,
    message: `forge review: reviewer contract for #${number} emitted — main agent orchestrates.`,
  };
}

/** Find backlog issues that lost their last open blocker when `issueNumber` closed. */
async function findNewlyUnblocked(
  client: ForgeGitHubClient,
  config: SingleProjectConfig,
  issueNumber: number,
): Promise<number[]> {
  const state = await getBoardState(client, config);
  const unblocked: number[] = [];
  for (const item of state.items) {
    if (item.role !== "backlog" || item.state !== "OPEN") continue;
    const blockers = await getBlockers(client, config.repo, item.issueNumber);
    if (!blockers.allBlockers.includes(issueNumber)) continue;
    if (blockers.openBlockers.length === 0) unblocked.push(item.issueNumber);
  }
  return unblocked;
}

/** Close an issue with a decision comment and report what it unblocked. */
export async function decideIssue(
  client: ForgeGitHubClient,
  config: SingleProjectConfig,
  issueNumber: number,
  decisionText: string,
): Promise<ForgeActionResult> {
  await closeIssueWithComment(client, config.repo, issueNumber, `## Decision\n\n${decisionText}`);

  const unblocked = await findNewlyUnblocked(client, config, issueNumber);
  const suffix =
    unblocked.length > 0 ? ` Newly unblocked: ${unblocked.map((n) => `#${n}`).join(", ")}.` : "";
  return {
    ok: true,
    message: `forge decide: closed #${issueNumber} with decision.${suffix} Run \`/forge sync\` to move them to Ready.`,
  };
}

export { errorMessage };
