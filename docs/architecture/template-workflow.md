# Template details, independent copies and EAC packages

The engine owns `template_detail`, `design_template_create` and `template_package`.
HTTP, native tools and MCP delegate to those same operations. `catalog.mjs` still
owns source lookup; each existing library adapter retains its own metadata and
licensing. `template-workflow.mjs` receives resolved source data from the engine
and never imports the catalog aggregate.

Details expose actual guides, prompt material, licenses, dependencies and separate
capabilities. `SKILL.md` is a production guide; a JSON `prompt` field is prompt
text. Missing/excluded material remains absent. Browsing, selecting, inspecting
and exporting template packages do not create projects or jobs or call a model provider.

Creation requires an explicit mode and the source digest returned by details, or
a validated complete EAC package. A source change invalidates the accepted digest.
A native copy preserves a canonical EAC motion composition. Source mode requires
a bounded static file closure; ordinary HTML is not converted to motion layers.
A reference copy creates a Markdown brief with actual available instructions and
source attribution. It is not a rendered recreation or approved production plan.
Every copy receives new project/artifact IDs and starts at r1. It does not inherit
jobs, outputs, media-library ownership, approval or source revision history.

DesignStore prepares a private candidate and immutable files, persists a complete
manifest by atomic replacement, and only then publishes memory. Project creation,
artifact saves, copy creation and ordinary saves share one mutation queue. Failed
preparation or replacement cannot leak a failed candidate into a later save. This
does not add crash orphan recovery or repair the video Store's remaining B14/B15
boundaries.

Selected artifact revisions carry their resource context. Resources live below
that artifact's private bundle, are listed by relative path/hash/size and are never
resolved from an arbitrary installation path. Later content revisions retain the
same fixed resource bytes. `/design-preview/<artifact>/<revision>/...` serves
only the selected manifest's entry and resources. The opaque preview blocks API
fetch/forms and scopes script/style/image/font/media sources to this bundle;
resource CORS never relaxes `/api/` origin checks. Draft preview may inject a base
URL without changing the draft text. PDF/PNG/PPTX exports use this same fixed
resource scope. Saved source motion exports use the bounded queue contract below.

`eac-template-package/v1` is an original bounded JSON format, not HyperFrames ZIP
compatibility. Native and self-contained source profiles contain relative files,
encoding, bytes, SHA-256, per-file attribution/licenses and optional guides/prompts.
Limits are 6 MiB encoded JSON, 4 MiB decoded files, 128 files and 128 KiB descriptive
metadata. Paths reject traversal, aliases and collisions; hashes and lengths must
match. Packages are not executed, extracted, fetched or installed during checks.
Remote/dynamic runtime dependencies are refused. Static closure checking is
conservative and is not a proof of arbitrary JavaScript behavior; isolation remains
required at preview/export boundaries.
Script dependencies require .js/.mjs and stylesheets require .css, matching the
actual preview MIME contract and nosniff headers. The scanner recognizes every
ECMAScript line terminator and refuses quoted/computed destructuring bindings
whose API aliases cannot be established statically. These checks do not replace
the opaque browser sandbox.

Every packaged file needs explicit redistribution rights. Source-library licenses
cannot be replaced with a blanket license; unknown or excluded rights prevent
packaging. Saved original user work requires the user's explicit license and
confirmation of rights to every included file. This records a declaration, not
an independent legal determination. Original notices and per-file roles survive
re-export; source links may remain attribution metadata without becoming runtime
dependencies.
Canonical native HTML contains an EAC runtime: sharing attaches the full AGPL
license, notice and corresponding motion-composition source. Composition and user
asset licenses remain separately recorded. Copies and later revisions retain
these files and rights when shared again; a new user declaration cannot override
the fixed runtime license or the imported composition license.

Acceptance evidence and known failures are recorded in `progress.md`. The public
behavior matrix keeps this bounded EAC workflow distinct from unverified reference
format compatibility and arbitrary external generation.

Saved source motion exports reuse the existing `render-template` queue. A design
project submission pins `artifactId` and `revision` and declares integer width and
height (16..4096); it cannot borrow another project's file or pass a caller-created
store. Existing video-project `templateId`/`htmlPath` behavior remains available.
The private render server exposes only the selected entry and listed revision
resources, with the same opaque preview policy and blocked API/network access.
Source must implement window.__ready=true and window.__seek(t); a static
page is not silently treated as an animation. Failed rendering preserves existing
outputs, and cancellation uses the normal browser/media runner. UI exports saved
bytes while retaining any current draft. This does not convert source into native
visual motion layers or promise arbitrary upstream runtime compatibility.
The renderer snapshots all verified bytes before browser launch, URL-encodes every
entry path segment, refuses redirects and checks resource failures before output
publication. Every resource response carries scoped CSP so secondary HTML/SVG
navigation keeps its sandbox, and a separate WebSocket route refuses connections
even if a document policy is absent. PNG/PDF/PPTX resource fulfillment also avoids a virtual opaque document
requesting loopback permission. Legacy vendor assets retain their same-origin path
contract through bounded routed fetches; API access stays blocked. Source SVG
continues to render inside the existing virtual HTML export document.
