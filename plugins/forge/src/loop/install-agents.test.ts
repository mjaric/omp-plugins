import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { formatAgentInstallReport, implementerAgent, installAgentTemplates, type AgentFs } from "./install-agents";

/** In-memory filesystem: no real files, no dependence on node:fs mocks elsewhere. */
function fakeFs(files: Record<string, string>): AgentFs & { files: Record<string, string>; dirs: string[] } {
	const store = { ...files };
	const dirs: string[] = [];
	return {
		files: store,
		dirs,
		exists: (path) => Object.hasOwn(store, path) || dirs.includes(path),
		listMd: (dir) =>
			Object.keys(store)
				.filter((path) => path.startsWith(`${dir}/`) && path.endsWith(".md"))
				.map((path) => path.slice(dir.length + 1)),
		mkdirp: (dir) => {
			dirs.push(dir);
		},
		copy: (from, to) => {
			const content = store[from];
			if (content !== undefined) store[to] = content;
		},
	};
}

const templates = "/templates";
const cwd = "/project";
const sourceDir = join(templates, "agents");
const targetDir = join(cwd, ".omp", "agents");

describe("installAgentTemplates", () => {
	it("copies templates into .omp/agents", () => {
		const fs = fakeFs({
			[sourceDir]: "",
			[join(sourceDir, "backend.md")]: "base",
			[join(sourceDir, "backend-s.md")]: "senior",
		});
		const report = installAgentTemplates(templates, cwd, fs);

		expect(report.installed.sort()).toEqual(["backend", "backend-s"]);
		expect(fs.files[join(targetDir, "backend.md")]).toBe("base");
	});

	it("never overwrites a project's own agent", () => {
		const fs = fakeFs({
			[sourceDir]: "",
			[join(sourceDir, "backend.md")]: "base",
			[join(sourceDir, "backend-s.md")]: "senior",
			[join(targetDir, "backend.md")]: "project-specific",
		});
		const report = installAgentTemplates(templates, cwd, fs);

		expect(report.installed).toEqual(["backend-s"]);
		expect(report.skipped).toEqual(["backend"]);
		expect(fs.files[join(targetDir, "backend.md")]).toBe("project-specific");
	});

	it("does nothing when the template directory is missing", () => {
		const report = installAgentTemplates(templates, cwd, fakeFs({}));
		expect(report).toEqual({ installed: [], skipped: [] });
	});

	it("reports nothing found when there are no templates", () => {
		expect(formatAgentInstallReport({ installed: [], skipped: [] })).toContain("no agent templates");
	});
});

describe("implementerAgent", () => {
	it("falls back to task without installed agents", () => {
		expect(implementerAgent(cwd, [], fakeFs({}))).toBe("task");
	});

	it("picks backend, and backend-s for senior-level labels", () => {
		const fs = fakeFs({
			[join(targetDir, "backend.md")]: "base",
			[join(targetDir, "backend-s.md")]: "senior",
		});
		expect(implementerAgent(cwd, [], fs)).toBe("backend");
		expect(implementerAgent(cwd, ["Migration"], fs)).toBe("backend-s");
		expect(implementerAgent(cwd, ["security"], fs)).toBe("backend-s");
	});

	it("uses backend when the senior agent is absent", () => {
		const fs = fakeFs({ [join(targetDir, "backend.md")]: "base" });
		expect(implementerAgent(cwd, ["migration"], fs)).toBe("backend");
	});
});
