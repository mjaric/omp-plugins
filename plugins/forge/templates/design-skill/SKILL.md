---
name: design
description: "Forge design session — refine ONE design topic (T-NNN) from the docs/design ledger: requirements, options, ADR drafts, verification and handoff. Docs only, never code."
---

# Design session

A **design session** refines **one** topic from `docs/design/topics.md` before
the work becomes a spec or an implementation ticket. `/forge design start
T-NNN` emits the session contract with this topic and the agenda; this skill is
the protocol you follow.

## Paradigm — a living spec (agile, not waterfall)

Design and implementation are intersecting loops, not phases. A spec records
current understanding; it is never a frozen contract:

- **Refine, do not freeze.** A requirement keeps its id and gets sharper as
  design and implementation teach us more. Rewording goes through the same
  human gate (`review` -> user `accept`); never renumber, never delete history
  silently — mark a superseded requirement and point at its replacement.
- **Tolerate open detail.** A topic decides what it must and may leave the
  rest genuinely open ("for now"). Do not stall a session demanding an
  exhaustive definition, and do not invent structure the decision at hand does
  not need; the model grows in later topics (e.g. a project is a repository
  today, and later also references an issue tracker).
- **The user is the verifier.** The user tries what shipped and reports what
  does not work — a UX flow, a field, a whole feature such as "New Project".
  Dropping a feature on that feedback is a legitimate design outcome, not a
  failure: capture it, refine the requirements/ADR, record the supersession,
  and let tickets follow.
- **Feed implementation back.** A review finding, an escalation, or a wrong
  assumption found while coding returns to refinement as a new or reopened
  topic; only the docs change there, the code follows in tickets.

**You never write code in this session.** Allowed writes: files under `docs/`
only. Anything else is out of scope. The docs-only gate is **session-scoped**:
`/forge design start`/`resume` records the paths already dirty in the working
tree as the session baseline; `/forge design done`, `handoff`, and `park`
refuse when a path outside `docs/` is *new since that baseline*. Files that
were already dirty before the session started are ignored (so unrelated code
work in progress does not block you), and docs changes are always allowed.
Without a recorded baseline the gate falls back to the whole working tree. The
baseline is path-level: a file already dirty at start and edited further
during the session is not detected — still never touch code.

## Mandatory ledger

`docs/design/topics.md` is the single register of design topics. Read it first
in every session; every command ensures it exists (`/forge design` creates it
when missing). Never work a topic that is not in the ledger, never finish
without updating its row (status, next step, links).

**One focus per session.** If you notice something outside the current topic,
do not discuss it: capture it with `/forge design new "<title>"` (status
`captured`) and continue. If a better direction emerges and replaces the
current focus, capture it, park the current topic (`/forge design park`), and
stop — the new focus starts in a **new session**. Never mix two topics in one
session.

**Blockers are enforced and managed by command.** A topic with unresolved
`Blocked by` entries (a referenced topic that is not `done`, or a missing
reference) is refused by `/forge design start` and skipped by the suggested
next (`nextFocus`). Add a blocker with
`/forge design block <T-NNN> <blocker-id>` and remove one with
`/forge design unblock <T-NNN> <blocker-id>` (or clear all with
`/forge design unblock <T-NNN>`) instead of hand-editing the ledger. The
commands reject unknown topics/blockers, self-blocks, duplicates, `done`
blockers, and cycles before writing. Resolve blockers first: complete each
blocker with `/forge design done <T-NNN>` or unblock it. `/forge design check`
reports unknown blocker ids, self-blocks, and cycles.

**Status edits go through the command.** Change a ledger row's status with
`/forge design state <T-NNN> <status>` (`captured`, `refining`,
`needs-decision`, `parked`, `ready-for-spec`) instead of hand-editing the
table. `done` is reserved for `/forge design done` (it runs the gates).

**Product fields go through the command too.** The ledger rows also carry
`Priority`, `Owner`, and `Target` (product-management fields). Set them with
`/forge design meta <T-NNN> <priority|owner|target> <value...>`; `-`, `none`,
or an empty value clears the field. `list` shows non-empty fields compactly
on each topic line (for example `[P1 · owner: maja · target: 2026-01-31]`).

