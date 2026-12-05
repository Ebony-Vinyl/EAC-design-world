# Architecture governance backlog

Only evidence-backed tasks belong here. A task is done when callers have migrated,
the old implementation has gone, checks pass, and the result is independently reviewed.

| ID | Priority / state | Problem and evidence | Completion / constraints |
| --- | --- | --- | --- |
| A01 | P1 / investigating | `catalog` and `open-design-library` import one another; path consumers load catalog indexing | Eliminate cycle; preserve asset restoration and all real callers; negative dependency test |
| A02 | P1 / planned | No automatic cycle/layer checks in package scripts or push/PR CI | Executable architecture check, fixture tests, CI, documented scope |
| A03 | P1 / investigating | Multiple transport/state/UI/infrastructure implementations need semantic audit | Audit before consolidating; no invented common abstractions |
| A04 | P1 / planned | No root Agent guide or authority table at baseline | Shared implementation/ownership map; link from AGENTS.md and CLAUDE.md; three fresh-session trials |
| A05 | P1 / planned | Baseline/full regression evidence not yet captured on this machine | Record actual build, pass/fail/skip counts and environment limits; separate pre-existing failures |
| A06 | P2 / planned | Large engine, media, NLE export, updater and UI modules | Evaluate cohesion/deletion test; file size alone does not justify splitting |

## Requires confirmation

No product decision has yet been identified. Add concrete questions here only when
code and callers establish that a safe behavior-preserving choice is unavailable.
