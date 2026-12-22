# Forge Design — Pre-Spec Session Model

Business/organizational view of the **design loop**: how a repo goes from
ideas, vision and open questions to accepted requirements and ADRs *before*
anything is decomposed into implementation tickets. The companion
[`sdlc.md`](sdlc.md) covers the delivery loop (board, workers, review, merge);
this document covers **roles, artifacts, session phases, status transitions
and gates** of the design loop.

Design and delivery are two loops around one repo, connected by one handoff:

```mermaid
flowchart LR
  subgraph Design ["Design loop (docs only, /forge design)"]
    LEDGER[("docs/design/topics.md ledger<br/>(T-NNN topics)")] --> SESSION[One design session<br/>scope → refine → decide? → verify → handoff]
    SESSION --> DOCS["docs/vision.md · glossary.md<br/>docs/adr/ · docs/requirements/<br/>docs/design/T-NNN-*.md"]
    SESSION --> HANDOFF["docs/design/HANDOFF.md<br/>+ next topic in a NEW session"]
  end
  subgraph Delivery ["Delivery loop (board + PRs, forge sdlc)"]
    SPEC["Spec slice"] --> DECOMP["/forge decompose"]
    DECOMP --> BOARD["GitHub Projects v2 board"]
    BOARD --> LOOP["sdlc loop: dispatch ≤4 workers → review"]
    LOOP --> MERGE["Human merge"]
  end
  DOCS --> SPEC
  HANDOFF -.-> LEDGER
```

The design loop needs **no GitHub auth, board or `.forge.toml`** — it works
only on repo files. The delivery loop owns the board and PR gates; design
hands work into it once a topic is spec-ready.

## 1. Governance in one paragraph

The human owns the frame (`docs/vision.md`, goals/non-goals), priorities,
acceptance of requirements and acceptance of ADRs. The design-session agent
(guided by the `design` skill) runs **one topic per session**, drafts
requirements and questions, and records everything in repo files. Forge core
(TypeScript) enforces the mechanical rules at zero LLM cost: the mandatory
ledger, `T-NNN` allocation, the session contract with its `todo init` agenda,
and the session-scoped docs-only gate before closing or parking a session.
Judgment work (options, tradeoffs, ADR drafts) goes to the `arch` subagent;
**only the human accepts an ADR or promotes a draft requirement.** Human ADR acceptance is recorded
deterministically with `/forge design decide`; content docs move
`draft -> review` with `/forge design review <path>` (agents may run it) and
`review -> accepted` only through the human-invoked `/forge design accept
<path>`.

## 2. Actors

| Actor | Type | Responsibility | May change | Never does |
|---|---|---|---|---|
| **Product owner** (human) | Human | Owns vision, goals/non-goals, priorities; decides scope; accepts ADRs and requirements; approves promotion | `docs/vision.md`, `docs/glossary.md`, decisions, `accepted` ADRs, promoted `REQ-*` | Lets an agent decide architecture or widen scope silently |
| **Design-session agent** (`design` skill, main session) | LLM agent | Runs one topic per session: commits the emitted `todo init` agenda first, then Scope → Refine → Decide? → Verify → Handoff; drafts requirements, records open questions, captures out-of-scope findings in the ledger; runs `/forge design review <path>` on completed drafts | `docs/design/`, `docs/requirements/`, `docs/adr/`, `docs/vision.md`, `docs/glossary.md`, `docs/AGENTS.md` | Writes code/manifests/scripts; mixes two topics in one session; accepts an ADR/doc; skips the ledger |
| **Architect** (`arch` agent, `@slow` role) | LLM agent | Assesses a decision: 2–3 options with consequences/invariants/cost/risk and an ADR draft (`status: proposed`) | Report / ADR proposal only | Edits code; accepts an ADR; decides for the user |
| **Forge core** (plugin TypeScript) | Deterministic machinery | Ensures and edits the ledger; creates topic notes; allocates `T-NNN`, `REQ-<DOMAIN>-NNN`, and `ADR-NNNN` (`max + 1`); builds the agenda + session contract; enforces the docs-only gate and the deterministic docs check; records human doc/ADR acceptance (`review`/`accept`/`decide`); edits blockers (`block`/`unblock`); resolves `resume`; writes `HANDOFF.md`; prompts for missing command arguments in an interactive UI | Ledger rows, topic notes, contract emission, `HANDOFF.md`, doc status/blocker edits, ADR acceptance files | Anything requiring judgment (what a requirement says, whether an ADR or doc is accepted) |
| **`todo` agenda** (omp harness) | Deterministic session state | Holds the phases and items of the current session, HUD, one `in_progress` at a time, completion reminders | Session todo list | Durable repo state (lost on `/new`) |

## 3. Artifacts

