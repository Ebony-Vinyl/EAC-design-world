# Architecture decision record

## ADR-001 — Preserve product contracts while reducing internal complexity

- Date: 2026-12-05
- Status: accepted
- Context: this is a local video/design production tool with native Harness, HTTP,
  and MCP entry points, real media execution, signed maintenance updates, and
  existing persisted projects. A new conceptual architecture cannot replace those
  contracts without evidence.
- Decision: evolve the current ESM modules in isolated, testable batches. Choose
  deletion or one existing implementation before adding an abstraction. Do not
  rename directories for appearance or merge distinct domain concepts.
- Alternatives rejected: framework replacement, monorepo/workspace conversion,
  broad file splitting, blanket compatibility removal. None fixes a demonstrated
  problem in this baseline.
- Consequences: every batch identifies callers, tests, deletion scope, and safety
  constraints. Unresolved product choices are explicitly deferred in the backlog.

## ADR-002 — Parse dependencies using the installed build tool

- Date: 2026-12-05
- Status: accepted after implementation, rejection tests and independent review
- Context: import grep alone misses re-exports/dynamic literal imports and can count
  comments. The repository already depends on esbuild for builds.
- Decision: use esbuild's parser/resolver hooks for first-party module inventory,
  detect cycles, and enforce documented dependency direction without a new
  dependency. Inventory process/worker and variable imports separately.
- Alternatives: a new lint/parser stack adds tooling and maintenance; handwritten
  import regex is less reliable. Neither is needed for the current modules.
- Acceptance: tests must prove legitimate imports pass and forbidden imports,
  cycles, and syntax errors fail; CI must run the check on every change.
- Evidence: 19 guardrail tests cover real module resolution, extensionless/case
  combinations, self exports, file URLs, cross-drive escapes, Vite asset query
  semantics, browser/runtime boundaries, cycles, missing files and invalid syntax.
  Review also compared all 512 three-node graphs with independent reachability.
  Windows/macOS CI runs the checker and rejection tests in separate failing steps.
- Boundary: arbitrary computed loading and third-party dependency internals are not
  claimed to be parsed. Runtime native cache loading stays at maintenance reload.

## ADR-003 — Package metadata owns the version; runtime keeps a snapshot

- Date: 2026-12-05
- Status: accepted after independent review
- Context: package.json and a handwritten runtime literal both contained 0.6.1.
  Maintenance intentionally distinguishes code already running from files installed
  by an update, so reading the disk version on every access would break that contract.
- Decision: `src/version.mjs` reads package.json once when evaluated and retains its
  existing `VERSION` export. Existing callers and reload cache-purge behavior remain.
  package-lock metadata is validated against package.json by the release test.
- Alternatives rejected: a generated checked-in literal adds a generation/sync step;
  a live getter falsely relabels running code after files change; moving JSON reads
  to every caller duplicates snapshot timing and file-location rules.
- Evidence: the new fixture failed on the old literal (0.6.1 instead of 9.8.7), then
  passed after the change. Writing 9.8.8 leaves the cached import at 9.8.7; a new
  process reads 9.8.8. Node 22 and 26 focused tests passed. Independent review checked
  host, maintenance, updater, reload and packaging callers; no browser import chain.
- Boundary: a missing or corrupt package.json fails first import, as an incomplete
  installation should. Real Harness cache reload remains subject to optional host
  dependencies; contract harness tests do not replace that integration.

## ADR-004 — Pure installation paths below catalog and infrastructure

- Date: 2026-12-05
- Status: accepted after independent packaging/startup review
- Context: 11 JavaScript installation-root definitions and path-only catalog imports
  coupled storage/maintenance/launch infrastructure to content loading. OpenDesign's
  return import created the one confirmed first-party dependency cycle.
