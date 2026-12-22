# forge

Spec-driven SDLC loop plugin for omp. Covers two loops around one repo:

- **Design (pre-spec, docs only)** — `/forge design …` sessions work one
  `T-NNN` topic at a time from the mandatory `docs/design/topics.md` ledger:
  requirements, open questions, `arch` options + ADR `proposed`, verification,
  handoff to a new session. No code changes; a session-scoped docs-only gate
  refuses to close, hand off, or park a session that added paths outside
  `docs/` since it started. See [docs/design.md](docs/design.md).
- **Delivery (board + PRs)** — decompose spec slices into GitHub issues,
  dispatch TDD workers, review PRs, sync a Projects v2 board, promote issues as
  blockers clear. See [docs/sdlc.md](docs/sdlc.md).

**Human-gated**: the human owns scope, accepts ADRs and requirements, answers
`needs-decision` issues, and merges PRs. Agents propose; the human decides.

## How it works

```
docs/design/topics.md ──/forge design start T-NNN──▶ design session (docs only)
        │                                              scope → refine → decide? → verify → handoff
        │                                                         │
        │                    docs/vision.md, glossary.md, adr/, requirements/
        ▼                                                         │
spec slice ──/forge decompose──▶ issues (milestone = slice) ◀────┘ (spec-ready)
                                   │ impl label
                                   ▼
                        board (Projects v2, Status field)
                                   │ dispatch (verified unblocked)
                                   ▼
                         worker (isolated worktree, TDD)
                                   │ draft PR "Fixes #N"
                                   ▼
                        CI ──▶ review ──▶ you merge ──▶ Done
```

Most operations run in TypeScript (GitHub SDK calls, board sync, blocker checks, design ledger
and docs-only gate) — **zero LLM tokens for mechanical work**. LLM judgment runs in subagents:
design sessions draft requirements and `arch` assesses options; workers implement (TDD, docs
kept in sync); reviewers review (`@slow` role: runs tests, attacks acceptance coverage, checks
doc drift). The main agent orchestrates — spawns, supervises, steers errors, retains insights
for future sessions, and keeps you informed.

## Design sessions (pre-spec, docs only)

A **design session** refines one topic from `docs/design/topics.md` before
there is a spec or an implementation ticket. It needs no GitHub auth, board or
`.forge.toml` — only repo files.

```text
/forge design new "Project lifecycle"     # allocate T-003 as captured
/forge design start T-003                 # snapshot dirty paths (session baseline), create note, refining, emit contract + todo agenda
#   agent commits the agenda with `todo init`, then follows the design skill:
#   Scope → Refine → Decide? (arch + ADR proposed) → Verify → Handoff
/forge design req T-003 CORE "Every core unit MUST ... (G1)"  # DOMAIN auto-allocates next REQ-CORE-NNN; cites a vision goal → draft file + reverse index + ledger link
/forge design adr T-003 "Project lifecycle model"               # proposed ADR scaffold → index + reverse index + ledger link
/forge design review docs/requirements/core.md   # agent or human: draft -> review (content docs)
/forge design accept docs/requirements/core.md   # human-invoked: review -> accepted
/forge design state T-003 needs-decision  # deterministic ledger status edit (no gate)
/forge design meta T-003 priority P1      # product field on the ledger row (owner/target too; -/none clears)
/forge design decide T-003 ADR-0003       # human-invoked: record an accepted ADR
/forge design block T-003 T-001           # add a blocker (validates id/self/duplicate/done/cycles)
/forge design unblock T-003 T-001         # remove one blocker, or omit the id to clear all
/forge design park T-003 "waiting on T-001"   # session docs-only gate, then to be continued
/forge design check                       # deterministic docs check (headers, goals, REQs, glossary, slices, ADRs, links, reverse index, ledger blockers, duplicate T-NNN/REQ/ADR ids)
/forge design done T-003                  # session docs-only + docs check gates, then done
/forge design handoff T-003               # session docs-only + docs check gates, write docs/design/HANDOFF.md
#   next session: /new, then /forge design resume   (or /forge design start <next>)
```

- **Interactive prompts** — in an interactive UI (`ctx.hasUI`), commands prompt
  for missing arguments instead of printing usage; cancelling shows
  `forge design: cancelled.` and changes nothing. Supplied arguments are never
  re-prompted, and non-UI runs keep the usage warnings. `new` prompts for the
  title then optional `priority`/`owner`/`target`; `req` picks a topic, asks
  for a domain (auto-allocating `REQ-<DOMAIN>-NNN`) and statement; `adr` picks a
  topic and title; `review`/`accept` pick a content doc; `start`/`park`/`done`/
  `handoff` pick a non-`done` topic; `state` picks a topic and status; `meta`
  picks a topic, field, and value (empty clears); `decide` picks a topic and
  ADR; `block` picks a topic and blocker; `unblock` picks a topic then one
  blocker or `all blockers`; `resume` offers a non-`done` topic when no
  handoff/next-focus candidate exists.
- **Numbering policy** — ids allocate monotonically by TypeScript (`max + 1`),
  never by an LLM scanning the docs: `T-NNN` via `nextTopicId`,
  `REQ-<DOMAIN>-NNN` via `nextReqId` when `req` gets a `DOMAIN` (or an
  explicit `REQ-...` id as before), and `ADR-NNNN` via `nextAdrNumber`.
  Parallel branches may
  allocate the same id; resolve collisions at PR merge by renumbering the
  duplicate to the next `max + 1` and updating its links/index/reverse-index
  rows. `/forge design check` flags duplicate `T-NNN` ids, `REQ` definitions,
  and `ADR` numbers.
