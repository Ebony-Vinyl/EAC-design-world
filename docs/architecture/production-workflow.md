# Native production planning

OpenMontage reference: `OpenMontageInc/OpenMontage@ba0f204eabf9e9e7ecbc7ad2f14a0c4988e39745`.
This integration independently implements production planning ideas. It imports no
OpenMontage source, assets, skills, dependencies or runtime, and executes no reference code.

EAC keeps its existing engine, Store, queue, media operations, HTTP/native/MCP adapters
and React workspace. A project can opt into a persisted shot plan. Each shot describes
its intended picture, optional narration, duration and an optional project-owned visual
asset. Missing material remains visible; planning does not invent footage or synthesize it.

The engine derives plan/material/timeline/render/delivery stages from saved plans,
explicit review records, jobs and actual render metadata. It does not persist a second
job scheduler or editable success flags. Approved plans can assemble an editable timeline
with the prior cut retained in project history. Existing voice/render jobs do the work;
failed jobs keep source material and can be resubmitted through the same queue.

Review is explicit in the workspace. AI tool schemas offer planning/status/assembly,
not plan or delivery approval. These records describe a user decision, not authenticated
reviewer identity. Plan changes invalidate plan approval. Content/quality changes make
render and delivery approval stale. Delivery additionally requires current technical QA,
a review sheet, existing unchanged output files and a written human review note. Technical
QA alone never establishes visual or narrative quality. Board reads and delivery
confirmation compare output/review file size and modification time. These metadata
checks are not continuous monitoring or cryptographic protection against external replacement.

Fingerprints cover saved shot/source metadata and render configuration, not a content
hash of external source media or LUT files. Replacing those files at the same path
requires a fresh render and review; this is not an immutable media-versioning system.

Scope excludes new paid generation providers, cloud execution, cost estimates, remote
reference downloading and a second rendering implementation. Existing projects without
a shot plan retain their current workflow. The local sample workbench can serve the
rebuilt UI for review; the running DSH host is not redeployed. No staging or commit
is allowed until the user explicitly authorizes it.

## Existing cuts and manual editing

The board links to the selected project's assets, timeline editor and job list.
These shortcuts require saving or explicitly reloading an unsaved shot draft first.
The regular workspace navigation returns to the production view.

An existing sequential visual timeline can create a shot draft after an explicit
replacement dialog. This is local draft state, not a save, timeline replacement or
approval. Audio clips are excluded; visual clips are ordered by start time, and
project assets are resolved by ID or path. Missing bindings remain missing.
Overlaps, gaps beyond one frame, variable speed, invalid ranges and plans above
128 shots or one hour are rejected rather than presented as equivalent shot plans.
The original cut, captions, music and output remain unchanged by draft extraction
or saving. Shot plans do not preserve per-clip volume, track or effects; the import
dialog warns that a later explicit assembly resets these clip properties. Review
the replacement timeline before rendering; the prior cut stays in project history.

## Reference decisions

- `backlot/state.py` derives a board from existing artifacts; EAC instead derives
  its board from authoritative Store projects and queued jobs, without a directory
  watcher, a second event log or a second persisted stage state.
- `lib/checkpoint.py` validates stage prerequisites and approval flags. EAC checks
  its own actual assembly/render entry points and binds reviews to content. Approval
  is not exposed as an AI-tool boolean. Existing inputs and failed attempts survive.
- `backlot/ui/board.js` helps inspect scenes, but its take display is not a write
  interface for approval. EAC provides explicit plan/delivery review actions and
  retains the distinction between technical QA and a human viewing the output.

The reference's pipeline manifests, schemas and marketing claims are not execution
contracts for EAC. No claim is made to implement all of its pipelines, generation
providers, automatic visual understanding or cost accounting.

Executed checks, retained full-suite failures and platform skips are recorded in
[progress](progress.md#native-production-workflow-integration); feature completion is not a full regression pass.
