import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { applyDrift, findDrift, formatDriftList, type RefreshFs } from "./template-refresh";

/** In-memory filesystem keyed by absolute path. */
function fakeFs(files: Record<string, string>): RefreshFs & { files: Record<string, string> } {
  const store = { ...files };
  return {
    files: store,
    exists: (path) => Object.hasOwn(store, path),
    listMd: (dir) =>
      Object.keys(store)
        .filter((path) => path.startsWith(`${dir}/`) && path.endsWith(".md"))
        .map((path) => path.slice(dir.length + 1))
        .sort(),
    read: (path) => store[path] ?? "",
    write: (path, content) => {
      store[path] = content;
    },
  };
}

const templates = "/tpl";
const project = "/proj";
const agentTarget = join(project, ".omp", "agents", "dev-rs.md");
const skillTarget = join(project, ".omp", "skills", "sdlc", "SKILL.md");
const agentTemplate = join(templates, "agents", "dev-rs.md");
const skillTemplate = join(templates, "sdlc-skill", "SKILL.md");

describe("findDrift", () => {
  it("flags installed files that differ from their template", () => {
    const fs = fakeFs({
      [join(templates, "agents")]: "",
      [agentTemplate]: "new template",
      [agentTarget]: "project edit",
      [skillTemplate]: "new skill",
      [skillTarget]: "old skill",
    });
    const drift = findDrift(templates, project, fs);
    expect(drift.map((file) => file.asset).sort()).toEqual(["agents/dev-rs.md", "skills/sdlc/SKILL.md"]);
  });

  it("ignores identical files and missing targets", () => {
    const fs = fakeFs({
      [join(templates, "agents")]: "",
      [agentTemplate]: "same",
      [agentTarget]: "same",
      [skillTemplate]: "new skill",
    });
    const drift = findDrift(templates, project, fs);
    expect(drift).toEqual([]);
  });

  it("survives a missing agents template directory", () => {
    const fs = fakeFs({ [skillTemplate]: "new", [skillTarget]: "old" });
    expect(findDrift(templates, project, fs).map((file) => file.asset)).toEqual([
      "skills/sdlc/SKILL.md",
    ]);
  });
});

describe("applyDrift", () => {
  it("copies the template content over the installed file", () => {
    const fs = fakeFs({
      [join(templates, "agents")]: "",
      [agentTemplate]: "new template",
      [agentTarget]: "project edit",
    });
    const drift = findDrift(templates, project, fs);
    expect(drift).toHaveLength(1);
    applyDrift(drift[0] as (typeof drift)[number], fs);
    expect(fs.files[agentTarget]).toBe("new template");
  });
});

describe("formatDriftList", () => {
  it("names the drifted assets", () => {
    const text = formatDriftList([
      { asset: "skills/sdlc/SKILL.md", templatePath: "/a", targetPath: "/b" },
    ]);
    expect(text).toContain("1 installed file(s) differ");
    expect(text).toContain("skills/sdlc/SKILL.md");
  });

  it("reports match when nothing drifted", () => {
    expect(formatDriftList([])).toContain("match the templates");
  });
});
