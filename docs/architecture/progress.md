# Architecture governance progress

## Scope and baseline

Started 2026-12-05 at `5ec9898` (v0.6.1), in isolated branch `refactor/architecture-governance`
at `G:/EAC-design-world-architecture`; original checkout untouched. Initially kept local; the user-authorized PR handoff is recorded below. No merge, release or running DSH update.
Windows: Node 26.7.0, npm 11.19.0, Python 3.12; FFmpeg/FFprobe
`2026-10-29-git-31ba826726-essentials_build-www.gyan.dev`. Other builds/hosts need their own device evidence.

## Deliverable index

- [OpenMotion public behavior coverage](openmotion-parity.md): explicit current/partial/missing acceptance; no full-parity claim.
- [Canonical implementations](canonical-implementations.md): what callers reuse.
- [System map](system-map.md): ownership and dependency rules; [audit inventory](audit-inventory.md): B01–B22.
- [Decisions](decisions.md): ADR-001–031 and rejected alternatives; [backlog](backlog.md): A01–A45 status/next steps.
- [Before/after](before-after.md): observable changes; [Agent trials](agent-trials.md): three fresh plans/four rejection probes.

A15 checked `c05937c` plus caller/test edits later committed as `830003b`; only docs changed afterward.
Use `git log --oneline 5ec9898..HEAD` for the commit index. Full earlier narrative is retained at `830003b`;
current documents do not repeat each other's batch tables. Open transaction/product work remains in backlog.

## Governance integration evidence before the production workflow

Commands: local Node 26 uses `npm test` (concurrency 2); pinned Node 22.23.5 uses
`npx --yes --package=node@22.23.5 -- node --test --test-concurrency=1 tests/*.test.mjs`.
Counts below are **total / passed / failed / skipped**; all runs had zero cancellations.
Evidence paths are relative to ignored `artifacts/architecture/`; rows are executed runs, not acceptance by inference.

| Run / runtime | Counts | Seconds | Raw evidence |
| --- | --- | ---: | --- |
| Baseline / Node 26 | 420 / 407 / 0 / 13 | 68.85 | baseline-tests.log, baseline-results.json |
| Paths/version/initial guardrails / Node 22 | 443 / 430 / 0 / 13 | 67.34 | batch1-node22-tests.log, batch1-results.json |
| First closing / Node 22 | 508 / 494 / 1 / 13 | 162.85 | final-node22-tests.log, final-node22-result.json |
| First closing / Node 26 | 508 / 495 / 0 / 13 | 86.07 | final-npm-tests.log, final-npm-result.json |
| Passive diagnostic / Node 22 | 508 / 493 / 1 / 14 | 194.70 | final-node22-diagnostic-tests.log, final-node22-diagnostic-result.json |
| Post-B22 / Node 22 | 527 / 513 / 1 / 13 | 162.04 | closure-node22-tests.log, closure-node22-result.json |
| Post-B22 / Node 26 | 527 / 514 / 0 / 13 | 79.50 | closure-npm-tests.log, closure-npm-result.json |
| Post-A30 / Node 22 | 529 / 515 / 1 / 13 | 160.87 | verified-node22-tests.log, verified-node22-result.json |
| Post-A30 / Node 26 | 529 / 516 / 0 / 13 | 80.95 | verified-npm-tests.log, verified-npm-result.json |
| Current exporter, passive-v2 / Node 22 | 529 / 516 / 0 / 13 | 173.66 | a28-cdp-20261205/current-full-v2/{tests.log,result.json} |
| Baseline exporter only, passive-v2 / Node 22 | 529 / 516 / 0 / 13 | 157.68 | a28-cdp-20261205/baseline-full-v2/{tests.log,result.json} |
| Later uninstrumented / Node 22 | 529 / 516 / 0 / 13 | 157.79 | a28-cdp-20261205/current-full-uninstrumented/{tests.log,result.json,validation.json} |
| A15 cleanup, uninstrumented / Node 22 | 545 / 532 / 0 / 13 | 158.17 | cleanup-node22-tests.log, cleanup-node22-result.json |
| A15 cleanup, uninstrumented / Node 26 | 545 / 532 / 0 / 13 | 81.71 | cleanup-npm-tests.log, cleanup-npm-result.json |

The original 13 skips remain: macOS voice/capture (3), real Harness/client dependencies (5),
legal optional motion bundles (2), local ASR (3). The passive diagnostic's extra skip was npm
archive CLI discovery when directly invoking cached Node; it is not the standard npx environment.
The final governance full runs add 125 tests to baseline; cleanup-validation.json checks native exits, counts,
16 isolated launcher cases and 13 named skips. The reviewer inspected those logs/JSONs without rerunning them.

npm ci, build, Python AST and architecture passed for A15; raw evidence is
cleanup-{npm-ci.log,build.log,architecture.log,checks.json}. Architecture is 83 modules / 446 imports /
zero cycles or violations. Baseline inventory was 79/420 with one cycle; scan scope grew, so only
one-to-zero cycles is a comparable reduction. No dependency, vendor, transport or data-format migration occurred.
Entry tests stop at mock launch; they do not run mutation-heavy demos or generate tracked previews/fonts.

Docs-only compaction after `830003b`: npm ci, build, architecture and 22 Node 22 guard/path tests passed;
no full-suite rerun. prune-docs-{checks,validation}.json records preserved titles/links/evidence and unchanged tested source.

## Native production workflow integration

Implemented against `b4b6738`, initially left unstaged and uncommitted for user review. See
[scope/reference decisions](production-workflow.md) and ADR-018. Independent backend and UI static reviews
accepted the final changes; they are not additional executed integration runs. No running service was redeployed.

The current feature checks are in ignored `artifacts/architecture/`:

| Executed check | Result | Raw evidence |
| --- | --- | --- |
| npm ci / Vite build | Passed; no dependency or lockfile change | openmontage-npm-ci.log, openmontage-build.log |
| Architecture | 85 modules / 455 imports / 0 cycles / 0 violations | openmontage-architecture.log |
| Backend production workflow | 6 passed, including real render failure/retry, restart, stale approval, quality race and changed/deleted output files | openmontage-plan-fingerprint.log |
| Chromium production UI | 10 passed, including real temporary HTTP plan → review → timeline → render → video playback/review-image decode → delivery; desktop, 390px and 320px screenshots | openmontage-ui-e2e.log, openmontage-ui/ |
| Node 26.7.0 npm test | 561 total / 547 passed / 1 failed / 13 skipped | openmontage-npm-full.log, openmontage-npm-result.json |
| Node 22.23.5 serial full suite | 561 total / 547 passed / 1 failed / 13 skipped | openmontage-node22-resumed-full.log, openmontage-node22-resumed-result.json |
| Original Node 22 browser cancellation test, one focused recheck | 1 passed; does not resolve the preceding full-suite failure | openmontage-node22-cancel-focused.log, openmontage-node22-cancel-focused-result.json |

The Node 26 failure is PNG `Page.captureScreenshot: Unable to capture screenshot` in the existing
design exporter, matching unresolved A28. Node 22 instead failed the browser cancellation assertion:
PID 13960 still existed when checked. The post-run process snapshot found it absent, so it cannot prove
the failed process's identity, a lasting leak, or a repair. The unchanged focused test then passed 1/1;
retain the full failure as A32. Exporter/browser/media/cancellation-test/lockfile were not changed.
Neither full run passed. The original 13 optional/platform skips remain; named results and source hashes
are retained with the validation record. An earlier Node 22 serial attempt was interrupted by the server restart after top-level test 357,
without a final TAP summary; openmontage-node22-full.log and openmontage-node22-interrupted.json are
retained and excluded from full-pass evidence. No retry, process wait, assertion relaxation or media
production fix was introduced to obtain a passing result.

### Local workbench continuity follow-up

The user requested the workflow inside EAC's usable interface. Added existing-cut
draft extraction and native project assets/timeline/job shortcuts. Draft extraction
requires an explicit replacement dialog and never saves, approves or changes the
cut/output. Nonsequential or speed-adjusted cuts remain in the timeline editor.

- Follow-up production/backend UI checks: 18/18 passed, including the mounted real
  HTTP workflow, playback, review-image decode and 390/320 layouts. Evidence:
  `openmontage-workbench-links-tests-v3.log`.
- Workspace/request-ownership regressions: 5/5 passed in
  `openmontage-workbench-links-workspace.log`. Vite build and architecture passed
  (`openmontage-workbench-links-{build,architecture}.log`); architecture remains
  85 modules / 455 imports / 0 cycles / 0 violations.
- The first two new UI-check runs failed at the busy-button assertion; logs
  `openmontage-workbench-links-tests.log` and `-tests-v2.log` remain. The final check
  waits for React to apply the directly disabled action button; no production retry
  or assertion relaxation was introduced.
- The isolated sample workbench at loopback port 4173 serves the rebuilt UI. No DSH
  host deployment, dependency change, staging or commit. No follow-up full-suite
  rerun: the earlier A28/A32 failures and optional/platform skips remain unresolved.

## Native light/dark theme follow-up (2026-12-05)

The plugin now forwards resolved host theme changes only to its owned picker,
recommendation, canvas and maintenance frames. The browser UI follows the host
when embedded and the system otherwise; its native theme selector supports a
persistent light/dark override and returning to automatic mode. Changes update
styles without navigation, project mutation or draft replacement. Parent messages
require the exact parent window and referrer origin, and only light/dark values.

Palette tokens now cover the workbench, design editor, production board, template
search/filters/pagination, dialogs, loading feedback and maintenance. Preview
iframes and media keep their authored colors. The Dark Reader lock remains; the
color-scheme metadata now reflects the chosen native theme.

- `npm ci`, production build, syntax checks and `git diff --check` passed. Evidence:
  `native-theme-npm-ci.log`, `native-theme-build-final.log`.
- Related browser/plugin checks passed **48/48, 0 failures, 0 skips**, in
  `native-theme-tests-v5.log`. Coverage includes system changes, persisted manual
  choices, storage synchronization, all four host frame types, forged-message
  rejection, no iframe reload, preserved editor/composer drafts, 320/390 layouts,
  real Shotcraft picking, maintenance, request ownership and the production board.
- Architecture passed: 87 modules / 459 imports / 0 cycles / 0 violations, in
  `native-theme-architecture-final.log`. The theme modules are browser-only.
- Screenshots under `native-theme/` were visually reviewed, including the plugin
  template dialog, design library and 320px workbench. Visual review caught and
  removed remaining white search/pagination surfaces and the dialog shell.
- Initial failures remain in `native-theme-focused-tests.log`,
  `native-theme-ui-tests-v2.log`, `native-theme-ui-diagnostic.log` and
  `native-theme-focused-tests-final.log`. The checks now wait for frame navigation
  and the focused editor's actual white background. Hidden recommendation frames
  deliberately stop animation-frame polling, so their theme check polls the
  attribute directly. No production retry or relaxed theme assertion was added.

No new dependencies, vendor edits, staging, commit or running DSH host installation.
The rebuilt local workbench was verified separately; a real installed DSH session
was not exercised. No full-suite rerun or repair claim for A28/A29/B21/A32.
## PR handoff validation (2026-12-05)

The user explicitly authorized committing and submitting the current isolated branch
as a pull request. This includes the prior 20 architecture-governance commits and
the native production/theme changes; no merge, release or running DSH installation.

A fresh Windows / Node 26 `npm test` completed with **565 total / 551 passed /
1 failed / 13 skipped / 0 cancelled**. The failure was PNG export in
`tests/design-export.test.mjs:11`: `Page.captureScreenshot: Unable to capture screenshot`,
matching retained A28. It remains unresolved; no export retry, assertion relaxation
or production change was applied for this submission. The 13 optional/platform
skips remain explicit. Current feature/browser checks passed 48/48 with no skips;
build and architecture checks passed (87 modules / 459 imports / no cycles or violations).

Raw local evidence: `artifacts/architecture/pr-current-npm-tests.log` and
`pr-current-validation.json`; PR text is prepared in `pr-body.md`. Artifacts,
sample media, project data and generated dist remain ignored and are not published
in the source PR. The upstream is read-only for the current GitHub account; the
branch is submitted from its fork. GitHub CI results are separate from local results.

## CI portability and cancellation repair (2026-12-05)

Fork push run `47532983685` at `90c005f` failed on both platforms. Windows completed
the full suite with 565 total / 545 passed / 7 failed / 13 skipped: six custom-template
cases failed at /__film.html before encoding; desktop cancellation exceeded five seconds.
macOS stopped at the guard/path step with 22 total / 9 passed / 13 failed: twelve
architecture cases mixed /var and /private/var paths, plus one installation-root assertion.
Its later build/full steps did not run. The Windows PNG exporter, production board and
native themes passed in this run; A28/A29/A32 are separate retained issues.

The scanner now uses a physical root consistent with esbuild. The template renderer
normalizes its allowed asset root before staging, while URL paths and escape rejection
remain intact. The installation-root assertion compares exact physical identity.
A directory-alias regression reproduced both the old graph-name error and template 404.
New cases also reject a genuine outside-root asset and verify missing-root cleanup.

The Windows log confirms Chocolatey installed FFmpeg/ffprobe launchers. A native command
launcher reproduced the inherited-pipe cancellation delay: the old shared runner killed
only its parent and waited until the emergency cleanup after six seconds. Windows abort
and timeout now reuse system taskkill /T /F for all runner children. Browser IPC/grace,
close-before-settle, staged publication and existing time assertions remain unchanged.
The initial Node-based launcher did not reproduce this native-launcher behavior; its pass
is not a red case. An initial native test had a local variable-shadowing error, retained
in ci-repair-launcher-red.log and excluded from red-to-green evidence.

Evidence lives in ignored artifacts/architecture/: ci-run-47532983685-{failed.log,windows-full.log},
ci-repair-red.log (two alias failures), ci-repair-launcher-red-v2.log (native-launcher
failure), ci-repair-focused-final.log, ci-repair-npm-tests.log, ci-repair-build.log,
ci-repair-architecture.log and ci-repair-verification.json.

