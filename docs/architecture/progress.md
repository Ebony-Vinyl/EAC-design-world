# Architecture governance progress

## Scope and baseline

- Started: 2026-12-05, baseline commit `5ec9898` (v0.6.1).
- Isolated worktree: `G:/EAC-design-world-architecture`.
- Branch: `refactor/architecture-governance`; original checkout remains on `main`.
- Environment: Windows, Node v26.7.0, npm 11.19.0; FFmpeg/FFprobe and Python 3.12 available.
- Media diagnostics use the installed FFmpeg/FFprobe
  `2026-10-29-git-31ba826726-essentials_build-www.gyan.dev`; results do not establish
  identical device behavior on another FFmpeg build or a macOS host.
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
| 0. Inventory and behavioral baseline | Complete for this pass | Three independent read-only audits; docs/history/CI, state/capability maps and all requested governance areas inventoried; baseline build and 407 tests passed / 13 skipped |
| 1. Remove confirmed cycles and establish enforceable boundaries | Complete | One pure paths authority; 11 superseded root definitions removed; all callers migrated; npm bootstrap preserved; 19 rejection tests and CI; independent path/guard reviews |
| 1a. Version metadata authority | Complete | Runtime snapshot from package.json; failing-then-passing fixture; Node 22/26 focused checks and independent reload/packaging review |
| 2a. UI request ownership and busy controls | Complete | Three new tests failed first; production build and 10 focused tests passed; independent route/helper review; ADR-005 |
| 2b. Timeline draft and speed-aware head trim | Complete | New cases first 1 passed / 5 failed, then all 14 export/UI tests passed on Node 22; build/architecture passed; independent review plus 57 assertions; ADR-006 |
| 2c. Maintenance settings and feed wiring | Complete | Seven new entry regressions failed first, then 11/11 passed; implementation focused 70 passed / 5 skipped; integrated 38 passed / 5 skipped; independent failure/timer review; ADR-007 |
| 2d. Shared HTTP/browser preview policy | Complete | Private CSP removed; implementation 39 passed / 2 optional skips; independent Edge old/new failure proof plus 13 passed / 1 skip; ADR-008 |
| 2e. Shared clip-motion contract | Complete | Save/render regression failed first; combined professional/provider/render-motion 49 passed; independent 118-case old-renderer equivalence review; ADR-009 |
| 2f. Provider cancellation before cache | Complete | New cached-hit regression failed first; combined 49 tests passed; independent real-provider-function cache/cancellation checks; ADR-010 |
| 2g. Historical artifact kind and session normalization | Complete | Five regressions failed first; independent old-generator manifest review; 23-test integration had one screenshot protocol failure; isolated export 3/3 and local npm suite passed, original failure retained as A28; ADR-011 |
| 2h. Explicit host data-root identity | Complete | Nine new cases first 4 passed / 5 failed, then 9/9 passed; focused 41 passed / 1 skip; independent 34 passed / 1 skip plus 11 HTTP probes; ADR-012 |
| 2i. Shared media execution and review publication | Complete | Two private runners deleted; 21 tests independently passed on Node 22, including real Windows aliases, plus 18 identity/error/abort probes; integrated media/render/review 47/47 passed; ADR-013 |
| 2j. Automatic behavioral CI discovery | Complete | All 59 files discovered versus 27 previously covered; independent safety/platform review and 12 skip-condition probes; Node 22 guardrails 22/22 passed; full export failure retained for diagnosis; ADR-014 |
| 2k. Timeline/review physical input identity | Complete | One shared guard; 19 new cases red 6/13, green 19/19; Node 22 focused 117 passed / 2 skipped plus engine 3/3; independent source review and 49 read-only probes accepted; ADR-015 |
| 2l. Generation-aware cancellation-test ancestry | Complete | One deterministic red case then identity and original real browser-cancel checks passed 3/3; independent review accepted after 133 memory checks and CIM serialization sampling; production unchanged; ADR-016 |
| 2m. Developer browser-policy duplication and obsolete plans | Complete | Eight launch sites delegate to browserLaunchOptions; two completed, unreferenced plans removed; corrected tests first failed 13 / passed 3, then passed 16/16 plus three platform cases; build/Python syntax/architecture passed; both full suites 545/532/0/13; independent source/isolation/evidence review accepted; ADR-017 |
| 2. Consolidate proven duplicate business/infrastructure logic | Complete for bounded batches | Callers migrated and replaced implementations deleted in 2a–2m; remaining transaction/product work explicitly scoped in backlog |
| 3. Independent review and three fresh-session planning trials | Complete for this pass | Three new planning sessions and four actual rejection probes complete; product, CI, report and test-infrastructure reviews accepted; platform/transaction limits explicit |
| 4. Final regression, before/after and remaining task review | Complete for this pass | A15 Node 22/local full suites passed with the original 13 skips and independent review accepted; all earlier failed/invalid attempts retained; A28 has no captured native failure or justified production workaround |

