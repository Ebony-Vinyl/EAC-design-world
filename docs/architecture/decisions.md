# Architecture decision record

Date: 2026-12-05. ADR-001–018 are accepted; implementation ownership is in the
[canonical table](canonical-implementations.md), run evidence in [progress](progress.md),
and unresolved work in the [backlog](backlog.md). Detailed historical review
transcripts remain in Git at `830003b`; this file keeps decisions and their limits.

## ADR-001 — Preserve product contracts while reducing internal complexity

- Evolve existing ESM modules in isolated, tested batches; reuse or delete before adding abstractions.
- Preserve persisted projects, native/HTTP/MCP contracts, real media and signed updates.
- Reject framework replacement, cosmetic directory moves, blanket compatibility removal and size-only splitting.

## ADR-002 — Parse dependencies using the installed build tool

- Use installed esbuild's parser/resolver for imports, re-exports, literal dynamic imports, cycles and layer rules.
  Reject handwritten import regex and a second parser stack; neither improves the existing build-tool contract.
- Evidence: 19 rejection tests, independent comparison of all 512 three-node graphs, separate Windows/macOS CI checks.
- Computed loading, worker/process entry points and third-party internals need separate runtime evidence;
  native cache loading remains in maintenance-reload.

## ADR-003 — Package metadata owns the version; runtime keeps a snapshot

- `src/version.mjs` reads package.json once and keeps the `VERSION` export and reload behavior;
  package-lock is generated metadata. Reject duplicate/generated literals and live disk getters.
- The old literal failed the fixture: cached imports must retain 9.8.7 after disk changes to 9.8.8;
  a new process sees 9.8.8. Node 22/26 and independent host/update/packaging review passed.
- Missing/corrupt package metadata fails first import. Optional real Harness reload remains separate acceptance.

## ADR-004 — Pure installation paths below catalog and infrastructure

- `src/paths.mjs` owns module-relative `ROOT`; remove 11 private JS roots and catalog's unused re-export.
  Catalog/OpenDesign keep asset restoration before reads; the packer supplies paths for older source packages.
- Reject lazy catalog lookups and a generic path service. Installation root, Store default and user data differ;
  Python retains `__file__`. Deep external `catalog.ROOT` users must migrate; package exports stay unchanged.
- Evidence: 14 path/npm tests, 142 related passes / 6 skips, both import orders, lifecycle-disabled installs,
  detached startup, Unicode/space/#/% paths and historical 0.4.0/0.6.1 packaging review.

## ADR-005 — Routed views own their requests; busy owns disabling

- Dispatch App/design/canvas at the React root; retain route/session/embedded/canvas flags.
  Canvas requests `templates=0`; the two existing buttons destructure disabled before spreading props.
- Reject conditional hooks, extra effect flags and a new cache/button framework.
- Three new cases failed first; 10 focused tests and 12 independent helper combinations passed.
  Built-browser tests use mocked APIs; embedded/picker equivalence was inspected, not real DSH acceptance.

## ADR-006 — Lock the existing draft during save; convert at the gesture boundary

- Busy disables every draft mutation and clears active drag; only accepted saves clear dirty state.
  At head trim, source delta is timeline delta × gesture-start speed; left bound is −sourceIn / speed.
- Preserve frozen drag geometry/tail limits. Reject replay/merge semantics and backend time-unit changes.
- Six cases first passed 1 / failed 5; all 14 export/UI cases then passed, plus 57 independent assertions.
  Project switching/external post-acceptance revisions were caller-reviewed; persistence format is unchanged.

## ADR-007 — Validate and persist maintenance settings before publishing them

- Build/validate next settings, synchronously write/rename, publish, then sync watcher; existing getters and
  acknowledgement fields survive. Forward fetchImpl to AnnouncementFeed; no rollback framework or second client.
- Seven new cases failed first, then 11 entry tests passed; focused 70/5 skips, integrated 38/5 skips.
  Independent review covered closures, timer reads, write/rename faults and watcher failure.
- Watcher failure can still warn while reporting watching; acknowledgement-write errors, orphan temp cleanup
  and cross-process serialization remain separate issues. The commit section contains no await.

## ADR-008 — One shared preview policy for HTTP and browser views

