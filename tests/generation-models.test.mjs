import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { browserLaunchOptions } from '../src/browser.mjs';
import { modelCatalogConfig, modelCatalogView, refreshModelCatalog } from '../src/generation-models.mjs';
import { createRemoteEngine, createToolRegistrations } from '../plugin/host.mjs';
import { toolDefinitions } from '../src/tools.mjs';
import { mcpRoute } from '../src/mcp.mjs';

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'eac-generation-models-'));
  let engine = await createEngine({ dataDir: directory, modelCatalogOptions: options, videoGenerationOptions: { pollIntervalMs: 5 } });
  let app, passed = false;
  t.after(async () => {
    await app?.close(); await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    else console.error(`Retained model catalog failure: ${directory}`);
  });
  return { directory, get engine() { return engine; }, app: async () => app ||= await startServer({ engine, port: 0 }),
    async reopen() { await app?.close(); app = null; await engine.close(); engine = await createEngine({ dataDir: directory, modelCatalogOptions: options }); },
    done() { passed = true; } };
}
const call = (f, kind = 'image', action = 'list') => f.engine.handle('generation_models', { kind, action });
const json = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });

test('catalog shares native/HTTP/MCP contracts, persists safe IDs and never changes models or projects', async t => {
  const requests = [];
  const f = await fixture(t, { request: async (url, options) => {
    requests.push({ url: String(url), options });
    return json({ data: [{ id: 'listed-model', arbitrary: 'must-not-persist' }, { id: 'listed-model' }, { id: 'unclassified-model' }] });
  } });
  await f.engine.settingsUpdate({ imageApiBase: 'https://service.example/v1', imageModel: 'retained-choice', imageApiKey: 'private-image-key' });
  const project = await f.engine.handle('project_create', { title: 'Untouched catalog project' });
  const before = await call(f); assert.equal(before.models[0].source, 'selected'); assert.equal(requests.length, 0);
  const result = await call(f, 'image', 'refresh');
  assert.deepEqual(result.models.map(m => m.id), ['listed-model', 'unclassified-model', 'retained-choice']);
  assert.equal(result.selectedModel, 'retained-choice'); assert.ok(result.refreshedAt);
  assert.equal(requests[0].url, 'https://service.example/v1/models');
  assert.equal(requests[0].options.headers.authorization, 'Bearer private-image-key'); assert.equal(requests[0].options.redirect, 'error');
  const native = createToolRegistrations(f.engine, toolDefinitions).find(tool => tool.name === 'eac_generation_models');
  assert.equal(native.isConcurrencySafe(), false);
  assert.deepEqual(await native.execute({ kind: 'image', action: 'list' }), result);
  const app = await f.app(), proxy = createRemoteEngine(app.url);
  assert.deepEqual(await proxy.handle('generation_models', { kind: 'image', action: 'list' }), result);
  assert.deepEqual(mcpRoute('generation_models', { kind: 'image', action: 'refresh' }), ['POST', '/api/generation/models', { kind: 'image', action: 'refresh' }]);
  assert.deepEqual(mcpRoute('generation_models', { kind: 'video', action: 'list' }), ['GET', '/api/generation/models?kind=video']);
  assert.throws(() => mcpRoute('generation_models', { action: 'delete' }), /list.*refresh/);
  await assert.rejects(call(f, 'music'), /image.*video/);
  await assert.rejects(call(f, 'image', 'delete'), /list.*refresh/);
  const injected = await fetch(`${app.url}/api/generation/models`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'image', base: 'https://evil.example', key: 'wrong-key' }) });
  assert.equal(injected.status, 200); assert.ok(requests.every(item => item.url === requests[0].url));
  const publicState = await f.engine.state({ includeTemplates: false });
  assert.equal(Object.hasOwn(publicState, 'generationCatalogs'), false);
  assert.ok(!JSON.stringify(publicState).includes('private-image-key'));
  assert.ok(!JSON.stringify(result).includes('private-image-key'));
  assert.ok(!(await readFile(f.engine.store.file, 'utf8')).includes('must-not-persist'));
  assert.deepEqual(await f.engine.handle('project_get', { projectId: project.id }), project);
  const saved = await call(f); await f.reopen(); assert.deepEqual(await call(f), saved);
  await f.engine.settingsUpdate({ imageApiKey: 'different-private-key' });
  assert.equal((await call(f)).refreshedAt, null, 'rotated credentials cannot reuse the old account catalog');
  await f.engine.settingsUpdate({ imageApiBase: 'https://other.example/v1' });
  assert.deepEqual((await call(f)).models, [{ id: 'retained-choice', source: 'selected' }]);
  f.done();
});

