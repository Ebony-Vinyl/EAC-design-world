import { setTimeout as delay } from 'node:timers/promises';
import { generationUrl, limitedBytes } from './generation-http.mjs';

// Reviewed text-only profiles. Provider model names alone are not protocols.
// https://atlascloud.ai/docs/en/predictions
// https://wavespeed.ai/docs/submit-task and https://wavespeed.ai/docs/get-result
// https://open-design.ai/zh/help/cloud-api (workspace media API)
const wan = 'alibaba/wan-2.5/text-to-video';
export const cloudMediaProviders = Object.freeze([
  Object.freeze({ id: 'atlas', name: 'Atlas Cloud', base: 'https://api.atlascloud.ai/api/v1',
    image: 'google/nano-banana-2/text-to-image', video: wan }),
  Object.freeze({ id: 'wavespeed', name: 'WaveSpeed', base: 'https://api.wavespeed.ai/api/v3',
    image: 'wavespeed-ai/flux-dev', video: wan }),
  Object.freeze({ id: 'opendesign', name: 'OpenDesign Cloud', base: 'https://amr-link.open-design.ai/api/v1/media',
    image: 'gpt-image-2.6-flare', video: 'doubao-seedance-2-5-260628' }),
]);

export const cloudMediaProvider = base => cloudMediaProviders.find(item => item.base === base);
// Extend the engine's existing versioned identity table. Atlas and WaveSpeed
// both expose Wan under the same model ID, so endpoint and kind are mandatory.
export const cloudRequestProfiles = Object.freeze(Object.fromEntries(cloudMediaProviders.flatMap(({ id, base, image, video }) =>
  Object.entries({ image, video }).map(([kind, model]) => [`${id}-${kind}/v1`, Object.freeze({
    type: `${kind}-generate`, domain: kind === 'image' ? 'design' : 'video', slot: `${kind}ApiKey`,
    protocol: `${id}-media`, provider: id, base, model,
  })]))));

export function cloudRequestProfile(type, params) {
  const provider = cloudMediaProvider(params?.base);
  if (!provider) return null;
  const kind = type === 'image-generate' ? 'image' : type === 'video-generate' ? 'video' : null;
  if (!kind || params.model !== provider[kind]) throw new CloudMediaError('不支持的云端媒体模型或服务地址');
  return `${provider.id}-${kind}/v1`;
}

export function matchesCloudBinding(kind, binding) {
  const profile = cloudRequestProfiles[`${binding?.provider}-${kind}/v1`];
  return Boolean(profile && profile.base === binding.base && profile.protocol === binding.protocol
    && profile.slot === binding.credentialSlot && profile.model === binding.fullModelEndpoint);
}
const taskId = /^[A-Za-z0-9_-]{1,160}$/;
const terminal = new Set(['failed', 'canceled', 'cancelled', 'timeout', 'expired', 'deleted', 'rejected']);
const pending = new Set(['created', 'pending', 'queued', 'processing', 'running', 'in_progress', 'submitted', 'waiting']);
class CloudMediaError extends Error {}

export function cloudMediaStatus(kind, settings) {
  if (!['image', 'video'].includes(kind)) throw new CloudMediaError('不支持的云端媒体类型');
  const base = String(settings[`${kind}ApiBase`] || '').trim().replace(/\/+$/, '');
  const provider = cloudMediaProvider(base);
  if (!provider) return null;
  const model = String(settings[`${kind}Model`] || '').trim();
  const available = model === provider[kind] && Boolean(settings[`${kind}ApiKey`]?.trim());
  const controls = kind === 'image'
    ? { edits: false, counts: [1], sizes: provider.id === 'opendesign' ? [] : ['1024x1024'] }
    : provider.id === 'opendesign' ? { seconds: [5], sizes: ['1280x720'] }
      : { seconds: [5, 10], sizes: ['1280x720', '720x1280'] };
  return { base, model, provider: provider.id, available, ...controls, requiresReference: false, maxReferences: 0,
    detail: model !== provider[kind] ? `请选择已适配的 ${provider.name} 模型 ${provider[kind]}`
      : available ? `已配置 ${provider.name}，权限与额度以服务响应为准` : `请配置 ${provider.name} 凭据` };
}

function profileFor(kind, params) {
  const provider = cloudMediaProvider(params?.base);
  if (!provider || !['image', 'video'].includes(kind) || params.model !== provider[kind]) throw new CloudMediaError('不支持的云端媒体模型或服务地址');
  return provider;
}

export function validateCloudMediaParams(kind, params) {
  submitBody(profileFor(kind, params), kind, params);
  return { ...params };
}

