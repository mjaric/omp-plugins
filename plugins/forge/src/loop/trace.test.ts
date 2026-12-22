import { describe, expect, it } from "bun:test";
import { dirname, join } from "node:path";
import type { CheckDocsFs } from "../design/check-docs";
import {
	buildTrace,
	collectDefinedRequirements,
	formatTrace,
	parseRequirementTraces,
	type TraceIssueInput,
} from "./trace";

const cwd = "/project";

function fakeFs(files: Record<string, string>): CheckDocsFs {
	const store = new Map<string, string>();
	const dirs = new Set<string>([cwd]);
	for (const [rel, content] of Object.entries(files)) {
		const absolute = join(cwd, rel);
		store.set(absolute, content);
		let dir = dirname(absolute);
		while (dir.length >= cwd.length) {
			dirs.add(dir);
			if (dir === cwd) break;
			dir = dirname(dir);
		}
	}
	return {
		exists: (path) => store.has(path) || dirs.has(path.replace(/\/+$/, "")),
		read: (path) => store.get(path) ?? "",
		list: (dir) => [...store.keys()].filter((path) => path.startsWith(`${dir}/`)).sort(),
	};
}

function acceptance(...lines: string[]): string {
	return ["## Acceptance", ...lines].join("\n");
}

function issue(number: number, body: string, status?: string): TraceIssueInput {
	const item: TraceIssueInput = { number, title: `Issue ${number}`, body };
	if (status !== undefined) item.status = status;
	return item;
}

describe("parseRequirementTraces", () => {
	it("parses checked and unchecked bullets with backticked or plain ids", () => {
		const body = acceptance(
			"- [ ] `REQ-UI-001`: verified by `renders_home`",
			"- [x] REQ-CORE-002: verified by `stores_events`, `replays_events` and `drops`",
		);
		expect(parseRequirementTraces(body)).toEqual([
			{ reqId: "REQ-UI-001", tests: ["renders_home"], hasTest: true },
			{
				reqId: "REQ-CORE-002",
				tests: ["stores_events", "replays_events", "drops"],
				hasTest: true,
			},
		]);
	});

	it("marks REQ bullets without a backticked test name as missing tests", () => {
		const body = acceptance(
			"- [ ] `REQ-UI-001`: verified by renders_home",
			"- [ ] `REQ-UI-002`: needs tests",
			"- [ ] `REQ-UI-003`: verified by `real_test`",
		);
		expect(parseRequirementTraces(body)).toEqual([
			{ reqId: "REQ-UI-001", tests: [], hasTest: false },
			{ reqId: "REQ-UI-002", tests: [], hasTest: false },
			{ reqId: "REQ-UI-003", tests: ["real_test"], hasTest: true },
		]);
	});

	it("ignores lines outside the Acceptance section and bullets without REQ ids", () => {
		const body = [
			"## Scope",
			"- [ ] `REQ-UI-001`: verified by `scope_test`",
			"## Acceptance",
			"- [ ] Gate: `bun test`",
			"- [ ] `REQ-UI-002`: verified by `acceptance_test`",
			"## Notes",
			"- [ ] `REQ-UI-003`: verified by `notes_test`",
		].join("\n");
		expect(parseRequirementTraces(body)).toEqual([
			{ reqId: "REQ-UI-002", tests: ["acceptance_test"], hasTest: true },
		]);
	});

	it("ignores bullets inside fenced code blocks", () => {
		const body = acceptance(
			"- [ ] `REQ-UI-001`: verified by `a`",
			"```markdown",
			"- [ ] `REQ-UI-999`: verified by `fenced`",
			"```",
			"- [ ] `REQ-UI-002`: verified by `b`",
		);
		expect(parseRequirementTraces(body)).toEqual([
			{ reqId: "REQ-UI-001", tests: ["a"], hasTest: true },
			{ reqId: "REQ-UI-002", tests: ["b"], hasTest: true },
		]);
	});

	it("emits an entry per REQ id when one bullet names several requirements", () => {
		const body = acceptance("- [ ] `REQ-UI-001`, `REQ-UI-002`: verified by `shared_test`");
		expect(parseRequirementTraces(body)).toEqual([
			{ reqId: "REQ-UI-001", tests: ["shared_test"], hasTest: true },
			{ reqId: "REQ-UI-002", tests: ["shared_test"], hasTest: true },
		]);
	});
});

describe("collectDefinedRequirements", () => {
	it("maps REQ definitions under docs/requirements/ to their files", () => {
		const fs = fakeFs({
			"docs/requirements/ui.md": "---\nstatus: accepted\n---\n- `[REQ-UI-001]` Render (G1)\n",
			"docs/requirements/core/nested.md": "- `[REQ-CORE-002]` Store (G1)\n",
			"docs/vision.md": "- `[REQ-VISION-999]` Not a requirements file\n",
		});
		const defined = collectDefinedRequirements(cwd, fs);
		expect(defined.available).toBe(true);
		expect(defined.byId.get("REQ-UI-001")).toBe("docs/requirements/ui.md");
		expect(defined.byId.get("REQ-CORE-002")).toBe("docs/requirements/core/nested.md");
		expect(defined.byId.has("REQ-VISION-999")).toBe(false);
	});

	it("reports docs unavailable when no requirement files exist", () => {
		expect(collectDefinedRequirements(cwd, fakeFs({})).available).toBe(false);
		const docsOnly = collectDefinedRequirements(
			cwd,
			fakeFs({ "docs/vision.md": "- `[REQ-VISION-999]` x\n" }),
		);
		expect(docsOnly.available).toBe(false);
		expect(docsOnly.byId.size).toBe(0);
	});
});

