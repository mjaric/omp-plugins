/**
 * `/forge design …` — pre-spec design sessions over the repo-owned ledger.
 *
 * Mechanical work only (zero LLM): ledger rows, topic notes, the session
 * contract with its `todo init` agenda, and the docs-only gate. The design
 * skill (`.omp/skills/design/SKILL.md`) holds the protocol; the `arch` agent
 * drafts options and ADR proposals.
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import { buildDesignContract } from "../design/agenda";
import { formatAdrScaffoldSummary, scaffoldAdr } from "../design/adr-scaffold";
import { DESIGN_BASELINE_TYPE, readBaseline } from "../design/baseline";
import {
	blockTopic,
	formatBlockSummary,
	formatUnblockSummary,
	unblockTopic,
} from "../design/blockers";
import { checkDocs, formatCheckDocsReport } from "../design/check-docs";
import { decideTopic, formatDecideSummary } from "../design/decide";
import {
	acceptDocument,
	formatDocStatusSummary,
	reviewDocument,
} from "../design/doc-status";
import {
	changedPaths,
	outOfScopeDesignChanges,
	outOfScopeSinceBaseline,
} from "../design/gate";
import { writeHandoff } from "../design/handoff";
import {
	addTopic,
	ensureLedger,
	findTopic,
	formatOpenBlockers,
	formatTopicList,
	LEDGER_PATH,
	nextFocus,
	openBlockers,
	readTopics,
	TOPIC_META_KEYS,
	updateTopic,
	updateTopicMeta,
	type DesignTopic,
} from "../design/ledger";
import { ensureTopicNote, parseOpenQuestions } from "../design/notes";
import { formatReqSummary, recordRequirement } from "../design/req";
import {
	formatNoResumeMessage,
	formatResumeNotice,
	resolveResumeTopic,
	type ResumeSource,
} from "../design/resume";
import { formatStateChange, setTopicState, STATE_STATUSES } from "../design/state";

export const DESIGN_USAGE = [
	"Forge design — pre-spec sessions (one topic per session, docs only)",
	"",
	"  list                        show the topic ledger (docs/design/topics.md)",
	"  new <title>                 add a captured topic (allocates T-NNN)",
	"  req <T-NNN> <REQ-ID> <text> record a requirement definition citing a goal " +
		"(file/reverse index/ledger)",
	"  adr <T-NNN> <title>         scaffold a proposed ADR (file/index/reverse index/ledger)",
	"  start <T-NNN>               emit the design-session contract + todo agenda",
	"  state <T-NNN> <status>      set ledger status (" + STATE_STATUSES.join("|") + ")",
	"  meta <T-NNN> <priority|owner|target> <value>  set a product field " +
		"(-/none clears)",
	"  decide <T-NNN> <ADR-ref>    record human ADR acceptance (status/index/ledger)",
	"  park <T-NNN> [reason]       park the topic (session docs-only gate; to be continued)",
	"  check                       validate headers, goals, REQ ids, glossary, " +
		"slices, ADRs, links, reverse index",
	"  done <T-NNN>                close the topic (session docs-only + docs check gates)",
	"  handoff <T-NNN>             write docs/design/HANDOFF.md " +
		"(session docs-only + docs check gates)",
].join("\n");

function notify(
	ctx: ExtensionCommandContext,
	message: string,
	type: "info" | "warning" | "error" = "info",
): void {
	if (ctx.hasUI) ctx.ui.notify(message, type);
}

/** Route `/forge design <sub> ...`. */
export async function routeDesignCommand(
	args: readonly string[],
	pi: ExtensionAPI,
	ctx: ExtensionCommandContext,
): Promise<void> {
	const [sub = "list", ...rest] = args;
	switch (sub) {
		case "list":
			return cmdList(ctx);
		case "new":
			return cmdNew(rest, ctx);
		case "req":
			return cmdReq(rest, ctx);
		case "adr":
			return cmdAdr(rest, ctx);
		case "review":
			return cmdDocStatus(rest, "review", ctx);
		case "accept":
			return cmdDocStatus(rest, "accept", ctx);
		case "start":
			return cmdStart(rest, pi, ctx);
		case "resume":
			return cmdResume(pi, ctx);
		case "state":
			return cmdState(rest, ctx);
		case "meta":
			return cmdMeta(rest, ctx);
		case "decide":
			return cmdDecide(rest, ctx);
		case "block":
			return cmdBlock(rest, ctx);
		case "unblock":
			return cmdUnblock(rest, ctx);
		case "park":
			return cmdPark(rest, ctx);
		case "check":
			return cmdCheck(ctx);
		case "done":
			return cmdDone(rest, ctx);
		case "handoff":
			return cmdHandoff(rest, ctx);
		case "help":
			notify(ctx, DESIGN_USAGE, "info");
			return;
		default:
			notify(ctx, `forge design: unknown subcommand "${sub}".\n\n${DESIGN_USAGE}`, "warning");
			return;
	}
}

