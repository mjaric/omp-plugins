/**
 * Deterministic issue creation for `/forge decompose`.
 *
 * The decomposer LLM returns a structured plan; forge validates it without
 * judgment (REQ ids resolve, ADR paths exist, dependency indexes point only
 * backwards), renders the implementation-task body, ensures the `impl` +
 * `slice-<name>` labels exist, resolves the milestone by title, and creates
 * issues sequentially so `dependsOn` indexes become real `Blocked by #N`
 * lines. The same module backs the `forge_create_issues` agent tool.
 */

import { REQ_ID_RE } from "../design/check-docs";
import type { SingleProjectConfig } from "../config/forge-toml";
import type { ForgeGitHubClient } from "../github/client";
import type { DefinedRequirements } from "./trace";
import {
	IMPL_LABEL,
	formatMilestoneGuidance,
	manualLabelCommands,
	parseRepoSlug,
	sliceLabelDefinition,
	sliceLabelName,
	type LabelDefinition,
} from "./bootstrap";

/** One issue in a decompose plan. */
export interface PlannedIssue {
	title: string;
	scope: string;
	specReferences: string[];
	acceptance: Array<{ reqId: string; test: string }>;
	/** Indexes into `IssueCreationPlan.issues` (earlier issues only). */
	dependsOn?: number[];
	notes?: string;
	/** Optional plan-level estimate (e.g. `2h`, `3 points`); rendered in Notes. */
	estimate?: string;
}

/** Structured plan emitted by `/forge decompose`. */
export interface IssueCreationPlan {
	slice: string;
	milestone?: string;
	issues: PlannedIssue[];
}

/** One issue created on GitHub, in plan order. */
export interface CreatedIssue {
	index: number;
	number: number;
	title: string;
	url: string;
}

/** Creation report returned to the tool/command. */
export interface IssueCreationReport {
	slice: string;
	created: CreatedIssue[];
}

/** Optional repo-relative existence check for ADR references. */
export interface IssuePlanFs {
	exists(repoRelativePath: string): boolean;
}

/** Inputs for deterministic plan validation. */
export interface ValidateIssuePlanOptions {
	/** Definitions from docs/requirements when available; omitted skips the check. */
	definedRequirements?: DefinedRequirements;
	/** Optional ADR existence check (repo-relative paths). */
	fs?: IssuePlanFs;
}

/** Validation outcome with actionable messages. */
export interface IssuePlanValidation {
	ok: boolean;
	errors: string[];
}

const ADR_REF_RE = /^docs\/adr\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.md$/;

function isAdrReference(token: string): boolean {
	if (!ADR_REF_RE.test(token)) return false;
	return !token.split("/").some((segment) => segment === "." || segment === "..");
}

function validateSpecReference(
	label: string,
	rawReference: string,
	options: ValidateIssuePlanOptions,
	errors: string[],
): void {
	const reference = rawReference.trim();
	if (reference.length === 0) {
		errors.push(`${label}: empty spec reference`);
		return;
	}
	if (REQ_ID_RE.test(reference)) {
		const defined = options.definedRequirements;
		if (defined?.available === true && !defined.byId.has(reference)) {
			errors.push(`${label}: spec reference ${reference} is not defined in docs/requirements/`);
		}
		return;
	}
	if (isAdrReference(reference)) {
		if (options.fs !== undefined && !options.fs.exists(reference)) {
			errors.push(`${label}: spec reference ${reference} does not exist`);
		}
		return;
	}
	errors.push(
		`${label}: spec reference "${reference}" is neither a REQ id ` +
			"(REQ-<DOMAIN>-<NNN>) nor a docs/adr/*.md path",
	);
}

