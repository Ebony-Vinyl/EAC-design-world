# Working on EAC design world

Read [the canonical implementation table](docs/architecture/canonical-implementations.md)
before selecting an implementation. The [system map](docs/architecture/system-map.md)
describes ownership and dependency direction. Track governance work in
[progress](docs/architecture/progress.md), [decisions](docs/architecture/decisions.md),
and the [backlog](docs/architecture/backlog.md).

- Use an isolated branch/worktree. Keep each migration and its checks in one commit.
- Inspect every caller before changing a shared contract. Migrate callers and remove
  the superseded implementation in the same batch; preserve actual external contracts.
- Keep persistence, revision checks, job cancellation, media staging, local-service
  identity checks, preview isolation, and signed-update verification intact.
- Do not modify `vendor/` to normalize upstream code. Licenses and optional assets
  are product constraints, not duplication to delete.
- UI components do not own persisted business state. Follow `ui/api.js` and engine
  operations. Browser-shared modules must not pull in Node or server infrastructure.
- Preserve different concepts: video projects and design revisions, HTTP/native/MCP
  transports, and separate source-library adapters are not interchangeable.
- Run `npm ci`, `npm run build`, and the focused `node --test` suites for a change.
  Run `npm run check:architecture` for dependency/cycle rules; its parser includes
  re-exports, literal dynamic imports, CommonJS and TypeScript module syntax.
  Run `npm test` before declaring a full regression pass. FFmpeg/FFprobe and an
  available Chromium are required for integration/UI tests; report actual skips.
- Record evidence, rejected alternatives, and remaining risks. Do not call a test
  passed merely because the command finished or because a plan looks correct.

Parallel agents must have explicit file ownership. Audit/review/planning agents are
read-only unless assigned implementation work. Never overwrite another agent's edits.
