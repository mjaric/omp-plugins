# Forge SDLC — Organizational Model

Business/organizational view of the forge-driven SDLC: who does what, who
decides what, and where the hard gates are. The companion `README.md` covers
installation and commands; [`design.md`](design.md) covers the pre-spec design
loop; this document covers **roles, authority, and flow** of the delivery loop
and how it connects to design.

## 1. Governance in one paragraph

Forge drives two loops around one repo: a **design loop** (pre-spec, docs only —
topics from `docs/design/topics.md` become requirements and ADRs) and a
**delivery loop** (spec slices become GitHub issues, PRs and board cards), with
a **human gate at the merge boundary** and at every decision. Process rules
(blockers, promotions, dispatch eligibility, the design ledger and docs-only
gate) are enforced deterministically in TypeScript — zero LLM involvement, zero
tokens, fully auditable. Judgment work (refining design topics, assessing
options, decomposing specs, writing code, reviewing diffs, proposing process
improvements) is delegated to LLM agents. The human keeps exclusive powers:
the vision/spec, scope, decisions, merges, and approval of process changes.
Design-loop roles, phases and state transitions live in
[`design.md`](design.md).

## 2. Actors

| Actor | Type | Responsibility | May change | Never does |
|---|---|---|---|---|
| **Product owner** (human) | Human | Owns vision, goals/non-goals, and the spec; runs design sessions via `/forge design …`; accepts ADRs and promoted requirements; answers `needs-decision` issues; merges PRs; approves process changes | `docs/` frame, design ledger, decisions, `main` (via merge), process rules | Writes code in the loop |
| **Design-session agent** (`design` skill, main session) | LLM agent | Runs one design topic (`T-NNN`) per session in docs only: commits the emitted `todo init` agenda, refines requirements, records open questions, parks out-of-scope findings in `docs/design/topics.md`, drafts ADR proposals via `arch`, verifies exit criteria, writes handoff | Design docs under `docs/` only | Writes code; mixes topics; accepts ADRs; skips the ledger (see [design.md](design.md)) |
| **Orchestrator** (`sdlc` skill, lead agent) | LLM agent | Runs one round per activation: sync → plan → dispatch (≤4 workers) → review → report; never implements or reviews in-session — spawns subagents, steers their errors, retains durable insights (`retain`/`learn`), keeps the user informed; stops a round on milestone/idle/decision; repetition comes from `/loop` or the user | Board transitions via forge tools; spawns workers/reviewers | Writes code or reviews diffs itself; guesses past a decision; merges; calls `gh` for board logic; loops internally |
| **Decomposer** (`/forge decompose`, `/forge split`) | LLM task | Turns a spec slice into a structured plan and creates issues through the deterministic `forge_create_issues` tool (validated REQ/ADR references, acceptance named tests, labels/milestone checks, `Blocked by #N` wiring) | Issues + acceptance checklists via `forge_create_issues` | Implementation; ad-hoc `gh issue create` calls |
| **Implementer** (`dev-rs`/`dev-ts`/`dev-react` by repo stack and labels; `task` when the agents are absent; isolated worktree) | LLM agent | TDD implementation of one atomic issue: failing tests first, gate passes, docs the change makes stale updated in the same PR, draft PR `Fixes #N`; every open question comes back as NEEDS-CLARIFICATION / NEEDS-DECISION / NEEDS-SPLIT instead of a guess | Own branch `impl/N-<title-slug>` only | Touches `main`; skips the gate; leaves docs stale; opens non-draft PRs; decides architecture |
| **Architect** (`arch` agent, `@slow` role) | LLM agent | Refines spec/model on escalations: assesses the decision (2–3 options, tradeoffs, invariants, ADR draft) and lists ticket consequences | ADR drafts, refinement proposals | Edits code; accepts an ADR; decides for the user — the user always decides |
| **Reviewer** (forge `reviewer` agent, `@slow` role) | LLM agent | Reads the code, runs the tests, checks the diff against the acceptance contract, gives a per-requirement verdict (satisfied / not / not verified, with evidence), attacks acceptance coverage (requirement behaviors the diff misses), checks docs vs implementation; reports findings by severity; never invents requirements | Nothing — read-only for source | Approves merges; edits code |
| **Retrospective agent** (`forge-retrospect` skill) | LLM agent | Turns milestone data + telemetry into proposed improvements (diffs to rules/references/scripts/agents) | Proposals only | Applies anything without approval |
| **Forge core** (plugin TypeScript) | Deterministic machinery | Board state, blocker checks, promotions, dispatch verification, CI status, review contract assembly, auth, doctor | Board card moves — strictly per rules | Anything requiring judgment |

