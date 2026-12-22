/**
 * GitHub label + milestone bootstrap for `/forge setup` and `/forge update`.
 *
 * Canonical labels keep setup, update and `/forge decompose` in agreement:
 *
 *   impl              — implementation tasks (all forge issues)
 *   slice-<name>      — one per concrete slice row in docs/99-implementation-guide.md
 *   ready-for-agent   — just-in-time readiness (only when .forge.toml has ready_label)
 *   ready-for-human   — human-only work (only when .forge.toml has ready_label)
 *
 * The just-in-time labels are created ONLY when the config already has
 * `ready_label`: creating `ready-for-agent` on a spec-upfront repo would make
 * the next `/forge setup` see it and silently flip the repo to just-in-time
 * readiness.
 *
 * Slice label names are `slice-${sliceCell}` with whitespace collapsed to
 * `-` (`auth core` → `slice-auth-core`, `Slice 1` → `slice-Slice-1`): a slice
 * cell is free text while a GitHub label is a token. Placeholder/template rows
 * are ignored by the shared implementation-guide slice parser.
 *
 * Applying is explicit: the owner confirms before any label is created; with
 * no UI (or on decline) the command prints copy-pasteable `gh label create`
 * commands instead. Milestone guidance is pure text — milestones are created
 * by the owner, not by forge.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GUIDE_PATH, parseImplementationSlices } from "../design/check-docs";

/** One canonical GitHub label definition. */
export interface LabelDefinition {
	name: string;
	/** Six-digit hex color without `#`. */
	color: string;
	description: string;
}

/** Implementation tasks created by `/forge decompose`. */
export const IMPL_LABEL: LabelDefinition = {
	name: "impl",
	color: "1D76DB",
	description: "Implementation task for a forge slice",
};

/** Just-in-time readiness label (waiting for an agent worker). */
export const READY_FOR_AGENT_LABEL: LabelDefinition = {
	name: "ready-for-agent",
	color: "0E8A16",
	description: "Ready for an agent worker to pick up (just-in-time readiness)",
};

/** Just-in-time human-only label; agents never take these issues. */
export const READY_FOR_HUMAN_LABEL: LabelDefinition = {
	name: "ready-for-human",
	color: "FBCA04",
	description: "Ready for a person to do; agents never take it",
};

const SLICE_LABEL_COLOR = "BFD4F2";

/** Whitespace-sanitized label name for a guide slice cell. */
export function sliceLabelName(sliceCell: string): string {
	const sanitized = sliceCell.trim().replace(/\s+/g, "-");
	return `slice-${sanitized}`;
}

/** Canonical label definition for one guide slice cell. */
export function sliceLabelDefinition(sliceCell: string): LabelDefinition {
	const trimmed = sliceCell.trim();
	return {
		name: sliceLabelName(trimmed),
		color: SLICE_LABEL_COLOR,
		description: `Delivery slice: ${trimmed}`,
	};
}

/** Config fields needed to plan the desired label set. */
export interface LabelBootstrapConfig {
	readyLabel?: string;
}

/**
 * Desired canonical labels: `impl` + slice labels always; the two
 * ready-for-* labels only when `ready_label` selects just-in-time mode.
 */
export function desiredLabelsForConfig(
	config: LabelBootstrapConfig,
	sliceNames: readonly string[],
): LabelDefinition[] {
	const desired: LabelDefinition[] = [IMPL_LABEL];
	const seen = new Set<string>([IMPL_LABEL.name.toLowerCase()]);
	for (const sliceName of sliceNames) {
		if (sliceName.trim().length === 0) continue;
		const definition = sliceLabelDefinition(sliceName);
		const key = definition.name.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		desired.push(definition);
	}
	const justInTime = config.readyLabel !== undefined && config.readyLabel.trim().length > 0;
	if (justInTime) {
		for (const definition of [READY_FOR_AGENT_LABEL, READY_FOR_HUMAN_LABEL]) {
			if (seen.has(definition.name)) continue;
			seen.add(definition.name);
			desired.push(definition);
		}
	}
	return desired;
}

/** Missing label definitions, comparing names case-insensitively. */
export function planLabelBootstrap(
	existingLabels: readonly string[],
	desired: readonly LabelDefinition[],
): LabelDefinition[] {
	const existing = new Set(existingLabels.map((name) => name.toLowerCase()));
	const planned: LabelDefinition[] = [];
	const plannedNames = new Set<string>();
	for (const definition of desired) {
		const key = definition.name.toLowerCase();
		if (existing.has(key) || plannedNames.has(key)) continue;
		plannedNames.add(key);
		planned.push(definition);
	}
	return planned;
}

