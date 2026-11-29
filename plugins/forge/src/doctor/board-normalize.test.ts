import { describe, expect, it } from "bun:test";
import type { StatusOptions } from "../config/forge-toml";
import type { BoardItem, StatusFieldInfo } from "../github/board";
import {
	CANONICAL_COLUMN_NAMES,
	normalizationInstructions,
	planMigrations,
	planNormalization,
} from "./board-normalize";

const collapsedOptions: StatusOptions = {
	backlog: "opt_todo",
	ready: "opt_todo",
	inProgress: "opt_progress",
	inReview: "opt_todo",
	done: "opt_done",
};

const collapsedField: StatusFieldInfo = {
	fieldId: "FID",
	options: [
		{ id: "opt_todo", name: "Todo" },
		{ id: "opt_blocked", name: "Blocked" },
		{ id: "opt_progress", name: "In progress" },
		{ id: "opt_done", name: "Done" },
	],
};

const fiveField: StatusFieldInfo = {
	fieldId: "FID",
	options: [
		{ id: "opt_backlog", name: "Backlog" },
		{ id: "opt_ready", name: "Ready" },
		{ id: "opt_progress", name: "In progress" },
		{ id: "opt_review", name: "In review" },
		{ id: "opt_done", name: "Done" },
	],
};

const fiveOptions: StatusOptions = {
	backlog: "opt_backlog",
	ready: "opt_ready",
	inProgress: "opt_progress",
	inReview: "opt_review",
	done: "opt_done",
};