test('catalog errors keep the last good directory and selection while rejecting incomplete or oversized results', async t => {
  let respond = () => json({ data: [{ id: 'last-good-model' }] });
  const f = await fixture(t, { request: async (...args) => respond(...args) });
  await f.engine.settingsUpdate({ imageApiBase: 'http://127.0.0.1:1/v1', imageModel: 'keep-manual-choice' });
  const good = await call(f, 'image', 'refresh');
  const cases = [
    [() => new Response('provider-private-key body', { status: 401 }), /HTTP 401/],
    [() => new Response('not json'), /JSON/],
    [() => json({ models: [] }), /格式/],
    [() => json({ data: [{ id: 'bad\nname' }] }), /ID/],
    [() => json({ data: [], has_more: true }), /未前进/],
    [() => json({ data: [{ id: 'repeated' }], has_more: true }), /未前进/],
    [() => new Response('x', { headers: { 'content-length': String(2 * 1024 * 1024 + 1) } }), /大小限制/],
    [() => { throw new Error('模型目录 provider-private-key'); }, /刷新失败/],
  ];
  for (const [handler, pattern] of cases) {
    respond = handler;
    await assert.rejects(call(f, 'image', 'refresh'), error => pattern.test(error.message) && !error.message.includes('provider-private-key'));
    assert.deepEqual(await call(f), good);
  }
  let page = 0;
  respond = url => { assert.equal(new URL(url).origin, 'http://127.0.0.1:1'); return json({ data: [{ id: `model ${++page}/name` }], has_more: page === 1 }); };
  const paged = await call(f, 'image', 'refresh'); assert.equal(paged.models.length, 3); assert.equal(page, 2);
  respond = () => json({ data: [] });
  const empty = await call(f, 'image', 'refresh');
  assert.deepEqual(empty.models, [{ id: 'keep-manual-choice', source: 'selected' }]);
  assert.ok(empty.refreshedAt, 'an actual empty catalog is retained instead of a fabricated fallback');
  f.done();
});

test('catalog refresh deduplicates callers and rejects stale or closing requests before persistence', async t => {
  let requests = 0, currentSignal;
  let started = Promise.withResolvers(), release = Promise.withResolvers();
  const f = await fixture(t, { request: async (_url, { signal }) => { requests++; currentSignal = signal; started.resolve(); await release.promise; return json({ data: [{ id: 'late-model' }] }); } });
  await f.engine.settingsUpdate({ videoApiBase: 'http://127.0.0.1:1/v1' });
  const first = call(f, 'video', 'refresh'), second = call(f, 'video', 'refresh');
  const both = Promise.allSettled([first, second]); await started.promise;
  assert.equal(requests, 1);
  await f.engine.settingsUpdate({ videoApiBase: 'http://127.0.0.1:2/v1' });
  await f.engine.settingsUpdate({ videoApiBase: 'http://127.0.0.1:1/v1' });
  assert.equal(currentSignal.aborted, true); release.resolve();
  for (const result of await both) assert.equal(result.status, 'rejected');
  assert.equal((await call(f, 'video')).refreshedAt, null);
  started = Promise.withResolvers(); release = Promise.withResolvers();
  const running = call(f, 'video', 'refresh'); const settled = Promise.allSettled([running]); await started.promise;
  const closing = f.engine.close(); assert.equal(currentSignal.aborted, true); release.resolve(); await closing;
  assert.equal((await settled)[0].status, 'rejected');
  const disk = JSON.parse(await readFile(f.engine.store.file, 'utf8'));
  assert.equal(disk.generationCatalogs?.video, undefined);
  f.done();
});

