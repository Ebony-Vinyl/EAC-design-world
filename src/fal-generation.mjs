import { mediaFiles } from './generation-outputs.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { generationUrl, limitedBytes } from './generation-http.mjs';

export const FAL_BASE = 'https://queue.fal.run';
export const isFalBase = base => base === FAL_BASE;
export const falProfiles = Object.freeze({
  'fal-ai/flux/schnell': { kind: 'image' },
  'openai/gpt-image-2/edit': { kind: 'image', edits: true, requiresReference: true, maxReferences: 16, counts: [1], sizes: [] },
  'fal-ai/wan-25-preview/text-to-video': { kind: 'video', seconds: [5, 10], sizes: ['720p-16:9', '720p-9:16'] },
  'fal-ai/wan-25-preview/image-to-video': { kind: 'video', requiresReference: true, maxReferences: 1,
    seconds: [5, 10], sizes: [], resolutions: ['480p', '720p', '1080p'] },
});
export function falProfile(model, kind) {
  const profile = falProfiles[model];
  return profile?.kind === kind ? profile : null;
}
class FalError extends Error {}
const identifier = /^[A-Za-z0-9_-]{1,160}$/;
export function falMediaUrl(value, { key } = {}) {
  if (typeof value !== 'string' || value.length > 4096 || (key && (value.includes(key) || value.includes(encodeURIComponent(key))))) throw new FalError('fal 候选地址无效');
  const url = generationUrl(value);
  if (url.protocol !== 'https:' || [...url.searchParams.keys()].some(name => ['api_key', 'api-key', 'apikey', 'key', 'authorization', 'access_token'].includes(name.toLowerCase()))
    || (key && [...url.searchParams.values()].some(value => value.includes(key)))
    || !((url.hostname === 'fal.media' || url.hostname.endsWith('.fal.media')) || (url.hostname === 'storage.googleapis.com' && url.pathname.startsWith('/falserverless/'))) || url.port) throw new FalError('fal 候选地址不属于支持的媒体域名');
  return url;
}
export async function falJson(url, { request = fetch, signal, key, body, limit = 1024 * 1024 } = {}) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(120000)].filter(Boolean));
  try {
    const response = await request(url, { method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal,
      headers: { accept: 'application/json', ...(key ? { authorization: `Key ${key}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) { await response.body?.cancel(); throw new FalError(`fal 服务返回 HTTP ${response.status}，请检查模型、密钥或额度`); }
    const bytes = await limitedBytes(response, limit, signal);
    try { const value = JSON.parse(bytes.toString('utf8')); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(); return value; } catch { throw new FalError('fal 服务未返回有效 JSON'); }
  } catch (error) {
    if (signal?.aborted) { signal.throwIfAborted(); }
    if (error instanceof FalError) throw error;
    if (error?.message === '生成服务响应超过大小限制') throw new FalError('fal 服务响应超过大小限制');
    throw new FalError('fal 服务连接失败，请检查网络与配置');
  }
}

// Model-specific input is explicit. A catalog entry is not an inference schema.
export function falInput(kind, params, { images } = {}) {
  const profile = falProfile(params.model, kind);
  if (!profile) throw new FalError('此 fal 模型尚未适配参数，请选择标有已适配的模型');
  if (params.reference !== undefined || params.referenceImage !== undefined || params.referenceImages !== undefined) throw new FalError('参考图必须使用已验证的私有输入');
  let imageUrls;
  if (profile.requiresReference) {
    // Only the adapters supply this internal group after private ownership, hash
    // and raster decoding checks. Caller params never provide the payload bytes.
    if (!Array.isArray(images) || !images.length || images.length > profile.maxReferences
      || images.some(image => !Buffer.isBuffer(image?.bytes) || !image.bytes.length || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mime))) throw new FalError('此 fal 模型需要已验证的参考图');
    imageUrls = images.map(image => `data:${image.mime};base64,${image.bytes.toString('base64')}`);
  } else if (params.references !== undefined || (images !== undefined && (!Array.isArray(images) || images.length))) throw new FalError('当前 fal 模型不支持参考图');
  if (params.model === 'openai/gpt-image-2/edit') {
    if (params.count !== 1 || params.size !== undefined) throw new FalError('GPT 图像编辑仅支持 1 个候选，不能指定尺寸');
    return { prompt: params.prompt, image_urls: imageUrls };
  }
  if (kind === 'image') {
    const [width, height] = params.size.split('x').map(Number);
    return { prompt: params.prompt, num_images: params.count, image_size: { width, height }, output_format: 'png' };
  }
  if (profile.requiresReference) {
    if (params.size !== undefined || !profile.seconds.includes(params.seconds) || !profile.resolutions.includes(params.resolution)) throw new FalError('请选择 Wan 图生视频支持的时长与分辨率，不能指定尺寸');
    return { prompt: params.prompt, image_url: imageUrls[0], duration: String(params.seconds), resolution: params.resolution };
  }
  return { prompt: params.prompt, duration: String(params.seconds), resolution: '720p', aspect_ratio: params.size === '720p-16:9' ? '16:9' : '9:16' };
}
export function validateFalModel(model) {
  if (typeof model !== 'string' || model.length > 160
    || !/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+(?:\/(?:[A-Za-z0-9_-]+|v[0-9]+(?:\.[0-9]+)+))*$/.test(model)) throw new FalError('fal 模型路径无效');
  return model;
}
export function validateFalRemote({ model, id, key }) {
  validateFalModel(model);
  if (typeof id !== 'string' || !identifier.test(id) || (key && id.includes(key))) throw new FalError('fal 服务未返回有效任务 ID');
  return { id, provider: 'fal', model };
}
export function falQueueRoot({ model, id, key }) {
  validateFalRemote({ model, id, key });
  return `${FAL_BASE}/${model.split('/').slice(0, 2).join('/')}/requests/${id}`;
}
function validateTaskReply(reply, id) {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) throw new FalError('fal 服务返回了无效任务数据');
  if (reply.request_id !== undefined && reply.request_id !== id) throw new FalError('fal 状态的任务 ID 不匹配');
}
// This is the sole generation POST. Acceptance is usable only after every
// convenience URL has been checked, including the unused cancellation URL.
export async function submitFalQueue({ model, body, key, signal, request = fetch }) {
  validateFalModel(model);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new FalError('fal 生成参数无效');
  signal?.throwIfAborted();
  const accepted = await falJson(`${FAL_BASE}/${model}`, { request, signal, key, body });
  const remote = validateFalRemote({ model, id: accepted?.request_id, key });
  validateTaskReply(accepted, remote.id);
  const root = falQueueRoot({ ...remote, key });
  for (const [field, expected] of [['status_url', `${root}/status`], ['response_url', root], ['cancel_url', `${root}/cancel`]]) {
    if (accepted[field] !== undefined && accepted[field] !== expected) throw new FalError('fal 服务返回了不匹配的任务地址');
  }
  if (accepted.error || accepted.error_type || accepted.detail) throw new FalError('fal 提供方任务失败或取消，请在提供方查看任务详情');
  return remote;
}
export async function pollFalQueue({ model, id, key, signal, request = fetch, onRemote = async () => {}, pollIntervalMs = 2000 }) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(20 * 60 * 1000)].filter(Boolean));
  const root = falQueueRoot({ model, id, key });
  while (true) {
    signal?.throwIfAborted();
    const state = await falJson(`${root}/status`, { request, signal, key });
    validateTaskReply(state, id);
    if (state.error || state.error_type || state.detail) throw new FalError('fal 提供方任务失败或取消，请在提供方查看任务详情');
    if (!['IN_QUEUE', 'IN_PROGRESS', 'COMPLETED'].includes(state.status)) throw new FalError('fal 服务返回未知或失败的任务状态');
    await onRemote({ id, status: { IN_QUEUE: 'queued', IN_PROGRESS: 'in_progress', COMPLETED: 'completed' }[state.status], progress: state.status === 'COMPLETED' ? 100 : 0, provider: 'fal' });
    signal?.throwIfAborted();
    if (state.status === 'COMPLETED') return { id };
    await delay(pollIntervalMs, undefined, { signal });
  }
}
export async function readFalResult({ model, id, key, signal, request = fetch }) {
  const root = falQueueRoot({ model, id, key });
  signal?.throwIfAborted();
  const result = await falJson(root, { request, signal, key });
  validateTaskReply(result, id);
  if (result.error || result.error_type || result.detail) throw new FalError('fal 提供方生成失败，请在提供方查看任务详情');
  return { id, result };
}
export async function resumeFalQueue(options) {
  await pollFalQueue(options);
  return readFalResult(options);
}
export async function runFalQueue({ onAccepted = async () => {}, onRemote = async () => {}, ...options }) {
  const remote = await submitFalQueue(options);
  await onAccepted(remote);
  options.signal?.throwIfAborted();
  await onRemote({ id: remote.id, status: 'queued', progress: 0, provider: 'fal' });
  return resumeFalQueue({ ...options, id: remote.id, onRemote });
}
export function falResultMedia({ kind, params, id, result, key }) {
  if (kind === 'image') {
    if (!Array.isArray(result.images) || result.images.length !== params.count) throw new FalError('fal 返回的候选数量与请求不符');
    return { id, images: result.images.map(image => ({ url: falMediaUrl(image?.url, { key }).href })) };
  }
  const urls = mediaFiles(result, 'video').map(video => falMediaUrl(video.url, { key }).href);
  return { id, url: urls[0], ...(urls.length > 1 ? { urls } : {}) };
}
export async function generateFalMedia({ kind, params, images, ...options }) {
  const { id, result } = await runFalQueue({ ...options, model: params.model, body: falInput(kind, params, { images }) });
  return falResultMedia({ kind, params, id, result, key: options.key });
}
