# docs/ — rules for agents

Read before editing anything in `docs/`.

## Layout

| Path | Role |
| --- | --- |
| `docs/vision.md` | goals (`G<n>`, defined as `- G<n> — <text>` bullets), non-goals, success criteria — the scope frame |
| `docs/glossary.md` | one term = one definition; validated table (`Term | Definition | Avoid`) |
| `docs/adr/NNNN-*.md` | decisions; index in `docs/adr/README.md` |
| `docs/design/topics.md` | design-topic ledger (`T-NNN`) — mandatory register |
| `docs/design/T-NNN-*.md` | working note for one topic |
| `docs/requirements/` | domain requirement files (`docs/requirements/<domain>.md`, `REQ-*`); `docs/requirements/README.md` explains the format and status lifecycle |
| `docs/architecture.md` | system design (how it is built) |
| `docs/risks.md` | risks and assumptions table (`R<n>`/`A<n>` ids never reused); review each handoff |
| `docs/feedback.md` | feedback intake log (date, source, feedback, decision/link); link decisions to an ADR, requirement, or topic |
| `docs/planning.md` | capacity assumptions and slice estimates (plan-level, not enforced by forge) |
| `docs/CHANGELOG.md` | changelog (Keep a Changelog + SemVer style); `/forge changelog` drafts Done items |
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
- Product records (`docs/risks.md`, `docs/feedback.md`, `docs/planning.md`,
  `docs/CHANGELOG.md`) start with `status: draft` by convention; they are
  planning records, not normative specs.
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
- Requirements are refined, not frozen: rewording keeps the REQ id and goes
  through `review` -> user `accept`; a superseded requirement is marked
  superseded (pointing at the replacement) rather than deleted. Structure may
  be left deliberately vague ("for now") and sharpened when a later design or
  implementation needs it.
- Decisions that constrain architecture, naming, or a public shape need an ADR
  with alternatives and reasons. Agents propose (`status: proposed`); only the
  user accepts (`status: accepted`). Never set `accepted` yourself.
- Every design session reads `docs/design/topics.md` first and records
  out-of-scope findings there instead of discussing them.
- Goals live in `docs/vision.md` as `- G<n> — <text>` bullet lines (bold or
  `###` headings are also recognized); canonical form is `- G<n> — <text>`.
  Every `G<n>` mention in `docs/` must resolve to a defined goal, and every
  requirement definition line must cite at least one defined goal (e.g.
  `(G<n>)`). Goal ids are unique.
- `/forge decompose <slice>` reads the slice row in
  `docs/99-implementation-guide.md` and the reverse index below; issues follow
  `.github/ISSUE_TEMPLATE/implementation-task.md`. Only documents with
  frontmatter `status: accepted` are normative for the slice; `draft`,
  `review`, and `proposed` documents are pending decisions and are ignored
  (never turned into acceptance criteria). Non-accepted docs are reported as
  informational, not blocking, and no REQ/ADR is required to decompose.
- Implementation-guide slices under `## Slices` are validated: concrete rows
  need a unique slice name, non-empty Slice/Design topic/Scope/Gate cells, a
  `T-NNN` Design topic present in the ledger, and every REQ id in Scope must
  be defined. Placeholder rows containing `<...>` or literal `T-NNN` are
  ignored; ADR-only scopes are allowed.
- A design session never changes code or manifests — only files under `docs/`.
- Terms used in docs must exist in `docs/glossary.md`; new terms are added there.
  The glossary table is validated: each row needs a non-empty Term and
  Definition, and terms are unique case-insensitively.
- Product artifacts stay in sync: risks/assumptions live in `docs/risks.md`
  (ids never reused, reviewed each handoff), feedback in `docs/feedback.md`
  (decisions linked to ADRs, requirements, or topics), capacity/estimates in
  `docs/planning.md`, and notable changes in `docs/CHANGELOG.md`. Keep
  cross-references from these files as relative Markdown links.
- Keep cross-references as relative Markdown links; a moved or deleted doc
  updates every reference to it in the same change.
- Requirement definitions live under `docs/requirements/` and use the form
  `` `[REQ-<DOMAIN>-NNN]` ``; each id is unique, every `REQ-...` mention
  cites a defined id, and each definition line cites at least one defined goal.
  IDs allocate monotonically (`max + 1`, zero-padded) by TypeScript, never by
  an LLM scanning the docs; never renumber existing ids during a session.
  Parallel branches may allocate the same `T-NNN`/`REQ`/`ADR` id — resolve
  collisions at PR merge by renumbering the duplicate to the next `max + 1`
  and updating its links/index/reverse-index rows.
- `/forge design check` validates status headers, goals and REQ→goal traces,
  REQ ids, the glossary table, implementation-guide slices, the ADR index,
  relative links, this reverse index, ledger blockers, and duplicate
  `T-NNN`/`REQ`/`ADR` ids deterministically; `/forge design done` and
  `handoff` refuse while it reports errors.
- `/forge design req <T-NNN> <REQ-ID|DOMAIN> <statement>` and
  `/forge design adr <T-NNN> <title>` keep the requirements/ADR files, the ADR
  index and this reverse index in sync; a `DOMAIN` (letters/digits) allocates
  the next `REQ-<DOMAIN>-NNN`, an explicit `REQ-...` id is used as given,
  `req` validates that the statement cites at least one defined goal from
  `docs/vision.md` (and no undefined `G<n>`), and adding a draft requirement
  to an `accepted` requirements file demotes that file to `draft`.

## Reverse index

One row per defined `REQ-*` and per ADR. Kind is `REQ` or `ADR`; Definition is
the repo-relative file path that defines it (e.g. `docs/requirements/ui.md`,
`docs/adr/0001-slug.md`). REQ ids are `REQ-<DOMAIN>-NNN`; ADR ids are
`ADR-NNNN` (zero-padded four digits). Keep rows in sync when definitions are
added or moved.

| ID | Kind | Definition |
| --- | --- | --- |
