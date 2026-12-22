import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import {
	blockTopic,
	formatBlockSummary,
	formatUnblockSummary,
	unblockTopic,
} from "./blockers";
import { findTopic, readTopics, type LedgerFs } from "./ledger";

const cwd = "/project";

function fakeLedger(rows: readonly string[]): LedgerFs & {
	files: Record<string, string>;
	writes: number;
} {
	const markdown = [
		"# Design topics",
		"",
		"| ID | Topic | Status | Next step | Blocked by | Links |",
		"| --- | --- | --- | --- | --- | --- |",
		...rows,
		"",
	].join("\n");
	const files: Record<string, string> = { [join(cwd, "docs/design/topics.md")]: markdown };
	const state = {
		files,
		writes: 0,
		exists: (path: string) => Object.hasOwn(files, path),
		read: (path: string) => files[path] ?? "",
		write: (path: string, content: string) => {
			files[path] = content;
			state.writes++;
		},
		mkdirp: () => {},
	};
	return state;
}

function baseRows(): string[] {
	return [
		"| T-001 | Vision | done | — | — | docs/design/T-001-vision.md |",
		"| T-002 | Requirements | refining | draft reqs | — | docs/design/T-002-req.md |",
		"| T-003 | UI | captured | — | — | — |",
		"| T-004 | Persistence | captured | pick store | T-001 | docs/design/T-004-p.md |",
	];
}

function ledgerText(fs: { files: Record<string, string> }): string {
	return fs.files[join(cwd, "docs/design/topics.md")] ?? "";
}

describe("blockTopic", () => {
	it("adds a normalized blocker, preserves fields, and reports the summary", () => {
		const fs = fakeLedger(baseRows());
		const result = blockTopic(cwd, "t-3", "t-2", fs);
		expect(result.blocker).toBe("T-002");
		expect(result.topic.blockedBy).toEqual(["T-002"]);
		expect(result.topic.nextStep).toBe("");
		expect(formatBlockSummary(result)).toBe("forge design: T-003 blocked by T-002");
		const stored = findTopic(readTopics(cwd, fs), "T-003");
		expect(stored?.blockedBy).toEqual(["T-002"]);
		expect(fs.writes).toBe(1);
	});

	it("preserves existing blockers and links", () => {
		const fs = fakeLedger(baseRows());
		const result = blockTopic(cwd, "T-004", "T-002", fs);
		expect(result.topic.blockedBy).toEqual(["T-001", "T-002"]);
		expect(result.topic.links).toEqual(["docs/design/T-004-p.md"]);
		expect(result.topic.nextStep).toBe("pick store");
	});

	it("rejects an unknown topic or blocker without writing", () => {
		const fs = fakeLedger(baseRows());
		const before = ledgerText(fs);
		expect(() => blockTopic(cwd, "T-999", "T-002", fs)).toThrow(/unknown topic "T-999"/);
		expect(() => blockTopic(cwd, "T-003", "T-999", fs)).toThrow(/unknown blocker topic/);
		expect(fs.writes).toBe(0);
		expect(ledgerText(fs)).toBe(before);
	});

	it("rejects self-blocks, duplicates, and done blockers without writing", () => {
		const fs = fakeLedger(baseRows());
		const before = ledgerText(fs);
		expect(() => blockTopic(cwd, "T-003", "T-003", fs)).toThrow(/by itself/);
		expect(() => blockTopic(cwd, "T-004", "T-001", fs)).toThrow(/already blocked by T-001/);
		expect(() => blockTopic(cwd, "T-003", "t-1", fs)).toThrow(/T-001 is done/);
		expect(fs.writes).toBe(0);
		expect(ledgerText(fs)).toBe(before);
	});

	it("rejects direct and indirect cycles before writing", () => {
		const fs = fakeLedger(baseRows());
		blockTopic(cwd, "T-003", "T-002", fs);
		const writesAfterFirst = fs.writes;
		const before = ledgerText(fs);
		expect(() => blockTopic(cwd, "T-002", "T-003", fs)).toThrow(/cycle/);
		blockTopic(cwd, "T-002", "T-004", fs);
		const writesAfterChain = fs.writes;
		const chainText = ledgerText(fs);
		expect(() => blockTopic(cwd, "T-004", "T-003", fs)).toThrow(/cycle/);
		expect(fs.writes).toBe(writesAfterChain);
		expect(ledgerText(fs)).toBe(chainText);
		expect(chainText).not.toBe(before);
		expect(writesAfterChain).toBe(writesAfterFirst + 1);
	});
});

