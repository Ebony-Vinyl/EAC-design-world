import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { createRemoteEngine } from '../plugin/host.mjs';
import { browserLaunchOptions } from '../src/browser.mjs';
import { FAL_BASE, falMediaUrl, generateFalMedia } from '../src/fal-generation.mjs';
import { modelCatalogConfig, refreshModelCatalog } from '../src/generation-models.mjs';
import { prepareVideoGeneration } from '../src/video-generation.mjs';
import { prepareImageGeneration } from '../src/image-generation.mjs';
import { createMotionComposition, createMotionLayer } from '../src/motion-composition.mjs';

const IMAGE_MODEL = 'fal-ai/flux/schnell', VIDEO_MODEL = 'fal-ai/wan-25-preview/text-to-video';
const EDIT_MODEL = 'openai/gpt-image-2/edit', FRAME_MODEL = 'fal-ai/wan-25-preview/image-to-video';
const imageParams = { prompt: 'Local fal fixture', count: 1, size: '1024x1024', model: IMAGE_MODEL, base: FAL_BASE };
const videoParams = { prompt: 'Local fal fixture', seconds: 5, size: '720p-16:9', model: VIDEO_MODEL, base: FAL_BASE };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function videoDirectory(f, job) {
  assert.equal(job.videoOutputDir, undefined, 'private staging directories are excluded from job views');
  return f.engine.store.state.jobs.find(item => item.id === job.id).videoOutputDir;
}