**Product artifacts live alongside the spec.** Keep product records in
`docs/risks.md` (risks `R<n>` / assumptions `A<n>`; ids are never reused and
every open row is reviewed at each handoff), `docs/feedback.md` (feedback
intake with decisions linked to an ADR, requirement id, or topic),
`docs/planning.md` (capacity assumptions and advisory slice estimates — forge
does not enforce them), and `docs/CHANGELOG.md` (Keep a Changelog + SemVer
style; `/forge changelog` drafts Done items for the next entry). These files
are scaffolded by `/forge setup`/`/forge update`; keep their cross-references
as relative Markdown links and in sync with the ledger.

## The agenda (`todo` tool) comes first

The contract carries a `todo init` payload. **Before any analysis, commit it
with the `todo` tool** — the agenda structures the conversation and is visible
in the HUD:

```json
{"op":"init","list":[{"phase":"Scope","items":["..."]}, ...]}
```

Phases: `Scope` → `Refine` → `Decide` (only when the ledger status is
`needs-decision`) → `Verify` → `Handoff`.

- `todo start` the item you are working on; `todo done` it when the outcome is
  in the docs. One `in_progress` item at a time is enforced by the harness.
- New **in-scope** agenda items are appended with `todo append` (exact task
  content, no duplicates). Out-of-scope items are **never** appended to the
  todo — they go to the ledger instead.
- The agenda is per-session execution state; it does not survive `/new`. The
  ledger, the topic note and `docs/design/HANDOFF.md` are the durable state.
- Subagents do not inherit the todo list: the `Decide` item stays in this
  session and closes when the `arch` result is integrated.

## Phases

### 1. Scope

Read `docs/AGENTS.md` (project rules for `docs/`), `docs/vision.md`
(goals `G<n>`, non-goals), `docs/glossary.md`, the topic note, and every ADR /
REQ the topic links. Goals are defined as bullet lines `- G1 — <text>` (bold
or `###` headings are also recognized); every `G<n>` mention must resolve to
a defined goal. State the focus in one line: the topic id, its question, and
which goals it serves. If the topic expands the frame (new goal), stop and
ask — do not silently widen scope.

### 2. Refine

- Draft requirement statements in the normative form:
  `` `[REQ-<DOMAIN>-NNN]` Every … MUST … (G<n>) `` (RFC 2119 keywords). Every
  requirement MUST cite at least one goal id defined in `docs/vision.md`
  (e.g. `(G1)`) and must not cite an undefined `G<n>`. Record each definition
  with `/forge design req <T-NNN> <REQ-ID|DOMAIN> "<statement>"`: pass a
  `DOMAIN` (letters/digits, e.g. `UI`) to auto-allocate the next
  `REQ-<DOMAIN>-NNN`, or an explicit `REQ-...` id when one must be named. It
  validates the statement's goal citations against `docs/vision.md` before
  writing, creates/appends `docs/requirements/<domain>.md` (`status: draft`;
  an `accepted` file is demoted to `draft`), upserts the `docs/AGENTS.md`
  reverse-index row, and adds the file link to the topic. Each id has one
  definition site under `docs/requirements/`, a named verification, and one
  row in the reverse index.
- **Numbering is monotonic and script-decidable.** Allocate ids with the
  command, never by scanning the docs yourself: `T-NNN` (`design new`),
  `REQ-<DOMAIN>-NNN` (`design req <T-NNN> <DOMAIN> ...`, `max + 1` across
  defined ids for the domain; `REQ-UI-001a` counts as base `001`), and
  `ADR-NNNN` (`design adr`, `max + 1`) are computed in TypeScript. Never
  renumber existing ids during a session. Parallel branches can allocate the
  same id; conflicts are resolved at PR merge by renumbering the duplicate to
  the next `max + 1` and updating its links/index/reverse-index rows.
  `/forge design check` flags duplicate `T-NNN` ids, `REQ` definitions, and
  `ADR` numbers.
- Content docs carry a YAML frontmatter status header: `status: draft` or
  `status: review` for `docs/vision.md`, `docs/glossary.md`, and
  `docs/requirements/**/*.md`; ADRs use `status: proposed`. Never set
  `accepted` — only the user promotes a doc.