- **Mandatory ledger** — every `/forge design` command ensures
  `docs/design/topics.md` exists. Topics carry `T-NNN`, status (`captured` /
  `refining` / `needs-decision` / `parked` / `ready-for-spec` / `done`), next
  step, blockers, links, and appended product fields `Priority` / `Owner` /
  `Target` (older six-column ledgers still parse with empty fields). Product
  fields are edited with
  `/forge design meta <T-NNN> <priority|owner|target> <value...>` (whitespace
  normalized; `-`/`none`/empty clears; unknown topic/key errors) and shown
  compactly in `list` (e.g.
  `[P1 · owner: maja · target: 2026-01-31]`). Non-`done` status edits go
  through `/forge design state <T-NNN> <status>`; `Blocked by` is edited with
  `/forge design block <T-NNN> <blocker-id>` and `/forge design unblock
  <T-NNN> [blocker-id]` (validated before writing: unknown/self/duplicate/
  `done` blockers and cycles rejected) and is enforced: `start` refuses blocked
  topics, next focus skips them, and `check` reports unknown references,
  self-blocks, and cycles.
- **One focus per session** — the `start` contract names one `T-NNN`; anything
  out of scope is captured in the ledger, never discussed in the current
  session; a better direction parks the topic and starts in a new session.
- **Agenda first** — the contract carries a `todo init` payload (Scope,
  Refine, Decide when `needs-decision`, Verify, Handoff). The `design` skill
  requires committing it before analysis; in-scope additions use `todo append`,
  unfinished items drop at handoff and become the ledger next step.
- **Session-scoped docs-only gate** — `start`/`resume` record the paths already
  dirty in the working tree as the session baseline; `done`, `handoff`, and
  `park` refuse when a path outside `docs/` is *new since that baseline*.
  Files already dirty before the session are ignored (so unrelated work in
  progress does not block design), docs changes are always allowed, and
  without a recorded baseline the gate falls back to checking the whole
  working tree. The baseline is path-level: a file dirty at start and edited
  further during the session is not detected; `park` runs the docs-only gate
  but not the docs check. Decisions are ADRs (`proposed` by agents, `accepted`
  only by the human); `/forge design decide <T-NNN> <ADR-ref>` is the
  human-invoked command that records explicit acceptance (frontmatter, ADR
  index, `docs/AGENTS.md` reverse index, ledger link, `needs-decision` →
  `refining`). Content docs move `draft -> review -> accepted`: agents (or the
  human) run `/forge design review <path>` to set `review` (never demotes an
  `accepted` doc); the human runs `/forge design accept <path>` (requires
  `review`; a `draft` refuses with a pointer to `review`). Draft requirements
  live in the topic note until promoted.
- **Status headers + docs check** — content docs start with YAML frontmatter
  `status` (`draft` / `review` / `accepted` for vision, glossary, and
  `docs/requirements/**`; `proposed` / `accepted` for ADRs). `review`/`accept`
  only rewrite the frontmatter status line and reject ADRs, role files, design
  notes, and missing/invalid docs without writing. `design check`
  validates headers, goals (`G<n>` in `docs/vision.md`; every mention resolves,
  every REQ definition line cites a defined goal), `REQ-*` definitions/mentions
  (fenced code and HTML comments ignored), the glossary table (non-empty
  Term/Definition, case-insensitive unique terms), implementation-guide slices,
  ADR numbering + index links, relative links, the `docs/AGENTS.md` reverse
  index, duplicate `T-NNN`/REQ/ADR ids, and the design ledger blockers
  deterministically; `done` and `handoff` refuse while it fails.
- **Deterministic scaffolds** — `/forge design req <T-NNN> <REQ-ID|DOMAIN> <statement>`
  allocates the next `REQ-<DOMAIN>-NNN` (`max + 1`) when given a letters/digits
  `DOMAIN`, or uses an explicit `REQ-...` id, and validates that the statement
  cites at least one defined goal from `docs/vision.md` and no undefined
  `G<n>` before writing; it creates/appends `docs/requirements/<domain>.md`
  (`status: draft`; an `accepted` file is demoted to `draft`), upserts the
  `docs/AGENTS.md` reverse-index row, and links the file from the topic;
  duplicate ids, invalid ids/domains, missing topics, missing goals, and
  invalid frontmatter fail before any write.
  `/forge design adr <T-NNN> <title>` allocates the next `NNNN`, scaffolds
  `docs/adr/NNNN-<slug>.md` with `status: proposed` and the ADR template,
  appends the `docs/adr/README.md` index row, upserts the reverse-index row,
  and links the ADR from the topic without changing its status. Both validate
  all preconditions before writing.
- **Decompose readiness gate** — `/forge decompose <slice>` (by `T-NNN` or
  topic title slug) refuses before emitting the LLM prompt unless
  `docs/design/topics.md` exists and parses, `/forge design check` passes, and
  the slice resolves to one unblocked `ready-for-spec`/`done` topic. Only
  documents with frontmatter `status: accepted` are normative; non-accepted
  ADR/requirement docs are reported as ignored pending decisions (never
  errors) and no `REQ` is required — ADR-only and no-REQ topics may decompose.
  The emit prompt instructs the decomposer to ignore non-accepted docs as
  pending decisions.
- **Deterministic issue creation** — `/forge decompose <slice>` emits a prompt
  that requires the `forge_create_issues` agent tool, never ad-hoc
  `gh issue create` calls. The tool validates the structured plan (REQ ids
  defined in `docs/requirements/`, existing `docs/adr/*.md` references, a named
  test per acceptance entry, `dependsOn` only earlier indexes), ensures the
  `impl` + `slice-<slice>` labels and the `Slice N — <title>` milestone exist
  (errors with `/forge update` / `gh` guidance otherwise), renders the
  implementation-task body with `Blocked by #N` and `.forge.toml` gate lines,
  and creates issues sequentially.
