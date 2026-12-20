# Cloud music and sound effects

EAC implements original prompt-driven music and sound-effect candidates inside the
existing video project and job queue. The reviewed official contracts are
[Eleven Music v2.5](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=elevenlabs/music/v2.5)
and [Sound Effects v3](https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=elevenlabs/sound-effects/v3),
checked 2026-12-12. No reference-project implementation, assets, tests, dependency
or runtime is used. These profiles cover an MP3 subset of those services.

## Generate and preview

Set the independent write-only `settings.audioApiKey`. The image, video and TTS
keys are never borrowed. Blank clears this key; omitted settings keep it. Public
settings contain only `audioApiKeyConfigured`, and public audio jobs omit the
credential fingerprint and internal staging directory.

Submit `job_submit` with a video `projectId`, `type: "audio-generate"`, and one of:

| Kind | Required input | Optional input and local defaults | Official endpoint |
| --- | --- | --- | --- |
| `music` | `prompt`, 1–4100 Unicode code points | `seconds`: 3–600, default 30; `forceInstrumental`: boolean, default true | `elevenlabs/music/v2.5` |
| `sfx` | `prompt`, 1–450 Unicode code points | `seconds`: 0.5–30, default 5; `promptInfluence`: 0–1, default 0.3; `loop`: boolean, default false | `elevenlabs/sound-effects/v3` |

Optional `provider` must be `fal`. Reject unknown fields and controls from the
other kind. Trim prompt edges, keep internal content, and require actual finite
numbers and booleans. Convert music seconds to rounded `music_length_ms`; sound
effects use `duration_seconds`. The fixed output format is `mp3_44100_128` and
`enable_safety_checker` is true. These defaults are EAC choices.

The native fal protocol submits the complete endpoint and polls its owner/app
root. Keep the validated provider task ID and status; do not automatically retry
paid submission. Cancellation stops local waiting, download and media processes;
it does not establish provider cancellation or refunds.

Preflight FFmpeg/FFprobe and the task output directory before submission. Download
only validated credential-free fal media URLs, without redirects or queue headers,
into owned stages. Bound the response to 64 MiB and the full attempt to ten minutes.
Force MP3 demuxing with file/pipe protocol restrictions for both probe and complete
decode. Require one MP3 audio stream, 1–2 channels, measured 8–48 kHz sample rate,
a positive measured decoded duration and the kind's duration maximum. Account for
up to two MP3 frames of encoder padding; the requested duration is not a promise
about returned media. Hash and publish only the validated complete file.

Persist running state before dispatch and completed state before exposing the
candidate. A failed terminal Store write keeps the last durable status, exposes
`persistence.pending`, fences that task from dispatch and retains its unexposed
file. This targeted audio path does not resolve all historical Store B14/B15
operations. Stable identity and explicit recovery are separate workstreams.

## Explicit adoption and transports

`audio_generations` accepts `list`, `import` or `set-music`. HTTP uses
`GET /api/projects/:projectId/audio-generations` for listing and `POST` on the same
path for adoption. Native and MCP delegate to the same engine operation.

Generation and playback change no project revision, assets, clips or narration.
`import` adds a verified same-project completed candidate as an audio asset.
`set-music` accepts music candidates only, verifies the file hash and current
project revision, adds the asset if needed, and sets `musicPath` with a zero offset.
It preserves old assets, clips and narration. Repeating an already satisfied
adoption does not create another asset or project revision. The UI keeps music/SFX
drafts per project and blocks generation/adoption while a timeline draft is dirty.
Only a durably completed exact candidate is served, including after `outputRoot`
changes; failed, cancelled and pending files stay private.

Manual music selection or clearing increments an internal monotonic selection
version, including A→B→A. Compose, produce and stock-download snapshot that version
at admission. Their Store update assigns music only if no later manual choice
occurred, while retaining the generated/downloaded audio as an asset. Old music
credits are removed only when music is actually replaced or cleared. This resolves
the selection race without treating every unrelated project revision as a choice.

Real account permission, quota, output quality, looping seams, vocal behavior and
usage rights require live acceptance. Local fixtures and successful decoding do
not establish those properties. Validation evidence and failures live in
[progress](progress.md); broader coverage remains in
[the parity inventory](openmotion-parity.md).
