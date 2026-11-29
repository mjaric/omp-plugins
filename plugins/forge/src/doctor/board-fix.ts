/**
 * Offer/apply flow for board vocabulary normalization.
 *
 * Shared by `/forge setup` (after writing the config) and `/forge doctor fix`.
 * The owner always confirms before any board write; declining prints manual
 * instructions instead. Applying preserves every existing option id (cards,
 * views and other repos' configs keep working): a role whose column name is
 * absent claims its current column by RENAMING it, so the board's initial
 * Todo/In progress/Done layout ends with Backlog as the first option — the
 * default for new items — instead of a duplicate column. Only this repo's
 * .forge.toml is rewritten and only this repo's cards move.
 */

import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import type { SingleProjectConfig } from "../config/forge-toml";
import { serializeForgeToml } from "../config/forge-toml";
import { mapColumns } from "../config/setup-config";
import {
	getBoardState,
	setCardOption,
	updateStatusOptions,
	type StatusFieldInfo,
	type StatusOptionInput,
} from "../github/board";
import type { ForgeGitHubClient } from "../github/client";
import {
	normalizationInstructions,
	planMigrations,
	planNormalization,
	type CardMigration,
	type NormalizePlan,
} from "./board-normalize";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** Outcome of the offer: nothing needed, declined (instructions shown), or applied. */
export type BoardFixOutcome = "not-needed" | "declined" | "applied";

/** Default color for a new column when the claimed column carries none. */
const DEFAULT_OPTION_COLOR = "GRAY";

/**
 * Offer to give every role a dedicated column; apply only on confirmation.
 *
 * Stale configured ids (a deleted column) are remapped through setup's
 * mapping rules first, so the plan never tries to rename a column that no
 * longer exists. Renames keep ids, cards and option order; only genuinely
 * new columns are appended.
 */
export async function offerBoardNormalization(
	client: ForgeGitHubClient,
	config: SingleProjectConfig,
	fieldInfo: StatusFieldInfo,
	ctx: ExtensionCommandContext,
	label: string,
): Promise<BoardFixOutcome> {
	const reconciled = reconcileStaleIds(config, fieldInfo);
	const plan = planNormalization(reconciled.statusOptions, fieldInfo);
	if (plan.missing.length === 0) {
		if (reconciled !== config) {
			writeFileSync(join(ctx.cwd, ".forge.toml"), serializeForgeToml(reconciled));
			ctx.ui.notify(`${label}: remapped stale status ids to current columns.`, "info");
		}
		return "not-needed";
	}

	if (!ctx.hasUI) {
		ctx.ui.notify(normalizationInstructions(plan, fieldInfo), "info");
		return "declined";
	}

	const confirmed = await ctx.ui.confirm(label, confirmMessage(plan));
	if (!confirmed) {
		ctx.ui.notify(normalizationInstructions(plan, fieldInfo), "info");
		return "declined";
	}

	const after = await applyFieldChanges(client, fieldInfo, plan);
	const fixed: SingleProjectConfig = {
		...reconciled,
		statusFieldId: fieldInfo.fieldId,
		statusOptions: mapColumns(after).options,
	};
	writeFileSync(join(ctx.cwd, ".forge.toml"), serializeForgeToml(fixed));

	const state = await getBoardState(client, reconciled);
	const migrations = planMigrations(
		state.items,
		reconciled.statusOptions,
		plan,
		mapColumns(after).options,
		reconciled.repo,
	);
	const failed = await applyMigrations(client, reconciled, fieldInfo.fieldId, migrations);

	ctx.ui.notify(formatApplyReport(plan, migrations, failed), "info");
	return "applied";
}

/**
 * Remap configured ids that no longer exist on the board (deleted columns)
 * through setup's mapping rules. Returns the same object when nothing is
 * stale, so callers can tell whether a rewrite happened.
 */
function reconcileStaleIds(
	config: SingleProjectConfig,
	fieldInfo: StatusFieldInfo,
): SingleProjectConfig {
	const boardIds = new Set(fieldInfo.options.map((o) => o.id));
	const stale = Object.values(config.statusOptions).some((id) => !boardIds.has(id));
	if (!stale) return config;
	return {
		...config,
		statusOptions: mapColumns(fieldInfo.options).options,
	};
}

function confirmMessage(plan: NormalizePlan): string {
	const summary = plan.missing
		.map((m) =>
			m.action === "rename"
				? `- rename "${m.currentColumnName}" to "${m.name}" (${m.role}; keeps its cards)`
				: `- add "${m.name}" (${m.role} has no column to claim)`,
		)
		.join("\n");
	return (
		`The board lacks dedicated columns:\n${summary}\n\n` +
		"Apply now? Existing options keep their ids — cards, views and other\n" +
		"repos on this board are unaffected. This repo's .forge.toml is rewritten\n" +
		"and its cards move to the right columns."
	);
}

/** Rewrite the option list: renames carry the id, additions are appended. */
async function applyFieldChanges(
	client: ForgeGitHubClient,
	fieldInfo: StatusFieldInfo,
	plan: NormalizePlan,
): Promise<Array<{ id: string; name: string }>> {
	const renames = new Map(
		plan.missing.filter((m) => m.action === "rename").map((m) => [m.currentOptionId, m.name]),
	);
	const inputs: StatusOptionInput[] = fieldInfo.options.map((o) => ({
		id: o.id,
		name: renames.get(o.id) ?? o.name,
		color: o.color ?? DEFAULT_OPTION_COLOR,
		description: o.description ?? "",
	}));
	for (const m of plan.missing) {
		if (m.action !== "add") continue;
		const current = fieldInfo.options.find((o) => o.id === m.currentOptionId);
		inputs.push({
			name: m.name,
			color: current?.color ?? DEFAULT_OPTION_COLOR,
			description: "",
		});
	}
	return updateStatusOptions(client, fieldInfo.fieldId, inputs);
}

/** Move cards sequentially (rate-limit friendly); collect failures, never abort. */
async function applyMigrations(
	client: ForgeGitHubClient,
	config: SingleProjectConfig,
	fieldId: string,
	migrations: CardMigration[],
): Promise<CardMigration[]> {
	const failed: CardMigration[] = [];
	for (const m of migrations) {
		try {
			await setCardOption(client, config.projectId, fieldId, m.itemId, m.toOptionId);
		} catch {
			failed.push(m);
		}
	}
	return failed;
}

function formatApplyReport(
	plan: NormalizePlan,
	migrations: CardMigration[],
	failed: CardMigration[],
): string {
	const parts = plan.missing.map((m) =>
		m.action === "rename"
			? `renamed "${m.currentColumnName}" to "${m.name}"`
			: `added "${m.name}"`,
	);
	const lines = [`forge: ${parts.join("; ")}.`];
	lines.push(`.forge.toml rewritten; ${migrations.length - failed.length} card(s) moved.`);
	for (const m of failed) {
		lines.push(`! could not move #${m.issueNumber} to "${m.toColumn}" — move it manually.`);
	}
	return lines.join("\n");
}
