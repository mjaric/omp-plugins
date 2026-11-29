/**
 * `/forge` slash command — routes subcommands.
 *
 *   board     — render board table grouped by Status
 *   plan      — query-only round plan: dispatchable / blocked / reviewable / milestones
 *   decompose — LLM: create issues from spec slice
 *   dispatch  — verify blockers + move card + emit worker prompt
 *   review    — LLM: review PR against acceptance criteria
 *   decide    — record decision, close issue, report unblocked
 *   round     — sync board: promote unblocked → Ready, merged → Done
 *   promote   — find unblocked + acceptance-complete → move to Ready
 *   status    — one-liner per project (multi-repo)
 *   thinking-report — [v2] analyze thinking-level telemetry (requires self_improvement)
 *   retrospect      — [v2] milestone retrospective from GitHub + session history (requires self_improvement)
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import { renderBoard, type BoardRenderer } from "./board-render";
import { getForgeArgumentCompletions } from "./forge-completions";
import { fetchStatusField, getBoardState, moveCard, type StatusFieldInfo } from "../github/board";
import { getGitHubClient, type ForgeGitHubClient } from "../github/client";
import { getOriginRemote, normalizeRepoId } from "../config/git-remote";
import {
	discoverProjectsForRepo,
	fetchProjectOwner,
	type DiscoveredProject,
} from "../github/projects";
import type { SingleProjectConfig, ForgeConfig } from "../config/forge-toml";
import { getBlockers, getAcceptanceStatus, closeIssueWithComment } from "../github/issue";
import { assembleReviewContract, formatReviewContract } from "../github/pr";
import { buildForgePlan, formatForgePlan } from "../loop/plan";
import { dispatchIssue } from "../loop/dispatch";
import { syncBoard, formatSyncReport } from "../loop/round";
import { resolveForge, resolveProjectConfig } from "../loop/resolve";
import { installSkillTemplates, formatSkillInstallReport } from "../loop/install-skills";
import { cmdGuide } from "./guide";
import { buildSetupConfig, describeSetup, detectGate, mapColumns } from "../config/setup-config";
import { writeFileSync } from "node:fs";
import {
	extractTelemetryEntries,
	analyzeTelemetry,
	formatTelemetryReport,
} from "../telemetry/telemetry";
import { generateRetrospect } from "../retrospect/retrospect";
import {
	checkConfigExists,
	checkGhAuth,
	checkBinary,
	extractGateBinaries,
	checkBoardExists,
	checkBoardFieldId,
	checkBoardOptions,
	checkProjectOwnership,
	checkColumnMapping,
	assembleReport,
	formatDoctorReport,
	type DoctorCheck,
	buildDoctorSuggestionPrompt,
} from "../doctor/doctor";
import { offerBoardNormalization } from "../doctor/board-fix";
import { parseForgeToml } from "../config/forge-toml";
import { serializeForgeToml } from "../config/forge-toml";
import { loadConfig } from "../config/forge-config-loader";
import { join } from "node:path";

/** Parse raw args string into [subcommand, ...rest]. */
export function parseArgs(raw: string): { sub: string; args: string[] } {
	const parts = raw.trim().split(/\s+/).filter((p) => p.length > 0);
	return { sub: parts[0] ?? "", args: parts.slice(1) };
}

export const USAGE = "Usage: /forge <setup|board|plan|decompose|dispatch|review|decide|round|promote|status|guide|thinking-report|retrospect|doctor> [args]";

const KNOWN_SUBCOMMANDS = new Set([
	"setup", "board", "plan", "decompose", "dispatch", "review",
	"decide", "round", "promote", "status", "guide",
	"thinking-report", "retrospect", "doctor",
]);

/** Register the /forge command. */
export function registerForgeCommand(pi: ExtensionAPI): void {
	pi.registerCommand("forge", {
		description: "Forge: spec-driven SDLC loop (board, dispatch, review, round, ...)",
		getArgumentCompletions: getForgeArgumentCompletions,
		async handler(args, ctx) {
			const { sub, args: subArgs } = parseArgs(args);
			if (sub.length === 0 || !KNOWN_SUBCOMMANDS.has(sub)) {
				if (ctx.hasUI) ctx.ui.notify(USAGE, "warning");
				return;
			}
			try {
				await routeSubcommand(sub, subArgs, pi, ctx);
			} catch (e) {
				const msg = e instanceof Error ? e.message : String(e);
				if (ctx.hasUI) ctx.ui.notify(`/forge ${sub} failed: ${msg}`, "error");
			}
		},
	});
}