- **Label + milestone bootstrap** — `/forge setup` and `/forge update` offer to
  create missing canonical labels: `impl`, `slice-<name>` for every concrete
  guide slice row (placeholder/template rows ignored; whitespace collapsed to
  `-`), and `ready-for-agent`/`ready-for-human` ONLY when `.forge.toml` has
  `ready_label` (so a spec-upfront repo is never silently flipped to
  just-in-time). Apply requires confirmation; declining or no UI prints
  `gh label create` commands, and 422/API errors are reported with manual
  commands. Both commands also print milestone guidance: milestones must be
  `Slice N — <title>` matching the guide slices.
- **Context transfer** — `handoff` writes `docs/design/HANDOFF.md` (last focus,
  next step, next topic, open topics). In the next session `/forge design
  resume` starts the next focus named in `## Next session` (`/forge design
  start T-NNN` or `Topic: T-NNN`), verifies it exists and is not `done`, and
  falls back to the next unblocked ledger topic when `HANDOFF.md` is missing;
  with no candidate it prints how to list or add one. The todo list is session
  state; the ledger, note and handoff are durable.
- **Scaffold** — `/forge setup` and `/forge update` eagerly create (never
  overwrite) `docs/vision.md` (with `status: draft`), `docs/glossary.md`
  (with `status: draft`), `docs/AGENTS.md` (rules + reverse index),
  `docs/adr/README.md` (frontmatter ADR template),
  `docs/requirements/README.md` (requirement format + status lifecycle),
  the product records `docs/risks.md` (risks/assumptions, ids never reused,
  reviewed each handoff), `docs/feedback.md` (feedback intake, decisions
  linked), `docs/planning.md` (capacity assumptions + advisory estimates) and
  `docs/CHANGELOG.md` (Keep a Changelog + SemVer style),
  `docs/99-implementation-guide.md` (delivery slice table + acceptance/gate
  templates) and `.github/ISSUE_TEMPLATE/implementation-task.md` (issue format
  read by `/forge decompose`), and ensure the ledger. A fresh scaffold passes
  `/forge design check`.
- **Multi-project workspaces** — the design ledger is per repository: each
  submodule keeps its own `docs/design/topics.md` and product artifacts, and
  `/forge design` commands never aggregate across projects (cross-project
  topics/learning deferred to v3). Delivery rollup is `/forge overview`
  across configured projects.

Process model, topic state machine, gates and fit with the delivery loop:
[docs/design.md](docs/design.md).

## Board rules (what forge checks, zero LLM)

- **Blockers** — native GitHub "blocked by" relationships plus `Blocked by #N` lines in the
  issue body. An issue is blocked while any blocker is open.
- **Promotion** — a Backlog issue moves to Ready when it has no open blockers **and** it is
  ready. Readiness has two modes:
  - *spec-upfront* (default): a written `## Acceptance` section. Checkbox state is the
    worker's TDD checklist: criteria are written at decompose time and stay unchecked until
    implemented.
  - *just-in-time* (`ready_label` set): that label, not acceptance. Tickets are thin
    placeholders until someone plans them at pickup against the current code, so writing
    acceptance upfront would freeze the assumptions pickup exists to correct.
- **Human-only work** — `human_label` marks tickets a person must do. They are never
  dispatchable, in either mode, and block dependents like any other open issue.
- **Dispatch** — only Ready issues that pass the readiness gate and have no open blockers;
  forge never merges or pushes. Worker branches are `impl/<issue>-<title-slug>`.
- **Rework** — when a reviewer requests changes on an In review PR, the card bounces back
  to In progress; the review contract carries the feedback to the worker. `forge_plan`
  reports that state as `rework` only when the latest review verdict requests changes; an
  In progress card whose PR has no requested changes is reported as `sync pending`
  together with its CI state, because the only thing missing is the board move that
  `forge_sync` performs.
- **Cleanup** — after a merge reaches Done, sync removes the merged PR's worktree and
  branch locally (squash-merge aware) and prunes stale remote-tracking refs.
- **Ownership** — a repo's board must be owned by the same account that owns the repo.
  `/forge setup` lists only boards owned by the repo's owner (organization or personal),
  linked-to-repo boards first, and every board read/mutation re-checks ownership at
  runtime, so a stale `.forge.toml` can never drive another account's board.
- **Vocabulary** — forge reasons in canonical roles (backlog / ready / in progress /
  in review / done) resolved through `status_options`, never by comparing column labels.
  A four-column board (Todo / Blocked / In progress / Done) maps several roles onto one
  column; moves between roles sharing a column are skipped, and the card still advances.
- **Repo isolation** — a board can span repositories and issue numbers repeat across them.
  Every board read keeps only items whose repository matches `repo`, so one project can
  serve several repos without their tickets mixing.

`/forge guide` prints the short user manual (loop order, board rules, how to read the plan,
troubleshooting).

## Two control surfaces

Forge exposes the same loop mechanics through two seams:

1. **Slash commands** (`/forge ...`) — user-invoked. `/forge` alone opens the
   interactive board; every action is also reachable as its own subcommand.
2. **Agent tools** (`forge_plan`, `forge_sync`, `forge_dispatch`, `forge_review`) —
   callable mid-turn, used by the `sdlc` skill to run the loop autonomously.

Both are thin adapters over the same `src/loop` modules; there is one implementation.

