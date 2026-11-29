import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import type { SingleProjectConfig } from "../config/forge-toml";
import { parseForgeToml } from "../config/forge-toml";
import type { ForgeGitHubClient } from "../github/client";
import type { StatusFieldInfo, StatusOption, StatusOptionInput } from "../github/board";
import { offerBoardNormalization } from "./board-fix";

const collapsedOptions = {
	backlog: "opt_todo",
	ready: "opt_todo",
	inProgress: "opt_progress",
	inReview: "opt_todo",
	done: "opt_done",
};

function makeConfig(): SingleProjectConfig {
	return {
		repo: "mjaric/smith",
		projectId: "PVT_test",
		statusFieldId: "FID",
		statusOptions: { ...collapsedOptions },
		gate: [],
	};
}

const collapsedField: StatusFieldInfo = {
	fieldId: "FID",
	options: [
		{ id: "opt_todo", name: "Todo", color: "GRAY", description: "keep me" },
		{ id: "opt_blocked", name: "Blocked", color: "RED", description: "" },
		{ id: "opt_progress", name: "In progress", color: "YELLOW", description: "" },
		{ id: "opt_done", name: "Done", color: "GREEN", description: "" },
	],
};

/** Simulate GitHub's field rewrite: ids carried are preserved, new ones minted. */
function applyRewrite(
	field: StatusFieldInfo,
	inputs: StatusOptionInput[],
): { options: StatusOption[] } {
	let minted = 0;
	return {
		options: inputs.map((i) => {
			if (i.id !== undefined) {
				const prev = field.options.find((o) => o.id === i.id);
				return {
					id: i.id,
					name: i.name,
					...(prev?.color !== undefined ? { color: prev.color } : {}),
					...(prev?.description !== undefined ? { description: prev.description } : {}),
				};
			}
			minted++;
			return { id: `new_${minted}`, name: i.name };
		}),
	};
}

interface Call {
	query: string;
	variables: Record<string, unknown>;
}

function mockClient(
	calls: Call[],
	field: StatusFieldInfo,
	opts: { failMoveFor?: string } = {},
): ForgeGitHubClient {
	return {
		rest: {} as ForgeGitHubClient["rest"],
		graphql: async <T>(query: string, variables?: Record<string, unknown>): Promise<T> => {
			calls.push({ query, variables: variables ?? {} });
			if (query.includes("updateProjectV2Field(")) {
				const inputs = (variables?.["options"] as StatusOptionInput[] | undefined) ?? [];
				return { updateProjectV2Field: { projectV2Field: applyRewrite(field, inputs) } } as T;
			}
			if (query.includes("items(first")) {
				return {
					node: {
						owner: { __typename: "User", login: "mjaric" },
						items: {
							nodes: [
								{
									id: "PVTI_1",
									content: {
										number: 1, title: "t", state: "OPEN",
										repository: { nameWithOwner: "mjaric/smith" }, milestone: null,
									},
									fieldValues: {
										nodes: [{ name: "Todo", optionId: "opt_todo", field: { name: "Status" } }],
									},
								},
								{
									id: "PVTI_2",
									content: {
										number: 2, title: "other repo", state: "OPEN",
										repository: { nameWithOwner: "other/repo" }, milestone: null,
									},
									fieldValues: {
										nodes: [{ name: "Todo", optionId: "opt_todo", field: { name: "Status" } }],
									},
								},
							],
						},
					},
				} as T;
			}
			if (query.includes("updateProjectV2ItemFieldValue")) {
				const itemId = (variables?.["itemId"] as string | undefined) ?? "";
				if (opts.failMoveFor === itemId) throw new Error("rate limited");
				return { updateProjectV2ItemFieldValue: { projectV2Item: { id: itemId } } } as T;
			}
			throw new Error(`unexpected query: ${query.slice(0, 60)}`);
		},
	};
}