test('model listing uses bounded same-origin pages and never follows redirects or exposes provider failures', async t => {
  const config = modelCatalogConfig({ imageApiBase: 'https://service.example/v1', imageApiKey: 'secret-for-errors' }, 'image');
  const urls = [];
  const result = await refreshModelCatalog(config, { request: async url => { urls.push(String(url)); return json({ data: [{ id: urls.length === 1 ? 'a/b ?c' : 'other' }], has_more: urls.length === 1, next: 'https://other.example/stolen' }); } });
  assert.equal(result.models.length, 2); assert.equal(urls[1], 'https://service.example/v1/models?after=a%2Fb+%3Fc');
  await assert.rejects(refreshModelCatalog(config, { request: async () => json({ data: [{ id: 'secret-for-errors' }] }) }), /无效模型/);
  let hits = 0;
  const provider = http.createServer((request, response) => {
    if (request.url.startsWith('/stall/')) return;
    hits++; response.writeHead(302, { location: '/must-not-follow' }); response.end();
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => { provider.closeAllConnections(); return new Promise(resolve => provider.close(resolve)); });
  // A real pending HTTP request owns an event-loop handle. AbortSignal.timeout
  // is unref'd, so a bare mocked Promise can cancel this file on macOS/Node 22.
  await assert.rejects(refreshModelCatalog(modelCatalogConfig({ imageApiBase: `http://127.0.0.1:${provider.address().port}/stall` }, 'image'), { timeoutMs: 1 }), /时限/);
  await assert.rejects(refreshModelCatalog(modelCatalogConfig({ imageApiBase: `http://127.0.0.1:${provider.address().port}` }, 'image')), /刷新失败/);
  assert.equal(hits, 1);
  assert.equal(modelCatalogView({ imageApiBase: 'https://api.openai.com/v1' }, 'image').models[0].source, 'preset');
  assert.throws(() => modelCatalogConfig({ imageApiBase: 'http://public.example/v1' }, 'image'), /HTTPS/);
  await assert.rejects(refreshModelCatalog(modelCatalogConfig({ imageApiBase: 'https://service.example' }, 'image')), /Key/);
});

test('browser refreshes and searches catalogs, saves choices, then image and video candidates use those exact models', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  for (const [name, args] of [['image.png', ['-f', 'lavfi', '-i', 'color=c=red:s=1024x1024', '-frames:v', '1']],
    ['video.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=12:d=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']]]) {
    const encoded = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', ...args, join(f.directory, name)], { windowsHide: true });
    assert.equal(encoded.status, 0, encoded.stderr?.toString());
  }
  const image = await readFile(join(f.directory, 'image.png')), video = await readFile(join(f.directory, 'video.mp4'));
  const requests = []; let failCatalog = false;
  const provider = http.createServer(async (request, response) => {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    let body;
    if (chunks.length) body = request.headers['content-type'].startsWith('multipart/')
      ? Object.fromEntries(await new Request('http://fixture.local', { method: 'POST', headers: { 'content-type': request.headers['content-type'] }, body: Buffer.concat(chunks) }).formData()) : JSON.parse(Buffer.concat(chunks).toString());
    requests.push({ path: request.url, authorization: request.headers.authorization, body });
    if (request.url.endsWith('/content')) { response.writeHead(200, { 'content-type': 'video/mp4' }); return response.end(video); }
    response.writeHead(request.url === '/v1/models' && failCatalog ? 503 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(request.url === '/v1/models' ? { data: [{ id: 'fixture-image-model' }, { id: 'fixture-video-model' }, { id: 'unclassified-model' }] }
      : request.url === '/v1/images/generations' ? { data: [{ b64_json: image.toString('base64') }] } : { id: 'video_catalog_fixture', status: request.method === 'POST' ? 'queued' : 'completed' }));
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => { provider.closeAllConnections(); return new Promise(resolve => provider.close(resolve)); });
  const base = `http://127.0.0.1:${provider.address().port}/v1`, app = await f.app();
  const browser = await chromium.launch(browserLaunchOptions(chromium)); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } }), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${app.url}/?view=settings`);
  for (const label of ['图像', '视频']) {
    await page.getByLabel(`${label} API 地址`, { exact: true }).fill(base);
    await page.getByLabel(`${label} API Key`, { exact: true }).fill(`${label === '图像' ? 'image' : 'video'}-catalog-private-key`);
    assert.equal(await page.getByRole('button', { name: `刷新${label}模型目录`, exact: true }).isDisabled(), true);
  }
  const save = async () => { await page.getByRole('button', { name: '保存设置', exact: true }).click(); await page.getByText('配置与服务保持同步', { exact: true }).waitFor(); };
  await save();
  for (const [label, model] of [['图像', 'fixture-image-model'], ['视频', 'fixture-video-model']]) {
    await page.getByRole('button', { name: `刷新${label}模型目录`, exact: true }).click();
    await page.getByText(`${label}目录已刷新 · 3 个模型`, { exact: true }).waitFor();
    await page.getByLabel(`搜索${label}模型`, { exact: true }).fill(model);
    await page.getByLabel(`${label}目录模型`, { exact: true }).selectOption(model);
    await save();
  }
  failCatalog = true;
  await page.getByRole('button', { name: '刷新图像模型目录', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'HTTP 503' }).waitFor();
  assert.equal(await page.getByLabel('图像目录模型', { exact: true }).inputValue(), 'fixture-image-model');
  assert.equal(await page.getByLabel('图像 API Key', { exact: true }).inputValue(), '');
  assert.ok(!await page.content().then(content => content.includes('catalog-private-key')));
  const project = await f.engine.handle('project_create', { title: 'Video catalog candidate' });
  const design = await f.engine.handle('design_project_create', { title: 'Image catalog candidate', kind: 'motion' });
  const proxy = createRemoteEngine(app.url);
  for (const [type, projectId] of [['image-generate', design.id], ['video-generate', project.id]]) {
    const job = await proxy.handle('job_submit', { type, projectId, params: { prompt: 'Local catalog fixture only', ...(type === 'image-generate' ? { count: 1 } : {}) } });
    let status;
    const end = Date.now() + 20000;
    do { status = await proxy.handle('job_status', { jobId: job.id }); if (!['running', 'queued'].includes(status.status)) break; await new Promise(resolve => setTimeout(resolve, 20)); } while (Date.now() < end);
    assert.equal(status.status, 'completed', status.error);
    assert.equal(status.params.model, type === 'image-generate' ? 'fixture-image-model' : 'fixture-video-model');
    if (type === 'video-generate') assert.deepEqual(await readFile(status.result.path), video);
    else assert.equal(status.result.candidates.length, 1);
  }
  assert.equal(requests.find(item => item.path === '/v1/images/generations').body.model, 'fixture-image-model');
  assert.equal(requests.find(item => item.path === '/v1/videos').body.model, 'fixture-video-model');
  assert.deepEqual(await f.engine.handle('project_get', { projectId: project.id }), project, 'generation never adopts into the project');
  await page.getByLabel('视频服务商', { exact: true }).selectOption('openai');
  await page.getByText('保存后清除', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('视频 API 地址', { exact: true }).inputValue(), 'https://api.openai.com/v1');
  await save(); assert.equal(f.engine.store.state.settings.videoApiKey, '');
  assert.equal(f.engine.store.state.settings.imageApiKey, 'image-catalog-private-key');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  assert.deepEqual(errors, []);
  f.done();
});

test('browser ignores an obsolete directory response after saving another service and clears the previous credential', { timeout: 30000 }, async t => {
  const f = await fixture(t, { request: async () => json({ data: [{ id: 'old-service-model' }] }) });
  await f.engine.settingsUpdate({ imageApiBase: 'http://127.0.0.1:1/v1', imageModel: 'existing-model', imageApiKey: 'old-service-private-key' });
  const app = await f.app(), browser = await chromium.launch(browserLaunchOptions(chromium)); t.after(() => browser.close());
  const page = await browser.newPage(), started = Promise.withResolvers(), release = Promise.withResolvers(), handled = Promise.withResolvers();
  await page.goto(`${app.url}/?view=settings`);
  await page.getByLabel('图像服务商', { exact: true }).waitFor();
  const refresh = page.getByRole('button', { name: '刷新图像模型目录', exact: true });
  await page.route('**/api/generation/models', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch(); started.resolve(); await release.promise;
    try { await route.fulfill({ response }); } catch { /* The product aborts this obsolete request on save. */ }
    finally { handled.resolve(); }
  });
  try {
    await refresh.click(); await started.promise;
    // Saving an address is allowed while a directory fetch is running; it cancels the old UI owner.
    await page.getByLabel('图像 API 地址', { exact: true }).fill('http://127.0.0.1:2/v1');
    assert.equal(await page.getByLabel('图像目录模型', { exact: true }).locator('option[value="old-service-model"]').count(), 0);
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByText('配置与服务保持同步', { exact: true }).waitFor();
    assert.equal(f.engine.store.state.settings.imageApiKey, '', 'manual address changes never forward an old service credential');
    release.resolve(); await handled.promise;
    await page.getByLabel('图像目录模型', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('图像目录模型', { exact: true }).locator('option[value="old-service-model"]').count(), 0);
    assert.equal(await page.getByLabel('图像目录模型', { exact: true }).inputValue(), 'existing-model');
    assert.equal((await call(f)).refreshedAt, null);
  } finally { release.resolve(); }
  f.done();
});
test('address-only settings changes clear old service credentials at the engine boundary', async t => {
  const f = await fixture(t);
  await f.engine.settingsUpdate({ imageApiBase: 'https://first.example/v1', imageApiKey: 'first-account-private-key', videoApiBase: 'https://video.example/v1', videoApiKey: 'video-private-key' });
  await f.engine.settingsUpdate({ imageApiBase: 'https://second.example/v1' });
  assert.equal(f.engine.store.state.settings.imageApiKey, '', 'an omitted key cannot authorize a different service address');
  assert.equal(f.engine.store.state.settings.videoApiKey, 'video-private-key');
  await f.engine.settingsUpdate({ imageApiKey: 'second-account-private-key' });
  await f.engine.settingsUpdate({ imageApiBase: 'https://second.example/v1/' });
  assert.equal(f.engine.store.state.settings.imageApiKey, 'second-account-private-key', 'normalized same endpoint retains an untouched credential');
  await f.engine.settingsUpdate({ imageApiBase: 'https://third.example/v1', imageApiKey: 'explicit-third-key' });
  assert.equal(f.engine.store.state.settings.imageApiKey, 'explicit-third-key');
  const app = await f.app();
  const response = await fetch(`${app.url}/api/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ videoApiBase: 'https://different-video.example/v1' }) });
  assert.equal(response.status, 200); assert.equal((await response.json()).videoApiKeyConfigured, false);
  assert.equal(f.engine.store.state.settings.videoApiKey, '');
  f.done();
});

