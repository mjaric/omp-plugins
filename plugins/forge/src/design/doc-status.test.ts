import { describe, expect, it } from "bun:test";
import { dirname, join } from "node:path";
import type { DesignFs } from "./fs";
import {
	acceptDocument,
	formatDocStatusSummary,
	isContentDocPath,
	reviewDocument,
} from "./doc-status";

const cwd = "/project";

/** In-memory filesystem with a write log; keys are repo-relative. */
function fakeFs(files: Record<string, string>): DesignFs & {
	files: Record<string, string>;
	writes: string[];
} {
	const store: Record<string, string> = {};
	const dirs = new Set<string>([cwd]);
	const writes: string[] = [];
	for (const [rel, content] of Object.entries(files)) {
		const absolute = join(cwd, rel);
		store[absolute] = content;
		let dir = dirname(absolute);
		while (dir.length >= cwd.length) {
			dirs.add(dir);
			if (dir === cwd) break;
			dir = dirname(dir);
		}
	}
	return {
		files: store,
		writes,
		exists: (path) => Object.hasOwn(store, path) || dirs.has(path.replace(/\/+$/, "")),
		read: (path) => store[path] ?? "",
		write: (path, content) => {
			store[path] = content;
			writes.push(path);
		},
		mkdirp: () => {},
		list: (dir) => Object.keys(store).filter((path) => path.startsWith(`${dir}/`)).sort(),
	};
}

function contentDoc(status: string, body = "# Doc\n\nBody text.\n"): string {
	return `---\nstatus: ${status}\nowner: docs\n---\n${body}`;
}

function baseFiles(overrides: Record<string, string | null> = {}): Record<string, string> {
	const files: Record<string, string> = {
		"docs/vision.md": contentDoc("draft", "# Vision\n\nGoals here.\n"),
		"docs/glossary.md": contentDoc("review", "# Glossary\n"),
		"docs/requirements/ui.md": contentDoc("draft", "# UI requirements\n\n- req\n"),
		"docs/requirements/nested/api.md": contentDoc("review"),
		"docs/requirements/accepted.md": contentDoc("accepted"),
		"docs/requirements/invalid.md": contentDoc("bogus"),
		"docs/requirements/no-status.md": "---\nowner: docs\n---\n# Body\n",
		"docs/requirements/no-frontmatter.md": "# Body\n",
		"docs/adr/0001-scope.md": "---\nstatus: accepted\n---\n# 0001 — Scope\n",
		"docs/adr/README.md": "# ADRs\n",
		"docs/AGENTS.md": "# docs/\n",
		"docs/architecture.md": "# Architecture\n",
		"docs/design/topics.md": "# Design topics\n",
		"docs/design/T-001-vision.md": "# T-001 — Vision\n",
	};
	for (const [path, value] of Object.entries(overrides)) {
		if (value === null) delete files[path];
		else files[path] = value;
	}
	return files;
}

describe("isContentDocPath", () => {
	it("accepts vision, glossary, and requirements files only", () => {
		expect(isContentDocPath("docs/vision.md")).toBe(true);
		expect(isContentDocPath("docs/glossary.md")).toBe(true);
		expect(isContentDocPath("docs/requirements/ui.md")).toBe(true);
		expect(isContentDocPath("docs/requirements/nested/api.md")).toBe(true);
		expect(isContentDocPath("docs/adr/0001-scope.md")).toBe(false);
		expect(isContentDocPath("docs/AGENTS.md")).toBe(false);
		expect(isContentDocPath("docs/design/T-001-vision.md")).toBe(false);
	});
});