async function fixture(t, options = {}) {
  const parent = process.env.EAC_REFERENCE_TMP || process.env.EAC_TEMPLATE_TMP || tmpdir();
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'eac-fal-'));
  for (const [name, args] of [['image.png', ['-f', 'lavfi', '-i', 'testsrc2=s=1024x1024', '-frames:v', '1']],
    ['video.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=12:d=5', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest']]]) {
    const encoded = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', ...args, join(directory, name)], { windowsHide: true });
    assert.equal(encoded.status, 0, encoded.stderr?.toString());
  }
  const image = await readFile(join(directory, 'image.png')), video = await readFile(join(directory, 'video.mp4'));
  const requests = [], polls = new Map(); let failure = '', block;
  const request = async (value, init = {}) => {
    const url = new URL(value), record = { url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null };
    requests.push(record);
    if (url.hostname === 'api.fal.ai') {
      if (failure === 'catalog') return json({ error: 'private fixture body' }, 503);
      if (failure === 'bad-catalog') return json({ models: [], next_cursor: 'Mg' });
      return json({ models: [{ endpoint_id: url.searchParams.get('category') === 'text-to-image' ? IMAGE_MODEL : VIDEO_MODEL }, { endpoint_id: 'fal-ai/unknown/model' }], next_cursor: null, has_more: false });
    }
    if (url.hostname === 'v3.fal.media') {
      assert.equal(record.headers.authorization, undefined, 'media downloads must not receive a provider credential');
      if (block) return block(init);
      if (failure === 'invalid-media') return new Response('invalid fixture media');
      if (failure === 'oversize') return new Response('x', { headers: { 'content-length': String(300 * 1024 * 1024) } });
      return new Response(url.pathname.endsWith('.png') ? image : video);
    }
    assert.equal(url.origin, FAL_BASE);
    if (record.method === 'POST') {
      const isImage = url.pathname.includes('/flux/') || url.pathname.includes('/gpt-image-2/');
      const id = isImage ? 'image_fixture' : 'video_fixture', app = url.pathname.includes('/gpt-image-2/') ? 'openai/gpt-image-2' : isImage ? 'fal-ai/flux' : 'fal-ai/wan-25-preview';
      const root = `${FAL_BASE}/${app}/requests/${id}`;
      return json({ request_id: id, status_url: failure === 'foreign-status' ? 'https://other.example/stolen' : `${root}/status`, response_url: root, cancel_url: `${root}/cancel` });
    }
    const isImage = url.pathname.includes('/flux/') || url.pathname.includes('/gpt-image-2/');
    if (url.pathname.endsWith('/status')) {
      if (failure === 'state-error') return json({ status: 'COMPLETED', error: 'fixture-secret-body', error_type: 'input_validation_error' });
      const n = (polls.get(url.pathname) || 0) + 1; polls.set(url.pathname, n);
      return json({ status: failure === 'poll' ? 'IN_PROGRESS' : n === 1 ? 'IN_QUEUE' : n === 2 ? 'IN_PROGRESS' : 'COMPLETED' });
    }
    if (failure === 'result') return json({ detail: 'fixture-secret-body' }, 422);
    if (failure === 'result-error') return json({ error_type: 'runner_failed', video: { url: 'https://v3.fal.media/files/ignored.mp4' } });
    const media = `https://v3.fal.media/files/fixture/candidate.${isImage ? 'png' : 'mp4'}`;
    if (!isImage && failure === 'batch') return json({ videos: [{ url: media }, { url: media.replace('candidate', 'alternate') }] });
    return json(isImage ? { images: Array.from({ length: url.pathname.includes('/gpt-image-2/') ? 1 : requests.find(r => r.method === 'POST' && r.url.includes('/flux/')).body.num_images }, () => ({ url: media })) }
      : { video: { url: failure === 'foreign-media' ? 'https://other.example/stolen' : media } });
  };
  let engine = await createEngine({ dataDir: join(directory, 'data'), falGenerationOptions: { request, pollIntervalMs: 1, ...options }, modelCatalogOptions: { request } });
  await engine.settingsUpdate({ imageApiBase: FAL_BASE, imageModel: IMAGE_MODEL, imageApiKey: 'image-fal-secret', videoApiBase: FAL_BASE, videoModel: VIDEO_MODEL, videoApiKey: 'video-fal-secret' });
  const project = await engine.handle('project_create', { title: 'Fal video fixture', width: 1280, height: 720, fps: 12 });
  const design = await engine.handle('design_project_create', { title: 'Fal image fixture', kind: 'motion' });
  let app, browser, passed = false;
  t.after(async () => {
    await browser?.close(); await app?.close(); await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    else console.error(`Retained fal failure: ${directory}`);
  });
  return { directory, image, video, requests, project, design, request, get engine() { return engine; },
    setFailure(value) { failure = value; }, setDownload(handler) { block = handler; },
    async app() { return app ||= await startServer({ engine, port: 0 }); },
    async browser() { return browser ||= await chromium.launch(browserLaunchOptions(chromium)); },
    async reopen() { await app?.close(); app = null; await engine.close(); engine = await createEngine({ dataDir: join(directory, 'data'), falGenerationOptions: { request, pollIntervalMs: 1 }, modelCatalogOptions: { request } }); },
    done() { passed = true; } };
}
async function finished(engine, id) {
  const end = Date.now() + 20000;
  while (Date.now() < end) { const job = await engine.handle('job_status', { jobId: id }); if (!['running', 'queued'].includes(job.status)) return job; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.fail('fal fixture did not settle');
}
const submit = (f, kind, params = {}) => f.engine.handle('job_submit', { projectId: kind === 'image' ? f.design.id : f.project.id, type: `${kind}-generate`, params: { prompt: 'Local fal fixture only', ...(kind === 'image' ? { count: 1 } : {}), ...params } });

test('video batch preserves both decoded candidates and imports only the selected output through HTTP', async t => {
  const f = await fixture(t);
  f.setFailure('batch');
  const job = await finished(f.engine, (await submit(f, 'video')).id);
  assert.equal(job.status, 'completed', job.error);
  const [first, second] = job.result.outputs;
  assert.equal(first.path, job.result.path);
  assert.notEqual(first.path, second.path);
  assert.equal(await f.engine.canServeFile(second.path), true);
  const proxy = createRemoteEngine((await f.app()).url);
  const args = { action: 'import', jobId: job.id, projectId: f.project.id, revision: f.project.revision };
  await assert.rejects(proxy.handle('video_generations', { ...args, outputIndex: -1 }), /候选序号/);
  const project = await proxy.handle('video_generations', { ...args, outputIndex: 1 });
  assert.deepEqual(project.assets.map(asset => asset.path), [second.path]);
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
  f.done();
});

test('fal public catalog uses categories and cursor pagination without credentials and marks actual adapter support', async t => {
  const f = await fixture(t);
  const before = await f.engine.handle('generation_models', { kind: 'image', action: 'list' });
  assert.ok(before.providers.some(p => p.id === 'fal' && p.base === FAL_BASE));
  assert.equal(before.models.find(m => m.id === IMAGE_MODEL).supported, true);
  const listed = await f.engine.handle('generation_models', { kind: 'image', action: 'refresh' });
  assert.equal(listed.models.find(m => m.id === 'fal-ai/unknown/model').supported, false);
  assert.equal(f.requests[0].headers.authorization, undefined);
  assert.equal(new URL(f.requests[0].url).searchParams.get('category'), 'text-to-image');
  const urls = [];
  const paged = await refreshModelCatalog(modelCatalogConfig({ videoApiBase: FAL_BASE }, 'video'), { request: async (url, init) => {
    urls.push(String(url)); assert.equal(init.headers.authorization, undefined);
    return json({ models: [{ endpoint_id: urls.length === 1 ? VIDEO_MODEL : 'fal-ai/wan/v2.2-a14b/text-to-video' }], has_more: urls.length === 1, next_cursor: urls.length === 1 ? 'cursor/with + sign=' : null });
  } });
  assert.equal(paged.models.length, 2);
  assert.ok(paged.models.some(model => model.id === 'fal-ai/wan/v2.2-a14b/text-to-video'));
  assert.equal(prepareVideoGeneration({ seconds: 10, size: '720p-9:16', prompt: 'portrait' }, f.engine.store.state.settings).size, '720p-9:16');
  assert.equal(new URL(urls[1]).searchParams.get('cursor'), 'cursor/with + sign=');
  assert.equal(new URL(urls[1]).searchParams.get('category'), 'text-to-video');
  f.setFailure('catalog');
  await assert.rejects(f.engine.handle('generation_models', { kind: 'image', action: 'refresh' }), /HTTP 503/);
  assert.deepEqual(await f.engine.handle('generation_models', { kind: 'image', action: 'list' }), listed);
  f.done();
});

test('fal jobs use native JSON/Key auth, root-app status paths and real decoded candidates without auto-adoption', async t => {
  const f = await fixture(t), app = await f.app(), proxy = createRemoteEngine(app.url);
  const originalDesign = await f.engine.designStore.state();
  const image = await finished(f.engine, (await submit(f, 'image', { count: 2 })).id);
  assert.equal(image.status, 'completed', image.error); assert.equal(image.result.candidates.length, 2);
  const video = await finished(f.engine, (await submit(f, 'video')).id);
  assert.equal(video.status, 'completed', video.error); assert.deepEqual(await readFile(video.result.path), f.video);
  assert.equal(video.params.seconds, 5); assert.equal(video.remote.id, 'video_fixture');
  assert.equal(image.remote.id, 'image_fixture');
  const posts = f.requests.filter(r => r.method === 'POST');
  assert.deepEqual(posts[0].body, { prompt: 'Local fal fixture only', num_images: 2, image_size: { width: 1024, height: 1024 }, output_format: 'png' });
  assert.equal(posts[0].headers.authorization, 'Key image-fal-secret');
  assert.deepEqual(posts[1].body, { prompt: 'Local fal fixture only', duration: '5', resolution: '720p', aspect_ratio: '16:9' });
  assert.equal(posts[1].url, `${FAL_BASE}/${VIDEO_MODEL}`); assert.equal(posts[1].headers.authorization, 'Key video-fal-secret');
  assert.ok(f.requests.some(r => r.url === `${FAL_BASE}/fal-ai/wan-25-preview/requests/video_fixture/status`));
  assert.ok(!f.requests.some(r => /text-to-video\/requests/.test(r.url)));
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  assert.deepEqual(await f.engine.designStore.state(), originalDesign);
  const read = await proxy.handle('motion_images', { action: 'read', projectId: f.design.id, candidateId: image.result.candidates[0].id });
  assert.match(read.src, /^data:image\/png;base64,/);
  const adopted = await proxy.handle('video_generations', { action: 'import', projectId: f.project.id, jobId: video.id, revision: f.project.revision });
  assert.equal(adopted.assets.length, 1); assert.equal(adopted.clips.length, 0);
  const again = await proxy.handle('video_generations', { action: 'import', projectId: f.project.id, jobId: video.id, revision: adopted.revision });
  assert.equal(again.revision, adopted.revision);
  assert.ok(!JSON.stringify(await f.engine.state({ includeTemplates: false })).includes('fal-secret'));
  await f.reopen();
  assert.equal((await f.engine.handle('job_status', { jobId: video.id })).remote.id, 'video_fixture');
  f.done();
});

test('fal admission rejects unsupported models, reference edits and wrong duration before a paid request', async t => {
  const f = await fixture(t);
  const referenceImage = `data:image/png;base64,${f.image.toString('base64')}`;
  await assert.rejects(submit(f, 'image', { referenceImage }), /参考图/);
  await assert.rejects(submit(f, 'video', { seconds: 4 }), /5、10/);
  await assert.rejects(submit(f, 'video', { size: '1792x1024' }), /尺寸/);
  await assert.rejects(submit(f, 'video', { prompt: 'a'.repeat(1501) }), /1500/);
  await f.engine.settingsUpdate({ imageModel: 'fal-ai/unknown/model' });
  await assert.rejects(submit(f, 'image'), /已适配/);
  assert.equal((await f.engine.handle('motion_images', { action: 'list', projectId: f.design.id })).provider.available, false);
  assert.equal(f.requests.length, 0); assert.equal(f.engine.store.state.jobs.length, 0);
  assert.equal(prepareVideoGeneration({ ...videoParams, seconds: 10 }, f.engine.store.state.settings).seconds, 10);
  assert.throws(() => prepareImageGeneration({ ...imageParams, reference: {} }, { ...f.engine.store.state.settings, imageModel: IMAGE_MODEL }), /参考图/);
  f.done();
});

test('fal failures and hostile task/media URLs never publish or forward credentials', async t => {
  const f = await fixture(t);
  for (const failure of ['foreign-status', 'foreign-media', 'state-error', 'result', 'result-error', 'invalid-media', 'oversize']) {
    f.setFailure(failure);
    const job = await finished(f.engine, (await submit(f, 'video')).id);
    assert.equal(job.status, 'failed', failure); assert.ok(job.error); assert.ok(!job.error.includes('fixture-secret-body'));
    assert.deepEqual(await readdir(videoDirectory(f, job)), []);
    assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  }
  assert.ok(!f.requests.some(r => new URL(r.url).hostname === 'other.example'));
  for (const url of ['https://evil.fal.media.evil.example/asset', 'https://fal.media:8443/asset', 'http://fal.media/asset', 'https://storage.googleapis.com/another-bucket/file', 'https://user:pass@fal.media/asset']) assert.throws(() => falMediaUrl(url));
  assert.match(falMediaUrl('https://storage.googleapis.com/falserverless/example.mp4?signature=test').href, /falserverless/);
  const params = { ...imageParams };
  await assert.rejects(generateFalMedia({ kind: 'image', params, key: 'private-key', signal: new AbortController().signal, request: async () => { throw new Error('private-key transport URL'); } }), error => /连接失败/.test(error.message) && !error.message.includes('private-key'));
  f.done();
});

test('fal local cancel retains task IDs, stops downloads/polls and shutdown drains without claiming provider cancellation', async t => {
  const f = await fixture(t);
  f.setFailure('poll');
  const job = await submit(f, 'video');
  while (!(await f.engine.handle('job_status', { jobId: job.id })).remote) await new Promise(resolve => setTimeout(resolve, 5));
  const queued = await submit(f, 'image');
  await f.engine.handle('job_cancel', { jobId: queued.id }); await f.engine.handle('job_cancel', { jobId: job.id });
  const cancelled = await finished(f.engine, job.id); assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.remote.id, 'video_fixture');
  assert.deepEqual(await readdir(videoDirectory(f, cancelled)), []);
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 1);
  f.setFailure(''); const started = Promise.withResolvers(), closed = Promise.withResolvers();
  f.setDownload(({ signal }) => { signal.addEventListener('abort', () => closed.resolve(), { once: true }); return new Response(new ReadableStream({ start(controller) { controller.enqueue(f.video.subarray(0, 64)); started.resolve(); signal.addEventListener('abort', () => controller.error(signal.reason), { once: true }); } })); });
  const partial = await submit(f, 'video'); await started.promise;
  await f.engine.close(); await closed.promise;
  assert.equal(f.engine.store.state.jobs.find(j => j.id === partial.id).status, 'cancelled');
  assert.deepEqual(await readdir(f.engine.store.state.jobs.find(j => j.id === partial.id).videoOutputDir), []);
  assert.ok(!f.requests.some(r => r.url.endsWith('/cancel')), 'local cancellation does not falsely claim remote cancellation');
  f.done();
});

