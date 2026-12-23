import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	analyzeTelemetry,
	buildEntry,
	collectProjectTelemetry,
	createTelemetryHandlers,
	extractTelemetryEntries,
	extractTelemetryFromJsonl,
	formatTelemetryReport,
} from "./telemetry";
import { TELEMETRY_CUSTOM_TYPE } from "./types";
import type { ThinkingTelemetryEntry, TelemetryReport } from "./types";

/** Helper: build a minimal TurnEndEvent-like object. */
function makeTurnEnd(
	turnIndex: number,
	toolResultCount: number,
	errorCount = 0,
	messageExtra: Record<string, unknown> = {},
): {
	turnIndex: number;
	message: Record<string, unknown>;
	toolResults: Array<{ content: Record<string, unknown> }>;
} {
	const results: Array<{ content: Record<string, unknown> }> = [];
	for (let i = 0; i < toolResultCount; i++) {
		results.push({
			content: i < errorCount ? { is_error: true } : { text: "ok" },
		});
	}
	return {
		turnIndex,
		message: { role: "assistant", ...messageExtra },
		toolResults: results,
	};
}

describe("telemetry buildEntry", () => {
	it("records turn index and thinking level", () => {
		const event = makeTurnEnd(5, 3);
		const entry = buildEntry(event as never, "high");
		expect(entry.turnIndex).toBe(5);
		expect(entry.thinkingLevel).toBe("high");
		expect(entry.toolCalls).toBe(3);
		expect(entry.toolErrors).toBe(0);
	});

	it("captures model and provider from assistant messages", () => {
		const event = makeTurnEnd(0, 1, 0, { model: "anthropic/claude-sonnet-4-5", provider: "anthropic" });
		const entry = buildEntry(event as never, "medium");
		expect(entry.model).toBe("anthropic/claude-sonnet-4-5");
		expect(entry.provider).toBe("anthropic");
	});

	it("leaves model and provider undefined for non-assistant messages", () => {
		const event = makeTurnEnd(0, 1, 0, {});
		event.message["role"] = "user";
		const entry = buildEntry(event as never, "medium");
		expect(entry.model).toBeUndefined();
		expect(entry.provider).toBeUndefined();
	});

	it("counts tool errors correctly", () => {
		const event = makeTurnEnd(1, 4, 2);
		const entry = buildEntry(event as never, "medium");
		expect(entry.toolCalls).toBe(4);
		expect(entry.toolErrors).toBe(2);
	});

	it("handles undefined thinking level", () => {
		const event = makeTurnEnd(0, 1);
		const entry = buildEntry(event as never, undefined);
		expect(entry.thinkingLevel).toBeUndefined();
	});

	it("records whether a retry occurred during the turn", () => {
		const event = makeTurnEnd(0, 1);
		expect(buildEntry(event as never, "medium").hadRetry).toBe(false);
		expect(buildEntry(event as never, "medium", true).hadRetry).toBe(true);
	});
});

describe("telemetry createTelemetryHandlers", () => {
	it("marks only turns that followed an auto_retry_start", () => {
		const appended: Array<{ type: string; data: unknown }> = [];
		const pi = {
			getThinkingLevel: () => "medium",
			appendEntry: (type: string, data: unknown) => {
				appended.push({ type, data });
			},
		};
		const handlers = createTelemetryHandlers(pi as never);

		handlers.onTurnStart();
		handlers.onTurnEnd(makeTurnEnd(0, 1) as never);

		handlers.onTurnStart();
		handlers.onAutoRetryStart();
		handlers.onTurnEnd(makeTurnEnd(1, 2) as never);

		handlers.onTurnStart();
		handlers.onTurnEnd(makeTurnEnd(2, 1) as never);

		const entries = appended.map((entry) => entry.data as ThinkingTelemetryEntry);
		expect(appended.every((entry) => entry.type === TELEMETRY_CUSTOM_TYPE)).toBe(true);
		expect(entries.map((entry) => entry.hadRetry)).toEqual([false, true, false]);
	});
});

describe("telemetry extractTelemetryEntries", () => {
	it("extracts only forge telemetry custom entries", () => {
		const branch: Array<{ type: string; customType?: string; data?: unknown }> = [
			{ type: "custom", customType: TELEMETRY_CUSTOM_TYPE, data: { turnIndex: 0 } },
			{ type: "custom", customType: "other.extension", data: { foo: 1 } },
			{ type: "custom", customType: TELEMETRY_CUSTOM_TYPE, data: { turnIndex: 1 } },
			{ type: "message" },
		];
		const entries = extractTelemetryEntries(branch);
		expect(entries).toHaveLength(2);
		expect(entries[0]?.turnIndex).toBe(0);
		expect(entries[1]?.turnIndex).toBe(1);
	});

	it("returns empty for no telemetry entries", () => {
		const branch: Array<{ type: string; customType?: string; data?: unknown }> = [
			{ type: "custom", customType: "other", data: {} },
			{ type: "message" },
		];
		expect(extractTelemetryEntries(branch)).toHaveLength(0);
	});
});

