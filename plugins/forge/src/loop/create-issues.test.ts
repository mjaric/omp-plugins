import { describe, expect, it } from "bun:test";
import type { SingleProjectConfig } from "../config/forge-toml";
import type { ForgeGitHubClient } from "../github/client";
import type { DefinedRequirements } from "./trace";
import { parseRequirementTraces } from "./trace";
import {
	createIssuesFromPlan,
	formatIssueCreationReport,
	renderIssueBody,
	validateIssueCreationPlan,
	type IssueCreationPlan,
	type IssuePlanFs,
	type PlannedIssue,
} from "./create-issues";

const defined: DefinedRequirements = {
	available: true,
	byId: new Map([
		["REQ-UI-001", "docs/requirements/ui.md"],
		["REQ-CORE-002", "docs/requirements/core.md"],
	]),
};

const docsUnavailable: DefinedRequirements = { available: false, byId: new Map() };

function adrFs(paths: readonly string[]): IssuePlanFs {
	return { exists: (path) => paths.includes(path) };
}

function baseIssue(overrides: Partial<PlannedIssue> = {}): PlannedIssue {
	return {
		title: "Add domain types",
		scope: "Add the domain types only.",
		specReferences: ["REQ-UI-001", "docs/adr/0001-scope.md"],
		acceptance: [{ reqId: "REQ-UI-001", test: "renders_home" }],
		...overrides,
	};
}

function basePlan(overrides: Partial<IssueCreationPlan> = {}): IssueCreationPlan {
	return {
		slice: "1",
		issues: [baseIssue()],
		...overrides,
	};
}

const baseConfig: SingleProjectConfig = {
	repo: "mjaric/smith",
	projectId: "PVT_test",
	statusFieldId: "FID",
	statusOptions: {
		backlog: "opt_backlog",
		ready: "opt_ready",
		inProgress: "opt_progress",
		inReview: "opt_review",
		done: "opt_done",
	},
	gate: ["bun test", "bunx tsc --noEmit"],
};

interface CreateCall {
	owner: string;
	repo: string;
	title: string;
	body: string;
	labels: string[];
	milestone?: number;
}

interface MockClientOptions {
	labels?: string[];
	milestones?: Array<{ number: number; title: string }>;
	issueNumbers?: number[];
	failCreateAt?: number;
}

function mockClient(options: MockClientOptions = {}) {
	const createCalls: CreateCall[] = [];
	const labelListCalls: Array<{ owner: string; repo: string; per_page: number }> = [];
	const milestoneCalls: Array<{
		owner: string;
		repo: string;
		state: string;
		per_page: number;
	}> = [];
	const client = {
		rest: {
			issues: {
				listLabelsForRepo: async (params: {
					owner: string;
					repo: string;
					per_page: number;
				}) => {
					labelListCalls.push(params);
					return {
						data: (options.labels ?? ["impl", "slice-1"]).map((name) => ({ name })),
					};
				},
				listMilestones: async (params: {
					owner: string;
					repo: string;
					state: string;
					per_page: number;
				}) => {
					milestoneCalls.push(params);
					return { data: options.milestones ?? [] };
				},
				create: async (params: CreateCall) => {
					createCalls.push(params);
					const index = createCalls.length - 1;
					if (options.failCreateAt === index) throw new Error("boom");
					const number = options.issueNumbers?.[index] ?? 100 + index;
					return {
						data: {
							number,
							title: params.title,
							html_url: `https://github.com/${params.owner}/${params.repo}/issues/${number}`,
						},
					};
				},
			},
		},
	};
	return {
		client: client as unknown as ForgeGitHubClient,
		createCalls,
		labelListCalls,
		milestoneCalls,
	};
}

