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

// First-party public HTTP contract fixtures. No generation/provider services or backend runtime.
const root = fileURLToPath(new URL('../', import.meta.url));
const fixtureRoot = process.env.EAC_RECOVERY_UI_TMP || join(tmpdir(), 'opencode', 'eac-generation-recovery-ui-fixtures-2026-12-12');
const evidenceRoot = process.env.EAC_RECOVERY_UI_EVIDENCE || join(fixtureRoot, 'evidence');
const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDVkAAAAASUVORK5CYII=';
const future = '2099-12-31T00:00:00.000Z';
const families = [
  { type: 'image-generate', label: '图像候选', text: '图像生成描述', refresh: '刷新候选', attr: 'data-image-job' },
  { type: 'video-generate', label: '视频生成候选', text: '视频生成描述', refresh: '刷新视频候选', attr: 'data-video-generation' },
  { type: 'voice', label: '云端配音候选', text: '云端配音文本', refresh: '刷新配音候选', attr: 'data-voice-generation' },
];
const imageProvider = { available: true, provider: 'compatible', model: 'fixture-images', edits: true, maxReferences: 1,
  requiresReference: false, counts: [1, 2, 3, 4], sizes: ['1024x1024', '1536x1024'] };
const videoProvider = { available: true, provider: 'compatible', model: 'fixture-videos', requiresReference: false, seconds: [4, 8, 12], sizes: ['1280x720', '720x1280'] };
const voiceProvider = { available: true, detail: 'Fixture Kokoro', languages: [{ id: 'en-US', name: '英语', voices: ['af_heart', 'af_bella'] }] };
const idFor = (type, projectId = 'original-project') => `${projectId}-${type}`;
function originalJob(type, patch = {}) {
  return { id: idFor(type), projectId: 'original-project', type, clientRequestId: `stable-${type}`, status: 'failed', progress: 0.4,
    params: type === 'voice' ? { provider: 'fal', text: 'Original narration', language: 'en-US', voice: 'af_heart', speed: 1 }
      : { prompt: 'Original effective intent', ...(type === 'image-generate' ? { count: 2, size: '1024x1024' } : { seconds: 4, size: '1280x720' }) },
    error: 'Current original failure', firstFailure: { message: 'First original failure', code: 'FIXTURE_FAILURE' },
    execution: { epoch: 1, action: 'generate', state: 'idle' }, persistence: { pending: false },
    recovery: { canResume: true, canRetrySave: true, reason: 'remote_interrupted', blockedReason: null, expiresAt: future }, ...patch };
}
const entry = `
import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import MotionImages from './ui/MotionImages.jsx';
import VideoGeneration from './ui/VideoGeneration.jsx';
import VoiceGeneration from './ui/VoiceGeneration.jsx';
import GenerationRecovery from './ui/GenerationRecovery.jsx';
import { createMotionComposition, createMotionLayer, replaceMotionImage } from './src/motion-composition.mjs';
const initialComposition = createMotionComposition();
initialComposition.layers = [{ ...createMotionLayer('image', initialComposition, 'picture'), name: '原稿.png', src: ${JSON.stringify(pixel)},
  start: 1, duration: 3, x: 42, keyframes: { opacity: [{ time: 0, value: 0, easing: 'linear' }, { time: 1, value: 1, easing: 'linear' }] } }];
function Fixture() {
  const [projectId, setProjectId] = useState('original-project');
  const [open, setOpen] = useState({ 'image-generate': true, 'video-generate': true, voice: true });
  const [dirty, setDirty] = useState(false), [busy, setBusy] = useState(false), [editable, setEditable] = useState(true);
  const [draft, setDraft] = useState('retained timeline draft'), [assets, setAssets] = useState([]), [voicePath, setVoicePath] = useState('');
  const [composition, setComposition] = useState(initialComposition);
  const undo = useRef([]), uses = useRef([]), imports = useRef([]), adoptions = useRef([]), notices = useRef([]), directJobs = useRef([]);
  const [probeJob, setProbeJob] = useState(null), [probeProject, setProbeProject] = useState('original-project');
  const project = { id: projectId, revision: 7, assets, voicePath }, selected = composition.layers[0];
  window.recoveryUI = { setProjectId, setDirty, setBusy, setEditable, setProbeJob, setProbeProject,
    setOpen: (type, value) => setOpen(previous => ({ ...previous, [type]: value })),
    undo: () => { const previous = undo.current.pop(); if (previous) setComposition(previous); },
    read: () => ({ projectId, dirty, draft, selected, composition, assets, voicePath, uses: uses.current, imports: imports.current,
      adoptions: adoptions.current, notices: notices.current, directJobs: directJobs.current }) };
  const notify = text => notices.current.push(text);
  return <main>
    <label>测试时间线草稿<input aria-label="测试时间线草稿" value={draft} onChange={event => { setDraft(event.target.value); setDirty(true); }} /></label>
    {open['image-generate'] && <MotionImages projectId={projectId} selected={selected} editable={editable} dirty={dirty} notify={notify}
      onUse={(candidate, layerId) => { if (!editable) return false; uses.current.push({ projectId, id: candidate.id, layerId });
        if (layerId) { undo.current.push(composition); setComposition(previous => replaceMotionImage(previous, layerId, candidate.src)); } return true; }} />}
    {open['video-generate'] && <VideoGeneration project={project} busy={busy} dirty={dirty} notify={notify}
      onImport={job => { if (dirty || busy) return; imports.current.push({ projectId, id: job.id }); setAssets(previous => [...previous, { path: job.result.path }]); }} />}
    {open.voice && <VoiceGeneration project={project} busy={busy} dirty={dirty} notify={notify}
      onAdopt={job => { if (dirty || busy) return; adoptions.current.push({ projectId, id: job.id }); setVoicePath(job.result.path); }} />}
    {probeJob && <aside aria-label="ownership probe"><GenerationRecovery job={probeJob} projectId={probeProject} type={probeJob.type}
      onJob={job => directJobs.current.push(job)} /></aside>}
  </main>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
`;
const panel = (f, family) => f.page.getByRole('region', { name: family.label, exact: true });
const article = (f, family) => panel(f, family).locator(`[${family.attr}="${idFor(family.type)}"]`);
const recovery = (f, family) => article(f, family).locator('.generation-recovery');
const recoverPosts = (f, type) => f.state.requests.filter(r => r.method === 'POST' && r.path.endsWith('/recover') && (!type || r.path.includes(encodeURIComponent(idFor(type)))));
const statusReads = (f, type) => f.state.requests.filter(r => r.method === 'GET' && r.path === `/api/jobs/${encodeURIComponent(idFor(type))}`);
const doubleClick = button => button.evaluate(element => { element.click(); element.click(); });
async function readFinished(control) { await control.page().waitForFunction(id => document.querySelector(`[data-recovery-job="${id}"]`)?.getAttribute('aria-busy') === 'false', await control.getAttribute('data-recovery-job')); }
async function ready(f) {
  for (const family of families) await article(f, family).waitFor();
  await f.page.waitForFunction(() => !!window.recoveryUI && !document.querySelector('[aria-label="图像生成方式"]').disabled
    && !document.querySelector('[aria-label="云端配音语言"]').disabled);
}
const copy = value => JSON.parse(JSON.stringify(value));
async function fixture(t, options = {}) {
  await mkdir(fixtureRoot, { recursive: true }); const directory = await mkdtemp(join(fixtureRoot, 'recovery-ui-'));
  const evidence = join(evidenceRoot, basename(directory)); await mkdir(evidence, { recursive: true });
  const state = { providers: { 'image-generate': imageProvider, 'video-generate': videoProvider, voice: voiceProvider, ...options.providers },
    jobs: new Map(families.map(f => { const job = originalJob(f.type, options.jobPatches?.[f.type]); return [job.id, job]; })),
    requests: [], recoverPlans: new Map(), readPlans: new Map(), listPlans: [], gates: new Set(), files: new Map(), candidateSrc: pixel, executions: 0 };
  const errors = [], consoleMessages = [], failedRequests = [], network = [];
  let browser, server, page, passed = false;
  t.after(async () => {
    for (const gate of state.gates) gate.resolve();
    try {
      if (!passed && page && !page.isClosed()) await page.screenshot({ path: join(evidence, 'failure.png'), fullPage: true });
      await writeFile(join(evidence, 'receipt.json'), JSON.stringify({ passed, directory, node: process.version, executable: process.execPath,
        browser: browser?.version(), errors, consoleMessages, failedRequests, network, requests: state.requests,
        executions: state.executions, jobs: [...state.jobs.values()],
        media: page && !page.isClosed() ? await page.locator('audio,video').evaluateAll(nodes => nodes.map(n => ({ tag: n.tagName,
          readyState: n.readyState, networkState: n.networkState, error: n.error?.message, src: n.currentSrc }))).catch(() => []) : [] }, null, 2));
    } finally {
      await browser?.close();
      if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
      if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      else console.error(`Retained recovery UI failure: ${directory}; evidence: ${evidence}`);
    }
  });
  await build({ stdin: { contents: entry, loader: 'jsx', resolveDir: root, sourcefile: 'generation-recovery-fixture.jsx' }, bundle: true,
    format: 'esm', outfile: join(directory, 'app.js'), define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent' });
  const script = await readFile(join(directory, 'app.js'));
  server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const json = (value, status = 200) => { if (response.destroyed) return; response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    try {
      if (url.pathname === '/app.js') { response.writeHead(200, { 'content-type': 'text/javascript' }); response.end(script); return; }
      if (url.pathname === '/') { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><meta charset="utf-8"><style>body{font:14px sans-serif;margin:12px}label{display:block}textarea{width:400px}figure img{width:80px}button{margin:4px}video{width:200px}</style><div id="root"></div><script type="module" src="/app.js"></script>'); return; }
      if (url.pathname === '/barrier') return json({ ok: true });
      if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
      if (url.pathname === '/api/files') {
        const media = state.files.get(url.searchParams.get('path')); if (!media) return json({ error: 'Fixture media missing' }, 404);
        const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || '');
        const start = range ? Number(range[1]) : 0, end = range?.[2] ? Math.min(Number(range[2]), media.bytes.length - 1) : media.bytes.length - 1;
        response.writeHead(range ? 206 : 200, { 'content-type': media.type, 'accept-ranges': 'bytes', 'content-length': end - start + 1,
          ...(range ? { 'content-range': `bytes ${start}-${end}/${media.bytes.length}` } : {}) });
        response.end(media.bytes.subarray(start, end + 1)); return;
      }
      const status = /^\/api\/jobs\/([^/]+)$/.exec(url.pathname);
      if (request.method === 'GET' && status) {
        const id = decodeURIComponent(status[1]); state.requests.push({ method: 'GET', path: url.pathname });
        const plan = state.readPlans.get(id)?.shift(); plan?.started?.resolve(id); if (plan?.gate) await plan.gate.promise;
        if (plan?.error) return json({ error: plan.message || 'Must not display provider diagnostics', code: plan.error }, plan.status || 503);
        if (plan?.update) state.jobs.set(id, copy(plan.update));
        return state.jobs.has(id) ? json(plan?.response || state.jobs.get(id)) : json({ error: 'Unknown job', code: 'JOB_NOT_FOUND' }, 404);
      }
      if (request.method === 'GET' && url.pathname === '/api/jobs') {
        state.requests.push({ method: 'GET', path: url.pathname, clientRequestId: url.searchParams.get('clientRequestId') });
        const job = [...state.jobs.values()].find(job => job.clientRequestId === url.searchParams.get('clientRequestId'));
        return job ? json(job) : json({ error: 'Unknown request', code: 'CLIENT_REQUEST_NOT_FOUND' }, 404);
      }
      const images = /^\/api\/design\/projects\/([^/]+)\/images(?:\/([^/]+))?$/.exec(url.pathname);
      const video = /^\/api\/projects\/([^/]+)\/(generations|voices)$/.exec(url.pathname);
      if (request.method === 'GET' && (images || video)) {
        const projectId = (images || video)[1], type = images ? 'image-generate' : video[2] === 'voices' ? 'voice' : 'video-generate';
        if (images?.[2]) { state.requests.push({ method: 'GET', path: url.pathname }); return json({ id: images[2], src: state.candidateSrc, width: 32, height: 32 }); }
        const snapshot = copy([...state.jobs.values()].filter(job => job.projectId === projectId && job.type === type));
        const index = state.listPlans.findIndex(plan => plan.type === type), plan = index >= 0 ? state.listPlans.splice(index, 1)[0] : null;
        plan?.started?.resolve(); if (plan?.gate) await plan.gate.promise;
        return json({ provider: state.providers[type], jobs: snapshot });
      }
      if (request.method === 'POST') {
        const chunks = []; for await (const chunk of request) chunks.push(chunk); const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
        state.requests.push({ method: 'POST', path: url.pathname, body });
        const match = /^\/api\/jobs\/([^/]+)\/recover$/.exec(url.pathname);
        if (match) {
          const id = decodeURIComponent(match[1]), plan = state.recoverPlans.get(id)?.shift() || {}, job = state.jobs.get(id);
          plan.started?.resolve(body); if (plan.beforeGate) await plan.beforeGate.promise;
          if (plan.error) return json({ error: plan.message || 'Private fixture provider body must not be displayed', code: plan.error }, plan.status || 409);
          if (!job) return json({ error: 'Unknown job', code: 'JOB_NOT_FOUND' }, 404);
          assert.deepEqual(Object.keys(body), ['action']); assert.ok(['resume', 'retry_save'].includes(body.action));
          const next = { ...job, status: plan.completed ? 'completed' : plan.queued ? 'queued' : 'running', progress: plan.completed ? 1 : plan.queued ? job.progress : 0.5,
            error: plan.nextError || null, execution: { epoch: job.execution.epoch + 1, action: body.action, state: plan.completed || plan.queued ? 'idle' : 'active' },
            recovery: { ...job.recovery, canResume: false, canRetrySave: false }, ...(plan.result ? { result: plan.result } : {}) };
          state.jobs.set(id, next); state.executions++; plan.accepted?.resolve(copy(next)); if (plan.gate) await plan.gate.promise;
          if (plan.drop) { response.writeHead(202, { 'content-type': 'application/json', 'content-length': 10000 }); response.flushHeaders(); response.write('{"id":'); setImmediate(() => response.destroy()); return; }
          return json(plan.response || next, 202);
        }
        const cancel = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(url.pathname);
        if (cancel) { const job = state.jobs.get(decodeURIComponent(cancel[1])); if (job) { job.status = 'cancelled'; job.execution.state = 'idle'; } return json(job); }
        // There is deliberately no generation route implementation in recovery tests.
        return json({ error: 'Recovery must never POST new generation', code: 'INVALID_ARGS' }, 400);
      }
      return json({ error: 'Unexpected fixture route' }, 404);
    } catch (failure) { json({ error: failure.message, code: 'FIXTURE_FAILURE' }, 500); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ ...browserLaunchOptions(chromium), downloadsPath: join(directory, 'downloads') });
  page = await browser.newPage({ viewport: { width: 1100, height: 1000 } }); page.setDefaultTimeout(10000);
  page.on('pageerror', failure => errors.push({ message: failure.message, stack: failure.stack }));
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) consoleMessages.push(message.text()); });
  page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText }));
  page.on('request', request => network.push(request.url()));
  const f = { state, page, directory, evidence, url,
    gate() { const gate = Promise.withResolvers(); state.gates.add(gate); return gate; },
    plan(family, plan) { const id = idFor(family.type), plans = state.recoverPlans.get(id) || []; plans.push(plan); state.recoverPlans.set(id, plans); },
    readPlan(family, plan) { const id = idFor(family.type), plans = state.readPlans.get(id) || []; plans.push(plan); state.readPlans.set(id, plans); },
    done() { assert.deepEqual(errors, []); assert.equal(state.requests.some(r => r.method === 'POST' && r.path === '/api/jobs'), false, 'No paid/new-generation submission from recovery');
      assert.ok(network.every(u => u.startsWith(`${url}/`) || u.startsWith('data:') || u.startsWith('blob:')), 'No provider/cloud calls'); passed = true; } };
  await page.goto(url); await ready(f); return f;
}

