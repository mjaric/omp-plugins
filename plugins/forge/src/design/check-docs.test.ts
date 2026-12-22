import { describe, expect, it } from "bun:test";
import { dirname, join } from "node:path";
import {
	checkDocs,
	formatCheckDocsReport,
	type CheckDocsFs,
	type CheckDocsReport,
} from "./check-docs";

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
			"| REQ-MM-001a | REQ | docs/requirements/ui.md |",
			"| REQ-UI-001 | REQ | docs/requirements/ui.md |",
			"",
		].join("\n"),
		"docs/vision.md": [
			"---",
			"status: draft",
			"---",
			"# Vision",
			"",
			"See [requirements](requirements/ui.md), [ADR](adr/0001-scope.md),",
			"[dir](requirements/), [title](requirements/ui.md \"UI requirements\"),",
			"[external](https://example.com), [anchor](#goals).",
			"",
			"```md",
			"[fenced](missing-fenced.md)",
			"```",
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
		"docs/adr/0001-scope.md": ["---", "status: accepted", "---", "# 0001 Scope"].join("\n"),
		"docs/requirements/ui.md": [
			"---",
			"status: draft",
			"---",
			"# UI requirements",
			"",
			"- `[REQ-UI-001]` The UI MUST render.",
			"- `[REQ-MM-001a]` The model MUST parse.",
			"",
			"See REQ-UI-001.",
			"",
		].join("\n"),
		"docs/design/topics.md": "# Design topics\n",
		"docs/design/HANDOFF.md": "# Design handoff\n",
		"docs/design/T-001-scope.md": "# T-001 — Scope\n",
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

function run(files: Record<string, string>): CheckDocsReport {
	return checkDocs(cwd, fakeFs(files));
}

function appendReverseRow(files: Record<string, string>, row: string): void {
	files["docs/AGENTS.md"] = `${files["docs/AGENTS.md"] ?? ""}${row}\n`;
}

function hasMessage(report: CheckDocsReport, fragment: string): boolean {
	return report.errors.some((error) => error.message.includes(fragment));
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

describe("checkDocs — valid tree", () => {
	it("passes a valid docs tree (role files exempt, fences/externals ignored)", () => {
		const report = run(validDocs());
		expect(report).toEqual({ ok: true, errors: [] });
	});

	it("accepts review/accepted statuses and proposed ADRs", () => {
		const files = docs({
			"docs/vision.md": ["---", "status: review", "---", "# Vision"].join("\n"),
			"docs/adr/0001-scope.md": ["---", "status: proposed", "---", "# 0001 Scope"].join("\n"),
		});
		expect(run(files).ok).toBe(true);
	});
});

describe("checkDocs — required docs and status headers", () => {
	it("reports missing required docs", () => {
		const report = run(docs({ "docs/glossary.md": null }));
		expect(report.ok).toBe(false);
		expect(report.errors).toEqual([
			{ path: "docs/glossary.md", message: "missing required docs file" },
		]);
	});

	it("reports missing frontmatter", () => {
		const report = run(docs({ "docs/vision.md": "# Vision\n" }));
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/vision.md");
		expect(report.errors[0]?.message).toContain("missing YAML frontmatter");
	});

	it("reports frontmatter without a status key", () => {
		const report = run(docs({ "docs/vision.md": "---\ntitle: x\n---\n# Vision\n" }));
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toContain("frontmatter missing status");
	});

	it("reports an invalid content status", () => {
		const report = run(
			docs({ "docs/vision.md": "---\nstatus: proposed\n---\n# Vision\n" }),
		);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toContain('invalid status "proposed"');
	});

	it("reports an invalid ADR status", () => {
		const report = run(
			docs({ "docs/adr/0001-scope.md": "---\nstatus: review\n---\n# 0001 Scope\n" }),
		);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/adr/0001-scope.md");
		expect(report.errors[0]?.message).toContain('invalid status "review"');
	});

	it("requires status headers on requirement docs", () => {
		const files = docs({
			"docs/requirements/api.md": "# API\n\n- `[REQ-API-001]` The API MUST respond.\n",
		});
		appendReverseRow(files, "| REQ-API-001 | REQ | docs/requirements/api.md |");
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/requirements/api.md");
		expect(report.errors[0]?.message).toContain("missing YAML frontmatter");
	});
});

describe("checkDocs — requirement ids", () => {
	it("reports a definition outside docs/requirements/", () => {
		const files = docs({
			"docs/design/T-001-scope.md": "# T-001\n\n- `[REQ-X-001]` MUST be here.\n",
		});
		const report = run(files);
		expect(hasMessage(report, "definition of REQ-X-001 must live under docs/requirements/")).toBe(
			true,
		);
	});

	it("reports duplicate definitions", () => {
		const files = docs({
			"docs/requirements/zz.md": [
				"---",
				"status: draft",
				"---",
				"# Duplicate",
				"",
				"- `[REQ-UI-001]` Duplicate definition.",
				"",
			].join("\n"),
		});
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/requirements/zz.md");
		expect(report.errors[0]?.line).toBe(6);
		expect(report.errors[0]?.message).toContain("duplicate definition of REQ-UI-001");
	});

	it("reports undefined requirement mentions with a line number", () => {
		const vision = [
			"---",
			"status: draft",
			"---",
			"# Vision",
			"Refs REQ-UI-999.",
			"",
		].join("\n");
		const report = run(docs({ "docs/vision.md": vision }));
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]).toEqual({
			path: "docs/vision.md",
			line: 5,
			message: "undefined requirement id REQ-UI-999",
		});
	});
});