describe("validateIssueCreationPlan", () => {
	it("accepts a plan with defined REQ ids, existing ADRs, and earlier dependsOn", () => {
		const plan = basePlan({
			slice: "auth core",
			milestone: "Slice 1 — Auth core",
			issues: [
				baseIssue(),
				baseIssue({
					title: "Add storage",
					specReferences: ["REQ-CORE-002"],
					acceptance: [{ reqId: "REQ-CORE-002", test: "stores_events" }],
					dependsOn: [0],
				}),
			],
		});
		const result = validateIssueCreationPlan(plan, {
			definedRequirements: defined,
			fs: adrFs(["docs/adr/0001-scope.md"]),
		});
		expect(result).toEqual({ ok: true, errors: [] });
	});

	it("skips REQ definition checks when requirement docs are unavailable", () => {
		const result = validateIssueCreationPlan(basePlan(), {
			definedRequirements: docsUnavailable,
			fs: adrFs(["docs/adr/0001-scope.md"]),
		});
		expect(result.ok).toBe(true);
	});

	it("rejects an empty plan, blank slice, and blank milestone", () => {
		const result = validateIssueCreationPlan(
			{ slice: " ", milestone: "  ", issues: [] },
			{ definedRequirements: defined },
		);
		expect(result.ok).toBe(false);
		expect(result.errors).toContain("slice is required (the implementation guide slice name)");
		expect(result.errors).toContain("milestone must not be empty when provided");
		expect(result.errors).toContain("issues must contain at least one issue");
	});

	it("requires unique non-empty titles, scope, and spec references", () => {
		const result = validateIssueCreationPlan(
			basePlan({
				issues: [
					baseIssue({ title: " ", scope: " " }),
					baseIssue({ title: "Same", scope: "ok" }),
					baseIssue({ title: "same", scope: "ok", specReferences: [] }),
				],
			}),
			{ definedRequirements: defined, fs: adrFs(["docs/adr/0001-scope.md"]) },
		);
		expect(result.ok).toBe(false);
		const text = result.errors.join("\n");
		expect(text).toContain("issue 0: title is required");
		expect(text).toContain("issue 0: scope is required");
		expect(text).toContain('issue 2 "same": duplicate title (first used by issue 1)');
		expect(text).toContain("specReferences must not be empty");
	});

	it("rejects invalid and undefined REQ references", () => {
		const result = validateIssueCreationPlan(
			basePlan({
				issues: [
					baseIssue({
						specReferences: ["REQ-UI-999", "not-a-ref", "docs/requirements/ui.md"],
					}),
				],
			}),
			{ definedRequirements: defined },
		);
		expect(result.ok).toBe(false);
		const text = result.errors.join("\n");
		expect(text).toContain("spec reference REQ-UI-999 is not defined");
		expect(text).toContain('spec reference "not-a-ref" is neither a REQ id');
		expect(text).toContain('spec reference "docs/requirements/ui.md" is neither');
	});

	it("checks ADR path shape and existence when a filesystem is injected", () => {
		const result = validateIssueCreationPlan(
			basePlan({
				issues: [
					baseIssue({
						specReferences: [
							"docs/adr/0001-missing.md",
							"docs/adr/../escape.md",
							"/tmp/x.md",
						],
					}),
				],
			}),
			{ definedRequirements: defined, fs: adrFs([]) },
		);
		expect(result.ok).toBe(false);
		const text = result.errors.join("\n");
		expect(text).toContain("spec reference docs/adr/0001-missing.md does not exist");
		expect(text).toContain('spec reference "docs/adr/../escape.md" is neither a REQ id');
		expect(text).toContain('spec reference "/tmp/x.md" is neither a REQ id');
	});

	it("requires acceptance entries with valid defined REQ ids and named tests", () => {
		const result = validateIssueCreationPlan(
			basePlan({
				issues: [
					baseIssue({ acceptance: [] }),
					baseIssue({
						title: "Other",
						acceptance: [
							{ reqId: "BAD", test: "t" },
							{ reqId: "REQ-UI-999", test: "t" },
							{ reqId: "REQ-UI-001", test: " " },
						],
					}),
				],
			}),
			{ definedRequirements: defined, fs: adrFs(["docs/adr/0001-scope.md"]) },
		);
		expect(result.ok).toBe(false);
		const text = result.errors.join("\n");
		expect(text).toContain("acceptance must not be empty");
		expect(text).toContain('acceptance[0]: reqId "BAD" is not a valid REQ id');
		expect(text).toContain("acceptance[1]: REQ-UI-999 is not defined");
		expect(text).toContain("acceptance[2]: named test is required");
	});

	it("accepts a non-empty estimate and rejects a blank one", () => {
		const ok = validateIssueCreationPlan(
			basePlan({ issues: [baseIssue({ estimate: "2h" })] }),
			{ definedRequirements: defined, fs: adrFs(["docs/adr/0001-scope.md"]) },
		);
		expect(ok).toEqual({ ok: true, errors: [] });
		const bad = validateIssueCreationPlan(
			basePlan({ issues: [baseIssue({ estimate: "   " })] }),
			{ definedRequirements: defined, fs: adrFs(["docs/adr/0001-scope.md"]) },
		);
		expect(bad.ok).toBe(false);
		expect(bad.errors.join("\n")).toContain("estimate must not be empty when provided");
	});

	it("rejects dependsOn entries that are duplicate, negative, or not earlier", () => {
		const result = validateIssueCreationPlan(
			basePlan({
				issues: [
					baseIssue({ title: "Root", dependsOn: [0] }),
					baseIssue({ title: "Child", dependsOn: [0, 0, -1, 1, 1.5] }),
				],
			}),
			{ definedRequirements: defined, fs: adrFs(["docs/adr/0001-scope.md"]) },
		);
		expect(result.ok).toBe(false);
		const text = result.errors.join("\n");
		expect(text).toContain(
			'issue 0 "Root": dependsOn[0] must reference an earlier issue index (< 0)',
		);
		expect(text).toContain(
			'issue 1 "Child": dependsOn[1] must reference an earlier issue index (< 1)',
		);
		expect(text).toContain("dependsOn entry -1 must be a non-negative integer index");
		expect(text).toContain("dependsOn lists index 0 more than once");
		expect(text).toContain("dependsOn entry 1.5 must be a non-negative integer index");
	});
});