// This fixture maps only official hostnames to deterministic local Responses. It
// does not contact a cloud provider, consume credits, or establish model quality.
test('browser selects fal catalog models, previews generated media and explicitly adopts image and video candidates', { timeout: 90000 }, async t => {
  const f = await fixture(t), app = await f.app(), browser = await f.browser(), context = await browser.newContext({ viewport: { width: 1500, height: 1100 } });
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await f.engine.settingsUpdate({ imageApiBase: '', imageModel: '', imageApiKey: '', videoApiBase: '', videoModel: '', videoApiKey: '' });
  await page.goto(`${app.url}/?view=settings`);
  for (const [label, model, key] of [['图像', IMAGE_MODEL, 'image-fal-secret'], ['视频', VIDEO_MODEL, 'video-fal-secret']]) {
    await page.getByLabel(`${label}服务商`, { exact: true }).selectOption('fal');
    assert.equal(await page.getByLabel(`${label} API 地址`, { exact: true }).inputValue(), FAL_BASE);
    await page.getByLabel(`${label} API Key`, { exact: true }).fill(key);
    await page.getByRole('button', { name: '保存设置', exact: true }).click(); await page.getByText('配置与服务保持同步', { exact: true }).waitFor();
    await page.getByRole('button', { name: `刷新${label}模型目录`, exact: true }).click();
    await page.getByText(`${label}目录已刷新 · 2 个模型`, { exact: true }).waitFor();
    await page.getByLabel(`${label}目录模型`, { exact: true }).selectOption(model);
    await page.getByRole('button', { name: '保存设置', exact: true }).click(); await page.getByText('配置与服务保持同步', { exact: true }).waitFor();
    assert.equal(await page.getByLabel(`${label} API Key`, { exact: true }).inputValue(), '');
  }
  const composition = createMotionComposition(); composition.layers.push(createMotionLayer('text', composition, 'unchanged-text'));
  const artifact = await f.engine.handle('motion_composition', { action: 'save', projectId: f.design.id, name: 'fal-motion.html', revision: 0, composition });
  await page.goto(`${app.url}/?view=design&panel=motion&project=${f.design.id}&artifact=${artifact.id}`);
  await page.getByLabel('选择动效文件', { exact: true }).selectOption(artifact.id);
  await page.getByRole('button', { name: '图像候选', exact: true }).click();
  const images = page.getByRole('region', { name: '图像候选', exact: true });
  await images.getByLabel('图像候选数量', { exact: true }).selectOption('1');
  await images.getByLabel('图像生成描述', { exact: true }).fill('Local fal browser image fixture');
  await images.getByRole('button', { name: '生成图像候选', exact: true }).click();
  await images.getByRole('button', { name: '预览候选 1', exact: true }).click();
  await images.getByRole('figure', { name: '候选预览', exact: true }).waitFor();
  assert.equal((await f.engine.designStore.readContent(artifact.id)).revision, 1);
  await images.getByRole('button', { name: '加入图层', exact: true }).click();
  const saveResponse = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/design/projects/${f.design.id}/motion`);
  await page.getByRole('button', { name: '保存动效', exact: true }).click();
  assert.equal((await saveResponse).status(), 201);
  const read = await f.engine.handle('motion_composition', { action: 'read', projectId: f.design.id, artifactId: artifact.id });
  assert.equal(read.revision, 2); assert.equal(read.composition.layers.length, 2); assert.equal(read.composition.layers[0].id, composition.layers[0].id);
  await page.goto(`${app.url}/?view=design&panel=video`);
  await page.getByRole('combobox', { name: '选择剪辑项目', exact: true }).selectOption(f.project.id);
  const panel = page.getByRole('region', { name: '视频生成候选', exact: true });
  await panel.getByLabel('视频生成描述', { exact: true }).fill('Local fal browser video fixture');
  assert.deepEqual(await panel.getByLabel('视频生成时长', { exact: true }).locator('option').evaluateAll(nodes => nodes.map(n => n.value)), ['5', '10']);
  await panel.getByRole('button', { name: '生成视频候选', exact: true }).click();
  const adopt = panel.getByRole('button', { name: '采纳为项目素材', exact: true }); await adopt.waitFor();
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  const preview = panel.getByLabel('生成视频预览', { exact: true });
  await preview.evaluate(video => { video.currentTime = 1; });
  await page.waitForFunction(() => { const video = document.querySelector('[data-video-generation] video'); return video?.readyState >= 2 && !video.seeking; });
  assert.equal(await preview.evaluate(v => v.videoWidth === 1280 && v.videoHeight === 720 && v.duration === 5), true);
  await adopt.click(); await panel.getByRole('button', { name: '已导入项目', exact: true }).waitFor();
  const adopted = await f.engine.handle('project_get', { projectId: f.project.id }); assert.equal(adopted.assets.length, 1); assert.equal(adopted.clips.length, 0);
  await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  assert.deepEqual(errors, []);
  if (process.env.EAC_FAL_EVIDENCE) {
    await page.screenshot({ path: join(process.env.EAC_FAL_EVIDENCE, 'fal-browser-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1500, height: 1100 });
    await page.screenshot({ path: join(process.env.EAC_FAL_EVIDENCE, 'fal-browser-video.png'), fullPage: true });
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(process.env.EAC_FAL_EVIDENCE, 'fal-browser-receipt.json'), JSON.stringify({ at: new Date().toISOString(), cloud: false, provider: 'official-host deterministic Response fixture', selectedModels: [IMAGE_MODEL, VIDEO_MODEL], videoParams: f.requests.find(r => r.method === 'POST' && r.url.endsWith(VIDEO_MODEL)).body, imageAndVideoPreviewsDecoded: true, explicitAdoptionVerified: true, mobileWidth: 390, pageErrors: errors }, null, 2));
  }
  await context.close();
  f.done();
});

test('fal catalog rejects malformed cursors and endpoints, excess bytes, stalled pagination and timeout', async () => {
  const config = modelCatalogConfig({ imageApiBase: FAL_BASE }, 'image');
  for (const body of [
    { models: [{ endpoint_id: IMAGE_MODEL }], has_more: true },
    { models: [{ endpoint_id: IMAGE_MODEL }], has_more: true, next_cursor: 'bad\ncursor' },
    { models: [{ endpoint_id: 'fal-ai/../../stolen' }], has_more: false },
    { models: [{ endpoint_id: IMAGE_MODEL }], has_more: 'false' },
    { models: [], has_more: false, next_cursor: 'contradictory' },
  ]) await assert.rejects(refreshModelCatalog(config, { request: async () => json(body) }), /分页|ID/);
  await assert.rejects(refreshModelCatalog(config, { request: async () => json({ models: [{ endpoint_id: IMAGE_MODEL }], has_more: true, next_cursor: 'same' }) }), /未前进/);
  await assert.rejects(refreshModelCatalog(config, { request: async () => new Response('x', { headers: { 'content-length': String(2 * 1024 * 1024 + 1) } }) }), /大小限制/);
  const hanging = createServer(() => {});
  await new Promise(resolve => hanging.listen(0, '127.0.0.1', resolve));
  try {
    await assert.rejects(refreshModelCatalog(config, { timeoutMs: 10, request: async (_url, options) => fetch(`http://127.0.0.1:${hanging.address().port}`, options) }), /时限/);
  } finally { hanging.closeAllConnections(); await new Promise(resolve => hanging.close(resolve)); }
});

