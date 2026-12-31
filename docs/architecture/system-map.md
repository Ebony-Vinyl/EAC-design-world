# System and ownership map

Baseline: `5ec9898`. The first governance audit and state/capability inventory are
recorded in [the audit inventory](audit-inventory.md); remaining transaction and
product decisions are explicit in [the backlog](backlog.md).

```mermaid
flowchart TD
  Harness[Harness native plugin] --> Engine[Engine: operations and job queue]
  UI[React standalone workspace] --> HTTP[Loopback HTTP server]
  HTTP --> Engine
  MCP[MCP transports] --> Engine
  Engine --> Store[Video project / settings store]
  Engine --> Design[Design projects / artifact revisions]
  Engine --> Media[Media execution / external processes]
  Engine --> Catalog[Template and source-library indexes]
  Engine --> Guide[Motion.md snapshots and independent plan reuse]
  Engine --> Templates[Template details, fixed material and independent copies]
  Templates --> Packages[Bounded EAC packages and static closure]
  Templates --> Design
  Engine --> Motion[Pure clip-motion contract]
  Engine --> Composition[Pure editable-motion document]
  Engine --> Images[Image provider requests and candidate validation]
  Images --> Media
  Engine --> Videos[Video provider requests and candidate validation]
  Videos --> Media
  Engine --> PrivateImages[Private ordered image snapshots]
  Images --> PrivateImages
  Videos --> PrivateImages
  PrivateImages --> Media
  Engine --> Speech[Cloud narration candidates and adoption]
  Speech --> Media
  Speech --> Fal
  Engine --> Audio[Cloud music and sound-effect candidates]
  Audio --> Media
  Audio --> Fal
  Engine --> Identity[Stable paid-generation request identity]
  Identity --> Store
  Engine --> Recovery[Original-job recovery and private receipts]
  Recovery --> Store
  Recovery --> Images
  Recovery --> Videos
  Recovery --> Speech
  Images --> GenerationHTTP[Generation URL and bounded response rules]
  Videos --> GenerationHTTP
  Engine --> Models[Provider presets and model directories]
  Models --> GenerationHTTP
  Images --> Fal[Native fal queue and profiles]
  Videos --> Fal
  Models --> Fal
  Fal --> GenerationHTTP
  UI --> Composition
  Media --> Motion
  HTTP --> Maintenance[Maintenance / signed updates]
  HTTP --> Policy[Shared preview policy]
  UI --> Policy
  Media --> FFmpeg[FFmpeg / FFprobe]
  Media --> Browser[Chromium / deterministic template worker]
  Media --> Voice[Local SAPI / say / Kokoro / GPT-SoVITS]
```

## Boundaries to preserve

- `src/`: Node ESM domain coordination, persistence and execution. Public transports
  are adapters; engine operation semantics must not be copied into each adapter.
- `ui/`: React 18/Vite workspace. Persisted state comes from API responses, while
  selection/draft presentation can be local. `ui/verify.mjs` is a Node verification
  runner, not shipped browser application code.
- `plugin/host.mjs`: native Harness lifecycle and tool adapter.
  `plugin/client.js`: Harness client UI adapter; its packaging differs from Vite UI.
- `scripts/`: explicit developer, install, release and verification entry points.
  Runtime modules must not depend on this entry-point layer.
- `vendor/`, `public/`: attributed source material and assets. Optional media,
  noncommercial sources and external-generator templates are not silently usable.
- `tests/`: Node test runner plus real media/browser integration. Release acceptance
  workflows additionally exercise original historical artifacts.

## State ownership and public interfaces

- Video: transports call engine operations; engine coordinates Store revisions and
  the job queue. UI owns drafts only. Media reads validated job/project inputs and
  publishes accepted outputs; it does not take over persisted project ownership.
  Generated video candidates stay in existing queue jobs until explicitly adopted.
  The adapter calls a configured Videos-compatible or native fal service, persists remote ID/status,
  streams bounded downloads into stages and probes/decodes them with the media runner.
  Adoption checks candidate ownership/hash and the current project revision, then
  uses normal asset import; it does not automatically change the timeline. UI guards
  unsaved drafts. Cancelling local work cannot guarantee that a remote render stops.