/**
 * Refuse to close/park a session whose working tree gained non-doc changes
 * since the session baseline. Falls back to the whole working tree when no
 * baseline was recorded (session started before the baseline feature, or a
 * command run outside `start`/`resume`).
 */
async function ensureDesignScope(ctx: ExtensionCommandContext): Promise<boolean> {
	const baseline = readBaseline(ctx.sessionManager.getBranch() as readonly unknown[]);
	const current = await changedPaths(ctx.cwd);
	const violations =
		baseline === null
			? outOfScopeDesignChanges(current)
			: outOfScopeSinceBaseline(baseline.paths, current);
	if (violations.length === 0) return true;
	const list = violations.map((path) => `  ${path}`).join("\n");
	const origin =
		baseline === null
			? "Out of scope (whole working tree; no session baseline):"
			: `Out of scope since the session baseline (${baseline.topicId}):`;
	notify(
		ctx,
		[
			"forge design: refusing — a design session only touches files under docs/.",
			origin,
			list,
			"Move the code change to an impl session, then retry.",
		].join("\n"),
		"error",
	);
	return false;
}

/** Refuse to close a session while the deterministic docs check fails. */
function ensureDocsCheck(cwd: string, ctx: ExtensionCommandContext): boolean {
	const report = checkDocs(cwd);
	if (report.ok) return true;
	notify(ctx, formatCheckDocsReport(report), "error");
	return false;
}

async function cmdCheck(ctx: ExtensionCommandContext): Promise<void> {
	const report = checkDocs(ctx.cwd);
	notify(ctx, formatCheckDocsReport(report), report.ok ? "info" : "error");
}

async function cmdList(ctx: ExtensionCommandContext): Promise<void> {
	const ensured = ensureLedger(ctx.cwd);
	const topics = readTopics(ctx.cwd);
	const prefix = ensured.created ? `forge design: created ${LEDGER_PATH}.\n\n` : "";
	notify(ctx, `${prefix}${formatTopicList(topics)}`, "info");
}

async function cmdNew(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const title = args.join(" ").trim();
	if (title.length === 0) {
		notify(ctx, "Usage: /forge design new <title>", "warning");
		return;
	}
	const topic = addTopic(ctx.cwd, title);
	const message = [
		`forge design: ${topic.id} added — ${topic.title} (captured).`,
		`Start it with /forge design start ${topic.id}.`,
	].join("\n");
	notify(ctx, message, "info");
}

async function cmdReq(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const rawId = args[0] ?? "";
	const reqId = args[1] ?? "";
	const statement = args.slice(2).join(" ").trim();
	if (rawId.length === 0 || reqId.length === 0 || statement.length === 0) {
		notify(
			ctx,
			"Usage: /forge design req <T-NNN> <REQ-ID> <statement...>",
			"warning",
		);
		return;
	}
	try {
		const result = recordRequirement(ctx.cwd, rawId, reqId, statement);
		notify(ctx, formatReqSummary(result), "info");
	} catch (error) {
		notifyCaught(ctx, error);
	}
}

async function cmdAdr(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const rawId = args[0] ?? "";
	const title = args.slice(1).join(" ").trim();
	if (rawId.length === 0 || title.length === 0) {
		notify(ctx, "Usage: /forge design adr <T-NNN> <title...>", "warning");
		return;
	}
	try {
		const result = scaffoldAdr(ctx.cwd, rawId, title);
		notify(ctx, formatAdrScaffoldSummary(result), "info");
	} catch (error) {
		notifyCaught(ctx, error);
	}
}

async function cmdDocStatus(
	args: readonly string[],
	action: "review" | "accept",
	ctx: ExtensionCommandContext,
): Promise<void> {
	const rawPath = args[0] ?? "";
	if (rawPath.length === 0) {
		notify(ctx, `Usage: /forge design ${action} <path>`, "warning");
		return;
	}
	try {
		const result =
			action === "review"
				? reviewDocument(ctx.cwd, rawPath)
				: acceptDocument(ctx.cwd, rawPath);
		notify(ctx, formatDocStatusSummary(result), "info");
	} catch (error) {
		notifyCaught(ctx, error);
	}
}

