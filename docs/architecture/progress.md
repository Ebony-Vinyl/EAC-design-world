# Architecture governance progress

## Scope and baseline

Started 2026-12-05 at `5ec9898` (v0.6.1), in isolated branch `refactor/architecture-governance`
at `G:/EAC-design-world-architecture`; original checkout untouched. Initially kept local; the user-authorized PR handoff is recorded below. No merge, release or running DSH update.
Windows: Node 26.7.0, npm 11.19.0, Python 3.12; FFmpeg/FFprobe
`2026-10-29-git-31ba826726-essentials_build-www.gyan.dev`. Other builds/hosts need their own device evidence.

## Deliverable index

- [Canonical implementations](canonical-implementations.md): what callers reuse.
- [System map](system-map.md): ownership and dependency rules; [audit inventory](audit-inventory.md): B01–B22.
- [Decisions](decisions.md): ADR-001–021 and rejected alternatives; [backlog](backlog.md): A01–A34 status/next steps.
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