for (const family of families) {
  test(`${family.type}: capability actions use only the original job/action, lock double clicks and reconcile a truncated response by GET`, { timeout: 60000 }, async t => {
    const f = await fixture(t), p = panel(f, family), control = recovery(f, family);
    await p.getByLabel(family.text, { exact: true }).fill('Edited form is not a recovery payload');
    const gate = f.gate(), accepted = Promise.withResolvers(); f.plan(family, { gate, accepted, drop: true });
    await doubleClick(control.getByRole('button', { name: '查询原远端任务', exact: true })); const known = await accepted.promise;
    assert.equal(known.id, idFor(family.type)); assert.equal(known.execution.epoch, 2); assert.equal(known.execution.action, 'resume');
    assert.equal(recoverPosts(f, family.type).length, 1); assert.deepEqual(recoverPosts(f, family.type)[0].body, { action: 'resume' });
    await p.getByLabel(family.text, { exact: true }).fill('Live form change during original recovery');
    gate.resolve();
    await control.getByRole('alert').filter({ hasText: '本次操作' }).waitFor();
    await control.getByRole('status').filter({ hasText: '第 2 次执行' }).waitFor(); await readFinished(control);
    assert.ok(statusReads(f, family.type).length >= 1); assert.equal(recoverPosts(f, family.type).length, 1);
    await control.getByRole('alert').filter({ hasText: '首次失败：First original failure' }).waitFor();
    assert.equal(await p.getByLabel(family.text, { exact: true }).inputValue(), 'Live form change during original recovery');
    const current = f.state.jobs.get(known.id);
    f.state.jobs.set(known.id, { ...current, status: 'failed', error: 'Current recovery failure', execution: { ...current.execution, state: 'idle' },
      recovery: { ...current.recovery, canRetrySave: true, canResume: false, reason: 'save_failed' } });
    await control.getByRole('button', { name: '查询原任务状态', exact: true }).click();
    await article(f, family).getByRole('alert').filter({ hasText: 'Current recovery failure' }).waitFor(); await readFinished(control);
    await control.getByRole('alert').filter({ hasText: '首次失败：First original failure' }).waitFor();
    const secondGate = f.gate(), secondAccepted = Promise.withResolvers(); f.plan(family, { gate: secondGate, accepted: secondAccepted });
    await doubleClick(control.getByRole('button', { name: '重新保存原结果', exact: true })); const saving = await secondAccepted.promise;
    assert.equal(saving.id, known.id); assert.equal(saving.execution.epoch, 3); assert.equal(saving.execution.action, 'retry_save');
    secondGate.resolve(); await control.getByRole('status').filter({ hasText: '第 3 次执行' }).waitFor();
    assert.deepEqual(recoverPosts(f, family.type).map(r => r.body), [{ action: 'resume' }, { action: 'retry_save' }]);
    const ui = await f.page.evaluate(() => window.recoveryUI.read()); assert.deepEqual(ui.uses, []); assert.deepEqual(ui.imports, []); assert.deepEqual(ui.adoptions, []);
    assert.equal(ui.draft, 'retained timeline draft'); f.done();
  });
}

