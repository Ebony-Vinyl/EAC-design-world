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

## ADR-022 — Timeline Review uses separate comment revisions and explicit user acceptance

- Independently implement the pictured people/agent review loop from public product
  behavior. Keep the connected agent external; the host's official session prompt
  queue performs one-click handoff with scoped context and leaves the composer
  draft untouched. Clipboard remains an explicit fallback when no host session
  is available or the browser refuses clipboard access.
- Store review records under the existing video Store with an independent review
  revision. Comments/replies cannot invalidate a local clip draft; anchor changes
  are flagged rather than silently rebased.
- Share the existing engine timeline validation between direct saves and proposals.
  Native, HTTP, local/remote MCP expose get/reply/propose; acceptance/rejection/undo
  remain user operations. Reject stale project/review revisions and new collisions.
- Persist accepted timeline and review status together through the existing Store
  save, retaining ordinary clip history. Undo is a later revision, guarded by the
  applied content signature. Existing B14/B15 fault limits are not declared solved.
- Produce source thumbnails and waveforms in the existing cancellable queue and
  shared process runner. Stage outputs, compare source identities and keep errors;
  do not fabricate previews, overwrite media or create a second scheduler.
- Reject automatic edits to unsaved drafts, fake internal-agent responses, copied
  upstream code and claims of multi-user realtime state or full format parity.
  Contracts, limits and actual checks are in timeline-review.md and progress.md.

## ADR-023 — Image generation candidates reuse jobs and explicit motion drafts

- Implement the publicly described generate/preview/select/adopt behavior independently,
  without reference code, assets, dependencies or a reference-project gateway.
- Use configured OpenAI Images-compatible HTTP services. Endpoint/model remain public
  configuration; the credential follows existing write-only settings/redaction rules.
  Configuration is not evidence that an external model is operational.
- Persist candidates as results of `image-generate` in the existing queue/Store, owned
  by a motion design project. Native/HTTP/MCP `motion_images` list/read share the
  engine; reject cross-project reads and changed candidate bytes.
- Bound requests and raster sizes; do not forward credentials to image URLs or follow
  redirects. Decode through the shared abortable media runner and publish the whole
  staged batch only after validation. Keep failure/cancellation states visible.
- Preview and generation cannot change the composition. Explicit adoption enters the
  existing editor draft; replacement updates only image `src`, preserving geometry,
  timing, animation, name/order and visibility. Keep undo, save locks, stale-revision
  checks and immutable history. Never overwrite an original image or revision.
- Reject simulated generated assets, automatic adoption, credentials in project data,
  a second scheduler/database, and claims of reference-conditioned image editing,
  video generation or all-provider compatibility. Verification uses a clearly labeled
  local HTTP provider fixture plus real raster decoding and Chromium; cloud-model
  acceptance requires the user's configured service.

## ADR-024 — Reference-image edits extend the existing image jobs

- Extend `image-generate` with an optional embedded `referenceImage`, preserving the
  existing text-only request contract. Independently implement the publicly described
  reference/edit/candidate/adopt behavior; inspect only product documentation.
- Snapshot the selected image from the current draft at submission. The engine owns
  a private job input file and persists only its MIME/size/hash in job metadata. Check
  admission again after async staging; retain the thirty-job limit and close/maintenance
  rejection. Do not store raw inputs in public jobs or change a saved source revision.
- Validate bounded PNG/JPEG/WebP bytes and decode them through the shared cancellable
  media runner before uploading multipart `image` to the configured `/images/edits`.
  Use the existing write-only credential and settings snapshot, timeout, candidate
  validation/staging and job failure/cancellation behavior. Unsupported edit services
  fail visibly instead of discarding the reference or returning simulated results.
- Dispose inputs at terminal states and shutdown. Under the existing exclusive Store
  lock, startup removes interrupted UUID-named input files, including pre-persistence
  orphans. Do not expose input files through the output-serving boundary, even with a
  broad output root; leave unrelated filenames intact. Shutdown drains reference job
  admissions (including asynchronous staging and its rejection/cleanup) before release.
- Share existing candidate preview and explicit add/replace. Replacement still changes
  only `src` through the canonical motion helper, preserving timing, geometry and
  keyframes with ordinary undo/drafts/conflict checks/immutable revisions. Read-only
  use of a locked reference does not authorize replacing a locked target.