Organizational point: the forge core is the **process-enforcement layer**. It
refuses (without touching the board) when blockers are open, so policy cannot
be bypassed by a persuasive prompt.

## 3. End-to-end lifecycle

```mermaid
flowchart TD
    classDef human fill:#dbeafe,stroke:#3b82f6,stroke-width:2px,color:#1e3a8a;
    classDef core fill:#f3f4f6,stroke:#6b7280,stroke-width:2px,color:#374151;
    classDef agent fill:#dcfce7,stroke:#22c55e,stroke-width:2px,color:#166534;

    subgraph Phase0 ["0. Pre-spec design (docs only) &nbsp;"]
        TOPIC["🧓 /forge design start T-NNN"]
        DSESS["🤖 Design session: scope → refine → decide? → verify → handoff"]
        HAND["🔨 Handoff + new session"]
        TOPIC --> DSESS --> HAND
    end

    subgraph Phase1 ["1. Planning and preparation &nbsp;"]
        SPEC["🧓 Write spec slice"]
        DECOMP["🤖 Decomposer: spec to issues"]
        BOARD["🔨 Board state"]
        HAND --> SPEC
        SPEC --> DECOMP --> BOARD
    end

    subgraph Phase2 ["2. Orchestration and checks &nbsp;"]
        PROMO["🔨 Promotion rules"]
        ORCH["🤖 Orchestrator: sdlc loop"]
        BLOCK["🔨 Blocker checks"]
        DECIDE["🧓 Answer needs-decision"]
        BOARD --> PROMO --> ORCH
        ORCH -->|forge_dispatch| BLOCK
        DECIDE -->|forge decide| BLOCK
    end

    subgraph Phase3 ["3. Implementation and review &nbsp;"]
        WORK["🤖 Workers x4 max: TDD implementation"]
        CI["🔨 CI status"]
        REV["🤖 Reviewer: diff vs contract"]
        BLOCK --> WORK
        WORK --> REV
        CI --> REV
    end

    subgraph Phase4 ["4. Merging and synchronization &nbsp;"]
        SYNC["🔨 forge_sync: card → In review, undraft PR"]
        MERGE["🧓 Merge PR — the gate"]
        REV -->|clean| SYNC
        CI --> SYNC
        SYNC --> MERGE
        MERGE -->|forge_sync| BOARD
    end

    subgraph Phase5 ["5. Retrospective and improvement &nbsp;"]
        RETRO["🤖 Retrospective agent: proposals"]
        APPROVE["🧓 Approve retrospective diffs"]
        MERGE --> RETRO --> APPROVE
        APPROVE -->|rules, references, agents| ORCH
    end

    %% Assign classes (colors and styles) to nodes
    class TOPIC,SPEC,DECIDE,MERGE,APPROVE human
    class DSESS,DECOMP,ORCH,WORK,REV,RETRO agent
    class HAND core
    class BOARD,PROMO,BLOCK,CI,SYNC core
```

## 4. Issue lifecycle on the board

The board (GitHub Projects v2, Status field) is the single source of truth.
Every transition has exactly one trigger owner:

```mermaid
stateDiagram-v2
  [*] --> Backlog: Decomposer creates issue (acceptance written, or thin placeholder)
  Backlog --> Ready: forge_sync — rule: unblocked AND ready (mode-dependent)
  Ready --> InProgress: forge_dispatch — orchestrator, verified unblocked
  InProgress --> InReview: forge_sync — rule: linked PR AND CI green (undrafts PR)
  InReview --> InProgress: forge_sync — rule: reviewer requested changes (rework)
  InReview --> Done: HUMAN MERGES
  Done --> [*]
```

Notes:

- **Blocked is a relationship, not a status.** An issue in any status with an
  open blocker (native GitHub "blocked by" or `Blocked by #N` in the body) is
  ineligible for dispatch and promotion.
