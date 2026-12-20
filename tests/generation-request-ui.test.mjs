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

// Real HTTP plus bundled production components. No provider, engine, or reference-project runtime.
const root = fileURLToPath(new URL('../', import.meta.url));
const fixtureRoot = process.env.EAC_REQUEST_UI_TMP || join(tmpdir(), 'opencode', 'eac-generation-request-ui-fixtures-2026-12-12');
const evidenceRoot = process.env.EAC_REQUEST_UI_EVIDENCE || join(fixtureRoot, 'evidence');
const prefix = 'eac:generation-request:v1:';
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDVkAAAAASUVORK5CYII=';
const families = [
  { type: 'image-generate', domain: 'design', label: '图像候选', text: '图像生成描述', refresh: '刷新候选', attr: 'data-image-job' },
  { type: 'video-generate', domain: 'video', label: '视频生成候选', text: '视频生成描述', refresh: '刷新视频候选', attr: 'data-video-generation' },
  { type: 'voice', domain: 'video', label: '云端配音候选', text: '云端配音文本', refresh: '刷新配音候选', attr: 'data-voice-generation' },
];
const imageProvider = { available: true, provider: 'compatible', model: 'fixture-images', edits: true, maxReferences: 1,
  requiresReference: false, counts: [1, 2, 3, 4], sizes: ['1024x1024', '1536x1024', '1024x1536'] };
const videoProvider = { available: true, provider: 'compatible', model: 'fixture-videos', requiresReference: false,
  seconds: [4, 8, 12], sizes: ['1280x720', '720x1280'] };
const voiceProvider = { available: true, provider: 'fal', detail: 'Fixture Kokoro', maximumText: 5000,
  languages: [{ id: 'en-US', name: '英语', voices: ['af_heart', 'af_bella'] }, { id: 'zh-CN', name: '中文', voices: ['zf_xiaobei'] }] };
const editProvider = { ...imageProvider, provider: 'fal', model: 'fixture-gpt-edit', requiresReference: true, maxReferences: 16, counts: [1], sizes: [] };
const firstFrameProvider = { ...videoProvider, provider: 'fal', model: 'fixture-wan-i2v', requiresReference: true,
  seconds: [5, 10], sizes: [], resolutions: ['480p', '720p', '1080p'] };

const entry = `
import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import MotionImages from './ui/MotionImages.jsx';
import VideoGeneration from './ui/VideoGeneration.jsx';
import VoiceGeneration from './ui/VoiceGeneration.jsx';
import { api } from './ui/api.js';
function Fixture() {
  const [projectId, setProjectId] = useState('overlap-a');
  const [open, setOpen] = useState({ 'image-generate': true, 'video-generate': true, voice: true });
  const [dirty, setDirty] = useState(true), [busy, setBusy] = useState(false), [editable, setEditable] = useState(true);
  const [draft, setDraft] = useState('retained timeline draft');
  const [assets, setAssets] = useState([]), [voicePath, setVoicePath] = useState('');
  const [selected, setSelected] = useState({ id: 'picture', type: 'image', name: '原稿.png', src: ${JSON.stringify(pixel)},
    start: 1, duration: 3, x: 42, keyframes: { opacity: [{ time: 0, value: 0 }, { time: 1, value: 1 }] } });
  const uses = useRef([]), imports = useRef([]), adoptions = useRef([]), notices = useRef([]);
  const project = { id: projectId, revision: 7, assets, voicePath };
  window.generationUI = { api, setProjectId, setDirty, setBusy, setEditable, setSelected,
    setOpen: (type, value) => setOpen(previous => ({ ...previous, [type]: value })),
    read: () => ({ projectId, dirty, draft, selected, assets, voicePath, uses: uses.current, imports: imports.current,
      adoptions: adoptions.current, notices: notices.current }) };
  const notify = text => notices.current.push(text);
  return <main>
    <label>测试时间线草稿<input aria-label="测试时间线草稿" value={draft} onChange={event => { setDraft(event.target.value); setDirty(true); }} /></label>
    {open['image-generate'] && <MotionImages projectId={projectId} selected={selected} editable={editable} notify={notify}
      onUse={(candidate, layerId) => { if (!editable) return false; uses.current.push({ projectId, id: candidate.id, layerId });
        if (layerId) setSelected(previous => ({ ...previous, src: candidate.src })); return true; }} />}
    {open['video-generate'] && <VideoGeneration project={project} busy={busy} dirty={dirty} notify={notify}
      onImport={job => { if (dirty || busy) return; imports.current.push({ projectId, id: job.id }); setAssets(previous => [...previous, { path: job.result.path }]); }} />}
    {open.voice && <VoiceGeneration project={project} busy={busy} dirty={dirty} notify={notify}
      onAdopt={job => { if (dirty || busy) return; adoptions.current.push({ projectId, id: job.id }); setVoicePath(job.result.path); }} />}
  </main>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
`;

