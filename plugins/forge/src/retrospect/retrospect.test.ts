import { describe, expect, it } from "bun:test";
import {
	analyzeFindings,
	buildRecommendations,
	buildSummary,
	filterDoneItems,
	generateRetrospect,
	type RetrospectInput,
} from "./retrospect";
import type { BoardItem } from "../github/board";
import type { ForgeGitHubClient } from "../github/client";
import type { SingleProjectConfig } from "../config/forge-toml";

interface MakeItemOptions {
	milestone?: string | null;
	role?: BoardItem["role"];
}

/** Helper: make a board item. */
function makeItem(
	number: number,
	status: string,
	options: MakeItemOptions = {},
): BoardItem {
	const role: BoardItem["role"] = options.role !== undefined
		? options.role
		: status === "Done" || status === "done" ? "done" : "backlog";
	return {
		itemId: `PVTI_${number}`,
		optionId: null,
		issueNumber: number,
		title: `Issue ${number}`,
		state: "CLOSED",
		status,
		role,
		slice: null,
		milestone: options.milestone ?? null,
	};
}

/** Helper: telemetry report shape expected by analyzeFindings. */
function makeTelemetryReport(overrides: Partial<{
	totalTurns: number;
	totalToolErrors: number;
	retryTurns: number;
	patterns: Array<{ id: string; description: string }>;
}> = {}) {
	return {
		totalTurns: 0,
		totalToolErrors: 0,
		retryTurns: 0,
		patterns: [],
		...overrides,
	};
}

describe("retrospect filterDoneItems", () => {
	it("keeps Done cards by canonical role, not the board column label", () => {
		const items = [
			makeItem(1, "Done"),
			makeItem(2, "Shipped", { role: "done" }),
			makeItem(3, "done", { role: "backlog" }),
			makeItem(4, "In review", { role: "inReview" }),
		];
		expect(filterDoneItems(items).map((i) => i.issueNumber)).toEqual([1, 2]);
	});

	it("filters by milestone number using the changelog matcher", () => {
		const items = [
			makeItem(1, "Done", { milestone: "Slice 1 — Model core" }),
			makeItem(2, "Done", { milestone: "Slice 10 — Later" }),
			makeItem(3, "Done", { milestone: "Slice 0 — Bootstrap" }),
			makeItem(4, "Done", { milestone: null }),
		];
		expect(filterDoneItems(items, 1).map((i) => i.issueNumber)).toEqual([1]);
		expect(filterDoneItems(items, 0).map((i) => i.issueNumber)).toEqual([3]);
		expect(filterDoneItems(items, 2)).toEqual([]);
	});
});

describe("retrospect buildSummary", () => {
	const report = { totalTurns: 3 };

	it("counts completed issues, linked PRs, and telemetry turns", () => {
		const summary = buildSummary(
			[makeItem(1, "Done")],
			[{ issueNumber: 1, prNumber: 10, ciStatus: "pass" }],
			report,
			"project-sessions",
		);
		expect(summary).toBe("1 issues completed, 1 PRs linked, 3 turns of telemetry analyzed.");
	});

	it("notes a current-session telemetry fallback", () => {
		const summary = buildSummary([], [], report, "current-session");
		expect(summary).toContain("3 turns of telemetry analyzed");
		expect(summary).toContain("current session");
	});
});

describe("retrospect generateRetrospect", () => {
	const config: SingleProjectConfig = {
		repo: "acme/app",
		projectId: "PVT_1",
		statusFieldId: "F_status",
		statusOptions: {
			backlog: "o_backlog",
			ready: "o_backlog",
			inProgress: "o_progress",
			inReview: "o_review",
			done: "o_done",
		},
		gate: [],
	};

	function boardNode(items: Array<{ number: number; title: string; milestone: string | null; label: string; optionId: string }>) {
		return {
			node: {
				owner: { __typename: "User", login: "acme" },
				items: {
					nodes: items.map((item) => ({
						id: `PVTI_${item.number}`,
						content: {
							number: item.number,
							title: item.title,
							state: "CLOSED",
							repository: { nameWithOwner: "acme/app" },
							milestone: item.milestone === null ? null : { title: item.milestone },
						},
						fieldValues: {
							nodes: [{
								name: item.label,
								optionId: item.optionId,
								field: { name: "Status" },
							}],
						},
					})),
				},
			},
		};
	}

	function fakeClient(items: Parameters<typeof boardNode>[0]): ForgeGitHubClient {
		return {
			graphql: async () => boardNode(items),
			rest: {
				issues: { listEventsForTimeline: async () => ({ data: [] }) },
			},
		} as unknown as ForgeGitHubClient;
	}

	const telemetry = [{
		ts: 1,
		turnIndex: 0,
		thinkingLevel: "medium",
		model: undefined,
		provider: undefined,
		toolCalls: 2,
		toolErrors: 0,
		hadRetry: false,
	}];

	it("counts Done cards and applies the milestone filter", async () => {
		const client = fakeClient([
			{ number: 1, title: "One", milestone: "Slice 1 — Core", label: "Done", optionId: "o_done" },
			{ number: 2, title: "Two", milestone: "Slice 1 — Core", label: "Done", optionId: "o_done" },
			{ number: 3, title: "Three", milestone: "Slice 2 — Next", label: "Done", optionId: "o_done" },
			{ number: 4, title: "Four", milestone: "Slice 1 — Core", label: "In review", optionId: "o_review" },
		]);

		const filtered: RetrospectInput = {
			milestoneNumber: 1,
			telemetryEntries: telemetry,
			telemetrySource: "project-sessions",
		};
		const report = await generateRetrospect(client, config, filtered);
		expect(report.summary).toBe("2 issues completed, 0 PRs linked, 1 turns of telemetry analyzed.");

		const all = await generateRetrospect(client, config, {
			telemetryEntries: telemetry,
			telemetrySource: "project-sessions",
		});
		expect(all.summary).toBe("3 issues completed, 0 PRs linked, 1 turns of telemetry analyzed.");
	});
});