Executed local results: npm ci and build passed; architecture
remained 87 modules / 459 imports / 0 cycles / 0 violations; Node 22.23.5 focused
regression passed **107 total / 104 passed / 0 failed / 3 skipped**; Node 26.7.0
`npm test` passed **570 total / 557 passed / 0 failed / 13 skipped / 0 cancelled**.
Five new regressions cover directory aliases, real escape rejection, missing-root
cleanup and native launcher descendants. The existing five-second cancellation
assertion was retained. Historical sporadic A28/A29/A32 are not declared repaired
by this pass. Verification JSON records the six tested source/test file hashes.
The follow-up PR checks record remote Windows/macOS acceptance separately.
No running DSH installation, merge, release, dependency or vendor change.

### Follow-up run and short-path correction (2026-12-05)

Run `47535979166` at `9834f23` confirms that macOS guard/path checks and build
pass. Its full suite recorded **570 total / 546 passed / 2 failed / 22 skipped**.
The two failure entries are one mounted ProductionBoard subtest and its parent: the
backend had assembled the timeline, but the test inspected the render button during
the following board refresh. Rendering itself had not started at the failure.

Windows stopped at **23 guard/path tests / 21 passed / 2 failed**, before its build
or full suite. The raw file-URL target and module-derived installation path retained
`RUNNER~1`, while fs.realpath expanded it to runneradmin. Root-only normalization
was insufficient. Existing resolved local targets now also use physical paths; their
resolver spelling remains available to reject wrong-case extensionless imports.
Missing imports keep their failure path. Both sides of the installation-root
assertion are normalized, preserving paths.mjs and its public exports.

A new file-URL alias/missing/outside-target case passes locally even before this
follow-up; it is coverage, not a reproduction of 8.3 names. The CI log supplies the
short-path failure evidence. A normalized-target/wrong-case graph case failed before
the spelling check, and all 24 local Node 22 guard/path cases pass after it. Local
8.3 creation is unavailable on the working volume; remote acceptance is separate.

An additional unchanged Node 22 serial full run at 9834f23 recorded **570 total /
555 passed / 2 failed / 13 skipped**. These are retained A28 PNG screenshot failure
and A32 immediate browser-process observation (PID 24384); a later CIM read found
the PID absent. This does not establish the exit timing or repair either issue.
The Node 26 full pass above remains valid for its own run only.

The mounted integration test now holds the next real production GET after assembly,
asserts render stays disabled while that read is pending, releases it, waits for the
enabled button, then keeps the original enabled assertion and real render/playback/
delivery checks. The gate is released on teardown. No UI production behavior, fixed
sleep, production retry, test skip or timeout was added. This verifies the lock as
well as the transition that the former immediate assertion raced.

Post-correction Node 22 focused checks passed **36/36, zero skips**, including all
guard/path cases and the mounted real HTTP/media workflow. Build and architecture
checks passed (87 modules / 459 imports / zero cycles or violations). A Node 26
full run with the scanner correction, before the test-only synchronization edit,
recorded **571 total / 557 passed / 1 failed / 13 skipped**; its only failure was
retained A28 PNG screenshot capture. Source/test scope is recorded in verification
JSON; ci-repair-shortpaths-board-focused.log and ci-repair-shortpaths-board-full.log
retain the final focused and full evidence. Follow-up remote acceptance is recorded
separately in the PR; local passes do not establish remote Windows/macOS acceptance.

Raw logs: ci-repair-remote-{windows,macos}-job.log, ci-repair-node22-full.log,
ci-repair-file-url-red.log (passed, not a red case), ci-repair-normalized-casing-red.log,
and ci-repair-shortpaths-focused.log under artifacts/architecture/.

### Job-progress request synchronization (2026-12-06)

The user authorized replacing the agent identities in all 23 PR commits with
GitHub account dtyg123 and its noreply address. Every original commit tree, message
and author/committer timestamp was preserved. GitHub confirmed all 23 author and
committer associations; the metadata-only new head was 3c3b0cd (old faaa193).

Identity-triggered run 47539764538 completed with Windows **571 total / 558 passed /
0 failed / 13 skipped**, and macOS **571 total / 547 passed / 2 failed / 22 skipped**.
The macOS failures are one job-progress refresh subtest and its parent. At
production-board-ui.test.mjs:350, the test asserted reads > before immediately
after setting job props and observing aria-busy=false. That can observe the
previous idle state before the new React effect has issued its production GET.
The prior run's full pass remains valid only for that prior run.

The four existing job status/progress/stage transitions now register a response
waiter before setting props, await their production GET response, then retain the
idle and increased-read assertions. Draft preservation remains checked. No app
logic, polling policy, timeout, skip or retry was added or changed.

Raw evidence: identity-ci-{windows,macos}-job.log, commit-identity-rewrite.json,
job-refresh-ci-{npm-ci,build,architecture,focused,full}.log under ignored
artifacts/architecture/. The identity receipt includes all 23 old/new SHA pairs,
per-commit tree/message/date checks, a local backup ref and GitHub account matching.
Executed local validation: npm ci and build passed; architecture stayed at
87 modules / 459 imports / zero cycles or violations. Node 22.23.5 focused
production UI/workflow checks passed **18/18, zero skips**. Node 26.7.0 npm test
passed **571 total / 558 passed / 0 failed / 13 skipped / 0 cancelled**.
Only the test and this progress record changed. Repository identity is the
user-confirmed account/noreply address; the new commit and remote acceptance
are recorded separately in the verification JSON and PR.

## Native motion editor — 2026-12-06

The OpenMotion-inspired editor is implemented independently across 27 source/test/
documentation files: layer rail, editable canvas, inspector, layer
clips and keyframes. Text/rect/ellipse/raster images, transform/opacity animation,
five easings, presets, undo/redo, local drafts, immutable saves/history, pinned
MP4 export and cancellation use EAC's existing persistence, engine and queue.
No OpenMotion source/assets/runtime/dependency was copied or installed. Reference
scope and explicit product boundaries are in motion-editor.md and ADR-020.

Caller review included native registration, remote host proxy, HTTP routes,
stdio/local MCP, template-render callers and existing design/workspace consumers.
The first combined regression exposed the missing remote host route; both host
and MCP now forward read/save to dedicated motion routes, with real shared-engine
revision/conflict tests. The generic HTTP tool whitelist remains unchanged.

The browser regression exposed deferred React history setters reading the mutated
current ref: the second undo retained an unwanted key. Snapshotting history before
mutation repaired it without relaxing key-count assertions. File switches remount
by project/artifact identity to isolate drafts/history/late reads. Rotated/scaled
resizing keeps the opposite corner fixed. Focused buttons retain native Space
activation rather than being intercepted by playback. Filename trimming happens
before customized-source checks, matching DesignStore's existing filename identity.

Retained early UI failures include a requested non-frame-aligned seek, hidden-role
lookup, invalid PNG fixture and the actual undo defect. The first new cancellation
check expected immediate terminal status from an asynchronous acknowledgement;
it now checks HTTP acceptance and still requires the UI/backend to reach cancelled,
with no MP4 or capture-frame staging directory left. No timeout, production retry,
assertion tolerance or skip was added to hide a failure.

Before the final source-line-ending portability check, focused serial verification
passed 87/87 with zero skips. Real 320x180/6fps/1s MP4 capture/encode/QA pinned revision
1 while the artifact advanced to revision 2; repeated frames were byte-identical.
UI checks cover text, image import, layer order/visibility/lock, keyframe dragging,
gesture undo/redo, transformed resize, save locks, history, conflicts, independent
file drafts, first save, reload, 320/390/560/760px layouts, light/dark themes and the
owned plugin sidebar. Actual running DSH acceptance is still separate.

PR #21 was independently merged upstream at 2026-12-05T18:14:52Z (dec83686).
The new feature uses feat/native-motion-editor rebased onto cdd3d83, preserving the
upstream 0.7.0 release, package metadata and replacement README screenshots. It is
a follow-up PR rather than a rewrite of the merged PR; no deployment is authorized.

Raw evidence is local/ignored under artifacts/architecture/motion-editor/:
model-render.log, ui-{first,second,third,fourth,fifth,sixth,history-fix}.log,
focused.log, transports-first.log, focused-switch.log, focused-final.log, screenshots,
render.mp4/render-source.html/render-receipt.json and line-endings-red.log.
After rebasing, npm ci/build/architecture succeeded on the 0.7.0 main baseline.
Architecture: 89 modules / 467 imports / zero cycles or violations. The first full
Node 26.7.0 npm test passed 599 total / 586 passed / zero failures / 13 optional or
platform skips. This run preceded the following explicit portability correction.

An LF-vs-CRLF source-module experiment then proved generated HTML was different,
so the exact canonical comparison would reject Windows revisions on macOS. Only
the serialized function source now normalizes to LF; a regression imports both
source variants and requires identical bytes plus cross-reading. The original
two failing hashes remain in line-endings-red.log; line-endings-green.log records
matching hashes after repair. Images also inherit the canvas layer's corner radius
to match the standalone renderer. The final motion model/render/UI set passed
28/28 with zero skips (portable-focused.log), including real cancellation cleanup
and native keyboard Save activation. Both desktop theme screenshots and the
rendered MP4 frame were visually inspected; no human content approval is implied.

npm ci still reports four existing advisories (three moderate, one critical); no
dependency/lockfile change or automatic audit fix was made. The missing optional
local ASR model, real DSH host acceptance and historical A28/A29/A32 remain explicit
limits. Node 22.23.5 focused native/HTTP/MCP/architecture checks passed 76/76,
zero skips (node22-focused.log). The first final-source full run instead had 600
total / 586 passes / one failure / 13 skips: the motion UI's history selector
stayed disabled during selectOption at line 139. Preserve full-portable.log; a
subsequent focused success alone is not a repair. Failure-only UI/network/draft
capture was added before diagnosing that state. A later successful focused run
(7 passed / one existing optional-motion skip) was retained as diagnosis only.

The history regression was made deterministic: keep an element handle to the
editor body, load v1 and require that handle to remain connected. Original code
failed this assertion (history-body-red.log/png/json). Capture shows v1 had loaded
as a draft, busy=false and the history selector disabled by the legitimate dirty
state; the original whole-editor loading branch had detached the active control.
That detachment is consistent with the intermittent selectOption retry/timeout,
although no state capture exists for the original full failure. Retain the editor
while loading history instead of unmounting it. The original selectOption, timeout,
restored copy and version assertions remain, plus the connected-node regression.

The user then requested direct DSH right-sidebar registration. A dedicated
EAC · 动效编辑器 guide/tab (eac-motion-editor) opens view=design&panel=motion without
changing composer mode, with current-session injection, keepMounted, refresh and
the existing owned-frame theme bridge. The composer shortcut targets the same tab.
The host fixture now resolves registered tab kinds/slot keys rather than always
rendering the canvas component. A real browser test exercises the direct registry
entry in normal mode, switches sessions and verifies the editor URL and page.
Native registration/disposal, motion UI, themes and existing source editor checks
passed 34/34 with zero skips (sidebar-history-focused.log). This is host-fixture
integration, not evidence of installation into the running DSH application.
Final Windows/Node 26.7.0 npm test on the sidebar/history implementation passed
600 total / 587 passed / zero failures / 13 existing optional/platform skips /
zero cancelled (full-sidebar.log). Node 22.23.5 native/HTTP/MCP/architecture checks
passed 76/76 with zero skips on the same implementation (node22-sidebar.log).
Build and git diff --check passed; architecture remains 89 modules / 467 imports /
zero cycles or violations (build-sidebar.log, architecture-sidebar.log).
No source change followed this final full run; only this evidence record changed.
GitHub run/PR identity and final head are preserved in the ignored verification
receipt and follow-up PR. These results do not imply deployment or live DSH-host
acceptance, or establish a repair for retained A28/A29/A32 failures.
## Left navigation, video editing and timeline interaction (2026-12-06)

The user subsequently authorized local DSH installation/restarts, commit/push and
updating PR #22. The workbench now uses the left navigation beside Plugins and
Automations, through matching sidebar.panellist/main registrations. It is global,
without a session binding. The old right-side motion registration is removed;
the existing session-bound preview canvas stays separate. See ADR-021.

VideoWorkspace reuses Store projects, TimelineEditor, media import and the render
queue. It supports new/existing projects, streamed file/drop uploads, local paths,
references to completed renders, cut preview, source-continuous speed-aware splits,
clip undo/redo, per-project drafts, explicit conflict reload, MP4 progress/cancel,
playback and download. Motion outputs are ordinary referenced MP4 media; editable
motion documents retain their separate immutable DesignStore revisions. Uploads
are privately staged, limited to 512 MB, probed before admission, and cleaned on
failure. Shutdown aborts/drains uploads before releasing the writer lock. Explicit
render revisions are checked at submission/execution; the project snapshot is
captured before the first asynchronous output operation.

The user then identified same-track overlaps and an unusable preview axis. The
old red line ignored pointer events and edits lacked neighbour bounds. The shared
UI now finds free gaps for numeric/pointer moves and stops trims at neighbours,
while respecting source time and speed. Legacy stacks display on separate lanes;
existing renderer/NLE/API contracts and saved timings are preserved. One aligned
ruler/playhead supports clicks, dragging, frame-step keys and end-frame display.
Browser checks require actual media seeking and different decoded image pixels,
not merely a changing timestamp. No cloud/reference runtime was introduced.

Final executed Windows checks, after the interaction correction:

| Check | Result | Evidence under artifacts/architecture/motion-editor/ |
| --- | --- | --- |
| npm ci / build | Passed; no dependency or lockfile change; four existing advisories retained | npm-ci-video.log, build-timeline-interaction-final.log |
| Architecture | 92 modules / 479 imports / 0 cycles / 0 violations | architecture-timeline-interaction.log |
| Video and original timeline UI | 21 passed / 0 failed / 0 skipped | timeline-interaction-focused.tap |
| Node 22.23.5 interfaces/plugin/architecture/motion/video | 65 total / 64 passed / 0 failed / 1 macOS voice skip / 0 cancelled | node22-timeline-interaction.tap |
| Node 26.7.0 npm test | 608 total / 595 passed / 0 failed / 13 original optional/platform skips / 0 cancelled | full-timeline-interaction.log |

