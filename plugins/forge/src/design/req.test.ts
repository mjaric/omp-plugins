import { describe, expect, it } from "bun:test";
import { dirname, join } from "node:path";
import type { DesignFs } from "./fs";
import { findTopic, readTopics } from "./ledger";
import { formatReqSummary, nextReqId, recordRequirement } from "./req";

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

function vision(goals: readonly string[] = ["- G1 — The UI MUST render."]): string {
	return ["---", "status: draft", "---", "# Vision", "", ...goals, ""].join("\n");
}

function baseFiles(overrides: Record<string, string | null> = {}): Record<string, string> {
	const files: Record<string, string> = {
		"docs/AGENTS.md": agents([]),
		"docs/vision.md": vision(),
		"docs/design/topics.md": ledger([
			"| T-001 | Vision | refining | draft reqs | — | docs/design/T-001-vision.md |",
			"| T-002 | UI | captured | — | — | — |",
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

function uiFile(status: string, body: readonly string[]): string {
	return ["---", `status: ${status}`, "---", "# UI requirements", "", ...body, ""].join("\n");
}

describe("recordRequirement — happy path", () => {
	it("creates the domain requirements file, reverse row, and ledger link", () => {
		const fs = fakeFs(baseFiles());
		const result = recordRequirement(cwd, "T-002", "REQ-UI-001", "The UI MUST render (G1).", fs);
		expect(result.created).toBe(true);
		expect(result.reqPath).toBe("docs/requirements/ui.md");
		expect(result.fileStatus).toBe("draft");
		expect(result.demoted).toBe(false);
		expect(result.linkAdded).toBe(true);
		expect(result.reverseIndexAction).toBe("added");
		expect(readFile(fs, "docs/requirements/ui.md")).toBe(
			[
				"---",
				"status: draft",
				"---",
				"",
				"# UI requirements",
				"",
				"- `[REQ-UI-001]` The UI MUST render (G1).",
				"",
			].join("\n"),
		);
		expect(readFile(fs, "docs/AGENTS.md")).toContain(
			"| REQ-UI-001 | REQ | docs/requirements/ui.md |",
		);
		const topic = findTopic(readTopics(cwd, fs), "T-002");
		expect(topic?.links).toContain("docs/requirements/ui.md");
		expect(topic?.status).toBe("captured");
		const summary = formatReqSummary(result);
		expect(summary).toContain("REQ-UI-001 recorded");
		expect(summary).toContain("created; status: draft");
		expect(summary).toContain("reverse-index row added");
		expect(summary).toContain("(REQ linked)");
	});

	it("accepts a lowercase suffix and normalizes the statement whitespace", () => {
		const fs = fakeFs(baseFiles());
		const result = recordRequirement(cwd, "T-001", "REQ-MM-001a", "The   model MUST parse (G1).", fs);
		expect(result.reqPath).toBe("docs/requirements/mm.md");
		expect(readFile(fs, "docs/requirements/mm.md")).toContain(
			"- `[REQ-MM-001a]` The model MUST parse (G1).",
		);
		expect(readFile(fs, "docs/requirements/mm.md")).toContain("# MM requirements");
	});

	it("appends to an existing file preserving content and status", () => {
		const existing = uiFile("draft", ["- `[REQ-UI-001]` The UI MUST render (G1)."]);
		const fs = fakeFs(baseFiles({ "docs/requirements/ui.md": existing }));
		const result = recordRequirement(cwd, "T-002", "REQ-UI-002", "The UI MUST scroll (G1).", fs);
		expect(result.created).toBe(false);
		expect(result.previousFileStatus).toBe("draft");
		expect(result.demoted).toBe(false);
		const content = readFile(fs, "docs/requirements/ui.md");
		expect(content).toStartWith("---\nstatus: draft\n---\n");
		expect(content).toContain("- `[REQ-UI-001]` The UI MUST render (G1).");
		expect(content).toContain("- `[REQ-UI-002]` The UI MUST scroll (G1).");
		expect(content.indexOf("REQ-UI-001")).toBeLessThan(content.indexOf("REQ-UI-002"));
		expect(readFile(fs, "docs/AGENTS.md")).toContain(
			"| REQ-UI-002 | REQ | docs/requirements/ui.md |",
		);
	});

	it("preserves a review status when appending", () => {
		const existing = uiFile("review", ["- `[REQ-UI-001]` The UI MUST render (G1)."]);
		const fs = fakeFs(baseFiles({ "docs/requirements/ui.md": existing }));
		const result = recordRequirement(cwd, "T-002", "REQ-UI-002", "The UI MUST scroll (G1).", fs);
		expect(result.demoted).toBe(false);
		expect(result.fileStatus).toBe("review");
		expect(readFile(fs, "docs/requirements/ui.md")).toStartWith("---\nstatus: review\n---\n");
	});

	it("demotes an accepted requirements file to draft and reports it", () => {
		const existing = uiFile("accepted", ["- `[REQ-UI-001]` The UI MUST render (G1)."]);
		const fs = fakeFs(baseFiles({ "docs/requirements/ui.md": existing }));
		const result = recordRequirement(cwd, "T-002", "REQ-UI-002", "The UI MUST scroll (G1).", fs);
		expect(result.demoted).toBe(true);
		expect(result.previousFileStatus).toBe("accepted");
		expect(result.fileStatus).toBe("draft");
		const content = readFile(fs, "docs/requirements/ui.md");
		expect(content).toStartWith("---\nstatus: draft\n---\n");
		expect(content).not.toContain("status: accepted");
		expect(content).toContain("- `[REQ-UI-001]` The UI MUST render (G1).");
		expect(formatReqSummary(result)).toContain("demoted from accepted");
	});

	it("updates an existing stale reverse-index row", () => {
		const files = baseFiles({
			"docs/AGENTS.md": agents([
				"| REQ-UI-001 | REQ | docs/requirements/old.md |",
			]),
		});
		const fs = fakeFs(files);
		const result = recordRequirement(cwd, "T-002", "REQ-UI-001", "The UI MUST render (G1).", fs);
		expect(result.reverseIndexAction).toBe("updated");
		const reverse = readFile(fs, "docs/AGENTS.md");
		expect(reverse).toContain("| REQ-UI-001 | REQ | docs/requirements/ui.md |");
		expect(reverse).not.toContain("old.md");
	});

	it("does not duplicate the ledger link when already present", () => {
		const files = baseFiles({
			"docs/design/topics.md": ledger([
				"| T-001 | Vision | refining | draft | — | docs/requirements/ui.md |",
			]),
		});
		const fs = fakeFs(files);
		const result = recordRequirement(cwd, "T-001", "REQ-UI-001", "The UI MUST render (G1).", fs);
		expect(result.linkAdded).toBe(false);
		const topic = findTopic(readTopics(cwd, fs), "T-001");
		expect(topic?.links.filter((link) => link === "docs/requirements/ui.md")).toHaveLength(1);
	});
});

describe("recordRequirement — validation errors (transactional)", () => {
	it("rejects an invalid requirement id", () => {
		const fs = fakeFs(baseFiles());
		for (const bad of ["UI-001", "REQ-ui-001", "REQ-UI-1", "REQ--001"]) {
			expect(() => recordRequirement(cwd, "T-002", bad, "The UI MUST render (G1).", fs)).toThrow(
				/invalid requirement id/,
			);
		}
	});

	it("rejects an empty statement", () => {
		const fs = fakeFs(baseFiles());
		expect(() => recordRequirement(cwd, "T-002", "REQ-UI-001", "   ", fs)).toThrow(
			/statement is empty/,
		);
	});

	it("rejects a statement without a goal citation without writing", () => {
		const fs = fakeFs(baseFiles());
		expect(() => recordRequirement(cwd, "T-002", "REQ-UI-001", "The UI MUST render.", fs)).toThrow(
			/must cite at least one goal from docs\/vision\.md/,
		);
		expect(fs.exists(join(cwd, "docs/requirements/ui.md"))).toBe(false);
		expect(readFile(fs, "docs/AGENTS.md")).not.toContain("REQ-UI-001");
	});

	it("rejects a statement citing an undefined goal id without writing", () => {
		const files = baseFiles({
			"docs/vision.md": vision(["- G1 — The UI MUST render.", "- G2 — The API MUST answer."]),
		});
		const fs = fakeFs(files);
		expect(() =>
			recordRequirement(cwd, "T-002", "REQ-UI-001", "The UI MUST render (G1, G9).", fs),
		).toThrow(/cites undefined goal id G9/);
		expect(fs.exists(join(cwd, "docs/requirements/ui.md"))).toBe(false);
	});

	it("rejects a missing vision document without writing", () => {
		const fs = fakeFs(baseFiles({ "docs/vision.md": null }));
		expect(() =>
			recordRequirement(cwd, "T-002", "REQ-UI-001", "The UI MUST render (G1).", fs),
		).toThrow(/docs\/vision\.md is missing/);
		expect(fs.exists(join(cwd, "docs/requirements/ui.md"))).toBe(false);
	});

	it("rejects an unknown topic without writing", () => {
		const fs = fakeFs(baseFiles());
		expect(() =>
			recordRequirement(cwd, "T-999", "REQ-UI-001", "The UI MUST render (G1).", fs),
		).toThrow(/unknown topic "T-999"/);
		expect(fs.exists(join(cwd, "docs/requirements/ui.md"))).toBe(false);
	});

	it("rejects a missing ledger without creating it", () => {
		const fs = fakeFs(baseFiles({ "docs/design/topics.md": null }));
		expect(() =>
			recordRequirement(cwd, "T-001", "REQ-UI-001", "The UI MUST render (G1).", fs),
		).toThrow(/unknown topic "T-001"/);
		expect(fs.exists(join(cwd, "docs/design/topics.md"))).toBe(false);
	});

	it("rejects a duplicate REQ id defined in any requirements file", () => {
		const existing = uiFile("draft", ["- `[REQ-UI-001]` The UI MUST render (G1)."]);
		const files = baseFiles({
			"docs/requirements/other.md": "---\nstatus: draft\n---\n# Other\n",
			"docs/requirements/ui.md": existing,
		});
		const fs = fakeFs(files);
		expect(() => recordRequirement(cwd, "T-002", "REQ-UI-001", "New text (G1).", fs)).toThrow(
			/already defined in docs\/requirements\/ui\.md/,
		);
		const agentsBefore = readFile(fs, "docs/AGENTS.md");
		expect(readFile(fs, "docs/AGENTS.md")).toBe(agentsBefore);
		expect(readFile(fs, "docs/requirements/ui.md")).toBe(existing);
	});

	it("rejects a duplicate REQ id defined under another domain file", () => {
		const files = baseFiles({
			"docs/requirements/other.md":
				"---\nstatus: draft\n---\n\n- `[REQ-UI-001]` The UI MUST render.\n",
		});
		const fs = fakeFs(files);
		expect(() => recordRequirement(cwd, "T-002", "REQ-UI-001", "New text (G1).", fs)).toThrow(
			/already defined in docs\/requirements\/other\.md/,
		);
		expect(fs.exists(join(cwd, "docs/requirements/ui.md"))).toBe(false);
	});

	it("rejects missing or invalid target-file frontmatter without writing", () => {
		for (const content of [
			"# UI requirements\n",
			"---\ntitle: x\n---\n# UI\n",
			"---\nstatus: archived\n---\n# UI\n",
		]) {
			const fs = fakeFs(baseFiles({ "docs/requirements/ui.md": content }));
			expect(() =>
				recordRequirement(cwd, "T-002", "REQ-UI-001", "The UI MUST render (G1).", fs),
			).toThrow(/docs\/requirements\/ui\.md/);
			expect(readFile(fs, "docs/requirements/ui.md")).toBe(content);
			expect(readFile(fs, "docs/AGENTS.md")).not.toContain("REQ-UI-001");
			expect(findTopic(readTopics(cwd, fs), "T-002")?.links).toEqual([]);
		}
	});

	it("rejects a missing reverse-index section without writing the requirement file", () => {
		const fs = fakeFs(baseFiles({ "docs/AGENTS.md": "# docs rules\n\nNo index.\n" }));
		expect(() =>
			recordRequirement(cwd, "T-002", "REQ-UI-001", "The UI MUST render (G1).", fs),
		).toThrow(/missing "## Reverse index" section/);
		expect(fs.exists(join(cwd, "docs/requirements/ui.md"))).toBe(false);
		expect(findTopic(readTopics(cwd, fs), "T-002")?.links).toEqual([]);
	});

	it("rejects a missing reverse-index table without writing", () => {
		const noTable = [
			"# docs rules",
			"",
			"## Reverse index",
			"",
			"There is no table here.",
			"",
		].join("\n");
		const fs = fakeFs(baseFiles({ "docs/AGENTS.md": noTable }));
		expect(() =>
			recordRequirement(cwd, "T-002", "REQ-UI-001", "The UI MUST render (G1).", fs),
		).toThrow(/table is missing/);
		expect(fs.exists(join(cwd, "docs/requirements/ui.md"))).toBe(false);
		expect(readFile(fs, "docs/AGENTS.md")).toBe(noTable);
	});

	it("rejects a missing docs/AGENTS.md without writing", () => {
		const fs = fakeFs(baseFiles({ "docs/AGENTS.md": null }));
		expect(() =>
			recordRequirement(cwd, "T-002", "REQ-UI-001", "The UI MUST render (G1).", fs),
		).toThrow(/docs\/AGENTS\.md is missing/);
		expect(fs.exists(join(cwd, "docs/requirements/ui.md"))).toBe(false);
	});
});

describe("nextReqId", () => {
	it("starts at 001 when the domain has no defined ids", () => {
		const fs = fakeFs({});
		expect(nextReqId(cwd, "UI", fs)).toBe("REQ-UI-001");
	});

	it("allocates max suffix + 1 for the domain across requirement files", () => {
		const fs = fakeFs({
			"docs/requirements/ui.md": uiFile("draft", [
				"- `[REQ-UI-001]` The UI MUST render (G1).",
				"- `[REQ-UI-003]` The UI MUST scroll (G1).",
			]),
			"docs/requirements/mm.md": uiFile("draft", [
				"- `[REQ-MM-010]` The model MUST parse (G1).",
			]),
		});
		expect(nextReqId(cwd, "ui", fs)).toBe("REQ-UI-004");
		expect(nextReqId(cwd, "MM", fs)).toBe("REQ-MM-011");
	});

	it("treats a lowercase suffix as its base number", () => {
		const fs = fakeFs({
			"docs/requirements/ui.md": uiFile("accepted", [
				"- `[REQ-UI-001a]` The UI MUST render (G1).",
			]),
		});
		expect(nextReqId(cwd, "UI", fs)).toBe("REQ-UI-002");
	});

	it("scans nested requirement files", () => {
		const fs = fakeFs({
			"docs/requirements/nested/ui.md": uiFile("draft", [
				"- `[REQ-UI-007]` The UI MUST render (G1).",
			]),
		});
		expect(nextReqId(cwd, "UI", fs)).toBe("REQ-UI-008");
	});

	it("rejects invalid domains with a clear error", () => {
		const fs = fakeFs({});
		for (const bad of ["", "UI-1", "U_I", "UI X"]) {
			expect(() => nextReqId(cwd, bad, fs)).toThrow(/invalid requirement domain/);
		}
	});
});