- Decision: `src/paths.mjs` owns only `ROOT`, calculated from its own module URL.
  All actual path-only consumers migrate; catalog no longer exports ROOT because
  no actual public export or remaining caller requires it. Catalog and direct
  OpenDesign imports retain explicit asset restoration before module-level reads.
  The npm packer supplies paths alongside bootstrap when packaging older sources.
- Alternatives rejected: copy path expressions (keeps drift), lazy catalog lookup
  (retains upward ownership), compatibility re-export (no real caller), generic
  path/config service (adds an interface for one immutable value).
- Evidence: 14 path/npm tests passed, including lifecycle-disabled pack/unpack and
  both library import orders; 142 related tests passed / 6 skipped. Independent
  review exercised real detached startup, local service reuse, wrong-data-root
  rejection, Unicode/space/#/% paths, and packaging historical 0.4.0/0.6.1 sources.
- Consequences: installation root, standalone Store default and platform user data
  remain different concepts. Python workers retain their own `__file__` location;
  generated JavaScript imports paths. Undocumented external scripts deeply importing
  `catalog.ROOT` must use paths; package exports and published transports are unchanged.

## ADR-005 — Routed views own their requests; busy owns disabling

- Date: 2026-12-05
- Status: accepted after independent UI review
- Context: canvas/design returned early inside App after workspace hooks had already
  scheduled polling and catalog loads. Two button helpers let spread props overwrite
  the computed busy disabling state.
- Decision: dispatch canvas/design/App at the existing React root. Retain the same
  route flags, session, embedded wrapper and canvas mode. Canvas requests engine
  state without templates. Destructure disabled in the two actual button helpers.
- Alternatives rejected: conditional hooks, extra effect flags and a request/cache
  framework retain or spread route ownership; a shared component migration is not
  necessary to fix prop precedence at two existing controls.
- Evidence: the three new ownership/helper tests failed on the old implementation;
  build and 10 focused tests passed after the fix, including delayed settings PUT.
  Independent review verified route equivalence and 12 helper input combinations.
- Boundaries: browser tests use mocked API payloads and a built UI. Embedded styling
  and picker/maintenance equivalence were inspected statically in this batch.

## ADR-006 — Lock the existing draft during save; convert at the gesture boundary

- Date: 2026-12-05
- Status: accepted after independent timeline review
- Decision: reuse busy to disable all timeline draft mutation controls and handlers.
  Clear an active drag when saving starts. Keep dirty drafts on failure/conflict;
  only an accepted save clears dirty. Capture speed with the drag-start snapshot;
  head trim changes sourceIn by timeline delta times speed, with left source bound
  minus sourceIn divided by speed.
- Alternatives rejected: replay/merge state adds conflict semantics not required
  when controls can be locked; changing backend time units breaks existing source
  consumption and export contracts. Preserve frozen drag geometry and tail limits.
- Evidence: six added browser cases first reported 1 pass / 5 failures; afterwards
  all 14 export/UI tests passed on Node 22. Delayed success, 503, real revision
  conflict, retry, stale drag and 0.5x/1x/2x actual saves are covered. Build and
  architecture checks passed. Independent review added 57 direct assertions.
- Boundary: project switching and an external revision after save acceptance were
  checked through callers, not new browser cases. No persistence format changed.

## ADR-007 — Validate and persist maintenance settings before publishing them

- Date: 2026-12-05
- Status: accepted after independent entry/caller review
- Decision: build next from current settings, validate every requested field, write
  and rename synchronously, publish the settings binding, then synchronize watcher.
  Feed/updater retain their existing settings getters. Forward fetchImpl to the
  existing AnnouncementFeed instead of adding a second network abstraction.
- Alternatives rejected: mutate then roll back adds a failure path; a generalized
  settings transaction framework or extra lock is unnecessary in this synchronous
  no-await commit section. Same-instance acknowledgement updates retain all fields.
