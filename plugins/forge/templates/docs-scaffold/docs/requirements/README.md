---
status: draft
---

# Requirements

Normative requirements for this project. Store one file per domain:
`docs/requirements/<domain>.md` (for example `docs/requirements/ui.md`).

## Status lifecycle

Every content doc under `docs/requirements/` starts with YAML frontmatter
carrying `status`:

```yaml
---
status: draft
---
```

Allowed values are `draft`, `review`, and `accepted`.

- Agents write `draft`; adding a new requirement to an `accepted` file demotes
  that file to `draft` because the new statement is not accepted yet.
- `/forge design review docs/requirements/<domain>.md` moves a completed draft
  to `review` (agents or the human may run it; an `accepted` doc is never
  demoted).
- Only the human runs `/forge design accept docs/requirements/<domain>.md`
  (requires `review`) to make the file normative.
- `/forge decompose` treats only `status: accepted` requirement files as
  normative; `draft` and `review` docs are reported as ignored pending
  decisions, never as acceptance criteria.

## Definition form

Write each requirement as one normative line using RFC 2119 keywords and a
unique id of the form `` `REQ-<DOMAIN>-NNN` ``:

```markdown
- `[REQ-<DOMAIN>-NNN]` The <subject> MUST <behavior>. (<goal-id>)
```

Rules validated by `/forge design check`:

- Each id has exactly one definition under `docs/requirements/`; ids are never
  renumbered.
- Every definition line cites at least one goal id defined in
  `docs/vision.md` (goal ids have the form `G<number>`), and every goal id
  mentioned in `docs/` must resolve to a definition.
- Keep the reverse index in `docs/AGENTS.md` in sync: one row per requirement
  id (`REQ` kind) with the defining file path.
- Fenced code blocks and HTML comments are ignored by the requirement and goal
  scans.

## Recording requirements

Record a definition deterministically from a design topic:

```text
/forge design req <T-NNN> <REQ-ID|DOMAIN> "<statement>"
```

Pass a `DOMAIN` (letters/digits, e.g. `UI`) to auto-allocate the next
`REQ-<DOMAIN>-NNN` (`max + 1` across defined ids for that domain; a lowercase
suffix such as `001a` counts as base `001`), or an explicit `REQ-...` id when
one must be named. Ids allocate monotonically by TypeScript, never by an LLM
scanning the docs; never renumber existing ids during a session. Parallel
branches may allocate the same id — resolve collisions at PR merge by
renumbering the duplicate to the next `max + 1` and updating its
links/index/reverse-index rows; `/forge design check` flags duplicate `T-NNN`,
`REQ`, and `ADR` ids.

The command validates the topic, id shape, global uniqueness, and goal
citations against `docs/vision.md` before writing. It creates or appends
`docs/requirements/<domain>.md` with `status: draft` (demoting an `accepted`
file), upserts the reverse-index row in `docs/AGENTS.md`, and links the file
from the topic.

Promotion is human-gated:

```text
/forge design review docs/requirements/<domain>.md   # draft -> review (agent or human)
/forge design accept docs/requirements/<domain>.md   # review -> accepted (human only)
```

## Acceptance criteria

Every delivery issue in `## Acceptance` cites one requirement id per criterion
and names the test that verifies it:

```markdown
- [ ] `REQ-<DOMAIN>-NNN`: verified by `test_name`
- [ ] Gate: `<gate command from .forge.toml>`
```

`/forge trace` maps requirement ids across `docs/requirements/`, GitHub issues,
and named tests; it reports uncovered requirements, undefined references, and
acceptance bullets without a named test.
