import { maxMediaOutputs, saveMediaOutputs } from './generation-outputs.mjs';
import { mkdir, mkdtemp, readdir, realpath, rename, rm, stat, lstat } from 'node:fs/promises';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { basename, dirname, join, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { runMediaProcess } from './media/index.mjs';
import { generationUrl, loopbackUrl, limitedBytes } from './generation-http.mjs';
import { isFalBase, falProfile, generateFalMedia, falMediaUrl, validateFalRemote, resumeFalQueue, falResultMedia } from './fal-generation.mjs';
import { cloudMediaProvider, cloudMediaStatus, cloudVideoResponse, cloudVideoSource, generateCloudMedia, resumeCloudMedia, validateCloudMediaParams, validateCloudRemote } from './cloud-media.mjs';
import { normalizePrivateImages, readPrivateImages, firstFrameImagePolicy } from './private-image-inputs.mjs';

const sizes = new Set(['1280x720', '720x1280', '1792x1024', '1024x1792']);
const maximumBytes = 256 * 1024 * 1024;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export async function discardVideoGeneration(job) {
  const directory = job.videoOutputDir;
  // Recover only this recorded job's owned publication area, even if outputRoot changed.
  if (typeof directory !== 'string' || !uuid.test(job.id) || !uuid.test(job.projectId)
    || basename(directory) !== 'video-generation' || basename(dirname(directory)) !== job.id
    || basename(dirname(dirname(directory))) !== job.projectId) return;
  const entries = await readdir(directory, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  for (const entry of entries) {
    if (/^candidate(?:-[2-4])?\.mp4$/.test(entry.name) && !entry.isDirectory()) await rm(join(directory, entry.name), { force: true });
    else if (entry.isDirectory() && /^\.stage-[A-Za-z0-9]{6}$/.test(entry.name)) await rm(join(directory, entry.name), { recursive: true, force: true });
  }
}
export function validateVideoSettings(settings) {
  const base = String(settings.videoApiBase || '').trim().replace(/\/+$/, '');
  const model = String(settings.videoModel || '').trim();
  if (base) generationUrl(base, { base: true });
  if (base.length > 2000 || model.length > 160 || /[\x00-\x1f\x7f]/.test(model)) throw new Error('视频服务地址或模型名称无效');
  return { base, model };
}
export function videoGenerationStatus(settings) {
  const { base, model } = validateVideoSettings(settings);
  const cloud = cloudMediaStatus('video', settings);
  if (cloud) return cloud;
  if (isFalBase(base)) {
    const profile = falProfile(model, 'video');
    return { base, model, available: Boolean(settings.videoApiKey?.trim() && profile), provider: 'fal',
      seconds: profile?.seconds || [5, 10], sizes: profile?.sizes || ['720p-16:9', '720p-9:16'],
      requiresReference: profile?.requiresReference === true, maxReferences: profile?.maxReferences || 0,
      ...(profile?.resolutions ? { resolutions: profile.resolutions } : {}),
      detail: !profile ? '请选择已适配的 fal 视频模型（Wan 2.5）' : !settings.videoApiKey?.trim() ? '请在设置中填写 fal API Key' : '已配置 fal 视频服务' };
  }
  const available = Boolean(base && model && (settings.videoApiKey?.trim() || loopbackUrl(new URL(base))));
  return { base, model, available, requiresReference: false, maxReferences: 0,
    detail: available ? '已配置视频生成服务' : '请在设置中填写视频 API 地址、模型与密钥；本机服务可不填密钥' };
}
export function prepareVideoGeneration(params = {}, settings, { internal = false } = {}) {
  if (Object.hasOwn(params, 'reference') || (!internal && Object.hasOwn(params, 'references'))) throw new Error('参考图摘要仅能由内部私有输入生成');
  if (internal && (params.referenceImage !== undefined || params.referenceImages !== undefined)) throw new Error('参考图必须先保存为私有输入');
  const provider = videoGenerationStatus(settings);
  if (!provider.available) throw new Error(provider.detail);
  if (typeof params.prompt !== 'string' || !params.prompt.trim() || params.prompt.length > (isFalBase(provider.base) ? 1500 : 4000)) throw new Error(`视频描述须为 1 至 ${isFalBase(provider.base) ? 1500 : 4000} 字`);
  const seconds = params.seconds ?? provider.seconds?.[0] ?? 4;
  if (!(provider.seconds || [4, 8, 12]).includes(seconds)) throw new Error(`视频时长须为 ${(provider.seconds || [4, 8, 12]).join('、')} 秒`);
  let size, resolution;
  if (provider.requiresReference) {
    if (params.size !== undefined) throw new Error('图生视频不能指定尺寸，请选择分辨率');
    resolution = params.resolution === undefined ? '1080p' : params.resolution;
    if (!provider.resolutions.includes(resolution)) throw new Error('请选择支持的视频分辨率');
  } else {
    size = params.size ?? provider.sizes?.[0] ?? '1280x720';
    if (provider.sizes ? !provider.sizes.includes(size) : !sizes.has(size)) throw new Error('请选择支持的视频尺寸');
  }
  if (!provider.maxReferences && (params.references !== undefined || params.referenceImage !== undefined || params.referenceImages !== undefined)) throw new Error('当前视频模型不支持参考图');
  const references = internal ? params.references : normalizePrivateImages(params, { maxCount: provider.maxReferences || 1, required: provider.requiresReference });
  if (references !== undefined && (!Array.isArray(references) || !references.length || references.length > provider.maxReferences
    || (internal && !Object.hasOwn(params, 'references')))) throw new Error('参考图数量无效');
  if (provider.requiresReference && !references?.length) throw new Error('当前视频模型需要参考图');
  if (cloudMediaProvider(provider.base)) validateCloudMediaParams('video', { prompt: params.prompt.trim(), seconds, size, base: provider.base, model: provider.model });
  const credentialId = createHash('sha256').update(JSON.stringify(['video', provider.base, provider.model, String(settings.videoApiKey || '').trim()])).digest('hex');
  return { prompt: params.prompt.trim(), seconds, ...(size !== undefined ? { size } : { resolution }), base: provider.base, model: provider.model, credentialId,
    ...(references ? internal ? { references: references.map(reference => ({ ...reference })) } : { referenceImages: references } : {}) };
}
async function digest(path, signal) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path, { signal })) hash.update(bytes);
  return hash.digest('hex');
}
export async function verifyGeneratedVideo(candidate, signal) {
  const info = await stat(candidate.path);
  if (!info.isFile() || info.size !== candidate.bytes || info.size > maximumBytes
    || await digest(candidate.path, signal) !== candidate.sha256) throw new Error('视频候选已变化，请重新生成');
}