test('all panels: capability absence/false, expiration and halted persistence never manufacture actions from status', { timeout: 60000 }, async t => {
  const patches = {
    'image-generate': { recovery: { canResume: false, canRetrySave: false, reason: 'submission_unknown', blockedReason: null, expiresAt: future } },
    'video-generate': { recovery: { canResume: true, canRetrySave: true, reason: 'expired', blockedReason: null, expiresAt: '2020-01-01T00:00:00.000Z' } },
    voice: { recovery: { canResume: true, canRetrySave: true, reason: 'persistence_pending', blockedReason: null, expiresAt: future },
      execution: { epoch: 1, action: 'generate', state: 'halted' }, persistence: { pending: true } },
  };
  const f = await fixture(t, { jobPatches: patches });
  assert.equal(await recovery(f, families[0]).getByRole('button', { name: '查询原远端任务', exact: true }).count(), 0);
  assert.equal(await recovery(f, families[0]).getByRole('button', { name: '重新保存原结果', exact: true }).count(), 0);
  for (const family of families.slice(1)) for (const name of ['查询原远端任务', '重新保存原结果']) assert.equal(await recovery(f, family).getByRole('button', { name, exact: true }).isDisabled(), true);
  for (const family of families) {
    await recovery(f, family).getByRole('button', { name: '查询原任务状态', exact: true }).click(); await readFinished(recovery(f, family));
  }
  assert.equal(recoverPosts(f).length, 0);
  for (const family of families) {
    const job = f.state.jobs.get(idFor(family.type)); f.state.jobs.set(job.id, { ...job, recovery: undefined });
    await panel(f, family).getByRole('button', { name: family.refresh, exact: true }).click();
  }
  assert.equal(recoverPosts(f).length, 0);
  f.done();
});

