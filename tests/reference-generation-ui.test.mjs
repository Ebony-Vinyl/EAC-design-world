import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../src/browser.mjs';

// Component integration over real HTTP. These API fixtures never call a model/provider.
const root = fileURLToPath(new URL('../', import.meta.url));
const fixtureRoot = join(process.env.EAC_REFERENCE_TMP || process.env.EAC_TEMPLATE_TMP || join(tmpdir(), 'opencode'), 'externaltemplatebatchreference-ui');
const evidenceRoot = process.env.EAC_REFERENCE_EVIDENCE || process.env.EAC_TEMPLATE_EVIDENCE
  ? join(process.env.EAC_REFERENCE_EVIDENCE || process.env.EAC_TEMPLATE_EVIDENCE, 'externaltemplatebatchreference-ui') : join(fixtureRoot, 'evidence');
const sizes = ['1024x1024', '1536x1024', '1024x1536'];
const gpt = { available: true, provider: 'fal', model: 'openai/gpt-image-2/edit', edits: true, requiresReference: true, maxReferences: 16, counts: [1], sizes: [] };
const compatible = { available: true, provider: 'compatible', model: 'fixture-compatible-images', edits: true, requiresReference: false, maxReferences: 1, counts: [1, 2, 3, 4], sizes };
const i2v = { available: true, provider: 'fal', model: 'fal-ai/wan-25-preview/image-to-video', requiresReference: true, maxReferences: 1, seconds: [5, 10], sizes: [], resolutions: ['480p', '720p', '1080p'] };
const t2v = { available: true, provider: 'compatible', model: 'fixture-compatible-video', requiresReference: false, maxReferences: 0, seconds: [4, 8, 12], sizes: ['1280x720', '720x1280', '1792x1024', '1024x1792'] };
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDVkAAAAASUVORK5CYII=';

const entry = `
import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import MotionImages from './ui/MotionImages.jsx';
import VideoGeneration from './ui/VideoGeneration.jsx';
import { createMotionComposition, createMotionLayer, replaceMotionImage } from './src/motion-composition.mjs';
import './ui/styles.css';
import './ui/design-workspace.css';
import './ui/motion-editor.css';
const initial = createMotionComposition();
initial.layers.push({ ...createMotionLayer('image', initial, 'picture'), src: ${JSON.stringify(pixel)}, name: '草稿原图.png', start: 1, duration: 3,
  keyframes: { opacity: [{ time: 0, value: 0, easing: 'linear' }, { time: 1, value: 1, easing: 'linear' }] } });
function Fixture() {
  const [composition, setComposition] = useState(initial), [editable, setEditable] = useState(true);
  const [imagesOpen, setImagesOpen] = useState(true), [videoOpen, setVideoOpen] = useState(true);
  const [dirty, setDirty] = useState(true), [busy, setBusy] = useState(''), [draft, setDraft] = useState('retained timeline draft');
  const [project, setProject] = useState({ id: 'video-ui', assets: [], revision: 7 });
  const adoptions = useRef([]), imports = useRef([]);
  window.referenceUI = {
    setSelected: patch => setComposition(previous => ({ ...previous, layers: [{ ...previous.layers[0], ...patch }] })),
    setEditable, setDirty, setBusy,
    read: () => ({ composition, adoptions: adoptions.current, imports: imports.current, draft, dirty }),
  };
  return <main className="reference-fixture">
    <div className="button-row"><button type="button" onClick={() => setImagesOpen(value => !value)}>{imagesOpen ? '关闭图像面板' : '打开图像面板'}</button>
      <button type="button" onClick={() => setVideoOpen(value => !value)}>{videoOpen ? '关闭视频面板' : '打开视频面板'}</button></div>
    <label>测试时间线草稿<input aria-label="测试时间线草稿" value={draft} onChange={event => { setDraft(event.target.value); setDirty(true); }} /></label>
    <button type="button" onClick={() => setDirty(false)}>保存测试编排</button>
    <div className="me-shell">{imagesOpen && <MotionImages projectId="motion-ui" selected={composition.layers[0]} editable={editable} notify={() => {}}
      onUse={(candidate, layerId) => { if (!editable) return false; adoptions.current.push({ candidate, layerId });
        if (layerId) setComposition(previous => replaceMotionImage(previous, layerId, candidate.src)); return true; }} />}</div>
    {videoOpen && <VideoGeneration project={project} busy={busy} dirty={dirty} notify={() => {}} onImport={job => {
      if (dirty || busy) return; imports.current.push(job.id); setProject(previous => ({ ...previous, assets: [...previous.assets, { path: job.result.path }] }));
    }} />}
  </main>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
`;

