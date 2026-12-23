/**
 * `/forge` slash command — routes subcommands.
 *
 *   board     — render board table grouped by Status
 *   plan      — query-only round plan: dispatchable / blocked / reviewable / milestones
 *   trace     — REQ ↔ issue ↔ named-test traceability across the board
 *   decompose — LLM: create issues from spec slice
 *   dispatch  — verify blockers + move card + emit orchestrator worker contract
 *   review    — emit orchestrator reviewer contract (slow-role reviewer)
 *   decide    — record decision, close issue, report unblocked
 *   round     — sync board: promote unblocked → Ready, merged → Done
 *   promote   — find unblocked + acceptance-complete → move to Ready
 *   status    — one-liner per project (multi-repo)
 *   design    — pre-spec design sessions over the docs/design ledger
 *   thinking-report — [v2] analyze thinking-level telemetry (requires self_improvement)
 *   retrospect      — [v2] milestone retrospective from GitHub + session history (requires self_improvement)
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import { renderBoard, type BoardRenderer } from "./board-render";
import { getForgeArgumentCompletions } from "./forge-completions";
import { fetchStatusField, getBoardState, type StatusFieldInfo } from "../github/board";
import { getGitHubClient, type ForgeGitHubClient } from "../github/client";
import { getIssueDetail, getIssueTitleAndBody } from "../github/issue";
import { getOriginRemote, normalizeRepoId } from "../config/git-remote";
import {
	discoverProjectsForRepo,
	fetchProjectOwner,
	type DiscoveredProject,
} from "../github/projects";
import type { SingleProjectConfig, ForgeConfig } from "../config/forge-toml";
import { buildForgePlan, buildRoundContract, formatForgePlan } from "../loop/plan";
import {
	buildTrace,
	collectDefinedRequirements,
	formatTrace,
	type TraceIssueInput,
} from "../loop/trace";
import { buildSplitContract } from "../loop/split";
import { buildChangelog, formatChangelog } from "../loop/changelog";
import { formatOverviewLine } from "../loop/overview";
import { screenContent } from "../security/content-gate";
import { askFromContext } from "../security/ask";
import { resolveForge, resolveProjectConfig } from "../loop/resolve";
import { decideIssue, dispatchAndEmit, reviewAndEmit } from "./actions";
import { openKanban } from "./kanban-command";
import type { WorkerInfo } from "./kanban-model";
import { syncBoard, formatSyncReport } from "../loop/round";
import { installSkillTemplates, formatSkillInstallReport } from "../loop/install-skills";
import { installAgentTemplates, formatAgentInstallReport, implementerAgent } from "../loop/install-agents";
import {
	applyDrift,
	findDrift,
	formatDriftList,
	type DriftFile,
} from "../loop/template-refresh";
import {
	formatMilestoneGuidance,
	guideSliceNames,
	offerLabelBootstrap,
} from "../loop/bootstrap";
import { cmdGuide } from "./guide";
import { routeDesignCommand } from "./design-command";
import { ensureLedger } from "../design/ledger";
import { checkDecomposeReadiness } from "../design/readiness";
import { formatDocsScaffoldReport, installDocsScaffold } from "../loop/install-docs-scaffold";
import { buildSetupConfig, describeSetup, detectGate, mapColumns } from "../config/setup-config";
import { writeFileSync } from "node:fs";
import {
	collectProjectTelemetry,
	extractTelemetryEntries,
	analyzeTelemetry,
	formatTelemetryReport,
} from "../telemetry/telemetry";
import { generateRetrospect, type RetrospectInput } from "../retrospect/retrospect";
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

export const USAGE = [
	"Forge — SDLC loop (run /forge with nothing for the interactive board)",
	"",
	"Setup & health   setup · doctor [fix] · guide",
	"One round        run  (sync + plan, then hand the round to the orchestrator)",
	"Refresh assets   update  (add missing assets; drifted files refresh on your say-so)",
	"Inspect          plan · board [filter] · overview · trace · changelog [--milestone N|title]",
	"Act              sync · decide <N> <text>",
	"Author           decompose <slice> · split <issue> [hint]",
	"Design           design [list|new|req|adr|review|accept|start|resume|state|meta|decide|block|unblock|park|check|done|handoff]  (pre-spec, docs only; prompts missing args in UI)",
	"Hand off         dispatch <N> · review <N>",
	"Opt-in           retrospect [--milestone N] · thinking-report",
	"",
	"Aliases: round = sync · status = overview",
].join("\n");

const KNOWN_SUBCOMMANDS = new Set([
	"setup", "update", "board", "plan", "run", "trace", "decompose", "split", "dispatch",
	"review", "decide", "sync", "overview", "changelog", "guide", "design",
	"thinking-report", "retrospect", "doctor",
	// Renamed; still accepted for one release.
	"round", "status",
	// Folded into sync; kept only to explain the change.
	"promote",
]);

/** True when `/forge <sub>` is routed (aliases included). */
export function isKnownSubcommand(sub: string): boolean {
	return KNOWN_SUBCOMMANDS.has(sub);
}