test('all panels: provider unavailable and original credential mismatch keep read-only status and server-authorized local saving', { timeout: 60000 }, async t => {
  const providers = Object.fromEntries(families.map(f => [f.type, { ...({ 'image-generate': imageProvider, 'video-generate': videoProvider, voice: voiceProvider }[f.type]), available: false, detail: 'Current provider unavailable' }]));
  const patches = Object.fromEntries(families.map(f => [f.type, { recovery: { canResume: true, canRetrySave: true, reason: 'local_output_available', blockedReason: 'generation_credential_mismatch', expiresAt: future } }]));
  const f = await fixture(t, { providers, jobPatches: patches });
  for (const family of families) {
    const control = recovery(f, family);
    assert.equal(await control.getByRole('button', { name: '查询原远端任务', exact: true }).isDisabled(), true);
    assert.equal(await control.getByRole('button', { name: '重新保存原结果', exact: true }).isEnabled(), true);
    await control.getByRole('status').filter({ hasText: '当前凭据或服务地址与原任务不匹配' }).waitFor();
    await control.getByRole('button', { name: '查询原任务状态', exact: true }).click(); await readFinished(control);
    await doubleClick(control.getByRole('button', { name: '重新保存原结果', exact: true }));
    await control.getByRole('status').filter({ hasText: '第 2 次执行' }).waitFor();
    assert.deepEqual(recoverPosts(f, family.type).map(r => r.body), [{ action: 'retry_save' }]);
  }
  f.done();
});