test('fal task errors, malformed responses and transport failures stay private and never retry submission', async () => {
  for (const response of [() => json({ private: 'provider-private' }, 401), () => json(null), () => json({ request_id: '../stolen' }), () => new Response('not JSON')]) {
    let requests = 0;
    await assert.rejects(generateFalMedia({ kind: 'image', params: imageParams, key: 'provider-private', signal: new AbortController().signal, request: async (_url, init) => { requests++; assert.equal(init.redirect, 'error'); return response(); } }));
    assert.equal(requests, 1);
  }
  const controller = new AbortController(); let requests = 0;
  await assert.rejects(generateFalMedia({ kind: 'video', params: videoParams, key: 'provider-private', signal: controller.signal, request: async (_url, { signal }) => {
    requests++; controller.abort(new Error('bounded local cancellation')); signal.throwIfAborted();
  } }), /bounded local cancellation/);
  assert.equal(requests, 1);
});
test('malformed fal pagination fails refresh and preserves the previous complete catalog', async t => {
  const f = await fixture(t);
  const good = await f.engine.handle('generation_models', { kind: 'image', action: 'refresh' });
  f.setFailure('bad-catalog');
  await assert.rejects(f.engine.handle('generation_models', { kind: 'image', action: 'refresh' }), /分页/);
  assert.deepEqual(await f.engine.handle('generation_models', { kind: 'image', action: 'list' }), good);
  await f.reopen();
  assert.deepEqual(await f.engine.handle('generation_models', { kind: 'image', action: 'list' }), good);
  f.done();
});
test('fal validates requested aspect, duration and square-pixel geometry from decoded media', async t => {
  const f = await fixture(t);
  for (const params of [{ size: '720p-9:16' }, { seconds: 10 }]) {
    const job = await finished(f.engine, (await submit(f, 'video', params)).id);
    assert.equal(job.status, 'failed'); assert.match(job.error, /比例与时长/);
    assert.deepEqual(await readdir(videoDirectory(f, job)), []);
  }
  const alteredPath = join(f.directory, 'non-square.mp4');
  const encoded = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', join(f.directory, 'video.mp4'), '-vf', 'setsar=2/1', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'copy', alteredPath], { windowsHide: true });
  assert.equal(encoded.status, 0, encoded.stderr?.toString());
  const bytes = await readFile(alteredPath); f.setDownload(() => new Response(bytes));
  const job = await finished(f.engine, (await submit(f, 'video')).id);
  assert.equal(job.status, 'failed'); assert.match(job.error, /比例与时长/);
  assert.deepEqual(await readdir(videoDirectory(f, job)), []);
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  f.done();
});