const panel = (f, family) => f.page.getByRole('region', { name: family.label, exact: true });
const submit = p => p.locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
const posts = (f, type) => f.state.requests.filter(r => r.method === 'POST' && r.path === '/api/jobs' && (!type || r.body.type === type));
const lookups = (f, id) => f.state.requests.filter(r => r.method === 'GET' && r.path === '/api/jobs' && (!id || r.clientRequestId === id));
const stored = f => f.page.evaluate(prefix => Object.keys(localStorage).filter(key => key.startsWith(prefix)).map(key => ({ key, ...JSON.parse(localStorage.getItem(key)) })), prefix);
const file = (src, name) => ({ name, mimeType: src.slice(5, src.indexOf(';')), buffer: Buffer.from(src.split(',')[1], 'base64') });
async function idle(p) { await p.page().waitForFunction(label => document.querySelector(`section[aria-label="${label}"]`)?.getAttribute('aria-busy') === 'false', await p.getAttribute('aria-label')); }
async function ready(f) {
  for (const family of families) await panel(f, family).getByLabel(family.text, { exact: true }).waitFor();
  await f.page.waitForFunction(() => !!window.generationUI && !document.querySelector('[aria-label="图像生成方式"]').disabled
    && !document.querySelector('[aria-label="云端配音语言"]').disabled);
  for (const family of families) await panel(f, family).getByRole('button', { name: family.refresh, exact: true }).click();
  await f.page.evaluate(() => fetch('/barrier'));
}