- **Document review lifecycle.** Content docs move `draft -> review ->
  accepted`. When a draft is complete, run `/forge design review <path>` to
  set it to `review` (it refuses to demote an `accepted` doc). The human then
  runs `/forge design accept <path>` (requires `review`; a `draft` refuses
  with a pointer to `review`). ADRs are separate: `proposed` -> accepted via
  the human-invoked `/forge design decide <T-NNN> <ADR-ref>`. Never run
  `accept` or `decide` on your own initiative.
- Answer the open questions from the topic note, citing the source you used
  (vision goal, ADR, existing REQ, repo code, or an explicit user statement).
  Mark anything new as a proposal until the user approves it.
- Record terms in `docs/glossary.md` (one term = one definition). The table
  (`Term | Definition | Avoid`) is validated: Term and Definition must be
  non-empty and terms must be unique case-insensitively.
- Write findings into the topic note (`## Requirements (draft)`,
  `## Open questions`, `## Decisions`, `## Out of scope / parked`). Promoted
  content goes to `docs/requirements/` only when the user approves it.
- Anything out of scope → a `captured` row in `docs/design/topics.md`.

### 3. Decide (only when needed)

A choice that constrains architecture, boundaries, naming, or a public shape
needs a decision, not a guess:

1. Mark the topic `needs-decision` with
   `/forge design state <T-NNN> needs-decision`.
2. Spawn ONE `arch` subagent with the precise question, the requirements/ADRs
   it touches, and the constraints. It returns 2–3 options with consequences,
   invariants, cost, risk, and an ADR draft (`status: proposed`). Scaffold the
   ADR first with `/forge design adr <T-NNN> <title>` — it allocates `NNNN`,
   writes `docs/adr/NNNN-kebab-slug.md` (frontmatter `status: proposed`),
   appends the `docs/adr/README.md` index row, upserts the `docs/AGENTS.md`
   reverse-index row, and links it from the topic (topic status unchanged).
   The `arch` subagent fills Context, Options, Decision, Consequences, and
   Supersedes / Superseded by; the human accepts via `/forge design decide`.
3. Present the options to the user. **Only the user accepts.** Never mark an
   ADR `accepted` yourself, never decide for the user, and never run
   `/forge design decide` on your own.
4. On the user's explicit acceptance, run
   `/forge design decide <T-NNN> <ADR-ref>` (e.g. `ADR-NNNN`). It records the
   human acceptance deterministically: ADR frontmatter `status: accepted`,
   the `docs/adr/README.md` index row, the `ADR-NNNN` row in the
   `docs/AGENTS.md` reverse index, the ADR path in the ledger `links`, and a
   `needs-decision` status back to `refining`. It is human-invoked; the agent
   only asks for it after human approval.
5. When requirements and ADRs are settled, move the topic with
   `/forge design state <T-NNN> ready-for-spec`.

### 4. Verify

Before closing, check every exit criterion and say which ones hold:

1. **Scope** — every claim maps to a defined `G<n>` goal or a non-goal; no
   silent frame expansion; goals follow the `- G1 — <text>` format and every
   `G<n>` mention resolves.
2. **Requirements** — each new/updated `REQ-*` has the normative form, one
   definition site under `docs/requirements/`, a verifiable statement citing
   at least one defined goal id, and no cited id is undefined.
3. **Decisions** — every architecture/naming/public-shape choice has an
   accepted or proposed ADR with alternatives and reasons; every ADR file is
   linked from `docs/adr/README.md`.
4. **Terms** — every term used in the changed docs exists in
   `docs/glossary.md` (or was added) and the glossary table has non-empty
   Term/Definition cells with case-insensitively unique terms.
5. **Docs** — doc status headers are valid (`draft`/`review`/`accepted`;
   ADRs `proposed`/`accepted`), cross-references resolve, `docs/AGENTS.md`
   stays accurate, the reverse index lists every defined REQ and ADR with an
   existing definition path, and concrete `docs/99-implementation-guide.md`
   slice rows name an existing `T-NNN`, non-empty scope/gate, and defined REQs.
6. **Ledger** — the topic row has the correct status, next step, links, and
   product fields (priority, owner, target) when known.