async function routeSubcommand(
	sub: string, args: string[], pi: ExtensionAPI, ctx: ExtensionCommandContext,
): Promise<void> {
	switch (sub) {
		case "board":     return cmdBoard(args, ctx);
		case "plan":      return cmdPlan(ctx);
		case "setup":     return cmdSetup(args, ctx);
		case "promote":   return cmdPromote(ctx);
		case "decide":    return cmdDecide(args, ctx);
		case "dispatch":  return cmdDispatch(args, pi, ctx);
		case "round":     return cmdRound(ctx);
		case "decompose": return cmdDecompose(args, pi, ctx);
		case "review":    return cmdReview(args, pi, ctx);
		case "status":           return cmdStatus(ctx);
		case "thinking-report":  return cmdThinkingReport(ctx);
		case "retrospect":       return cmdRetrospect(args, pi, ctx);
		case "doctor":           return cmdDoctor(args, pi, ctx);
		case "guide":            return cmdGuide(ctx);
		default: return;
	}
}

// --- shared helpers ---

function requireClient(ctx: ExtensionCommandContext) {
	const client = getGitHubClient();
	if (client === null) {
		if (ctx.hasUI) ctx.ui.notify("forge: GitHub auth not found. Run `gh auth login` or set GH_TOKEN.", "error");
	}
	return client;
}

/** Resolve client + config, notifying on failure. Shared by every
 * board/command that needs both (setup/status use requireClient alone). */
function requireForge(ctx: ExtensionCommandContext): { client: ForgeGitHubClient; config: SingleProjectConfig } | null {
	const resolved = resolveForge(ctx.cwd);
	if (resolved.ok === false) {
		if (ctx.hasUI) ctx.ui.notify(`forge: ${resolved.error}`, "error");
		return null;
	}
	return resolved;
}

/** Resolve the single-project config from `.forge.toml` (no client). */
function requireConfig(ctx: ExtensionCommandContext): SingleProjectConfig | null {
	const resolved = resolveProjectConfig(ctx.cwd);
	if (resolved.ok === false) {
		if (ctx.hasUI) ctx.ui.notify(`forge: ${resolved.error}`, "error");
		return null;
	}
	return resolved.config;
}

// --- /forge board ---

async function cmdBoard(args: string[], ctx: ExtensionCommandContext): Promise<void> {
	const filter = args[0];
	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const { client, config } = resolved;

	const state = await getBoardState(client, config);
	const renderer: BoardRenderer = {
		notify: (msg, type) => ctx.ui.notify(msg, type),
		hasUI: ctx.hasUI,
	};
	renderBoard(state, filter, renderer);
}

// --- /forge plan (query-only; feeds the sdlc skill) ---

async function cmdPlan(ctx: ExtensionCommandContext): Promise<void> {
	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const { client, config } = resolved;

	const plan = await buildForgePlan(client, config);
	if (ctx.hasUI) ctx.ui.notify(formatForgePlan(plan), "info");
}

// --- /forge promote (zero LLM) ---