describe("telemetry extractTelemetryFromJsonl", () => {
	it("extracts custom telemetry entries and ignores other lines", () => {
		const lines = [
			JSON.stringify({ type: "session", id: "s1", cwd: "/tmp" }),
			JSON.stringify({ type: "custom", customType: TELEMETRY_CUSTOM_TYPE, data: { turnIndex: 7, ts: 7 } }),
			JSON.stringify({ type: "custom", customType: "other.extension", data: { turnIndex: 8 } }),
			"not json at all",
			JSON.stringify({ type: "message", message: { role: "user" } }),
		];
		const entries = extractTelemetryFromJsonl(lines.join("\n"));
		expect(entries).toHaveLength(1);
		expect(entries[0]?.turnIndex).toBe(7);
	});
});

describe("telemetry collectProjectTelemetry", () => {
	function writeSession(dir: string, name: string, turnIndexes: number[]): string {
		const path = join(dir, name);
		const lines = [
			JSON.stringify({ type: "session", id: name, cwd: "/tmp/project" }),
			...turnIndexes.map((turnIndex) => JSON.stringify({
				type: "custom",
				customType: TELEMETRY_CUSTOM_TYPE,
				data: { ts: turnIndex + 1, turnIndex, thinkingLevel: "medium", toolCalls: 1, toolErrors: 0, hadRetry: false },
			})),
		];
		writeFileSync(path, lines.join("\n"));
		return path;
	}

	it("aggregates stored sessions, subagent journals, and the live branch without double-counting", async () => {
		const root = mkdtempSync(join(tmpdir(), "forge-telemetry-"));
		try {
			const sessionDir = join(root, "sessions");
			mkdirSync(sessionDir);
			writeSession(sessionDir, "session-a.jsonl", [0, 1]);
			writeSession(sessionDir, "session-b.jsonl", [10]);
			const nested = join(sessionDir, "session-a");
			mkdirSync(nested);
			writeSession(nested, "Worker.jsonl", [20]);
			writeFileSync(join(nested, "changes.jsonl"), JSON.stringify({ type: "change" }));
			const currentFile = writeSession(sessionDir, "current.jsonl", [99]);

			const currentBranch = [{
				type: "custom",
				customType: TELEMETRY_CUSTOM_TYPE,
				data: { ts: 100, turnIndex: 30, thinkingLevel: "medium", toolCalls: 1, toolErrors: 0, hadRetry: false },
			}];

			const result = await collectProjectTelemetry({
				sessionDir,
				currentSessionFile: currentFile,
				currentBranch,
			});

			expect(result.source).toBe("project-sessions");
			expect(result.entries).toHaveLength(5);
			expect(result.entries.map((entry) => entry.turnIndex)).toEqual([0, 1, 10, 20, 30]);
			expect(result.entries.some((entry) => entry.turnIndex === 99)).toBe(false);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it("falls back to the current branch when the session directory is unavailable", async () => {
		const currentBranch = [{
			type: "custom",
			customType: TELEMETRY_CUSTOM_TYPE,
			data: { ts: 1, turnIndex: 0, thinkingLevel: "medium", toolCalls: 1, toolErrors: 0, hadRetry: false },
		}];

		const missing = await collectProjectTelemetry({
			sessionDir: join(tmpdir(), "forge-telemetry-does-not-exist-xyz"),
			currentBranch,
		});
		expect(missing.source).toBe("current-session");
		expect(missing.entries).toHaveLength(1);

		const unresolved = await collectProjectTelemetry({
			sessionDir: undefined,
			currentBranch,
		});
		expect(unresolved.source).toBe("current-session");
		expect(unresolved.entries).toHaveLength(1);
	});
});

describe("telemetry analyzeTelemetry", () => {
	it("reports healthy when no patterns detected", () => {
		const entries: ThinkingTelemetryEntry[] = [
			{ ts: 1, turnIndex: 0, thinkingLevel: "medium", model: undefined, provider: undefined, toolCalls: 5, toolErrors: 0, hadRetry: false },
			{ ts: 2, turnIndex: 1, thinkingLevel: "medium", model: undefined, provider: undefined, toolCalls: 3, toolErrors: 0, hadRetry: false },
		];
		const report = analyzeTelemetry(entries);
		expect(report.totalTurns).toBe(2);
		expect(report.patterns).toHaveLength(1);
		expect(report.patterns[0]?.id).toBe("healthy");
	});

	it("detects overthinking pattern", () => {
		const entries: ThinkingTelemetryEntry[] = [
			{ ts: 1, turnIndex: 0, thinkingLevel: "max", model: undefined, provider: undefined, toolCalls: 1, toolErrors: 0, hadRetry: false },
			{ ts: 2, turnIndex: 1, thinkingLevel: "xhigh", model: undefined, provider: undefined, toolCalls: 0, toolErrors: 0, hadRetry: false },
		];
		const report = analyzeTelemetry(entries);
		const overthinking = report.patterns.find((p) => p.id === "overthinking");
		expect(overthinking).toBeDefined();
		expect(overthinking?.turns).toEqual([0, 1]);
		expect(overthinking?.severity).toBe("warning");
	});

	it("detects underthinking pattern with retries", () => {
		const entries: ThinkingTelemetryEntry[] = [
			{ ts: 1, turnIndex: 0, thinkingLevel: "off", model: undefined, provider: undefined, toolCalls: 5, toolErrors: 2, hadRetry: true },
			{ ts: 2, turnIndex: 1, thinkingLevel: "low", model: undefined, provider: undefined, toolCalls: 3, toolErrors: 1, hadRetry: true },
		];
		const report = analyzeTelemetry(entries);
		const underthinking = report.patterns.find((p) => p.id === "underthinking");
		expect(underthinking).toBeDefined();
	});

	it("detects high retry rate pattern", () => {
		const entries: ThinkingTelemetryEntry[] = [
			{ ts: 1, turnIndex: 0, thinkingLevel: "medium", model: undefined, provider: undefined, toolCalls: 2, toolErrors: 0, hadRetry: true },
			{ ts: 2, turnIndex: 1, thinkingLevel: "medium", model: undefined, provider: undefined, toolCalls: 3, toolErrors: 0, hadRetry: false },
			{ ts: 3, turnIndex: 2, thinkingLevel: "medium", model: undefined, provider: undefined, toolCalls: 1, toolErrors: 0, hadRetry: true },
		];
		const report = analyzeTelemetry(entries);
		const highRetry = report.patterns.find((p) => p.id === "high_retry_rate");
		expect(highRetry).toBeDefined();
		expect(highRetry?.severity).toBe("critical");
	});

	it("computes thinking distribution correctly", () => {
		const entries: ThinkingTelemetryEntry[] = [
			{ ts: 1, turnIndex: 0, thinkingLevel: "high", model: "m1", provider: "p1", toolCalls: 2, toolErrors: 0, hadRetry: false },
			{ ts: 2, turnIndex: 1, thinkingLevel: "high", model: "m1", provider: "p1", toolCalls: 1, toolErrors: 0, hadRetry: false },
			{ ts: 3, turnIndex: 2, thinkingLevel: "low", model: "m2", provider: "p1", toolCalls: 3, toolErrors: 0, hadRetry: false },
		];
		const report = analyzeTelemetry(entries);
		expect(report.thinkingDistribution["high"]).toBe(2);
		expect(report.thinkingDistribution["low"]).toBe(1);
		expect(report.modelDistribution["m1"]).toBe(2);
		expect(report.modelDistribution["m2"]).toBe(1);
	});

	it("handles empty entries", () => {
		const report = analyzeTelemetry([]);
		expect(report.totalTurns).toBe(0);
		expect(report.patterns).toHaveLength(0);
	});
});

describe("telemetry formatTelemetryReport", () => {
	it("shows no-data message for empty report", () => {
		const report: TelemetryReport = {
			totalTurns: 0,
			thinkingDistribution: {},
			modelDistribution: {},
			totalToolCalls: 0,
			totalToolErrors: 0,
			retryTurns: 0,
			patterns: [],
		};
		const text = formatTelemetryReport(report);
		expect(text).toContain("No telemetry data yet");
	});

	it("includes distribution and patterns for non-empty report", () => {
		const report: TelemetryReport = {
			totalTurns: 3,
			thinkingDistribution: { medium: 2, high: 1 },
			modelDistribution: { "anthropic/claude-sonnet-4-5": 3 },
			totalToolCalls: 10,
			totalToolErrors: 1,
			retryTurns: 0,
			patterns: [{
				id: "healthy",
				description: "All good.",
				turns: [],
				severity: "info",
			}],
		};
		const text = formatTelemetryReport(report);
		expect(text).toContain("Turns analyzed: 3");
		expect(text).toContain("medium: 2 turns");
		expect(text).toContain("high: 1 turns");
		expect(text).toContain("claude-sonnet-4-5: 3 turns");
		expect(text).toContain("All good.");
	});
});
