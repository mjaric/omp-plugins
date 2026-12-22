import { describe, expect, it } from "bun:test";
import { dirname, join } from "node:path";
import type { CheckDocsFs } from "./check-docs";
import type { DesignTopic } from "./ledger";
import {
	checkDecomposeReadiness,
	resolveSliceTopic,
	type DecomposeGateResult,
} from "./readiness";

const cwd = "/project";

/** In-memory filesystem; keys are repo-relative, dirs are derived from files. */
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

function topicsLedger(rows: readonly string[]): string {
	return [
		"# Design topics",
		"",
		"| ID | Topic | Status | Next step | Blocked by | Links |",
		"| --- | --- | --- | --- | --- | --- |",
		...rows,
		"",
	].join("\n");
}

function validDocs(): Record<string, string> {
	return {
		"docs/AGENTS.md": [
			"# docs/ — rules for agents",
			"",
			"## Reverse index",
			"",
			"| ID | Kind | Definition |",
			"| --- | --- | --- |",
			"| ADR-0001 | ADR | docs/adr/0001-scope.md |",
			"| REQ-UI-001 | REQ | docs/requirements/ui.md |",
			"",
		].join("\n"),
		"docs/vision.md": [
			"---",
			"status: accepted",
			"---",
			"# Vision",
			"",
			"- G1 — The UI MUST render.",
			"",
		].join("\n"),
		"docs/glossary.md": ["---", "status: accepted", "---", "# Glossary"].join("\n"),
		"docs/adr/README.md": [
			"# Architecture Decision Records",
			"",
			"| ADR | Status | Title |",
			"| --- | --- | --- |",
			"| [ADR-0001](0001-scope.md) | accepted | Scope |",
			"",
		].join("\n"),
		"docs/adr/0001-scope.md": [
			"---",
			"status: accepted",
			"---",
			"# 0001 Scope",
		].join("\n"),
		"docs/requirements/ui.md": [
			"---",
			"status: accepted",
			"---",
			"# UI requirements",
			"",
			"- `[REQ-UI-001]` The UI MUST render (G1).",
			"",
		].join("\n"),
		"docs/design/topics.md": topicsLedger([
			"| T-001 | Access Scope | ready-for-spec | — | — | — |",
		]),
	};
}

function docs(overrides: Record<string, string | null> = {}): Record<string, string> {
	const files = validDocs();
	for (const [path, value] of Object.entries(overrides)) {
		if (value === null) delete files[path];
		else files[path] = value;
	}
	return files;
}

function run(files: Record<string, string>, slice = "T-001"): DecomposeGateResult {
	return checkDecomposeReadiness(cwd, slice, fakeFs(files));
}

function appendReverseRow(files: Record<string, string>, row: string): void {
	files["docs/AGENTS.md"] = `${files["docs/AGENTS.md"] ?? ""}${row}\n`;
}

function errorText(result: DecomposeGateResult): string {
	return result.errors.join("\n");
}

describe("checkDecomposeReadiness — passing gate", () => {
	it("passes a ready-for-spec topic resolved by T-NNN", () => {
		const result = run(validDocs(), "T-001");
		expect(result.ok).toBe(true);
		expect(result.errors).toEqual([]);
		expect(result.topic?.id).toBe("T-001");
	});

	it("passes the same topic resolved by title slug", () => {
		const result = run(validDocs(), "access SCOPE!");
		expect(result.ok).toBe(true);
		expect(result.topic?.id).toBe("T-001");
	});

	it("passes a done topic", () => {
		const files = docs({
			"docs/design/topics.md": topicsLedger([
				"| T-001 | Access Scope | done | — | — | — |",
			]),
		});
		expect(run(files, "T-001").ok).toBe(true);
	});
});