async function cmdPromote(ctx: ExtensionCommandContext): Promise<void> {
	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const { client, config } = resolved;

	const state = await getBoardState(client, config);
	const backlogItems = state.items.filter((i) => i.role === "backlog" && i.state === "OPEN");
	const promoted: number[] = [];

	// Sequential: GitHub API calls must not parallelize (rate-limit + card-move ordering)
	// eslint-disable-next-line no-await-in-loop
	for (const item of backlogItems) {
		const blockers = await getBlockers(client, config.repo, item.issueNumber);
		if (blockers.openBlockers.length > 0) continue;

		const acceptance = await getAcceptanceStatus(client, config.repo, item.issueNumber);
		if (!acceptance.complete) continue;

		await moveCard(client, config, item.issueNumber, "ready");

		promoted.push(item.issueNumber);
	}

	if (promoted.length === 0) {
		if (ctx.hasUI) ctx.ui.notify("forge promote: no issues eligible (all backlog items are blocked or incomplete).", "info");
	} else {
		if (ctx.hasUI) ctx.ui.notify(`forge promote: promoted ${promoted.map((n) => `#${n}`).join(", ")} to Ready.`, "info");
	}
}

// --- /forge decide <N> <text> (zero LLM) ---

async function cmdDecide(args: string[], ctx: ExtensionCommandContext): Promise<void> {
	if (args.length < 2) {
		if (ctx.hasUI) ctx.ui.notify("Usage: /forge decide <issue-number> <decision text>", "warning");
		return;
	}

	const issueNum = parseInt(args[0] ?? "", 10);
	if (Number.isNaN(issueNum)) {
		if (ctx.hasUI) ctx.ui.notify("forge decide: invalid issue number.", "error");
		return;
	}

	const decisionText = args.slice(1).join(" ");
	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const { client, config } = resolved;

	const comment = `## Decision\n\n${decisionText}`;
	await closeIssueWithComment(client, config.repo, issueNum, comment);

	// Find issues that were blocked by this one and are now unblocked
	const state = await getBoardState(client, config);
	const potentiallyUnblocked = state.items.filter(
		(i) => i.role === "backlog" && i.state === "OPEN",
	);

	const unblocked: number[] = [];
	for (const item of potentiallyUnblocked) {
		const blockers = await getBlockers(client, config.repo, item.issueNumber);
		if (!blockers.allBlockers.includes(issueNum)) continue;
		if (blockers.openBlockers.length === 0) {
			unblocked.push(item.issueNumber);
		}
	}

	const unblockedMsg = unblocked.length > 0
		? ` Newly unblocked: ${unblocked.map((n) => `#${n}`).join(", ")}.`
		: "";
	if (ctx.hasUI) ctx.ui.notify(`forge decide: closed #${issueNum} with decision.${unblockedMsg} Run \`/forge promote\` to move them to Ready.`, "info");
}

// --- /forge dispatch <N> (TS verify + LLM worker prompt) ---

async function cmdDispatch(
	args: string[], pi: ExtensionAPI, ctx: ExtensionCommandContext,
): Promise<void> {
	if (args.length < 1) {
		if (ctx.hasUI) ctx.ui.notify("Usage: /forge dispatch <issue-number>", "warning");
		return;
	}

	const issueNum = parseInt(args[0] ?? "", 10);
	if (Number.isNaN(issueNum)) {
		if (ctx.hasUI) ctx.ui.notify("forge dispatch: invalid issue number.", "error");
		return;
	}

	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const { client, config } = resolved;

	const result = await dispatchIssue(client, config, issueNum);
	if (result.ok === false) {
		if (ctx.hasUI) ctx.ui.notify(`forge dispatch: ${result.error}`, "warning");
		return;
	}

	pi.sendMessage(
		{ content: [{ type: "text", text: result.prompt }] },
		{ triggerTurn: true, deliverAs: "nextTurn" },
	);
	if (ctx.hasUI) ctx.ui.notify(`forge dispatch: #${issueNum} moved to In progress, worker prompt emitted.`, "info");
}

// --- /forge round (TS orchestrates; LLM for dispatch + review) ---

async function cmdRound(ctx: ExtensionCommandContext): Promise<void> {
	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const { client, config } = resolved;

	const report = await syncBoard(client, config, ctx.cwd);
	const text = [
		formatSyncReport(report),
		"",
		"Next: `/forge plan` shows what is dispatchable/reviewable; dispatch via the sdlc skill or `/forge dispatch <N>`.",
	].join("\n");
	if (ctx.hasUI) ctx.ui.notify(text, "info");
}

// --- /forge review <N> (LLM) ---

async function cmdReview(
	args: string[], pi: ExtensionAPI, ctx: ExtensionCommandContext,
): Promise<void> {
	if (args.length < 1) {
		if (ctx.hasUI) ctx.ui.notify("Usage: /forge review <pr-or-issue-number>", "warning");
		return;
	}

	const num = parseInt(args[0] ?? "", 10);
	if (Number.isNaN(num)) {
		if (ctx.hasUI) ctx.ui.notify("forge review: invalid number.", "error");
		return;
	}

	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const { client, config } = resolved;

	const full = await assembleReviewContract(client, config.repo, num);
	const contractStr = formatReviewContract(full, full.feedback);

	const prompt = [
		`Review the change for issue/pr #${num} against its acceptance criteria.`,
		"",
		contractStr,
		"",
		`Fetch the diff via \`pr://${full.pr ?? num}/diff/all\` and check:`,
		"- Does every acceptance criterion have a real test?",
		"- Zero-warnings gate (all gate commands pass)?",
		"- Anti-patterns: no stubs, no placeholders, no bypass of invariants.",
		"- Address every item under Human review feedback above.",
		"Report findings by severity. Clean → recommend merge.",
	].join("\n");

	pi.sendMessage(
		{ content: [{ type: "text", text: prompt }] },
		{ triggerTurn: true, deliverAs: "nextTurn" },
	);
	if (ctx.hasUI) ctx.ui.notify(`forge review: emitted review prompt for #${num}.`, "info");
}

// --- /forge decompose <slice> (LLM) ---

async function cmdDecompose(
	args: string[], pi: ExtensionAPI, ctx: ExtensionCommandContext,
): Promise<void> {
	if (args.length < 1) {
		if (ctx.hasUI) ctx.ui.notify("Usage: /forge decompose <slice-number>", "warning");
		return;
	}

	const slice = args[0] ?? "";
	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const config = resolved.config;

	const specIndex = config.specIndex ?? "docs/AGENTS.md";
	const specPrefix = config.specIdPrefix ?? "REQ";

	const prompt = [
		`Decompose Slice ${slice} from the spec into GitHub issues on ${config.repo}.`,
		"",
		`Read the slice scope from your implementation guide and the spec reverse-index at \`${specIndex}\`.`,
		"Create issues using the `.github/ISSUE_TEMPLATE/implementation-task.md` format:",
		`- Labels: \`impl\` + \`slice-${slice}\``,
		"- Wire `--blocked-by` for dependencies",
		`- Complete acceptance criteria: one named test per \`${specPrefix}-*\` plus the gate:`,
		`  ${config.gate.join(", ")}`,
		"- Milestone: `Slice N — <title>`",
		"- No workers, no code, nothing promoted to Ready.",
		"Report: issue numbers, dependency graph, root issues.",
	].join("\n");

	pi.sendMessage(
		{ content: [{ type: "text", text: prompt }] },
		{ triggerTurn: true, deliverAs: "nextTurn" },
	);
	if (ctx.hasUI) ctx.ui.notify(`forge decompose: emitted decompose prompt for Slice ${slice}.`, "info");
}

// --- /forge setup (interactive) ---

async function cmdSetup(args: string[], ctx: ExtensionCommandContext): Promise<void> {
	const client = requireClient(ctx);
	if (client === null) return;

	// Prefill from the origin remote — the repo's owner decides whose
	// boards we may list: org repos use org boards, personal repos use
	// the owner's personal boards. Ownership is never mixed.
	const origin = getOriginRemote(ctx.cwd);
	const fallback = origin !== null ? normalizeRepoId(origin) : "owner/name";
	let repo = "";
	if (ctx.hasUI) {
		repo = await ctx.ui.input("GitHub repo (owner/name):", fallback) ?? "";
	}
	if (repo.length === 0) {
		if (ctx.hasUI) ctx.ui.notify("forge setup: cancelled.", "warning");
		return;
	}

	const match = /^([^/\s]+)\/([^/\s]+)$/.exec(repo);
	if (match === null) {
		if (ctx.hasUI) ctx.ui.notify("forge setup: repo must be 'owner/name'.", "error");
		return;
	}
	const [, owner, name] = match;
	if (owner === undefined || name === undefined) return;

	const { ownership, repo: canonicalRepo, projects } =
		await discoverProjectsForRepo(client, owner, name);
	if (ownership === null) {
		if (ctx.hasUI) {
			ctx.ui.notify(
				`forge setup: repository ${repo} not found or not accessible with the current token.`,
				"error",
			);
		}
		return;
	}
	if (projects.length === 0) {
		if (ctx.hasUI) {
			ctx.ui.notify(
				`forge setup: no Projects v2 boards owned by ${ownership.login}. Create one first.`,
				"error",
			);
		}
		return;
	}

	const kindLabel = ownership.kind === "org" ? "organization" : "personal";
	let selectedProject: DiscoveredProject | undefined;
	if (ctx.hasUI && ctx.ui.askDialog !== undefined) {
		const result = await ctx.ui.askDialog([{
			id: "project",
			question: `Which board tracks this project? (owner: ${ownership.login} · ${kindLabel})`,
			options: projects.map((p) => ({
				label: p.title,
				description: p.linked ? `linked to ${repo} · ${p.id}` : p.id,
			})),
		}]);
		if (result === undefined) {
			if (ctx.hasUI) ctx.ui.notify("forge setup: cancelled.", "warning");
			return;
		}
		if (result.kind === "chat") {
			if (ctx.hasUI) ctx.ui.notify("forge setup: cancelled — dialog handed to chat.", "warning");
			return;
		}
		const selectedTitle = result.results[0]?.selectedOptions[0];
		if (selectedTitle !== undefined) {
			selectedProject = projects.find((p) => p.title === selectedTitle);
		}
	} else {
		selectedProject = projects[0];
	}

	if (selectedProject === undefined) {
		if (ctx.hasUI) ctx.ui.notify("forge setup: no project selected.", "warning");
		return;
	}

	const statusField = await fetchStatusField(client, selectedProject.id);
	if (statusField === null) {
		if (ctx.hasUI) ctx.ui.notify("forge setup: no Status single-select field found on project.", "error");
		return;
	}

	const cwd = ctx.cwd;
	const { stack, gate } = detectGate(cwd);
	const [owner2, name2] = (canonicalRepo ?? repo).split("/");
	const repoLabels = await client.rest.issues
		.listLabelsForRepo({ owner: owner2 ?? "", repo: name2 ?? "", per_page: 100 })
		.then((r) => r.data.map((l) => l.name))
		.catch(() => [] as string[]);

	const config = buildSetupConfig({
		repo: canonicalRepo ?? repo,
		projectId: selectedProject.id,
		statusFieldId: statusField.fieldId,
		columns: statusField.options,
		gate,
		repoLabels,
	});

	const configPath = join(cwd, ".forge.toml");
	writeFileSync(configPath, config.toml);

	// Install loop skill templates (never overwrite existing skills)
	const templatesRoot = join(import.meta.dirname, "..", "..", "templates");
	const skillReport = installSkillTemplates(templatesRoot, cwd);

	if (ctx.hasUI) {
		ctx.ui.notify(
			`forge setup: wrote .forge.toml (project: ${selectedProject.title}, stack: ${stack}).`,
			"info",
		);
		for (const note of describeSetup(config, stack)) {
			ctx.ui.notify(`forge setup: ${note}`, "warning");
		}
		ctx.ui.notify(formatSkillInstallReport(skillReport), "info");
	}

	// Offer board normalization: add the columns roles lack, or print how to
	// do it manually. Declining leaves the board untouched (it may be shared).
	const written = parseForgeToml(config.toml) as SingleProjectConfig;
	await offerBoardNormalization(client, written, statusField, ctx, "forge setup");
}

// --- /forge status ---

async function cmdStatus(ctx: ExtensionCommandContext): Promise<void> {
	const config = loadConfig(ctx.cwd);
	if (config === null) {
		if (ctx.hasUI) ctx.ui.notify("forge: not configured. Run `/forge setup`.", "warning");
		return;
	}

	const client = requireClient(ctx);
	if (client === null) return;

	if ("projects" in config) {
		// Multi-project
		const lines: string[] = [];
		for (const project of config.projects) {
			const state = await getBoardState(client, project);
			const counts = countByStatus(state);
			lines.push(`${project.repo}: ${counts["ready"]} ready, ${counts["in_progress"]} in progress, ${counts["in_review"]} in review, ${counts["backlog"]} backlog`);
		}
		if (ctx.hasUI) ctx.ui.notify(lines.join("\n"), "info");
		return;
	}

	const state = await getBoardState(client, config);
	const counts = countByStatus(state);
	const total = state.items.length;
	if (ctx.hasUI) {
		ctx.ui.notify(
			`${config.repo}: ${total} total — ${counts["backlog"]} backlog, ${counts["ready"]} ready, ${counts["in_progress"]} in progress, ${counts["in_review"]} in review, ${counts["done"]} done`,
			"info",
		);
	}
}

function countByStatus(state: { items: Array<{ status: string }> }): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const item of state.items) {
		counts[item.status] = (counts[item.status] ?? 0) + 1;
	}
	return counts;
}


