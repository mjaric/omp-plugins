import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
	changedPaths,
	isAllowedDesignPath,
	outOfScopeDesignChanges,
	outOfScopeSinceBaseline,
	parsePorcelain,
} from "./gate";
import {
	HANDOFF_PATH,
	renderHandoff,
	writeHandoff,
	type HandoffFs,
} from "./handoff";
import type { DesignTopic } from "./ledger";

const cwd = "/project";

function topic(id: string, status: DesignTopic["status"], nextStep = ""): DesignTopic {
	return {
		id,
		title: `Topic ${id}`,
		status,
		nextStep,
		blockedBy: [],
		links: [],
		priority: "",
		owner: "",
		target: "",
	};
}

function fakeFs(): HandoffFs & { files: Record<string, string> } {
	const files: Record<string, string> = {};
	return {
		files,
		write: (path, content) => {
			files[path] = content;
		},
		mkdirp: () => {},
	};
}

describe("design scope gate", () => {
	it("allows paths under docs/ only", () => {
		expect(isAllowedDesignPath("docs/design/topics.md")).toBe(true);
		expect(isAllowedDesignPath("docs/requirements/REQ-UI-001.md")).toBe(true);
		expect(isAllowedDesignPath("docs/adr/0001-x.md")).toBe(true);
		expect(isAllowedDesignPath("./docs/vision.md")).toBe(true);
		expect(isAllowedDesignPath("crates/app/src/main.rs")).toBe(false);
		expect(isAllowedDesignPath("Cargo.toml")).toBe(false);
		expect(isAllowedDesignPath("scripts/dupes.sh")).toBe(false);
	});

	it("lists out-of-scope changes", () => {
		expect(
			outOfScopeDesignChanges([
				"docs/design/topics.md",
				"crates/app/src/main.rs",
				"Cargo.toml",
			]),
		).toEqual(["crates/app/src/main.rs", "Cargo.toml"]);
	});

	it("parses porcelain lines including renames and untracked files", () => {
		const output = [
			" M docs/design/topics.md",
			"?? crates/app/src/new.rs",
			"R  docs/old.md -> docs/new.md",
			"A  docs/adr/0001-x.md",
			"",
		].join("\n");
		expect(parsePorcelain(output)).toEqual([
			"docs/design/topics.md",
			"crates/app/src/new.rs",
			"docs/new.md",
			"docs/adr/0001-x.md",
		]);
	});

	it("returns no changes outside a git repository", async () => {
		expect(await changedPaths(tmpdir())).toEqual([]);
	});
});

describe("session-scoped design scope gate", () => {
	it("ignores code paths already dirty at the session baseline", () => {
		expect(
			outOfScopeSinceBaseline(
				["crates/app/src/main.rs", "Cargo.toml"],
				["crates/app/src/main.rs", "Cargo.toml", "docs/design/topics.md"],
			),
		).toEqual([]);
	});

	it("blocks new out-of-scope paths while allowing docs changes", () => {
		expect(
			outOfScopeSinceBaseline(
				["crates/app/src/main.rs"],
				[
					"crates/app/src/main.rs",
					"crates/app/src/new.rs",
					"Cargo.toml",
					"docs/requirements/ui.md",
				],
			),
		).toEqual(["crates/app/src/new.rs", "Cargo.toml"]);
	});

	it("allows docs changes when the baseline is empty", () => {
		expect(
			outOfScopeSinceBaseline([], ["docs/vision.md", "docs/adr/0001-x.md"]),
		).toEqual([]);
	});

	it("does not flag paths that were cleaned or removed since the baseline", () => {
		expect(
			outOfScopeSinceBaseline(
				["crates/app/src/old.rs", "scripts/tmp.sh"],
				["docs/design/topics.md"],
			),
		).toEqual([]);
		expect(
			outOfScopeSinceBaseline(["crates/app/src/old.rs"], ["crates/app/src/old.rs", "src/new.ts"]),
		).toEqual(["src/new.ts"]);
	});
});

describe("design handoff", () => {
	it("renders next focus and open topics, excluding done and the ended topic", () => {
		const ended = topic("T-003", "parked", "finish the frame");
		const topics = [
			topic("T-001", "done"),
			ended,
			topic("T-002", "captured", "draft REQ"),
		];
		const text = renderHandoff(ended, topics, topic("T-002", "captured", "draft REQ"));
		expect(text).toContain("Last focus: T-003 — Topic T-003 (parked)");
		expect(text).toContain("Next step: finish the frame");
		expect(text).toContain("/forge design start T-002");
		expect(text).toContain("| T-002 |");
		expect(text).not.toContain("| T-001 |");
	});

	it("suggests adding a topic when none is open", () => {
		const ended = topic("T-001", "done");
		const text = renderHandoff(ended, [ended], undefined);
		expect(text).toContain("No open topic");
	});

	it("writes HANDOFF.md and returns the next topic", () => {
		const fs = fakeFs();
		const ended = topic("T-001", "refining");
		const next = topic("T-002", "captured");
		const result = writeHandoff(cwd, ended, [ended, next], fs);
		expect(result.path).toBe(HANDOFF_PATH);
		expect(result.next?.id).toBe("T-002");
		expect(fs.files[join(cwd, HANDOFF_PATH)]).toContain("/forge design start T-002");
	});
});
