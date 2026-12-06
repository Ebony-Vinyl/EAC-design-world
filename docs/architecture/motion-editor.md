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
free gap on the selected track; trims stop at neighbouring clips. Existing stacked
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