| Path | Role | Durable? |
|---|---|---|
| `docs/design/topics.md` | **Mandatory ledger**: one row per topic (`T-NNN`, topic, status, next step, blocked by, links, and appended product fields `Priority`, `Owner`, `Target`). Every design command ensures it exists; `Blocked by` references are validated by `check` and enforced by `start`/next focus; product fields are edited with `/forge design meta` and shown compactly in `list` (older six-column ledgers still parse with empty product fields) | repo |
| `docs/design/T-NNN-<slug>.md` | Working note for one topic (context, draft requirements, open questions, decisions, parked findings, handoff) | repo |
| `docs/design/HANDOFF.md` | Last session's transfer: focus just ended, next step, next focus, open-topic table | repo (overwritten each handoff) |
| `docs/vision.md` | Goals `G<n>` defined as `- G1 — <text>` bullets (bold/`###` headings accepted), non-goals, success criteria — the scope frame; goal ids are unique and every `G<n>` mention resolves | repo (scaffolded by setup) |
| `docs/glossary.md` | Single source of truth for terms (one term = one definition); table rows validated (non-empty Term/Definition, case-insensitive unique terms) | repo (scaffolded) |
| `docs/adr/NNNN-*.md` + `docs/adr/README.md` | Decisions with alternatives and reasons; index; `/forge design adr` scaffolds a `proposed` ADR (allocates `NNNN`, template, ADR index row, reverse-index row, ledger link); `proposed` → `accepted` by the human via `/forge design decide` (updates frontmatter, index row, reverse index, ledger link) | repo (index scaffolded) |
| `docs/requirements/` | Normative requirements (`REQ-<DOMAIN>-NNN`, RFC 2119), one domain file each; each definition line cites at least one defined goal id (e.g. `(G1)`); `/forge design req` validates goal citations, allocates the next id when given a `DOMAIN`, creates/appends the file (`status: draft`, an `accepted` file is demoted to `draft`), upserts the reverse-index row and ledger link; `docs/requirements/README.md` is scaffolded with the format and status lifecycle | repo (README scaffolded) |
| `docs/risks.md` | Product record of risks (`R<n>`) and assumptions (`A<n>`): description, likelihood, impact, mitigation/validation, owner, status; ids are never reused and every open row is reviewed at each handoff | repo (scaffolded) |
| `docs/feedback.md` | Product record of feedback intake (per project: issues/PRs/meetings) with a Decision / Link column pointing at an ADR, requirement id, or topic | repo (scaffolded) |
| `docs/planning.md` | Product record of capacity assumptions and advisory slice estimates; plan-level only — never enforced by forge | repo (scaffolded) |
| `docs/CHANGELOG.md` | Keep a Changelog + SemVer-style changelog; `/forge changelog` drafts the `## [Unreleased]` section from Done board items | repo (scaffolded) |
| `docs/AGENTS.md` | Rules for maintaining `docs/`, including status headers, goal/REQ trace, glossary and slice validation, and the reverse index (`REQ-*` / `ADR-NNNN` → defining file); also the default `spec_index` read by `/forge decompose` | repo (scaffolded) |
| `docs/99-implementation-guide.md` | Delivery slices: slice → design topic → scope → gate, acceptance-criteria and testing templates, shared gates and anti-patterns; the slice scope `/forge decompose <slice>` reads alongside `docs/AGENTS.md`. `check` validates concrete rows (unique slice, non-empty cells, `T-NNN` in ledger, defined scope `REQ`s) and ignores placeholder rows | repo (scaffolded by setup) |
| `.github/ISSUE_TEMPLATE/implementation-task.md` | Issue format for decomposed slices (`impl` + `slice-<name>` labels, scope, spec references, `Blocked by #N`, `## Acceptance` with named tests + gate); `forge_create_issues` renders this body deterministically | repo (scaffolded) |
| GitHub labels + milestones | Canonical labels bootstrapped by `/forge setup`/`/forge update` after confirmation: `impl`, `slice-<name>` per concrete guide slice row (whitespace → `-`), and `ready-for-agent`/`ready-for-human` only when `ready_label` is set (just-in-time). Milestones are owner-created and must match `Slice N — <title>` guide slices; setup/update print the guidance and `forge_create_issues` resolves the exact title | repo (GitHub) |
| `.omp/skills/design/` | Installed skill protocol; project overrides live in `rules/*.md` | repo (installed by setup/update) |
| omp `todo` list | The session agenda (phases/items); visible in the HUD | session only |

