import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, readdir, realpath, rm } from 'node:fs/promises';
import fileSystem from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { browserLaunchOptions } from '../src/browser.mjs';
import { createMotionComposition, createMotionLayer, motionFromHtml, replaceMotionImage } from '../src/motion-composition.mjs';
import { createRemoteEngine, createToolRegistrations } from '../plugin/host.mjs';
import { toolDefinitions } from '../src/tools.mjs';
import { mcpRoute } from '../src/mcp.mjs';
import { stagePrivateImages } from '../src/private-image-inputs.mjs';

async function fixture(t, handler, engineOptions = {}) {
  const parent = process.env.EAC_REFERENCE_TMP || process.env.EAC_TEMPLATE_TMP || tmpdir();
  await mkdir(parent, { recursive: true });
  const directory = await realpath(await mkdtemp(join(parent, 'eac-image-candidates-')));
  const images = [];
  for (const color of ['red', 'blue']) {
    const path = join(directory, `${color}.png`);
    const process = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=${color}:s=64x64`, '-frames:v', '1', path], { windowsHide: true });
    assert.equal(process.status, 0, process.stderr?.toString());
    images.push(await readFile(path));
  }
  const requests = [];
  const provider = http.createServer(async (request, response) => {
    const body = [];
    for await (const chunk of request) body.push(chunk);
    const contentType = request.headers['content-type'] || '';
    const record = { path: request.url, authorization: request.headers.authorization, body: null };
    if (contentType.startsWith('multipart/form-data')) {
      const form = await new Request('http://fixture.local', { method: 'POST', headers: { 'content-type': contentType }, body: Buffer.concat(body) }).formData();
      record.body = Object.fromEntries([...form].filter(([, value]) => typeof value === 'string'));
      const image = form.get('image');
      record.image = { name: image.name, mime: image.type, bytes: Buffer.from(await image.arrayBuffer()) };
    } else if (body.length) record.body = JSON.parse(Buffer.concat(body));
    requests.push(record);
    if (handler) return handler({ request, response, record, images, provider });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: Array.from({ length: record.body.n }, (_, n) => ({ b64_json: images[n % 2].toString('base64') })) }));
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  let engine = await createEngine({ ...engineOptions, dataDir: join(directory, 'data') });
  const project = await engine.handle('design_project_create', { title: 'Image candidates fixture', kind: 'motion' });
  const composition = createMotionComposition();
  composition.layers = [{ ...createMotionLayer('image', composition, 'picture'), name: '原图片', src: `data:image/png;base64,${images[0].toString('base64')}`,
    start: 0.5, duration: 4, x: 51, y: 72, width: 300, height: 220, rotation: 13, opacity: 0.8,
    keyframes: { x: [{ time: 0, value: 51, easing: 'ease-in' }, { time: 2, value: 200, easing: 'linear' }], opacity: [{ time: 0, value: 0, easing: 'linear' }, { time: 0.4, value: 0.8, easing: 'linear' }] } },
  createMotionLayer('text', composition, 'title')];
  const artifact = await engine.handle('motion_composition', { action: 'save', projectId: project.id, name: 'motion.html', revision: 0, composition });
  const base = `http://127.0.0.1:${provider.address().port}/v1`;
  await engine.settingsUpdate({ imageApiBase: base, imageModel: 'fixture-images', imageApiKey: 'fixture-image-secret' });
  let app, browser, passed = false;
  t.after(async () => {
    await browser?.close(); await app?.close(); await engine.close();
    provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    else console.error(`Retained image candidate failure: ${directory}`);
  });
  return { directory, images, project, composition, artifact, requests, base,
    get engine() { return engine; },
    async app() { app = await startServer({ engine, port: 0 }); return app; },
    async browser() { browser = await chromium.launch(browserLaunchOptions(chromium)); return browser; },
    async reopen() { await app?.close(); app = null; await engine.close(); engine = await createEngine({ dataDir: join(directory, 'data') }); },
    done() { passed = true; } };
}
async function finished(engine, id) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const job = await engine.handle('job_status', { jobId: id });
    if (!['queued', 'running'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail('Image job did not settle');
}
const submit = (f, params = {}) => f.engine.handle('job_submit', { projectId: f.project.id, type: 'image-generate', params: { prompt: 'Fixture image request', count: 2, ...params } });

test('reference edits send the submitted raster snapshot as multipart and reuse persisted candidates and immutable adoption', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  const proxy = createRemoteEngine((await f.app()).url);
  const source = f.composition.layers[0].src;
  await assert.rejects(proxy.handle('job_submit', { projectId: f.project.id, type: 'image-generate', params: { prompt: 'Forged private snapshot', referenceImage: source, reference: { path: 'must-not-use' } } }), /参考|私有|摘要/);
  const queued = await proxy.handle('job_submit', { projectId: f.project.id, type: 'image-generate', params: { prompt: 'Keep the poster, change its color', count: 2, referenceImage: source } });
  const job = await finished(f.engine, queued.id);
  assert.equal(job.status, 'completed', job.error);
  assert.equal(f.requests.length, 1);
  const record = f.requests[0];
  assert.equal(record.path, '/v1/images/edits');
  assert.equal(record.authorization, 'Bearer fixture-image-secret');
  assert.deepEqual(record.body, { model: 'fixture-images', prompt: 'Keep the poster, change its color', n: '2', size: '1024x1024' });
  assert.equal(record.image.name, 'reference.png'); assert.equal(record.image.mime, 'image/png');
  assert.deepEqual(record.image.bytes, f.images[0]);
  assert.deepEqual(job.params.references, [{ mime: 'image/png', bytes: f.images[0].length, sha256: createHash('sha256').update(f.images[0]).digest('hex'), width: 64, height: 64 }]);
  assert.deepEqual(job.result.references, job.params.references);
  assert.ok(!JSON.stringify((await f.engine.state({ includeTemplates: false })).jobs).includes(source), 'public jobs keep reference metadata, not input bytes');
  assert.ok(!JSON.stringify(JSON.parse(await readFile(f.engine.store.file, 'utf8')).jobs).includes(source), 'Store jobs contain no inline reference image');
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  assert.equal((await f.engine.designStore.readContent(f.artifact.id)).revision, 1);
  const candidate = await proxy.handle('motion_images', { action: 'read', projectId: f.project.id, candidateId: job.result.candidates[1].id });
  const adopted = replaceMotionImage(f.composition, 'picture', candidate.src);
  assert.deepEqual({ ...adopted.layers[0], src: source }, f.composition.layers[0]);
  assert.deepEqual(adopted.layers[1], f.composition.layers[1]);
  await proxy.handle('motion_composition', { action: 'save', projectId: f.project.id, name: 'motion.html', revision: 1, composition: adopted });
  await f.reopen();
  const history = await f.engine.handle('motion_images', { action: 'list', projectId: f.project.id });
  assert.deepEqual(history.jobs[0].params.references, job.params.references);
  assert.equal((await f.engine.handle('motion_composition', { action: 'read', projectId: f.project.id, artifactId: f.artifact.id, revision: 2 })).composition.layers[0].src, candidate.src);
  assert.equal(motionFromHtml((await f.engine.designStore.readContent(f.artifact.id, 1)).content).layers[0].src, source);
  f.done();
});

test('invalid reference inputs are rejected or fail decoding before any provider request', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  for (const referenceImage of ['https://example.com/input.png', 'C:/private/image.png', 'data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png;base64,YQ==', f.composition.layers[0].src.replace('image/png', 'image/jpeg'), `data:image/png;base64,${Buffer.alloc(3 * 1024 * 1024 + 1).toString('base64')}`]) {
    await assert.rejects(submit(f, { referenceImage }), /参考图|PNG|JPEG|WebP/);
  }
  assert.equal(f.engine.store.state.jobs.length, 0);
  const truncated = `data:image/png;base64,${f.images[0].subarray(0, 24).toString('base64')}`;
  await assert.rejects(submit(f, { referenceImage: truncated }));
  assert.equal(f.engine.store.state.jobs.length, 0, 'invalid input is rejected before task admission');
  assert.equal(f.requests.length, 0);
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  assert.equal((await f.engine.designStore.readContent(f.artifact.id)).revision, 1);
  f.done();
});

