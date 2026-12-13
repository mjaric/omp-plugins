# forge

Spec-driven SDLC loop plugin for omp. Turns a spec-driven repo into a self-driving delivery
pipeline: decompose spec slices into GitHub issues, dispatch TDD workers, review PRs, sync a
Projects v2 board, and promote issues as blockers clear.

**Human-gated at the merge boundary**: forge dispatches, implements, and reviews; you merge.
For the organizational model — roles, authority, and control gates — see
[docs/sdlc.md](docs/sdlc.md).

## How it works

```
spec  ──decompose──▶  issues (milestone = slice)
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

Most operations run in TypeScript (GitHub SDK calls, board sync, blocker checks) — **zero LLM
tokens for mechanical work**. LLM judgment runs in subagents: workers implement (TDD, docs kept
in sync), reviewers review (`@slow` role: runs tests, attacks acceptance coverage, checks doc
drift). The main agent only orchestrates — spawns, supervises, steers errors, retains insights
for future sessions, and keeps you informed.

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
| `/forge board [filter]` | — | Board snapshot grouped by Status |
| `/forge overview` | — | One-liner per project (multi-repo) |
| `/forge dispatch <N>` | TS + orchestrator | Screen the issue, verify blockers, move card, emit the worker contract — main agent spawns one implementer subagent |
| `/forge review <N>` | TS + orchestrator | Screen the issue and comments, emit the reviewer contract — main agent spawns one slow-role reviewer |
| `/forge decide <N> <decision text>` | — | Record decision, close issue, report unblocked |
| `/forge decompose <slice>` | LLM | Spec slice → GitHub issues |
| `/forge split <N> [hint]` | LLM | One oversized issue → atomic children (one service / one activity sequence each); the parent stays open as a `tracker` blocked by every child and closes itself when they are Done |
| `/forge setup` | — | Interactive: discover boards owned by the repo's owner, detect fields, write `.forge.toml`, install skills and agents; ownership enforced at runtime |
| `/forge update` | — | Add missing skills/agents into `.omp/`; for installed files that differ from the templates, asks per file whether to refresh |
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

`forge_plan` caps `dispatchable` at 4 workers (the loop's concurrency ceiling).

## Loop skills (installed by `/forge setup`)

Setup copies two skill templates into `<repo>/.omp/skills/` — the project owns them afterwards:

- **`sdlc`** — one round per activation: `forge_sync` → `forge_plan` → dispatch up
  to 4 TDD workers via `task` (isolated worktrees) → review PRs via the forge
  `reviewer` agent (`@slow` role: reads code, runs tests, attacks acceptance
  coverage, checks docs vs implementation) → report and yield. The main agent
  orchestrates only: it steers erring subagents, retains durable insights
  (`retain`/`learn`), and keeps the user informed. Repetition comes from `/loop`
  (or the user re-asking); the skill never loops internally. Stops a round at
  milestone completion, an idle board, or `needs-decision` issues. Project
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
#   installs sdlc + retrospect skills and the agent templates,
#   and reports what it had to guess
```

Setup decides three things and tells you about each:

- **Gate** — from the manifest: `Cargo.toml` → cargo, `bun.lock`/`bunfig.toml` → `bun test`,
  `package.json` → `npm test`, `pyproject.toml` → pytest, `go.mod` → go test. An unknown
  stack gets an empty gate and a warning, not another stack's commands.
- **Columns** — matched by name against the roles. A role with no matching column falls
  back to the first one and is **named in a warning**; columns no role uses are listed too.
- **Readiness mode** — if the repo already has a `ready-for-agent` label, setup writes
  `ready_label` (and `human_label` when present), selecting just-in-time refinement.
  Otherwise the spec-upfront acceptance gate stands.

Already set up? `/forge update` adds anything newer (skills, agents) and shows
what your edits mean: any installed file that differs from its template is
listed, and each one is refreshed only when you confirm. Declining keeps your
copy; `rules/` and `references/` are never touched.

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
checkout). `/forge overview` spans all configured projects.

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
├── loop/                       # the loop seam (shared by commands and tools)
│   ├── plan.ts                 # buildForgePlan: query-only round plan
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