async function fixture(t, options = {}) {
  await mkdir(fixtureRoot, { recursive: true });
  const directory = await mkdtemp(join(fixtureRoot, 'request-ui-'));
  const evidence = join(evidenceRoot, basename(directory)); await mkdir(evidence, { recursive: true });
  const state = { providers: { 'image-generate': imageProvider, 'video-generate': videoProvider, voice: voiceProvider, ...options.providers },
    requests: [], jobs: new Map(), files: new Map(), plans: [], lookupPlans: [], gates: new Set(), lookupStarted: null,
    candidateSrc: pixel, generated: 0, status: 'queued', result: null };
  const errors = [], consoleMessages = [], failedRequests = [], network = [];
  let server, browser, page, passed = false;
  t.after(async () => {
    for (const gate of state.gates) gate.resolve();
    try {
      if (!passed && page && !page.isClosed()) await page.screenshot({ path: join(evidence, 'failure.png'), fullPage: true });
      await writeFile(join(evidence, 'receipt.json'), JSON.stringify({ passed, directory, node: process.version, executable: process.execPath,
        browser: browser?.version(), errors, consoleMessages, failedRequests, network,
        requests: state.requests.map(({ body, ...r }) => ({ ...r, ...(body ? { body: { ...body, params: { ...body.params,
          ...(body.params?.referenceImage ? { referenceImage: '[private fixture raster]' } : {}),
          ...(body.params?.referenceImages ? { referenceImages: body.params.referenceImages.map(() => '[private fixture raster]') } : {}) } } } : {}) })),
        records: page && !page.isClosed() ? await stored({ page }).catch(() => []) : [],
        media: page && !page.isClosed() ? await page.locator('audio,video').evaluateAll(nodes => nodes.map(n => ({ tag: n.tagName,
          readyState: n.readyState, networkState: n.networkState, error: n.error?.message, duration: n.duration, src: n.currentSrc }))).catch(() => []) : [] }, null, 2));
    } finally {
      await browser?.close();
      if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
      if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      else console.error(`Retained request UI failure: ${directory}; evidence: ${evidence}`);
    }
  });
  await build({ stdin: { contents: entry, loader: 'jsx', resolveDir: root, sourcefile: 'generation-request-fixture.jsx' }, bundle: true,
    format: 'esm', outfile: join(directory, 'app.js'), define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent' });
  const script = await readFile(join(directory, 'app.js'));
  server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const json = (value, status = 200) => { if (response.destroyed) return; response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    try {
      if (url.pathname === '/app.js') { response.writeHead(200, { 'content-type': 'text/javascript' }); response.end(script); return; }
      if (url.pathname === '/') { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><meta charset="utf-8"><style>body{font:14px sans-serif;margin:12px}label{display:block}textarea{width:400px}figure img{width:80px}button{margin:4px}video{width:220px}</style><div id="root"></div><script type="module" src="/app.js"></script>'); return; }
      if (url.pathname === '/barrier') return json({ ok: true });
      if (url.pathname.startsWith('/api/test-error')) {
        if (url.pathname.endsWith('/transport')) { response.destroy(); return; }
        if (url.pathname.endsWith('/malformed')) { response.writeHead(503); response.end('unparseable'); return; }
        if (url.pathname.endsWith('/truncated')) { response.writeHead(202, { 'content-type': 'application/json', 'content-length': 10000 }); response.flushHeaders(); response.write('{"id":'); setImmediate(() => response.destroy()); return; }
        return json({ error: 'Safe fixture failure', code: 'CLIENT_REQUEST_CONFLICT' }, 409);
      }
      if (url.pathname === '/api/files') {
        const media = state.files.get(url.searchParams.get('path')); if (!media) return json({ error: 'Missing fixture media' }, 404);
        const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || '');
        const start = range ? Number(range[1]) : 0, end = range?.[2] ? Math.min(Number(range[2]), media.bytes.length - 1) : media.bytes.length - 1;
        response.writeHead(range ? 206 : 200, { 'content-type': media.type, 'accept-ranges': 'bytes', 'content-length': end - start + 1,
          ...(range ? { 'content-range': `bytes ${start}-${end}/${media.bytes.length}` } : {}) });
        response.end(media.bytes.subarray(start, end + 1)); return;
      }
      if (request.method === 'GET' && url.pathname === '/api/jobs') {
        const id = url.searchParams.get('clientRequestId'); state.requests.push({ method: 'GET', path: url.pathname, clientRequestId: id });
        const plan = state.lookupPlans.shift(); state.lookupStarted?.resolve(id); if (plan?.gate) await plan.gate.promise;
        if (plan?.failure) return json({ error: 'Temporary fixture lookup failure', code: 'STORE_UNAVAILABLE' }, 503);
        if (plan?.wrongCode) return json({ error: 'CLIENT_REQUEST_NOT_FOUND: misleading message text', code: 'JOB_NOT_FOUND' }, 404);
        const job = state.jobs.get(id); return job ? json(job) : json({ error: 'Safe unknown fixture request', code: 'CLIENT_REQUEST_NOT_FOUND' }, 404);
      }
      const images = /^\/api\/design\/projects\/([^/]+)\/images(?:\/([^/]+))?$/.exec(url.pathname);
      const video = /^\/api\/projects\/([^/]+)\/(generations|voices)$/.exec(url.pathname);
      if (request.method === 'GET' && (images || video)) {
        const projectId = (images || video)[1], type = images ? 'image-generate' : video[2] === 'voices' ? 'voice' : 'video-generate';
        if (images?.[2]) return json({ id: images[2], src: state.candidateSrc, width: 400, height: 400 });
        return json({ provider: state.providers[type], jobs: [...state.jobs.values()].filter(job => job.projectId === projectId && job.type === type) });
      }
      if (request.method === 'POST') {
        const chunks = []; for await (const chunk of request) chunks.push(chunk);
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
        state.requests.push({ method: 'POST', path: url.pathname, body });
        if (url.pathname === '/api/jobs') {
          const plan = state.plans.shift() || {};
          let job = state.jobs.get(body.clientRequestId);
          if (!plan.unaccepted && !job) {
            state.generated++;
            const params = { ...body.params }; delete params.referenceImage; delete params.referenceImages;
            job = { id: `fixture-job-${state.generated}`, projectId: body.projectId, type: body.type, clientRequestId: body.clientRequestId,
              params, status: plan.status || state.status, execution: { epoch: 1, action: 'generate', state: 'queued' }, persistence: { pending: false },
              ...(plan.result ? { result: plan.result } : {}) };
            state.jobs.set(body.clientRequestId, job);
          }
          plan.started?.resolve(body); if (plan.gate) await plan.gate.promise;
          if (plan.drop) {
            // Chromium can transparently retry a stale keep-alive socket before headers.
            // Truncate an actual response after headers to exercise application uncertainty once.
            response.writeHead(202, { 'content-type': 'application/json', 'content-length': 10000 });
            response.flushHeaders(); response.write('{"id":'); setImmediate(() => response.destroy()); return;
          }
          if (plan.unaccepted) return json({ error: 'Fixture service unavailable; admission is unconfirmed', code: 'STORE_UNAVAILABLE' }, 503);
          return json(job, 202);
        }
        const cancel = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(url.pathname);
        if (cancel) { const job = [...state.jobs.values()].find(job => job.id === cancel[1]); if (job) job.status = 'cancelled'; return json(job || { status: 'cancelled' }); }
        return json({ error: 'Unexpected fixture mutation' }, 400);
      }
      return json({ error: 'Unexpected fixture route' }, 404);
    } catch (failure) { json({ error: failure.message }, 500); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ ...browserLaunchOptions(chromium), downloadsPath: join(directory, 'downloads') });
  page = await browser.newPage({ viewport: { width: 1100, height: 1000 } }); page.setDefaultTimeout(10000);
  page.on('pageerror', failure => errors.push({ message: failure.message, stack: failure.stack }));
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) consoleMessages.push(message.text()); });
  page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  page.on('request', request => network.push(request.url()));
  await page.addInitScript(({ denied, prefix }) => {
    const nativeSet = Storage.prototype.setItem, nativeFetch = window.fetch;
    window.generationTrace = [];
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith(prefix) && (denied || window.denyRequestStorage)) throw new DOMException('Fixture storage denied', 'QuotaExceededError');
      return nativeSet.call(this, key, value);
    };
    // Observation only: every request still crosses the real local HTTP socket.
    window.fetch = function(input, options) {
      let observation;
      if (input === '/api/jobs' && options?.method === 'POST') {
        observation = { body: JSON.parse(options.body), read: false,
          records: Object.keys(localStorage).filter(key => key.startsWith(prefix)).map(key => ({ key, ...JSON.parse(localStorage.getItem(key)) })) };
        window.generationTrace.push(observation);
      }
      return nativeFetch.call(this, input, options).then(response => {
        if (observation) {
          const text = response.text.bind(response);
          response.text = async () => { try { return await text(); } finally { observation.read = true; } };
        }
        return response;
      });
    };
  }, { denied: Boolean(options.denied), prefix });
  const f = { state, page, directory, evidence, url,
    gate() { const gate = Promise.withResolvers(); state.gates.add(gate); return gate; },
    done() { assert.deepEqual(errors, []); assert.ok(network.every(u => u.startsWith(`${url}/`) || u.startsWith('data:') || u.startsWith('blob:')), 'No remote/provider HTTP calls');
      assert.equal(state.requests.some(r => /\/recover$/.test(r.path)), false, 'F24 exposes no F25 recovery route'); passed = true; } };
  await page.goto(url); await ready(f); return f;
}