function submitBody(provider, kind, params) {
  const { model, count, seconds, size } = params;
  const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : '';
  if (!prompt || prompt.length > 4000 || ['reference', 'references', 'referenceImage', 'referenceImages', 'resolution'].some(name => params[name] !== undefined)) {
    throw new CloudMediaError('当前云端模型仅支持文字提示');
  }
  const invalid = () => new CloudMediaError('当前云端模型不支持所选数量、时长或尺寸');
  if (kind === 'image') {
    if (count !== 1 || seconds !== undefined) throw invalid();
    if (provider.id === 'opendesign') {
      if (size !== undefined) throw invalid();
      return { model, prompt, output: { aspect_ratio: '16:9', resolution: '2K' }, output_format: 'png', n: 1 };
    }
    if (size !== '1024x1024') throw invalid();
    return provider.id === 'atlas' ? { model, prompt, aspect_ratio: '1:1', resolution: '1k', output_format: 'png' }
      : { prompt, size: '1024*1024', enable_sync_mode: false, enable_base64_output: false };
  }
  if (count !== undefined || ![5, 10].includes(seconds) || !['1280x720', '720x1280'].includes(size)) throw invalid();
  if (provider.id === 'opendesign') {
    if (seconds !== 5 || size !== '1280x720') throw invalid();
    return { model, prompt, duration: seconds, resolution: '720p' };
  }
  return { ...(provider.id === 'atlas' ? { model } : {}), prompt, duration: seconds, size: size.replace('x', '*') };
}

export function validateCloudRemote({ kind, params, remote, key }) {
  const provider = profileFor(kind, params);
  if (remote?.provider !== provider.id || remote.model !== params.model || typeof remote.id !== 'string'
    || !taskId.test(remote.id) || (key && remote.id.includes(key))) throw new CloudMediaError('云端媒体任务标识或绑定无效');
  return { id: remote.id, provider: provider.id, model: params.model };
}

// Only provider-owned HTTPS URLs are eligible for a credential-free download.
// Signed URLs remain private output sources, never progress or public results.
export function cloudMediaUrl(value, { provider, key } = {}) {
  const invalid = () => new CloudMediaError('云端媒体下载地址无效');
  if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x20\x7f\\]/.test(value)) throw invalid();
  const url = generationUrl(value);
  const host = cloudMediaProviders.find(item => item.id === provider);
  if (!host || url.protocol !== 'https:' || url.port || url.hostname === new URL(host.base).hostname) throw invalid();
  const domains = provider === 'atlas' ? ['atlascloud.ai'] : provider === 'wavespeed' ? ['wavespeed.ai', 'wavespeed.net'] : ['open-design.ai'];
  if (!domains.some(domain => url.hostname.endsWith(`.${domain}`))) throw invalid();
  let decoded;
  try { decoded = decodeURIComponent(value); } catch { throw invalid(); }
  if ((key && (value.includes(key) || decoded.includes(key))) || [...url.searchParams].some(([name, item]) =>
    /^(api[_-]?key|key|authorization|access_token)$/i.test(name) || (key && item.includes(key)))) throw invalid();
  return url;
}

function taskPath(provider, kind, id) {
  if (provider.id === 'atlas') return id ? `/model/prediction/${id}` : kind === 'image' ? '/model/generateImage' : '/model/generateVideo';
  if (provider.id === 'wavespeed') return id ? `/predictions/${id}/result` : `/${provider[kind]}`;
  if (id) return `/${kind}s/tasks/${id}`;
  return kind === 'image' ? '/images/generations' : '/videos/tasks';
}

function bearer(key) {
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(key)) throw new CloudMediaError('云端媒体凭据不可用');
  return `Bearer ${key}`;
}

async function taskRequest({ provider, kind, key, signal, request, id, body, idempotencyKey }) {
  const headers = { accept: 'application/json', authorization: bearer(key) };
  const workspace = provider.id === 'opendesign';
  if (body) {
    headers['content-type'] = 'application/json';
    if (workspace) {
      if (typeof idempotencyKey !== 'string' || !taskId.test(idempotencyKey)) throw new CloudMediaError('OpenDesign Cloud 需要稳定的任务幂等键');
      headers['idempotency-key'] = idempotencyKey;
    }
  }
  signal.throwIfAborted();
  try {
    const response = await request(provider.base + taskPath(provider, kind, id), {
      method: body ? 'POST' : 'GET', headers, ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new CloudMediaError(`${provider.name} 服务返回 HTTP ${response.status}，请检查模型、密钥或额度`);
    }
    const result = JSON.parse((await limitedBytes(response, 1024 * 1024, signal)).toString('utf8'));
    const data = workspace ? result : result?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data) || (data.model && data.model !== provider[kind])
      || (result.code != null && ![0, 200].includes(result.code))) throw new CloudMediaError('云端媒体任务响应无效');
    const progress = Number.isFinite(data.progress) && data.progress >= 0 && data.progress <= 100 ? data.progress : 0;
    return { id: workspace ? data.task_id : data.id, status: data.status, outputs: workspace ? data.assets : data.outputs, progress };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof CloudMediaError) throw error;
    throw new CloudMediaError(body ? '云端媒体提交结果未知，请先核对服务记录' : '云端媒体任务查询失败');
  }
}