// --- v2: self-improvement gate helper ---

/** Check if self_improvement is enabled for the resolved project. Returns config if yes, null if not. */
function requireSelfImprovement(ctx: ExtensionCommandContext): SingleProjectConfig | null {
	const config = requireConfig(ctx);
	if (config === null) return null;

	if (config.selfImprovement !== true) {
		if (ctx.hasUI) ctx.ui.notify("forge: this command requires `self_improvement = true` in .forge.toml.", "error");
		return null;
	}
	return config;
}

// --- /forge thinking-report (v2, requires self_improvement) ---

async function cmdThinkingReport(ctx: ExtensionCommandContext): Promise<void> {
	if (requireSelfImprovement(ctx) === null) return;

	const branch = ctx.sessionManager.getBranch();
	const entries = extractTelemetryEntries(branch as never);
	const report = analyzeTelemetry(entries);
	const text = formatTelemetryReport(report);

	if (ctx.hasUI) {
		ctx.ui.notify(text, "info");
	}
}

// --- /forge retrospect [--milestone N] (v2, requires self_improvement) ---

async function cmdRetrospect(
	args: string[], pi: ExtensionAPI, ctx: ExtensionCommandContext,
): Promise<void> {
	const config = requireSelfImprovement(ctx);
	if (config === null) return;

	const client = requireClient(ctx);
	if (client === null) return;

	const milestoneNum = extractMilestoneFlag(args);
	const branch = ctx.sessionManager.getBranch();
	const telemetryEntries = extractTelemetryEntries(branch as never);

	const input: Parameters<typeof generateRetrospect>[2] = {
		sessionBranch: branch as never,
		telemetryEntries,
	};
	if (milestoneNum !== undefined) {
		input.milestoneNumber = milestoneNum;
	}
	const report = await generateRetrospect(client, config, input);

	const reportText = formatRetrospectReport(report);

	if (ctx.hasUI) {
		ctx.ui.notify(reportText, "info");
	}

	pi.sendMessage(
		{ content: [{ type: "text", text: reportText }] },
		{ triggerTurn: false, deliverAs: "nextTurn" },
	);
}

