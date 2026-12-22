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
               gate, write .forge.toml, install skills/agents and the docs
               scaffold (docs/AGENTS.md, vision.md, glossary.md, risks.md,
               feedback.md, planning.md, CHANGELOG.md, adr/README.md,
               requirements/README.md, 99-implementation-guide.md,
               .github/ISSUE_TEMPLATE/implementation-task.md) + design ledger.
               Offers to add missing Status columns (confirmed); declining
               prints manual steps. Read its warnings: they name guessed columns.
  labels       setup/update offer (confirmed) to create canonical labels:
               impl, slice-<name> per concrete guide Slices row (whitespace
               becomes -), and ready-for-agent/ready-for-human ONLY when
               ready_label is set (so spec-upfront never flips to JIT).
               Declining or no UI prints \`gh label create\` commands; 422/API
               errors print manual commands. Existing labels are untouched.
               Milestones must be named \`Slice N — <title>\` matching the guide
               slices; setup/update print the convention + gh api example.
  decompose N  LLM: slice -> issues; the main agent MUST create them through
               the forge_create_issues tool (never ad-hoc gh issue create):
               structured plan with slice from the guide row, milestone
               \`Slice N — <title>\`, specReferences (REQ ids / docs/adr paths),
               acceptance {reqId, test} per REQ, dependsOn earlier indexes,
               optional estimate (rendered as \`Estimate: ...\` in Notes).
               The tool validates, renders the body, wires \`Blocked by #N\`,
               appends .forge.toml gate lines, and requires labels
               impl + slice-<slice> (run update to bootstrap).
  split N      one oversized issue -> atomic children (one service / one
               activity sequence each); parent stays open as a blocked tracker
               and closes automatically when all children are Done
  update       add missing skills/agents/docs scaffold (including the
               implementation guide + issue template), offer label bootstrap
               (skipped with a note when GitHub auth is absent) and print
               milestone guidance; for files you edited vs the templates, asks
               per file whether to refresh (rules/ and references/ untouched)
  run          one round: sync + plan, then hand the round to the orchestrator
  trace        REQ <-> issue <-> named test traceability across the board:
               acceptance bullets like "- [ ] REQ-UI-001: verified by test_name"
               (REQ id with or without backticks; test names backticked) map to
               docs/requirements/; reports uncovered REQs, undefined refs, and
               criterion bullets without a named test
  sync         sync the board (promote unblocked; green-CI In progress -> In review;
               merged PRs -> Done)
  overview     one line per project: role counts + active milestone progress
               (first milestone with open items); multi-project workspaces
               print one line per configured project
  changelog    draft a Keep-a-Changelog-style entry from Done board items:
               /forge changelog [--milestone N|title] (number N matches
               "Slice N ..."; a non-number is an exact milestone title)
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

DESIGN (before the spec — docs only)
  design [list]     show the mandatory topic ledger docs/design/topics.md
  Interactive       missing arguments prompt in a UI (cancel shows
                    "forge design: cancelled." and changes nothing); supplied
                    args never re-prompt; non-UI runs keep the usage warnings
  design new <t>    add a captured topic (T-NNN) — also for out-of-scope findings;
                    in UI prompts title then optional priority/owner/target
  design req N ID|DOMAIN text  record a requirement definition citing at least
                    one vision goal, e.g. (G1); a DOMAIN (letters/digits)
                    auto-allocates the next REQ-<DOMAIN>-NNN, an explicit
                    REQ-... id is used as given: creates/appends
                    docs/requirements/<domain>.md, updates the AGENTS.md reverse
                    index + ledger link (new/edited file is draft; an accepted
                    file is demoted to draft because the new REQ is not accepted)
  Numbering         ids allocate max+1 in TypeScript (T-NNN, REQ-<DOMAIN>-NNN,
                    ADR-NNNN); parallel branches may collide — check flags
                    duplicates; renumber the duplicate to the next max+1 at merge
  design adr N title  scaffold docs/adr/NNNN-slug.md (status: proposed) + ADR
                    index row, reverse-index row, ledger link; status unchanged
  design review <path>  set a content doc (vision/glossary/requirements) to
                    status: review (draft -> review; agents may run this)
  design accept <path>  human-invoked: accept a reviewed content doc
                    (review -> accepted; draft refuses — review first)
  design start N    emit the design-session contract with its todo agenda;
                    never writes code — only files under docs/; refuses blocked
                    topics (resolve Blocked by first)
  design resume     start the next focus from docs/design/HANDOFF.md, or the
                    next unblocked ledger topic when HANDOFF.md is absent; with
                    no candidate, UI offers a non-done topic to pick
  design state N s  set ledger status: captured|refining|needs-decision|parked|
                    ready-for-spec (no gate; done only via design done)
  design meta N key value  set a product field on the ledger row: priority,
                    owner, or target (use - or none to clear); product fields
                    show compactly in design list
  Product docs      risks/assumptions: docs/risks.md (ids R1/A1 never reused,
                    review each handoff); feedback: docs/feedback.md (link
                    decisions to ADR/REQ/topic); capacity + estimates:
                    docs/planning.md; notable changes: docs/CHANGELOG.md.
                    Scaffolded by setup/update; estimates are plan-level only.
  design decide N A human-invoked: record an accepted ADR (frontmatter, ADR
                    index, reverse index, ledger link; needs-decision -> refining)
  design block N B  add blocker B to topic N (rejects unknown/self/duplicate/
                    done/cycles before writing)
  design unblock N [B]  remove blocker B, or clear all blockers when B is omitted;
                    in UI with no topic arg, pick topic then blocker or all blockers
  design park N     park the topic with its next step ("to be continued");
                    runs the session docs-only gate
  design check      validate docs/ deterministically: status headers, goals +
                    REQ->goal traces, REQ ids, glossary table, implementation
                    slices, ADR index, relative links, AGENTS.md reverse index,
                    ledger blockers (unknown refs, self-blocks, cycles), and
                    duplicate T-NNN / REQ / ADR ids
  design start/resume  snapshots already-dirty paths as the session baseline
  design gate       done, handoff and park refuse new out-of-scope paths (any
                    outside docs/) since that baseline; files already dirty at
                    start are ignored; without a baseline the whole working
                    tree is checked (path-level only: a pre-dirty file edited
                    further is not detected)
  design done N     close the topic (docs-only + docs check gates)
  design handoff N  write docs/design/HANDOFF.md (docs-only + docs check gates)
  design -> decompose  /forge decompose <T-NNN|title-slug> refuses before any
                    LLM work unless the topic is ready-for-spec|done and
                    unblocked and design check passes (no LLM). Only docs with
                    status: accepted are normative; draft/review/proposed docs
                    are ignored pending decisions (no REQ/ADR required)
  Status headers    content docs start with YAML frontmatter
                    status: draft|review|accepted; ADRs are proposed|accepted.
                    Agents write draft/review/proposed (review via design review);
                    only the user accepts (accept / design decide).
  One focus per session: a better/new direction is parked and starts in a new
  session (/new, then /forge design resume or /forge design start <next>).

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
  missing labels            run /forge update (offers canonical labels), or
                            create manually with the printed gh label create
  missing milestone         milestones must be \`Slice N — <title>\` matching
                            docs/99-implementation-guide.md; create with
                            gh api repos/<repo>/milestones -f title='Slice 1 — ...'
  wrong gate after setup    setup detects Cargo.toml / bun.lock / package.json /
                            pyproject.toml / go.mod; edit gate if it guessed wrong
  decompose fails           fix the reported validation (REQ/ADR refs, named
                            tests, dependsOn earlier-only) or bootstrap labels
                            with /forge update; never bypass forge_create_issues
`;

/** Show the guide. */
export function cmdGuide(ctx: ExtensionCommandContext): void {
	if (ctx.hasUI) ctx.ui.notify(FORGE_GUIDE, "info");
}
