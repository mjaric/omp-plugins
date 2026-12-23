/**
 * Thinking-level telemetry: turn_end handler, analysis, and report formatting.
 *
 * The handler is created by {@link createTurnEndHandler} and registered via
 * `pi.on("turn_end", handler)`. It records a {@link ThinkingTelemetryEntry}
 * per turn. Analysis and formatting are pure functions, separately testable.
 */

import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { TurnEndEvent } from "@oh-my-pi/pi-coding-agent";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
	TelemetrySource,
	ThinkingTelemetryEntry,
	TelemetryPattern,
	TelemetryReport,
} from "./types";
import { TELEMETRY_CUSTOM_TYPE } from "./types";
/** Thresholds for pattern detection. */
const OVERTHINKING_MAX_TOOLS = 2;
const OVERTHINKING_MIN_LEVELS = new Set(["high", "xhigh", "max"]);
const UNDERTHINKING_HIGH_LEVELS = new Set(["off", "minimal", "low"]);
const UNDERTHINKING_MIN_RETRIES = 2;
const HIGH_RETRY_RATE_THRESHOLD = 0.3;

/** Event handlers that record thinking telemetry. */
export interface TelemetryHandlers {
	/** Reset the per-turn retry flag when a new turn starts. */
	onTurnStart: () => void;
	/** Remember an auto-retry so the turn's telemetry entry records it. */
	onAutoRetryStart: () => void;
	/** Append the telemetry entry for the finished turn. */
	onTurnEnd: (event: TurnEndEvent) => void;
}

/**
 * Create the event handlers that record thinking telemetry.
 * Only call when `self_improvement` is enabled.
 *
 * `turn_end` carries no retry flag, so `auto_retry_start` events are tracked
 * per turn and folded into the entry when the turn ends.
 */
export function createTelemetryHandlers(pi: ExtensionAPI): TelemetryHandlers {
	let retryPending = false;
	return {
		onTurnStart: (): void => {
			retryPending = false;
		},
		onAutoRetryStart: (): void => {
			retryPending = true;
		},
		onTurnEnd: (event: TurnEndEvent): void => {
			const entry = buildEntry(event, pi.getThinkingLevel(), retryPending);
			retryPending = false;
			pi.appendEntry(TELEMETRY_CUSTOM_TYPE, entry);
		},
	};
}

/** Build a telemetry entry from a turn_end event. Pure, testable. */
export function buildEntry(
	event: TurnEndEvent,
	thinkingLevel: string | undefined,
	hadRetry = false,
): ThinkingTelemetryEntry {
	const message = event.message as unknown;
	let model: string | undefined;
	let provider: string | undefined;
	if (typeof message === "object" && message !== null && "role" in message && message.role === "assistant") {
		if ("model" in message && typeof message.model === "string") model = message.model;
		if ("provider" in message && typeof message.provider === "string") provider = message.provider;
	}
	return {
		ts: Date.now(),
		turnIndex: event.turnIndex,
		thinkingLevel,
		model,
		provider,
		toolCalls: event.toolResults.length,
		toolErrors: countErrors(event),
		hadRetry,
	};
}

/** Count tool errors from a turn_end event. */
function countErrors(event: TurnEndEvent): number {
	let count = 0;
	for (const result of event.toolResults) {
		const content = result.content;
		if (
			typeof content === "object" && content !== null &&
			"is_error" in content && content.is_error === true
		) {
			count++;
		}
	}
	return count;
}

/** Extract telemetry entries from session branch entries. */
export function extractTelemetryEntries(
	branch: Array<{ type: string; customType?: string; data?: unknown }>,
): ThinkingTelemetryEntry[] {
	const entries: ThinkingTelemetryEntry[] = [];
	for (const entry of branch) {
		if (
			entry.type === "custom" &&
			entry.customType === TELEMETRY_CUSTOM_TYPE &&
			entry.data !== undefined
		) {
			entries.push(entry.data as ThinkingTelemetryEntry);
		}
	}
	return entries;
}

