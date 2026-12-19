import { mkdir, mkdtemp, readFile, writeFile, rename, rm, stat, lstat, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { probeMedia, runMediaProcess } from './media/index.mjs';
import { generationUrl as imageUrl, loopbackUrl as loopback, limitedBytes } from './generation-http.mjs';
import { isFalBase, falProfile, generateFalMedia, falMediaUrl, validateFalRemote, resumeFalQueue, falResultMedia } from './fal-generation.mjs';
import { cloudMediaProvider, cloudMediaStatus, cloudMediaUrl, generateCloudMedia, resumeCloudMedia, validateCloudMediaParams, validateCloudRemote } from './cloud-media.mjs';
import { normalizePrivateImages, readPrivateImages, privateImagePolicy, rasterImageType } from './private-image-inputs.mjs';

const maxImageBytes = 3 * 1024 * 1024;
const sizes = new Set(['1024x1024', '1536x1024', '1024x1536']);
export function validateImageSettings(settings) {
  const base = String(settings.imageApiBase || '').trim().replace(/\/+$/, '');
  const model = String(settings.imageModel || '').trim();
  if (base) imageUrl(base, { base: true });
  if (base.length > 2000 || model.length > 160 || /[\x00-\x1f\x7f]/.test(model)) throw new Error('图像服务地址或模型名称无效');
  return { base, model };
}
export function imageGenerationStatus(settings) {
  const { base, model } = validateImageSettings(settings);
  const cloud = cloudMediaStatus('image', settings);
  if (cloud) return { ...cloud, edits: false };
  if (isFalBase(base)) {
    const profile = falProfile(model, 'image');
    return { base, model, available: Boolean(settings.imageApiKey?.trim() && profile), provider: 'fal',
      edits: profile?.edits === true, requiresReference: profile?.requiresReference === true, maxReferences: profile?.maxReferences || 0,
      counts: profile?.counts || [1, 2, 3, 4], sizes: profile?.sizes || [...sizes],
      detail: !profile ? '请选择已适配的 fal 图像模型（FLUX Schnell 或 GPT Image 编辑）' : !settings.imageApiKey?.trim() ? '请在设置中填写 fal API Key' : '已配置 fal 图像服务' };
  }
  const available = Boolean(base && model && (settings.imageApiKey?.trim() || loopback(new URL(base))));
  return { base, model, available, edits: true, requiresReference: false, maxReferences: 1, counts: [1, 2, 3, 4], sizes: [...sizes],
    detail: available ? '已配置图像生成服务' : '请在设置中填写图像 API 地址、模型与密钥；本机服务可不填密钥' };
}
export function prepareImageGeneration(params = {}, settings, { internal = false } = {}) {
  if (Object.hasOwn(params, 'reference') || (!internal && Object.hasOwn(params, 'references'))) throw new Error('参考图摘要仅能由内部私有输入生成');
  if (internal && (params.referenceImage !== undefined || params.referenceImages !== undefined)) throw new Error('参考图必须先保存为私有输入');
  const provider = imageGenerationStatus(settings);
  if (!provider.available) throw new Error(provider.detail);
  if (typeof params.prompt !== 'string' || !params.prompt.trim() || params.prompt.length > 4000) throw new Error('图像描述须为 1 至 4000 字');
  const count = params.count === undefined ? provider.requiresReference ? 1 : provider.counts?.includes(2) ? 2 : provider.counts?.[0] ?? 2 : params.count;
  if (!Number.isInteger(count) || !provider.counts.includes(count)) throw new Error(provider.counts.length === 4 ? '每次生成 1 至 4 个候选' : `每次生成 ${provider.counts.join('、')} 个候选`);
  let size;
  if (!provider.sizes.length) {
    if (params.size !== undefined) throw new Error('当前图像模型不能指定尺寸');
  } else {
    size = params.size ?? '1024x1024';
    if (!provider.sizes.includes(size)) throw new Error('请选择支持的图像尺寸');
  }
  if (!provider.maxReferences && (params.references !== undefined || params.referenceImage !== undefined || params.referenceImages !== undefined)) throw new Error('当前图像模型不支持参考图');
  const references = internal ? params.references : normalizePrivateImages(params, { maxCount: provider.maxReferences || 1, required: provider.requiresReference });
  if (references !== undefined && (!Array.isArray(references) || !references.length || references.length > provider.maxReferences
    || (internal && !Object.hasOwn(params, 'references')))) throw new Error('参考图数量无效');
  if (provider.requiresReference && !references?.length) throw new Error('当前图像模型需要参考图');
  if (cloudMediaProvider(provider.base)) validateCloudMediaParams('image', { prompt: params.prompt.trim(), count, ...(size !== undefined ? { size } : {}), base: provider.base, model: provider.model });
  const credentialId = createHash('sha256').update(JSON.stringify(['image', provider.base, provider.model, String(settings.imageApiKey || '').trim()])).digest('hex');
  return { prompt: params.prompt.trim(), count, ...(size !== undefined ? { size } : {}), base: provider.base, model: provider.model, credentialId,
    ...(references ? internal ? { references: references.map(reference => ({ ...reference })) } : { referenceImages: references } : {}) };
}
async function verifiedBytes(candidate, label = '候选图片') {
  const info = await stat(candidate.path);
  if (info.size !== candidate.bytes || info.size > maxImageBytes) throw new Error(`${label}已变化，请重新生成`);
  const bytes = await readFile(candidate.path);
  if (createHash('sha256').update(bytes).digest('hex') !== candidate.sha256) throw new Error(`${label}已变化，请重新生成`);
  return bytes;
}
async function decodeRaster(path, signal) {
  const metadata = await probeMedia(path, { signal });
  if (!metadata.width || !metadata.height || metadata.width * metadata.height > 16 * 1024 * 1024) throw new Error('图片尺寸无效或超过 1600 万像素');
  await runMediaProcess('ffmpeg', ['-nostdin', '-xerror', '-v', 'error', '-i', path, '-frames:v', '1', '-f', 'null', '-'], { signal, timeout: 30000 });
  return metadata;
}
export function validateImageOutputSource(value, { nativeFal = false, key } = {}) {
  if (typeof value !== 'string' || value.length > 4096 || (key && (value.includes(key) || value.includes(encodeURIComponent(key))))) throw new Error('候选图片地址无效');
  const url = nativeFal ? falMediaUrl(value, { key }) : imageUrl(value);
  if ([...url.searchParams.keys()].some(name => ['api_key', 'api-key', 'apikey', 'key', 'authorization', 'access_token'].includes(name.toLowerCase()))
    || (key && [...url.searchParams.values()].some(value => value.includes(key)))) throw new Error('候选图片地址不能包含服务凭据');
  return { kind: 'url', url: url.href };
}
const candidateIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function allocatedImageId(allocation, outputDir, index) {
  if (allocation.candidateId !== undefined) {
    if (!candidateIdPattern.test(allocation.candidateId)) throw new Error('图像恢复候选标识无效');
    return allocation.candidateId;
  }
  // The original bound directory and batch index stay stable across attempts,
  // including ports which allocate a fresh token for each partial download.
  const hash = createHash('sha256').update(JSON.stringify(['eac-image-candidate/v1', outputDir, index])).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
async function imageNetwork(request, url, options, signal) {
  try { return await request(url, options); }
  catch { signal.throwIfAborted(); throw new Error('图像服务连接失败，请检查 API 地址和网络'); }
}
async function imageBody(response, limit, signal) {
  try { return await limitedBytes(response, limit, signal); }
  catch { signal.throwIfAborted(); throw new Error('图像服务响应传输失败或超过大小限制'); }
}
export async function validateGeneratedImage(path, signal) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > maxImageBytes) throw new Error();
    const bytes = await readFile(path);
    if (bytes.length !== info.size) throw new Error();
    const type = rasterImageType(bytes), metadata = await decodeRaster(path, signal);
    return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), mime: `image/${type}`,
      media: { width: metadata.width, height: metadata.height } };
  } catch { signal?.throwIfAborted(); throw new Error('候选图片须为可解码且不超过 3 MB 的 PNG、JPEG 或 WebP'); }
}
function imageRecoveryUnavailable() {
  return Object.assign(new Error('此图像任务没有可用的恢复材料'), { code: 'RECOVERY_UNAVAILABLE' });
}
function originalImageParams(params) {
  if (!params || typeof params.base !== 'string' || typeof params.model !== 'string' || !params.model
    || params.base.length > 2000 || params.model.length > 160 || /[\x00-\x1f\x7f]/.test(params.model)
    || !Number.isInteger(params.count) || params.count < 1 || params.count > 4 || typeof params.prompt !== 'string' || !params.prompt.trim() || params.prompt.length > 4000
    || params.reference !== undefined || params.referenceImage !== undefined || params.referenceImages !== undefined) throw imageRecoveryUnavailable();
  imageUrl(params.base, { base: true });
  if (cloudMediaProvider(params.base)) { validateCloudMediaParams('image', params); return { ...params }; }
  const profile = isFalBase(params.base) ? falProfile(params.model, 'image') : null;
  if (isFalBase(params.base) && !profile) throw imageRecoveryUnavailable();
  if (profile?.counts && !profile.counts.includes(params.count)) throw imageRecoveryUnavailable();
  if (profile?.sizes?.length === 0 ? params.size !== undefined : !sizes.has(params.size)) throw imageRecoveryUnavailable();
  return { ...params };
}
function imageRecoveryRemote(params, remote, key) {
  if (cloudMediaProvider(params.base)) return validateCloudRemote({ kind: 'image', params, remote, key });
  if (remote?.provider !== 'fal' || remote.model !== params.model) throw imageRecoveryUnavailable();
  return validateFalRemote({ model: params.model, id: remote.id, key });
}
function checkedImageSource(value, params, key) {
  const cloud = cloudMediaProvider(params.base);
  return cloud ? { kind: 'url', url: cloudMediaUrl(value, { provider: cloud.id, key }).href }
    : validateImageOutputSource(value, { nativeFal: isFalBase(params.base), key });
}
function imageOutputs(payload, params, key) {
  if (!Array.isArray(payload?.data) || payload.data.length !== params.count) throw new Error('图像服务返回的候选数量与请求不符');
  return payload.data.map((item, index) => {
    if (typeof item?.b64_json === 'string') {
      if (item.b64_json.length > 4 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.b64_json)) throw new Error('候选图片的 base64 内容无效或超过 3 MB');
      const inline = Buffer.from(item.b64_json, 'base64');
      if (!inline.length || inline.length > maxImageBytes || inline.toString('base64') !== item.b64_json) throw new Error('候选图片的 base64 内容无效或超过 3 MB');
      return { index, inline };
    }
    if (typeof item?.url === 'string') return { index, source: checkedImageSource(item.url, params, key) };
    throw new Error('图像服务没有返回候选图片');
  });
}
async function checkpointImageSources(port, outputs, signal) {
  const sources = outputs.filter(output => output.source).map(({ index, source }) => ({ index, source }));
  if (sources.length && port) { signal.throwIfAborted(); await port.checkpoint({ kind: 'output_sources', outputs: sources }); signal.throwIfAborted(); }
}
async function imageFileWrite(path, bytes, signal, allocated = false) {
  const flag = allocated ? constants.O_RDWR | (constants.O_NOFOLLOW || 0) : 'wx';
  try { signal.throwIfAborted(); await writeFile(path, bytes, { flag, mode: 0o600 }); }
  catch { signal.throwIfAborted(); throw Object.assign(new Error('图像文件暂存失败，请检查输出目录'), { code: 'GENERATION_SAVE_FAILED' }); }
}
async function sealedImageBytes(output, port, signal) {
  if (!port || !isAbsolute(output.path || '') || !candidateIdPattern.test(output.candidateId || '')
    || !Number.isInteger(output.bytes) || output.bytes <= 0 || output.bytes > maxImageBytes || !/^[a-f0-9]{64}$/.test(output.sha256 || '')) throw imageRecoveryUnavailable();
  try {
    const info = await lstat(output.path);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== output.bytes) throw new Error();
    const bytes = await readFile(output.path);
    signal.throwIfAborted();
    if (bytes.length !== output.bytes || createHash('sha256').update(bytes).digest('hex') !== output.sha256) throw new Error();
    return bytes;
  } catch { signal.throwIfAborted(); throw new Error('图像恢复文件已变化或不可读取'); }
}
// Generation, remote resume and local retry share exactly the same validation
// and all-or-none publication. A sealed port file is never renamed or deleted.
async function saveImageOutputs({ params, settings = {}, outputDir, signal, request = fetch, falOptions = {}, port, outputs }) {
  let stage, published = false;
  const publicationStage = async () => {
    try { await mkdir(outputDir, { recursive: true }); return await mkdtemp(join(outputDir, '.stage-')); }
    catch { throw Object.assign(new Error('无法创建图像输出目录'), { code: 'GENERATION_SAVE_FAILED' }); }
  };
  try {
    if (!port) stage = await publicationStage();
    const candidates = [], copies = [];
    for (const output of outputs) {
      signal.throwIfAborted();
      let allocation, sealed = false;
      try {
        if (port && !output.complete) {
          allocation = await port.output.allocate({ index: output.index });
          if (!allocation || typeof allocation.token !== 'string' || !allocation.token || !isAbsolute(allocation.path || '')) throw imageRecoveryUnavailable();
          signal.throwIfAborted();
        }
        let bytes;
        if (output.complete) bytes = await sealedImageBytes(output, port, signal);
        else if (output.inline) bytes = output.inline;
        else {
          const source = checkedImageSource(output.source?.url, params, settings.imageApiKey?.trim());
          const response = await imageNetwork(isFalBase(params.base) ? falOptions.request || request : request, source.url, { signal, redirect: 'error' }, signal);
          if (!response.ok) { await response.body?.cancel(); throw new Error(`候选图片下载失败：HTTP ${response.status}`); }
          bytes = await imageBody(response, maxImageBytes, signal);
        }
        if (!bytes.length || bytes.length > maxImageBytes) throw new Error('候选图片须为非空且不超过 3 MB');
        const type = rasterImageType(bytes);
        if (output.candidateId && allocation?.candidateId && output.candidateId !== allocation.candidateId) throw imageRecoveryUnavailable();
        const id = output.candidateId || (allocation ? allocatedImageId(allocation, outputDir, output.index) : randomUUID());
        const filename = `${id}.${type === 'jpeg' ? 'jpg' : type}`;
        const rawPath = output.complete ? output.path : allocation?.path || join(stage, filename);
        if (!output.complete) await imageFileWrite(rawPath, bytes, signal, !!allocation);
        const checked = await validateGeneratedImage(rawPath, signal);
        if (output.complete && (checked.mime !== output.mime || checked.media.width !== output.media?.width || checked.media.height !== output.media?.height)) throw new Error('图像恢复文件的媒体信息不匹配');
        if (allocation) {
          signal.throwIfAborted();
          await port.output.seal({ token: allocation.token, ...checked });
          sealed = true;
          signal.throwIfAborted();
        }
        if (port) copies.push({ bytes, filename, checked });
        candidates.push({ id, path: join(outputDir, 'candidates', filename), mime: checked.mime, ...checked.media, bytes: checked.bytes, sha256: checked.sha256 });
      } finally {
        if (allocation && !sealed) await port.output.discardPartial({ token: allocation.token }).catch(() => {});
      }
    }
    signal.throwIfAborted();
    if (port) {
      stage = await publicationStage();
      for (const { bytes, filename, checked } of copies) {
        const staged = join(stage, filename);
        await imageFileWrite(staged, bytes, signal);
        const copy = await validateGeneratedImage(staged, signal);
        if (copy.bytes !== checked.bytes || copy.sha256 !== checked.sha256) throw new Error('图像发布副本校验失败');
      }
    }
    try {
      // A recovery can reuse a complete identical prior publication; it must
      // never replace a different batch or silently overwrite candidate bytes.
      let existing;
      try { existing = await lstat(join(outputDir, 'candidates')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (existing) {
        if (!port || !existing.isDirectory() || existing.isSymbolicLink()) throw new Error();
        const names = await readdir(join(outputDir, 'candidates'));
        if (names.length !== candidates.length) throw new Error();
        for (const candidate of candidates) {
          const checked = await validateGeneratedImage(candidate.path, signal);
          if (checked.sha256 !== candidate.sha256 || checked.bytes !== candidate.bytes) throw new Error();
        }
        await rm(stage, { recursive: true, force: true });
      } else await rename(stage, join(outputDir, 'candidates'));
    } catch { signal.throwIfAborted(); throw Object.assign(new Error('图像候选发布失败或目标已存在不同内容'), { code: 'GENERATION_SAVE_FAILED' }); }
    published = true;
    signal.throwIfAborted();
    return { candidates, model: params.model, prompt: params.prompt, ...(params.size !== undefined ? { size: params.size } : {}),
      ...(params.references?.length ? { references: params.references.map(({ mime, bytes, sha256, width, height }) => ({ mime, bytes, sha256, width, height })) } : {}) };
  } finally { if (stage && !published) await rm(stage, { recursive: true, force: true }).catch(() => {}); }
}
// Protected legacy wrapper: without a port it keeps the original prepare/check
// contract and publication/cleanup behavior.
export async function generateImageCandidates({ params, settings, outputDir, privateInputs, signal, request = fetch, falOptions = {}, onRemote, port, idempotencyKey }) {
  settings = { ...settings };
  if (!port) {
    const checked = prepareImageGeneration(params, settings, { internal: true });
    if (!Object.hasOwn(params, 'credentialId') || checked.credentialId !== params.credentialId) throw new Error('图像服务设置已变化，请重新提交生成任务');
    params = checked;
  } else params = originalImageParams(params);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(180000)].filter(Boolean));
  deadline.throwIfAborted();
  if (params.references && (!privateInputs?.root || !privateInputs?.jobId)) throw new Error('参考图缺少私有输入位置');
  const images = params.references ? await readPrivateImages({ root: privateInputs.root, jobId: privateInputs.jobId,
    summaries: params.references, policy: privateImagePolicy, signal: deadline }) : [];
  try { await mkdir(outputDir, { recursive: true }); } catch { throw Object.assign(new Error('无法创建图像输出目录'), { code: 'GENERATION_SAVE_FAILED' }); }
  if (!settings.imageApiKey?.trim() && (isFalBase(params.base) || !loopback(new URL(params.base)))) throw Object.assign(new Error('原图像服务凭据不可用'), { code: 'GENERATION_CREDENTIAL_MISMATCH' });
  let payload;
  if (isFalBase(params.base)) {
    const result = await generateFalMedia({ ...falOptions, kind: 'image', params, images, key: settings.imageApiKey.trim(), signal: deadline, onRemote,
      onAccepted: async remote => { if (port) { deadline.throwIfAborted(); await port.checkpoint({ kind: 'remote', remote }); deadline.throwIfAborted(); } } });
    payload = { data: result.images };
  } else if (cloudMediaProvider(params.base)) {
    const result = await generateCloudMedia({ kind: 'image', params, key: settings.imageApiKey.trim(), signal: deadline, request,
      onRemote, idempotencyKey, onAccepted: async remote => {
        if (port) { deadline.throwIfAborted(); await port.checkpoint({ kind: 'remote', remote }); deadline.throwIfAborted(); }
      } });
    payload = { data: result.images };
  } else {
    const headers = settings.imageApiKey?.trim() ? { authorization: `Bearer ${settings.imageApiKey.trim()}` } : {};
    let body;
    if (images.length) {
      const image = images[0]; body = new FormData();
      for (const [key, value] of Object.entries({ model: params.model, prompt: params.prompt, n: params.count, size: params.size })) body.set(key, String(value));
      body.set('image', new Blob([image.bytes], { type: image.mime }), `reference.${image.mime.split('/')[1]}`);
    } else { headers['content-type'] = 'application/json'; body = JSON.stringify({ model: params.model, prompt: params.prompt, n: params.count, size: params.size }); }
    deadline.throwIfAborted();
    const response = await imageNetwork(request, `${params.base}/images/${images.length ? 'edits' : 'generations'}`, { method: 'POST', redirect: 'error', signal: deadline, headers, body }, deadline);
    if (!response.ok) { await response.body?.cancel(); throw new Error(`图像生成服务返回 HTTP ${response.status}，请检查服务配置或额度`); }
    const raw = await imageBody(response, 18 * 1024 * 1024, deadline);
    try { payload = JSON.parse(raw.toString('utf8')); } catch { throw new Error('图像服务未返回有效 JSON'); }
  }
  const outputs = imageOutputs(payload, params, settings.imageApiKey?.trim());
  await checkpointImageSources(port, outputs, deadline);
  return saveImageOutputs({ params, settings, outputDir, signal: deadline, request, falOptions, port, outputs });
}
export async function resumeImageCandidates({ params, settings = {}, outputDir, signal, onRemote, falOptions = {}, port, remote, request = fetch }) {
  settings = { ...settings };
  params = originalImageParams(params);
  const cloud = cloudMediaProvider(params.base);
  if (!isFalBase(params.base) && !cloud) throw imageRecoveryUnavailable();
  const key = settings.imageApiKey?.trim();
  if (!key) throw Object.assign(new Error('原图像服务凭据不可用'), { code: 'GENERATION_CREDENTIAL_MISMATCH' });
  const original = imageRecoveryRemote(params, remote, key);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(180000)].filter(Boolean));
  const media = cloud ? await resumeCloudMedia({ kind: 'image', params, key, signal: deadline, onRemote, remote: original, request })
    : falResultMedia({ kind: 'image', params, ...await resumeFalQueue({ ...falOptions, model: original.model, id: original.id, key, signal: deadline, onRemote }), key });
  const outputs = imageOutputs({ data: media.images }, params, key);
  await checkpointImageSources(port, outputs, deadline);
  return saveImageOutputs({ params, settings, outputDir, signal: deadline, request, falOptions, port, outputs });
}
export async function retrySaveImageCandidates({ params, settings = {}, outputDir, signal, falOptions = {}, port, receipt, request = fetch }) {
  settings = { ...settings };
  params = originalImageParams(params);
  if (!Array.isArray(receipt?.outputs) || receipt.outputs.length !== params.count) throw imageRecoveryUnavailable();
  const outputs = receipt.outputs.map((output, index) => {
    if (output?.index !== index || !candidateIdPattern.test(output.candidateId || '')) throw imageRecoveryUnavailable();
    if (output.source !== undefined && output.complete !== true) {
      if (output.source?.kind !== 'url') throw imageRecoveryUnavailable();
      checkedImageSource(output.source.url, params, settings.imageApiKey?.trim());
    }
    if (output.complete !== true && !output.source) throw imageRecoveryUnavailable();
    if (output.complete !== true && output.path !== undefined) throw imageRecoveryUnavailable();
    return { ...output };
  });
  if (new Set(outputs.map(output => output.candidateId)).size !== outputs.length) throw imageRecoveryUnavailable();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(180000)].filter(Boolean));
  return saveImageOutputs({ params, settings, outputDir, signal: deadline, request, falOptions, port, outputs });
}
export async function readImageCandidate(candidate) {
  const bytes = await verifiedBytes(candidate);
  return { ...candidate, src: `data:${candidate.mime};base64,${bytes.toString('base64')}` };
}