Content docs carry a machine-readable YAML frontmatter status header:
`status: draft | review | accepted` for `docs/vision.md`,
`docs/glossary.md`, and `docs/requirements/**/*.md`; `status: proposed |
`accepted` for `docs/adr/NNNN-*.md`. Product records (`docs/risks.md`,
`docs/feedback.md`, `docs/planning.md`, `docs/CHANGELOG.md`) start with
`status: draft` by convention; they are planning records, not normative
specs. Role files (`docs/AGENTS.md`,
`docs/adr/README.md`, `docs/design/topics.md`, `docs/design/HANDOFF.md`,
`docs/design/T-NNN-*.md`) are exempt — the ledger is a topic note's status.
Agents may write `draft`/`review`/`proposed`; only the human sets `accepted`.
Content docs move `draft -> review -> accepted`: `/forge design review <path>`
sets `review` (idempotent; an `accepted` doc is refused, never demoted), and
the human-invoked `/forge design accept <path>` requires `review` and sets
`accepted` (a `draft` refuses with a pointer to `review`). ADRs use
`/forge design decide` instead; `accept`/`review` reject ADRs, role files,
design notes and other non-content paths without writing.

Draft material lives in the topic note; nothing becomes normative by being
written there. Promotion (draft → `docs/requirements/`, `proposed` → accepted
ADR) is an explicit human act; `/forge design decide` records the ADR
acceptance deterministically (frontmatter, index, reverse index, ledger link).

### Numbering policy (monotonic, script-decidable)

Every design id is allocated by TypeScript with `max + 1` — never by an LLM
scanning the docs:

- `T-NNN` — `nextTopicId` takes the highest existing ledger id + 1
  (zero-padded 3 digits; `T-001` when the ledger is empty).
- `REQ-<DOMAIN>-<NNN>` — `/forge design req <T-NNN> <DOMAIN> <statement...>`
  calls `nextReqId`, scanning every defined REQ id in
  `docs/requirements/**/*.md` for that domain and taking the highest numeric
  suffix + 1 (zero-padded 3 digits; `001` when none; a lowercase suffix such
  as `REQ-UI-001a` counts as its base `001`). Passing an explicit `REQ-...`
  id as the second argument still works and is validated as before.
- `ADR-NNNN` — `/forge design adr` calls `nextAdrNumber` on
  `docs/adr/NNNN-*.md` (highest number + 1, zero-padded 4 digits; `0001` when
  none).

Because allocation scans only the current checkout, parallel branches may
allocate the same id. Resolve the collision at PR merge by renumbering the
duplicate to the next `max + 1` (and updating its links, index row, and
reverse-index row). `/forge design check` flags duplicate `T-NNN` ids in the
ledger, duplicate `REQ` definitions, and duplicate `ADR` numbers.

## 4. Session phases

`/forge design start T-NNN` emits a contract whose agenda the agent must
commit as its **first action** (`todo` tool, `op: "init"`). That payload is
the agenda of the conversation:

| Phase | Todo items (default) | Notes |
|---|---|---|
| `Scope` | read context for the topic (`docs/AGENTS.md`, vision, glossary, linked ADRs/REQs); confirm goals and non-goals | Frame check first: a topic that needs a new goal stops and asks |
| `Refine` | `Resolve: <question>` per bullet in the note's `## Open questions`; draft `REQ` statements citing defined vision goals (record with `/forge design req <T-NNN> <REQ-ID\|DOMAIN> "<statement>"`; a `DOMAIN` allocates the next `REQ-<DOMAIN>-NNN`); record out-of-scope findings in the ledger | New **in-scope** items are added with `todo append`; out-of-scope is never appended to the todo — it becomes a `captured` ledger row; a new draft REQ demotes an `accepted` requirements file to `draft`; `req` rejects statements without a defined goal citation or with an undefined `G<n>` |
| `Decide` | present 2–3 options (`arch`); scaffold ADR `proposed` with `/forge design adr <T-NNN> <title>`, then let `arch` fill options | Added to the agenda only when the ledger status is `needs-decision`; the scaffold adds the ADR file/index/reverse-index/ledger link, never `accepted` |
| `Verify` | check the exit criteria | See §7; failures loop back to Refine or park the topic with the gap as `next_step` |
| `Handoff` | update ledger + `HANDOFF.md`; start the next topic in a new session | Unfinished todo items are dropped (`todo drop`) and become the ledger `next_step` |

### Todo rules

- The contract carries the exact `todo init` JSON payload; the skill requires
  committing it before any analysis.
- `todo start` / `todo done` track progress; the harness keeps one item
  `in_progress` at a time and reminds about incomplete todos.
- Subagents (`arch`) do **not** inherit the todo list — the `Decide` item
  stays in the parent session until the result is integrated.
- The todo list is per-session state; `/new` starts empty. The durable state
  is the ledger, the topic note and `HANDOFF.md`.

## 5. Topic lifecycle and transitions

```mermaid
stateDiagram-v2
  [*] --> captured: /forge design new
  captured --> refining: /forge design start
  refining --> needs-decision: /forge design state T-NNN needs-decision
  needs-decision --> refining: /forge design decide T-NNN ADR-NNNN (human)
  refining --> parked: /forge design park (to be continued)
  needs-decision --> parked: /forge design park
  parked --> refining: /forge design start
  refining --> ready_for_spec: /forge design state T-NNN ready-for-spec
  ready_for_spec --> done: /forge design done (session docs-only + docs check)
  refining --> done: /forge design done (session docs-only + docs check)
  done --> [*]
```

