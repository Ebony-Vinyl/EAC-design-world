# Architecture inventory and state ownership

The inventory covers first-party runtime, UI, plugin, tooling, tests and CI. Vendor
sources remain external inputs with their own licenses. Findings are evidence from
the baseline and focused audits, not an instruction to replace working subsystems.

## State and data flow

| State | Owner / lifetime | Readers and mutation path | Preserved constraints |
| --- | --- | --- | --- |
| Video projects, assets, timeline, history, settings, jobs | `Store`, `<dataDir>/state.json` | `createEngine` / `engine.handle`; HTTP, MCP and Harness delegate | Snapshot copies; revision checks; serialized atomic saves; interrupted jobs become failed |
| Design projects and artifact revisions | `DesignStore`, `<dataDir>/design/projects.json` and `files/` | Engine design operations, HTTP content/preview/download adapters | Serialized artifact mutations; exclusive immutable revision files; size/name/path validation |
| Session composer mode/template/type | Engine validation, `Store.state.composer` | `/api/composer`, native plugin session bridge | Session keys and selection independent of user message body; not exposed by general state snapshots |
| In-flight jobs and cancellation | Per-engine queue/controllers and persisted job records | `job_submit`, `job_status`, `job_cancel`; media receives abort signals | One data-root writer; shutdown/update wait for cancellation and persistence |
| UI server snapshot/project selection | Main App | `ui/api.js`; mutations followed by refresh | Snapshot is not an editable persistence authority |
| Unsaved timeline and base revision | `TimelineEditor` component | Existing timeline update operation | Local draft must survive errors; revision conflict cannot silently overwrite |
| Unsaved design files | `EditorPanel` drafts/read-version guards | Existing artifact save operation | Late reads cannot replace another file's draft; immutable server revisions |
| Gallery selection, filters and playback preference | Gallery/session UI storage | `ui/library-selection.mjs`, plugin session bridge | Presentation preferences are distinct from server project state |
| Provider search cache | `src/providers.mjs` process map | Provider search/resolution functions | Bounded-by-time results; credentials and cancellation remain at provider boundary |
| Capabilities / loaded media module | Per-engine caches | Engine capability reporting and lazy execution | Availability is reported honestly; missing optional components are not successful work |
| Maintenance job, installed/running version | `src/maintenance.mjs`, updater and reload modules | Maintenance HTTP and Harness reload adapter | Signature trust root, protected paths, backups, cancellation, rollback and cache purge |
| Local service identity | `src/local-runtime.mjs` | Health + installation/data-root verification before reuse | Never attach merely because a loopback port is occupied |

## Implementations and deletion decisions

| Area | Baseline deviation / candidate | Selected direction / deletion test |
| --- | --- | --- |
| Installation identity | 11 JavaScript root calculations; path-only consumers load catalog; one catalog/OpenDesign cycle | One pure paths module; migrate actual callers and remove superseded calculations; retain asset bootstrap only at consumers that need assets |
| Version metadata | Literal `VERSION` duplicates package metadata | Read package version once; retain the exported running snapshot because deleting it would spread restart-sensitive semantics into callers |
| Preview trust policy | Browser policy and HTTP-local CSP differ on permitted loopback ports | Use the existing browser-safe policy for both; preserve optional asset bases and opaque origins |
| Timeline saving | Draft changes remain possible during a save; response clears dirty and replaces them | Lock mutation controls during save; retain failed drafts rather than introduce draft replay/merge state |
| Timeline trimming | Head trim uses source seconds as timeline seconds at non-1 speed | Convert at the existing gesture boundary; keep backend source-consumption model |
| UI polling | Parent workspace effects run even when returning canvas/design views | Each routed view owns its requests; no global state/cache library needed |
| Busy buttons | Two local helpers spread disabled props after computing busy | Fix prop precedence at the two existing helpers; do not redesign all buttons |
| Persistence | Video state and immutable design artifacts have separate stores | Keep both: their mutation, revision and file guarantees differ; shared storage abstraction would leak these differences |
| Transports | Native Harness, HTTP and MCP adapters | Keep transport contracts; share tool schemas/engine behavior, not every adapter lifecycle |
| Template adapters | OpenDesign, Shotcraft, optional motion sources and classic templates | Keep format/license/readiness differences explicit; aggregate only the common catalog view |
| UI styles and themes | Feature styles, base tokens, polish overrides, host design tokens | Retain intentional cascade and host boundary; duplicate selectors alone are not evidence of duplicate semantics |
| Color grading | Node renderer and browser controls have different execution/presentation jobs | Keep browser-safe presentation separate; 2,048 scalar comparisons matched renderer inheritance; do not import Node media infrastructure into UI |
| Large modules | Engine, NLE export, media, updater, main UI | No cosmetic split. Extract only when a coherent invariant and actual callers justify the new boundary |

## Technology and tooling

