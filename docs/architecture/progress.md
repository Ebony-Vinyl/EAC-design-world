# Architecture governance progress

## Scope and baseline

- Started: 2026-12-05, baseline commit `5ec9898` (v0.6.1).
- Isolated worktree: `G:/EAC-design-world-architecture`.
- Branch: `refactor/architecture-governance`; original checkout remains on `main`.
- Environment: Windows, Node v26.7.0, npm 11.19.0; FFmpeg/FFprobe and Python 3.12 available.
- `npm ci --no-audit --no-fund`: passed (180 packages). npm reported an esbuild
  lifecycle-script approval notice; actual build/test results determine availability.
- Baseline `npm run build`: passed. Baseline `npm test`: 420 tests, 407 passed,
  0 failed, 13 skipped, 0 cancelled (68.85 seconds). Raw logs and timestamps are
  in ignored `artifacts/architecture/baseline-{build,tests}.log` and
  `baseline-results.json`; Node v26.7.0, not the CI Node 22 matrix.
- Initial syntax-parsed inventory: 79 first-party JS/JSX modules, 420 literal import
  edges across `src`, `ui`, `plugin`, and `scripts`; one cycle:
  `src/catalog.mjs -> src/open-design-library.mjs -> src/catalog.mjs`.
- Vendor assets are inventoried as external inputs, not first-party modules.

## Batches

| Batch | State | Evidence / next step |
| --- | --- | --- |
| 0. Inventory and behavioral baseline | In progress | Three independent read-only audits; existing docs/history/CI inspected; build passed, 407 baseline tests passed / 13 skipped |
| 1. Remove confirmed cycles and establish enforceable boundaries | Complete | One pure paths authority; 11 superseded root definitions removed; all callers migrated; npm bootstrap preserved; 19 rejection tests and CI; independent path/guard reviews |
| 1a. Version metadata authority | Complete | Runtime snapshot from package.json; failing-then-passing fixture; Node 22/26 focused checks and independent reload/packaging review |
| 2a. UI request ownership and busy controls | Complete | Three new tests failed first; production build and 10 focused tests passed; independent route/helper review; ADR-005 |
| 2b. Timeline draft and speed-aware head trim | Complete | New cases first 1 passed / 5 failed, then all 14 export/UI tests passed on Node 22; build/architecture passed; independent review plus 57 assertions; ADR-006 |
| 2c. Maintenance settings and feed wiring | Complete | Seven new entry regressions failed first, then 11/11 passed; implementation focused 70 passed / 5 skipped; integrated 38 passed / 5 skipped; independent failure/timer review; ADR-007 |
| 2d. Shared HTTP/browser preview policy | Complete | Private CSP removed; implementation 39 passed / 2 optional skips; independent Edge old/new failure proof plus 13 passed / 1 skip; ADR-008 |
| 2e. Shared clip-motion contract | Complete | Save/render regression failed first; combined professional/provider/render-motion 49 passed; independent 118-case old-renderer equivalence review; ADR-009 |
| 2f. Provider cancellation before cache | Complete | New cached-hit regression failed first; combined 49 tests passed; independent real-provider-function cache/cancellation checks; ADR-010 |
| 2g. Historical artifact kind and session normalization | Complete | Five regressions failed first; independent old-generator manifest review; integrated 23 tests had 22 passed / 1 screenshot protocol failure, isolated export recheck 3/3 passed; final suite pending; ADR-011 |
| 2h. Explicit host data-root identity | Complete | Nine new cases first 4 passed / 5 failed, then 9/9 passed; focused 41 passed / 1 skip; independent 34 passed / 1 skip plus 11 HTTP probes; ADR-012 |
| 2i. Shared media execution and review publication | Complete | Two private runners deleted; 21 tests independently passed on Node 22, including real Windows aliases, plus 18 identity/error/abort probes; integrated media/render/review 47/47 passed; ADR-013 |
| 2. Consolidate proven duplicate business/infrastructure logic | Planned | Verify callers, establish regression cases, migrate and delete replacements |
| 3. Independent review and three fresh-session planning trials | Planned | Use recent real requests; check chosen standard and forbidden alternatives |
| 4. Final regression, before/after and remaining task review | Planned | Commit each effective batch separately; report only verified results |

## Verified intermediate regression

- Paths, version and initial guardrails: production build passed; full Node 22.23.5
  suite passed, 443 tests / 430 passed / 0 failed / 13 skipped (67.34 seconds).
  Evidence: `artifacts/architecture/batch1-{build,node22-tests}.log` and
  `batch1-results.json`. Subsequent guardrail review added two combination cases;
  all 19 guardrail tests passed and Node 22 architecture scan reported 82 modules,
  439 imports, 0 cycles, 0 violations.
- Initial inventory scope excluded Vite config and the not-yet-created checker/paths
  modules. Raw before/after module or edge totals therefore are not a complexity
  reduction claim; the confirmed comparable improvement is one cycle to zero.

## Operating loop

Scan -> inspect callers -> compare alternatives -> capture behavior -> migrate all
callers -> delete replacement -> independent review -> validate -> enforce -> record.
Product decisions and destructive migrations go to the backlog while independent
safe work continues. No release, production update, or upstream push is authorized.