test('all panels: dirty drafts remain intact during recovery, busy controls and stale ownership block mutations', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  await f.page.evaluate(() => window.recoveryUI.setDirty(true));
  for (const family of families) {
    const control = recovery(f, family);
    for (const name of ['查询原远端任务', '重新保存原结果']) assert.equal(await control.getByRole('button', { name, exact: true }).isEnabled(), true);
    await control.getByRole('button', { name: '查询原任务状态', exact: true }).click(); await readFinished(control);
    await control.getByRole('button', { name: '查询原远端任务', exact: true }).click();
    await control.getByRole('status').filter({ hasText: '第 2 次执行' }).waitFor();
  }
  assert.equal((await f.page.evaluate(() => window.recoveryUI.read())).draft, 'retained timeline draft');
  for (const family of families) f.state.jobs.set(idFor(family.type), originalJob(family.type, { execution: { epoch: 2, action: 'resume', state: 'idle' } }));
  for (const family of families) {
    const control = recovery(f, family);
    await control.getByRole('button', { name: '查询原任务状态', exact: true }).click();
    await control.getByRole('button', { name: '查询原远端任务', exact: true }).waitFor();
  }
  await f.page.evaluate(() => { window.recoveryUI.setDirty(false); window.recoveryUI.setBusy(true); window.recoveryUI.setEditable(false); });
  for (const family of families) await recovery(f, family).getByRole('button', { name: '查询原远端任务', exact: true }).and(f.page.locator('button:disabled')).waitFor();
  await f.page.evaluate(job => { window.recoveryUI.setProbeJob(job); window.recoveryUI.setProbeProject('another-project'); }, originalJob('voice'));
  const probe = f.page.getByLabel('ownership probe', { exact: true });
  for (const name of ['查询原远端任务', '重新保存原结果', '查询原任务状态']) assert.equal(await probe.getByRole('button', { name, exact: true }).isDisabled(), true);
  assert.equal(recoverPosts(f).length, 3);
  assert.deepEqual(recoverPosts(f).map(r => r.body), [{ action: 'resume' }, { action: 'resume' }, { action: 'resume' }]); f.done();
});

