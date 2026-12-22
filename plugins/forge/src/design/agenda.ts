/**
 * Design-session agenda and contract.
 *
 * The contract is emitted into a session by `/forge design start T-NNN` and
 * carries the deterministic agenda as an omp `todo init` payload. The design
 * skill requires the agent to commit that agenda before any analysis; items
 * discovered later in scoped work are appended with `todo append`.
 */

import { LEDGER_PATH, type DesignTopic } from "./ledger";

/** One omp `todo` phase. */
export interface AgendaPhase {
	phase: string;
	items: string[];
}

/** Drop empty and repeated task strings (todo rejects duplicates globally). */
function uniqueItems(items: readonly string[], seen: Set<string>): string[] {
	const result: string[] = [];
	for (const raw of items) {
		const item = raw.trim();
		if (item.length === 0 || seen.has(item)) continue;
		seen.add(item);
		result.push(item);
	}
	return result;
}

/** Build the standard agenda for one design topic. */
export function buildDesignAgenda(
	topic: DesignTopic,
	questions: readonly string[] = [],
): AgendaPhase[] {
	const id = topic.id;
	const phases: AgendaPhase[] = [
		{
			phase: "Scope",
			items: [
				`Read context for ${id}: docs/AGENTS.md, docs/vision.md, docs/glossary.md, linked ADRs/REQs`,
				`Confirm the frame for ${id}: goals and non-goals`,
			],
		},
		{
			phase: "Refine",
			items: [
				...questions.map((question) => `Resolve: ${question}`),
				`Draft requirements (REQ) for ${id}`,
				`Record out-of-scope findings in ${LEDGER_PATH}`,
			],
		},
	];
	if (topic.status === "needs-decision") {
		phases.push({
			phase: "Decide",
			items: [
				`Assess 2-3 options with tradeoffs for ${id} (arch)`,
				`Draft ADR proposed for ${id}`,
			],
		});
	}
	phases.push({
		phase: "Verify",
		items: [`Verify ${id} against the design exit criteria`],
	});
	phases.push({
		phase: "Handoff",
		items: [`Update ledger and write HANDOFF for ${id}`, "Start the next topic in a new session"],
	});

	const seen = new Set<string>();
	const deduped: AgendaPhase[] = [];
	for (const phase of phases) {
		const items = uniqueItems(phase.items, seen);
		if (items.length > 0) deduped.push({ phase: phase.phase, items });
	}
	return deduped;
}

/** Render the omp `todo` tool call payload (`op: "init"`). */
export function renderTodoInit(phases: readonly AgendaPhase[]): string {
	return JSON.stringify({ op: "init", list: phases }, null, 2);
}

/** Input for the design-session contract prompt. */
export interface DesignContractInput {
	topic: DesignTopic;
	notePath: string;
	questions?: readonly string[];
}

/** Render the session contract emitted by `/forge design start`. */
export function buildDesignContract(input: DesignContractInput): string {
	const { topic } = input;
	const phases = buildDesignAgenda(topic, input.questions ?? []);
	return [
		`Design session — ${topic.id}: ${topic.title}`,
		"",
		"Follow the design skill (.omp/skills/design/SKILL.md). This is a DESIGN session:",
		"no code changes — only files under docs/ may be written.",
		`Focus: ${topic.id} only. Out-of-scope findings go to ${LEDGER_PATH} as captured rows;`,
		"do not discuss them in this session.",
		`Ledger: ${LEDGER_PATH} · working note: ${input.notePath}`,
		"",
		"First action, before any analysis: commit this agenda with the `todo` tool:",
		"```json",
		renderTodoInit(phases),
		"```",
		"",
		"Run the phases in order (Scope → Refine → Decide? → Verify → Handoff).",
		`Close with /forge design park ${topic.id} <reason>, /forge design done ${topic.id},`,
		`or /forge design handoff ${topic.id}.`,
	].join("\n");
}