for (const family of families) {
  test(`${family.type}: persist before POST, double click/lost response, explicit lookup and reload use one original job`, { timeout: 60000 }, async t => {
    const f = await fixture(t), p = panel(f, family);
    assert.equal(lookups(f).length, 0, 'An empty panel must not perform ID lookups');
    await p.getByLabel(family.text, { exact: true }).fill(`Original ${family.type}`);
    const gate = f.gate(), started = Promise.withResolvers(); f.state.plans.push({ gate, started, drop: true });
    await submit(p); const body = await started.promise;
    assert.match(body.clientRequestId, /^[0-9a-f]{8}-[0-9a-f-]{27}$/);
    const observed = await f.page.evaluate(() => window.generationTrace);
    assert.equal(observed.length, 1); const record = observed[0].records.find(r => r.type === body.type);
    assert.equal(record.clientRequestId, body.clientRequestId); assert.equal(record.pending, true); assert.equal(record.acknowledged, false);
    assert.equal(record.serviceTarget, f.url); assert.equal(record.projectId, 'overlap-a'); assert.equal(record.projectDomain, family.domain);
    assert.equal(record.key.includes(encodeURIComponent(f.url)), true);
    assert.deepEqual(Object.keys(record).sort(), ['key', 'version', 'serviceTarget', 'projectDomain', 'projectId', 'type', 'clientRequestId', 'createdAt', 'updatedAt', 'pending', 'acknowledged', 'jobId'].sort());
    assert.equal(posts(f).length, 1); gate.resolve();
    await p.getByRole('alert').filter({ hasText: '已保留原请求编号' }).waitFor(); await idle(p);
    await p.getByLabel(family.text, { exact: true }).fill('Edited after response loss'); await submit(p);
    assert.equal(posts(f).length, 1); assert.equal(await p.locator('button[type=submit]').isDisabled(), true);
    f.state.providers[family.type] = { ...f.state.providers[family.type], available: false, model: 'changed-model', detail: 'Provider unavailable' };
    await p.getByRole('button', { name: family.refresh, exact: true }).click();
    await p.getByRole('button', { name: '查询原请求', exact: true }).click();
    await p.locator(`[${family.attr}="fixture-job-1"]`).waitFor(); await idle(p);
    assert.equal(posts(f).length, 1); assert.equal(lookups(f, body.clientRequestId).length, 1);
    assert.equal((await stored(f))[0].acknowledged, true);
    await f.page.reload(); await ready(f);
    await panel(f, family).locator(`[${family.attr}="fixture-job-1"]`).waitFor();
    assert.equal(lookups(f, body.clientRequestId).length, 2);
    assert.equal(posts(f).length, 1); assert.equal(f.state.generated, 1);
    assert.equal((await f.page.evaluate(() => window.generationUI.read())).adoptions.length, 0); f.done();
  });

  test(`${family.type}: unknown lookup permits only an explicit frozen same-ID replay, terminal new generation gets a new ID`, { timeout: 60000 }, async t => {
    const providers = family.type === 'image-generate' ? { [family.type]: editProvider } : family.type === 'video-generate' ? { [family.type]: firstFrameProvider } : {};
    const f = await fixture(t, { providers }), p = panel(f, family);
    await p.getByLabel(family.text, { exact: true }).fill('Original immutable request');
    let originalReference;
    if (family.type === 'image-generate') {
      await p.getByRole('button', { name: '添加所选图片', exact: true }).click();
      await p.getByRole('button', { name: '添加所选图片', exact: true }).click(); originalReference = [pixel, pixel];
    } else if (family.type === 'video-generate') {
      await p.getByLabel('选择视频首帧文件', { exact: true }).setInputFiles(file(pixel, 'private-first-frame.png')); await idle(p); originalReference = pixel;
      await p.getByLabel('视频生成时长', { exact: true }).selectOption('10');
    } else { await p.getByLabel('云端配音语速', { exact: true }).fill('1.2'); }
    f.state.plans.push({ unaccepted: true }); await submit(p);
    await p.getByRole('alert').filter({ hasText: '已保留原请求编号' }).waitFor(); await idle(p);
    const first = posts(f)[0].body, record = (await stored(f)).find(r => r.type === family.type);
    assert.equal(record.pending, true); assert.equal(record.clientRequestId, first.clientRequestId);
    assert.equal(JSON.stringify(record).includes('data:image'), false); assert.equal('params' in record, false); assert.equal('body' in record, false);
    if (family.type === 'image-generate') { assert.deepEqual(first.params.referenceImages, originalReference); assert.equal('size' in first.params, false); }
    if (family.type === 'video-generate') { assert.equal(first.params.referenceImage, originalReference); assert.equal(first.params.resolution, '1080p'); assert.equal('size' in first.params, false); }
    await p.getByLabel(family.text, { exact: true }).fill('Edited request must not replace original');
    if (family.type === 'image-generate') await p.getByRole('button', { name: '移除参考图 2', exact: true }).click();
    if (family.type === 'video-generate') await p.getByLabel('视频生成分辨率', { exact: true }).selectOption('720p');
    if (family.type === 'voice') await p.getByLabel('云端配音语速', { exact: true }).fill('2');
    f.state.providers[family.type] = { ...f.state.providers[family.type], model: 'changed-settings-model' };
    await p.getByRole('button', { name: family.refresh, exact: true }).click(); await submit(p);
    assert.equal(posts(f).length, 1); assert.equal(await p.getByRole('button', { name: '重试原请求', exact: true }).count(), 0);
    f.state.lookupPlans.push({ failure: true });
    await p.getByRole('button', { name: '查询原请求', exact: true }).click();
    await p.getByRole('alert').filter({ hasText: '暂时无法查询原请求' }).waitFor(); await idle(p);
    assert.equal((await stored(f)).find(r => r.type === family.type).clientRequestId, first.clientRequestId);
    await p.getByRole('button', { name: '查询原请求', exact: true }).click();
    const retry = p.getByRole('button', { name: '重试原请求', exact: true }); await retry.waitFor();
    f.state.plans.push({ status: 'failed' });
    await retry.evaluate(button => { button.click(); button.click(); });
    await p.locator(`[${family.attr}="fixture-job-1"]`).waitFor(); await idle(p);
    assert.equal(posts(f).length, 2); assert.deepEqual(posts(f)[1].body, first, 'Resend uses frozen original params/reference bytes under the same ID');
    assert.equal(lookups(f, first.clientRequestId).length, 3, 'Explicit retry rechecks the original ID before POST');
    assert.equal(await retry.count(), 0);
    f.state.plans.push({ status: 'completed' }); await submit(p);
    await p.locator(`[${family.attr}="fixture-job-2"]`).waitFor(); await idle(p);
    const fresh = posts(f)[2].body; assert.notEqual(fresh.clientRequestId, first.clientRequestId);
    assert.notDeepEqual(fresh.params, first.params); assert.equal(fresh.params.prompt || fresh.params.text, 'Edited request must not replace original');
    assert.equal((await stored(f)).find(r => r.type === family.type).clientRequestId, fresh.clientRequestId);
    assert.equal(f.state.generated, 2); f.done();
  });
}