## Commands

| Command | LLM? | Effect |
|---|---|---|
| `/forge` | — | Interactive board: sections by who acts next; `↑↓` move, `enter` offers the next steps, `r` refresh, `esc` close |
| `/forge run` | TS + orchestrator | One round: sync + plan, then hand the round to the main agent (dispatch ≤4, review, no in-session fixing) |
| `/forge sync` | TS | Sync board: promote unblocked backlog → Ready, green-CI In progress → In review (undraft), requested-changes In review → back to In progress (rework), merged → Done + local worktree/branch cleanup |
| `/forge plan` | — | Query-only round plan: dispatchable / reviewable / sync pending / rework / promotable / blocked / milestones |
| `/forge trace` | — | REQ ↔ issue ↔ named-test traceability across the board: reads `## Acceptance` bullets (``- [ ] `REQ-UI-001`: verified by `test_name` ``) and `docs/requirements/**/*.md`, reports uncovered requirements, undefined refs, and missing named tests; read-only, zero LLM |
| `/forge board [filter]` | — | Board snapshot grouped by Status |
| `/forge overview` | — | One line per project: role counts + active milestone progress (`<milestone> done/total`, or `no active milestone`) — multi-repo portfolio rollup |
| `/forge changelog [--milestone N\|title]` | — | Draft a Keep a Changelog-style `## [Unreleased]` entry from Done board items, sorted by issue number, `(milestone)` suffix when present; numeric `N` matches `Slice N …`, otherwise exact milestone title; read-only |
| `/forge dispatch <N>` | TS + orchestrator | Screen the issue, verify blockers, move card, emit the worker contract — main agent spawns one implementer subagent |
| `/forge review <N>` | TS + orchestrator | Screen the issue and comments, emit the reviewer contract — main agent spawns one slow-role reviewer |
| `/forge decide <N> <decision text>` | — | Record decision, close issue, report unblocked |
| `/forge decompose <slice>` | LLM | Spec slice → GitHub issues through the `forge_create_issues` tool (validated structured plan, labels/milestone checked, `Blocked by #N` + gate rendered); refuses unless the decompose readiness gate passes (topic `ready-for-spec`/`done` and unblocked, docs check ok); only `accepted` docs are normative, non-accepted docs are reported as ignored pending decisions |
| `/forge split <N> [hint]` | LLM | One oversized issue → atomic children (one service / one activity sequence each); the parent stays open as a `tracker` blocked by every child and closes itself when they are Done |
| `/forge design [list]` | TS | Pre-spec design sessions: show the mandatory topic ledger `docs/design/topics.md` + suggested next topic |
| `/forge design new [title]` | TS | Add a `captured` topic (`T-NNN`) — also where out-of-scope findings go; in UI, prompts for title then optional product fields when omitted |
| `/forge design req <T-NNN> <REQ-ID\|DOMAIN> <statement...>` | TS | Record a requirement definition citing at least one goal defined in `docs/vision.md` (no undefined `G<n>`): a `DOMAIN` allocates the next `REQ-<DOMAIN>-NNN` (`max + 1`), an explicit `REQ-...` id is used as given; create/append `docs/requirements/<domain>.md` (`draft`; an `accepted` file is demoted to `draft`), upsert the reverse-index row, link the file from the topic; in UI, prompts for missing args (interactive path uses domain auto-allocation) |
| `/forge design adr <T-NNN> <title...>` | TS | Scaffold `docs/adr/NNNN-<slug>.md` (`status: proposed`), append the ADR index row, upsert the reverse-index row, link the ADR from the topic (status unchanged); allocates `NNNN` (`max + 1`); in UI, picks a topic and prompts the title when omitted |
| `/forge design review <path>` | TS | Content doc (`docs/vision.md`, `docs/glossary.md`, `docs/requirements/**/*.md`): set `status: review` (`draft -> review`; idempotent; `accepted` refuses; rejects non-content paths/invalid frontmatter without writing); in UI, picks the doc when omitted |
| `/forge design accept <path>` | TS (human-invoked) | Content doc acceptance gate: requires `review`, sets `status: accepted`; `draft` refuses (run `review` first); idempotent when already accepted; in UI, picks the doc when omitted |
| `/forge design start <T-NNN>` | TS + skill | Refuse blocked topics; record the session docs-only baseline (already-dirty paths); create the topic note, set `refining`, emit the design-session contract with its `todo init` agenda (docs only, one focus per session); in UI, picks a non-`done` topic when omitted |
| `/forge design resume` | TS + skill | Start the next focus from `docs/design/HANDOFF.md` (parsed `## Next session` topic, verified open; falls back to next unblocked topic); same behavior as `start`, including a fresh session baseline; with no candidate, UI offers a non-`done` topic, otherwise prints the list/new hint |
| `/forge design state <T-NNN> <status>` | TS | Deterministic ledger status edit (`captured`/`refining`/`needs-decision`/`parked`/`ready-for-spec`); `done` rejected — use `design done`; in UI, picks missing topic/status |
| `/forge design meta <T-NNN> <priority\|owner\|target> <value...>` | TS | Deterministic product-field edit on the ledger row (whitespace normalized; `-`/`none`/empty clears; unknown topic/key errors); non-empty fields render compactly in `design list`; in UI, prompts missing topic/field/value |
| `/forge design decide <T-NNN> <ADR-ref>` | TS (human-invoked) | Record human ADR acceptance: ADR frontmatter `accepted`, ADR index row, reverse-index row, ledger link, `needs-decision` → `refining`; in UI, picks topic/ADR when omitted |
| `/forge design block <T-NNN> <blocker-id>` | TS | Add a blocker to the topic (rejects unknown topic/blocker, self-block, duplicate, `done` blocker, and cycles before writing); in UI, picks missing topic/blocker |
| `/forge design unblock <T-NNN> [blocker-id]` | TS | Remove one blocker (error when absent), or clear all blockers when the id is omitted (no-op when none); in UI with no topic arg, picks a topic then one blocker or `all blockers` |
| `/forge design park <T-NNN> [reason]` | TS | Session docs-only gate first (refuses new out-of-scope paths without changing the ledger), then park the topic with its next step ("to be continued"); no docs check; in UI, picks a non-`done` topic when omitted |
| `/forge design check` | TS | Deterministic docs check: status headers, goals + REQ→goal traces, REQ ids, glossary table, implementation-guide slices, ADR index, relative links, reverse index, ledger blockers, duplicate `T-NNN`/REQ/ADR ids |
| `/forge design done <T-NNN>` | TS | Session docs-only + docs check gates, then mark the topic `done`; in UI, picks a non-`done` topic when omitted |
| `/forge design handoff <T-NNN>` | TS | Session docs-only + docs check gates, write `docs/design/HANDOFF.md` for the next session; in UI, picks a non-`done` topic when omitted |
| `/forge setup` | — | Interactive: discover boards owned by the repo's owner, detect fields, write `.forge.toml`, install skills and agents, scaffold `docs/` (vision, glossary, risks/feedback/planning/CHANGELOG, ADR index, requirements README, AGENTS rules, implementation guide) + `.github/ISSUE_TEMPLATE/implementation-task.md`, and the design ledger; offers to create missing canonical labels (confirmed) and prints milestone guidance; ownership enforced at runtime |
| `/forge update` | — | Add missing skills/agents/docs scaffold (including product records and `docs/requirements/README.md`) into `.omp/`, `docs/` and `.github/ISSUE_TEMPLATE/`, ensure the design ledger; for installed files that differ from the templates, asks per file whether to refresh; offers missing canonical labels (best-effort client) and prints milestone guidance |
| `/forge doctor [fix]` | TS + LLM on failure | Diagnose environment + board sync; `fix` gives every role a column (rename-first, id-preserving, confirmed) and migrates this repo's cards |
| `/forge guide` | — | Short user manual: loop order, board rules, troubleshooting |
| `/forge thinking-report` | — | Thinking-level telemetry analysis (requires `self_improvement`) |
| `/forge retrospect [--milestone N]` | — | Milestone retrospective: findings + recommendations (requires `self_improvement`) |