describe("renderIssueBody", () => {
	it("renders all template sections with None dependencies and gate lines", () => {
		const body = renderIssueBody(
			baseIssue({ notes: "Do not touch the API." }),
			[],
			["bun test"],
			["bun test", "bunx tsc --noEmit"],
		);
		expect(body).toContain("## Scope\n\nAdd the domain types only.");
		expect(body).toContain("## Spec references\n\n- `REQ-UI-001`\n- `docs/adr/0001-scope.md`");
		expect(body).toContain("## Dependencies\n\nNone");
		expect(body).toContain("## Acceptance\n\n- [ ] `REQ-UI-001`: verified by `renders_home`");
		expect(body).toContain("- [ ] Gate: `bun test`");
		expect(body).toContain("- [ ] Gate: `bunx tsc --noEmit`");
		expect(body.match(/Gate: `bun test`/g)).toHaveLength(1);
		expect(body).toContain("## Notes\n\nDo not touch the API.");
	});

	it("renders one Blocked by line per resolved blocker and Notes None by default", () => {
		const body = renderIssueBody(baseIssue(), [12, 13], ["bun test"], []);
		expect(body).toContain("## Dependencies\n\nBlocked by #12\nBlocked by #13");
		expect(body).toContain("## Notes\n\nNone");
	});

	it("renders an estimate in Notes and preserves notes alongside it", () => {
		const estimateOnly = renderIssueBody(baseIssue({ estimate: " 2h " }), []);
		expect(estimateOnly).toContain("## Notes\n\nEstimate: 2h");
		const both = renderIssueBody(
			baseIssue({ estimate: "3 points", notes: "Do not touch the API." }),
			[],
		);
		expect(both).toContain("## Notes\n\nEstimate: 3 points\n\nDo not touch the API.");
	});

	it("generates acceptance bullets the trace parser accepts", () => {
		const body = renderIssueBody(
			baseIssue({
				acceptance: [
					{ reqId: "REQ-UI-001", test: "renders_home" },
					{ reqId: "REQ-CORE-002", test: "stores_events" },
				],
			}),
			[7],
			baseConfig.gate,
			baseConfig.gate,
		);
		expect(parseRequirementTraces(body)).toEqual([
			{ reqId: "REQ-UI-001", tests: ["renders_home"], hasTest: true },
			{ reqId: "REQ-CORE-002", tests: ["stores_events"], hasTest: true },
		]);
	});
});