describe("checkDecomposeReadiness — ledger and docs check", () => {
	it("fails when the design ledger is missing", () => {
		const result = run(docs({ "docs/design/topics.md": null }));
		expect(result.ok).toBe(false);
		expect(result.topic).toBeUndefined();
		expect(errorText(result)).toContain("missing design ledger docs/design/topics.md");
	});

	it("fails when the design ledger cannot be parsed", () => {
		const files = docs({
			"docs/design/topics.md": topicsLedger([
				"| T-001 | Access Scope | doing | — | — | — |",
			]),
		});
		const result = run(files);
		expect(result.ok).toBe(false);
		expect(errorText(result)).toContain("docs/design/topics.md");
		expect(errorText(result)).toContain("unknown topic status");
	});

	it("propagates docs check failures", () => {
		const vision = [
			"---",
			"status: accepted",
			"---",
			"# Vision",
			"[broken](nope.md)",
			"- G1 — The UI MUST render.",
			"",
		].join("\n");
		const result = run(docs({ "docs/vision.md": vision }));
		expect(result.ok).toBe(false);
		const text = errorText(result);
		expect(text).toContain("docs check failed (1 issue):");
		expect(text).toContain("docs/vision.md:5: broken link: nope.md (resolved to docs/nope.md)");
	});

	it("caps the docs check error list", () => {
		const links = Array.from(
			{ length: 25 },
			(_, index) => `[broken ${index}](missing-${index}.md)`,
		);
		const vision = [
			"---",
			"status: accepted",
			"---",
			"# Vision",
			...links,
			"- G1 — The UI MUST render.",
		].join("\n");
		const result = run(docs({ "docs/vision.md": vision }));
		expect(result.ok).toBe(false);
		const text = errorText(result);
		expect(text).toContain("docs check failed (25 issues):");
		expect(text).toContain("docs/vision.md:5: broken link: missing-0.md");
		expect(text).not.toContain("missing-24.md");
		expect(text).toContain("… and 5 more");
	});
});

describe("checkDecomposeReadiness — slice resolution", () => {
	it("does not map a bare numeric slice to T-NNN", () => {
		const result = run(validDocs(), "1");
		expect(result.ok).toBe(false);
		const text = errorText(result);
		expect(text).toContain('no design topic matches "1"');
		expect(text).toContain("T-001");
		expect(text).toContain("ready-for-spec");
		expect(text).toContain("/forge decompose <T-NNN>");
	});

	it("lists only available ready-for-spec/done topics on no match", () => {
		const files = docs({
			"docs/design/topics.md": topicsLedger([
				"| T-001 | Access Scope | ready-for-spec | — | — | — |",
				"| T-002 | Draft Thing | refining | — | — | — |",
			]),
		});
		const result = run(files, "T-999");
		expect(result.ok).toBe(false);
		const text = errorText(result);
		expect(text).toContain('no design topic matches "T-999"');
		expect(text).toContain("T-001");
		expect(text).not.toContain("T-002");
	});

	it("explains when no ready topics exist on no match", () => {
		const files = docs({
			"docs/design/topics.md": topicsLedger([
				"| T-001 | Access Scope | refining | — | — | — |",
			]),
		});
		const result = run(files, "Unknown");
		expect(result.ok).toBe(false);
		expect(errorText(result)).toContain("no ready-for-spec or done topics yet");
	});

	it("rejects an ambiguous title slug and lists candidates", () => {
		const files = docs({
			"docs/design/topics.md": topicsLedger([
				"| T-001 | Access Scope | ready-for-spec | — | — | — |",
				"| T-002 | access-scope | captured | — | — | — |",
			]),
		});
		const result = run(files, "Access Scope");
		expect(result.ok).toBe(false);
		const text = errorText(result);
		expect(text).toContain('ambiguous slice "Access Scope"');
		expect(text).toContain("T-001");
		expect(text).toContain("T-002");
		expect(text).toContain("/forge decompose <T-NNN>");
	});

	it("rejects an empty slice argument", () => {
		const result = run(validDocs(), "   ");
		expect(result.ok).toBe(false);
		expect(errorText(result)).toContain("empty slice argument");
	});
});

describe("checkDecomposeReadiness — topic readiness", () => {
	it("rejects a topic whose status is not ready-for-spec or done", () => {
		const files = docs({
			"docs/design/topics.md": topicsLedger([
				"| T-001 | Access Scope | refining | — | — | — |",
			]),
		});
		const result = run(files, "T-001");
		expect(result.ok).toBe(false);
		expect(result.topic?.id).toBe("T-001");
		const text = errorText(result);
		expect(text).toContain("is refining");
		expect(text).toContain("/forge design state T-001 ready-for-spec");
		expect(text).toContain("/forge design done T-001");
	});

	it("rejects a blocked topic and lists its blockers", () => {
		const files = docs({
			"docs/design/topics.md": topicsLedger([
				"| T-001 | Foundation | refining | — | — | — |",
				"| T-002 | Access Scope | ready-for-spec | — | T-001, T-003 | — |",
				"| T-003 | Capture | captured | — | — | — |",
			]),
		});
		const result = run(files, "T-002");
		expect(result.ok).toBe(false);
		const text = errorText(result);
		expect(text).toContain("blocked by T-001 (refining), T-003 (captured)");
	});
});