7. **Allowed paths** — only design docs changed: no *new* path outside `docs/`
   since the session baseline (`crates/`, `Cargo.toml`, `scripts/`, etc.).
   Paths already dirty at `start`/`resume` are ignored; without a baseline the
   whole working tree is checked. The gate is path-level only — a pre-dirty
   file edited further is not caught, so never edit code anyway.
8. **Docs check** — run `/forge design check`; every check must pass
   (deterministic: status headers, goals and REQ→goal traces, REQ ids,
   glossary table, implementation-guide slices, ADR index, relative links,
   reverse index, ledger blockers).

If a criterion does not hold, go back to Refine (or park with the exact gap as
`next_step`). If the topic is not finished in this session, park it:
`/forge design park <T-NNN> <next step>`.

### 5. Handoff

1. Close the agenda honestly: `todo done` everything finished, `todo drop` the
   rest — unfinished work becomes the ledger `next_step`, not a dangling todo.
2. Fill the note's `## Handoff` section: settled facts with links, open
   questions, next step.
3. Close the topic:
   - `/forge design done <T-NNN>` — exit criteria hold; or
   - `/forge design park <T-NNN> <reason>` — to be continued. `park` runs the
     session docs-only gate (refuses new out-of-scope paths without changing
     the ledger) but not the docs check.
4. `/forge design handoff <T-NNN>` — writes `docs/design/HANDOFF.md` with the
   next focus and the open-topic table. The session docs-only gate and docs
   check run first.
5. End this session. In a **new session** (`/new`), start the next topic with
   `/forge design resume` (reads the next focus from `docs/design/HANDOFF.md`,
   falling back to the next unblocked ledger topic) or
   `/forge design start <T-NNN>`. Never start a second topic here, even if the
   new one looks better.

Delivery handoff (next step): the delivery loop consumes a topic with
`/forge decompose <T-NNN>` (or the topic title slug) only once the topic is
`ready-for-spec` or `done`, it is unblocked, and `/forge design check` passes.
Only documents with frontmatter `status: accepted` are normative for the
slice; `draft`/`review`/`proposed` documents (including proposed ADRs) are
pending decisions and are ignored (reported as informational), and no REQ or
ADR is required — ADR-only or no-REQ topics may decompose. Otherwise
`/forge decompose` refuses without emitting a prompt. `spec_index` stays
`docs/AGENTS.md`. The delivery inputs are the slice row in
`docs/99-implementation-guide.md` and the issue format
`.github/ISSUE_TEMPLATE/implementation-task.md` (both scaffolded by `/forge
setup`/`/forge update`); make sure the slice row names the topic, scope and
gate before decomposing. When decomposing, the `forge_create_issues` plan
accepts an optional per-issue `estimate` (plan-level only, rendered in the
issue `## Notes` as `Estimate: <estimate>`).

## Commands

Agents should pass complete arguments so commands stay deterministic. In an
interactive UI (`ctx.hasUI`), missing arguments prompt instead (cancelling
shows `forge design: cancelled.` and changes nothing; supplied arguments are
never re-prompted; non-UI runs keep the usage warnings): `new` prompts for the
title then optional `priority`/`owner`/`target`; `req` picks a topic, asks
for a domain (auto-allocating `REQ-<DOMAIN>-NNN`) and statement; `adr` picks a
topic and title; `review`/`accept` pick a content doc; `start`/`park`/`done`/
`handoff` pick a non-`done` topic; `state` picks a topic and status; `meta`
picks a topic, field, and value (empty clears); `decide` picks a topic and
ADR; `block` picks a topic and blocker; `unblock` picks a topic then one
blocker or `all blockers`; `resume` offers a non-`done` topic when no
handoff/next-focus candidate exists.

