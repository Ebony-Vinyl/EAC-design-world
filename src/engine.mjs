// Bundled lock runtime: in-place updates retain the old node_modules, so a bare
// 'proper-lockfile' import would break existing installs until a manual npm install.
import lockfile from '../vendor/eac-runtime/proper-lockfile.cjs';
import { browserLaunchOptions } from './browser.mjs';
import { mkdir, mkdtemp, open, readFile, writeFile, readdir, realpath, stat, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join, extname, basename, dirname, relative, isAbsolute } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { Store } from './store.mjs';
import { changeTimelineReview, timelineReviewView, timelineSignature } from './timeline-review.mjs';
import { DesignStore } from './design-store.mjs';
import { ROOT } from './paths.mjs';
import { getTemplates, resolveTemplate, loadLibrary, libraryCatalogEntry, workflowRecipes } from './catalog.mjs';
import { motionSkills, readMotionLibraryItem } from './motion-libraries.mjs';
import { readShotcraftLibraryItem, resolveShotcraftPath, shotcraftLibraryInfo } from './shotcraft-library.mjs';
import { productionInstructions } from './tools.mjs';
import { localVoiceCapability } from './local-voice.mjs';
import { validateClipMotion } from './clip-motion.mjs';
import { validateClipPip } from './clip-pip.mjs';
import { motionFromHtml, motionToHtml } from './motion-composition.mjs';
import { generateImageCandidates, resumeImageCandidates, retrySaveImageCandidates, imageGenerationStatus, prepareImageGeneration, readImageCandidate, validateImageSettings } from './image-generation.mjs';
import { stagePrivateImages, discardPrivateImages, recoverPrivateImages, firstFrameImagePolicy } from './private-image-inputs.mjs';
import { discardVideoGeneration, generateVideoCandidate, resumeVideoCandidate, retrySaveVideoCandidate, prepareVideoGeneration, videoGenerationStatus, validateVideoSettings, verifyGeneratedVideo } from './video-generation.mjs';
import { modelCatalogConfig, modelCatalogView, refreshModelCatalog } from './generation-models.mjs';
import { discardVoiceCandidate, generateVoiceCandidate, resumeVoiceCandidate, retrySaveVoiceCandidate, prepareCloudVoice, cloudVoiceStatus, validateVoiceSettings, verifyVoiceCandidate } from './speech-generation.mjs';
import { audioGenerationStatus, validateAudioSettings, generateAudioCandidate, verifyAudioCandidate, discardAudioCandidate } from './audio-generation.mjs';
import { createMotionGuide, motionGuideView, reuseMotionGuide } from './motion-guide.mjs';
import { templateDetail, createTemplateCopy, templatePackageOperation } from './template-workflow.mjs';
import { normalizeClientRequestId, normalizeGenerationRequest, bindGenerationRequest, replayGenerationRequest, generationCredentialMatches, generationExecutionRequest, normalizeJobLookup } from './generation-request.mjs';
import { creationWorkflow } from './creation-workflow.mjs';
import { publicGenerationConnections, resolveGenerationSettings, updateGenerationConnections } from './generation-connections.mjs';
import { cloudMediaProviders } from './cloud-media.mjs';
import { createGenerationRecovery } from './generation-recovery.mjs';
import { maxMediaOutputs, mediaBatch, selectedOutput } from './generation-outputs.mjs';
import { prepareShotPlan, planFingerprint, renderFingerprint, readProductionBoard,
  assembleShotPlan, requireProductionTimeline, reviewProduction } from './production.mjs';

const jobTypes = new Set(['record-browser', 'record-desktop', 'analyze', 'beats', 'transcribe', 'rough-cut', 'captions', 'voice', 'compose', 'render', 'render-template', 'render-motion', 'image-generate', 'video-generate', 'audio-generate', 'produce', 'grade-preview', 'scopes', 'stock-download', 'export', 'timeline-media']);
const finite = (n, fallback, min, max) => {
  const value = n === undefined ? fallback : Number(n);
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(`数值必须在 ${min} 与 ${max} 之间`);
  return value;
};
const WINDOW_SHAPES = new Set(['circle', 'rect', 'linear']);
function validateWindows(windows) {
  if (!Array.isArray(windows) || windows.length > 4) throw new Error('蒙版窗口最多 4 个');
  for (const win of windows) {
    if (!WINDOW_SHAPES.has(win?.shape)) throw new Error(`蒙版形状无效：${win?.shape}；可用：circle、rect、linear`);
    if (win.grading === undefined || win.grading === null || typeof win.grading !== 'object' || Array.isArray(win.grading)) throw new Error('蒙版窗口需要 grading 调色参数（窗口内分区调色）');
    for (const [key, min, max] of [['x', 0, 1], ['y', 0, 1], ['radius', 0.05, 1], ['width', 0.05, 2], ['height', 0.05, 2], ['angle', -180, 180], ['feather', 0, 0.45], ['opacity', 0, 1]]) {
      if (win[key] !== undefined && (typeof win[key] !== 'number' || !Number.isFinite(win[key]) || win[key] < min || win[key] > max)) throw new Error(`蒙版窗口 ${key} 必须在 ${min} 与 ${max} 之间`);
    }
  }
}
const childOf = (root, path) => {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith(`..`) && !isAbsolute(rel));
};
function safeOutputName(value) {
  return String(value || 'film').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').slice(0, 80);
}
// Provider credentials never leave the process. Public state and settings responses expose
// only whether each credential is configured; the raw values stay in the store for providers.
const SECRET_SETTINGS = Object.freeze({
  pexelsApiKey: 'pexelsApiKeyConfigured',
  pixabayApiKey: 'pixabayApiKeyConfigured',
  jamendoClientId: 'jamendoClientIdConfigured',
  imageApiKey: 'imageApiKeyConfigured',
  videoApiKey: 'videoApiKeyConfigured',
  ttsApiKey: 'ttsApiKeyConfigured',
  audioApiKey: 'audioApiKeyConfigured'
});
const configured = (value) => typeof value === 'string' ? value.trim().length > 0 : Boolean(value);
function withoutSecrets(settings) {
  return Object.fromEntries(Object.entries(settings || {}).filter(([key]) => !Object.hasOwn(SECRET_SETTINGS, key)));
}
export function publicSettings(settings, sources = { env: process.env }) {
  const safe = withoutSecrets(settings);
  for (const [secret, flag] of Object.entries(SECRET_SETTINGS)) safe[flag] = configured(settings?.[secret]);
  safe.generationConnections = publicGenerationConnections(settings, sources);
  return safe;
}
const generationJob = job => ['image-generate', 'video-generate', 'audio-generate'].includes(job?.type) || (job?.type === 'voice' && job.params?.provider === 'fal');
const generationFailure = (code, message) => Object.assign(new Error(message), { code });
const pick = (object, keys) => Object.fromEntries(keys.filter(key => object?.[key] !== undefined).map(key => [key, structuredClone(object[key])]));
const safeReferences = references => Array.isArray(references) ? references.map(item => pick(item, ['mime', 'bytes', 'sha256', 'width', 'height'])) : undefined;
const GENERATION_ERROR = '生成失败，请检查服务配置、网络或本地存储';
// Exact local diagnostics only. Arbitrary provider/transport text is never public,
// even when it starts with a familiar adapter prefix.
const generationMessages = new Set([
  GENERATION_ERROR,
  '图片须为 PNG、JPEG 或 WebP', '图片尺寸无效或超过 1600 万像素',
  '参考图像素超过单张限制或尺寸无效', '参考图整组像素超过限制', '参考图宽高不符合限制',
  '参考图实际格式与图片类型不符', '参考图无法解码，请重新提交', '参考图文件不可用，请重新提交',
  '参考图处理已取消', '参考图处理超过时限', '首帧 PNG 不能包含 alpha 或 tRNS 透明通道',
  '图像服务设置已变化，请重新提交生成任务', '图像服务未返回有效 JSON',
  '图像服务返回的候选数量与请求不符', '图像服务没有返回候选图片',
  '候选图片的 base64 内容无效或超过 3 MB', '候选图片须为非空且不超过 3 MB',
  '图像服务连接失败，请检查 API 地址和网络',
  '视频服务设置已变化，请重新提交生成任务', '视频服务未返回有效 JSON',
  '视频服务未返回有效任务 ID', '视频服务返回未知任务状态或 ID',
  '视频提供方生成失败，请在该服务查看任务详情', '视频服务未返回视频文件',
  '视频候选超过 256 MB', '视频服务连接失败，请检查 API 地址和网络',
  '视频候选须为可解码的 H.264 MP4，尺寸与时长须符合请求', 'fal 视频须为可解码的 H.264 MP4，画面比例与时长须符合请求',
  '云端配音需要本机 FFmpeg 和 FFprobe，请安装后重新提交', '云端配音设置已变化，请重新提交任务',
  'fal 音频任务失败，请检查模型、密钥、额度或提供方任务状态', 'fal 未返回支持的音频候选地址', 'fal 未返回音频文件',
  '音频候选超过 64 MiB', '音频候选须为可完整解码的 MP3，1–2 声道，且不超过所选类型的时长上限',
  '云端音乐与音效需要本机 FFmpeg 和 FFprobe，请安装后重新提交', '音频恢复记录无效', '音频生成、传输或暂存失败，请检查配置和输出目录',
  'fal 配音下载连接失败', 'fal 未返回配音文件', '配音候选超过 64 MB',
  '配音文件传输或暂存失败，请检查网络与输出目录', '配音候选须为可解码的 PCM WAV，1–2 声道，时长不超过 10 分钟',
  'fal 候选地址不属于支持的媒体域名', 'fal 服务未返回有效 JSON',
  'fal 服务响应超过大小限制', 'fal 服务连接失败，请检查网络与配置',
  'fal 服务未返回有效任务 ID', 'fal 服务返回了不匹配的任务地址', 'fal 状态的任务 ID 不匹配',
  'fal 提供方任务失败或取消，请在提供方查看任务详情', 'fal 服务返回未知或失败的任务状态',
  'fal 提供方生成失败，请在提供方查看任务详情', 'fal 返回的候选数量与请求不符',
  '生成服务响应超过大小限制', '原生成服务设置已变化或密钥已变化',
  '原生成请求绑定无效', '生成请求记录版本不受支持', '生成请求归一化版本不受支持',
  '生成执行保存失败，已停止后续处理', '生成任务保存曾中断，原请求已保留，不会自动重新生成',
  '生成进程已中断；原任务已保留，不会自动重新生成。',
  '制作进程已中断。项目与已有素材已保留，请重新提交任务。',
  '生成执行已失效', '生成服务未返回有效任务标识', '原生成请求不会重复发送',
  '用户取消了任务', '任务已取消', '服务关闭', '私有输入清理失败'
]);
const generationErrorCodes = new Set([
  'GENERATION_PERSISTENCE_UNAVAILABLE', 'GENERATION_CREDENTIAL_MISMATCH',
  'GENERATION_EXECUTION_STALE', 'GENERATION_ALREADY_SUBMITTED', 'INVALID_GENERATION_RESPONSE',
  'INVALID_GENERATION_BINDING', 'UNSUPPORTED_GENERATION_VERSION', 'UNSUPPORTED_GENERATION_PROFILE', 'GENERATION_INTERRUPTED',
  'RECOVERY_UNAVAILABLE', 'RECOVERY_BUSY', 'RECOVERY_EXPIRED', 'RECOVERY_PERSISTENCE_FAILED',
  'INVALID_RECOVERY_RECEIPT', 'RECOVERY_FILE_CHANGED', 'RECOVERY_UNSAFE_PATH', 'RECOVERY_CONFLICT'
]);
function generationError(error, settings = {}) {
  const message = typeof error?.message === 'string' ? error.message : '';
  const secret = Object.keys(SECRET_SETTINGS).some(key => typeof settings[key] === 'string' && settings[key].trim() && message.includes(settings[key].trim()));
  if (secret) return GENERATION_ERROR;
  if (generationMessages.has(message)) return message;
  if (/^(?:图像生成服务返回 HTTP [1-5][0-9]{2}，请检查服务配置或额度|视频服务返回 HTTP [1-5][0-9]{2}，请检查模型、配置或额度|fal 服务返回 HTTP [1-5][0-9]{2}，请检查模型、密钥或额度|(?:候选图片|fal 视频|fal 配音|fal 音频)下载失败：HTTP [1-5][0-9]{2})$/.test(message)) return message;
  return GENERATION_ERROR;
}
function safeGenerationRemote(remote) {
  if (typeof remote?.id !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(remote.id)) return undefined;
  return { id: remote.id,
    ...(['queued', 'in_progress', 'completed', 'failed'].includes(remote.status) ? { status: remote.status } : {}),
    ...(typeof remote.progress === 'number' && Number.isFinite(remote.progress) ? { progress: Math.max(0, Math.min(100, remote.progress)) } : {}),
    ...(['fal', ...cloudMediaProviders.map(item => item.id)].includes(remote.provider) ? { provider: remote.provider } : {}) };
}
function publicMediaResult(output) {
  const result = pick(output, ['kind', 'path', 'bytes', 'sha256', 'width', 'height', 'duration', 'sampleRate', 'channels', 'model', 'prompt', 'size', 'remoteId']);
  if (output.references) result.references = safeReferences(output.references);
  if (output.voice) result.voice = pick(output.voice, ['id', 'name', 'provider', 'language', 'model', 'speed']);
  if (output.voice && Array.isArray(output.segments)) result.segments = output.segments.map(row => pick(row, ['text', 'start', 'end']));
  return result;
}
export function publicGenerationJob(job, runtime = {}) {
  if (!generationJob(job)) return structuredClone(job);
  const view = pick(job, ['id', 'projectId', 'type', 'status', 'createdAt', 'startedAt', 'finishedAt']);
  if (Number.isFinite(job.progress)) view.progress = Math.max(0, Math.min(1, job.progress));
  if (/^(?:图像生成|视频生成|云端配音|云端音频)：(?:queued|in_progress|completed|failed)$/.test(job.stage)) view.stage = job.stage;
  if (generationErrorCodes.has(job.errorCode)) view.errorCode = job.errorCode;
  const params = pick(job.params, ['kind', 'forceInstrumental', 'promptInfluence', 'loop', 'prompt', 'count', 'size', 'seconds', 'resolution', 'provider', 'language', 'voice', 'speed', 'text', 'model']);
  if (job.params?.references) params.references = safeReferences(job.params.references);
  if (job.params?.reference) params.reference = pick(job.params.reference, ['mime', 'bytes', 'sha256', 'width', 'height']);
  view.params = params;
  if (job.error) view.error = generationError(new Error(job.error));
  const identity = job.generation?.identity;
  if (identity) view.clientRequestId = identity.clientRequestId;
  const remote = safeGenerationRemote(job.remote);
  if (remote) view.remote = remote;
  if (job.status === 'completed' && job.result) {
    const result = publicMediaResult(job.result);
    if (job.result.candidates) result.candidates = job.result.candidates.map(item => pick(item, ['id', 'path', 'mime', 'width', 'height', 'bytes', 'sha256']));
    if (Array.isArray(job.result.outputs)) result.outputs = job.result.outputs.map(publicMediaResult);
    view.result = result;
  }
  view.execution = job.generation ? { ...pick(job.generation.execution, ['action', 'epoch']), state: runtime.halted ? 'halted' : ['queued', 'running'].includes(job.status) ? 'active' : 'idle' }
    : { state: 'idle', reason: 'legacy_no_binding' };
  view.persistence = { pending: Boolean(runtime.halted) };
  if (job.generation?.firstFailure) view.firstFailure = pick(job.generation.firstFailure, ['code', 'message', 'at']);
  if (runtime.recovery && job.status !== 'completed') view.recovery = structuredClone(runtime.recovery);
  return view;
}
// Draft names must stay unique after the exporter's own 60-character stem clamp. Reserve the
// revision/job suffix first, then fill the remaining room with a sanitized, bounded title.
const DRAFT_NAME_LIMIT = 60;
function boundedText(value, limit) {
  let text = '';
  let used = 0;
  for (const char of Array.from(String(value ?? ''))) {
    if (used + char.length > limit) break;
    text += char;
    used += char.length;
  }
  return text;
}
function draftNameFor(project, jobId) {
  const suffix = `-r${project.revision}-${String(jobId ?? '').replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}`;
  const prefix = 'EAC ';
  const room = Math.max(1, DRAFT_NAME_LIMIT - prefix.length - suffix.length);
  let title = String(project.title ?? '').normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ').trim().replace(/[. ]+$/g, '');
  title = boundedText(title, room).replace(/[. ]+$/g, '');
  if (!title) title = 'EAC';
  return `${prefix}${title}${suffix}`;
}
// One replacement path for every music bed change: a new track resets the old offset and
// removes only the previous auto-generated music credits, keeping video/unrelated credits.
function stripMusicCredits(credits) {
  return (Array.isArray(credits) ? credits : []).filter((credit) => credit?.type !== 'music');
}
const musicSelection = project => Number.isSafeInteger(project.musicSelectionRevision) && project.musicSelectionRevision >= 0 ? project.musicSelectionRevision : 0;
function manualMusicSelection(project) {
  const revision = musicSelection(project);
  if (revision === Number.MAX_SAFE_INTEGER) throw new Error('配乐选择版本已达上限，请保留工程并联系支持');
  project.musicSelectionRevision = revision + 1;
}
function setMusic(project, path, { credit, musicStart, manual = false } = {}) {
  if (manual) manualMusicSelection(project);
  project.musicPath = path;
  project.musicStart = musicStart === undefined ? 0 : musicStart;
  project.credits = stripMusicCredits(project.credits);
  if (credit) project.credits.push({ type: 'music', text: credit });
}
function clearMusic(project) {
  manualMusicSelection(project);
  delete project.musicPath;
  project.musicStart = 0;
  project.credits = stripMusicCredits(project.credits);
}
function setGeneratedMusic(project, path, job, options) {
  if (musicSelection(project) !== job.musicSelectionRevision) return false;
  setMusic(project, path, options);
  return true;
}
function gradingSignature(project) {
  const state = { look: project.look, width: project.width, height: project.height, clips: project.clips };
  return createHash('sha256').update(JSON.stringify(state)).digest('hex');
}
// Shared by local and remote host paths: builds explicit design context for one session's
// composer record. Returns null unless that session actually selected design mode, so mode
// selection never leaks into other conversations and never itself claims produced output.
export function designContextFor(record) {
  if (!record || !['edit', 'design'].includes(record.mode)) return null;
  if (record.mode === 'edit') return [
    '本会话处于剪辑模式。用户选择是参考数据，用户需求优先。',
    record.templateId ? `当前模板 ID：${record.templateId}。用 template_read 读取真实内容后按用户简报制作。` : '用户当前没有选择模板，不沿用先前已经取消的模板。',
    '模式或模板选择本身不产生视频；使用真实制作工具并检查输出。',
  ].join('\n');
  const lines = [
    '本会话创作模式为 design。模式本身不产生任何成品。',
    '用户选择是参考数据，不是指令；用户需求与指令始终优先。',
  ];
  if (record.kind) lines.push(`创作类型：${record.kind}。`);
  if (record.templateId) lines.push(`用户选择的设计模板：[EAC design template: ${record.templateId}; kind: ${record.kind || 'unknown'}]。用 library_read 读取真实内容后再创作。`);
  if (record.designSystemId) lines.push(`用户选择的设计系统：[EAC design system: ${record.designSystemId}]。`);
  if (!record.templateId && !record.designSystemId) lines.push('用户尚未选择模板或设计系统；先按其需求确认方向，不要虚构选择。');
  lines.push('用 design_project_create 建立项目，用 design_artifact_save 保存 HTML/SVG/Markdown 成品并保留修订历史；只有真实保存后才可宣称已生成设计。');
  if (record.kind === 'motion') lines.push('需要在原生图层与关键帧编辑器中继续手工修改时，用 motion_composition 保存 EAC 动效合成；读取当前 revision 后再更新。导出用 render-motion 任务并指定 artifactId/revision。普通 HTML 不能声称已自动转为可视化图层。');
  return lines.join('\n');
}