test('all panels: queued idle recovery keeps polling the original job status without another recovery POST', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  for (const family of families) {
    const control = recovery(f, family), recoveryGate = f.gate(), accepted = Promise.withResolvers();
    f.plan(family, { gate: recoveryGate, accepted, queued: true, drop: true });
    const statusGate = f.gate(), statusStarted = Promise.withResolvers();
    f.readPlan(family, { gate: statusGate, started: statusStarted });
    await control.getByRole('button', { name: '查询原远端任务', exact: true }).click();
    const queuedJob = await accepted.promise;
    assert.equal(queuedJob.status, 'queued'); assert.equal(queuedJob.execution.state, 'idle');
    const finalJob = { ...queuedJob, status: 'failed', error: 'Queued recovery ended', execution: { ...queuedJob.execution, state: 'idle' } };
    const finalGate = f.gate(), finalStarted = Promise.withResolvers();
    f.readPlan(family, { gate: finalGate, started: finalStarted, update: finalJob });
    recoveryGate.resolve(); await statusStarted.promise; statusGate.resolve(); await finalStarted.promise;
    await control.getByRole('status').filter({ hasText: '排队中' }).waitFor();
    finalGate.resolve();
    await article(f, family).getByRole('alert').filter({ hasText: 'Queued recovery ended' }).waitFor();
    assert.ok(statusReads(f, family.type).length >= 2);
    assert.equal(recoverPosts(f, family.type).length, 1);
  }
  f.done();
});

test('all panels: lost response then refresh follows the same active execution through job status without automatic recovery POST', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  for (const family of families) {
    const gate = f.gate(), accepted = Promise.withResolvers(); f.plan(family, { gate, accepted, drop: true });
    await recovery(f, family).getByRole('button', { name: '查询原远端任务', exact: true }).click(); await accepted.promise; gate.resolve();
    await recovery(f, family).getByRole('status').filter({ hasText: '第 2 次执行' }).waitFor();
  }
  await f.page.reload(); await ready(f);
  for (const family of families) {
    await recovery(f, family).getByRole('status').filter({ hasText: '第 2 次执行' }).waitFor();
    await f.page.waitForFunction(id => !!document.querySelector(`[data-recovery-job="${id}"]`), idFor(family.type));
    assert.equal(recoverPosts(f, family.type).length, 1);
    assert.ok(statusReads(f, family.type).length >= 1);
    const job = f.state.jobs.get(idFor(family.type)); f.state.jobs.set(job.id, { ...job, status: 'failed', error: 'Interrupted original attempt', execution: { ...job.execution, state: 'idle' } });
    await recovery(f, family).getByRole('button', { name: '查询原任务状态', exact: true }).click();
    await article(f, family).getByRole('alert').filter({ hasText: 'Interrupted original attempt' }).waitFor();
  }
  assert.equal(recoverPosts(f).length, 3); assert.equal(f.state.executions, 3); f.done();
});

test('all panels: late recovery/status responses after unmount and project change cannot update another project', { timeout: 60000 }, async t => {
  const f = await fixture(t), gates = [];
  for (const family of families) {
    const gate = f.gate(), accepted = Promise.withResolvers(); gates.push(gate); f.plan(family, { gate, accepted });
    await recovery(f, family).getByRole('button', { name: '重新保存原结果', exact: true }).click(); await accepted.promise;
    await f.page.evaluate(type => window.recoveryUI.setOpen(type, false), family.type); await panel(f, family).waitFor({ state: 'detached' });
  }
  await f.page.evaluate(() => window.recoveryUI.setProjectId('other-project'));
  for (const family of families) await f.page.evaluate(type => window.recoveryUI.setOpen(type, true), family.type);
  for (const family of families) await panel(f, family).waitFor();
  for (const gate of gates) gate.resolve();
  await f.page.evaluate(() => fetch('/barrier'));
  for (const family of families) assert.equal(await panel(f, family).locator(`[${family.attr}]`).count(), 0);
  assert.deepEqual((await f.page.evaluate(() => window.recoveryUI.read())).notices, []);
  const readGates = [];
  for (const family of families) { const gate = f.gate(), started = Promise.withResolvers(); readGates.push({ gate, started }); f.readPlan(family, { gate, started }); }
  await f.page.evaluate(() => window.recoveryUI.setProjectId('original-project'));
  for (const { started } of readGates) await started.promise;
  await f.page.evaluate(() => window.recoveryUI.setProjectId('other-project'));
  for (const { gate } of readGates) gate.resolve();
  await f.page.evaluate(() => fetch('/barrier'));
  assert.equal(await f.page.locator('[data-recovery-job]').count(), 0);
  const ui = await f.page.evaluate(() => window.recoveryUI.read()); assert.deepEqual(ui.uses, []); assert.deepEqual(ui.imports, []); assert.deepEqual(ui.adoptions, []);
  assert.equal(recoverPosts(f).length, 3); f.done();
});

