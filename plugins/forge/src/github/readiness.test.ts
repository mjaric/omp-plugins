import { describe, expect, it } from "bun:test";
import { assessReadiness } from "./readiness";

const written = { complete: true, missing: [] };
const unwritten = { complete: false, missing: ["no Acceptance section found"] };

describe("assessReadiness without a ready label (spec-upfront)", () => {
	it("is ready when acceptance is written", () => {
		expect(assessReadiness(written, [])).toEqual({ ready: true, missing: [] });
	});

	it("holds back an unwritten ticket and reports why", () => {
		expect(assessReadiness(unwritten, [])).toEqual({
			ready: false,
			missing: ["no Acceptance section found"],
		});
	});

	it("ignores labels entirely", () => {
		expect(assessReadiness(written, ["needs-triage"]).ready).toBe(true);
	});
});

describe("assessReadiness with a ready label (just-in-time)", () => {
	it("holds back a thin placeholder even with no acceptance written", () => {
		expect(assessReadiness(unwritten, ["needs-triage"], "ready-for-agent")).toEqual({
			ready: false,
			missing: ["not labelled ready-for-agent — plan it at pickup first"],
		});
	});

	it("is ready once labelled, without consulting acceptance", () => {
		expect(assessReadiness(unwritten, ["ready-for-agent"], "ready-for-agent")).toEqual({
			ready: true,
			missing: [],
		});
	});

	it("stays ready when acceptance is also written", () => {
		expect(assessReadiness(written, ["ready-for-agent"], "ready-for-agent").ready).toBe(true);
	});
});

describe("assessReadiness with a human-only label", () => {
	it("holds back a human ticket even when it carries the ready label", () => {
		const verdict = assessReadiness(
			written,
			["ready-for-agent", "ready-for-human"],
			"ready-for-agent",
			"ready-for-human",
		);
		expect(verdict.ready).toBe(false);
		expect(verdict.missing[0]).toContain("ready-for-human");
	});

	it("holds back a human ticket in the spec-upfront workflow too", () => {
		expect(assessReadiness(written, ["ready-for-human"], undefined, "ready-for-human").ready).toBe(
			false,
		);
	});
});