| Transition | Trigger | Owner | Side effects |
|---|---|---|---|
| `— → captured` | `/forge design new <title>` (or out-of-scope finding recorded by the agent) | Human or agent | Ledger row allocated (`T-NNN`, max + 1) |
| `captured → refining` | `/forge design start T-NNN` | Human (command) | Refuses blocked topics; records the session docs-only baseline (already-dirty paths from `git status --porcelain`); topic note created if missing (`docs/design/T-NNN-slug.md`); note path added to `links`; contract emitted with agenda; status set to `refining` |
| `parked → refining` | `/forge design start T-NNN` | Human (command) | Same as above; reopens the parked topic (also refuses while blocked) and records a fresh session baseline |
| `refining → needs-decision` | `/forge design state T-NNN needs-decision` | Agent (metadata command) | Ledger status only; next `start` includes the `Decide` phase and `nextFocus` prioritizes it |
| `needs-decision → refining` | `/forge design decide T-NNN <ADR-ref>` after explicit human acceptance | Human (command) | ADR frontmatter `status: accepted`, ADR index row accepted/added, `docs/AGENTS.md` reverse-index row upserted, ADR path linked in the ledger; status moves to `refining` only from `needs-decision`; idempotent if already accepted |
| `refining → ready-for-spec` | `/forge design state T-NNN ready-for-spec` | Agent (metadata command) | Ledger status; topic is ready for the delivery loop (`decompose`/spec) |
| `* → parked` | `/forge design park T-NNN [reason]` | Human | Session docs-only gate first (refuses new out-of-scope paths without touching the ledger); no docs check; status `parked`; `next_step` = reason (or existing next step, or "to be continued") |
| `refining → done` / `ready-for-spec → done` | `/forge design done T-NNN` | Human (command) | Session docs-only gate then docs check; refuses on any new out-of-scope path or any check error; then status `done` and next topic suggested |
| `any → [*]` (session end) | `/forge design handoff T-NNN` | Human (command) | Session docs-only gate then docs check; writes `HANDOFF.md` (last focus, next step, links, next topic, open topics) |
| `Blocked by` add | `/forge design block T-NNN <blocker-id>` | Agent or human (command) | Validates topic/blocker existence, no self-block, no duplicate, blocker not `done`, and no cycle (`validateLedger` on the prospective ledger) before writing; persists canonical blocker id |
| `Blocked by` remove | `/forge design unblock T-NNN [blocker-id]` | Agent or human (command) | Removes one matching blocker, or clears all when the id is omitted (reports no-op when none); validates the prospective ledger before writing |

Document status transitions (content docs, not the topic ledger):

```mermaid
stateDiagram-v2
  [*] --> draft: /forge design req or scaffold
  draft --> review: /forge design review (agent or human)
  review --> accepted: /forge design accept (human)
  review --> review: review (idempotent)
  accepted --> accepted: accept (idempotent)
```

`review` refuses an `accepted` doc (never demotes it); `accept` refuses a
`draft` with a pointer to `/forge design review <path>`. Invalid frontmatter
or a non-content path (ADR, role file, design note, missing file) errors
before any write. ADRs keep `proposed -> accepted` via `/forge design decide`.

`nextFocus` picks the suggested next **unblocked** topic in priority order:
`refining` → `needs-decision` → `captured` → `ready-for-spec` → `parked`.
Blocked topics are skipped and marked in the ledger list
(`— blocked by T-001 (refining), T-999 (missing)`).

Notes:

- Non-`done` status edits go through `/forge design state T-NNN <status>`
  (`captured`, `refining`, `needs-decision`, `parked`, `ready-for-spec`); it is
  metadata, no gate. `done` is rejected there — use `/forge design done <T-NNN>`.
- Product fields (`Priority`, `Owner`, `Target`) are set with
  `/forge design meta <T-NNN> <priority|owner|target> <value...>`. Whitespace
  is collapsed to single spaces; `-`, `none`, or an empty value clears the
  field; unknown topics or keys error. `list` appends non-empty fields
  compactly on the topic line, e.g. `[P1 · owner: maja · target: 2026-01-31]`.
  The ledger template and renderer always write nine columns; older
  six-column rows still parse with empty product fields.
- `/forge design decide T-NNN <ADR-ref>` is **human-invoked**: it records
  explicit human acceptance (agents only ask for it after approval). The
  ADR-ref may be `NNNN`, `ADR-NNNN`, the filename, or its `docs/adr/...` path;
  missing or ambiguous references, invalid frontmatter status, or missing
  index/reverse-index structures error without writing.
- `Blocked by` is enforced: a blocker is resolved only when the referenced
  topic exists and is `done`; unknown references count as blocking (missing).
  `start` refuses blocked topics before creating/updating anything; `check`
  reports unknown references, self-blocks, and cycles. Edit blockers with
  `/forge design block <T-NNN> <blocker-id>` and `/forge design unblock
  <T-NNN> [blocker-id]` instead of hand-editing the ledger; both validate all
  preconditions before writing.
- Content docs move `draft -> review -> accepted` with `/forge design review
  <path>` (agent or human; refuses `accepted`) and `/forge design accept
  <path>` (human-invoked; requires `review`). `/forge design decide
  <T-NNN> <ADR-ref>` remains the ADR acceptance gate.
- A `done` topic cannot be restarted (`start` warns); create a new topic.
- `park`, `done`, and `handoff` all run the session docs-only gate; `park`
  does not run the docs check, while `done` and `handoff` do. `/forge design
  check` runs the check on demand.