test('recovery reasons use exact safe mappings, errors retain first/current failure without raw JSON or provider diagnostics', { timeout: 60000 }, async t => {
  const f = await fixture(t, { jobPatches: { 'image-generate': { recovery: { canResume: true, canRetrySave: false,
    reason: 'https://private.example/token?secret=never-show', blockedReason: null, expiresAt: future }, firstFailure: { message: 'Bounded original failure', arbitrary: { secret: 'never-show' } } } } });
  const family = families[0], control = recovery(f, family);
  await control.getByText('原任务当前受到限制，请查询状态或检查服务设置。', { exact: true }).waitFor();
  assert.equal((await control.innerText()).includes('private.example'), false); assert.equal((await control.innerText()).includes('never-show'), false);
  for (const [code, message] of [['RECOVERY_EXPIRED', '已超过本地保留期限'], ['GENERATION_CREDENTIAL_MISMATCH', '当前凭据或服务地址与原任务不匹配'], ['RECOVERY_BUSY', '原任务已有操作正在进行']]) {
    f.plan(family, { error: code, status: 409, message: 'Private provider diagnostics never-show' });
    await control.getByRole('button', { name: '查询原远端任务', exact: true }).click();
    await control.getByRole('alert').filter({ hasText: message }).waitFor(); await readFinished(control);
    await control.getByRole('alert').filter({ hasText: '首次失败：Bounded original failure' }).waitFor();
    await article(f, family).getByRole('alert').filter({ hasText: 'Current original failure' }).waitFor();
    assert.equal((await control.innerText()).includes('Private provider'), false);
  }
  f.readPlan(family, { error: 'SOME_NEW_SAFE_CODE', message: 'https://private.example/secret' });
  await control.getByRole('button', { name: '查询原任务状态', exact: true }).click();
  await control.getByRole('alert').filter({ hasText: '暂时无法查询原任务状态' }).waitFor(); await readFinished(control);
  assert.equal((await control.innerText()).includes('private.example'), false); assert.equal(recoverPosts(f).length, 3); f.done();
});

test('a list snapshot from an older execution cannot replace the current recovery epoch', { timeout: 60000 }, async t => {
  const f = await fixture(t), family = families[1], control = recovery(f, family);
  const gate = f.gate(), started = Promise.withResolvers(); f.state.listPlans.push({ type: family.type, gate, started });
  await panel(f, family).getByRole('button', { name: family.refresh, exact: true }).click(); await started.promise;
  await control.getByRole('button', { name: '查询原远端任务', exact: true }).click();
  await control.getByRole('status').filter({ hasText: '第 2 次执行' }).waitFor(); gate.resolve();
  await f.page.evaluate(() => fetch('/barrier'));
  await control.getByRole('status').filter({ hasText: '第 2 次执行' }).waitFor();
  assert.equal(await control.getByRole('status').filter({ hasText: '第 1 次执行' }).count(), 0); assert.equal(recoverPosts(f).length, 1); f.done();
});

