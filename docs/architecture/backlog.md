# Architecture governance backlog

Only evidence-backed tasks belong here. A task is done when callers have migrated,
the old implementation has gone, checks pass, and the result is independently reviewed.

| ID | Priority / state | Problem and evidence | Completion / constraints |
| --- | --- | --- | --- |
| A01 | P1 / done | `catalog` and `open-design-library` imported one another; path consumers loaded catalog indexing | One `paths.ROOT`; old definitions removed; npm/bootstrap/startup review; cycle is zero |
| A02 | P1 / done | No automatic cycle/layer checks in package scripts or push/PR CI | Parser/resolver check, 19 guardrail tests, separate Windows/macOS CI steps; ADR-002 |
| A03 | P1 / investigating | Multiple transport/state/UI/infrastructure implementations need semantic audit | Audit before consolidating; no invented common abstractions |
| A04 | P1 / planned | No root Agent guide or authority table at baseline | Shared implementation/ownership map; link from AGENTS.md and CLAUDE.md; three fresh-session trials |
| A05 | P1 / planned | Baseline/full regression evidence not yet captured on this machine | Record actual build, pass/fail/skip counts and environment limits; separate pre-existing failures |
| A06 | P2 / planned | Large engine, media, NLE export, updater and UI modules | Evaluate cohesion/deletion test; file size alone does not justify splitting |
| A07 | P1 / done | Runtime version literal could drift from package metadata | Package owns version; module-load snapshot preserves maintenance/reload semantics; failing-then-passing fixture; ADR-003 |
| A08 | P1 / done | Timeline save erased in-flight edits; speed-aware head trim was wrong | Busy locks drafts and cancels old drag; source/timeline conversion; 14 browser tests passed and independent 57-assertion review; ADR-006 |
| A09 | P1 / ready | HTTP preview duplicates shared CSP with arbitrary loopback ports | Delete private policy; actual HTTP/resource regression; preserve optional asset base and opaque origins |
| A10 | P2 / done | Canvas/design ran parent workspace effects; busy props overrode disabled | Root route dispatch; canvas omits templates; 10 focused tests passed; independent review; ADR-005 |
| A11 | P1 / ready | Maintenance settings partially mutate before a later validation fails; feed ignores injected fetch | Validate all settings then commit; wire existing feed dependency; entry-level rejection/injection tests |
| A12 | P1 / ready | Template encoder has a private process runner; review sheet writes final target directly | Reuse media runner with explicit deadlines; staged/validated publish; preserve old output on failure/cancel |
| A13 | P2 / investigate separately | Remote/local updater transactions repeat lock/backup/install/rollback flow | Keep remote manifest recheck timing, signed versus trusted-local distinction and recovery receipts; avoid nested locks |
| A14 | P1 / unconfirmed | Two dead-lock reclaimers may remove a newly claimed lock | First establish controlled multi-process reproduction; do not rewrite lock ownership based on static suspicion |
| A15 | P2 / planned | Some smoke/verification browser discovery differs from production helper | Inspect each intended browser contract before migration; no blanket replacement |

## Requires confirmation

No product decision has yet been identified. Add concrete questions here only when
code and callers establish that a safe behavior-preserving choice is unavailable.
