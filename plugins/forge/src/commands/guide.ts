/**
 * `/forge guide` — the short user manual, shown in the TUI.
 *
 * Workflow-oriented complement to the README: what to run in which
 * order, the board rules forge enforces, and how to read the plan.
 */

import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";

/** Terse user manual for the forge loop. */
export const FORGE_GUIDE = `
Forge — short user manual

THE LOOP (in order)
  setup        once per repo: discover the Projects v2 board, detect the stack's
               gate, write .forge.toml, install sdlc + forge-retrospect skills.
               Offers to add missing Status columns (confirmed); declining
               prints manual steps. Read its warnings: they name guessed columns.
  split N      one oversized issue -> atomic children (one service / one
               activity sequence each); parent stays open as a blocked tracker
               and closes automatically when all children are Done
  update       add missing skills/agents; for files you edited vs the templates,
               asks per file whether to refresh (rules/ and references/ untouched)
  run          one round: sync + plan, then hand the round to the orchestrator
  sync         sync the board (promote unblocked; green-CI In progress -> In review;
               merged PRs -> Done)
  /forge       with no argument: interactive board — pick an item, Enter offers
               the next steps (start worker, run review, decide, show issue)
  dispatch N   verify blockers, card -> In progress; main agent spawns the worker
               subagent (isolated worktree) and only orchestrates
  review N     main agent spawns a slow-role reviewer subagent: runs tests, attacks
               acceptance coverage + doc drift; findings route back to the worker
  retrospect   after a milestone: findings + improvements (opt-in)
  doctor [fix] diagnose config vs board; fix offers to add missing columns
               (existing option ids preserved), rewrite config, move this repo's cards
  Autopilot    /loop 8 Run one round of the sdlc loop. — one sdlc round per yield;
               repeat under /loop for continuous rounds

TWO READINESS MODES (choose in .forge.toml)
  spec-upfront (default)   an issue needs a written ## Acceptance section.
                           Criteria are written at decompose time; checkboxes are
                           the worker's TDD checklist.
  just-in-time             set ready_label = "ready-for-agent". Tickets are thin
                           placeholders; the label — not acceptance — gates them.
                           Plan a slice at pickup, against the code as it is then,
                           so a stale assumption gets corrected before any code.
                           human_label marks work only a person can do.

BOARD RULES (what forge checks, zero LLM)
  Blockers   native GitHub "blocked by" relationships + "Blocked by #N" body lines;
             an issue is blocked while any blocker is open
  Promote    no open blockers AND ready (see the two modes above); sync does it
  Dispatch   Ready + ready + no open blockers only; forge never merges or pushes
  Vocabulary roles resolve through status_options, not column labels. A board with
             fewer columns than roles (Todo/Blocked/In progress/Done) maps several
             roles to one column; moves within a column are skipped
  Repo       a shared board keeps only this repo's issues; numbers repeat across repos

READING /forge plan
  Dispatchable  Ready + ready + unblocked — workers can start now
  Promotable    Backlog + unblocked + ready — run promote/round
  Blocked       open blockers listed per issue
  Not ready     Backlog held back: acceptance unwritten, or the ready label missing
  Reviewable    In review with a linked PR — run review N

TROUBLESHOOTING
  .forge.toml not found     run setup in the repo (once per repo)
  auth errors               gh auth login or GH_TOKEN; doctor checks
  stale board ids           doctor offers to rewrite .forge.toml; remaining
                            failures get an agent fix suggestion per check
  issue stuck in Backlog    check "blocked by" links, then the readiness mode:
                            acceptance section, or the ready_label
  wrong gate after setup    setup detects Cargo.toml / bun.lock / package.json /
                            pyproject.toml / go.mod; edit gate if it guessed wrong
`;

/** Show the guide. */
export function cmdGuide(ctx: ExtensionCommandContext): void {
	if (ctx.hasUI) ctx.ui.notify(FORGE_GUIDE, "info");
}