Node >=22 ESM; React 18 and Vite/esbuild; native Node test runner; Playwright for
actual browser checks; FFmpeg/FFprobe for real media; Python workers for transcription
and optional local voice. Native Harness and MCP are existing delivery contracts.
No dependency or framework replacement is required by the confirmed findings.

The parser check scans first-party imports, re-exports, CommonJS global require and
literal dynamic imports including TypeScript syntax. Computed imports, new process
entry points and custom loaders require explicit review and runtime tests. Existing
`createRequire` cache manipulation belongs to maintenance reload; introducing another
runtime `node:module` consumer is rejected. Third-party transitive code and vendor
libraries are outside the first-party cycle graph.

## Confirmed findings and validation status

| ID | Finding | Evidence / regression target | State |
| --- | --- | --- | --- |
| B01 | Timeline save acknowledgement loses edits made while request is pending | Delayed HTTP success/503/conflict, retry and old-drag browser regressions | Fixed; independently reviewed |
| B02 | Head trim at 0.5x/2x changes the source endpoint and can fail backend bounds | Real drags and accepted saves at 0.5x/1x/2x; source/start/min-duration/tail bounds | Fixed; independently reviewed |
| B03 | HTTP preview allows arbitrary loopback resource ports unlike shared policy | Real Edge executes other-port script on old server; shared policy blocks it with zero receiver requests | Fixed; independently reviewed |
| B04 | Canvas/design routes execute parent workspace polling/library effects | Real-browser fetch log and clock confirm route-local polling/catalog loads | Fixed; independently reviewed |
| B05 | Explicit disabled=false/undefined overrides busy at two button helpers | Actual JSX helper combinations and delayed settings PUT; 10 focused tests passed | Fixed; independently reviewed |
| B06 | Runtime version can drift from package metadata if only package is bumped | Snapshot fixture, cached/restarted semantics and independent packaging/reload review | Fixed; independently reviewed |
| B07 | Maintenance settings reject a later field after changing earlier fields in memory | Seven failing-then-passing entry cases, real files and separate write/rename fault injection | Fixed; independently reviewed |
| B08 | Maintenance entry ignores the injected announcement-feed fetch implementation | Entry-level refresh, coalescing, disk cache and failed refresh preservation | Fixed; independently reviewed |
| B09 | Template encoder duplicates media runner and has no encoding deadline | Private spawn/once compared with runMediaProcess | Implementation in progress |
| B10 | Review-sheet failure/cancellation can overwrite an existing final output | Direct ffmpeg -y publication; add staged-output failure/cancel tests | Implementation in progress |
| B11 | Engine accepts coerced motion amounts that the renderer rejects | Save/render contract regression, rejected state/disk unchanged; 118 old/new renderer comparisons in review | Fixed; independently reviewed |
| B12 | Historical artifact reads return the current artifact kind after a cross-type save | Immutable-path kind inference; old-generator manifest review, HTTP and actual exports | Fixed; independently reviewed |
| B13 | Harness host ignores explicitly configured dataDir when reusing a service | Nine real HTTP/directory regressions; old host 4 passed / 5 failed; matching aliases and remote close covered | Fixed; independently reviewed |
| B14 | Engine operation admitted before close can write after its data lock is released | Original engine functions with deferred template resolution and mocked I/O | Open; admission/drain protocol required |
| B15 | Failed project persistence leaves mutated memory that a later unrelated save commits | Store rename failure injection; revision advanced despite API rejection | Open; serialized commit/publication protocol required |
| B16 | Orphan immutable revision file blocks the next save after restart | DesignStore file succeeds, manifest rename fails, restart then EEXIST | Open; restart/fault recovery protocol required |
| B17 | Background compose/download can replace newer human music selection | Deferred compose plus manual replacement/offset; completion overwrites both | Open; field-specific commit policy required |
| B18 | Cached stock search succeeds despite an already-aborted signal | Failing-then-passing cache-hit/miss test; one fetch and cache preservation independently checked | Fixed; independently reviewed |
| B19 | A 201-character design session cannot find the project it just created | Shared creation/query normalization; long/coerced/default/unbound-session tests | Fixed; independently reviewed |

The catalog cycle is a confirmed dependency problem, **not a proven TDZ failure**.
Both baseline import orders succeeded with 517 templates because the return edge
uses dynamic import. Regression tests retain both orders and shared library identity.
Guardrail defects found during independent review belong to the new tooling batch,
not to the product's baseline bug count.

B14–B17 audit reproductions execute original code with controlled I/O/process stubs;
they do not establish real-filesystem recovery or real-host shutdown acceptance.
Keep asset-analysis merges, user-selected music replacement, rendered snapshot
publication and immutable artifact commits distinct; a blanket revision check or
whole-state rollback can lose unrelated concurrent changes.

Excluded findings: probeMedia already provides top-level duration (no narration
duration bug); the public grading signature intentionally excludes edit structure;
cache reuse after removing credentials contains public stock metadata, not proven
credential disclosure; the catalog cycle was not a reproduced TDZ crash.
