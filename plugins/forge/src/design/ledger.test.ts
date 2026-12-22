import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import {
	addTopic,
	ensureLedger,
	findTopic,
	formatOpenBlockers,
	formatTopicList,
	isTopicBlocked,
	LEDGER_PATH,
	LEDGER_TEMPLATE,
	nextFocus,
	nextTopicId,
	normalizeTopicId,
	openBlockers,
	parseLedger,
	readTopics,
	renderLedger,
	updateTopic,
	updateTopicMeta,
	validateLedger,
	type DesignTopic,
	type LedgerFs,
} from "./ledger";
import {
	ensureTopicNote,
	parseOpenQuestions,
	slugify,
	topicNotePath,
	type NoteFs,
} from "./notes";

const cwd = "/project";

/** In-memory filesystem shared by the ledger and note modules. */
function fakeFs(
	files: Record<string, string> = {},
): LedgerFs & NoteFs & { files: Record<string, string> } {
	const store = { ...files };
	return {
		files: store,
		exists: (path) => Object.hasOwn(store, path),
		read: (path) => store[path] ?? "",
		write: (path, content) => {
			store[path] = content;
		},
		mkdirp: () => {},
	};
}

describe("parseLedger / renderLedger", () => {
	it("parses the empty template into no topics", () => {
		expect(parseLedger(LEDGER_TEMPLATE)).toEqual([]);
	});

	it("parses a row with lists and empty cells", () => {
		const linked = "| T-002 | Requirements capture | parked | decide ADR-0003 | T-001 | "
			+ "docs/design/T-002-x.md, docs/adr/README.md |";
		const markdown = [
			"| ID | Topic | Status | Next step | Blocked by | Links |",
			"| --- | --- | --- | --- | --- | --- |",
			linked,
			"| T-001 | Vision | done | — | — | — |",
		].join("\n");
		const topics = parseLedger(markdown);
		expect(topics).toEqual([
			{
				id: "T-002",
				title: "Requirements capture",
				status: "parked",
				nextStep: "decide ADR-0003",
				blockedBy: ["T-001"],
				links: ["docs/design/T-002-x.md", "docs/adr/README.md"],
				priority: "",
				owner: "",
				target: "",
			},
			{
				id: "T-001",
				title: "Vision",
				status: "done",
				nextStep: "",
				blockedBy: [],
				links: [],
				priority: "",
				owner: "",
				target: "",
			},
		]);
	});

	it("parses nine-column rows with priority, owner, and target", () => {
		const markdown = [
			"| ID | Topic | Status | Next step | Blocked by | Links | Priority | Owner | Target |",
			"| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
			"| T-003 | Product framing | ready-for-spec | decompose | — | — | P1 | maja | 2026-01-31 |",
		].join("\n");
		expect(parseLedger(markdown)).toEqual([
			{
				id: "T-003",
				title: "Product framing",
				status: "ready-for-spec",
				nextStep: "decompose",
				blockedBy: [],
				links: [],
				priority: "P1",
				owner: "maja",
				target: "2026-01-31",
			},
		]);
	});

	it("round-trips topics with product fields through render and parse", () => {
		const topics: DesignTopic[] = [
			{
				id: "T-007",
				title: "Scope frame",
				status: "needs-decision",
				nextStep: "pick option B",
				blockedBy: ["T-003"],
				links: ["docs/design/T-007-scope-frame.md"],
				priority: "P1",
				owner: "maja",
				target: "2026-01-31",
			},
		];
		expect(parseLedger(renderLedger(topics))).toEqual(topics);
	});

	it("renders empty product fields as an em dash", () => {
		const topic: DesignTopic = {
			id: "T-001",
			title: "Vision",
			status: "captured",
			nextStep: "",
			blockedBy: [],
			links: [],
			priority: "",
			owner: "",
			target: "",
		};
		expect(renderLedger([topic])).toContain(
			"| T-001 | Vision | captured | — | — | — | — | — | — |",
		);
	});

	it("escapes pipes in titles instead of splitting the row", () => {
		const topics: DesignTopic[] = [
			{
				id: "T-001",
				title: "A | B",
				status: "captured",
				nextStep: "",
				blockedBy: [],
				links: [],
				priority: "",
				owner: "",
				target: "",
			},
		];
		expect(parseLedger(renderLedger(topics))[0]?.title).toBe("A / B");
	});

	it("fails fast on an unknown status", () => {
		const markdown = "| T-001 | X | doing | — | — | — |";
		expect(() => parseLedger(markdown)).toThrow(/unknown topic status "doing"/);
	});
});

