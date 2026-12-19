import assert from 'node:assert/strict';
import { test } from 'node:test';
import { publicGenerationConnections, readGenerationConnections, resolveGenerationSettings, updateGenerationConnections } from '../src/generation-connections.mjs';
import { modelCatalogConfig, modelCatalogView, refreshModelCatalog } from '../src/generation-models.mjs';

const legacy = { imageApiBase: 'https://api.openai.com/v1', imageModel: 'legacy-model', imageApiKey: 'fixture-legacy',
  videoApiBase: 'http://127.0.0.1:1222/v1', videoModel: 'local-video', videoApiKey: '', ttsApiKey: 'fixture-tts', audioApiKey: 'fixture-audio' };
const image = { id: 'studio', name: '项目组', provider: 'fal', kind: 'image', enabled: true, source: 'stored',
  model: 'fal-ai/flux/schnell', apiKey: 'fixture-one' };
const clean = ({ apiKey, ...profile }) => profile;
const config = (profiles, routes = {}, disabledProviders = []) => {
  const initial = readGenerationConnections();
  return updateGenerationConnections(undefined, { ...initial, profiles, routes: { ...initial.routes, ...routes }, disabledProviders });
};
const resolve = (generationConnections, sources) => resolveGenerationSettings({ ...legacy, generationConnections }, sources);

test('legacy configuration stays independent and two named accounts survive JSON reload, replacement, clear and deletion', () => {
  assert.deepEqual(resolveGenerationSettings(legacy), legacy);
  const first = config([image, { ...image, id: 'work', name: '个人', apiKey: 'fixture-two' }], { image: 'studio' });
  const stored = readGenerationConnections(JSON.parse(JSON.stringify(first)));
  const switched = updateGenerationConnections(stored, { ...stored, profiles: stored.profiles.map(clean).reverse(), routes: { ...stored.routes, image: 'work' } });
  assert.equal(resolve(switched).imageApiKey, 'fixture-two');
  assert.equal(resolve(first).imageApiKey, 'fixture-one');
  assert.equal(resolve(switched).videoApiBase, legacy.videoApiBase);
  assert.equal(resolve(switched).generationConnections, undefined);
  assert.throws(() => updateGenerationConnections(switched, stored), { code: 'CONFLICT' });
  const cleared = updateGenerationConnections(switched, { ...switched, profiles: [{ ...switched.profiles[0], apiKey: '' }, clean(switched.profiles[1])] });
  assert.equal(resolve(cleared).imageApiKey, '');
  assert.equal(resolve(cleared).imageApiBase, '');
  assert.equal(cleared.profiles[1].apiKey, 'fixture-one');
  assert.throws(() => updateGenerationConnections(cleared, { ...cleared, profiles: [] }), /连接/);
  const deleted = updateGenerationConnections(cleared, { ...cleared, profiles: [], routes: { ...cleared.routes, image: 'off' } });
  assert.equal(resolve(deleted).imageApiBase, '');
  assert.doesNotMatch(JSON.stringify(deleted), /fixture-/);
});

test('provider-wide and per-connection stops fence keyless loopback and all four credential slots without fallback', () => {
  const profiles = [image, { ...image, id: 'tts', kind: 'tts', model: '', apiKey: 'fixture-speech' }];
  const disabled = config(profiles, { image: 'studio', tts: 'tts' }, ['local', 'fal']);
  const settings = resolve(disabled);
  for (const kind of ['image', 'video', 'tts', 'audio']) assert.equal(settings[`${kind}ApiKey`], '');
  assert.equal(settings.videoApiBase, '');
  assert.deepEqual(publicGenerationConnections({ ...legacy, generationConnections: disabled }).stopped, ['image', 'video', 'tts', 'audio']);
  const enabled = updateGenerationConnections(disabled, { ...disabled, disabledProviders: [], profiles: disabled.profiles.map(item => ({ ...clean(item), enabled: item.id !== 'studio' })) });
  assert.equal(resolve(enabled).imageApiBase, '');
  assert.equal(resolve(enabled).ttsApiKey, 'fixture-speech');
  assert.equal(resolve(enabled).audioApiKey, legacy.audioApiKey);
  assert.equal(resolve(enabled).videoApiBase, legacy.videoApiBase);
  const local = { ...clean(image), provider: 'local', source: 'none', base: 'http://localhost:4432/v1' };
  assert.equal(resolve(config([local], { image: 'studio' })).imageApiBase, local.base);
  assert.equal(resolve(config([{ ...local, enabled: false }], { image: 'studio' })).imageApiBase, '');
  assert.equal(resolve(config([], {}, ['openai'])).imageApiBase, '');
});

