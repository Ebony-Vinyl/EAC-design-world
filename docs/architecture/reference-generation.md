# Private references, image editing and first-frame video

Image/video generation uses the existing engine job queue and explicit candidate
adoption. HTTP, native tools and MCP share job_submit; no new submission endpoint,
provider gateway or scheduler is introduced. Public provider descriptions and the
official API schemas inform independently written EAC profiles. No OpenMotion or
OpenMontage implementation, tests, assets, dependency or runtime is reused.

## Supported profile contracts

| Profile | Inputs | EAC controls | Wire request |
| --- | --- | --- | --- |
| Images-compatible | Optional single referenceImage | Existing count 1..4 and three sizes | One multipart image for edits; existing JSON generations otherwise |
| fal FLUX Schnell | Text only | Existing count 1..4 and three sizes | Existing prompt/num_images/image_size/output_format |
| fal openai/gpt-image-2/edit | Ordered referenceImages 1..16, or legacy single referenceImage | Count omitted or 1; size omitted | prompt and ordered image_urls |
| fal Wan2.5 text-to-video | Text only | Existing seconds 5/10 and 720p aspect presets | Existing prompt/duration/resolution/aspect_ratio |
| fal Wan2.5 image-to-video | One referenceImage | Seconds 5/10, resolution 480p/720p/1080p; defaults 5/1080p | prompt/image_url/duration string/resolution; no aspect_ratio |

GPT's single-candidate and omitted-size controls are EAC's first supported subset,
not assertions about all upstream capabilities. Its published schema does not
explicitly guarantee data URI acceptance. Local fixtures establish request shape,
validation and lifecycle; actual permission, quota, data URI acceptance, reference
order effect and visual quality need an account. Wan's actual codec and geometry
also require live acceptance. A catalog entry never proves adapter or account
support. Reviewed profiles remain selectable even when an older cached catalog
omits their IDs; refreshing preserves the existing budget and failure semantics.

## Public input and private state

referenceImage and referenceImages cannot both be supplied. Empty lists, excess
count, arbitrary URLs/paths, noncanonical base64 and MIME/signature mismatches fail
before admission. The compatible edit protocol remains single-image; it does not
infer files[] support. Caller-supplied reference/references snapshot summaries are
rejected. Input fields normalize into a copied ordered list before asynchronous
work. Duplicate images retain their order and count toward every budget.

Each image and the complete group are limited to 3 MiB of raw bytes; the complete
base64 body is at most 4 MiB. A single image and the whole group are also limited
to 16*1024*1024 pixels. These EAC limits keep requests under the existing 6 MiB
HTTP JSON boundary; supporting 16 references does not multiply that budget.
Only embedded PNG/JPEG/WebP is accepted. Input decoding shares one 30-second group
deadline and the caller's cancellation signal. The complete group must pass real
probe/decode before a generation POST is permitted.

Wan first frames additionally require each side to be 360..2000 pixels and PNG
without alpha, including transparency chunks. EAC does not resize, crop or remove
transparency to make an invalid image pass. These conservative local constraints
do not claim support for every format or boundary mentioned by upstream metadata.

private-image-inputs owns stage/read/discard/recover under image-inputs/<jobId>/
with fixed index files and strict UUID ownership. Public job parameters contain
ordered MIME, length, SHA-256 and measured dimensions, never source bytes or paths.
Runtime adapters receive the private root/job identity only from the engine. They
verify the whole group and decode it again before constructing provider requests.
The private root uses the writer-locked physical data directory, preserving trusted
configured aliases such as macOS /var. Root/job/input links remain refused below
that canonical identity. The private root remains unservable even under a broad
outputRoot setting.

## Admission and lifecycle

The same thirty-task capacity includes pending admissions of all job types. An
admission reserves a slot before yielding. Staging fixes inputs and the configured
service/model/credential identity; later configuration changes refuse admission or
queued execution. Running generation uses one captured settings value. Keys never
enter public job fields or media CDN downloads. Identity digests are not credentials.

A new job remains private while the existing Store write queue persists its
candidate state. It publishes to the in-memory queue only after that write succeeds.
A failed write removes staged inputs and releases the reserved slot. Closing or
maintenance/configuration changes while writing refuse publication and compensate
with the current Store state; a crash during compensation remains subject to Store
recovery, rather than a claim of a global transaction. This does not repair the
Store's unrelated B14/B15 paths.

Successful, failed and cancelled jobs discard complete input groups before
terminal status/result becomes visible. A queued cancellation reserves its capacity
and stays excluded from pumping while cleanup runs. Closing first
blocks admission, aborts pending stages and running jobs, drains admitted work,
cleans inputs, then flushes and releases the writer lock. Startup recovery, under
that lock, marks interrupted work honestly and removes owned old single-file and
new grouped snapshots. It preserves unrelated files and never resubmits generation.
Remote IDs remain in job history; local cancellation does not promise remote
cancellation or prevent provider charges already incurred.

## Outputs and UI

Wan first-frame output uses actual decoded geometry rather than a fixed text-video
aspect preset. H.264 MP4, bounded dimensions/pixels, neutral SAR/rotation, requested
duration and real decode remain EAC publication conditions. EAC does not promise
exact first-frame aspect inheritance or silently re-encode an incompatible output.
Images keep the existing bounded real-raster staging/publication path.

The image form displays the profile's actual count/size options. Multi-reference
editing keeps an ordered preview list with deliberate additions/removal/reordering.
The video form requires a first-frame file for that profile and sends resolution
instead of text-video size. Generation and preview never change the current
composition or video project. Explicit image replacement changes only src and
retains timing/geometry/keyframes; video adoption retains current revision and
unsaved-draft guards before normal asset import.

Validation evidence and remaining acceptance limits are recorded in progress.md.