import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import {
  formatAgentInstallReport,
  implementerAgent,
  installAgentTemplates,
  needsArchConsult,
  type AgentFs,
} from "./install-agents";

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
      [join(sourceDir, "dev-rs.md")]: "rust",
      [join(sourceDir, "arch.md")]: "architect",
    });
    const report = installAgentTemplates(templates, cwd, fs);

    expect(report.installed.sort()).toEqual(["arch", "dev-rs"]);
    expect(fs.files[join(targetDir, "dev-rs.md")]).toBe("rust");
  });

  it("never overwrites a project's own agent", () => {
    const fs = fakeFs({
      [sourceDir]: "",
      [join(sourceDir, "dev-rs.md")]: "rust",
      [join(sourceDir, "dev-ts.md")]: "ts",
      [join(targetDir, "dev-rs.md")]: "project-specific",
    });
    const report = installAgentTemplates(templates, cwd, fs);

    expect(report.installed).toEqual(["dev-ts"]);
    expect(report.skipped).toEqual(["dev-rs"]);
    expect(fs.files[join(targetDir, "dev-rs.md")]).toBe("project-specific");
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
    expect(implementerAgent(cwd, [], fakeFs({ [join(cwd, "Cargo.toml")]: "" }))).toBe("task");
  });

  it("picks dev-rs for a Rust repo", () => {
    const fs = fakeFs({
      [join(cwd, "Cargo.toml")]: "",
      [join(targetDir, "dev-rs.md")]: "rust",
      [join(targetDir, "dev-ts.md")]: "ts",
    });
    expect(implementerAgent(cwd, [], fs)).toBe("dev-rs");
  });

  it("picks dev-ts for a Bun or Node repo", () => {
    for (const manifest of ["bun.lock", "package.json"]) {
      const fs = fakeFs({
        [join(cwd, manifest)]: "",
        [join(targetDir, "dev-rs.md")]: "rust",
        [join(targetDir, "dev-ts.md")]: "ts",
      });
      expect(implementerAgent(cwd, [], fs)).toBe("dev-ts");
    }
  });

  it("routes frontend-labelled tickets to dev-react even in a Rust repo", () => {
    const fs = fakeFs({
      [join(cwd, "Cargo.toml")]: "",
      [join(targetDir, "dev-rs.md")]: "rust",
      [join(targetDir, "dev-react.md")]: "react",
    });
    expect(implementerAgent(cwd, ["Frontend"], fs)).toBe("dev-react");
  });

  it("keeps the stack agent when dev-react is not installed", () => {
    const fs = fakeFs({
      [join(cwd, "Cargo.toml")]: "",
      [join(targetDir, "dev-rs.md")]: "rust",
    });
    expect(implementerAgent(cwd, ["frontend"], fs)).toBe("dev-rs");
  });

  it("falls back to task when the stack agent is absent", () => {
    const fs = fakeFs({
      [join(cwd, "Cargo.toml")]: "",
      [join(targetDir, "dev-ts.md")]: "ts",
    });
    expect(implementerAgent(cwd, [], fs)).toBe("task");
  });
});

describe("needsArchConsult", () => {
  it("flags complex, migration and security labels case-insensitively", () => {
    expect(needsArchConsult(["Migration"])).toBe(true);
    expect(needsArchConsult(["security"])).toBe(true);
    expect(needsArchConsult(["complex"])).toBe(true);
  });

  it("stays quiet for ordinary labels", () => {
    expect(needsArchConsult(["impl", "slice-1"])).toBe(false);
  });
});