- Evidence: seven new regressions failed first; all 11 entry tests then passed.
  Implementation focused run: 70 passed / 5 host-dependent skips. Integrated
  maintenance/http/feed/reload run: 38 passed / 5 skipped. Independent review
  checked closures, timer reads, persistence faults and watcher failure behavior.
- Boundaries: native watcher failure still logs a warning and can report watching
  despite no effective listener. Acknowledge write failures, orphan temp cleanup
  and cross-process serialization are separate pre-existing issues.

## ADR-008 — One shared preview policy for HTTP and browser views

- Date: 2026-12-05
- Status: accepted after independent HTTP and real-browser review
- Decision: remove server.mjs's private previewCsp and use the existing pure shared
  function at all three call sites. Only the service port and its loopback aliases
  can serve local resources. Keep opaque sandbox origins, blocked connect/forms,
  optional template asset bases, trusted classic templates, HEAD and downloads.
- Alternative rejected: two implementations plus equality tests retain the drift
  source. Global origin tightening would alter unrelated API/template contracts.
- Evidence: new tests fail with the old server; Edge executes a foreign-port script
  there. Current code loads scripts/styles/images from the current service aliases,
  raises CSP violations for other ports, and sends zero requests to that receiver.
  Implementation focused run: 39 passed / 2 optional skips. Independent review:
  11 passed / 1 skip, plus two endpoint/revision tests passed. Build/architecture pass.
- Compatibility: previews relying on another local port must serve assets through
  the current service. Real optional motion bundles were absent; a fixture covers
  assetBase. Form restrictions were inspected, not exercised by a submitted form.

## ADR-009 — One pure clip-motion contract below engine and renderer

- Date: 2026-12-05
- Status: accepted after independent contract review
- Context: engine's coercing finite check accepted string/null/boolean amounts but
  persisted them unchanged; the renderer's strict numeric validation rejected them.
- Decision: extract the existing renderer rule into dependency-free clip-motion.mjs.
  Engine and media both use it. Delete both private motion validators and type
  tables. Engine still preserves the caller's object, absent defaults and metadata;
  renderer still consumes the normalized type/amount. Other fields are unchanged.
- Alternatives rejected: two strict validators retain drift; importing media just
  to validate eagerly loads an unrelated execution layer; coercing persisted input
  silently changes the renderer contract. No migration of existing invalid data.
- Evidence: save rejection test failed before the fix; combined professional,
  provider and render-motion run passed 49 tests. Rejected projects and disk bytes
  remain unchanged; all six motion types and legal amount boundaries save. Review
  compared 118 cases against the actual old renderer with matching results/errors.
- Compatibility: legal history remains intact. Previously persisted invalid
  amounts are still invalid at render and now rejected earlier when saving. Engine
  validation error type/text changes to the shared rule; renderer diagnostics stay.

## ADR-010 — Cancellation is checked before cached stock results

- Date: 2026-12-05
- Status: accepted after independent provider/cache review
- Decision: move the existing checkAbort before searchCache lookup. Both cache hit
  and miss retain the existing AbortError / ABORT_ERR contract. No new cache layer,
  retry machinery, credentials policy or UI cancellation feature.
- Evidence: a cancelled cache hit reproduced success before the change. The new
  regression now rejects hit and miss without fetching and preserves the good
  cached result. Combined professional/provider/render-motion run: 49 passed.
  Independent review exercised the actual provider with one mock fetch.
- Boundary: the engine search entry still does not forward a UI cancellation signal.
  Public cached metadata after credential removal remains existing cache policy.

## ADR-011 — Revision files own their type; session keys share normalization

- Date: 2026-12-05
- Status: accepted after independent historical-data review
- Decision: readContent, fileFor and artifactView infer kind using existing
  kindFromName on the selected immutable path. Share existing 200-character session
  normalization between creation and lookup. Preserve cross-type saves, wx history,
  v1 manifests, default all-session reads and unbound-project visibility.