- Delete the server's private CSP; all three HTTP sites share previewCsp. Allow only this service's port/aliases;
  keep opaque sandbox origins, blocked connect/forms, optional bases, trusted classic templates, HEAD/downloads.
- Reject duplicate equality-tested policies and unrelated global origin tightening; foreign-port assets must move.
- Old Edge execution of a foreign-port script became zero receiver requests/CSP rejection; local assets load.
  Focused 39 passed / 2 skips; independent 13 passed / 1 skip. Optional bundles were absent; forms were inspected.

## ADR-009 — One pure clip-motion contract below engine and renderer

- Extract the renderer's strict rule into clip-motion; both callers use it and delete private type/validation tables.
  Engine preserves absent defaults and metadata; renderer consumes normalized values. No stored-data migration.
- Reject input coercion, a second validator and loading media just to validate. Previously invalid persisted amounts
  remain invalid at render; engine now rejects them earlier with the shared error, renderer diagnostics unchanged.
- Save rejection failed first; 49 combined cases passed. Independent comparison matched 118 old-renderer cases;
  rejected memory/disk bytes stay unchanged and all six motion types/legal amount boundaries remain supported.

## ADR-010 — Cancellation is checked before cached stock results

- Move existing checkAbort before both cache paths; retain AbortError/ABORT_ERR and cached result behavior.
- The old cancelled hit succeeded; the regression now rejects hit/miss without fetch and preserves the good cache.
  Combined 49 tests passed; independent review exercised the real provider with mock fetch.
- No new cache/retry/credentials policy: UI signals are still not forwarded by engine search;
  cached public metadata after credential removal retains existing semantics.

## ADR-011 — Revision files own their type; session keys share normalization

- readContent/fileFor/artifactView use kindFromName on the selected immutable path; creation/query share the
  200-character session normalization. Keep wx history, cross-type saves, v1 manifests and unbound/all-session reads.
- Reject per-revision migration fields, current-kind fallback and a new type-change ban.
- Five regressions failed first; independent old-generator/HTTP checks covered historical types, bytes, CSP and downloads.
  Integrated design was 22 passed / 1 screenshot failure; isolated export was 3/3. Preserve the failure as A28.
- Old Markdown exports stay rejected; signatures do not establish pixel fidelity. Corrupt paths/orphan recovery remain separate.

## ADR-012 — Explicit host directories use the existing service identity check

- Preserve health/version error policy; explicit nonempty dataDir delegates to verifyLocalService with the existing
  injected request. Its optional third argument leaves two-argument MCP calls intact; compare real installation/data paths.
- Reject private identity rules and merging default directories. Only explicit reuse adds the extra health request.
- Nine cases first passed 4 / failed 5, then 9/9; focused 41/1 skip, independent 34/1 skip plus 11 HTTP probes.
- Missing/null/empty dataDir keeps legacy health/version-only reuse. Checks are at startup; remote close owns no service.

## ADR-013 — Reuse media execution and validate review output before publication

- Remove two spawn/once lifecycles in favor of runMediaProcess; keep FFmpeg/QA semantics and explicit deadlines:
  template 600000ms, review 120000ms. Review stages beside output, probes/decodes one frame, checks abort, renames, cleans up.
- Reject direct `ffmpeg -y` publication, metadata-only QA and a generic transaction layer.
  Physical input protection uses BigInt dev/ino and ENOENT-only absence; shared ownership is refined by ADR-015.
- Independent 21 tests plus 18 boundary probes and integrated 47/47 passed; alias cases first passed 1 / failed 3.
  Timeout checks compress time with a real blocked child, rather than waiting ten minutes or treating abort as timeout.
- Rename is publication, not rollback: later abort/report/cleanup failure leaves output published. Stat cannot be
  cancelled or prevent later link replacement; Windows results do not establish Unix/network-FS behavior.

## ADR-014 — CI discovers regressions rather than maintaining a file whitelist

- CI Node 22 uses serial `tests/*.test.mjs` discovery on Windows/macOS; npm uses concurrency 2.
  Replace coverage of 27/59 files; retain FFmpeg/libass, Python, browser/build/architecture steps and 20-minute deadline.
