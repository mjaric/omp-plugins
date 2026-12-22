---
name: Implementation task
about: One atomic implementation issue for a forge spec slice (scope, spec references, dependencies, acceptance with named tests)
title: ""
labels: impl
---

<!-- Created by /forge decompose <slice>; also add label slice-<name>. -->

## Scope

<!-- Exact crates/files this issue touches; explicit non-goals. -->

## Spec references

<!-- REQ ids with links to docs/requirements/*.md; ADR links (docs/adr/NNNN-*.md). -->

## Dependencies

<!-- One `Blocked by #N` line per blocker, or `None`. -->

## Acceptance

<!-- One criterion per REQ id with a named test, plus the gate from .forge.toml.
     /forge trace scans this section: REQ ids may be backticked or plain, and
     every test name after "verified by" must be backticked (comma and/or "and"
     separated when more than one). A REQ bullet without a named test is
     reported as missing a named test. -->
- [ ] `REQ-<DOMAIN>-NNN`: verified by `test_name`
- [ ] Gate: `<gate command from .forge.toml>`

## Notes

<!-- Optional: constraints, gotchas, out-of-scope follow-ups.
     forge_create_issues renders an optional plan-level `Estimate: <estimate>` line here. -->