- The docs-only gate is **session-scoped**: `start`/`resume` records the paths
  that were already dirty in the working tree as the session baseline (a
  custom session entry). `done`/`handoff`/`park` refuse only paths outside
  `docs/` that are *new since that baseline*; files already dirty before the
  session started are ignored, and docs changes are always allowed. When no
  baseline was recorded (for example a session started before the baseline
  feature), the gate falls back to checking the whole working tree. The
  baseline is path-level: a file that was already dirty at start and edited
  further during the session is not detected.

## 6. Session boundaries and handoff

- **One focus per session.** The contract names one `T-NNN`; the skill forbids
  working a second topic in the same session.
- **Out-of-scope finding** → `/forge design new "<title>"` (or append a
  `captured` row) and continue the current focus. Do not discuss it now.
- **Better direction discovered** → capture the new topic, park the current
  one, end the session; the new focus starts in a new session.
- **End of session** → `/forge design handoff T-NNN` writes
  `docs/design/HANDOFF.md`:

  ```markdown
  # Design handoff

  Last focus: T-003 — <title> (<status>)
  Next step: <next_step>
  Links: <links or topic note>

  ## Next session
  Open a new session (`/new`), then run:
      /forge design start T-002
  Topic: T-002 — <title> (<status>)

  ## Open topics
  | ID | Topic | Status | Next step |
  | --- | --- | --- | --- |
  ```

- The next session starts with `/forge design resume` (reads the next focus
  from the `## Next session` section of `HANDOFF.md` — `/forge design start
  T-NNN` or `Topic: T-NNN` — verifies the topic exists and is not `done`, and
  falls back to `nextFocus` when `HANDOFF.md` is missing; no candidate reports
  how to list or add one) or with `/forge design start <next>`. Both share the
  same start path: blocked-topic refusal, note creation, `captured|parked ->
  refining`, contract + agenda emission. Transcripts are not the durable state.

## 7. Verification (design exit criteria)

The `Verify` phase checks each criterion and reports which hold; the human
still decides whether the topic is done:

1. **Scope** — every claim maps to a defined `G<n>` goal or a non-goal; no
   silent frame expansion; goals follow `- G1 — <text>` and every `G<n>`
   mention resolves.
2. **Requirements** — each new/updated `REQ-*` has the normative form
   (`` `[REQ-<DOMAIN>-NNN]` … MUST … (G<n>) ``), one definition site under
   `docs/requirements/`, cites at least one defined goal id, and has a
   verifiable statement; no cited ID is undefined.
3. **Decisions** — every architecture/naming/public-shape choice has an
   accepted or proposed ADR with alternatives and reasons; every ADR file is
   linked from `docs/adr/README.md`.
4. **Terms** — every term used in the changed docs exists in
   `docs/glossary.md` (or was added); the table has non-empty Term/Definition
   cells and case-insensitively unique terms.
5. **Docs** — content docs carry valid frontmatter status headers; relative
   links resolve; `docs/AGENTS.md` stays accurate; the reverse index lists
   every defined REQ and ADR with an existing definition path; concrete
   implementation-guide slice rows name an existing `T-NNN` with non-empty
   scope/gate and defined REQs.
6. **Ledger** — the topic row has the correct status, next step, links, and
   product fields (priority, owner, target) when known; product records
   (`risks.md`, `feedback.md`, `planning.md`, `CHANGELOG.md`) are updated when
   the topic changes them.
7. **Allowed paths** — only design docs changed: no *new* path outside
   `docs/` since the session baseline captured at `start`/`resume` (files
   already dirty before the session are ignored; without a baseline the whole
   working tree is checked). The command gate enforces this on `done`,
   `handoff`, and `park`; it is path-level, so a pre-dirty file edited
   further is not detected.
8. **Docs check** — `/forge design check` passes (deterministic validation of
   headers, goals + REQ→goal traces, REQ ids, glossary table,
   implementation-guide slices, ADR index, links, reverse index, ledger
   blockers, duplicate `T-NNN`/REQ/ADR ids).

Deterministic helpers keep the mechanical parts in sync while refining:
`/forge design req <T-NNN> <REQ-ID|DOMAIN> "<statement>"` validates the topic,
REQ id shape, global uniqueness, and the statement's goal citations (at least
one defined goal from `docs/vision.md`, no undefined `G<n>`) before writing; a
`DOMAIN` argument (letters/digits, uppercased) allocates the next
`REQ-<DOMAIN>-<NNN>` via `nextReqId` (`max + 1` across defined ids for that
domain), while an explicit `REQ-...` id is used as given. It creates
`docs/requirements/<domain>.md`
with `status: draft` (or appends to an existing file, requiring valid frontmatter
status `draft`/`review`/`accepted` and demoting `accepted` to `draft`), upserts
the `docs/AGENTS.md` reverse-index row (`REQ` → definition path), and adds the
file to the topic `links`. `/forge design adr <T-NNN> <title>` allocates
`max+1` (`0001` when none), writes `docs/adr/NNNN-<slug>.md` from the scaffold
template with `status: proposed`, appends the `docs/adr/README.md` index row,
upserts the `ADR-NNNN` reverse-index row, and adds the ADR path to the topic
`links` without changing its status. Both commands validate every precondition
before writing anything: existing required docs files, the reverse-index
section/table, the topic, REQ id shape/uniqueness or ADR target path, and
target-file frontmatter where applicable.