describe("createIssuesFromPlan", () => {
	it("creates issues sequentially, resolves blockedBy numbers, and attaches milestone", async () => {
		const { client, createCalls, milestoneCalls } = mockClient({
			labels: ["impl", "slice-1"],
			milestones: [
				{ number: 5, title: "Slice 0 — Earlier" },
				{ number: 7, title: "Slice 1 — Model core" },
			],
			issueNumbers: [42, 43, 44],
		});
		const plan = basePlan({
			milestone: "Slice 1 — Model core",
			issues: [
				baseIssue({ title: "Domain types" }),
				baseIssue({
					title: "Store",
					specReferences: ["REQ-CORE-002"],
					acceptance: [{ reqId: "REQ-CORE-002", test: "stores_events" }],
					dependsOn: [0],
				}),
				baseIssue({
					title: "API",
					dependsOn: [0, 1],
				}),
			],
		});
		const report = await createIssuesFromPlan(client, baseConfig, "1", plan, {
			definedRequirements: defined,
			fs: adrFs(["docs/adr/0001-scope.md"]),
		});
		expect(report).toEqual({
			slice: "1",
			created: [
				{
					index: 0,
					number: 42,
					title: "Domain types",
					url: "https://github.com/mjaric/smith/issues/42",
				},
				{
					index: 1,
					number: 43,
					title: "Store",
					url: "https://github.com/mjaric/smith/issues/43",
				},
				{
					index: 2,
					number: 44,
					title: "API",
					url: "https://github.com/mjaric/smith/issues/44",
				},
			],
		});
		expect(milestoneCalls).toEqual([
			{ owner: "mjaric", repo: "smith", state: "all", per_page: 100 },
		]);
		expect(createCalls).toHaveLength(3);
		expect(createCalls[0]).toMatchObject({
			owner: "mjaric",
			repo: "smith",
			title: "Domain types",
			labels: ["impl", "slice-1"],
			milestone: 7,
		});
		expect(createCalls[0]?.body).toContain("## Dependencies\n\nNone");
		expect(createCalls[1]?.body).toContain("Blocked by #42");
		expect(createCalls[2]?.body).toContain("Blocked by #42\nBlocked by #43");
		expect(createCalls[2]?.body).toContain("- [ ] Gate: `bun test`");
		expect(createCalls[2]?.body).toContain("- [ ] Gate: `bunx tsc --noEmit`");
	});

	it("sanitizes whitespace in slice labels and omits milestone when absent", async () => {
		const { client, createCalls, milestoneCalls } = mockClient({
			labels: ["impl", "slice-auth-core"],
		});
		const plan = basePlan({ slice: "auth core" });
		await createIssuesFromPlan(client, baseConfig, "auth core", plan, {
			definedRequirements: defined,
			fs: adrFs(["docs/adr/0001-scope.md"]),
		});
		expect(milestoneCalls).toHaveLength(0);
		expect(createCalls[0]?.labels).toEqual(["impl", "slice-auth-core"]);
		expect(createCalls[0]?.milestone).toBeUndefined();
	});

	it("errors with guidance when required labels are missing", async () => {
		const { client, createCalls, milestoneCalls } = mockClient({
			labels: ["impl"],
		});
		const plan = basePlan({ milestone: "Slice 1 — Model core" });
		await expect(
			createIssuesFromPlan(client, baseConfig, "1", plan, {
				definedRequirements: defined,
				fs: adrFs(["docs/adr/0001-scope.md"]),
			}),
		).rejects.toThrow(/missing repo label\(s\) on mjaric\/smith: slice-1/);
		await expect(
			createIssuesFromPlan(client, baseConfig, "1", plan, {
				definedRequirements: defined,
				fs: adrFs(["docs/adr/0001-scope.md"]),
			}),
		).rejects.toThrow(/\/forge update/);
		expect(createCalls).toHaveLength(0);
		expect(milestoneCalls).toHaveLength(0);
	});

	it("errors with milestone guidance when the milestone title is missing", async () => {
		const { client, createCalls } = mockClient({
			labels: ["impl", "slice-1"],
			milestones: [{ number: 5, title: "Slice 0 — Earlier" }],
		});
		const plan = basePlan({ milestone: "Slice 1 — Model core" });
		await expect(
			createIssuesFromPlan(client, baseConfig, "1", plan, {
				definedRequirements: defined,
				fs: adrFs(["docs/adr/0001-scope.md"]),
			}),
		).rejects.toThrow(
			/milestone "Slice 1 — Model core" not found on mjaric\/smith/,
		);
		await expect(
			createIssuesFromPlan(client, baseConfig, "1", plan, {
				definedRequirements: defined,
				fs: adrFs(["docs/adr/0001-scope.md"]),
			}),
		).rejects.toThrow(/gh api repos\/mjaric\/smith\/milestones -f title='Slice 1 — Model core'/);
		expect(createCalls).toHaveLength(0);
	});

	it("validates before any GitHub call", async () => {
		const { client, labelListCalls } = mockClient();
		const plan = basePlan({ issues: [] });
		await expect(
			createIssuesFromPlan(client, baseConfig, "1", plan),
		).rejects.toThrow(/issues must contain at least one issue/);
		expect(labelListCalls).toHaveLength(0);
	});

	it("rejects a plan slice that disagrees with the slice argument", async () => {
		const { client, labelListCalls } = mockClient();
		await expect(
			createIssuesFromPlan(client, baseConfig, "2", basePlan({ slice: "1" }), {
				definedRequirements: defined,
				fs: adrFs(["docs/adr/0001-scope.md"]),
			}),
		).rejects.toThrow(/plan slice "1" does not match slice "2"/);
		expect(labelListCalls).toHaveLength(0);
	});

	it("reports issues created before a mid-sequence failure", async () => {
		const { client, createCalls } = mockClient({
			labels: ["impl", "slice-1"],
			issueNumbers: [42, 43],
			failCreateAt: 1,
		});
		const plan = basePlan({
			issues: [
				baseIssue({ title: "First" }),
				baseIssue({ title: "Second", dependsOn: [0] }),
			],
		});
		await expect(
			createIssuesFromPlan(client, baseConfig, "1", plan, {
				definedRequirements: defined,
				fs: adrFs(["docs/adr/0001-scope.md"]),
			}),
		).rejects.toThrow(/issue 1 "Second": boom \(created so far: #42\)/);
		expect(createCalls).toHaveLength(2);
	});

});

describe("formatIssueCreationReport", () => {
	it("lists slice, indexes, issue numbers, titles, and urls", () => {
		const text = formatIssueCreationReport({
			slice: "1",
			created: [
				{
					index: 0,
					number: 42,
					title: "Domain types",
					url: "https://github.com/mjaric/smith/issues/42",
				},
				{ index: 1, number: 43, title: "Store", url: "" },
			],
		});
		expect(text).toContain('slice "1": created 2 issue(s)');
		expect(text).toContain("[0] #42 Domain types");
		expect(text).toContain("https://github.com/mjaric/smith/issues/42");
		expect(text).toContain("[1] #43 Store");
		expect(text).not.toContain("      \n");
	});
});
