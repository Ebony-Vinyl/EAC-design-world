# Architecture decision record

## ADR-001 — Preserve product contracts while reducing internal complexity

- Date: 2026-12-05
- Status: accepted
- Context: this is a local video/design production tool with native Harness, HTTP,
  and MCP entry points, real media execution, signed maintenance updates, and
  existing persisted projects. A new conceptual architecture cannot replace those
  contracts without evidence.
- Decision: evolve the current ESM modules in isolated, testable batches. Choose
  deletion or one existing implementation before adding an abstraction. Do not
  rename directories for appearance or merge distinct domain concepts.
- Alternatives rejected: framework replacement, monorepo/workspace conversion,
  broad file splitting, blanket compatibility removal. None fixes a demonstrated
  problem in this baseline.
- Consequences: every batch identifies callers, tests, deletion scope, and safety
  constraints. Unresolved product choices are explicitly deferred in the backlog.

## ADR-002 — Parse dependencies using the installed build tool

- Date: 2026-12-05
- Status: proposed, pending implementation and negative tests
- Context: import grep alone misses re-exports/dynamic literal imports and can count
  comments. The repository already depends on esbuild for builds.
- Proposal: use esbuild's parser/resolver hooks for first-party module inventory,
  detect cycles, and enforce documented dependency direction without a new
  dependency. Inventory process/worker and variable imports separately.
- Alternatives: a new lint/parser stack adds tooling and maintenance; handwritten
  import regex is less reliable. Neither is needed for the current modules.
- Acceptance: tests must prove legitimate imports pass and forbidden imports,
  cycles, and syntax errors fail; CI must run the check on every change.

## ADR-003 — Package metadata owns the version; runtime keeps a snapshot

- Date: 2026-12-05
- Status: accepted after independent review
- Context: package.json and a handwritten runtime literal both contained 0.6.1.
  Maintenance intentionally distinguishes code already running from files installed
  by an update, so reading the disk version on every access would break that contract.
- Decision: `src/version.mjs` reads package.json once when evaluated and retains its
  existing `VERSION` export. Existing callers and reload cache-purge behavior remain.
  package-lock metadata is validated against package.json by the release test.
- Alternatives rejected: a generated checked-in literal adds a generation/sync step;
  a live getter falsely relabels running code after files change; moving JSON reads
  to every caller duplicates snapshot timing and file-location rules.
- Evidence: the new fixture failed on the old literal (0.6.1 instead of 9.8.7), then
  passed after the change. Writing 9.8.8 leaves the cached import at 9.8.7; a new
  process reads 9.8.8. Node 22 and 26 focused tests passed. Independent review checked
  host, maintenance, updater, reload and packaging callers; no browser import chain.
- Boundary: a missing or corrupt package.json fails first import, as an incomplete
  installation should. Real Harness cache reload remains subject to optional host
  dependencies; contract harness tests do not replace that integration.