## Deliverable index

- [Before/after, user-visible changes and remaining bugs](before-after.md).
- [Canonical implementation table](canonical-implementations.md), linked by the
  root AGENTS.md and CLAUDE.md.
- [System and dependency map](system-map.md) and [state/audit inventory](audit-inventory.md).
- [Three fresh-session planning trials and actual rejection probes](agent-trials.md).
- [Decisions and compatibility evidence](decisions.md); [remaining task pool](backlog.md).

## Final integration evidence

The latest A15 cleanup checks used HEAD `c05937c` plus the eight caller edits and
new isolated entry tests. Both complete suites ran sequentially without screenshot
instrumentation. Only governance documentation changed afterward.

| Latest command / runtime | Actual outcome | Raw local evidence under artifacts/architecture |
| --- | --- | --- |
| Pinned Node v22.23.5, serial `node --test --test-concurrency=1 tests/*.test.mjs` | 545 tests; 532 passed, 0 failed, 13 skipped, 0 cancelled; 158.17s; exit 0 | cleanup-node22-tests.log / cleanup-node22-result.json |
| `npm test`, Node v26.7.0, concurrency 2 | 545 tests; 532 passed, 0 failed, 13 skipped, 0 cancelled; 81.71s; exit 0 | cleanup-npm-tests.log / cleanup-npm-result.json |

The original 13 skips are unchanged; compared with baseline, 125 tests were added.
cleanup-validation.json checks both final counts, native exit codes, all 16 launcher
cases and the 13 named skips. npm ci, build, Python AST and architecture passed;
the latter reports 83 modules / 446 imports / zero cycles or violations. Evidence:
cleanup-{npm-ci.log,build.log,architecture.log,checks.json}. The eight launch tests
use real entry source with side effects isolated and stop before browser launch;
they do not establish successful demo rendering or font/preview generation.

Independent read-only review accepted the eight migrations, fail-closed test
isolation and two plan deletions, and checked both original full logs and result
JSONs without rerunning them. Its remaining cleanup finding was corrected against
plugin/client.js: the retained Harness guide now describes enabled Design mode
and recommendations that do not disappear merely because the draft has text.

A28's bounded follow-up did not reproduce the native screenshot failure. Two
passive-v2 complete Node 22 runs, current exporter and baseline-exporter-only,
each passed 529 tests / 516 passed / 13 skipped, with five successful captures.
A later uninstrumented run also passed 529/516/0/13 (157.79s). The fixed six-round
current-v4 / baseline-v4 / uninstrumented experiment passed all 18 original
first-deck invocations; these are one-case samples, not full suites. Two earlier
v4 CLI attempts exited zero without TAP execution and are explicitly invalid.
The baseline control replaces only design-export.mjs in memory, not the checkout.

The local v5 error-only probe passed the three exporter tests, attributing six
exports/browser processes and five screenshots. Analyzer self-checks reject
missing v5 IDs, owner loss and duplicate PPTX slides; v2/v4 remain aggregate-only.
Bounded-detach and delayed-spawn ownership checks are synthetic diagnostics, not
a reproduced screenshot failure. The probe supports serial exports only; failed
page-session acquisition can prevent browser-level sampling. All raw evidence
and draft probes remain ignored under artifacts/architecture/a28-cdp-20261205/.
No production export, browser flag, viewport, retry or assertion was changed.

The earlier closing runs below used source/tests at `7d3da94`, sequentially,
without a preload or screenshot instrumentation. They remain historical evidence.

| Command / runtime | Actual outcome | Raw local evidence under artifacts/architecture |
| --- | --- | --- |
| `npx --yes --package=node@22.23.5 -- node --test --test-concurrency=1 tests/*.test.mjs` | 529 tests; 515 passed, 1 failed, 13 skipped, 0 cancelled; 160.87 seconds; exit 1 | verified-node22-tests.log / verified-node22-result.json |
| `npm test`; Node v26.7.0, concurrency 2 | 529 tests; 516 passed, 0 failed, 13 skipped, 0 cancelled; 80.95 seconds; exit 0 | verified-npm-tests.log / verified-npm-result.json |