function validateAcceptance(
	label: string,
	acceptance: PlannedIssue["acceptance"],
	options: ValidateIssuePlanOptions,
	errors: string[],
): void {
	if (!Array.isArray(acceptance) || acceptance.length === 0) {
		errors.push(`${label}: acceptance must not be empty (one entry per REQ id with a named test)`);
		return;
	}
	acceptance.forEach((entry, acceptanceIndex) => {
		const at = `${label}: acceptance[${acceptanceIndex}]`;
		const reqId = typeof entry.reqId === "string" ? entry.reqId.trim() : "";
		const test = typeof entry.test === "string" ? entry.test.trim() : "";
		if (!REQ_ID_RE.test(reqId)) {
			errors.push(`${at}: reqId "${String(entry.reqId)}" is not a valid REQ id (REQ-<DOMAIN>-<NNN>)`);
		} else if (options.definedRequirements?.available === true) {
			if (!options.definedRequirements.byId.has(reqId)) {
				errors.push(`${at}: ${reqId} is not defined in docs/requirements/`);
			}
		}
		if (test.length === 0) {
			errors.push(`${at}: named test is required (verified by \`test_name\`)`);
		}
	});
}

function validateDependsOn(
	label: string,
	index: number,
	dependsOn: readonly number[],
	errors: string[],
): void {
	if (!Array.isArray(dependsOn)) {
		errors.push(`${label}: dependsOn must be an array of earlier issue indexes`);
		return;
	}
	const seen = new Set<number>();
	for (const dependency of dependsOn) {
		if (!Number.isInteger(dependency) || dependency < 0) {
			errors.push(
				`${label}: dependsOn entry ${String(dependency)} must be a non-negative integer index`,
			);
			continue;
		}
		if (dependency >= index) {
			errors.push(
				`${label}: dependsOn[${dependency}] must reference an earlier issue index (< ${index})`,
			);
			continue;
		}
		if (seen.has(dependency)) {
			errors.push(`${label}: dependsOn lists index ${dependency} more than once`);
			continue;
		}
		seen.add(dependency);
	}
}

function validateIssue(
	issue: PlannedIssue,
	index: number,
	titles: Map<string, number>,
	options: ValidateIssuePlanOptions,
	errors: string[],
): void {
	const rawTitle = typeof issue.title === "string" ? issue.title.trim() : "";
	const label = rawTitle.length > 0 ? `issue ${index} "${rawTitle}"` : `issue ${index}`;
	if (rawTitle.length === 0) {
		errors.push(`issue ${index}: title is required`);
	} else {
		const key = rawTitle.toLowerCase();
		const first = titles.get(key);
		if (first !== undefined) {
			errors.push(`${label}: duplicate title (first used by issue ${first})`);
		} else {
			titles.set(key, index);
		}
	}
	if (typeof issue.scope !== "string" || issue.scope.trim().length === 0) {
		errors.push(`${label}: scope is required`);
	}
	if (!Array.isArray(issue.specReferences) || issue.specReferences.length === 0) {
		errors.push(
			`${label}: specReferences must not be empty (list REQ ids and/or docs/adr/*.md paths)`,
		);
	} else {
		for (const reference of issue.specReferences) {
			validateSpecReference(label, reference, options, errors);
		}
	}
	validateAcceptance(label, issue.acceptance, options, errors);
	if (issue.dependsOn !== undefined) {
		validateDependsOn(label, index, issue.dependsOn, errors);
	}
	if (
		issue.estimate !== undefined &&
		(typeof issue.estimate !== "string" || issue.estimate.trim().length === 0)
	) {
		errors.push(`${label}: estimate must not be empty when provided`);
	}
}

/** Validate a decompose plan deterministically; all errors are collected. */
export function validateIssueCreationPlan(
	plan: IssueCreationPlan,
	options: ValidateIssuePlanOptions = {},
): IssuePlanValidation {
	const errors: string[] = [];
	if (typeof plan.slice !== "string" || plan.slice.trim().length === 0) {
		errors.push("slice is required (the implementation guide slice name)");
	}
	if (plan.milestone !== undefined && plan.milestone.trim().length === 0) {
		errors.push("milestone must not be empty when provided");
	}
	if (!Array.isArray(plan.issues) || plan.issues.length === 0) {
		errors.push("issues must contain at least one issue");
		return { ok: false, errors };
	}
	const titles = new Map<string, number>();
	plan.issues.forEach((issue, index) => {
		validateIssue(issue, index, titles, options, errors);
	});
	return { ok: errors.length === 0, errors };
}