test('concurrent image and video directory commits preserve the previous image catalog when its save fails', async t => {
  let next = false;
  const videoRequested = Promise.withResolvers();
  const f = await fixture(t, { request: async url => {
    const image = new URL(url).hostname === 'image.example';
    if (next && !image) videoRequested.resolve();
    return json({ data: [{ id: `${next ? 'new' : 'old'}-${image ? 'image' : 'video'}` }] });
  } });
  await f.engine.settingsUpdate({ imageApiBase: 'https://image.example/v1', imageApiKey: 'image-private-key', videoApiBase: 'https://video.example/v1', videoApiKey: 'video-private-key' });
  const oldImage = await call(f, 'image', 'refresh'); await call(f, 'video', 'refresh');
  const originalSave = f.engine.store.save.bind(f.engine.store), entered = Promise.withResolvers(), release = Promise.withResolvers();
  let saves = 0; next = true;
  f.engine.store.save = async () => {
    if (++saves === 1) { entered.resolve(); await release.promise; throw new Error('fixture catalog disk failure'); }
    return originalSave();
  };
  try {
    const image = call(f, 'image', 'refresh'); const imageResult = Promise.allSettled([image]); await entered.promise;
    const video = call(f, 'video', 'refresh'); const videoResult = Promise.allSettled([video]); await videoRequested.promise;
    // In-memory Response parsing and commit use microtasks; finish that event-loop turn before releasing the failed disk write.
    await new Promise(resolve => setImmediate(resolve));
    release.resolve();
    assert.equal((await imageResult)[0].status, 'rejected');
    assert.equal((await videoResult)[0].status, 'fulfilled');
    assert.deepEqual(await call(f, 'image'), oldImage, 'failed image catalog must not escape through a concurrent successful video save');
    const disk = JSON.parse(await readFile(f.engine.store.file, 'utf8'));
    assert.equal(disk.generationCatalogs.image.models[0].id, 'old-image');
    assert.equal(disk.generationCatalogs.video.models[0].id, 'new-video');
  } finally { release.resolve(); f.engine.store.save = originalSave; }
  f.done();
});