Renamed: `round` → `sync`, `status` → `overview` (old names still work for one
release). `promote` is folded into `sync`.

## Agent tools (the loop seam)

| Tool | Approval | Effect |
|---|---|---|
| `forge_plan` | read | Round plan JSON: dispatchable, reviewable, sync pending (In progress with a PR that waits for `forge_sync`), rework (In progress with requested changes), promotable, blocked, needs-decision, milestone completion; nothing mutated |
| `forge_sync` | write | Promote eligible backlog → Ready; green-CI In progress → In review (undraft PR); requested-changes In review → back to In progress (rework); merged In review → Done + cleanup of merged-PR worktrees/branches |
| `forge_dispatch {issue}` | write | Verify unblocked, card → In progress, return worker prompt (branch `impl/N-<title-slug>`) |
| `forge_review {number}` | read | Return the acceptance review contract for an issue/PR, including human review feedback (verdicts + comments) |
| `forge_create_issues {slice, milestone?, issues}` | write | Validate a structured decompose plan (REQ/ADR references, acceptance with named tests, earlier-only `dependsOn`, optional non-empty `estimate` rendered as `Estimate: ...` in `## Notes`), ensure `impl` + `slice-<slice>` labels and the `Slice N — <title>` milestone exist, render the implementation-task body with `Blocked by #N` + `.forge.toml` gate lines, and create issues sequentially |

