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
			"- G1 — The UI MUST render.",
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
		"docs/glossary.md": [
			"---",
			"status: accepted",
			"---",
			"# Glossary",
			"",
			"| Term | Definition | Avoid |",
			"| --- | --- | --- |",
			"",
		].join("\n"),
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
			"- `[REQ-UI-001]` The UI MUST render (G1).",
			"- `[REQ-MM-001a]` The model MUST parse (G1).",
			"",
			"See REQ-UI-001.",
			"",
		].join("\n"),
		"docs/design/topics.md": "# Design topics\n",
		"docs/design/HANDOFF.md": "# Design handoff\n",
		"docs/design/T-001-scope.md": "# T-001 — Scope\n",
		"docs/99-implementation-guide.md": [
			"---",
			"status: draft",
			"---",
			"# 99 — Implementation guide",
			"",
			"## Slices",
			"",
			"| Slice | Design topic | Scope | Gate |",
			"| --- | --- | --- | --- |",
			"| `<name>` | `T-NNN` | `REQ-<DOMAIN>-NNN` ids + files/crates in scope | `<gate>` |",
			"",
		].join("\n"),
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
			"docs/vision.md": [
				"---",
				"status: review",
				"---",
				"# Vision",
				"",
				"- G1 — The UI MUST render.",
			].join("\n"),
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
		const report = run(docs({ "docs/vision.md": "# Vision\n\n- G1 — Render.\n" }));
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/vision.md");
		expect(report.errors[0]?.message).toContain("missing YAML frontmatter");
	});

	it("reports frontmatter without a status key", () => {
		const report = run(
			docs({ "docs/vision.md": "---\ntitle: x\n---\n# Vision\n\n- G1 — Render.\n" }),
		);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toContain("frontmatter missing status");
	});

	it("reports an invalid content status", () => {
		const report = run(
			docs({ "docs/vision.md": "---\nstatus: proposed\n---\n# Vision\n\n- G1 — Render.\n" }),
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
			"docs/requirements/api.md": "# API\n\n- `[REQ-API-001]` The API MUST respond (G1).\n",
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
			"docs/design/T-001-scope.md": "# T-001\n\n- `[REQ-X-001]` MUST be here (G1).\n",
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
				"- `[REQ-UI-001]` Duplicate definition (G1).",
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
			"- G1 — The UI MUST render.",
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
			"- G1 — The UI MUST render.",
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
			"- G1 — The UI MUST render.",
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
			"- G1 — The UI MUST render.",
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

	it("reports duplicate topic ids", () => {
		const files = docs({
			"docs/design/topics.md": topicsLedger([
				"| T-001 | Vision | refining | — | — | — |",
				"| T-001 | Duplicate | captured | — | — | — |",
			]),
		});
		const report = run(files);
		expect(report.ok).toBe(false);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/design/topics.md");
		expect(report.errors[0]?.message).toContain("duplicate topic id T-001");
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

describe("checkDocs — fenced code scanning", () => {
	it("ignores REQ-looking text inside backtick fences", () => {
		const files = validDocs();
		const fence = ["```md", "- `[REQ-UI-002]` fake", "See REQ-UI-999.", "```"].join("\n");
		files["docs/vision.md"] = `${files["docs/vision.md"]}\n${fence}\n`;
		expect(run(files)).toEqual({ ok: true, errors: [] });
	});

	it("ignores tilde fences and unclosed fences to EOF", () => {
		const files = validDocs();
		files["docs/vision.md"] = `${files["docs/vision.md"]}\n~~~\nREQ-UI-999\n`;
		expect(run(files).ok).toBe(true);
	});

	it("still checks real content after a closed fence", () => {
		const files = validDocs();
		files["docs/vision.md"] =
			`${files["docs/vision.md"]}\n\`\`\`\nREQ-UI-999\n\`\`\`\nReal REQ-UI-888.\n`;
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toBe("undefined requirement id REQ-UI-888");
	});
});

describe("checkDocs — goals", () => {
	it("reports duplicate goal ids", () => {
		const vision = [
			"---",
			"status: draft",
			"---",
			"# Vision",
			"",
			"- G1 — First.",
			"- **G1** — Duplicate.",
			"",
		].join("\n");
		const report = run(docs({ "docs/vision.md": vision }));
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/vision.md");
		expect(report.errors[0]?.line).toBe(7);
		expect(report.errors[0]?.message).toContain("duplicate goal id G1");
	});

	it("reports undefined goal mentions across docs", () => {
		const files = docs();
		files["docs/vision.md"] = `${files["docs/vision.md"]}\nRefs G9.\n`;
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/vision.md");
		expect(report.errors[0]?.message).toBe("undefined goal id G9");
	});

	it("ignores goal mentions inside fenced code and HTML comments", () => {
		const files = docs();
		files["docs/vision.md"] =
			`${files["docs/vision.md"]}\n\`\`\`\nG9\n\`\`\`\n<!-- G8\nG7 -->\n`;
		expect(run(files).ok).toBe(true);
	});

	it("requires each REQ definition line to cite a defined goal", () => {
		const files = docs({
			"docs/requirements/ui.md": [
				"---",
				"status: draft",
				"---",
				"# UI requirements",
				"",
				"- `[REQ-UI-001]` The UI MUST render.",
				"- `[REQ-MM-001a]` The model MUST parse (G1).",
				"",
				"See REQ-UI-001.",
				"",
			].join("\n"),
		});
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/requirements/ui.md");
		expect(report.errors[0]?.line).toBe(6);
		expect(report.errors[0]?.message).toContain(
			"requirement REQ-UI-001 must cite at least one defined goal",
		);
	});

	it("reports a definition citing only an undefined goal", () => {
		const files = docs({
			"docs/requirements/ui.md": [
				"---",
				"status: draft",
				"---",
				"# UI requirements",
				"",
				"- `[REQ-UI-001]` Render (G9).",
				"- `[REQ-MM-001a]` Parse (G1).",
				"",
				"See REQ-UI-001.",
				"",
			].join("\n"),
		});
		const report = run(files);
		expect(hasMessage(report, "undefined goal id G9")).toBe(true);
		expect(
			hasMessage(report, "requirement REQ-UI-001 must cite at least one defined goal"),
		).toBe(true);
	});

	it("accepts heading and bold goal definitions", () => {
		const vision = [
			"---",
			"status: draft",
			"---",
			"# Vision",
			"",
			"### G1 — First",
			"",
			"- **G2** — Second.",
			"",
		].join("\n");
		const files = docs({
			"docs/vision.md": vision,
			"docs/requirements/ui.md": [
				"---",
				"status: draft",
				"---",
				"# UI requirements",
				"",
				"- `[REQ-UI-001]` Render (G1).",
				"- `[REQ-MM-001a]` Parse (G2).",
				"",
				"See REQ-UI-001.",
				"",
			].join("\n"),
		});
		expect(run(files).ok).toBe(true);
	});
});

describe("checkDocs — glossary table", () => {
	function glossary(rows: readonly string[]): string {
		return [
			"---",
			"status: accepted",
			"---",
			"# Glossary",
			"",
			"| Term | Definition | Avoid |",
			"| --- | --- | --- |",
			...rows,
			"",
		].join("\n");
	}

	it("accepts a populated glossary table", () => {
		const files = docs({
			"docs/glossary.md": glossary(["| Slice | One delivery unit. | batch |"]),
		});
		expect(run(files).ok).toBe(true);
	});

	it("ignores an empty placeholder table", () => {
		expect(run(docs({ "docs/glossary.md": glossary([]) })).ok).toBe(true);
	});

	it("reports empty Term and Definition cells with line numbers", () => {
		const files = docs({
			"docs/glossary.md": glossary(["|  | Missing term | — |", "| Topic |  | — |"]),
		});
		const report = run(files);
		expect(report.errors).toHaveLength(2);
		expect(report.errors[0]?.line).toBe(8);
		expect(report.errors[0]?.message).toContain("empty Term");
		expect(report.errors[1]?.line).toBe(9);
		expect(report.errors[1]?.message).toContain("empty Definition");
	});

	it("reports duplicate terms case-insensitively", () => {
		const files = docs({
			"docs/glossary.md": glossary(["| Slice | One. | — |", "| slice | Two. | — |"]),
		});
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.line).toBe(9);
		expect(report.errors[0]?.message).toContain('duplicate glossary term "slice"');
	});

	it("ignores glossary-like tables in fenced code", () => {
		const glossaryDoc = [
			"---",
			"status: accepted",
			"---",
			"# Glossary",
			"",
			"```md",
			"| Term | Definition | Avoid |",
			"| --- | --- | --- |",
			"| A | x | y |",
			"| a | z | w |",
			"```",
			"",
		].join("\n");
		expect(run(docs({ "docs/glossary.md": glossaryDoc })).ok).toBe(true);
	});
});

describe("checkDocs — implementation guide slices", () => {
	function guide(rows: readonly string[]): string {
		return [
			"---",
			"status: draft",
			"---",
			"# 99 — Implementation guide",
			"",
			"## Slices",
			"",
			"| Slice | Design topic | Scope | Gate |",
			"| --- | --- | --- | --- |",
			...rows,
			"",
		].join("\n");
	}

	function topics(files: Record<string, string>): Record<string, string> {
		files["docs/design/topics.md"] = topicsLedger([
			"| T-001 | Access Scope | ready-for-spec | — | — | — |",
		]);
		return files;
	}

	it("accepts valid concrete rows and ADR-only scopes", () => {
		const files = topics(
			docs({
				"docs/99-implementation-guide.md": guide([
					"| core | T-001 | `REQ-UI-001` render | `bun test` |",
					"| auth | T-001 | docs/adr/0001-scope.md | `bun test` |",
				]),
			}),
		);
		expect(run(files).ok).toBe(true);
	});

	it("ignores placeholder rows with <...> or literal T-NNN", () => {
		const placeholderOnly = docs({
			"docs/design/topics.md": null,
			"docs/99-implementation-guide.md": guide([
				"| `<name>` | `T-NNN` | `REQ-<DOMAIN>-NNN` ids | `<gate>` |",
				"| core | T-NNN | scope | gate |",
			]),
		});
		expect(run(placeholderOnly).ok).toBe(true);
	});

	it("reports an unknown design topic", () => {
		const files = topics(
			docs({
				"docs/99-implementation-guide.md": guide(["| core | T-999 | scope | gate |"]),
			}),
		);
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.path).toBe("docs/99-implementation-guide.md");
		expect(report.errors[0]?.line).toBe(10);
		expect(report.errors[0]?.message).toBe(
			'slice "core" references unknown design topic T-999',
		);
	});

	it("reports a missing ledger when concrete rows exist", () => {
		const files = docs({
			"docs/design/topics.md": null,
			"docs/99-implementation-guide.md": guide(["| core | T-001 | scope | gate |"]),
		});
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toContain(
			"slice \"core\" references design topic T-001 but docs/design/topics.md is missing",
		);
	});

	it("reports an invalid design topic cell", () => {
		const files = topics(
			docs({
				"docs/99-implementation-guide.md": guide(["| core | topic-1 | scope | gate |"]),
			}),
		);
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.message).toContain('invalid Design topic "topic-1"');
	});

	it("reports duplicate slice names", () => {
		const files = topics(
			docs({
				"docs/99-implementation-guide.md": guide([
					"| core | T-001 | scope | gate |",
					"| CORE | T-001 | scope | gate |",
				]),
			}),
		);
		const report = run(files);
		expect(report.errors).toHaveLength(1);
		expect(report.errors[0]?.line).toBe(11);
		expect(report.errors[0]?.message).toContain('duplicate slice "CORE"');
	});

	it("reports empty slice, topic, scope, and gate cells", () => {
		const files = topics(
			docs({
				"docs/99-implementation-guide.md": guide([
					"|  | T-001 | scope | gate |",
					"| s2 |  | scope | gate |",
					"| s3 | T-001 |  | gate |",
					"| s4 | T-001 | scope |  |",
				]),
			}),
		);
		const report = run(files);
		expect(report.errors).toHaveLength(4);
		expect(report.errors[0]?.message).toContain("empty Slice");
		expect(report.errors[1]?.message).toContain('slice "s2" has an empty Design topic');
		expect(report.errors[2]?.message).toContain('slice "s3" has an empty Scope');
		expect(report.errors[3]?.message).toContain('slice "s4" has an empty Gate');
	});

	it("reports an undefined REQ id mentioned in Scope with the row line", () => {
		const files = topics(
			docs({
				"docs/99-implementation-guide.md": guide([
					"| core | T-001 | `REQ-UI-999` render | gate |",
				]),
			}),
		);
		const report = run(files);
		const rowError = report.errors.find((error) =>
			error.message.includes('slice "core" references undefined requirement id REQ-UI-999'),
		);
		expect(rowError?.path).toBe("docs/99-implementation-guide.md");
		expect(rowError?.line).toBe(10);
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
