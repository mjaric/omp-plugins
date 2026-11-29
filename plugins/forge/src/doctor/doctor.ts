/**
 * /forge doctor — environment + board sync diagnostics.
 *
 * Two scenarios:
 * 1. **New machine**: .forge.toml is in the repo but local tooling/auth
 *    is missing (gh CLI, auth token, gate tools like cargo/bun).
 * 2. **Plugin update / board drift**: GitHub board may have changed
 *    (fields renamed, option IDs rotated) or new config fields added.
 *
 * Each check is a pure function returning a {@link DoctorCheck} result.
 * Fixes are applied one at a time with `ui.confirm` per the user's
 * chosen behavior. All checks and fixes are independently testable.
 */

import type { SingleProjectConfig, StatusOptions } from "../config/forge-toml";
import type { StatusFieldInfo } from "../github/board";
import { ownershipMatches, type ProjectOwnership } from "../github/projects";
import { rolesForOptionId, type StatusRole } from "../github/status-vocabulary";
import { resolveGhToken } from "../github/auth";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** Severity of a check result. */
export type CheckSeverity = "ok" | "warning" | "error";

/** Category of check — determines what subsystem it validates. */
export type CheckCategory = "local" | "github" | "config";

/** Result of a single doctor check. */
export interface DoctorCheck {
	/** Machine-readable check id. */
	id: string;
	/** Human-readable description of what was checked. */
	description: string;
	/** Result severity. */
	severity: CheckSeverity;
	/** Category: local environment, GitHub state, or config schema. */
	category: CheckCategory;
	/** Detail message (what's wrong, or confirmation). */
	detail: string;
	/** Whether this check can be auto-fixed. */
	fixable: boolean;
}

/** Full doctor report. */
export interface DoctorReport {
	checks: DoctorCheck[];
	/** Count by severity. */
	errors: number;
	warnings: number;
	/** All checks that passed. */
	passed: number;
}

/** Board field data from GitHub (for option comparison). */
export type BoardFieldInfo = StatusFieldInfo;

// --- Local environment checks ---

/** Check 1: .forge.toml exists in the project root. */
export function checkConfigExists(cwd: string): DoctorCheck {
	const exists = existsSync(join(cwd, ".forge.toml"));
	return {
		id: "config-exists",
		description: ".forge.toml exists",
		category: "local",
		severity: exists ? "ok" : "error",
		detail: exists ? "Found .forge.toml in project root." : "No .forge.toml found. Run `/forge setup`.",
		fixable: false,
	};
}

/** Check 2: GitHub auth token is resolvable. */
export function checkGhAuth(): DoctorCheck {
	const auth = resolveGhToken();
	const ok = auth !== null;
	return {
		id: "gh-auth",
		description: "GitHub authentication token available",
		category: "local",
		severity: ok ? "ok" : "error",
		detail: ok
			? `Token resolved from ${auth?.source}.`
			: "No token found. Run `gh auth login` or set GH_TOKEN/GITHUB_TOKEN.",
		fixable: false,
	};
}

/** Check 3: A binary is on PATH (gate tools, gh CLI). */
export function checkBinary(
	name: string,
	available: boolean,
): DoctorCheck {
	return {
		id: `binary-${name}`,
		description: `Tool '${name}' is installed`,
		category: "local",
		severity: available ? "ok" : "error",
		detail: available
			? `'${name}' found on PATH.`
			: `'${name}' not found. Install it or remove from gate.`,
		fixable: false,
	};
}

/** Extract binary names from gate commands (first word of each command). */
export function extractGateBinaries(gate: string[]): string[] {
	const binaries = new Set<string>();
	for (const cmd of gate) {
		const parts = cmd.trim().split(/\s+/);
		const bin = parts[0];
		if (bin !== undefined && bin.length > 0) {
			if (bin === "bunx" && parts[1] !== undefined) {
				binaries.add(parts[1]);
			} else {
				binaries.add(bin);
			}
		}
	}
	return [...binaries];
}

// --- GitHub board checks ---

/** Check 4: Board project exists and is accessible. */
export function checkBoardExists(
	fieldInfo: StatusFieldInfo | null,
	config: SingleProjectConfig,
): DoctorCheck {
	const exists = fieldInfo !== null;
	return {
		id: "board-exists",
		description: `Board project ${config.projectId} accessible`,
		category: "github",
		severity: exists ? "ok" : "error",
		detail: exists
			? "Board found and accessible."
			: `Cannot read board ${config.projectId}. Check project_id or token scopes.`,
		fixable: false,
	};
}

