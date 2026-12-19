import { generationUrl, loopbackUrl } from './generation-http.mjs';
import { generationPresets, generationProviders } from './generation-models.mjs';

// Only the engine supplies these fixed, provider-scoped inputs. Neither paths nor
// environment variable names are accepted from settings, jobs, or HTTP callers.
const variables = Object.freeze({ openai: 'OPENAI_API_KEY', fal: 'FAL_KEY', atlas: 'ATLASCLOUD_API_KEY',
  wavespeed: 'WAVESPEED_API_KEY', opendesign: 'OPENDESIGN_API_KEY' });
const kinds = ['image', 'video', 'tts', 'audio'];
const visual = kind => kind === 'image' || kind === 'video';
const providers = generationProviders();
const maxProfiles = 32;
const empty = () => ({ revision: 0, profiles: [], routes: Object.fromEntries(kinds.map(kind => [kind, 'legacy'])), disabledProviders: [] });
const invalid = () => new Error('生成服务连接配置无效');

function closed(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype
    || Object.keys(value).some(key => !keys.includes(key))) throw invalid();
}
function text(value, max, allowEmpty = false) {
  if (typeof value !== 'string' || value.length > max || /[\x00-\x1f\x7f]/.test(value) || (!allowEmpty && !value.trim())) throw invalid();
  return value.trim();
}
function providerForBase(base) {
  if (!base) return 'compatible';
  const url = generationUrl(base, { base: true });
  if (loopbackUrl(url)) return 'local';
  const known = providers.find(item => item.base && new URL(item.base).hostname === url.hostname);
  return known?.id || 'compatible';
}
function sourceOptions(provider) {
  const sources = ['stored'];
  if (Object.hasOwn(variables, provider)) sources.push('environment');
  if (provider === 'opendesign') sources.push('account');
  if (provider === 'local') sources.push('none');
  return sources;
}
function checkedProfile(input, previous) {
  closed(input, ['id', 'name', 'kind', 'provider', 'base', 'model', 'enabled', 'source', 'apiKey']);
  const { id, kind, provider, source, enabled } = input;
  const item = providers.find(entry => entry.id === provider);
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id) || ['legacy', 'off'].includes(id)
    || !item || !kinds.includes(kind) || (!visual(kind) && provider !== 'fal') || typeof enabled !== 'boolean'
    || !sourceOptions(provider).includes(source)) throw invalid();
  const name = text(input.name, 64);
  const base = text(input.base === undefined ? item.base : input.base, 2000).replace(/\/+$/, '');
  if (provider === 'compatible' || provider === 'local') {
    if (providerForBase(base) !== provider || /[\s\\?#]/.test(base)) throw invalid();
  } else if (base !== item.base) throw invalid();
  const model = text(input.model === undefined ? '' : input.model, 160, !visual(kind));
  if (!visual(kind) && model) throw invalid();
  if (visual(kind) && !['compatible', 'local', 'openai'].includes(provider) && !generationPresets(base, kind).includes(model)) {
    throw new Error('请为连接选择已适配模型');
  }
  const profile = { id, name, kind, provider, base, model, enabled, source };
  if (source !== 'stored') {
    if (Object.hasOwn(input, 'apiKey')) throw invalid();
    return profile;
  }
  // Omitting a key retains it only within the same credential boundary.
  const preserve = previous?.kind === kind && previous.provider === provider && previous.base === base && previous.source === source;
  const key = Object.hasOwn(input, 'apiKey') ? text(input.apiKey, 4096, true) : preserve ? previous.apiKey : '';
  if (key && !/^[\x21-\x7e]+$/.test(key)) throw invalid();
  return { ...profile, apiKey: key };
}

function normalize(value, previous) {
  closed(value, ['revision', 'profiles', 'routes', 'disabledProviders']);
  const { revision, profiles, routes, disabledProviders } = value;
  if (!Number.isSafeInteger(revision) || revision < 0 || !Array.isArray(profiles)
    || profiles.length > maxProfiles || !Array.isArray(disabledProviders) || disabledProviders.length > providers.length
    || new Set(disabledProviders).size !== disabledProviders.length
    || disabledProviders.some(id => !providers.some(provider => provider.id === id))) throw invalid();
  closed(routes, kinds);
  const items = profiles.map(profile => checkedProfile(profile, previous?.profiles.find(entry => entry.id === profile?.id)));
  if (new Set(items.map(item => item.id)).size !== items.length) throw invalid();
  for (const kind of kinds) {
    if (!['legacy', 'off'].includes(routes[kind]) && !items.some(item => item.kind === kind && item.id === routes[kind])) {
      throw new Error('生成连接不存在或用途不匹配，请明确选择连接或停用');
    }
  }
  return { revision, profiles: items, routes: { ...routes }, disabledProviders: [...disabledProviders] };
}

/** Store reload validation. Missing settings alone mean legacy mode. */
export function readGenerationConnections(value) {
  return value === undefined ? empty() : normalize(value);
}

/** Full, revision-checked replacement of the connections section only. */
export function updateGenerationConnections(current, input) {
  const previous = readGenerationConnections(current);
  if (input?.revision !== previous.revision) throw Object.assign(new Error('生成连接已更新，请重新加载设置'), { code: 'CONFLICT' });
  if (previous.revision === Number.MAX_SAFE_INTEGER) throw invalid();
  const next = normalize(input, previous);
  return { ...next, revision: next.revision + 1 };
}

function credential(profile, sources) {
  let key;
  if (profile.source === 'stored') key = profile.apiKey;
  if (profile.source === 'environment') key = sources.env?.[variables[profile.provider]];
  if (profile.source === 'account') key = sources.openDesignAccountKey;
  return typeof key === 'string' && /^[\x21-\x7e]{1,4096}$/.test(key.trim()) ? key.trim() : '';
}

function routeState(config, settings, kind) {
  const id = config.routes[kind];
  const profile = config.profiles.find(item => item.id === id);
  const legacyBase = String(settings[`${kind}ApiBase`] || '').trim().replace(/\/+$/, '');
  const provider = profile?.provider ?? (visual(kind) ? providerForBase(legacyBase) : 'fal');
  const stopped = id === 'off' || profile?.enabled === false || config.disabledProviders.includes(provider);
  return { profile, stopped };
}

/** Safe projection for settings GET/PUT. Never spread the private settings value. */
export function publicGenerationConnections(settings, sources = {}) {
  const config = readGenerationConnections(settings.generationConnections);
  const profiles = config.profiles.map(profile => {
    const { id, name, kind, provider, base, model, enabled, source } = profile;
    return { id, name, kind, provider, base, model, enabled, source, configured: Boolean(credential(profile, sources)) };
  });
  return { revision: config.revision, routes: config.routes, disabledProviders: config.disabledProviders, maxProfiles, profiles,
    stopped: kinds.filter(kind => routeState(config, settings, kind).stopped),
    providers: providers.map(item => ({ ...item, sources: sourceOptions(item.id), variable: variables[item.id],
      kinds: item.id === 'fal' ? [...kinds] : ['image', 'video'], editableBase: ['compatible', 'local'].includes(item.id),
      editableModel: ['compatible', 'local', 'openai'].includes(item.id),
      models: { image: generationPresets(item.base, 'image'), video: generationPresets(item.base, 'video') } })),
  };
}

/** Private, ephemeral adapter inputs. Never persist or return this projection.
 * The old fields remain the legacy configuration; routes never fall back to it.
 */
export function resolveGenerationSettings(settings, sources = {}) {
  const { generationConnections, ...resolved } = settings;
  if (generationConnections === undefined) return resolved;
  const config = readGenerationConnections(generationConnections);
  const ids = {};
  for (const kind of kinds) {
    const { stopped, profile } = routeState(config, settings, kind);
    if (!stopped && !profile) continue;
    const key = stopped ? '' : credential(profile, sources);
    const active = !stopped && (Boolean(key) || profile.source === 'none');
    resolved[`${kind}ApiKey`] = key;
    if (visual(kind)) {
      // A keyless loopback endpoint also needs its base removed on stop.
      resolved[`${kind}ApiBase`] = active ? profile.base : '';
      resolved[`${kind}Model`] = active ? profile.model : '';
    }
    ids[kind] = active ? `${profile.id}:${profile.source}` : 'off';
  }
  if (Object.keys(ids).length) resolved.generationConnectionIds = ids;
  return resolved;
}