describe("checkDocs — ADRs", () => {
	it("reports duplicate ADR numbers", () => {
		const files = docs({
			"docs/adr/0001-second.md": "---\nstatus: proposed\n---\n# 0001 Second\n",
			"docs/adr/README.md": [
				"# Architecture Decision Records",
				"| [ADR-0001](0001-scope.md) | accepted | Scope |",
				"| [ADR-0001b](0001-second.md) | proposed | Second |",
				"",
			].join("\n"),
		});
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/adr/0001-second.md");
		expect(report.errors[0]?.message).toContain("duplicate ADR number 0001");
	});

	it("reports an ADR not linked from docs/adr/README.md", () => {
		const files = docs({
			"docs/adr/0002-followup.md": "---\nstatus: proposed\n---\n# 0002 Followup\n",
		});
		appendReverseRow(files, "| ADR-0002 | ADR | docs/adr/0002-followup.md |");
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/adr/README.md");
		expect(report.errors[0]?.message).toContain("ADR docs/adr/0002-followup.md is not linked");
	});
});

describe("checkDocs — relative links", () => {
	it("reports a broken link with its line number", () => {
		const vision = [
			"---",
			"status: draft",
			"---",
			"# Vision",
			"[broken](nope.md)",
			"",
		].join("\n");
		const report = run(docs({ "docs/vision.md": vision }));
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]).toEqual({
			path: "docs/vision.md",
			line: 5,
			message: "broken link: nope.md (resolved to docs/nope.md)",
		});
	});

	it("reports a link that escapes the repository", () => {
		const vision = [
			"---",
			"status: draft",
			"---",
			"# Vision",
			"[up](../../outside.md)",
			"",
		].join("\n");
		const report = run(docs({ "docs/vision.md": vision }));
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toContain("link target escapes the repository");
	});

	it("allows links to existing directories", () => {
		const vision = [
			"---",
			"status: draft",
			"---",
			"# Vision",
			"[dir](requirements/)",
			"",
		].join("\n");
		expect(run(docs({ "docs/vision.md": vision })).ok).toBe(true);
	});
});

describe("checkDocs — design ledger", () => {
	it("passes when Blocked by references resolve to done topics", () => {
		const files = docs({
			"docs/design/topics.md": topicsLedger([
				"| T-001 | Vision | done | — | — | — |",
				"| T-002 | Persistence | refining | draft | T-001 | — |",
			]),
		});
		expect(run(files).ok).toBe(true);
	});

	it("reports unknown Blocked by references", () => {
		const files = docs({
			"docs/design/topics.md": topicsLedger([
				"| T-002 | Persistence | refining | — | T-999 | — |",
			]),
		});
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/design/topics.md");
		expect(report.errors[0]?.message).toBe("T-002: blocked by unknown topic T-999");
	});

	it("reports self-blocks", () => {
		const files = docs({
			"docs/design/topics.md": topicsLedger([
				"| T-001 | Vision | refining | — | T-001 | — |",
			]),
		});
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toBe("T-001: blocked by itself");
	});

	it("reports blocker cycles", () => {
		const files = docs({
			"docs/design/topics.md": topicsLedger([
				"| T-001 | Vision | refining | — | T-002 | — |",
				"| T-002 | Persistence | captured | — | T-001 | — |",
			]),
		});
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/design/topics.md");
		expect(report.errors[0]?.message).toContain("dependency cycle");
	});

	it("reports ledger parse errors as issues instead of throwing", () => {
		const files = docs({
			"docs/design/topics.md": topicsLedger([
				"| T-001 | Vision | doing | — | — | — |",
			]),
		});
		const report = run(files);
		expect(report.ok).toBe(false);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/design/topics.md");
		expect(report.errors[0]?.message).toContain("ledger parse error");
		expect(report.errors[0]?.message).toContain("unknown topic status");
	});
});

