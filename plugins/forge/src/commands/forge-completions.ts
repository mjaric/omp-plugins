/**
 * Argument autocomplete for the `/forge` slash command.
 *
 * Registered via `getArgumentCompletions` on `pi.registerCommand`; the omp
 * TUI's `CombinedAutocompleteProvider` calls this with the text typed after
 * `/forge ` and renders the returned items in the suggestion popup.
 *
 * Contract: when the popup is open, accepting an item replaces the ENTIRE
 * text after `/forge ` with the item's `value` (pi-tui
 * `CombinedAutocompleteProvider.applyCompletion`). Values for extras must
 * therefore re-embed the subcommand token — same scheme as omp's built-in
 * `/mcp` completion (`enable myserver `) — or the subcommand is wiped.
 */

import type { AutocompleteItem } from "@oh-my-pi/pi-tui";

interface ExtraSpec {
	value: string;
	description: string;
}

interface SubcommandSpec {
	name: string;
	description: string;
	/** Inline usage hint shown after the subcommand name. */
	hint: string;
	/** Extra items suggested once the subcommand is complete (flags etc.). */
	extras?: ExtraSpec[];
}

const SUBCOMMANDS: SubcommandSpec[] = [
	{ name: "setup", description: "Interactive setup — writes .forge.toml", hint: "" },
	{ name: "update", description: "Add missing skills/agents; refresh drifted ones after asking", hint: "" },
	{ name: "board", description: "Show the board table", hint: "[filter]", extras: [
		{ value: "backlog", description: "Only Backlog items" },
		{ value: "ready", description: "Only Ready items" },
		{ value: "in_progress", description: "Only In progress items" },
		{ value: "in_review", description: "Only In review items" },
		{ value: "done", description: "Only Done items" },
	] },
	{ name: "plan", description: "Query-only round plan: dispatchable / blocked / reviewable / milestones", hint: "" },
	{ name: "trace", description: "REQ ↔ issue ↔ named-test traceability across the board", hint: "" },
	{ name: "run", description: "One round: sync + plan, then the orchestrator contract", hint: "" },
	{ name: "decompose", description: "Turn a spec slice into GitHub issues", hint: "<slice>" },
	{ name: "split", description: "Split one oversized issue into atomic children", hint: "<issue>" },
	{ name: "dispatch", description: "Move an unblocked issue to In progress; main agent spawns the worker", hint: "<issue>" },
	{ name: "review", description: "Emit a reviewer contract (slow role); main agent spawns the reviewer", hint: "<pr-or-issue>" },
	{ name: "decide", description: "Close an issue with a decision comment", hint: "<issue> <decision text>" },
	{ name: "sync", description: "Sync board: promote unblocked backlog, mark merged Done", hint: "" },
	{ name: "overview", description: "One-line board counts + active milestone per repo", hint: "" },
	{ name: "changelog", description: "Draft a changelog from Done board items", hint: "[--milestone N|title]", extras: [
		{ value: "--milestone ", description: "Limit the draft to one milestone (number or title)" },
	] },
	{ name: "thinking-report", description: "Per-turn thinking-level metrics (self_improvement)", hint: "" },
	{ name: "retrospect", description: "LLM retrospective from telemetry (self_improvement)", hint: "", extras: [
		{ value: "--milestone ", description: "Limit the retrospective to one milestone" },
	] },
	{ name: "doctor", description: "Environment + board sync diagnostics", hint: "[fix]", extras: [
		{ value: "fix", description: "Offer to add missing Status columns (confirmed board write)" },
	] },
	{ name: "design", description: "Pre-spec design sessions over docs/design/topics.md (docs only)", hint: "[list|new|req|adr|review|accept|start|resume|state|meta|decide|block|unblock|park|check|done|handoff]", extras: [
		{ value: "list", description: "Show the topic ledger and suggested next" },
		{ value: "new ", description: "Add a captured topic (prompts title/optional fields in UI)" },
		{ value: "req ", description: "Record a requirement (DOMAIN auto-allocates next REQ id; file, reverse index, ledger)" },
		{ value: "adr ", description: "Scaffold a proposed ADR (file, index, reverse index, ledger)" },
		{ value: "review ", description: "Set a content doc to review (draft -> review)" },
		{ value: "accept ", description: "Human-invoked: accept a reviewed content doc (review -> accepted)" },
		{ value: "start ", description: "Emit the design contract + todo agenda for one topic" },
		{ value: "resume", description: "Start the next focus from docs/design/HANDOFF.md" },
		{ value: "state ", description: "Set ledger status (captured|refining|needs-decision|parked|ready-for-spec)" },
		{ value: "meta ", description: "Set a product field (priority|owner|target; -/none clears)" },
		{ value: "decide ", description: "Record a human-accepted ADR (status, index, reverse index, ledger)" },
		{ value: "block ", description: "Add a blocker to a topic (validates id, self, duplicate, cycles)" },
		{ value: "unblock ", description: "Remove one blocker, or clear all blockers" },
		{ value: "park ", description: "Park a topic (to be continued)" },
		{ value: "check", description: "Validate docs headers, REQ ids, ADRs, links, reverse index, duplicates" },
		{ value: "done ", description: "Close a topic (docs-only + docs check gates)" },
		{ value: "handoff ", description: "Write docs/design/HANDOFF.md for the next session" },
	] },
	{ name: "guide", description: "Short user manual: loop order, board rules, troubleshooting", hint: "" },
];

function subcommandItems(lowerPrefix: string): AutocompleteItem[] {
	const items: AutocompleteItem[] = [];
	for (const spec of SUBCOMMANDS) {
		if (lowerPrefix.length > 0 && !spec.name.toLowerCase().startsWith(lowerPrefix)) continue;
		const item: AutocompleteItem = { value: spec.name, label: spec.name, description: spec.description };
		if (spec.hint.length > 0) item.hint = spec.hint;
		items.push(item);
	}
	return items;
}

function extraItems(sub: SubcommandSpec, rest: string): AutocompleteItem[] {
	if (sub.extras === undefined || rest.includes(" ")) return [];
	const lower = rest.toLowerCase();
	const items: AutocompleteItem[] = [];
	for (const extra of sub.extras) {
		if (lower.length > 0 && !extra.value.trim().toLowerCase().startsWith(lower)) continue;
		items.push({
			value: `${sub.name} ${extra.value}`,
			label: extra.value.trim(),
			description: extra.description,
		});
	}
	return items;
}

/** Build argument completions for the text after `/forge `. */
export function getForgeArgumentCompletions(argumentPrefix: string): AutocompleteItem[] | null {
	const spaceIndex = argumentPrefix.indexOf(" ");
	const firstToken = spaceIndex === -1 ? argumentPrefix : argumentPrefix.slice(0, spaceIndex);

	if (spaceIndex === -1) {
		const items = subcommandItems(firstToken.toLowerCase());
		return items.length > 0 ? items : null;
	}

	const sub = SUBCOMMANDS.find((spec) => spec.name === firstToken);
	if (sub === undefined) return null;

	const items = extraItems(sub, argumentPrefix.slice(spaceIndex + 1));
	return items.length > 0 ? items : null;
}