async function cmdBlock(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const rawId = args[0] ?? "";
	const rawBlocker = args[1] ?? "";
	if (rawId.length === 0 || rawBlocker.length === 0) {
		notify(ctx, "Usage: /forge design block <T-NNN> <blocker-id>", "warning");
		return;
	}
	try {
		notify(ctx, formatBlockSummary(blockTopic(ctx.cwd, rawId, rawBlocker)), "info");
	} catch (error) {
		notifyCaught(ctx, error);
	}
}

async function cmdUnblock(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const rawId = args[0] ?? "";
	if (rawId.length === 0) {
		notify(ctx, "Usage: /forge design unblock <T-NNN> [blocker-id]", "warning");
		return;
	}
	try {
		notify(ctx, formatUnblockSummary(unblockTopic(ctx.cwd, rawId, args[1])), "info");
	} catch (error) {
		notifyCaught(ctx, error);
	}
}

async function cmdStart(
	args: readonly string[],
	pi: ExtensionAPI,
	ctx: ExtensionCommandContext,
): Promise<void> {
	const rawId = args[0] ?? "";
	if (rawId.length === 0) {
		notify(ctx, "Usage: /forge design start <T-NNN>", "warning");
		return;
	}
	const topics = readTopics(ctx.cwd);
	const topic = findTopic(topics, rawId);
	if (topic === undefined) {
		notify(ctx, `forge design: unknown topic "${rawId}". Run /forge design list.`, "error");
		return;
	}
	await startTopic(topic, topics, pi, ctx);
}

