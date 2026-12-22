# Architecture Decision Records

Decisions that constrain the system's structure, boundaries, naming, or public
shape. Format: `NNNN-kebab-slug.md`, sequential, never renumbered.

Authority: `docs/vision.md` + `docs/requirements/` → accepted ADRs →
`docs/architecture.md` (and subsystem docs). If a design or implementation
question is not covered, ask the user and record a new ADR before proceeding.

Status lives in the ADR's YAML frontmatter:

- `status: proposed` — draft, unaccepted (what agents write)
- `status: accepted` — decided by the user

Only the allowed values are `proposed` and `accepted`. Never mark an ADR
`accepted` without the user's explicit decision.

Template:

```md
---
status: proposed
---

# NNNN — Title

## Context

What forces the decision; which requirements/ADRs constrain it.

## Options

1. Option — consequences, invariants kept/broken, migration cost, risk.
2. ...

## Decision

Chosen option and reason.

## Consequences

What becomes easier/harder; what must change.

## Supersedes / Superseded by

...
```

## Index

Every ADR file must be linked from this index.

| ADR | Status | Title |
| --- | --- | --- |
