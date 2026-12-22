import { describe, expect, it } from "bun:test";
import {
	buildChangelog,
	formatChangelog,
	matchesMilestone,
	type ChangelogBoardItem,
} from "./changelog";

const items: ChangelogBoardItem[] = [
	{
		issueNumber: 12,
		title: "Add storage",
		role: "done",
		milestone: "Slice 1 — Model core",
	},
	{
		issueNumber: 5,
		title: "Smoke test",
		role: "done",
		milestone: "Slice 0 — Bootstrap",
	},
	{
		issueNumber: 20,
		title: "Not merged yet",
		role: "inReview",
		milestone: "Slice 1 — Model core",
	},
	{
		issueNumber: 13,
		title: "Docs refresh",
		role: "done",
		milestone: null,
	},
	{
		issueNumber: 30,
		title: "Later slice work",
		role: "done",
		milestone: "Slice 10 — Later",
	},
];

describe("matchesMilestone", () => {
	it("matches a numeric filter by Slice N prefix with a digit boundary", () => {
		expect(matchesMilestone("Slice 1 — Model core", "1")).toBe(true);
		expect(matchesMilestone("Slice 1", "1")).toBe(true);
		expect(matchesMilestone("Slice 10 — Later", "1")).toBe(false);
		expect(matchesMilestone("Slice 0 — Bootstrap", "1")).toBe(false);
		expect(matchesMilestone(null, "1")).toBe(false);
	});

	it("matches a non-numeric filter by exact title and blank by all", () => {
		expect(matchesMilestone("Slice 1 — Model core", "Slice 1 — Model core")).toBe(true);
		expect(matchesMilestone("Slice 1 — Model core", "Slice 1")).toBe(false);
		expect(matchesMilestone(null, " ")).toBe(true);
		expect(matchesMilestone("Slice 1 — Model core", " 1 ")).toBe(true);
	});
});

describe("buildChangelog", () => {
	it("drafts Unreleased Done bullets sorted by issue number", () => {
		expect(buildChangelog(items)).toBe(
			[
				"## [Unreleased]",
				"",
				"### Done",
				"",
				"- #5 Smoke test (Slice 0 — Bootstrap)",
				"- #12 Add storage (Slice 1 — Model core)",
				"- #13 Docs refresh",
				"- #30 Later slice work (Slice 10 — Later)",
			].join("\n"),
		);
	});

	it("filters by milestone number and excludes other slices", () => {
		const text = buildChangelog(items, { milestone: "1" });
		expect(text).toContain("- #12 Add storage (Slice 1 — Model core)");
		expect(text).not.toContain("#5");
		expect(text).not.toContain("#13");
		expect(text).not.toContain("#30");
	});

	it("filters by exact milestone title", () => {
		const text = buildChangelog(items, { milestone: "Slice 10 — Later" });
		expect(text).toContain("- #30 Later slice work (Slice 10 — Later)");
		expect(text).not.toContain("#12");
	});

	it("returns an empty draft when nothing matches", () => {
		expect(buildChangelog(items, { milestone: "Slice 9" })).toBe("");
		expect(buildChangelog([], {})).toBe("");
	});
});

describe("formatChangelog", () => {
	it("returns the draft unchanged when non-empty", () => {
		const draft = buildChangelog(items);
		expect(formatChangelog(draft, { repo: "owner/repo" })).toBe(draft);
	});

	it("explains an empty draft with milestone, repo, or plain scope", () => {
		expect(formatChangelog("", { milestone: "Slice 9", repo: "owner/repo" })).toBe(
			'No done issues found for milestone "Slice 9".',
		);
		expect(formatChangelog("", { repo: "owner/repo" })).toBe(
			"No done issues found for owner/repo.",
		);
		expect(formatChangelog("", {})).toBe("No done issues found.");
	});
});
