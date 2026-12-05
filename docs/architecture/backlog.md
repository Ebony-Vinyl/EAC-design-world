# Architecture governance backlog

Only evidence-backed tasks belong here. A task is done when callers have migrated,
the old implementation has gone, checks pass, and the result is independently reviewed.

| ID | Priority / state | Problem and evidence | Completion / constraints |
| --- | --- | --- | --- |
| A01 | P1 / done | `catalog` and `open-design-library` imported one another; path consumers loaded catalog indexing | One `paths.ROOT`; old definitions removed; npm/bootstrap/startup review; cycle is zero |
| A02 | P1 / done | No automatic cycle/layer checks in package scripts or push/PR CI | Parser/resolver check, 19 guardrail tests, separate Windows/macOS CI steps; ADR-002 |
| A03 | P1 / first-pass complete | Multiple transport/state/UI/infrastructure implementations needed semantic audit | Responsibility/state/technology inventory completed; confirmed duplicates migrated, distinct stores/transports/adapters retained; transaction follow-ups remain separate |
| A04 | P1 / done | No root Agent guide or authority table at baseline | Shared authority/ownership map linked from AGENTS.md and CLAUDE.md; three fresh-session trials selected existing standards; agent-trials.md |
| A05 | P1 / done: evidence, not universal acceptance | Baseline and final full regression require actual environment/skip evidence | Baseline 420/407 passed/13 skipped; latest local and Node 22 each 545/532 passed/0 failed/13 skipped; earlier PNG/capture failures and invalid no-test attempts retained; A28/A29 remain open; progress.md |
| A06 | P2 / reviewed; no blanket split | Large engine, media, NLE export, updater and UI modules | File size alone does not justify splitting; extract only proven shared invariants (paths/motion/policy/runner); updater protocol remains A13 |
| A07 | P1 / done | Runtime version literal could drift from package metadata | Package owns version; module-load snapshot preserves maintenance/reload semantics; failing-then-passing fixture; ADR-003 |
| A08 | P1 / done | Timeline save erased in-flight edits; speed-aware head trim was wrong | Busy locks drafts and cancels old drag; source/timeline conversion; 14 browser tests passed and independent 57-assertion review; ADR-006 |
| A09 | P1 / done | HTTP preview duplicated shared CSP with arbitrary loopback ports | Private implementation deleted; 39 focused tests passed / 2 optional skips; independent HTTP/Edge old/new proof; ADR-008 |
| A10 | P2 / done | Canvas/design ran parent workspace effects; busy props overrode disabled | Root route dispatch; canvas omits templates; 10 focused tests passed; independent review; ADR-005 |
| A11 | P1 / done | Maintenance settings partially mutated before validation failed; feed ignored injected fetch | Validate next, persist, publish, then sync watcher; existing feed injection; seven regressions and independent review; ADR-007 |
| A12 | P1 / done | Template encoder had a private runner; review directly overwrote final output and accepted source aliases | Two private runners removed; explicit deadlines, staged/validated publish and BigInt file identity; 21 independent tests / 47 integrated tests passed; ADR-013 |
| A13 | P2 / investigate separately | Remote/local updater transactions repeat lock/backup/install/rollback flow | Keep remote manifest recheck timing, signed versus trusted-local distinction and recovery receipts; avoid nested locks |
| A14 | P1 / unconfirmed | Two dead-lock reclaimers may remove a newly claimed lock | First establish controlled multi-process reproduction; do not rewrite lock ownership based on static suspicion |
| A15 | P2 / done | Seven JS launch sites and one Python-embedded font probe duplicated browser selection | All eight delegate to existing browserLaunchOptions; two private candidate arrays and six Edge fallbacks removed; focused 19/19, build/architecture/Python syntax passed; Node 22 and local full suites each 545/532/0/13; independent source/isolation/evidence review accepted; ADR-017 |
| A16 | P1 / done | Engine motion amount coercion accepted values rejected during rendering | One pure clip-motion rule; old private validators/type tables deleted; rejected saves preserve memory/disk; independent 118-case review; ADR-009 |
| A17 | P1 / done | Historical revision type followed current artifact; long session keys drifted | Infer kind from immutable path; shared session normalization; five regressions and old-generator review; ADR-011 |
| A18 | P1 / done | Host reuse ignored an explicitly configured data root | Existing verifyLocalService reused with injected request; 41 focused passed / 1 skip and independent 34 passed / 1 skip; ADR-012 |
| A19 | P1 / bounded follow-up | Admitted async engine writes can outlive close and lock release | First add actual lock/write ordering regression; drain admitted writes before flush/release; B14 |
| A20 | P1 / bounded follow-up | Failed Store save leaves changed memory publishable by a later save | Fault/restart/concurrent-write baselines, then serialize commit and memory publication; never blind whole-state rollback; B15 |
| A21 | P1 / bounded follow-up | Orphan immutable revision files cause EEXIST after restart | Preserve wx and immutable history; design a compensation/recovery protocol tested across manifest failure/restart; B16 |
| A22 | P1 / policy decision | A background music job overwrites later human music selection | Proposed human-selection-wins field comparison at commit; include compose and stock setAsMusic, not whole-project revision; B17 |
| A23 | P2 / done | Stock search checked cancellation only after cache lookup | Existing abort check moved before both paths; failing-then-passing regression and independent cache review; ADR-010 |
| A24 | P1 / done | Timeline publication through a junction replaces the source entry; hardlink publication replaces the alias | Shared existing-file identity rule protects all clip/music/voice inputs before media work; 19 red-to-green cases, 117 focused passes / 2 skips; independent review accepted with 49 read-only probes; B22 / ADR-015 |
| A25 | P2 / real-host follow-up | macOS device discovery is synchronous for up to 15 seconds; desktop permission/Retina/task-publication boundaries need real-host evidence | Preserve avfoundation nonzero-listing semantics; deterministic failure/cancel cases and authorized macOS/DSH smoke before changing the device protocol |
| A26 | P2 / release acceptance | Special-path and lifecycle-disabled npm tests are separate, not the complete candidate-package combination | Extend the existing candidate verifier if required; real legal optional source bundles and actual candidate package must be supplied, not a historical v0.6.0 acceptance result |
| A27 | P1 / done | Push/PR behavioral CI listed files manually and omitted regressions | Automatic discovery covers all 59 current test files instead of 27; macOS assertions/docs corrected and unauthorized CI capture explicitly skipped; independent review and 12 condition checks; ADR-014 |
| A28 | P1 / unresolved; bounded diagnosis complete | Earlier uninstrumented Node 22 runs failed Page.captureScreenshot in the two-slide PNG export branch; later full and fixed samples did not reproduce it | Retain earlier failures, two valid passive-v2 full controls, a later uninstrumented 529/516/0/13 pass, 18 one-case samples and v5 focused evidence; no production fix established; local error-only probe awaits the next natural failure, with serial ownership and collection limits documented |
| A29 | P1 / unresolved capture defect | Windows desktop capture requested 0.3 seconds at 10fps but produced 0.1 seconds / one decoded frame | Original video independently decoded; later original-filter and same-input STARTPTS comparisons both healthy, so no proven production fix; retain native input/filter timestamps on the next natural failure; bounds unchanged, assertion now reports the actual duration |
| A30 | P1 / done | Browser-cancellation test classifies old processes as new descendants when a parent PID is reused | UTC creation ticks/BigInt reject old generations and missing evidence; real exit assertions unchanged; deterministic red then three focused green checks; independent review accepted after 133 memory checks and native CIM sampling; ADR-016 |

## Requires confirmation

The proposed A22 human-selection-wins behavior needs a product decision because it
changes automatic assignment semantics. Keep generated files even when assignment
is declined. Default host reuse without an explicit dataDir remains unchanged;
unifying the standalone/Harness and MCP default directories is a separate product
decision and is not necessary to protect an explicit directory.