- Local narration: an empty `ttsVoice` retains the tuned system default. Audio
  templates install a shared Kokoro pack under the local data directory, verify
  pinned downloads and a real preview before publication, and select voices via
  the existing engine settings operation. `src/media/kokoro-worker.mjs` loads the
  local native runtime only in a cancellable child. This keeps CPU inference off
  the host thread and avoids requiring Python or a new host dependency on update.
- Cloud narration: existing `voice` jobs with explicit `provider=fal` produce Kokoro
  candidates. A separate write-only credential never falls back to image/video keys.
  Language endpoints and exact voices/speed follow checked official schemas. Shared
  fal polling retains provider IDs; staged WAV downloads are bounded, probed and
  decoded before publication. Explicit adoption checks ownership/hash/current revision
  and sets `voicePath` plus an audio asset in one Store update. The local voice path
  stays independent; no remote-cancel, resume or automatic paid retry is promised.
- Guides: video Store owns bounded immutable Motion.md snapshots; a factual source
  signature distinguishes current guides from historical plans. User notes never
  become executed effects or approved product claims. Fixed Markdown design
  references are embedded by revision; explicit reuse creates an unbound independent
  scene plan with new IDs and no media/approval/output inheritance. Existing video
  timelines retain their tracks/gaps/speed and are never silently flattened. Guide
  commits remain private until the existing Store write queue atomically replaces
  the file; only the affected project is then published by ID. Ordinary queued saves
  take their snapshot when executed; project/review writes check revisions in that
  same queue. Legacy failure/close limits for other direct state writes remain.
- Review: timeline comments/proposals live in the existing Store under an independent
  review revision. The engine reuses timeline validation; only explicit user acceptance
  changes the video. Source thumbnail/waveform jobs reuse the existing queue/runner.
  UI keeps selection, reply text and proposal preview state only; [contract](timeline-review.md).
- Design: engine design operations delegate to DesignStore's immutable revisions.
  Template details and packages are read-only engine operations; explicit independent
  copies stage a complete new project/r1 and publish after manifest replacement.
  Fixed resource contexts use manifest-scoped preview/export URLs and per-file hashes.
  Original guides/prompts and source licenses stay distinct; [contract](template-workflow.md).
  Saved source motion uses the existing render-template queue with an internal
  DesignStore source and pinned revision. Its private server snapshots verified
  manifest bytes, denies redirects and other routes, and retains opaque CSP.
  Source must implement __ready=true and __seek(t); visual-native motion stays
  on render-motion. Package license declarations never replace EAC runtime rights.
  Content/preview/export adapters use the selected revision and its typed path.
  Session filtering is a convenience view, not an authorization boundary. Image
  candidate batches remain in the existing Store job results; the engine validates
  project ownership and bytes before adoption. UI preview changes no artifact;
  explicit add/replace enters normal motion drafts, then saves immutable revisions.
  Reference edits and first-frame video share ordered private snapshots; Store jobs
  contain MIME/length/hash/measured dimensions only. The canonical writer-locked data
  path preserves configured aliases while the private area rejects input links. The
  shared media runner validates the whole group and byte-bound decode snapshots.
  All pending admissions reserve the existing queue; publication follows the Store
  write and rechecks identity/close. Terminal states follow private cleanup; queued
  cancellation stays excluded from pumping until cleaned. Restart never resubmits
  generation, and HTTP cannot serve the private root. [Contract](reference-generation.md).
