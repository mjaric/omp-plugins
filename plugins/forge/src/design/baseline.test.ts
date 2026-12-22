import { describe, expect, it } from "bun:test";
import { DESIGN_BASELINE_TYPE, readBaseline } from "./baseline";

function entry(topicId: string, paths: string[]): unknown {
	return {
		type: "custom",
		customType: DESIGN_BASELINE_TYPE,
		data: { topicId, paths },
	};
}

describe("readBaseline", () => {
	it("returns the newest valid baseline in the branch", () => {
		const found = readBaseline([
			entry("T-001", ["crates/a.rs"]),
			entry("T-002", ["crates/a.rs", "docs/design/topics.md"]),
			entry("T-003", []),
		]);
		expect(found).toEqual({ topicId: "T-003", paths: [] });
	});

	it("ignores unrelated entries and malformed baselines", () => {
		const bad: unknown[] = [
			{ type: "custom", customType: "other", data: { topicId: "T-001", paths: [] } },
			{ type: "message", customType: DESIGN_BASELINE_TYPE, data: { topicId: "T-001", paths: [] } },
			{ type: "custom", customType: DESIGN_BASELINE_TYPE, data: null },
			{ type: "custom", customType: DESIGN_BASELINE_TYPE, data: { topicId: 7, paths: [] } },
			{ type: "custom", customType: DESIGN_BASELINE_TYPE, data: { topicId: "T-001", paths: "nope" } },
			{ type: "custom", customType: DESIGN_BASELINE_TYPE, data: { topicId: "T-001", paths: [1] } },
			null,
			"text",
		];
		expect(readBaseline(bad)).toBeNull();
	});

	it("keeps the last valid entry when later entries are malformed", () => {
		const found = readBaseline([
			entry("T-001", ["crates/a.rs"]),
			{ type: "custom", customType: DESIGN_BASELINE_TYPE, data: { topicId: "T-002" } },
		]);
		expect(found?.topicId).toBe("T-001");
	});

	it("returns null when the branch has no baseline", () => {
		expect(readBaseline([])).toBeNull();
	});
});