## 8. Control gates

| Gate | Owner | What it enforces |
|---|---|---|
| **Ledger gate** | Forge core (rule) | Every `/forge design` command ensures `docs/design/topics.md` exists; the skill forbids working a topic that is not in the ledger |
| **Blocker gate** | Forge core (`openBlockers`, `checkDocs`, `block`/`unblock`) | Unresolved `Blocked by` entries (non-`done` or missing topic) make `start` refuse and are skipped by `nextFocus`; `block` rejects unknown refs, self-blocks, duplicates, `done` blockers and cycles before writing; `unblock` removes one or clears all; `check` reports unknown refs, self-blocks, and cycles |
| **Agenda gate** | Skill + contract | The session's first action is committing the emitted `todo init` agenda; phases drive the conversation |
| **Docs-only gate** | Forge core (`gate.ts`, `baseline.ts`) | Session-scoped: `start`/`resume` record already-dirty paths (`git status --porcelain`) as the session baseline; `done`, `handoff`, and `park` refuse when a path outside `docs/` (code, manifests, scripts) is *new since that baseline*. Files dirty before the session are ignored; without a baseline the whole working tree is checked. Path-level only: a file already dirty at start and edited further is not detected |
| **Docs check gate** | Forge core (`checkDocs`) | Deterministic: required docs, frontmatter status headers, goals (unique ids, resolved mentions, REQ definition lines cite a defined goal), REQ definitions/mentions (fenced code and HTML comments ignored; duplicate definitions flagged), glossary table integrity, implementation-guide slices, ADR numbering + index links (duplicate numbers flagged), relative links, reverse index, design ledger blockers and duplicate `T-NNN` ids. `check` reports; `done`/`handoff` refuse while it fails |
| **Decompose readiness gate** | Forge core (`checkDecomposeReadiness`) | `/forge decompose <slice>` refuses before emitting the LLM prompt unless `docs/design/topics.md` exists and parses, the docs check passes, and the slice resolves to one unblocked topic in `ready-for-spec`/`done` (by `T-NNN` or slugified title). Only documents with frontmatter `status: accepted` are normative; non-accepted ADR/requirement docs are reported as `ignored` informational notes, never errors, and no REQ definition is required (ADR-only and no-REQ topics may decompose) |
| **Decompose creation gate** | Forge core (`validateIssueCreationPlan`, `forge_create_issues`) | `/forge decompose` issues are created only through the structured `forge_create_issues` tool, never ad-hoc `gh issue create`: non-empty issues with unique titles/scope, `specReferences` as defined `REQ-*` ids or existing repo-relative `docs/adr/*.md` paths, acceptance entries with valid defined REQ ids and named tests, and `dependsOn` earlier-only unique indexes. The tool checks `impl` + `slice-<slice>` labels and the `Slice N — <title>` milestone exist, renders the implementation-task body and gate lines, resolves blockers sequentially, and reports created issues |
| **Focus gate** | Skill | One topic per session; out-of-scope findings go to the ledger; a new focus starts in a new session |
| **Decision gate** | **Human** | Agents may draft options and `proposed` ADRs (`status: proposed`) and may move content drafts to `review` with `/forge design review <path>`; only the human sets content docs `accepted` (`/forge design accept <path>`, requires `review`) or ADRs `accepted` (`/forge design decide`) |
| **Docs scaffold** | Forge core (setup/update) | Seeds `docs/vision.md`, `docs/glossary.md`, `docs/AGENTS.md` (rules + reverse index), `docs/adr/README.md`, `docs/requirements/README.md`, `docs/risks.md`, `docs/feedback.md`, `docs/planning.md`, `docs/CHANGELOG.md`, `docs/99-implementation-guide.md`, `.github/ISSUE_TEMPLATE/implementation-task.md` and the ledger; never overwrites existing files; a fresh scaffold passes `/forge design check` |
| **Label bootstrap** | Forge core (setup/update, confirmed) | Offers missing canonical labels (`impl`, `slice-<name>` per concrete guide slice row, and `ready-for-agent`/`ready-for-human` only when `ready_label` is configured — never flipping spec-upfront to just-in-time); declining or no UI prints `gh label create` commands; 422/API failures print manual commands. Prints milestone guidance (`Slice N — <title>` matching the guide slices) |

Design does **not** enforce how implementation readiness is proven (spike,
POC, prototype): that is project-specific. Put such rules in
`.omp/skills/design/rules/*.md` (read before the first phase) instead of
hardcoding them in forge.

## 9. Commands

In an interactive UI (`ctx.hasUI`), commands prompt for missing arguments
instead of printing usage; cancelling shows `forge design: cancelled.` and
changes nothing. Supplied arguments are never re-prompted, and non-UI runs
keep the usage warnings:

- `new` prompts for the title, then optional `priority`/`owner`/`target`
  values (empty skips).