function videoRecoveryUnavailable() { return Object.assign(new Error('此视频任务没有可用的恢复材料'), { code: 'RECOVERY_UNAVAILABLE' }); }
function originalVideoParams(params) {
  if (!params || typeof params.base !== 'string' || typeof params.model !== 'string' || !params.model || typeof params.prompt !== 'string'
    || params.base.length > 2000 || params.model.length > 160 || /[\x00-\x1f\x7f]/.test(params.model) || !params.prompt.trim()
    || params.prompt.length > (isFalBase(params.base) ? 1500 : 4000) || params.reference !== undefined || params.referenceImage !== undefined || params.referenceImages !== undefined
    || !Number.isFinite(params.seconds) || params.seconds <= 0) throw videoRecoveryUnavailable();
  generationUrl(params.base, { base: true });
  if (cloudMediaProvider(params.base)) { validateCloudMediaParams('video', params); return { ...params }; }
  if (isFalBase(params.base)) {
    const profile = falProfile(params.model, 'video');
    if (!profile || !profile.seconds.includes(params.seconds) || (profile.requiresReference ? !profile.resolutions.includes(params.resolution) : !profile.sizes.includes(params.size))) throw videoRecoveryUnavailable();
  } else if (![4, 8, 12].includes(params.seconds) || !sizes.has(params.size)) throw videoRecoveryUnavailable();
  return { ...params };
}
export function validateCompatibleVideoRemote({ id, model, key }) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(id) || (key && id.includes(key))
    || typeof model !== 'string' || !model || model.length > 160 || /[\x00-\x1f\x7f]/.test(model)) throw new Error('视频服务未返回有效任务 ID');
  return { id, provider: 'compatible', model };
}
function videoRemote(params, remote, key) {
  if (cloudMediaProvider(params.base)) return validateCloudRemote({ kind: 'video', params, remote, key });
  if (remote?.provider !== (isFalBase(params.base) ? 'fal' : 'compatible') || remote.model !== params.model) throw videoRecoveryUnavailable();
  return isFalBase(params.base) ? validateFalRemote({ model: params.model, id: remote.id, key }) : validateCompatibleVideoRemote({ model: params.model, id: remote.id, key });
}
export function validateVideoOutputSource(source, { params, remote, key } = {}) {
  if (cloudMediaProvider(params.base)) return cloudVideoSource(source, { params, remote, key });
  if (isFalBase(params.base)) {
    if (source?.kind !== 'url') throw videoRecoveryUnavailable();
    return { kind: 'url', url: falMediaUrl(source.url, { key }).href };
  }
  if (source?.kind !== 'compatible-video') throw videoRecoveryUnavailable();
  validateCompatibleVideoRemote({ id: source.remoteId, model: params.model, key });
  if (remote && remote.id !== source.remoteId) throw videoRecoveryUnavailable();
  return { kind: 'compatible-video', remoteId: source.remoteId };
}
async function videoRequest(request, url, options, signal) {
  try {
    signal.throwIfAborted();
    const response = await request(url, { ...options, signal, redirect: 'error' });
    if (!response.ok) { await response.body?.cancel(); throw Object.assign(new Error(`视频服务返回 HTTP ${response.status}，请检查模型、配置或额度`), { safeVideoHttp: true }); }
    return response;
  } catch (error) { signal.throwIfAborted(); if (error?.safeVideoHttp) throw error; throw new Error('视频服务连接失败，请检查 API 地址和网络'); }
}
async function videoJson(response, signal) {
  let raw;
  try { raw = await limitedBytes(response, 1024 * 1024, signal); }
  catch { signal.throwIfAborted(); throw new Error('视频服务响应传输失败或超过大小限制'); }
  try { const value = JSON.parse(raw.toString('utf8')); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(); return value; }
  catch { throw new Error('视频服务未返回有效 JSON'); }
}
function compatibleVideoState(state, id) {
  if (state.id !== id || !['queued', 'in_progress', 'completed', 'failed'].includes(state.status)) throw new Error('视频服务返回未知任务状态或 ID');
  if (state.error || state.error_type || state.status === 'failed') throw new Error('视频提供方生成失败，请在该服务查看任务详情');
  const progress = typeof state.progress === 'number' && Number.isFinite(state.progress) ? Math.max(0, Math.min(100, state.progress)) : 0;
  return { id, status: state.status, progress };
}
function compatibleHeaders(settings) { return settings.videoApiKey?.trim() ? { authorization: `Bearer ${settings.videoApiKey.trim()}` } : {}; }
async function pollCompatibleVideo({ params, settings, id, request, signal, onRemote = async () => {}, pollIntervalMs = 2000, initial }) {
  let state = initial;
  while (true) {
    signal.throwIfAborted();
    if (!state) state = await videoJson(await videoRequest(request, `${params.base}/videos/${id}`, { headers: compatibleHeaders(settings) }, signal), signal);
    const event = compatibleVideoState(state, id);
    await onRemote(event);
    signal.throwIfAborted();
    if (event.status === 'completed') return;
    await delay(pollIntervalMs, undefined, { signal });
    state = undefined;
  }
}
export async function validateGeneratedVideo(path, params, signal) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > maximumBytes) throw new Error();
    const probed = await runMediaProcess('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mov', '-f', 'mov',
      '-show_streams', '-show_format', '-of', 'json', path], { signal, timeout: 30000, maxBytes: 4 * 1024 * 1024 });
    const metadata = JSON.parse(probed.stdout.toString('utf8'));
    metadata.streams ||= [];
    const durations = [metadata.format?.duration, ...metadata.streams.map(stream => stream.duration)].map(Number).filter(Number.isFinite);
    metadata.duration = Math.max(0, ...durations);
    const nativeFal = isFalBase(params.base), imageToVideo = nativeFal && falProfile(params.model, 'video').requiresReference;
    const videoStream = metadata.streams.find(stream => stream.codec_type === 'video');
    const { width, height } = videoStream || {};
    const rotations = [videoStream?.tags?.rotate, ...(videoStream?.side_data_list || []).map(data => data.rotation)].filter(value => value !== undefined);
    const neutralGeometry = (!videoStream?.sample_aspect_ratio || ['1:1', '0:1', 'N/A'].includes(videoStream.sample_aspect_ratio))
      && rotations.every(value => Number.isFinite(Number(value)) && Number(value) % 360 === 0);
    let dimensionsMatch;
    if (nativeFal) {
      dimensionsMatch = neutralGeometry && Number.isInteger(width) && Number.isInteger(height) && width >= 160 && height >= 160 && width <= 3840 && height <= 3840 && width * height <= 3840 * 2160;
      if (!imageToVideo) {
        const requestedRatio = params.size === '720p-16:9' ? 16 / 9 : 9 / 16;
        dimensionsMatch &&= Math.abs(width / height / requestedRatio - 1) <= 0.01;
      }
    } else {
      const [requestedWidth, requestedHeight] = params.size.split('x').map(Number);
      dimensionsMatch = neutralGeometry && width === requestedWidth && height === requestedHeight;
    }
    if (!metadata.streams.some(stream => stream.codec_type === 'video' && stream.codec_name === 'h264')
      || !metadata.format?.format_name?.split(',').includes('mp4') || !dimensionsMatch || !Number.isFinite(metadata.duration) || Math.abs(metadata.duration - params.seconds) > 0.25) throw new Error();
    await runMediaProcess('ffmpeg', ['-nostdin', '-xerror', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mov', '-f', 'mov',
      '-i', path, '-map', '0:v:0', '-map', '0:a?', '-f', 'null', '-'], { signal, timeout: 120000 });
    return { bytes: info.size, sha256: await digest(path, signal), mime: 'video/mp4', media: { width, height, duration: metadata.duration } };
  } catch { signal?.throwIfAborted(); throw new Error(isFalBase(params.base) ? 'fal 视频须为可解码的 H.264 MP4，画面比例与时长须符合请求' : '视频候选须为可解码的 H.264 MP4，尺寸与时长须符合请求'); }
}
async function transferVideo(body, path, signal, allocated = false) {
  let bytes = 0;
  try {
    await pipeline(body, new Transform({ transform(chunk, encoding, done) {
      bytes += chunk.length; done(bytes > maximumBytes ? new Error() : null, chunk);
    } }), createWriteStream(path, { flags: allocated ? constants.O_RDWR | (constants.O_NOFOLLOW || 0) : 'wx', mode: 0o600 }), { signal });
  } catch { signal.throwIfAborted(); throw new Error(bytes > maximumBytes ? '视频候选超过 256 MB' : '视频文件传输或暂存失败，请检查网络与输出目录'); }
  if (!bytes) throw new Error('视频服务未返回视频文件');
}
async function checkSealedVideo(output, port, signal) {
  if (!port || !isAbsolute(output.path || '') || !uuid.test(output.candidateId || '') || !Number.isInteger(output.bytes) || output.bytes <= 0
    || output.bytes > maximumBytes || !/^[a-f0-9]{64}$/.test(output.sha256 || '') || output.mime !== 'video/mp4') throw videoRecoveryUnavailable();
  try {
    const info = await lstat(output.path);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error();
    await verifyGeneratedVideo(output, signal);
  } catch { signal.throwIfAborted(); throw new Error('视频恢复文件已变化或不可读取'); }
}
async function saveVideoOutput({ params, settings = {}, outputDir, signal, request = fetch, falOptions = {}, port, output, remoteId, remote, publishCandidate = rename }) {
  let stage, allocation, sealed = false, result, published = false;
  let path;
  const publicationStage = async () => {
    try { await mkdir(outputDir, { recursive: true }); outputDir = await realpath(outputDir); stage = await mkdtemp(join(outputDir, '.stage-')); path = join(outputDir, output.index ? `candidate-${output.index + 1}.mp4` : 'candidate.mp4'); }
    catch { throw Object.assign(new Error('无法创建视频输出目录'), { code: 'GENERATION_SAVE_FAILED' }); }
    return join(stage, 'candidate.mp4');
  };
  try {
    let staged;
    if (!port) staged = await publicationStage();
    if (output.complete) {
      await checkSealedVideo(output, port, signal);
    } else {
      if (port) {
        allocation = await port.output.allocate({ index: output.index });
        if (!allocation || typeof allocation.token !== 'string' || !allocation.token || !isAbsolute(allocation.path || '')) throw videoRecoveryUnavailable();
        signal.throwIfAborted();
      }
      const source = validateVideoOutputSource(output.source, { params, remote, key: settings.videoApiKey?.trim() });
      const response = source.kind === 'opendesign-video'
        ? await cloudVideoResponse({ source, params, remote, key: settings.videoApiKey?.trim(), request, signal })
        : source.kind === 'url'
          ? await videoRequest(cloudMediaProvider(params.base) ? request : falOptions.request || request, source.url, {}, signal)
          : await videoRequest(request, params.base + '/videos/' + source.remoteId + '/content', { headers: compatibleHeaders(settings) }, signal);
      if (!response.body) throw new Error('视频服务未返回视频文件');
      if (Number(response.headers.get('content-length')) > maximumBytes) { await response.body.cancel(); throw new Error('视频候选超过 256 MB'); }
      await transferVideo(response.body, allocation?.path || staged, signal, !!allocation);
    }
    const rawPath = output.complete ? output.path : allocation?.path || staged;
    const checked = await validateGeneratedVideo(rawPath, params, signal);
    if (output.complete && (checked.sha256 !== output.sha256 || checked.bytes !== output.bytes
      || checked.media.width !== output.media?.width || checked.media.height !== output.media?.height || checked.media.duration !== output.media?.duration)) throw new Error('视频恢复文件的媒体信息不匹配');
    if (allocation) {
      signal.throwIfAborted(); await port.output.seal({ token: allocation.token, ...checked }); sealed = true; signal.throwIfAborted();
    }
    if (port) {
      staged = await publicationStage();
      await transferVideo(createReadStream(rawPath, { signal }), staged, signal);
      if (await digest(staged, signal) !== checked.sha256) throw new Error('视频发布副本校验失败');
      const copy = await validateGeneratedVideo(staged, params, signal);
      if (copy.bytes !== checked.bytes || copy.sha256 !== checked.sha256) throw new Error('视频发布副本校验失败');
    }
    signal.throwIfAborted();
    try {
      let existing;
      try { existing = await lstat(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (existing && port) {
        if (!existing.isFile() || existing.isSymbolicLink() || existing.size !== checked.bytes || await digest(path, signal) !== checked.sha256) throw new Error();
      } else { await publishCandidate(staged, path); published = true; }
    } catch { signal.throwIfAborted(); throw Object.assign(new Error('视频候选发布失败或目标已存在不同内容'), { code: 'GENERATION_SAVE_FAILED' }); }
    signal.throwIfAborted();
    result = { path, bytes: checked.bytes, sha256: checked.sha256, ...checked.media, model: params.model, remoteId,
      ...(params.references?.length ? { references: params.references.map(({ mime, bytes, sha256, width, height }) => ({ mime, bytes, sha256, width, height })) } : {}) };
    return result;
  } catch (error) {
    if (!port && path) await rm(path, { force: true }).catch(() => {});
    else if (signal.aborted && published && path) await rm(path, { force: true }).catch(() => {});
    throw error;
  } finally {
    if (allocation && !sealed) await port.output.discardPartial({ token: allocation.token }).catch(() => {});
    if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}
function videoSources(media, params, key) {
  return (media.urls ?? [media.url]).map(url => validateVideoOutputSource({ kind: 'url', url }, { params, key }));
}
function saveVideos(options) {
  return saveMediaOutputs(options, saveVideoOutput, path => rm(path, { force: true }));
}
// Only initial generation may submit. Recovery never calls this wrapper.
export async function generateVideoCandidate({ params, settings, outputDir, privateInputs, signal, onRemote = async () => {}, request = fetch, pollIntervalMs = 2000, publishCandidate = rename, falOptions = {}, port, idempotencyKey }) {
  settings = { ...settings };
  if (!port) {
    const checked = prepareVideoGeneration(params, settings, { internal: true });
    if (!Object.hasOwn(params, 'credentialId') || checked.credentialId !== params.credentialId) throw new Error('视频服务设置已变化，请重新提交生成任务');
    params = checked;
  } else params = originalVideoParams(params);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20 * 60 * 1000)].filter(Boolean));
  deadline.throwIfAborted();
  if (params.references && (!privateInputs?.root || !privateInputs?.jobId)) throw new Error('参考图缺少私有输入位置');
  const images = params.references ? await readPrivateImages({ root: privateInputs.root, jobId: privateInputs.jobId,
    summaries: params.references, policy: firstFrameImagePolicy, signal: deadline }) : [];
  if (!settings.videoApiKey?.trim() && (isFalBase(params.base) || !loopbackUrl(new URL(params.base)))) throw Object.assign(new Error('原视频服务凭据不可用'), { code: 'GENERATION_CREDENTIAL_MISMATCH' });
  try { await mkdir(outputDir, { recursive: true }); } catch { throw Object.assign(new Error('无法创建视频输出目录'), { code: 'GENERATION_SAVE_FAILED' }); }
  let id, sources, remote;
  if (isFalBase(params.base)) {
    remote = await generateFalMedia({ ...falOptions, kind: 'video', params, images, key: settings.videoApiKey?.trim(), signal: deadline, onRemote,
      onAccepted: async remote => { if (port) { deadline.throwIfAborted(); await port.checkpoint({ kind: 'remote', remote }); deadline.throwIfAborted(); } } });
    id = remote.id; sources = videoSources(remote, params, settings.videoApiKey?.trim());
  } else if (cloudMediaProvider(params.base)) {
    const result = await generateCloudMedia({ kind: 'video', params, key: settings.videoApiKey.trim(), signal: deadline, request,
      onRemote, pollIntervalMs, idempotencyKey, onAccepted: async accepted => {
        remote = accepted;
        if (port) { deadline.throwIfAborted(); await port.checkpoint({ kind: 'remote', remote: accepted }); deadline.throwIfAborted(); }
      } });
    id = result.id; remote ??= { id, provider: cloudMediaProvider(params.base).id, model: params.model }; sources = [result.source];
  } else {
    const body = new FormData();
    for (const [key, value] of Object.entries({ prompt: params.prompt, model: params.model, size: params.size, seconds: params.seconds })) body.set(key, String(value));
    const accepted = await videoJson(await videoRequest(request, `${params.base}/videos`, { method: 'POST', body, headers: compatibleHeaders(settings) }, deadline), deadline);
    remote = validateCompatibleVideoRemote({ id: accepted.id, model: params.model, key: settings.videoApiKey?.trim() });
    compatibleVideoState(accepted, remote.id);
    if (port) { deadline.throwIfAborted(); await port.checkpoint({ kind: 'remote', remote }); deadline.throwIfAborted(); }
    id = remote.id;
    await pollCompatibleVideo({ params, settings, id, request, signal: deadline, onRemote, pollIntervalMs, initial: accepted });
    sources = [{ kind: 'compatible-video', remoteId: id }];
  }
  return saveVideos({ params, settings, outputDir, signal: deadline, request, falOptions, port,
    outputs: sources.map((source, index) => ({ index, source })), remoteId: id, remote, publishCandidate });
}
export async function resumeVideoCandidate({ params, settings = {}, outputDir, signal, onRemote, request = fetch, pollIntervalMs = 2000, falOptions = {}, port, remote, publishCandidate = rename }) {
  settings = { ...settings };
  params = originalVideoParams(params);
  const key = settings.videoApiKey?.trim();
  if (!key && (isFalBase(params.base) || !loopbackUrl(new URL(params.base)))) throw Object.assign(new Error('原视频服务凭据不可用'), { code: 'GENERATION_CREDENTIAL_MISMATCH' });
  const original = videoRemote(params, remote, key), deadline = AbortSignal.any([signal, AbortSignal.timeout(20 * 60 * 1000)].filter(Boolean));
  let sources;
  if (isFalBase(params.base)) {
    const result = await resumeFalQueue({ ...falOptions, model: original.model, id: original.id, key, signal: deadline, onRemote });
    const media = falResultMedia({ kind: 'video', params, ...result, key });
    sources = videoSources(media, params, key);
  } else if (cloudMediaProvider(params.base)) {
    sources = [(await resumeCloudMedia({ kind: 'video', params, key, signal: deadline, request, onRemote, pollIntervalMs, remote: original })).source];
  } else {
    await pollCompatibleVideo({ params, settings, id: original.id, request, signal: deadline, onRemote, pollIntervalMs });
    sources = [{ kind: 'compatible-video', remoteId: original.id }];
  }
  return saveVideos({ params, settings, outputDir, signal: deadline, request, falOptions, port,
    outputs: sources.map((source, index) => ({ index, source })), remoteId: original.id, remote: original, publishCandidate });
}
export async function retrySaveVideoCandidate({ params, settings = {}, outputDir, signal, request = fetch, falOptions = {}, port, receipt, publishCandidate = rename }) {
  settings = { ...settings };
  params = originalVideoParams(params);
  const outputs = receipt?.outputs;
  if (!Array.isArray(outputs) || !outputs.length || outputs.length > (isFalBase(params.base) ? maxMediaOutputs : 1)) throw videoRecoveryUnavailable();
  for (const [index, output] of outputs.entries()) {
    if (output?.index !== index || !uuid.test(output.candidateId || '')) throw videoRecoveryUnavailable();
    if (output.complete === true) continue;
    if (receipt.remote) videoRemote(params, receipt.remote, settings.videoApiKey?.trim());
    if (!output.source || output.path !== undefined) throw videoRecoveryUnavailable();
    validateVideoOutputSource(output.source, { params, remote: receipt.remote, key: settings.videoApiKey?.trim() });
    if (output.source.kind === 'compatible-video' && !settings.videoApiKey?.trim() && !loopbackUrl(new URL(params.base))) throw Object.assign(new Error('原视频服务凭据不可用'), { code: 'GENERATION_CREDENTIAL_MISMATCH' });
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20 * 60 * 1000)].filter(Boolean));
  return saveVideos({ params, settings, outputDir, signal: deadline, request, falOptions, port, outputs, receipt,
    remoteId: receipt.remote?.id || outputs[0].source?.remoteId, remote: receipt.remote, publishCandidate });
}