/** Extract --milestone N from args. */
function extractMilestoneFlag(args: string[]): number | undefined {
	const idx = args.indexOf("--milestone");
	if (idx !== -1 && idx + 1 < args.length) {
		const num = Number(args[idx + 1]);
		if (!Number.isNaN(num)) return num;
	}
	return undefined;
}

/** Format a retrospect report for display. */
function formatRetrospectReport(report: { summary: string; findings: string[]; recommendations: string[] }): string {
	const lines: string[] = ["=== Forge Retrospective ===", ""];
	lines.push(report.summary);
	lines.push("");
	if (report.findings.length > 0) {
		lines.push("Findings:");
		for (const f of report.findings) {
			lines.push(`  • ${f}`);
		}
		lines.push("");
	}
	if (report.recommendations.length > 0) {
		lines.push("Recommendations:");
		for (const r of report.recommendations) {
			lines.push(`  → ${r}`);
		}
	}
	return lines.join("\n");
}

// --- /forge doctor (v2: environment + board sync diagnostics) ---

async function cmdDoctor(
	args: string[], pi: ExtensionAPI, ctx: ExtensionCommandContext,
): Promise<void> {
	const fixMode = args.includes("fix");
	const checks: DoctorCheck[] = [];

	// --- Local checks ---
	checks.push(checkConfigExists(ctx.cwd));
	checks.push(checkGhAuth());

	const config = loadConfig(ctx.cwd);
	if (config !== null) {
		const singleConfig = "projects" in config ? null : config;
		if (singleConfig !== null) {
			const gateBins = extractGateBinaries(singleConfig.gate);
			for (const bin of gateBins) {
				const available = await checkToolAvailable(pi, bin);
				checks.push(checkBinary(bin, available));
			}
		}
	}

	// --- GitHub checks ---
	const client = getGitHubClient();
	let fieldInfo: StatusFieldInfo | null = null;
	if (client !== null && config !== null && "projects" in config === false) {
		const singleConfig = config as SingleProjectConfig;
		fieldInfo = await fetchStatusField(client, singleConfig.projectId);
		checks.push(checkBoardExists(fieldInfo, singleConfig));
		checks.push(checkBoardFieldId(fieldInfo, singleConfig));
		checks.push(checkBoardOptions(fieldInfo, singleConfig));
		checks.push(checkColumnMapping(fieldInfo, singleConfig));
		const ownership = await fetchProjectOwner(client, singleConfig.projectId);
		checks.push(checkProjectOwnership(ownership, singleConfig));
	}

	const report = assembleReport(checks);
	const text = formatDoctorReport(report);
	const failed = checks.filter((c) => c.severity !== "ok");

	if (ctx.hasUI) {
		ctx.ui.notify(
			text,
			report.errors > 0 ? "error" : report.warnings > 0 ? "warning" : "info",
		);
	}

	// Offer fixes for fixable checks
	const fixableChecks = failed.filter((c) => c.fixable);
	let fixedIds = new Set<string>();
	if (fixableChecks.length > 0 && ctx.hasUI) {
		fixedIds = await offerFixes(fixableChecks, client, config, ctx);
	}

	// `doctor fix`: offer to add the columns roles lack (board write, confirmed).
	// Without the flag the collapsed vocabulary stays a warning for the agent.
	if (fixMode && client !== null && config !== null && !("projects" in config) && fieldInfo !== null) {
		const outcome = await offerBoardNormalization(
			client, config as SingleProjectConfig, fieldInfo, ctx, "forge doctor",
		);
		if (outcome === "applied") fixedIds.add("column-mapping");
	}

	// Whatever is still broken goes to the agent for per-check fix suggestions.
	const remaining = failed.filter((c) => !fixedIds.has(c.id));
	if (remaining.length > 0) {
		const single = config !== null && !("projects" in config)
			? (config as SingleProjectConfig)
			: null;
		pi.sendMessage(
			{
				content: [{
					type: "text",
					text: buildDoctorSuggestionPrompt(remaining, single, fieldInfo),
				}],
			},
			{ triggerTurn: true, deliverAs: "nextTurn" },
		);
	}
}

