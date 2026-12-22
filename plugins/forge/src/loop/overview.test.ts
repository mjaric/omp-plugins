import { describe, expect, it } from "bun:test";
import { activeMilestone, formatOverviewLine, type OverviewItem } from "./overview";

function item(
	role: string | null,
	milestone: string | null,
	status = role ?? "Todo",
): OverviewItem {
	return { status, role, milestone };
}

describe("activeMilestone", () => {
	it("picks the first milestone with open non-done items", () => {
		const items = [
			item("done", "Slice 0 — Bootstrap"),
			item("done", "Slice 0 — Bootstrap"),
			item("done", "Slice 1 — Model core"),
			item("inReview", "Slice 1 — Model core"),
			item("backlog", "Slice 2 — API"),
		];
		expect(activeMilestone(items)).toEqual({
			name: "Slice 1 — Model core",
			done: 1,
			total: 2,
		});
	});

	it("returns null when every milestone is done or items have no milestone", () => {
		expect(
			activeMilestone([item("done", "Slice 0 — Bootstrap"), item("ready", null)]),
		).toBeNull();
		expect(activeMilestone([])).toBeNull();
	});

	it("keeps first-encountered milestone order deterministic", () => {
		const items = [
			item("ready", "Slice 2 — API"),
			item("ready", "Slice 1 — Model core"),
		];
		expect(activeMilestone(items)?.name).toBe("Slice 2 — API");
	});
});

describe("formatOverviewLine", () => {
	it("includes role counts and active milestone progress", () => {
		const items = [
			item("backlog", "Slice 1 — Model core"),
			item("ready", "Slice 1 — Model core"),
			item("inProgress", "Slice 1 — Model core"),
			item("inReview", "Slice 1 — Model core"),
			item("done", "Slice 1 — Model core"),
			item("done", null),
		];
		expect(formatOverviewLine("owner/repo", items)).toBe(
			"owner/repo: 6 total — 1 backlog, 1 ready, 1 in progress, 1 in review, 2 done" +
				" · Slice 1 — Model core 1/5",
		);
	});

	it("says no active milestone when only done items exist", () => {
		const items = [item("done", "Slice 0 — Bootstrap"), item("done", null)];
		expect(formatOverviewLine("owner/repo", items)).toBe(
			"owner/repo: 2 total — 0 backlog, 0 ready, 0 in progress, 0 in review, 2 done" +
				" · no active milestone",
		);
	});

	it("falls back to status when role is null", () => {
		const items = [item(null, "Slice 1 — Model core", "In progress")];
		expect(formatOverviewLine("owner/repo", items)).toContain(
			"1 in progress",
		);
		expect(formatOverviewLine("owner/repo", items)).toContain(
			"Slice 1 — Model core 0/1",
		);
	});
});
