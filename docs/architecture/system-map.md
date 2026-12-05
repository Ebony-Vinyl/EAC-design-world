# System and ownership map

Baseline: `5ec9898`. Detailed audit is in progress; the map is updated with validated
findings rather than an idealized replacement architecture.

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
  HTTP --> Maintenance[Maintenance / signed updates]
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

## Dependency inventory

The initial esbuild syntax scan covered 79 first-party JS/JSX modules and 420 import
edges, including literal dynamic imports and re-exports. The captured graph is at
`artifacts/architecture/baseline-dependencies.json` (local, ignored). It found one
cycle: `catalog -> open-design-library -> catalog`.

Process/worker launches and computed dynamic imports are not ordinary import edges.
They must remain documented and tested through the runtime/transport suites; a
zero-cycle import graph does not prove that runtime ownership is correct.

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
