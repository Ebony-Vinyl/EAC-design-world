# OpenMotion public behavior coverage

未完成项中文清单：[OpenMotion 尚未完成的功能](openmotion-feature-inventory-zh.md)。

Reference: [public README at c6e3fec](https://github.com/nexu-io/openmotion/blob/c6e3feca2e6c2bd4a8f940d43b9792cc0c9eaa43/README.md)
and [public model gateway guide](https://github.com/nexu-io/openmotion/blob/c6e3feca2e6c2bd4a8f940d43b9792cc0c9eaa43/docs/model-gateway.md).
Only those public descriptions and official provider API contracts were examined.
No reference implementation, tests, assets, SDK or runtime was used. The user
requires independent behavior inside the existing EAC plugin, preserving projects,
unsaved drafts, histories, revisions, media validation and existing transports.

This table is an acceptance inventory, not a claim of complete parity. `Delivered`
means the stated bounded behavior has recorded EAC evidence. `Partial` describes
both the implemented subset and the missing behavior. Paid services separately
require a configured account/key and live generation acceptance. Public roadmap
items are excluded from the required released-feature inventory.

| ID | User-visible behavior | Public evidence | EAC coverage and next acceptance |
| --- | --- | --- | --- |
| F01 | Create from a brief, reference or template; edit a specified time range | README 40–44, 549–606 | Partial: production plans, confirmed assembly, shared editing/review exist; arbitrary reference reconstruction/comparison remains an agent workflow to validate |
| F02 | Supply reference video/social link, with honest fallback when inaccessible | README 40, 593 | Partial: local media import and recording exist; social-link acquisition is not guaranteed |
| F03 | Motion.md scene timing, transitions, sound, replacement assets, Brand Kit and DESIGN.md references | README 364–367, 417–419 | Delivered bounded workflow: original immutable saved-plan/timeline guides, fixed-byte downloads, explicit transition/sound/replacement/brand/fact notes and pinned Markdown DESIGN revisions. Reuse creates independent unbound shot plans; unsupported gaps/layers/speed remain documented but are refused by the sequential planner. Licensed guide-library content is separate |
| F04 | Search templates by brand, use and format; preview/detail/production notes and recreation prompt | README 429–431, 615–617 | Delivered bounded library workflow: metadata search, actual guide/prompt classification, preview fallback, dependencies/licenses and fixed saved-version detail. Missing source material is reported, never fabricated; source-library content rights remain distinct |
| F05 | Distinguish reference recreation from editable-template adaptation and create an independent copy | README 431, 477 | Delivered bounded copies: explicit native layers, self-contained source or reference brief according to actual capabilities; new IDs/r1/resources publish atomically, source selection/history/drafts stay intact until explicit open. Ordinary HTML is not converted into native layers; unavailable source closures retain reference mode |
| F06 | Reusable templates/components and package with preview/assets/attribution/dependencies | README 421, 552, 760–767 | Partial: original EAC JSON inspect/share/import workflow with fixed source, assets, hashes, attribution, per-file rights and conservative dependency checks. Native runtime includes AGPL text/notices/corresponding source separately from composition rights. Arbitrary reusable components and upstream draft Motion Package/ZIP compatibility remain unimplemented |
| F07 | Edit text, layers, keyframes, easing, motion, annotations, charts and captions visually | README 331–354 | Partial: native text/shapes/images/keyframes/canvas/undo and video captions delivered; arbitrary HTML/chart visual editing remains outside current schema |
| F08 | Import, trim, split, reorder and mix real video/image/audio on independent tracks | README 349–351 | Delivered bounded native timeline: real track order, source-continuous split/speed, gaps, audio and render; browser preview differs from final FFmpeg processing |
| F09 | Talking-head/screen insert/card/keyword/B-roll/picture-in-picture compositions | README 252–317 | Partial: assets/recording/captions/motion layers exist; picture-in-picture and full original examples are not proven as one-click features |
| F10 | Human and agent edit the same versioned project without stale overwrites | README 353, 625, 631 | Delivered: immutable design revisions and revision-checked video edits/review; video and design retain distinct state models |
| F11 | Restore history, reject missing-media restore and preserve current project | README 337, 573 | Partial: load historical motion as a draft then save new revision; missing-media restoration failure/report still needs dedicated acceptance |
| F12 | Export fixed-version MP4 and check real picture/sound/timing with editable source retained | README 354, 367, 631 | Delivered bounded native/video and saved-source exports: pinned jobs/resources, real renders/QA/download/cancel and explicit human review. Source HTML requires __ready=true and __seek(t) plus an explicit frame size; arbitrary runtimes remain unsupported. QA is not artistic approval |
| F13 | Produce horizontal/vertical/square variants | README 731–739 | Partial: selectable dimensions exist; full multi-variant workflow not established; automatic reframing is public roadmap |
| F14 | Import supported HyperFrames ZIP as an independent copy and share ZIP projects | README 117, 573 | Missing format compatibility; no arbitrary upstream runtime import is introduced |
| F15 | Reusable workspace asset versions, HTML comments/OpenDesign round-trip/resource browsing | README 573 | Partial: source adapters, typed artifacts and candidates exist; shared asset versions and full round-trip workflow remain open |
| F16 | Text-to-image with multiple previews and explicit add/replace | README 443, 457; gateway 23 | Delivered bounded Images-compatible and fal FLUX Schnell profiles; live authorization/quality requires a key |
| F17 | Reference-image edits preserving timing/animation/geometry | README 352; gateway 110, 138, 158 | Delivered bounded compatible single-image and reviewed fal GPT edit workflows:1..16 ordered references share private byte/pixel budgets and actual decode; replacement preserves timing/geometry/animation. GPT count1/no size is the supported subset; real fal data-URI acceptance/quality and other provider/account profiles remain unverified |
| F18 | Text-to-video/B-roll previews with explicit adoption | README 443, 458; gateway 23 | Delivered bounded Videos-compatible and fal Wan2.5 profiles; directory membership is not model support/authorization |
| F19 | First-frame image-to-video | gateway 23, 140, 158 | Delivered bounded reviewed fal Wan2.5 I2V input/candidate workflow:one required privately fixed raster,5/10s,resolution controls,no aspect_ratio; actual validated H.264 geometry and explicit adoption. Live account/data-URI/model quality and other profiles remain separate |
| F20 | Generate music and sound effects from a brief | README 459; gateway 150 | Implementation is present: reviewed fal Eleven Music v2.5/SFX v3 profiles, independent audio key, bounded MP3 decode/preview and explicit import/music adoption. Focused local suites recorded 85/85, with race cases 4/4 and UNC UI 1/1; queue/fault/built-workbench final acceptance remains pending. No live permission, quota, loop-quality or usage-rights claim |
| F21 | Select TTS language/voice/speed, listen and explicitly adopt narration | README 460; gateway 23, 150, 154 | Kokoro implementation and current acceptance recorded in progress.md; live voice quality/credits requires a dedicated fal key |
| F22 | Model-specific parameters, speech timestamps and all returned outputs | gateway 23, 154, 160 | Partial: explicit reviewed profiles; timestamps and broader multiple-output contracts remain open |
| F23 | Generation/preview never edits a project without deliberate adoption | README 443, 631; gateway 15, 21, 82 | Delivered image/video; Kokoro adds same-project/revision/hash adoption and dirty guards; its evidence is separate |
| F24 | Stable request identity prevents duplicate charges; jobs pin project/input and expose status/cancel | gateway 21, 116–123 | Integration is present for image/video/explicit fal speech paths: stable clientRequestId, versioned original binding, engine/Store admission, UI persistence and shared transport routes. Request-module evidence is 30/30 in its isolated worktree; integrated acceptance remains pending for concurrent matching/conflicting IDs, changed settings, response loss, persistence failure/restart, UI refresh and legacy no-ID behavior. No provider-side exactly-once claim; F20 audio jobs are not covered |
| F25 | Retry local saving without another paid request; explicitly check original interrupted Cloud job | gateway 21, 37, 158–160 | Integration is present for image/video/speech paths: private recovery receipts, original-job resume and retry_save actions, provider adapters and capability-gated UI. Isolated component evidence: receipt store 46 passed/0 failed/1 skipped; recovery adapters 52/52. Full integrated recovery acceptance remains pending, including proof that resume queries the original task and retry_save republishes without a paid POST. No real cloud verification; F20 audio jobs are not covered |
| F26 | Save immutable library asset versions and independent initiating-project copies | gateway 21, 123 | Partial: project candidates and embedded design histories; workspace asset version library not delivered |
| F27 | Manage multiple masked-key connections, provider enablement and credential sources | gateway 19, 114 | Partial: separate write-only image/video/TTS credentials and safe connection changes; multi-connection/account/environment management remain open |
| F28 | Sync/search/filter exact model IDs, select defaults and preserve truthful failed-cache state | gateway 19, 45 | Delivered image/video presets/catalogs and explicit model saves; all-media enablement/filter parity remains open |
| F29 | Explain unavailable configured routes without paid cross-provider fallback | gateway 41–45, 124 | Delivered relevant existing contracts; no need for a second gateway to preserve behavior |
| F30 | Use fal, Atlas Cloud, WaveSpeed and OpenDesign Cloud/account media | gateway 23, 140 | Partial: native reviewed fal profiles only; other provider contracts and corresponding live accounts remain open |
| F31 | Reuse local Codex login for image generation with separate install/login/feature/authorization diagnostics | gateway 31–39 | Missing; cannot infer image entitlement from CLI login or installed other agents |
| F32 | Account login/logout, subscription/balance, account model sync and console links | gateway 19, 124, 144 | Missing OpenDesign account connector and authorization |
| F33 | Model-specific generation controls and remembered resizable generation area | gateway 154 | Partial: bounded image/video/voice controls exist; generation-pane resize interaction not established |
| F34 | Discover and run creation/edit/preview/export workflows through native tools/MCP/CLI | README 404, 548–577 | Partial: shared engine native/HTTP/MCP delivered; all host-specific skill discovery and final playback need independent acceptance |
| F35 | Cloud MCP OAuth/one-click setup and localized non-mutating three-template onboarding | README 66, 80, 88, 477 | Missing cloud OAuth and onboarding parity; local MCP is a distinct transport |
| F36 | Open correct compatible local workspace; preserve installation/data/service identity | README 112, 495 | Delivered existing local-runtime identity contract; authenticated DSH/Qt acceptance is separate |
| F37 | Keep working chat free of repeated previews, then show final editable workspace and one verified video | README 479 | Partial: workspace and playable outputs exist; full host rendering/fallback acceptance remains open |
| F38 | Desktop install/portable run, agent auto-connect and verified updates | README 51–60 | Partial: DSH integration and signed updates exist; standalone desktop distribution is not established |

Review and conversation proposals were independently implemented in EAC and remain
preserved even where the upstream public descriptions treat collaboration as a
roadmap. Do not turn planned real-time collaboration, platform scheduling/posting,
team memory/RAG, performance feedback or automatic reframing (README 739–754) into
current released-feature acceptance requirements. Public content counts such as
300+ Motion.md guides describe a content library; original or licensed content is
required and cannot be satisfied by copying the forbidden source repository.

Evidence owners: [canonical implementations](canonical-implementations.md),
[motion guide](motion-editor.md), [backlog](backlog.md), and executed checks/failures
in [progress](progress.md). Update this matrix when a concrete behavior is delivered;
passing tests for a subset never changes unimplemented rows to complete.