- No reference source, dependency or gateway is imported. This extends ADR-023's former
  text-only scope; video models, multi-reference/mask editing and all-provider parity
  remain unimplemented. Fixture transport/Chromium evidence cannot establish cloud
  image-model quality or provider availability. Actual checks are in progress.md.

## ADR-025 — Generated video candidates reuse project jobs and media imports

- Reproduce the publicly documented generate/preview/select/adopt behavior from the
  pinned OpenMotion README (443–458, 669), without reading implementation code or
  importing source/assets/dependencies/runtime. First-frame controls are not confirmed
  by that document and are outside this increment.
- Configure `videoApiBase`, `videoModel` and write-only `videoApiKey` independently
  from image settings. Target the documented OpenAI Videos asynchronous protocol:
  multipart POST `/videos`, GET `/videos/:id`, then `/videos/:id/content`. Accept
  4/8/12 seconds and standard landscape/portrait sizes. Do not imply compatibility
  with all providers or silently translate unsupported protocols.
- Use `video-generate` in the existing Store/queue. Snapshot endpoint/model at admission
  and credentials at execution; reject changed endpoint/model before execution.
  Persist bounded remote IDs/status/progress, never arbitrary provider error bodies
  or credentials. Share generation URL/bounded-response rules with images, while
  retaining each adapter's domain validation.
- Stream at most 256 MB under a twenty-minute deadline into a job-owned stage. Probe
  dimensions/duration, require H.264 MP4 and decode through the shared cancellable
  media runner before atomic publication. Check abort after publication and cleanup,
  and clean unpublished results again before cancelled/failed job registration. Record
  the job-owned output directory before writing; exclusive startup recovers strict
  stage names and the fixed candidate for failed/cancelled/interrupted jobs, even if
  outputRoot changed, without removing completed candidates or unrelated files.
  Local cancellation stops polling/download/decoding; the remote provider may continue
  rendering and charging. Keep its ID for diagnosis; do not claim remote cancellation.
- Native/HTTP/MCP `video_generations` list/import share one engine implementation.
  Only completed candidates belonging to that project can be imported. Verify saved
  bytes/hash and require the current project revision, including at the final Store
  update after probing. Canonical physical output paths match imported asset paths
  through aliases. Reimport at the current revision is idempotent. Import adds
  an ordinary asset; existing timeline operations separately choose timing/tracks.
- UI never owns persisted candidate state. Preview/generation do not mutate projects;
  adoption waits for unsaved timeline edits to be saved and uses existing conflicts,
  history, drafts and undo. Use local provider fixtures plus real FFmpeg/Chromium
  validation; cloud generation quality/availability requires a configured real service.

## ADR-026 — Model directories extend existing generation settings

- Independently implement provider configuration, refresh/search/select and explicit
  saved defaults from public README/user documentation only. Do not read/import the
  reference implementation, tests, assets or runtime. Preserve existing generation
  adapters instead of inventing compatibility for native fal/Atlas/WaveSpeed routes.
- Keep image/video service settings and write-only keys. Provider presets fill a
  connection draft; changing destination clears the previous key. Retain manual IDs.
  Directory membership never implies generation capability, quota or authorization.
- Share generation HTTP URL/byte limits; use saved settings only for GET /models.
  Keep safe IDs, bounded same-origin cursor pagination, no redirects or provider
  diagnostics. Refresh failures leave cache/selection untouched; empty results stay
  empty. No automatic model or paid provider failover.
- Existing Store owns per-modality catalogs keyed by base/credential digest. Hide
  stale account data from public state. Abort superseded requests, deduplicate
  concurrent reads of the same remote catalog and drain refreshes during close.
- Native/HTTP/MCP use one engine operation; Settings applies selected models only
  through ordinary saves. Browser responses remain owned by their saved connection;
  late old-service data cannot overwrite the new service or project selection.
- Reject a second gateway/database, arbitrary refresh URLs or request credentials,
  implicit generation/adoption, environment credential fallback and claims of native
  all-provider parity. Formal checks and real-fixture limits are in progress.md.

## ADR-027 — Native fal profiles extend existing generation jobs