/** Filesystem operations bootstrap needs (injectable for tests). */
export interface BootstrapFs {
	exists(path: string): boolean;
	read(path: string): string;
}

const realBootstrapFs: BootstrapFs = {
	exists: existsSync,
	read: (path) => readFileSync(path, "utf8"),
};

/** Concrete slice cells from the guide's Slices table, placeholders ignored. */
export function guideSliceNames(
	cwd: string,
	fs: BootstrapFs = realBootstrapFs,
): string[] {
	const absolute = join(cwd, GUIDE_PATH);
	if (!fs.exists(absolute)) return [];
	return parseImplementationSlices(fs.read(absolute)).map((row) => row.slice);
}

/** Parsed `owner`/`name` from a repo slug, or null when malformed. */
export function parseRepoSlug(repo: string): { owner: string; name: string } | null {
	const match = /^([^/\s]+)\/([^/\s]+)$/.exec(repo.trim());
	if (match === null) return null;
	const owner = match[1] ?? "";
	const name = match[2] ?? "";
	if (owner.length === 0 || name.length === 0) return null;
	return { owner, name };
}

function shellQuote(value: string): string {
	return `"${value.replace(/([\\"$`])/g, "\\$1")}"`;
}

/** Copy-pasteable `gh label create` commands for the missing labels. */
export function manualLabelCommands(
	repo: string,
	labels: readonly LabelDefinition[],
): string {
	return labels
		.map(
			(label) =>
				`gh label create ${shellQuote(label.name)} --repo ${repo} ` +
				`--color ${label.color} --description ${shellQuote(label.description)}`,
		)
		.join("\n");
}

/** Minimal client surface used by the bootstrap (satisfied by ForgeGitHubClient). */
export interface LabelBootstrapClient {
	rest: {
		issues: {
			listLabelsForRepo(params: {
				owner: string;
				repo: string;
				per_page: number;
			}): Promise<{ data: Array<{ name?: string | null }> }>;
			createLabel(params: {
				owner: string;
				repo: string;
				name: string;
				color: string;
				description: string;
			}): Promise<unknown>;
		};
	};
}

/** Minimal UI surface used by the offer (satisfied by ExtensionCommandContext). */
export interface LabelBootstrapUi {
	notify(message: string, type?: "info" | "warning" | "error"): void;
	confirm(question: string, detail: string): Promise<boolean>;
}

/** Context for the interactive offer. */
export interface LabelBootstrapContext {
	cwd?: string;
	hasUI: boolean;
	ui: LabelBootstrapUi;
}

/** Target repo + readiness mode needed by the offer. */
export interface LabelBootstrapTarget extends LabelBootstrapConfig {
	repo: string;
}

export type LabelBootstrapOutcome = "not-needed" | "declined" | "applied" | "error";

/** Outcome plus the created/failed label names. */
export interface LabelBootstrapResult {
	outcome: LabelBootstrapOutcome;
	/** Labels that were missing before the offer. */
	missing: string[];
	created: string[];
	failed: Array<{ name: string; reason: string }>;
}

export interface LabelBootstrapOptions {
	cwd?: string;
	fs?: BootstrapFs;
}

function errorStatus(error: unknown): number | undefined {
	if (typeof error !== "object" || error === null || !("status" in error)) return undefined;
	const status = error.status;
	return typeof status === "number" ? status : undefined;
}

function describeGitHubError(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	const status = errorStatus(error);
	if (status === 422) {
		return (
			`GitHub rejected the label (422): ${message}. It may already exist ` +
			"or the name/color is invalid; run /forge update if it exists, " +
			"otherwise create it manually with the gh command below."
		);
	}
	if (status !== undefined) return `GitHub API error ${status}: ${message}`;
	return message;
}

async function fetchExistingLabels(
	client: LabelBootstrapClient,
	repo: { owner: string; name: string },
): Promise<string[] | null> {
	try {
		const response = await client.rest.issues.listLabelsForRepo({
			owner: repo.owner,
			repo: repo.name,
			per_page: 100,
		});
		return response.data.map((label) => label.name ?? "");
	} catch {
		return null;
	}
}

async function applyLabelCreations(
	client: LabelBootstrapClient,
	repo: { owner: string; name: string },
	missing: readonly LabelDefinition[],
): Promise<{ created: string[]; failed: Array<{ name: string; reason: string }> }> {
	const created: string[] = [];
	const failed: Array<{ name: string; reason: string }> = [];
	for (const definition of missing) {
		try {
			await client.rest.issues.createLabel({
				owner: repo.owner,
				repo: repo.name,
				name: definition.name,
				color: definition.color,
				description: definition.description,
			});
			created.push(definition.name);
		} catch (error) {
			failed.push({ name: definition.name, reason: describeGitHubError(error) });
		}
	}
	return { created, failed };
}