/** Check if a binary is available on PATH. */
async function checkToolAvailable(
	pi: ExtensionAPI,
	binary: string,
): Promise<boolean> {
	try {
		const result = await pi.exec("which", [binary]);
		return result.code === 0;
	} catch {
		return false;
	}
}

/** Offer to fix fixable checks one by one, with confirmation. Returns fixed ids. */
async function offerFixes(
	fixableChecks: DoctorCheck[],
	client: ForgeGitHubClient | null,
	config: ForgeConfig | null,
	ctx: ExtensionCommandContext,
): Promise<Set<string>> {
	const fixedIds = new Set<string>();
	if (client === null || config === null || "projects" in config) return fixedIds;

	for (const check of fixableChecks) {
		if (check.id === "board-field-id" || check.id === "board-options") {
			const confirmed = await ctx.ui.confirm(
				"forge doctor",
				`${check.description}:\n${check.detail}\n\nFix .forge.toml with current board values?`,
			);
			if (!confirmed) continue;

			const fieldInfo = await fetchStatusField(client, config.projectId);
			if (fieldInfo === null) {
				ctx.ui.notify("forge doctor: cannot read board — fix skipped.", "error");
				continue;
			}

			// Same mapping rules as setup: a collapsed board (Todo/Blocked/
			// In progress/Done) maps several roles to one column. Name-only
			// lookup wrote empty ids there — a "fix" that broke the config.
			const fixed: SingleProjectConfig = {
				...config,
				statusFieldId: fieldInfo.fieldId,
				statusOptions: mapColumns(fieldInfo.options).options,
			};
			writeFileSync(
				join(ctx.cwd, ".forge.toml"),
				serializeForgeToml(fixed),
			);
			fixedIds.add(check.id);
			ctx.ui.notify(`forge doctor: fixed '${check.description}'.`, "info");
		}
	}
	return fixedIds;
}