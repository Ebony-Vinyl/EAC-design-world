import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, writeFile, readdir, rm, mkdir, rename, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { browserLaunchOptions } from '../src/browser.mjs';
import { createRemoteEngine, createToolRegistrations } from '../plugin/host.mjs';
import { toolDefinitions } from '../src/tools.mjs';
import { mcpRoute } from '../src/mcp.mjs';

async function fixture(t, handler, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'eac-video-generation-'));
  const media = join(directory, 'fixture.mp4');
  const encoded = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=12:d=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', media], { windowsHide: true });
  assert.equal(encoded.status, 0, encoded.stderr?.toString());
  const bytes = await readFile(media), requests = [];
  let polls = 0;
  const provider = http.createServer(async (request, response) => {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const record = { path: request.url, method: request.method, authorization: request.headers.authorization, body: null };
    if (chunks.length) {
      const form = await new Request('http://fixture.local', { method: 'POST', headers: { 'content-type': request.headers['content-type'] }, body: Buffer.concat(chunks) }).formData();
      record.body = Object.fromEntries(form);
    }
    requests.push(record);
    if (handler) return handler({ request, response, record, bytes, requests });
    if (request.url.endsWith('/content')) { response.writeHead(200, { 'content-type': 'video/mp4' }); return response.end(bytes); }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ id: 'video_fixture', status: request.method === 'POST' ? 'queued' : ++polls === 1 ? 'in_progress' : 'completed', progress: polls === 1 ? 50 : 0 }));
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  let engine = await createEngine({ dataDir: join(directory, 'data'), videoGenerationOptions: { pollIntervalMs: 5, ...options } });
  const project = await engine.handle('project_create', { title: 'Generated video fixture', width: 1280, height: 720, fps: 12 });
  const base = `http://127.0.0.1:${provider.address().port}/v1`;
  await engine.settingsUpdate({ videoApiBase: base, videoModel: 'fixture-video-model', videoApiKey: 'fixture-video-secret' });
  let app, browser, passed = false;
  t.after(async () => {
    await browser?.close(); await app?.close(); await engine.close(); provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    else console.error(`Retained video generation failure: ${directory}`);
  });
  return { directory, media, bytes, project, requests, base, get engine() { return engine; },
    async app() { return app ||= await startServer({ engine, port: 0 }); },
    async browser() { return browser ||= await chromium.launch(browserLaunchOptions(chromium)); },
    async reopen() { await app?.close(); app = null; await engine.close(); engine = await createEngine({ dataDir: join(directory, 'data'), videoGenerationOptions: { pollIntervalMs: 5, ...options } }); },
    done() { passed = true; } };
}
const submit = (f, params = {}) => f.engine.handle('job_submit', { projectId: f.project.id, type: 'video-generate', params: { prompt: 'A scenic camera move', ...params } });
async function finished(engine, id) {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    const job = await engine.handle('job_status', { jobId: id });
    if (!['queued', 'running'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail('Video generation job did not settle');
}
const outputDirectory = (f, job) => join(f.engine.store.state.settings.outputRoot, f.project.id, job.id, 'video-generation');

test('async video candidates share the queue, native/HTTP/MCP contract, explicit imports and persisted project history', { timeout: 60000 }, async t => {
  const f = await fixture(t), app = await f.app(), proxy = createRemoteEngine(app.url);
  const queued = await proxy.handle('job_submit', { projectId: f.project.id, type: 'video-generate', params: { prompt: 'Camera crosses the scene', apiKey: 'must-not-persist' } });
  const job = await finished(f.engine, queued.id);
  assert.equal(job.status, 'completed', job.error);
  assert.deepEqual(f.requests.map(r => r.path), ['/v1/videos', '/v1/videos/video_fixture', '/v1/videos/video_fixture', '/v1/videos/video_fixture/content']);
  assert.deepEqual(f.requests[0].body, { prompt: 'Camera crosses the scene', model: 'fixture-video-model', size: '1280x720', seconds: '4' });
  assert.ok(f.requests.every(r => r.authorization === 'Bearer fixture-video-secret'));
  assert.equal(job.remote.id, 'video_fixture'); assert.equal(job.remote.status, 'completed');
  assert.equal(job.result.width, 1280); assert.equal(job.result.height, 720); assert.equal(job.result.duration, 4);
  assert.deepEqual(await readFile(job.result.path), f.bytes);
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project, 'generation does not adopt or edit the project');
  const tool = createToolRegistrations(f.engine, toolDefinitions).find(item => item.name === 'eac_video_generations');
  assert.equal(tool.isConcurrencySafe(), false, 'mixed read/import tool is conservatively mutating');
  const native = await tool.execute({ action: 'list', projectId: f.project.id });
  assert.deepEqual(await proxy.handle('video_generations', { action: 'list', projectId: f.project.id }), native);
  assert.ok(!JSON.stringify(native).includes('fixture-video-secret')); assert.ok(!JSON.stringify(native).includes('must-not-persist'));
  assert.deepEqual(mcpRoute('video_generations', { action: 'list', projectId: 'p /1' }), ['GET', '/api/projects/p%20%2F1/generations']);
  assert.throws(() => mcpRoute('video_generations', { action: 'delete' }), /list.*import/);
  await assert.rejects(proxy.handle('video_generations', { action: 'import', projectId: f.project.id, jobId: job.id }), /修订/);
  const other = await f.engine.handle('project_create', { title: 'Other project' });
  await assert.rejects(proxy.handle('video_generations', { action: 'import', projectId: other.id, jobId: job.id, revision: other.revision }), /不属于/);
  const adopted = await proxy.handle('video_generations', { action: 'import', projectId: f.project.id, jobId: job.id, revision: f.project.revision });
  assert.equal(adopted.assets.length, 1); assert.equal(adopted.assets[0].kind, 'video'); assert.equal(adopted.clips.length, 0);
  assert.equal(adopted.revision, 2);
  const again = await proxy.handle('video_generations', { action: 'import', projectId: f.project.id, jobId: job.id, revision: adopted.revision });
  assert.deepEqual(again, adopted, 'reimport is idempotent and does not increment revision');
  await assert.rejects(proxy.handle('video_generations', { action: 'import', projectId: f.project.id, jobId: job.id, revision: 1 }), /修订/);
  const generic = await fetch(`${app.url}/api/tools/video_generations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'import', projectId: f.project.id, jobId: job.id, revision: 2 }) });
  assert.equal(generic.status, 404);
  await f.reopen();
  assert.equal((await f.engine.handle('video_generations', { action: 'list', projectId: f.project.id })).jobs[0].status, 'completed');
  assert.equal((await f.engine.handle('project_get', { projectId: f.project.id })).assets.length, 1);
  await writeFile(job.result.path, Buffer.from('tampered'));
  await assert.rejects(f.engine.handle('video_generations', { action: 'import', projectId: f.project.id, jobId: job.id, revision: 2 }), /已变化/);
  assert.equal((await f.engine.handle('project_get', { projectId: f.project.id })).revision, 2);
  f.done();
});

test('video settings validate atomically, keep credentials write-only and reject invalid requests before queue admission', { timeout: 30000 }, async t => {
  const f = await fixture(t), original = { ...f.engine.store.state.settings };
  for (const videoApiBase of ['http://example.com/v1', 'https://user:key@example.com/v1', 'https://example.com/v1?key=secret']) await assert.rejects(f.engine.settingsUpdate({ quality: 'draft', videoApiBase }), /HTTPS|凭据|查询参数/);
  assert.deepEqual(f.engine.store.state.settings, original);
  await assert.rejects(f.engine.settingsUpdate({ videoApiKey: 42 }), /无效/);
  for (const params of [{ prompt: '' }, { seconds: 5 }, { seconds: '4' }, { size: '12x12' }]) await assert.rejects(submit(f, params), /描述|时长|尺寸/);
  const state = await f.engine.state({ includeTemplates: false });
  assert.equal(state.settings.videoApiKeyConfigured, true); assert.equal(Object.hasOwn(state.settings, 'videoApiKey'), false);
  await f.engine.settingsUpdate({ videoApiBase: '', videoModel: '', videoApiKey: '' });
  await assert.rejects(submit(f), /设置/);
  assert.equal(f.engine.store.state.jobs.length, 0); assert.equal(f.requests.length, 0);
  f.done();
});

test('failed, invalid and redirected provider responses preserve projects and publish no candidate', { timeout: 60000 }, async t => {
  let mode = 'http', mismatched;
  const f = await fixture(t, ({ response, record, bytes }) => {
    if (mode === 'http') { response.writeHead(401); return response.end('fixture-video-secret provider error'); }
    if (mode === 'redirect') { response.writeHead(302, { location: 'https://example.com/leak' }); return response.end(); }
    if (record.path.endsWith('/content')) {
      response.writeHead(200, mode === 'oversize' ? { 'content-length': 256 * 1024 * 1024 + 1 } : {});
      return response.end(mode === 'bad-media' ? Buffer.from('not a video') : mode === 'wrong-dimensions' ? mismatched : bytes);
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(mode === 'invalid-id' ? { id: '../private', status: 'queued' } : { id: 'video_fixture', status: mode === 'failed' ? 'failed' : mode === 'unknown' ? 'mystery' : 'completed', error: { message: 'fixture-video-secret' } }));
  });
  const wrong = join(f.directory, 'mismatched.mp4');
  const encoded = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=12:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', wrong], { windowsHide: true });
  assert.equal(encoded.status, 0, encoded.stderr?.toString()); mismatched = await readFile(wrong);
  for (mode of ['http', 'failed', 'invalid-id', 'unknown', 'redirect', 'bad-media', 'wrong-dimensions', 'oversize']) {
    const job = await finished(f.engine, (await submit(f)).id);
    assert.equal(job.status, 'failed', mode); assert.ok(job.error); assert.ok(!job.error.includes('fixture-video-secret'));
    assert.equal(job.result, undefined); assert.deepEqual(await readdir(outputDirectory(f, job)), [], mode);
  }
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  f.done();
});

test('local cancellation aborts provider polling, retains its remote ID and cleans staged media', { timeout: 30000 }, async t => {
  const polled = Promise.withResolvers(), closed = Promise.withResolvers();
  const f = await fixture(t, ({ response, record }) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    if (record.method === 'POST') return response.end('{"id":"video_running","status":"queued"}');
    response.on('close', () => closed.resolve()); response.write('{"id":"video_running",'); polled.resolve();
  });
  const first = await submit(f); await polled.promise;
  const queued = await submit(f); await f.engine.handle('job_cancel', { jobId: queued.id });
  await f.engine.handle('job_cancel', { jobId: first.id });
  const cancelled = await finished(f.engine, first.id); await closed.promise;
  assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.remote.id, 'video_running'); assert.equal(cancelled.result, undefined);
  assert.deepEqual(await readdir(outputDirectory(f, cancelled)), []);
  assert.ok(f.requests.every(r => r.method !== 'DELETE' && !r.path.endsWith('/content')), 'local cancellation never claims provider cancellation');
  assert.equal((await f.engine.handle('job_status', { jobId: queued.id })).status, 'cancelled');
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  f.done();
});

test('cancelling a partial video download terminates its stream and removes staged bytes', { timeout: 30000 }, async t => {
  const downloading = Promise.withResolvers(), closed = Promise.withResolvers();
  const f = await fixture(t, ({ response, record, bytes }) => {
    response.writeHead(200, { 'content-type': record.path.endsWith('/content') ? 'video/mp4' : 'application/json' });
    if (!record.path.endsWith('/content')) return response.end('{"id":"video_download","status":"completed"}');
    response.on('close', () => closed.resolve()); response.write(bytes.subarray(0, 10000)); downloading.resolve();
  });
  const first = await submit(f); await downloading.promise;
  await f.engine.handle('job_cancel', { jobId: first.id });
  const job = await finished(f.engine, first.id); await closed.promise;
  assert.equal(job.status, 'cancelled'); assert.equal(job.result, undefined);
  assert.deepEqual(await readdir(outputDirectory(f, job)), []);
  f.done();
});

test('queued requests reject changed service destinations and shutdown drains active video requests', { timeout: 30000 }, async t => {
  let running = Promise.withResolvers();
  const f = await fixture(t, ({ response, record }) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    if (record.method === 'POST') return response.end('{"id":"video_block","status":"queued"}');
    response.write('{'); running.resolve();
  });
  const first = await submit(f); await running.promise;
  const second = await submit(f); await f.engine.settingsUpdate({ videoApiBase: f.base.replace(/\/v1$/, '/v2') });
  await f.engine.handle('job_cancel', { jobId: first.id });
  const stale = await finished(f.engine, second.id);
  assert.equal(stale.status, 'failed'); assert.match(stale.error, /设置已变化/);
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 1);
  running = Promise.withResolvers();
  const third = await submit(f);
  await running.promise;
  await f.engine.close();
  assert.equal((await f.engine.handle('job_status', { jobId: third.id })).status, 'cancelled');
  assert.deepEqual(await readdir(outputDirectory(f, third)), []);
  await f.reopen();
  assert.equal((await f.engine.handle('project_get', { projectId: f.project.id })).assets.length, 0);
  f.done();
});

test('real browser configures video service, previews candidates and adopts without losing unsaved timeline edits', { timeout: 90000 }, async t => {
  const f = await fixture(t);
  const imported = await f.engine.handle('asset_import', { projectId: f.project.id, path: f.media });
  const original = await f.engine.handle('timeline_update', { projectId: f.project.id, revision: imported.revision,
    clips: [{ id: 'original-cut', assetId: imported.assets[0].id, start: 0, sourceIn: 0, duration: 1, track: 0 }] });
  const untouched = await f.engine.handle('project_create', { title: 'Unrelated retained project' });
  await f.engine.settingsUpdate({ videoApiBase: '', videoModel: '', videoApiKey: '' });
  const app = await f.app(), browser = await f.browser();
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await context.newPage(), errors = [], writes = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && /same key|unique.*key/.test(message.text())) errors.push(message.text()); });
  page.on('request', request => {
    if (['POST', 'PUT'].includes(request.method()) && /\/api\/(settings|jobs|projects\/[^/]+\/generations)$/.test(new URL(request.url()).pathname)) writes.push({ path: new URL(request.url()).pathname, body: JSON.parse(request.postData() || '{}') });
  });
  await page.goto(`${app.url}/?view=design&panel=video`);
  await page.getByRole('combobox', { name: '选择剪辑项目', exact: true }).selectOption(f.project.id);
  assert.equal(await page.locator('.timeline-editor').count(), 1, 'project changes retain exactly one timeline');
  assert.equal(await page.getByRole('combobox', { name: '选择剪辑项目', exact: true }).inputValue(), f.project.id);
  const panel = page.getByRole('region', { name: '视频生成候选', exact: true });
  await panel.getByText('请在设置中填写视频 API 地址、模型与密钥；本机服务可不填密钥', { exact: true }).waitFor();
  assert.equal(await panel.getByRole('button', { name: '生成视频候选', exact: true }).isDisabled(), true);
  const settings = await context.newPage();
  await settings.goto(`${app.url}/?view=settings`);
  await settings.getByLabel('视频 API 地址', { exact: true }).fill(f.base);
  await settings.getByLabel('视频模型', { exact: true }).fill('fixture-video-model');
  const key = settings.getByLabel('视频 API Key', { exact: true });
  assert.equal(await key.getAttribute('type'), 'password');
  await key.fill('fixture-video-secret');
  await settings.getByRole('button', { name: '保存设置', exact: true }).click();
  await settings.getByText('配置与服务保持同步', { exact: true }).waitFor();
  assert.equal(await key.inputValue(), '');
  assert.equal(await settings.getByText('视频 API Key 已配置', { exact: true }).count(), 1);
  await settings.close();
  await panel.getByRole('button', { name: '刷新视频候选', exact: true }).click();
  assert.equal(await page.getByRole('combobox', { name: '选择剪辑项目', exact: true }).inputValue(), f.project.id);
  await panel.getByLabel('视频生成描述', { exact: true }).fill('Fixture only: camera moving across a color chart');
  await panel.getByRole('button', { name: '生成视频候选', exact: true }).click();
  const candidate = panel.locator('article').first();
  const adopt = candidate.getByRole('button', { name: '采纳为项目素材', exact: true });
  await adopt.waitFor();
  assert.equal(writes.filter(r => r.path === '/api/jobs' && r.body.type === 'video-generate').length, 1);
  const job = (await f.engine.handle('video_generations', { action: 'list', projectId: f.project.id })).jobs[0];
  assert.equal(job.status, 'completed');
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), original);
  const preview = candidate.getByLabel('生成视频预览', { exact: true });
  await preview.evaluate(video => { video.currentTime = 1; });
  await page.waitForFunction(() => {
    const video = document.querySelector('[data-video-generation] video');
    return video?.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - 1) < 0.1;
  });
  const decoded = await preview.evaluate(video => {
    const canvas = document.createElement('canvas'); canvas.width = 32; canvas.height = 18;
    const context = canvas.getContext('2d'); context.drawImage(video, 0, 0, 32, 18);
    const pixels = context.getImageData(0, 0, 32, 18).data;
    return { width: video.videoWidth, height: video.videoHeight, duration: video.duration, colored: [...pixels].some((value, index) => index % 4 !== 3 && value > 32) };
  });
  assert.deepEqual(decoded, { width: 1280, height: 720, duration: 4, colored: true });
  const duration = page.getByRole('spinbutton', { name: '片段 1 保留时长 / 秒', exact: true });
  await duration.fill('0.75');
  const draftKey = `eac:timeline-draft:${f.project.id}`;
  await page.waitForFunction(key => JSON.parse(sessionStorage.getItem(key) || 'null')?.clips[0]?.duration === 0.75, draftKey);
  const draft = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), draftKey);
  assert.equal(await adopt.isDisabled(), true);
  assert.equal(writes.filter(r => r.path.endsWith('/generations')).length, 0);
  await page.reload();
  await page.getByRole('spinbutton', { name: '片段 1 保留时长 / 秒', exact: true }).waitFor();
  assert.equal(await page.getByRole('spinbutton', { name: '片段 1 保留时长 / 秒', exact: true }).inputValue(), '0.75');
  assert.deepEqual(await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), draftKey), draft);
  await panel.getByText('请先保存编排，再采纳视频；当前草稿已保留。', { exact: true }).waitFor();
  assert.equal(await adopt.isDisabled(), true);
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), original);
  await page.getByRole('button', { name: '保存编排', exact: true }).click();
  await page.getByText(`已保存 · 修订 ${original.revision + 1}`, { exact: true }).waitFor();
  await adopt.click();
  await candidate.getByRole('button', { name: '已导入项目', exact: true }).waitFor();
  const adopted = await f.engine.handle('project_get', { projectId: f.project.id });
  assert.equal(adopted.assets.length, 2); assert.equal(adopted.clips.length, 1); assert.equal(adopted.clips[0].duration, 0.75);
  assert.equal(adopted.revision, original.revision + 2);
  const generated = adopted.assets.find(asset => asset.path === job.result.path);
  assert.ok(generated);
  await page.getByRole('combobox', { name: '添加时间线素材', exact: true }).selectOption(generated.id);
  await page.getByRole('spinbutton', { name: '片段 2 开始 / 秒', exact: true }).fill('2');
  await page.getByRole('spinbutton', { name: '片段 2 轨道序号', exact: true }).fill('1');
  await page.getByRole('button', { name: '保存编排', exact: true }).click();
  await page.getByText(`已保存 · 修订 ${adopted.revision + 1}`, { exact: true }).waitFor();
  const final = await f.engine.handle('project_get', { projectId: f.project.id });
  assert.deepEqual(final.clips.map(clip => [clip.start, clip.duration, clip.track]), [[0, 0.75, 0], [2, 4, 1]]);
  assert.deepEqual(await f.engine.handle('project_get', { projectId: untouched.id }), untouched);
  await page.setViewportSize({ width: 390, height: 844 });
  const width = await panel.evaluate(node => ({ viewport: innerWidth, left: node.getBoundingClientRect().left, right: node.getBoundingClientRect().right, scroll: document.documentElement.scrollWidth }));
  assert.ok(width.right <= width.viewport + 1 && width.left >= 0 && width.scroll <= width.viewport + 1, JSON.stringify(width));
  assert.deepEqual(errors, []);
  await context.close(); f.done();
});

test('cancellation after actual video publication removes the candidate before marking the job cancelled', { timeout: 30000 }, async t => {
  const published = Promise.withResolvers(), release = Promise.withResolvers();
  const f = await fixture(t, undefined, { publishCandidate: async (staged, target) => {
    await rename(staged, target); published.resolve(); await release.promise;
  } });
  t.after(() => release.resolve());
  const submitted = await submit(f); await published.promise;
  await f.engine.handle('job_cancel', { jobId: submitted.id }); release.resolve();
  const job = await finished(f.engine, submitted.id);
  assert.equal(job.status, 'cancelled'); assert.equal(job.result, undefined);
  assert.deepEqual(await readdir(outputDirectory(f, job)), [], 'late cancellation must remove the published candidate as well as its stage');
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  f.done();
});

test('canonical candidate paths keep adoption idempotent through an output directory alias', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  const physical = join(f.directory, 'physical-output'), alias = join(f.directory, 'output-alias');
  await mkdir(physical); await symlink(physical, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await f.engine.settingsUpdate({ outputRoot: alias });
  const job = await finished(f.engine, (await submit(f)).id);
  assert.equal(job.status, 'completed', job.error);
  assert.equal(job.result.path, await realpath(job.result.path), 'public candidate path must match imported physical asset paths');
  const adopted = await f.engine.handle('video_generations', { projectId: f.project.id, action: 'import', jobId: job.id, revision: f.project.revision });
  assert.equal(adopted.assets[0].path, job.result.path);
  const again = await f.engine.handle('video_generations', { projectId: f.project.id, action: 'import', jobId: job.id, revision: adopted.revision });
  assert.deepEqual(again, adopted, 'repeated adoption through an alias must not bump the revision');
  f.done();
});

test('startup removes interrupted video publication and stages after outputRoot changes but preserves completed and unrelated files', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  const completed = await finished(f.engine, (await submit(f)).id);
  assert.equal(completed.status, 'completed', completed.error);
  const id = crypto.randomUUID(), directory = join(f.engine.store.state.settings.outputRoot, f.project.id, id, 'video-generation');
  await mkdir(join(directory, '.stage-old123'), { recursive: true });
  await writeFile(join(directory, '.stage-old123', 'candidate.mp4'), f.bytes);
  await writeFile(join(directory, 'candidate.mp4'), f.bytes);
  await writeFile(join(directory, 'unrelated.txt'), 'keep');
  await mkdir(join(directory, '.stage-user-owned')); await writeFile(join(directory, '.stage-user-owned', 'keep.txt'), 'keep');
  f.engine.store.state.jobs.unshift({ id, projectId: f.project.id, type: 'video-generate', status: 'running', params: completed.params,
    videoOutputDir: directory, remote: { id: 'interrupted_remote', status: 'completed', progress: 100 } });
  await f.engine.settingsUpdate({ outputRoot: join(f.directory, 'different-output-root') });
  await f.reopen();
  const interrupted = await f.engine.handle('job_status', { jobId: id });
  assert.equal(interrupted.status, 'failed'); assert.match(interrupted.error, /已中断/);
  assert.deepEqual((await readdir(directory)).sort(), ['.stage-user-owned', 'unrelated.txt']);
  assert.equal(interrupted.remote.id, 'interrupted_remote');
  assert.deepEqual(await readFile(completed.result.path), f.bytes);
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  f.done();
});
test('completed candidate previews remain available after outputRoot changes while stages and cancelled results stay private', { timeout: 30000 }, async t => {
  const f = await fixture(t), app = await f.app();
  const job = await finished(f.engine, (await submit(f)).id);
  assert.equal(job.status, 'completed', job.error);
  const stage = join(outputDirectory(f, job), '.stage-secret'); await mkdir(stage);
  const secret = join(stage, 'candidate.mp4'); await writeFile(secret, f.bytes);
  assert.equal(await f.engine.canServeFile(secret), false, 'video stages are private even under current outputRoot');
  await f.engine.settingsUpdate({ outputRoot: join(f.directory, 'new-output-root') });
  const served = await fetch(`${app.url}/api/files?path=${encodeURIComponent(job.result.path)}`, { headers: { range: 'bytes=0-15' } });
  assert.equal(served.status, 206, 'completed project-owned candidates remain previewable before adoption after outputRoot changes');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), f.bytes.subarray(0, 16));
  const download = await fetch(`${app.url}/api/files?path=${encodeURIComponent(job.result.path)}&download=1`);
  assert.equal(download.status, 200); assert.match(download.headers.get('content-disposition'), /attachment/);
  assert.equal(await f.engine.canServeFile(secret), false, 'authorization is for the exact published candidate, never its directory');
  const stored = f.engine.store.state.jobs.find(item => item.id === job.id); stored.status = 'cancelled';
  assert.equal(await f.engine.canServeFile(job.result.path), false, 'cancelled/failed records do not authorize candidates');
  stored.status = 'completed';
  const adopted = await f.engine.handle('video_generations', { action: 'import', projectId: f.project.id, jobId: job.id, revision: f.project.revision });
  assert.equal(adopted.assets[0].path, job.result.path);
  f.done();
});
test('settings direct route waits for its initial state before exposing editable provider fields', { timeout: 30000 }, async t => {
  const f = await fixture(t), app = await f.app(), browser = await f.browser();
  const context = await browser.newContext(), page = await context.newPage();
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  await page.route('**/api/state*', async route => { started.resolve(); await release.promise; await route.continue(); });
  try {
    await page.goto(`${app.url}/?view=settings`, { waitUntil: 'domcontentloaded' });
    await started.promise;
    await page.getByRole('button', { name: '设置', exact: true }).waitFor();
    assert.equal(await page.getByLabel('视频 API 地址', { exact: true }).count(), 0,
      'provider settings cannot be edited before initial state, preventing late initial values from replacing early input');
    await page.getByText('正在读取设置…', { exact: true }).waitFor();
    release.resolve();
    const address = page.getByLabel('视频 API 地址', { exact: true }); await address.waitFor();
    assert.equal(await address.inputValue(), f.base);
    await address.fill(f.base + '/configured');
    await page.getByRole('button', { name: '保存设置', exact: true }).click();
    await page.getByText('配置与服务保持同步', { exact: true }).waitFor();
    assert.equal(f.engine.store.state.settings.videoApiBase, f.base + '/configured');
  } finally { release.resolve(); await context.close(); }
  f.done();
});
test('initial default project selection cannot overwrite a selection made while projects are arriving', { timeout: 30000 }, async t => {
  const f = await fixture(t), app = await f.app(), browser = await f.browser();
  const defaultProject = await f.engine.handle('project_create', { title: 'Default must yield to explicit choice' });
  const context = await browser.newContext(), page = await context.newPage();
  await page.addInitScript(id => {
    new MutationObserver(() => {
      const select = document.querySelector('select[aria-label="选择剪辑项目"]');
      if (window.__selectedDuringInitialCommit || !select || ![...select.options].some(option => option.value === id)) return;
      window.__selectedDuringInitialCommit = true;
      select.value = id; select.dispatchEvent(new Event('change', { bubbles: true }));
    }).observe(document, { childList: true, subtree: true });
  }, f.project.id);
  try {
    await page.goto(`${app.url}/?view=design&panel=video`);
    await page.getByRole('region', { name: '视频生成候选', exact: true }).getByText('还没有生成候选。', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__selectedDuringInitialCommit), true);
    assert.equal(await page.getByRole('combobox', { name: '选择剪辑项目', exact: true }).inputValue(), f.project.id,
      'a delayed default must not override the actual latest project choice');
    assert.notEqual(defaultProject.id, f.project.id);
  } finally { await context.close(); }
  f.done();
});