- Alternatives rejected: storing per-revision kind adds a migration although every
  historical generator already writes typed paths; falling back to current kind
  repeats the historical bug; banning type changes narrows an existing contract.
- Evidence: five new tests failed before the fix. Review loaded an old generator's
  v1 manifest into new code without modifying it and verified all three types.
  HTTP tests cover historical bytes, CSP, HEAD and downloads; Chromium exports
  cover old SVG/HTML and reject old Markdown. Integrated design run: 22 passed /
  1 existing deck export failed with captureScreenshot protocol error; its isolated
  export-file rerun passed all 3. This failure is retained, not relabelled as success.
- Boundaries: export checks inspect signatures, not pixel/layout fidelity. Corrupt
  or hand-edited manifest paths and orphan-revision recovery are separate concerns.

## ADR-012 — Explicit host directories use the existing service identity check

- Date: 2026-12-05
- Status: accepted after independent HTTP/path/lifecycle review
- Decision: retain the host's existing health/version error policy, then delegate
  to verifyLocalService whenever config.dataDir is explicitly nonempty. Add only
  an optional third request parameter to the existing verifier; two-argument MCP
  callers retain default fetch. Compare installation/data paths using realpath.
- Alternatives rejected: duplicate path identity rules in host; add host-specific
  stale-runtime policies to the shared verifier; silently merge different MCP and
  Store defaults. The one extra health request occurs only during explicit reuse.
- Evidence: old host passed 4 and failed 5 of the nine new real HTTP/temporary-dir
  tests; new host passed all nine. Focused 41 passed / 1 macOS skip. Independent
  review passed 34 / skipped 1 plus 11 probes, including default request, bad
  responses, invalid paths, relative paths, junctions and remote-close ownership.
- Boundary: unconfigured, null and empty dataDir retain health/version-only reuse.
  Identity is checked at startup, not continuously bound to a remote process.

## ADR-013 — Reuse media execution and validate review output before publication

- Date: 2026-12-05
- Status: accepted after independent process/publication and file-identity reviews
- Decision: delete template and review's private spawn/once lifecycles and call
  runMediaProcess. Template encoding has an explicit 600000ms deadline; review
  keeps 120000ms. Keep existing template FFmpeg arguments and full QA. Review
  encodes in a same-directory temporary workspace, probes the image, strictly
  decodes one frame, checks cancellation, renames and finally cleans the workspace.
- Source protection: before directory/process creation, stat existing input and
  output with bigint and compare both dev and ino. Reject physical aliases with
  the existing same-source diagnostic. Only ENOENT is ignored; other stat errors
  propagate. Do not lowercase arbitrary paths or introduce a file wrapper layer.
- Alternatives rejected: leave duplicate runners plus matching tests; rely on
  ffmpeg -y against final output; probe metadata without actual decode; compare
  alias strings only; generalize all output transactions in this bounded batch.
- Evidence: independent Node 22 execution passed all 21 tests, including real
  children, timeout versus abort, process close/PID exit, failed/truncated output,
  actual short-media success and old-output preservation. Four new identity cases
  first passed 1 / failed 3; Windows case, junction and hardlink tests now preserve
  both source/alias bytes without spawning or staging. Review added 18 separate
  identity/error/cancellation probes. Integrated media/render/review: 47/47 passed.
- Boundaries: the timeout fixture compresses time with a real blocked child; no
  test waited ten minutes. Rename is the publication boundary: later cancellation,
  reporting or cleanup failure does not roll it back. Stat is not interruptible
  and cannot prevent external path replacement afterward. Real Unix/network-FS
  identity acceptance and renderTimeline alias follow-up remain separate.

## ADR-014 — CI discovers regressions rather than maintaining a file whitelist

- Date: 2026-12-05
- Status: accepted after independent discovery/platform and side-effect review
- Context: the last push/PR step named 25 behavioral files; with the separate two
  guard/path files, only 27 of the current 59 test files ran. New regression files
  and several existing maintenance/provider/media cases were silently omitted.
