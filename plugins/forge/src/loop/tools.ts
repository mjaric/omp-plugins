/**
 * Agent-callable forge tools — the seam the `sdlc` skill drives mid-turn.
 *
 * Slash commands are user-invoked; the loop skill needs the same
 * operations reachable from inside a turn, so each is registered as a
 * tool over the shared loop modules:
 *
 *   forge_plan           — query-only round plan (read)
 *   forge_sync           — promote unblocked backlog + mark merged done (write)
 *   forge_dispatch       — verify + move card, return the worker prompt (write)
 *   forge_review         — return the reviewer assignment for a PR/issue (read)
 *   forge_create_issues  — validate + create a decompose plan (write)
 *
 * All GitHub access stays in `src/github` + `src/loop`; tools never
 * fetch directly. Errors return `isError: true` with an actionable
 * message instead of throwing.
 *
 * Note: `registerTool` is called with an explicit schema generic —
 * inference through the `TSchema` union widens params to `unknown`.
 */

import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildForgePlan, capDispatchable, formatForgePlan } from "./plan";
import { dispatchIssue } from "./dispatch";
import { syncBoard, formatSyncReport } from "./round";
import { resolveForge } from "./resolve";
import { collectDefinedRequirements } from "./trace";
import {
	createIssuesFromPlan,
	formatIssueCreationReport,
	type IssueCreationPlan,
	type PlannedIssue,
} from "./create-issues";
import {
	assembleReviewContract,
	buildReviewerPrompt,
	formatReviewContract,
	UnsafeReviewContentError,
} from "../github/pr";
import { askFromContext } from "../security/ask";

/** Max concurrent workers the loop may dispatch (see AGENTS.md / skill). */
const MAX_WORKERS = 4;

/** Tool error result shaped for the model. */
function errorResult(message: string): { content: Array<{ type: "text"; text: string }>; isError: true } {
	return { content: [{ type: "text", text: message }], isError: true };
}