test('all panels: denied storage sends zero POSTs and reports an actionable error', { timeout: 60000 }, async t => {
  const f = await fixture(t, { denied: true });
  for (const family of families) {
    const p = panel(f, family); await p.getByLabel(family.text, { exact: true }).fill('Must not send'); await submit(p);
    await p.getByRole('alert').filter({ hasText: '请允许此站点使用本地存储' }).waitFor();
  }
  assert.equal(posts(f).length, 0); assert.equal((await stored(f)).length, 0); f.done();
});

test('all panels: refresh loses original body, retains unknown IDs and lookup despite changed drafts/settings', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  for (const family of families) {
    const p = panel(f, family); await p.getByLabel(family.text, { exact: true }).fill(`Uncertain ${family.type}`);
    f.state.plans.push({ unaccepted: true }); await submit(p); await p.getByRole('alert').filter({ hasText: '已保留原请求编号' }).waitFor();
  }
  const before = await stored(f); assert.equal(before.length, 3); assert.equal(new Set(before.map(r => r.key)).size, 3);
  assert.equal(new Set(before.map(r => r.clientRequestId)).size, 3);
  await f.page.reload(); await ready(f);
  for (const family of families) {
    const p = panel(f, family); await p.getByRole('status').filter({ hasText: '本次打开已没有原始输入' }).waitFor(); await idle(p);
    assert.equal(await p.getByRole('button', { name: '重试原请求', exact: true }).count(), 0);
    await p.getByLabel(family.text, { exact: true }).fill('New form cannot use reserved ID'); await submit(p);
    assert.equal(await p.locator('button[type=submit]').isDisabled(), true);
  }
  assert.equal(posts(f).length, 3); assert.deepEqual((await stored(f)).map(r => r.clientRequestId).sort(), before.map(r => r.clientRequestId).sort());
  assert.equal(lookups(f).length, 3);
  await f.page.evaluate(() => window.dispatchEvent(new Event('online')));
  for (const family of families) await idle(panel(f, family));
  assert.equal(lookups(f).length, 6); assert.equal(posts(f).length, 3); f.done();
});

test('all panels: late submission and lookup responses stay with their project after unmount or project change', { timeout: 90000 }, async t => {
  const f = await fixture(t);
  const original = [];
  for (const family of families) {
    const p = panel(f, family); await p.getByLabel(family.text, { exact: true }).fill(`Owned ${family.type}`);
    const gate = f.gate(), started = Promise.withResolvers(); f.state.plans.push({ gate, started });
    await submit(p); const body = await started.promise; original.push({ family, body });
    await f.page.evaluate(type => window.generationUI.setOpen(type, false), family.type);
    await p.waitFor({ state: 'detached' }); gate.resolve();
  }
  await f.page.evaluate(() => window.generationUI.setProjectId('overlap-b'));
  for (const family of families) await f.page.evaluate(type => window.generationUI.setOpen(type, true), family.type);
  await ready(f);
  for (const family of families) assert.equal(await panel(f, family).locator(`[${family.attr}]`).count(), 0);
  assert.deepEqual(await f.page.evaluate(() => window.generationUI.read().notices), [], 'Unmounted requests must not notify another project');
  assert.equal((await stored(f)).every(record => record.projectId === 'overlap-a'), true);
  const gates = original.map(() => f.gate());
  for (const gate of gates) f.state.lookupPlans.push({ gate });
  await f.page.evaluate(() => window.generationUI.setProjectId('overlap-a'));
  await f.page.waitForFunction(() => document.querySelectorAll('.generation-request[data-client-request-id]').length === 3);
  await f.page.evaluate(() => window.generationUI.setProjectId('overlap-b'));
  for (const gate of gates) gate.resolve();
  await ready(f);
  for (const family of families) assert.equal(await panel(f, family).locator(`[${family.attr}]`).count(), 0);
  assert.equal(await f.page.locator('[data-client-request-id]').count(), 0);
  for (const family of families) {
    const p = panel(f, family); await p.getByLabel(family.text, { exact: true }).fill(`Independent ${family.type}`); await submit(p);
    await p.locator(`[${family.attr}]`).waitFor(); await idle(p);
  }
  const records = await stored(f); assert.equal(records.length, 6);
  assert.equal(records.filter(record => record.projectId === 'overlap-a').length, 3);
  assert.equal(records.filter(record => record.projectId === 'overlap-b').length, 3);
  assert.equal(new Set(records.map(record => record.clientRequestId)).size, 6);
  assert.equal(posts(f).length, 6); f.done();
});