/** Check 5: Configured status_field_id matches the board's current field. */
export function checkBoardFieldId(
	fieldInfo: StatusFieldInfo | null,
	config: SingleProjectConfig,
): DoctorCheck {
	if (fieldInfo === null) {
		return {
			id: "board-field-id",
			description: "Status field ID matches board",
			category: "github",
			severity: "error",
			detail: "Cannot verify — board not accessible.",
			fixable: false,
		};
	}
	const matches = fieldInfo.fieldId === config.statusFieldId;
	return {
		id: "board-field-id",
		description: "Status field ID matches board",
		category: "github",
		severity: matches ? "ok" : "warning",
		detail: matches
			? "Status field ID is current."
			: `Config has '${config.statusFieldId}' but board has '${fieldInfo.fieldId}'. Board may have been recreated.`,
		fixable: matches ? false : true,
	};
}

/** Normalize option name for comparison. */
function normalizeName(name: string): string {
	return name.toLowerCase().replace(/[\s_-]/g, "");
}

/** Map forge status keys to expected board option name patterns. */
const STATUS_NAME_PATTERNS: Record<keyof StatusOptions, string[]> = {
	backlog: ["backlog"],
	ready: ["ready"],
	inProgress: ["inprogress"],
	inReview: ["inreview"],
	done: ["done"],
};

/** Check 6: Configured status_options match the board's current options. */
export function checkBoardOptions(
	fieldInfo: StatusFieldInfo | null,
	config: SingleProjectConfig,
): DoctorCheck {
	if (fieldInfo === null) {
		return {
			id: "board-options",
			description: "Status option IDs match board",
			category: "github",
			severity: "error",
			detail: "Cannot verify — board not accessible.",
			fixable: false,
		};
	}

	const missing = findMissingOptionIds(config.statusOptions, fieldInfo);
	const mismatches = findOptionMismatches(config.statusOptions, fieldInfo);
	const allMatch = missing.length === 0 && mismatches.length === 0;

	return {
		id: "board-options",
		description: "Status option IDs match board",
		category: "github",
		severity: missing.length > 0 ? "error" : allMatch ? "ok" : "warning",
		detail: allMatch
			? "All status option IDs are current."
			: [
					missing.length > 0
						? `option id(s) no longer on the board: ${missing.join(", ")} — card moves will fail.`
						: "",
					mismatches.length > 0
						? `${mismatches.length} option(s) mismatched: ${mismatches.join(", ")}. Board options may have been recreated.`
						: "",
				]
					.filter((s) => s.length > 0)
					.join(" "),
		fixable: !allMatch,
	};
}

/** Check 7: Board owner matches the repo owner (no mixed ownership). */
export function checkProjectOwnership(
	ownership: ProjectOwnership | null,
	config: SingleProjectConfig,
): DoctorCheck {
	if (ownership === null) {
		return {
			id: "project-ownership",
			description: "Board owner matches repo owner",
			category: "github",
			severity: "error",
			detail: `Cannot read owner of ${config.projectId}. Check project_id or token scopes.`,
			fixable: false,
		};
	}

	const kindLabel = ownership.kind === "org" ? "organization" : "personal";
	const matches = ownershipMatches(config.repo, ownership.login);
	return {
		id: "project-ownership",
		description: "Board owner matches repo owner",
		category: "github",
		severity: matches ? "ok" : "error",
		detail: matches
			? `Board owned by ${ownership.login} (${kindLabel}), same as repo.`
			: `Board owned by ${ownership.login} (${kindLabel}) but repo is '${config.repo}'. ` +
				"A repo must use a board owned by the same account or org — re-run `/forge setup`.",
		fixable: false,
	};
}

/** Roles in config order, for iterating status_options. */
const STATUS_ROLES: StatusRole[] = ["backlog", "ready", "inProgress", "inReview", "done"];

/** Find configured option ids that no longer exist on the board (by id). */
export function findMissingOptionIds(
	configOptions: StatusOptions,
	fieldInfo: StatusFieldInfo,
): string[] {
	const boardIds = new Set(fieldInfo.options.map((o) => o.id));
	const missing: string[] = [];
	for (const role of STATUS_ROLES) {
		const id = configOptions[role];
		if (!boardIds.has(id)) {
			missing.push(`${role}: '${id}'`);
		}
	}
	return missing;
}

/** Find which status options in config don't match the board. */
export function findOptionMismatches(
	configOptions: StatusOptions,
	fieldInfo: StatusFieldInfo,
): string[] {
	const mismatches: string[] = [];
	const boardByName = new Map<string, string>();
	for (const opt of fieldInfo.options) {
		boardByName.set(normalizeName(opt.name), opt.id);
	}

	for (const role of STATUS_ROLES) {
		const configId = configOptions[role];
		const patterns = STATUS_NAME_PATTERNS[role];
		const boardId = patterns
			.map((p) => boardByName.get(p))
			.find((id) => id !== undefined);
		if (boardId !== undefined && boardId !== configId) {
			mismatches.push(`${role}: '${configId}' → '${boardId}'`);
		}
	}
	return mismatches;
}