/** Register the /forge command. */
export function registerForgeCommand(
	pi: ExtensionAPI,
	workers: Map<number, WorkerInfo> = new Map(),
): void {
	pi.registerCommand("forge", {
		description: "Forge: spec-driven SDLC loop (board, sync, dispatch, review)",
		getArgumentCompletions: getForgeArgumentCompletions,
		async handler(args, ctx) {
			const { sub, args: subArgs } = parseArgs(args);
			if (sub.length === 0) {
				try {
					await openKanban(pi, ctx, workers);
				} catch (e) {
					const msg = e instanceof Error ? e.message : String(e);
					if (ctx.hasUI) ctx.ui.notify(`/forge failed: ${msg}`, "error");
				}
				return;
			}
			if (!isKnownSubcommand(sub)) {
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
		case "trace":     return cmdTrace(ctx);
		case "run":       return cmdRun(pi, ctx);
		case "update":    return cmdUpdate(ctx);
		case "setup":     return cmdSetup(args, ctx);
		case "promote":
			if (ctx.hasUI) ctx.ui.notify("forge: promote is part of /forge sync — sync promotes unblocked issues.", "info");
			return Promise.resolve();
		case "decide":    return cmdDecide(args, ctx);
		case "dispatch":  return cmdDispatch(args, pi, ctx);
		case "sync":      return cmdRound(ctx);
		case "round":
			if (ctx.hasUI) ctx.ui.notify("forge: round was renamed to sync.", "info");
			return cmdRound(ctx);
		case "decompose": return cmdDecompose(args, pi, ctx);
		case "split":     return cmdSplit(args, pi, ctx);
		case "review":    return cmdReview(args, pi, ctx);
		case "overview":         return cmdStatus(ctx);
		case "changelog":        return cmdChangelog(args, ctx);
		case "status":
			if (ctx.hasUI) ctx.ui.notify("forge: status was renamed to overview.", "info");
			return cmdStatus(ctx);
		case "thinking-report":  return cmdThinkingReport(ctx);
		case "retrospect":       return cmdRetrospect(args, pi, ctx);
		case "doctor":           return cmdDoctor(args, pi, ctx);
		case "guide":            return cmdGuide(ctx);
		case "design":           return routeDesignCommand(args, pi, ctx);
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

// --- /forge run (sync + plan, then the orchestrator contract) ---

/** Max concurrent workers a round may dispatch. */
const MAX_WORKERS = 4;

async function cmdRun(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<void> {
	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const { client, config } = resolved;

	const report = await syncBoard(client, config, ctx.cwd);
	const plan = await buildForgePlan(client, config);
	if (ctx.hasUI) {
		ctx.ui.notify(formatSyncReport(report), "info");
	}
	pi.sendMessage(
		{ content: [{ type: "text", text: buildRoundContract(plan, MAX_WORKERS, implementerAgent(ctx.cwd, [])) }] },
		{ triggerTurn: true, deliverAs: "nextTurn" },
	);
	if (ctx.hasUI) {
		ctx.ui.notify(
			`forge run: ${plan.dispatchable.length} dispatchable, ${plan.reviewable.length + plan.rework.length} to review — round handed to the orchestrator.`,
			"info",
		);
	}
}

// --- /forge update (install missing assets; offer refresh for drifted ones) ---

async function cmdUpdate(ctx: ExtensionCommandContext): Promise<void> {
	const config = requireConfig(ctx);
	if (config === null) return;

	const templatesRoot = join(import.meta.dirname, "..", "..", "templates");
	const skills = installSkillTemplates(templatesRoot, ctx.cwd);
	const agents = installAgentTemplates(templatesRoot, ctx.cwd);
	const docs = installDocsScaffold(templatesRoot, ctx.cwd);
	const ledger = ensureLedger(ctx.cwd);
	const drift = findDrift(templatesRoot, ctx.cwd);
	if (ctx.hasUI) {
		ctx.ui.notify(formatSkillInstallReport(skills), "info");
		ctx.ui.notify(formatAgentInstallReport(agents), "info");
		ctx.ui.notify(formatDocsScaffoldReport(docs), "info");
		if (ledger.created) ctx.ui.notify(`forge update: created ${ledger.path}.`, "info");
		if (drift.length === 0) {
			ctx.ui.notify("forge update: installed files match the templates.", "info");
		} else {
			await refreshDrift(ctx, drift);
		}
	}

	const client = getGitHubClient();
	if (client === null) {
		if (ctx.hasUI) {
			ctx.ui.notify(
				"forge update: GitHub auth not found — skipped label bootstrap (`gh auth login` or GH_TOKEN).",
				"info",
			);
		}
	} else {
		await offerLabelBootstrap(client, config, ctx, "forge update");
	}
	ctx.ui.notify(
		formatMilestoneGuidance(config.repo, guideSliceNames(ctx.cwd)),
		"info",
	);
}

async function refreshDrift(
	ctx: ExtensionCommandContext,
	drift: readonly DriftFile[],
): Promise<void> {
	ctx.ui.notify(formatDriftList(drift), "info");
	const refreshed: string[] = [];
	for (const file of drift) {
		const question = `${file.asset} — take the plugin template?`;
		const detail =
			"Your project copy is edited and wins by default. Overwrite it with the new template?";
		if (await ctx.ui.confirm(question, detail)) {
			applyDrift(file);
			refreshed.push(file.asset);
		}
	}
	if (refreshed.length > 0) {
		ctx.ui.notify(`forge update: refreshed from templates: ${refreshed.join(", ")}.`, "info");
	} else {
		ctx.ui.notify("forge update: kept all project copies.", "info");
	}
}

// --- /forge plan (query-only; feeds the sdlc skill) ---

async function cmdPlan(ctx: ExtensionCommandContext): Promise<void> {
	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const { client, config } = resolved;

	const plan = await buildForgePlan(client, config);
	if (ctx.hasUI) ctx.ui.notify(formatForgePlan(plan), "info");
}

// --- /forge trace (REQ ↔ issue ↔ named test; zero LLM) ---

async function cmdTrace(ctx: ExtensionCommandContext): Promise<void> {
	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const { client, config } = resolved;

	const state = await getBoardState(client, config);
	const issues: TraceIssueInput[] = [];
	for (const item of state.items) {
		let fetched: { title: string; body: string };
		try {
			fetched = await getIssueTitleAndBody(client, config.repo, item.issueNumber);
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new Error(`issue #${item.issueNumber}: ${reason}`);
		}
		issues.push({
			number: item.issueNumber,
			title: fetched.title,
			body: fetched.body,
			status: item.status,
		});
	}

	const defined = collectDefinedRequirements(ctx.cwd);
	const report = buildTrace(issues, defined);
	if (ctx.hasUI) ctx.ui.notify(formatTrace(report, config.repo), "info");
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

	const result = await decideIssue(client, config, issueNum, decisionText);
	if (ctx.hasUI) ctx.ui.notify(result.message, "info");
}

// --- /forge dispatch <N> (TS verify + orchestrator worker contract) ---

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

	const result = await dispatchAndEmit(pi, ctx, client, config, issueNum);
	if (ctx.hasUI) ctx.ui.notify(result.message, result.ok ? "info" : "warning");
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

// --- /forge review <N> (orchestrator reviewer contract, slow role) ---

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

	const result = await reviewAndEmit(pi, ctx, client, config, num);
	if (ctx.hasUI) ctx.ui.notify(result.message, "info");
}

// --- /forge split <issue> [hint] (one oversized issue → reviewable children) ---

async function cmdSplit(
	args: string[], pi: ExtensionAPI, ctx: ExtensionCommandContext,
): Promise<void> {
	if (args.length < 1) {
		if (ctx.hasUI) ctx.ui.notify("Usage: /forge split <issue-number> [hint]", "warning");
		return;
	}
	const issueNum = parseInt(args[0] ?? "", 10);
	if (Number.isNaN(issueNum)) {
		if (ctx.hasUI) ctx.ui.notify("forge split: invalid issue number.", "error");
		return;
	}

	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const { client, config } = resolved;

	const detail = await getIssueDetail(client, config.repo, issueNum);
	const issue = await getIssueTitleAndBody(client, config.repo, issueNum);
	const screening = await screenContent(
		issue.body,
		askFromContext(ctx, (m) => pi.logger.warn(`[forge] ${m}`)),
	);
	if (!screening.ok) {
		if (ctx.hasUI) ctx.ui.notify(`forge split: #${issueNum} was not split: ${screening.reason}.`, "warning");
		return;
	}

	const state = await getBoardState(client, config);
	const item = state.items.find((candidate) => candidate.issueNumber === issueNum);
	const contract = buildSplitContract(
		{
			number: issueNum,
			title: issue.title,
			body: issue.body,
			labels: detail.labels,
			milestone: item?.milestone ?? null,
		},
		config,
		args.slice(1).join(" "),
	);

	pi.sendMessage(
		{ content: [{ type: "text", text: contract }] },
		{ triggerTurn: true, deliverAs: "nextTurn" },
	);
	if (ctx.hasUI) {
		ctx.ui.notify(`forge split: split contract for #${issueNum} emitted — main agent creates the children.`, "info");
	}
}

// --- /forge decompose <slice> (LLM) ---

async function cmdDecompose(
	args: string[], pi: ExtensionAPI, ctx: ExtensionCommandContext,
): Promise<void> {
	if (args.length < 1) {
		if (ctx.hasUI) ctx.ui.notify("Usage: /forge decompose <T-NNN|title-slug>", "warning");
		return;
	}

	const slice = args[0] ?? "";
	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const config = resolved.config;

	const gate = checkDecomposeReadiness(ctx.cwd, slice);
	if (!gate.ok) {
		const lines = [
			`forge decompose: not ready — Slice ${slice} cannot be decomposed yet.`,
			...gate.errors.map((error) => `  ${error}`),
			"Run /forge design check, then retry /forge decompose <T-NNN>.",
		];
		if (ctx.hasUI) ctx.ui.notify(lines.join("\n"), "error");
		return;
	}

	const specIndex = config.specIndex ?? "docs/AGENTS.md";
	const specPrefix = config.specIdPrefix ?? "REQ";
	const gateText = config.gate.length > 0 ? config.gate.join(", ") : "(none configured)";

	const prompt = [
		`Decompose Slice ${slice} from the spec into GitHub issues on ${config.repo}.`,
		"",
		`Read the slice scope from your implementation guide and the spec reverse-index at \`${specIndex}\`.`,
		"Only documents with frontmatter `status: accepted` are normative for this slice; " +
			"`draft`/`review`/`proposed` documents are pending decisions and must be ignored " +
			"(not turned into acceptance criteria).",
		"",
		"Plan the issues, then create ALL of them through the `forge_create_issues` tool — " +
			"do NOT use ad-hoc `gh issue create` calls.",
		"The tool validates the plan, renders the `.github/ISSUE_TEMPLATE/implementation-task.md` " +
			"body, applies labels `impl` + `slice-<slice>` (bootstrap them with `/forge update` " +
			"if missing), wires `Blocked by #N` from `dependsOn`, and appends the `.forge.toml` gate lines.",
		"Structured plan fields:",
		"- `slice`: the Slice cell from your implementation guide row (not the T-NNN argument)",
		"- `milestone`: `Slice N — <title>` matching the slice (must already exist)",
		"- `issues`: each with `title`, `scope`, `specReferences` (REQ ids and/or repo-relative " +
			"`docs/adr/*.md` paths), `acceptance` (one `{ reqId, test }` entry per `" +
			specPrefix +
			"-*` REQ id with the named test that verifies it), and `dependsOn` " +
			"(earlier issue indexes only, 0-based; omit for root issues)",
		`- Complete acceptance criteria: one named test per \`${specPrefix}-*\` plus the gate: ${gateText}`,
		"- No workers, no code, nothing promoted to Ready.",
		"Report: issue numbers, dependency graph, root issues.",
	].join("\n");

	pi.sendMessage(
		{ content: [{ type: "text", text: prompt }] },
		{ triggerTurn: true, deliverAs: "nextTurn" },
	);
	if (ctx.hasUI) {
		const ignored =
			gate.ignored.length === 0
				? ""
				: "\nIgnored non-accepted documents (pending decisions):\n" +
					gate.ignored.map((entry) => `  - ${entry}`).join("\n");
		ctx.ui.notify(
			`forge decompose: emitted decompose prompt for Slice ${slice}.${ignored}`,
			"info",
		);
	}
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
	const agentReport = installAgentTemplates(templatesRoot, cwd);
	const docsReport = installDocsScaffold(templatesRoot, cwd);
	const ledger = ensureLedger(cwd);

	if (ctx.hasUI) {
		ctx.ui.notify(
			`forge setup: wrote .forge.toml (project: ${selectedProject.title}, stack: ${stack}).`,
			"info",
		);
		for (const note of describeSetup(config, stack)) {
			ctx.ui.notify(`forge setup: ${note}`, "warning");
		}
		ctx.ui.notify(formatSkillInstallReport(skillReport), "info");
		ctx.ui.notify(formatAgentInstallReport(agentReport), "info");
		ctx.ui.notify(formatDocsScaffoldReport(docsReport), "info");
		if (ledger.created) ctx.ui.notify(`forge setup: created ${ledger.path}.`, "info");
	}

	// Offer board normalization: add the columns roles lack, or print how to
	// do it manually. Declining leaves the board untouched (it may be shared).
	const written = parseForgeToml(config.toml) as SingleProjectConfig;
	await offerLabelBootstrap(client, written, ctx, "forge setup");
	if (ctx.hasUI) {
		ctx.ui.notify(
			formatMilestoneGuidance(written.repo, guideSliceNames(cwd)),
			"info",
		);
	}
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
			lines.push(formatOverviewLine(project.repo, state.items));
		}
		if (ctx.hasUI) ctx.ui.notify(lines.join("\n"), "info");
		return;
	}

	const state = await getBoardState(client, config);
	if (ctx.hasUI) {
		ctx.ui.notify(formatOverviewLine(config.repo, state.items), "info");
	}
}

// --- /forge changelog [--milestone N|title] ---

function extractMilestoneText(args: readonly string[]): string | undefined {
	for (let index = 0; index < args.length; index++) {
		const arg = args[index] ?? "";
		if (arg === "--milestone") {
			const value = args.slice(index + 1).join(" ").trim();
			return value.length > 0 ? value : undefined;
		}
		if (arg.startsWith("--milestone=")) {
			const value = arg.slice("--milestone=".length).trim();
			return value.length > 0 ? value : undefined;
		}
	}
	return undefined;
}

async function cmdChangelog(args: string[], ctx: ExtensionCommandContext): Promise<void> {
	const resolved = requireForge(ctx);
	if (resolved === null) return;
	const { client, config } = resolved;
	const milestone = extractMilestoneText(args);
	const state = await getBoardState(client, config);
	const markdown = buildChangelog(
		state.items,
		milestone === undefined ? {} : { milestone },
	);
	const options = milestone === undefined
		? { repo: config.repo }
		: { milestone, repo: config.repo };
	if (ctx.hasUI) ctx.ui.notify(formatChangelog(markdown, options), "info");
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
	let sessionDir: string | undefined;
	let sessionFile: string | undefined;
	try {
		sessionDir = ctx.sessionManager.getSessionDir();
		sessionFile = ctx.sessionManager.getSessionFile();
	} catch {
		// Path resolution unavailable — collectProjectTelemetry falls back to the live branch.
	}
	const telemetry = await collectProjectTelemetry({
		sessionDir,
		currentSessionFile: sessionFile,
		currentBranch: branch as never,
	});

	const input: RetrospectInput = {
		telemetryEntries: telemetry.entries,
		telemetrySource: telemetry.source,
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

/** Extract `--milestone N` or `--milestone=N` from args. */
export function extractMilestoneFlag(args: readonly string[]): number | undefined {
	for (let index = 0; index < args.length; index++) {
		const arg = args[index] ?? "";
		let raw: string | undefined;
		if (arg === "--milestone") {
			raw = args[index + 1];
		} else if (arg.startsWith("--milestone=")) {
			raw = arg.slice("--milestone=".length);
		}
		if (raw === undefined) continue;
		const value = raw.trim();
		if (value.length === 0) return undefined;
		const num = Number(value);
		return Number.isNaN(num) ? undefined : num;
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