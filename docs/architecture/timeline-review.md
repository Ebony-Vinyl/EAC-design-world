# Timeline Review and source-media previews

## Reference and scope

The user's reference is OpenMotion's public people/agent timeline concept. Only
public product documentation was read; no reference implementation code, runtime,
assets or dependencies were imported. The pinned documentation was checked on
2026-12-06 at `c6e3feca2e6c2bd4a8f940d43b9792cc0c9eaa43`:

- [Product README](https://github.com/nexu-io/openmotion/tree/c6e3feca2e6c2bd4a8f940d43b9792cc0c9eaa43)
- [Design Studio workflow](https://github.com/nexu-io/openmotion/blob/c6e3feca2e6c2bd4a8f940d43b9792cc0c9eaa43/docs/design-studio.md)

The pinned README explicitly labels the pictured collaboration as a planned
concept. Its existing workflow delegates generation and iteration to an external MCP-connected
agent. EAC follows that interaction using its own operations; the Review panel
does not run an internal model or send messages to an unrelated chat. This
delivery covers the pictured timeline collaboration loop. It does not promise
compatibility with every OpenMotion project format, provider, import bundle or
studio scene.

| User-visible capability | EAC implementation |
| --- | --- |
| Preview, change layers, cut/trim/split/speed and leave gaps | Existing shared TimelineEditor and TimelinePreview; native saved video projects |
| Select a time interval and leave a comment | Shift-drag the ruler, enter exact bounds, or use the selected clip/playhead in Review; numbered timeline pins |
| Review replies and processing state | Persisted user/agent conversation, open/resolved filters and reopen; fixed original time anchors with stale warnings |
| Ask an agent to revise the interval | One-click handoff of the project/thread/revision request to the original host session; native `eac_timeline_review` / MCP `timeline_review`; clipboard remains a fallback outside the host |
| Review an agent's edit | Agent reply/proposal appears through polling; per-clip before/after details and playable cut preview; pending proposal leaves saved timeline/draft untouched |
| Accept, reject or undo an edit | User-only Review actions; acceptance writes a new normal project revision and clip history, resolves the thread; undo reopens it; unrelated later edits block undo |
| Video/image thumbnails | Decoded source frames; selection respects source in-point and playback speed |
| Audio waveform | FFmpeg generates an actual full-source waveform; display is cropped/scaled to the source cut; silent media has no fabricated waveform |
| Export and retain versions | Existing render queue, cancellation, audio/video QA and downloads; immutable motion documents remain separate |

## Persistence and revision rules

The engine owns all mutations. Store persists `timelineReviews[projectId]` with
its own `revision` and `threads`; a comment/reply never increments the video's
revision or invalidates an unsaved timeline draft. Old state files need no eager
migration. `/api/state` excludes review bodies; project-scoped routes read them.

Each comment captures start/end, optional clip ID, original video revision and a
content signature. A changed timeline flags the old anchor; it is never silently
shifted or discarded. Each proposal stores validated before/after clips, captions
and look. It reuses the existing timeline validator, source bounds, grading/LUT
validation and project asset ownership. New same-track collisions are rejected;
pre-existing legacy overlaps remain governed by the existing editor contract.

Write requests require the independent `reviewRevision`. Comment/request/propose
also require the current project `revision`. Acceptance checks both revisions and
the captured content signature. Store validates the review commit before changing
the project, then persists timeline and proposal status in one existing save.
Rejection changes review state only. Undo restores the before state as a later
revision only while the accepted timeline content is still current. Existing
production review remains a separate content-based approval process.

No new database, transaction framework or scheduler exists. Existing Store
save-failure/admitted-write limits (B14/B15) remain; a single file replacement does
not claim cross-process collaborative editing or universal fault recovery.

## Routes and tools

| Route | Behavior |
| --- | --- |
| `GET /api/projects/:id/review` | Read review revision, threads, stale flags and agent handoff context |
| `POST /api/projects/:id/review` | User `comment`, `reply`, `status`, `request`, `reject`, `accept`, `revert` |
| `GET /api/projects/:id/review/agent` | Same read model for native/remote/MCP |
| `POST /api/projects/:id/review/agent` | Agent `reply` or `propose`; cannot forge user acceptance, resolution or undo |
| `GET /api/projects/:id/assets/:assetId/timeline-media` | Read actual matching preview job/result/error; invalidate missing files or changed source identity |
| `POST /api/projects/:id/assets/:assetId/timeline-media` | Submit/deduplicate the existing `timeline-media` queue job |

The tool surface exposes only `timeline_review` actions `get`, `reply`, `propose`.
Native host, remote engine, HTTP MCP and local MCP share tool definitions and
engine behavior. Browser-only user actions are not registered agent tools. This
is an interface/consent boundary within the existing trusted local service, not
an authentication scheme between hostile users on the same computer. Existing
origin, file-serving and generic-tool whitelist restrictions remain.

Example agent request after reading the latest project and review:

```json
{
  "projectId": "<existing-video-project>",
  "action": "propose",
  "revision": 3,
  "reviewRevision": 2,
  "threadId": "<existing-comment>",
  "text": "Shorten the first clip; retain source cuts and other tracks.",
  "clips": [{"id":"<existing-clip>","assetId":"<project-asset>","start":0,"duration":1.5,"sourceIn":0,"track":0}]
}
```

`clips` is the complete candidate timeline; agents must retain unrelated clips.
Captions/look can be supplied when needed. Missing revisions, unavailable assets,
invalid cuts and stale proposals fail without applying a timeline edit. The UI
blocks applying a proposal over a local draft; replies can continue while that
draft remains intact. Preview uses separate temporary props, not the draft state.

## One-click agent handoff

The Review dialog keeps its existing polling and persistence. “一键交给 Agent”
first performs the normal user `request` action, then sends the returned
`thread.prompt` through the host bridge instead of replacing it with manual
clipboard work. The browser iframe posts `eac:review-handoff` with the project,
thread, prompt and a request id. `plugin/client.js` accepts it only from the
loopback EAC origin and only when `event.source` is the exact registered motion
or canvas iframe. The target session is the session associated with that frame;
it is never supplied by the iframe payload.

The host calls the official
`ctx.sessions.using(sessionId, { source: 'eac-review' }, …)` API and queues
`binding.session.prompt([{ type: 'text', text: prompt }], 'queue')`. This keeps the
user's composer draft untouched and lets an already-running turn finish before
the request is processed. A host acknowledgement is correlated by request id.
When the UI is standalone, the session is unavailable, or the host does not
confirm the handoff, the request remains visible and the existing clipboard
fallback is offered.

## Media generation and limits

`src/media/timeline-media.mjs` uses the shared cancellable process runner and
existing FFmpeg/FFprobe discovery contract. Each queue job has its own staging
folder, publishes only after decode and source-identity checks, and removes failed
stages after processes exit. It does not modify source files or video revisions.
There are up to twelve 160x90 source thumbnails (one for a still) and an optional
2048x64 waveform. Full-source generation is bounded to one hour. Matching pending
jobs deduplicate; failures/cancellation stay visible with an explicit retry button.

The first audio stream supplies the waveform. Source in-points and constant speed
map the waveform and frames to each displayed cut. This is source-media guidance,
not the final processed audio mix, effects or a spectrogram. Browser preview still
covers cuts, track order, speed and source audio; final LUTs, grading, digital motion,
captions and mix require the existing export/QA workflow.

## Verification

`tests/timeline-review.test.mjs` exercises independent review revisions, persistence
across restart, actor restrictions, stale/colliding/out-of-source proposals, source
preservation, actual image/waveform decoding, silent/image/audio media, mouse range
selection, one-click handoff message/origin/source/session validation, queue-mode
prompt delivery without composer-draft mutation, clipboard fallback context,
draft isolation, preview, acceptance/undo, responsive layout and loaded source
previews. Existing engine, timeline, transport, production and architecture tests
remain in the regression run. Exact commands, results, retained failures and real
DSH receipts are recorded in progress.md.