- `req` picks a topic, asks for a domain (auto-allocating
  `REQ-<DOMAIN>-NNN`) and the statement.
- `adr` picks a topic and asks for the title.
- `review`/`accept` pick an existing content doc.
- `start`/`park`/`done`/`handoff` pick a non-`done` topic (`park` keeps its
  optional reason argument).
- `state` picks a topic and a status from the non-`done` statuses.
- `meta` picks a topic, a field (`priority`/`owner`/`target`), and a value
  (empty clears).
- `decide` picks a topic and an ADR path from `docs/adr/` (still
  human-invoked).
- `block` picks a topic and another topic as the blocker.
- `unblock` picks a topic, then one blocker or `all blockers` (or reports
  that it has none).
- `resume` offers a non-`done` topic when no handoff/next-focus candidate
  exists; declining keeps the no-resume message.

| Command | TypeScript / LLM | Effect |
|---|---|---|
| `/forge design` or `/forge design list` | TS | Ensure the ledger; show topics grouped by status + suggested next |
| `/forge design new [title]` | TS | Allocate `T-NNN`; append a `captured` row; in UI, prompts for the title and optional product fields when args are omitted |
| `/forge design req <T-NNN> <REQ-ID\|DOMAIN> <statement...>` | TS | Record a REQ definition: a `DOMAIN` (letters/digits) allocates the next `REQ-<DOMAIN>-NNN` (`max + 1`), an explicit `REQ-...` id is used as given; create/append `docs/requirements/<domain>.md` (`draft`; `accepted` file demoted to `draft`), upsert reverse-index row, link the file from the topic; validates topic/id uniqueness/frontmatter and statement goal citations against `docs/vision.md` before writing |
| `/forge design adr <T-NNN> <title...>` | TS | Scaffold `docs/adr/NNNN-<slug>.md` (`status: proposed`), append ADR index row, upsert reverse-index row, link from the topic (status unchanged); allocates `NNNN` (`max + 1`); validates topic/index/reverse index before writing |
| `/forge design review <path>` | TS | Content doc (`docs/vision.md`, `docs/glossary.md`, `docs/requirements/**/*.md`): set frontmatter `status: review` (`draft -> review`; idempotent; `accepted` refuses; rejects non-content paths and invalid frontmatter without writing); in UI, picks the doc when `<path>` is omitted |
| `/forge design accept <path>` | TS (human-invoked) | Content doc acceptance gate: requires `review`, sets `status: accepted`; `draft` refuses with a pointer to `review`; idempotent when already accepted; in UI, picks the doc when `<path>` is omitted |
| `/forge design start <T-NNN>` | TS + skill | Refuse if blocked; record the session docs-only baseline (already-dirty paths); create note if missing, add link, set `refining` (from `captured`/`parked`), emit contract + `todo init` agenda; in UI, picks a non-`done` topic when omitted |
| `/forge design resume` | TS + skill | Same as `start` for the next focus parsed from `HANDOFF.md` (`## Next session`: `/forge design start T-NNN` or `Topic: T-NNN`); validates the topic exists and is not `done`; records a fresh session baseline; falls back to `nextFocus` when `HANDOFF.md` is missing; with no candidate, UI offers a non-`done` topic, otherwise prints the list/new hint |
| `/forge design state <T-NNN> <status>` | TS | Deterministic ledger status edit (`captured`, `refining`, `needs-decision`, `parked`, `ready-for-spec`); `done` rejected (use `design done`); in UI, prompts for missing topic/status |
| `/forge design meta <T-NNN> <priority\|owner\|target> <value...>` | TS | Deterministic product-field edit on the ledger row; whitespace normalized, `-`/`none`/empty clears, unknown topic/key errors; fields show compactly in `list`; in UI, prompts for missing topic/field/value |
| `/forge design decide <T-NNN> <ADR-ref>` | TS (human-invoked) | Record ADR acceptance: ADR frontmatter `accepted`, ADR index row, reverse-index row, ledger link; `needs-decision` → `refining`; in UI, picks topic/ADR when omitted |
| `/forge design block <T-NNN> <blocker-id>` | TS | Add a blocker to the topic's `Blocked by` list; rejects unknown topic/blocker, self-block, duplicate, `done` blocker, and cycles before writing; in UI, picks missing topic/blocker |
| `/forge design unblock <T-NNN> [blocker-id]` | TS | Remove one blocker (error when not present), or clear all blockers when the id is omitted (no-op when none); validates before writing; in UI with no topic arg, picks a topic and then one blocker or `all blockers` |
| `/forge design park <T-NNN> [reason]` | TS | Session docs-only gate first (refuses violations without a ledger change), then status `parked` + `next_step` ("to be continued"); no docs check; in UI, picks a non-`done` topic when omitted |
| `/forge design check` | TS | Deterministic docs check: status headers, goals + REQ→goal traces, REQ ids, glossary table, implementation-guide slices, ADR index, relative links, reverse index, ledger blockers, duplicate `T-NNN`/REQ/ADR ids |
| `/forge design done <T-NNN>` | TS | Session docs-only + docs check gates, then status `done`; suggests next topic; in UI, picks a non-`done` topic when omitted |
| `/forge design handoff <T-NNN>` | TS | Session docs-only + docs check gates; writes `docs/design/HANDOFF.md`; suggests `/new` + next `start`; in UI, picks a non-`done` topic when omitted |
| `/forge design help` | TS | Usage summary |