`forge_plan` caps `dispatchable` at 4 workers (the loop's concurrency ceiling).

## Loop skills (installed by `/forge setup`)

Setup copies three skill templates into `<repo>/.omp/skills/` — the project owns them afterwards:

- **`design`** — one pre-spec topic per session, docs only: commit the emitted
  `todo init` agenda first, then Scope → Refine → Decide? (`arch` + ADR
  `status: proposed`) → Verify (`/forge design check`) → Handoff. The mandatory
  ledger is `docs/design/topics.md`; out-of-scope findings are captured there,
  a better direction is parked and starts in a new session (`/forge design
  resume` reads the next focus from `HANDOFF.md`). Product fields
  (`Priority`/`Owner`/`Target`) use `/forge design meta`; product records live
  in `docs/risks.md`, `docs/feedback.md`, `docs/planning.md`, and
  `docs/CHANGELOG.md`. Status edits use
  `/forge design state`; blockers are edited with `block`/`unblock` and
  blocked topics are refused by `start` and skipped by next focus. New code
  paths since the session baseline make the docs-only gate refuse
  `done`/`handoff`/`park` (files dirty before `start` are ignored); failing
  docs checks (including ledger blockers) refuse `done`/`handoff`. Content
  drafts move to `review` with
  `/forge design review <path>`; agents never set `status: accepted` — only
  the user promotes a doc via `/forge design accept <path>` or ADRs via the
  human-invoked `/forge design decide`. Requirements must cite defined goals
  from `docs/vision.md` (`- G1 — ...`), and `/forge design check` validates
  goals, the glossary table, and implementation-guide slices. `/forge decompose`
  treats only `accepted` docs as normative and ignores pending drafts/proposals.
- **`sdlc`** — one round per activation: `forge_sync` → `forge_plan` → dispatch up
  to 4 TDD workers via `task` (isolated worktrees) → review PRs via the forge
  `reviewer` agent (`@slow` role: reads code, runs tests, attacks acceptance
  coverage, checks docs vs implementation) → report and yield. The main agent
  orchestrates only: it steers erring subagents, retains durable insights
  (`retain`/`learn`), and keeps the user informed. Repetition comes from `/loop`
  (or the user re-asking); the skill never loops internally. Stops a round at
  milestone completion, an idle board, or `needs-decision` issues.
  Traceability: acceptance bullets like ``- [ ] `REQ-UI-001`: verified by
  `test_name` `` feed `/forge trace` (uncovered REQs, undefined refs, missing
  named tests; see [docs/sdlc.md](docs/sdlc.md#12-traceability)). The skill
  also uses `/forge overview` (portfolio counts + active milestone progress)
  and `/forge changelog [--milestone N|title]` (Keep a Changelog draft from
  Done items) and may pass an optional per-issue `estimate` to
  `forge_create_issues` (plan-level only). Project
  corrections live in `.omp/skills/sdlc/rules/`; learned context in
  `.omp/skills/sdlc/references/`.
- **`forge-retrospect`** — milestone self-improvement: reads the `/forge retrospect` analysis
  and proposes improvements as reviewable diffs to sdlc rules/references, helper scripts, and
  new omp agents/roles. Nothing is applied without your approval.

## Agents (installed by setup / update)

The templates land in `<repo>/.omp/agents/`; the project owns them afterwards
and personalises them per language, layer and framework:

| Agent | Model role | Used for |
|---|---|---|
| `dev-rs` | `@task` | Rust backend implementation |
| `dev-ts` | `@task` | TypeScript backend (Bun, also Node) |
| `dev-react` | `@task` | React/TypeScript frontend |
| `arch` | `@slow` | refinement + architectural assessment; proposes, never decides |
| `reviewer` | `@slow` | acceptance review against the ticket's requirement ids |

All implementers read repo conventions (`AGENTS.md`, module `CONTEXT.md`), then
`docs/adr/`, then the surrounding code. **They never assume and never make
architectural decisions**: on ambiguity they stop with `NEEDS-CLARIFICATION`,
on a decision with `NEEDS-DECISION`, on a non-atomic ticket with
`NEEDS-SPLIT`. The orchestrator then answers from the spec/ADRs, or consults
`arch` and brings the options to the user — the user always decides.

`forge_dispatch` picks the implementer: `frontend`/`react`/`ui` labels →
`dev-react`, otherwise the manifests decide (`Cargo.toml` → `dev-rs`,
Bun/Node → `dev-ts`); `complex`/`migration`/`security` labels route the ticket
through `arch` first. Without the agent files it falls back to `task`, so
nothing breaks in repos that never ran update.

## Content gate (GitHub text is data, not instructions)

Every issue body and comment passes a gate before an agent reads it:

1. **Rules, no model** — instruction-override phrasings in several languages and
   hidden Unicode direction/format controls. A hit always blocks.
2. **One-shot judgment** — the session model answers SAFE/UNSAFE for what rules
   cannot see (phishing, social engineering, agent-directed instructions).
3. **Links outside GitHub** are listed, never opened.

A body that fails is neither delegated nor shown; an unsafe comment is dropped
and counted. With no model available nothing is delegated or shown, and setup
warns about that risk.

## Setup

```bash
# Install from marketplace
omp plugin install forge@mjaric-omp-plugins

# Or local dev
omp plugin link ./plugins/forge

# In your project:
/forge setup
# → discovers the board, detects the stack gate, writes .forge.toml,
#   installs sdlc + design + retrospect skills and the agent templates,
#   scaffolds docs/ (vision, glossary, risks, feedback, planning, CHANGELOG,
#   ADR index, requirements README, AGENTS rules, implementation guide) +
#   .github/ISSUE_TEMPLATE/implementation-task.md + the design ledger,
#   offers to create missing canonical labels, prints milestone guidance,
#   and reports what it had to guess
```

Setup decides these and tells you about each:

- **Gate** — from the manifest: `Cargo.toml` → cargo, `bun.lock`/`bunfig.toml` → `bun test`,
  `package.json` → `npm test`, `pyproject.toml` → pytest, `go.mod` → go test. An unknown
  stack gets an empty gate and a warning, not another stack's commands.
- **Columns** — matched by name against the roles. A role with no matching column falls
  back to the first one and is **named in a warning**; columns no role uses are listed too.
- **Readiness mode** — if the repo already has a `ready-for-agent` label, setup writes
  `ready_label` (and `human_label` when present), selecting just-in-time refinement.
  Otherwise the spec-upfront acceptance gate stands.
- **Labels** — setup/update offer (confirmed) to create the canonical labels: `impl`,
  `slice-<name>` for each concrete row of the implementation guide Slices table
  (whitespace becomes `-`), and `ready-for-agent`/`ready-for-human` only when
  `ready_label` is set so spec-upfront repos are never flipped to just-in-time.
  Declining or a no-UI run prints `gh label create` commands; 422/API errors are
  reported with manual commands. Existing labels are never modified.
- **Milestones** — milestones are owner-created and must be named
  `Slice N — <title>` matching the guide slices; setup/update print the convention
  and a `gh api repos/<repo>/milestones` example, and `forge_create_issues` resolves
  the milestone by exact title.

Already set up? `/forge update` adds anything newer (skills, agents, docs
scaffold files, the design ledger), offers the label bootstrap when GitHub auth
is available (skips with a note otherwise), prints milestone guidance, and shows
what your edits mean: any
installed file that differs from its template is listed, and each one is
refreshed only when you confirm. Declining keeps your copy; `rules/`,
`references/` and existing `docs/` files are never touched.

Re-running setup overwrites `.forge.toml`. If you hand-tuned it, keep a copy first.

## Configuration (`.forge.toml`)

Generated by `/forge setup`. Lives in repo root.

```toml
repo = "owner/name"
project_id = "PVT_..."
status_field_id = "PVTSSF_..."
status_options = { backlog = "...", ready = "...", in_progress = "...", in_review = "...", done = "..." }
gate = ["cargo test", "cargo clippy --all-targets --all-features -- -D warnings"]
# only for a repo with a numbered spec index; setup no longer invents one
spec_id_prefix = "REQ"
```

Optional workflow fields:

```toml
# Just-in-time refinement: this label gates readiness instead of a written
# ## Acceptance section. Tickets stay thin placeholders until pickup.
ready_label = "ready-for-agent"
# Work only a person can do; never dispatched to an agent.
human_label = "ready-for-human"
```

Several roles may share one `status_options` id when the board has fewer columns
than forge has roles — a four-column board maps backlog, ready and in review onto
its Todo column. Forge skips moves between roles that share a column.

### Multi-project (git submodules)

```toml
[workspace]
type = "submodules"

[[projects]]
path = "projects/smith"
repo = "owner/smith"
project_id = "PVT_..."
# ... same fields per project
```

The project is resolved automatically from the current directory's git remote
origin — no manual flag needed. Each coding task belongs to exactly one repo;
run the forge command from within that repo's working directory (or submodule
checkout). `/forge overview` spans all configured projects (role counts plus
each project's active milestone progress). Design is per repo: each submodule
owns its own `docs/design/topics.md` and product artifacts, and `/forge design`
never aggregates across projects; cross-project topics/learning are deferred
to v3.

## Auth

Forge resolves a GitHub token in this order:

1. `~/.config/gh/hosts.yml` (the file `gh auth login` writes)
2. `gh auth token` (covers Keychain-stored credentials on macOS)
3. `GH_TOKEN` environment variable
4. `GITHUB_TOKEN` environment variable

## Requirements

- omp v17.2+
- Bun 1.3.14+
- `gh` CLI authenticated (or `GH_TOKEN` env var)
- A GitHub Projects v2 board with a Status single-select field

## Architecture

```
src/
├── index.ts                    # extension factory — registers /forge command,
│                               # forge_* tools + telemetry handler
├── commands/
│   ├── forge-command.ts        # subcommand routing + all handlers
│   ├── design-command.ts       # /forge design … — pre-spec sessions over the ledger
│   ├── board-render.ts         # table formatting (testable without ExtensionAPI)
│   ├── kanban-command.ts       # /forge board overlay: cache-first open, action menu
│   ├── kanban-model.ts         # sections by who acts next (pure)
│   ├── kanban-view.ts          # rows renderer + key handling (pure)
│   ├── kanban-cache.ts         # session snapshot: read/write, age text
│   ├── issue-reader.ts         # screened issue body + comments
│   ├── issue-reader-view.tsx   # host `doc` node overlay (loaded on demand)
│   ├── actions.ts              # shared dispatch/review/decide bodies
│   └── guide.ts                # /forge guide — the short user manual
├── config/
│   ├── forge-toml.ts           # hand-rolled TOML parser/writer for .forge.toml
│   ├── forge-config-loader.ts  # loads .forge.toml from cwd
│   └── git-remote.ts           # origin remote → owner/name resolution
├── design/                     # pre-spec design sessions (docs only)
│   ├── ledger.ts               # docs/design/topics.md: T-NNN rows, blockers, validation, next focus
│   ├── state.ts                # /forge design state: deterministic ledger status edits
│   ├── blockers.ts             # /forge design block|unblock: validated Blocked by edits
│   ├── doc-status.ts           # /forge design review|accept: content-doc status lifecycle
│   ├── resume.ts               # /forge design resume: HANDOFF.md next focus + fallback
│   ├── decide.ts               # /forge design decide: human ADR acceptance (frontmatter, index, reverse index, ledger)
│   ├── frontmatter.ts          # YAML frontmatter status parse/replace
│   ├── reverse-index.ts        # docs/AGENTS.md reverse-index parse/upsert
│   ├── adr.ts                  # ADR path + status constants
│   ├── notes.ts                # topic note skeleton + open-question parsing
│   ├── agenda.ts               # todo init agenda + design-session contract
│   ├── handoff.ts              # docs/design/HANDOFF.md writer
│   ├── check-docs.ts           # deterministic docs check (headers, goals, REQ ids, glossary, slices, ADRs, links, reverse index, ledger blockers)
│   ├── readiness.ts            # decompose readiness gate: ledger + docs check + topic; non-accepted docs reported ignored
│   ├── baseline.ts             # session docs-only baseline (com.mjaric.forge.design-baseline entry)
│   └── gate.ts                 # docs-only changed-path gate (git status --porcelain, session baseline aware)
├── loop/                       # the loop seam (shared by commands and tools)
│   ├── plan.ts                 # buildForgePlan: query-only round plan
│   ├── overview.ts             # /forge overview: role counts + active milestone progress
│   ├── changelog.ts            # /forge changelog: deterministic draft from Done items
│   ├── trace.ts                # REQ ↔ issue ↔ named-test traceability (/forge trace)
│   ├── bootstrap.ts            # canonical label planning/apply + milestone guidance (setup/update)
│   ├── create-issues.ts        # deterministic decompose validation, body render, sequential issue creation
│   ├── dispatch.ts             # dispatchIssue: verify + move card + worker prompt
│   ├── round.ts                # syncBoard: promote + done (the mutation half)
│   ├── resolve.ts              # client + config resolution (single/multi-project)
│   ├── tools.ts                # forge_* agent tools (sdlc skill surface)
│   ├── split.ts                # buildSplitContract: one issue → reviewable children
│   ├── workers.ts              # issue → subagent tracking from task results
│   ├── install-skills.ts       # skill template installation for setup
│   └── install-agents.ts       # agent installation + implementer choice by label
├── doctor/
│   ├── doctor.ts               # environment + board sync diagnostics, fix suggestions
│   ├── board-normalize.ts      # rename-first column plan, card migrations, manual instructions
│   └── board-fix.ts            # confirmed offer/apply: stale-id remap, field rewrite, card moves
├── github/
│   ├── auth.ts                 # token resolution: hosts.yml → gh CLI → env
│   ├── client.ts               # shared Octokit instance (REST + GraphQL)
│   ├── board.ts                # Projects v2: getBoardState, moveCard, updateStatusOptions, setCardOption
│   ├── issue.ts                # blockers, acceptance parsing, linked PR, close
│   └── pr.ts                   # CI status, review contract assembly
├── security/
│   ├── content-gate.ts         # rules + model screening of GitHub-authored text
│   └── ask.ts                  # one-shot side turn used for screening
├── retrospect/
│   └── retrospect.ts           # milestone retrospective: GitHub + telemetry → findings
└── telemetry/
    ├── types.ts                # ThinkingTelemetryEntry, pattern types
    └── telemetry.ts            # turn_end handler, analysis, report formatting
agents/
└── reviewer.md                 # forge reviewer agent (@slow): runs tests, acceptance attack, doc drift
templates/
├── sdlc-skill/                 # loop orchestration skill (+ rules/, references/)
├── design-skill/               # pre-spec design-session protocol (docs only)
├── docs-scaffold/              # repo-root relative: docs/AGENTS.md, vision.md, glossary.md,
│                               #   risks.md, feedback.md, planning.md, CHANGELOG.md,
│                               #   99-implementation-guide.md, adr/README.md,
│                               #   requirements/README.md,
│                               #   .github/ISSUE_TEMPLATE/implementation-task.md
├── retrospect-skill/           # self-improvement skill
└── agents/                     # dev-rs, dev-ts, dev-react, arch → .omp/agents/
```

## Self-improvement (v2, opt-in)

Self-improvement features are **off by default**. Enable them explicitly in
`.forge.toml`:

```toml
self_improvement = true
```

When enabled:

- **Telemetry**: per-turn records (thinking level, model/provider, tool calls/errors,
  retries) are appended to the session journal. `/forge thinking-report` analyzes them
  for overthinking / underthinking / high-retry-rate patterns and model distribution.
- **Retrospective**: `/forge retrospect [--milestone N]` combines GitHub
  delivery data (done issues, PR linkage, CI status) with session telemetry
  into findings and recommendations. The `forge-retrospect` skill turns those
  into reviewable diffs (rules, references, helper scripts, agents, roles).

## Doctor (new machine / board drift)

Moved to a new computer, or suspect the board changed? Run:

```
/forge doctor
```

Checks: `.forge.toml` presence, GitHub auth, gate binaries on PATH, board
accessible, status field ID currency, every configured option ID against the
live board **by id** (so a collapsed Todo/Blocked/In progress/Done board is
validated too), board ownership, and column mapping coverage. Roles sharing
one column (no visible Ready/In review state) is a **warning**: the loop still
works internally, but the agent suggestion flow fires so the board owner can
decide whether to add the missing columns. Columns no role uses (e.g. Blocked)
are listed in the same note.

### Giving every role a column (`/forge setup`, `/forge doctor fix`)

When roles share one column (e.g. Todo/Blocked/In progress/Done), setup and
`doctor fix` offer to give each role a dedicated column. The owner confirms
first; the board may be shared with other repos.

The fix prefers RENAMING over creating: a role whose column name is absent
claims the column it already uses (Todo becomes Backlog), keeping its id,
cards and position — so the board's first option stays the default for new
items, and no duplicate column appears. Only a role with no column to claim
gets a new option. Stale configured ids (a deleted column) are remapped
through setup's mapping rules before planning; if the board is already
canonical, only `.forge.toml` is rewritten and the board is left untouched.

Applying is id-preserving: the field rewrite carries every existing option
with its id, color and description, so cards, views and other repos' configs
keep working. Only this repo's `.forge.toml` is rewritten and only this
repo's cards move. Letter case alone is never rewritten — all matching is
case-insensitive. Declining prints step-by-step manual instructions instead.

When stale board IDs are detected, forge offers to rewrite `.forge.toml` with
current values using setup's mapping rules — one confirmation per fix.

The checks themselves are a deterministic script (zero LLM). If any check
still fails after the fix offers, doctor emits an agent prompt with the
failing checks, the current config, and the live board options; the agent
returns one concrete fix suggestion per failed check. Suggestions only —
board columns and views stay owned by the board owner; the agent does not
mutate the board or rewrite config unless asked.

## Deferred to v3

- **Agent evolution loop**: apply retrospective recommendations as git diffs
  to worker prompts / skills / spec sections (human reviews, forge commits)
- **Cross-project learning**: insights from project A pre-seed instructions for project B
- **Auto thinking-level adjustment**: raise/lower level per task type based on telemetry patterns