test('JPEG and WebP references are uploaded as their actual types and oversized raster dimensions fail locally', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  for (const [type, extension] of [['jpeg', 'jpg'], ['webp', 'webp']]) {
    const path = join(f.directory, `reference.${extension}`);
    const encoded = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', join(f.directory, 'red.png'), '-frames:v', '1', path], { windowsHide: true });
    assert.equal(encoded.status, 0, encoded.stderr?.toString());
    const bytes = await readFile(path);
    const job = await finished(f.engine, (await submit(f, { count: 1, referenceImage: `data:image/${type};base64,${bytes.toString('base64')}` })).id);
    assert.equal(job.status, 'completed', job.error);
    assert.equal(f.requests.at(-1).image.mime, `image/${type}`);
    assert.deepEqual(f.requests.at(-1).image.bytes, bytes);
  }
  const largePath = join(f.directory, 'large-reference.png');
  const large = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=4098x4098', '-frames:v', '1', largePath], { windowsHide: true });
  assert.equal(large.status, 0, large.stderr?.toString());
  const input = `data:image/png;base64,${(await readFile(largePath)).toString('base64')}`;
  await assert.rejects(submit(f, { referenceImage: input }), /像素/);
  assert.equal(f.requests.length, 2, 'dimension rejection happens before upload');
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  f.done();
});

test('reference cancellation cleans active and queued snapshots without sending the queued request', { timeout: 30000 }, async t => {
  const started = Promise.withResolvers(), closed = Promise.withResolvers();
  const f = await fixture(t, ({ response }) => {
    response.on('close', () => closed.resolve());
    response.writeHead(200, { 'content-type': 'application/json' }); response.write('{"data":['); started.resolve();
  });
  const first = await submit(f, { referenceImage: f.composition.layers[0].src });
  await started.promise;
  const firstInput = join(f.engine.store.root, 'image-inputs', first.id, '0');
  assert.deepEqual(await readFile(firstInput), f.images[0]);
  assert.equal(await f.engine.canServeFile(firstInput), false);
  const outputRoot = f.engine.store.state.settings.outputRoot;
  await f.engine.settingsUpdate({ outputRoot: f.engine.store.root });
  assert.equal(await f.engine.canServeFile(firstInput), false, 'a broad output root still cannot expose private reference inputs');
  const blocked = await fetch(`${(await f.app()).url}/api/files?path=${encodeURIComponent(firstInput)}`);
  assert.equal(blocked.status, 403);
  await f.engine.settingsUpdate({ outputRoot });
  const queued = await submit(f, { referenceImage: f.composition.layers[0].src });
  assert.equal(queued.status, 'queued');
  await f.engine.handle('job_cancel', { jobId: queued.id });
  await assert.rejects(readFile(join(f.engine.store.root, 'image-inputs', queued.id, '0')), { code: 'ENOENT' });
  await f.engine.handle('job_cancel', { jobId: first.id });
  assert.equal((await finished(f.engine, first.id)).status, 'cancelled');
  await closed.promise;
  assert.equal(f.requests.length, 1);
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  assert.deepEqual(await readdir(join(f.engine.store.state.settings.outputRoot, f.project.id, first.id, 'images')), []);
  assert.equal((await f.engine.designStore.readContent(f.artifact.id)).revision, 1);
  f.done();
});

