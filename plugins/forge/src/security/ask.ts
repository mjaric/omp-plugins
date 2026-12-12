/**
 * Access to the session model for screening GitHub-authored text.
 *
 * Runs a one-shot side turn: no tools, nothing appended to the session
 * history. The reply budget has to cover the model's reasoning as well as the
 * verdict word, so it is generous; anything unparsed is treated as unsafe by
 * the caller.
 */

import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import type { Ask } from "../security/content-gate";

/** Room for a verdict plus whatever reasoning the model spends before it. */
const VERDICT_BUDGET = 256;

/** Ask the session model to screen text; null when no side turn is possible. */
export function askFromContext(
  ctx: Pick<ExtensionContext, "runEphemeralTurn" | "model">,
  log: (message: string) => void = () => {},
): Ask {
  if (ctx.runEphemeralTurn === undefined || ctx.model === undefined) return null;
  const run = ctx.runEphemeralTurn;
  return async (prompt) => {
    try {
      const result = await run({
        promptText: prompt,
        tools: false,
        maxTokens: VERDICT_BUDGET,
        minimizeEffort: true,
      });
      if (result.replyText.trim().length === 0) log("screening model returned an empty reply");
      return result.replyText;
    } catch (error) {
      log(`screening side turn failed: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  };
}