/** Extract telemetry entries from one persisted session journal (JSONL). */
export function extractTelemetryFromJsonl(text: string): ThinkingTelemetryEntry[] {
	const entries: ThinkingTelemetryEntry[] = [];
	if (!text.includes(TELEMETRY_CUSTOM_TYPE)) return entries;
	for (const line of text.split("\n")) {
		if (!line.includes(TELEMETRY_CUSTOM_TYPE)) continue;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			continue; // torn or non-JSON line
		}
		if (typeof parsed !== "object" || parsed === null) continue;
		const record = parsed as { type?: unknown; customType?: unknown; data?: unknown };
		if (
			record.type !== "custom" ||
			record.customType !== TELEMETRY_CUSTOM_TYPE ||
			typeof record.data !== "object" ||
			record.data === null
		) {
			continue;
		}
		entries.push(record.data as ThinkingTelemetryEntry);
	}
	return entries;
}

/** Subdirectories under a project session dir that never hold journals. */
const SKIPPED_SESSION_DIRS: Record<string, true> = { blobs: true, local: true };

/** List a project's session journals: top-level files plus session subdirs. */
async function listSessionJournalFiles(dir: string, depth = 0): Promise<string[]> {
	const files: string[] = [];
	const entries = (await readdir(dir, { withFileTypes: true }))
		.sort((a, b) => a.name.localeCompare(b.name));
	for (const entry of entries) {
		const fullPath = join(dir, entry.name);
		if (entry.isFile()) {
			if (entry.name.endsWith(".jsonl")) files.push(fullPath);
			continue;
		}
		if (!entry.isDirectory() || depth > 0 || SKIPPED_SESSION_DIRS[entry.name] === true) {
			continue;
		}
		try {
			files.push(...(await listSessionJournalFiles(fullPath, depth + 1)));
		} catch {
			// Unreadable nested directory: keep aggregating the remaining sessions.
		}
	}
	return files;
}

/** Telemetry collected for a retrospective. */
export interface ProjectTelemetry {
	/** Entries across stored project sessions plus the live session branch. */
	entries: ThinkingTelemetryEntry[];
	/** `current-session` means only the live branch was analyzed (fallback). */
	source: TelemetrySource;
}

export interface CollectTelemetryInput {
	/** Project session directory from `sessionManager.getSessionDir()`. */
	sessionDir: string | undefined;
	/** Current session journal file to skip — its live branch is passed instead. */
	currentSessionFile?: string | undefined;
	/** Live session branch entries from `sessionManager.getBranch()`. */
	currentBranch: Array<{ type: string; customType?: string; data?: unknown }>;
}

/**
 * Aggregate forge telemetry across the project's stored sessions and the live
 * session branch. The current session file is skipped because the live branch
 * already carries its entries; other stored sessions (including subagent
 * transcripts) are read from disk. Falls back to the current branch when the
 * project session directory cannot be read.
 */
export async function collectProjectTelemetry(
	input: CollectTelemetryInput,
): Promise<ProjectTelemetry> {
	const current = extractTelemetryEntries(input.currentBranch);
	if (input.sessionDir === undefined || input.sessionDir.length === 0) {
		return { entries: current, source: "current-session" };
	}
	let files: string[];
	try {
		files = await listSessionJournalFiles(input.sessionDir);
	} catch {
		return { entries: current, source: "current-session" };
	}
	const skipPath = input.currentSessionFile === undefined
		? null
		: resolve(input.currentSessionFile);
	const stored: ThinkingTelemetryEntry[] = [];
	for (const file of files) {
		if (skipPath !== null && resolve(file) === skipPath) continue;
		try {
			stored.push(...extractTelemetryFromJsonl(await readFile(file, "utf8")));
		} catch {
			// A journal that vanished mid-scan must not abort aggregation.
		}
	}
	const entries = [...stored, ...current].sort((a, b) => a.ts - b.ts);
	return { entries, source: "project-sessions" };
}

/** Analyze telemetry entries and detect patterns. Pure, testable. */
export function analyzeTelemetry(
	entries: ThinkingTelemetryEntry[],
): TelemetryReport {
	const distribution: Record<string, number> = {};
	const modelDistribution: Record<string, number> = {};
	let totalToolCalls = 0;
	let totalToolErrors = 0;
	let retryTurns = 0;

	for (const entry of entries) {
		const level = entry.thinkingLevel ?? "unknown";
		distribution[level] = (distribution[level] ?? 0) + 1;
		const model = entry.model ?? "unknown";
		modelDistribution[model] = (modelDistribution[model] ?? 0) + 1;
		totalToolCalls += entry.toolCalls;
		totalToolErrors += entry.toolErrors;
		if (entry.hadRetry) retryTurns++;
	}

	const patterns = detectPatterns(entries);

	return {
		totalTurns: entries.length,
		thinkingDistribution: distribution,
		modelDistribution,
		totalToolCalls,
		totalToolErrors,
		retryTurns,
		patterns,
	};
}

