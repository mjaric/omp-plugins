import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { readTopics, type DesignTopic } from "./ledger";
import {
	formatNoResumeMessage,
	formatResumeNotice,
	parseHandoffNextTopic,
	resolveResumeTopic,
} from "./resume";
import type { DesignFs } from "./fs";

const cwd = "/project";

function handoff(nextSession: string): string {
	return [
		"# Design handoff",
		"",
		"Last focus: T-001 — Vision (refining)",
		"Next step: —",
		"Links: docs/design/T-001-vision.md",
		"",
		"## Next session",
		"",
		nextSession,
		"",
		"## Open topics",
		"",
		"/forge design start T-001",
		"",
	].join("\n");
}

/** In-memory read-only fs for handoff resolution. */
function fakeFs(files: Record<string, string>): Pick<DesignFs, "exists" | "read"> {
	const store = new Map<string, string>();
	for (const [rel, content] of Object.entries(files)) {
		store.set(join(cwd, rel), content);
	}
	return {
		exists: (path) => store.has(path),
		read: (path) => store.get(path) ?? "",
	};
}

function ledgerMarkdown(rows: readonly string[]): string {
	return [
		"# Design topics",
		"",
		"| ID | Topic | Status | Next step | Blocked by | Links |",
		"| --- | --- | --- | --- | --- | --- |",
		...rows,
		"",
	].join("\n");
}

describe("parseHandoffNextTopic", () => {
	it("parses the start command from the Next session section", () => {
		const markdown = handoff(
			[
				"Open a new session (`/new`), then run:",
				"",
				"    /forge design start T-002",
				"",
				"Topic: T-002 — Requirements (captured)",
			].join("\n"),
		);
		expect(parseHandoffNextTopic(markdown)).toBe("T-002");
	});

	it("parses the Topic line when no start command is present", () => {
		const markdown = handoff("Topic: t-3 — UI (captured)");
		expect(parseHandoffNextTopic(markdown)).toBe("T-003");
	});

	it("is case-insensitive and normalizes ids", () => {
		const markdown = handoff("/FORGE DESIGN START t-4");
		expect(parseHandoffNextTopic(markdown)).toBe("T-004");
	});

	it("returns undefined for a missing section or garbage", () => {
		expect(parseHandoffNextTopic("# Design handoff\n\nNothing here.\n")).toBeUndefined();
		expect(parseHandoffNextTopic(handoff("No next topic yet."))).toBeUndefined();
		expect(parseHandoffNextTopic("")).toBeUndefined();
	});

	it("ignores start lines outside the Next session section", () => {
		const markdown = [
			"# Design handoff",
			"Last focus: /forge design start T-001",
			"",
			"## Next session",
			"",
			"No open topic.",
			"",
			"## Open topics",
			"/forge design start T-002",
		].join("\n");
		expect(parseHandoffNextTopic(markdown)).toBeUndefined();
	});
});

describe("resolveResumeTopic", () => {
	const validRows = [
		"| T-001 | Vision | done | — | — | — |",
		"| T-002 | Requirements | refining | — | — | — |",
		"| T-003 | UI | captured | — | T-002 | — |",
	];

	it("uses the HANDOFF.md topic when it exists and is open", () => {
		const fs = fakeFs({ "docs/design/HANDOFF.md": handoff("/forge design start T-002") });
		const topics = readTopicsFor(validRows);
		const result = resolveResumeTopic(cwd, topics, fs);
		expect(result.source).toBe("handoff");
		expect(result.topic?.id).toBe("T-002");
	});

	it("falls back to nextFocus when HANDOFF.md is missing", () => {
		const fs = fakeFs({});
		const topics = readTopicsFor(validRows);
		const result = resolveResumeTopic(cwd, topics, fs);
		expect(result.source).toBe("next-focus");
		expect(result.topic?.id).toBe("T-002");
	});

	it("skips a done topic named by HANDOFF.md and picks the next unblocked topic", () => {
		const fs = fakeFs({ "docs/design/HANDOFF.md": handoff("/forge design start T-001") });
		const topics = readTopicsFor(validRows);
		const result = resolveResumeTopic(cwd, topics, fs);
		expect(result.source).toBe("next-focus");
		expect(result.topic?.id).toBe("T-002");
	});

	it("falls back when HANDOFF.md names an unknown topic or has garbage", () => {
		const topics = readTopicsFor(validRows);
		const unknown = fakeFs({ "docs/design/HANDOFF.md": handoff("/forge design start T-999") });
		expect(resolveResumeTopic(cwd, topics, unknown).topic?.id).toBe("T-002");
		const garbage = fakeFs({ "docs/design/HANDOFF.md": handoff("???") });
		expect(resolveResumeTopic(cwd, topics, garbage).source).toBe("next-focus");
	});

	it("returns the HANDOFF topic even when blocked so start can refuse it", () => {
		const fs = fakeFs({ "docs/design/HANDOFF.md": handoff("/forge design start T-003") });
		const topics = readTopicsFor(validRows);
		const result = resolveResumeTopic(cwd, topics, fs);
		expect(result.source).toBe("handoff");
		expect(result.topic?.id).toBe("T-003");
	});

	it("returns no candidate when every topic is done or blocked", () => {
		const fs = fakeFs({});
		const topics = readTopicsFor([
			"| T-001 | Vision | done | — | — | — |",
			"| T-002 | UI | captured | — | T-999 | — |",
		]);
		expect(topics.map((item) => `${item.id}:${item.status}`)).toEqual([
			"T-001:done",
			"T-002:captured",
		]);
		const result = resolveResumeTopic(cwd, topics, fs);
		expect(result).toEqual({ topic: undefined, source: "none" });
	});
});

describe("formatResumeNotice", () => {
	it("names the source of the resumed topic", () => {
		expect(formatResumeNotice("T-002", "handoff")).toBe(
			"forge design: resuming T-002 from HANDOFF.md",
		);
		expect(formatResumeNotice("T-002", "next-focus")).toBe(
			"forge design: resuming T-002 (next unblocked topic)",
		);
	});

	it("tells how to list or add a topic when nothing can be resumed", () => {
		const message = formatNoResumeMessage();
		expect(message).toContain("nothing to resume");
		expect(message).toContain("/forge design list");
		expect(message).toContain("/forge design new <title>");
	});
});

/** Parse rows without touching a real filesystem. */
function readTopicsFor(rows: readonly string[]): DesignTopic[] {
	const store: Record<string, string> = {
		[join(cwd, "docs/design/topics.md")]: ledgerMarkdown(rows),
	};
	const fs = {
		exists: (path: string) => Object.hasOwn(store, path),
		read: (path: string) => store[path] ?? "",
		write: (path: string, content: string) => {
			store[path] = content;
		},
		mkdirp: () => {},
	};
	return readTopics(cwd, fs);
}
