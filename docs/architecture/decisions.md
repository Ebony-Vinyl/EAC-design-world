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