describe("updateTopicMeta", () => {
	it("sets, normalizes, and clears product fields", () => {
		const fs = fakeFs();
		addTopic(cwd, "Product framing", fs);
		const set = updateTopicMeta(cwd, "t-1", "priority", "  P1   urgent ", fs);
		expect(set.key).toBe("priority");
		expect(set.value).toBe("P1 urgent");
		expect(set.topic.priority).toBe("P1 urgent");
		expect(updateTopicMeta(cwd, "T-001", "owner", "maja", fs).topic.owner).toBe("maja");
		expect(updateTopicMeta(cwd, "T-001", "target", "2026-01-31", fs).topic.target).toBe(
			"2026-01-31",
		);
		expect(readTopics(cwd, fs)[0]).toMatchObject({
			priority: "P1 urgent",
			owner: "maja",
			target: "2026-01-31",
		});
		expect(updateTopicMeta(cwd, "T-001", "priority", "-", fs).topic.priority).toBe("");
		expect(updateTopicMeta(cwd, "T-001", "owner", "none", fs).topic.owner).toBe("");
		expect(updateTopicMeta(cwd, "T-001", "target", "", fs).topic.target).toBe("");
	});

	it("errors on an unknown key or topic", () => {
		const fs = fakeFs();
		addTopic(cwd, "Product framing", fs);
		expect(() => updateTopicMeta(cwd, "T-001", "due", "x", fs)).toThrow(
			/unknown meta field "due"/,
		);
		expect(() => updateTopicMeta(cwd, "T-999", "owner", "maja", fs)).toThrow(
			/unknown topic "T-999"/,
		);
	});
});

describe("ids", () => {
	it("normalizes t-3, 3 and T-003 to T-003", () => {
		expect(normalizeTopicId("t-3")).toBe("T-003");
		expect(normalizeTopicId("3")).toBe("T-003");
		expect(normalizeTopicId("T-3")).toBe("T-003");
		expect(normalizeTopicId(" T-003 ")).toBe("T-003");
	});

	it("allocates max + 1", () => {
		expect(nextTopicId([])).toBe("T-001");
		const topics = [{ id: "T-002" }, { id: "T-010" }, { id: "T-007" }] as DesignTopic[];
		expect(nextTopicId(topics)).toBe("T-011");
	});
});

describe("ledger files", () => {
	it("creates the ledger when missing and never overwrites it", () => {
		const fs = fakeFs();
		const first = ensureLedger(cwd, fs);
		expect(first.created).toBe(true);
		expect(fs.files[join(cwd, LEDGER_PATH)]).toBe(LEDGER_TEMPLATE);
		const second = ensureLedger(cwd, fs);
		expect(second.created).toBe(false);
	});

	it("adds captured topics and reads them back", () => {
		const fs = fakeFs();
		const a = addTopic(cwd, "Requirements capture", fs);
		const b = addTopic(cwd, "Persistence", fs);
		expect(a.id).toBe("T-001");
		expect(b.id).toBe("T-002");
		expect(readTopics(cwd, fs).map((topic) => topic.status)).toEqual(["captured", "captured"]);
	});

	it("updates a topic and returns null for an unknown id", () => {
		const fs = fakeFs();
		addTopic(cwd, "Requirements capture", fs);
		const updated = updateTopic(
			cwd,
			"t-1",
			{
				status: "refining",
				nextStep: "draft REQ",
				links: ["docs/design/T-001-requirements-capture.md"],
			},
			fs,
		);
		expect(updated?.status).toBe("refining");
		expect(findTopic(readTopics(cwd, fs), "T-001")?.nextStep).toBe("draft REQ");
		expect(updateTopic(cwd, "T-999", { status: "done" }, fs)).toBeNull();
	});

	it("rejects an empty title", () => {
		expect(() => addTopic(cwd, "   ", fakeFs())).toThrow(/title is empty/);
	});
});

