import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import {
	formatDocsScaffoldReport,
	installDocsScaffold,
	type DocsScaffoldFs,
} from "./install-docs-scaffold";

const templates = "/templates";
const cwd = "/project";
const sourceDir = join(templates, "docs-scaffold");

function fakeFs(files: Record<string, string>): DocsScaffoldFs & { files: Record<string, string> } {
	const store = { ...files };
	return {
		files: store,
		exists: (path) => Object.hasOwn(store, path),
		listFiles: (dir) =>
			Object.keys(store)
				.filter((path) => path.startsWith(`${dir}/`))
				.map((path) => path.slice(dir.length + 1))
				.sort(),
		mkdirp: () => {},
		copy: (from, to) => {
			const content = store[from];
			if (content !== undefined) store[to] = content;
		},
	};
}

function scaffoldFiles(): Record<string, string> {
	return {
		[sourceDir]: "",
		[join(sourceDir, "docs", "AGENTS.md")]: "# rules",
		[join(sourceDir, "docs", "vision.md")]: "# vision",
		[join(sourceDir, "docs", "risks.md")]: "# risks",
		[join(sourceDir, "docs", "feedback.md")]: "# feedback",
		[join(sourceDir, "docs", "planning.md")]: "# planning",
		[join(sourceDir, "docs", "CHANGELOG.md")]: "# changelog",
		[join(sourceDir, "docs", "99-implementation-guide.md")]: "# guide",
		[join(sourceDir, "docs", "adr", "README.md")]: "# adr",
		[join(sourceDir, "docs", "requirements", "README.md")]: "# requirements",
		[join(sourceDir, ".github", "ISSUE_TEMPLATE", "implementation-task.md")]: "# issue",
	};
}

describe("installDocsScaffold", () => {
	it("copies scaffold files preserving repo-relative paths", () => {
		const fs = fakeFs(scaffoldFiles());
		const report = installDocsScaffold(templates, cwd, fs);
		expect(report.installed.sort()).toEqual([
			".github/ISSUE_TEMPLATE/implementation-task.md",
			"docs/99-implementation-guide.md",
			"docs/AGENTS.md",
			"docs/CHANGELOG.md",
			"docs/adr/README.md",
			"docs/feedback.md",
			"docs/planning.md",
			"docs/requirements/README.md",
			"docs/risks.md",
			"docs/vision.md",
		]);
		expect(fs.files[join(cwd, "docs", "risks.md")]).toBe("# risks");
		expect(fs.files[join(cwd, "docs", "CHANGELOG.md")]).toBe("# changelog");
		expect(fs.files[join(cwd, "docs", "vision.md")]).toBe("# vision");
		expect(fs.files[join(cwd, "docs", "99-implementation-guide.md")]).toBe("# guide");
		expect(fs.files[join(cwd, "docs", "adr", "README.md")]).toBe("# adr");
		expect(fs.files[join(cwd, "docs", "requirements", "README.md")]).toBe("# requirements");
		expect(fs.files[join(cwd, ".github", "ISSUE_TEMPLATE", "implementation-task.md")]).toBe(
			"# issue",
		);
	});

	it("maps nested .github template to the repo root, not under docs/", () => {
		const fs = fakeFs(scaffoldFiles());
		const report = installDocsScaffold(templates, cwd, fs);
		const target = join(cwd, ".github", "ISSUE_TEMPLATE", "implementation-task.md");
		expect(report.installed).toContain(".github/ISSUE_TEMPLATE/implementation-task.md");
		expect(fs.files[target]).toBe("# issue");
		expect(fs.files[join(cwd, "docs", ".github", "ISSUE_TEMPLATE", "implementation-task.md")]).toBeUndefined();
	});

	it("never overwrites an existing docs file or issue template", () => {
		const fs = fakeFs({
			...scaffoldFiles(),
			[join(cwd, "docs", "vision.md")]: "# project vision",
			[join(cwd, ".github", "ISSUE_TEMPLATE", "implementation-task.md")]: "# project issue",
		});
		const report = installDocsScaffold(templates, cwd, fs);
		expect(report.installed.sort()).toEqual([
			"docs/99-implementation-guide.md",
			"docs/AGENTS.md",
			"docs/CHANGELOG.md",
			"docs/adr/README.md",
			"docs/feedback.md",
			"docs/planning.md",
			"docs/requirements/README.md",
			"docs/risks.md",
		]);
		expect(report.skipped.sort()).toEqual([
			".github/ISSUE_TEMPLATE/implementation-task.md",
			"docs/vision.md",
		]);
		expect(fs.files[join(cwd, "docs", "vision.md")]).toBe("# project vision");
		expect(fs.files[join(cwd, ".github", "ISSUE_TEMPLATE", "implementation-task.md")]).toBe(
			"# project issue",
		);
	});

	it("does nothing when the scaffold template is missing", () => {
		const fs = fakeFs({});
		const report = installDocsScaffold(templates, cwd, fs);
		expect(report).toEqual({ installed: [], skipped: [] });
		expect(Object.keys(fs.files)).toEqual([]);
	});
});

describe("formatDocsScaffoldReport", () => {
	it("reports created and kept files", () => {
		const text = formatDocsScaffoldReport({
			installed: ["docs/vision.md"],
			skipped: ["docs/glossary.md"],
		});
		expect(text).toContain("created: docs/vision.md");
		expect(text).toContain("kept existing: docs/glossary.md");
	});

	it("reports missing templates", () => {
		expect(formatDocsScaffoldReport({ installed: [], skipped: [] })).toContain(
			"no docs templates found",
		);
	});
});