async function cmdResume(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<void> {
	const topics = readTopics(ctx.cwd);
	const candidate = resolveResumeTopic(ctx.cwd, topics);
	if (candidate.topic === undefined || candidate.source === "none") {
		notify(ctx, formatNoResumeMessage(), "info");
		return;
	}
	await startTopic(candidate.topic, topics, pi, ctx, candidate.source);
}

async function startTopic(
	topic: DesignTopic,
	topics: readonly DesignTopic[],
	pi: ExtensionAPI,
	ctx: ExtensionCommandContext,
	resumedFrom?: Exclude<ResumeSource, "none">,
): Promise<void> {
	if (topic.status === "done") {
		const doneMessage = `forge design: ${topic.id} is done — add a new topic with /forge design new.`;
		notify(ctx, doneMessage, "warning");
		return;
	}
	const blockers = openBlockers(topic, topics);
	if (blockers.length > 0) {
		const listed = formatOpenBlockers(blockers);
		notify(
			ctx,
			[
				`forge design: ${topic.id} is blocked — resolve its blockers first:`,
				`  ${listed}`,
				"Complete each blocker with /forge design done <T-NNN>, or remove it with",
				"/forge design unblock <T-NNN> <blocker-id>.",
			].join("\n"),
			"error",
		);
		return;
	}
	if (resumedFrom !== undefined) {
		notify(ctx, formatResumeNotice(topic.id, resumedFrom), "info");
	}
	const baselinePaths = await changedPaths(ctx.cwd);
	const note = ensureTopicNote(ctx.cwd, topic);
	const links = topic.links.includes(note.path) ? topic.links : [...topic.links, note.path];
	const reopenable = topic.status === "captured" || topic.status === "parked";
	const status = reopenable ? "refining" : topic.status;
	const updated = updateTopic(ctx.cwd, topic.id, { status, links });
	if (updated === null) return;
	pi.appendEntry(DESIGN_BASELINE_TYPE, { topicId: updated.id, paths: baselinePaths });
	const questions = parseOpenQuestions(note.content);
	const contract = buildDesignContract({ topic: updated, notePath: note.path, questions });
	pi.sendMessage(
		{ content: [{ type: "text", text: contract }] },
		{ triggerTurn: true, deliverAs: "nextTurn" },
	);
	const created = note.created ? ` Created ${note.path}.` : "";
	notify(
		ctx,
		`forge design: started ${updated.id} — contract emitted with the todo agenda.${created}`,
		"info",
	);
}

async function cmdState(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const rawId = args[0] ?? "";
	const rawStatus = args[1] ?? "";
	if (rawId.length === 0 || rawStatus.length === 0) {
		notify(
			ctx,
			`Usage: /forge design state <T-NNN> <status>\nStatuses: ${STATE_STATUSES.join(", ")} (close with /forge design done).`,
			"warning",
		);
		return;
	}
	try {
		const change = setTopicState(ctx.cwd, rawId, rawStatus);
		notify(ctx, `forge design: ${formatStateChange(change)}`, "info");
	} catch (error) {
		notifyCaught(ctx, error);
	}
}

async function cmdMeta(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const rawId = args[0] ?? "";
	const rawKey = args[1] ?? "";
	if (rawId.length === 0 || rawKey.length === 0) {
		notify(
			ctx,
			`Usage: /forge design meta <T-NNN> <${TOPIC_META_KEYS.join("|")}> <value...>` +
				"\nUse `-` or `none` to clear a field.",
			"warning",
		);
		return;
	}
	try {
		const result = updateTopicMeta(ctx.cwd, rawId, rawKey, args.slice(2).join(" "));
		const summary =
			result.value.length > 0
				? `${result.topic.id} ${result.key} = ${result.value}`
				: `${result.topic.id} ${result.key} cleared`;
		notify(ctx, `forge design: ${summary}.`, "info");
	} catch (error) {
		notifyCaught(ctx, error);
	}
}

async function cmdDecide(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const rawId = args[0] ?? "";
	const adrRef = args.slice(1).join(" ").trim();
	if (rawId.length === 0 || adrRef.length === 0) {
		notify(
			ctx,
			[
				"Usage: /forge design decide <T-NNN> <ADR-ref>",
				"ADR-ref: NNNN, ADR-NNNN, NNNN-slug.md, or docs/adr/NNNN-slug.md.",
				"Human-invoked only: run after the user explicitly accepts the decision.",
			].join("\n"),
			"warning",
		);
		return;
	}
	try {
		const result = decideTopic(ctx.cwd, rawId, adrRef);
		notify(ctx, formatDecideSummary(result), "info");
	} catch (error) {
		notifyCaught(ctx, error);
	}
}

function notifyCaught(ctx: ExtensionCommandContext, error: unknown): void {
	const message = error instanceof Error ? error.message : String(error);
	notify(ctx, `forge design: ${message}`, "error");
}

function noNextMessage(topics: readonly DesignTopic[], fallback: string): string {
	if (topics.some((topic) => topic.status !== "done")) {
		return "No unblocked open topic — resolve the blockers first.";
	}
	return fallback;
}

async function cmdPark(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const rawId = args[0] ?? "";
	if (rawId.length === 0) {
		notify(ctx, "Usage: /forge design park <T-NNN> [reason]", "warning");
		return;
	}
	const existing = findTopic(readTopics(ctx.cwd), rawId);
	if (existing === undefined) {
		notify(ctx, `forge design: unknown topic "${rawId}".`, "error");
		return;
	}
	if (!(await ensureDesignScope(ctx))) return;
	const reason = args.slice(1).join(" ").trim();
	const nextStep =
		reason.length > 0 ? reason : existing.nextStep.length > 0 ? existing.nextStep : "to be continued";
	const updated = updateTopic(ctx.cwd, existing.id, { status: "parked", nextStep });
	if (updated === null) return;
	notify(ctx, `forge design: ${updated.id} parked — next: ${updated.nextStep}`, "info");
}

async function cmdDone(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const rawId = args[0] ?? "";
	if (rawId.length === 0) {
		notify(ctx, "Usage: /forge design done <T-NNN>", "warning");
		return;
	}
	const topic = findTopic(readTopics(ctx.cwd), rawId);
	if (topic === undefined) {
		notify(ctx, `forge design: unknown topic "${rawId}".`, "error");
		return;
	}
	if (!(await ensureDesignScope(ctx))) return;
	if (!ensureDocsCheck(ctx.cwd, ctx)) return;
	const updated = updateTopic(ctx.cwd, topic.id, { status: "done" });
	if (updated === null) return;
	const topicsAfter = readTopics(ctx.cwd);
	const next = nextFocus(topicsAfter, updated.id);
	const nextLine =
		next === undefined
			? noNextMessage(topicsAfter, "No open topic left — add one with /forge design new <title>.")
			: `Next: /forge design start ${next.id} — ${next.title}`;
	notify(ctx, `forge design: ${updated.id} done.\n${nextLine}`, "info");
}

async function cmdHandoff(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const rawId = args[0] ?? "";
	if (rawId.length === 0) {
		notify(ctx, "Usage: /forge design handoff <T-NNN>", "warning");
		return;
	}
	const topics = readTopics(ctx.cwd);
	const topic = findTopic(topics, rawId);
	if (topic === undefined) {
		notify(ctx, `forge design: unknown topic "${rawId}".`, "error");
		return;
	}
	if (!(await ensureDesignScope(ctx))) return;
	if (!ensureDocsCheck(ctx.cwd, ctx)) return;
	const { path, next } = writeHandoff(ctx.cwd, topic, topics);
	const nextLine =
		next === undefined
			? noNextMessage(topics, "No open topic — add one with /forge design new <title>.")
			: `Next session: /new, then /forge design start ${next.id} — ${next.title}`;
	notify(
		ctx,
		`forge design: wrote ${path}.\n${nextLine}\nNever start a second topic in this session.`,
		"info",
	);
}