test('GPT image editing preserves ordered duplicate inputs in private snapshots and publishes one candidate without adoption', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  await f.engine.settingsUpdate({ imageModel: EDIT_MODEL });
  const source = `data:image/png;base64,${f.image.toString('base64')}`;
  const references = Array(16).fill(source);
  const before = await f.engine.designStore.state();
  const submitted = await submit(f, 'image', { referenceImages: references });
  references.reverse(); references[0] = 'data:image/png;base64,not-valid';
  const job = await finished(f.engine, submitted.id);
  assert.equal(job.status, 'completed', job.error);
  assert.equal(job.result.candidates.length, 1);
  assert.equal(job.params.references.length, 16);
  assert.ok(job.params.references.every(row => row.width === 1024 && row.height === 1024));
  const post = f.requests.find(row => row.method === 'POST');
  assert.equal(post.url, `${FAL_BASE}/${EDIT_MODEL}`);
  assert.deepEqual(post.body, { prompt: 'Local fal fixture only', image_urls: Array(16).fill(source) });
  assert.equal(post.headers.authorization, 'Key image-fal-secret');
  assert.ok(f.requests.some(row => row.url === `${FAL_BASE}/openai/gpt-image-2/requests/image_fixture/status`));
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
  assert.ok(!JSON.stringify(job).includes(source), 'public metadata never contains the private input');
  assert.ok(!JSON.stringify(JSON.parse(await readFile(f.engine.store.file, 'utf8')).jobs).includes(source));
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  assert.deepEqual(await f.engine.designStore.state(), before);
  f.done();
});