Earlier failures remain evidence. video-focused-first.log recorded seven layout
regressions when preview displaced the original timeline; preview is now enabled
only in VideoWorkspace. full-video.log recorded 604 total / 589 passed / two
failures / 13 skipped: a motion-save busy lock and a theme test-process exit.
Saving awaited a redundant project-list request; DesignWorkspace now updates from
the successful save response. motion-save-state-red.tap deterministically fails
before that fix; the unchanged held-request assertion passes afterward. The theme
process failure did not reproduce in its unchanged focused test or subsequent full
runs; its root cause is not established and is not declared repaired. Before the
interaction correction, full-video-save-fix.tap passed 606/593/0/13. The old
same-track/ruler defects are captured in timeline-interaction-red.tap and the
retained interaction fixture (numeric start 0.5, duration 3, ruler click/drag 0).
The first corrected interaction run passed pointer/seek checks but waited for an
incorrect hard-coded revision; its state at revision 4 and failure remain. The
assertion now derives the next revision from the actual saved fixture. No timeout,
retry, media assertion relaxation or optional skip was added to obtain a pass.

The actual local DSH Web profile points to this checkout through its installed
package junction. Its plugin source hash matches the checkout. EAC serves the
rebuilt UI at loopback port 4173 with the original project-data directory; original
video project revision 7, assets/cuts and the design project were compared before
and after. A separate live acceptance project completed reference import, split,
1.25x speed, trim, save and 1280x720/24fps/3.5-second audio/video MP4 export. QA was
ok with no warnings; that is technical validation, not human content approval.
A later independent interaction project confirmed same-track boundaries and
different decoded pictures at timeline positions 0.5 and approximately 3 seconds.
Its 4-second audio/video MP4 completed with QA ok and a retained Static/frozen
video detected warning; no human approval is claimed. The user's existing
unsaved draft is preserved separately. The real-browser drag relay timed out
after performing its pointer action; a subsequent DOM/media read confirmed the
new time and picture, rather than blindly replaying the action.

The Web host was subsequently observed stopped (its old log ends in Ctrl+C;
no attribution established). It was restored with the same profile/port and its
real browser reconnected. This restored only the locally owned Web host; no Qt,
server, merge or release operation was performed. Exact service/host identities,
project continuity checks, screenshots, live receipts and the rendered files are
in ignored artifacts/architecture/video-workspace/. The browser remains on the
video workbench for inspection. Browser preview still excludes final LUT/grading,
virtual camera motion, captions and full mixing; inspect the rendered result.

The original fork CI run 47624346830 failed Windows two-page HTML export at the
existing 120000ms test limit; its macOS job passed. Original upstream run
47624353199 passed both platforms. Raw CI failure logs remain in ci-fork-failed.log;
these older runs do not certify the new source, and a later local export pass does
not establish a repair for the retained CI failure or A28/A29/A32.

## Layer and timing follow-up (2026-12-06)

The next user report identified two remaining interactions: changing a video's
layer and adjusting the gap between clips. The previous editor only used pointer
X, rendered populated rows and fitted the final clip to the right edge. The shared
TimelineEditor now uses pointer Y to move between actual stored tracks, keeps an
empty upper drop row and retains emptied rows during editing. Video rows descend
by track number, matching the existing preview/FFmpeg upper-layer ordering; audio
rows stay below visual rows. The selected clip also has up/down track buttons.
Existing same-track free-gap and trim constraints still apply on the target track.

The time ruler retains empty time after the content. Both its scale and drop-row
geometry are frozen through a gesture; pointer capture belongs to the stable
surface rather than a button that is reparented when its track changes. A move
preserves source in-point and duration, and one undo restores a whole gesture.
The original production-workbench caller shares this correction with VideoWorkspace.
No engine, persistence, external API or rendering contract changed.

Executed checks for this follow-up:

| Check | Actual result | Evidence under artifacts/architecture/motion-editor/ |
| --- | --- | --- |
| npm ci / build / diff check | Passed; dependency/lockfile unchanged | npm-ci-timeline-layers.log, build-timeline-layers-final.log |
| Architecture | 92 modules / 479 imports / 0 cycles / 0 violations | architecture-timeline-layers.log |
| Node 26 video and original timeline | 22 passed / 0 failed / 0 skipped | timeline-layers-focused-final.tap |
| Node 22.23.5 same focused suites | 22 passed / 0 failed / 0 skipped | node22-timeline-layers.tap |
| Node 26 full npm test | 609 total / 595 passed / 1 failed / 13 original skips / 0 cancelled | full-timeline-layers.log |

The new mouse regression first failed because a vertical drag left track 0
unchanged (timeline-layers-red.tap). It now verifies real layer changes, visible
upper-video ordering, target-track collision bounds, spacing, unchanged source
cuts, whole-gesture undo/redo and save/reload. The first implementation check
needed the preview scrolled into view before hit-testing it. The first combined
focused run also exposed three old tests whose pointer-distance calculation
assumed content duration equalled ruler duration; their coordinates now use the
actual visible ruler range. The existing numeric/source/speed assertions and
original timeouts remain unchanged. Both intermediate failures are retained.

The full run is not a pass: the existing two-slide HTML export test received HTTP
400 during PNG capture, with Page.captureScreenshot / Unable to capture screenshot.
This is the previously retained A28 symptom; its root cause and relation to host
conditions remain unestablished. No production export code changed, no retry was
used to replace the failure, and no assertion/timeout/skip was relaxed. The raw
full-run error is retained. That existing test unconditionally removes its
transient fixture in finally, so this receipt does not claim its runtime directory
was preserved or reconstructed.

A separate real DSH project, 图层与时间间距验收, saved a lower 0-2s clip and
an upper 3-5s clip, preserving both two-second source cuts and a one-second gap.
A temporary overlap verified that the upper row's source time 4.5s covers the
lower source time 1.5s. Reopening retained tracks and timing. The five-second
1280x720/24fps audio/video export completed; its QA black segment is exactly the
intentional 2-3s gap. Black and static/frozen warnings are retained, with no human
content approval claimed. All previously saved video/design projects and both
pre-existing unsaved browser drafts compare unchanged. Evidence and screenshot:
artifacts/architecture/video-workspace/live-layers-receipt.json and
artifacts/architecture/video-workspace/dsh-timeline-layers.jpg.

The real-browser drag relay timed out while the pointer was still held. A DOM
read confirmed the layer change, and a separate click released the pointer before
continuing; it was not blindly replayed. The native Playwright gestures completed
in the focused suites. The locally installed DSH Web-profile package still points
to this checkout; no Qt, server, merge or release operation was performed.

The user also supplied an OpenMotion concept image asking about people/agent
collaboration. Current tools can update saved video-project revisions and reject
conflicts. A time-range comment thread, the pictured Review conversation and a
comment-to-agent-edit workflow are not implemented. Timeline clip thumbnails and
audio waveforms are also absent. Neither this follow-up nor PR #22 claims that
complete concept experience or shared real-time unsaved-draft collaboration.

## Timeline Review and source media (2026-12-06; resumed 2026-12-11)