describe("unblockTopic", () => {
	it("removes one blocker by normalized id and keeps the rest", () => {
		const fs = fakeLedger([
			...baseRows().slice(0, 3),
			"| T-004 | Persistence | captured | pick store | T-001, T-002 | docs/design/T-004-p.md |",
		]);
		const result = unblockTopic(cwd, "T-004", "t-2", fs);
		expect(result.changed).toBe(true);
		expect(result.removed).toEqual(["T-002"]);
		expect(result.topic.blockedBy).toEqual(["T-001"]);
		expect(formatUnblockSummary(result)).toBe(
			"forge design: T-004 unblocked T-002 (remaining: T-001)",
		);
		expect(findTopic(readTopics(cwd, fs), "T-004")?.blockedBy).toEqual(["T-001"]);
	});

	it("errors when the blocker is not present and does not write", () => {
		const fs = fakeLedger(baseRows());
		const before = ledgerText(fs);
		expect(() => unblockTopic(cwd, "T-003", "T-002", fs)).toThrow(
			/is not blocked by "T-002" \(current blockers: none\)/,
		);
		expect(() => unblockTopic(cwd, "T-004", "T-002", fs)).toThrow(/current blockers: T-001/);
		expect(fs.writes).toBe(0);
		expect(ledgerText(fs)).toBe(before);
	});

	it("rejects an unknown topic without writing", () => {
		const fs = fakeLedger(baseRows());
		expect(() => unblockTopic(cwd, "T-999", undefined, fs)).toThrow(/unknown topic/);
		expect(fs.writes).toBe(0);
	});

	it("clears all blockers when no blocker id is given", () => {
		const fs = fakeLedger([
			...baseRows().slice(0, 2),
			"| T-003 | UI | captured | — | T-002, T-001 | — |",
			baseRows()[3] ?? "",
		]);
		const result = unblockTopic(cwd, "T-003", undefined, fs);
		expect(result.changed).toBe(true);
		expect(result.topic.blockedBy).toEqual([]);
		expect(result.removed).toEqual(["T-002", "T-001"]);
		expect(formatUnblockSummary(result)).toBe(
			"forge design: T-003 blockers cleared (T-002, T-001)",
		);
		const stored = findTopic(readTopics(cwd, fs), "T-003");
		expect(stored?.blockedBy).toEqual([]);
	});

	it("reports no change when there are no blockers", () => {
		const fs = fakeLedger(baseRows());
		const result = unblockTopic(cwd, "T-003", undefined, fs);
		expect(result.changed).toBe(false);
		expect(result.topic.blockedBy).toEqual([]);
		expect(formatUnblockSummary(result)).toBe("forge design: T-003 has no blockers.");
		expect(fs.writes).toBe(0);
	});

	it("removes a stale blocker reference that is not a ledger topic", () => {
		const fs = fakeLedger([
			...baseRows().slice(0, 2),
			"| T-003 | UI | captured | — | T-999 | — |",
			baseRows()[3] ?? "",
		]);
		const result = unblockTopic(cwd, "T-003", "T-999", fs);
		expect(result.changed).toBe(true);
		expect(result.topic.blockedBy).toEqual([]);
		expect(formatUnblockSummary(result)).toBe("forge design: T-003 unblocked T-999");
	});
});
