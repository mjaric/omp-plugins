/**
 * Round plan builder — pure query layer for the sdlc skill.
 *
 * `buildForgePlan` inspects the board without mutating anything:
 * Ready items (blockers re-verified) are dispatchable; Backlog items
 * are blocked / not-ready / promotable; In review items with a linked
 * PR are reviewable. Milestone completion is summarized for the loop
 * stop condition. The skill runs `/forge round` first (promote + done
 * sync), then reads this plan, dispatches up to `maxWorkers`, and
 * reviews pending PRs.
 */

import type { SingleProjectConfig } from "../config/forge-toml";
import { getBoardState, type BoardItem } from "../github/board";
import { getIssueDetail, getLinkedPr } from "../github/issue";
import { getCiStatus, getReviewFeedback, type CiState } from "../github/pr";
import type { ForgeGitHubClient } from "../github/client";
import { assessReadiness, isTracker } from "../github/readiness";

/** A Ready issue eligible for dispatch (blockers re-verified). */
export interface DispatchableItem {
	issue: number;
	title: string;
	milestone: string | null;
}

/** An issue whose open blockers were found. */
export interface BlockedItem {
	issue: number;
	title: string;
	status: string;
	openBlockers: number[];
}

/** A Backlog issue whose acceptance criteria are not yet written. */
export interface NotReadyItem {
	issue: number;
	title: string;
	missing: string[];
}

/** A Backlog issue eligible for promotion to Ready on the next round. */
export interface PromotableItem {
	issue: number;
	title: string;
}

/** An In review issue with a linked PR. */
export interface ReviewableItem {
	issue: number;
	title: string;
	pr: number;
	ci: CiState;
}

/** An In progress issue whose PR waits for the board sync, not for rework. */
export interface SyncableItem {
	issue: number;
	title: string;
	pr: number;
	ci: CiState;
}

/** An In progress issue whose PR carries requested changes. */
export interface ReworkItem {
	issue: number;
	title: string;
	pr: number;
}

/** An open issue whose title flags an unresolved decision. */
export interface NeedsDecisionItem {
	issue: number;
	title: string;
}

/** Open/done counts for one milestone title. */
export interface MilestoneSummary {
	name: string;
	open: number;
	done: number;
	/** True when the milestone has items and none are open. */
	complete: boolean;
}

/** Full query-only round plan. */
export interface ForgePlan {
	repo: string;
	dispatchable: DispatchableItem[];
	blocked: BlockedItem[];
	notReady: NotReadyItem[];
	promotable: PromotableItem[];
	reviewable: ReviewableItem[];
	syncable: SyncableItem[];
	rework: ReworkItem[];
	inProgress: number[];
	needsDecision: NeedsDecisionItem[];
	milestones: MilestoneSummary[];
	/** True when nothing is actionable and nothing is in flight. */
	idle: boolean;
}

/** Cap the dispatchable list at `maxWorkers`. */
export function capDispatchable(
	items: DispatchableItem[],
	maxWorkers: number,
): DispatchableItem[] {
	return items.slice(0, maxWorkers);
}

/** Aggregate open/done counts per milestone across all board items. */
export function summarizeMilestones(items: BoardItem[]): MilestoneSummary[] {
	const counts = new Map<string, { open: number; done: number }>();
	for (const item of items) {
		if (item.milestone === null) continue;
		const entry = counts.get(item.milestone) ?? { open: 0, done: 0 };
		if (item.role === "done" || item.state === "CLOSED") {
			entry.done += 1;
		} else {
			entry.open += 1;
		}
		counts.set(item.milestone, entry);
	}

	const summaries: MilestoneSummary[] = [];
	for (const [name, { open, done }] of counts) {
		summaries.push({ name, open, done, complete: open === 0 && done > 0 });
	}
	return summaries;
}

/** Classify one Ready item: dispatchable unless a blocker reopened. */
async function classifyReady(
	client: ForgeGitHubClient,
	config: SingleProjectConfig,
	item: BoardItem,
	dispatchable: DispatchableItem[],
	blocked: BlockedItem[],
	notReady: NotReadyItem[],
): Promise<void> {
	const detail = await getIssueDetail(client, config.repo, item.issueNumber);
	if (isTracker(detail.labels) && detail.blockers.openBlockers.length === 0) {
		return; // split parent with all children done — sync closes it
	}
	if (detail.blockers.openBlockers.length > 0) {
		blocked.push({
			issue: item.issueNumber,
			title: item.title,
			status: item.status,
			openBlockers: detail.blockers.openBlockers,
		});
	} else {
		const readiness = assessReadiness(
			detail.acceptance,
			detail.labels,
			config.readyLabel,
			config.humanLabel,
		);
		if (readiness.ready) {
			dispatchable.push({ issue: item.issueNumber, title: item.title, milestone: item.milestone });
		} else {
			notReady.push({ issue: item.issueNumber, title: item.title, missing: readiness.missing });
		}
	}
}

