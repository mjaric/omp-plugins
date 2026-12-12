import { describe, expect, it } from "bun:test";
import { buildRoundContract, type ForgePlan } from "./plan";

const base: ForgePlan = {
	repo: "a/b",
	dispatchable: [],
	blocked: [],
	notReady: [],
	promotable: [],
	reviewable: [],
	syncable: [],
	rework: [],
	inProgress: [],
	needsDecision: [],
	milestones: [],
	idle: false,
};

describe("buildRoundContract", () => {
	it("lists work and caps dispatch at maxWorkers", () => {
		const plan: ForgePlan = {
			...base,
			dispatchable: [
				{ issue: 1, title: "one", milestone: null },
				{ issue: 2, title: "two", milestone: null },
				{ issue: 3, title: "three", milestone: null },
			],
		};
		const text = buildRoundContract(plan, 2);
		expect(text).toContain("#1 one");
		expect(text).toContain("#2 two");
		expect(text).not.toContain("#3 three");
		expect(text).toContain("never patch them yourself");
	});

	it("stops for a decision and reports idle boards", () => {
		const plan: ForgePlan = { ...base, needsDecision: [{ issue: 9, title: "decide me" }], idle: true };
		const text = buildRoundContract(plan, 4);
		expect(text).toContain("STOP");
		expect(text).toContain("#9 decide me");
		expect(text).toContain("idle");
	});
});