type GateInput = string | readonly string[];

function gateList(input: GateInput | undefined): string[] {
	if (input === undefined) return [];
	if (typeof input === "string") return [input];
	return [...input];
}

function uniqueGateCommands(
	gateCommands: GateInput,
	configGate: GateInput,
): string[] {
	const commands: string[] = [];
	for (const raw of [...gateList(gateCommands), ...gateList(configGate)]) {
		const command = raw.trim();
		if (command.length > 0 && !commands.includes(command)) commands.push(command);
	}
	return commands;
}

/** Render the implementation-task issue body for one planned issue. */
export function renderIssueBody(
	issue: PlannedIssue,
	resolvedBlockers: readonly number[],
	gateCommands: GateInput = [],
	configGate: GateInput = [],
): string {
	const references = issue.specReferences.map((reference) => `- \`${reference.trim()}\``);
	const blockers =
		resolvedBlockers.length === 0
			? ["None"]
			: resolvedBlockers.map((blocker) => `Blocked by #${blocker}`);
	const acceptance = issue.acceptance.map(
		(entry) =>
			`- [ ] \`${entry.reqId.trim()}\`: verified by \`${entry.test.trim()}\``,
	);
	for (const command of uniqueGateCommands(gateCommands, configGate)) {
		acceptance.push(`- [ ] Gate: \`${command}\``);
	}
	const notes = issue.notes?.trim() ?? "";
	const estimate = issue.estimate?.trim() ?? "";
	const noteBlocks: string[] = [];
	if (estimate.length > 0) noteBlocks.push(`Estimate: ${estimate}`);
	if (notes.length > 0) noteBlocks.push(notes);
	const notesBody = noteBlocks.length > 0 ? noteBlocks.join("\n\n") : "None";
	return [
		"## Scope",
		"",
		issue.scope.trim(),
		"",
		"## Spec references",
		"",
		...(references.length > 0 ? references : ["- None"]),
		"",
		"## Dependencies",
		"",
		...blockers,
		"",
		"## Acceptance",
		"",
		...acceptance,
		"",
		"## Notes",
		"",
		notesBody,
		"",
	].join("\n");
}

/** Client surface used by issue creation (the shared forge GitHub client). */
export type IssueCreationClient = ForgeGitHubClient;

/** Inputs for issue creation beyond the plan itself. */
export type CreateIssuesOptions = ValidateIssuePlanOptions;

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function requireRepo(config: SingleProjectConfig): { owner: string; name: string } {
	const repo = parseRepoSlug(config.repo);
	if (repo === null) throw new Error(`invalid repo "${config.repo}" — expected owner/name.`);
	return repo;
}

async function ensureLabelsExist(
	client: IssueCreationClient,
	repo: { owner: string; name: string },
	fullRepo: string,
	required: readonly LabelDefinition[],
): Promise<void> {
	let names: string[];
	try {
		const response = await client.rest.issues.listLabelsForRepo({
			owner: repo.owner,
			repo: repo.name,
			per_page: 100,
		});
		names = response.data.map((label) => label.name ?? "");
	} catch (error) {
		throw new Error(`could not list labels on ${fullRepo}: ${errorText(error)}`);
	}
	const existing = new Set(names.map((name) => name.toLowerCase()));
	const missing = required.filter((definition) => !existing.has(definition.name.toLowerCase()));
	if (missing.length === 0) return;
	const list = missing.map((definition) => definition.name).join(", ");
	throw new Error(
		`missing repo label(s) on ${fullRepo}: ${list}. Run /forge update to bootstrap ` +
			`labels, or create them manually:\n${manualLabelCommands(fullRepo, missing)}`,
	);
}

