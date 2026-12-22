import { describe, expect, it } from "bun:test";
import {
	buildDesignAgenda,
	buildDesignContract,
	renderTodoInit,
} from "./agenda";
import { LEDGER_PATH, type DesignTopic } from "./ledger";

function topic(overrides: Partial<DesignTopic> = {}): DesignTopic {
	return {
		id: "T-003",
		title: "Project lifecycle",
		status: "refining",
		nextStep: "",
		blockedBy: [],
		links: [],
		priority: "",
		owner: "",
		target: "",
		...overrides,
	};
}

describe("buildDesignAgenda", () => {
	it("builds Scope, Refine, Verify, Handoff for a refining topic", () => {
		const phases = buildDesignAgenda(topic());
		expect(phases.map((phase) => phase.phase)).toEqual(["Scope", "Refine", "Verify", "Handoff"]);
		expect(phases[0]?.items[0]).toContain("T-003");
		expect(phases[1]?.items).toContain(`Record out-of-scope findings in ${LEDGER_PATH}`);
	});

	it("adds the Decide phase only for needs-decision", () => {
		const phases = buildDesignAgenda(topic({ status: "needs-decision" }));
		expect(phases.map((phase) => phase.phase)).toEqual([
			"Scope",
			"Refine",
			"Decide",
			"Verify",
			"Handoff",
		]);
		const decide = phases.find((phase) => phase.phase === "Decide");
		expect(decide?.items[0]).toContain("2-3 options");
	});

	it("turns open questions into Resolve items and dedupes globally", () => {
		const phases = buildDesignAgenda(topic(), ["Which store?", "Which store?"]);
		const refine = phases.find((phase) => phase.phase === "Refine");
		expect(refine?.items.filter((item) => item === "Resolve: Which store?")).toHaveLength(1);
		const all = phases.flatMap((phase) => phase.items);
		expect(new Set(all).size).toBe(all.length);
	});
});

describe("renderTodoInit", () => {
	it("renders a valid omp todo init payload", () => {
		const payload = JSON.parse(renderTodoInit(buildDesignAgenda(topic())));
		expect(payload.op).toBe("init");
		expect(payload.list.map((phase: { phase: string }) => phase.phase)).toEqual([
			"Scope",
			"Refine",
			"Verify",
			"Handoff",
		]);
		for (const phase of payload.list as Array<{ items: string[] }>) {
			expect(phase.items.length).toBeGreaterThan(0);
		}
	});
});

describe("buildDesignContract", () => {
	it("carries focus, docs-only rule, ledger, note, agenda and closing commands", () => {
		const text = buildDesignContract({
			topic: topic(),
			notePath: "docs/design/T-003-project-lifecycle.md",
			questions: ["Which state survives a restart?"],
		});
		expect(text).toContain("Design session — T-003: Project lifecycle");
		expect(text).toContain("only files under docs/ may be written");
		expect(text).toContain(LEDGER_PATH);
		expect(text).toContain("docs/design/T-003-project-lifecycle.md");
		expect(text).toContain('"op": "init"');
		expect(text).toContain("Resolve: Which state survives a restart?");
		expect(text).toContain("/forge design done T-003");
		expect(text).toContain("/forge design handoff T-003");
		expect(text).toContain("First action, before any analysis");
	});
});