test('concurrent reference staging preserves the thirty-job queue limit and cleans rejected inputs', { timeout: 30000 }, async t => {
  const started = Promise.withResolvers();
  const f = await fixture(t, ({ response }) => {
    response.writeHead(200, { 'content-type': 'application/json' }); response.write('{"data":['); started.resolve();
  });
  await submit(f); await started.promise;
  const results = await Promise.allSettled(Array.from({ length: 30 }, () => submit(f, { referenceImage: f.composition.layers[0].src })));
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 29);
  const rejected = results.filter(item => item.status === 'rejected');
  assert.equal(rejected.length, 1); assert.match(rejected[0].reason.message, /队列已满/);
  assert.equal(f.engine.store.state.jobs.length, 30);
  assert.equal((await readdir(join(f.engine.store.root, 'image-inputs'))).length, 29);
  await f.engine.close();
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  assert.equal(f.requests.length, 1);
  f.done();
});

test('shutdown drains reference admission and deletes the staged input before releasing its writer lock', { timeout: 30000 }, async t => {
  const staged = Promise.withResolvers(), resume = Promise.withResolvers();
  const f = await fixture(t, undefined, { stagePrivateImageInputs: async options => {
    const reference = await stagePrivateImages(options);
    const path = join(options.root, options.jobId, '0');
    staged.resolve(path); await resume.promise;
    return reference;
  } });
  const pending = submit(f, { referenceImage: f.composition.layers[0].src });
  const rejected = assert.rejects(pending, /关闭|维护/);
  let closing, resumed = false;
  try {
    const path = await staged.promise;
    assert.deepEqual(await readFile(path), f.images[0]);
    const flush = f.engine.designStore.flush.bind(f.engine.designStore);
    t.mock.method(f.engine.designStore, 'flush', async () => {
      assert.equal(resumed, true, 'close must not flush or release while reference admission is paused');
      await assert.rejects(readFile(path), { code: 'ENOENT' }, 'input deletion precedes the close flush');
      return flush();
    });
    closing = f.engine.close();
    closing.catch(() => {}); // Keep an early ordering assertion attached while the lock probe runs.
    await assert.rejects(createEngine({ dataDir: f.engine.store.root }), /另一个 EAC 服务/, 'writer lock remains held until staged admission is drained');
    assert.equal(f.engine.store.state.jobs.length, 0);
  } finally { resumed = true; resume.resolve(); await rejected; await closing; }
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  await f.reopen();
  assert.equal(f.engine.store.state.jobs.length, 0);
  assert.equal(f.requests.length, 0);
  f.done();
});

test('service shutdown and interrupted restart dispose reference inputs while retaining honest job history', { timeout: 30000 }, async t => {
  const started = Promise.withResolvers();
  const f = await fixture(t, ({ response }) => {
    response.writeHead(200, { 'content-type': 'application/json' }); response.write('{"data":['); started.resolve();
  });
  const first = await submit(f, { referenceImage: f.composition.layers[0].src });
  await started.promise;
  const second = await submit(f, { referenceImage: f.composition.layers[0].src });
  await f.engine.close();
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  // Simulate the persisted running/queued records and input files left by an abrupt process exit.
  const interrupted = JSON.parse(await readFile(f.engine.store.file, 'utf8'));
  for (const job of interrupted.jobs) {
    job.status = job.id === first.id ? 'running' : 'queued';
    delete job.finishedAt; delete job.error;
    await writeFile(join(f.engine.store.root, 'image-inputs', job.id), f.images[0]);
  }
  await writeFile(join(f.engine.store.root, 'image-inputs', randomUUID()), f.images[0]); // A crash after staging but before job persistence.
  await writeFile(join(f.engine.store.root, 'image-inputs', 'unrelated-note.txt'), 'keep');
  await writeFile(f.engine.store.file, JSON.stringify(interrupted));
  await f.reopen();
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), ['unrelated-note.txt']);
  for (const jobId of [first.id, second.id]) {
    const job = await f.engine.handle('job_status', { jobId });
    assert.equal(job.status, 'failed'); assert.match(job.error, /中断/); assert.ok(job.params.references[0].sha256);
  }
  assert.equal(f.requests.length, 1);
  assert.equal((await f.engine.designStore.readContent(f.artifact.id)).revision, 1);
  f.done();
});

test('unsupported edit models fail honestly without falling back to generation or retaining source snapshots', { timeout: 30000 }, async t => {
  const f = await fixture(t, ({ response }) => {
    response.writeHead(404, { 'content-type': 'application/json' }); response.end('{"error":"fixture-image-secret unsupported edits"}');
  });
  const failed = await finished(f.engine, (await submit(f, { referenceImage: f.composition.layers[0].src })).id);
  assert.equal(failed.status, 'failed'); assert.match(failed.error, /HTTP 404/);
  assert.ok(!JSON.stringify(failed).includes('fixture-image-secret'));
  assert.equal(f.requests.length, 1); assert.equal(f.requests[0].path, '/v1/images/edits');
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  assert.equal((await f.engine.designStore.readContent(f.artifact.id)).revision, 1);
  f.done();
});