describe("checkDocs — reverse index", () => {
	it("reports a missing reverse-index section", () => {
		const report = run(docs({ "docs/AGENTS.md": "# docs/ rules\n\nNo index.\n" }));
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/AGENTS.md");
		expect(report.errors[0]?.message).toContain('missing "## Reverse index" section');
	});

	it("reports a missing REQ row", () => {
		const files = docs();
		files["docs/AGENTS.md"] = (files["docs/AGENTS.md"] ?? "").replace(
			"| REQ-UI-001 | REQ | docs/requirements/ui.md |\n",
			"",
		);
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toContain(
			"reverse index missing row: | REQ-UI-001 | REQ | docs/requirements/ui.md |",
		);
	});

	it("reports a missing ADR row", () => {
		const files = docs();
		files["docs/AGENTS.md"] = (files["docs/AGENTS.md"] ?? "").replace(
			"| ADR-0001 | ADR | docs/adr/0001-scope.md |\n",
			"",
		);
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toContain(
			"reverse index missing row: | ADR-0001 | ADR | docs/adr/0001-scope.md |",
		);
	});

	it("reports a stale REQ definition path", () => {
		const files = docs({
			"docs/requirements/other.md": "---\nstatus: draft\n---\n# Other\n",
		});
		files["docs/AGENTS.md"] = (files["docs/AGENTS.md"] ?? "").replace(
			"| REQ-UI-001 | REQ | docs/requirements/ui.md |",
			"| REQ-UI-001 | REQ | docs/requirements/other.md |",
		);
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toContain(
			"stale definition for REQ-UI-001: docs/requirements/other.md (expected docs/requirements/ui.md)",
		);
	});

	it("reports a stale ADR definition path", () => {
		const files = docs();
		files["docs/AGENTS.md"] = (files["docs/AGENTS.md"] ?? "").replace(
			"| ADR-0001 | ADR | docs/adr/0001-scope.md |",
			"| ADR-0001 | ADR | docs/requirements/ui.md |",
		);
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toContain(
			"stale definition for ADR-0001: docs/requirements/ui.md (expected docs/adr/0001-scope.md)",
		);
	});

	it("reports a reverse-index path that does not exist", () => {
		const files = docs();
		files["docs/AGENTS.md"] = (files["docs/AGENTS.md"] ?? "").replace(
			"| REQ-UI-001 | REQ | docs/requirements/ui.md |",
			"| REQ-UI-001 | REQ | docs/requirements/missing.md |",
		);
		const report = run(files);
		expect(hasMessage(report, "reverse-index path does not exist: docs/requirements/missing.md")).toBe(
			true,
		);
		expect(hasMessage(report, "stale definition for REQ-UI-001")).toBe(true);
	});

	it("reports unknown REQ and ADR ids", () => {
		const reqFiles = docs();
		appendReverseRow(reqFiles, "| REQ-UI-999 | REQ | docs/requirements/ui.md |");
		expect(
			hasMessage(run(reqFiles), "unknown REQ id in reverse index: REQ-UI-999"),
		).toBe(true);

		const adrFiles = docs();
		appendReverseRow(adrFiles, "| ADR-0099 | ADR | docs/requirements/ui.md |");
		expect(hasMessage(run(adrFiles), "unknown ADR id in reverse index: ADR-0099")).toBe(true);
	});

	it("reports an ADR id that is not zero-padded to four digits", () => {
		const files = docs();
		appendReverseRow(files, "| ADR-1 | ADR | docs/requirements/ui.md |");
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toContain("invalid ADR id in reverse index: ADR-1");
	});

	it("reports an unknown reverse-index kind", () => {
		const files = docs();
		appendReverseRow(files, "| FOO | DOC | docs/vision.md |");
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toContain('unknown reverse-index kind "DOC"');
	});

	it("reports a duplicate reverse-index row", () => {
		const files = docs();
		appendReverseRow(files, "| REQ-UI-001 | REQ | docs/requirements/ui.md |");
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toContain("duplicate reverse-index row for REQ-UI-001");
	});
});

describe("formatCheckDocsReport", () => {
	it("states OK for a clean report", () => {
		expect(formatCheckDocsReport({ ok: true, errors: [] })).toBe("forge docs check: OK");
	});

	it("lists each issue with path and optional line", () => {
		const text = formatCheckDocsReport({
			ok: false,
			errors: [
				{ path: "docs/vision.md", line: 5, message: "broken link: nope.md" },
				{ path: "docs/AGENTS.md", message: "missing section" },
			],
		});
		expect(text).toContain("2 issues");
		expect(text).toContain("docs/vision.md:5: broken link: nope.md");
		expect(text).toContain("docs/AGENTS.md: missing section");
	});
});
