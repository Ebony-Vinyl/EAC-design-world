# What to use for each job

This is the first-party implementation and ownership index. Read the related module
and tests before changing a contract. “One authority” does not mean that distinct
domain concepts or transport adapters must share one implementation.

| Job / concept | Authority / public entry | Rules for callers |
| --- | --- | --- |
| Installation root | `src/paths.mjs`: `ROOT` | Pure installation identity; never use cwd, data directories or catalog initialization to derive it |
| Local MCP user-data directory | `src/local-runtime.mjs`: `localDataDirectory` | Platform user data; distinct from the installation root and Store's standalone default |
| Project operations and queued work | `src/engine.mjs`: `createEngine`, `engine.handle` | Native/HTTP/MCP adapters delegate; keep revision/conflict/cancellation behavior |
| Browser asset uploads | `src/engine.mjs`: `importUpload`; dedicated project upload route in `src/server.mjs` | Stream into private engine-owned files, cap size, probe through existing asset import, preserve published files and clean failed stages; keep origin/content-type checks and the generic tool whitelist |
| Video-project persistence | `src/store.mjs`: `Store` | Engine owns mutations; UI never writes project files |
| Shot plans, production stages and review records | `src/production.mjs` via engine `production_workflow`; `ui/ProductionBoard.jsx` | Derive stages from existing projects/jobs/outputs; preserve revision checks, explicit human review and content-based invalidation; reuse the existing queue/media operations, with no reference-repository runtime or copied code |
| Design projects and immutable artifact revisions | `src/design-store.mjs` | Use engine design operations; infer selected revision kind from its immutable path, not current aggregate kind; session creation/query share normalization; no storage format migration |
| Native editable motion compositions | `src/motion-composition.mjs` through engine `motion_composition`; `ui/MotionEditor.jsx` | Share dependency-free validation/sampling; keep immutable DesignStore revisions, required expected revisions, local drafts and save locks. Queue `render-motion` with an explicit artifact/revision; reuse template rendering and media QA, never a second scheduler or reference-project runtime |
| AI tool names and schemas | `src/tools.mjs` | Share definitions across native and MCP adapters; engine implements behavior |
| HTTP endpoint/method/status policy | `src/server.mjs` | Keep authorization/origin/preview policy at this boundary |
| Standalone UI HTTP calls | `ui/api.js` | UI uses its existing API helper; do not introduce a second fetch wrapper |
| Browser discovery and launch flags | `src/browser.mjs`: `browserLaunchOptions` | Runtime and developer runners share platform discovery, explicit override validation and launch options; no private candidate arrays or hard-coded Edge channel; Python's embedded font probe imports the same entry |
| Media execution | `src/media/index.mjs`: `runMediaProcess` and documented media operations | Template/review callers reuse this runner; preserve argument arrays, abort, wait-for-close and explicit deadlines; Windows termination includes launcher descendants; format-specific capture/QA remains with each operation |
| Existing media input/output identity | `src/media/index.mjs`: `outputAliasesInput` | Timeline and review share BigInt dev/ino comparison before probing/staging/encoding; only ENOENT is absence; caller path validation, diagnostics and cancellation stay local; this is a startup check, not protection against later external link replacement |
| Review-sheet publication | `src/media/review.mjs`: `createReviewSheet` | Check existing input/output physical identity with BigInt dev/ino; stage in output directory, probe/decode, check abort, rename and clean up; publication is not a rollback transaction |
| Color math / LUT validation | `src/media/grading.mjs` | Preserve color-science semantics; UI presentation is a separate concern |
| Clip motion type, amount and defaults | `src/clip-motion.mjs`: `validateClipMotion` | Pure save/render contract; finite numeric amount 0..0.5, omitted default 0.12; engine validates without rewriting persisted metadata, renderer consumes normalized result |
| Transcript and caption mapping | `src/transcript.mjs`, `src/media/captions.mjs` | Preserve source/timeline distinction and word alignment |
| Template catalog | `src/catalog.mjs` | Aggregates distinct library adapters; path-only callers import `src/paths.mjs` |
| Stock search, cache and cancellation | `src/providers.mjs`: `searchStock` | Keep provider rules, TTL and cloned results here; an aborted request rejects before cache hit or miss; UI cancellation propagation is separate |
| OpenDesign / Shotcraft / optional motion indexes | `src/open-design-library.mjs`, `src/shotcraft-library.mjs`, `src/motion-libraries.mjs` | Adapters preserve different formats, licensing, readiness and availability |
| Artifact preview bridge and trust policy | `src/template-preview-bridge.mjs`, `src/preview-policy.mjs`: `previewCsp` | Both HTTP and UI use the shared policy; same service port and aliases only; preserve opaque origin, blocked fetch/forms, optional asset bases and trusted classic-template behavior |
| Local service lifecycle and identity | `src/local-runtime.mjs`: `verifyLocalService`, `ensureLocalRuntime` | MCP and host with explicit dataDir verify version/real installation and data paths; host's implicit-directory health/version-only reuse remains a documented legacy boundary; remote close never stops an unowned service |
| Version metadata | `package.json` -> `src/version.mjs`: `VERSION` | Capture the running version once at module load; maintenance separately reads the installed disk version; lock metadata is generated, not a second authority |
| Signed package update and rollback | `src/maintenance-updater.mjs` | Reuse signature/protected-path/backup verification; preserve legacy update contracts |
| Maintenance settings and announcement wiring | `src/maintenance.mjs`, `src/maintenance-feed.mjs` | Validate a complete next settings value, persist before publishing, then sync watcher; pass the existing injected fetch to the feed |
| UI dialogs | `ui/Dialog.jsx` | Reuse the existing native UI primitive and accessibility behavior |
| Browser result/file links and request errors | `ui/api.js` | Keep file URL encoding, download flags, warning extraction and HTTP errors here |
| Unsaved video timeline | `ui/TimelineEditor.jsx`; `ui/timeline-edit.mjs`; `ui/TimelinePreview.jsx` | `VideoWorkspace` and the production workbench reuse this editor; retain per-project draft/baseRevision, clip undo/redo and source-continuous splitting; lock mutations while saving; head trim uses gesture-start speed. UI moves/trims respect same-track neighbours; legacy stacked clips display in separate lanes without changing persisted timing. Ruler/playhead seeking shares preview time; browser cut preview is distinct from final FFmpeg effects/mix |
| Routed UI request ownership | Root dispatch in `ui/main.jsx`; `DesignWorkspace` / `DesignCanvas` own their effects | Mount only the selected routed view; canvas reads `/state?templates=0`; keep session and embedded presentation |
| Busy action controls | Existing local `Button` helpers | Destructure `disabled` before spreading props so busy always disables the action; no new button framework |
| Template selection/presentation | `ui/templates.js`, `ui/library-selection.mjs` | Normalize library views and validate selection here; source adapters retain their own formats and licensing |
| UI styling and theme preference | `ui/styles.css` and feature styles; `ui/theme.js`, `ui/ThemeControl.jsx`; host theme bridge in `plugin/client.js` | Default follows the host when embedded, otherwise the system; manual light/dark choices stay in browser storage. Sync only owned frames with exact origin/source checks; preserve preview/media colors and the forced-dark extension lock |
| Architecture and behavioral regression discovery | `scripts/check-architecture.mjs`, `tests/*.test.mjs`, `package.json` and `.github/workflows/local-mcp.yml` | Compare physical scan roots and existing local targets; retain resolver spelling for case checks and unresolved imports as failures; CI discovers all test files serially on Node 22; npm test uses the same pattern with concurrency 2; report optional/platform skips |

## Architecture changes

Consult [the system map](system-map.md), [decisions](decisions.md),
[progress](progress.md), and [backlog](backlog.md). New standards require all callers
to migrate and an automated regression check. Items still under audit are not claims
that their behavior or boundaries are already ideal.
