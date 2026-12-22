# docs/ — rules for agents

Read before editing anything in `docs/`.

## Layout

| Path | Role |
| --- | --- |
| `docs/vision.md` | goals (`G1..`), non-goals, success criteria — the scope frame |
| `docs/glossary.md` | one term = one definition |
| `docs/adr/NNNN-*.md` | decisions; index in `docs/adr/README.md` |
| `docs/design/topics.md` | design-topic ledger (`T-NNN`) — mandatory register |
| `docs/design/T-NNN-*.md` | working note for one topic |
| `docs/requirements/` | accepted `REQ-*` requirements |
| `docs/architecture.md` | system design (how it is built) |
| `docs/99-implementation-guide.md` | delivery slices: design topic → scope → gate; read by `/forge decompose` |
| `.github/ISSUE_TEMPLATE/implementation-task.md` | issue format for decomposed slices (`impl` + `slice-<name>`, acceptance with named tests) |

## Status headers

Every content doc starts with YAML frontmatter carrying `status`:

```md
---
status: draft
---
```

- `docs/vision.md`, `docs/glossary.md`, `docs/requirements/**/*.md`:
  `draft` | `review` | `accepted`.
- `docs/adr/NNNN-*.md`: `proposed` | `accepted`.
- Role files carry no status header: `docs/AGENTS.md`, `docs/adr/README.md`,
  `docs/design/topics.md`, `docs/design/HANDOFF.md`, and design topic notes
  `docs/design/T-NNN-*.md` (the ledger row is their status).

Agents may write `draft`, or move a content draft to `review` with
`/forge design review <path>`; only the user promotes a doc to `accepted`
(content docs with `/forge design accept <path>` after `review`, ADRs with
`/forge design decide <T-NNN> <ADR-ref>`). Never run `accept`/`decide` on your
own.

## Rules

- Requirements are normative; design notes are working state. Do not promote a
  draft requirement into `docs/requirements/` without the user's approval.
  Content docs move `draft -> review` via `/forge design review <path>` and
  `review -> accepted` only via the human-invoked `/forge design accept <path>`.
- Decisions that constrain architecture, naming, or a public shape need an ADR
  with alternatives and reasons. Agents propose (`status: proposed`); only the
  user accepts (`status: accepted`). Never set `accepted` yourself.
- Every design session reads `docs/design/topics.md` first and records
  out-of-scope findings there instead of discussing them.
- `/forge decompose <slice>` reads the slice row in
  `docs/99-implementation-guide.md` and the reverse index below; issues follow
  `.github/ISSUE_TEMPLATE/implementation-task.md`.
- A design session never changes code or manifests — only files under `docs/`.
- Terms used in docs must exist in `docs/glossary.md`; new terms are added there.
- Keep cross-references as relative Markdown links; a moved or deleted doc
  updates every reference to it in the same change.
- Requirement definitions live under `docs/requirements/` and use the form
  `` `[REQ-<DOMAIN>-NNN]` ``; each id is unique and every `REQ-...` mention
  cites a defined id. IDs are never renumbered.
- `/forge design check` validates status headers, REQ ids, the ADR index,
  relative links, and this reverse index deterministically; `/forge design done`
  and `handoff` refuse while it reports errors.
- `/forge design req <T-NNN> <REQ-ID> <statement>` and `/forge design adr
  <T-NNN> <title>` keep the requirements/ADR files, the ADR index and this
  reverse index in sync; adding a draft requirement to an `accepted`
  requirements file demotes that file to `draft`.

## Reverse index

One row per defined `REQ-*` and per ADR. Kind is `REQ` or `ADR`; Definition is
the repo-relative file path that defines it (e.g. `docs/requirements/ui.md`,
`docs/adr/0001-slug.md`). REQ ids are `REQ-<DOMAIN>-NNN`; ADR ids are
`ADR-NNNN` (zero-padded four digits). Keep rows in sync when definitions are
added or moved.

| ID | Kind | Definition |
| --- | --- | --- |