- Independently implement official fal catalog/queue contracts, consulting only
  official docs and pinned reference README/user documentation. No reference code,
  SDK, tests, assets, dependencies or runtime is introduced.
- Keep image/video settings, write-only keys, queue, persistence, media validation
  and adoption. The fal preset selects the queue base; its public directory is
  queried anonymously. Directory categories discover IDs, not a common input schema.
- Reviewed FLUX Schnell and Wan 2.5 profiles define paid requests. Unsupported IDs
  fail before submission. Wan uses string duration 5/10 and 720p/aspect controls;
  retain actual decoded dimensions, with no fake resize/trim. Compatible protocols
  and their reference-edit contract remain separate.
- Send Key authentication only to the canonical queue origin. Validate task IDs,
  owner/app query URLs, 202 and terminal errors. Persist original remote IDs; bound
  JSON/media and suppress provider diagnostics. Restrict CDN domains/bucket, reject
  redirects and never forward provider credentials to public files or catalogs.
- Do not silently repeat paid POSTs. Cancellation/close stops local work and cleans
  stages; remote cancellation/recovery remains explicit future work. Keep actual
  failures, failed fixtures and original projects/drafts.
- Reject a schema-guessing universal gateway, implicit paid failover/adoption,
  arbitrary output hosts or fabricated media properties. Cloud credits/quality and
  other providers remain unverified. Executed evidence is recorded in progress.md.
## ADR-028 — Kokoro cloud narration uses existing voice jobs

- Independently implement official endpoint schemas and queue documentation only.
  No upstream implementation, SDK, runtime, asset or test is read or imported.
- Use `voice` with explicit provider `fal`; omitted/local preserves SAPI/say/Mambo.
  Keep local voice defaults separate and add a dedicated write-only `ttsApiKey`.
  Require explicit language/voice, expose nine checked language profiles and 54
  exact voices, and send prompt/voice/speed/safety with no guessed language field.
- Extract the existing fal queue protocol into `runFalQueue`; image/video retain
  their request schemas. Use full endpoint submit and validated owner/app reads,
  persist IDs, never repeat a paid POST or claim local cancel stops remote billing.
- Bound local resources to 5000 characters, 64 MiB, ten minutes of output/wait.
  These are EAC policies, not undocumented provider limits. Read sample rate,
  channels and duration from actual PCM WAV; stage, probe and fully decode before
  atomic publish. CDN requests carry no key and follow no redirects. Private
  stages, failed/cancelled outputs and unrelated paths are never file-authorized.
- Generate candidates without changing the project. Explicit adoption verifies
  ownership, completed status, current revision and SHA256, then sets narration
  and adds an audio asset in one existing Store mutation. Keep clips and earlier
  files; UI guards unsaved timeline drafts and requires a deliberate replace.
- Reject a second queue/gateway, inferred language, arbitrary model/URL settings,
  environment/other-service credential fallback and silent local synthesis.
  Real cloud permission, credits and voice quality require a configured key;
  local deterministic audio proves only protocol, decode and adoption.

Kokoro acceptance preflights FFmpeg/FFprobe before a paid submit and forces WAV
demuxing/protocol restrictions before the first untrusted media read. Store state
and atomic temporary siblings are never exposed by the file API, even when a
user selects a broad output directory. Negative controls and retained failures are
recorded in progress.md; full success does not reclassify historical A28.

## ADR-029 — Motion.md snapshots describe saved work and reuse into independent plans

- Independently implement the public guide behavior inside existing EAC projects.
  `src/motion-guide.mjs` owns factual snapshots, signatures, safe deterministic
  Markdown and validation; existing production operations own shot planning and
  human approval. No upstream implementation, guide content or runtime is reused.
- The existing video Store keeps up to 32 immutable guide versions per project.
  Each binds its source revision and plan/timeline signature, explicit user notes
  and an optional fixed Markdown design revision with content hash. Downloads and
  the UI read the same snapshot. Later edits mark it stale without changing bytes.
- A guide for an ordinary timeline never creates `production`; saving descriptive
  notes does not change clips, assets, approval signatures, last output or render
  content. Brand/facts/transition cues are explicit notes, never inferred approval
  or effects already applied. Text/filenames are escaped and local absolute media
  paths are not published in the guide.
