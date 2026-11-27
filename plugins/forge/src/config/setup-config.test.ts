import { describe, expect, it } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseForgeToml } from "./forge-toml";
import type { SingleProjectConfig } from "./forge-toml";
import { buildSetupConfig, describeSetup, detectGate, mapColumns } from "./setup-config";

const fiveColumns = [
	{ id: "opt_backlog", name: "Backlog" },
	{ id: "opt_ready", name: "Ready" },
	{ id: "opt_progress", name: "In progress" },
	{ id: "opt_review", name: "In review" },
	{ id: "opt_done", name: "Done" },
];

const fourColumns = [
	{ id: "opt_todo", name: "Todo" },
	{ id: "opt_blocked", name: "Blocked" },
	{ id: "opt_progress", name: "In progress" },
	{ id: "opt_done", name: "Done" },
];

function scratch(files: Record<string, string>): string {
	const dir = mkdtempSync(join(tmpdir(), "forge-setup-"));
	for (const [name, content] of Object.entries(files)) {
		writeFileSync(join(dir, name), content);
	}
	return dir;
}


/** Setup always writes a single-project config. */
function parseSingle(toml: string): SingleProjectConfig {
	return parseForgeToml(toml) as SingleProjectConfig;
}

describe("mapColumns", () => {
	it("maps a five-column board one role per column", () => {
		const m = mapColumns(fiveColumns);
		expect(m.options).toEqual({
			backlog: "opt_backlog",
			ready: "opt_ready",
			inProgress: "opt_progress",
			inReview: "opt_review",
			done: "opt_done",
		});
		expect(m.fallbackRoles).toEqual([]);
		expect(m.unusedColumns).toEqual([]);
	});

	it("maps a four-column board without guessing, and reports the unused column", () => {
		const m = mapColumns(fourColumns);
		expect(m.options.backlog).toBe("opt_todo");
		expect(m.options.ready).toBe("opt_todo");
		expect(m.options.inReview).toBe("opt_todo");
		expect(m.options.inProgress).toBe("opt_progress");
		expect(m.options.done).toBe("opt_done");
		expect(m.fallbackRoles).toEqual([]);
		expect(m.unusedColumns).toEqual(["Blocked"]);
	});

	it("reports a role it could not match instead of silently guessing", () => {
		const m = mapColumns([{ id: "a", name: "Icebox" }, { id: "b", name: "Done" }]);
		expect(m.fallbackRoles).toContain("backlog");
		expect(m.fallbackRoles).toContain("inProgress");
		expect(m.options.done).toBe("b");
	});
});

describe("detectGate", () => {
	it("gives a Rust repo cargo commands", () => {
		const dir = scratch({ "Cargo.toml": "[package]" });
		expect(detectGate(dir).stack).toBe("rust");
		expect(detectGate(dir).gate[0]).toBe("cargo test");
	});

	it("gives a Bun repo bun test, not cargo", () => {
		const dir = scratch({ "bun.lock": "{}", "package.json": "{}" });
		const g = detectGate(dir);
		expect(g.stack).toBe("bun");
		expect(g.gate).toEqual(["bun test"]);
	});

	it("gives a plain node repo npm test", () => {
		expect(detectGate(scratch({ "package.json": "{}" })).gate).toEqual(["npm test"]);
	});

	it("leaves the gate empty for an unknown stack rather than guessing", () => {
		const g = detectGate(scratch({ "README.md": "hi" }));
		expect(g.stack).toBe("unknown");
		expect(g.gate).toEqual([]);
	});
});

describe("buildSetupConfig", () => {
	const base = {
		repo: "owner/name",
		projectId: "PVT_x",
		statusFieldId: "PVTSSF_x",
		columns: fourColumns,
		gate: ["bun test"],
	};

	it("writes a config the parser accepts", () => {
		const cfg = buildSetupConfig({ ...base, repoLabels: [] });
		const parsed = parseSingle(cfg.toml);
		expect(parsed.repo).toBe("owner/name");
		expect(parsed.gate).toEqual(["bun test"]);
		expect(parsed.statusOptions.ready).toBe("opt_todo");
	});

	it("selects spec-upfront readiness when the repo has no triage labels", () => {
		const cfg = buildSetupConfig({ ...base, repoLabels: ["bug"] });
		expect(cfg.justInTime).toBe(false);
		expect(cfg.toml).not.toContain("ready_label");
		expect(parseSingle(cfg.toml).readyLabel).toBeUndefined();
	});

	it("selects just-in-time readiness when the ready label exists", () => {
		const cfg = buildSetupConfig({ ...base, repoLabels: ["ready-for-agent", "ready-for-human"] });
		expect(cfg.justInTime).toBe(true);
		const parsed = parseSingle(cfg.toml);
		expect(parsed.readyLabel).toBe("ready-for-agent");
		expect(parsed.humanLabel).toBe("ready-for-human");
	});

	it("omits human_label when only the ready label exists", () => {
		const cfg = buildSetupConfig({ ...base, repoLabels: ["ready-for-agent"] });
		expect(parseSingle(cfg.toml).humanLabel).toBeUndefined();
	});

	it("does not invent a spec id prefix", () => {
		expect(buildSetupConfig({ ...base, repoLabels: [] }).toml).not.toContain("spec_id_prefix");
	});
});

describe("describeSetup", () => {
	it("names the unused column and the readiness mode", () => {
		const cfg = buildSetupConfig({
			repo: "o/n",
			projectId: "P",
			statusFieldId: "F",
			columns: fourColumns,
			gate: ["bun test"],
			repoLabels: ["ready-for-agent"],
		});
		const notes = describeSetup(cfg, "bun").join("\n");
		expect(notes).toContain("Blocked");
		expect(notes).toContain("just-in-time");
	});

	it("warns when the gate could not be detected", () => {
		const cfg = buildSetupConfig({
			repo: "o/n",
			projectId: "P",
			statusFieldId: "F",
			columns: fiveColumns,
			gate: [],
			repoLabels: [],
		});
		expect(describeSetup(cfg, "unknown").join("\n")).toContain("gate is empty");
	});
});