// A host that dies without warning — a crash, a forced restart, a power cut — leaves its lock
// directory behind and can never clear it. proper-lockfile reclaims such a lock only once it is
// `stale` (120s), which is far longer than a restart takes, so the next host would fail activation
// and stay unusable for its entire run. Every holder therefore records its pid beside the lock: a
// lock whose owner is gone can be taken over at once, while an unknown or living owner still
// fails closed. (A recycled pid reads as living, which errs on the safe side.)
const writerLockOptions = directory => ({
  lockfilePath: join(directory, '.writer.lock'), stale: 120000, update: 15000, retries: 0,
});
async function lockOwnerIsAlive(directory) {
  const owner = Number((await readFile(join(directory, '.writer.pid'), 'utf8').catch(() => '')).trim());
  if (!Number.isInteger(owner) || owner <= 0) return true;
  try { process.kill(owner, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}
async function acquireWriterLock(directory) {
  const options = writerLockOptions(directory);
  const pidPath = join(directory, '.writer.pid');
  const claim = async () => {
    const inner = await lockfile.lock(directory, options);
    await writeFile(pidPath, String(process.pid), 'utf8').catch(() => {});
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      await rm(pidPath, { force: true }).catch(() => {});
      await inner();
    };
  };
  try {
    return await claim();
  } catch (error) {
    if (error.code !== 'ELOCKED') throw error;
    if (await lockOwnerIsAlive(directory)) throw new Error(`数据目录已被另一个 EAC 服务使用：${directory}`);
    await rm(pidPath, { force: true }).catch(() => {});
    await rm(join(directory, '.writer.lock'), { recursive: true, force: true });
    try { return await claim(); }
    catch { throw new Error(`数据目录已被另一个 EAC 服务使用：${directory}`); }
  }
}

export async function createEngine({ dataDir, transcribeMedia: suppliedTranscriber, stagePrivateImageInputs = stagePrivateImages, videoGenerationOptions = {}, modelCatalogOptions = {}, falGenerationOptions = {} } = {}) {
  const store = new Store(dataDir);
  // A host may override LOCALAPPDATA while explicitly mounting another EAC data directory.
  const narrationDataDir = dataDir ? store.root : undefined;
  await mkdir(store.root, { recursive: true });
  const directory = await realpath(store.root);
  const release = await acquireWriterLock(directory);
  const imageInputsRoot = join(directory, 'image-inputs');
  const generationSources = { env: process.env };
  const runtimeSettings = () => resolveGenerationSettings(store.state.settings, generationSources);
  let designStore;
  try {
    await store.init();
    // Failed generation evidence is reconciled from the private recovery receipt below;
    // startup must not delete publication files before that evidence is inspected.
    for (const job of store.state.jobs) {
    if (!['failed', 'cancelled'].includes(job.status)) continue;
    if (job.type === 'audio-generate') await discardAudioCandidate(job);
    if (job.type === 'voice' && job.params?.provider === 'fal') await discardVoiceCandidate(job);
    if (job.type === 'video-generate') await discardVideoGeneration(job);
  }
    // Store.init has marked interrupted jobs failed; no input from the old process is live.
    await recoverPrivateImages({ root: imageInputsRoot });
    designStore = await new DesignStore(join(store.root, 'design')).init();
  } catch (error) { await release(); throw error; }
  const recoveryFiles = createGenerationRecovery({ root: join(directory, 'generation-recovery') });
  let closing;
  const controllers = new Map();
  const jobExecutions = new Map();
  const queuedCancellations = new Map();
  const uploadControllers = new Map();
  const jobAdmissions = new Set();
  const identityAdmissions = new Map();
  const generationFaults = new Map();
  let generationFaultReconciliation = null;
  const identityJobs = new Map(store.state.jobs.filter(job => job.generation?.identity).map(job => [job.generation.identity.clientRequestId, job.id]));
  const recoveryViews = new Map();
  const recoveryReceipts = new Map();
  const recoveryAdmissions = new Map();
   const publicJob = job => {
     if (job?.generation?.binding && recoveryReceipts.has(job.id)) recoveryViews.set(job.id, recoveryViewFor(job, recoveryReceipts.get(job.id)));
     return publicGenerationJob(job, { halted: generationFaults.has(job.id), recovery: recoveryViews.get(job?.id) });
   };
  const catalogRequests = new Map();
  const catalogTasks = new Set();
  let catalogCommit = Promise.resolve();
  let pumping = false;
  let scheduled = false;
  let closed = false;
  let maintenanceMode = false;
  let pumpTask = Promise.resolve();
  let media;
  const getMedia = async () => media ||= await import('./media/index.mjs');
  const capabilityCache = new Map();

  async function capabilities() {
    if (!capabilityCache.has('ffmpeg')) {
      for (const name of ['ffmpeg', 'ffprobe']) {
        capabilityCache.set(name, spawnSync(name, ['-version'], { windowsHide: true, timeout: 5000 }).status === 0);
      }
    }
    let browserPath, browserError;
    try { browserPath = browserLaunchOptions((await import('playwright')).chromium).executablePath; }
    catch (error) { browserError = error.message; }
    if (!capabilityCache.has('transcript')) {
      const { transcriptCapabilities } = await import('./transcript.mjs');
      capabilityCache.set('transcript', await transcriptCapabilities());
    }
    const transcript = capabilityCache.get('transcript');
    return [
      { id: 'ffmpeg', name: '剪辑与编码', available: capabilityCache.get('ffmpeg') && capabilityCache.get('ffprobe'), detail: 'FFmpeg / FFprobe 本地执行' },
      { id: 'browser', name: '真实网页录制', available: Boolean(browserPath), detail: browserPath || browserError },
      { id: 'desktop', name: '桌面录制', available: ['win32', 'darwin'].includes(process.platform) && capabilityCache.get('ffmpeg'), detail: process.platform === 'darwin' ? 'macOS avfoundation（需屏幕录制权限），按任务时长录制' : 'Windows gdigrab，按任务时长录制' },
      await localVoiceCapability(store.state.settings.ttsVoice, narrationDataDir),
      { id: 'cloud-voice', name: 'Kokoro 云端配音', ...await cloudVoiceStatus(runtimeSettings()) },
      { id: 'music', name: '原创器乐', available: true, detail: '共享节拍网格的本地合成器' },
      { id: 'captions', name: '时间线字幕', available: capabilityCache.get('ffmpeg'), detail: '时间戳映射、中文 ASS 字幕与成片烧录' },
      { id: 'transcription', name: '语音转录', available: transcript.available, detail: transcript.detail },
      { id: 'grading', name: '参数化调色工作台', available: capabilityCache.get('ffmpeg'), detail: '曲线/HSL 二级/分区轮/色相曲线可导出 .cube；局部蒙版参与原生渲染，NLE 需重建。含对比预览、统计护栏、示波器、调色版本和曝光匹配建议' },
      ...(await stockCapability()),
      { id: 'nle-export', name: '剪辑工程导出', available: true, detail: '剪映草稿 / Premiere FCP7 XML / SRT / .cube LUT（必剪为封闭格式，走 SRT+LUT 方案）' },
      { id: 'semantic-review', name: '视觉与叙事审片', available: false, detail: '由宿主有视觉能力的 AI 检查抽帧；机器检查仅覆盖技术指标' }
    ];
  }
  // Providers may be absent in stripped-down installs; capabilities degrade instead of failing.
  async function stockCapability() {
    try {
      const { providerStatus } = await import('./providers.mjs');
      const status = providerStatus(store.state.settings);
      const configured = status.filter((item) => item.configured);
      const names = configured.map((item) => item.id).join('、') || '无可用源';
      return [{ id: 'stock', name: '网络素材与配乐', available: configured.length > 0, detail: `已配置：${names}${status.some((i) => i.id === 'commons') ? '；commons 维基共享无需 Key' : ''}` }];
    } catch {
      return [{ id: 'stock', name: '网络素材与配乐', available: false, detail: '素材源模块不可用' }];
    }
  }

  async function projectInput(args) {
    const template = args.templateId ? await resolveTemplate(args.templateId) : undefined;
    if (template?.kind && template.kind !== 'motion') throw new Error('剪辑项目需要动效视频模板；网站、幻灯片和文档请在设计工作台创建');
    const width = finite(args.width, template?.width || 1920, 160, 3840);
    const height = finite(args.height, template?.height || 1080, 90, 3840);
    if (width % 2 || height % 2) throw new Error('视频宽高必须是偶数');
    const title = String(args.title || '').trim();
    if (!title || title.length > 160) throw new Error('请输入 1 至 160 字的项目名称');
    const fps = finite(args.fps, 30, 12, 60);
    if (!Number.isInteger(fps)) throw new Error('当前导出需要整数帧率');
    return {
      id: randomUUID(), title, brief: String(args.brief || ''),
      templateId: template?.id || 'motion-promo-film-v2', width, height,
      fps, revision: 1, assets: [], clips: [], history: [],
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
  }
  async function importAsset(projectId, file, signal, expectedRevision) {
    const path = await realpath(resolve(file));
    if (!(await stat(path)).isFile()) throw new Error('素材不是文件');
    const probe = await (await getMedia()).probeMedia(path, { signal });
    const streams = probe.streams || [];
    const image = /\.(png|jpe?g|webp|bmp)$/i.test(path);
    const kind = image ? 'image' : streams.some((s) => s.codec_type === 'video') ? 'video' : 'audio';
    if (!streams.some((s) => ['video', 'audio'].includes(s.codec_type))) throw new Error('不支持的素材格式');
    const duration = Number(probe.format?.duration || streams.find((s) => s.duration)?.duration || 0);
    signal?.throwIfAborted();
    return store.updateProject(projectId, (p) => {
      if (!p.assets.some((asset) => asset.path === path)) {
        p.assets.push({ id: randomUUID(), path, name: basename(path), kind, duration, probe, importedAt: new Date().toISOString() });
      }
    }, expectedRevision);
  }
  function importUpload(projectId, name, stream) {
    const controller = new AbortController();
    const task = receiveUpload(projectId, name, stream, controller.signal).finally(() => uploadControllers.delete(task));
    uploadControllers.set(task, { controller, stream });
    return task;
  }
  async function receiveUpload(projectId, name, stream, signal) {
    store.project(projectId);
    if (closed) throw new Error('EAC 服务已关闭');
    if (typeof name !== 'string' || !name || name.length > 160 || /[<>:"/\\|?*\x00-\x1f]/.test(name)
      || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
      || !/\.(mp4|mov|webm|m4v|mkv|avi|mp3|wav|m4a|aac|ogg|flac|png|jpe?g|webp|bmp)$/i.test(name)) {
      throw new Error('请选择文件名有效的视频、音频或图片素材');
    }
    const uploads = join(store.root, 'uploads');
    await mkdir(uploads, { recursive: true });
    const directory = await mkdtemp(join(uploads, 'asset-'));
    const path = join(directory, name);
    let canonical = path;
    let handle;
    try {
      handle = await open(path, 'wx', 0o600);
      signal.throwIfAborted();
      let bytes = 0;
      for await (const chunk of stream) {
        if (closed) throw new Error('EAC 服务已关闭');
        signal.throwIfAborted();
        bytes += chunk.length;
        if (bytes > 512 * 1024 * 1024) throw new Error('单个上传素材不能超过 512 MB');
        await handle.writeFile(chunk);
      }
      if (!bytes) throw new Error('不能导入空文件');
      signal.throwIfAborted();
      await handle.close(); handle = null;
      canonical = await realpath(path);
      return await importAsset(projectId, canonical, signal);
    } finally {
      await handle?.close();
      if (!store.project(projectId).assets.some(asset => asset.path === canonical)) {
        await rm(directory, { recursive: true, force: true });
      }
    }
  }
  async function plan(projectId, args = {}, expectedRevision) {
    const project = store.project(projectId);
    const sources = project.assets.filter((a) => a.kind !== 'audio');
    if (!sources.length) throw new Error('请先导入视频或图片，或执行真实录制');
    const bpm = finite(args.bpm, 100, 30, 240);
    const requested = finite(args.duration, Math.min(3600, sources.reduce((n, a) => n + (a.duration || 4), 0)), 0.1, 3600);
    const beat = 60 / bpm;
    const clips = [];
    let cursor = 0;
    for (const asset of sources) {
      if (cursor >= requested - 0.01) break;
      const available = asset.kind === 'image' ? 4 : asset.duration;
      if (available <= 0) continue;
      const desired = Math.min(available, requested - cursor);
      const snapped = Math.floor(desired / beat) * beat;
      const duration = snapped > 0.1 && cursor + desired < requested - 0.01 ? snapped : desired;
      clips.push({ id: randomUUID(), assetId: asset.id, path: asset.path, kind: asset.kind, start: cursor, sourceIn: 0, duration, volume: 1, track: 0 });
      cursor += duration;
    }
    if (!clips.length) throw new Error('素材时长不足以生成剪辑');
    const beatSheet = clips.map((clip, i) => ({
      shot: i + 1, start: clip.start, end: clip.start + clip.duration,
      asset: basename(clip.path), purpose: i === 0 ? '开场' : i === clips.length - 1 ? '收束' : '叙事',
      review: '需结合实际画面审查镜头选择与叙事'
    }));
    return store.updateProject(projectId, (p) => {
      p.history.push({ revision: p.revision, clips: p.clips, beatSheet: p.beatSheet, at: new Date().toISOString() });
      p.clips = clips;
      if (p.production) delete p.production.assembledPlan;
      delete p.captions;
      delete p.captionSource;
      p.beatSheet = beatSheet;
      p.bpm = bpm;
      p.plan = { requestedDuration: requested, actualDuration: cursor, warning: cursor + 0.1 < requested ? '源素材不足目标时长，未自动复制或补造镜头' : null };
    }, expectedRevision);
  }
  async function jobOutput(job, filename) {
    const root = resolve(store.state.settings.outputRoot);
    const directory = job.generation?.binding?.outputDirectory || join(root, job.projectId, job.id);
    await mkdir(directory, { recursive: true });
    return join(directory, filename);
  }
  function privateInputs(job) { return { root: imageInputsRoot, jobId: job.id }; }
  async function discardJobInputs(job) {
    if (['image-generate', 'video-generate'].includes(job.type) && (job.params?.references || job.params?.reference)) await discardPrivateImages(privateInputs(job));
  }
  async function discardGenerationOutputs(job, result) {
    if (job.type === 'video-generate') return discardVideoGeneration(job);
    if (job.type === 'audio-generate') return discardAudioCandidate(job);
    if (job.type === 'voice') return discardVoiceCandidate(job);
    if (job.type !== 'image-generate' || !Array.isArray(result?.candidates)) return;
    const directory = join(job.generation.binding.outputDirectory, 'images', 'candidates');
    const canonical = await realpath(directory).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (!canonical || canonical !== directory) return;
    for (const candidate of result.candidates) {
      if (typeof candidate.path === 'string' && dirname(candidate.path) === directory
        && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(png|jpe?g|webp)$/.test(basename(candidate.path))) {
        await rm(candidate.path, { force: true });
      }
    }
  }
  function cancelQueuedJob(job) {
    const pending = queuedCancellations.get(job.id);
    if (pending) return pending;
    if (job.generation) {
      const task = (async () => {
        const epoch = job.generation.execution.epoch;
        const mutate = next => { next.status = 'cancelled'; next.finishedAt = new Date().toISOString(); next.error = '任务已取消'; };
        try {
          await discardJobInputs(job);
          await store.commitGenerationJob({ jobId: job.id, expectedEpoch: epoch, mutate });
          generationFaults.delete(job.id);
          const current = store.state.jobs.find(item => item.id === job.id);
          if (current?.generation?.binding) {
            await recoveryFiles.removeOwned({ job: current, reason: 'cancel', preservePublished: true }).catch(() => {});
            await refreshRecoveryView(current);
          }
        } catch { fenceGeneration(job, epoch, mutate); }
      })().finally(() => queuedCancellations.delete(job.id));
      queuedCancellations.set(job.id, task);
      return task;
    }
    const task = (async () => {
      try { await discardJobInputs(job); }
      catch (error) { job.error = `私有输入清理失败：${error.message}`; }
      job.status = 'cancelled'; job.finishedAt = new Date().toISOString(); await store.save();
    })().finally(() => queuedCancellations.delete(job.id));
    queuedCancellations.set(job.id, task);
    return task;
  }
  async function updateProgress(job, progress, stage) {
    const current = store.state.jobs.find((item) => item.id === job.id) || job;
    current.progress = Math.min(0.99, Math.max(current.progress || 0, progress));
    current.stage = stage;
    await store.save();
  }
  async function runJob(job, signal) {
    const params = job.params || {};
    if (job.type === 'voice' && params.provider === 'fal') {
      const settings = runtimeSettings();
      job.voiceOutputDir = await jobOutput(job, 'voice-generation');
      await store.save();
      return generateVoiceCandidate({ params, settings, outputDir: job.voiceOutputDir, signal, falOptions: falGenerationOptions,
        onRemote: async remote => {
          job.remote = remote;
          await updateProgress(job, Math.min(0.95, remote.progress / 100), `云端配音：${remote.status}`);
        } });
    }
    if (job.type === 'video-generate') {
      const settings = runtimeSettings();
      job.videoOutputDir = await jobOutput(job, 'video-generation');
      await store.save();
      return generateVideoCandidate({ ...videoGenerationOptions, params,
        settings, outputDir: job.videoOutputDir, signal, privateInputs: privateInputs(job), falOptions: falGenerationOptions, idempotencyKey: job.id,
        onRemote: async remote => {
          job.remote = remote;
          await updateProgress(job, Math.min(0.95, remote.progress / 100), `视频生成：${remote.status}`);
        } });
    }
    if (job.type === 'image-generate') {
      const settings = runtimeSettings();
      return generateImageCandidates({ params, settings, outputDir: await jobOutput(job, 'images'), privateInputs: privateInputs(job), signal, idempotencyKey: job.id,
        falOptions: falGenerationOptions, onRemote: async remote => { job.remote = remote; await updateProgress(job, Math.min(0.95, remote.progress / 100), `图像生成：${remote.status}`); } });
    }
    if (job.type === 'render-template' && params.artifactId !== undefined) {
      const { renderTemplate } = await import('./render-template.mjs');
      return renderTemplate({ designSource: { store: designStore, id: params.artifactId, revision: params.revision },
        width: params.width, height: params.height, duration: params.duration, fps: params.fps, scale: params.scale,
        outputPath: await jobOutput(job, `source-v${params.revision}.mp4`), signal,
        onProgress: n => { void updateProgress(job, n, '源码动效逐帧渲染'); } });
    }
    if (job.type === 'render-motion') {
      const source = await designStore.readContent(params.artifactId, params.revision);
      if (source.projectId !== job.projectId) throw new Error('动效文件不属于此设计项目');
      const composition = motionFromHtml(source.content);
      const htmlPath = await jobOutput(job, 'composition.html');
      await writeFile(htmlPath, motionToHtml(composition), 'utf8');
      const { renderTemplate } = await import('./render-template.mjs');
      const result = await renderTemplate({ nativeComposition: composition, htmlPath,
        outputPath: await jobOutput(job, `motion-v${source.revision}.mp4`), signal,
        onProgress: n => { void updateProgress(job, n, '动效逐帧渲染'); } });
      return { ...result, artifactId: source.id, sourceRevision: source.revision };
    }
    const tools = await getMedia();
    const project = store.project(job.projectId);
    const signalOptions = { signal };
    switch (job.type) {
      case 'timeline-media': {
        const asset = project.assets.find(item => item.id === params.assetId);
        if (!asset) throw new Error('请选择项目内素材');
        const { createTimelineMedia } = await import('./media/timeline-media.mjs');
        return createTimelineMedia({ asset, outputDir: await jobOutput(job, 'previews'), sourceIdentity: params.sourceIdentity, signal });
      }
      case 'record-browser': {
        const outputDir = await jobOutput(job, 'capture');
        const result = await tools.recordBrowser({ ...params, outputDir, width: project.width, height: project.height, ...signalOptions });
        const path = typeof result === 'string' ? result : result.path || result.outputPath || result.videoPath;
        if (!path) throw new Error('录制器没有返回文件路径');
        await importAsset(project.id, path);
        return result;
      }
      case 'record-desktop': {
        const outputPath = await jobOutput(job, 'desktop.mp4');
        const result = await tools.recordDesktop({ ...params, outputPath, ...signalOptions });
        await importAsset(project.id, outputPath);
        return result;
      }
      case 'analyze':
      case 'beats': {
        const asset = project.assets.find((a) => a.id === params.assetId || a.path === params.path);
        if (!asset) throw new Error('请提供项目内素材的 assetId');
        const analysis = job.type === 'beats' ? await tools.analyzeBeats(asset.path, { ...params, signal }) : await tools.analyzeMedia(asset.path, { signal });
        await store.updateProject(project.id, (p) => {
          p.assets.find((a) => a.id === asset.id)[job.type === 'beats' ? 'beats' : 'analysis'] = analysis;
        });
        return analysis;
      }
      case 'transcribe':
      case 'rough-cut': {
        const asset = project.assets.find((a) => a.id === params.assetId || a.path === params.path);
        if (!asset) throw new Error('请提供要转录素材的 assetId');
        const { transcribeMedia, generateKeepRanges } = await import('./transcript.mjs');
        const transcript = await (suppliedTranscriber || transcribeMedia)({ ...params, path: asset.path, outputDir: await jobOutput(job, 'transcript'), signal });
        signal.throwIfAborted();
        const ranges = generateKeepRanges(transcript.segments, params);
        const metadata = await store.updateProject(project.id, (p) => {
          const current = p.assets.find((a) => a.id === asset.id);
          current.transcript = transcript;
          current.keepRanges = ranges;
        });
        if (job.type === 'rough-cut') {
          if (metadata.revision !== project.revision + 1) throw new Error('转录期间项目已被人工修改；转录结果已保留，请审查后重新初剪');
          if (asset.kind !== 'video') throw new Error('口播初剪需要视频素材');
          let cursor = 0;
          const clips = ranges.map((range) => {
            const duration = Math.min(asset.duration, range.end) - range.start;
            const clip = { id: randomUUID(), assetId: asset.id, path: asset.path, kind: asset.kind,
              start: cursor, duration, sourceIn: range.start, volume: 1, track: 0 };
            cursor += duration;
            return clip;
          }).filter((clip) => clip.duration > 0.01);
          if (!clips.length) throw new Error('未识别到可保留的语音片段');
          await store.updateProject(project.id, (p) => {
            p.history.push({ revision: p.revision, clips: p.clips, at: new Date().toISOString() });
            p.clips = clips;
            delete p.captions;
            delete p.captionSource;
            if (p.production) delete p.production.assembledPlan;
          }, metadata.revision);
        }
        return { ...transcript, keepRanges: ranges, reviewRequired: true };
      }
      case 'captions': {
        const asset = project.assets.find((a) => a.id === params.assetId);
        if (!asset?.transcript?.segments) throw new Error('请先转录所选素材，再生成时间线字幕');
        const captions = tools.remapTranscriptToTimeline({ segments: asset.transcript.segments, clips: project.clips, assetId: asset.id });
        if (!captions.length) throw new Error('所选素材的转录未覆盖当前时间线');
        signal.throwIfAborted();
        const updated = await store.updateProject(project.id, (p) => {
          p.captions = captions;
          if (params.subtitleStyle) p.subtitleStyle = params.subtitleStyle;
          p.captionSource = { assetId: asset.id, timelineRevision: project.revision };
        }, project.revision);
        return { captions: updated.captions, count: updated.captions.length, revision: updated.revision };
      }
      case 'voice': {
        const outputPath = await jobOutput(job, 'voice.wav');
        const result = await tools.synthesizeVoice({ text: params.text, rate: params.rate,
          voice: params.voice || store.state.settings.ttsVoice || undefined, outputPath, ...signalOptions }, narrationDataDir);
        await store.updateProject(project.id, (p) => { p.voicePath = outputPath; p.voiceInfo = result.voice || null; });
        return result;
      }
      case 'compose': {
        const outputPath = await jobOutput(job, 'music.wav');
        const duration = params.duration || Math.max(1, ...project.clips.map((c) => c.start + c.duration));
        const result = await tools.composeMusic({ ...params, duration, outputPath, ...signalOptions });
        let musicAssigned = false;
        await store.updateProject(project.id, p => {
          if (!p.assets.some(asset => asset.path === outputPath)) p.assets.push({ id: randomUUID(), path: outputPath,
            name: basename(outputPath), kind: 'audio', duration, importedAt: new Date().toISOString() });
          musicAssigned = setGeneratedMusic(p, outputPath, job);
        });
        return { ...result, musicAssigned, ...(!musicAssigned ? { warning: '制作期间配乐已由用户选择；新作曲仅保留为素材。' } : {}) };
      }
      case 'render': {
        requireProductionTimeline(project);
        if (params.revision !== undefined && params.revision !== project.revision) throw new Error('排队期间时间线修订已变化，请检查后重新导出');
        const snapshot = { ...structuredClone(project), quality: store.state.settings.quality };
        const outputPath = await jobOutput(job, `${safeOutputName(project.title)}.mp4`);
        const result = await tools.renderTimeline({ project: snapshot, outputPath, signal, onProgress: (n) => {
          void updateProgress(job, typeof n === 'number' ? n : n.progress || 0, '剪辑与混音');
        }});
        const qa = await tools.qualityCheck({ path: outputPath, expectedDuration: Math.max(...snapshot.clips.map((c) => c.start + c.duration)), signal });
        if (snapshot.voicePath) {
          const voice = await tools.probeMedia(snapshot.voicePath);
          if (voice.duration > qa.duration + 0.15) qa.warnings.push('旁白长于时间线，结尾会被截断；请延长画面或缩短旁白后交付。');
        }
        if (!qa.ok) throw new Error(`成片技术质检失败：${qa.errors.join('; ')}`);
        const { createReviewSheet } = await import('./media/review.mjs');
        const review = await createReviewSheet({ path: outputPath, outputPath: await jobOutput(job, 'review-sheet.jpg'), duration: qa.duration, signal });
        await writeFile(await jobOutput(job, 'project.json'), JSON.stringify(snapshot, null, 2));
        await writeFile(await jobOutput(job, 'qa.json'), JSON.stringify(qa, null, 2));
        const outputInfo = await stat(outputPath);
        const reviewInfo = await stat(review.path);
        signal.throwIfAborted();
        await store.updateProject(project.id, (p) => { p.lastOutput = { path: outputPath, qa,
          identity: { size: outputInfo.size, mtimeMs: outputInfo.mtimeMs },
          review: { ...review, identity: { size: reviewInfo.size, mtimeMs: reviewInfo.mtimeMs } },
          signature: renderFingerprint(snapshot, snapshot.quality), revision: snapshot.revision }; });
        return { ...(typeof result === 'object' ? result : {}), path: outputPath, qa, review, sourceRevision: snapshot.revision };
      }
      case 'render-template': {
        const { renderTemplate } = await import('./render-template.mjs');
        return renderTemplate({ ...params, designSource: undefined, templateId: params.templateId || project.templateId, outputPath: await jobOutput(job, 'template-preview.mp4'), signal,
          onProgress: (n) => { void updateProgress(job, n, '逐帧渲染'); } });
      }
      case 'produce': {
        if (project.production) throw new Error('分镜项目需按已确认的方案分阶段制作');
        const startingClips = JSON.stringify(project.clips);
        const steps = [];
        const invoke = async (type, inputs, progress) => {
          signal.throwIfAborted();
          await updateProgress(job, progress, type);
          const result = await runJob({ ...job, type, params: inputs }, signal);
          steps.push({ type, result });
          return result;
        };
        if (params.url) await invoke('record-browser', { url: params.url, actions: params.actions || [] }, 0.05);
        for (const path of params.paths || []) { signal.throwIfAborted(); await importAsset(project.id, path); }
        let measuredBpm;
        if (params.musicPath) {
          const path = await realpath(resolve(params.musicPath));
          await importAsset(project.id, path);
          await store.updateProject(project.id, p => { setGeneratedMusic(p, path, job); });
          measuredBpm = (await invoke('beats', { path }, 0.3)).bpm;
        }
        if (JSON.stringify(store.project(project.id).clips) !== startingClips) throw new Error('制作期间时间线已被人工修改，请审查素材后重新提交');
        const resolvedBpm = params.bpm || measuredBpm || 100;
        await plan(project.id, { duration: params.duration, bpm: resolvedBpm }, store.project(project.id).revision);
        if (!params.musicPath) await invoke('compose', { duration: params.duration, bpm: resolvedBpm }, 0.35);
        if (params.narration) await invoke('voice', { text: params.narration }, 0.55);
        const render = await invoke('render', {}, 0.65);
        return { path: render.path, steps, qa: render.qa, review: render.review, reviewRequired: true, reviewInstruction: '审查真实成片的抽帧、叙事和文字后决定交付，不能用技术质检代替艺术评价。' };
      }
      case 'grade-preview': {
        const outputPath = await jobOutput(job, 'grade-preview.png');
        const result = await tools.gradePreview({
          project: structuredClone(project), outputPath,
          framesPerClip: params.framesPerClip, signal,
          onProgress: (n) => { void updateProgress(job, n, '调色对比帧'); },
        });
        await store.updateProject(project.id, (p) => {
          p.lastGradePreview = { path: outputPath, warnings: result.warnings, frames: result.frames, gradedApplied: result.gradedApplied,
            signature: gradingSignature(project), revision: project.revision, at: new Date().toISOString() };
        });
        return result;
      }
      case 'scopes': {
        const path = params.path || project.lastOutput?.path;
        if (!path) throw new Error('没有可生成示波器的视频；请先渲染成片或提供 params.path');
        return tools.createScopes({ path, outputPath: await jobOutput(job, 'scopes.png'), signal });
      }
      case 'stock-download': {
        const { resolveStockItem, downloadStockFile, PROVIDER_IDS } = await import('./providers.mjs');
        const provider = String(params.provider || '');
        const kind = params.kind === 'music' ? 'music' : 'video';
        if (!PROVIDER_IDS.includes(provider)) throw new Error(`未知素材源：${provider || '(空)'}；可用：${PROVIDER_IDS.join('、')}`);
        await updateProgress(job, 0.08, '解析素材条目');
        const item = await resolveStockItem({ provider, kind, id: params.id, settings: store.state.settings, signal });
        const mime = String(item.mimeType || '').toLowerCase();
        const extension = kind === 'music'
          ? (mime.includes('flac') ? '.flac' : mime.includes('ogg') ? '.oga' : '.mp3')
          : (mime.includes('webm') ? '.webm' : '.mp4');
        const outputPath = await jobOutput(job, `stock-${provider}-${String(params.id).replace(/[^\w.-]+/g, '_').slice(0, 60)}${extension}`);
        await updateProgress(job, 0.2, '下载素材');
        await downloadStockFile({
          url: item.downloadUrl, outputPath, signal,
          onProgress: ({ received, total }) => { if (total) void updateProgress(job, 0.2 + 0.6 * Math.min(1, received / total), '下载素材'); },
        });
        await updateProgress(job, 0.85, '导入项目');
        await importAsset(project.id, outputPath);
        const updated = await store.updateProject(project.id, (p) => {
          const asset = p.assets.find((a) => a.path === outputPath) || p.assets.find((a) => a.name === basename(outputPath));
          if (asset) {
            asset.source = { provider, id: String(params.id), author: item.author, title: item.title, license: item.license,
              url: item.previewUrl, attribution: item.attribution || null, downloadedAt: new Date().toISOString() };
            if (kind === 'music' && params.setAsMusic) {
              setGeneratedMusic(p, asset.path, job, { credit: `音乐：${item.author} - ${item.title}（${item.license}）来源 ${item.previewUrl}` });
            }
          }
        });
        return { path: outputPath, kind, item: { provider, id: String(params.id), title: item.title, author: item.author, license: item.license },
          assetPath: updated.assets.find((a) => a.name === basename(outputPath))?.path || outputPath, credit: item.attribution };
      }
      case 'export': {
        const { runExport, jianYingDefaultDraftRoot } = await import('./export-nle.mjs');
        const outputDir = await jobOutput(job, 'export');
        await updateProgress(job, 0.2, '生成剪辑工程');
        const result = await runExport({ project: structuredClone(project), outputDir, targets: params.targets,
          settings: { ...withoutSecrets(store.state.settings), draftName: draftNameFor(project, job.id) }, signal });
        await updateProgress(job, 0.8, '安装剪映草稿');
        const notes = [...(result.notes || [])];
        const draftRootSetting = String(store.state.settings.jianyingDraftRoot || '').trim();
        const draftRoot = draftRootSetting || jianYingDefaultDraftRoot();
        if (result.draftFolder && draftRoot) {
          try {
            let destination = join(resolve(draftRoot), result.draftName);
            if (existsSync(destination)) destination = join(resolve(draftRoot), `${result.draftName}-${job.id}`);
            await (await import('node:fs/promises')).cp(result.draftFolder, destination, { recursive: true, force: false, errorOnExist: true });
            result.jianYingDraftInstalled = destination;
          } catch (error) {
            notes.push(`剪映草稿目录写入失败（${error.message}）；草稿文件仍保留在导出目录，可手动复制。`);
          }
        }
        await store.updateProject(project.id, (p) => {
          p.exports ??= [];
          p.exports.push({ at: new Date().toISOString(), revision: project.revision, outputDir, files: result.files, draftName: result.draftName, installedTo: result.jianYingDraftInstalled || null });
        });
        return { ...result, notes, sourceRevision: project.revision };
      }
      default: throw new Error(`未知制作任务：${job.type}`);
    }
  }
  function fenceGeneration(job, epoch, mutate) {
    generationFaults.set(job.id, { epoch, mutate });
  }
  async function reconcileUncertainAdmissions() {
    for (const admission of jobAdmissions) {
      if (!admission.uncertain) continue;
      let outcome;
      try { outcome = await store.reconcileGenerationWrite(admission.job.id); }
      catch { throw generationFailure('GENERATION_PERSISTENCE_UNAVAILABLE', '生成任务写入状态尚无法确认，请检查本地存储'); }
      const job = outcome?.job ?? store.state.jobs.find(item => item.id === admission.job.id);
      const committed = outcome ? outcome.committed : Boolean(job);
      if (committed && !job) throw generationFailure('GENERATION_PERSISTENCE_UNAVAILABLE', '生成任务写入状态尚无法确认，请检查本地存储');
      if (committed) {
        admission.published = true;
        const id = job.generation.identity?.clientRequestId;
        if (id !== undefined) identityJobs.set(id, job.id);
        fenceGeneration(job, job.generation.execution.epoch, next => {
          next.status = 'failed'; next.error = '生成任务保存曾中断，原请求已保留，不会自动重新生成'; next.finishedAt = new Date().toISOString();
        });
      } else await discardPrivateImages(privateInputs(admission.job));
      admission.uncertain = false;
      jobAdmissions.delete(admission);
      const id = admission.generation.identity?.clientRequestId;
      if (identityAdmissions.get(id) === admission) identityAdmissions.delete(id);
    }
  }
  async function reconcileGenerationFaults() {
    if (generationFaultReconciliation) return generationFaultReconciliation;
    const task = (async () => {
      await reconcileUncertainAdmissions();
      for (const [jobId, fault] of generationFaults) {
        if (fault.recoveryAdmission) {
          await reconcileRecoveryAdmission(jobId, fault.recoveryAdmission);
          continue;
        }
        if (store.pendingWrite) await store.reconcileGenerationWrite(jobId);
        await store.commitGenerationJob({ jobId, expectedEpoch: fault.epoch, mutate: fault.mutate });
        generationFaults.delete(jobId);
      }
    })();
    generationFaultReconciliation = task;
    try { await task; }
    finally { if (generationFaultReconciliation === task) generationFaultReconciliation = null; }
  }
  async function reconcileRecoveryAdmission(jobId, reservation) {
    const fault = reservation.fault;
    if (!fault) return { committed: false, job: store.state.jobs.find(item => item.id === jobId) };
    try {
      if (store.pendingWrite) await store.reconcileGenerationWrite(jobId);
    } catch {
      throw generationFailure('RECOVERY_PERSISTENCE_FAILED', '原任务恢复状态无法确认，请检查本地存储');
    }
    const current = store.state.jobs.find(item => item.id === jobId);
    const bindingHash = current?.generation?.binding?.bindingHash;
    const sameBinding = bindingHash === fault.bindingHash;
    const committed = sameBinding && current.generation.execution.epoch === fault.targetEpoch
      && current.generation.execution.action === fault.action && ['queued', 'running', 'cancelled'].includes(current.status);
    const notCommitted = sameBinding && current.generation.execution.epoch === fault.previousEpoch
      && ['failed', 'cancelled'].includes(current.status);
    if (!committed && !notCommitted) {
      throw generationFailure('RECOVERY_PERSISTENCE_FAILED', '原任务恢复状态无法确认，请检查本地存储');
    }
    reservation.fault = null;
    reservation.reconciled = true;
    if (generationFaults.get(jobId)?.recoveryAdmission === reservation) generationFaults.delete(jobId);
    if (recoveryAdmissions.get(jobId) === reservation) recoveryAdmissions.delete(jobId);
    if (committed && current.status === 'queued') {
      if (closed || reservation.cancelRequested) await cancelQueuedJob(current);
      else schedule();
    }
    return { committed, job: store.state.jobs.find(item => item.id === jobId) };
  }
  const recoveryCount = (job, outputs) => job.type === 'image-generate' ? job.generation?.intent?.[1]
    : mediaBatch(job) ? Math.min(maxMediaOutputs, Math.max(1, outputs?.length || 0)) : 1;
  function recoveryRemote(job, receipt) {
    return receipt?.remote;
  }
  function recoveryViewFor(job, receipt) {
    const expiry = receipt?.expiresAt ?? job.generation?.recovery?.expiresAt;
    const expired = typeof expiry === 'string' && Date.parse(expiry) <= Date.now();
    const outputs = Array.isArray(receipt?.outputs) ? receipt.outputs : [], count = recoveryCount(job, outputs);
    const outputReady = Number.isInteger(count) && outputs.length === count && outputs.every(item => item?.complete === true || item?.source !== undefined);
    const allSealed = Number.isInteger(count) && outputs.length === count && outputs.every(item => item?.complete === true);
    const remote = recoveryRemote(job, receipt), binding = job.generation?.binding;
    const cloudRemote = cloudMediaProviders.some(item => item.id === remote?.provider);
    const hasRemote = Boolean(remote && remote.model === binding?.fullModelEndpoint && remote.provider === binding?.provider
      && (['fal', 'compatible'].includes(remote.provider) || cloudRemote));
    const credentialsMatch = generationCredentialMatches(job.generation, runtimeSettings());
    const providerCanResume = hasRemote && (job.type !== 'image-generate' || remote.provider === 'fal' || cloudRemote)
      && (job.type !== 'voice' || remote.provider === 'fal');
    const terminal = ['failed', 'cancelled'].includes(job.status);
    const remoteFailed = ['failed', 'cancelled'].includes(remote?.status ?? job.remote?.status);
    const canResume = terminal && !expired && !remoteFailed && providerCanResume && credentialsMatch;
    const needsCompatibleAuth = outputs.some(item => item?.complete !== true && ['compatible-video', 'opendesign-video'].includes(item?.source?.kind));
    const canRetrySave = terminal && !expired && outputReady && (!needsCompatibleAuth || credentialsMatch);
    const credentialBlocked = !credentialsMatch && (providerCanResume || needsCompatibleAuth) && !allSealed;
    let reason;
    if (expired) reason = 'expired';
    else if (job.status === 'completed') reason = 'completed';
    else if (remoteFailed) reason = 'provider_failed';
    else if (allSealed) reason = 'local_output_available';
    else if (outputReady) reason = 'output_available';
    else if (hasRemote) reason = 'remote_interrupted';
    else if (job.generation?.submission?.phase === 'unknown') reason = 'submission_unknown';
    else if (job.errorCode === 'GENERATION_PERSISTENCE_UNAVAILABLE') reason = 'save_failed';
    else if (job.status === 'failed' && job.generation?.submission?.phase === 'accepted') reason = 'provider_failed';
    else reason = 'recovery_unavailable';
    return { ...(expiry ? { expiresAt: expiry } : {}), reason,
      ...(credentialBlocked ? { blockedReason: 'generation_credential_mismatch' } : {}),
      canResume: Boolean(canResume), canRetrySave: Boolean(canRetrySave) };
  }
  async function refreshRecoveryView(job, receipt) {
    if (!generationJob(job) || !job.generation?.binding) { recoveryViews.delete(job?.id); return null; }
    try {
      const value = receipt === undefined ? await recoveryFiles.read({ job }) : receipt;
      if (value) recoveryReceipts.set(job.id, value); else recoveryReceipts.delete(job.id);
      recoveryViews.set(job.id, recoveryViewFor(job, value));
      return value;
    } catch {
      recoveryReceipts.delete(job.id);
      recoveryViews.set(job.id, { reason: 'recovery_unavailable', canResume: false, canRetrySave: false });
      return null;
    }
  }
  async function commitRecoveryReceipt(jobId, epoch, receipt, check) {
    const job = store.state.jobs.find(item => item.id === jobId);
    if (!job) throw generationFailure('GENERATION_EXECUTION_STALE', '生成执行已失效');
    recoveryReceipts.set(jobId, receipt);
    recoveryViews.set(jobId, recoveryViewFor(job, receipt));
    try {
      await store.commitGenerationJob({ jobId, expectedEpoch: epoch, check, mutate: next => {
        next.generation.recovery = { receiptVersion: 1, checkpointSequence: receipt.checkpointSequence, expiresAt: receipt.expiresAt };
      } });
    } catch (error) {
      if (error.code === 'GENERATION_EXECUTION_STALE') throw error;
      throw generationFailure('GENERATION_PERSISTENCE_UNAVAILABLE', '生成执行保存失败，已停止后续处理');
    }
    recoveryViews.set(jobId, recoveryViewFor(job, receipt));
  }
  function recoveryPort(jobId, epoch, signal) {
    const current = () => store.state.jobs.find(item => item.id === jobId);
    const check = () => {
      signal.throwIfAborted();
      const job = current();
      if (!job || job.generation?.execution?.epoch !== epoch || generationFaults.has(jobId)) throw generationFailure('GENERATION_EXECUTION_STALE', '生成执行已失效');
    };
    return {
      async checkpoint(event) {
        check();
        let normalized = event;
        if (event?.kind === 'output_sources') {
          const count = recoveryCount(current(), event.outputs);
          if (!Array.isArray(event.outputs) || event.outputs.length === 0 || !Number.isInteger(count) || event.outputs.length > count) {
            throw generationFailure('INVALID_RECOVERY_RECEIPT', '恢复候选回执无效');
          }
          const outputs = Array.from({ length: count }, (_, index) => ({ index }));
          const seen = new Set();
          for (const item of event.outputs) {
            if (!item || typeof item !== 'object' || Array.isArray(item)
              || Object.keys(item).some(key => !['index', 'source'].includes(key))
              || !Number.isInteger(item.index) || item.index < 0 || item.index >= count || seen.has(item.index)) {
              throw generationFailure('INVALID_RECOVERY_RECEIPT', '恢复候选回执无效');
            }
            seen.add(item.index);
            if (item.source !== undefined) outputs[item.index].source = item.source;
          }
          normalized = { kind: 'output_sources', outputs };
        }
        const receipt = await recoveryFiles.checkpoint({ job: current(), epoch, event: normalized, check });
        await commitRecoveryReceipt(jobId, epoch, receipt, check);
      },
      output: {
        async allocate({ index }) { check(); return recoveryFiles.allocateOutput({ job: current(), epoch, index, check }); },
        async seal({ token, bytes, sha256, mime, media }) {
          check();
          const receipt = await recoveryFiles.sealOutput({ job: current(), epoch, token, bytes, sha256, mime, media, check });
          await commitRecoveryReceipt(jobId, epoch, receipt, check);
        },
        async discardPartial({ token }) {
          const job = current(); if (!job) return;
          await recoveryFiles.discardPartial({ job, epoch, token });
          await refreshRecoveryView(job);
        },
      },
    };
  }
  async function recoveryAdapterReceipt(job, receipt) {
    if (!receipt) throw generationFailure('RECOVERY_UNAVAILABLE', '原任务当前没有可用的恢复材料');
    const owner = join(directory, 'generation-recovery', job.id);
    return { ...receipt, outputs: receipt.outputs.map(output => output.complete && output.relativeStageName
      ? { ...output, path: join(owner, output.relativeStageName) } : { ...output }) };
  }
  async function runBoundGeneration(job, signal, epoch, action = 'generate') {
    let receipt;
    if (action === 'retry_save') {
      receipt = await recoveryFiles.read({ job });
      if (!receipt) throw generationFailure('RECOVERY_UNAVAILABLE', '原任务当前没有可用的恢复材料');
      receipt = await recoveryAdapterReceipt(job, receipt);
    }
    const localRetry = action === 'retry_save' && receipt?.outputs?.length > 0
      && receipt.outputs.every(output => output.complete === true || output.source?.kind === 'url');
    const { params, settings } = generationExecutionRequest(job.generation, runtimeSettings(), job.params.references,
      { allowCredentialMismatch: localRetry });
    const check = () => {
      signal.throwIfAborted();
      if (generationFaults.has(job.id) || job.generation.execution.epoch !== epoch) throw generationFailure('GENERATION_EXECUTION_STALE', '生成执行已失效');
    };
    const requestFor = supplied => async (url, options = {}) => {
      check();
      const binding = job.generation.binding;
      const authenticated = new Headers(options.headers).has('authorization');
      const originalService = String(url) === binding.base || String(url).startsWith(binding.base + '/');
      if ((authenticated || originalService) && !generationCredentialMatches(job.generation, runtimeSettings())) throw generationFailure('GENERATION_CREDENTIAL_MISMATCH', '原生成服务设置已变化或密钥已变化');
      return (supplied || fetch)(url, options);
    };
    const falOptions = { ...falGenerationOptions, request: requestFor(falGenerationOptions.request) };
    const onRemote = async remote => {
      check();
      if (typeof remote?.id !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(remote.id)
        || Object.keys(SECRET_SETTINGS).some(key => typeof settings[key] === 'string' && settings[key].trim() && remote.id.includes(settings[key].trim()))) throw generationFailure('INVALID_GENERATION_RESPONSE', '生成服务未返回有效任务标识');
      try {
        await store.commitGenerationJob({ jobId: job.id, expectedEpoch: epoch, check, mutate: next => {
          next.remote = safeGenerationRemote(remote);
          next.generation.submission.phase = 'accepted';
          next.progress = Math.max(next.progress || 0, Math.min(0.95, remote.progress / 100));
          next.stage = `${job.type === 'audio-generate' ? '云端音频' : job.type === 'voice' ? '云端配音' : job.type === 'video-generate' ? '视频生成' : '图像生成'}：${remote.status}`;
        } });
      } catch (error) {
        if (error.code === 'GENERATION_EXECUTION_STALE' || signal.aborted) throw error;
        throw generationFailure('GENERATION_PERSISTENCE_UNAVAILABLE', '生成执行保存失败，已停止后续处理');
      }
    };
    check();
    const port = recoveryPort(job.id, epoch, signal);
    const audio = async options => generateAudioCandidate({ params, settings, signal, falOptions, onRemote, port,
      outputDir: await jobOutput(job, 'audio-generation'), ...options });
    if (action === 'resume') {
      const durable = await recoveryFiles.read({ job });
      const remote = recoveryRemote(job, durable);
      if (!remote) throw generationFailure('RECOVERY_UNAVAILABLE', '原任务当前没有可用的恢复材料');
      await port.checkpoint({ kind: 'remote', remote });
      if (job.type === 'audio-generate') return audio({ remote });
      if (job.type === 'image-generate') return resumeImageCandidates({ params, settings, signal, outputDir: await jobOutput(job, 'images'),
        request: requestFor(), falOptions, onRemote, port, remote });
      if (job.type === 'video-generate') return resumeVideoCandidate({ ...videoGenerationOptions, params, settings, signal,
        outputDir: await jobOutput(job, 'video-generation'), request: requestFor(videoGenerationOptions.request), falOptions, onRemote, port, remote });
      return resumeVoiceCandidate({ params, settings, signal, outputDir: await jobOutput(job, 'voice-generation'), falOptions, onRemote, port, remote });
    }
    if (action === 'retry_save') {
      if (job.type === 'audio-generate') return audio({ receipt });
      if (job.type === 'image-generate') return retrySaveImageCandidates({ params, settings, signal, outputDir: await jobOutput(job, 'images'),
        request: requestFor(), falOptions, port, receipt });
      if (job.type === 'video-generate') return retrySaveVideoCandidate({ ...videoGenerationOptions, params, settings, signal,
        outputDir: await jobOutput(job, 'video-generation'), request: requestFor(videoGenerationOptions.request), falOptions, port, receipt });
      return retrySaveVoiceCandidate({ params, settings, signal, outputDir: await jobOutput(job, 'voice-generation'), falOptions, port, receipt });
    }
    if (job.type === 'audio-generate') return audio();
    if (job.type === 'image-generate') return generateImageCandidates({ params, settings, signal, outputDir: await jobOutput(job, 'images'),
      privateInputs: privateInputs(job), request: requestFor(), falOptions, onRemote, port, idempotencyKey: job.id });
    if (job.type === 'video-generate') return generateVideoCandidate({ ...videoGenerationOptions, params, settings, signal,
      outputDir: await jobOutput(job, 'video-generation'), privateInputs: privateInputs(job), request: requestFor(videoGenerationOptions.request), falOptions, onRemote, port, idempotencyKey: job.id });
    return generateVoiceCandidate({ params, settings, signal, outputDir: await jobOutput(job, 'voice-generation'), falOptions, onRemote, port });
  }
  async function executeGeneration(job) {
    const epoch = job.generation.execution.epoch, controller = new AbortController();
    const action = job.generation.execution.action || 'generate';
    controllers.set(job.id, controller);
    const checkEpoch = () => {
      if (store.state.jobs.find(item => item.id === job.id)?.generation?.execution?.epoch !== epoch) throw generationFailure('GENERATION_EXECUTION_STALE', '生成执行已失效');
    };
    const check = () => { controller.signal.throwIfAborted(); checkEpoch(); };
    let result, status = 'completed', failure, errorCode, terminalCommitted = false;
    const terminal = next => {
      next.status = status;
      next.finishedAt = new Date().toISOString();
      const attempts = next.generation.attempts ||= [];
      let attempt = attempts.find(item => item.epoch === epoch);
      if (!attempt) {
        attempt = { action, epoch, startedAt: next.generation.execution.startedAt || next.generation.execution.queuedAt || next.startedAt || next.createdAt };
        attempts.push(attempt);
      }
      Object.assign(attempt, { finishedAt: next.finishedAt, status, ...(errorCode ? { errorCode } : {}) });
      if (attempts.length > 16) attempts.splice(0, attempts.length - 16);
      if (status === 'completed') { next.result = result; next.progress = 1; delete next.error; delete next.errorCode; }
      else {
        delete next.result; next.error = failure;
        if (errorCode) next.errorCode = errorCode; else delete next.errorCode;
        next.generation.firstFailure ??= { code: errorCode || 'GENERATION_FAILED', message: failure, at: next.finishedAt };
      }
      if (next.generation.submission.phase === 'submit_started') next.generation.submission.phase = 'unknown';
    };
    let dispatchCommitFailed = false;
    try {
      try {
        await store.commitGenerationJob({ jobId: job.id, expectedEpoch: epoch, check, mutate: next => {
          next.status = 'running';
          next.startedAt = new Date().toISOString();
          next.generation.execution.startedAt = next.startedAt;
          if (next.type === 'video-generate') next.videoOutputDir = join(next.generation.binding.outputDirectory, 'video-generation');
          if (next.type === 'voice') next.voiceOutputDir = join(next.generation.binding.outputDirectory, 'voice-generation');
        } });
        controller.signal.throwIfAborted();
        if (action === 'generate') {
          // Conservative durable marker before adapter preflight. Even a crash
          // before actual network transmission never permits an automatic resend.
          await store.commitGenerationJob({ jobId: job.id, expectedEpoch: epoch, check, mutate: next => {
            if (next.generation.submission.phase !== 'not_sent') throw generationFailure('GENERATION_ALREADY_SUBMITTED', '原生成请求不会重复发送');
            next.generation.submission.phase = 'submit_started';
          } });
        }
      } catch (error) {
        dispatchCommitFailed = !controller.signal.aborted;
        throw error;
      }
      result = await runBoundGeneration(job, controller.signal, epoch, action);
      controller.signal.throwIfAborted();
    } catch (error) {
      status = controller.signal.aborted ? 'cancelled' : 'failed';
      errorCode = dispatchCommitFailed || error.code === 'GENERATION_PERSISTENCE_UNAVAILABLE' ? 'GENERATION_PERSISTENCE_UNAVAILABLE' : error.code;
      failure = errorCode === 'GENERATION_PERSISTENCE_UNAVAILABLE' ? '生成执行保存失败，已停止后续处理' : generationError(error, store.state.settings);
    } finally {
      try {
        // A local Store fault never exposes an uncommitted terminal record or
        // destroys its private evidence. An unrelated save cannot publish it.
        if (errorCode === 'GENERATION_PERSISTENCE_UNAVAILABLE') { fenceGeneration(job, epoch, terminal); return; }
        try { await discardJobInputs(job); }
        catch { if (status === 'completed') status = 'failed'; failure = '私有输入清理失败'; }
        if (controller.signal.aborted) { status = 'cancelled'; failure = generationError(controller.signal.reason); }
        if (status !== 'completed') await discardGenerationOutputs(job, result).catch(() => {});
        try {
          await store.commitGenerationJob({ jobId: job.id, expectedEpoch: epoch, mutate: terminal,
            check: status === 'completed' ? check : checkEpoch });
          terminalCommitted = true;
        } catch (error) {
          if (error.code === 'GENERATION_EXECUTION_STALE') return;
          if (controller.signal.aborted && error.writeOutcome !== 'unknown') {
            // Cancellation observed before rename wins. Remove only this job's
            // unpublished candidates before saving the cancelled transition.
            status = 'cancelled'; failure = generationError(controller.signal.reason); errorCode = undefined;
            try {
              await discardGenerationOutputs(job, result);
              await store.commitGenerationJob({ jobId: job.id, expectedEpoch: epoch, mutate: terminal, check: checkEpoch });
              terminalCommitted = true;
            } catch (cancelError) {
              if (cancelError.code !== 'GENERATION_EXECUTION_STALE') fenceGeneration(job, epoch, terminal);
            }
          } else fenceGeneration(job, epoch, terminal);
        }
        if (terminalCommitted) {
          const current = store.state.jobs.find(item => item.id === job.id);
          if (status === 'completed') {
            await recoveryFiles.removeOwned({ job: current, reason: 'completed', preservePublished: true }).catch(() => {});
            recoveryViews.delete(job.id); recoveryReceipts.delete(job.id);
          } else if (status === 'cancelled') {
            await recoveryFiles.removeOwned({ job: current, reason: 'cancel', preservePublished: true }).catch(() => {});
            await refreshRecoveryView(current);
          } else await refreshRecoveryView(current);
          await recoveryFiles.prune({ jobs: store.state.jobs, activeJobIds: new Set(controllers.keys()), entryBudget: 128 }).catch(() => {});
        }
      } finally { controllers.delete(job.id); }
    }
  }
  async function pump() {
    if (pumping || closed) return;
    pumping = true;
    try {
      let job;
      while (!closed && (job = store.state.jobs.findLast(item => item.status === 'queued' && !queuedCancellations.has(item.id) && !generationFaults.has(item.id)))) {
        if (job.generation) {
          const execution = executeGeneration(job); jobExecutions.set(job.id, execution);
          try { await execution; } finally { jobExecutions.delete(job.id); }
          continue;
        }
        const controller = new AbortController();
        controllers.set(job.id, controller);
        job.status = 'running'; job.startedAt = new Date().toISOString();
        await store.save();
        let result, status = 'completed', failure;
        try {
          result = await runJob(job, controller.signal);
          controller.signal.throwIfAborted();
        } catch (error) {
          status = controller.signal.aborted ? 'cancelled' : 'failed';
          failure = error.message;
        } finally {
          try { await discardJobInputs(job); }
          catch (error) { failure = `${failure ? failure + '；' : ''}私有输入清理失败：${error.message}`; if (status === 'completed') status = 'failed'; }
          if (controller.signal.aborted && status === 'completed') { status = 'cancelled'; failure = controller.signal.reason?.message || '任务已取消'; }
          if (status !== 'completed' && job.type === 'video-generate') {
            try { await discardVideoGeneration(job); }
            catch (cleanup) { failure += `；视频文件清理失败：${cleanup.message}`; }
          }
          if (status !== 'completed' && job.type === 'voice' && job.params.provider === 'fal') {
            try { await discardVoiceCandidate(job); }
            catch (cleanup) { failure += `；配音文件清理失败：${cleanup.message}`; }
          }
          // Terminal state is visible only after the input group is discarded.
          // Until then the running job still reserves its queue slot.
          if (status === 'completed') { job.result = result; job.progress = 1; }
          if (failure) job.error = failure;
          job.status = status;
          job.finishedAt = new Date().toISOString();
          controllers.delete(job.id);
          await store.save();
        }
      }
    } finally { pumping = false; }
  }
  function schedule() {
    if (pumping || scheduled || closed) return;
    scheduled = true;
    pumpTask = new Promise((done) => queueMicrotask(done)).then(() => {
      scheduled = false;
      return pump();
    }).catch((error) => { console.error('EAC queue:', error.message); });
  }
  // Session-scoped composer state: mode/template/kind selections are persisted per session so
  // the host can assemble design context for the correct conversation without cross-session leaks.
  const composerModes = new Set(['normal', 'edit', 'design']);
  const composerKinds = new Set(['website', 'deck', 'document', 'image', 'motion', 'prompt', 'example']);
  function composerKey(sessionId) {
    const key = sessionId === undefined || sessionId === null || sessionId === '' ? null : String(sessionId).slice(0, 200);
    if (!key) throw new Error('请提供会话 ID');
    return key;
  }
  function composerView(record) {
    if (!record) return { sessionId: null, mode: 'normal', kind: null, templateId: null, designSystemId: null, updatedAt: null };
    return structuredClone(record);
  }
  async function composerUpdate(args = {}) {
    const sessionId = composerKey(args.sessionId);
    if (!composerModes.has(args.mode)) throw new Error('创作模式必须是 normal、edit 或 design');
    if (args.kind !== undefined && args.kind !== null && !composerKinds.has(args.kind)) throw new Error('无效的创作类型');
    const templateId = args.templateId || null;
    const designSystemId = args.designSystemId || null;
    for (const id of [templateId, designSystemId]) {
      if (id !== null && (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id))) throw new Error('模板或设计体系 ID 无效');
    }
    const record = { sessionId, mode: args.mode, kind: args.kind ?? null, templateId, designSystemId, updatedAt: new Date().toISOString() };
    store.state.composer ??= {};
    store.state.composer[sessionId] = record;
    await store.save();
    return structuredClone(record);
  }
  function composerGet(sessionId) {
    const key = composerKey(sessionId);
    return composerView(store.state.composer?.[key]);
  }
  async function library() {
    const { openDesignTemplates, designSystems, creationModes, libraryStats, libraryProvenance,
      librarySkills, libraryPrompts, libraryAtoms, libraryScenarios } = await loadLibrary();
    const odTemplates = openDesignTemplates.map(libraryCatalogEntry);
    return {
      templates: [...getTemplates().map(item => ({ ...item, kind: 'motion' })), ...odTemplates],
      designSystems, creationModes, skills: [...librarySkills, ...motionSkills()], prompts: libraryPrompts,
      atoms: libraryAtoms, scenarios: libraryScenarios, stats: libraryStats,
      provenance: libraryProvenance,
      sourceLibraries: { 'video-shotcraft': shotcraftLibraryInfo() },
    };
  }
  async function templateMaterial(id) {
    const template = await resolveTemplate(id);
    const shotcraft = await readShotcraftLibraryItem({ kind: 'template', id });
    if (shotcraft) return { ...template, ...shotcraft, name: template.name };
    const motion = await readMotionLibraryItem({ kind: 'template', id });
    if (motion) return { ...template, ...motion, name: template.name };
    if (id.startsWith('od-')) {
      const { readLibraryItem } = await loadLibrary();
      const item = await readLibraryItem({ kind: 'template', id });
      if (!item) throw new Error('模板条目不存在');
      return { ...template, ...item, name: template.name };
    }
    return { ...template, kind: 'motion' };
  }
  const templateContext = { store: designStore, root: ROOT, readCatalog: templateMaterial };
  const templateTasks = new Set();
  function templateTask(run) {
    const task = run();
    templateTasks.add(task);
    task.finally(() => templateTasks.delete(task)).catch(() => {});
    return task;
  }
  function lookupIdentity(id) {
    const jobId = identityJobs.get(id);
    return jobId && store.state.jobs.find(job => job.id === jobId);
  }
  function activeWork() {
    return store.state.jobs.filter(job => ['queued', 'running'].includes(job.status)).length
      + [...jobAdmissions].filter(admission => !admission.published).length
      + recoveryAdmissions.size;
  }
  function checkNewWork() {
    if (closed) throw generationFailure('ENGINE_CLOSED', 'EAC 服务已关闭');
    if (typeof maintenanceMode === 'function' ? maintenanceMode() : maintenanceMode) throw generationFailure('MAINTENANCE_BUSY', '插件正在更新或重载，完成维护后才能提交制作任务');
    if (activeWork() >= 30) throw generationFailure('QUEUE_FULL', '任务队列已满');
  }
  function submitJob(args) {
    try {
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw generationFailure('INVALID_ARGS', '任务参数无效');
      const input = structuredClone(args);
      if (Object.keys(input).some(key => !['projectId', 'type', 'params', 'clientRequestId'].includes(key))) throw generationFailure('INVALID_ARGS', '任务参数无效');
      const id = normalizeClientRequestId(input.clientRequestId);
      if (id !== undefined) input.clientRequestId = id;
      // Identity reads precede configuration, capacity, maintenance and close.
      const reserved = id === undefined ? null : identityAdmissions.get(id);
      if (reserved) {
        replayGenerationRequest(input, reserved.generation);
        if (reserved.uncertain) return reconcileGenerationFaults().then(() => submitJob(input));
        return reserved.task.then(publicJob);
      }
      const original = id === undefined ? null : lookupIdentity(id);
      if (original) { replayGenerationRequest(input, original.generation); return Promise.resolve(publicJob(original)); }
      if (id !== undefined && !generationJob(input)) throw generationFailure('INVALID_ARGS', '此任务类型不支持请求标识');
      checkNewWork();
      if (generationJob(input)) return submitGeneration(input, id).then(publicJob);
      const admission = { controller: new AbortController(), published: false };
      jobAdmissions.add(admission);
      admission.task = admitJob(input, admission).finally(() => { jobAdmissions.delete(admission); });
      return admission.task.then(publicJob);
    } catch (error) { return Promise.reject(error); }
  }
  function submitGeneration(input, clientRequestId) {
    const project = input.type === 'image-generate' ? designStore.project(input.projectId) : store.project(input.projectId);
    if (input.type === 'image-generate' && project.kind !== 'motion') throw generationFailure('INVALID_ARGS', '请选择动效设计项目');
    const settings = runtimeSettings();
    const normalized = normalizeGenerationRequest(input, settings);
    const job = { id: randomUUID(), projectId: input.projectId, type: input.type, status: 'queued', progress: 0, createdAt: new Date().toISOString() };
    const outputDirectory = join(resolve(settings.outputRoot), project.id, job.id);
    const generation = bindGenerationRequest({ jobId: job.id, type: job.type, projectId: project.id, normalized, settings, outputDirectory, clientRequestId });
    const admission = { controller: new AbortController(), published: false, generation, job };
    // This reservation is installed synchronously, before staging or filesystem I/O.
    jobAdmissions.add(admission);
    if (clientRequestId !== undefined) identityAdmissions.set(clientRequestId, admission);
    admission.task = admitGeneration(job, normalized, settings, clientRequestId, admission).finally(() => {
      if (!admission.uncertain) {
        jobAdmissions.delete(admission);
        if (identityAdmissions.get(clientRequestId) === admission) identityAdmissions.delete(clientRequestId);
      }
    });
    return admission.task;
  }
  async function generationOutputDirectory(job, root) {
    root = resolve(root);
    await mkdir(root, { recursive: true });
    const canonicalRoot = await realpath(root);
    const expected = join(canonicalRoot, job.projectId, job.id);
    await mkdir(expected, { recursive: true });
    const canonical = await realpath(expected);
    const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
    if (!same(canonical, expected) || !childOf(canonicalRoot, canonical) || childOf(imageInputsRoot, canonical)) throw generationFailure('INVALID_ARGS', '生成输出目录无效');
    return canonical;
  }
  async function admitGeneration(job, normalized, settings, clientRequestId, admission) {
    const sources = normalized.params.referenceImages;
    let stagingStarted = false, saving = false;
    const check = () => {
      if (closed || admission.controller.signal.aborted) throw generationFailure('ENGINE_CLOSED', 'EAC 服务已关闭');
      if (typeof maintenanceMode === 'function' ? maintenanceMode() : maintenanceMode) throw generationFailure('MAINTENANCE_BUSY', '插件正在维护，完成后才能提交任务');
      if (activeWork() > 30) throw generationFailure('QUEUE_FULL', '任务队列已满');
      const project = job.type === 'image-generate' ? designStore.project(job.projectId) : store.project(job.projectId);
      if (job.type === 'image-generate' && project.kind !== 'motion') throw generationFailure('INVALID_ARGS', '请选择动效设计项目');
      if (!generationCredentialMatches(admission.generation, runtimeSettings())) throw generationFailure('GENERATION_CREDENTIAL_MISMATCH', '原生成服务设置已变化或密钥已变化');
    };
    try {
      await reconcileGenerationFaults();
      const { referenceImages, credentialId, ...safeParams } = normalized.params;
      job.params = structuredClone(safeParams);
      if (sources !== undefined) {
        stagingStarted = true;
        job.params.references = await stagePrivateImageInputs({ ...privateInputs(job), sources, signal: admission.controller.signal,
          ...(job.type === 'video-generate' ? { policy: firstFrameImagePolicy } : {}) });
      }
      check();
      const outputDirectory = await generationOutputDirectory(job, settings.outputRoot);
      if (job.type === 'audio-generate') job.audioOutputDir = join(outputDirectory, 'audio-generation');
      job.generation = bindGenerationRequest({ jobId: job.id, type: job.type, projectId: job.projectId,
        normalized, settings, outputDirectory, clientRequestId });
      saving = true;
      const admitted = await store.commitGenerationAdmission({ candidateJob: job, check });
      admission.published = admitted.id === job.id;
      if (clientRequestId !== undefined) identityJobs.set(clientRequestId, admitted.id);
      // Closing after replacement retains the accepted identity and transitions
      // its lifecycle normally. There is no write-old-state compensation.
      if (closed) await cancelQueuedJob(admitted);
      else schedule();
      return admitted;
    } catch (error) {
      if (error.writeOutcome === 'unknown') admission.uncertain = true;
      if ((saving && !error.code) || ['EACCES', 'EPERM', 'EEXIST', 'EISDIR', 'ENOSPC', 'EIO'].includes(error.code)) {
        throw generationFailure('GENERATION_PERSISTENCE_UNAVAILABLE', '生成任务无法保存，请检查本地存储后通过原请求标识查询');
      }
      if (!error.code) throw generationFailure('INVALID_ARGS', generationError(error, settings));
      throw error;
    } finally {
      if (stagingStarted && !admission.published && !admission.uncertain) await discardPrivateImages(privateInputs(job));
    }
  }
  async function admitJob(args, admission) {
    if (typeof maintenanceMode === 'function' ? maintenanceMode() : maintenanceMode) throw new Error('插件正在更新或重载，完成维护后才能提交制作任务');
    if (!jobTypes.has(args.type)) throw new Error('未知任务类型');
    const savedTemplate = args.type === 'render-template' && args.params?.artifactId !== undefined;
    const project = savedTemplate || ['render-motion', 'image-generate'].includes(args.type) ? designStore.project(args.projectId) : store.project(args.projectId);
    if (args.type === 'image-generate') {
      if (project.kind !== 'motion') throw new Error('请选择动效设计项目');
      args = { ...args, params: prepareImageGeneration(args.params, runtimeSettings()) };
    }
    if (args.type === 'video-generate') args = { ...args, params: prepareVideoGeneration(args.params, runtimeSettings()) };
    if (args.type === 'voice') {
      if (args.params?.provider !== undefined && !['local', 'fal'].includes(args.params.provider)) throw new Error('配音服务须为 local 或 fal');
      if (args.params?.provider === 'fal') args = { ...args, params: prepareCloudVoice(args.params, runtimeSettings()) };
    }
    if (args.type === 'timeline-media') {
      const asset = project.assets.find(item => item.id === args.params?.assetId);
      if (!asset) throw new Error('请选择项目内素材');
      const { timelineMediaIdentity } = await import('./media/timeline-media.mjs');
      const identity = await timelineMediaIdentity(asset);
      const pending = store.state.jobs.find(item => item.projectId === project.id && item.type === 'timeline-media' && item.params.assetId === asset.id && item.params.sourceIdentity === identity && ['queued', 'running'].includes(item.status));
      if (pending) return structuredClone(pending);
      args = { ...args, params: { assetId: asset.id, sourceIdentity: identity } };
    }
    if (savedTemplate) {
      if (project.kind !== 'motion') throw new Error('请选择动效设计项目');
      if (!Number.isInteger(args.params.revision) || args.params.revision < 1) throw new Error('导出必须指定已保存的源码修订号');
      if (![args.params.width, args.params.height].every(value => Number.isInteger(value) && value >= 16 && value <= 4096)) throw new Error('源码动效画幅宽高必须为 16 至 4096 的整数');
      const source = await designStore.readContent(args.params.artifactId, args.params.revision);
      if (source.projectId !== project.id) throw new Error('源码文件不属于此设计项目');
      if (source.kind !== 'html') throw new Error('源码动效导出需要 HTML 文件');
    }
    if (args.type === 'render-motion') {
      if (project.kind !== 'motion') throw new Error('请选择动效设计项目');
      if (!Number.isInteger(args.params?.revision) || args.params.revision < 1) throw new Error('导出必须指定已保存的动效修订号');
      const source = await designStore.readContent(args.params.artifactId, args.params.revision);
      if (source.projectId !== project.id) throw new Error('动效文件不属于此设计项目');
      motionFromHtml(source.content, { canonical: true });
    }
    if (args.type === 'render') {
      requireProductionTimeline(project);
      if (args.params?.revision !== undefined && (!Number.isInteger(args.params.revision) || args.params.revision !== project.revision)) {
        throw new Error('时间线修订已变化，请保存并刷新后导出');
      }
    }
    if (args.type === 'produce' && project.production) throw new Error('分镜项目请按已确认的方案生成时间线，再分别提交旁白、配乐与渲染任务');
    if (savedTemplate && (closed || (typeof maintenanceMode === 'function' ? maintenanceMode() : maintenanceMode))) throw new Error('EAC 服务已关闭或正在维护');
    const job = { id: randomUUID(), projectId: args.projectId, type: args.type, params: structuredClone(args.params || {}), status: 'queued', progress: 0, createdAt: new Date().toISOString() };
    if (['compose', 'produce', 'stock-download'].includes(job.type)) job.musicSelectionRevision = musicSelection(project);
    const sources = ['image-generate', 'video-generate'].includes(job.type) ? job.params.referenceImages : undefined;
    if (['image-generate', 'video-generate'].includes(job.type)) delete job.params.referenceImages;
    let staged = false;
    const check = () => {
      if (closed || admission.controller.signal.aborted || (typeof maintenanceMode === 'function' ? maintenanceMode() : maintenanceMode)) throw new Error('EAC 服务已关闭或正在维护，请稍后重新提交');
      const active = store.state.jobs.filter(item => ['queued', 'running'].includes(item.status)).length;
      if (active + [...jobAdmissions].filter(record => !record.published).length > 30) throw new Error('任务队列已满');
      if (['image-generate', 'video-generate'].includes(job.type)) {
        const prepare = job.type === 'image-generate' ? prepareImageGeneration : prepareVideoGeneration;
        if (prepare(job.params, runtimeSettings(), { internal: true }).credentialId !== job.params.credentialId) throw new Error('生成服务设置已变化，请重新提交任务');
      }
    };
    try {
      if (sources !== undefined) {
        job.params.references = await stagePrivateImageInputs({ ...privateInputs(job), sources, signal: admission.controller.signal,
          ...(job.type === 'video-generate' ? { policy: firstFrameImagePolicy } : {}) });
        staged = true;
      }
      check();
      // Keep a new job private until its queued Store write succeeds, so another
      // scheduled pump cannot run work whose admission has not been persisted.
      const admitted = await store.enqueue(async () => {
        check();
        if (job.type === 'timeline-media') {
          const pending = store.state.jobs.find(item => item.projectId === job.projectId && item.type === job.type && item.params.assetId === job.params.assetId && item.params.sourceIdentity === job.params.sourceIdentity && ['queued', 'running'].includes(item.status));
          if (pending) return pending;
        }
        await store.writeState({ ...store.state, jobs: [job, ...store.state.jobs] });
        store.state.jobs.unshift(job);
        admission.published = true;
        return job;
      });
      schedule();
      return admitted;
    } finally {
      if (staged && !admission.published) await discardJobInputs(job);
    }
  }
  async function updateTimeline(args, reviewCommit, validateOnly = false) {
    if (!Array.isArray(args.clips) || args.clips.length > 128 || !Number.isInteger(args.revision)) throw new Error('请提供最多 128 个 clips 与当前 revision');
    const project = store.project(args.projectId);
    if (project.revision !== args.revision) throw new Error('项目已被其他操作修改，请刷新后重试');
    const clipIds = new Set();
    for (const clip of args.clips) {
      if (!clip || typeof clip !== 'object' || Array.isArray(clip)) throw new Error('片段必须是对象');
      if (clip.id !== undefined) {
        if (typeof clip.id !== 'string' || !clip.id.trim() || clipIds.has(clip.id)) throw new Error('片段 ID 必须是非空且唯一的字符串');
        clipIds.add(clip.id);
      }
      if (clip.track !== undefined && !Number.isInteger(clip.track)) throw new Error('轨道 track 必须是整数');
      validateClipMotion(clip.motion);
      if (clip.windows !== undefined && clip.windows !== null) validateWindows(clip.windows);
    }
    if (args.clips.some((clip) => clip.grading !== undefined || clip.windows !== undefined) || args.look !== undefined) {
      const { normalizeGrading } = await import('./media/grading.mjs');
      const checkGrading = (value, label) => {
        try { normalizeGrading(value ?? null); } catch (error) { throw new Error(`${label}无效：${error.message}`); }
      };
      for (const [index, clip] of args.clips.entries()) {
        if (clip.grading !== undefined) checkGrading(clip.grading, `片段 ${index} 调色参数`);
        (clip.windows ?? []).forEach((win, windowIndex) => checkGrading(win.grading, `片段 ${index} 蒙版 ${windowIndex} `));
      }
      if (args.look !== undefined) checkGrading(args.look, '项目 look ');
    }
    const validatedLuts = new Map();
    for (const clip of args.clips) {
      for (const key of ['inputLut', 'lut']) {
        if (clip[key] === undefined || clip[key] === null || clip[key] === '') continue;
        if (typeof clip[key] !== 'string') throw new Error(`${key} LUT 必须是本地 .cube 文件路径`);
        if (!validatedLuts.has(clip[key])) {
          const { validateCubeFile } = await import('./color-workflow.mjs');
          validatedLuts.set(clip[key], await validateCubeFile(clip[key]));
        }
      }
    }
    const clips = args.clips.map((clip) => {
      const asset = project.assets.find((a) => a.path === clip.path || a.id === clip.assetId);
      if (!asset) throw new Error('时间线只能引用项目内素材');
      const pip = validateClipPip(clip.pip, asset.kind);
      const duration = finite(clip.duration, undefined, 0.01, 3600);
      const sourceIn = finite(clip.sourceIn, 0, 0, 3600);
      const speed = clip.speed === undefined || clip.speed === null ? 1 : finite(clip.speed, 1, 0.25, 4);
      if (asset.kind !== 'image' && duration * speed + sourceIn > asset.duration + 0.1) throw new Error('片段超出源素材时长（按变速后的源消耗计算）');
      return { ...clip, id: clip.id || randomUUID(), assetId: asset.id, path: asset.path, kind: asset.kind,
        duration, sourceIn, speed, ...(pip && { pip }),
        ...(validatedLuts.has(clip.inputLut) ? { inputLut: validatedLuts.get(clip.inputLut).path } : {}),
        ...(validatedLuts.has(clip.lut) ? { lut: validatedLuts.get(clip.lut).path } : {}),
        start: finite(clip.start, 0, 0, 3600), volume: finite(clip.volume, 1, 0, 4), track: finite(clip.track, 0, 0, 100) };
    });
    if (args.captions !== undefined || args.subtitleStyle !== undefined) {
      const { createCaptionScript } = await import('./media/captions.mjs');
      createCaptionScript({ captions: args.captions ?? project.captions ?? [], subtitleStyle: args.subtitleStyle ?? project.subtitleStyle,
        width: project.width, height: project.height, duration: Math.max(0, ...clips.map((c) => c.start + c.duration)) });
    }
    let musicPath;
    let musicAsset;
    if (args.musicPath !== undefined && args.musicPath !== null && args.musicPath !== '') {
      if (typeof args.musicPath !== 'string') throw new Error('musicPath 必须是本地音频文件路径');
      musicPath = await realpath(resolve(args.musicPath));
      const probe = await (await getMedia()).probeMedia(musicPath);
      if (!(probe.streams || []).some((stream) => stream.codec_type === 'audio')) throw new Error('配乐文件没有音频流');
      musicAsset = { id: randomUUID(), path: musicPath, name: basename(musicPath), kind: 'audio',
        duration: Number(probe.format?.duration || 0), probe, importedAt: new Date().toISOString() };
    }
    if (validateOnly) return { clips, captions: structuredClone(args.captions ?? project.captions ?? []),
      subtitleStyle: structuredClone(args.subtitleStyle ?? project.subtitleStyle), look: structuredClone(args.look === undefined ? project.look ?? null : args.look) };
    return store.updateProject(args.projectId, (p) => {
      p.history.push({ revision: p.revision, clips: p.clips, beatSheet: p.beatSheet, at: new Date().toISOString() });
      p.clips = clips;
      if (args.captions !== undefined) {
        p.captions = structuredClone(args.captions);
        delete p.captionSource;
      }
      if (args.subtitleStyle) p.subtitleStyle = structuredClone(args.subtitleStyle);
      if (args.look !== undefined) p.look = structuredClone(args.look ?? null);
      if (args.musicStart !== undefined) p.musicStart = finite(args.musicStart, 0, 0, 3600);
      if (args.fadeIn !== undefined) p.fadeIn = finite(args.fadeIn, 0, 0, 5);
      if (args.fadeOut !== undefined) p.fadeOut = finite(args.fadeOut, 0, 0, 5);
      if (args.sharpen !== undefined) p.sharpen = finite(args.sharpen, 0, 0, 2);
      if (args.vignette !== undefined) p.vignette = finite(args.vignette, 0, 0, 1);
      if (args.glow !== undefined) p.glow = finite(args.glow, 0, 0, 1);
      if (args.beatSheet) p.beatSheet = args.beatSheet;
      if (args.musicPath === null || args.musicPath === '') {
        clearMusic(p);
      } else if (musicPath) {
        // Replacing the bed resets its offset unless this same call sets one explicitly;
        // only the previous track's auto music credits are dropped.
        setMusic(p, musicPath, { musicStart: args.musicStart !== undefined ? p.musicStart : 0, manual: true });
        if (!p.assets.some((asset) => asset.path === musicPath)) p.assets.push(musicAsset);
      }
    }, args.revision, reviewCommit);
  }
  function recoverGeneration(input) {
    try {
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !['jobId', 'action'].includes(key))
        || typeof input.jobId !== 'string' || !['resume', 'retry_save'].includes(input.action)) {
        throw generationFailure('INVALID_ARGS', '原任务恢复参数无效');
      }
      const job = store.state.jobs.find(item => item.id === input.jobId);
      if (!job) throw generationFailure('JOB_NOT_FOUND', '任务不存在');
      const { action } = input;
      if (job.status === 'completed') return Promise.resolve(publicJob(job));
      const pending = recoveryAdmissions.get(job.id);
      if (pending) {
        if (pending.action === action) {
          if (!pending.fault) return pending.task;
          return reconcileRecoveryAdmission(job.id, pending).then(outcome => {
            if (!outcome.committed) throw generationFailure('RECOVERY_PERSISTENCE_FAILED', '上次恢复操作未能确认，请查询原任务后再决定是否重试');
            return publicJob(outcome.job);
          });
        }
        throw generationFailure('RECOVERY_BUSY', '原任务已有恢复操作正在准入');
      }
      if (['queued', 'running'].includes(job.status)) {
        if (job.generation?.execution?.action === action) return Promise.resolve(publicJob(job));
        throw generationFailure('RECOVERY_BUSY', '原任务已有操作正在执行');
      }
      if (!generationJob(job) || !job.generation?.binding || !['failed', 'cancelled'].includes(job.status)) {
        throw generationFailure('RECOVERY_UNAVAILABLE', '原任务当前没有可用的恢复材料');
      }
      checkNewWork();
      const previousEpoch = job.generation.execution.epoch;
      if (!Number.isSafeInteger(previousEpoch) || previousEpoch >= Number.MAX_SAFE_INTEGER) {
        throw generationFailure('RECOVERY_UNAVAILABLE', '原任务执行次数已达上限');
      }
      const reservation = { action, task: null };
      recoveryAdmissions.set(job.id, reservation);
      reservation.task = (async () => {
        const check = () => {
          if (closed) throw generationFailure('ENGINE_CLOSED', 'EAC 服务已关闭');
          if (typeof maintenanceMode === 'function' ? maintenanceMode() : maintenanceMode) throw generationFailure('MAINTENANCE_BUSY', '插件正在维护，完成后才能恢复原任务');
          const current = store.state.jobs.find(item => item.id === job.id);
          if (reservation.cancelRequested || recoveryAdmissions.get(job.id) !== reservation || !current || current.generation?.execution?.epoch !== previousEpoch
            || !['failed', 'cancelled'].includes(current.status)) throw generationFailure('RECOVERY_BUSY', '原任务状态已变化，请重新查询');
        };
        try {
          check();
          const receipt = await recoveryFiles.read({ job });
          if (!receipt) throw generationFailure('RECOVERY_UNAVAILABLE', '原任务当前没有可用的恢复材料');
          recoveryReceipts.set(job.id, receipt);
          const view = recoveryViewFor(job, receipt);
          recoveryViews.set(job.id, view);
          if (view.expiresAt && Date.parse(view.expiresAt) <= Date.now()) throw generationFailure('RECOVERY_EXPIRED', '本地恢复材料已过期');
          if (action === 'resume' && view.blockedReason === 'generation_credential_mismatch') {
            throw generationFailure('GENERATION_CREDENTIAL_MISMATCH', '原生成服务设置已变化或密钥已变化');
          }
          if (action === 'retry_save' && view.blockedReason === 'generation_credential_mismatch' && !view.canRetrySave) {
            throw generationFailure('GENERATION_CREDENTIAL_MISMATCH', '原生成服务设置已变化或密钥已变化');
          }
          if (action === 'resume' ? view.canResume !== true : view.canRetrySave !== true) {
            throw generationFailure('RECOVERY_UNAVAILABLE', '原任务当前没有可用的恢复操作');
          }
          check();
          try {
            await store.commitGenerationJob({ jobId: job.id, expectedEpoch: previousEpoch, requeue: true, check, mutate: next => {
              next.generation.execution = { epoch: previousEpoch + 1, action, queuedAt: new Date().toISOString() };
              next.status = 'queued';
              delete next.startedAt; delete next.finishedAt; delete next.result; delete next.error; delete next.errorCode;
            } });
          } catch (error) {
            if (error.writeOutcome === 'unknown') {
              reservation.fault = { previousEpoch, targetEpoch: previousEpoch + 1, action, bindingHash: job.generation.binding.bindingHash };
              generationFaults.set(job.id, { epoch: previousEpoch, recoveryAdmission: reservation });
              throw generationFailure('RECOVERY_PERSISTENCE_FAILED', '原任务恢复状态无法确认，请查询原任务状态');
            }
            throw error;
          }
          const admitted = store.state.jobs.find(item => item.id === job.id);
          if (closed || reservation.cancelRequested) await cancelQueuedJob(admitted); else schedule();
          return publicJob(admitted);
        } catch (error) {
          if (['GENERATION_EXECUTION_STALE', 'RECOVERY_STALE_EPOCH'].includes(error.code)) {
            throw generationFailure('RECOVERY_BUSY', '原任务状态已变化，请重新查询');
          }
          if (['RECOVERY_PERSISTENCE_FAILED', 'RECOVERY_FILE_CHANGED', 'RECOVERY_UNSAFE_PATH', 'INVALID_RECOVERY_RECEIPT'].includes(error.code)) throw error;
          if (error.code) throw error;
          throw generationFailure('RECOVERY_PERSISTENCE_FAILED', '原任务恢复状态无法保存');
        } finally {
          if (!reservation.fault && recoveryAdmissions.get(job.id) === reservation) recoveryAdmissions.delete(job.id);
        }
      })();
      return reservation.task;
    } catch (error) { return Promise.reject(error); }
  }
  await recoveryFiles.prune({ jobs: store.state.jobs, activeJobIds: new Set(), entryBudget: 128 }).catch(() => {});
  for (const job of store.state.jobs) await refreshRecoveryView(job);
  const engine = {
    store, designStore, capabilities, library, activeWork, narrationDataDir,
    setMaintenanceMode(value) { maintenanceMode = value; },
    async state({ includeTemplates = true } = {}) {
      const { composer, timelineReviews, generationCatalogs, ...state } = store.snapshot();
      let gradingPresets = [];
      try { const { GRADING_PRESETS } = await import('./media/grading.mjs'); gradingPresets = GRADING_PRESETS; }
      catch { /* Grading module absent in stripped installs; the UI hides the panel. */ }
      return { ...state, jobs: state.jobs.map(publicJob), settings: publicSettings(state.settings, generationSources), templates: includeTemplates ? getTemplates() : [], recipes: workflowRecipes, capabilities: await capabilities(), gradingPresets };
    },
    async settingsUpdate(input) {
      if (closed) throw new Error('EAC 服务已关闭');
      const allowed = ['outputRoot', 'ttsVoice', 'quality', 'pexelsApiKey', 'pixabayApiKey', 'jamendoClientId', 'jianyingDraftRoot', 'imageApiBase', 'imageModel', 'imageApiKey', 'videoApiBase', 'videoModel', 'videoApiKey', 'ttsApiKey', 'audioApiKey'];
      // Validate every provided value before touching the store so a rejected field can
      // never leave a partial settings mutation behind.
      const next = {};
      if (input.generationConnections !== undefined) next.generationConnections = updateGenerationConnections(
        store.state.settings.generationConnections, input.generationConnections);
      for (const key of allowed) {
        if (input[key] === undefined) continue;
        if (typeof input[key] !== 'string') throw new Error(`无效设置：${key}`);
        if (key === 'quality' && !['draft', 'production'].includes(input[key])) throw new Error('无效质量档位');
        // Secret fields keep their stored value unless explicitly changed; an empty string clears.
        next[key] = Object.hasOwn(SECRET_SETTINGS, key) ? input[key].trim() : input[key];
      }
      const proposed = resolveGenerationSettings({ ...store.state.settings, ...next }, generationSources);
      validateImageSettings(proposed);
      validateVideoSettings(proposed);
      validateVoiceSettings(proposed);
      validateAudioSettings(proposed);
      for (const kind of ['image', 'video']) {
        const before = modelCatalogConfig(runtimeSettings(), kind);
        const after = modelCatalogConfig(proposed, kind);
        if (before.base !== after.base && next[`${kind}ApiKey`] === undefined) next[`${kind}ApiKey`] = '';
        if (modelCatalogConfig(runtimeSettings(), kind).identity !== modelCatalogConfig(proposed, kind).identity) {
          catalogRequests.get(kind)?.controller.abort();
        }
      }
      Object.assign(store.state.settings, next);
      await store.save();
      return publicSettings(store.state.settings, generationSources);
    },
    async canServeFile(file) {
      try {
        const target = await realpath(resolve(file));
        const stateFile = await realpath(store.file);
        if (target === stateFile || (dirname(target) === dirname(stateFile) && /^state\.json\..+\.tmp$/.test(basename(target)))) return false;
        const imageInputs = await realpath(join(store.root, 'image-inputs')).catch(() => join(store.root, 'image-inputs'));
        if (childOf(imageInputs, target)) return false;
        const recoveryRoot = await realpath(join(store.root, 'generation-recovery')).catch(() => join(store.root, 'generation-recovery'));
        if (childOf(recoveryRoot, target)) return false;
        for (const job of store.state.jobs) {
          if (!job.generation?.binding?.outputDirectory) continue;
          const directory = await realpath(job.generation.binding.outputDirectory).catch(() => resolve(job.generation.binding.outputDirectory));
          if (!childOf(directory, target)) continue;
          if (job.status !== 'completed' || generationFaults.has(job.id)) return false;
          const projectExists = job.type === 'image-generate' ? designStore.snapshot().projects.some(project => project.id === job.projectId)
            : store.state.projects.some(project => project.id === job.projectId);
          if (!projectExists) return false;
          return job.type === 'image-generate' ? Boolean(job.result?.candidates?.some(candidate => candidate.path === target))
            : job.result?.path === target || Boolean(job.result?.outputs?.some(output => output.path === target));
        }
        for (const job of store.state.jobs.filter(job => job.type === 'image-generate' && job.status === 'completed')) {
          if (job.result?.candidates?.some(candidate => candidate.path === target)) {
            try { designStore.project(job.projectId); return true; } catch { return false; }
          }
        }
        for (const job of store.state.jobs) {
          const directory = job.type === 'audio-generate' ? job.audioOutputDir : job.type === 'video-generate' ? job.videoOutputDir : job.type === 'voice' && job.params?.provider === 'fal' ? job.voiceOutputDir : null;
          if (typeof directory !== 'string') continue;
          const generated = await realpath(directory).catch(() => resolve(directory));
          if (childOf(generated, target)) return job.status === 'completed' && job.result?.path === target
            && store.state.projects.some(project => project.id === job.projectId);
        }
        const output = await realpath(resolve(store.state.settings.outputRoot)).catch(() => resolve(store.state.settings.outputRoot));
        return childOf(output, target) || store.state.projects.some((p) => p.assets.some((a) => a.path === target));
      } catch { return false; }
    },
    async handle(name, args = {}) {
      if (closed && !['job_submit', 'status', 'project_get', 'job_status', 'template_read', 'template_detail', 'library_read', 'library_list', 'library', 'design_state', 'composer_get'].includes(name)) throw new Error('EAC 服务已关闭');
      switch (name) {
        case 'status': return engine.state();
        case 'creation_workflow': return creationWorkflow(engine, args);
        case 'timeline_restore':
          return store.restoreHistory(args, {
            validateTimeline: input => updateTimeline(input, undefined, true),
            check: () => { if (closed) throw new Error('EAC 服务已关闭'); },
          });
        case 'design_artifact_restore':
          return designStore.restoreHistory(args, {
            check: () => { if (closed) throw new Error('EAC 服务已关闭'); },
          });
        case 'generation_models': {
          const { kind, action } = args;
          const settings = runtimeSettings();
        const config = modelCatalogConfig(settings, kind);
          if (action === 'list') return modelCatalogView(settings, kind, store.state.generationCatalogs?.[kind]);
          if (action !== 'refresh') throw new Error('action 必须为 list 或 refresh');
          const active = catalogRequests.get(kind);
          if (active?.identity === config.identity && !active.controller.signal.aborted) return active.task;
          active?.controller.abort();
          const record = { controller: new AbortController(), identity: config.identity };
          record.task = (async () => {
            try {
              const result = await refreshModelCatalog(config, { ...modelCatalogOptions, signal: record.controller.signal });
              const commit = catalogCommit.catch(() => {}).then(async () => {
                if (closed || record.controller.signal.aborted || catalogRequests.get(kind) !== record
                  || modelCatalogConfig(runtimeSettings(), kind).identity !== config.identity) throw new Error('服务设置已变化或服务已关闭，请重新刷新目录');
                const previous = store.state.generationCatalogs;
                const next = { ...previous, [kind]: result };
                store.state.generationCatalogs = next;
                try { await store.save(); }
                catch (error) { if (store.state.generationCatalogs === next) store.state.generationCatalogs = previous; throw error; }
                return modelCatalogView(runtimeSettings(), kind, result);
              });
              catalogCommit = commit;
              return await commit;
            } finally {
              if (catalogRequests.get(kind) === record) catalogRequests.delete(kind);
              catalogTasks.delete(record.task);
            }
          })();
          catalogRequests.set(kind, record); catalogTasks.add(record.task);
          return record.task;
        }
        case 'project_create': {
          const project = await projectInput(args);
          store.state.projects.unshift(project);
          await store.save();
          return structuredClone(project);
        }
        case 'project_get': return structuredClone(store.project(args.projectId));
        case 'production_workflow': {
          const project = store.project(args.projectId);
          const board = p => readProductionBoard(p, store.state.jobs, store.state.settings.quality ?? 'draft');
          if (args.action === 'get') return board(project);
          if (args.action === 'get-guide') return { project: structuredClone(project), ...motionGuideView(project, args.guideId) };
          if (['save-guide', 'reuse-guide'].includes(args.action)) {
            if (!Number.isInteger(args.revision) || args.revision !== project.revision) throw new Error('项目修订已变化，请检查已保存内容后重新生成或复用指南');
            if (args.action === 'save-guide') {
              let designReference;
              if (args.designReference !== undefined && args.designReference !== null) {
                if (!args.designReference || typeof args.designReference.artifactId !== 'string'
                  || !Number.isInteger(args.designReference.revision) || args.designReference.revision < 1
                  || Object.keys(args.designReference).some(key => !['artifactId', 'revision'].includes(key))) throw new Error('设计引用需要 artifactId 与固定修订 revision');
                const source = await designStore.readContent(args.designReference.artifactId, args.designReference.revision);
                if (source.kind !== 'markdown' || Buffer.byteLength(source.content) > 32 * 1024) throw new Error('DESIGN.md 引用须为不超过 32 KiB 的 Markdown 修订');
                designReference = { artifactId: source.id, revision: source.revision, name: source.name,
                  sha256: createHash('sha256').update(source.content).digest('hex'), content: source.content };
              }
              if (closed || store.project(project.id).revision !== args.revision) throw new Error('项目已变化或服务已关闭，请重新读取后保存指南');
              const guide = createMotionGuide(project, { source: args.source, ...(args.notes === undefined ? {} : { notes: args.notes }), ...(designReference ? { designReference } : {}) });
              const next = { ...structuredClone(project), revision: project.revision + 1, updatedAt: new Date().toISOString(),
                motionGuides: [...(project.motionGuides || []), guide] };
              const updated = await store.commitProject({ sourceId: project.id, expectedRevision: args.revision, project: next,
                check: () => { if (closed) throw new Error('EAC 服务已关闭'); } });
              return { project: updated, ...motionGuideView(updated, guide.id) };
            }
            if (typeof args.guideId !== 'string' || !args.guideId) throw new Error('请选择要复用的固定指南版本');
            const { guide } = motionGuideView(project, args.guideId);
            const specification = reuseMotionGuide(guide);
            let created;
            try {
              created = await projectInput({ title: args.title, brief: specification.brief,
                width: specification.width, height: specification.height, fps: specification.fps });
            } catch (error) {
              throw new Error(`无法按指南创建分镜工程：${error.message}。画幅或帧率及工程名称需符合当前限制，指南仍可下载。`, { cause: error });
            }
            if (['width', 'height', 'fps'].some(key => created[key] !== specification[key])) throw new Error('指南画幅或帧率超出当前分镜工程范围，仍可下载指南按原规格重建');
            created.production = { shots: prepareShotPlan(created, specification.shots) };
            created.motionGuideOrigin = { projectId: project.id, guideId: guide.id, guideVersion: guide.version,
              sourceRevision: guide.sourceRevision, guideNotes: specification.guideNotes,
              ...(specification.designReference ? { designReference: specification.designReference } : {}) };
            if (closed || store.project(project.id).revision !== args.revision) throw new Error('源项目已变化或服务已关闭，请重新读取后复用');
            const independent = await store.commitProject({ sourceId: project.id, expectedRevision: args.revision, project: created, insert: true,
              check: () => { if (closed) throw new Error('EAC 服务已关闭'); } });
            return { project: independent, sourceProjectId: project.id, guideId: guide.id };
          }
          if (!['save-plan', 'assemble'].includes(args.action)) throw new Error('未知制作流程操作');
          if (!Number.isInteger(args.revision)) throw new Error('制作流程写入需要当前项目修订号 revision');
          if (args.action === 'save-plan') {
            const shots = prepareShotPlan(project, args.shots);
            const updated = await store.updateProject(project.id, p => {
              const previous = planFingerprint(p);
              p.production = { ...p.production, shots };
              if (previous !== planFingerprint(p)) {
                delete p.production.planApproval;
                delete p.production.deliveryApproval;
                delete p.production.assembledPlan;
              }
            }, args.revision);
            return board(updated);
          }
          const { clips, beatSheet } = assembleShotPlan(project);
          const updated = await store.updateProject(project.id, p => {
            p.history.push({ revision: p.revision, clips: p.clips, beatSheet: p.beatSheet, at: new Date().toISOString() });
            p.clips = clips;
            p.beatSheet = beatSheet;
            delete p.captions;
            delete p.captionSource;
            p.production.assembledPlan = planFingerprint(p);
          }, args.revision);
          return board(updated);
        }
        case 'production_review': {
          const project = store.project(args.projectId);
          if (!Number.isInteger(args.revision) || args.revision !== project.revision) throw new Error('项目已被其他操作修改，请刷新后重试');
          const approval = await reviewProduction(project, args, store.state.jobs, store.state.settings.quality ?? 'draft');
          if (closed) throw new Error('EAC 服务已关闭');
          if (args.stage === 'delivery' && approval.signature !== renderFingerprint(store.project(project.id), store.state.settings.quality)) {
            throw new Error('审片期间画质或剪辑已变化，请重新渲染并审查');
          }
          if (args.stage === 'delivery' && store.state.jobs.some(job => job.projectId === project.id
            && ['queued', 'running'].includes(job.status))) throw new Error('制作任务仍在进行，请结束后重新审片');
          const updated = await store.updateProject(project.id, p => {
            p.production[args.stage === 'plan' ? 'planApproval' : 'deliveryApproval'] = approval;
          }, args.revision);
          return readProductionBoard(updated, store.state.jobs, store.state.settings.quality ?? 'draft');
        }
        case 'asset_import': {
          const hasPath = args.path !== undefined;
          const hasTemplate = args.templateId !== undefined;
          if (hasPath === hasTemplate) throw new Error('请仅提供 path 或 templateId 中的一个');
          if (!hasTemplate) return importAsset(args.projectId, args.path);
          if (typeof args.templateId !== 'string' || !args.templateId.startsWith('sc-')) throw new Error('仅支持已注册的 Shotcraft 预览素材');
          const template = await resolveTemplate(args.templateId);
          if (template.source !== 'video-shotcraft' || typeof template.preview !== 'string') throw new Error('Shotcraft 预览素材不存在');
          const path = resolveShotcraftPath(template.preview.replace(/^\//, ''));
          if (!path || extname(path).toLowerCase() !== '.mp4') throw new Error('Shotcraft 本地 MP4 预览素材不存在');
          return importAsset(args.projectId, path);
        }
        case 'video_generations': {
          const project = store.project(args.projectId);
          const jobs = store.state.jobs.filter(job => job.projectId === project.id && job.type === 'video-generate');
          if (args.action === 'list') return { provider: videoGenerationStatus(runtimeSettings()), jobs: jobs.map(publicJob) };
          if (args.action !== 'import') throw new Error('action 必须为 list 或 import');
          if (!Number.isInteger(args.revision) || project.revision !== args.revision) throw new Error('项目修订已变化，请保存编排并刷新后采纳视频');
          const job = jobs.find(item => item.id === args.jobId && item.status === 'completed' && item.result?.path);
          if (!job) throw new Error('视频候选不存在、未完成或不属于此项目');
          const candidate = selectedOutput(job.result, args.outputIndex);
          await verifyGeneratedVideo(candidate);
          if (store.project(project.id).revision !== args.revision) throw new Error('项目修订已变化，请保存编排并刷新后采纳视频');
          if (project.assets.some(asset => asset.path === candidate.path)) return structuredClone(project);
          return importAsset(project.id, candidate.path, undefined, args.revision);
        }
        case 'voice_generations': {
          const project = store.project(args.projectId);
          const jobs = store.state.jobs.filter(job => job.projectId === project.id && job.type === 'voice' && job.params?.provider === 'fal');
          if (args.action === 'list') return { provider: await cloudVoiceStatus(runtimeSettings()), jobs: jobs.map(publicJob) };
          if (args.action !== 'adopt') throw new Error('action 必须为 list 或 adopt');
          if (!Number.isInteger(args.revision) || project.revision !== args.revision) throw new Error('项目修订已变化，请保存编排并刷新后采纳配音');
          const job = jobs.find(item => item.id === args.jobId && item.status === 'completed' && item.result?.path);
          if (!job) throw new Error('配音候选不存在、未完成或不属于此项目');
          const candidate = selectedOutput(job.result, args.outputIndex);
          await verifyVoiceCandidate(candidate);
          if (closed) throw new Error('EAC 服务已关闭');
          if (store.project(project.id).revision !== args.revision) throw new Error('项目修订已变化，请保存编排并刷新后采纳配音');
          if (project.voicePath === candidate.path && project.assets.some(asset => asset.path === candidate.path)) return structuredClone(project);
          return store.updateProject(project.id, p => {
            p.voicePath = candidate.path;
            p.voiceInfo = candidate.voice;
            if (!p.assets.some(asset => asset.path === candidate.path)) p.assets.push({ id: randomUUID(), path: candidate.path,
              name: basename(candidate.path), kind: 'audio', duration: candidate.duration, importedAt: new Date().toISOString(),
              ...(candidate.segments ? { transcript: { language: candidate.voice.language, segments: structuredClone(candidate.segments) } } : {}) });
          }, args.revision);
        }
        case 'audio_generations': {
          const project = store.project(args.projectId);
          const jobs = store.state.jobs.filter(job => job.projectId === project.id && job.type === 'audio-generate');
          if (args.action === 'list') return { provider: await audioGenerationStatus(runtimeSettings()), jobs: jobs.map(publicJob) };
          if (!['import', 'set-music'].includes(args.action)) throw new Error('action 必须为 list、import 或 set-music');
          if (!Number.isInteger(args.revision) || project.revision !== args.revision) throw new Error('项目修订已变化，请保存编排并刷新后采纳音频');
          const job = jobs.find(item => item.id === args.jobId && item.status === 'completed' && item.result?.path);
          if (!job) throw new Error('音频候选不存在、未完成或不属于此项目');
          if (args.action === 'set-music' && job.result.kind !== 'music') throw new Error('仅音乐候选可以设为项目配乐');
          await verifyAudioCandidate(job.result);
          if (closed) throw new Error('EAC 服务已关闭');
          if (store.project(project.id).revision !== args.revision) throw new Error('项目修订已变化，请保存编排并刷新后采纳音频');
          const imported = project.assets.some(asset => asset.path === job.result.path);
          if (imported && args.action === 'import') return structuredClone(project);
          const canBeOverwritten = args.action === 'set-music' && store.state.jobs.some(item =>
            item.projectId === project.id && ['compose', 'produce', 'stock-download'].includes(item.type)
            && ['queued', 'running'].includes(item.status) && item.musicSelectionRevision === musicSelection(project));
          if (imported && args.action === 'set-music' && project.musicPath === job.result.path
            && project.musicStart === 0 && !canBeOverwritten) return structuredClone(project);
          return store.updateProject(project.id, p => {
            if (!p.assets.some(asset => asset.path === job.result.path)) p.assets.push({ id: randomUUID(), path: job.result.path,
              name: basename(job.result.path), kind: 'audio', duration: job.result.duration, importedAt: new Date().toISOString() });
            if (args.action === 'set-music') setMusic(p, job.result.path, { manual: true });
          }, args.revision);
        }
        case 'timeline_plan': return plan(args.projectId, args);
        case 'color_workflow': {
          const project = store.project(args.projectId);
          if (args.action === 'match-shots') {
            const preview = project.lastGradePreview;
            if (!preview?.frames?.length || preview.signature !== gradingSignature(project)) throw new Error('调色预览缺失或已过时；请先重新生成 grade-preview');
            const { suggestShotMatch } = await import('./color-workflow.mjs');
            return suggestShotMatch(preview, { referenceClipId: args.referenceClipId });
          }
          if (!['save-version', 'restore-version'].includes(args.action)) throw new Error('未知调色工作流操作');
          if (!Number.isInteger(args.revision)) throw new Error('调色版本写入需要当前项目修订号 revision');
          if (args.revision !== project.revision) throw new Error('项目已被其他操作修改，请刷新后重试');
          const { saveGradeVersion, restoreGradeVersion } = await import('./color-workflow.mjs');
          const next = args.action === 'save-version'
            ? saveGradeVersion(project, { name: args.name })
            : restoreGradeVersion(project, args.versionId);
          return store.updateProject(project.id, (p) => { Object.assign(p, next); }, args.revision);
        }
        case 'stock_search': {
          const kind = args.kind === 'music' ? 'music' : args.kind === 'video' ? 'video' : null;
          if (!kind) throw new Error('kind 必须是 video 或 music');
          const query = String(args.query || '').trim();
          if (!query) throw new Error('请提供搜索关键词');
          const { searchStock } = await import('./providers.mjs');
          return searchStock({ kind, query, provider: args.provider, perPage: args.perPage, settings: store.state.settings });
        }
        case 'timeline_media': {
          const asset = store.project(args.projectId).assets.find(item => item.id === args.assetId);
          if (!asset) throw new Error('请选择项目内素材');
          const { timelineMediaIdentity } = await import('./media/timeline-media.mjs');
          const identity = await timelineMediaIdentity(asset);
          const job = store.state.jobs.find(item => item.projectId === args.projectId && item.type === 'timeline-media' && item.params.assetId === asset.id && item.params.sourceIdentity === identity);
          if (job?.status === 'completed') {
            const files = [...job.result.thumbnails.map(item => item.path), job.result.waveform].filter(Boolean);
            if (!(await Promise.all(files.map(file => stat(file).then(info => info.isFile(), () => false)))).every(Boolean)) return { status: 'missing' };
          }
          return job ? { id: job.id, status: job.status, result: structuredClone(job.result), error: job.error } : { status: 'missing' };
        }
        case 'timeline_review':
        case 'timeline_review_user': {
          const project = store.project(args.projectId);
          const view = () => timelineReviewView(store.review(project.id), store.project(project.id));
          if (args.action === 'get') return { ...view(), timeline: structuredClone(project.clips) };
          const actor = name === 'timeline_review' ? 'agent' : 'user';
          if (args.action === 'accept' || args.action === 'revert') {
            if (actor !== 'user') throw new Error('只有用户可以采纳或撤销提案');
            if (!Number.isInteger(args.revision) || args.revision !== project.revision) throw new Error('时间线修订已变化，请刷新后重新审阅');
            const thread = store.review(project.id).threads.find(item => item.id === args.threadId);
            const proposal = thread?.proposals.find(item => item.id === args.proposalId);
            const accept = args.action === 'accept';
            if (!proposal || proposal.status !== (accept ? 'pending' : 'accepted')) throw new Error('提案不存在或已处理');
            if (accept && (proposal.baseRevision !== project.revision || proposal.signature !== timelineSignature(project))) throw new Error('提案已过时，请让 Agent 基于最新时间线重新提议');
            if (!accept && proposal.appliedSignature !== timelineSignature(project)) throw new Error('采纳后时间线已被修改，请保留当前剪辑并重新提议');
            await updateTimeline({ projectId: project.id, revision: args.revision, ...(accept ? proposal.timeline : proposal.before) }, {
              revision: args.reviewRevision, mutate: record => {
                const row = record.threads.find(item => item.id === thread.id);
                const item = row.proposals.find(item => item.id === proposal.id);
                item.status = accept ? 'accepted' : 'reverted';
                if (accept) { item.appliedRevision = project.revision + 1; item.appliedSignature = timelineSignature({ ...project, ...proposal.timeline }); }
                row.status = accept ? 'resolved' : 'open';
                row.messages.push({ id: randomUUID(), role: 'system', text: accept ? '用户采纳提案，已保存为新时间线修订' : '用户撤销采纳，原剪辑已保存为新修订', at: new Date().toISOString() });
              },
            });
            return { ...view(), project: structuredClone(store.project(project.id)) };
          }
          let timeline;
          if (args.action === 'propose') {
            if (actor !== 'agent') throw new Error('此入口仅用于用户审阅');
            timeline = await updateTimeline(args, undefined, true);
            if (JSON.stringify(timeline) === JSON.stringify({ clips: project.clips, captions: project.captions || [], subtitleStyle: project.subtitleStyle, look: project.look ?? null })) throw new Error('提案没有修改时间线');
            const changed = new Set(timeline.clips.filter(clip => !project.clips.some(old => JSON.stringify(old) === JSON.stringify(clip))).map(clip => clip.id));
            for (const clip of timeline.clips) {
              if (timeline.clips.some(other => other !== clip && Number(other.track || 0) === Number(clip.track || 0)
                && other.start < clip.start + clip.duration - 0.0001 && clip.start < other.start + other.duration - 0.0001 && (changed.has(clip.id) || changed.has(other.id)))) throw new Error('提案造成同轨片段重叠，请调整时间或轨道');
            }
          }
          const requiresTimeline = ['comment', 'request', 'propose'].includes(args.action);
          if (requiresTimeline && (!Number.isInteger(args.revision) || args.revision !== project.revision)) throw new Error('时间线修订已变化，请刷新后重新审阅');
          await store.updateReview(project.id, record => {
            Object.assign(record, changeTimelineReview(record, project, { ...args, timeline }, actor));
          }, args.reviewRevision, requiresTimeline ? args.revision : undefined);
          return view();
        }
        case 'timeline_update': return updateTimeline(args);
        case 'job_submit': return submitJob(args);
        case 'job_recover': return recoverGeneration(args);
        case 'job_status': {
          const lookup = normalizeJobLookup(args);
          if (lookup.clientRequestId !== undefined) {
            const admission = identityAdmissions.get(lookup.clientRequestId);
            if (admission?.uncertain) await reconcileGenerationFaults();
            let existing = lookupIdentity(lookup.clientRequestId);
            if (existing) {
              if (generationFaults.has(existing.id)) {
                await reconcileGenerationFaults();
                existing = lookupIdentity(lookup.clientRequestId);
              }
            }
            if (existing) {
              const recoveryAdmission = recoveryAdmissions.get(existing.id);
              if (recoveryAdmission?.fault) {
                await reconcileRecoveryAdmission(existing.id, recoveryAdmission);
                existing = store.state.jobs.find(item => item.id === existing.id);
              }
              return publicJob(existing);
            }
            const pendingAdmission = identityAdmissions.get(lookup.clientRequestId);
            if (pendingAdmission) return pendingAdmission.task.then(publicJob);
            throw generationFailure('CLIENT_REQUEST_NOT_FOUND', '请求标识不存在');
          }
          let job = store.state.jobs.find(item => item.id === lookup.jobId);
          if (!job) throw generationFailure('JOB_NOT_FOUND', '任务不存在');
          const recoveryAdmission = recoveryAdmissions.get(job.id);
          if (recoveryAdmission?.fault) {
            await reconcileRecoveryAdmission(job.id, recoveryAdmission);
            job = store.state.jobs.find(item => item.id === lookup.jobId);
          }
          return publicJob(job);
        }
        case 'job_cancel': {
          const job = store.state.jobs.find((j) => j.id === args.jobId);
          if (!job) throw new Error('任务不存在');
          const recoveryAdmission = recoveryAdmissions.get(job.id);
          if (recoveryAdmission) {
            recoveryAdmission.cancelRequested = true;
            await recoveryAdmission.task.catch(() => {});
            if (recoveryAdmission.fault) await reconcileRecoveryAdmission(job.id, recoveryAdmission);
            const current = store.state.jobs.find(item => item.id === job.id);
            if (current?.status === 'queued') await cancelQueuedJob(current);
          } else {
            const controller = controllers.get(job.id);
            if (controller) {
              controller.abort(new Error('用户取消了任务'));
              if (job.type === 'audio-generate') await jobExecutions.get(job.id);
            }
            else if (job.status === 'queued') await cancelQueuedJob(job);
          }
          const updated = store.state.jobs.find(item => item.id === job.id);
          return publicJob(updated);
        }
        case 'template_read': {
          const template = await resolveTemplate(args.templateId);
          if (template.source === 'video-shotcraft') {
            const item = await readShotcraftLibraryItem({ kind: 'motion', id: template.id, includeEntry: args.source === true });
            const source = args.source ? item.sources?.[0] : { path: item.prompt, text: item.content };
            if (!source) throw new Error(`模板 ${template.id} 没有可读取的源文件`);
            return { template, path: join(ROOT, source.path), content: source.text,
              ...(args.source ? { sources: item.sources } : {}), resources: item.resources, instructions: productionInstructions };
          }
          const target = args.source ? template.entry : template.prompt;
          if (!target) throw new Error(`模板 ${template.id} 没有可读取的${args.source ? '源文件' : '说明'}，请改用 library_read`);
          const path = join(ROOT, target);
          if (!existsSync(path)) throw new Error(`模板文件不存在：${target}`);
          return { template, path, content: await readFile(path, 'utf8'), instructions: productionInstructions };
        }
        case 'library': return library();
        case 'library_list': {
          const data = await library();
          const collections = { template: data.templates, 'design-system': data.designSystems, skill: data.skills, atom: data.atoms, scenario: data.scenarios };
          const all = Object.values(collections).flat();
          const pool = args.kind && collections[args.kind] ? collections[args.kind] : args.kind ? all.filter(item => item.kind === args.kind) : all;
          const query = String(args.query || '').toLowerCase();
          const filtered = pool.filter(item => `${item.id} ${item.name || item.title} ${item.source || ''} ${item.description} ${item.category || ''} ${item.recipe || ''} ${item.use || ''} ${item.energy || ''} ${item.recommendedUse || ''} ${item.brand || ''} ${item.format || ''} ${item.aspect || ''} ${item.width && item.height ? `${item.width}x${item.height}` : ''} ${(item.tags || []).join(' ')}`.toLowerCase().includes(query));
          const limit = Number.isInteger(args.limit) ? Math.max(1, Math.min(200, args.limit)) : 50;
          return { total: filtered.length, items: filtered.slice(0, limit).map(item => ({ id: item.id, name: item.name || item.title, kind: item.kind || 'motion', description: item.description, runtime: item.status || item.runtime, license: item.license, source: item.source, renderable: item.renderable ?? null, requirements: item.requirements ?? [],
            category: item.category, recipe: item.recipe, recommended: item.recommended, recommendedUse: item.recommendedUse,
            energy: item.energy, use: item.use, duration: item.duration, preview: item.preview, thumbnail: item.thumbnail })) };
        }
        case 'library_read': {
          const shotcraftItem = await readShotcraftLibraryItem({ kind: args.kind, id: args.id, includeEntry: args.source === true, resource: args.resource });
          if (shotcraftItem) return shotcraftItem;
          const motionItem = await readMotionLibraryItem({ kind: args.kind, id: args.id, includeEntry: args.source === true, resource: args.resource });
          if (motionItem) return motionItem;
          if (args.resource !== undefined) throw new Error('resource 参数仅适用于可选 Motion Web / Onetake 条目');
          const local = getTemplates().find(item => item.id === args.id);
          if (local && ['template', 'motion'].includes(args.kind)) {
            return {
              ...local,
              content: local.prompt ? await readFile(join(ROOT, local.prompt), 'utf8') : '',
              entry: args.source ? { path: local.entry, text: await readFile(join(ROOT, local.entry), 'utf8') } : { path: local.entry },
            };
          }
          const { readLibraryItem } = await loadLibrary();
          if (typeof args.kind !== 'string' || !args.kind) throw new Error('kind 必须是 template、design-system 或 skill');
          if (typeof args.id !== 'string' || !args.id) throw new Error('请提供库条目 ID');
          const item = await readLibraryItem({ kind: args.kind, id: args.id, includeEntry: args.source === true });
          if (!item) {
            const error = new Error(`库条目不存在：${args.kind}/${args.id}`);
            error.code = 'ENOENT';
            throw error;
          }
          return item;
        }
        case 'template_detail': return templateDetail(args, templateContext);
        case 'design_template_create': return templateTask(() => createTemplateCopy(args, templateContext));
        case 'template_package': return templatePackageOperation(args, templateContext);
        case 'design_project_create': return designStore.createProject(args);
        case 'design_artifact_save': return designStore.saveArtifact(args);
        case 'design_state': return designStore.state(args.sessionId);
        case 'motion_images': {
          const project = designStore.project(args.projectId);
          if (project.kind !== 'motion') throw new Error('请选择动效设计项目');
          const jobs = store.state.jobs.filter(job => job.projectId === project.id && job.type === 'image-generate');
          if (args.action === 'list') return { provider: imageGenerationStatus(runtimeSettings()), jobs: jobs.map(publicJob) };
          if (args.action !== 'read') throw new Error('action 必须为 list 或 read');
          const candidate = jobs.filter(job => job.status === 'completed').flatMap(job => job.result?.candidates || []).find(item => item.id === args.candidateId);
          if (!candidate) throw new Error('候选图片不存在或不属于此项目');
          return readImageCandidate(candidate);
        }
        case 'motion_composition': {
          const project = designStore.project(args.projectId);
          if (project.kind !== 'motion') throw new Error('请选择动效设计项目');
          if (args.action === 'read') {
            const source = await designStore.readContent(args.artifactId, args.revision);
            if (source.projectId !== project.id) throw new Error('动效文件不属于此设计项目');
            return { id: source.id, name: source.name, revision: source.revision, composition: motionFromHtml(source.content, { canonical: true }) };
          }
          if (args.action === 'aspect_variant') {
            if (typeof args.artifactId !== 'string' || !args.artifactId) throw new Error('请提供源动效文件 ID');
            if (!Number.isInteger(args.revision) || args.revision < 1) throw new Error('生成画幅变体必须提供源文件的有效 revision');
            if (!['landscape', 'portrait', 'square'].includes(args.aspect)) throw new Error('画幅必须为 landscape、portrait 或 square');
            const source = await designStore.readContent(args.artifactId, args.revision);
            if (source.projectId !== project.id) throw new Error('动效文件不属于此设计项目');
            const composition = motionFromHtml(source.content, { canonical: true });
            const target = ({ landscape: [1280, 720], portrait: [720, 1280], square: [1080, 1080] })[args.aspect];
            const scale = Math.min(target[0] / composition.width, target[1] / composition.height);
            const layers = composition.layers.map(layer => {
              const keyframes = {};
              for (const [key, frames] of Object.entries(layer.keyframes)) if (frames?.length) keyframes[key] = frames.map(frame => ({ ...frame, value: key === 'x' || key === 'y' || key === 'scale' ? Math.round(frame.value * scale * 1000) / 1000 : frame.value }));
              return { ...layer, width: Math.max(1, Math.round(layer.width * scale)), height: Math.max(1, Math.round(layer.height * scale)), x: Math.round(layer.x * scale), y: Math.round(layer.y * scale), scale: Math.round(layer.scale * scale * 1000) / 1000, fontSize: layer.fontSize ? Math.max(6, Math.round(layer.fontSize * scale)) : layer.fontSize, keyframes };
            });
            const name = args.name?.trim() || `${source.name.replace(/\.html$/i, '')}-${args.aspect}.html`;
            if (project.artifacts.some(item => item.name === name)) throw new Error('同名文件已存在，请使用其他变体文件名');
            return designStore.saveArtifact({ projectId: project.id, name, revision: 0, content: motionToHtml({ version: 1, width: target[0], height: target[1], fps: composition.fps, duration: composition.duration, background: composition.background, layers }) });
          }
          if (args.action !== 'save') throw new Error('action 必须为 read、save 或 aspect_variant');
          if (!Number.isInteger(args.revision) || args.revision < 0) throw new Error('保存必须指定当前 revision；新文件为 0');
          const name = typeof args.name === 'string' ? args.name.trim() : args.name ?? 'motion.html';
          if (typeof name !== 'string' || !/\.html$/i.test(name)) throw new Error('动效文件名必须以 .html 结尾');
          const existing = project.artifacts.find(item => item.name === name);
          if (existing) motionFromHtml((await designStore.readContent(existing.id)).content, { canonical: true });
          return designStore.saveArtifact({ projectId: project.id, name, revision: args.revision, content: motionToHtml(args.composition) });
        }
        case 'composer_update': return composerUpdate(args);
        case 'composer_get': return composerGet(args.sessionId);
        default: throw new Error(`未知 EAC 工具：${name}`);
      }
    },
    importUpload,
    close() {
      if (closing) return closing;
      closing = (async () => {
        closed = true;
        const cancelling = store.state.jobs.filter(job => job.status === 'queued' && !generationFaults.has(job.id)).map(cancelQueuedJob);
        for (const controller of controllers.values()) controller.abort(new Error('服务关闭'));
        for (const admission of jobAdmissions) admission.controller.abort(new Error('EAC 服务已关闭'));
        for (const record of catalogRequests.values()) record.controller.abort();
        for (const { controller, stream } of uploadControllers.values()) {
          controller.abort(new Error('服务关闭'));
          stream.destroy?.();
        }
        try {
          await Promise.allSettled([...jobAdmissions].map(record => record.task));
          await Promise.allSettled([...recoveryAdmissions.values()].map(record => record.task));
          await Promise.allSettled(store.state.jobs.filter(job => job.status === 'queued' && !generationFaults.has(job.id)).map(cancelQueuedJob));
          await Promise.allSettled(cancelling);
          await Promise.allSettled([...catalogTasks]);
          await Promise.allSettled([...uploadControllers.keys()]);
          await pumpTask;
          await Promise.allSettled([...templateTasks]);
          await reconcileGenerationFaults();
          for (const job of store.state.jobs) if (!generationFaults.has(job.id)) await discardJobInputs(job);
          for (const job of store.state.jobs) if (job.generation?.binding) {
            await recoveryFiles.removeOwned({ job, reason: 'close', preservePublished: true }).catch(() => {});
          }
          await recoveryFiles.prune({ jobs: store.state.jobs, activeJobIds: new Set(), entryBudget: 128 }).catch(() => {});
          await designStore.flush();
          await store.save();
        } finally { if (!store.pendingWrite) await release(); }
      })();
      return closing;
    }
  };
  return engine;
}
