---
status: draft
---

# 99 — Implementation guide

Maps settled design topics to delivery slices. `/forge decompose <slice>`
reads this guide and the spec reverse index at `docs/AGENTS.md` to turn one
slice into GitHub issues. Only documents with frontmatter `status: accepted`
are normative for decomposition; `draft`/`review`/`proposed` documents are
pending decisions and must be ignored.

## Overview

Each slice corresponds to one unblocked design topic in
`docs/design/topics.md` with status `ready-for-spec` or `done`. A slice
breaks into atomic issues using `.github/ISSUE_TEMPLATE/implementation-task.md`,
labelled `impl` and `slice-<name>`, with `Blocked by #N` dependencies.

<!-- Replace with how this project groups topics into slices and delivery order. -->

## Slices

| Slice | Design topic | Scope | Gate |
| --- | --- | --- | --- |
| `<name>` | `T-NNN` | `REQ-<DOMAIN>-NNN` ids + files/crates in scope | `<gate command from .forge.toml>` |

<!-- Add one row per delivery slice before running /forge decompose <slice>.
     /forge design check validates concrete rows (rows without <...> placeholders
     or literal T-NNN): slice names are unique, Slice/Design topic/Scope/Gate are
     non-empty, Design topic is a T-NNN in the ledger, and every REQ id in Scope
     resolves to a definition. ADR-only scopes are allowed. -->

## Estimates

Estimates are optional and plan-level: a `forge_create_issues` plan may carry
one `estimate` per issue (for example `2h` or `3 points`), rendered in the
issue `## Notes` as `Estimate: <estimate>`. Keep capacity/estimate context in
`docs/planning.md`; forge never enforces estimates.

## Acceptance criteria template

Each issue gets one checkbox per requirement, naming the test that verifies it,
plus the gate command from `.forge.toml`:

- [ ] `REQ-<DOMAIN>-NNN`: verified by `test_name`
- [ ] Gate: `<gate command from .forge.toml>`

`/forge trace` reads this section: the REQ id may be backticked or plain, and
test names after `verified by` must be backticked (separate several with
commas and/or `and`, e.g. ``verified by `a` and `b` ``). Bullets outside
`## Acceptance` and fenced blocks are ignored; a REQ bullet without a named
test is reported as missing a named test.

## Testing strategy

Keep strategy stack-neutral; adapt the tooling per stack:

- Domain logic: fast pure tests, no I/O or framework; one test per requirement
  behavior, including error paths.
- Integration boundaries: exercise the real storage/transport seam with
  deterministic fixtures; mock only external services and time.
- UI: behavior tests through the public surface; no snapshot-only proofs.
- Every acceptance criterion names a test that fails when the behavior is
  removed.

## Gates

Gate commands live in `.forge.toml` (`gate = [...]`). A slice is not done
until every gate command passes with zero warnings. Placeholder:

- `<gate command from .forge.toml>`

## Anti-patterns

- Stubs, placeholders, mocks, or TODOs in place of working behavior.
- Acceptance criteria without a named test.
- Docs left stale by a change — update them in the same PR.
- Oversized issues — split into atomic children with `/forge split`.