- Explicit reuse creates a new independent unbound scene plan with fresh IDs and
  no inherited media, outputs, jobs, approvals or history. Keep the source selected
  until the user opens the new project. Source and local drafts remain intact.
- Timeline guides retain actual tracks, gaps, speed and sound facts. Converting a
  timeline to the existing sequential shot planner requires contiguous nonoverlapping
  normal-speed visual clips. Reject unsupported conversions while preserving the
  downloadable guide; do not silently collapse layers or change timing.
- Reuse existing engine `production_workflow` and native/HTTP/MCP adapters, revision
  checks, Store saving and safe file policies. The download route accepts a fixed
  guide ID, not a filesystem path. Build/architecture/media/browser/regression
  evidence and honest failures are recorded with each implementation batch.
- Guide/copy commits use the existing Store write tail with private candidates and
  publish only the affected project after successful atomic replacement. Ordinary
  save serialization occurs in its queue slot; project/review revision checks and
  mutations run in the same queue. Callers were inspected: 20 project updates,
  13 direct saves and one independent review update. Settings/jobs/composer and
  ordinary creation retain their live objects while a guide writes. Their old
  failure/close semantics remain B14/B15; this is no claim of a global transaction fix.

## ADR-030 — Copy fixed template material through the design authority

- Details describe separate native, self-contained source and reference-brief
  capabilities. Production guides and recreation prompts retain their actual type;
  missing dependencies and rights remain explicit. Existing library adapters keep
  ownership, and ordinary HTML is not converted into visual motion layers.
- Explicit copies use a source digest or a validated EAC package, new project and
  artifact IDs and r1. DesignStore stages private candidates and publishes only
  after successful manifest replacement, through its existing mutation authority.
  Reject browser-side create-empty-project then save-source sequencing.
- Resources belong to selected immutable revisions and exact manifest paths.
  Preview and design exports scope resource requests to that package while keeping
  opaque origins, blocked API fetch and existing origin policy. Do not expose an
  installation directory or relax API CORS for `Origin: null`.
- Share `eac-template-package/v1` JSON with bounded files, hashes, explicit per-file
  rights, attribution and static closure checks. Reject ZIP compatibility claims,
  remote dependency fetching, blanket relicensing and executable import hooks.
  Dynamic-source refusal and crash orphan recovery remain explicit limitations.
- Contract and acceptance boundaries: [template workflow](template-workflow.md).
- Saved-source motion uses the existing render-template job with an internal
  DesignStore identity and explicit revision/frame size. Private manifest byte
  snapshots, redirect refusal, opaque CSP on every resource/document response,
  separate WebSocket refusal and the existing time-control/QA/cancel
  path keep source adaptation separate from native-layer editing. No static-page
  video fallback or external runtime installation is introduced.
- Canonical native packages attach EAC runtime AGPL text, notices and corresponding
  source while recording composition/assets separately. Copy/edit/re-export cannot
  relicense that runtime with a blanket user declaration. Scanner checks remain
  conservative; preview and export isolation are mandatory.

## ADR-031 — Fixed private image groups feed reviewed edit and first-frame profiles

- Image/video jobs normalize public embedded inputs into ordered groups, then
  privately stage and really decode the complete group before admission. Shared
  private-image-inputs owns only validation, snapshots, reads, discard and recovery;
  credentials, network, persistence and scheduling stay with their existing owners.
- Public callers cannot supply private summaries or paths. Ordered duplicates count
  against the same3MiB/raw,4MiB/base64 and16Mi/pixel group budgets; sixteen input
  slots do not multiply these limits. A shared30-second stage/read deadline and
  the existing cancellable media runner bind hash and decode to one byte snapshot.
- Use the writer-locked physical data directory for the private root. Preserve
  configured data-directory aliases (including macOS /var), while rejecting links,
  junctions, hardlinked inputs and changed ownership below the canonical root.
  HTTP denies that root independently of broad outputRoot settings. Same-privilege
  ancestor replacement races remain documented; no portable openat claim is made.
- Keep the existing Images single multipart image protocol. GPT edit supports the
  reviewed EAC subset count1/no size with ordered image_urls; Wan image-to-video
  uses a required single frame, duration string and resolution without aspect_ratio.
  First frames meet360..2000 bounds and reject PNG alpha/tRNS without conversion.
  Wan output retains actual validated geometry rather than a text-video aspect.