test('image candidates use the real queue, HTTP, raster decoding, project ownership and persisted history', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  const app = await f.app();
  const original = await f.engine.designStore.readContent(f.artifact.id);
  const proxy = createRemoteEngine(app.url);
  const queued = await proxy.handle('job_submit', { projectId: f.project.id, type: 'image-generate', params: { prompt: 'Blue poster', count: 2, apiKey: 'must-not-persist' } });
  const job = await finished(f.engine, queued.id);
  assert.equal(job.status, 'completed', job.error);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].path, '/v1/images/generations');
  assert.equal(f.requests[0].authorization, 'Bearer fixture-image-secret');
  assert.deepEqual(f.requests[0].body, { model: 'fixture-images', prompt: 'Blue poster', n: 2, size: '1024x1024' });
  assert.deepEqual(await f.engine.designStore.readContent(f.artifact.id), original, 'generation is not acceptance');
  const tool = createToolRegistrations(f.engine, toolDefinitions).find(item => item.name === 'eac_motion_images');
  assert.equal(tool.isConcurrencySafe(), true);
  const native = await tool.execute({ action: 'list', projectId: f.project.id });
  const remote = await proxy.handle('motion_images', { action: 'list', projectId: f.project.id });
  assert.deepEqual(remote, native);
  assert.equal(native.jobs[0].result.candidates.length, 2);
  assert.ok(!JSON.stringify(native).includes('fixture-image-secret'));
  assert.ok(!JSON.stringify(native).includes('must-not-persist'));
  const candidate = job.result.candidates[1];
  const read = await proxy.handle('motion_images', { action: 'read', projectId: f.project.id, candidateId: candidate.id });
  assert.equal(read.src, `data:image/png;base64,${f.images[1].toString('base64')}`);
  assert.equal(candidate.width, 64); assert.equal(candidate.height, 64);
  const file = await fetch(`${app.url}/api/files?path=${encodeURIComponent(candidate.path)}`);
  assert.equal(file.status, 200); assert.deepEqual(Buffer.from(await file.arrayBuffer()), f.images[1]);
  const other = await f.engine.handle('design_project_create', { title: 'Other project', kind: 'motion' });
  await assert.rejects(proxy.handle('motion_images', { action: 'read', projectId: other.id, candidateId: candidate.id }), /不属于|不存在/);
  const generic = await fetch(`${app.url}/api/tools/motion_images`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'list', projectId: f.project.id }) });
  assert.equal(generic.status, 404, 'generic mutation/read whitelist stays explicit');
  assert.deepEqual(mcpRoute('motion_images', { action: 'read', projectId: 'p /1', candidateId: 'c /2' }), ['GET', '/api/design/projects/p%20%2F1/images/c%20%2F2']);
  assert.throws(() => mcpRoute('motion_images', { action: 'delete' }), /list.*read/);
  assert.throws(() => proxy.handle('motion_images', { action: 'delete' }), /list.*read/);
  const updated = replaceMotionImage(f.composition, 'picture', read.src);
  assert.deepEqual({ ...updated.layers[0], src: f.composition.layers[0].src }, f.composition.layers[0]);
  assert.deepEqual(updated.layers[1], f.composition.layers[1]);
  const saved = await proxy.handle('motion_composition', { action: 'save', projectId: f.project.id, name: 'motion.html', revision: 1, composition: updated });
  assert.equal(saved.revision, 2);
  await assert.rejects(proxy.handle('motion_composition', { action: 'save', projectId: f.project.id, name: 'motion.html', revision: 1, composition: updated }), /其他保存更新/);
  assert.equal((await f.engine.designStore.readContent(f.artifact.id, 1)).content, original.content);
  await f.reopen();
  assert.equal((await f.engine.handle('motion_images', { action: 'list', projectId: f.project.id })).jobs[0].status, 'completed');
  assert.equal((await f.engine.handle('motion_images', { action: 'read', projectId: f.project.id, candidateId: candidate.id })).src, read.src);
  assert.equal((await f.engine.state({ includeTemplates: false })).settings.imageApiKeyConfigured, true);
  await writeFile(candidate.path, f.images[0]);
  await assert.rejects(f.engine.handle('motion_images', { action: 'read', projectId: f.project.id, candidateId: candidate.id }), /已变化/);
  assert.equal((await f.engine.designStore.readContent(f.artifact.id)).revision, 2, 'candidate tampering cannot mutate the saved source');
  f.done();
});

test('URL image responses download without forwarding provider credentials', { timeout: 30000 }, async t => {
  const f = await fixture(t, ({ response, record, images, provider }) => {
    response.writeHead(200, { 'content-type': record.path === '/image.png?signature=fixture' ? 'image/png' : 'application/json' });
    response.end(record.path === '/image.png?signature=fixture' ? images[1] : JSON.stringify({ data: [{ url: `http://127.0.0.1:${provider.address().port}/image.png?signature=fixture` }] }));
  });
  const job = await finished(f.engine, (await submit(f, { count: 1 })).id);
  assert.equal(job.status, 'completed', job.error);
  assert.equal(f.requests[1].authorization, undefined);
  assert.equal(job.result.candidates.length, 1);
  f.done();
});

test('provider errors and malformed batches fail visibly, preserve revisions and publish no partial candidates', { timeout: 30000 }, async t => {
  let failHttp = true;
  const f = await fixture(t, ({ response, images }) => {
    response.writeHead(failHttp ? 401 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(failHttp ? { error: 'fixture-image-secret reflected by provider' } : { data: [{ b64_json: images[0].toString('base64') }, { b64_json: Buffer.from('invalid image').toString('base64') }] }));
  });
  const failed = await finished(f.engine, (await submit(f)).id);
  assert.equal(failed.status, 'failed'); assert.match(failed.error, /HTTP 401/);
  assert.ok(!JSON.stringify(await f.engine.state({ includeTemplates: false })).includes('fixture-image-secret'));
  failHttp = false;
  const invalid = await finished(f.engine, (await submit(f)).id);
  assert.equal(invalid.status, 'failed'); assert.match(invalid.error, /PNG|JPEG|WebP/);
  assert.deepEqual(await readdir(join(f.engine.store.state.settings.outputRoot, f.project.id, invalid.id, 'images')), []);
  assert.equal((await f.engine.designStore.readContent(f.artifact.id)).revision, 1);
  assert.throws(() => replaceMotionImage({ ...f.composition, layers: f.composition.layers.map(layer => ({ ...layer, locked: true })) }, 'picture', 'data:image/png;base64,YQ=='), /解锁/);
  assert.throws(() => replaceMotionImage(f.composition, 'title', 'data:image/png;base64,YQ=='), /图片图层/);
  f.done();
});

