import { describe, expect, it } from "bun:test";
import { dirname, join } from "node:path";
import { formatAdrScaffoldSummary, scaffoldAdr } from "./adr-scaffold";
import type { DesignFs } from "./fs";
import { findTopic, readTopics } from "./ledger";

const cwd = "/project";

/** In-memory filesystem; keys are repo-relative, dirs are derived from files. */
function fakeFs(files: Record<string, string>): DesignFs {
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
			"| ADR-0003 | ADR | docs/adr/0003-cache.md |",
		]),
		"docs/adr/README.md": adrIndex([
			"| [ADR-0001](0001-scope.md) | accepted | Scope |",
			"| [ADR-0003](0003-cache.md) | proposed | Cache |",
		]),
		"docs/adr/0001-scope.md": "---\nstatus: accepted\n---\n\n# 0001 — Scope\n",
		"docs/adr/0003-cache.md": "---\nstatus: proposed\n---\n\n# 0003 — Cache\n",
		"docs/design/topics.md": ledger([
			"| T-001 | Vision | refining | decide | — | docs/design/T-001-vision.md |",
			"| T-002 | Storage | captured | — | — | — |",
		]),
	};
	for (const [path, value] of Object.entries(overrides)) {
		if (value === null) delete files[path];
		else files[path] = value;
	}
	return files;
}

function readFile(fs: DesignFs, rel: string): string {
	return fs.read(join(cwd, rel));
}

describe("scaffoldAdr — happy path", () => {
	it("allocates max+1, writes the proposed template, index row, reverse row, and ledger link", () => {
		const fs = fakeFs(baseFiles());
		const result = scaffoldAdr(cwd, "T-002", "Storage Engine Choice!", fs);
		expect(result.adrId).toBe("ADR-0004");
		expect(result.adrPath).toBe("docs/adr/0004-storage-engine-choice.md");
		expect(result.title).toBe("Storage Engine Choice!");
		expect(result.indexAction).toBe("added");
		expect(result.reverseIndexAction).toBe("added");
		expect(result.linkAdded).toBe(true);
		expect(readFile(fs, "docs/adr/0004-storage-engine-choice.md")).toBe(
			[
				"---",
				"status: proposed",
				"---",
				"",
				"# 0004 — Storage Engine Choice!",
				"",
				"## Context",
				"",
				"## Options",
				"",
				"1. ...",
				"",
				"## Decision",
				"",
				"## Consequences",
				"",
				"## Supersedes / Superseded by",
				"",
			].join("\n"),
		);
		const readme = readFile(fs, "docs/adr/README.md");
		expect(readme).toContain("| [ADR-0001](0001-scope.md) | accepted | Scope |");
		expect(readme).toContain(
			"| [ADR-0004](0004-storage-engine-choice.md) | proposed | Storage Engine Choice! |",
		);
		expect(readFile(fs, "docs/AGENTS.md")).toContain(
			"| ADR-0004 | ADR | docs/adr/0004-storage-engine-choice.md |",
		);
		const topic = findTopic(readTopics(cwd, fs), "T-002");
		expect(topic?.status).toBe("captured");
		expect(topic?.links).toContain("docs/adr/0004-storage-engine-choice.md");
		const summary = formatAdrScaffoldSummary(result);
		expect(summary).toContain("ADR-0004 scaffolded (status: proposed)");
		expect(summary).toContain("index row added");
		expect(summary).toContain("reverse-index row added");
		expect(summary).toContain("T-002 status: captured (ADR linked)");
	});

	it("starts at 0001 when no ADR files exist (README is excluded)", () => {
		const files = baseFiles({
			"docs/AGENTS.md": agents([]),
			"docs/adr/README.md": adrIndex([]),
			"docs/adr/0001-scope.md": null,
			"docs/adr/0003-cache.md": null,
		});
		const fs = fakeFs(files);
		const result = scaffoldAdr(cwd, "T-001", "Initial Decision", fs);
		expect(result.adrId).toBe("ADR-0001");
		expect(result.adrPath).toBe("docs/adr/0001-initial-decision.md");
	});

	it("sanitizes pipes in the title and slugifies the filename", () => {
		const fs = fakeFs(baseFiles());
		const result = scaffoldAdr(cwd, "T-002", "A | B   Ünicode", fs);
		expect(result.title).toBe("A / B Ünicode");
		expect(result.adrPath).toBe("docs/adr/0004-a-b-unicode.md");
		expect(readFile(fs, "docs/adr/README.md")).toContain(
			"| [ADR-0004](0004-a-b-unicode.md) | proposed | A / B Ünicode |",
		);
	});

	it("does not duplicate an existing ledger link", () => {
		const files = baseFiles({
			"docs/design/topics.md": ledger([
				"| T-002 | Storage | captured | — | — | docs/adr/0004-storage-engine-choice.md |",
			]),
		});
		const fs = fakeFs(files);
		const result = scaffoldAdr(cwd, "T-002", "Storage Engine Choice!", fs);
		expect(result.linkAdded).toBe(false);
		expect(
			findTopic(readTopics(cwd, fs), "T-002")?.links.filter(
				(link) => link === "docs/adr/0004-storage-engine-choice.md",
			),
		).toHaveLength(1);
	});
});

