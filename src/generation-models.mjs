import { createHash } from 'node:crypto';
import { generationUrl, limitedBytes, loopbackUrl } from './generation-http.mjs';
import { FAL_BASE, isFalBase, falProfile, falProfiles } from './fal-generation.mjs';
import { cloudMediaProvider, cloudMediaProviders } from './cloud-media.mjs';

// Presets select an explicit protocol. Directory membership is not generation
// capability: compatible services accept manual IDs; fal uses reviewed profiles.
class CatalogError extends Error {}
const providers = [
  { id: 'openai', name: 'OpenAI', base: 'https://api.openai.com/v1' },
  { id: 'compatible', name: '自定义兼容服务', base: '' },
  { id: 'local', name: '本机兼容服务', base: 'http://127.0.0.1:8000/v1' },
  { id: 'fal', name: 'fal.ai', base: FAL_BASE },
  ...cloudMediaProviders.map(({ id, name, base }) => ({ id, name, base })),
];
export function generationProviders() {
  return structuredClone(providers);
}
export function generationPresets(base, kind) {
  if (!['image', 'video'].includes(kind)) return [];
  if (isFalBase(base)) return Object.keys(falProfiles).filter(id => falProfile(id, kind));
  if (base === providers[0].base) return [kind === 'image' ? 'gpt-image-1' : 'sora-2'];
  const provider = cloudMediaProvider(base);
  return provider ? [provider[kind]] : [];
}
export function modelCatalogConfig(settings, kind) {
  if (!['image', 'video'].includes(kind)) throw new CatalogError('模型目录 kind 必须为 image 或 video');
  const base = String(settings[`${kind}ApiBase`] || '').trim().replace(/\/+$/, '');
  const key = String(settings[`${kind}ApiKey`] || '').trim();
  if (base) generationUrl(base, { base: true });
  const identity = [kind, base, key];
  if (settings.generationConnectionIds?.[kind]) identity.push(settings.generationConnectionIds[kind]);
  return { kind, base, key, identity: createHash('sha256').update(JSON.stringify(identity)).digest('hex') };
}
export function modelCatalogView(settings, kind, cached) {
  const config = modelCatalogConfig(settings, kind);
  const selectedModel = settings[`${kind}Model`] || '';
  const cloud = cloudMediaProvider(config.base);
  const matches = !cloud && cached?.identity === config.identity;
  const presets = generationPresets(config.base, kind);
  const models = [], seen = new Set();
  const add = (id, source) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    models.push({ id, source, ...(isFalBase(config.base) || cloud ? { supported: presets.includes(id) } : {}) });
  };
  for (const model of matches ? cached.models : []) add(model.id, 'catalog');
  for (const id of presets) add(id, 'preset');
  add(selectedModel, 'selected');
  return { kind, base: config.base, selectedModel, providers: generationProviders(), models,
    ...(cloud ? { presetOnly: true } : {}),
    refreshedAt: matches ? cached.refreshedAt : null,
    detail: cloud ? `${cloud.name} 仅列出已适配预设，未查询账户权限或额度。` : isFalBase(config.base) ? 'fal 公开目录不证明模型权限或额度；仅已适配模型可生成，选择后需要保存设置。' : '目录不声明模型的生成能力；图像须支持 Images，视频须支持 Videos，具体可用性以服务实际响应为准。' };
}

export async function refreshModelCatalog(config, { signal, request = fetch, timeoutMs = 20000 } = {}) {
  if (!config.base) throw new CatalogError('请先保存生成服务 API 地址');
  if (cloudMediaProvider(config.base)) throw new CatalogError('此服务使用已适配的本地模型预设，尚不支持在线刷新目录');
  const nativeFal = isFalBase(config.base);
  if (!config.key && !nativeFal && !loopbackUrl(new URL(config.base))) throw new CatalogError('请先保存生成服务 API Key');
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)].filter(Boolean));
  const models = new Map(), cursors = new Set();
  let bytesLeft = 2 * 1024 * 1024, cursor;
  try {
    for (let page = 0; page < 20; page++) {
      deadline.throwIfAborted();
      const url = new URL(nativeFal ? 'https://api.fal.ai/v1/models' : `${config.base}/models`);
      if (nativeFal) { url.searchParams.set('category', config.kind === 'image' ? 'text-to-image' : 'text-to-video'); url.searchParams.set('status', 'active'); url.searchParams.set('limit', '100'); }
      if (cursor) url.searchParams.set(nativeFal ? 'cursor' : 'after', cursor);
      const response = await request(url, { method: 'GET', redirect: 'error', signal: deadline,
        headers: { accept: 'application/json', ...(!nativeFal && config.key ? { authorization: `Bearer ${config.key}` } : {}) } });
      if (!response.ok) { await response.body?.cancel(); throw new CatalogError(`模型目录请求失败（HTTP ${response.status}）`); }
      const bytes = await limitedBytes(response, bytesLeft, deadline); bytesLeft -= bytes.length;
      let result;
      try { result = JSON.parse(bytes.toString('utf8')); } catch { throw new CatalogError('模型目录返回了无效 JSON'); }
      if (nativeFal) {
        if (!Array.isArray(result?.models) || typeof result.has_more !== 'boolean' || (!result.has_more && result.next_cursor != null)) throw new CatalogError('fal 模型目录格式或分页标记无效');
        result = { data: result.models.map(item => ({ id: item?.endpoint_id })), has_more: result.has_more, next_cursor: result.next_cursor };
      }
      if (!Array.isArray(result?.data) || result.data.length > 5000) throw new CatalogError('模型目录格式无效或超过 5000 项');
      for (const item of result.data) {
        if (typeof item?.id !== 'string' || !item.id.trim() || item.id.length > 160 || /[\x00-\x1f\x7f]/.test(item.id)
          || (config.key && item.id.includes(config.key))) throw new CatalogError('模型目录包含无效模型 ID');
        if (nativeFal && (!/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+){1,7}$/.test(item.id) || item.id.split('/').some(segment => segment === '.' || segment === '..'))) throw new CatalogError('fal 模型目录包含无效 endpoint ID');
        models.set(item.id, { id: item.id });
        if (models.size > 5000) throw new CatalogError('模型目录超过 5000 项');
      }
      if (result.has_more !== undefined && typeof result.has_more !== 'boolean') throw new CatalogError('模型目录分页标记无效');
      if (!result.has_more) return { identity: config.identity, models: [...models.values()].sort((a, b) => a.id.localeCompare(b.id)), refreshedAt: new Date().toISOString() };
      cursor = nativeFal ? result.next_cursor : result.data.at(-1)?.id;
      if (nativeFal && (typeof cursor !== 'string' || cursor.length > 2000 || /[\x00-\x1f\x7f]/.test(cursor))) throw new CatalogError('fal 模型目录分页游标无效');
      if (!cursor || cursors.has(cursor)) throw new CatalogError('模型目录分页未前进');
      cursors.add(cursor);
    }
    throw new CatalogError('模型目录超过 20 页，未替换已有目录');
  } catch (error) {
    if (deadline.aborted) throw new CatalogError(signal?.aborted ? '模型目录刷新已取消' : '模型目录刷新超过时限');
    // Do not relay provider bodies, fetch diagnostics, URLs or credentials.
    if (error instanceof CatalogError) throw error;
    if (error.message === '生成服务响应超过大小限制') throw new CatalogError('模型目录响应超过大小限制');
    throw new CatalogError('模型目录刷新失败，请检查服务地址、密钥与网络');
  }
}