describe("checkDecomposeReadiness — non-accepted documents are ignored", () => {
	it("allows a proposed ADR and reports it as ignored (not an error)", () => {
		const files = validDocs();
		files["docs/adr/0002-cache.md"] = [
			"---",
			"status: proposed",
			"---",
			"# 0002 Cache",
		].join("\n");
		files["docs/adr/README.md"] = [
			"# Architecture Decision Records",
			"",
			"| ADR | Status | Title |",
			"| --- | --- | --- |",
			"| [ADR-0001](0001-scope.md) | accepted | Scope |",
			"| [ADR-0002](0002-cache.md) | proposed | Cache |",
			"",
		].join("\n");
		appendReverseRow(files, "| ADR-0002 | ADR | docs/adr/0002-cache.md |");

		const result = run(files, "T-001");
		expect(result.ok).toBe(true);
		expect(result.errors).toEqual([]);
		expect(result.ignored).toEqual(["ADR docs/adr/0002-cache.md (status: proposed)"]);
	});

	it("allows draft/review requirement documents and reports them as ignored", () => {
		for (const status of ["draft", "review"]) {
			const files = docs({
				"docs/requirements/ui.md": [
					"---",
					`status: ${status}`,
					"---",
					"# UI requirements",
					"",
					"- `[REQ-UI-001]` The UI MUST render (G1).",
					"",
				].join("\n"),
			});
			const result = run(files, "T-001");
			expect(result.ok).toBe(true);
			expect(result.errors).toEqual([]);
			expect(result.ignored).toEqual([
				`requirement document docs/requirements/ui.md (status: ${status})`,
			]);
		}
	});

	it("allows a tree without any REQ definition", () => {
		const files = validDocs();
		files["docs/requirements/ui.md"] = [
			"---",
			"status: accepted",
			"---",
			"# UI requirements",
		].join("\n");
		files["docs/AGENTS.md"] = (files["docs/AGENTS.md"] ?? "").replace(
			"| REQ-UI-001 | REQ | docs/requirements/ui.md |\n",
			"",
		);

		const result = run(files, "T-001");
		expect(result.ok).toBe(true);
		expect(result.errors).toEqual([]);
		expect(result.ignored).toEqual([]);
	});

	it("allows an ADR-only tree with no requirements files", () => {
		const files = validDocs();
		delete files["docs/requirements/ui.md"];
		files["docs/AGENTS.md"] = [
			"# docs/ — rules for agents",
			"",
			"## Reverse index",
			"",
			"| ID | Kind | Definition |",
			"| --- | --- | --- |",
			"| ADR-0001 | ADR | docs/adr/0001-scope.md |",
			"",
		].join("\n");
		const result = run(files, "T-001");
		expect(result.ok).toBe(true);
		expect(result.errors).toEqual([]);
		expect(result.ignored).toEqual([]);
	});
});

describe("resolveSliceTopic", () => {
	const topics: DesignTopic[] = [
		{
			id: "T-001",
			title: "Access Scope",
			status: "ready-for-spec",
			nextStep: "",
			blockedBy: [],
			links: [],
			priority: "",
			owner: "",
			target: "",
		},
		{
			id: "T-002",
			title: "access scope",
			status: "captured",
			nextStep: "",
			blockedBy: [],
			links: [],
			priority: "",
			owner: "",
			target: "",
		},
		{
			id: "T-003",
			title: "Data Model",
			status: "done",
			nextStep: "",
			blockedBy: [],
			links: [],
			priority: "",
			owner: "",
			target: "",
		},
	];

	it("matches T-NNN ids case-insensitively and normalizes padding", () => {
		expect(resolveSliceTopic(topics, "t-1").map((topic) => topic.id)).toEqual(["T-001"]);
		expect(resolveSliceTopic(topics, "T-003").map((topic) => topic.id)).toEqual(["T-003"]);
	});

	it("does not treat a bare number as a topic id", () => {
		expect(resolveSliceTopic(topics, "1")).toEqual([]);
	});

	it("matches by slugified title across case and punctuation", () => {
		expect(resolveSliceTopic(topics, "DATA--model!").map((topic) => topic.id)).toEqual([
			"T-003",
		]);
	});

	it("returns every candidate for an ambiguous slug", () => {
		expect(resolveSliceTopic(topics, "Access Scope").map((topic) => topic.id)).toEqual([
			"T-001",
			"T-002",
		]);
	});

	it("returns no candidates for an empty slice or unknown id", () => {
		expect(resolveSliceTopic(topics, "  ")).toEqual([]);
		expect(resolveSliceTopic(topics, "T-999")).toEqual([]);
	});
});