/** The user's real scenario: Backlog column deleted, Ready/In review remain. */
const postDeleteField: StatusFieldInfo = {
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

function item(overrides: Partial<BoardItem>): BoardItem {
	return {
		itemId: "PVTI_1",
		issueNumber: 1,
		title: "t",
		state: "OPEN",
		status: "Todo",
		optionId: "opt_todo",
		role: "ready",
		slice: null,
		milestone: null,
		...overrides,
	};
}

describe("planNormalization", () => {
	it("one role claims the shared column by rename; the rest get new columns", () => {
		const plan = planNormalization(collapsedOptions, collapsedField);
		expect(plan.missing.map((m) => m.role)).toEqual(["backlog", "ready", "inReview"]);
		expect(plan.missing.map((m) => m.name)).toEqual(["Backlog", "Ready", "In review"]);
		expect(plan.missing.map((m) => m.action)).toEqual(["rename", "add", "add"]);
		expect(plan.missing[0]).toMatchObject({ currentColumnName: "Todo", currentOptionId: "opt_todo" });
	});

	it("after a Backlog deletion, only backlog needs work: rename Todo", () => {
		// Config already remapped by reconcile: backlog shares Todo again.
		const options: StatusOptions = {
			backlog: "opt_todo",
			ready: "opt_ready",
			inProgress: "opt_progress",
			inReview: "opt_review",
			done: "opt_done",
		};
		const plan = planNormalization(options, postDeleteField);
		expect(plan.missing).toHaveLength(1);
		expect(plan.missing[0]).toMatchObject({
			role: "backlog", name: "Backlog", currentColumnName: "Todo", action: "rename",
		});
	});

	it("plans an add when the configured column no longer exists", () => {
		const field: StatusFieldInfo = {
			fieldId: "FID",
			options: fiveField.options.filter((o) => o.id !== "opt_backlog"),
		};
		const options = { ...fiveOptions, backlog: "GONE" };
		const plan = planNormalization(options, field);
		expect(plan.missing).toHaveLength(1);
		expect(plan.missing[0]).toMatchObject({ role: "backlog", action: "add" });
	});

	it("needs nothing on a five-column board", () => {
		expect(planNormalization(fiveOptions, fiveField).missing).toHaveLength(0);
	});

	it("never flags letter case: odd casing still maps, no rename planned", () => {
		const oddField: StatusFieldInfo = {
			fieldId: "FID",
			options: fiveField.options.map((o) => ({ ...o, name: o.name.toUpperCase() })),
		};
		expect(planNormalization(fiveOptions, oddField).missing).toHaveLength(0);
	});

	it("flags every role sharing a column when config points two roles at one option", () => {
		const options = { ...fiveOptions, ready: "opt_backlog" };
		const plan = planNormalization(options, fiveField);
		expect(plan.missing.map((m) => m.role)).toEqual(["backlog", "ready"]);
	});
});

describe("planMigrations", () => {
	const plan = planNormalization(collapsedOptions, collapsedField);
	const newIds = { backlog: "new_backlog", ready: "new_ready", inReview: "new_review" };

	it("moves cards whose primary role gets a dedicated column", () => {
		const items = [
			item({ itemId: "PVTI_1", issueNumber: 1, role: "ready" }),
			item({ itemId: "PVTI_2", issueNumber: 2, role: "backlog" }),
			item({ itemId: "PVTI_3", issueNumber: 3, role: "inReview" }),
		];
		const migrations = planMigrations(items, collapsedOptions, plan, newIds, "o/r");
		expect(migrations.map((m) => m.toColumn)).toEqual(["Ready", "Backlog", "In review"]);
		expect(migrations.map((m) => m.toOptionId)).toEqual(["new_ready", "new_backlog", "new_review"]);
		expect(migrations[0]?.itemId).toBe("PVTI_1");
		expect(migrations[0]?.repo).toBe("o/r");
	});

	it("never moves a card whose column was only renamed (same id)", () => {
		const items = [item({ itemId: "PVTI_1", role: "backlog" })];
		const renamedIds = { backlog: "opt_todo", ready: "new_ready", inReview: "new_review" };
		expect(planMigrations(items, collapsedOptions, plan, renamedIds, "o/r")).toHaveLength(0);
	});

	it("leaves cards in dedicated columns alone", () => {
		const items = [
			item({ optionId: "opt_progress", role: "inProgress", status: "In progress" }),
			item({ optionId: "opt_done", role: "done", status: "Done" }),
		];
		expect(planMigrations(items, collapsedOptions, plan, newIds, "o/r")).toHaveLength(0);
	});

	it("never invents a state for cards without a status", () => {
		const items = [item({ optionId: null, role: null, status: "(none)" })];
		expect(planMigrations(items, collapsedOptions, plan, newIds, "o/r")).toHaveLength(0);
	});

	it("skips a role whose new column id could not be resolved", () => {
		const items = [item({ role: "inReview" })];
		expect(planMigrations(items, collapsedOptions, plan, { ready: "new_ready" }, "o/r"))
			.toHaveLength(0);
	});
});

describe("normalizationInstructions", () => {
	it("tells the user to rename the claimed column, add only the unclaimable", () => {
		const plan = planNormalization(collapsedOptions, collapsedField);
		const text = normalizationInstructions(plan, collapsedField);
		expect(text).toContain('Rename "Todo" to "Backlog"');
		expect(text).toContain('Add a "Ready" option');
		expect(text).toContain('Add a "In review" option');
		expect(text).toContain("/forge setup");
		expect(text).toContain("/forge doctor fix");
		expect(text).toContain("FID");
		expect(text).toContain("Board left unchanged");
	});

	it("describes an add when no column can be claimed", () => {
		const field: StatusFieldInfo = {
			fieldId: "FID",
			options: fiveField.options.filter((o) => o.id !== "opt_backlog"),
		};
		const options = { ...fiveOptions, backlog: "GONE" };
		const text = normalizationInstructions(planNormalization(options, field), field);
		expect(text).toContain('Add a "Backlog" option');
	});

	it("covers every canonical role name", () => {
		expect(Object.keys(CANONICAL_COLUMN_NAMES)).toEqual([
			"backlog", "ready", "inProgress", "inReview", "done",
		]);
	});
});
