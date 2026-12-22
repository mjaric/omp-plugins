import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { decideTopic, formatDecideSummary, type DecideFs } from "./decide";
import { findTopic, readTopics } from "./ledger";

const cwd = "/project";

/** In-memory filesystem; keys are repo-relative, dirs are derived from files. */
function fakeFs(files: Record<string, string>): DecideFs {
	const store = new Map<string, string>();
	const dirs = new Set<string>([cwd]);
	for (const [rel, content] of Object.entries(files)) {
		const absolute = join(cwd, rel);
		store.set(absolute, content);
		let dir = join(absolute, "..");
		while (dir.length >= cwd.length) {
			dirs.add(dir);
			if (dir === cwd) break;
			dir = join(dir, "..");
		}
	}
	return {
		exists: (path) => store.has(path) || dirs.has(path.replace(/\/+$/, "")),
		read: (path) => store.get(path) ?? "",
		write: (path, content) => {
			store.set(path, content);
		},
		mkdirp: () => {},
		list: (dir) => [...store.keys()].filter((path) => path.startsWith(`${dir}/`)).sort(),
	};
}

function ledger(rows: readonly string[]): string {
	return [
		"# Design topics",
		"",
		"| ID | Topic | Status | Next step | Blocked by | Links |",
		"| --- | --- | --- | --- | --- | --- |",
		...rows,
		"",
	].join("\n");
}

function agents(rows: readonly string[]): string {
	return [
		"# docs/ — rules for agents",
		"",
		"## Reverse index",
		"",
		"| ID | Kind | Definition |",
		"| --- | --- | --- |",
		...rows,
		"",
	].join("\n");
}

function adrIndex(rows: readonly string[]): string {
	return [
		"# Architecture Decision Records",
		"",
		"## Index",
		"",
		"| ADR | Status | Title |",
		"| --- | --- | --- |",
		...rows,
		"",
	].join("\n");
}

function baseFiles(overrides: Record<string, string | null> = {}): Record<string, string> {
	const files: Record<string, string> = {
		"docs/AGENTS.md": agents([
			"| ADR-0001 | ADR | docs/adr/0001-scope.md |",
			"| ADR-0002 | ADR | docs/adr/0002-cache.md |",
		]),
		"docs/adr/README.md": adrIndex([
			"| [ADR-0001](0001-scope.md) | accepted | Scope |",
			"| [ADR-0002](0002-cache.md) | proposed | Cache |",
		]),
		"docs/adr/0001-scope.md": ["---", "status: accepted", "---", "# 0001 — Scope", ""].join(
			"\n",
		),
		"docs/adr/0002-cache.md": ["---", "status: proposed", "---", "# 0002 — Cache", ""].join(
			"\n",
		),
		"docs/adr/0003-store-choice.md": [
			"---",
			"status: proposed",
			"owner: arch",
			"---",
			"",
			"# 0003 — Store choice",
			"",
			"## Context",
			"",
			"Body text.",
			"",
		].join("\n"),
		"docs/design/topics.md": ledger([
			"| T-001 | Vision | done | — | — | docs/design/T-001-vision.md |",
			"| T-002 | Cache | captured | draft | — | — |",
			"| T-003 | Persistence | needs-decision | pick store | — | docs/design/T-003-persistence.md |",
		]),
	};
	for (const [path, value] of Object.entries(overrides)) {
		if (value === null) delete files[path];
		else files[path] = value;
	}
	return files;
}

function readFile(fs: DecideFs, rel: string): string {
	return fs.read(join(cwd, rel));
}