describe("reviewDocument", () => {
	it("moves a draft content doc to review and preserves its content", () => {
		const fs = fakeFs(baseFiles());
		const result = reviewDocument(cwd, "./docs/requirements/ui.md", fs);
		expect(result).toEqual({
			path: "docs/requirements/ui.md",
			previous: "draft",
			status: "review",
			changed: true,
		});
		expect(fs.files[join(cwd, "docs/requirements/ui.md")]).toBe(
			contentDoc("review", "# UI requirements\n\n- req\n"),
		);
		expect(formatDocStatusSummary(result)).toBe(
			"forge design: docs/requirements/ui.md: draft → review",
		);
	});

	it("accepts a vision draft with ./ prefix", () => {
		const fs = fakeFs(baseFiles());
		const result = reviewDocument(cwd, "./docs/vision.md", fs);
		expect(result.path).toBe("docs/vision.md");
		expect(fs.files[join(cwd, "docs/vision.md")]).toContain("status: review");
	});

	it("is idempotent when already review and does not rewrite", () => {
		const fs = fakeFs(baseFiles());
		const result = reviewDocument(cwd, "docs/glossary.md", fs);
		expect(result).toEqual({
			path: "docs/glossary.md",
			previous: "review",
			status: "review",
			changed: false,
		});
		expect(fs.writes).toEqual([]);
		expect(formatDocStatusSummary(result)).toBe(
			"forge design: docs/glossary.md is already review.",
		);
	});

	it("refuses to demote an accepted doc without writing", () => {
		const fs = fakeFs(baseFiles());
		expect(() => reviewDocument(cwd, "docs/requirements/accepted.md", fs)).toThrow(
			/already accepted/,
		);
		expect(fs.writes).toEqual([]);
		expect(fs.files[join(cwd, "docs/requirements/accepted.md")]).toContain("status: accepted");
	});

	it("rejects ADRs, role files, topic notes, and non-docs paths without writing", () => {
		const fs = fakeFs(baseFiles());
		expect(() => reviewDocument(cwd, "docs/adr/0001-scope.md", fs)).toThrow(
			/\/forge design decide/,
		);
		expect(() => reviewDocument(cwd, "docs/adr/README.md", fs)).toThrow(/role files/);
		expect(() => reviewDocument(cwd, "docs/AGENTS.md", fs)).toThrow(/not a content doc/);
		expect(() => reviewDocument(cwd, "docs/design/T-001-vision.md", fs)).toThrow(
			/\/forge design state/,
		);
		expect(() => reviewDocument(cwd, "docs/architecture.md", fs)).toThrow(
			/not a content doc/,
		);
		expect(() => reviewDocument(cwd, "src/main.ts", fs)).toThrow(/under docs\//);
		expect(() => reviewDocument(cwd, "../docs/vision.md", fs)).toThrow(/inside the repo/);
		expect(fs.writes).toEqual([]);
	});

	it("rejects a missing content doc", () => {
		const fs = fakeFs(baseFiles());
		expect(() => reviewDocument(cwd, "docs/requirements/missing.md", fs)).toThrow(/missing/);
		expect(fs.writes).toEqual([]);
	});

	it("rejects invalid or missing frontmatter without writing", () => {
		const fs = fakeFs(baseFiles());
		expect(() => reviewDocument(cwd, "docs/requirements/invalid.md", fs)).toThrow(
			/invalid status "bogus"/,
		);
		expect(() => reviewDocument(cwd, "docs/requirements/no-status.md", fs)).toThrow(
			/frontmatter missing status/,
		);
		expect(() => reviewDocument(cwd, "docs/requirements/no-frontmatter.md", fs)).toThrow(
			/missing YAML frontmatter/,
		);
		expect(fs.writes).toEqual([]);
	});
});

describe("acceptDocument", () => {
	it("completes draft -> review -> accepted preserving the body", () => {
		const fs = fakeFs(baseFiles());
		reviewDocument(cwd, "docs/requirements/ui.md", fs);
		const result = acceptDocument(cwd, "docs/requirements/ui.md", fs);
		expect(result).toEqual({
			path: "docs/requirements/ui.md",
			previous: "review",
			status: "accepted",
			changed: true,
		});
		expect(fs.files[join(cwd, "docs/requirements/ui.md")]).toBe(
			contentDoc("accepted", "# UI requirements\n\n- req\n"),
		);
		expect(formatDocStatusSummary(result)).toBe(
			"forge design: docs/requirements/ui.md: review → accepted",
		);
	});

	it("accepts a nested review doc", () => {
		const fs = fakeFs(baseFiles());
		const result = acceptDocument(cwd, "docs/requirements/nested/api.md", fs);
		expect(result.status).toBe("accepted");
		expect(result.changed).toBe(true);
	});

	it("refuses a draft doc and points to review, without writing", () => {
		const fs = fakeFs(baseFiles());
		expect(() => acceptDocument(cwd, "docs/vision.md", fs)).toThrow(
			/run \/forge design review docs\/vision\.md first/,
		);
		expect(fs.writes).toEqual([]);
		expect(fs.files[join(cwd, "docs/vision.md")]).toContain("status: draft");
	});

	it("is idempotent when already accepted and does not rewrite", () => {
		const fs = fakeFs(baseFiles());
		const result = acceptDocument(cwd, "docs/requirements/accepted.md", fs);
		expect(result).toEqual({
			path: "docs/requirements/accepted.md",
			previous: "accepted",
			status: "accepted",
			changed: false,
		});
		expect(fs.writes).toEqual([]);
		expect(formatDocStatusSummary(result)).toBe(
			"forge design: docs/requirements/accepted.md is already accepted.",
		);
	});

	it("rejects invalid status paths without writing", () => {
		const fs = fakeFs(baseFiles());
		expect(() => acceptDocument(cwd, "docs/requirements/invalid.md", fs)).toThrow(
			/invalid status/,
		);
		expect(() => acceptDocument(cwd, "docs/adr/0001-scope.md", fs)).toThrow(
			/\/forge design decide/,
		);
		expect(fs.writes).toEqual([]);
	});
});