test('cancelling an active image response aborts the HTTP stream and cleans its private stage', { timeout: 30000 }, async t => {
  const started = Promise.withResolvers(), closed = Promise.withResolvers();
  const f = await fixture(t, ({ response }) => {
    response.on('close', () => closed.resolve());
    response.writeHead(200, { 'content-type': 'application/json' }); response.write('{"data":['); started.resolve();
  });
  const queued = await submit(f);
  await started.promise;
  await f.engine.handle('job_cancel', { jobId: queued.id });
  const cancelled = await finished(f.engine, queued.id);
  assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.result, undefined);
  await closed.promise;
  assert.deepEqual(await readdir(join(f.engine.store.state.settings.outputRoot, f.project.id, queued.id, 'images')), []);
  assert.equal((await f.engine.designStore.readContent(f.artifact.id)).revision, 1);
  f.done();
});

test('image settings remain write-only, validate atomically and reject unavailable generation before queuing', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  const original = { ...f.engine.store.state.settings };
  await assert.rejects(f.engine.settingsUpdate({ imageApiBase: 'https://key:secret@example.com/v1', quality: 'draft' }), /凭据/);
  assert.deepEqual(f.engine.store.state.settings, original);
  await assert.rejects(f.engine.settingsUpdate({ imageApiBase: 'https://example.com/v1?key=secret' }), /查询参数/);
  await assert.rejects(f.engine.settingsUpdate({ imageApiBase: 'http://example.com/v1' }), /HTTPS/);
  await assert.rejects(f.engine.settingsUpdate({ imageApiKey: 42 }), /无效设置/);
  await assert.rejects(submit(f, { count: 5 }), /1 至 4/);
  await assert.rejects(submit(f, { prompt: '' }), /描述/);
  await assert.rejects(submit(f, { size: '8192x8192' }), /尺寸/);
  await f.engine.settingsUpdate({ imageApiBase: '', imageApiKey: '' });
  assert.equal((await f.engine.settingsUpdate({})).imageApiKeyConfigured, false);
  await assert.rejects(submit(f), /设置/);
  assert.equal(f.engine.store.state.jobs.length, 0);
  assert.equal(f.requests.length, 0);
  f.done();
});