The sole failure in that earlier Node 22 run was PNG export returning
`Protocol error (Page.captureScreenshot): Unable to capture screenshot`, not A30
or a new claimed process leak. Both new
ancestry cases and the real browser-cancellation case passed in that full run.
The exporter and browser source remain unchanged from baseline; this is not proof
that the failure is harmless or repaired. A28 stays open. B21's earlier one-frame
capture also remains open. The bounded follow-up above retains every valid,
invalid and failed result; later healthy samples do not establish a repair.

That earlier local suite added 109 tests with the same 13 skips; the latest count
is above. The skips still cover macOS-only voice/capture (3), real
Harness/client dependencies (5), legal optional motion bundles (2), and local ASR (3).
Full-suite failure evidence from every earlier attempt is retained below and in
the ignored raw logs. These are verified local outcomes, not macOS/DSH/release
acceptance or a claim that all product findings are fixed.

- After B22's shared identity change, production build and architecture checks
  passed again: 83 modules, 440 imports, 0 cycles, 0 violations. Node 22.23.5
  architecture/path regressions passed 22/22 with no skips. Evidence:
  artifacts/architecture/closure-{build.log,architecture.log,build-result.json}
  and closure-node22-guardrails.log. These focused checks are not a full-suite pass.
- B22 independent review accepted the exact source/test diff and ran 49 read-only
  Node 22 probes: 16 existing-file identities, 17 helper boundaries and 16 isolated
  entry checks. The reviewer's first adapter attempt stopped; only remaining entry
  checks resumed after its correction. No media process or independent 40-test
  suite was run by that reviewer. The implementation's existing focused log
  genuinely contains all 40 publication tests passing and is attributed to that
  run, not relabeled as independent execution.
- Clean npm install passed (180 packages); production build passed. The existing
  esbuild lifecycle-approval notice remains an environment notice; the actual
  build succeeded. No dependency or vendor changes were made.
- Integrated architecture: 83 modules / 440 imports / 0 cycles / 0 violations.
  The count scope differs from the baseline; do not treat edge/module totals as
  a measured complexity reduction. Node 22 guardrails/paths: 22 passed, no skips.
- First final Node 22.23.5 serial full-suite attempt: 508 tests, 494 passed,
  1 failed, 13 skipped, 0 cancelled (162.85 seconds). The existing two-slide deck
  export hit Page.captureScreenshot's "Unable to capture screenshot" protocol
  error. Bounded diagnosis did not establish a cause; this attempt is not a regression pass.
  Evidence: artifacts/architecture/final-node22-tests.log and final-node22-result.json.
- Those 13 skips: macOS-only voice/capture (3), unavailable real Harness/client
  dependencies (5), absent legal optional motion bundles (2), local ASR model (3).
  Mock hosts, synthetic optional fixtures and Windows checks do not establish
  macOS, real DSH, full optional bundles or real ASR acceptance.
- Required npm test run on local Node v26.7.0, concurrency 2: passed, 508 tests,
  495 passed, 0 failed, 13 skipped, 0 cancelled (86.07 seconds). This uses the same
  Node version/discovery/concurrency as the baseline, adding 88 tests without
  increasing skips. Evidence: artifacts/architecture/final-npm-tests.log and
  final-npm-result.json. This success does not erase the retained Node 22 failure.
- One Node 22.23.5 serial diagnostic full follow-up used the existing passive
  in-memory export preload: 508 tests, 493 passed, 1 failed, 14 skipped, no
  cancellations (194.70 seconds). All five exporter screenshot calls succeeded,
  including PNG and both PPTX slides. Windows desktop capture instead failed its
  duration assertion; that assertion did not print the observed value, so the
  failed file's duration is unknown. No production workaround or assertion
  relaxation was made. This is another failed run, not a Node 22 acceptance pass.
  The extra skip was the npm archive round trip: directly invoking the cached
  Node executable did not provide npm CLI discovery as the original npx run did.
  Evidence: final-node22-diagnostic-{tests.log,result.json},
  final-node22-capture-summary.json and export-diagnostics-20261205/final-full-preload/
  under artifacts/architecture. The preload can affect timing; its successful
  screenshots do not resolve the original uninstrumented failure.
