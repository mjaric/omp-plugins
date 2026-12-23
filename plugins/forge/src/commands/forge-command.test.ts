import { describe, expect, it, beforeEach } from "bun:test";
import { extractMilestoneFlag, isKnownSubcommand, parseArgs, USAGE } from "./forge-command";
import { FORGE_GUIDE } from "./guide";
import { renderBoard, type BoardRenderer } from "./board-render";
import type { BoardState } from "../github/board";

describe("parseArgs", () => {
	it("parses subcommand with no args", () => {
		expect(parseArgs("board")).toEqual({ sub: "board", args: [] });
	});

	it("parses subcommand with args", () => {
		expect(parseArgs("board ready")).toEqual({ sub: "board", args: ["ready"] });
	});

	it("handles empty string", () => {
		expect(parseArgs("")).toEqual({ sub: "", args: [] });
	});

	it("handles extra whitespace", () => {
		expect(parseArgs("  dispatch   42  ")).toEqual({ sub: "dispatch", args: ["42"] });
	});

	it("accepts the renamed commands and their aliases", () => {
		for (const sub of ["sync", "overview", "round", "status"]) {
			expect(isKnownSubcommand(sub)).toBe(true);
		}
		expect(isKnownSubcommand("promote")).toBe(true);
		expect(isKnownSubcommand("trace")).toBe(true);
		expect(isKnownSubcommand("nonsense")).toBe(false);
	});

	it("USAGE is a non-empty string", () => {
		expect(USAGE.length).toBeGreaterThan(0);
		expect(USAGE).toContain("forge");
		expect(USAGE).toContain("sync");
		expect(USAGE).toContain("overview");
		expect(USAGE).toContain("trace");
		expect(USAGE).toContain("changelog");
		expect(USAGE).toContain("meta");
		expect(USAGE).not.toContain("promote");
		expect(isKnownSubcommand("changelog")).toBe(true);
	});
});

describe("extractMilestoneFlag", () => {
	it("accepts both --milestone N and --milestone=N", () => {
		expect(extractMilestoneFlag(["--milestone", "2"])).toBe(2);
		expect(extractMilestoneFlag(["--milestone=2"])).toBe(2);
		expect(extractMilestoneFlag(["--milestone", "1", "--other"])).toBe(1);
	});

	it("returns undefined for missing or non-numeric values", () => {
		expect(extractMilestoneFlag([])).toBeUndefined();
		expect(extractMilestoneFlag(["--milestone"])).toBeUndefined();
		expect(extractMilestoneFlag(["--milestone=Slice 1"])).toBeUndefined();
		expect(extractMilestoneFlag(["--milestone", "abc"])).toBeUndefined();
	});
});

describe("FORGE_GUIDE", () => {
	it("covers the loop, board rules, plan reading, and troubleshooting", () => {
		for (const section of ["THE LOOP", "BOARD RULES", "READING /forge plan", "TROUBLESHOOTING"]) {
			expect(FORGE_GUIDE).toContain(section);
		}
		expect(FORGE_GUIDE).toContain("setup");
		expect(FORGE_GUIDE).toContain("sync");
		expect(FORGE_GUIDE).toContain("blocked by");
		expect(FORGE_GUIDE).toContain("trace");
		expect(FORGE_GUIDE).toContain("changelog");
		expect(FORGE_GUIDE).toContain("design meta");
		expect(FORGE_GUIDE).toContain("risks.md");
	});

	it("presents the two loops and design process before board rules", () => {
		expect(FORGE_GUIDE).toContain("TWO LOOPS");
		expect(FORGE_GUIDE).toContain("DESIGN PROCESS");
		expect(FORGE_GUIDE).toContain("Scope");
		expect(FORGE_GUIDE).toContain("Handoff");
		expect(FORGE_GUIDE.indexOf("DESIGN PROCESS")).toBeLessThan(
			FORGE_GUIDE.indexOf("BOARD RULES"),
		);
	});
});

describe("renderBoard", () => {
	// Capture renderer output
	const messages: Array<{ msg: string; type: string }> = [];
	const testRenderer: BoardRenderer = {
		notify: (msg, type = "info") => messages.push({ msg, type }),
		hasUI: true,
	};

	const sampleState: BoardState = {
		items: [
			{ itemId: "PVTI_3", optionId: "opt_backlog", issueNumber: 3, title: "smith-core domain types", state: "OPEN", status: "Backlog", role: "backlog", slice: "Slice 1", milestone: "Slice 1 — Model core" },
			{ itemId: "PVTI_1", optionId: "opt_done", issueNumber: 1, title: "Smoke test", state: "CLOSED", status: "Done", role: "done", slice: "Slice 0", milestone: null },
			{ itemId: "PVTI_4", optionId: "opt_backlog", issueNumber: 4, title: "smith-store SQLite schema", state: "OPEN", status: "Backlog", role: "backlog", slice: "Slice 1", milestone: "Slice 1 — Model core" },
		],
	};

	beforeEach(() => {
		messages.length = 0;
	});

	it("groups items by status in canonical order", () => {
		renderBoard(sampleState, undefined, testRenderer);
		const output = messages.map((m) => m.msg).join("\n");

		// Backlog should appear before Done
		const backlogIdx = output.indexOf("[Backlog]");
		const doneIdx = output.indexOf("[Done]");
		expect(backlogIdx).toBeGreaterThan(-1);
		expect(doneIdx).toBeGreaterThan(-1);
		expect(backlogIdx).toBeLessThan(doneIdx);
	});

	it("shows issue numbers and titles", () => {
		renderBoard(sampleState, undefined, testRenderer);
		const output = messages.map((m) => m.msg).join("\n");
		expect(output).toContain("#3");
		expect(output).toContain("#4");
		expect(output).toContain("smith-core domain types");
	});

	it("filters to a single status", () => {
		renderBoard(sampleState, "done", testRenderer);
		const output = messages.map((m) => m.msg).join("\n");
		expect(output).toContain("[Done]");
		expect(output).not.toContain("[Backlog]");
	});

	it("filters by slice", () => {
		renderBoard(sampleState, "slice-0", testRenderer);
		const output = messages.map((m) => m.msg).join("\n");
		expect(output).toContain("#1");
		expect(output).not.toContain("#3");
	});

	it("shows 'no items match' for empty filter result", () => {
		renderBoard({ items: [] }, undefined, testRenderer);
		const output = messages.map((m) => m.msg).join("\n");
		expect(output).toContain("no items match");
	});
});