async function fixture(t, options = {}) {
  await mkdir(fixtureRoot, { recursive: true });
  const directory = await mkdtemp(join(fixtureRoot, 'reference-ui-'));
  const evidence = join(evidenceRoot, basename(directory));
  await mkdir(evidence, { recursive: true });
  const state = { imageProvider: options.imageProvider || gpt, videoProvider: options.videoProvider || i2v,
    imageJobs: [], videoJobs: [], files: new Map(), requests: [], jobGate: null, postStarted: null, failNextJob: false };
  const errors = [], failedRequests = [], consoleMessages = [], network = [], optionStates = [];
  let server, browser, page, passed = false;
  t.after(async () => {
    state.jobGate?.resolve();
    try {
      if (!passed && page && !page.isClosed()) await page.screenshot({ path: join(evidence, 'failure.png'), fullPage: true });
      await writeFile(join(evidence, 'browser-receipt.json'), JSON.stringify({ passed, directory, node: process.version,
        browser: browser?.version(), errors, failedRequests, consoleMessages, network, optionStates, requests: state.requests }, null, 2));
    } finally {
      await browser?.close();
      if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
      if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      else console.error(`Retained reference UI failure: ${directory}; evidence: ${evidence}`);
    }
  });
  await build({ stdin: { contents: entry, loader: 'jsx', resolveDir: root, sourcefile: 'reference-generation-fixture.jsx' },
    bundle: true, format: 'esm', outfile: join(directory, 'app.js'), define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent' });
  const [script, css] = await Promise.all([readFile(join(directory, 'app.js')), readFile(join(directory, 'app.css'))]);
  server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      const json = (value, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
      if (url.pathname === '/app.js' || url.pathname === '/app.css') {
        response.writeHead(200, { 'content-type': url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css' });
        response.end(url.pathname.endsWith('.js') ? script : css); return;
      }
      if (url.pathname === '/api/files') {
        const file = state.files.get(url.searchParams.get('path'));
        if (!file) return json({ error: 'Fixture media missing' }, 404);
        const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || '');
        const start = range ? Number(range[1]) : 0, end = range && range[2] ? Math.min(Number(range[2]), file.bytes.length - 1) : file.bytes.length - 1;
        response.writeHead(range ? 206 : 200, { 'content-type': file.type, 'accept-ranges': 'bytes', 'content-length': end - start + 1,
          ...(range ? { 'content-range': `bytes ${start}-${end}/${file.bytes.length}` } : {}),
          ...(url.searchParams.has('download') ? { 'content-disposition': `attachment; filename="${basename(url.searchParams.get('path'))}"` } : {}) });
        response.end(file.bytes.subarray(start, end + 1)); return;
      }
      if (request.method === 'GET' && url.pathname === '/api/design/projects/motion-ui/images') return json({ provider: state.imageProvider, jobs: state.imageJobs });
      if (request.method === 'GET' && url.pathname === '/api/projects/video-ui/generations') return json({ provider: state.videoProvider, jobs: state.videoJobs });
      if (request.method === 'GET' && url.pathname === '/api/design/projects/motion-ui/images/candidate') return json({ id: 'candidate', src: state.candidateSrc, width: 400, height: 400 });
      if (request.method === 'POST') {
        const chunks = []; for await (const chunk of request) chunks.push(chunk);
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
        state.requests.push({ path: url.pathname, method: request.method, body });
        if (url.pathname === '/api/jobs') {
          state.postStarted?.resolve(body);
          await state.jobGate?.promise;
          if (state.failNextJob) { state.failNextJob = false; return json({ error: 'Fixture admission rejected the inputs' }, 400); }
          return json({ id: `job-${state.requests.length}`, status: 'queued' });
        }
        if (/\/api\/jobs\/[^/]+\/cancel$/.test(url.pathname)) return json({ status: 'cancelled' });
        return json({ error: 'Unexpected fixture mutation' }, 400);
      }
      if (url.pathname === '/barrier') return json({ ok: true });
      if (url.pathname !== '/') { response.writeHead(404); response.end(); return; }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><style>html,body{margin:0;min-width:0}.reference-fixture{padding:12px;min-width:0;max-width:100%}.reference-fixture>label{display:grid;min-width:0}.reference-fixture>label input{min-width:0;width:100%}.reference-fixture>.button-row{flex-wrap:wrap}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
    } catch (failure) { response.writeHead(500, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: failure.message })); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ ...browserLaunchOptions(chromium), downloadsPath: join(directory, 'downloads') });
  page = await browser.newPage({ viewport: { width: 1100, height: 1000 }, acceptDownloads: true });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push({ message: error.message, stack: error.stack }));
  page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  page.on('request', request => network.push(request.url()));
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) consoleMessages.push({ text: message.text(), location: message.location() }); });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('.me-images form button[type=submit]') && !document.querySelector('[aria-label="图像生成方式"]').disabled);
  await page.getByText(`模型：${state.videoProvider.model}。请求发送到已配置服务，费用由该服务计收。`, { exact: true }).waitFor();
  return { state, page, directory, evidence, url, optionStates,
    images: page.getByRole('region', { name: '图像候选', exact: true }), video: page.getByRole('region', { name: '视频生成候选', exact: true }),
    done() { assert.deepEqual(errors, []); assert.ok(network.every(value => value.startsWith(`${url}/`) || value.startsWith('data:') || value.startsWith('blob:')), 'UI must not contact a provider'); passed = true; } };
}