- Decision: use node --test --test-concurrency=1 tests/*.test.mjs in the existing
  Windows/macOS Node 22 matrix. Preserve FFmpeg/libass, Python, Playwright, build,
  explicit architecture steps and the 20-minute job deadline. The npm test script
  already uses the same discovery pattern with concurrency 2.
- Platform correction: expect the actual preflight missing-macOS-voice diagnostic.
  Keep local macOS desktop capture real by default; CI without a prepared,
  authorized display explicitly skips it. EAC_TEST_DESKTOP_CAPTURE=1 opts a prepared
  CI host into the real test. Update stale say/avfoundation docs from actual code.
- Guardrail maintenance: assert representative runtime/UI/host/tool/Vite entries
  are scanned instead of requiring a minimum module/import count that penalizes
  safe deletions. Existing syntax, resolver and forbidden-dependency fixtures stay.
- Evidence: review found all 59 test files at the top level and no nested omissions;
  reviewed update/install/output tests use temporary fixtures with no public
  publication. Twelve pure conditions verified the actual desktop skip expression.
  Final Node 22 guard/path run passed 22/22. The first full Node 22 run genuinely
  failed one deck screenshot test; automatic discovery is not described as a full
  regression pass until that outcome is resolved in the final evidence.
- Boundaries: no macOS or GitHub Actions run was performed here. Real DSH, local
  ASR and optional vendor skips remain explicit. A 20-minute hosted-run budget is
  configured, not proved sufficient by this local Windows review.

## ADR-015 — Timeline and review share physical source identity protection

- Date: 2026-12-05
- Status: accepted after independent source review and 49 read-only probes
- Context: timeline's existing Windows case-aware path comparison does not detect
  directory aliases or hardlinks. Staging protects inputs during encoding but a
  final rename through a junction can still replace the source entry. A hardlink
  output is different: rename leaves source bytes intact and replaces the alias.
  Junction rejection preserves the existing source-protection intent. Hardlink
  rejection explicitly tightens timeline's boundary to the physical identity
  rule already used by review; it is not claimed to repair hardlink source-byte loss.
- Decision: reuse one small outputAliasesInput helper in the existing media module
  for timeline and review. Compare stat bigint dev/ino and ignore only ENOENT.
  Keep caller-specific validation, same-path rules, errors and cancellation.
  Timeline checks all video/audio/image clip, music and voice input paths before
  any probe, staging directory or encoder. Review's duplicate stat comparison is
  removed. No new module, generic transaction layer or production option is added.
- Alternatives rejected: lowercase strings cannot identify junctions; realpath
  does not identify hardlinks; content hashes conflate distinct files with equal
  bytes; staging alone still replaces the source at publication. Do not change
  encoding, output lifecycle, cancellation or rename behavior to mask identity.
- Evidence: disposable real Windows diagnosis on Node v26.7.0 captured hashes and
  file identity at process spawn/close and after publication. Same spelling was
  rejected; junction source bytes survived encoding and changed at rename;
  hardlink source bytes survived while the alias was replaced. Separate FFmpeg
  direct-output probes demonstrated why its own string check is not sufficient.
  The Node 22.23.5 regression group first passed 6 / failed 13, then passed all 19
  new cases. Seven focused files passed 117 / skipped 2, failed 0 (119 total);
  engine queue/produce/missing-input checks passed 3/3. Different-inode equal-byte
  targets and separate entries under aliased directories still render normally.
  Independent review accepted the exact diff and completed 49 Node 22 read-only
  checks (16 identities / 17 helper boundaries / 16 isolated entry checks), without
  media processes. Its initial adapter attempt stopped and only remaining checks
  resumed after correction. It inspected, but did not rerun, the 40-test publication
  result inside the focused log; no independent media-suite execution is claimed.
- Boundaries: identity is checked at startup and cannot prevent external link
  replacement after that check. Other platforms and network filesystem identity
  are not established by these Windows results. B21's intermittent short desktop
  capture and A28's screenshot failure remain separate unresolved issues.

## ADR-016 — Cancellation-test ancestry includes the parent's PID generation

- Date: 2026-12-05
- Status: accepted after independent source/CIM review and 133 memory checks
- Context: the post-B22 Node 22 full run failed the assertion that PID 3980 had
  exited. Native inspection identified adb.exe born at 17:55:19, before the suite
  started at 18:48:59 on 2026-12-05. Parent-PID-only traversal can join a historical
  child to a later process reusing its parent's PID. The failed full snapshot was
  not retained, so PID 4816's exact role is unknown; adb's birth and a deterministic
  stale-generation counterexample establish the observation defect. This failure
  is not evidence that this capture leaked an Edge descendant.
- Decision: the same CIM query supplies IDs, parent IDs, exact UTC creation ticks
  as strings and the existing root-path match. One private pure selector retains
  the original recursive closure, accepting an ancestry edge only when the child
  is not older than the observed parent. BigInt preserves one-tick differences.
  Relevant missing creation times fail explicitly. The return remains a PID array;
  genuine-descendant exit assertions and production termination are unchanged.
- Alternatives rejected: ignore adb by name/PID, wait longer for the unrelated
  process, weaken the descendant assertion, or change browser shutdown without
  evidence of an owned process leak. The pure selector makes the actual rule
  testable without constructing or terminating a user's process tree.
- Evidence: the original traversal failed the new stale-parent fixture. The fixed
  selector's generation/descendant case and missing-time case plus the unchanged
  real launch/active-capture cancellation test passed 3/3 on Node 22.23.5. The
  retained observation after that test still shows the original adb creation time.
  Independent review completed 133 Node 22 memory checks (120 snapshot orders)
  and native CIM sampling, confirming DateTime -> UTC Int64 ticks -> JSON string
  retains exact precision. It did not repeat real media or full-suite execution.
- Boundaries: this corrects ancestry in a test snapshot, not a production process
  security primitive. The existing final liveness assertion still checks captured
  PIDs; no universal claim about PID reuse after the snapshot is introduced.
  B21 short desktop recordings and A28 screenshot failures remain unresolved.

## ADR-017 — Developer runners share the existing browser policy

- Date: 2026-12-05
- Status: accepted after independent source, isolation and evidence review
- Decision: seven JS development runners and the Python-embedded font probe call
  the existing browserLaunchOptions. Delete their two private path lists and six
  Edge channel fallbacks. Keep script workflows and runtime browser flags intact.
- Compatibility: developer runners now honor the same explicit browser overrides,
  missing-path rejection and platform discovery as production. Choosing bundled
  Chromium ahead of a system browser is no longer a private script policy.
- Evidence: isolated execution of every real entry to its launch boundary first
  passed 3 / failed 13 cases, then passed all 16; platform-paths added three passes.
  Fixtures replace HTTP, engine, media, filesystem writes and browser launch;
  demos do not touch the running service or tracked preview assets in these tests.
  Python AST, build and architecture checks passed. Uninstrumented full suites on
  Node 22.23.5 serial and local Node 26.7.0 each passed 545/532/0/13; all 13 skips
  retain their original platform/dependency boundaries. Raw cleanup logs and
  cleanup-validation.json are retained under artifacts/architecture.
- Alternatives rejected: another discovery wrapper, new dependencies, or running
  mutation-heavy demo/generator workflows merely to check launch option selection.
- Documentation: remove two completed, unreferenced 2026-10-17 implementation
  plans containing superseded product/status instructions. Preserve current guides,
  licensing and historical release/audit evidence; correct the stale lock-recovery
  description against the existing engine implementation. Independent review also
  found two stale retained-guide claims; update Design availability and draft-text
  recommendation visibility against the actual client menu and predicate.