/** Classify one Backlog item: blocked / not-ready / promotable. */
async function classifyBacklog(
	client: ForgeGitHubClient,
	config: SingleProjectConfig,
	item: BoardItem,
	blocked: BlockedItem[],
	notReady: NotReadyItem[],
	promotable: PromotableItem[],
): Promise<void> {
	const detail = await getIssueDetail(client, config.repo, item.issueNumber);
	if (isTracker(detail.labels) && detail.blockers.openBlockers.length === 0) {
		return; // split parent with all children done — sync closes it
	}
	if (detail.blockers.openBlockers.length > 0) {
		blocked.push({
			issue: item.issueNumber,
			title: item.title,
			status: item.status,
			openBlockers: detail.blockers.openBlockers,
		});
	} else {
		const readiness = assessReadiness(
			detail.acceptance,
			detail.labels,
			config.readyLabel,
			config.humanLabel,
		);
		if (readiness.ready) {
			promotable.push({ issue: item.issueNumber, title: item.title });
		} else {
			notReady.push({
				issue: item.issueNumber,
				title: item.title,
				missing: readiness.missing,
			});
		}
	}
}

/** Classify one In review item: reviewable when a PR is linked. */
async function classifyInReview(
	client: ForgeGitHubClient,
	config: SingleProjectConfig,
	item: BoardItem,
	reviewable: ReviewableItem[],
): Promise<void> {
	const pr = await getLinkedPr(client, config.repo, item.issueNumber);
	if (pr === null) return;
	reviewable.push({
		issue: item.issueNumber,
		title: item.title,
		pr,
		ci: await getCiStatus(client, config.repo, pr),
	});
}

/** Classify one In progress item: no PR yet, pending sync, or rework. */
async function classifyInProgress(
	client: ForgeGitHubClient,
	config: SingleProjectConfig,
	item: BoardItem,
	rework: ReworkItem[],
	syncable: SyncableItem[],
	inProgress: number[],
): Promise<void> {
	const pr = await getLinkedPr(client, config.repo, item.issueNumber);
	if (pr === null) {
		inProgress.push(item.issueNumber);
		return;
	}
	const feedback = await getReviewFeedback(client, config.repo, pr);
	if (feedback.requestedChanges) {
		rework.push({ issue: item.issueNumber, title: item.title, pr });
		return;
	}
	syncable.push({
		issue: item.issueNumber,
		title: item.title,
		pr,
		ci: await getCiStatus(client, config.repo, pr),
	});
}

/**
 * Build a round plan from live board + GitHub state.
 *
 * GitHub calls run sequentially (rate-limit friendly, deterministic).
 * One issue fetch per Ready/Backlog item (blockers + acceptance
 * combined); one timeline, review, and CI fetch per item with a PR.
 */
export async function buildForgePlan(
	client: ForgeGitHubClient,
	config: SingleProjectConfig,
): Promise<ForgePlan> {
	const state = await getBoardState(client, config);

	const dispatchable: DispatchableItem[] = [];
	const blocked: BlockedItem[] = [];
	const notReady: NotReadyItem[] = [];
	const promotable: PromotableItem[] = [];
	const reviewable: ReviewableItem[] = [];
	const syncable: SyncableItem[] = [];
	const rework: ReworkItem[] = [];
	const inProgress: number[] = [];
	const needsDecision: NeedsDecisionItem[] = [];

	for (const item of state.items) {
		if (item.state !== "OPEN") continue;
		if (item.title.includes("needs-decision")) {
			needsDecision.push({ issue: item.issueNumber, title: item.title });
		}
		if (item.role === "ready") {
			await classifyReady(client, config, item, dispatchable, blocked, notReady);
		} else if (item.role === "backlog") {
			await classifyBacklog(client, config, item, blocked, notReady, promotable);
		} else if (item.role === "inProgress") {
			await classifyInProgress(client, config, item, rework, syncable, inProgress);
		} else if (item.role === "inReview") {
			await classifyInReview(client, config, item, reviewable);
		}
	}

	const actionable =
		dispatchable.length > 0 ||
		reviewable.length > 0 ||
		syncable.length > 0 ||
		rework.length > 0 ||
		promotable.length > 0 ||
		notReady.length > 0 ||
		needsDecision.length > 0;

	return {
		repo: config.repo,
		dispatchable,
		blocked,
		notReady,
		promotable,
		reviewable,
		syncable,
		rework,
		inProgress,
		needsDecision,
		milestones: summarizeMilestones(state.items),
		idle: !actionable && inProgress.length === 0 && rework.length === 0,
	};
}