describe("nextFocus / formatTopicList", () => {
	const topic = (id: string, status: DesignTopic["status"]): DesignTopic => ({
		id,
		title: `Topic ${id}`,
		status,
		nextStep: "",
		blockedBy: [],
		links: [],
		priority: "",
		owner: "",
		target: "",
	});

	it("shows product fields compactly on list lines", () => {
		const withMeta: DesignTopic = {
			...topic("T-002", "captured"),
			priority: "P1",
			owner: "maja",
			target: "2026-01-31",
		};
		const text = formatTopicList([withMeta]);
		expect(text).toContain(
			"T-002  Topic T-002 [P1 · owner: maja · target: 2026-01-31]",
		);
		const priorityOnly: DesignTopic = { ...topic("T-003", "captured"), priority: "P2" };
		expect(formatTopicList([priorityOnly])).toContain("T-003  Topic T-003 [P2]");
	});

	it("prefers refining, then needs-decision, captured, ready-for-spec, parked", () => {
		const topics = [
			topic("T-001", "done"),
			topic("T-002", "parked"),
			topic("T-003", "captured"),
			topic("T-004", "refining"),
		];
		expect(nextFocus(topics)?.id).toBe("T-004");
		expect(nextFocus(topics, "T-004")?.id).toBe("T-003");
	});

	it("lists topics grouped by status with a suggested next", () => {
		const text = formatTopicList([topic("T-001", "captured")]);
		expect(text).toContain("captured (1)");
		expect(text).toContain("T-001  Topic T-001");
		expect(text).toContain("Suggested next: /forge design start T-001");
	});

	it("explains an empty ledger", () => {
		expect(formatTopicList([])).toContain("No topics yet");
	});
});

describe("blockers", () => {
	const topic = (
		id: string,
		status: DesignTopic["status"],
		blockedBy: string[] = [],
	): DesignTopic => ({
		id,
		title: `Topic ${id}`,
		status,
		nextStep: "",
		blockedBy,
		links: [],
		priority: "",
		owner: "",
		target: "",
	});

	it("returns open blockers and treats unknown references as missing", () => {
		const topics = [
			topic("T-001", "done"),
			topic("T-002", "refining"),
			topic("T-003", "captured", ["T-001", "T-002", "T-999"]),
		];
		const blocker = topics[2];
		expect(blocker).toBeDefined();
		expect(openBlockers(blocker!, topics)).toEqual([
			{ id: "T-002", status: "refining" },
			{ id: "T-999", status: "missing" },
		]);
		expect(formatOpenBlockers(openBlockers(blocker!, topics))).toBe(
			"T-002 (refining), T-999 (missing)",
		);
		expect(isTopicBlocked(blocker!, topics)).toBe(true);
		expect(isTopicBlocked(topic("T-001", "done"), topics)).toBe(false);
	});

	it("normalizes blocker ids when matching topics", () => {
		const topics = [topic("T-001", "refining"), topic("T-002", "captured", ["t-1"])];
		expect(openBlockers(topics[1]!, topics)).toEqual([{ id: "T-001", status: "refining" }]);
	});

	it("skips blocked topics in nextFocus", () => {
		const topics = [
			topic("T-001", "refining", ["T-002"]),
			topic("T-002", "needs-decision"),
			topic("T-003", "captured"),
		];
		expect(nextFocus(topics)?.id).toBe("T-002");
		expect(nextFocus(topics, "T-002")?.id).toBe("T-003");
		expect(nextFocus([topic("T-001", "refining", ["T-999"])])).toBeUndefined();
	});

	it("marks blocked rows and does not suggest them", () => {
		const topics = [
			topic("T-001", "refining", ["T-002"]),
			topic("T-002", "captured"),
		];
		const text = formatTopicList(topics);
		expect(text).toContain("T-001  Topic T-001 — blocked by T-002 (captured)");
		expect(text).toContain("Suggested next: /forge design start T-002");
	});

	it("lists missing blockers and reports when none are unblocked", () => {
		const topics = [topic("T-001", "refining", ["T-002", "T-999"])];
		const text = formatTopicList(topics);
		expect(text).toContain("— blocked by T-002 (missing), T-999 (missing)");
		expect(text).toContain("No unblocked open topic — resolve the blockers first.");
		expect(text).not.toContain("Suggested next");
	});
});