- Prepared macOS CI opts into real capture with EAC_TEST_DESKTOP_CAPTURE=1; otherwise it explicitly skips.
  Correct voice preflight docs/assertions. Guard tests require representative entries, not arbitrary size minima.
- Evidence: 22 guard/path passes, 12 skip-condition checks, independent discovery/side-effect review.
  The first complete Node 22 screenshot failure stays failed; later outcomes are centralized in progress.
- No local mock substitutes for macOS/GitHub Actions/DSH/ASR/optional acceptance or proves the hosted time budget.

## ADR-015 — Timeline and review share physical source identity protection

- One outputAliasesInput checks every clip/music/voice input before probe/staging/encoding, comparing stat BigInt
  dev/ino and ignoring only ENOENT. Remove review's duplicate; keep caller errors, path rules and cancellation.
- A junction can replace source bytes at rename; a hardlink replaces only the output alias, leaving source bytes.
  Rejecting hardlinks tightens the shared boundary, not a proven hardlink source-loss fix. No encoding/retry changes.
- Reject string lowercase, realpath-only and equal-content hashes. Actual Windows spawn/close/publication evidence
  confirms the distinction; startup stat cannot prevent subsequent external link replacement.
- New cases first passed 6 / failed 13, then 19/19; focused 117/2 skips plus engine 3/3. Independent 49 read-only
  probes ran no media; the implementation's 40 publication tests are not independent execution. Other platforms remain unproved.

## ADR-016 — Cancellation-test ancestry includes the parent's PID generation

- CIM returns UTC birth ticks as strings; BigInt admits ancestry only when child is not older than observed parent.
  Missing relevant times fail. Keep returned PID array, recursive closure, genuine-exit assertions and production kill behavior.
- Reject ignoring adb by name/PID, longer waits or weaker assertions. PID 3980 was adb born at 17:55:19, before the
  18:48:59 suite; the missing failed snapshot prevents reconstructing PID 4816. This is a test-observation defect.
- Old traversal failed a one-tick counterexample; two pure cases and real capture cancellation passed 3/3.
  Independent 133 memory checks (120 orders) and native CIM sampling did not rerun browser/full suites.
- Snapshot ancestry is not a security primitive or a guarantee against PID reuse after observation; A28/A29 remain open.

## ADR-017 — Developer runners share the existing browser policy

- Seven JS runners and Python's embedded font probe use browserLaunchOptions; remove two private path lists and
  six Edge fallbacks. Explicit overrides now reject missing paths; platform discovery precedes bundled Chromium.
- Reject another wrapper/dependency and mutation-heavy demos merely to check selection. Keep workflow/runtime flags;
  isolate HTTP/engine/media/filesystem/browser side effects and reject unmocked dependencies in entry tests.
- Entry cases first passed 3 / failed 13, then 16/16 plus three platform cases; independent source/isolation review accepted.
  Build/Python checks and full Node 22/26 evidence are in [progress](progress.md); no real demo/font/preview generation is claimed.
- Delete two completed unreferenced plans; correct retained lock, Design availability and recommendation visibility guides.

## ADR-018 — Native shot planning reuses the existing production engine

- Reference OpenMontage's artifact-derived board and review checkpoints at the fixed SHA in
  [production-workflow.md](production-workflow.md); independently implement the behavior, with no upstream code,
  runtime, assets or dependency imports. Keep Store revisions, media execution and the existing job queue.
- Persist shot intent and explicit review records; derive the five stages from projects/jobs/outputs.
  Bind approval to plan content and rendering to plan, cut and quality. Verify output/review file metadata on
  board reads and delivery confirmation; preserve stale outputs and previous cuts rather than deleting evidence.
- AI tools can get/save/assemble, while plan/delivery confirmation remains an explicit workspace action.
  Require a written delivery note and current technical QA; neither a tool result nor QA establishes human approval.
- Existing sequential cuts can seed local shot drafts after a replacement dialog. Keep saving, approval and
  assembly separate; reject nonrepresentable overlap/gap/speed structures, and link to native assets/timeline/jobs.
- Reject a second scheduler, copied upstream pipelines and caller-supplied approval booleans. Existing projects
  without shot plans retain their workflow. File metadata is not immutable media versioning or authenticated identity.
- Backend and UI static reviews accepted; executed checks and unresolved A28/A32 failures are recorded in progress.

