/**
 * Forge refusal classification for the duke bridge (plugin task B19.1).
 *
 * The pinned Forge plugin refuses dispatches with free-text errors and no
 * stable machine code: `dispatchIssue` returns `{ ok: false; error: string }`
 * (ADR-0004, `plugins/forge/src/loop/dispatch.ts:19-21`), and the
 * `forge_dispatch` tool wraps that error as `forge dispatch: <reason>`
 * (`plugins/forge/src/loop/tools.ts:112-122`). The companion plugin observes
 * that error text through the omp extension event stream and maps it onto the
 * stable refusal codes frozen by ADR-0004
 * (`docs/adr/0004-forge-integration-seam.md`), mirrored by
 * `tests/fixtures/forge/refusal-mapping.json`, so the daemon can surface the
 * same codes via `Operation.error_code` (SYSTEM-SPEC docs/spec/SYSTEM-SPEC.md:46).
 *
 * Classification is an ordered predicate table: the first matching condition
 * wins. Order is load-bearing — e.g. the ownership-mismatch text also mentions
 * `.forge.toml`, so it must be tested before the missing-project-config
 * predicate. `detail` is the observed text, trimmed, sanitized of absolute
 * personal paths and token-like strings, and capped at 512 characters.
 */

export type ForgeRefusalCode =
  | "FORGE_BLOCKED"
  | "FORGE_NOT_DELEGATED"
  | "FORGE_NOT_ON_BOARD"
  | "FORGE_BOARD_UNREACHABLE"
  | "FORGE_OWNERSHIP_MISMATCH"
  | "FORGE_NO_GITHUB_AUTH"
  | "FORGE_NO_PROJECT_CONFIG"
  | "FORGE_ALREADY_IN_PROGRESS"
  | "FORGE_WRONG_DISPATCH_HOST"
  | "FORGE_REFUSAL_UNCLASSIFIED";

export interface Refusal {
  outcome: "refused";
  code: ForgeRefusalCode;
  detail: string;
}

/** Upper bound for the classified refusal's `detail` (ADR-0004 contract). */
const MAX_DETAIL_CHARS = 512;

/** Replacement for every absolute path and token-like string in `detail`. */
const REDACTED = "[redacted]";

/**
 * Ordered refusal predicates, one entry per row of the mapping in
 * docs/adr/0004-forge-integration-seam.md / tests/fixtures/forge/
 * refusal-mapping.json. Keywords are the phrases the pinned Forge plugin
 * emits at the cited source lines, or the bridge policies from ADR-0004;
 * FORGE_NOT_ON_BOARD is matched only on the emitted phrase "not found on
 * board" (the only board-miss emitter).
 */
export const REFUSAL_PREDICATES: ReadonlyArray<{ code: ForgeRefusalCode; keywords: readonly string[] }> = [
  // dispatch.ts:129-133 — open blockers.
  { code: "FORGE_BLOCKED", keywords: ["blocked by open issues"] },
  // dispatch.ts:135-142 — content/delegation gate.
  { code: "FORGE_NOT_DELEGATED", keywords: ["was not delegated"] },
  // board.ts:334 — issue not on the configured board.
  { code: "FORGE_NOT_ON_BOARD", keywords: ["not found on board"] },
  // projects.ts:66-70 — board unreachable with the resolved token.
  { code: "FORGE_BOARD_UNREACHABLE", keywords: ["not reachable"] },
  // projects.ts:71-77 — board owner != configured repo owner. Tested before
  // FORGE_NO_PROJECT_CONFIG because this text also mentions `.forge.toml`.
  { code: "FORGE_OWNERSHIP_MISMATCH", keywords: ["ownership mismatch"] },
  // resolve.ts:62-76 — gh auth unavailable.
  { code: "FORGE_NO_GITHUB_AUTH", keywords: ["auth not found"] },
  // resolve.ts:28-58 — .forge.toml missing or origin mismatch.
  { code: "FORGE_NO_PROJECT_CONFIG", keywords: [".forge.toml", "git remote origin"] },
  // Bridge policy (ADR-0004): issue already In progress on the board.
  { code: "FORGE_ALREADY_IN_PROGRESS", keywords: ["already in progress"] },
  // Bridge policy (ADR-0004): requester is not the configured dispatch host.
  { code: "FORGE_WRONG_DISPATCH_HOST", keywords: ["dispatch host"] },
];

/**
 * Sanitize the observed refusal text for `Refusal.detail`: trim, replace
 * absolute personal paths (`/Users/...`, `/home/...`) and token-like strings
 * (`ghp_`, `sk-`, `xox` prefixes) with `[redacted]`, then cap at
 * `MAX_DETAIL_CHARS`.
 */
function redactDetail(errorText: string): string {
  const trimmed = errorText.trim();
  // Absolute personal paths first: a path can carry token-like substrings.
  const withoutPaths = trimmed.replace(/\/(?:Users|home)\/\S+/g, REDACTED);
  // Token-like strings, matched from a non-alphanumeric boundary so ordinary
  // words containing e.g. "sk-" are not partially rewritten.
  const withoutTokens = withoutPaths.replace(/(?<![A-Za-z0-9])(?:ghp_|sk-|xox)[A-Za-z0-9_-]*/g, REDACTED);
  return withoutTokens.slice(0, MAX_DETAIL_CHARS);
}

/**
 * Classify an observed `forge_dispatch` refusal onto the stable refusal codes
 * of ADR-0004. Matching is case-insensitive substring matching over the
 * ordered predicate table; anything unrecognized becomes
 * `FORGE_REFUSAL_UNCLASSIFIED` (mapped by the daemon to FAILED_PRECONDITION).
 * Pure function: no board access, no mutation, no retries.
 */
export function classifyRefusal(errorText: string): Refusal {
  const text = errorText.toLowerCase();
  let code: ForgeRefusalCode = "FORGE_REFUSAL_UNCLASSIFIED";
  for (const { code: candidate, keywords } of REFUSAL_PREDICATES) {
    if (keywords.some(keyword => text.includes(keyword))) {
      code = candidate;
      break;
    }
  }
  return { outcome: "refused", code, detail: redactDetail(errorText) };
}