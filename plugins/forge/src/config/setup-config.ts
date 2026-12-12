/**
 * `.forge.toml` generation for `/forge setup`.
 *
 * Kept separate from the command so the mapping rules are testable without a
 * TUI: which gate a stack gets, how board columns map to forge roles, and when
 * the just-in-time workflow is selected.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { StatusOptions } from "../config/forge-toml";

/** One board column as discovered on the project. */
export interface BoardOption {
	id: string;
	name: string;
}

/** What setup could and could not map, for an honest report to the user. */
export interface ColumnMapping {
	options: StatusOptions;
	/** Roles whose column name was absent and fell back to the first option. */
	fallbackRoles: string[];
	/** Board columns no role claimed (e.g. a Blocked column). */
	unusedColumns: string[];
}

/** Candidate column names per role, in preference order. */
const ROLE_NAMES: Array<{ role: keyof StatusOptions; names: string[] }> = [
	{ role: "backlog", names: ["Backlog", "Todo", "To do", "Triage"] },
	{ role: "ready", names: ["Ready", "Todo", "To do"] },
	{ role: "inProgress", names: ["In progress", "In Progress", "Doing"] },
	{ role: "inReview", names: ["In review", "In Review", "Review", "Todo", "To do"] },
	{ role: "done", names: ["Done", "Complete", "Closed"] },
];

/**
 * Map discovered columns to forge roles.
 *
 * A board with fewer columns than roles (Todo / Blocked / In progress / Done)
 * legitimately maps several roles onto one option. A role whose names are all
 * absent falls back to the first option and is reported, so the user sees the
 * guess instead of discovering it later.
 */
export function mapColumns(options: BoardOption[]): ColumnMapping {
	const first = options[0]?.id ?? "";
	const mapped = {} as StatusOptions;
	const fallbackRoles: string[] = [];
	const claimed = new Set<string>();

	for (const { role, names } of ROLE_NAMES) {
		const found = names
			.map((name) => options.find((o) => o.name.toLowerCase() === name.toLowerCase()))
			.find((o) => o !== undefined);
		if (found === undefined) {
			fallbackRoles.push(role);
			mapped[role] = first;
		} else {
			mapped[role] = found.id;
			claimed.add(found.id);
		}
	}

	const unusedColumns = options.filter((o) => !claimed.has(o.id)).map((o) => o.name);
	return { options: mapped, fallbackRoles, unusedColumns };
}

/** Gate commands for a detected stack. */
export interface StackGate {
	/** Short stack name for the report. */
	stack: string;
	gate: string[];
}

/**
 * Detect the repo's gate from its manifest files.
 *
 * Setup previously hardcoded Rust commands, which handed a Bun repo a gate it
 * could not run. Unknown stacks get an empty gate and an explicit note rather
 * than someone else's commands.
 */
export function detectGate(cwd: string): StackGate {
	const has = (file: string): boolean => existsSync(join(cwd, file));
	if (has("Cargo.toml")) {
		return {
			stack: "rust",
			gate: ["cargo test", "cargo clippy --all-targets --all-features -- -D warnings"],
		};
	}
	if (has("bun.lock") || has("bun.lockb") || has("bunfig.toml")) {
		return { stack: "bun", gate: ["bun test"] };
	}
	if (has("package.json")) {
		return { stack: "node", gate: ["npm test"] };
	}
	if (has("pyproject.toml")) {
		return { stack: "python", gate: ["pytest -q"] };
	}
	if (has("go.mod")) {
		return { stack: "go", gate: ["go test ./..."] };
	}
	return { stack: "unknown", gate: [] };
}

/** Inputs the caller gathers before writing the config. */
export interface SetupConfigInput {
	repo: string;
	projectId: string;
	statusFieldId: string;
	columns: BoardOption[];
	gate: string[];
	/** Labels present on the repo, used to offer the just-in-time workflow. */
	repoLabels: string[];
}

/** Generated config plus the notes setup must show the user. */
export interface SetupConfig {
	toml: string;
	mapping: ColumnMapping;
	/** True when ready_label was written (just-in-time refinement). */
	justInTime: boolean;
}

const JIT_READY_LABEL = "ready-for-agent";
const JIT_HUMAN_LABEL = "ready-for-human";

/**
 * Render `.forge.toml`.
 *
 * When the repo already carries the triage labels, setup selects just-in-time
 * refinement: readiness is the label, not an Acceptance section written upfront.
 * `spec_id_prefix` is only written for a repo that actually has a spec index.
 */
export function buildSetupConfig(input: SetupConfigInput): SetupConfig {
	const mapping = mapColumns(input.columns);
	const justInTime = input.repoLabels.includes(JIT_READY_LABEL);
	const o = mapping.options;

	const lines = [
		`repo = "${input.repo}"`,
		`project_id = "${input.projectId}"`,
		`status_field_id = "${input.statusFieldId}"`,
		`status_options = { backlog = "${o.backlog}", ready = "${o.ready}", in_progress = "${o.inProgress}", in_review = "${o.inReview}", done = "${o.done}" }`,
		`gate = [${input.gate.map((g) => `"${g}"`).join(", ")}]`,
	];
	if (justInTime) {
		lines.push(`ready_label = "${JIT_READY_LABEL}"`);
		if (input.repoLabels.includes(JIT_HUMAN_LABEL)) {
			lines.push(`human_label = "${JIT_HUMAN_LABEL}"`);
		}
	}

	const header = justInTime
		? "# .forge.toml — generated by forge setup (just-in-time refinement)"
		: "# .forge.toml — generated by forge setup";
	return { toml: `${header}\n\n${lines.join("\n")}\n`, mapping, justInTime };
}

/** Human-readable notes about what setup guessed or left for the user. */
export function describeSetup(config: SetupConfig, stack: string): string[] {
	const notes: string[] = [];
	if (config.mapping.fallbackRoles.length > 0) {
		notes.push(
			`no column matched ${config.mapping.fallbackRoles.join(", ")} — mapped to the first column; check status_options`,
		);
	}
	if (config.mapping.unusedColumns.length > 0) {
		notes.push(`columns no role uses: ${config.mapping.unusedColumns.join(", ")}`);
	}
	if (stack === "unknown") {
		notes.push("no known stack manifest — gate is empty; set it to your test command");
	}
	if (config.justInTime) {
		notes.push("just-in-time refinement: readiness is the ready-for-agent label");
	} else {
		notes.push("spec-upfront readiness: an issue needs a written ## Acceptance section");
	}
	notes.push(
		"issue text is screened before an agent reads it: without a model no issue can be delegated or shown, and a malicious issue could otherwise steer the agent",
	);
	return notes;
}