test('GPT edit rejects missing, conflicting, forged and unsupported parameters before a generation POST', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  await f.engine.settingsUpdate({ imageModel: EDIT_MODEL });
  const source = `data:image/png;base64,${f.image.toString('base64')}`;
  for (const params of [
    {}, { referenceImages: [] }, { referenceImages: Array(17).fill(source) },
    { referenceImage: source, referenceImages: [source] },
    { referenceImages: [source], count: 2 }, { referenceImages: [source], size: '1024x1024' },
    { references: [{ mime: 'image/png', bytes: f.image.length, sha256: '0'.repeat(64) }] },
  ]) await assert.rejects(submit(f, 'image', params));
  assert.equal(f.requests.length, 0);
  assert.equal(f.engine.store.state.jobs.length, 0);
  f.done();
});

test('Wan first-frame video uses its own wire contract and accepts verified output with a different aspect', { timeout: 60000 }, async t => {
  const f = await fixture(t), proxy = createRemoteEngine((await f.app()).url);
  await f.engine.settingsUpdate({ videoModel: FRAME_MODEL });
  const source = `data:image/png;base64,${f.image.toString('base64')}`;
  const submitted = await proxy.handle('job_submit', { projectId: f.project.id, type: 'video-generate', params: { prompt: 'Local first-frame fixture', referenceImage: source, resolution: '1080p' } });
  const job = await finished(f.engine, submitted.id);
  assert.equal(job.status, 'completed', job.error);
  const post = f.requests.find(row => row.method === 'POST');
  assert.deepEqual(post.body, { prompt: 'Local first-frame fixture', image_url: source, duration: '5', resolution: '1080p' });
  assert.equal(post.url, `${FAL_BASE}/${FRAME_MODEL}`);
  assert.equal(post.headers.authorization, 'Key video-fal-secret');
  assert.equal(Object.hasOwn(post.body, 'aspect_ratio'), false);
  assert.equal(Object.hasOwn(job.params, 'size'), false);
  assert.equal(job.params.references[0].width, 1024);
  assert.equal(job.params.references[0].height, 1024);
  assert.equal(job.result.width, 1280); assert.equal(job.result.height, 720);
  assert.deepEqual(await readFile(job.result.path), f.video);
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  const adopted = await proxy.handle('video_generations', { action: 'import', projectId: f.project.id, jobId: job.id, revision: f.project.revision });
  assert.equal(adopted.assets.length, 1);
  assert.equal(adopted.clips.length, 0);
  f.done();
});

test('Wan first-frame admission rejects missing inputs and text-video size controls without network access', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  await f.engine.settingsUpdate({ videoModel: FRAME_MODEL });
  const source = `data:image/png;base64,${f.image.toString('base64')}`;
  for (const params of [{}, { referenceImage: source, size: '720p-16:9' }, { referenceImage: source, resolution: '4k' },
    { referenceImages: [source, source] }, { referenceImage: source, seconds: 4 }]) await assert.rejects(submit(f, 'video', params));
  assert.equal(f.requests.length, 0); assert.equal(f.engine.store.state.jobs.length, 0);
  f.done();
});