describe("buildTrace", () => {
	const defined = {
		available: true,
		byId: new Map([
			["REQ-UI-001", "docs/requirements/ui.md"],
			["REQ-UI-002", "docs/requirements/ui.md"],
		]),
	};

	it("aggregates issue references, undefined refs, and uncovered definitions", () => {
		const issues = [
			issue(
				13,
				acceptance(
					"- [ ] `REQ-UI-001`: verified by `c`",
					"- [ ] `REQ-UI-999`: verified by `z`",
				),
				"Backlog",
			),
			issue(12, acceptance("- [ ] `REQ-UI-001`: verified by `a`, `b`"), "In review"),
			issue(14, "No acceptance section"),
		];
		const report = buildTrace(issues, defined);
		expect(report.docsAvailable).toBe(true);
		expect(report.rows).toEqual([
			{
				reqId: "REQ-UI-001",
				definedPath: "docs/requirements/ui.md",
				issues: [
					{ number: 12, status: "In review", tests: ["a", "b"], hasTest: true },
					{ number: 13, status: "Backlog", tests: ["c"], hasTest: true },
				],
			},
			{
				reqId: "REQ-UI-999",
				issues: [{ number: 13, status: "Backlog", tests: ["z"], hasTest: true }],
			},
		]);
		expect(report.undefinedRefs).toEqual([{ reqId: "REQ-UI-999", issues: [13] }]);
		expect(report.uncovered).toEqual([
			{ reqId: "REQ-UI-002", path: "docs/requirements/ui.md" },
		]);
		expect(report.missingTests).toEqual([]);
	});

	it("lists acceptance bullets without named tests as missing tests", () => {
		const issues = [issue(14, acceptance("- [ ] `REQ-UI-001`: needs coverage"), "Ready")];
		const report = buildTrace(issues, defined);
		expect(report.rows[0]?.issues[0]).toEqual({
			number: 14,
			status: "Ready",
			tests: [],
			hasTest: false,
		});
		expect(report.missingTests).toEqual([
			{ reqId: "REQ-UI-001", issue: 14, tests: [] },
		]);
	});

	it("skips undefined and uncovered checks when requirement docs are unavailable", () => {
		const issues = [
			issue(12, acceptance("- [ ] `REQ-UI-001`: verified by `a`"), "In review"),
		];
		const report = buildTrace(issues, { available: false, byId: new Map() });
		expect(report.docsAvailable).toBe(false);
		expect(report.rows).toEqual([
			{
				reqId: "REQ-UI-001",
				issues: [{ number: 12, status: "In review", tests: ["a"], hasTest: true }],
			},
		]);
		expect(report.undefinedRefs).toEqual([]);
		expect(report.uncovered).toEqual([]);
	});

	it("lists every defined requirement as uncovered when issues reference none", () => {
		const report = buildTrace([], defined);
		expect(report.rows).toEqual([]);
		expect(report.uncovered).toEqual([
			{ reqId: "REQ-UI-001", path: "docs/requirements/ui.md" },
			{ reqId: "REQ-UI-002", path: "docs/requirements/ui.md" },
		]);
	});

	it("honors an explicit docsAvailable override", () => {
		const issues = [
			issue(12, acceptance("- [ ] `REQ-UI-999`: verified by `a`")),
		];
		const report = buildTrace(issues, defined, { docsAvailable: false });
		expect(report.docsAvailable).toBe(false);
		expect(report.undefinedRefs).toEqual([]);
		expect(report.uncovered).toEqual([]);
	});
});

describe("formatTrace", () => {
	const defined = {
		available: true,
		byId: new Map([
			["REQ-UI-001", "docs/requirements/ui.md"],
			["REQ-UI-002", "docs/requirements/ui.md"],
		]),
	};

	it("renders per-REQ lines and report sections", () => {
		const issues = [
			issue(12, acceptance("- [ ] `REQ-UI-001`: verified by `a`, `b`"), "In review"),
			issue(13, acceptance("- [ ] `REQ-UI-999`: verified by `z`"), "Backlog"),
		];
		const text = formatTrace(buildTrace(issues, defined), "acme/app");
		expect(text).toContain("Forge trace — acme/app");
		expect(text).toContain("REQ-UI-001  (docs/requirements/ui.md)");
		expect(text).toContain("  #12  In review  tests: a, b");
		expect(text).toContain("REQ-UI-999  (undefined)");
		expect(text).toContain("Uncovered requirements:\n  REQ-UI-002  (docs/requirements/ui.md)");
		expect(text).toContain("Undefined references:\n  REQ-UI-999  #13");
		expect(text).toContain("Missing named tests: none");
	});

	it("lists missing named tests", () => {
		const issues = [issue(14, acceptance("- [ ] `REQ-UI-001`: needs coverage"), "Ready")];
		const text = formatTrace(buildTrace(issues, defined), "acme/app");
		expect(text).toContain("Missing named tests:\n  #14  REQ-UI-001");
	});

	it("notes unavailable docs and skips docs-based sections", () => {
		const issues = [issue(12, acceptance("- [ ] `REQ-UI-001`: verified by `a`"))];
		const text = formatTrace(
			buildTrace(issues, { available: false, byId: new Map() }),
			"acme/app",
		);
		expect(text).toContain("Requirement docs unavailable");
		expect(text).toContain("REQ-UI-001  (undefined)");
		expect(text).toContain("skipped — requirement docs unavailable");
	});

	it("reports when no REQ references exist", () => {
		const text = formatTrace(buildTrace([], { available: true, byId: new Map() }), "acme/app");
		expect(text).toContain("No REQ references found");
		expect(text).toContain("Uncovered requirements: none");
		expect(text).toContain("Undefined references: none");
		expect(text).toContain("Missing named tests: none");
	});
});