test('only fixed runtime sources are read and neither public metadata nor stored configuration acquires injected values', () => {
  const env = { FAL_KEY: 'fixture-env', OPENAI_API_KEY: 'fixture-unrelated' };
  const sources = { env, openDesignAccountKey: 'fixture-account' };
  const profiles = [{ ...clean(image), source: 'environment' },
    { ...clean(image), kind: 'video', id: 'workspace', provider: 'opendesign', source: 'account', model: 'doubao-seedance-2-5-260628' },
    { ...image, id: 'another' }];
  const current = config(profiles, { image: 'studio', video: 'workspace' });
  const view = publicGenerationConnections({ generationConnections: current }, sources);
  assert.deepEqual(view.profiles.map(item => item.configured), [true, true, true]);
  assert.doesNotMatch(JSON.stringify(view), /fixture-|apiKey|credentialIdentity/);
  assert.doesNotMatch(JSON.stringify(current), /fixture-(env|account|unrelated)/);
  assert.equal(resolve(current, sources).imageApiKey, env.FAL_KEY);
  assert.equal(resolve(current, sources).videoApiKey, sources.openDesignAccountKey);
  assert.equal(resolve(current, { env: {} }).imageApiKey, '');
  assert.equal(resolve(current, { env }).videoApiBase, '');
  env.FAL_KEY = 'fixture-rotated';
  assert.equal(resolve(current, sources).imageApiKey, 'fixture-rotated');
  assert.equal(resolve(current, { env: { FAL_KEY: 'invalid\nvalue' } }).imageApiBase, '');
});

test('credential inheritance is scoped to provider, endpoint, kind and source and unknown configuration is rejected', () => {
  const original = config([{ ...image, provider: 'compatible', base: 'https://images.example/v1' }], { image: image.id });
  const update = item => updateGenerationConnections(original, { ...original, profiles: [item] });
  const profile = clean(original.profiles[0]);
  assert.equal(update({ ...profile, base: 'https://elsewhere.example/v1' }).profiles[0].apiKey, '');
  assert.equal(update({ ...profile, enabled: false }).profiles[0].apiKey, image.apiKey);
  assert.equal(update(clean(image)).profiles[0].apiKey, '');
  assert.equal(Object.hasOwn(update({ ...clean(image), source: 'environment' }).profiles[0], 'apiKey'), false);
  assert.equal(update({ ...image, source: 'stored', apiKey: 'fixture-replacement' }).profiles[0].apiKey, 'fixture-replacement');
  for (const bad of [{ ...image, provider: 'constructor' }, { ...image, source: 'environment' }, { ...image, source: 'account' },
    { ...image, base: 'https://elsewhere.example' }, { ...image, model: 'any-unreviewed-model' }, { ...image, kind: 'audio' },
    { ...profile, source: 'none' }, { ...profile, source: 'environment' }, { ...profile, source: 'account' },
    { ...profile, base: 'https://name:fixture-password@images.example' }, { ...profile, base: 'https://images.example/?key=fixture-secret' },
    { ...profile, base: 'https://api.wavespeed.ai/api/v3' }, { ...profile, base: 'http://remote.example' }, { ...profile, enabled: 'false' },
    { ...profile, env: 'ARBITRARY_NAME' }, { ...profile, configured: true }, { ...profile, apiKey: 5 }, { ...profile, id: 'off' }]) {
    assert.throws(() => update(bad), error => !error.message.includes('fixture-'));
  }
  assert.throws(() => config([image, image]));
  assert.throws(() => config([image], { video: 'studio' }));
  assert.throws(() => config([], {}, ['fal', 'fal']));
  assert.throws(() => readGenerationConnections(null));
  assert.throws(() => config(Array.from({ length: 33 }, (_, i) => ({ ...image, id: String(i) }))));
  assert.deepEqual(resolve(original).imageApiKey, 'fixture-one');
});

test('catalogs follow connection identity even if the endpoint and key match, and native providers never receive compatible model requests', async () => {
  const profiles = [image, { ...image, id: 'work' }];
  const a = resolve(config(profiles, { image: 'studio' })), b = resolve(config(profiles, { image: 'work' }));
  const cache = { identity: modelCatalogConfig(a, 'image').identity, models: [{ id: 'fixture/old-choice' }], refreshedAt: '2026-01-01' };
  assert.equal(modelCatalogView(b, 'image', cache).refreshedAt, null);
  let requests = 0;
  const providers = publicGenerationConnections({}).providers.filter(item => ['atlas', 'wavespeed', 'opendesign'].includes(item.id));
  assert.equal(providers.length, 3);
  for (const provider of providers) for (const kind of ['image', 'video']) {
    const settings = resolve(config([{ ...image, kind, provider: provider.id, model: provider.models[kind][0] }], { [kind]: image.id }));
    const view = modelCatalogView(settings, kind);
    assert.equal(view.presetOnly, true);
    assert.equal(view.models[0].supported, true);
    assert.equal(view.refreshedAt, null);
    await assert.rejects(refreshModelCatalog(modelCatalogConfig(settings, kind), { request: () => { requests++; } }), /预设/);
  }
  assert.equal(requests, 0);
});