describe("validateLedger", () => {
	const topic = (
		id: string,
		status: DesignTopic["status"],
		blockedBy: string[] = [],
	): DesignTopic => ({
		id,
		title: `Topic ${id}`,
		status,
		nextStep: "",
		blockedBy,
		links: [],
		priority: "",
		owner: "",
		target: "",
	});

	it("accepts a valid blocker graph", () => {
		const topics = [
			topic("T-001", "done"),
			topic("T-002", "refining", ["T-001"]),
			topic("T-003", "captured", ["T-002", "T-001"]),
		];
		expect(validateLedger(topics)).toEqual([]);
	});

	it("reports unknown blocker references and self-blocks", () => {
		const errors = validateLedger([
			topic("T-001", "refining", ["T-999"]),
			topic("T-002", "captured", ["T-002"]),
		]);
		expect(errors).toContain("T-001: blocked by unknown topic T-999");
		expect(errors).toContain("T-002: blocked by itself");
	});

	it("reports dependency cycles once", () => {
		const errors = validateLedger([
			topic("T-001", "refining", ["T-002"]),
			topic("T-002", "captured", ["T-003"]),
			topic("T-003", "captured", ["T-001"]),
		]);
		expect(errors).toHaveLength(1);
		expect(errors[0]).toContain("dependency cycle");
		expect(errors[0]).toContain("T-001 -> T-002 -> T-003 -> T-001");
	});

	it("reports duplicate topic ids", () => {
		const errors = validateLedger([
			topic("T-001", "refining"),
			topic("T-001", "captured"),
		]);
		expect(errors).toContain("duplicate topic id T-001");
	});
});

describe("topic notes", () => {
	it("slugifies titles and folds diacritics", () => {
		expect(slugify("Requirements capture")).toBe("requirements-capture");
		expect(slugify("Ćirilica / ASCII")).toBe("cirilica-ascii");
		expect(slugify("??")).toBe("topic");
	});

	it("creates the note once and never overwrites edits", () => {
		const fs = fakeFs();
		const topic: DesignTopic = {
			id: "T-001",
			title: "Requirements capture",
			status: "refining",
			nextStep: "",
			blockedBy: [],
			links: [],
			priority: "",
			owner: "",
			target: "",
		};
		const path = topicNotePath(topic);
		const first = ensureTopicNote(cwd, topic, fs);
		expect(first.created).toBe(true);
		expect(first.path).toBe(path);
		const absolute = join(cwd, path);
		fs.files[absolute] = "# edited\n## Open questions\n- Q1\n";
		const second = ensureTopicNote(cwd, topic, fs);
		expect(second.created).toBe(false);
		expect(second.content).toContain("- Q1");
	});

	it("parses open-question bullets only from their section", () => {
		const markdown = [
			"# T-001",
			"## Context",
			"- not a question",
			"## Open questions",
			"- Which store?",
			"* What is the key?",
			"- Which store?",
			"## Decisions",
			"- Not this one",
		].join("\n");
		expect(parseOpenQuestions(markdown)).toEqual(["Which store?", "What is the key?"]);
	});
});