const file = (src, name) => ({ name, mimeType: src.slice(5, src.indexOf(';')), buffer: Buffer.from(src.split(',')[1], 'base64') });
const jobPosts = f => f.state.requests.filter(request => request.path === '/api/jobs');
const barrier = f => f.page.evaluate(() => fetch('/barrier').then(response => response.json()));
const formSubmit = panel => panel.locator('form').evaluate(form => form.requestSubmit());
async function assertUnavailableMode(f, unavailable, current) {
  const select = f.images.getByLabel('图像生成方式', { exact: true });
  const option = select.locator(`option[value="${unavailable}"]`);
  // isDisabled() follows the enclosing label to its enabled select in Playwright.
  // Check the option itself, its accessible state, and native keyboard navigation.
  const native = await option.evaluate(element => ({ disabled: element.disabled, attribute: element.hasAttribute('disabled'),
    pseudo: element.matches(':disabled'), selected: element.selected, labelControl: element.closest('label')?.control === element.parentElement }));
  const accessible = await select.getByRole('option', { disabled: true, includeHidden: true }).getAttribute('value');
  const receipt = { unavailable, current, native, accessible, playwrightIsDisabled: await option.isDisabled(), keys: [] };
  f.optionStates.push(receipt);
  assert.deepEqual(native, { disabled: true, attribute: true, pseudo: true, selected: false, labelControl: true });
  assert.equal(accessible, unavailable);
  assert.equal(await select.isEnabled(), true);
  await select.focus();
  for (const key of ['Home', 'ArrowUp', 'End', 'ArrowDown']) {
    await select.press(key);
    const value = await select.inputValue(); receipt.keys.push({ key, value });
    assert.equal(value, current, `${key} must skip the unavailable ${unavailable} mode`);
  }
}
async function rasters(page) {
  return page.evaluate(() => ['#d03030', '#3060d0', '#30a060'].map((color, index) => {
    const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 400;
    const context = canvas.getContext('2d'); context.fillStyle = color; context.fillRect(0, 0, 400, 400);
    return canvas.toDataURL(index === 2 ? 'image/webp' : 'image/png');
  }));
}
async function waitIdle(panel) { await panel.page().waitForFunction(label => document.querySelector(`section[aria-label="${label}"]`)?.getAttribute('aria-busy') === 'false', await panel.getAttribute('aria-label')); }
async function layouts(f, panel, prefix) {
  for (const width of [390, 320]) {
    await f.page.setViewportSize({ width, height: 850 });
    const bounds = await panel.evaluate(element => ({ viewport: innerWidth, scroll: document.documentElement.scrollWidth, left: element.getBoundingClientRect().left, right: element.getBoundingClientRect().right }));
    assert.ok(bounds.scroll <= width + 1 && bounds.left >= 0 && bounds.right <= width + 1, JSON.stringify(bounds));
    await f.page.screenshot({ path: join(f.evidence, `${prefix}-${width}.png`), fullPage: true });
  }
}