test('real browser edits an unsaved reference image and adopts candidates with preserved timing, animation and old versions', { timeout: 90000 }, async t => {
  const f = await fixture(t);
  const app = await f.app(), browser = await f.browser();
  const page = await browser.newPage({ viewport: { width: 1500, height: 1200 } });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(`${app.url}/?view=design&panel=motion&project=${f.project.id}&artifact=${f.artifact.id}`);
  await page.getByRole('button', { name: '图像候选', exact: true }).click();
  await page.getByLabel('图像生成方式', { exact: true }).selectOption('edit');
  await page.getByLabel('图像生成描述', { exact: true }).fill('Keep the reference layout and use blue');
  await page.locator('.me-layer-name').filter({ hasText: '文字' }).click();
  assert.equal(await page.getByRole('button', { name: '生成编辑候选', exact: true }).isDisabled(), true);
  await page.getByText('请选择一个图片图层作为参考图', { exact: true }).waitFor();
  await page.locator('.me-layers input[type=file]').setInputFiles({ name: 'draft-reference.png', mimeType: 'image/png', buffer: f.images[1] });
  const blue = `data:image/png;base64,${f.images[1].toString('base64')}`;
  await page.waitForFunction(src => document.querySelector('.me-image-reference img')?.src === src, blue);
  assert.equal((await f.engine.designStore.readContent(f.artifact.id)).revision, 1, 'reference can come from an unsaved imported image');
  await page.getByRole('button', { name: '生成编辑候选', exact: true }).click();
  await page.locator('[data-image-candidate]').nth(1).waitFor();
  assert.equal(f.requests.length, 1); assert.equal(f.requests[0].path, '/v1/images/edits');
  assert.deepEqual(f.requests[0].image.bytes, f.images[1]);
  assert.equal(await page.locator('[data-layer-id="picture"] img').getAttribute('src'), f.composition.layers[0].src);
  const candidate = page.locator('[data-image-candidate]').nth(1);
  await candidate.getByRole('button', { name: '预览候选 2', exact: true }).click();
  await page.getByRole('figure', { name: '候选预览', exact: true }).waitFor();
  assert.equal((await f.engine.designStore.readContent(f.artifact.id)).revision, 1);
  await page.getByRole('button', { name: '关闭候选预览', exact: true }).click();
  const draftKey = `eac:motion-draft:${f.project.id}:${f.artifact.id}`;
  await candidate.getByRole('button', { name: '加入图层', exact: true }).click();
  await page.waitForFunction(key => JSON.parse(sessionStorage.getItem(key))?.composition.layers.length === 4, draftKey);
  const added = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).composition, draftKey);
  assert.equal(added.layers[3].src, blue); assert.deepEqual(added.layers[0], f.composition.layers[0]);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await page.locator('.me-layer-name').filter({ hasText: '原图片' }).click();
  await candidate.getByRole('button', { name: '替换所选图片', exact: true }).click();
  await page.waitForFunction(src => document.querySelector('[data-layer-id="picture"] img')?.src === src, blue);
  await page.waitForFunction(({ key, src }) => {
    const composition = JSON.parse(sessionStorage.getItem(key))?.composition;
    return composition?.layers.length === 3 && composition.layers[0].src === src;
  }, { key: draftKey, src: blue });
  const adopted = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).composition, draftKey);
  assert.equal(adopted.layers[0].src, blue);
  assert.deepEqual({ ...adopted.layers[0], src: f.composition.layers[0].src }, f.composition.layers[0]);
  assert.equal(adopted.layers.length, 3);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  assert.equal(await page.locator('[data-layer-id="picture"] img').getAttribute('src'), f.composition.layers[0].src);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  page.on('dialog', dialog => dialog.accept());
  await page.reload();
  await page.waitForFunction(src => document.querySelector('[data-layer-id="picture"] img')?.src === src, blue);
  await page.getByRole('button', { name: '保存动效', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.me-toolbar [role=status]')?.textContent === 'v2');
  const saved = await f.engine.designStore.readContent(f.artifact.id);
  const composition = motionFromHtml(saved.content);
  assert.deepEqual({ ...composition.layers[0], src: f.composition.layers[0].src }, f.composition.layers[0]);
  assert.equal(composition.layers[0].src, blue);
  assert.equal(motionFromHtml((await f.engine.designStore.readContent(f.artifact.id, 1)).content).layers[0].src, f.composition.layers[0].src);
  await page.getByRole('button', { name: '图像候选', exact: true }).click();
  await page.getByLabel('图像生成方式', { exact: true }).selectOption('edit');
  await page.locator('.me-layer-name').filter({ hasText: '原图片' }).click();
  await page.getByRole('button', { name: '锁定 原图片', exact: true }).click();
  assert.equal(await page.locator('[data-image-candidate]').nth(1).getByRole('button', { name: '替换所选图片', exact: true }).isDisabled(), true);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 1100 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  if (process.env.EAC_IMAGE_EVIDENCE) {
    await mkdir(process.env.EAC_IMAGE_EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(process.env.EAC_IMAGE_EVIDENCE, 'reference-candidate-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1500, height: 1200 });
    await page.screenshot({ path: join(process.env.EAC_IMAGE_EVIDENCE, 'reference-candidate-desktop.png'), fullPage: true });
    await writeFile(join(process.env.EAC_IMAGE_EVIDENCE, 'reference-browser-receipt.json'), JSON.stringify({ fixtureProvider: true, cloudModelInvoked: false,
      sourceFromUnsavedDraft: true, submittedImageBytesVerified: true, editingEndpoint: f.requests[0].path, generatedCandidates: 2,
      noAutoAdoption: true, previewKeptOriginal: true, addLayerUndo: true, replacedOnlySrc: true, undoRedo: true, draftReload: true,
      savedRevision: saved.revision, oldRevisionRetained: true, lockedLayerProtected: true, mobileNoOverflow: true, pageErrors: errors }, null, 2));
  }
  f.done();
});

test('real browser previews and adopts image candidates with undo, draft reload, immutable save and preserved animation', { timeout: 90000 }, async t => {
  const f = await fixture(t);
  const app = await f.app(), browser = await f.browser();
  const page = await browser.newPage({ viewport: { width: 1500, height: 1200 } });
  const errors = []; page.on('pageerror', failure => errors.push(failure.message));
  page.setDefaultTimeout(10000);
  const url = `${app.url}/?view=design&panel=motion&project=${f.project.id}&artifact=${f.artifact.id}`;
  await page.goto(`${app.url}/?view=settings`);
  const imageKey = page.getByLabel('图像 API Key', { exact: true });
  await imageKey.waitFor();
  assert.equal(await imageKey.getAttribute('type'), 'password');
  assert.equal(await imageKey.inputValue(), '', 'configured image keys never populate the browser');
  await page.getByLabel('图像 API 地址', { exact: true }).fill(f.base);
  await page.getByLabel('图像模型', { exact: true }).fill('browser-fixture-images');
  await imageKey.fill('browser-image-secret');
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  await page.getByText('配置与服务保持同步', { exact: true }).waitFor();
  assert.equal(await imageKey.inputValue(), '');
  assert.equal(f.engine.store.state.settings.imageModel, 'browser-fixture-images');
  await page.goto(url);
  await page.locator('.me-layer-name').filter({ hasText: '原图片' }).click();
  await page.getByRole('button', { name: '图像候选', exact: true }).click();
  await page.getByRole('textbox', { name: '图像生成描述' }).fill('A blue poster candidate');
  await page.getByRole('button', { name: '生成图像候选', exact: true }).click();
  await page.locator('[data-image-candidate]').nth(1).waitFor();
  assert.equal(f.requests[0].authorization, 'Bearer browser-image-secret');
  assert.equal(f.requests[0].body.model, 'browser-fixture-images');
  const candidate = page.locator('[data-image-candidate]').nth(1);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-image-candidate] img')].length === 2 && [...document.querySelectorAll('[data-image-candidate] img')].every(image => image.complete && image.naturalWidth === 64));
  await candidate.getByRole('button', { name: '预览候选 2', exact: true }).click();
  await page.getByRole('figure', { name: '候选预览', exact: true }).waitFor();
  assert.equal(await page.locator('[data-layer-id="picture"] img').getAttribute('src'), f.composition.layers[0].src);
  assert.equal((await f.engine.designStore.readContent(f.artifact.id)).revision, 1);
  await page.getByRole('button', { name: '关闭候选预览', exact: true }).click();
  await candidate.getByRole('button', { name: '替换所选图片', exact: true }).click();
  const blue = `data:image/png;base64,${f.images[1].toString('base64')}`;
  await page.waitForFunction(src => document.querySelector('[data-layer-id="picture"] img')?.src === src, blue);
  const draftKey = `eac:motion-draft:${f.project.id}:${f.artifact.id}`;
  await page.waitForFunction(key => sessionStorage.getItem(key)?.includes('data:image/png'), draftKey);
  const adopted = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).composition, draftKey);
  assert.equal(adopted.layers[0].src, blue);
  assert.deepEqual({ ...adopted.layers[0], src: f.composition.layers[0].src }, f.composition.layers[0]);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  assert.equal(await page.locator('[data-layer-id="picture"] img').getAttribute('src'), f.composition.layers[0].src);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  page.on('dialog', dialog => dialog.accept());
  await page.reload();
  await page.waitForFunction(src => document.querySelector('[data-layer-id="picture"] img')?.src === src, blue);
  await page.getByRole('button', { name: '图像候选', exact: true }).click();
  await page.locator('[data-image-candidate]').nth(1).waitFor();
  assert.equal(await page.locator('[data-image-candidate]').count(), 2);
  await page.getByRole('button', { name: '保存动效', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.me-toolbar [role=status]')?.textContent === 'v2');
  const saved = await f.engine.designStore.readContent(f.artifact.id);
  const composition = motionFromHtml(saved.content);
  assert.equal(composition.layers[0].src, blue);
  assert.deepEqual({ ...composition.layers[0], src: f.composition.layers[0].src }, f.composition.layers[0]);
  assert.equal(motionFromHtml((await f.engine.designStore.readContent(f.artifact.id, 1)).content).layers[0].src, f.composition.layers[0].src);
  await page.locator('.me-layer-name').filter({ hasText: '原图片' }).click();
  await page.getByRole('button', { name: '锁定 原图片', exact: true }).click();
  assert.equal(await page.locator('[data-image-candidate]').nth(1).getByRole('button', { name: '替换所选图片', exact: true }).isDisabled(), true);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 1100 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  if (process.env.EAC_IMAGE_EVIDENCE) {
    await mkdir(process.env.EAC_IMAGE_EVIDENCE, { recursive: true });
    await page.screenshot({ path: join(process.env.EAC_IMAGE_EVIDENCE, 'candidate-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1500, height: 1200 });
    await page.screenshot({ path: join(process.env.EAC_IMAGE_EVIDENCE, 'candidate-desktop.png'), fullPage: true });
    await writeFile(join(process.env.EAC_IMAGE_EVIDENCE, 'browser-receipt.json'), JSON.stringify({ fixtureProvider: true, cloudModelInvoked: false, generatedCandidates: 2,
      settingsThroughUi: true, secretWriteOnly: true, previewKeptOriginal: true, animationAndTimingPreserved: true, undoRedo: true, draftReload: true, savedRevision: saved.revision, oldRevisionRetained: true,
      lockedLayerProtected: true, mobileNoOverflow: true, pageErrors: errors, providerRequests: f.requests.length }, null, 2));
  }
  f.done();
});

test('staged references reserve capacity against concurrent non-reference jobs in the same queue', { timeout: 60000 }, async t => {
  const staged = Promise.withResolvers(), release = Promise.withResolvers(), started = Promise.withResolvers();
  const f = await fixture(t, ({ response }) => {
    response.writeHead(200, { 'content-type': 'application/json' }); response.write('{"data":['); started.resolve();
  }, { stagePrivateImageInputs: async options => {
    const references = await stagePrivateImages(options);
    staged.resolve(); await release.promise;
    return references;
  } });
  await submit(f); await started.promise;
  const pending = submit(f, { referenceImage: f.composition.layers[0].src });
  try {
    await staged.promise;
    await Promise.all(Array.from({ length: 28 }, () => submit(f)));
    assert.equal(f.engine.store.state.jobs.length, 29);
    await assert.rejects(submit(f), /队列已满/);
    await assert.rejects(submit(f, { referenceImage: f.composition.layers[0].src }), /队列已满/);
    assert.equal(f.requests.length, 1);
  } finally { release.resolve(); }
  const admitted = await pending;
  assert.equal(admitted.status, 'queued');
  assert.equal(f.engine.store.state.jobs.length, 30);
  await f.engine.close();
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  f.done();
});

for (const change of ['credential', 'maintenance']) {
  test(`${change} changes during reference staging refuse admission and remove the whole group`, { timeout: 30000 }, async t => {
    const staged = Promise.withResolvers(), release = Promise.withResolvers();
    const f = await fixture(t, undefined, { stagePrivateImageInputs: async options => {
      const references = await stagePrivateImages(options);
      staged.resolve(); await release.promise;
      return references;
    } });
    const pending = submit(f, { referenceImage: f.composition.layers[0].src });
    const rejected = assert.rejects(pending, change === 'credential' ? /设置|配置/ : /维护/);
    try {
      await staged.promise;
      if (change === 'credential') await f.engine.settingsUpdate({ imageApiKey: 'different-fixture-credential' });
      else f.engine.setMaintenanceMode(true);
    } finally { release.resolve(); await rejected; }
    assert.equal(f.engine.store.state.jobs.length, 0);
    assert.equal(f.requests.length, 0);
    assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
    f.done();
  });
}

test('a failed admission write leaves no queued in-memory job, persisted job or private inputs', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  const original = f.engine.store.writeState.bind(f.engine.store);
  const fault = t.mock.method(f.engine.store, 'writeState', async state => {
    if (state.jobs.some(job => job.params.prompt === 'Reject this persisted admission')) throw new Error('fixture admission write rejected');
    return original(state);
  });
  await assert.rejects(submit(f, { prompt: 'Reject this persisted admission', referenceImage: f.composition.layers[0].src }), error =>
    error.code === 'GENERATION_PERSISTENCE_UNAVAILABLE' && !error.message.includes('fixture admission write rejected'));
  assert.equal(f.engine.store.state.jobs.length, 0);
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  fault.mock.restore();
  await f.engine.store.save();
  assert.equal(JSON.parse(await readFile(f.engine.store.file, 'utf8')).jobs.length, 0);
  await f.reopen();
  assert.equal(f.engine.store.state.jobs.length, 0);
  assert.equal(f.requests.length, 0);
  f.done();
});

test('queued image work pins credentials and cannot submit under a replacement key', { timeout: 30000 }, async t => {
  const started = Promise.withResolvers();
  const f = await fixture(t, ({ response }) => {
    response.writeHead(200, { 'content-type': 'application/json' }); response.write('{"data":['); started.resolve();
  });
  const running = await submit(f); await started.promise;
  const queued = await submit(f, { referenceImage: f.composition.layers[0].src });
  const privateJob = f.engine.store.state.jobs.find(job => job.id === queued.id);
  const identity = privateJob?.generation?.binding?.credentialIdentity;
  assert.match(identity, /^[a-f0-9]{64}$/);
  assert.equal(queued.params.credentialId, undefined);
  assert.equal(queued.generation, undefined);
  assert.ok(!JSON.stringify(queued).includes('fixture-image-secret'));
  await f.engine.settingsUpdate({ imageApiKey: 'replacement-fixture-secret' });
  await f.engine.handle('job_cancel', { jobId: running.id });
  const failed = await finished(f.engine, queued.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /设置|配置/);
  assert.equal(f.requests.length, 1, 'the replacement key never submits the queued generation');
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  f.done();
});

for (const outcome of ['completed', 'failed', 'cancelled']) {
  test(`reference task stays running until private cleanup finishes before becoming ${outcome}`, { timeout: 30000 }, async t => {
    const f = await fixture(t, outcome === 'failed' ? ({ response }) => { response.writeHead(500); response.end(); } : undefined);
    const cleanupStarted = Promise.withResolvers(), release = Promise.withResolvers();
    const removeDirectory = fileSystem.rmdir.bind(fileSystem);
    const privateRoot = join(f.engine.store.root, 'image-inputs');
    const held = t.mock.method(fileSystem, 'rmdir', async (...args) => {
      const path = String(args[0]);
      if (path.startsWith(privateRoot) && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(path.slice(privateRoot.length + 1))) {
        cleanupStarted.resolve(); await release.promise;
      }
      return removeDirectory(...args);
    });
    syncBuiltinESMExports();
    try {
      const submitted = await submit(f, { referenceImage: f.composition.layers[0].src });
      await cleanupStarted.promise;
      const during = await f.engine.handle('job_status', { jobId: submitted.id });
      assert.equal(during.status, 'running', 'terminal visibility must follow full private-input cleanup');
      assert.equal(during.result, undefined, 'a candidate cannot be adopted while its inputs are being cleared');
      assert.equal(JSON.parse(await readFile(f.engine.store.file, 'utf8')).jobs[0].status, 'running');
      if (outcome === 'cancelled') await f.engine.handle('job_cancel', { jobId: submitted.id });
      release.resolve();
      const terminal = await finished(f.engine, submitted.id);
      assert.equal(terminal.status, outcome, terminal.error);
      assert.deepEqual(await readdir(privateRoot), []);
      if (outcome !== 'completed') assert.equal(terminal.result, undefined);
      f.done();
    } finally {
      release.resolve(); held.mock.restore(); syncBuiltinESMExports();
    }
  });
}
test('queued cancellation keeps its capacity and blocks pumping until the private group is removed', { timeout: 30000 }, async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const f = await fixture(t, ({ response }) => {
    // Hold the provider before headers. The stream-abort case is tested separately.
    t.signal.addEventListener('abort', () => { release.resolve(); response.destroy(); }, { once: true });
    started.resolve();
  });
  const running = await submit(f); await started.promise;
  const queued = await submit(f, { referenceImage: f.composition.layers[0].src });
  assert.equal(queued.status, 'queued');
  const cleanupStarted = Promise.withResolvers();
  const target = join(f.engine.store.root, 'image-inputs', queued.id);
  const removeDirectory = fileSystem.rmdir.bind(fileSystem);
  const held = t.mock.method(fileSystem, 'rmdir', async (...args) => {
    if (String(args[0]) === target) { cleanupStarted.resolve(); await release.promise; }
    return removeDirectory(...args);
  });
  syncBuiltinESMExports();
  let cancelled;
  try {
    cancelled = f.engine.handle('job_cancel', { jobId: queued.id });
    const first = await Promise.race([cleanupStarted.promise.then(() => 'cleanup'), cancelled.then(() => 'cancelled')]);
    assert.equal(first, 'cleanup', 'queued cancellation must wait for its private group to be removed');
    assert.equal((await f.engine.handle('job_status', { jobId: queued.id })).status, 'queued');
    assert.equal(JSON.parse(await readFile(f.engine.store.file, 'utf8')).jobs.find(job => job.id === queued.id).status, 'queued');
    await f.engine.handle('job_cancel', { jobId: running.id });
    assert.equal((await finished(f.engine, running.id)).status, 'cancelled');
    assert.equal((await f.engine.handle('job_status', { jobId: queued.id })).status, 'queued');
    assert.equal(f.requests.length, 1, 'the pump must not pick a queued cancellation while cleanup yields');
    release.resolve(); await cancelled;
    assert.equal((await f.engine.handle('job_status', { jobId: queued.id })).status, 'cancelled');
    assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
    assert.equal(f.requests.length, 1);
    f.done();
  } finally {
    release.resolve(); await cancelled;
    held.mock.restore(); syncBuiltinESMExports();
  }
});