The pictured people/agent review loop is now independently implemented. The pinned
OpenMotion README describes that image as a planned collaboration concept. The
[functional comparison](motion-editor.md#functional-comparison) distinguishes EAC's
implemented behavior, reused capabilities and remaining non-equivalences; no
upstream code, assets, provider/runtime or dependency was imported. See ADR-022 and
[timeline-review.md](timeline-review.md) for the public contract and limits.

Review adds exact/ruler-selected time ranges, timeline pins, user/agent replies,
resolve/reopen filters, copyable agent context, validated full-timeline proposals,
clip differences, playable cut preview, explicit acceptance/rejection and guarded
undo. Agent tools only get/reply/propose; a browser user accepts/reverts. Independent
Store review revisions leave clip drafts intact. Acceptance saves timeline and
review status together; stale proposals fail, and undo refuses to overwrite an
edit made after acceptance. Existing timeline validation and all native/remote/HTTP/
MCP callers were inspected and reused. Source thumbnails/waveforms use the shared
cancellable process runner and queue, private staging, source-identity invalidation
and deduplication; silent video, still images and audio-only media retain their
actual capabilities. Media generation does not change a video project revision.

Retained first checks exposed a missing new remote-tool route expectation and an
old UI assertion that equated any queued work with exporting. It now still requires
zero render jobs before a dirty export, while accounting for one real source-preview
job. The first full run then exposed altered legacy revision-conflict wording;
that original contract was restored. The prior PR's Windows/macOS CI both failed
because imported files use their real path whereas the test compared a temporary
path alias; the assertion now compares the returned path to realpath(output),
without changing import behavior or weakening identity checks. Raw failures are
retained; no timeout, production retry or platform skip was added.

| Executed check | Actual result | Evidence under artifacts/architecture/motion-editor/ |
| --- | --- | --- |
| npm ci / final build | Passed; package and lockfile unchanged; four prior advisories retained | npm-ci-review.log, build-review-verified.log |
| Architecture | 96 modules / 492 imports / 0 cycles / 0 violations | architecture-review-verified.log |
| Final engine/review/video/export/production/plugin/MCP/architecture suites | 91 passed / 0 failed / 0 skipped | review-focused-verified.tap |
| Completed Node 26.7.0 npm test before final whitespace and added undo-protection assertions | 615 total / 602 passed / 0 failed / 13 existing skips / 0 cancelled | full-review-final.log |
| Review-only Node 26 coverage, resumed after two workspace restarts | All 615 unique cases covered: 601 pass / 1 fail / 13 existing skips; this is a union of interrupted/completed runs, not a full regression pass | review-regression-coverage.json and its listed raw logs |
| Current Node 22.19.0 review/video/export/engine/plugin/MCP | 63 passed / 0 failed / 0 skipped | node22-review-resumed-final.tap |

The final full run was externally interrupted after 579 case results. The first
resumption completed the theme case and 30 following cases before another restart;
the last five cases were then run without repeating completed tests. Aggregate
coverage compares each exact case title with the previous complete 615-case run,
requires no missing/duplicated case, and preserves the browser-cancellation failure
and all raw logs. Interrupted runs lack a final TAP/spec summary and are never
labeled individually successful. The cancellation test and runtime are unchanged
since the prior PR head. Its incomplete full log records a failed case but lacks
the final error detail, so the failing assertion/root cause cannot be established.
A single unchanged focused diagnostic passes 1/1 (review-cancel-diagnostic.tap);
this is not a repair or a replacement for the failed case.
The 91-case final focused run already included the added later-edit undo guard.
The missing optional ASR models and platform/host skips remain explicit.

Real DSH Web-profile acceptance before restart used a separate project
`d6c92702-b076-4006-a18b-4737664ba993`: comment 0.5–1.5s, copy agent context,
reply/propose through the agent route, play proposed cuts without changing saved
revision/draft, accept, render, undo and reload. At playhead 2.5s the proposal
decoded source 4.5s, demonstrating the changed cut. Acceptance created revision 4;
the 4s 1280x720/24fps MP4 has real audio and passed technical QA with retained
black/static warnings. The deliberate 0.5s gap explains the black interval.
Export recording then advanced the project to revision 5; undo restored the
original source cuts/tracks in revision 6 and reopened the comment.

Before/after comparisons preserved all four pre-existing video projects, the
original design project and both unsaved browser drafts. The real timeline loaded
all eight displayed thumbnails and both waveform images; the cached source job
contains twelve decoded frames and an actual waveform. Screenshots were visually
inspected; the oversized iframe screenshot has capture clipping and is not treated
as evidence of complete visible layout. The full standalone desktop screenshot
and real viewport receipt remain separate. Evidence under video-workspace/:
before-review-update.json, live-drafts-before-review.json,
review-preservation-check.json, live-review-{request,proposal,preview,accepted,
render,reverted}.json and dsh-review-reverted.png.

After the workspace restarts, both locally owned services were stopped. They were
restored on their previous ports/profile using the exact original data directory,
with zero active jobs before startup. EAC health and review reads return HTTP 200;
review revision 6, the reopened thread and reverted proposal persisted. The DSH
host responds with its HTTP 401 authentication boundary. The paired real browser
is offline, so no fresh authenticated UI run after restart is claimed; earlier
live evidence and the separately saved draft values are retained. New runtime
identities are in review-runtime-restored.json. Native Qt, external cloud providers,
OpenMotion-format compatibility and historical A28/A29/A32 remain unverified or
outside this change; a later passing capture is not a fix for the earlier failure.
## Image candidates and explicit adoption (2026-12-11)

Implemented the next public feature loop independently: configured image generation,
persisted candidate batches, preview/select, add a new image layer or replace an
existing image without changing timing/animation. The public reference also describes
reference-conditioned image editing; this adapter is text-to-image and does not claim
that capability or video generation. Only the pinned public README/shared-editor
product descriptions were inspected; a read-only exploration agent checked the
behavioral evidence, without reading reference implementation code. New temporary
reference/experiment files were kept outside the checkout and deleted after use.
Formal logs, receipts and screenshots are retained outside the checkout at
`C:/Users/Administrator/.local/share/opencode/files/docs/eac-images-20261211/`.

`image-generate` uses the existing Store queue for a motion design project. A
configured OpenAI Images-compatible service returns a validated batch of real
rasters (base64 or a downloadable URL); incomplete/invalid/aborted in-progress batches
remove their private stage. The shared media runner probes/decodes candidates before
publication. Public native/HTTP/MCP `motion_images` list/read validate project ownership
and content hashes. Service keys follow the existing write-only settings contract and
never enter jobs, provider error text, exports or design revisions. Model/endpoint
changes reject queued stale requests. See ADR-023 and motion-editor.md for limits.

The UI keeps preview independent of the composition. Explicit adoption enters its
normal draft/undo history; replacement changes only `src` and retains layer name/ID,
order, timing, geometry, transforms, opacity, visibility/lock and keyframes. Saves
retain conflict checks and immutable old revisions. Late candidate reads use current
editor state/locks. A settings link opens the image-provider configuration in another
page, preserving the motion draft.

The previous remote `be60e4d` run completed: macOS passed; Windows failed one audio
installation catalog assertion (`tests/audio-templates.test.mjs:90`). The catalog read
configuration before publication, then reported the subsequently completed operation
alongside that earlier unavailable result. Snapshotting the operation before that
async read prevents this combination. A deterministic test gates the configuration
read/installer, fails the old ordering (`completed` versus expected `running`) and
passes the fix; all 11 audio tests pass. An initial isolated reproduction failed to
load its relocated preset and is retained as invalid, not counted as the red proof.
No timeout, retry, skip or assertion relaxation was introduced. Production final
configuration verification still calls the real localVoiceConfiguration authority.

| Executed check | Result | Evidence in the external directory above |
| --- | --- | --- |
| npm ci / final npm run build | Passed; package/lock unchanged; prior four advisories retained | npm-ci.log, build-settings-link.log |
| Architecture | 98 modules / 500 imports / 0 cycles / 0 violations | architecture-final.log |
| Full Node 26.7.0 npm test, including all six new image cases and audio race | 622 total / 609 passed / 0 failed / 13 existing skips / 0 cancelled | full-final.log |
| Node 22.23.5 image/motion/secrets/engine regression/plugin/MCP/audio suites | 81 passed / 0 failed / 0 skipped | node22-final.tap, node22-version.log |
| Real Chromium candidate workflow with local HTTP provider | Settings through UI, two decoded candidates, preview without mutation, replacement, undo/redo, draft reload, immutable v2 save and preserved v1/timing/animation; lock and 390px width checks; no page errors | browser-receipt.json, candidate-desktop.png, candidate-mobile.png |
| Restored actual local runtime, no external provider configured | API 200, honest unavailable state, generation disabled, settings link opens correctly; all API observations read-only | live-after-receipt.json, live-ui-receipt.json, live-unconfigured-desktop.png |

The first expanded focused run exposed an exact settings-key inventory needing the
three new public fields (115 pass / 1 fail); the assertion remains exact after its
contract update. The first complete new-feature run then exposed a real settings
link routing gap (608 pass / 1 fail / 13 skips), also reproduced on Node 22. The
initial route now recognizes `?view=settings`. That newly changed route was built
and exercised before the successful final runs. All raw failed results are retained.
The earlier Review-only cancellation failure and historical A28/A29/A32 are not called
repaired by this passing full run; only the audio catalog race has a demonstrated fix.

The locally owned EAC process was restarted on its original port/data directory with
zero active jobs. Before/after snapshots compare all five current video projects
(including Review acceptance), the original design project and review revision 6
unchanged; no new production project or fixture output was imported. A fresh isolated
Chromium context checked the actual saved host data in standalone EAC, with no write
requests. Its first helper assumed an artifact existed; the real design project has
none, so that helper result is invalid and retained. The corrected read-only check
loads the new unsaved composition without persisting it. DSH's paired browser remains
offline: no fresh authenticated DSH claim or blind browser-draft restoration is made.

The real runtime has no image API base/model/key configured. Cloud-model generation
therefore remains unverified and cannot proceed until the user configures a service;
the end-to-end transport/UI evidence uses a clearly labeled local provider fixture,
not model-generated artwork. Reference-conditioned image editing, video-model
integration, realtime shared drafts, native Qt and full OpenMotion compatibility
remain outside the verified behavior. No merge, release or server operation occurred.
## Reference-image edits and lifecycle verification (2026-12-11)

Extended the image-candidate implementation from `0d8f0e5` with the next public
behavior: selected-image reference editing, preview/select and explicit adoption.
Only the pinned OpenMotion README was inspected by a read-only exploration agent
(lines 352/457 for image editing and preserved timing/animation; 443/631 for candidate
adoption). No implementation source, assets, dependencies or runtime was accessed.
Exact model input/selection UX, masks and multi-reference limits were not confirmed
by the README and are not treated as upstream parity. See ADR-024 and motion-editor.md.
Formal evidence is retained outside the checkout at
`C:/Users/Administrator/.local/share/opencode/files/docs/eac-reference-edit-2026-12-11T11-08-19-597Z/`.

The existing `image-generate` contract accepts optional `referenceImage` (an embedded
PNG/JPEG/WebP). The editor sends the currently selected draft image, including unsaved
imports. The engine stages its submitted bytes privately and persists only MIME,
size and SHA256 in job metadata. It validates bounds, raster identity, dimensions and
actual decoding before multipart `/images/edits`; unsupported services fail visibly
without silently dropping the reference. Queue ownership, settings/credential snapshot,
output decoding, candidate publication, read/adoption and immutable saving are reused.
The prior candidate-only `0d8f0e5` remote Windows and macOS checks both completed
successfully; this reference-edit increment has its own PR-head checks.
No generation or preview changes the composition; explicit replacement still uses
`replaceMotionImage`, retaining all layer properties/timing/keyframes except `src`.

Private inputs are removed after completion/failure/cancel, shutdown and interrupted
startup (including a staged file with no saved job); unrelated filenames are left
alone. HTTP cannot serve them even if outputRoot contains the private directory.
Concurrent admissions recheck the thirty-job limit after staging. A read-only review
found shutdown could release the writer lock while a new reference was still staging.
The engine now tracks and drains these complete admissions before flush/release. A
gated test writes a real input, pauses admission, begins close, verifies the writer
lock, then verifies input deletion precedes flush. Removing only that await produces
the exact ordering assertion failure; the actual implementation passes. The review's
initial lock-probe concern was addressed by explicit flush-order assertions. No
production delay, retry, skip or assertion relaxation was added.

| Executed check | Result | Evidence in the directory above |
| --- | --- | --- |
| npm ci / final build | Passed; package/lock unchanged; prior four dependency advisories retained | npm-ci.log, build-final.log |
| Architecture | 98 modules / 500 imports / 0 cycles / 0 violations | architecture-final.log |
| Full Node 26.7.0 regression after final production changes | 631 total / 618 passed / 0 failed / 13 original skips / 0 cancelled | full-final.log |
| Node 22.23.5 motion/image/UI/secrets/engine regression/plugin/MCP suites | 84 passed / 0 failed / 0 skipped | node22-final.tap |
| Final image suite after strengthened close-test assertions | 15 passed / 0 failed / 0 skipped; no subsequent production edits | images-final.tap |
| Close drain negative/positive check | Removing drain: 0/1 with the specific flush-order assertion; final Node 22 test: 1/1 | shutdown-drain-red.tap, node22-drain-final.tap, review-final.json |
| Real Chromium reference-edit flow with local HTTP provider | Unsaved raster bytes verified at `/v1/images/edits`; two candidates; no auto-adoption; add/undo, replace only src, undo/redo, draft reload, immutable v2 save and retained v1; locks/390px layout; no page errors | reference-browser-receipt.json, reference-candidate-desktop.png, reference-candidate-mobile.png |
| Actual restarted standalone EAC | Reference editing mode visible, honest unavailable state and disabled submission; no write requests | live-ui-receipt.json, live-reference-editor.png |
| Original live data before/after restart | Five video projects, one design project, Review revision 6 and dataDir compare unchanged | live-before.json, live-after-receipt.json, live-restart.json |

The first image browser test read sessionStorage before its normal draft persistence
had completed (4 layers observed versus expected 3). It now waits for the actual
expected persisted composition before asserting; no production debounce was changed.
The first full run was 629/615/1/13, failing the pre-existing browser cancellation
assertion at media.test.mjs:597 because PID 23640 still existed. Its later native
snapshot shows that PID absent; the final passing full run does not demonstrate a
root-cause repair. A28/A29/A32 remain unresolved. The stronger drain test was added
after the successful full/Node 22 runs; its final image and Node 22 focused checks
cover that test-only assertion change. An initial relocated red helper failed module
resolution, and a later red helper was interrupted before summary; both are retained
as invalid/incomplete evidence, with the complete deterministic red result separate.

Several tool-service restarts interrupted receipt checks and the first final image
command. Completed runs were not repeated on recovery: the full/Node 22/build logs
remained on disk. The local EAC restart itself completed (PID 23072 -> 16912), health
is 200, zero jobs are active and the original data is intact. Fresh isolated Chromium
checked standalone EAC; the paired DSH browser was not reauthenticated or its browser
drafts overwritten. Formal reference provenance/review/failure results remain in the
external evidence directory; this task's public-reference and experiment helpers were
removed after use. Historical failure logs and retained failure data were not erased.

The actual runtime still has no image API/model/key configured. Tests use an explicitly
labeled local provider fixture with real raster decoding and Chromium; no cloud image
model was invoked. Cloud editing quality/availability require user configuration of
an editing-capable service. Built-in video generation, masks/multiple references,
realtime shared drafts, social publishing and native Qt acceptance remain unimplemented
or unverified. No merge, release or server deployment is part of this change.
## 2026-12-11 — Request ownership test waits for initial state consumption

Reference-edit PR head `1c206bf` failed Windows CI run `48777114351` at
`ui-request-ownership.test.mjs`: the studio had not made its expected periodic
state request. macOS completed successfully. The uninstrumented remote failure
log is retained at `C:/Users/Administrator/.local/share/opencode/files/docs/eac-video-generation-2026-12-11T12-05-10-619Z/ci-reference-failed.log`.

A separate controlled browser experiment held the first state response consumer
after network-idle, with the document visible. Advancing the original six-second
virtual clock produced only the initial state request and the exact original
assertion failure. This establishes the test's missing readiness condition; the
remote run did not record enough timing detail to prove its precise schedule.
The actual workspace correctly suppresses overlapping reads while that first
request is pending. The test now exercises this backpressure, releases the gate,
waits for the visible connected/catalog state, then checks the unchanged periodic
request and one-catalog-load assertions. No production timing, timeout, retry, skip
or assertion threshold was changed. Evidence: `request-gate-red.tap`,
`request-gate-observations.json`, and the subsequent focused results in the same
external directory. Final focused checks passed 3/3 on Node 26.7.0 and again
within the Node 22.23.5 focused suite; the exact original thresholds remain.
An initial readiness locator matched two elements; its failure
is retained as `request-gate-green.tap`; the corrected locator names the top nav.

## 2026-12-11 — Video generation candidates and explicit adoption

Extended the public OpenMotion generate/preview/select/adopt workflow from the
pinned README only (443–458, 669). A read-only exploration agent summarized user
behavior; no upstream implementation, tests, assets, dependencies or runtime were
read or imported. First-frame control and all-provider parity were not established
by that document. The independently implemented protocol is the documented OpenAI
Videos async interface, not a claim about OpenMotion internals. See ADR-025/A39.
Formal evidence is retained outside the checkout at
`C:/Users/Administrator/.local/share/opencode/files/docs/eac-video-generation-2026-12-11T12-05-10-619Z/`.

Configure videoApiBase/videoModel and write-only videoApiKey in the existing Settings
page. video-generate uses the existing Store/queue and job progress/cancel lifecycle:
multipart POST /videos, poll /videos/:id, stream /videos/:id/content. Service/model
are captured at admission and checked at execution; credentials are private and
snapshotted only for execution. Persist remote IDs/status/progress, reject redirects
and unknown status/IDs, and report actual failures without provider error bodies.
The shared generation-http module now owns URL and bounded-byte reads for both
image and video adapters; all existing image contracts remain covered.

A request produces one H.264 MP4 candidate, 4/8/12 seconds at a standard size, at most
256 MB and within twenty minutes. Shared media operations probe and fully decode
staged media before publication. Generation/preview do not mutate the project.
Native/HTTP/MCP video_generations list/import validate project ownership, completed
status, bytes/hash and current revision, then reuse asset import with a final revision
check after probing. Import is idempotent. UI waits for unsaved drafts to be saved;
existing timeline add/trim/speed/tracks/gaps/undo/history handle later editing.
Cancellation stops local polling/download/decode; the remote task may keep running
and charging, and its ID remains available. No provider cancellation is promised.

Read-only review found two P2 boundaries: cancellation during final publication could
leave a file without a completed result, and path aliases could break import/UI
idempotence. A controlled pre-fix experiment failed exactly the late-publication,
physical-path and interrupted-recovery assertions (3/0/3). The engine now records
its owned output directory before writing, checks cancellation after publication
and cleanup, and cleans failed/cancelled publication again in the queue. Startup
under the exclusive writer lock recovers interrupted stages/fixed candidates even
after outputRoot changes, preserving completed and unrelated files. Canonical
physical output paths match imported assets through junctions. A further review
found preview denied after changing outputRoot: an exact range-206 test first failed
with 403, then the fix authorizes only completed project-owned candidate files;
stages and failed/cancelled records are denied even under the current output root.
Final static follow-up found no demonstrated blocker in these reviewed boundaries.

The first full run exposed a new sibling React key collision between the timeline
and candidate panel: switching projects left duplicate timelines. This was fixed
with a unique generation key. Browser coverage asserts exactly one timeline, no
key warning, and the unchanged older workspace upload/edit/render suite also passes.
The first full run (638/624/1/13) and failed fixture remain retained as
full-before-review.log. A subsequent 641/628/0/13 full run passed before the exact
file-serving change. The next 642/628/1/13 full run exposed initial Settings values
clearing an early API-address entry: retained Store data has an empty base, with
the later typed model/key present, and the disabled generation click timed out.
A deterministic held-state request confirms the old direct Settings route exposed
editable fields before initialization (1/0/1 red). The root now shows a loading
state until the initial request settles, then mounts the existing SettingsView.
This prevents that early-edit schedule without changing waits, retries or assertions.
The failed full log is full-before-settings-guard.log; the failed fixture is retained.
The 643/629/1/13 run then exposed a second initial-load race: delayed default
video-project selection overrode the explicit selection, so a fixture request went
to the unrelated fixture project. The retained Store proves that project mismatch.
A MutationObserver selects the requested project during the first project-list
commit; the pre-fix browser test deterministically chose the wrong default (1/0/1).
The default setter now uses the latest selection and only fills an empty value.
The same controlled test and explicit project-ID assertions cover this schedule;
no extra wait, retry or weaker assertion was added. Preserve
full-before-selection-guard.log and selection-gate-first.tap. The separate polling
test fix is recorded above and committed independently as 0e1dd8c.

| Executed check | Result | Evidence in the external directory above |
| --- | --- | --- |
| npm ci / final build / diff check | Passed; package/lock unchanged, four prior dependency advisories retained | npm-ci.log, build-final.log |
| Architecture | 101 modules / 514 imports / 0 cycles / 0 violations | architecture-final.log |
| Full Node 26.7.0 npm test after final production and test changes | 644 total / 631 passed / 0 failed / 13 original skips / 0 cancelled | full-final.log |
| Node 22.23.5 video/workspace/requests/images/engine/secrets/plugin/MCP suites | 87/87 / 0 failed / 0 skipped | node22-final.tap |
| Final selection/video/settings/request focused suite | 19/19 / 0 failed / 0 skipped | selection-video-final.tap |
| Review publication/alias/restart negative control | Three exact failures before repair; final suites cover all three | video-review-red.tap, review-final.json |
| Candidate serving / initial settings / initial project selection negative controls | Each 0/1 before its fix; final suites cover all three | video-serving-red.tap, settings-gate-red.tap, selection-gate-first.tap |
| Actual standalone runtime and original data | 5 video / 1 design / Review revision 6 unchanged; PID 20032, no writes/active jobs, 390px and no page errors | live-ui-receipt.json, live-final-receipt.json, live-video-*.png |

Real Chromium configured the local fixture through Settings, submitted one multipart
video request, decoded/sampled an actual MP4 frame, verified no auto-adoption,
retained an unsaved cut through reload, blocked import until save, adopted one asset,
and placed it at a real two-second start on a separate track. It retained the original
cut and an unrelated project, showed no page/key errors and fit 390px. Provider
failure/redirect/invalid media/size, tamper/ownership/stale revision, active/queued
cancel, partial-download cancel, close drain, service changes, publication race,
junction idempotence, restart cleanup and exact serving rules have focused checks.

The actual standalone EAC was updated with the same original data directory (final
PID 20032). Its video candidate panel is visible and honestly disables submission
without a configured service. Browser acceptance made no API writes; five video
projects, one design project and Review revision 6 compare unchanged, with no active
jobs, no page errors and a 390px layout. No reauthenticated DSH or native Qt acceptance
is claimed. Real cloud generation/quality needs the user's configured Videos-compatible
API/model/key; this fixture does not validate a commercial model. First-frame input,
video-provider catalogs, masks/multiple image references, realtime shared drafts and
social publishing remain outside this increment. Historical A28/A29/A32 and prior
transaction limits remain unresolved. Reference/experiment helpers were removed;
formal evidence and failure data stay preserved outside the source tree. No merge,
release or server deployment is part of this work.

## 2026-12-11 — Generation service presets and model directories

Independently extended the publicly documented provider/settings/catalog workflow
from the same pinned README (405/411/443–458) and its public user guide only.
Read-only exploration used no upstream implementation, tests, assets, dependencies
or runtime. Provenance/hashes are retained in the external evidence directory:
`C:/Users/Administrator/.local/share/opencode/files/docs/eac-model-catalog-2026-12-11T12-56-41-699Z/`. See ADR-026/A40.

The existing Settings page now offers OpenAI, custom compatible and loopback service
presets, separate image/video saved defaults, directory refresh/search/selection and
manual IDs. Generation still uses the existing Images/Videos queue and explicit
candidate adoption. Pre-refresh OpenAI presets are marked as presets; returned IDs
are marked catalog; an absent current choice stays marked selected. Directory
membership does not establish protocol capability, account access, quota or quality.
No automatic paid service/model failover or fabricated provider compatibility.

The new generation-models module shares generation-http rules and implements only
the official OpenAI-compatible GET /models data/id contract. It follows bounded
same-origin after cursors, never arbitrary next URLs or redirects. The twenty-second,
20-page/5000-ID/2-MB ceilings reject partial results. Only validated IDs are stored,
never provider metadata, response bodies, credential-bearing transport errors or
arbitrary request-supplied destinations/keys. Catalog caches are bound to modality,
normalized base and credential digest, stay out of public state/projects, survive
restart and retain previous results on failure. A successful empty list stays empty.
Settings changes abort old requests, including change-away-and-back; equal refreshes
share one request. Close aborts/drains refreshes before releasing the writer lock.

Native/HTTP/MCP generation_models list|refresh use one engine authority. Settings
saves choose the actual default for existing image/video generators. UI aborts stale
responses on connection/save/unmount, preserves model/manual drafts, and hides old
catalog options as soon as the draft address differs. Provider switches clear the
old key; engine address-only API updates clear it as well when replacement is absent.

Read-only review found a P1 address-only direct-API key reuse and a P2 cross-modality
cache-save race. The first external red attempt established the credential failure
but not commit ordering (2/1/1). A held disk write plus a full in-memory response turn
then reproduced both exact failures (2/0/2). Fixes bind credentials at the engine
boundary and serialize catalog commits with identity/cancel/close rechecks and
per-commit restoration. A third static UI finding about unsaved service/catalog
ownership had already been fixed and is covered by browser assertions. The final
read-only follow-up found no remaining demonstrated blocker in that reviewed scope.
This does not claim to repair pre-existing general Store B14/B15 transactions.

| Executed check | Result | Evidence |
| --- | --- | --- |
| npm ci / final build / diff | Passed; package and lock unchanged; prior advisories retained | npm-ci.log, build-final.log |
| Architecture | 103 modules / 520 imports / 0 cycles / 0 violations | architecture-final.log |
| Final Node 26.7.0 npm test after all reviewed source/test changes | 652 total / 639 passed / 0 failed / 13 original skips / 0 cancelled | full-final.log |
| Node 22.23.5 catalog/video/images/native/MCP/secrets/requests suites | 72/72, no failures/skips/cancellations | node22-final.tap |
| Reviewed catalog focused checks | 8/8 | catalog-reviewed.tap |
| Controlled old-code credential / concurrent-save regressions | 2 total / 0 passed / 2 expected failures before repair | review-red-controlled.tap |
| Previous commit CI | macOS successful; Windows stdio connection closed, unresolved here | pr-before.json, ci-video-failed.log |
| Actual original runtime | 5 video / 1 design / Review 6/settings unchanged; PID 23932; no writes/errors; 390px | live-ui-receipt.json, live-catalog-*.png |

Chromium configured a clearly labeled local provider through the real Settings UI,
refreshed/searched/saved both model choices, then actual JSON image and multipart
video requests carried those exact IDs. FFmpeg-produced raster/MP4 candidates were
validated by the existing decoders, and video generation left its project untouched.
HTTP 503 retained the catalog/choice; held obsolete responses could not populate the
new service. Manual and preset endpoint changes cleared the old key, untouched
credentials stayed private, and both Settings and mobile 390px remained usable.

The first pre-review-fix full run (650/636/1/13) reproduced historical A28's PNG export
Page.captureScreenshot error. Its full log is full-before-review-fixes.log; no screenshot
implementation, assertion or timeout was changed. The existing export test's finally
removed its fixture; no recoverable PNG failure fixture remains, so the raw failure
is the available evidence. It is not a pass or a fix. The passing final full run above used the subsequent reviewed production changes
and two additional regression tests; it does not establish a PNG capture repair.
The preceding video commit 0628ae1 later completed remote CI: macOS succeeded,
Windows failed tests/local-mcp.test.mjs with MCP error -32000 Connection closed.
ci-video-failed.log preserves the full remote failure; its cause is not established
by local passes or the new catalog work.

Actual standalone EAC was restarted with the same original data directory (PID 23932).
Browser checks made no write API calls; five video projects, one design project,
Review revision 6 and settings compare unchanged, with no active jobs/page errors
and a 390px viewport. Unconfigured refresh is disabled, provider selection changes
only a draft. This is not reauthenticated DSH or native Qt acceptance. No real
cloud model was invoked; configured compatible API/model/key is needed for real
remote availability and quality acceptance.

Native fal/Atlas/WaveSpeed formats, multiple connections per modality, environment
credential fallback, local-agent image-login reuse, and cloud music/TTS routes remain
unimplemented. They are explicit remaining feature gaps, not implied by custom
compatible configuration. Prior first-frame/masks/realtime/publishing and historical
A28/A29/A32 limits stay open. Reference and experiment helpers are deleted after
use; official failure logs/data remain outside the checkout. No merge/release/server
deployment is authorized by this increment.


## 2026-12-11 — Native fal catalog and generation adapters

Independently implemented the official fal model search and queue protocols below
the existing image/video adapters, on `feat/native-motion-editor` after `d8075bc`.
Only pinned OpenMotion README/user docs and official fal API/OpenAPI were read; no
upstream implementation, SDK, test, asset, dependency or runtime was imported.
ADR-027 / A41 and the motion guide specify profiles and limits.

Anonymous public-catalog reads returned 183 image and 116 video IDs, including
FLUX Schnell and Wan 2.5. A real initial read rejected legal dotted version IDs;
the path-segment validator now accepts versions and still rejects traversal.
Public-catalog-before-id-fix.json, public-model-id-audit.log and public-catalog.json
preserve the before/after observations without credentials or cloud generation.

Wan uses its actual 5/10-second string duration and 720p/aspect inputs; UI does not
promise fixed pixels. Actual decoded dimensions are bounded and retained, with
ratio/duration checks and rejection of non-square/rotated video. Existing compatible
requests keep 4/8/12 seconds and exact pixels. FLUX remains text-only; unknown fal
profiles fail before paid submission. Provider keys go only to canonical queue
requests, never directory/media downloads. Existing queue/Store/media/adoption
authorities remain intact.

| Executed check | Result | Evidence |
| --- | --- | --- |
| npm ci / final build | Passed; package/lock unchanged, four prior advisories retained | npm-ci.log, build-final.log |
| Architecture | 104 modules / 525 imports / 0 cycles / 0 violations | architecture-final.log |
| Final Node 26.7.0 npm test | 662 total / 649 passed / 0 failed / 13 original skips / 0 cancelled | full-final.log |
| Node 22.23.5 fal/catalog/video/images/native/MCP/secrets/request suites | 82/82; no failures/skips/cancellations | node22-final.tap |
| Reviewed fal and catalog focused checks | 18/18 | reviewed-focused.tap |
| Missing-pagination old-code negative control | 1 total / 0 passed / 1 expected failure | review-red.tap |
| Actual anonymous public catalog | 183 image / 116 video IDs, both adapted models present; no key/generation | public-catalog.json |
| Chromium fixture acceptance | Model selection/save, native payload/auth, real decoded previews, explicit adoption, 390px, no page errors | fal-browser-receipt.json, fal-browser-*.png |


Read-only review found missing required fal pagination metadata could replace an
old complete cache. The old-code negative control failed 1/1 as expected; the
repair rejects incomplete/contradictory pagination and regression verifies old
cache preservation through restart. Final static review found no residual blocker
in its stated scope, but did not execute tests.

Earlier new browser tests had incorrect selectors/response expectations; retained
logs fal-first.tap, fal-second.tap and fal-third.tap and their failure directories
record those failures. The corrected test follows actual artifact selection and
HTTP 201 rather than changing production behavior or adding waits/retries.

The preceding d8075bc macOS CI completed with 625 passed, 0 failed, 5 cancelled and
22 skips: the directory timeout mock awaited only an unreferenced AbortSignal
timer, allowing event-loop completion. Its original local Windows/Node22 focused
run passed, so it is not claimed as a local reproduction. Replacing the bare mock
with an owned local HTTP request/server retains the 1ms deadline and rejection;
ci-catalog-macos.log and ci-timeout-observation.json retain the distinction. The same preceding Windows run completed 652/636/3/13 (zero cancelled):
export-ui timeline-save confirmation timed out; a ProductionBoard draft-refresh
assertion and its parent failed. Raw logs remain in ci-catalog-windows.log; causes
are not established by this local pass. New remote platform acceptance still
depends on the current PR checks. The earlier
0628ae1 Windows stdio failure remains in the prior catalog receipt. Historical
A28 PNG capture, A29 desktop length, A32 cancellation and Store B14/B15 are not
repaired or reclassified by this work.

Actual original runtime restarted from PID 23932 to 15112 at the same data directory.
Five video projects, one design project, Review revision 6 and settings remained
byte-for-byte equivalent as JSON values. Actual Settings verified both fal presets,
cleared credential drafts, unsaved-refresh disablement and 390px layout with zero
write requests/page errors; the served bundle matches the tested final build.
The helper first asserted options before async catalog completion; it now waits
for the actual option attachment, without a delay/product workaround. The receipt
retains this distinction. No reauthenticated DSH or native Qt acceptance occurred.

Evidence: `C:/Users/Administrator/.local/share/opencode/files/docs/eac-fal-2026-12-11T13-20-26-476Z/`. Source SHA256 values tie final tests
to the submitted code; reference/helper paths are outside the repository and
removed after their hashes and formal receipts are saved. Retain failed fixtures.

Cloud generation was not invoked: no live fal key is configured. API authorization,
credits and quality require a configured account. Only FLUX Schnell and Wan 2.5
profiles are implemented; remote cancellation/recovery, private CDN ACL, all-model
schemas, Atlas/WaveSpeed, multiple accounts, music/TTS, video first-frame and
multiple-reference inputs remain open. No merge, release or server deployment.

## 2026-12-11 — Kokoro cloud narration with explicit adoption

Independently implemented official fal Kokoro endpoints as explicit `provider=fal`
branches of the existing `voice` queue. Nine downloaded official schemas match all
54 voice IDs, endpoint paths, speed bounds/default and safety default exactly. No
OpenMotion implementation, SDK, asset, dependency, test or runtime was accessed or
imported. Pinned public feature docs and official contracts are the only references.

Separate write-only `ttsApiKey` follows existing credential omit/replace/clear
behavior. The shared fal queue protocol was extracted without changing image/video
request schemas. Generation produces measured PCM WAV candidates, not project
changes; preview/decode and explicit same-project/current-revision/hash adoption
sets narration plus an audio asset while preserving clips and earlier files. Local
SAPI/say/Mambo selection remains independent. EAC local limits are 5000 characters,
64 MiB, ten-minute output/wait, 1–2 channels and8–192kHz; official schemas do not
specify a fixed sample rate or prompt maximum. ADR-028 / A42 describe ownership.

| Check | Observed result | Evidence |
| --- | --- | --- |
| npm ci / final build | Passed; no package/lock changes | npm-ci.log, build-final.log |
| Architecture |106 modules,537 imports,0 cycles/violations|architecture-final.log|
| Final npm test Node26.7.0 |676 tests,663 passed,0 failed,13 skipped,0 cancelled|full-post-plugin-map.log|
| Fixed Node22.23.5 focused |110/110,0 failed,0 skipped,0 cancelled|node22-post-plugin-map.tap|
| Combined Kokoro/fal |24/24,0 skips; real decode and Chromium|speech-fal-reviewed.tap|
| Official contract audit |9 schemas/54 voices, exact enums and bounds|official-profile-comparison-fixed.log|

Initial full run was676/661/2/13 (zero cancelled). The existing every-tool proxy
test did not supply the new voice list action/expected URL; the test was migrated
and its focused checks passed. The other failure was retained A28 PNG capture.
The final full command followed that concrete test-contract correction, rather
than an unchanged rerun to clear a red result; PNG was unchanged. A28 also failed
on the first independent static two-slide diagnostic capture with nonzero
1280×1440 content and no page error (trace retained). Fresh-browser CDP controls
showed full beyond-viewport failure versus viewport success; fromSurface=false
truncated the output to720px, so it was rejected. Expanding CDP device metrics
helped direct capture but not Playwright fullPage; it is not a production fix.
Final success does not resolve A28 or prove the Edge151/Playwright156 mismatch
is its historical cause. No exporter/browser flag/viewport/assertion was changed.

The38-row public behavior inventory in openmotion-parity.md distinguishes actual
coverage from missing/template/provider/account behaviors. It is not full parity.


First speech run had6/8 passed,2 failed. The malicious body-stream control exposed
a real diagnostics leak: raw stream errors reached job.error. The fix maps those
errors to a bounded local diagnostic; the original negative assertion still checks
that private text is absent. The other failure was a newly written browser test
using the motion route as a video-workspace entry, corrected to panel=video.
The next7/8 and later9/11 runs retain actual missing-Chromium failures; no browser
assertion was skipped. First standard Chromium install stopped at240s; a second at720s after a
network ECONNRESET. Failed official range-download attempts are retained. The
installed Edge executable was found under EdgeCore151.0.4129.101 and successfully
launched through explicit EAC_BROWSER; no system profile, credentials or product
browser resolver was changed. All Kokoro/fal focused browser assertions then passed; the full-suite A28
PNG export failure below remains distinct. The exact official-schema audit initially found two en-US
voices in reverse order; implementation now matches the official array.

Read-only review found and verified five repairs: force WAV before the first
untrusted read; preflight both media tools before a paid POST; exclude cloud
candidates from legacy local-voice busy/error selection; expose cloud capability;
and deny Store/atomic temporary files even under a broad output root. The last
was a preexisting key exposure, reproduced as HTTP200 rather than403 before repair
(private-store-red.tap). Security controls then passed3/3, backend12/12 and combined
Kokoro/fal browser/media checks24/24. Final static review found no new blocker,
but performed no tests. Real disguised HLS/concat resources caused zero nested
HTTP reads. Empty-PATH control made zero provider requests.

Actual original runtime was absent at the start (the prior receipt PID15112 was
not alive). The standard identity-checked launcher started PID1188 at the same
data directory without manually deleting a writer lock. Five video projects, one
design project, Review revision6 and the original settings remain equal as JSON
values. The actual built bundle matches HTTP output. Live Chromium verified a blank
write-only TTS key draft, Chinese voice selection, disabled no-key submit and390px
layout with zero write requests/page errors. Live receipts and screenshots are in
this evidence directory. No reauthenticated DSH or native Qt acceptance occurred.

Prior5ef7a70 Windows/macOS CI both completed SUCCESS (prior-fal-ci-result.json).
The d8075bc historical failures and original diagnostic limits remain recorded;
new platform acceptance must use this commit check, not a previous success.

Evidence: `C:/Users/Administrator/.local/share/opencode/files/docs/eac-kokoro-2026-12-11T13-52-38-756Z`. Failed fixtures and first logs remain.
Reference docs/helpers are external and removed only after hashes/receipts save.
Cloud inference was not invoked without a configured key: deterministic PCM tone
fixtures prove transport, measured decode and UI/adoption, not Kokoro voice quality,
authorization or credits. Remote cancel/resume, cloud music, video first-frame and
multiple-reference input, other native providers and multi-account selection remain
open. No claim of full OpenMotion parity, native Qt acceptance or reauthenticated
DSH acceptance; no merge/release/server deployment.

## Original Motion.md guide creation, fixed download and independent reuse

F03 is independently implemented through existing `production_workflow` in the
video workspace and production board. `src/motion-guide.mjs` owns bounded immutable
snapshots of saved plan/timeline facts, content signatures and deterministic
Motion.md; no OpenMotion implementation, tests, assets, SDK or runtime was read or
used. Up to32 guide versions retain fixed bytes; later source edits mark them stale.
Explicit user fields cover transition/sound/replacement intent, Brand Kit and
confirmed facts. Optional DESIGN.md embeds the real selected Markdown revision,
its text and SHA256; current artifact type does not override historical type.
Scripts are not audio, notes are not executed effects, and no guide creates approval.

Downloads use fixed guide IDs and serve the same UTF8 bytes over existing HTTP
policy. Native and MCP share engine read/save/reuse contracts. Explicit reuse
creates a new unbound shot plan with new project/shot IDs and no media, outputs,
history, tasks or approvals. Creation leaves the source selected; explicit open
navigates to its editable ProductionBoard. Sequential scene plans reject actual
gaps/layers/speed and unsupported geometry instead of flattening/clamping them;
truthful guides remain downloadable. Ordinary timelines acquire no production gate.

First integration failures exposed optional fields sent as `undefined`; corrected
conditional input construction. Unit tests exposed an overstrict source-duration
check and incomplete URI escaping. Export now documents actual supported coordinates
independently from the3600s reuse limit; text is preserved in snapshots and escaped
for Markdown. Compatibility review also found valid Unicode/long clip IDs rejected
and whitespace descriptions blocking reuse: deterministic collision-checked aliases
and explicit “description not provided” labels repair these without source edits.

Read-only review found a real persistence race: failed guide/copy candidates were
visible before disk commit, allowing a later queued save to persist them. An external
red experiment reproduced ghosts for both actions (`store-race-red.json`). Guides
now use private candidates through the existing Store tail and publish only one
record by ID after atomic replacement. Ordinary save snapshots and project/review
revision checks execute in that same queue. Calls were inspected; legacy direct
settings/job/creation failure semantics and general close limits remain B14/B15.
Queued overlap, physical rename failure, revision conflict, linked review, ordinary
insertion and close have dedicated executed evidence. This is no global transaction
claim. The original red fixtures and every failed test log remain retained externally.

Real Chromium UI checks exercise lazy collapsed reads, fixed-reference selection,
notes/history/reload/requests, dirty guards, original-base conflicts, no duplicate
submission, page reload restoration, disconnect/failure preservation and late reads/
writes. Built UI downloads exact Motion.md, guards a real timeline draft, retains
the original selection after copy, then opens and independently saves the new plan.
390px/320px panels have no horizontal overflow; no page errors. Fixtures are original
image/plan data, not upstream content. Full regression/Node22/platform and original
runtime results below must be read separately from these bounded acceptance checks.

The preceding Kokoro commit df1cf50 CI returned macOS SUCCESS and Windows676/662/1/13.
The sole Windows failure decoded a24kHz2s WAV through an implicit44100Hz Web Audio
context, yielding88199frames and1.9999773242630385s. Explicit44100Hz reproduced it
exactly; explicit24000Hz yielded48000frames/2s. The test now requests source sampling
and checks exact rate/frames/channels/duration/playback, without tolerance/retry/delay.
Product audio behavior is unchanged. Local Kokoro14/14 passed; fresh platform status
must come from this batch's commit rather than an earlier successful CI.


The closing guide-only suite passed 78/78 with zero skips and the pre-layout Node22
focused set passed141/141. The first full run754/739/2/13 exposed a new error-message
mismatch for legacy geometry, plus historical A28. The geometry path correctly
refused mutation; its error now preserves the original cause and states that the
saved guide remains downloadable. The corrected full754/740/1/13 retained only A28.
Unlike the old exporter test finally, failing PNG tests now preserve their actual
runtime directory; all existing image/PPTX/media assertions are unchanged. The
first full's fixture had already been deleted by that old finally; only its log
remains, so it is not described as a retained fixture.

Actual service identity was checked before an authorized restart from PID1188 to
PID20204. No active jobs existed. All five video projects, one design project,
Review r6 and settings are identical to the original JSON baseline; all five new
guide reads returned HTTP200 and honest empty versions. Live inspection performs
no writes. The in-app Chromium does not support H.264 and reported its media
failure honestly; separately configured Edge151 actually decodes/plays the
existing4s1280×720 video without errors. Neither is authenticated DSH/Qt acceptance.
The first live helper incorrectly expected save disabled despite an existing
saved timeline; the retained helper/log/receipt and corrected enabled-source
check explain this observation error, without changing the product.

Visual inspection found a real desktop issue despite the earlier no-overflow
checks: the guide auto-placed in the210px sidebar rather than the1380px workspace.
The exact built-UI width assertion failed before a scoped grid-column rule and
passed after it. Live Edge confirms1220/1220px at1280px viewport,354/354 at390 and
284/284 at320; the guide and workspace widths match, without overflow or writes.
The width change justified a fresh final full/Node22 run; see the final table.

| Final check | Observed result | External evidence |
| --- | --- | --- |
| npm ci / Vite build | Passed; package and lock unchanged | npm-ci.log, build-layout-final.log |
| Architecture | 108 modules, 544 imports, 0 cycles/violations | architecture-layout-final.log |
| Final npm test, Node26.7.0 | 754 tests;740 pass,1 fail,13 skip,0 cancelled. Only retained A28 PNG capture failed | full-layout-final.log |
| Fixed Node22.23.5 related suites |144/144,0 fail/skip/cancelled |node22-layout-final.tap|
| Guide-only behavior suites |78/78,0 fail/skip/cancelled; exact new desktop-width check then7/7 UI |motion-guide-final-corrected.tap,desktop-layout-{red,green}.tap|
| Built and actual browser | Fixed bytes, pinned design, source/draft protection, independent editable copy; actual original video plays;320/390/desktop full-width guide;0 page errors |layout-final-ui/,live-edge-browser.json|
| Original data / runtime |5 video,1 design,Review r6/settings unchanged;PID20204,0 active jobs and0 live write requests|live-restart.json,live-in-app-browser.json,live-edge-browser.json|

All failed logs and eleven runtime fixtures are archived outside the checkout with
verified per-file hashes. The current complete regression is explicitly red on
A28; neither this table nor focused144/144 declares a full regression pass. Original
Windows/macOS CI for this commit must be observed separately after push.
Evidence: `C:/Users/Administrator/.local/share/opencode/files/docs/eac-motion-guide-2026-12-11T15-02-55-802Z`.
DSH authentication/native Qt and real cloud account entitlement/quality remain separate.
Template detail/packages, asset-version library, first-frame/multi-reference inputs,
cloud music/SFX, stable admission, save retry/resume and other provider/account/host
features remain explicit rows in the38-item public behavior matrix. No full-parity,
merge, release or server-deployment claim is made by this batch.

## Independent template details, copies, EAC packages and saved-source motion — A44 / ADR-030

F04/F05 now use actual source material and capabilities. Search includes brand,
use, format and frame metadata; details keep production guides, recreation prompts,
licenses and missing dependencies separate. Browsing/details/package inspection
are read-only. Explicit native/source/reference copies get fresh project/artifact
IDs and r1, with source history, selection and unsaved drafts preserved until open.
Ordinary HTML stays source; reference mode is an editable brief awaiting production.
The old browser create-empty-project/save-source path is removed. Empty project
creation keeps its external API contract.

DesignStore serializes project creation, saves and template copies through one
mutation queue. Candidates and their resources stay private until manifest rename
succeeds; exclusive file creation and targeted compensation retain immutable paths.
Tests cover actual rename failure, concurrent candidates/saves, partial preparation,
restart, historical resource inheritance, collisions, hashes and directory junctions.
The only platform skip in this area is a file symlink that Windows denied (EPERM).
This does not solve crash orphan recovery or the video Store's general B14/B15 limits.

Sharing uses original eac-template-package/v1 JSON: 6 MiB request, 4 MiB decoded
files, 128 files, 128 KiB metadata, safe paths, lengths, SHA-256 and per-file rights.
Copies and re-exports retain original roles/licenses. Original unlicensed saved work
needs explicit rights declaration; it cannot override catalog/imported rights.
Canonical native content separately attaches the EAC AGPL runtime license, notices
and corresponding motion source while recording composition/assets rights. Copy,
edit and re-export tests verify every retained runtime byte and license.
No HyperFrames ZIP, upstream draft package or arbitrary component/runtime parity
is claimed. Closure scanning is conservative; sandbox isolation remains mandatory.

Selected revisions retain fixed resource manifests. Opaque preview and exports
serve only entry/listed resources; API fetch, forms and other package URLs stay
blocked. Source MP4 uses the existing render-template queue, trusted DesignStore,
explicit revision and integer frame size 16..4096. A private byte snapshot server
refuses other routes and redirects; source must implement __ready=true and
__seek(t). Real H.264 frames verify historical r1, CSS/image color and movement;
missing/tampered resources, encoding failures and cancellation preserve old output.
The existing templateId/htmlPath/native-motion paths retain their contracts.

The first backend run failed seven tests that wrote Node's read-only TestContext
passed property and one stale remote-map inventory. Corrected fixture ownership
uses a WeakSet and all transport operations stay in the inventory; the original
logs/fixtures are retained. An initial apparently healthy PNG was exposed as white
by stronger pixel assertions: Chromium local-network policy rejected loopback
resources from the virtual opaque export document. Verified routed bytes fix the
actual picture without changing browser permissions, API CORS or the opaque CSP.
Special #/%/space/Chinese entry names and root single-file resource scopes have
real browser/pixel checks. Package review found line-comment terminator, quoted
binding alias and unsupported script/CSS MIME gaps; targeted red-to-green tests
cover these while retaining every original case.

The first combined closing run recorded 220 tests /216 passed /3 failed /1 skipped.
The three failures were the retained A28 two-slide PNG capture, a newly exposed
historical SVG screenshot timeout and blocked legacy relative vendor images.
The latter two came from this batch's universal export isolation change. Keeping
inline SVG in the existing HTML export context and fulfilling same-origin vendor
bytes without redirects restores both contracts; exact red pixels now verify SVG
and image output. The corrected export/resource/workflow set passed17/17, including
plain saved-HTML WebSocket isolation and native license persistence. A subsequent
full run is recorded below; focused success does not establish an A28 repair.
The two old exporter tests had deleted their failed fixture in finally; only their
original log remains. All exporter failures now retain their directory. The first
deck's preserved fixture remains included in the external archive.

Node22.23.5 /Edge151 rendered a real160x96 H.264,4fps,1s source clip, verified by
FFmpeg decode, plus the built UI's96x64,10fps saved-source MP4. UI checks distinguish
saved red output from an unsaved green draft, preserve filename/session drafts,
show actual static-source failure, cancel a real job, and fit320/390px layouts.
The UI implementation hashes match the delegated final files; only the formal UI
test's dated machine path was replaced by tmpdir/environment overrides.
Renderer focused11/11 and existing publication/cancellation10/10 passed; package
scanner51/51 passed. Interrupted renderer runs are retained and excluded from passes.
Build passed; architecture recorded111 modules,567 imports,0 cycles/violations.

Harness restart had also stopped the original local service. Restart to PID14660
preserved all5 video projects,1 empty design project,Review r6/settings and zero
active jobs. The first read-only helper incorrectly required an artifact in that
empty design; the second used an ambiguous guide heading. Both observation errors
are recorded without product changes or writes. Final original-data/browser and
full-regression receipts below supersede those helper attempts.

Evidence root: C:/Users/Administrator/.local/share/opencode/files/docs/eac-template-workflow-2026-12-11T16-29-35-884Z.
Real cloud permission/credits/quality and authenticated DSH/native Qt acceptance
remain separate. Asset versions, first-frame/multiple references, cloud music/SFX,
stable request identity, retry_save/resume, other providers/accounts and remaining
host behavior stay open in the38-item public matrix. No full-parity claim is made.
The first closing full run on Node22.23.5 recorded857 total /843 passed /0 failed /
14 skipped. A subsequent read-only review still found a source-renderer isolation
hole: only the entry carried CSP. A real location.replace into a listed secondary
HTML reached six captures with a service origin and localStorage access. Zero
WebSocket upgrades were observed, so the retained red proof is an origin/storage
escape rather than proof of a successful network socket. Every resource response
now carries scoped CSP (stricter SVG policy), and saved-source contexts separately
intercept and close all WebSockets. Real navigation now captures origin null with
storage blocked. An independent attack test removes response CSP and still gets a
truthful WebSocket failure while preserving the old MP4/report and zero upgrades.
The targeted final check passed2/2. Its first development fixture incorrectly
expected a successful render while intentionally attempting a now-blocked socket;
normal navigation and the explicit socket attack are separate assertions, with
the original red/development records preserved. Independent final review found
this P1 addressed and no further blocking finding. The full final-code check follows.

The original idle service was updated from PID14660 to8324 after matching health,
installation, data directory and process identity. Restart preserved business JSON,
and each store remains structurally equal to the batch-start baseline:5 video
projects,1 empty design project,Review r6/settings,0 active jobs. Final real Edge
catalog details/source preview are ready. Workspace/dialog scroll widths fit
1280/758px,390/358px and320/288px viewports/dialogs, with zero page errors or API
writes (template_detail is a read-only POST). Both business files remain byte-for-
byte unchanged by live inspection. This is not authenticated DSH/native Qt acceptance.
The full run after the secondary-document patch recorded 859 total / 843 passed /
2 failed / 14 skipped. A28 PNG capture failed again. The other failure was the
workspace UI's final pageerror assertion: one 'Failed to fetch'. That unchanged
legacy fixture had deleted its own directory and captured no stack; it cannot be
reconstructed from the message alone. Workspace browser checks now record full
error stacks, failed requests and console locations, keep failed data, use the
canonical browser launcher and put screenshots in the external evidence directory.
A diagnostic focused run passed 2/2 with no failed requests or page errors; this is
not proof of a fix. A deterministic aborted template-detail fetch displayed its
actual error, retried successfully and caused no unhandled page error or writes
(1/1). Source review and the next full run must distinguish this from A28.

Final template closing used unchanged product code plus the new diagnostic and
network-failure tests. Node22.23.5 `npm test` completed **860 tests /846 passed /
0 failed /14 skipped /0 cancelled** in189.68s (`template-closing-full.log` and
`template-closing-summary.json`). The skips are the existing13 optional/platform
cases plus Windows file-symlink EPERM; junction checks actually ran. Build and
architecture passed afterward:111 modules,567 imports,0 cycles/violations;
package/lock remained unchanged. This executed green regression supersedes neither
the retained red logs nor the unresolved causes of A28 and workspace Failed to fetch.
The final workspace recorder adds per-frame rejection stacks/URLs and operation
phases without preventing browser errors, changing assertions, waiting or retrying.

A28's additional bounded diagnosis made no final product/test changes. Retained
HTML captured37/38 with the default browser surface versus38/38 without that flag;
an unmatched native-viewport probe captured2/24 versus24/24, but setting EAC's actual
1280x720/DPR1 viewport made both probes16/16. The differing conditions cannot prove
a shared root cause or justify changing production flags. All23 failures and invalid
runs are retained in `a28-final/bounded-diagnosis.md`; no A28 repair is claimed.

The existing final real-Edge read-only acceptance remains current because no
product source changed afterward. Health still identifies PID8324/instance
4613fd7f-15d9-4a26-bafe-21e73bcad133;5 video projects,1 empty design project,
Review r6/settings and business JSON are preserved. Cloud permission/quality,
authenticated DSH/native Qt and new-commit CI remain separate acceptance items.

## Private ordered references and first-frame video — A45 / ADR-031

The existing image/video queue now accepts reviewed fal GPT edit and Wan2.5 I2V
profiles. GPT uses1..16 ordered embedded images/count1/no size. Wan requires one
360..2000 raster and rejects PNG alpha/tRNS; its5/10-second/resolution request
omits aspect_ratio. Group budgets remain3MiB raw/4MiB base64/16Mi pixels including
duplicates. Shared private-image-inputs owns normalization, private snapshots,
byte-bound probe/decode, bounded deadlines, read verification and cleanup/recovery;
network/keys/Store/jobs stay with existing owners. Compatible edits still send
one multipart image. No source-repository implementation/runtime was used.

Every pending admission reserves the existing thirty-task queue. New jobs stay
private until Store's write tail succeeds, with close/maintenance/configuration
rechecks and timeline-preview deduplication inside that tail. Image/video jobs pin
provider/model/credential identity. The forms display reviewed controls and ordered
previews, copy actual draft images, and preserve explicit image/video adoption.
No automatic generation retry, stable client request identity, retry_save/resume,
all-provider support or live cloud account/quality acceptance is claimed.

The shared module's first standalone run had two assertion mistakes, retained with
fixtures. Corrected Node22 actual FFmpeg checks:23 total/22 pass/0 fail/1 file-symlink
EPERM skip; junction/hardlink tests actually ran. The adapter regression began with
5 contract failures on the old implementation. First integrated12-case run passed11
and failed a rotation-fixture prerequisite: FFmpeg's rotate metadata did not create
a Display Matrix. Explicit input display_rotation generated a real90-degree matrix;
the original assertion was strengthened with matrix type and all12 passed. No
production media validator was weakened; both failed logs/fixtures remain archived.

First combined reference check:121 total/116 pass/4 fail/1 skip. One was a real
terminal-state race: GPT's16-image job exposed completed before its private group
was removed. Result/status now stay private until cleanup; three deterministic
paused-cleanup cases cover success/failure/cancel, and queued cancellation remains
reserved/excluded from pumping until removed. Another failure was the changed
compatible count error text; the existing1..4 wording is preserved. The two option
failures came from Playwright1.64.1 resolving a label's option to the enabled select.
Native disabled/property/:disabled/accessibility and Home/End/arrow selection now
verify the actual invariant; UI6/6 passed with all draft/layout/payload assertions.
No waits, retries, skips or weakened errors were introduced to obtain those passes.

Read-only admission review found a new duplicate timeline-media window while a
private candidate writes; the write-tail recheck restores one job per source.
A deterministic paused write verifies one ID/one persisted job/unchanged project.
The combined corrected check passed125 total/124 pass/0 fail/1 skip. It also covers
key changes during staging/queueing, maintenance/close, failed admission writes,
private serving denial, actual input/output decode and unchanged prior contracts.

Canonical private paths use the already writer-locked physical data directory.
A real directory-junction regression failed startup before this correction and
passed afterward; it also checks interrupted-input recovery and HTTP denial under
a broad aliased output root. Input-root/job/file link rejection remains intact.
New direct module/test hooks use physical fixture roots so macOS /var aliases
cannot bypass ownership checks or make paused-cleanup tests hang.

The new built-workbench test initially read sessionStorage before the existing
debounced draft persistence followed the already-updated canvas. Its red fixture
and log are retained; the corrected test waits for that actual draft condition,
keeping the same full geometry/timing/keyframe assertion. It then passed1/1 through
real UI/HTTP/queue/media, with ordered duplicate GPT inputs, native Wan first-frame
payload, explicit image replacement/save and video import. It decoded1024-square
rasters and1280x720/5s H.264, sought/played video and read real pixels into canvas.
320/390px layouts and immutable r1/draft names passed; page errors were0. Three
media GET ERR_ABORTED events remain recorded in its receipt; playback/decode
checks passed, so this is not a claim of zero browser network events. Only the
provider Responses are deterministic local fixtures, not paid/live fal inference.
Final full-suite results and idle original-service update are recorded below.

The earlier template commit2956496's actual CIrun48980041112 failed one resource
path assertion on both platforms: Windows860 total/846 pass/1 fail/13 skip;
macOS860/837/1/22. Both compare resourceFile's physical path against an unresolved
fixture alias. Original CI logs are retained in template-ci-failed.log. A real ancestor junction
reproduced the old assertion failure while byte/hash/physical identity checks passed.
The corrected boundary assertion uses the resolved parent and relative containment,
rejects same-prefix siblings and preserves the exact resource suffix. Its focused
check passed22 total/21 pass/0 fail/1 existing EPERM skip. Remote acceptance of the
correction remains unverified until a new commit runs on both platforms.
The green local template execution never established green remote CI or an A28 repair.

Final reference-batch checks used Node22.23.5 and Edge151.0.4129.101:
`npm ci` and Vite build passed with unchanged dependency/lock metadata; architecture
reported112 modules/575 imports/0 cycles/0 violations. `npm test` completed919
tests:904 passed,0 failed,15 skipped,0 cancelled in213.50s. The15 named skips are
the13 existing optional/platform cases and two Windows file-symlink EPERM cases;
junction and hard-link refusal checks ran. Evidence lives outside the repository
in `eac-template-workflow-2026-12-11T16-29-35-884Z/reference-final-{full.log,summary.json}`.
All earlier failed logs and concrete failed fixtures remain recorded.

The authorized idle loopback service was updated only after the full regression
passed. Its installation/data identity was rechecked, with byte backups compared
before and after restart. PID8324 was replaced by PID16544, instance
3fdee8df-d3aa-40a0-affb-512e50212f2e. All5 video projects,1 empty design project,
Review r6/settings and business/design JSON bytes were retained. A separate real
Edge read-only context opened the original review project and empty design and
verified1500/390/320px layouts with0 writes,0 page errors and0 HTTP errors. One
media GET ERR_ABORTED remains in that receipt. The original in-app browser detached
before its post-update check: its initial storage snapshot is retained, but its
post-update session drafts are not independently verified. No live cloud request,
authenticated DSH/native Qt, merge, release or server operation occurred.

Cleanup verified SHA-256 for36 reference helper/failed-fixture files and archived
metadata for2 links without following external targets. The17 original private
worktree delivery files and diff were separately verified against their archive.
Both owned temporary directories were then removed; F20/F24 active worktrees were
preserved. Receipts are `reference-fixture-archive.json`, `reference-cleanup.json`,
`reference-live-restart.json` and `reference-live-after-headless/receipt.json`.

The reference batch CI run[48989430920](https://github.com/Ebony-Vinyl/EAC-design-world/actions/runs/48989430920)
completed successfully on both Windows and macOS for commit`6f941a5`. This remote
result covers that committed batch only; current music/SFX, identity and recovery
work have separate acceptance gates. The prior failed CI evidence remains retained.

## 2026-12-12 — Cloud music and sound effects integration in progress

Reviewed native fal profiles for Eleven Music v2.5 and Sound Effects v3 now use
the existing queue, independent write-only audio credentials, real MP3 staging and
explicit same-project/hash/revision adoption. The UI includes preview, import and
music selection with dirty-draft guards. Compose/produce/stock-download preserve
later manual music choices through a monotonic selection version while retaining
the newly created audio as an asset. [Contract](audio-generation.md), ADR-032.

Initial main integration build passed; architecture reported114 modules/587
imports/0 cycles/0 violations. The adapter portion passed52/52. The first combined
focused run reported80 total/66 pass/14 fail because EAC_BROWSER was omitted and
the installed Edge executable was not at the default locations. Its failure log
was retained. After setting the actual installed Edge151 path, all28 browser/fal/
settings checks passed with unchanged assertions. Existing caller regressions
initially passed31/33: two engine expectations omitted the newly retained compose
asset and new audioApiKeyConfigured flag. Exact expected kind/path/asset checks
and the settings flag were migrated; engine9/9 then passed. The old engine helper
removed its two failed fixtures, so their original bytes are unavailable; TAP
failures are retained and future engine failures now preserve their directories.
The existing music-credit and explicit replacement regressions passed7/7.

Queue/adoption/real-filesystem fault and built workbench acceptance remain active.
No current full regression, live cloud account request, local-service update or
commit was claimed for the 2026-12-12 audio integration report; its focused checks
did not close the remaining workbench/fault acceptance.

## 2026-12-13 — F20/F24/F25 integration status; final acceptance deferred

The latest focused F20 local suites recorded
85/85 across audio generation, audio UI and cloud-audio fixture integration; the
race-specific cases recorded 4/4 and the UNC UI case 1/1. These results do not
establish a real cloud request or close the remaining workbench/fault acceptance.

F24 identity and F25 recovery are now wired into the current tree across the
engine/Store, provider adapters, UI and shared operation routes. Earlier isolated
component evidence is request normalization 30/30, recovery receipt storage
46 passed/0 failed/1 skipped, and recovery adapters 52/52. Those component results
predate integration and do not establish the end-to-end acceptance gates.
F24 still needs integrated matching/conflicting concurrent-ID, changed-settings,
response-loss, persistence-failure/restart, UI-refresh and legacy no-ID evidence.
F25 still needs integrated original-task query and local retry-save evidence across
supported providers, including unchanged paid-POST counts, receipt lifecycle and
real output validation. Current F20 audio jobs do not claim F24 identity or F25
recovery support.

The read-only integration review also left these risks unresolved:

- Recovery must reconcile an unknown write outcome without losing the original
  receipt or issuing another paid generation request.
- Admission cancellation can race reservation, persistence and queue publication;
  the final outcome and cleanup need integrated evidence.
- Restart cleanup of partially written recovery/output state is not yet accepted.
- The `resume` capability after an explicit remote provider failure needs a
  defined, verified projection and lifecycle outcome.
- A deterministic request rejection must clear the UI's durable pending marker;
  ambiguous transport failure must still retain the original request ID for replay.

These are read-only review findings, not passing test results. Static inspection
of queue, receipt or transport wiring is not counted as test evidence. F25 full
acceptance remains pending until these risks and the frozen end-to-end gate are
resolved.

A timed-out integrated test run remains unresolved and is not counted as passed;
there is no complete result for it to support final acceptance. At the user's
request, no test, build or architecture check was run during this documentation
update. The complete F20/F24/F25 integration remains pending final acceptance.
No real cloud account request or provider permission/quota/quality/rights behavior
is claimed. Evidence remains outside the repository under the original
template-workflow directory, in f20-integration, f20-audio-adapter and f20-audio-ui.

### F24/F25 local integration follow-up

An ambiguous admission now reconciles the local manifest before same-ID lookup
or replay. A committed identity is retained without another generation POST;
an uncommitted ID becomes available only after reconciliation. Recovery adapters
now write into the files allocated by the receipt store, preserving candidate
identity and the store's seal checks.

On Windows, npm ci, build, architecture (118 modules, 615 imports, no cycles or
violations), and diff checks passed. Focused admission, recovery store/adapters,
HTTP and MCP: 112 passed, 1 skipped, 0 failures. Full npm test stopped at the
600-second limit without final totals. Chromium is now available locally. After
fixing missing recovery input, stale action expectations and a render race in
the test fixtures, all 61 browser and integration cases passed. Live cloud
and native DSH/Qt remain unverified.

## 2026-12-13 — F13 aspect variants local implementation

Restored the accidentally removed design project/artifact/state and motion-image engine routes from HEAD while retaining the ongoing F20/F24/F25 integration. Implemented `motion_composition.action=aspect_variant`, using the explicitly selected source revision, with landscape (1280×720), portrait (720×1280), and square (1080×1080) outputs. The variant is a new immutable artifact; proportional geometry, text size, scale and x/y/scale keyframes are adjusted, while source content and image paths are retained. Duplicate names and unsupported aspect values are rejected.

A focused regression covers each canvas, scaled geometry/keyframes, preserved image source, historical revision selection, source immutability, and name collision. `node --check src/engine.mjs` passed; `node --test tests/motion-variants.test.mjs tests/motion-composition.test.mjs tests/motion-integration.test.mjs` passed 28/28; `git diff --check` passed. The tool/HTTP/MCP and editor UI path still needs end-to-end verification. The broader OpenMotion work remains active; this is not a full feature-coverage claim.

## Retained failures and diagnostic limits

- **A28, unresolved:** first closing Node 22 failed two-slide captureScreenshot without a format label;
  post-A30's uninstrumented failure identifies PNG: `Protocol error (Page.captureScreenshot): Unable to capture screenshot`.
  Later success establishes no repair.
  The exporter/browser/lockfile match baseline; baseline controls replace only design-export.mjs in memory,
  not the checkout. No screenshot retry, viewport/flag change, assertion relaxation or production fix was applied.
- Both passive-v2 full controls captured five successful screenshots. Fixed six-round current-v4/baseline-v4/
  uninstrumented sampling executed 18 first-deck cases, not 18 suites. Two earlier v4 full attempts exited zero
  without TAP and remain invalid, excluded from passing totals. See a28-cdp-20261205/validation files and README.
- Local v5 focused export passed 3/3: six owned browser processes, five screenshots. Its bounded-detach/ownership
  self-checks are synthetic; it supports serial exports only. v2/v4 coverage is aggregate-only; v5 rejects missing IDs,
  owner loss and duplicate slides. Failed page-session creation can suppress browser sampling. The final forced-ID
  correction passed self-checks, but independent recheck hit that child session's 100-turn limit; no acceptance is claimed.
- **A29/B21, unresolved:** the passive full run failed desktop duration with unknown actual length; a later original-API
  0.3s/10fps request produced 0.1s/one frame, independently decoded. Healthy original-filter/STARTPTS comparisons
  do not explain that failure. Keep bounds/behavior; diagnostics only add actual duration/format to errors.
  Evidence: desktop-duration-diagnostic/, including agent-{findings.md,summary.json}; export-diagnostics-20261205/.
- **A30, fixed test observation:** post-B22's alleged child was pre-existing adb; generation-aware ancestry and real
  cancellation passed. See ADR-016, process-identity-{red,green}.log and process-identity-observation.json.
  This is not a claimed production process-leak fix. The failed full process snapshot was not retained.

## Operating loop

Consult AGENTS.md before changes; keep caller migration, deletion and focused checks together.
Raw failed/invalid results stay retained. Local tests do not establish real DSH, macOS/Retina,
optional bundles, ASR, npm/GitHub release or universal device/FS acceptance.

## 2026-12-13 — cloud media adapter regression follow-up

The Atlas/OpenDesign adapter integration case now covers authenticated task
submission and polling, an unauthenticated public image download, authenticated
OpenDesign video-content retrieval, the video idempotency header, and local
candidate publication. Its first run exposed a test-double assertion that assumed
every fetch call contained a `headers` property; the public download correctly
omits that property, so the assertion now handles its absence. No production
credential behavior was weakened.

The focused cloud-media, provider connection, request-identity, recovery, and fal
reference suites passed 130 tests with 0 failures and 1 skip. Dependency installation,
production build, and architecture validation passed (137 modules, 696 imports,
no cycles or violations). Real cloud credentials/quotas and native DSH/Qt behavior
remain unverified.

## 2026-12-19 — failed checks re-verification

The full Node 26.7.0 regression was re-run with the local Playwright Chromium
(`EAC_BROWSER`), two test workers, a 120-second per-test timeout and forced exit:
**1,225 tests, 1,209 passed, 0 failed, 0 cancelled, 16 skipped**. The 16 skips are
existing platform, optional-dependency and file-symlink cases. Production build and
architecture validation passed again (137 modules, 696 imports, no cycles or
violations).

The remaining failures were diagnosed as stale test assumptions or fixture timing,
not product regressions; no production source was changed in this pass:

- Atlas public image download now omits the `headers` object; the assertion checks
  the normalized headers instead of assuming a property exists. OpenDesign video
  content download retains its Authorization header and submit idempotency key.
- Saved generation jobs expose `generation.binding.credentialIdentity` only in
  private state; public jobs omit credentials and pins. The admission-write fault
  test now asserts the public persistence error code/message.
- The Unicode path test copies the new `src/history.mjs` dependency of `store.mjs`.
- UI reference submissions include the generated `clientRequestId`, and the I2V
  preview test seeks the `preload="metadata"` video to a real frame before sampling
  its pixel.
- Queued video work is pinned to its original model; changing the current model
  does not invalidate it. The changed-destination case updates `videoApiBase`, and
  the history fixture closes app/engine before removing its directory.
- Timeline drag tests scroll the taller timeline surface into the viewport and drop
  on the actual empty-layer row. Network-error UI tests expect the unified
  `连接中断或请求超时` message. The workspace preview test ignores only the known
  `Failed to fetch` raised by a sandboxed vendor demo whose fetch is blocked by
  `connect-src 'none'`; host-page errors still must be empty.

## 2026-12-20 — Review one-click agent handoff

The timeline Review “一键交给 Agent” action now continues the original host agent
session. The UI still records the user `request`, then posts the generated scoped
prompt to `plugin/client.js` over the loopback iframe bridge. The host accepts only
the exact loopback origin and registered motion/canvas frame, derives the target
session from that frame, and calls the official
`ctx.sessions.using(...).binding.session.prompt(..., 'queue')`.
`inputActions.setDraft()/submit()` were rejected because they would replace the
user's composer draft; the queue path preserves it. A request-id acknowledgement
returns to the dialog; standalone use, a missing session, or an unconfirmed host
falls back to the existing visible clipboard copy.

Tests for the Review UI, client handoff validation and prompt delivery, plus the
timeline-review contract, ADR-022 and backlog A46 were updated. Focused runs passed:
`node --test --test-name-pattern="timeline head trims" tests/export-ui.test.mjs`
(3/3), `node --test --test-name-pattern="review handoff" tests/plugin.test.mjs`
(2/2), `node --test --test-name-pattern="plugin opens its motion editor"
tests/motion-editor-ui.test.mjs` (1/1), plus `npm run build` and
`npm run check:architecture` (0 violations). The head-trim UI test now closes the
success toast before measuring so it cannot intercept the handle; the handoff
prompt assertion compares fields because the client module loads in a VM realm.
The global motion workbench now carries the current conversation's sessionId so a
one-click handoff can queue into it; a still-open panel reloads on session switch.
Unsaved timeline drafts remain in `sessionStorage`.

## 2027-01-01 — EAC 0.7.0 unused code review

Against `c2d0084`, the architecture scanner found 140 modules and 707 imports
(previously 709), with no cycles or violations. The two removed edges were
`server` → `design-store` and `verify-maintenance-package` → `paths`. All 477
first-party exports were retained. Manual review confirmed that all five
`refreshRecoveryView` calls read the durable receipt and that the updater owns
rollback availability. Kept positional callback parameters, generated selectors
and the plugin's intentional iframe reload.

CodeGraph MCP traced callers on `main` at `5ec9898`. Of the 140 modules in
the cleanup baseline, 80 paths appear in that index and 29 have identical
contents at both commits. Seven of those 29 changed during cleanup, leaving 22
that match the working files. The cleanup worktree has no separate index.
Checked current callers against the working files, including newer recovery and
motion code. Removed unused private arguments, component props and four theme
tokens.

The local export audit missed 57 source references through destructured dynamic
imports and a cached media loader. After resolving these bindings, 19 exports
previously attributed only to tests also have callers in application code or
scripts. All 24 local dynamic import edges have identified member references.
The original module graph and public exports are unchanged by this audit fix.

Two tests reproduced stale rollback status when a valid replacement backup had
the same receipt size and timestamp as a damaged one. Both installation paths
now clear the cached result immediately after replacing the backup. Rollback
still verifies the complete snapshot. Signed local and simulated remote installs
passed the new regression tests.

The picker checks now measure settled cards and seed storage in the host page.
Three UI suites share a browser media fixture that waits for encoded chunks;
the old fixed recording window sometimes returned a header without frames.
Windows, Node 26.7.0, Chromium 1248: build and architecture checks passed;
`npm test` reported 1,224 passed, 0 failed, 16 skipped (platform, symlinks,
host dependencies, optional assets and ASR). All 22 checks in the Open Design
and two picker verifiers passed. Provider tests used local fixtures.

### 2027-01-01 — Deep cleanup and terminal recovery status

`WorkspaceControls.jsx` now owns the identical workspace button and empty
state. The motion editor retains its toolbar button with different sizing and
accessibility behavior. The library keeps explicit template kinds and defaults
to `motion`. Three demo commands share job polling, grading and state helpers in
`scripts/demo-session.mjs`; each keeps its own input, preview and render policy.
Three media test suites share real FFmpeg frame decoding and RGB checks.

A failed generation could be visible to polling before receipt refresh, with
both recovery flags absent. A regression test pauses execution after the Store
commits a rejected Kokoro submission. The engine now derives recovery state
from the job and receipt together, without a second view cache. An unreadable
receipt disables both actions. Recovery admission still reads the durable
receipt and checks the execution epoch and credentials.

The staged snapshot passed clean installation, build, 22 browser checks and
`npm test` (1,228 passed, 0 failed, the same 16 skipped). Architecture: 142
modules, 714 imports, 0 cycles, 0 violations. The original 477 exports and 32
entry points remain; three internal exports support the shared helpers. No
package entry points changed. The full ASR and DSH host cases require their
local dependencies. No deployment or remote push was performed.

### 2027-01-01 — Cross-platform release checks for 0.8.0

The hosted Windows temp directory may use a short name; macOS may expose
`/var` through `/private/var`. With Node 22 a directory alias reproduced four
failures locally. Audio fixtures now use the physical root recorded by the
engine, and cleanup explicitly leaves an aliased ancestor untouched. Import
tests compare canonical paths and check the stock download's `assetPath`.
Store tests compare the reported rename failure with a direct filesystem
operation in the same directory. Recovery fixtures use the OS temporary
directory; the symbolic-link case checks both the failed-job conflict and
the completed-job cleanup guard. Production path and epoch checks stay intact.

The queue test holds the provider before headers, checks that private cleanup
starts before cancellation resolves, and releases its gate on test abort.
The separate stream-abort test still exercises cancellation during a body.
The hosted serial suite previously took up to 16 minutes before setup time;
the job budget is now 45 minutes. Test discovery and concurrency are unchanged.
On Windows with Node 22, the focused run passed 168 tests; the alias run
passed 10. Both skipped file symlink creation due to EPERM. The hosted
runners provide the remaining file-symlink and macOS checks.

The hosted fix branch passed both platforms, including the file symlink check.
Two follow-up macOS runs exposed timing races in source export confirmation,
timeline redo and watcher events. The export panel now binds confirmation to
the current revision and output settings in the same render. Changing a field
and restoring its previous value still requires a new confirmation. Browser
tests check submission without renewed consent and wait for undo/redo field
values. The watcher test uses the production debounce interval and counts
callbacks across quiet periods. Five local repetitions of these three cases
passed. The focused suite passed 45 with five real-host checks skipped.
