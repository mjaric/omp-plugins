/**
 * env-guard extension factory.
 *
 * Invariant: raw secret values never leave the machine in a provider request.
 *
 * Lifecycle:
 * - `session_start`: build the in-memory fingerprint set (process env, .env
 *   files, ~/.ssh key material, shell rc assignments).
 * - `before_provider_request`: deep-scrub the outgoing payload (the guarantee).
 * - `tool_call`: restore placeholders in model-authored tool arguments so
 *   tools keep working with real values.
 * - `tool_result`: optionally scrub results so local transcripts stay clean
 *   (ENV_GUARD_SCRUB_RESULTS=1; off by default to keep transcripts exact).
 *
 * Best-effort: a failure in any handler logs and degrades to pass-through;
 * the agent session keeps working either way.
 */

import type {
  BeforeProviderRequestEvent,
  BeforeProviderRequestEventResult,
  ExtensionAPI,
  ExtensionContext,
  ToolCallEvent,
  ToolCallEventResult,
  ToolResultEvent,
  ToolResultEventResult,
} from "@oh-my-pi/pi-coding-agent";
import { buildFingerprintSet } from "./fingerprints";
import { createEngine, restoreDeep, scrubDeep, type ScrubEngine } from "./redact";

const ENV_GUARD_SCRUB_RESULTS = "ENV_GUARD_SCRUB_RESULTS";

function readConfigFlag(name: string): boolean {
  const raw = process.env[name] ?? "false";
  return raw === "1" || raw.toLowerCase() === "true";
}

export default function envGuard(pi: ExtensionAPI): void {
  pi.setLabel("Env Guard");
  let engine: ScrubEngine | null = null;

  const rebuild = (ctx: ExtensionContext): void => {
    try {
      const fingerprints = buildFingerprintSet({ cwd: ctx.cwd, env: process.env });
      engine = createEngine(fingerprints);
      if (ctx.hasUI) {
        ctx.ui.notify(`env-guard: fingerprinting ${fingerprints.length} secret values`, "info");
      }
    } catch (err) {
      engine = null;
      pi.logger.error(`env-guard: fingerprint build failed — running inert — ${(err as Error).message}`);
    }
  };

  pi.on("session_start", (_event, ctx) => {
    rebuild(ctx);
  });

  // The guarantee: every outgoing provider payload is scrubbed.
  pi.on(
    "before_provider_request",
    (event: BeforeProviderRequestEvent, _ctx: ExtensionContext) => {
      const eng = engine;
      if (!eng) return;
      try {
        const scrubbed = scrubDeep(event.payload, eng);
        const result: BeforeProviderRequestEventResult =
          scrubbed === event.payload ? undefined : scrubbed;
        return result;
      } catch (err) {
        pi.logger.error(`env-guard: scrub failed, sending unmodified — ${(err as Error).message}`);
        return undefined;
      }
    },
  );

  // Restore placeholders in model-authored arguments so tools get real values.
  pi.on("tool_call", (event: ToolCallEvent, _ctx: ExtensionContext) => {
    const eng = engine;
    if (!eng) return;
    try {
      const restored = restoreDeep(event.input, eng);
      const result: ToolCallEventResult | undefined =
        restored === event.input ? undefined : { input: restored as Record<string, unknown> };
      return result;
    } catch (err) {
      pi.logger.error(`env-guard: restore failed — ${(err as Error).message}`);
      return undefined;
    }
  });

  // Optional transcript hygiene: scrub tool results before they enter context.
  const scrubResults = readConfigFlag(ENV_GUARD_SCRUB_RESULTS);
  if (scrubResults) {
    pi.on("tool_result", (event: ToolResultEvent, _ctx: ExtensionContext) => {
      const eng = engine;
      if (!eng) return;
      try {
        const scrubbed = scrubDeep(event.content, eng);
        if (scrubbed === event.content) return;
        const result: ToolResultEventResult = { content: scrubbed };
        return result;
      } catch (err) {
        pi.logger.error(`env-guard: tool_result scrub failed — ${(err as Error).message}`);
        return undefined;
      }
    });
  }
}