- All pending admissions reserve the existing thirty-task queue. A candidate stays
  private through the existing Store write tail; recheck configuration/close and
  timeline-preview deduplication before publication. Failed admission removes its
  group; terminal status/result follows cleanup, and pending queued cancellation
  cannot be pumped. Close aborts/drains admissions and cleanup before lock release.
  This targeted guarantee does not repair every historical Store B14/B15 path.
- Provider base/model/key identity is fixed for image/video admission and execution;
  a changed credential refuses the queued request. No automatic paid resubmission,
  cross-provider fallback or stable request-id/retry_save/resume claim is added.
  Actual account permission, data URI support and visual quality remain live checks.
- Existing UI keeps drafts and requires explicit image replacement or video import.
  Capability-driven forms omit unsupported controls; generation uses the same
  engine HTTP/native/MCP transport. [Reference contract](reference-generation.md).

## ADR-032 — Cloud audio candidates preserve explicit adoption and later music choices

- Existing video projects, Store and queue own prompt-driven music/SFX jobs. A
  narrow audio adapter consumes the shared native fal queue for reviewed Eleven
  Music v2.5 and Sound Effects v3 profiles. Keep a separate write-only audio key,
  exact per-kind controls and an MP3-only subset; a model directory does not
  establish account permission or support for another schema.
- Preflight local media tools, stream bounded credential-free downloads without
  redirects and force MP3 demuxing for probe and complete decode. Actual decoded
  duration, sample rate, channels and hash describe the candidate; requested
  duration and a provider MIME header cannot replace those checks.
- Running and terminal audio job candidates use the existing Store write tail and
  publish only after manifest replacement. Keep a failed terminal update outside
  live Store state, fence the task and expose pending persistence honestly. Do
  not use another scheduled attempt to repair a failed write through a paid POST.
  This scope does not resolve all legacy Store B14/B15 paths.
- Generation/preview changes no business project. Explicit import or music
  adoption requires the same project, a complete candidate, its verified bytes
  and the current revision. Preserve narration, clips and old assets; the UI
  retains drafts and blocks adoption of a candidate while the timeline is dirty.
- A monotonic manual music selection version distinguishes A→B→A and explicit
  clearing. Compose, produce and stock-download compare the version captured at
  admission inside their project update. A later manual choice wins while the
  newly produced audio remains an asset. Reject whole-project revision blocking
  and path-only comparisons: unrelated edits and A→B→A have different meanings.
- Stable request identity and original-task recovery have separate acceptance
  gates. Actual permission, credits, musical quality, loop seams and licensing
  require a live account. [Contract](audio-generation.md).

## ADR-033 — Stable generation identity binds retries to the original request

- Normalize an optional `clientRequestId` at the shared generation boundary and
  persist a versioned binding for the original project, normalized intent,
  provider/model/credential scope and output destination with the job before it is
  published to the queue. A matching ID reuses its original job; a conflicting
  intent is rejected. Keep credentials and raw reference bytes out of public job
  state; UI request records preserve the ID before submission, and HTTP/native/MCP
  delegate to the same engine operation.
- Keep the existing no-ID path for legacy callers. The current integration covers
  image, video and explicit fal speech requests; F20 audio jobs do not claim this
  identity contract. EAC can prevent its own duplicate paid submission for an
  accepted ID, but cannot promise provider-side exactly-once execution.
- Integrated acceptance remains open; see the F24 gate in [progress](progress.md).

## ADR-034 — Recovery acts on the original generation job

- Expose `job_recover` actions `resume` and `retry_save` against the original job.
  Validate private, expiring recovery receipts before provider or filesystem work;
  retain the original binding and use execution epochs to fence stale attempts.
- `resume` queries the saved provider task instead of submitting a new generation.
  `retry_save` retries local publication from a sealed result without polling or
  generating again. Jobs without sufficient original evidence remain unavailable
  for recovery rather than receiving a fabricated binding.
- Keep recovery within the existing engine, Store, provider adapters and UI
  capability projection. The integration covers image/video/speech paths; F20
  audio jobs do not claim recovery. Provider retention, billing and remote
  exactly-once behavior remain outside EAC's guarantee. Integrated acceptance is
  open; see the F25 gate in [progress](progress.md).