`/forge setup` installs the `design` skill, the docs scaffold and the ledger,
and offers the canonical label bootstrap + prints milestone guidance;
`/forge update` adds anything missing, offers the same label bootstrap
(skipping with a note when GitHub auth is unavailable), prints milestone
guidance, and offers to refresh drifted installed files. The skill also reads
`.omp/skills/design/rules/*.md` for project overrides.

## 10. Fit with the rest of forge

| Aspect | Design loop | Delivery loop (`sdlc`) |
|---|---|---|
| Trigger | `/forge design …` in a normal session | `/loop …` or `/forge run` + `sdlc` skill |
| Source of truth | `docs/design/topics.md` + docs files | GitHub Projects v2 board + issues/PRs |
| Work unit | One topic (`T-NNN`) per session | One issue per worker (≤4 per round) |
| Deterministic gates | Ledger ensure, agenda contract, session docs-only gate, docs check | Blockers, readiness/promotion, dispatch, CI-green sync, cleanup, REQ↔issue↔test trace (`/forge trace`) |
| Human gates | Scope frame, ADR acceptance, requirement promotion, `done`/`handoff` | Decisions (`needs-decision`), merge |
| Output | Requirements, ADRs, vision/glossary, handoff | Merged PRs, Done cards |
| Token cost | LLM only for refinement and `arch` option assessment | LLM only for decompose, code, review, retrospect |
| Handoff between loops | `docs/AGENTS.md` (default `spec_index`), `docs/requirements/`, `docs/adr/`, slice row in `docs/99-implementation-guide.md`, issue template `.github/ISSUE_TEMPLATE/implementation-task.md` | `/forge decompose <slice>` reads the implementation guide + spec index → issues in the template format → board, behind the decompose readiness gate |

The handoff is gated deterministically: `/forge decompose <slice>` resolves the
slice to one ledger topic (by `T-NNN` or slugified title) and refuses before
any LLM work unless `docs/design/topics.md` exists and parses, the docs check
(`/forge design check`) passes, and the topic is `ready-for-spec` or `done`
and unblocked. Only documents with frontmatter `status: accepted` are
normative for the slice; non-accepted ADR/requirement docs are reported as
ignored (pending decisions, never acceptance criteria) and no REQ definition
is required. Delivery inputs come from the docs
scaffold: the slice row in `docs/99-implementation-guide.md` (scope + gate) and
the issue format `.github/ISSUE_TEMPLATE/implementation-task.md` (with its
`## Acceptance` checklist parsed by forge). The decompose prompt requires the
LLM to create issues through the `forge_create_issues` tool, which validates
the structured plan (REQ/ADR references, named tests, earlier-only
`dependsOn`), checks the `impl` + `slice-<slice>` labels and the
`Slice N — <title>` milestone, renders the template body with `Blocked by #N`,
and appends the `.forge.toml` gate lines. Setup/update bootstrap the canonical
labels (confirmed, manual `gh` commands on decline/no UI; ready-for-* labels
only when `ready_label` is configured) and print milestone guidance. In the
delivery loop `/forge trace` follows the same thread back: REQ ids in
acceptance bullets map to their `docs/requirements/` definitions and named
tests (``verified by `test_name` ``).

Shared pieces: the `arch` agent template (options + ADR `proposed`), the
content gate on GitHub text, `.omp/` asset installation and drift refresh,
and the same authority rule — agents propose, the human decides.

### Multi-project workspaces: ledger scope

**Decision:** the design ledger is **per repository**. Every `/forge design`
command operates on `<cwd>/docs/design/topics.md` — the repo (or submodule
checkout) the command runs in. A multi-project or submodule workspace keeps
one ledger, one topic namespace (`T-NNN`), one docs tree, and one product
artifact set per submodule repo; each submodule owns its own `docs/design/`,
`docs/risks.md`, `docs/feedback.md`, `docs/planning.md`, and
`docs/CHANGELOG.md`.

- **No aggregation.** `/forge design` commands never scan, merge, or publish
  topics across projects; running `list`/`check`/`handoff` in one repo touches
  only that repo. `docs/AGENTS.md` and the `.forge.toml` project resolution
  already treat each repo as its own unit.
- **Why.** Design decisions, goals, requirements, and ADRs are scoped to the
  system that owns the docs; merging ledgers would make `T-NNN` ids and
  reverse-index paths ambiguous and would let the docs-only gate cross repo
  boundaries. Product rollup already exists at the delivery layer through
  `/forge overview`, which reads each configured project's board and prints
  one line per project with its active milestone progress.
- **Deferred to v3:** cross-project topics (one topic spanning repos),
  cross-project backlog rollup in the design loop, and cross-project learning
  (insights from project A seeding project B). The ledger schema and commands
  stay single-repo until then.