describe("scaffoldAdr — validation errors (transactional)", () => {
	it("rejects an empty title", () => {
		const fs = fakeFs(baseFiles());
		expect(() => scaffoldAdr(cwd, "T-002", "   ", fs)).toThrow(/ADR title is empty/);
	});

	it("rejects an unknown topic without writing", () => {
		const fs = fakeFs(baseFiles());
		expect(() => scaffoldAdr(cwd, "T-999", "Storage Engine Choice!", fs)).toThrow(
			/unknown topic "T-999"/,
		);
		expect(fs.exists(join(cwd, "docs/adr/0004-storage-engine-choice.md"))).toBe(false);
	});

	it("rejects an already existing target path without writing", () => {
		const files = baseFiles({
			"docs/adr/0001-storage-engine-choice.md": "---\nstatus: proposed\n---\n# exists\n",
		});
		const base = fakeFs(files);
		const fs: DesignFs = { ...base, list: () => [] };
		const readmeBefore = readFile(fs, "docs/adr/README.md");
		const agentsBefore = readFile(fs, "docs/AGENTS.md");
		expect(() => scaffoldAdr(cwd, "T-002", "Storage Engine Choice!", fs)).toThrow(
			/docs\/adr\/0001-storage-engine-choice\.md already exists/,
		);
		expect(readFile(fs, "docs/adr/README.md")).toBe(readmeBefore);
		expect(readFile(fs, "docs/AGENTS.md")).toBe(agentsBefore);
	});

	it("rejects a missing ADR README without writing the ADR or ledger link", () => {
		const fs = fakeFs(baseFiles({ "docs/adr/README.md": null }));
		expect(() => scaffoldAdr(cwd, "T-002", "Storage Engine Choice!", fs)).toThrow(
			/docs\/adr\/README\.md is missing/,
		);
		expect(fs.exists(join(cwd, "docs/adr/0004-storage-engine-choice.md"))).toBe(false);
		expect(findTopic(readTopics(cwd, fs), "T-002")?.links).toEqual([]);
	});

	it("rejects a missing reverse-index section without writing the ADR or index row", () => {
		const noSection = "# docs rules\n\nNo index.\n";
		const fs = fakeFs(baseFiles({ "docs/AGENTS.md": noSection }));
		expect(() => scaffoldAdr(cwd, "T-002", "Storage Engine Choice!", fs)).toThrow(
			/missing "## Reverse index" section/,
		);
		expect(fs.exists(join(cwd, "docs/adr/0004-storage-engine-choice.md"))).toBe(false);
		expect(readFile(fs, "docs/adr/README.md")).not.toContain("ADR-0004");
		expect(readFile(fs, "docs/AGENTS.md")).toBe(noSection);
		expect(findTopic(readTopics(cwd, fs), "T-002")?.links).toEqual([]);
	});

	it("rejects a missing reverse-index table without writing", () => {
		const noTable = "# docs rules\n\n## Reverse index\n\nNo table.\n";
		const fs = fakeFs(baseFiles({ "docs/AGENTS.md": noTable }));
		expect(() => scaffoldAdr(cwd, "T-002", "Storage Engine Choice!", fs)).toThrow(
			/table is missing/,
		);
		expect(fs.exists(join(cwd, "docs/adr/0004-storage-engine-choice.md"))).toBe(false);
		expect(readFile(fs, "docs/adr/README.md")).not.toContain("ADR-0004");
	});

	it("rejects a missing docs/AGENTS.md without writing", () => {
		const fs = fakeFs(baseFiles({ "docs/AGENTS.md": null }));
		expect(() => scaffoldAdr(cwd, "T-002", "Storage Engine Choice!", fs)).toThrow(
			/docs\/AGENTS\.md is missing/,
		);
		expect(fs.exists(join(cwd, "docs/adr/0004-storage-engine-choice.md"))).toBe(false);
		expect(readFile(fs, "docs/adr/README.md")).not.toContain("ADR-0004");
	});
});
