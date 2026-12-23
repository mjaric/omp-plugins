/**
 * forge extension factory.
 *
 * Registers the `/forge` slash command. Best-effort: if config or GitHub
 * auth is unavailable, commands report "not initialized" and the session
 * keeps working.
 *
 * When `self_improvement = true` in `.forge.toml`, also registers the
 * thinking-level telemetry handler (`turn_end` event) to record per-turn
 * metrics for `/forge thinking-report` and `/forge retrospect`.
 */

import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { WorkerInfo } from "./commands/kanban-model";
import { registerForgeCommand } from "./commands/forge-command";
import { loadConfig } from "./config/forge-config-loader";
import { registerForgeTools } from "./loop/tools";
import { recordTaskResults } from "./loop/workers";
import { createTelemetryHandlers } from "./telemetry/telemetry";

export default function forge(pi: ExtensionAPI): void {
	// Subagents live in this session's async job tree, so the map is per session.
	const workers = new Map<number, WorkerInfo>();
	registerForgeCommand(pi, workers);
	registerForgeTools(pi);
	registerWorkerTracking(pi, workers);
	registerTelemetry(pi);
	pi.logger.info("[forge] extension loaded");
}

/** Check if self-improvement is enabled in the config. */
function isSelfImprovementEnabled(cwd: string): boolean {
	const config = loadConfig(cwd);
	if (config === null) return false;
	if ("projects" in config) {
		return config.projects.some((p) => p.selfImprovement === true);
	}
	return config.selfImprovement === true;
}

/** Record settled `task` subagents so the kanban can name in-progress workers. */
function registerWorkerTracking(pi: ExtensionAPI, workers: Map<number, WorkerInfo>): void {
	pi.on("tool_result", (event, ctx) => {
		if (event.toolName !== "task") return;
		if (ctx.agent.kind !== "main") return;
		recordTaskResults(workers, event.details);
	});
}

/** Register telemetry handler if self_improvement is enabled. */
function registerTelemetry(pi: ExtensionAPI): void {
	const enabled = isSelfImprovementEnabled(process.cwd());
	if (!enabled) return;

	const handlers = createTelemetryHandlers(pi);
	pi.on("turn_start", handlers.onTurnStart);
	pi.on("auto_retry_start", handlers.onAutoRetryStart);
	pi.on("turn_end", handlers.onTurnEnd);
	pi.logger.info("[forge] self-improvement enabled — telemetry active");
}