## ADR-019 — Physical path roots and Windows launcher termination

- Normalize architecture scan roots before comparing esbuild importer/target paths. Installation-root tests compare
  physical paths, preserving the module-derived ROOT contract across macOS /var and /private/var aliases.
- Existing local targets also use realpath: Windows file URLs can retain an 8.3 ancestor after esbuild resolution.
  Keep the resolver spelling separately for case checks, and leave unresolved imports as missing-import failures.
  Normalize both sides of the installation identity assertion without changing paths.mjs.
- Normalize the template asset root before creating staging directories; keep URL construction and entry paths
  intact. Directory aliases are valid, while asset links outside the physical root remain rejected.
- Reuse the existing Windows taskkill /T /F branch for all shared-runner termination, including FFmpeg/ffprobe
  launchers. Preserve browser IPC/grace, explicit deadlines, abort errors, awaited process close and staged output.
- Reject platform skips, relaxed cancellation assertions, longer deadlines, retrying missing pages or hard-coding
  Chocolatey installation paths. A native command launcher reproduces inherited-pipe retention; a Node launcher
  did not reproduce it and is not used as evidence of the failure.
- Red-to-green regressions and CI scope are recorded in [progress](progress.md); historical A28/A29/A32 remain distinct.

## ADR-020 — Editable motion reuses design revisions and the render queue

- Reference OpenMotion's public studio/workspace behavior at the pinned SHA in
  [motion-editor.md](motion-editor.md), and independently implement the layer,
  canvas, property and keyframe timeline workflow. Import no upstream source,
  assets, libraries, runtime, model gateway or dependencies.
- Keep motion documents in DesignStore's immutable HTML revisions, separate from
  video projects. The existing engine owns validated saves and revision conflicts;
  the editor owns unsaved drafts, undo/redo and save-time mutation locks.
- Approve only the dependency-free `motion-composition.mjs` as a shared browser
  document/animation rule. The Node engine alone serializes its standalone HTML;
  frontend minification cannot rewrite embedded runtime function identities.
- Pin artifact ID and revision before admitting `render-motion` to the existing
  queue. Regenerate trusted HTML from the saved model and reuse template capture,
  staged FFmpeg publication, cancellation, determinism and technical QA.
- Reject implicit conversion or replacement of ordinary/custom HTML, a second
  scheduler/database, external image URLs and claims of full OpenMotion format or
  provider parity. Existing source, video/audio and production workflows remain.
- Actual validation, retained failures and target-host limitations are in progress.

## ADR-021 — Left navigation and video editing reuse host panels and project timelines

- The motion workbench belongs in DSH's left global navigation, beside Plugins and
  Automations. Register `sidebar.panellist` and a matching keyed `main` panel;
  remove the superseded right-sidebar motion tab. Keep the session-bound preview
  canvas unchanged, and direct the composer shortcut to the same global panel.
- Expose video editing within that workbench through the existing TimelineEditor,
  video Store and render queue. Do not add video streams to the self-contained
  motion document or introduce a second timeline model, scheduler or database.
- Keep uploaded media under engine ownership, stream/cap input, probe before
  admission and remove failed uploads. Preserve colliding names in separate
  directories and use physical paths when checking publication ownership.
- Source media remains untouched. Split clips using source-time offsets at speed;
  retain browser drafts, explicit save revisions, clip undo/redo and export locks.
  Requested render revisions reject if superseded before execution.
- Numeric and pointer edits cannot place two clips over each other on the same
  UI track. Moves find a free gap; trims stop at neighbours and source limits.
  Display legacy same-track stacks on separate lanes, retaining existing engine,
  renderer and NLE contracts instead of rewriting saved projects on load.
  A shared ruler and draggable playhead seek actual decoded media; retain the
  last picture at the end, frame-step keyboard access and save-time locks.
- Reuse production approval checks, cancellable FFmpeg execution, review sheets
  and technical QA. Browser cuts/audio preview does not claim final LUT, grading,
  caption or mix fidelity. Motion exports can be referenced as video sources while
  retaining their original editable motion document.
- Reject copying the reference project's source, embedding its runtime, silently
  converting existing HTML, and treating a fixture result as actual host acceptance.
  Validation and retained failures are recorded in progress.