function makeCtx(confirmed: boolean, hasUI = true) {
	const notifications: Array<{ msg: string; type: string }> = [];
	const cwd = mkdtempSync(join(tmpdir(), "forge-fix-"));
	const ctx = {
		cwd,
		hasUI,
		ui: {
			notify: (msg: string, type: string) => notifications.push({ msg, type }),
			confirm: async () => confirmed,
		},
	} as unknown as ExtensionCommandContext;
	return { ctx, notifications, cwd };
}

describe("offerBoardNormalization", () => {
	it("returns not-needed and writes nothing on a five-column board", async () => {
		const calls: Call[] = [];
		const { ctx, notifications } = makeCtx(true);
		const config = makeConfig();
		config.statusOptions = {
			backlog: "opt_backlog", ready: "opt_ready", inProgress: "opt_progress",
			inReview: "opt_review", done: "opt_done",
		};
		const field: StatusFieldInfo = {
			fieldId: "FID",
			options: [
				{ id: "opt_backlog", name: "Backlog" }, { id: "opt_ready", name: "Ready" },
				{ id: "opt_progress", name: "In progress" }, { id: "opt_review", name: "In review" },
				{ id: "opt_done", name: "Done" },
			],
		};
		const outcome = await offerBoardNormalization(mockClient(calls, field), config, field, ctx, "forge doctor");
		expect(outcome).toBe("not-needed");
		expect(calls).toHaveLength(0);
		expect(notifications).toHaveLength(0);
	});

	it("decline leaves the board untouched and prints rename instructions", async () => {
		const calls: Call[] = [];
		const { ctx, notifications } = makeCtx(false);
		const outcome = await offerBoardNormalization(
			mockClient(calls, collapsedField), makeConfig(), collapsedField, ctx, "forge setup",
		);
		expect(outcome).toBe("declined");
		expect(calls).toHaveLength(0);
		const text = notifications.map((n) => n.msg).join("\n");
		expect(text).toContain("Board left unchanged");
		expect(text).toContain('Rename "Todo" to "Backlog"');
		expect(text).toContain("/forge doctor fix");
	});

	it("apply renames Todo to Backlog (id kept), adds Ready/In review, moves cards", async () => {
		const calls: Call[] = [];
		const { ctx, notifications, cwd } = makeCtx(true);
		const outcome = await offerBoardNormalization(
			mockClient(calls, collapsedField), makeConfig(), collapsedField, ctx, "forge doctor",
		);
		expect(outcome).toBe("applied");

		const rewrite = calls.find((c) => c.query.includes("updateProjectV2Field("));
		const sent = rewrite?.variables["options"] as Array<Record<string, unknown>>;
		expect(sent).toHaveLength(6);
		// Todo renamed in place: same id, first position, color/description kept.
		expect(sent[0]).toEqual({ id: "opt_todo", name: "Backlog", color: "GRAY", description: "keep me" });
		expect(sent[1]).toMatchObject({ id: "opt_blocked", name: "Blocked" });
		// Only Ready and In review are new (no id).
		const added = sent.filter((o) => o["id"] === undefined);
		expect(added.map((o) => o["name"])).toEqual(["Ready", "In review"]);

		const written = parseForgeToml(readFileSync(join(cwd, ".forge.toml"), "utf8")) as SingleProjectConfig;
		expect(written.statusOptions).toEqual({
			backlog: "opt_todo", ready: "new_1", inProgress: "opt_progress",
			inReview: "new_2", done: "opt_done",
		});

		// PVTI_1's primary role (ready) gets a new column; backlog cards stay
		// in the renamed Todo (same id). Only this repo's card moves.
		const moves = calls.filter((c) => c.query.includes("updateProjectV2ItemFieldValue"));
		expect(moves).toHaveLength(1);
		expect(moves[0]?.variables).toMatchObject({
			itemId: "PVTI_1",
			value: { singleSelectOptionId: "new_1" },
		});
		const text = notifications.map((n) => n.msg).join("\n");
		expect(text).toContain('renamed "Todo" to "Backlog"');
		expect(text).toContain("1 card(s) moved");
	});

	it("stale id (deleted Backlog): remaps, renames Todo, creates nothing extra", async () => {
		// The user's exact scenario: Backlog was created then deleted.
		const field: StatusFieldInfo = {
			fieldId: "FID",
			options: [
				{ id: "opt_todo", name: "Todo" },
				{ id: "opt_blocked", name: "Blocked" },
				{ id: "opt_progress", name: "In progress" },
				{ id: "opt_done", name: "Done" },
				{ id: "opt_ready", name: "Ready" },
				{ id: "opt_review", name: "In review" },
			],
		};
		const config = makeConfig();
		config.statusOptions = {
			backlog: "DELETED_backlog", ready: "opt_ready", inProgress: "opt_progress",
			inReview: "opt_review", done: "opt_done",
		};
		const calls: Call[] = [];
		const { ctx, notifications, cwd } = makeCtx(true);
		const outcome = await offerBoardNormalization(mockClient(calls, field), config, field, ctx, "forge doctor");
		expect(outcome).toBe("applied");

		const rewrite = calls.find((c) => c.query.includes("updateProjectV2Field("));
		const sent = rewrite?.variables["options"] as Array<Record<string, unknown>>;
		expect(sent).toHaveLength(6); // no new options at all
		expect(sent.every((o) => o["id"] !== undefined)).toBe(true);
		expect(sent[0]).toMatchObject({ id: "opt_todo", name: "Backlog" });

		const written = parseForgeToml(readFileSync(join(cwd, ".forge.toml"), "utf8")) as SingleProjectConfig;
		expect(written.statusOptions).toEqual({
			backlog: "opt_todo", ready: "opt_ready", inProgress: "opt_progress",
			inReview: "opt_review", done: "opt_done",
		});
		// Cards already sit in dedicated columns after remap: nothing moves.
		expect(calls.filter((c) => c.query.includes("updateProjectV2ItemFieldValue"))).toHaveLength(0);
		expect(notifications.map((n) => n.msg).join("\n")).toContain('renamed "Todo" to "Backlog"');
	});

	it("stale ids but board already canonical: remap config only, no board write", async () => {
		const field: StatusFieldInfo = {
			fieldId: "FID",
			options: [
				{ id: "opt_backlog", name: "Backlog" }, { id: "opt_ready", name: "Ready" },
				{ id: "opt_progress", name: "In progress" }, { id: "opt_review", name: "In review" },
				{ id: "opt_done", name: "Done" },
			],
		};
		const config = makeConfig();
		config.statusOptions = {
			backlog: "GONE", ready: "opt_ready", inProgress: "opt_progress",
			inReview: "opt_review", done: "opt_done",
		};
		const calls: Call[] = [];
		const { ctx, notifications, cwd } = makeCtx(true);
		const outcome = await offerBoardNormalization(mockClient(calls, field), config, field, ctx, "forge doctor");
		expect(outcome).toBe("not-needed");
		expect(calls).toHaveLength(0);
		const written = parseForgeToml(readFileSync(join(cwd, ".forge.toml"), "utf8")) as SingleProjectConfig;
		expect(written.statusOptions.backlog).toBe("opt_backlog");
		expect(notifications.map((n) => n.msg).join("\n")).toContain("remapped stale status ids");
	});

	it("reports a failed card move without aborting the rest", async () => {
		const calls: Call[] = [];
		const { ctx, notifications } = makeCtx(true);
		const outcome = await offerBoardNormalization(
			mockClient(calls, collapsedField, { failMoveFor: "PVTI_1" }),
			makeConfig(), collapsedField, ctx, "forge doctor",
		);
		expect(outcome).toBe("applied");
		const text = notifications.map((n) => n.msg).join("\n");
		expect(text).toContain("could not move #1");
		expect(text).toContain("0 card(s) moved");
	});

	it("without UI prints instructions instead of prompting", async () => {
		const calls: Call[] = [];
		const { ctx, notifications } = makeCtx(true, false);
		const outcome = await offerBoardNormalization(
			mockClient(calls, collapsedField), makeConfig(), collapsedField, ctx, "forge doctor",
		);
		expect(outcome).toBe("declined");
		expect(calls).toHaveLength(0);
		expect(notifications.map((n) => n.msg).join("\n")).toContain("Board left unchanged");
	});
});