test('queued and running first-frame inputs are private and removed on cancellation without submitting the queued request', { timeout: 30000 }, async t => {
  const started = Promise.withResolvers();
  let posts = 0;
  const f = await fixture(t, { request: async (value, init) => {
    if (init.method === 'POST') {
      posts++;
      started.resolve();
      return json({ request_id: 'never_complete' });
    }
    return json({ status: 'IN_PROGRESS' });
  }, pollIntervalMs: 1000 });
  await f.engine.settingsUpdate({ videoModel: FRAME_MODEL });
  const source = `data:image/png;base64,${f.image.toString('base64')}`;
  const first = await submit(f, 'video', { referenceImage: source }); await started.promise;
  const queued = await submit(f, 'video', { referenceImage: source });
  const path = join(f.engine.store.root, 'image-inputs', first.id, '0');
  assert.deepEqual(await readFile(path), f.image);
  await f.engine.settingsUpdate({ outputRoot: f.engine.store.root });
  assert.equal(await f.engine.canServeFile(path), false);
  await f.engine.handle('job_cancel', { jobId: queued.id });
  await f.engine.handle('job_cancel', { jobId: first.id });
  assert.equal((await finished(f.engine, first.id)).status, 'cancelled');
  assert.equal((await f.engine.handle('job_status', { jobId: queued.id })).remote, undefined);
  assert.equal(posts, 1);
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  f.done();
});