async function resolveMilestoneNumber(
	client: IssueCreationClient,
	repo: { owner: string; name: string },
	fullRepo: string,
	title: string,
): Promise<number> {
	const wanted = title.trim();
	let milestones: Array<{ number: number; title?: string | null }>;
	try {
		const response = await client.rest.issues.listMilestones({
			owner: repo.owner,
			repo: repo.name,
			state: "all",
			per_page: 100,
		});
		milestones = response.data;
	} catch (error) {
		throw new Error(`could not list milestones on ${fullRepo}: ${errorText(error)}`);
	}
	const match = milestones.find((milestone) => (milestone.title ?? "").trim() === wanted);
	if (match !== undefined) return match.number;
	const quoted = wanted.replaceAll("'", "'\\''");
	throw new Error(
		`milestone "${wanted}" not found on ${fullRepo}. ` +
			`${formatMilestoneGuidance(fullRepo, [])}\n` +
			`Create this milestone first: gh api repos/${fullRepo}/milestones ` +
			`-f title='${quoted}'`,
	);
}

function dependencyNumbers(
	issue: PlannedIssue,
	index: number,
	created: readonly CreatedIssue[],
): number[] {
	return (issue.dependsOn ?? []).map((dependency) => {
		const blocker = created[dependency];
		if (blocker === undefined) {
			throw new Error(`issue ${index}: dependency index ${dependency} has no created issue`);
		}
		return blocker.number;
	});
}

/**
 * Validate the plan, ensure labels/milestone exist, and create issues
 * sequentially. Throws an Error with an actionable message on failure.
 */
export async function createIssuesFromPlan(
	client: IssueCreationClient,
	config: SingleProjectConfig,
	slice: string,
	plan: IssueCreationPlan,
	options: CreateIssuesOptions = {},
): Promise<IssueCreationReport> {
	const trimmedSlice = slice.trim();
	if (trimmedSlice.length === 0) {
		throw new Error("slice is required — pass the implementation guide slice name.");
	}
	if (plan.slice.trim().length > 0 && plan.slice.trim() !== trimmedSlice) {
		throw new Error(`plan slice "${plan.slice}" does not match slice "${trimmedSlice}".`);
	}
	const validatedPlan: IssueCreationPlan = { ...plan, slice: trimmedSlice };
	const validation = validateIssueCreationPlan(validatedPlan, options);
	if (!validation.ok) throw new Error(validation.errors.join("\n"));

	const repo = requireRepo(config);
	const sliceLabel = sliceLabelName(trimmedSlice);
	const requiredLabels = [IMPL_LABEL, sliceLabelDefinition(trimmedSlice)];
	await ensureLabelsExist(client, repo, config.repo, requiredLabels);

	let milestoneNumber: number | undefined;
	if (plan.milestone !== undefined) {
		milestoneNumber = await resolveMilestoneNumber(
			client,
			repo,
			config.repo,
			plan.milestone,
		);
	}

	const created: CreatedIssue[] = [];
	for (const [index, issue] of plan.issues.entries()) {
		const resolvedBlockers = dependencyNumbers(issue, index, created);
		const body = renderIssueBody(issue, resolvedBlockers, config.gate, config.gate);
		const baseParams = {
			owner: repo.owner,
			repo: repo.name,
			title: issue.title.trim(),
			body,
			labels: [IMPL_LABEL.name, sliceLabel],
		};
		const params =
			milestoneNumber !== undefined
				? { ...baseParams, milestone: milestoneNumber }
				: baseParams;
		try {
			const response = await client.rest.issues.create(params);
			created.push({
				index,
				number: response.data.number,
				title: response.data.title ?? issue.title,
				url: response.data.html_url ?? "",
			});
		} catch (error) {
			const done =
				created.length > 0
					? ` (created so far: ${created.map((item) => `#${item.number}`).join(", ")})`
					: "";
			throw new Error(`issue ${index} "${issue.title}": ${errorText(error)}${done}`);
		}
	}
	return { slice: trimmedSlice, created };
}

/** Format an issue-creation report for the tool/user. */
export function formatIssueCreationReport(report: IssueCreationReport): string {
	const lines = [
		`Forge create issues — slice "${report.slice}": created ${report.created.length} issue(s).`,
	];
	for (const item of report.created) {
		lines.push(`  [${item.index}] #${item.number} ${item.title}`);
		if (item.url.length > 0) lines.push(`      ${item.url}`);
	}
	return lines.join("\n");
}
