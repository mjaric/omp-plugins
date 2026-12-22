import { describe, expect, it } from "bun:test";
import { getForgeArgumentCompletions } from "./forge-completions";

/** Labels of the returned items, or null. */
function labels(prefix: string): string[] | null {
	const items = getForgeArgumentCompletions(prefix);
	return items === null ? null : items.map((item) => item.label);
}

describe("getForgeArgumentCompletions — subcommands", () => {
	it("lists every subcommand for an empty argument", () => {
		const items = getForgeArgumentCompletions("");
		expect(items).not.toBeNull();
		const names = items!.map((item) => item.value);
		for (const expected of ["setup", "board", "plan", "trace", "dispatch", "review", "decide", "sync", "overview", "changelog", "decompose", "guide", "design", "thinking-report", "retrospect", "doctor"]) {
			expect(names).toContain(expected);
		}
	});

	it("filters by prefix", () => {
		expect(labels("di")).toEqual(["dispatch"]);
		expect(labels("de")).toEqual(["decompose", "decide", "design"]);
		expect(labels("doc")).toEqual(["doctor"]);
		expect(labels("tr")).toEqual(["trace"]);
	});

	it("returns null when no subcommand matches", () => {
		expect(labels("zzz")).toBeNull();
	});

	it("carries a usage hint for subcommands with args", () => {
		const items = getForgeArgumentCompletions("dis")!;
		const dispatch = items.find((item) => item.label === "dispatch");
		expect(dispatch?.hint).toBe("<issue>");
	});
});

describe("getForgeArgumentCompletions — per-subcommand extras", () => {
	it("suggests board status filters after a space", () => {
		expect(labels("board ")).toEqual(["backlog", "ready", "in_progress", "in_review", "done"]);
	});

	it("filters board filters by typed prefix", () => {
		expect(labels("board r")).toEqual(["ready"]);
	});

	it("returns null for dispatch (no flags — project resolved from git remote)", () => {
		expect(labels("dispatch ")).toBeNull();
	});

	it("returns null for sync (no flags — project resolved from git remote)", () => {
		expect(labels("sync ")).toBeNull();
	});

	it("re-embeds the subcommand for board filter values", () => {
		const items = getForgeArgumentCompletions("board r")!;
		expect(items[0]?.value).toBe("board ready");
	});

	it("suggests design subcommands after a space", () => {
		const items = getForgeArgumentCompletions("design ")!;
		expect(items.map((item) => item.label)).toEqual([
			"list",
			"new",
			"req",
			"adr",
			"review",
			"accept",
			"start",
			"resume",
			"state",
			"meta",
			"decide",
			"block",
			"unblock",
			"park",
			"check",
			"done",
			"handoff",
		]);
		expect(items.find((item) => item.label === "start")?.value).toBe("design start ");
		expect(items.find((item) => item.label === "req")?.value).toBe("design req ");
		expect(items.find((item) => item.label === "adr")?.value).toBe("design adr ");
		expect(items.find((item) => item.label === "review")?.value).toBe("design review ");
		expect(items.find((item) => item.label === "accept")?.value).toBe("design accept ");
		expect(items.find((item) => item.label === "block")?.value).toBe("design block ");
		expect(items.find((item) => item.label === "unblock")?.value).toBe("design unblock ");
		expect(items.find((item) => item.label === "resume")?.value).toBe("design resume");
		expect(items.find((item) => item.label === "meta")?.value).toBe("design meta ");
	});

	it("suggests --milestone for changelog", () => {
		const items = getForgeArgumentCompletions("changelog --m")!;
		expect(items.map((item) => item.label)).toEqual(["--milestone"]);
		expect(items[0]?.value).toBe("changelog --milestone ");
	});
});
