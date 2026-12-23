---
name: sdlc
description: Run ONE round of the spec-driven SDLC loop — sync the board, read the plan, dispatch TDD implementers (max 4, isolated worktrees), review PRs, escalate decisions, report. Triggers on "run a round", "run one round", "run the sdlc loop", "start the sdlc loop", "pokreni petlju", "jedan krug". Designed to be driven repeatedly by `/loop`; never loops internally.
---

# SDLC Round

You run **one round per activation**. Repetition comes from `/loop` (or the
user re-asking) — never loop inside this skill. One pass, then a terse report
and yield.

The forge plugin does all deterministic GitHub work (board reads/writes,
blocker checks, CI status). You do the reasoning: what to dispatch, spawning
workers and reviewers, routing findings.

**You are the orchestrator, never the implementer, the reviewer, or the
architect.** All code writing and reviewing happens in subagents you spawn,
and architectural questions go to `arch` + the user — never to your own guess. Your jobs: drive the
board tools, spawn and supervise workers/reviewers, steer them when they err
(`write agent://<id>`), record durable insights (`retain` / `learn`) so later
sessions benefit, and keep the user informed — progress, findings, blockers.

## Tools you use

| Tool | Effect | Mutates? |
|---|---|---|
| `forge_sync` | Promote unblocked Backlog → Ready; green-CI In progress → In review (undraft PR); requested-changes In review → back to In progress (rework); merged In review → Done + local worktree/branch cleanup | Yes |
| `forge_plan` | Round plan: dispatchable / reviewable / rework / promotable / blocked / needs-decision / milestones | No |
| `forge_dispatch {issue}` | Verify unblocked, card → In progress, returns the worker prompt | Yes |
| `forge_review {number}` | Acceptance review contract (includes human review feedback) for an issue/PR | No |
| `forge_create_issues {slice, milestone?, issues}` | Validate a structured decompose plan, check `impl` + `slice-<slice>` labels and `Slice N — <title>` milestone, render the issue body, wire `Blocked by #N`, create issues sequentially; issues may carry an optional `estimate` rendered as `Estimate: ...` in `## Notes` | Yes |
| `task` | Spawn implementer (`dev-rs`/`dev-ts`/`dev-react` — the contract names it), reviewer (`reviewer`, `@slow`) or architect (`arch`, `@slow`) subagents | Yes |
| `hub` | Watch in-flight worker jobs (`wait`); route findings back (`send`) | — |

Never call `gh` for board or blocker checks — forge tools do it deterministically
and for free. Use `gh`/`read` only for spec or repo content.

The user may interleave `/forge …` commands at any point; the board is the
source of truth, so your next round simply adapts.

## The round (one pass, in order)

1. **Sync** — `forge_sync` first, so promotions and In-review moves land
   before you read state.
2. **Plan** — `forge_plan`; read every section.
3. **Stop checks** (report and yield; a human must act):
   - `needsDecision` non-empty → STOP. List the decisions, instruct
     `/forge decide N <text>` and pausing `/loop` (Esc). NEVER guess past a
     needs-decision issue.
   - Active milestone complete → STOP. Report completion, offer
     `/forge retrospect`.
   - Idle (nothing actionable, nothing in flight) → STOP. Report that the
     board is idle and the loop can be disabled.
4. **Review** everything `reviewable`:
   - `forge_review {number}` → reviewer assignment (contract + human feedback +
     spawn instruction). Spawn ONE `reviewer` subagent via `task` with the
     assignment verbatim — the forge `reviewer` agent routes through the `slow`
     model role. It reads the code, RUNS the tests, checks every criterion has
     a real test, attacks acceptance coverage (requirement behaviors the diff
     does not cover), and checks docs vs implementation (stale README/AGENTS/
     docs/changelog must be updated in the PR). Never review the diff yourself.
   - Clean → leave for the human merge (card is already In review).
   - Findings → route back to the same worker: `hub send` when the worker is
     parked, else a follow-up `task` carrying the findings. Record recurring
     finding patterns with `retain`/`learn`.