| Command | Effect |
| --- | --- |
| `/forge design` or `list` | Ledger grouped by status + suggested next topic |
| `/forge design new <title>` | Adds a `captured` topic (`T-NNN`, `max + 1`) — use for out-of-scope findings; in UI prompts title then optional product fields when omitted |
| `/forge design req <T-NNN> <REQ-ID\|DOMAIN> "<statement>"` | Record one requirement definition (statement must cite defined goal id(s) from `docs/vision.md`, e.g. `(G1)`): a `DOMAIN` allocates the next `REQ-<DOMAIN>-NNN` (`max + 1`), an explicit `REQ-...` id is used as given; create/append `docs/requirements/<domain>.md` (`draft`; an `accepted` file is demoted to `draft`), upsert the reverse-index row, link the file from the topic |
| `/forge design adr <T-NNN> <title>` | Scaffold `docs/adr/NNNN-<slug>.md` (`status: proposed`), allocates `NNNN` (`max + 1`), append the ADR index row, upsert the reverse-index row, link the ADR from the topic (status unchanged) |
| `/forge design review <path>` | Set a content doc (`docs/vision.md`, `docs/glossary.md`, `docs/requirements/**`) to `status: review` (`draft -> review`; idempotent; `accepted` refuses); in UI picks the doc when omitted |
| `/forge design accept <path>` | **Human-invoked**: accept a reviewed content doc (`review -> accepted`; a `draft` refuses — run `review` first); in UI picks the doc when omitted |
| `/forge design start <T-NNN>` | Emits this session's contract + `todo init` agenda; records the session docs-only baseline (already-dirty paths); creates the note; refuses blocked topics; in UI picks a non-`done` topic when omitted |
| `/forge design resume` | Start the next focus from `docs/design/HANDOFF.md` (next unblocked topic when missing); same behavior as `start`, including a fresh session baseline; with no candidate, UI offers a non-`done` topic |
| `/forge design state <T-NNN> <status>` | Set ledger status (`captured`, `refining`, `needs-decision`, `parked`, `ready-for-spec`); `done` points to `design done`; in UI prompts missing topic/status |
| `/forge design meta <T-NNN> <priority\|owner\|target> <value...>` | Set a product field on the ledger row (`-`/`none`/empty clears; whitespace normalized); in UI prompts missing topic/field/value |
| `/forge design decide <T-NNN> <ADR-ref>` | **Human-invoked**: record ADR acceptance (ADR status, index, reverse index, ledger link, `needs-decision → refining`); in UI picks topic/ADR when omitted |
| `/forge design block <T-NNN> <blocker-id>` | Add a blocker to the topic (rejects unknown/self/duplicate/done blockers and cycles before writing); in UI picks missing topic/blocker |
| `/forge design unblock <T-NNN> [blocker-id]` | Remove one blocker, or clear all blockers when the id is omitted; in UI with no topic arg picks a topic then one blocker or `all blockers` |
| `/forge design park <T-NNN> [reason]` | Session docs-only gate, then status `parked` + next step (to be continued); no docs check; in UI picks a non-`done` topic when omitted |
| `/forge design check` | Deterministic docs check: status headers, goals + REQ→goal traces, REQ ids, glossary table, implementation-guide slices, ADR index, links, reverse index, ledger blockers, duplicate `T-NNN`/REQ/ADR ids |
| `/forge design done <T-NNN>` | Session docs-only + docs check gates, then status `done`; in UI picks a non-`done` topic when omitted |
| `/forge design handoff <T-NNN>` | Session docs-only + docs check gates, writes `docs/design/HANDOFF.md`; in UI picks a non-`done` topic when omitted |

## Project rules

If `.omp/skills/design/rules/*.md` exist, read them before the first phase —
project-specific corrections override this protocol.

## Limits

- Never write or modify code, manifests, scripts, or tests in a design
  session; implementation belongs to the forge `sdlc` loop in an `impl`
  session.
- Never invent requirements, goals, or glossary definitions; trace everything
  to a source or mark it as a proposal for the user.
- Never accept an ADR or widen the frame on your own; the user decides. Never
  write `status: accepted` in any doc's frontmatter — only the user promotes a
  doc. `/forge design accept <path>` and `/forge design decide <T-NNN>
  <ADR-ref>` are human-invoked: run them only after explicit human acceptance,
  never on your own initiative. Agents may run `/forge design review <path>`
  for content docs and produce `draft`/`review` values (requirements via
  `/forge design req`) and `proposed` ADRs (via `/forge design adr`); the human
  promotes.
- Never start, discuss, or complete two topics in one session.