describe("decideTopic — acceptance flow", () => {
	it("records acceptance across ADR frontmatter, index, reverse index and ledger", () => {
		const fs = fakeFs(baseFiles());
		const result = decideTopic(cwd, "T-003", "0003", fs);
		expect(result.adrId).toBe("ADR-0003");
		expect(result.adrPath).toBe("docs/adr/0003-store-choice.md");
		expect(result.alreadyAccepted).toBe(false);
		expect(result.indexAction).toBe("added");
		expect(result.reverseIndexAction).toBe("added");
		expect(result.linkAdded).toBe(true);

		const adr = readFile(fs, "docs/adr/0003-store-choice.md");
		expect(adr).toContain("status: accepted");
		expect(adr).toContain("owner: arch");
		expect(adr).toContain("# 0003 — Store choice");
		expect(adr).toContain("Body text.");
		expect(adr).not.toContain("proposed");

		const readme = readFile(fs, "docs/adr/README.md");
		expect(readme).toContain("| [ADR-0003](0003-store-choice.md) | accepted | Store choice |");

		const reverse = readFile(fs, "docs/AGENTS.md");
		expect(reverse).toContain("| ADR-0003 | ADR | docs/adr/0003-store-choice.md |");

		const topic = findTopic(readTopics(cwd, fs), "T-003");
		expect(topic?.status).toBe("refining");
		expect(topic?.nextStep).toBe("pick store");
		expect(topic?.links).toContain("docs/adr/0003-store-choice.md");

		const summary = formatDecideSummary(result);
		expect(summary).toContain("ADR-0003 accepted");
		expect(summary).toContain("index row added");
		expect(summary).toContain("reverse-index row added");
		expect(summary).toContain("T-003: needs-decision → refining");
	});

	it("resolves NNNN, ADR-NNNN, filename and repo-relative path", () => {
		const refs = ["0003", "ADR-0003", "0003-store-choice.md", "docs/adr/0003-store-choice.md"];
		for (const ref of refs) {
			const fs = fakeFs(baseFiles());
			expect(decideTopic(cwd, "T-003", ref, fs).adrPath).toBe(
				"docs/adr/0003-store-choice.md",
			);
		}
	});

	it("updates an existing index row instead of adding a duplicate", () => {
		const files = baseFiles({
			"docs/adr/README.md": adrIndex([
				"| [ADR-0001](0001-scope.md) | accepted | Scope |",
				"| [ADR-0003](0003-store-choice.md) | proposed | Store choice |",
			]),
		});
		const fs = fakeFs(files);
		const result = decideTopic(cwd, "T-003", "ADR-0003", fs);
		expect(result.indexAction).toBe("updated");
		const readme = readFile(fs, "docs/adr/README.md");
		expect(readme.match(/ADR-0003/g)?.length).toBe(1);
		expect(readme).toContain("| [ADR-0003](0003-store-choice.md) | accepted | Store choice |");
	});

	it("replaces an existing reverse-index row with the canonical definition path", () => {
		const files = baseFiles({
			"docs/AGENTS.md": agents([
				"| ADR-0001 | ADR | docs/adr/0001-scope.md |",
				"| ADR-0003 | ADR | docs/adr/0003-old.md |",
			]),
		});
		const fs = fakeFs(files);
		const result = decideTopic(cwd, "T-003", "0003", fs);
		expect(result.reverseIndexAction).toBe("updated");
		const reverse = readFile(fs, "docs/AGENTS.md");
		expect(reverse).toContain("| ADR-0003 | ADR | docs/adr/0003-store-choice.md |");
		expect(reverse).not.toContain("0003-old.md");
	});

	it("is idempotent when the ADR is already accepted and linked", () => {
		const files = baseFiles({
			"docs/adr/0003-store-choice.md": [
				"---",
				"status: accepted",
				"---",
				"",
				"# 0003 — Store choice",
				"",
			].join("\n"),
			"docs/adr/README.md": adrIndex([
				"| [ADR-0003](0003-store-choice.md) | accepted | Store choice |",
			]),
			"docs/AGENTS.md": agents([
				"| ADR-0003 | ADR | docs/adr/0003-store-choice.md |",
			]),
			"docs/design/topics.md": ledger([
				"| T-003 | Persistence | refining | pick store | — | docs/design/T-003-persistence.md, docs/adr/0003-store-choice.md |",
			]),
		});
		const fs = fakeFs(files);
		const before = readFile(fs, "docs/adr/0003-store-choice.md");
		const result = decideTopic(cwd, "T-003", "0003", fs);
		expect(result.alreadyAccepted).toBe(true);
		expect(result.previousStatus).toBe("refining");
		expect(result.topic.status).toBe("refining");
		expect(result.linkAdded).toBe(false);
		expect(result.indexAction).toBe("updated");
		expect(result.reverseIndexAction).toBe("updated");
		expect(readFile(fs, "docs/adr/0003-store-choice.md")).toBe(before);
		expect(formatDecideSummary(result)).toContain("was already accepted");
	});

	it("keeps a status other than needs-decision and only adds the link", () => {
		const fs = fakeFs(baseFiles());
		const result = decideTopic(cwd, "T-002", "0002", fs);
		expect(result.previousStatus).toBe("captured");
		expect(result.topic.status).toBe("captured");
		expect(result.topic.links).toContain("docs/adr/0002-cache.md");
		expect(formatDecideSummary(result)).toContain("T-002 status: captured");
	});

	it("falls back to the filename slug when the ADR has no title heading", () => {
		const files = baseFiles({
			"docs/adr/0004-cache-strategy.md": [
				"---",
				"status: proposed",
				"---",
				"",
				"Body only.",
				"",
			].join("\n"),
		});
		const fs = fakeFs(files);
		const result = decideTopic(cwd, "T-002", "0004", fs);
		expect(result.indexAction).toBe("added");
		expect(readFile(fs, "docs/adr/README.md")).toContain(
			"| [ADR-0004](0004-cache-strategy.md) | accepted | cache strategy |",
		);
	});

	it("appends a minimal Index table when the ADR README has none", () => {
		const files = baseFiles({
			"docs/adr/README.md": "# Architecture Decision Records\n\nProse only.\n",
		});
		const fs = fakeFs(files);
		const result = decideTopic(cwd, "T-003", "0003", fs);
		expect(result.indexAction).toBe("added");
		const readme = readFile(fs, "docs/adr/README.md");
		expect(readme.match(/## Index/g)?.length).toBe(1);
		expect(readme).toContain("| ADR | Status | Title |");
		expect(readme).toContain("| [ADR-0003](0003-store-choice.md) | accepted | Store choice |");
	});

	it("inserts the Index table inside an existing Index section without a table", () => {
		const files = baseFiles({
			"docs/adr/README.md": "# Architecture Decision Records\n\n## Index\n\nNo table yet.\n",
		});
		const fs = fakeFs(files);
		const result = decideTopic(cwd, "T-003", "0003", fs);
		expect(result.indexAction).toBe("added");
		const readme = readFile(fs, "docs/adr/README.md");
		expect(readme.match(/## Index/g)?.length).toBe(1);
		expect(readme).toContain("No table yet.");
		expect(readme).toContain("| [ADR-0003](0003-store-choice.md) | accepted | Store choice |");
	});
});

describe("decideTopic — validation errors", () => {
	it("rejects an unknown topic", () => {
		const fs = fakeFs(baseFiles());
		expect(() => decideTopic(cwd, "T-999", "0003", fs)).toThrow(/unknown topic "T-999"/);
	});

	it("rejects a missing ADR reference", () => {
		const fs = fakeFs(baseFiles());
		expect(() => decideTopic(cwd, "T-003", "9999", fs)).toThrow(/ADR not found: "9999"/);
	});

	it("rejects an ambiguous ADR number", () => {
		const files = baseFiles({
			"docs/adr/0003-alt.md": ["---", "status: proposed", "---", "# 0003 Alt"].join("\n"),
		});
		const fs = fakeFs(files);
		expect(() => decideTopic(cwd, "T-003", "0003", fs)).toThrow(/ambiguous ADR reference/);
		expect(decideTopic(cwd, "T-003", "0003-alt.md", fs).adrPath).toBe(
			"docs/adr/0003-alt.md",
		);
	});

	it("rejects README.md as an ADR reference", () => {
		const fs = fakeFs(baseFiles());
		expect(() => decideTopic(cwd, "T-003", "README.md", fs)).toThrow(/not the index README/);
	});

	it("rejects missing or invalid ADR frontmatter", () => {
		const noFront = fakeFs(
			baseFiles({ "docs/adr/0003-store-choice.md": "# 0003 — Store choice\n" }),
		);
		expect(() => decideTopic(cwd, "T-003", "0003", noFront)).toThrow(
			/missing YAML frontmatter/,
		);

		const noStatus = fakeFs(
			baseFiles({ "docs/adr/0003-store-choice.md": "---\ntitle: x\n---\n# x\n" }),
		);
		expect(() => decideTopic(cwd, "T-003", "0003", noStatus)).toThrow(/frontmatter missing status/);

		const invalid = fakeFs(
			baseFiles({
				"docs/adr/0003-store-choice.md": "---\nstatus: review\n---\n# x\n",
			}),
		);
		expect(() => decideTopic(cwd, "T-003", "0003", invalid)).toThrow(/invalid status "review"/);
	});

	it("rejects a missing ADR README or reverse-index section without writing", () => {
		const noReadme = fakeFs(baseFiles({ "docs/adr/README.md": null }));
		expect(() => decideTopic(cwd, "T-003", "0003", noReadme)).toThrow(
			/docs\/adr\/README\.md is missing/,
		);
		expect(readFile(noReadme, "docs/adr/0003-store-choice.md")).toContain("status: proposed");

		const noSection = fakeFs(baseFiles({ "docs/AGENTS.md": "# docs rules\n\nNo index.\n" }));
		expect(() => decideTopic(cwd, "T-003", "0003", noSection)).toThrow(
			/missing "## Reverse index" section/,
		);
		expect(readFile(noSection, "docs/adr/0003-store-choice.md")).toContain("status: proposed");
		expect(readFile(noSection, "docs/adr/README.md")).not.toContain("ADR-0003");
		expect(findTopic(readTopics(cwd, noSection), "T-003")?.status).toBe("needs-decision");
	});
});