5. **Rework** everything `rework`: these were bounced from In review after a
   reviewer requested changes. Their PR already exists — route the feedback to
   the worker (`hub send` if parked, else a follow-up `task` with the contract's
   Human review feedback section) so it can push fixes. Do NOT re-dispatch.
6. **Dispatch** everything `dispatchable`, capped at 4:
   - `forge_dispatch {issue}` per issue → orchestrator contracts that already
     name the right implementer (`dev-rs`/`dev-ts`/`dev-react`, `task` as
     fallback) and the escalation protocol.
   - ONE `task` call with parallel `tasks[]`: each `isolated: true`,
     `task` = the returned prompt verbatim.
   - The contract carries the rules (branch, TDD, gate, draft PR `Fixes #N`,
     NEEDS-CLARIFICATION / NEEDS-DECISION / NEEDS-SPLIT stops). Add nothing
     unless `rules/` says so.
   - Workers update docs the change makes stale in the same PR (the contract
     requires it); the reviewer verifies — you never edit code yourself.
7. **Handle escalations** — a worker that stops with NEEDS-* returns control:
   - `NEEDS-CLARIFICATION`: answer it from the spec/ADRs with the citation and
     resume the worker; only escalate to the user when the sources do not answer.
   - `NEEDS-DECISION`: spawn ONE `arch` subagent for the assessment (options,
     tradeoffs, ADR draft). Present it to the user — the user decides and may
     propose their own solution. Record the decision (`/forge decide N <text>`
     or an issue comment + accepted ADR), then resume/re-dispatch.
   - `NEEDS-SPLIT`: the ticket is not atomic — `/forge split N`.
   Never decide architecturally yourself; never let an escalation die silently.
8. **Settle in-flight work** — if workers are still running and nothing else
   is actionable, `hub wait` on their jobs so their results land this round;
   then re-run steps 1–4 once before reporting. If waiting is unavailable,
   yield — results wake the session and the next round picks them up.

## Reporting

End every round with a terse report:

- dispatched: issue numbers + worker handles
- reviewed: PR numbers + verdict (clean / findings)
- rework: issue numbers bounced for requested changes
- blocked: issue numbers + reason
- decisions needed: issue numbers
- milestone progress: done/total for the active milestone
- next: what the next round will pick up
- insights retained: durable lessons recorded for future sessions (`retain`/`learn`)

## Project rules

Before the first dispatch of a session, read:

- `rules/*.md` — project-specific corrections (gate overrides, stack agent
  selection, extra PR conventions). They override this protocol.
- `references/*.md` — learned context from past rounds and retrospectives.
  Read when relevant to a decision.

If neither has content, this protocol stands as-is.

## Refinement, not waterfall

The loop is agile: spec, modelling/refinement, planning and implementation
are three intersecting circles, not phases. Every round may feed back:

- A review finding or a NEEDS-DECISION exposes a spec/model gap → refine the
  spec or model (with `arch` + the user), then add or edit tickets — refinement
  is exactly this: tickets get sharper each iteration, never frozen.
- Structure: epics first; a user story aims at one requirement or use case;
  when it is still too big, its activity sequences become sub-issues. Split
  until each ticket is one small atomic change that keeps the invariants
  (`/forge split N`; the parent stays a blocked tracker and closes itself when
  children are Done).
- The milestone is the focus; plan only as far ahead as it needs.
- Trace links keep the feedback honest: every ticket's `## Acceptance` bullet
  names its REQ id and the test that verifies it
  (``- [ ] `REQ-UI-001`: verified by `test_name` `` — the id may be plain,
  multiple backticked names may be separated by commas/`and`), the reviewer
  verdicts those ids, the retrospect reads the trace.
- The human is in the loop at three points: writing/refining the spec,
  deciding escalated questions, and the final code check + merge.
- **Requirements are living, not frozen.** The user tries what shipped and
  reports what does not work; a feature the user verifies as wrong UX (a flow
  that should not exist) is dropped by decision and fed back to design — the
  ticket's REQ is refined or superseded, never silently ignored. The worker or
  reviewer only reports the mismatch; the user decides.