test('api preserves HTTP codes/status and structured transport uncertainty without message parsing', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  const failures = await f.page.evaluate(async () => {
    const result = [];
    for (const suffix of ['', '/malformed', '/transport', '/truncated']) {
      try { await window.generationUI.api('/test-error' + suffix); }
      catch (error) { result.push({ code: error.code, status: error.status ?? null, uncertain: error.uncertain === true, message: error.message }); }
    }
    return result;
  });
  assert.equal(failures.length, 4);
  assert.deepEqual(failures.map(({ code, status, uncertain }) => ({ code, status, uncertain })), [
    { code: 'CLIENT_REQUEST_CONFLICT', status: 409, uncertain: false },
    { code: 'INVALID_RESPONSE', status: 503, uncertain: true },
    { code: 'TRANSPORT_UNCERTAIN', status: null, uncertain: true },
    { code: 'TRANSPORT_UNCERTAIN', status: 202, uncertain: true },
  ]);
  assert.equal(failures[0].message, 'Safe fixture failure'); f.done();
});

test('all panels: lookup certainty uses HTTP status and code, and explicit replay rechecks a late accepted original job', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  for (const family of families) {
    const p = panel(f, family); await p.getByLabel(family.text, { exact: true }).fill('Original intent awaiting reconciliation');
    f.state.plans.push({ unaccepted: true }); await submit(p); await p.getByRole('alert').filter({ hasText: '已保留原请求编号' }).waitFor(); await idle(p);
    const original = posts(f, family.type)[0].body;
    f.state.lookupPlans.push({ wrongCode: true }); await p.getByRole('button', { name: '查询原请求', exact: true }).click();
    await p.getByRole('alert').filter({ hasText: '暂时无法查询原请求' }).waitFor(); await idle(p);
    assert.equal(await p.getByRole('button', { name: '重试原请求', exact: true }).count(), 0, 'An error mentioning the unknown code is not proof of an unknown ID');
    await p.getByRole('button', { name: '查询原请求', exact: true }).click();
    await p.getByRole('button', { name: '重试原请求', exact: true }).waitFor();
    // Represents an admission that became visible after the earlier 404.
    f.state.jobs.set(original.clientRequestId, { id: `late-${family.type}`, projectId: original.projectId, type: family.type,
      clientRequestId: original.clientRequestId, params: original.params, status: 'failed' });
    await p.getByRole('button', { name: '重试原请求', exact: true }).click();
    await p.locator(`[${family.attr}="late-${family.type}"]`).waitFor(); await idle(p);
    assert.equal(posts(f, family.type).length, 1, 'The retry lookup found the original job and must not send another POST');
    assert.equal((await stored(f)).find(r => r.type === family.type).clientRequestId, original.clientRequestId);
  }
  assert.equal(posts(f).length, 3); assert.equal(lookups(f).length, 9); f.done();
});

test('all panels: delayed old acknowledgement cannot replace a newer pending record after reopening the same project', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  for (const family of families) {
    let p = panel(f, family); await p.getByLabel(family.text, { exact: true }).fill(`Old ${family.type}`);
    const oldGate = f.gate(), oldStarted = Promise.withResolvers(); f.state.plans.push({ gate: oldGate, started: oldStarted });
    await submit(p); const oldBody = await oldStarted.promise;
    await f.page.evaluate(type => window.generationUI.setOpen(type, false), family.type); await p.waitFor({ state: 'detached' });
    await f.page.evaluate(type => window.generationUI.setOpen(type, true), family.type); p = panel(f, family);
    await p.locator(`[${family.attr}]`).waitFor(); await idle(p);
    await p.getByLabel(family.text, { exact: true }).fill(`New ${family.type}`);
    const freshGate = f.gate(), freshStarted = Promise.withResolvers(); f.state.plans.push({ gate: freshGate, started: freshStarted });
    await submit(p); const freshBody = await freshStarted.promise; assert.notEqual(freshBody.clientRequestId, oldBody.clientRequestId);
    oldGate.resolve();
    await f.page.waitForFunction(id => window.generationTrace.some(r => r.body.clientRequestId === id && r.read), oldBody.clientRequestId);
    const durable = (await stored(f)).find(r => r.type === family.type);
    assert.equal(durable.clientRequestId, freshBody.clientRequestId, 'A late acknowledgement must not replace the newer unresolved ID');
    assert.equal(durable.pending, true);
    freshGate.resolve(); await idle(p);
  }
  assert.equal(posts(f).length, 6); assert.equal((await stored(f)).length, 3); f.done();
});

