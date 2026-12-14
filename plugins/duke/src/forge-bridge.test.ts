/**
 * Refusal classification tests for the duke Forge bridge (plugin task B19.1).
 *
 * Each case is driven by the exact refusal string Forge emits for the
 * condition recorded in the duke repo's
 * `tests/fixtures/forge/refusal-mapping.json` / ADR-0004 (the strings are
 * copied in as literals below; the tests never read the duke repo). Proves the
 * ordered predicate table, the `FORGE_REFUSAL_UNCLASSIFIED` fallback, and the
 * sanitized `detail` (absolute-path and token redaction, 512-char cap).
 */

import { describe, expect, test } from "bun:test";

import { classifyRefusal, type Refusal } from "./forge-bridge.ts";

/** Refusal strings copied from the Forge sources cited by ADR-0004. */
const FORGE_STRINGS = {
  // plugins/forge/src/loop/dispatch.ts:129-133
  blockedByOpenIssues: "#42 blocked by open issues: #7, #9.",
  // plugins/forge/src/loop/dispatch.ts:135-142
  notDelegated: '#42 was not delegated: contains hidden Unicode direction or formatting controls. Read it on GitHub before dispatching it.',
  // plugins/forge/src/github/board.ts:334
  notOnBoard: "issue #42 not found on board",
  // plugins/forge/src/github/projects.ts:66-70
  boardUnreachable: "board PVT_abc123 not reachable — check project_id or token access.",
  // plugins/forge/src/github/projects.ts:71-77
  ownershipMismatch:
    'board ownership mismatch: project is owned by "acme" but .forge.toml repo is "bob/repo". A repo must use a board owned by the same account or org — re-run /forge setup.',
  // plugins/forge/src/loop/resolve.ts:62-76
  noGithubAuth: "GitHub auth not found. Run `gh auth login` or set GH_TOKEN.",
  // plugins/forge/src/loop/resolve.ts:28-58
  noProjectConfig: ".forge.toml not found. Run `/forge setup` first.",
  // Bridge-added policies (ADR-0004): no Forge string exists; use the policy phrasing.
  alreadyInProgress: "issue #42 is already In progress on the board; refusing duplicate dispatch.",
  wrongDispatchHost: "request originates from a host that is not the configured dispatch host for the project.",
} as const;

describe("classifyRefusal", () => {
  test("open blockers refuse as FORGE_BLOCKED", () => {
    const refusal: Refusal = classifyRefusal(FORGE_STRINGS.blockedByOpenIssues);
    expect(refusal.outcome).toBe("refused");
    expect(refusal.code).toBe("FORGE_BLOCKED");
    expect(refusal.detail).toBe(FORGE_STRINGS.blockedByOpenIssues);
  });

  test("content/delegation gate refusal refuses as FORGE_NOT_DELEGATED", () => {
    expect(classifyRefusal(FORGE_STRINGS.notDelegated).code).toBe("FORGE_NOT_DELEGATED");
  });

  test("issue not on the configured board refuses as FORGE_NOT_ON_BOARD", () => {
    expect(classifyRefusal(FORGE_STRINGS.notOnBoard).code).toBe("FORGE_NOT_ON_BOARD");
  });

  test("unreachable board refuses as FORGE_BOARD_UNREACHABLE", () => {
    expect(classifyRefusal(FORGE_STRINGS.boardUnreachable).code).toBe("FORGE_BOARD_UNREACHABLE");
  });

  test("ownership mismatch refuses as FORGE_OWNERSHIP_MISMATCH", () => {
    // The text also mentions `.forge.toml`; the ownership predicate must win.
    expect(classifyRefusal(FORGE_STRINGS.ownershipMismatch).code).toBe("FORGE_OWNERSHIP_MISMATCH");
  });

  test("missing GitHub auth refuses as FORGE_NO_GITHUB_AUTH", () => {
    expect(classifyRefusal(FORGE_STRINGS.noGithubAuth).code).toBe("FORGE_NO_GITHUB_AUTH");
  });

  test("missing project config refuses as FORGE_NO_PROJECT_CONFIG", () => {
    expect(classifyRefusal(FORGE_STRINGS.noProjectConfig).code).toBe("FORGE_NO_PROJECT_CONFIG");
  });

  test("origin mismatch (no project match) refuses as FORGE_NO_PROJECT_CONFIG", () => {
    expect(
      classifyRefusal("Remote origin (github.com/bob/repo) does not match any project in .forge.toml. Expected one of: acme/repo.").code,
    ).toBe("FORGE_NO_PROJECT_CONFIG");
  });

  test("duplicate dispatch of an In-progress issue refuses as FORGE_ALREADY_IN_PROGRESS", () => {
    expect(classifyRefusal(FORGE_STRINGS.alreadyInProgress).code).toBe("FORGE_ALREADY_IN_PROGRESS");
  });

  test("dispatch from a non-configured host refuses as FORGE_WRONG_DISPATCH_HOST", () => {
    expect(classifyRefusal(FORGE_STRINGS.wrongDispatchHost).code).toBe("FORGE_WRONG_DISPATCH_HOST");
  });

  test("ordered table: open blockers outrank every later predicate", () => {
    const mixed = "issue #42 blocked by open issues: #7, #9. (issue #42 is also not found on board)";
    expect(classifyRefusal(mixed).code).toBe("FORGE_BLOCKED");
  });

  test("ordered table: ownership mismatch outranks missing project config", () => {
    const mixed = FORGE_STRINGS.ownershipMismatch;
    expect(classifyRefusal(mixed).code).toBe("FORGE_OWNERSHIP_MISMATCH");
  });

  test("unrecognized text refuses as FORGE_REFUSAL_UNCLASSIFIED", () => {
    const refusal = classifyRefusal("something unexpected happened while talking to the board");
    expect(refusal.outcome).toBe("refused");
    expect(refusal.code).toBe("FORGE_REFUSAL_UNCLASSIFIED");
    expect(refusal.detail).toBe("something unexpected happened while talking to the board");
  });

  test("empty text refuses as FORGE_REFUSAL_UNCLASSIFIED", () => {
    expect(classifyRefusal("").code).toBe("FORGE_REFUSAL_UNCLASSIFIED");
    expect(classifyRefusal("   ").detail).toBe("");
  });

  test("detail redacts absolute personal paths and token-like strings", () => {
    const refusal = classifyRefusal(
      "issue #42 blocked by open issues: check /Users/alice/x ghp_abcdef sk-live-123",
    );
    expect(refusal.code).toBe("FORGE_BLOCKED");
    // Path and token runs are replaced whole: the match consumes to the next
    // whitespace boundary, so redacted spans never leave path/token residue.
    expect(refusal.detail).toBe("issue #42 blocked by open issues: check [redacted] [redacted] [redacted]");
    expect(refusal.detail).not.toContain("/Users/");
    expect(refusal.detail).not.toContain("/home/");
    expect(refusal.detail).not.toContain("ghp_");
    expect(refusal.detail).not.toContain("sk-live-");
  });

  test("detail is trimmed and capped at 512 characters", () => {
    const long = `issue #42 blocked by open issues: ${"x".repeat(600)}.`;
    const refusal = classifyRefusal(long);
    expect(refusal.detail).toBe("issue #42 blocked by open issues: " + "x".repeat(512 - "issue #42 blocked by open issues: ".length));
    expect(refusal.detail.length).toBe(512);
    const padded = classifyRefusal(`   ${long}   `);
    expect(padded.detail).toBe(refusal.detail);
  });
});