function notifyApplyResult(
	ctx: LabelBootstrapContext,
	label: string,
	repo: string,
	missing: readonly LabelDefinition[],
	created: readonly string[],
	failed: ReadonlyArray<{ name: string; reason: string }>,
): void {
	const lines: string[] = [];
	if (created.length > 0) {
		lines.push(`${label}: created ${created.length} label(s): ${created.join(", ")}.`);
	}
	if (failed.length > 0) {
		lines.push(`${label}: ${failed.length} label(s) could not be created:`);
		for (const failure of failed) lines.push(`  - ${failure.name}: ${failure.reason}`);
		const failedNames = new Set(failed.map((failure) => failure.name));
		const failedDefinitions = missing.filter((definition) =>
			failedNames.has(definition.name),
		);
		lines.push(`Create the failed labels manually:\n${manualLabelCommands(repo, failedDefinitions)}`);
	}
	ctx.ui.notify(lines.join("\n"), failed.length > 0 ? "warning" : "info");
}

function confirmMessage(repo: string, missing: readonly LabelDefinition[]): string {
	const list = missing
		.map((definition) => `- ${definition.name} (${definition.color}) — ${definition.description}`)
		.join("\n");
	return (
		`Missing labels on ${repo}:\n${list}\n\n` +
		"Create them now? Existing labels are never modified."
	);
}

/**
 * Offer to create missing canonical labels; apply only on confirmation.
 * No UI (or a declined confirm) prints manual `gh label create` commands.
 */
export async function offerLabelBootstrap(
	client: LabelBootstrapClient,
	config: LabelBootstrapTarget,
	ctx: LabelBootstrapContext,
	label: string,
	options: LabelBootstrapOptions = {},
): Promise<LabelBootstrapResult> {
	const repo = parseRepoSlug(config.repo);
	if (repo === null) {
		ctx.ui.notify(`${label}: invalid repo "${config.repo}" — expected owner/name.`, "error");
		return { outcome: "error", missing: [], created: [], failed: [] };
	}
	const cwd = options.cwd ?? ctx.cwd ?? "";
	const sliceNames = guideSliceNames(cwd, options.fs);
	const desired = desiredLabelsForConfig(config, sliceNames);
	const existing = await fetchExistingLabels(client, repo);
	if (existing === null) {
		ctx.ui.notify(
			`${label}: could not list labels for ${config.repo}. Labels were not ` +
				"bootstrapped; run /forge update when GitHub is reachable.",
			"warning",
		);
		return { outcome: "error", missing: [], created: [], failed: [] };
	}
	const missing = planLabelBootstrap(existing, desired);
	if (missing.length === 0) {
		ctx.ui.notify(`${label}: labels are up to date.`, "info");
		return { outcome: "not-needed", missing: [], created: [], failed: [] };
	}
	const missingNames = missing.map((definition) => definition.name);
	const manual = manualLabelCommands(config.repo, missing);
	if (!ctx.hasUI) {
		ctx.ui.notify(
			`${label}: missing labels on ${config.repo} (no UI to confirm):\n${manual}`,
			"info",
		);
		return { outcome: "declined", missing: missingNames, created: [], failed: [] };
	}
	const confirmed = await ctx.ui.confirm(label, confirmMessage(config.repo, missing));
	if (!confirmed) {
		ctx.ui.notify(
			`${label}: labels left unchanged. Create them manually:\n${manual}`,
			"info",
		);
		return { outcome: "declined", missing: missingNames, created: [], failed: [] };
	}
	const { created, failed } = await applyLabelCreations(client, repo, missing);
	notifyApplyResult(ctx, label, config.repo, missing, created, failed);
	return {
		outcome: failed.length > 0 && created.length === 0 ? "error" : "applied",
		missing: missingNames,
		created,
		failed,
	};
}

/** Guidance for naming/creating GitHub milestones matching guide slices. */
export function formatMilestoneGuidance(
	repo: string,
	sliceNames: readonly string[],
): string {
	const lines = [
		"Milestones are the delivery focus: name each `Slice N — <title>` to " +
			"match the slices in docs/99-implementation-guide.md.",
	];
	if (sliceNames.length > 0) lines.push(`Guide slices: ${sliceNames.join(", ")}`);
	const target = repo.trim().length > 0 ? repo.trim() : "owner/name";
	lines.push(
		`Create a milestone once with: gh api repos/${target}/milestones ` +
			"-f title='Slice 1 — <title>'",
	);
	return lines.join("\n");
}