/**
 * Check 8: Column mapping coverage.
 *
 * Mirrors the setup warnings: columns no role uses (e.g. Blocked, which forge
 * computes from issue relations, never from a column) and roles sharing one
 * column. A collapsed vocabulary works internally but leaves the board with
 * no visible Ready/In review state — a warning, so the agent suggestion flow
 * fires and the owner can decide whether to add the missing columns.
 */
export function checkColumnMapping(
	fieldInfo: StatusFieldInfo | null,
	config: SingleProjectConfig,
): DoctorCheck {
	const base = {
		id: "column-mapping",
		description: "Column mapping coverage",
		category: "config" as const,
		fixable: false,
	};
	if (fieldInfo === null) {
		return { ...base, severity: "ok", detail: "Cannot verify — board not accessible." };
	}
	const notes: string[] = [];
	const unused = fieldInfo.options.filter(
		(o) => rolesForOptionId(config.statusOptions, o.id).length === 0,
	);
	if (unused.length > 0) {
		notes.push(`columns no role uses: ${unused.map((o) => o.name).join(", ")}`);
	}
	const byId = new Map<string, StatusRole[]>();
	for (const role of STATUS_ROLES) {
		const id = config.statusOptions[role];
		const roles = byId.get(id);
		if (roles === undefined) byId.set(id, [role]);
		else roles.push(role);
	}
	for (const roles of byId.values()) {
		if (roles.length > 1) {
			notes.push(`roles share one column: ${roles.join(", ")}`);
		}
	}
	const collapsed = [...byId.values()].some((roles) => roles.length > 1);
	return {
		...base,
		severity: collapsed ? "warning" : "ok",
		detail: notes.length > 0 ? notes.join("; ") : "One role per column; every column used.",
	};
}

// --- Report assembly ---

/** Assemble a doctor report from individual check results. */
export function assembleReport(checks: DoctorCheck[]): DoctorReport {
	let errors = 0;
	let warnings = 0;
	let passed = 0;
	for (const check of checks) {
		if (check.severity === "error") errors++;
		else if (check.severity === "warning") warnings++;
		else passed++;
	}
	return { checks, errors, warnings, passed };
}

/** Format a doctor report for display. */
export function formatDoctorReport(report: DoctorReport): string {
	const lines: string[] = ["=== Forge Doctor ===", ""];

	for (const check of report.checks) {
		const icon = check.severity === "error" ? "✗"
			: check.severity === "warning" ? "!"
			: "✓";
		lines.push(`  [${icon}] ${check.description}`);
		// The column-mapping check is informational: its detail (unused columns,
		// shared roles) is the point, so it prints even when severity is ok.
		if (check.severity !== "ok" || check.id === "column-mapping") {
			lines.push(`      → ${check.detail}`);
			if (check.fixable) {
				lines.push("      → Auto-fixable.");
			}
		}
	}

	lines.push("");
	lines.push(
		`${report.passed} passed, ${report.warnings} warnings, ${report.errors} errors`,
	);
	return lines.join("\n");
}

/**
 * Prompt for the agent: one fix suggestion per failing doctor check.
 *
 * Doctor itself stays a deterministic script; the LLM only advises. Board
 * schema (columns, views) belongs to the board owner — the agent suggests,
 * it does not mutate the board or rewrite config without being asked.
 */
export function buildDoctorSuggestionPrompt(
	failed: DoctorCheck[],
	config: SingleProjectConfig | null,
	fieldInfo: StatusFieldInfo | null,
): string {
	const lines: string[] = [
		"`/forge doctor` found problems. For EACH failing check below, give a concrete",
		"fix suggestion: exact command, config edit, or board-UI step. Suggestions only —",
		"do not apply fixes, rewrite .forge.toml, or mutate the board unless asked.",
		"Board columns and views belong to the board owner; forge only maps them.",
		"",
		"## Failing checks",
	];
	for (const check of failed) {
		lines.push(`- [${check.severity}] ${check.id} — ${check.description}`);
		lines.push(`  ${check.detail}`);
	}
	if (config !== null) {
		lines.push("", "## .forge.toml (current)");
		lines.push(`repo: ${config.repo}, project_id: ${config.projectId}`);
		lines.push(`status_field_id: ${config.statusFieldId}`);
		lines.push(`status_options: ${JSON.stringify(config.statusOptions)}`);
		lines.push(`gate: ${config.gate.join("; ")}`);
	}
	if (fieldInfo !== null) {
		lines.push("", "## Live board Status options");
		for (const opt of fieldInfo.options) {
			lines.push(`- ${opt.name} (${opt.id})`);
		}
	}
	lines.push(
		"",
		"Report one suggestion per check, ordered by severity (errors first).",
	);
	return lines.join("\n");
}