- Follow-up desktop diagnosis executed the original public API once at the same
  0.3 seconds / 10fps. It reproduced a 0.1-second, one-frame video; FFprobe's
  decoded frame count agreed. The retained output and report are under
  artifacts/architecture/desktop-duration-diagnostic/. This establishes a real
  duration defect for that Windows capture, not its root cause.
- Independent desktop diagnosis confirmed the original output has one packet and
  one decoded frame. One instrumented original-API capture and one same-input
  original-filter/STARTPTS split comparison were both healthy at 0.3 seconds /
  three decoded frames. The healthy input was already normalized to zero before
  the filter; this does not prove what occurred in the failed capture. No
  timestamp/filter/encoding workaround was justified or applied. A29/B21 remains
  open; the unchanged test bounds now print the observed duration if they fail.
  Full evidence is desktop-duration-diagnostic/agent-{findings.md,summary.json}.
- Export's existing success assertion now includes the requested format in its
  failure message. Along with the desktop duration message, this changes only
  diagnostics; no test condition, retry, timeout or production behavior changed.
- Post-B22 uninstrumented full runs at a269762 completed sequentially. Node
  22.23.5 serial: 527 tests, 513 passed, 1 failed, 13 skipped (162.04 seconds).
  Node v26.7.0 npm test: 527 tests, 514 passed, 0 failed, 13 skipped (79.50 seconds).
  The sole Node 22 failure was the browser-cancellation ownership assertion.
  Its alleged remaining child PID 3980 was an adb process created at 17:55:19,
  predating the suite's 18:48:59 start. The process remained intact after focused
  validation. This proves that PID was not a child of this recording; it does not
  establish a production cancellation leak. Evidence: closure-node22-{tests.log,
  result.json}, closure-npm-{tests.log,result.json}, process-identity-observation.json.
- A30 corrects only that test's process-tree observation. Exact UTC birth ticks
  reject older generations linked by reused parent IDs; missing times fail rather
  than silently pass. A one-tick stale-generation fixture failed with the original
  traversal, then both new pure cases plus the existing real capture cancellation
  passed 3/3 on Node 22. Logs: process-identity-{red,green}.log. No production kill
  behavior, exit assertion, timeout or retry was weakened.
- A30 independent review accepted after 133 Node 22 memory checks, including 120
  snapshot permutations, and native read-only CIM serialization sampling. It did
  not rerun the browser test or either full suite. The original failed snapshot
  was not retained, so PID 4816's exact role cannot be reconstructed; the earlier
  birth of adb and the stale-generation counterexample establish the test defect.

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

## Commit index

Every implementation batch contains its caller migration and focused regression
checks. The last documentation batch records cross-batch evidence and limits.

| Commit | Completed batch |
| --- | --- |
| `e48680c` | Baseline, ownership inventory and governance entry points |
| `00ac281` | Package-owned version metadata and running snapshot |
| `c93e003` | Pure installation paths, removed cycle and enforceable boundaries |
| `07d6113` | Routed request ownership and busy controls |
| `ca40e6c` | Pending timeline saves and speed-aware head trimming |
| `babc132` | Maintenance validate/persist/publish and feed injection |
| `a1e7f62` | Shared HTTP/browser preview policy |
| `7d0e34c` | Shared save/render motion contract |
| `d8eb484` | Cancellation before stock-cache lookup |
| `7a84481` | Immutable historical content kinds and session normalization |
| `8b8825a` | Explicit host data-root identity verification |
| `dded4ee` | Shared media runner and staged review publication |
| `bfd6ba2` | Automatic full-suite CI discovery and explicit platform boundaries |
| `2d9d29c` | Independently checked comparisons, ownership inventory and fresh Agent trials |
| `b3c534e` | Capture/export assertion context and retained unresolved diagnosis evidence |
| `a269762` | Shared physical source identity, timeline input protection and 19 regressions |
| `7d3da94` | PID-generation-aware test ancestry, deterministic regressions and native cancellation proof |
| `c05937c` | Retained closing outcomes, unresolved Node 22 export failure and diagnostic boundaries |

## Operating loop

Scan -> inspect callers -> compare alternatives -> capture behavior -> migrate all
callers -> delete replacement -> independent review -> validate -> enforce -> record.
Product decisions and destructive migrations go to the backlog while independent
safe work continues. No release, production update, or upstream push is authorized.