test('GPT edit keeps ordered duplicate references and draft snapshots, submits once without a hidden size, and adopts explicitly', { timeout: 90000 }, async t => {
  const f = await fixture(t), [red, blue, green] = await rasters(f.page);
  await f.page.evaluate(src => window.referenceUI.setSelected({ src, name: '当前草稿.png' }), red);
  assert.equal(await f.images.getByLabel('图像生成方式', { exact: true }).inputValue(), 'edit');
  await assertUnavailableMode(f, 'generate', 'edit');
  assert.deepEqual(await f.images.getByLabel('图像候选数量', { exact: true }).locator('option').evaluateAll(nodes => nodes.map(node => node.value)), ['1']);
  assert.equal(await f.images.getByLabel('图像生成尺寸', { exact: true }).count(), 0);
  await f.images.getByRole('button', { name: '添加所选图片', exact: true }).click();
  await f.page.evaluate(src => window.referenceUI.setSelected({ src, name: '后续草稿.png' }), green);
  const picker = f.images.getByLabel('选择图像参考文件', { exact: true });
  await picker.setInputFiles([file(blue, '蓝色.png'), file(green, '绿色.webp')]); await waitIdle(f.images);
  await picker.setInputFiles(file(blue, '蓝色.png')); await waitIdle(f.images);
  assert.deepEqual(await f.images.locator('.me-reference-list img').evaluateAll(nodes => nodes.map(node => node.src)), [red, blue, green, blue]);
  await f.images.getByRole('button', { name: '上移参考图 4', exact: true }).click();
  await f.images.getByRole('button', { name: '下移参考图 1', exact: true }).click();
  await f.images.getByRole('button', { name: '移除参考图 3', exact: true }).click();
  const ordered = [blue, red, green];
  assert.deepEqual(await f.images.locator('.me-reference-list img').evaluateAll(nodes => nodes.map(node => node.src)), ordered);
  await f.images.getByLabel('图像生成描述', { exact: true }).fill('Retain the subject and change the background');
  f.state.jobGate = Promise.withResolvers(); f.state.postStarted = Promise.withResolvers();
  await f.images.locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  const submitted = await f.state.postStarted.promise;
  const { clientRequestId, ...request } = submitted;
  assert.match(clientRequestId, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
  assert.deepEqual(request, { projectId: 'motion-ui', type: 'image-generate', params: { prompt: 'Retain the subject and change the background', count: 1, referenceImages: ordered } });
  assert.equal(await picker.isDisabled(), true);
  f.state.jobGate.resolve(); await waitIdle(f.images); await barrier(f);
  assert.equal(jobPosts(f).length, 1);
  assert.equal((await f.page.evaluate(() => window.referenceUI.read())).adoptions.length, 0);
  await f.images.getByRole('button', { name: '刷新候选', exact: true }).click(); await barrier(f);
  assert.equal(await f.images.getByLabel('图像生成描述', { exact: true }).inputValue(), submitted.params.prompt);
  assert.deepEqual(await f.images.locator('.me-reference-list img').evaluateAll(nodes => nodes.map(node => node.src)), ordered);
  f.state.candidateSrc = blue;
  f.state.files.set('/fixtures/candidate.png', { type: 'image/png', bytes: file(blue, 'candidate.png').buffer });
  f.state.imageJobs = [{ id: 'new-reference-job', params: { prompt: 'Ordered reference result', references: [{ bytes: 10 }, { bytes: 10 }, { bytes: 10 }] }, status: 'completed', result: { candidates: [{ id: 'candidate', path: '/fixtures/candidate.png', width: 400, height: 400 }] } },
    { id: 'legacy-reference-job', params: { prompt: 'Legacy result', reference: { bytes: 10 } }, status: 'completed', result: { candidates: [] } }];
  await f.images.getByRole('button', { name: '刷新候选', exact: true }).click();
  await f.images.getByText('参考图编辑 · 3 张参考图', { exact: true }).waitFor();
  assert.equal(await f.images.getByText('参考图编辑', { exact: true }).count(), 1);
  const before = (await f.page.evaluate(() => window.referenceUI.read())).composition;
  await f.images.getByRole('button', { name: '替换所选图片', exact: true }).click(); await waitIdle(f.images);
  const after = await f.page.evaluate(() => window.referenceUI.read());
  assert.equal(after.adoptions.length, 1); assert.equal(after.adoptions[0].layerId, 'picture');
  assert.deepEqual({ ...after.composition.layers[0], src: before.layers[0].src }, before.layers[0], 'replacement preserves timing, geometry and keyframes');
  assert.equal(after.composition.layers[0].src, blue);
  await layouts(f, f.images, 'ordered-images'); f.done();
});

test('image reference input failures, aggregate 3 MiB and the 16-reference limit never submit or deduplicate', { timeout: 90000 }, async t => {
  const f = await fixture(t), [red] = await rasters(f.page);
  await f.images.getByLabel('图像生成描述', { exact: true }).fill('Keep this draft');
  const picker = f.images.getByLabel('选择图像参考文件', { exact: true });
  await formSubmit(f.images); await barrier(f); assert.equal(jobPosts(f).length, 0);
  await picker.setInputFiles({ name: 'vector.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
  await f.images.getByRole('alert').filter({ hasText: '仅支持本地 PNG' }).waitFor();
  await formSubmit(f.images); await barrier(f); assert.equal(jobPosts(f).length, 0);
  await picker.setInputFiles({ name: 'large.png', mimeType: 'image/png', buffer: Buffer.alloc(3 * 1024 * 1024 + 1) });
  await f.images.getByRole('alert').filter({ hasText: '3 MiB' }).waitFor();
  await picker.setInputFiles([1, 2].map(n => ({ name: `aggregate-${n}.png`, mimeType: 'image/png', buffer: Buffer.alloc(1600 * 1024) })));
  await formSubmit(f.images); await barrier(f);
  assert.equal(await f.images.locator('.me-reference-list li').count(), 0); assert.equal(jobPosts(f).length, 0);
  await picker.setInputFiles(Array.from({ length: 16 }, () => file(red, 'duplicate.png'))); await waitIdle(f.images);
  assert.equal(await f.images.locator('.me-reference-list li').count(), 16);
  assert.equal(await f.images.getByRole('button', { name: '添加所选图片', exact: true }).isDisabled(), true);
  assert.equal(await picker.isDisabled(), true);
  await f.images.getByText(/参考图 16 \/ 16/).waitFor();
  await f.images.getByRole('button', { name: '移除参考图 16', exact: true }).click();
  await picker.setInputFiles([file(red, 'duplicate.png'), file(red, 'duplicate.png')]);
  await f.images.getByRole('alert').filter({ hasText: '最多添加 16 张' }).waitFor();
  await formSubmit(f.images); await barrier(f);
  assert.equal(await f.images.locator('.me-reference-list li').count(), 15); assert.equal(jobPosts(f).length, 0);
  assert.equal(await f.images.getByLabel('图像生成描述', { exact: true }).inputValue(), 'Keep this draft'); f.done();
});

test('pending and failed file reads lock controls, ignore results after close, and retain previous valid references', { timeout: 90000 }, async t => {
  const f = await fixture(t), [red, blue] = await rasters(f.page);
  await f.page.evaluate(() => {
    const NativeReader = window.FileReader;
    window.pendingReferenceReads = []; window.holdReferenceReads = true;
    window.FileReader = class extends NativeReader {
      readAsDataURL(file) {
        if (window.failReferenceRead) { window.failReferenceRead = false; queueMicrotask(() => this.dispatchEvent(new ProgressEvent('error'))); return; }
        if (window.holdReferenceReads) window.pendingReferenceReads.push({ reader: this, read: () => super.readAsDataURL(file) });
        else super.readAsDataURL(file);
      }
    };
    window.releaseReferenceReads = () => Promise.all(window.pendingReferenceReads.splice(0).map(item => new Promise(resolve => {
      item.reader.addEventListener('loadend', () => resolve(), { once: true }); item.read();
    })));
  });
  await f.images.getByLabel('选择图像参考文件', { exact: true }).setInputFiles(file(red, 'stale.png'));
  await f.images.getByText('正在读取参考图…', { exact: true }).waitFor();
  assert.equal(await f.images.getByLabel('图像生成方式', { exact: true }).isDisabled(), true);
  assert.equal(await f.images.getByLabel('图像候选数量', { exact: true }).isDisabled(), true);
  await formSubmit(f.images);
  await f.page.getByRole('button', { name: '关闭图像面板', exact: true }).click();
  await f.page.evaluate(() => window.releaseReferenceReads());
  await f.page.getByRole('button', { name: '打开图像面板', exact: true }).click();
  await f.images.getByText(/参考图 0 \/ 16/).waitFor();
  await f.video.getByLabel('选择视频首帧文件', { exact: true }).setInputFiles(file(red, 'stale-frame.png'));
  await f.video.getByText('正在读取首帧图片…', { exact: true }).waitFor();
  assert.equal(await f.video.getByLabel('视频生成分辨率', { exact: true }).isDisabled(), true);
  assert.equal(await f.video.getByLabel('视频生成时长', { exact: true }).isDisabled(), true);
  await formSubmit(f.video);
  await f.page.getByRole('button', { name: '关闭视频面板', exact: true }).click();
  await f.page.evaluate(() => window.releaseReferenceReads());
  await f.page.getByRole('button', { name: '打开视频面板', exact: true }).click();
  await f.video.getByText(`模型：${i2v.model}。请求发送到已配置服务，费用由该服务计收。`, { exact: true }).waitFor();
  assert.equal(await f.video.locator('.video-generation-reference figure').count(), 0);
  await f.page.evaluate(() => { window.holdReferenceReads = false; });
  for (const [panel, label, name] of [[f.images, '选择图像参考文件', 'previous.png'], [f.video, '选择视频首帧文件', 'previous-frame.png']]) {
    const picker = panel.getByLabel(label, { exact: true });
    await panel.getByLabel(panel === f.images ? '图像生成描述' : '视频生成描述', { exact: true }).fill('Preserve this prompt after a failed read');
    await picker.setInputFiles(file(red, name)); await waitIdle(panel);
    await f.page.evaluate(() => { window.failReferenceRead = true; });
    await picker.setInputFiles(file(blue, 'unreadable.png')); await waitIdle(panel);
    await panel.getByRole('alert').filter({ hasText: '无法读取' }).waitFor();
    const image = panel.locator(panel === f.images ? '.me-reference-list img' : '.video-generation-reference img');
    assert.equal(await image.getAttribute('src'), red);
    assert.equal(await panel.locator('button[type=submit]').isDisabled(), true);
    await formSubmit(panel);
  }
  await barrier(f); assert.equal(jobPosts(f).length, 0); f.done();
});

test('compatible image editing keeps its legacy selected-image payload and FLUX visibly disables editing', { timeout: 90000 }, async t => {
  const f = await fixture(t, { imageProvider: compatible }), [red, blue] = await rasters(f.page);
  await f.page.evaluate(src => window.referenceUI.setSelected({ src, name: '所选草稿.png' }), red);
  await f.images.getByLabel('图像生成方式', { exact: true }).selectOption('edit');
  await f.images.getByLabel('图像生成描述', { exact: true }).fill('Compatible edit draft');
  await f.images.getByLabel('图像候选数量', { exact: true }).selectOption('3');
  await f.images.getByLabel('图像生成尺寸', { exact: true }).selectOption('1536x1024');
  await f.page.evaluate(src => window.referenceUI.setSelected({ src }), blue);
  f.state.postStarted = Promise.withResolvers();
  await f.images.getByRole('button', { name: '生成编辑候选', exact: true }).click();
  const body = await f.state.postStarted.promise; await waitIdle(f.images);
  assert.deepEqual(body.params, { prompt: 'Compatible edit draft', count: 3, size: '1536x1024', referenceImage: blue });
  assert.equal(await f.images.locator('.me-image-reference img').getAttribute('src'), blue);
  f.state.imageProvider = { ...compatible, provider: 'fal', model: 'fal-ai/flux/schnell', edits: false, maxReferences: 0 };
  await f.images.getByRole('button', { name: '刷新候选', exact: true }).click();
  await f.images.getByText('当前 fal 模型仅支持文字生成，不支持参考图编辑。', { exact: true }).waitFor();
  await assertUnavailableMode(f, 'edit', 'generate');
  assert.equal(await f.images.getByLabel('图像生成方式', { exact: true }).inputValue(), 'generate');
  assert.equal(await f.images.getByLabel('图像生成描述', { exact: true }).inputValue(), 'Compatible edit draft');
  assert.equal(jobPosts(f).length, 1, 'changing capabilities must not submit or choose another model');
  f.state.imageProvider = compatible;
  await f.images.getByRole('button', { name: '刷新候选', exact: true }).click();
  await f.page.waitForFunction(() => document.querySelector('[aria-label="图像生成方式"]')?.value === 'edit');
  assert.equal(await f.images.getByLabel('图像候选数量', { exact: true }).inputValue(), '3'); f.done();
});

test('I2V requires one actual first frame, submits resolution only, preserves dirty drafts and previews/downloads before explicit adoption', { timeout: 90000 }, async t => {
  const f = await fixture(t), [red] = await rasters(f.page);
  await f.video.getByLabel('视频生成描述', { exact: true }).fill('Pan across this exact first frame');
  const submit = f.video.getByRole('button', { name: '生成视频候选', exact: true });
  assert.equal(await submit.isDisabled(), true); await formSubmit(f.video); await barrier(f); assert.equal(jobPosts(f).length, 0);
  assert.equal(await f.video.getByLabel('视频生成尺寸', { exact: true }).count(), 0);
  assert.equal(await f.video.getByLabel('视频生成分辨率', { exact: true }).inputValue(), '1080p');
  await f.video.getByText(/PNG 不可含透明通道或透明色；请自行准备符合要求的原图/).waitFor();
  assert.deepEqual(await f.video.getByLabel('视频生成时长', { exact: true }).locator('option').evaluateAll(nodes => nodes.map(node => node.value)), ['5', '10']);
  const picker = f.video.getByLabel('选择视频首帧文件', { exact: true });
  await picker.setInputFiles({ name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('not a frame') });
  await f.video.getByRole('alert').filter({ hasText: '仅支持本地 PNG' }).waitFor();
  await formSubmit(f.video); await barrier(f); assert.equal(jobPosts(f).length, 0);
  await picker.setInputFiles({ name: 'large-frame.png', mimeType: 'image/png', buffer: Buffer.alloc(3 * 1024 * 1024 + 1) });
  await f.video.getByRole('alert').filter({ hasText: '3 MiB' }).waitFor();
  await formSubmit(f.video); await barrier(f); assert.equal(jobPosts(f).length, 0);
  await picker.setInputFiles(file(red, '首帧.png')); await waitIdle(f.video);
  assert.equal(await f.video.getByAltText('视频首帧：首帧.png', { exact: true }).getAttribute('src'), red);
  await f.video.getByRole('button', { name: '移除首帧图片', exact: true }).click();
  assert.equal(await submit.isDisabled(), true);
  await picker.setInputFiles(file(red, '首帧.png')); await waitIdle(f.video);
  await f.video.getByLabel('视频生成时长', { exact: true }).selectOption('10');
  f.state.jobGate = Promise.withResolvers(); f.state.postStarted = Promise.withResolvers();
  await f.video.locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  const body = await f.state.postStarted.promise;
  assert.deepEqual(body.params, { prompt: 'Pan across this exact first frame', seconds: 10, resolution: '1080p', referenceImage: red });
  f.state.jobGate.resolve(); await waitIdle(f.video); await barrier(f); assert.equal(jobPosts(f).length, 1);
  const media = await f.page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 400;
    const context = canvas.getContext('2d'); context.fillStyle = '#3060d0'; context.fillRect(0, 0, 400, 400);
    const stream = canvas.captureStream(10), chunks = [], recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
    let frame; const paint = () => { context.fillRect(0, 0, 400, 400); frame = requestAnimationFrame(paint); }; paint();
    await new Promise(resolve => setTimeout(resolve, 350)); recorder.stop(); await stopped;
    cancelAnimationFrame(frame); stream.getTracks().forEach(track => track.stop());
    return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
  });
  const bytes = Buffer.from(media);
  f.state.files.set('/fixtures/candidate.webm', { type: 'video/webm', bytes });
  f.state.videoJobs = [{ id: 'video-candidate', params: body.params, status: 'completed', result: { path: '/fixtures/candidate.webm', width: 400, height: 400, duration: 0.35 } }];
  await f.page.getByLabel('测试时间线草稿', { exact: true }).fill('unsaved timing 2.5 seconds');
  await f.video.getByRole('button', { name: '刷新视频候选', exact: true }).click();
  const adopt = f.video.getByRole('button', { name: '采纳为项目素材', exact: true }); await adopt.waitFor();
  assert.equal(await adopt.isDisabled(), true);
  assert.equal((await f.page.evaluate(() => window.referenceUI.read())).imports.length, 0);
  await f.page.waitForFunction(() => document.querySelector('.video-generation video')?.readyState >= 2);
  const decoded = await f.video.getByLabel('生成视频预览', { exact: true }).evaluate(async video => {
    const seeked = new Promise(resolve => video.addEventListener('seeked', resolve, { once: true }));
    video.currentTime = 0.1;
    if (video.seeking) await seeked;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1;
    const context = canvas.getContext('2d'); context.drawImage(video, 0, 0, 1, 1);
    return { width: video.videoWidth, height: video.videoHeight, blue: context.getImageData(0, 0, 1, 1).data[2] };
  });
  assert.equal(decoded.width, 400); assert.equal(decoded.height, 400); assert.ok(decoded.blue > 150);
  const [download] = await Promise.all([f.page.waitForEvent('download'), f.video.getByRole('link', { name: '下载生成视频', exact: true }).click()]);
  assert.equal(download.suggestedFilename(), 'candidate.webm'); assert.deepEqual(await readFile(await download.path()), bytes);
  assert.equal(await f.page.getByLabel('测试时间线草稿', { exact: true }).inputValue(), 'unsaved timing 2.5 seconds');
  assert.equal(await f.video.getByLabel('视频生成描述', { exact: true }).inputValue(), body.params.prompt);
  assert.equal(await f.video.getByAltText('视频首帧：首帧.png', { exact: true }).getAttribute('src'), red);
  await f.video.getByText(/取消仅停止本地等待与下载/).waitFor();
  await layouts(f, f.video, 'first-frame');
  await f.page.getByRole('button', { name: '保存测试编排', exact: true }).click();
  await adopt.click(); await f.video.getByRole('button', { name: '已导入项目', exact: true }).waitFor();
  assert.deepEqual((await f.page.evaluate(() => window.referenceUI.read())).imports, ['video-candidate']); f.done();
});

test('T2V retains compatible and fal choices, and a rejected submission preserves the form without retrying', { timeout: 90000 }, async t => {
  const f = await fixture(t, { videoProvider: t2v });
  await f.video.getByLabel('视频生成描述', { exact: true }).fill('Retained video form draft');
  await f.video.getByLabel('视频生成时长', { exact: true }).selectOption('8');
  await f.video.getByLabel('视频生成尺寸', { exact: true }).selectOption('720x1280');
  assert.equal(await f.video.getByLabel('选择视频首帧文件', { exact: true }).count(), 0);
  f.state.failNextJob = true; f.state.postStarted = Promise.withResolvers();
  await f.video.getByRole('button', { name: '生成视频候选', exact: true }).click();
  assert.deepEqual((await f.state.postStarted.promise).params, { prompt: 'Retained video form draft', seconds: 8, size: '720x1280' });
  await f.video.getByRole('alert').filter({ hasText: 'Fixture admission rejected' }).waitFor();
  assert.equal(await f.video.getByLabel('视频生成描述', { exact: true }).inputValue(), 'Retained video form draft');
  assert.equal(await f.video.getByLabel('视频生成时长', { exact: true }).inputValue(), '8');
  assert.equal(await f.video.getByLabel('视频生成尺寸', { exact: true }).inputValue(), '720x1280');
  assert.equal(jobPosts(f).length, 1);
  f.state.videoProvider = { ...t2v, provider: 'fal', model: 'fal-ai/wan-25-preview/text-to-video', seconds: [5, 10], sizes: ['720p-16:9', '720p-9:16'] };
  await f.video.getByRole('button', { name: '刷新视频候选', exact: true }).click();
  await f.page.waitForFunction(() => document.querySelector('[aria-label="视频生成时长"]')?.value === '5');
  assert.equal(await f.video.getByLabel('视频生成尺寸', { exact: true }).inputValue(), '720p-16:9');
  await f.video.getByLabel('视频生成时长', { exact: true }).selectOption('10');
  await f.video.getByLabel('视频生成尺寸', { exact: true }).selectOption('720p-9:16');
  f.state.postStarted = Promise.withResolvers();
  await f.video.getByRole('button', { name: '生成视频候选', exact: true }).click();
  assert.deepEqual((await f.state.postStarted.promise).params, { prompt: 'Retained video form draft', seconds: 10, size: '720p-9:16' });
  await waitIdle(f.video); assert.equal(jobPosts(f).length, 2); f.done();
});