test('all panels: an actual fetch timeout retains the original IDs across reload while submission responses are still delayed', { timeout: 60000 }, async t => {
  const f = await fixture(t), gates = [];
  await f.page.evaluate(() => {
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = value => timeout.call(AbortSignal, value === 20000 ? 100 : value);
  });
  for (const family of families) {
    const p = panel(f, family); await p.getByLabel(family.text, { exact: true }).fill(`Timeout ${family.type}`);
    const gate = f.gate(), started = Promise.withResolvers(); gates.push(gate); f.state.plans.push({ gate, started });
    await submit(p); await started.promise;
    await p.getByRole('alert').filter({ hasText: '已保留原请求编号' }).waitFor(); await idle(p);
  }
  const before = await stored(f); assert.equal(before.length, 3); assert.ok(before.every(r => r.pending));
  await f.page.reload(); await ready(f);
  for (const family of families) {
    const p = panel(f, family); await p.locator(`[${family.attr}]`).waitFor(); await idle(p);
  }
  assert.deepEqual((await stored(f)).map(r => r.clientRequestId).sort(), before.map(r => r.clientRequestId).sort());
  assert.ok((await stored(f)).every(r => r.acknowledged));
  assert.equal(lookups(f).length, 3); assert.equal(posts(f).length, 3); assert.equal(f.state.generated, 3);
  for (const gate of gates) gate.resolve(); f.done();
});

test('all panels: an acknowledged current job permits an explicit distinct request even with exactly the same payload', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  for (const family of families) {
    const p = panel(f, family); await p.getByLabel(family.text, { exact: true }).fill('Same payload is a new explicit intent');
    await submit(p); await p.locator(`[${family.attr}]`).waitFor(); await idle(p);
    await submit(p); await f.page.waitForFunction(attr => document.querySelectorAll(`[${attr}]`).length === 2, family.attr); await idle(p);
    const [first, second] = posts(f, family.type).map(r => r.body);
    assert.notEqual(first.clientRequestId, second.clientRequestId); assert.deepEqual(first.params, second.params);
    assert.equal(first.projectId, second.projectId);
  }
  assert.equal(posts(f).length, 6); assert.equal(f.state.generated, 6); assert.equal((await stored(f)).length, 3); f.done();
});

test('acknowledgement storage failure keeps the known original job visible and blocks a new request until lookup saves its mapping', { timeout: 60000 }, async t => {
  const f = await fixture(t), family = families[0], p = panel(f, family);
  await p.getByLabel(family.text, { exact: true }).fill('Known job with a local acknowledgement write fault');
  const gate = f.gate(), started = Promise.withResolvers(); f.state.plans.push({ gate, started });
  await submit(p); const body = await started.promise;
  await f.page.evaluate(() => { window.denyRequestStorage = true; }); gate.resolve();
  await p.getByRole('alert').filter({ hasText: '本地编号映射未能保存' }).waitFor(); await idle(p);
  await p.locator(`[${family.attr}="fixture-job-1"]`).waitFor();
  assert.equal((await stored(f))[0].clientRequestId, body.clientRequestId); assert.equal((await stored(f))[0].pending, true);
  await submit(p); assert.equal(posts(f).length, 1); assert.equal(await p.locator('button[type=submit]').isDisabled(), true);
  await f.page.evaluate(() => { window.denyRequestStorage = false; });
  await p.getByRole('button', { name: '查询原请求', exact: true }).click(); await idle(p);
  assert.equal((await stored(f))[0].acknowledged, true); assert.equal(posts(f).length, 1); f.done();
});

function wave() {
  const samples = 4000, bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; ++i) bytes.writeInt16LE(Math.round(Math.sin(i / 16000 * 440 * Math.PI * 2) * 4000), 44 + i * 2);
  return bytes;
}