/** Register the forge_* tools used by the sdlc skill. */
export function registerForgeTools(pi: ExtensionAPI): void {
	const { z } = pi.zod;

	const emptyParams = z.object({});
	pi.registerTool<typeof emptyParams>({
		name: "forge_plan",
		label: "Forge Plan",
		description:
			"Query-only SDLC round plan: which issues are dispatchable (Ready, unblocked), " +
			"reviewable (In review with a linked PR), promotable (Backlog, ready for Ready), " +
			"blocked, and milestone completion. Mutates nothing. Call this to decide what to " +
			"dispatch in a loop round.",
		approval: "read",
		parameters: emptyParams,
		async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
			const resolved = resolveForge(ctx.cwd);
			if (resolved.ok === false) {
				return errorResult(`forge plan: ${resolved.error}`);
			}
			const plan = await buildForgePlan(resolved.client, resolved.config);
			const capped = capDispatchable(plan.dispatchable, MAX_WORKERS);
			return {
				content: [{ type: "text", text: formatForgePlan(plan) }],
				details: { plan, maxWorkers: MAX_WORKERS, dispatchNow: capped.map((d) => d.issue) },
			};
		},
	});

	pi.registerTool<typeof emptyParams>({
		name: "forge_sync",
		label: "Forge Sync",
		description:
			"Sync the board: promote unblocked + acceptance-complete Backlog issues to Ready, move " +
			"In progress issues with a linked green-CI PR to In review (undrafting the PR), bounce " +
			"In review issues back to In progress when a reviewer requested changes, move merged " +
			"In review issues to Done, and clean up merged-PR worktrees/branches locally. This is " +
			"the board-sync half of a round; it does not dispatch workers. Run after dispatch/review " +
			"work settles.",
		approval: "write",
		parameters: emptyParams,
		async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
			const resolved = resolveForge(ctx.cwd);
			if (resolved.ok === false) {
				return errorResult(`forge sync: ${resolved.error}`);
			}
			const report = await syncBoard(resolved.client, resolved.config, ctx.cwd);
			return {
				content: [{ type: "text", text: formatSyncReport(report) }],
				details: report,
			};
		},
	});

	const dispatchParams = z.object({
		issue: z.number().describe("Issue number to dispatch"),
	});
	pi.registerTool<typeof dispatchParams>({
		name: "forge_dispatch",
		label: "Forge Dispatch",
		description:
			"Dispatch one issue for implementation: verify it is unblocked, move its card to " +
			"In progress, and return the worker prompt. You orchestrate: pass the returned prompt " +
			"verbatim to ONE `task` spawn (`agent: \"task\"`, `isolated: true`) — never implement " +
			"in-session. Refuses if blockers are open.",
		approval: "write",
		parameters: dispatchParams,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const resolved = resolveForge(ctx.cwd);
			if (resolved.ok === false) {
				return errorResult(`forge dispatch: ${resolved.error}`);
			}
			const result = await dispatchIssue(resolved.client, resolved.config, params.issue, askFromContext(ctx, (m) => pi.logger.warn(`[forge] ${m}`)));
			if (result.ok === false) {
				return errorResult(`forge dispatch: ${result.error}`);
			}
			return {
				content: [{ type: "text", text: result.prompt }],
				details: { issue: params.issue, workerPrompt: result.prompt },
			};
		},
	});

	const reviewParams = z.object({
		number: z.number().describe("Issue or PR number"),
	});
	pi.registerTool<typeof reviewParams>({
		name: "forge_review",
		label: "Forge Review",
		description:
			"Assemble the reviewer assignment for an issue/PR from its acceptance criteria AND " +
			"human review feedback (latest verdicts + comments). Pass it verbatim to ONE `task` " +
			"spawn (`agent: \"reviewer\"`, slow-role routed) — never review in-session. The " +
			"reviewer runs tests and attacks acceptance coverage and doc drift; you route findings.",
		approval: "read",
		parameters: reviewParams,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const resolved = resolveForge(ctx.cwd);
			if (resolved.ok === false) {
				return errorResult(`forge review: ${resolved.error}`);
			}
			let full;
			try {
				full = await assembleReviewContract(
					resolved.client,
					resolved.config.repo,
					params.number,
					askFromContext(ctx, (m) => pi.logger.warn(`[forge] ${m}`)),
				);
			} catch (error) {
				if (error instanceof UnsafeReviewContentError) {
					return errorResult(`forge review: ${error.message}`);
				}
				throw error;
			}
			const contractStr = formatReviewContract(full, full.feedback);
			const prompt = buildReviewerPrompt(contractStr, full.pr ?? params.number);
			return {
				content: [{ type: "text", text: prompt }],
				details: {
					number: params.number, pr: full.pr,
					requestedChanges: full.feedback.requestedChanges,
					contract: contractStr, reviewerPrompt: prompt,
				},
			};
		},
	});

	const createIssuesParams = z.object({
		slice: z.string().describe("Implementation guide slice name (from the Slices table)"),
		milestone: z
			.string()
			.optional()
			.describe("Milestone title (`Slice N — <title>`) to attach to every issue"),
		issues: z.array(
			z.object({
				title: z.string().describe("Unique issue title"),
				scope: z.string().describe("Exact scope and non-goals for this issue"),
				specReferences: z
					.array(z.string())
					.describe("REQ ids and/or repo-relative docs/adr/*.md paths"),
				acceptance: z
					.array(z.object({ reqId: z.string(), test: z.string() }))
					.describe("One entry per REQ id with the named test that verifies it"),
				dependsOn: z
					.array(z.number())
					.optional()
					.describe("Earlier issue indexes (0-based) this issue is blocked by"),
				notes: z.string().optional(),
				estimate: z
					.string()
					.optional()
					.describe("Optional plan-level estimate (e.g. `2h`, `3 points`)"),
			}),
		),
	});
	pi.registerTool<typeof createIssuesParams>({
		name: "forge_create_issues",
		label: "Forge Create Issues",
		description:
			"Create GitHub issues from a structured decompose plan deterministically: validates " +
			"REQ/ADR references and acceptance tests, ensures the `impl` and `slice-<slice>` " +
			"labels exist, resolves the `Slice N — <title>` milestone, renders the " +
			"implementation-task body with `Blocked by #N` from dependsOn indexes, and creates " +
			"issues sequentially. Use this instead of ad-hoc `gh issue create` calls.",
		approval: "write",
		parameters: createIssuesParams,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const resolved = resolveForge(ctx.cwd);
			if (resolved.ok === false) {
				return errorResult(`forge create issues: ${resolved.error}`);
			}
			const issues: PlannedIssue[] = params.issues.map((raw) => {
				const issue: PlannedIssue = {
					title: raw.title,
					scope: raw.scope,
					specReferences: raw.specReferences,
					acceptance: raw.acceptance.map((entry) => ({
						reqId: entry.reqId,
						test: entry.test,
					})),
				};
				if (raw.dependsOn !== undefined) issue.dependsOn = raw.dependsOn;
				if (raw.notes !== undefined) issue.notes = raw.notes;
				if (raw.estimate !== undefined) issue.estimate = raw.estimate;
				return issue;
			});
			const slice = params.slice.trim();
			const plan: IssueCreationPlan = { slice, issues };
			if (params.milestone !== undefined) plan.milestone = params.milestone;
			try {
				const report = await createIssuesFromPlan(
					resolved.client,
					resolved.config,
					slice,
					plan,
					{
						definedRequirements: collectDefinedRequirements(ctx.cwd),
						fs: { exists: (path) => existsSync(join(ctx.cwd, path)) },
					},
				);
				return {
					content: [{ type: "text", text: formatIssueCreationReport(report) }],
					details: report,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return errorResult(`forge create issues: ${message}`);
			}
		},
	});
}
