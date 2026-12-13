import { describe, expect, it } from "bun:test";
import { buildSplitContract, requirementIds } from "./split";
import type { SingleProjectConfig } from "../config/forge-toml";

const config = {
	repo: "a/b",
	gate: ["cargo test", "cargo clippy"],
	specIdPrefix: "REQ",
} as unknown as SingleProjectConfig;

const source = {
	number: 40,
	title: "CI/CD: publication records, baselines, and deployment manifests",
	body: [
		"## Scope",
		"Publish images and record baselines.",
		"## Acceptance",
		"- [ ] REQ-CICD-14: verified by publication_record_contains_required_fields.",
		"- [ ] REQ-CICD-15: verified by failed_publication_does_not_advance_baseline.",
		"- [ ] REQ-CICD-16: verified by manifest_contains_only_current_build_images.",
	].join("\n"),
	labels: ["impl", "slice-1"],
	milestone: "Slice 1 — CI/CD",
};

describe("requirementIds", () => {
	it("collects each requirement once, in order", () => {
		expect(requirementIds(source.body, "REQ")).toEqual(["REQ-CICD-14", "REQ-CICD-15", "REQ-CICD-16"]);
	});

	it("returns nothing when the prefix does not match", () => {
		expect(requirementIds(source.body, "SPEC")).toEqual([]);
	});
});

describe("buildSplitContract", () => {
	it("states the atomicity rule, distributes requirements and keeps the parent as a tracker", () => {
		const text = buildSplitContract(source, config);
		expect(text).toContain("split until every child is atomic");
		expect(text).toContain("split IT again");
		expect(text).toContain("REQ-CICD-14, REQ-CICD-15, REQ-CICD-16");
		expect(text).toContain("cargo test");
		expect(text).toContain("slice-1");
		expect(text).toContain("Slice 1 — CI/CD");
		expect(text).toContain("blocked by EVERY child");
		expect(text).toContain("Do NOT close the parent");
		expect(text).toContain("`tracker` label");
		expect(text).toContain(source.body);
	});

	it("carries the user hint and forbids implementation", () => {
		const text = buildSplitContract(source, config, "one issue per service");
		expect(text).toContain("USER HINT: one issue per service");
		expect(text).toContain("Do NOT implement anything");
	});
});