describe("retrospect analyzeFindings", () => {
	it("reports delivery finding for completed items", () => {
		const items = [makeItem(1, "done"), makeItem(2, "done")];
		const findings = analyzeFindings(items, [], makeTelemetryReport());
		const delivery = findings.find((f) => f.category === "delivery");
		expect(delivery?.description).toContain("2 issue(s)");
	});

	it("reports workflow finding for missing PRs", () => {
		const prData = [
			{ issueNumber: 1, prNumber: null, ciStatus: "none" },
		];
		const findings = analyzeFindings([], prData, makeTelemetryReport());
		const workflow = findings.find((f) => f.category === "workflow");
		expect(workflow?.description).toContain("no linked PR");
	});

	it("reports quality finding for failed CI", () => {
		const prData = [
			{ issueNumber: 1, prNumber: 10, ciStatus: "fail" },
		];
		const findings = analyzeFindings([], prData, makeTelemetryReport());
		const quality = findings.find((f) => f.category === "quality");
		expect(quality?.description).toContain("failing CI");
	});

	it("reports efficiency finding for tool errors", () => {
		const findings = analyzeFindings([], [], makeTelemetryReport({
			totalTurns: 10,
			totalToolErrors: 3,
		}));
		const efficiency = findings.find((f) => f.category === "efficiency");
		expect(efficiency?.description).toContain("3 tool error(s)");
	});

	it("includes telemetry patterns as findings", () => {
		const findings = analyzeFindings([], [], makeTelemetryReport({
			patterns: [
				{ id: "overthinking", description: "High thinking level detected." },
				{ id: "healthy", description: "All good." },
			],
		}));
		expect(findings.some((f) => f.description.includes("High thinking level"))).toBe(true);
		expect(findings.some((f) => f.description.includes("All good."))).toBe(false);
	});

	it("returns no findings for empty input", () => {
		const findings = analyzeFindings([], [], makeTelemetryReport());
		expect(findings).toHaveLength(0);
	});
});

describe("retrospect buildRecommendations", () => {
	it("recommends CI gate check when CI failures found", () => {
		const findings = [
			{ category: "quality" as const, description: "1 PR(s) had failing CI before merge." },
		];
		const recs = buildRecommendations(findings);
		expect(recs.some((r) => r.target === "workflow" && r.description.includes("CI"))).toBe(true);
	});

	it("recommends worker prompt update for missing PRs", () => {
		const findings = [
			{ category: "workflow" as const, description: "2 completed issue(s) had no linked PR." },
		];
		const recs = buildRecommendations(findings);
		expect(recs.some((r) => r.target === "agent_prompt")).toBe(true);
	});

	it("recommends lower thinking level for overthinking", () => {
		const findings = [
			{ category: "efficiency" as const, description: "High thinking level used on 3 turns." },
		];
		const recs = buildRecommendations(findings);
		expect(recs.some((r) => r.target === "thinking_level")).toBe(true);
	});

	it("recommends skill update for tool errors", () => {
		const findings = [
			{ category: "efficiency" as const, description: "5 tool error(s) recorded." },
		];
		const recs = buildRecommendations(findings);
		expect(recs.some((r) => r.target === "skill")).toBe(true);
	});

	it("returns no recommendations for healthy findings", () => {
		const recs = buildRecommendations([]);
		expect(recs).toHaveLength(0);
	});
});