- Generation settings: engine model-directory operations own cached IDs in the same
  Store, keyed by modality/destination/credential identity. UI owns connection/model
  drafts and explicit saves; stale responses and failed catalogs cannot change the
  selected model or projects. fal lists public models anonymously and uses explicit
  reviewed profiles for generation; compatible services retain existing protocols.
  Native fal is below the image/video/speech adapters, never a second queue or persistence
  authority. Catalog membership is not proof of model permission or quota.
- F24 request identity is owned by `src/generation-request.mjs` plus engine/Store
  admission; F25 recovery is owned by `src/generation-recovery.mjs` and the existing
  provider adapters. The shared UI and HTTP/native/MCP routes use the same engine
  operations. Current coverage is image/video/speech; F20 audio is not covered by
  these identity or recovery claims. The code is integrated, with final acceptance
  still pending in [progress](progress.md).
- Maintenance: HTTP/host adapters delegate to maintenance, feed, updater and reload
  lifecycles. Signed remote updates, trusted local packages and host cache reload
  remain different contracts; no generic transaction facade was added.
- Shared pure rules sit below consumers: paths, clip-motion and preview policy do
  not acquire catalog/engine/framework dependencies. Preview policy is browser-safe;
  clip-motion is currently a Node-side rule and is not an approved UI import.
  `motion-composition.mjs` is the separately approved dependency-free document
  validator/sampler for native editable motion. Its HTML serializer runs in the
  engine; motion design revisions remain separate from video project timelines.
- Known limits: admitted engine writes can outlive close (B14), failed Store saves
  can leave changed memory (B15), orphan revision recovery needs a protocol (B16),
  and background music assignment needs an ownership decision (B17). Atomic file
  replacement and a zero-cycle graph do not resolve those transaction questions.

## Dependency inventory

The initial esbuild syntax scan covered 79 first-party JS/JSX modules and 420 import
edges, including literal dynamic imports and re-exports. The captured graph is at
`artifacts/architecture/baseline-dependencies.json` (local, ignored). It found one
cycle: `catalog -> open-design-library -> catalog`.

Process/worker launches and computed dynamic imports are not ordinary import edges.
They must remain documented and tested through the runtime/transport suites; a
zero-cycle import graph does not prove that runtime ownership is correct.

The maintained check is `npm run check:architecture`; its report is generated at
`artifacts/architecture/dependencies.json`. It scans first-party modules in `src`,
`ui`, `plugin`, `scripts`, plus the Vite configuration, without executing them.
Tests are consumers verified by the test runner, not production dependency roots.

Enforced boundaries:

1. No first-party import cycles, missing relative imports, wrong module-name casing,
   or relative imports escaping the checkout.
2. Runtime `src` modules cannot import `ui`, `plugin`, or developer entry scripts.
3. Only the engine, HTTP server and template renderer in `src` consume the catalog
   aggregate. Installation-path callers use `src/paths.mjs`.
4. Browser application code cannot import Node builtins or backend modules.
   `ui/verify.mjs` is explicitly a Node runner. The shared preview policy, bridge
   and native motion document are allowed in browser code and cannot gain
   infrastructure dependencies.
5. Changes to a shared-module boundary require updating the authoritative rule and
   its negative test, not a local exemption at the new caller.

The parser does not prove arbitrary computed dynamic imports, string-built worker
entry points, HTTP routing, third-party transitive dependencies, or semantic
duplication. Build/integration tests and the ownership audit cover those separately.

## Validation and production constraints

- Node >=22, ESM, React 18, Vite/esbuild; package-lock.json is the dependency lock.
- FFmpeg/FFprobe for real media, Chromium for preview/capture/export; libass for
  caption burn-in. Missing components must fail or skip explicitly, not produce fake media.
- Windows and macOS are CI targets; voice/capture use platform-specific backends.
- Stale revisions must reject, interrupted jobs must not become success, and output
  publication must remain staged/atomic. Existing projects and immutable revisions
  must remain readable.
- Loopback trust/origin checks, opaque preview origins, secret redaction, data locks,
  protected update paths, signatures and rollback are non-negotiable contracts.
