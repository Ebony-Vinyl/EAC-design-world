# Native motion editor

## Reference and independent implementation

Reference: [OpenMotion](https://github.com/nexu-io/openmotion), inspected at
`c6e3feca2e6c2bd4a8f940d43b9792cc0c9eaa43` on 2026-12-06. Read its README,
`docs/design-studio.md`, `docs/project-workspace.md` and `docs/shared-editor.md`
for the product workflow: review the picture, edit timing, retain versions, and
render a fixed project. These documents informed behavior, not source reuse.
No OpenMotion implementation, assets, package, runtime, library or provider code
is copied or installed. EAC's document schema, UI, interpolation and renderer
integration are first-party implementations.

## Functional comparison

This table maps the public feature descriptions at the pinned reference above to
EAC's actual behavior. It is a capability checklist, not project-format or
all-feature compatibility. The reference README labels the pictured people/agent
collaboration as a **planned concept**, rather than an already shipped feature.
The user-requested comment/proposal loop is independently implemented here.

| Product capability | EAC implementation and limits |
| --- | --- |
| Agent-assisted editing | Existing native/HTTP/MCP tools share the engine; agents and manual edits use current revisions. Review adds get/reply/propose and explicit user acceptance. |
| Layers, animated text and motion | New MotionEditor: text/shapes/raster images, transforms, timing, keyframes/easing, visibility/lock/order, playback and undo/redo. Arbitrary HTML remains in the source editor. |
| Video arrangement and sound | VideoWorkspace shares the timeline, import, cuts/trim/speed/track/gaps, source audio, music/voice/caption jobs and real MP4 export. Final effects/mix are checked in the export. |
| Timeline review | Time-range comments, threaded replies, resolve/reopen, agent requests, proposal differences, playable preview, accept/reject/undo, stale and draft guards; see timeline-review.md. |
| Source thumbnails and waveform | New cancellable timeline-media jobs decode real footage/images/audio; no simulated media or project revision changes. |
| Projects, revisions and reuse | Existing video Store/history and separate immutable design artifacts; old versions/drafts remain available. Motion MP4 can become video media without flattening its editable source project. |
| Reference-led shot planning | Existing production board, material analysis, shot/script plan, human confirmation, timeline assembly, review sheets and QA. No automatic arbitrary-reference reconstruction guarantee. |
| Templates and design references | Existing EAC catalog/adapters and licensed optional sources stay independent. No OpenMotion templates, source library, Motion.md collection or media was imported. |
| Image/video generation and candidates | Built-in configurable image-generation requests, persisted candidate batches, preview, add/replace, draft undo and immutable save. Replacement preserves timing/animation and layer properties. Uses OpenAI Images-compatible services; cloud provider acceptance requires configured credentials. Reference-image editing sends the selected raster to a compatible images/edits service; cloud acceptance requires an editing model. Video candidates use a separately configurable Videos-compatible asynchronous service; preview then explicitly import into an existing video project. No all-provider or first-frame guarantee. |
| Music, voice and captions | Existing local compose/voice/transcription/caption paths are reused with real capability errors. Third-party provider/model parity is not implemented; optional ASR still needs its model. |
| Additional design scenes | Existing website/deck/document/image artifacts retain their source editing, preview and export. Specialized upstream scene protocols and bundle formats are not imported. |
| Multi-agent shared projects | Existing local service identity and revision conflict checks remain. Comments persist independently; unsaved drafts, live cursors and remote team editing are not synchronized. |
| Publishing, brand memory and feedback | Existing file/MP4/NLE handoff stays available. Social connectors/scheduling, team RAG and performance-data feedback are not part of this implementation. |
## Generated image candidates

Open the **图像候选** panel in a motion project. Configure an OpenAI Images-compatible
API base URL, model ID and write-only key in Settings (a loopback HTTP provider may
omit the key). A generation request uses the existing `image-generate` queue job,
with `params={prompt,count,size}`: 1–4 images; `1024x1024`, `1536x1024` or
`1024x1536`. The request calls `/images/generations` relative to the configured base.
Provider availability indicates configuration, not a successful remote-model check;
unsupported models/sizes and quota/network errors stay visible on the failed job.

Each batch remains attached to its design-project job. Preview, add as a new layer,
or replace the selected unlocked image. Replacement changes only `src`: layer ID,
name/order, timing, geometry, transforms, opacity, visibility and keyframes stay
unchanged. Adoption uses the normal local draft/undo history; explicit Save creates
an immutable revision with the existing conflict check. Generation and candidate
preview never change an artifact or an unsaved draft. Both text-to-image and
reference-image edits feed these same image candidates. Generated video candidates
use the separate video-project workflow below.

Reference-image editing uses the same queue and candidate workflow. Select an image
layer, open **图像候选**, set **生成方式 → 参考所选图片编辑**, and describe the
change. The selected image is visible beside the request. It may be an unsaved image
imported into the current draft; generation captures its bytes at submission, so
later layer changes do not redirect an already queued request. A locked layer may
be used as an input, while replacement still requires an unlocked target.

For native/HTTP/MCP callers, add `referenceImage` to the existing generation params:
a self-contained PNG/JPEG/WebP data URL, at most 3 MB. The engine rejects arbitrary
paths, remote input URLs, invalid base64 and mismatched raster types. A private
job-owned input file keeps raw image data out of public job responses and Store
records; only MIME, byte count and SHA256 are persisted there. The shared media
runner verifies dimensions (up to 16 million pixels) and decodes the input before
sending it to the configured service. The adapter calls `/images/edits` as multipart
form data with `image`, `prompt`, `model`, `n` and `size`. This requires a model and
provider that support that interface; an unsupported endpoint remains a visible
failure and never silently falls back to text-only generation.

Completion, failure, active/queued cancellation and graceful shutdown remove private
input bytes. On startup the exclusive Store owner removes old UUID-named input files,
including a crash between staging and job persistence; unrelated filenames are left
alone. The HTTP file-serving boundary excludes this input directory even if the
output root is configured above it. Candidate history retains the reference digest
and output images, then reuses preview, add/replace, undo and immutable saving. All
replacement geometry/timing/keyframe guarantees above continue to apply. This is a
single-reference editing request, not a mask editor or a guarantee of pixel-perfect
model output. Cloud-model acceptance still requires the user's configured service.

`motion_images` is shared by native, HTTP and MCP transports: `list` returns the
provider configuration status and project-owned generation jobs, while `read`
requires a candidate ID belonging to a completed job in that same project and
returns an embedded raster `src`. HTTP reads use
`/api/design/projects/:projectId/images[/:candidateId]`; generation/cancellation
use the existing jobs endpoints. UI reads these APIs rather than owning persisted
candidate records or writing design files.

The engine snapshots service settings when a job starts. Changes to endpoint or
model before execution fail the queued request instead of silently changing its
destination. Secrets stay in settings, never in job parameters, provider errors,
project files or public state. Provider error bodies are not exposed. Downloads do
not forward the generation authorization header, and redirects are rejected.
Responses have a bounded deadline/size; candidates must be actual PNG/JPEG/WebP
images, at most 3 MB each and 16 million pixels, probed and decoded with the shared
cancellable media runner before an entire batch is published. Invalid or cancelled
in-progress batches remove their private stage. Adoption checks the saved content
hash, and normal motion-document image limits remain in force. Candidate files
remain under the configured output tree; changing/removing that tree may require
regeneration, while saved revisions retain their embedded images.
## Open and edit

- In DSH's **left navigation**, beside Plugins and Automations, choose
  **动效编辑器**. The `sidebar.panellist` entry selects the matching
  `main` panel `eac-motion-editor`, which opens `/?view=design&panel=motion`.
  This is a global workbench, without a conversation/session binding. No composer
  mode switch is required. **Design 模式 → 动效设计 → 动效编辑器** selects the
  same main panel. The existing right-side preview canvas remains separate.
  Theme propagation and exact source/origin checks use the existing owned-frame bridge.
- In the standalone workspace choose **设计工作台 → 动效编辑器**. Select a
  motion design project or create one. A new blank document is only a browser
  draft until **保存动效** succeeds.
- Deep links use `?view=design&panel=motion&project=<id>&artifact=<id>&sessionId=<id>`.
  Session filtering retains the existing convenience-view semantics, not an
  authorization claim. Invalid/unavailable selections do not choose another file.
- The left rail owns layer selection/order/visibility/locking and image import;
  the middle is the editable canvas; the right panel owns geometry, copy, colors,
  typography and keyframes. The bottom is the layer timeline and playhead.
- Drag canvas objects to move, or their lower-right handle to resize. Arrow keys
  move by one pixel, Shift+arrow by ten; Ctrl/Command+D duplicates. Delete removes
  an unlocked layer. Ctrl/Command+Z and Shift+Z undo/redo; Space plays/pauses.
  Focused buttons retain native Space activation.
- Drag timeline clips to move their start; numeric start/duration fields set exact
  bounds. Drag diamonds to change keyframe time. Changing an animated property
  writes a key at the playhead. Fade, slide and scale presets are editable keys.
  Key times are local to a layer; outgoing keys own easing. Shortening a layer
  rejects out-of-range keys so edits are never silently discarded.
- Unsaved drafts survive file/view changes and browser reload in the same tab.
  If storage is full/blocked the editor reports that only the page holds the draft.
  Closing a tab with unsaved edits triggers the browser's normal warning.

## Video timeline workflow

The same workbench's **视频剪辑** tab opens an existing video project's real
multi-track timeline or creates a new video project. Import local video, audio
and images through the file chooser/drop area, reference a local path, or select
an existing motion/video output. Then choose **添加项目素材** to append a clip.
Uploads are streamed into private engine-owned directories (512 MB per file),
probed before admission, and retained only when referenced by a project. They do
not overwrite same-named files. Larger local files can use path references.

Move clips and trim their edges; use the playhead to scrub and split the selected
clip. Click or drag the time ruler, or drag the red playhead, to preview the chosen
picture. Left/right arrow keys on the ruler step one frame; Home/End seek the ends.
The last frame remains visible at the end. Numeric and pointer moves snap to a
free gap on the selected track; trims stop at neighbouring clips. Drag a clip body
vertically to change tracks, including the empty upper row, or select it and use
the up/down track buttons. Higher video tracks cover lower pictures, matching the
existing export order. Drag horizontally to set a gap; the ruler has empty time
after the last clip and its scale stays fixed through each gesture. Moving keeps
the source in-point and duration; one undo restores a whole gesture. Existing stacked
clips appear on separate visible lanes without changing their saved timing.
Split source offsets respect playback speed. Clip operations support undo
and redo, and unsaved clips/look/revision are retained per project in the browser
tab. Asset imports wait for the current cut to be saved, avoiding self-created
revision conflicts. External changes reject stale saves and preserve the draft.

**导出 MP4** submits the saved video revision to the existing `render` queue.
An explicit revision mismatch rejects at admission or before execution; a render
already underway uses its captured project. Existing production approvals,
FFmpeg staging, quality checks, review sheets and cancellation still apply.
Progress, cancellation, playable outputs and downloads appear below the timeline.
After motion export, **在视频时间线中剪辑** passes that rendered MP4 to this
workbench; it can be referenced in a selected video project.

Motion documents retain editable layers/keyframes in DesignStore; video projects
retain clips in Store. Motion renders enter the video timeline as ordinary media,
without converting or flattening the original editable motion project. Browser
preview covers cuts, overlap, speed and source audio. LUTs, grading, digital camera
motion, captions and final audio mixing are checked in the rendered result;
browser codec support and 100% preview volume are explicit UI limits.

## Generated video candidates

In **视频剪辑**, choose an existing project and open **生成视频候选** below
the timeline. In Settings, configure a Videos-compatible API base, video model ID
and write-only key. The key stays masked; untouched saves preserve it and an explicit
clear removes it. Loopback HTTP may omit a key; remote services require HTTPS and
a key. Configured status is not a remote availability or model-quality check.

Enter the shot description, choose 4/8/12 seconds and a supported landscape/portrait
size, then submit. The existing `video-generate` queue job calls multipart
`POST /videos`, polls `GET /videos/:id` and retrieves `/videos/:id/content`. Endpoint
and model are captured at admission; a queued job rejects changes before execution.
Credentials are captured only when executing and are never persisted in job params
or returned through public settings/jobs. Remote IDs/status/progress remain visible;
provider failures are reported without exposing response bodies or credential-bearing
transport errors. Requests reject redirects and arbitrary external result URLs.

Each request produces one candidate, at most 256 MB, within a twenty-minute deadline.
Downloads stream into a private stage and must probe as H.264 MP4 with the requested
size and duration (within 0.25 seconds), then decode with the shared media runner.
Only validated output is published. Local cancellation/close stops polling, download
and decoding and removes its stage and uncommitted publication. The job records its
owned output directory before writing; startup removes interrupted/failed/cancelled
publications and strictly named stages there, including after outputRoot changes,
while preserving completed candidates and unrelated files. It cannot promise that the provider stops
rendering or charging. The remote ID is retained for provider-side investigation.

Watch the real playable candidate before **采纳为项目素材**. Generation and preview
do not change the project or its timeline. Adoption waits for the current draft to
be saved, verifies ownership and output SHA256/size, requires the current revision,
and rechecks it through existing asset import after probing. Published paths are
canonical physical paths, matching imported assets even through directory aliases.
Reimport is idempotent
at the current revision. Then use **添加项目素材** and normal timeline editing to
set tracks/gaps/trim/speed and save; existing history and undo remain available.

Native/HTTP/MCP callers use `video_generations` with `action=list|import`,
`projectId`, and for import `jobId` plus `revision`. Dedicated HTTP routes are
GET/POST `/api/projects/:projectId/generations`; submit/cancel use existing jobs
endpoints. Generic HTTP tool dispatch remains closed to this mutating operation.
No second project store, scheduler or provider gateway is introduced.

This independently implements text-to-video candidates for the chosen protocol;
first-frame input, multi-reference video and all-model parity are not implemented.
The native fal extension and compatible-service directories are described below. Tests use an explicitly labeled local fixture with real MP4
decoding and Chromium. Cloud model acceptance needs the user's configured service.


## Service presets and model directories

Settings has independent image/video provider selectors for OpenAI, a custom
OpenAI-compatible connection, a local compatible service and fal.ai. Choosing a provider
fills its API base and clears the old model/key draft. Manually changing a service
address also clears the old key; type the new credential before saving. This avoids
silently forwarding one service's saved credential to another. Untouched settings
saves still preserve existing keys; keys are never read into the browser.

After saving the connection, use **刷新图像模型目录** / **刷新视频模型目录**.
OpenAI model presets appear before the first refresh; a current manual model stays
available even when it is absent from a returned directory. Search the IDs, choose
one, and **保存设置** to use it in the existing candidate workflow. Listing models
never generates media or edits a project. Catalog membership does not establish
Images/edits/Videos support, account permission, quota or quality; unknown capability
is not promoted to a verified capability. Generation failures remain explicit.

`src/generation-models.mjs` owns presets, safe listing and the independent bounded
`GET <saved-api-base>/models` client. It reuses generation URL and byte-limit rules:
HTTPS for remote services, loopback HTTP without a key allowed, no redirects, only
same-origin cursor pagination, twenty seconds, at most twenty pages/5000 unique IDs
and 2 MB total. Keep only validated model IDs, never arbitrary provider metadata,
error bodies or transport diagnostics. No provider URL/key is accepted from refresh
arguments. Failed/incomplete refreshes preserve the previous catalog and choice;
a successful empty directory is recorded honestly.

The engine owns cache persistence in the existing Store, separated from projects
and public state. Its internal identity includes kind, normalized base and a digest
of the credential: changing destination/account hides old results and aborts active
requests, including change-away-and-back schedules. Address-only settings updates
clear the previous credential at the engine boundary as well. Catalog commits are
serialized across modalities so one failed save cannot escape through another
catalog commit. Concurrent refreshes for the
same identity share one request; shutdown aborts and drains them before releasing
the writer lock. The browser aborts obsolete read/refresh owners on saves/unmounts,
and never applies one service's late response to another. Draft address changes hide
old directory options before save. Manual model entry remains supported.

Native/HTTP/MCP `generation_models {action:list|refresh,kind:image|video}` delegates
to the same engine. GET `/api/generation/models?kind=...` reads local presets/cache;
POST `/api/generation/models` explicitly refreshes it. The mixed tool is conservatively
mutating and is excluded from generic HTTP dispatch. Preset selection and default
model changes remain explicit Settings saves; no automatic paid failover occurs.

Compatible services retain their existing protocols. Atlas/WaveSpeed, multiple
saved connections, environment-key fallback, local agent image login and remote
music/TTS remain separate work. A model name does not establish compatibility.

## fal.ai native generation

Select **fal.ai** separately for image/video in Settings. The saved base is
`https://queue.fal.run`; changing the base still clears the previous key. Refresh
uses the public `https://api.fal.ai/v1/models` without credentials, filtered to active
`text-to-image` or `text-to-video` models. Pass the opaque `next_cursor` as `cursor`;
validate required pagination fields, endpoint path segments and existing limits.
Version segments such as `v2.2-a14b` are legal; `.`/`..` segments are not. Incomplete
responses fail without replacing old catalogs. Only validated IDs are cached.

Directory choices show **已适配** / **尚未适配**. Only reviewed profiles can generate:

| Model | Inputs | Existing result flow |
| --- | --- | --- |
| `fal-ai/flux/schnell` | Text, 1–4 candidates, existing 1024/1536 dimensions, native `image_size`/`num_images`, PNG output | Image queue, bounded download/decode, preview, explicit add/replace into normal motion drafts and immutable revisions |
| `fal-ai/wan-25-preview/text-to-video` | Prompt up to 1500 characters, 5/10 seconds, `720p-16:9` or `720p-9:16`, native string duration/resolution/aspect | Video queue, staged H.264 MP4, preview/download, explicit hash/revision-checked import to the same project |

The video UI displays **720p · 16:9 / 9:16**; actual width/height/duration come from
the downloaded file. Validate aspect within 1%, duration within 0.25 seconds and
bounded dimensions (160–3840 each side, at most 3840×2160 pixels); native fal also
rejects non-square pixel/rotation metadata. Existing compatible
services retain exact requested-pixel checks and 4/8/12 seconds. No resize or trim
manufactures a successful candidate.

`src/fal-generation.mjs` owns native JSON/Key requests and reviewed profiles only.
Submit to the full endpoint path; poll status/result under `owner/app/requests/:id`.
Returned task URLs must match the owned task. Polling accepts 202, validates task IDs
and known states, and rejects terminal `error/error_type`; `COMPLETED` alone does not
prove success. The original engine job persists remote ID/status. Paid POSTs are
never silently retried after a lost response.

Media downloads carry no fal key, reject redirects and allow HTTPS only on
`fal.media`/subdomains or the documented `storage.googleapis.com/falserverless/`
bucket. Private CDN ACL tokens and arbitrary media hosts are unsupported. Existing
limits apply: 3 MB/image and a three-minute image deadline; 256 MB/video and a
twenty-minute video deadline. Failures and local cancellation publish no candidate.
Local cancellation does not request or promise remote cancellation/refunds.
Interrupted tasks keep IDs and fail visibly; GET retries and explicit recovery are
separate work. The existing queue, persistence and adoption remain authoritative.

FLUX reference edits, first-frame/multiple-reference video, all fal models, cloud
music/TTS, Atlas/WaveSpeed and multiple saved accounts remain unimplemented. Actual
anonymous catalog reads are verified; generation uses an explicit local fixture
with real FFmpeg and Chromium. Cloud authorization, credits and quality require a
configured fal key.

Public contracts: [models](https://fal.ai/docs/platform-apis/v1/models),
[queue](https://fal.ai/docs/documentation/model-apis/inference/queue),
[FLUX](https://fal.ai/models/fal-ai/flux/schnell/api),
[Wan](https://fal.ai/models/fal-ai/wan-25-preview/text-to-video/api).

## Timeline collaboration

The video workspace now has a right-hand **Review** panel: select a time range,
write/reply to a comment, copy the scoped request to a connected Agent, then
preview/accept/reject its proposal or undo acceptance. Source video thumbnails
and audio waveforms are generated by the existing queue. See [the Review guide](timeline-review.md)
for revision rules, tool/HTTP contracts, media limits and verification evidence.

## Ownership and contracts

`src/motion-composition.mjs` owns the dependency-free version-1 document validator,
sampling math and standalone HTML serializer. It is explicitly browser-shared
alongside the preview policies; the architecture scanner still forbids it from
acquiring Node/runtime dependencies. The React editor uses sampling directly;
only the Node engine serializes runtime functions into standalone HTML, avoiding
frontend minification/name-mangling differences.
Serialized runtime source uses LF regardless of Git/platform checkout settings,
so canonical revisions remain editable across Windows and macOS.

The existing DesignStore remains the only persistence authority. A motion is a
design project (`kind=motion`), not a video project. Each saved `.html` contains an
embedded `application/json` document, inline EAC runtime, raster images and a
deterministic `__seek(seconds)` entry point. Current and old revisions use the
existing immutable paths; no project storage migration or second database exists.

The editor uses `ui/api.js` and dedicated same-origin HTTP routes:

| Route | Behavior |
| --- | --- |
| `POST /api/design/projects/:projectId/motion` | Validate/generate/save; `name`, `composition`, current `revision` required (new file: 0) |
| `GET /api/design/projects/:projectId/motion/:artifactId?revision=N` | Read the selected native file/revision; verify project ownership |
| Existing `POST /api/jobs` | `type=render-motion`, design `projectId`, `params={artifactId,revision}` |
| Existing job read/cancel routes | Shared status, cancellation and errors |

The public `motion_composition` tool exposes `action=read|save` through existing
native/MCP adapters; it is not added to the generic HTTP tool whitelist. Missing
save revisions, stale saves, wrong-project artifacts, invalid media/keyframes and
non-motion projects reject before writing. The UI locks mutations while saving.
Save conflicts preserve the draft; use another filename to save an independent
copy, or retain the draft while resolving the newer source with the agent.

Historical versions load as drafts on top of the current saved revision. Saving
creates a later revision and retains intervening history. The active editor/control
stays mounted while a historical revision is loading. Ordinary HTML and
source-customized generated files retain their existing source editor; they are
never implicitly converted or overwritten by the visual editor. Canonical HTML
comparison deliberately fails closed for customized or older runtime bytes;
the source remains available for explicit migration via the ordinary artifact API.
File/project switches use independent editor instances so reads, undo history and
drafts cannot be carried into another file; first save selects the persisted file.

## Tool document example

Create a `kind=motion` project, then call `motion_composition` with `action=save`,
its `projectId`, `name=motion.html`, `revision=0` and this `composition`:

```json
{
  "version": 1, "width": 1280, "height": 720, "fps": 30,
  "duration": 6, "background": "#111827",
  "layers": [{
    "id": "title", "name": "Title", "type": "text",
    "start": 0, "duration": 6,
    "x": 160, "y": 260, "width": 960, "height": 180,
    "scale": 1, "rotation": 0, "opacity": 1,
    "fill": "#ffffff", "rounding": 0, "visible": true, "locked": false,
    "text": "Make it move", "fontSize": 80, "fontWeight": 700,
    "fontFamily": "sans-serif", "textAlign": "center",
    "keyframes": { "opacity": [
      { "time": 0, "value": 0, "easing": "ease-out" },
      { "time": 0.7, "value": 1, "easing": "linear" }
    ] }
  }]
}
```

Other layer types: `rect`, `ellipse`, `image` (the latter requires a `src` data URL).
Animatable properties: `x`, `y`, `scale`, `rotation`, `opacity`. Easing: `linear`,
`ease-in`, `ease-out`, `ease-in-out`, `hold`. Width/height/fps are bounded integers;
maximum 3840 pixels per edge, 60 fps, 120 seconds, 80 layers and 300 keys/property.
Pictures accept embedded PNG/JPEG/WebP only: 3 MB per import and 4 MB total encoded
data. External URLs, filesystem paths and active SVG media are rejected.

## Export and limits

Export pins an explicit immutable artifact revision at submission. Subsequent
UI/agent saves do not change that job. The engine regenerates trusted HTML from
the validated document into its job output directory, then reuses renderTemplate's
asset staging, real Chromium capture, repeat-frame determinism check, FFmpeg,
abort/deadlines and final technical QA. Native composition dimensions replace
catalog dimensions only for this explicit new renderer argument; existing template
callers keep their behavior. Jobs/results remain in Store and completed MP4s also
appear in the existing preview canvas. Technical QA is not human visual approval.
Cancellation acknowledges the request first; the shared job reaches `cancelled`
after Chromium/FFmpeg cleanup completes. The editor polls until that terminal state.
MP4 encoding follows the existing renderer's even-dimension rounding and frame-rate
time quantization; use even canvas dimensions for an exact pixel-size match.

This is the native editable motion path, not OpenMotion project-format
compatibility or all-feature parity. It does not import arbitrary HTML as layers,
OpenMotion/HyperFrames archives, source libraries or a cloud model gateway. Video,
audio, captions and production review continue through EAC's existing video
timeline and production board; they are not embedded media tracks in this new
document. Resizing a rotated layer uses its local geometry; precise values remain
available in the inspector. No dependency was added, no provider credentials were
introduced. The executed Windows DSH Web-profile installation and host checks are
recorded in [progress](progress.md); native Qt and other hosts need separate evidence.

Checks and actual outcomes are recorded in [progress](progress.md). Screenshots,
rendered evidence and raw successful/failed logs are local ignored artifacts,
not distributable example assets.

### Kokoro cloud narration

In the motion workbench, open Video Editing and choose a video project. Configure
its independent write-only cloud-narration fal key in Settings, then select a
language, exact voice and speed (0.1–5). Nine language endpoints and 54 voices
follow official schemas. The UI initial choices are EAC choices, not inferred
provider defaults. Text is sent as `prompt`; no language/format/sample-rate field
is invented. The local voice settings remain for local jobs.

Submit `job_submit` with type `voice` and params `{provider:"fal", text, language,
voice, speed}`. Omitted provider or `local` keeps the previous local contract.
`voice_generations` action `list` returns profiles and project-owned candidates.
HTTP GET `/api/projects/:id/voices` and native/MCP delegate to this operation.
Generation never changes narration, clips or assets. Listen to the WAV first;
POST `/api/projects/:id/voices` or action `adopt` needs `jobId` and current
`revision`, verifies ownership/completion/hash and sets project narration while
adding the audio asset. Save dirty timeline drafts before adoption. It replaces
current narration but retains previous files and clips.

EAC bounds text to 5000 characters, streamed bytes to 64 MiB, output to ten minutes
and total local wait to ten minutes. Official schemas do not specify a text
maximum or fixed sample rate. Only actual decoded PCM WAV with 1–2 channels and
8–192 kHz passes; store measured duration/rate/channels and SHA256. Unknown voices,
languages and changed queued credentials fail before paid submit. Authenticated
queue calls, credential-free restricted CDN downloads, no redirect, original
remote ID persistence and cancellation/close/restart cleanup reuse existing
authorities. Local cancellation cannot promise remote cancellation or stop billing;
no automatic resume, paid retry or local voice fallback exists.

The broader public-behavior acceptance inventory is
[openmotion-parity.md](openmotion-parity.md). Its partial/missing rows remain open;
Kokoro fixture acceptance does not establish complete OpenMotion parity.

## Motion.md guides

The video workspace and production board expose a collapsed Motion.md guide panel.
Creation uses saved scene plans or saved timeline facts, plus explicit transition,
sound, replacement, Brand Kit and approved-fact notes. A fixed Markdown design
revision can be referenced. Stored guide versions remain immutable, deterministic
and downloadable as Motion.md; subsequent source edits show a stale indicator.
They describe actual layout and do not execute notes as effects or infer approval.

Explicit reuse creates a separate unbound shot-plan project with fresh IDs, no
media/output/history/approval inheritance, and keeps the source selected. Opening
it is a separate deliberate action protected by draft guards. Native sequential
plans cannot represent gaps, overlapping layers or speed changes: those timeline
guides remain downloadable, but conversion is rejected instead of flattened.
Ordinary timeline projects do not gain production/render gates by saving a guide.