- **Open detail is allowed.** A design may leave a definition deliberately
  vague ("for now"). Do not treat a field or summary as final because an ADR
  once mentioned it, and do not pre-build for a structure the current slice
  does not need — refine the model when a slice actually needs it.

## Decomposing a slice

`/forge decompose <slice>` emits a prompt; when you execute it, create every
issue through `forge_create_issues`, never ad-hoc `gh issue create` calls. Read
the slice row in `docs/99-implementation-guide.md` and plan the structured
payload:

- `slice`: the Slice cell from the guide row (not the `T-NNN` argument)
- `milestone`: `Slice N — <title>` matching the slice (resolved by exact title;
  if missing, tell the owner the `gh api repos/<repo>/milestones` command from
  `/forge update` guidance — do not invent a milestone)
- `issues[]`: `title`, `scope`, `specReferences` (defined `REQ-*` ids and/or
  repo-relative `docs/adr/*.md` paths), `acceptance` (one `{ reqId, test }`
  entry per REQ id with the named test that verifies it), `dependsOn` (earlier
  0-based indexes only; omit for roots), optional `notes`, optional `estimate`
  (plan-level only, e.g. `2h` or `3 points`; rendered in `## Notes`)

The tool validates the plan deterministically before any GitHub write, requires
labels `impl` + `slice-<slice>` (if missing, the error carries `/forge update`
and `gh label create` hints — run `/forge update` or have the owner bootstrap
them), renders the `.github/ISSUE_TEMPLATE/implementation-task.md` body, wires
`Blocked by #N` from `dependsOn`, appends the `.forge.toml` gate lines, and
creates issues in order. Report the returned issue numbers, dependency graph,
and root issues. No workers, no code, nothing promoted to Ready.

## Changelog, overview, and product artifacts

- `/forge overview` (zero LLM) prints one line per project: role counts plus
  the active milestone (the first milestone with open, non-done items) as
  `<milestone> done/total`; it prints `no active milestone` when none is open.
  Use it for a fast portfolio read in multi-repo workspaces.
- `/forge changelog [--milestone N|title]` drafts a Keep a Changelog-style
  `## [Unreleased]` section from Done board items, sorted by issue number,
  with a `(milestone)` suffix when present. A numeric filter `N` matches
  milestones starting with `Slice N`; any other value matches the exact
  milestone title. After a milestone completes, use the draft to update
  `docs/CHANGELOG.md` (the repo's Keep a Changelog + SemVer record).
- Product artifacts scaffolded under `docs/`: `risks.md` (risks/assumptions;
  ids never reused, review each handoff), `feedback.md` (feedback intake with
  decisions linked to ADRs/requirements/topics), and `planning.md` (capacity
  assumptions + advisory slice estimates). Workers/reviewers keep them in sync
  when a change makes them stale, as with any other doc.

## Traceability

Run `/forge trace` (read-only, zero LLM) for the **REQ ↔ issue ↔ named test**
report: per-REQ rows with issue status and tests, uncovered requirements
(defined in `docs/requirements/**/*.md` but no issue references them),
undefined references (REQ ids used by issues with no definition), and
acceptance bullets missing a named test (no backticked name after
`verified by`). When no requirement docs exist, the report notes docs are
unavailable and skips undefined/uncovered checks. Use it before reporting or
planning a round; it reads the same board state as `/forge plan`.

## Readiness mode

`.forge.toml` decides what makes an issue dispatchable, and `forge_plan` already
enforces it — never work around a held-back issue by writing acceptance to force
promotion.

- **spec-upfront** (no `ready_label`): a written `## Acceptance` section gates
  promotion. Criteria come from decompose.
- **just-in-time** (`ready_label` set): tickets are thin placeholders until
  someone plans them at pickup against the current code. The label gates them.
  A `needs-triage` placeholder is not dispatchable, and a `human_label` ticket is
  a person's work — never take it.

## Running under /loop

The intended driver:

```
/loop Run one round of the sdlc loop.
```

Each yield re-submits the prompt → the next round. The loop can dispatch,
implement, and review, but it **cannot ship**: merges stay human. Esc cancels
the current iteration; `/loop` again disables the mode.