- **Acceptance checklists are the contract.** Written with test names at
  decompose time, unchecked until implemented, verified at review time.
  `/forge trace` rolls requirement ids and named tests up across the board
  (see [Traceability](#12-traceability)).
- **Labels and milestones are bootstrapped deterministically.** `/forge setup`
  and `/forge update` offer (confirmed) to create missing canonical labels:
  `impl`, one `slice-<name>` per concrete implementation-guide slice row
  (whitespace collapsed to `-`; placeholder/template rows ignored), and
  `ready-for-agent`/`ready-for-human` only when `ready_label` is configured —
  a spec-upfront repo is never silently flipped to just-in-time. Declining or
  no UI prints `gh label create` commands; 422/API errors report manual
  commands. Milestones are owner-created and must be `Slice N — <title>`
  matching the guide slices; setup/update print the convention and a
  `gh api repos/<repo>/milestones` example, and `forge_create_issues` resolves
  the exact milestone title (erroring with guidance when missing).
- **Readiness has two modes**, chosen by `ready_label` in `.forge.toml`:
  - *spec-upfront* (default): acceptance is written at decompose time and gates
    promotion. Suits a settled spec decomposed into slices.
  - *just-in-time*: issues are created as thin placeholders (`needs-triage`) and
    the `ready_label` gates promotion. The real plan is written at pickup,
    against the code as it exists then — so a stale assumption is corrected
    before any code is written, and a slice may be retitled, split, or closed.
    `human_label` marks work only a person can do; it is never dispatchable.
- **Column vocabulary is resolved, not assumed.** Roles map through
  `status_options`; a board with fewer columns than roles shares one option id
  across several roles, and moves within a column are skipped.
- **A shared board is repo-scoped.** One org project can serve several repos;
  every read keeps only items whose repository matches `repo`, because issue
  numbers repeat across repositories.
- Promotion is a mechanical rule, not a judgment call — no LLM involved.
- **Draft PRs are transient.** Workers open drafts per contract; `forge_sync`
  undrafts the PR and moves the card to In review once the linked PR's CI is
  green — the review and merge gates become visible and actionable.
- **Worker branches name the work, not the repo.** `impl/<issue>-<title-slug>`,
  slugified from the issue title — every branch reads like the task it carries.
- **Human review comments are first-class feedback.** `forge_sync` bounces an
  In review card to In progress the moment a reviewer requests changes, and the
  review contract carries the verdicts and comments to the worker.
- **Merged work is cleaned up.** When sync closes out a merged card, it removes
  the PR's worktree and branch locally (squash-merge aware) and prunes stale
  remote-tracking refs.
- **Portfolio overview carries milestone progress.** `/forge overview` prints
  one line per project with role counts plus the active milestone (the first
  milestone with open, non-done items) as `<milestone> done/total`; it prints
  `no active milestone` when every milestone is done. In multi-project
  workspaces it prints one line per configured project.
- **Changelog drafts are deterministic.** `/forge changelog [--milestone
  N|title]` renders a Keep a Changelog-style `## [Unreleased]` / `### Done`
  draft from Done board items, sorted by issue number with a `(milestone)`
  suffix when present. A numeric filter `N` matches milestones starting with
  `Slice N`; any other value matches the exact milestone title. Empty results
  print `No done issues found for ...`. Use it to update `docs/CHANGELOG.md`;
  `/forge` never writes files.

## 5. One round of the loop

```mermaid
sequenceDiagram
  participant H as Product owner
  participant O as Orchestrator (sdlc)
  participant F as Forge core (TS)
  participant W as Worker (x4 max)
  participant R as Reviewer
  H->>O: run a round (or /loop re-submits the prompt)

  O->>F: forge_sync (promote eligible backlog)
  O->>F: forge_plan (read state)
  F-->>O: dispatchable / reviewable / blocked / needs-decision
  alt needs-decision non-empty
    O->>H: STOP — surface the decision
    H->>F: /forge decide N (records, closes, unblocks)
  end
  O->>F: forge_dispatch(issue)
  F-->>O: worker prompt (branch rule, TDD, gate, draft PR)
  O->>W: task, isolated worktree, one batch
  W->>W: failing tests -> implement -> gate green
  W-->>O: draft PR "Fixes #N"
  O->>F: forge_review(N)
  F-->>O: acceptance contract + CI status
  O->>R: review pr://diff against contract
  alt findings
    R-->>O: findings by severity
    O->>W: route back until clean
  else clean + CI green
    O->>F: forge_sync (card -> In review, undraft PR)
    O->>H: ready — human merges
    H->>F: merge -> forge_sync -> Done
  end
```

## 6. RACI by stage

R = Responsible (does the work), A = Accountable (owns the outcome),
C = Consulted, I = Informed.

| Stage | Product owner | Orchestrator | Decomposer | Worker | Reviewer | Forge core |
|---|---|---|---|---|---|---|
| Write spec slice | **A/R** | — | C | — | — | — |
| Decompose into issues | A (approves) | C | **R** | — | — | I (adds to board) |
| Backlog → Ready | I | C (triggers sync) | — | — | — | **R** (applies rule) |
| Resolve decision | **A/R** | I (surfaces) | — | — | — | I (records) |
| Dispatch | I | **A** | — | I | — | **R** (verify + move) |
| Implement (TDD) | I | A (coordinates) | — | **R** | — | I (gate check) |
| Review PR | I | A (routes findings; syncs card to In review) | — | C (fixes) | **R** | R (contract + CI) |
| Merge | **A/R** | I | — | — | — | I (card → Done) |
| Retrospective | **A** (approves) | I | — | — | — | R (collects data) |

Exactly one accountable party per stage; the human is accountable at the
four gates (spec, decision, merge, process change) and informed everywhere
else.

## 7. Control gates

| Gate | Owner | What it enforces |
|---|---|---|
| **Ledger gate** | Forge core (rule) | Every `/forge design` command ensures `docs/design/topics.md` exists; design work happens only on topics in the ledger |
| **Agenda gate** | Design skill + contract | A design session's first action is committing the emitted `todo init` agenda (Scope → Refine → Decide? → Verify → Handoff) |
| **Docs-only gate** | Forge core (rule) | Session-scoped: `/forge design start`/`resume` records already-dirty paths as the session baseline; `done`, `handoff`, and `park` refuse when a path outside `docs/` is new since that baseline (whole working tree when no baseline exists; files dirty before the session are ignored; path-level only) |
| **Focus gate** | Design skill | One topic per session: out-of-scope findings go to the ledger; a better direction is parked and starts in a new session |
| **ADR acceptance gate** | **Human** | Agents draft options and ADRs with `status: proposed`; only the human marks an ADR accepted (recorded via the human-invoked `/forge design decide`) or promotes a draft requirement |
| **Decompose readiness gate** | Forge core (`checkDecomposeReadiness`) | `/forge decompose <slice>` refuses before emitting the LLM prompt unless `docs/design/topics.md` exists and parses, `/forge design check` passes, and the slice resolves to one unblocked `ready-for-spec`/`done` topic. Only documents with frontmatter `status: accepted` are normative; non-accepted ADR/requirement docs are reported as ignored pending decisions, never errors, and no REQ definition is required (ADR-only/no-REQ topics may decompose) |
| **Decompose creation gate** | Forge core (`forge_create_issues`, `validateIssueCreationPlan`) | Issues come only from the structured tool, never ad-hoc `gh issue create`: non-empty issues with unique titles/scope, spec references as defined `REQ-*` ids or existing repo-relative `docs/adr/*.md` paths, acceptance entries with valid defined REQ ids and named tests, `dependsOn` earlier-only unique indexes, optional non-empty `estimate` rendered as `Estimate: <estimate>` in `## Notes`; requires `impl` + `slice-<slice>` labels and the `Slice N — <title>` milestone, renders the implementation-task body with `Blocked by #N` and `.forge.toml` gate lines, creates sequentially, reports created issues |
| **Label bootstrap** | Forge core (setup/update, confirmed) | Offers missing canonical labels (`impl`, `slice-<name>` per concrete guide slice row, ready-for-* only when `ready_label` is set), prints `gh label create` on decline/no UI and manual commands on 422/API errors, and prints `Slice N — <title>` milestone guidance |
| **Promotion gate** | Forge core (rule) | Nothing reaches Ready without zero open blockers and a written acceptance section |
| **Dispatch gate** | Forge core (rule) | Only Ready, unblocked issues are dispatched; refusal is silent-proof (board untouched) |
| **Review-visibility gate** | Forge core (rule) | An In progress issue with a linked green-CI PR moves to In review and its draft PR is undrafted; forge never merges |
| **Quality gate** | Worker + CI | Configured `gate` commands pass with zero warnings before a PR exists |
| **Review gate** | Reviewer agent | Every acceptance criterion has a real test; no stubs/placeholders |
| **Documentation gate** | Worker + Reviewer | Docs the change makes stale (README, AGENTS.md, docs/, changelog) are updated in the same PR; the reviewer reports each drift |
| **Merge gate** | **Human** | Forge never merges or pushes to main; a PR waits for the owner |
| **Decision gate** | **Human** | Any `needs-decision` issue halts the loop; agents never guess past it |
| **Process-change gate** | **Human** | Retrospective proposals are diffs; nothing applies without approval |
| **Concurrency ceiling** | Orchestrator | At most 4 workers in flight per round |

## 8. Two control surfaces, one mechanism

The same loop modules serve both seams, so a human can intervene at any point
without leaving the model:

- **Slash commands** (`/forge plan`, `/forge dispatch N`, `/forge review N`,
  `/forge sync`, `/forge decide N …`) — human-invoked.
- **Agent tools** (`forge_plan`, `forge_sync`, `forge_dispatch`,
  `forge_review`, `forge_create_issues`) — called mid-turn by the `sdlc` skill
  to run autonomously; `forge_create_issues` is the only supported path for
  `/forge decompose` issue creation.

Organizational consequence: autonomy is a dial, not a mode. The owner can run
the loop fully hands-off and still drop into any stage with a command.

## 9. Self-improvement loop (opt-in)

```mermaid
flowchart LR
  M[Milestone complete] --> D[/forge retrospect: delivery data + telemetry/]
  D --> P[Retrospective agent: proposals as diffs]
  P --> G{Human approves?}
  G -->|yes| A[Apply: rules, references, scripts, agents]
  G -->|no| X[Discard]
  A --> N[Next milestone runs with updated process]
```

Improvement targets, in priority order: loop rules
(`.omp/skills/sdlc/rules/`), learned references
(`.omp/skills/sdlc/references/`), helper scripts, and new agents/roles —
each proposal grounded in observed evidence (findings, PR numbers, retry
stats). "No changes needed" is a valid outcome.

## 10. Cost model

Mechanical work (board reads/writes, blocker checks, promotion, CI status,
label bootstrapping/milestone guidance, deterministic issue creation, and
in the design loop: ledger rows, topic notes, contract/agenda, docs-only gate,
handoff; and `/forge trace` requirement traceability) runs in plain TypeScript
at zero LLM tokens. Tokens are spent only on
judgment tasks: design refinement and `arch` option assessment, decompose,
dispatch (code writing), review, retrospective. This makes cost predictable and
proportional to genuine reasoning, not to process overhead.

## 11. Pre-spec design loop

Before a spec slice exists, work runs through `/forge design` sessions over the
mandatory `docs/design/topics.md` ledger. One topic (`T-NNN`) per session, docs
only: the emitted contract carries a `todo init` agenda (Scope → Refine →
Decide? → Verify → Handoff), ledger status edits use `/forge design state`,
decisions are ADRs (`proposed` by agents — `/forge design adr` scaffolds the
file, ADR index, reverse index and ledger link; the human's explicit `accepted`
decision is recorded by the human-invoked `/forge design decide`, which also
updates the ADR index, reverse index and ledger link), requirements are
recorded deterministically with `/forge design req` (draft file, reverse index,
ledger link; an `accepted` requirements file is demoted to `draft`; the
statement must cite at least one goal defined in `docs/vision.md`, and every
REQ definition line is checked for a defined goal citation), content
docs move `draft -> review -> accepted` via `/forge design review <path>`
(agent or human) and the human-invoked `/forge design accept <path>`, and
out-of-scope findings are captured in the ledger. `Blocked by` is edited with
`/forge design block`/`unblock` and enforced (`start` refuses blocked topics;
next focus skips them). Ledger rows also carry product fields `Priority`,
`Owner`, and `Target`, edited with
`/forge design meta <T-NNN> <priority|owner|target> <value...>`
(`-`/`none` clears); older six-column ledgers still parse. Product records live beside the spec: `docs/risks.md`
(risks `R<n>` / assumptions `A<n>`, ids never reused, reviewed each handoff),
`docs/feedback.md` (feedback intake with decisions linked to ADRs,
requirements, or topics), `docs/planning.md` (capacity assumptions and
advisory slice estimates, not enforced), and `docs/CHANGELOG.md` (Keep a
Changelog + SemVer). `handoff` writes `docs/design/HANDOFF.md` for the next
session, where `/forge design resume` starts the named next focus. The design
ledger is **per repository** (one ledger and product-artifact set per
submodule checkout; design commands never aggregate across projects —
cross-project topics and learning are deferred to v3). Full model,
artifacts, topic state machine, transitions and gates:
[`design.md`](design.md).

Handoff to this delivery loop: a topic whose requirements and ADRs are settled
(`ready-for-spec`/`done`) becomes the scope for `/forge decompose <slice>`,
which reads the slice scope from `docs/99-implementation-guide.md` and the spec
reverse index (`docs/AGENTS.md` by default), then creates issues through the
`forge_create_issues` tool. The tool validates the structured plan, checks the
`impl` + `slice-<slice>` labels and `Slice N — <title>` milestone, renders
`.github/ISSUE_TEMPLATE/implementation-task.md` (its `## Acceptance` checklist
is the contract forge parses) with `Blocked by #N` from earlier-only
`dependsOn`, and appends the `.forge.toml` gate lines. An optional per-issue
`estimate` is plan-level only and rendered in `## Notes` as
`Estimate: <estimate>`. Setup/update bootstrap
the labels behind confirmation (manual `gh` commands on decline/no UI) and
print milestone guidance. The decompose readiness gate enforces this
deterministically: the slice resolves to
one unblocked ledger topic (by `T-NNN` or slugified title) and `/forge
decompose` refuses before emitting its prompt unless the ledger
`docs/design/topics.md` exists and parses, `/forge design check` passes, and
the topic is `ready-for-spec`/`done` and unblocked. Only documents with
frontmatter `status: accepted` are normative; `draft`/`review`/`proposed`
documents are ignored pending decisions (reported as ignored, never turned
into acceptance criteria), and no REQ/ADR is required — ADR-only or no-REQ
topics may decompose.

## 12. Traceability

The delivery loop keeps a deterministic **REQ ↔ issue ↔ named-test** thread,
zero LLM:

- **Issue contract.** An issue's `## Acceptance` section has one bullet per
  covered requirement id, each naming at least one test:

  ```markdown
  - [ ] `REQ-UI-001`: verified by `renders_home`
  - [x] `REQ-CORE-002`: verified by `stores_events` and `replays_events`
  ```

  The REQ id may carry backticks or not; test names after `verified by` are
  backticked and may be separated by commas and/or `and`. Checkbox state
  (`[ ]` / `[x]`) is ignored for tracing. Only bullets inside the
  `## Acceptance` section are read; fenced code blocks and other sections are
  ignored, and bullets without a REQ id (such as the gate line) are skipped.
  A bullet that names a REQ id without a backticked test name after
  `verified by` is reported as **missing a named test**.
- **Definitions.** Requirement ids are collected from `` `[REQ-...]` ``
  definitions under `docs/requirements/**/*.md` (the same definitions
  `/forge design check` validates).
- **`/forge trace`** reads every board issue body (`getIssueTitleAndBody`)
  and reports, sorted by REQ id:
  - rows with the defining file (`REQ-UI-001  (docs/requirements/ui.md)`),
    each referencing issue (`#12  In review  tests: foo, bar`);
  - **uncovered requirements** — defined in docs but referenced by no issue;
  - **undefined references** — REQ ids used by issues with no definition in
    `docs/requirements/`;
  - **missing named tests** — issue/REQ pairs whose acceptance bullet(s) do
    not name a backticked test.
- **Docs unavailable.** When no `docs/requirements/**/*.md` files exist, the
  trace still lists issue references and notes that requirement docs are
  unavailable; undefined/uncovered checks are skipped (no false undefined
  errors). Empty report sections print `none`; docs-based sections print
  `skipped` when requirement docs are unavailable.
- **Read-only.** `/forge trace` uses the same board state as `/forge board`,
  never mutates the board, and fails with the failing issue number when a
  body cannot be fetched.
