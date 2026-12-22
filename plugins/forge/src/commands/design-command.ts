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
	isTopicMetaKey,
	LEDGER_PATH,
	nextFocus,
	openBlockers,
	readTopics,
	TOPIC_META_KEYS,
	updateTopic,
	updateTopicMeta,
	type DesignTopic,
	type TopicMetaKey,
} from "../design/ledger";
import { ensureTopicNote, parseOpenQuestions } from "../design/notes";
import { formatReqSummary, nextReqId, recordRequirement } from "../design/req";
import {
	formatNoResumeMessage,
	formatResumeNotice,
	resolveResumeTopic,
	type ResumeSource,
} from "../design/resume";
import { formatStateChange, setTopicState, STATE_STATUSES } from "../design/state";
import {
	commandPromptUi,
	openTopics,
	pickAdr,
	pickContentDoc,
	pickTopic,
	promptSelect,
	promptText,
	type PromptUi,
} from "./design-prompts";

export const DESIGN_USAGE = [
	"Forge design — pre-spec sessions (one topic per session, docs only)",
	"",
	"  list                        show the topic ledger (docs/design/topics.md)",
	"  new [title]                 add a captured topic (allocates T-NNN; prompts in UI)",
	"  req <T-NNN> <REQ-ID|DOMAIN> <text>  record a requirement definition citing a goal " +
		"(DOMAIN auto-allocates REQ-<DOMAIN>-NNN; file/reverse index/ledger)",
	"  adr <T-NNN> <title>         scaffold a proposed ADR (file/index/reverse index/ledger)",
	"  review <path>               set a content doc to review (draft -> review)",
	"  accept <path>               human: accept a reviewed content doc (review -> accepted)",
	"  start <T-NNN>               emit the design-session contract + todo agenda",
	"  resume                      start the next focus from HANDOFF.md or next topic",
	"  state <T-NNN> <status>      set ledger status (" + STATE_STATUSES.join("|") + ")",
	"  meta <T-NNN> <priority|owner|target> <value>  set a product field " +
		"(-/none clears)",
	"  decide <T-NNN> <ADR-ref>    record human ADR acceptance (status/index/ledger)",
	"  block <T-NNN> <blocker-id>  add a blocker topic",
	"  unblock <T-NNN> [blocker-id]  remove one blocker, or clear all",
	"  park <T-NNN> [reason]       park the topic (session docs-only gate; to be continued)",
	"  check                       validate headers, goals, REQ ids, glossary, " +
		"slices, ADRs, links, reverse index; duplicate T-NNN/REQ/ADR ids",
	"  done <T-NNN>                close the topic (session docs-only + docs check gates)",
	"  handoff <T-NNN>             write docs/design/HANDOFF.md " +
		"(session docs-only + docs check gates)",
	"",
	"Missing arguments prompt interactively when UI is available; cancelling changes nothing.",
	"Ids allocate max+1 in TypeScript (T-NNN, REQ-<DOMAIN>-NNN, ADR-NNNN); check flags duplicates.",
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

type TopicMetaValues = Partial<Record<TopicMetaKey, string>>;

const TOPIC_META_PLACEHOLDERS: Record<TopicMetaKey, string> = {
	priority: "P1 (leave empty to skip)",
	owner: "Owner (leave empty to skip)",
	target: "2026-01-31 (leave empty to skip)",
};

async function promptTopicMeta(ui: PromptUi): Promise<TopicMetaValues | undefined> {
	const values: TopicMetaValues = {};
	for (const key of TOPIC_META_KEYS) {
		const value = await promptText(ui, `Optional ${key}:`, TOPIC_META_PLACEHOLDERS[key]);
		if (value === undefined) return undefined;
		if (value.length > 0) values[key] = value;
	}
	return values;
}

async function cmdNew(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	let title = args.join(" ").trim();
	let meta: TopicMetaValues = {};
	if (title.length === 0) {
		if (!ctx.hasUI) {
			notify(ctx, "Usage: /forge design new <title>", "warning");
			return;
		}
		const ui = commandPromptUi(ctx);
		const entered = await promptText(ui, "Design topic title:", "Short outcome-oriented title");
		if (entered === undefined) return;
		title = entered;
		if (title.length === 0) {
			notify(ctx, "forge design: topic title is empty — nothing added.", "warning");
			return;
		}
		const prompted = await promptTopicMeta(ui);
		if (prompted === undefined) return;
		meta = prompted;
	}
	const topic = addTopic(ctx.cwd, title);
	for (const key of TOPIC_META_KEYS) {
		const value = meta[key];
		if (value !== undefined && value.length > 0) {
			updateTopicMeta(ctx.cwd, topic.id, key, value);
		}
	}
	const message = [
		`forge design: ${topic.id} added — ${topic.title} (captured).`,
		`Start it with /forge design start ${topic.id}.`,
	].join("\n");
	notify(ctx, message, "info");
}

async function resolveReqArgs(
	args: readonly string[],
	ctx: ExtensionCommandContext,
): Promise<{ topicId: string; idArg: string; statement: string } | undefined> {
	let topicId = args[0] ?? "";
	let idArg = args[1] ?? "";
	let statement = args.slice(2).join(" ").trim();
	if (topicId.length > 0 && idArg.length > 0 && statement.length > 0) {
		return { topicId, idArg, statement };
	}
	if (!ctx.hasUI) {
		notify(
			ctx,
			"Usage: /forge design req <T-NNN> <REQ-ID|DOMAIN> <statement...>",
			"warning",
		);
		return undefined;
	}
	const ui = commandPromptUi(ctx);
	if (topicId.length === 0) {
		const picked = await pickTopic(
			ui,
			readTopics(ctx.cwd),
			"Select the topic for this requirement",
		);
		if (picked === undefined) return undefined;
		topicId = picked;
	}
	if (idArg.length === 0) {
		const entered = await promptText(ui, "Requirement domain (e.g. UI):", "UI");
		if (entered === undefined) return undefined;
		if (entered.length === 0) {
			notify(ctx, "forge design: requirement domain is empty.", "warning");
			return undefined;
		}
		idArg = entered;
	}
	if (statement.length === 0) {
		const entered = await promptText(
			ui,
			"Requirement statement:",
			"The <system> MUST ... (G1)",
		);
		if (entered === undefined) return undefined;
		if (entered.length === 0) {
			notify(ctx, "forge design: requirement statement is empty.", "warning");
			return undefined;
		}
		statement = entered;
	}
	return { topicId, idArg, statement };
}

async function cmdReq(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const resolved = await resolveReqArgs(args, ctx);
	if (resolved === undefined) return;
	try {
		const raw = resolved.idArg.trim();
		const reqId = /^REQ-/i.test(raw) ? raw : nextReqId(ctx.cwd, raw);
		const result = recordRequirement(ctx.cwd, resolved.topicId, reqId, resolved.statement);
		notify(ctx, formatReqSummary(result), "info");
	} catch (error) {
		notifyCaught(ctx, error);
	}
}

async function resolveAdrArgs(
	args: readonly string[],
	ctx: ExtensionCommandContext,
): Promise<{ topicId: string; title: string } | undefined> {
	let topicId = args[0] ?? "";
	let title = args.slice(1).join(" ").trim();
	if (topicId.length > 0 && title.length > 0) return { topicId, title };
	if (!ctx.hasUI) {
		notify(ctx, "Usage: /forge design adr <T-NNN> <title...>", "warning");
		return undefined;
	}
	const ui = commandPromptUi(ctx);
	if (topicId.length === 0) {
		const picked = await pickTopic(
			ui,
			openTopics(readTopics(ctx.cwd)),
			"Select the topic for this ADR",
		);
		if (picked === undefined) return undefined;
		topicId = picked;
	}
	if (title.length === 0) {
		const entered = await promptText(ui, "ADR title:", "Short decision title");
		if (entered === undefined) return undefined;
		if (entered.length === 0) {
			notify(ctx, "forge design: ADR title is empty.", "warning");
			return undefined;
		}
		title = entered;
	}
	return { topicId, title };
}

async function cmdAdr(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const resolved = await resolveAdrArgs(args, ctx);
	if (resolved === undefined) return;
	try {
		const result = scaffoldAdr(ctx.cwd, resolved.topicId, resolved.title);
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
	let rawPath = args[0] ?? "";
	if (rawPath.length === 0) {
		if (!ctx.hasUI) {
			notify(ctx, `Usage: /forge design ${action} <path>`, "warning");
			return;
		}
		const picked = await pickContentDoc(commandPromptUi(ctx), ctx.cwd);
		if (picked === undefined) return;
		rawPath = picked;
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

async function resolveBlockArgs(
	args: readonly string[],
	ctx: ExtensionCommandContext,
): Promise<{ topicId: string; blockerId: string } | undefined> {
	let topicId = args[0] ?? "";
	let blockerId = args[1] ?? "";
	if (topicId.length > 0 && blockerId.length > 0) return { topicId, blockerId };
	if (!ctx.hasUI) {
		notify(ctx, "Usage: /forge design block <T-NNN> <blocker-id>", "warning");
		return undefined;
	}
	const ui = commandPromptUi(ctx);
	const topics = readTopics(ctx.cwd);
	if (topicId.length === 0) {
		const picked = await pickTopic(ui, openTopics(topics), "Select the topic to block");
		if (picked === undefined) return undefined;
		topicId = picked;
	}
	if (blockerId.length === 0) {
		const ownId = findTopic(topics, topicId)?.id ?? topicId;
		const candidates = openTopics(topics).filter((topic) => topic.id !== ownId);
		const picked = await pickTopic(ui, candidates, "Select the blocker topic");
		if (picked === undefined) return undefined;
		blockerId = picked;
	}
	return { topicId, blockerId };
}

async function cmdBlock(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	const resolved = await resolveBlockArgs(args, ctx);
	if (resolved === undefined) return;
	try {
		notify(
			ctx,
			formatBlockSummary(blockTopic(ctx.cwd, resolved.topicId, resolved.blockerId)),
			"info",
		);
	} catch (error) {
		notifyCaught(ctx, error);
	}
}

const ALL_BLOCKERS_LABEL = "all blockers";

type UnblockChoice = { kind: "blocker"; id: string } | { kind: "all" };

async function pickUnblockChoice(
	ui: PromptUi,
	topic: DesignTopic,
	blockers: readonly string[],
): Promise<UnblockChoice | undefined> {
	const selected = await promptSelect(ui, `Select a blocker to remove from ${topic.id}`, [
		...blockers,
		ALL_BLOCKERS_LABEL,
	]);
	if (selected === undefined) return undefined;
	if (selected === ALL_BLOCKERS_LABEL) return { kind: "all" };
	return blockers.includes(selected) ? { kind: "blocker", id: selected } : undefined;
}

async function cmdUnblock(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	let rawId = args[0] ?? "";
	let blockerArg = args[1];
	if (rawId.length === 0) {
		if (!ctx.hasUI) {
			notify(ctx, "Usage: /forge design unblock <T-NNN> [blocker-id]", "warning");
			return;
		}
		const ui = commandPromptUi(ctx);
		const topics = readTopics(ctx.cwd);
		const picked = await pickTopic(ui, openTopics(topics), "Select the topic to unblock");
		if (picked === undefined) return;
		rawId = picked;
		const topic = findTopic(topics, rawId);
		if (topic === undefined) return;
		const blockers = topic.blockedBy.filter((ref) => ref.trim().length > 0);
		if (blockers.length === 0) {
			notify(ctx, `forge design: ${topic.id} has no blockers.`, "info");
			return;
		}
		const choice = await pickUnblockChoice(ui, topic, blockers);
		if (choice === undefined) return;
		blockerArg = choice.kind === "all" ? undefined : choice.id;
	}
	try {
		notify(ctx, formatUnblockSummary(unblockTopic(ctx.cwd, rawId, blockerArg)), "info");
	} catch (error) {
		notifyCaught(ctx, error);
	}
}

async function cmdStart(
	args: readonly string[],
	pi: ExtensionAPI,
	ctx: ExtensionCommandContext,
): Promise<void> {
	let rawId = args[0] ?? "";
	if (rawId.length === 0) {
		if (!ctx.hasUI) {
			notify(ctx, "Usage: /forge design start <T-NNN>", "warning");
			return;
		}
		const picked = await pickTopic(
			commandPromptUi(ctx),
			openTopics(readTopics(ctx.cwd)),
			"Select the topic to start",
		);
		if (picked === undefined) return;
		rawId = picked;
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
	if (candidate.topic !== undefined && candidate.source !== "none") {
		await startTopic(candidate.topic, topics, pi, ctx, candidate.source);
		return;
	}
	const open = openTopics(topics);
	if (!ctx.hasUI || open.length === 0) {
		notify(ctx, formatNoResumeMessage(), "info");
		return;
	}
	const picked = await pickTopic(commandPromptUi(ctx), open, "Select a topic to start");
	const topic = picked === undefined ? undefined : findTopic(topics, picked);
	if (topic === undefined) {
		notify(ctx, formatNoResumeMessage(), "info");
		return;
	}
	await startTopic(topic, topics, pi, ctx);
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
	let rawId = args[0] ?? "";
	let rawStatus = args[1] ?? "";
	if (rawId.length === 0 || rawStatus.length === 0) {
		if (!ctx.hasUI) {
			notify(
				ctx,
				`Usage: /forge design state <T-NNN> <status>\nStatuses: ${STATE_STATUSES.join(", ")} (close with /forge design done).`,
				"warning",
			);
			return;
		}
		const ui = commandPromptUi(ctx);
		if (rawId.length === 0) {
			const picked = await pickTopic(ui, openTopics(readTopics(ctx.cwd)), "Select a topic");
			if (picked === undefined) return;
			rawId = picked;
		}
		if (rawStatus.length === 0) {
			const picked = await promptSelect(ui, "Select the new status", STATE_STATUSES);
			if (picked === undefined) return;
			const status = STATE_STATUSES.find((value) => value === picked);
			if (status === undefined) return;
			rawStatus = status;
		}
	}
	try {
		const change = setTopicState(ctx.cwd, rawId, rawStatus);
		notify(ctx, `forge design: ${formatStateChange(change)}`, "info");
	} catch (error) {
		notifyCaught(ctx, error);
	}
}

function metaPlaceholder(key: TopicMetaKey): string {
	if (key === "priority") return "P1";
	if (key === "owner") return "maja";
	return "2026-01-31";
}

async function cmdMeta(args: readonly string[], ctx: ExtensionCommandContext): Promise<void> {
	let rawId = args[0] ?? "";
	let rawKey = args[1] ?? "";
	let rawValue = args.slice(2).join(" ").trim();
	const missingRequired = rawId.length === 0 || rawKey.length === 0;
	if (missingRequired && !ctx.hasUI) {
		notify(
			ctx,
			`Usage: /forge design meta <T-NNN> <${TOPIC_META_KEYS.join("|")}> <value...>` +
				"\nUse `-` or `none` to clear a field.",
			"warning",
		);
		return;
	}
	const ui = ctx.hasUI ? commandPromptUi(ctx) : undefined;
	if (missingRequired && ui !== undefined) {
		if (rawId.length === 0) {
			const picked = await pickTopic(ui, openTopics(readTopics(ctx.cwd)), "Select a topic");
			if (picked === undefined) return;
			rawId = picked;
		}
		if (rawKey.length === 0) {
			const picked = await promptSelect(ui, "Select the product field", TOPIC_META_KEYS);
			if (picked === undefined) return;
			const key = TOPIC_META_KEYS.find((value) => value === picked);
			if (key === undefined) return;
			rawKey = key;
		}
	}
	if (ui !== undefined && args.length < 3 && isTopicMetaKey(rawKey)) {
		const entered = await promptText(
			ui,
			`Value for ${rawKey} (empty clears):`,
			metaPlaceholder(rawKey),
		);
		if (entered === undefined) return;
		rawValue = entered;
	}
	try {
		const result = updateTopicMeta(ctx.cwd, rawId, rawKey, rawValue);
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
	let rawId = args[0] ?? "";
	let adrRef = args.slice(1).join(" ").trim();
	if (rawId.length === 0 || adrRef.length === 0) {
		if (!ctx.hasUI) {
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
		const ui = commandPromptUi(ctx);
		if (rawId.length === 0) {
			const picked = await pickTopic(
				ui,
				openTopics(readTopics(ctx.cwd)),
				"Select the topic for this ADR",
			);
			if (picked === undefined) return;
			rawId = picked;
		}
		if (adrRef.length === 0) {
			const picked = await pickAdr(ui, ctx.cwd);
			if (picked === undefined) return;
			adrRef = picked;
		}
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
	let rawId = args[0] ?? "";
	if (rawId.length === 0) {
		if (!ctx.hasUI) {
			notify(ctx, "Usage: /forge design park <T-NNN> [reason]", "warning");
			return;
		}
		const picked = await pickTopic(
			commandPromptUi(ctx),
			openTopics(readTopics(ctx.cwd)),
			"Select the topic to park",
		);
		if (picked === undefined) return;
		rawId = picked;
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
	let rawId = args[0] ?? "";
	if (rawId.length === 0) {
		if (!ctx.hasUI) {
			notify(ctx, "Usage: /forge design done <T-NNN>", "warning");
			return;
		}
		const picked = await pickTopic(
			commandPromptUi(ctx),
			openTopics(readTopics(ctx.cwd)),
			"Select the topic to close",
		);
		if (picked === undefined) return;
		rawId = picked;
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
	let rawId = args[0] ?? "";
	if (rawId.length === 0) {
		if (!ctx.hasUI) {
			notify(ctx, "Usage: /forge design handoff <T-NNN>", "warning");
			return;
		}
		const picked = await pickTopic(
			commandPromptUi(ctx),
			openTopics(readTopics(ctx.cwd)),
			"Select the topic to hand off",
		);
		if (picked === undefined) return;
		rawId = picked;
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