/** Format a plan as a terse human-readable report. */
export function formatForgePlan(plan: ForgePlan): string {
	const list = (items: Array<{ issue: number }>) =>
		items.length > 0 ? items.map((i) => `#${i.issue}`).join(", ") : "(none)";
	const lines = [
		`Forge plan — ${plan.repo}`,
		"",
		`Dispatchable: ${list(plan.dispatchable)}`,
		`Reviewable:   ${list(plan.reviewable)}`,
		`Sync pending: ${plan.syncable.length > 0 ? plan.syncable.map((s) => `#${s.issue} (PR #${s.pr}, CI ${s.ci})`).join(", ") : "(none)"}`,
		`Rework:       ${plan.rework.length > 0 ? plan.rework.map((r) => `#${r.issue} (PR #${r.pr})`).join(", ") : "(none)"}`,
		`In progress:  ${plan.inProgress.length > 0 ? plan.inProgress.map((n) => `#${n}`).join(", ") : "(none)"}`,
		`Promotable:   ${list(plan.promotable)}`,
		`Blocked:      ${list(plan.blocked)}`,
		`Not ready:    ${list(plan.notReady)}`,
		`Decisions:    ${list(plan.needsDecision)}`,
	];
	for (const m of plan.milestones) {
		const mark = m.complete ? "COMPLETE" : `${m.open} open`;
		lines.push(`Milestone "${m.name}": ${m.done} done, ${mark}`);
	}
	if (plan.idle) {
		lines.push("", "Board is idle — nothing to dispatch, review, or promote.");
	}
	return lines.join("\n");
}

/**
 * Orchestrator contract for one round: the plan as work, not as a report.
 *
 * The main agent reads this, calls `forge_dispatch` / `forge_review` for the
 * listed numbers, and spawns one subagent per contract. It never implements or
 * reviews in-session. Pure so the wording is testable.
 */
export function buildRoundContract(plan: ForgePlan, maxWorkers: number, agent = "task"): string {
	const numbered = (items: Array<{ issue: number; title: string }>) =>
		items.map((item) => `- #${item.issue} ${item.title}`).join("\n");
	const dispatchable = plan.dispatchable.slice(0, maxWorkers);
	const lines = [
		`You are the orchestrator for one forge round in ${plan.repo}. Do NOT implement or review in-session.`,
		"",
	];
	if (plan.needsDecision.length > 0) {
		lines.push("STOP: these issues need a human decision first:", numbered(plan.needsDecision), "");
	}
	lines.push(
		`1. Dispatch up to ${maxWorkers} ready issues with \`forge_dispatch {issue}\`, then spawn ONE`,
		`   implementer subagent per returned prompt (\`agent: "${agent}"\`, \`isolated: true\`).`,
		dispatchable.length > 0 ? numbered(dispatchable) : "- (nothing dispatchable)",
		"",
	);
	const review = [...plan.reviewable.map((r) => ({ issue: r.issue, title: r.title })), ...plan.rework];
	lines.push(
		"2. Review with `forge_review {number}` and spawn ONE `reviewer` subagent per returned assignment.",
		review.length > 0 ? numbered(review) : "- (nothing to review)",
		"",
		"3. Findings from a reviewer go to a NEW worker subagent on the same branch; never patch them yourself.",
		"   The reviewer verdict names requirement ids: satisfied / not satisfied / not verified.",
		"4. Escalations: a worker returning NEEDS-CLARIFICATION gets answered from the spec/ADRs",
		"   (cite the source). NEEDS-DECISION: do NOT decide — spawn ONE `arch` subagent, present",
		"   its assessment, the USER decides (issue comment; ADR when architectural). NEEDS-SPLIT:",
		"   the ticket is not atomic — `/forge split <issue>`. Feed any spec gap back to refinement.",
		"5. Report: dispatched, reviewed, findings, decisions needed, milestone progress.",
	);
	if (plan.idle) lines.push("", "The board is idle — report that and stop; do not invent work.");
	return lines.join("\n");
}
