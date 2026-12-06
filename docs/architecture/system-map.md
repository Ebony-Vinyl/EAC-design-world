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
  Engine --> Motion[Pure clip-motion contract]
  Engine --> Composition[Pure editable-motion document]
  UI --> Composition
  Media --> Motion
  HTTP --> Maintenance[Maintenance / signed updates]
  HTTP --> Policy[Shared preview policy]
  UI --> Policy
  Media --> FFmpeg[FFmpeg / FFprobe]
  Media --> Browser[Chromium / deterministic template worker]
  Media --> Voice[Local SAPI / say / GPT-SoVITS]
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
- Design: engine design operations delegate to DesignStore's immutable revisions.
  Content/preview/export adapters use the selected revision and its typed path.
  Session filtering is a convenience view, not an authorization boundary.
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