function resultMedia({ provider, kind, key }, { id, outputs }) {
  if (provider.id === 'opendesign' && kind === 'video') return { id, source: { kind: 'opendesign-video', remoteId: id } };
  if (!Array.isArray(outputs) || outputs.length !== 1) throw new CloudMediaError('云端媒体结果数量无效');
  const value = provider.id === 'opendesign' ? outputs[0]?.url : outputs[0];
  const url = cloudMediaUrl(value, { provider: provider.id, key }).href;
  return kind === 'image' ? { id, images: [{ url }] } : { id, source: { kind: 'url', url } };
}

async function watchTask(options, remote, initial) {
  const { provider, signal, onRemote = async () => {}, pollIntervalMs = 2000 } = options;
  let data = initial;
  for (;;) {
    signal.throwIfAborted();
    data ??= await taskRequest({ ...options, id: remote.id });
    if (data.id !== remote.id) throw new CloudMediaError('云端媒体任务 ID 不匹配');
    if (terminal.has(data.status)) {
      await onRemote({ id: remote.id, provider: provider.id, status: 'failed', progress: data.progress });
      throw new CloudMediaError(`${provider.name} 生成失败或任务已结束`);
    }
    const done = (data.status === 'succeeded' && provider.id !== 'wavespeed') || (data.status === 'completed' && provider.id !== 'opendesign');
    if (!done && !pending.has(data.status) && !(initial === data && data.status === undefined)) throw new CloudMediaError('云端媒体任务状态无效');
    const queued = ['created', 'pending', 'queued', 'submitted', 'waiting', undefined].includes(data.status);
    await onRemote({ id: remote.id, provider: provider.id, status: done ? 'completed' : queued ? 'queued' : 'in_progress', progress: done ? 100 : data.progress });
    signal.throwIfAborted();
    if (done) return resultMedia(options, data);
    await delay(pollIntervalMs, undefined, { signal });
    data = null;
  }
}

function taskOptions({ kind, params, request = fetch, key, signal, onRemote, pollIntervalMs, timeoutMs = 600000 }) {
  return { kind, provider: profileFor(kind, params), request, key, onRemote, pollIntervalMs,
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)].filter(Boolean)) };
}

export async function generateCloudMedia(options) {
  const { kind, params, key, idempotencyKey, onAccepted = async () => {} } = options;
  const task = taskOptions(options);
  const body = submitBody(task.provider, kind, params);
  const initial = await taskRequest({ ...task, body, idempotencyKey });
  const remote = validateCloudRemote({ kind, params, key, remote: { id: initial.id, provider: task.provider.id, model: params.model } });
  await onAccepted({ ...remote });
  return watchTask(task, remote, initial);
}

// Recovery has no path to a paid POST, even when passed submission options.
export async function resumeCloudMedia(options) {
  return watchTask(taskOptions(options), validateCloudRemote(options));
}

export function cloudVideoSource(source, { params, remote, key }) {
  const provider = profileFor('video', params);
  if (provider.id === 'opendesign') {
    const task = validateCloudRemote({ kind: 'video', params, remote, key });
    if (source?.kind !== 'opendesign-video' || source.remoteId !== task.id) throw new CloudMediaError('云端视频任务来源不匹配');
    return { kind: source.kind, remoteId: task.id };
  }
  if (source?.kind !== 'url') throw new CloudMediaError('云端视频来源无效');
  return { kind: 'url', url: cloudMediaUrl(source.url, { provider: provider.id, key }).href };
}

// Return a stream to the existing bounded video staging/decoding path. Only the
// pinned workspace task's content endpoint receives a credential, never a CDN.
export async function cloudVideoResponse({ source, params, remote, key, request = fetch, signal }) {
  const checked = cloudVideoSource(source, { params, remote, key });
  const provider = cloudMediaProvider(params.base);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(180000)].filter(Boolean));
  deadline.throwIfAborted();
  try {
    let url = checked.url;
    if (checked.kind === 'opendesign-video') {
      const response = await request(`${provider.base}/videos/tasks/${checked.remoteId}/content`, {
        method: 'GET', headers: { authorization: bearer(key) }, redirect: 'manual', signal: deadline });
      if (response.ok) return response;
      await response.body?.cancel();
      if (![301, 302, 303, 307, 308].includes(response.status)) throw new CloudMediaError('云端视频下载失败');
      url = cloudMediaUrl(response.headers.get('location'), { provider: provider.id, key }).href;
    }
    deadline.throwIfAborted();
    const response = await request(url, { method: 'GET', redirect: 'error', signal: deadline });
    if (response.ok) return response;
    await response.body?.cancel();
    throw new CloudMediaError('云端视频下载失败');
  } catch {
    deadline.throwIfAborted();
    throw new CloudMediaError('云端视频下载失败');
  }
}