function wave() {
  const samples = 4000, bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(16000, 24); bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; ++i) bytes.writeInt16LE(Math.round(Math.sin(i / 16000 * 440 * Math.PI * 2) * 4000), 44 + i * 2);
  return bytes;
}
async function media(f) {
  const generated = await f.page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 64;
    const context = canvas.getContext('2d'); context.fillStyle = '#3060d0'; context.fillRect(0, 0, 64, 64);
    const png = canvas.toDataURL('image/png'), stream = canvas.captureStream(15), chunks = [];
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    recorder.ondataavailable = event => chunks.push(event.data); const stopped = new Promise(resolve => { recorder.onstop = resolve; }); recorder.start();
    let frame; const paint = () => { context.fillRect(0, 0, 64, 64); frame = requestAnimationFrame(paint); }; paint();
    await new Promise(resolve => setTimeout(resolve, 300)); recorder.stop(); await stopped; cancelAnimationFrame(frame); stream.getTracks().forEach(track => track.stop());
    return { png, movie: [...new Uint8Array(await new Blob(chunks).arrayBuffer())] };
  });
  f.state.candidateSrc = generated.png;
  const png = Buffer.from(generated.png.split(',')[1], 'base64'), movie = Buffer.from(generated.movie), audio = wave();
  f.state.files.set('/fixture/recovered.png', { type: 'image/png', bytes: png });
  f.state.files.set('/fixture/recovered.webm', { type: 'video/webm', bytes: movie });
  f.state.files.set('/fixture/recovered.wav', { type: 'audio/wav', bytes: audio });
  await Promise.all([writeFile(join(f.directory, 'recovered.png'), png), writeFile(join(f.directory, 'recovered.webm'), movie), writeFile(join(f.directory, 'recovered.wav'), audio)]);
  return { image: { candidates: [{ id: 'recovered-image', path: '/fixture/recovered.png', width: 64, height: 64 }] },
    video: { path: '/fixture/recovered.webm', width: 64, height: 64, duration: 0.3 }, voice: { path: '/fixture/recovered.wav', duration: 0.25, sampleRate: 16000, channels: 1 } };
}

test('recovered image/video/voice become real previewable candidates only after completion; drafts, undo and explicit adoption remain', { timeout: 90000 }, async t => {
  const f = await fixture(t), output = await media(f), results = { 'image-generate': output.image, 'video-generate': output.video, voice: output.voice };
  const before = await f.page.evaluate(() => window.recoveryUI.read());
  for (const family of families) {
    const job = f.state.jobs.get(idFor(family.type)); f.state.jobs.set(job.id, { ...job, result: results[family.type] });
    await panel(f, family).getByRole('button', { name: family.refresh, exact: true }).click();
  }
  assert.equal(await panel(f, families[0]).locator('[data-image-candidate]').count(), 0, 'Failed job must not expose incomplete image candidates');
  assert.equal(await panel(f, families[1]).getByLabel('生成视频预览', { exact: true }).count(), 0);
  assert.equal(await panel(f, families[2]).getByLabel('云端配音试听', { exact: true }).count(), 0);
  for (const family of families) {
    f.plan(family, { completed: true, result: results[family.type] });
    await recovery(f, family).getByRole('button', { name: '重新保存原结果', exact: true }).click();
    await article(f, family).getByRole('status').filter({ hasText: '已完成' }).waitFor();
  }
  const images = panel(f, families[0]), video = panel(f, families[1]), voice = panel(f, families[2]);
  await images.getByRole('button', { name: '预览候选 1', exact: true }).click(); await images.getByLabel('候选预览', { exact: true }).waitFor();
  await f.page.waitForFunction(() => document.querySelector('[aria-label="生成视频预览"]')?.readyState >= 2 && document.querySelector('[aria-label="云端配音试听"]')?.readyState >= 2);
  const untouched = await f.page.evaluate(() => window.recoveryUI.read()); assert.deepEqual(untouched.uses, []); assert.deepEqual(untouched.imports, []); assert.deepEqual(untouched.adoptions, []);
  await f.page.getByLabel('测试时间线草稿', { exact: true }).fill('Unsaved 2.5 second draft retained after recovery');
  const adoptVideo = video.getByRole('button', { name: '采纳为项目素材', exact: true }), adoptVoice = voice.getByRole('button', { name: '设为项目旁白', exact: true });
  assert.equal(await adoptVideo.isDisabled(), true); assert.equal(await adoptVoice.isDisabled(), true);
  await images.getByRole('button', { name: '替换所选图片', exact: true }).click();
  await f.page.waitForFunction(original => window.recoveryUI.read().uses.length === 1
    && window.recoveryUI.read().selected.src !== original, before.selected.src);
  const after = await f.page.evaluate(() => window.recoveryUI.read());
  assert.deepEqual({ ...after.selected, src: before.selected.src }, before.selected, 'Image replacement keeps geometry/timing/keyframes'); assert.notEqual(after.selected.src, before.selected.src);
  await f.page.evaluate(() => window.recoveryUI.undo()); assert.deepEqual((await f.page.evaluate(() => window.recoveryUI.read())).selected, before.selected);
  await f.page.evaluate(() => window.recoveryUI.setDirty(false)); await adoptVideo.click(); await adoptVoice.click();
  await video.getByRole('button', { name: '已导入项目', exact: true }).waitFor(); await voice.getByRole('button', { name: '已设为项目旁白', exact: true }).waitFor();
  const adopted = await f.page.evaluate(() => window.recoveryUI.read()); assert.equal(adopted.imports.length, 1); assert.equal(adopted.adoptions.length, 1);
  assert.equal(adopted.draft, 'Unsaved 2.5 second draft retained after recovery'); assert.equal(recoverPosts(f).length, 3); f.done();
});