test('completed candidates retain image reference/count/size, real media preview, explicit adoption, dirty drafts and cancellation', { timeout: 90000 }, async t => {
  const f = await fixture(t), images = panel(f, families[0]), video = panel(f, families[1]), voice = panel(f, families[2]);
  f.state.files.set('/fixture/candidate.png', { type: 'image/png', bytes: file(pixel, 'candidate.png').buffer });
  f.state.files.set('/fixture/candidate.wav', { type: 'audio/wav', bytes: wave() });
  const movie = await f.page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64;
    const context = canvas.getContext('2d'); context.fillStyle = '#3060d0'; context.fillRect(0, 0, 64, 64);
    const stream = canvas.captureStream(15), chunks = [], recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise(resolve => { recorder.onstop = resolve; }); recorder.start();
    let frame; const paint = () => { context.fillRect(0, 0, 64, 64); frame = requestAnimationFrame(paint); }; paint();
    // This bounded capture produces real browser media; it is not a request-state timing guess.
    await new Promise(resolve => setTimeout(resolve, 300)); recorder.stop(); await stopped; cancelAnimationFrame(frame); stream.getTracks().forEach(track => track.stop());
    return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
  });
  f.state.files.set('/fixture/candidate.webm', { type: 'video/webm', bytes: Buffer.from(movie) });
  await writeFile(join(f.directory, 'candidate.webm'), Buffer.from(movie));
  await writeFile(join(f.directory, 'candidate.wav'), wave());
  await images.getByLabel('图像生成方式', { exact: true }).selectOption('edit');
  await images.getByLabel('图像生成描述', { exact: true }).fill('Reference edit remains separate from image adoption');
  await images.getByLabel('图像候选数量', { exact: true }).selectOption('3'); await images.getByLabel('图像生成尺寸', { exact: true }).selectOption('1536x1024');
  f.state.plans.push({ status: 'completed', result: { candidates: ['one', 'two', 'three'].map(id => ({ id, path: '/fixture/candidate.png', width: 1, height: 1 })) } });
  await submit(images); await images.locator('[data-image-candidate="one"]').waitFor(); await idle(images);
  assert.deepEqual(posts(f, 'image-generate')[0].body.params, { prompt: 'Reference edit remains separate from image adoption', count: 3, size: '1536x1024', referenceImage: pixel });
  await video.getByLabel('视频生成描述', { exact: true }).fill('Video prompt remains in its draft');
  await video.getByLabel('视频生成时长', { exact: true }).selectOption('8'); await video.getByLabel('视频生成尺寸', { exact: true }).selectOption('720x1280');
  f.state.plans.push({ status: 'completed', result: { path: '/fixture/candidate.webm', width: 64, height: 64, duration: 0.3 } });
  await submit(video); await video.getByLabel('生成视频预览', { exact: true }).waitFor(); await idle(video);
  await voice.getByLabel('云端配音文本', { exact: true }).fill('Voice text remains in its draft');
  await voice.getByLabel('云端配音语言', { exact: true }).selectOption('zh-CN'); await voice.getByLabel('云端配音语速', { exact: true }).fill('1.3');
  f.state.plans.push({ status: 'completed', result: { path: '/fixture/candidate.wav', duration: 0.25, sampleRate: 16000, channels: 1 } });
  await submit(voice); await voice.getByLabel('云端配音试听', { exact: true }).waitFor(); await idle(voice);
  assert.deepEqual(posts(f, 'video-generate')[0].body.params, { prompt: 'Video prompt remains in its draft', seconds: 8, size: '720x1280' });
  assert.deepEqual(posts(f, 'voice')[0].body.params, { provider: 'fal', text: 'Voice text remains in its draft', language: 'zh-CN', voice: 'zf_xiaobei', speed: 1.3 });
  const untouched = await f.page.evaluate(() => window.generationUI.read());
  assert.deepEqual(untouched.uses, []); assert.deepEqual(untouched.imports, []); assert.deepEqual(untouched.adoptions, []);
  assert.equal(untouched.draft, 'retained timeline draft'); assert.equal(untouched.dirty, true);
  await images.getByRole('button', { name: '预览候选 1', exact: true }).click(); await images.getByLabel('候选预览', { exact: true }).waitFor();
  await f.page.waitForFunction(() => document.querySelector('[aria-label="生成视频预览"]')?.readyState >= 2 && document.querySelector('[aria-label="云端配音试听"]')?.readyState >= 2);
  const adoptVideo = video.getByRole('button', { name: '采纳为项目素材', exact: true }), adoptVoice = voice.getByRole('button', { name: '设为项目旁白', exact: true });
  assert.equal(await adoptVideo.isDisabled(), true); assert.equal(await adoptVoice.isDisabled(), true);
  await f.page.evaluate(() => window.generationUI.setEditable(false));
  await images.getByRole('button', { name: '替换所选图片', exact: true }).first().and(f.page.locator('button:disabled')).waitFor();
  await f.page.evaluate(() => window.generationUI.setEditable(true));
  await images.getByRole('button', { name: '替换所选图片', exact: true }).first().click(); await idle(images);
  const afterImage = await f.page.evaluate(() => window.generationUI.read()); assert.deepEqual(afterImage.selected, untouched.selected);
  assert.deepEqual(afterImage.uses, [{ projectId: 'overlap-a', id: 'one', layerId: 'picture' }]);
  await f.page.evaluate(() => window.generationUI.setDirty(false)); await adoptVideo.click(); await adoptVoice.click();
  await video.getByRole('button', { name: '已导入项目', exact: true }).waitFor(); await voice.getByRole('button', { name: '已设为项目旁白', exact: true }).waitFor();
  const adopted = await f.page.evaluate(() => window.generationUI.read()); assert.equal(adopted.imports.length, 1); assert.equal(adopted.adoptions.length, 1);
  assert.equal(adopted.draft, untouched.draft); assert.equal(await images.getByLabel('图像候选数量', { exact: true }).inputValue(), '3');
  assert.equal(await video.getByLabel('视频生成时长', { exact: true }).inputValue(), '8'); assert.equal(await voice.getByLabel('云端配音文本', { exact: true }).inputValue(), 'Voice text remains in its draft');
  for (const family of families) {
    const p = panel(f, family); await submit(p);
    const cancel = p.getByRole('button', { name: family.type === 'image-generate' ? '取消生成' : family.type === 'video-generate' ? '取消视频生成' : '取消云端配音', exact: true });
    await cancel.waitFor(); await cancel.click(); await cancel.waitFor({ state: 'detached' });
  }
  assert.equal(posts(f).length, 6); assert.equal(f.state.requests.filter(r => r.path.endsWith('/cancel')).length, 3); f.done();
});