// Real built UI -> HTTP -> Store queue -> native fal fixture -> real raster/MP4.
// The account-free provider boundary does not establish live fal entitlement or quality.
test('built workbench generates ordered GPT edits and Wan first-frame candidates with explicit adoption', { timeout: 90000 }, async t => {
  const f = await fixture(t), app = await f.app(), browser = await f.browser();
  await f.engine.settingsUpdate({ imageModel: EDIT_MODEL, videoModel: FRAME_MODEL });
  const blueFile = join(f.directory, 'blue-reference.png');
  const encoded = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=1024x1024', '-frames:v', '1', blueFile], { windowsHide: true });
  assert.equal(encoded.status, 0, encoded.stderr?.toString());
  const blue = `data:image/png;base64,${(await readFile(blueFile)).toString('base64')}`;
  const source = `data:image/png;base64,${f.image.toString('base64')}`;
  const composition = createMotionComposition();
  composition.layers.push({ ...createMotionLayer('image', composition, 'picture'), name: 'Original reference', src: blue,
    x: 120, y: 80, width: 400, height: 320, start: 1, duration: 3,
    keyframes: { opacity: [{ time: 0, value: 0, easing: 'linear' }, { time: 1, value: 1, easing: 'linear' }] } });
  const artifact = await f.engine.handle('motion_composition', { action: 'save', projectId: f.design.id, name: 'reference-motion.html', revision: 0, composition });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
  const errors = [], failedRequests = [];
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  const evidence = process.env.EAC_REFERENCE_EVIDENCE ? join(process.env.EAC_REFERENCE_EVIDENCE, 'built-workbench') : null;
  if (evidence) await mkdir(evidence, { recursive: true });
  await page.goto(`${app.url}/?view=design&panel=motion&project=${f.design.id}&artifact=${artifact.id}`);
  await page.getByLabel('图层名称', { exact: true }).fill('Uncommitted reference draft');
  await page.getByRole('button', { name: '图像候选', exact: true }).click();
  const images = page.getByRole('region', { name: '图像候选', exact: true });
  await images.getByRole('button', { name: '添加所选图片', exact: true }).click();
  await images.getByLabel('选择图像参考文件', { exact: true }).setInputFiles({ name: 'ordered-second.png', mimeType: 'image/png', buffer: f.image });
  await images.getByText('参考图 2 / 16', { exact: false }).waitFor();
  await images.getByRole('button', { name: '添加所选图片', exact: true }).click();
  await images.getByRole('button', { name: '上移参考图 3', exact: true }).click();
  assert.equal(await images.getByLabel('图像生成方式', { exact: true }).inputValue(), 'edit');
  assert.equal(await images.getByLabel('图像候选数量', { exact: true }).inputValue(), '1');
  assert.equal(await images.getByLabel('图像候选尺寸', { exact: true }).count(), 0);
  await images.getByLabel('图像生成描述', { exact: true }).fill('Keep timing and geometry; local GPT fixture');
  const submittedImage = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/jobs');
  await images.getByRole('button', { name: '生成编辑候选', exact: true }).click();
  const imageResponse = await submittedImage; assert.equal(imageResponse.status(), 202);
  const imageJob = await finished(f.engine, (await imageResponse.json()).id);
  assert.equal(imageJob.status, 'completed', imageJob.error);
  const editPost = f.requests.find(row => row.method === 'POST');
  assert.deepEqual(editPost.body, { prompt: 'Keep timing and geometry; local GPT fixture', image_urls: [blue, blue, source] });
  assert.equal(editPost.headers.authorization, 'Key image-fal-secret');
  assert.equal(editPost.url, `${FAL_BASE}/${EDIT_MODEL}`);
  assert.equal((await f.engine.designStore.readContent(artifact.id)).revision, 1);
  const draftKey = `eac:motion-draft:${f.design.id}:${artifact.id}`;
  assert.equal(await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).composition.layers[0].name, draftKey), 'Uncommitted reference draft');
  await images.getByRole('button', { name: '预览候选 1', exact: true }).click();
  const previewImage = images.getByRole('figure', { name: '候选预览', exact: true }).locator('img');
  await previewImage.evaluate(image => image.decode());
  assert.deepEqual(await previewImage.evaluate(image => [image.naturalWidth, image.naturalHeight]), [1024, 1024]);
  assert.equal(await page.locator('[data-layer-id="picture"] img').getAttribute('src'), blue);
  await images.getByRole('button', { name: '关闭候选预览', exact: true }).click();
  await images.getByRole('button', { name: '替换所选图片', exact: true }).click();
  await page.waitForFunction(src => document.querySelector('[data-layer-id="picture"] img')?.src === src, source);
  await page.waitForFunction(({ key, src }) => JSON.parse(sessionStorage.getItem(key))?.composition.layers[0].src === src, { key: draftKey, src: source });
  const replaced = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).composition.layers[0], draftKey);
  assert.deepEqual(replaced, { ...composition.layers[0], name: 'Uncommitted reference draft', src: source });
  assert.equal((await f.engine.designStore.readContent(artifact.id)).revision, 1);
  const saved = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/design/projects/${f.design.id}/motion`);
  await page.getByRole('button', { name: '保存动效', exact: true }).click(); assert.equal((await saved).status(), 201);
  assert.equal((await f.engine.designStore.readContent(artifact.id)).revision, 2);
  assert.ok((await f.engine.designStore.readContent(artifact.id, 1)).content.includes(blue));
  await page.goto(`${app.url}/?view=design&panel=video`);
  await page.getByRole('combobox', { name: '选择剪辑项目', exact: true }).selectOption(f.project.id);
  const videos = page.getByRole('region', { name: '视频生成候选', exact: true });
  await videos.getByLabel('视频生成描述', { exact: true }).fill('Local Wan first-frame browser fixture');
  assert.equal(await videos.getByRole('button', { name: '生成视频候选', exact: true }).isDisabled(), true);
  await videos.getByLabel('选择视频首帧文件', { exact: true }).setInputFiles({ name: 'first-frame.png', mimeType: 'image/png', buffer: f.image });
  await videos.getByRole('img', { name: '视频首帧：first-frame.png', exact: true }).waitFor();
  assert.equal(await videos.getByLabel('视频生成尺寸', { exact: true }).count(), 0);
  assert.equal(await videos.getByLabel('视频生成时长', { exact: true }).inputValue(), '5');
  assert.equal(await videos.getByLabel('视频生成分辨率', { exact: true }).inputValue(), '1080p');
  const submittedVideo = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/jobs');
  await videos.getByRole('button', { name: '生成视频候选', exact: true }).click();
  const videoResponse = await submittedVideo; assert.equal(videoResponse.status(), 202);
  const videoJob = await finished(f.engine, (await videoResponse.json()).id);
  assert.equal(videoJob.status, 'completed', videoJob.error);
  assert.deepEqual(f.requests.filter(row => row.method === 'POST').map(row => row.url), [`${FAL_BASE}/${EDIT_MODEL}`, `${FAL_BASE}/${FRAME_MODEL}`]);
  assert.deepEqual(f.requests.find(row => row.url === `${FAL_BASE}/${FRAME_MODEL}`).body,
    { prompt: 'Local Wan first-frame browser fixture', image_url: source, duration: '5', resolution: '1080p' });
  const adopt = videos.getByRole('button', { name: '采纳为项目素材', exact: true }); await adopt.waitFor();
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  const preview = videos.getByLabel('生成视频预览', { exact: true });
  await preview.evaluate(video => { video.currentTime = 1; });
  await page.waitForFunction(() => { const video = document.querySelector('[data-video-generation] video'); return video?.readyState >= 2 && !video.seeking; });
  assert.equal(await preview.evaluate(video => video.videoWidth === 1280 && video.videoHeight === 720 && video.duration === 5), true);
  assert.equal(await preview.evaluate(async video => { video.muted = true; await video.play(); return !video.paused; }), true);
  const pixels = await preview.evaluate(video => { video.pause(); const canvas = document.createElement('canvas'); canvas.width = 16; canvas.height = 16; const context = canvas.getContext('2d'); context.drawImage(video, 0, 0, 16, 16); return Array.from(context.getImageData(0, 0, 16, 16).data).some((value, index) => index % 4 !== 3 && value > 20); });
  assert.equal(pixels, true);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    if (evidence) await page.screenshot({ path: join(evidence, `first-frame-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1500, height: 1100 });
  await adopt.click(); await videos.getByRole('button', { name: '已导入项目', exact: true }).waitFor();
  const adopted = await f.engine.handle('project_get', { projectId: f.project.id });
  assert.equal(adopted.assets.length, 1); assert.equal(adopted.clips.length, 0); assert.equal(adopted.revision, f.project.revision + 1);
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  assert.deepEqual(errors, []);
  assert.ok(!JSON.stringify(await f.engine.state({ includeTemplates: false })).includes('image-fal-secret'));
  assert.ok(!JSON.stringify(await f.engine.state({ includeTemplates: false })).includes('video-fal-secret'));
  if (evidence) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(evidence, 'receipt.json'), JSON.stringify({ node: process.version, browser: browser.version(), cloud: false, submittedProfiles: [EDIT_MODEL, FRAME_MODEL], orderedDuplicates: true,
      draftRetained: true, replacementPreservedGeometryTimingKeyframes: true, immutableRevision: 2, oldRevisionRetained: true, decodedImage: [1024, 1024], decodedPlayableVideo: [1280, 720, 5],
      framesReadIntoCanvas: pixels, noAutoAdoption: true, explicitVideoImport: true, phoneWidths: [390, 320], postCount: 2, errors, failedRequests }, null, 2));
  }
  await page.close(); f.done();
});
