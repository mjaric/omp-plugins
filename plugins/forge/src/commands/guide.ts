/**
 * `/forge guide` — the short user manual, shown in the TUI.
 *
 * Workflow-oriented complement to the README: the two loops, the design
 * process and its gates, the delivery loop order, board rules, how to read
 * the plan, and troubleshooting.
 */

import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";

/** Terse user manual for the forge loops. */
export const FORGE_GUIDE = `
Forge — short user manual

TWO LOOPS (never mixed)
  Design     pre-spec, docs only — /forge design …
             ledger docs/design/topics.md → one T-NNN per session →
             Scope → Refine → Decide? → Verify → Handoff → new session (resume)
             outputs: docs/vision.md (goals G<n>), glossary.md, requirements/ (REQ-*),
             adr/ (ADR-NNNN), docs/design/T-NNN-*.md, HANDOFF.md
  Delivery   board + PRs — /forge decompose → forge_create_issues → board →
             dispatch ≤4 workers → review → human merge → Done
  Human      owns vision/spec, scope, accepted ADRs/requirements, merges, process.

DESIGN PROCESS (one topic per session, docs only)
  1. Capture / plan
     /forge design list                    show ledger + suggested next topic
     /forge design new "<title>"           allocate T-NNN as captured
     /forge design meta T-NNN priority P1  optional fields: priority | owner | target
     Ledger docs/design/topics.md is mandatory (auto-created):
       ID | Topic | Status | Next step | Blocked by | Links | Priority | Owner | Target
     Statuses: captured → refining → needs-decision → refining → ready-for-spec → done
     (parked = to be continued). Blocked by is enforced: block/unblock validate
     unknown/self/duplicate/done/cycles; start refuses blocked topics; next-focus
     skips them.
     Interactive UI: missing arguments prompt; cancel shows "forge design: cancelled."
     and changes nothing; supplied args never re-prompt; non-UI keeps usage warnings.
  2. Start
     /forge design start T-NNN   (or in a new session: /forge design resume)
     - refuses blocked topics; snapshots already-dirty paths as the session baseline
     - creates/links docs/design/T-NNN-<slug>.md, captured|parked → refining
     - emits the contract with its todo init agenda (first action: commit the agenda)
  3. Session phases (design skill: Scope → Refine → Decide? → Verify → Handoff)
     Scope    read docs/AGENTS.md, vision goals G<n>, glossary, linked ADRs/REQs;
              confirm the frame (a topic needing a new goal stops and asks)
     Refine   /forge design req T-NNN DOMAIN "<statement citing a goal, e.g. (G1)>"
              DOMAIN auto-allocates next monotonic REQ-<DOMAIN>-NNN (explicit REQ-... id
              also accepted): creates/appends docs/requirements/<domain>.md (draft),
              reverse-index row, ledger link.
              /forge design adr T-NNN "<title>" scaffolds docs/adr/NNNN-<slug>.md
              (status: proposed) + ADR index row + reverse-index row + ledger link.
              Out-of-scope finding → /forge design new "<title>" (captured); never
              discussed in the current session.
     Decide   only when needed: /forge design state T-NNN needs-decision; arch proposes
              2-3 options + a proposed ADR; human runs
              /forge design decide T-NNN ADR-NNNN (frontmatter accepted, ADR index,
              reverse index, ledger link; needs-decision → refining).
     Review   content docs: /forge design review <path> (draft → review; agents or
              human), then human /forge design accept <path> (requires review →
              accepted; draft refuses and points to review). ADRs are accepted via
              decide (proposed → accepted). Agents never set accepted.
     Verify   /forge design check: frontmatter statuses, goals G<n> + every REQ line
              citing a defined goal, unique/resolved REQ ids, glossary table,
              implementation-guide slices, ADR index, relative links, docs/AGENTS.md
              reverse index, ledger blockers/cycles, duplicate T-NNN/REQ/ADR ids.
     Handoff  close agenda items; /forge design park T-NNN [reason] | done T-NNN;
              /forge design handoff T-NNN writes docs/design/HANDOFF.md; end the
              session; new session (/new) then /forge design resume (or start <next>).
              Never mix two topics in one session.
  4. Gates
     - Docs-only session gate: done, handoff and park refuse new paths outside docs/
       since the baseline (files already dirty at start are ignored; with no baseline
       the whole tree is checked; path-level limit: a pre-dirty file edited further is
       not detected). park runs the docs-only gate but not the docs check.
     - done and handoff also require /forge design check to pass.
     - Numbering: monotonic max+1 in TypeScript for T-NNN, REQ-<DOMAIN>-NNN, ADR-NNNN
       (no LLM scanning); parallel branches may collide — check flags duplicates;
       renumber the duplicate to the next max+1 at PR merge.
  5. To delivery
     /forge decompose <T-NNN|title-slug> refuses before any LLM work unless the topic
     is ready-for-spec|done, unblocked, and design check passes. Only docs with
     status: accepted are normative; draft/review/proposed docs are ignored pending
     decisions (no REQ required; ADR-only topics may decompose). The main agent creates
     issues through the forge_create_issues tool, never ad-hoc gh issue create.
  6. Product docs (scaffolded by setup/update): docs/risks.md (risks/assumptions,
     ids R1/A1 never reused), docs/feedback.md, docs/planning.md (capacity + advisory
     estimates), docs/CHANGELOG.md. Multi-project workspaces: one ledger + product docs
     per repo/submodule; design commands never aggregate across projects.
  7. Design commands: list | new | req | adr | start | resume | state | meta | decide |
     review | accept | block | unblock | park | check | done | handoff | help.

THE LOOP (delivery, in order)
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
  design check fails        fix the path[:line] issues: headers, goals/REQ trace,
                            glossary, slices, ADR index, links, reverse index, ids
  design topic blocked      finish the blocker (/forge design done <T-NNN>) or
                            remove it (/forge design unblock <T-NNN> <blocker>)
  design done/handoff refused  docs-only gate (revert/move non-docs changes since
                            the session baseline) or design check errors listed
  design guide not current  plugins load at omp startup: start a new session (or
                            reload) after plugin changes
`;

/** Show the guide. */
export function cmdGuide(ctx: ExtensionCommandContext): void {
	if (ctx.hasUI) ctx.ui.notify(FORGE_GUIDE, "info");
}