/** Detect overthinking / underthinking patterns from entries. */
function detectPatterns(
	entries: ThinkingTelemetryEntry[],
): TelemetryPattern[] {
	const patterns: TelemetryPattern[] = [];
	const retryTurns = entries.filter((e) => e.hadRetry).length;

	const overthinkingTurns = entries.filter(
		(e) =>
			e.thinkingLevel !== undefined &&
			OVERTHINKING_MIN_LEVELS.has(e.thinkingLevel) &&
			e.toolCalls <= OVERTHINKING_MAX_TOOLS &&
			e.toolErrors === 0,
	);

	if (overthinkingTurns.length > 0) {
		patterns.push({
			id: "overthinking",
			description: `High thinking level used on ${overthinkingTurns.length} turn(s) with few tool calls and no errors — consider lowering thinking level for simpler tasks.`,
			turns: overthinkingTurns.map((e) => e.turnIndex),
			severity: "warning",
		});
	}

	const underthinkingTurns = entries.filter(
		(e) =>
			e.thinkingLevel !== undefined &&
			UNDERTHINKING_HIGH_LEVELS.has(e.thinkingLevel) &&
			e.hadRetry,
	);

	if (underthinkingTurns.length >= UNDERTHINKING_MIN_RETRIES) {
		patterns.push({
			id: "underthinking",
			description: `Low thinking level combined with retries on ${underthinkingTurns.length} turn(s) — consider raising thinking level for complex tasks.`,
			turns: underthinkingTurns.map((e) => e.turnIndex),
			severity: "warning",
		});
	}

	const retryRate = entries.length > 0 ? retryTurns / entries.length : 0;
	if (retryRate > HIGH_RETRY_RATE_THRESHOLD) {
		patterns.push({
			id: "high_retry_rate",
			description: `${retryTurns} of ${entries.length} turns required retries (${Math.round(retryRate * 100)}%) — investigate recurring failures.`,
			turns: entries.filter((e) => e.hadRetry).map((e) => e.turnIndex),
			severity: "critical",
		});
	}

	if (patterns.length === 0 && entries.length > 0) {
		patterns.push({
			id: "healthy",
			description: "No concerning patterns detected — thinking levels and retry rates are within healthy ranges.",
			turns: [],
			severity: "info",
		});
	}

	return patterns;
}

/** Format a telemetry report as a human-readable string. */
export function formatTelemetryReport(report: TelemetryReport): string {
	const lines: string[] = [];
	lines.push("=== Forge Thinking Telemetry ===");
	lines.push("");
	lines.push(`Turns analyzed: ${report.totalTurns}`);
	lines.push(`Tool calls: ${report.totalToolCalls} (${report.totalToolErrors} errors)`);
	lines.push(`Retry turns: ${report.retryTurns}`);
	lines.push("");

	if (report.totalTurns === 0) {
		lines.push("No telemetry data yet. Use forge with self_improvement enabled to collect.");
		return lines.join("\n");
	}

	lines.push("Thinking level distribution:");
	for (const [level, count] of Object.entries(report.thinkingDistribution)) {
		const pct = Math.round((count / report.totalTurns) * 100);
		lines.push(`  ${level}: ${count} turns (${pct}%)`);
	}
	lines.push("");

	lines.push("Model distribution:");
	for (const [model, count] of Object.entries(report.modelDistribution)) {
		const pct = Math.round((count / report.totalTurns) * 100);
		lines.push(`  ${model}: ${count} turns (${pct}%)`);
	}
	lines.push("");

	lines.push("Patterns:");
	for (const pattern of report.patterns) {
		const icon = pattern.severity === "critical" ? "⚠" :
			pattern.severity === "warning" ? "!" : "✓";
		lines.push(`  [${icon}] ${pattern.description}`);
	}

	return lines.join("\n");
}
