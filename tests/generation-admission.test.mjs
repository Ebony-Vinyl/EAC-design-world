import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fileSystem from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { mkdir, mkdtemp, readFile, writeFile, rm, rename, realpath, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { runMediaProcess } from '../src/media/index.mjs';
import { stagePrivateImages } from '../src/private-image-inputs.mjs';
import { FAL_BASE } from '../src/fal-generation.mjs';
const evidence = process.env.EAC_F24_EVIDENCE || 'C:/Users/Administrator/.local/share/opencode/files/docs/eac-template-workflow-2026-12-11T16-29-35-884Z/f24-engine';
const FLUX = 'fal-ai/flux/schnell', GPT = 'openai/gpt-image-2/edit';
const settings = { imageApiBase: FAL_BASE, imageModel: FLUX, imageApiKey: 'fixture-image-key' };
const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const code = expected => error => error.code === expected;
async function fixture(t, work, options = {}) {
  await mkdir(evidence, { recursive: true });
  const directory = await realpath(await mkdtemp(join(evidence, 'admission-'))), image = join(directory, 'red.png');
  await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=32x32', '-frames:v', '1', image]);
  const bytes = await readFile(image), requests = [];
  const request = async (value, init = {}) => {
    const url = String(value), method = init.method || 'GET';
    const entry = { url, method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null };
    requests.push(entry);
    if (options.request) return options.request({ url, method, init, entry, requests, bytes });
    if (method === 'POST') return json({ request_id: 'admission_task' });
    if (url.endsWith('/status')) return json({ status: 'COMPLETED' });
    if (url.startsWith('https://v3.fal.media/')) return new Response(bytes);
    return json({ images: Array.from({ length: requests.find(r => r.method === 'POST').body.num_images || 1 }, () => ({ url: 'https://v3.fal.media/files/admission/output.png' })) });
  };
  let engine = await createEngine({ dataDir: join(directory, 'data'), falGenerationOptions: { request, pollIntervalMs: 1 }, ...options.engine }), app, success = false;
  try {
    const project = await engine.handle('design_project_create', { title: 'F24 admission fixture', kind: 'motion' });
    await engine.settingsUpdate({ ...settings, ...(options.settings || {}) });
    const f = { directory, project, bytes, requests,
      get engine() { return engine; },
      input(id, params = {}) { return { projectId: project.id, type: 'image-generate', clientRequestId: id, params: { prompt: 'Original admission intent', count: 1, ...params } }; },
      async app() { return app ||= await startServer({ engine, port: 0 }); },
      async restart() { await app?.close(); app = null; await engine.close(); engine = await createEngine({ dataDir: join(directory, 'data'), falGenerationOptions: { request, pollIntervalMs: 1 } }); }
    };
    await work(f); success = true;
  } catch (error) { await writeFile(join(directory, 'failure.json'), JSON.stringify({ test: t.name, node: process.version, stack: error.stack, requests }, null, 2)); throw error; }
  finally {
    await app?.close(); await engine.close();
    if (success) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    else t.diagnostic(`Retained failure: ${directory}`);
  }
}
async function waitFor(engine, id, predicate = job => !['queued', 'running'].includes(job.status) || job.persistence?.pending) {
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    const job = await engine.handle('job_status', { jobId: id });
    if (predicate(job)) return job;
    await new Promise(done => setTimeout(done, 10));
  }
  assert.fail('Generation did not reach expected state');
}
const posts = f => f.requests.filter(r => r.method === 'POST');
async function blockManifest(store) {
  const backup = `${store.file}.fault-backup`;
  await rename(store.file, backup); await mkdir(store.file);
  return async () => { await rm(store.file, { recursive: true, force: true }); await rename(backup, store.file); };
}

test('20 simultaneous same-ID submissions share one real reference stage, admission, job and provider POST', t => {
  const staged = Promise.withResolvers(), release = Promise.withResolvers(); let stages = 0;
  return fixture(t, async f => {
    const input = f.input('concurrent.ID', { referenceImage: `data:image/png;base64,${f.bytes.toString('base64')}` });
    const pending = Array.from({ length: 20 }, () => f.engine.handle('job_submit', input));
    try {
      await staged.promise;
      assert.equal(stages, 1); assert.equal(f.engine.activeWork(), 1); assert.equal(f.engine.store.state.jobs.length, 0);
      for (const changed of [{ ...input, projectId: 'other' }, { ...input, type: 'video-generate' }, { ...input, params: { ...input.params, prompt: 'other' } }]) await assert.rejects(f.engine.handle('job_submit', changed), code('CLIENT_REQUEST_CONFLICT'));
      assert.equal(stages, 1); assert.equal(posts(f).length, 0);
    } finally { release.resolve(); }
    const jobs = await Promise.all(pending);
    assert.equal(new Set(jobs.map(job => job.id)).size, 1);
    assert.equal((await waitFor(f.engine, jobs[0].id)).status, 'completed');
    assert.equal(posts(f).length, 1); assert.equal(f.engine.store.state.jobs.length, 1);
  }, { settings: { imageModel: GPT }, engine: { stagePrivateImageInputs: async options => { stages++; const group = await stagePrivateImages(options); staged.resolve(); await release.promise; return group; } } });
});

test('same-ID conflicts before commit do not create another stage or provider operation', t => {
  const staged = Promise.withResolvers(), release = Promise.withResolvers(); let stages = 0;
  return fixture(t, async f => {
    const firstUri = `data:image/png;base64,${f.bytes.toString('base64')}`;
    const input = f.input('conflict.ID', { referenceImages: [firstUri] });
    const pending = f.engine.handle('job_submit', input);
    try {
      await staged.promise;
      const another = join(f.directory, 'blue.png');
      await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=32x32', '-frames:v', '1', another]);
      const otherUri = `data:image/png;base64,${(await readFile(another)).toString('base64')}`;
      for (const params of [{ ...input.params, referenceImages: [otherUri] }, { ...input.params, referenceImages: [firstUri, firstUri] }]) await assert.rejects(f.engine.handle('job_submit', { ...input, params }), code('CLIENT_REQUEST_CONFLICT'));
      assert.equal(stages, 1); assert.equal(posts(f).length, 0);
    } finally { release.resolve(); }
    const job = await pending; assert.equal((await waitFor(f.engine, job.id)).status, 'completed');
  }, { settings: { imageModel: GPT }, engine: { stagePrivateImageInputs: async options => { stages++; const group = await stagePrivateImages(options); staged.resolve(); await release.promise; return group; } } });
});

test('capacity counts unpublished admissions and queued/running work while known duplicates bypass all new-work gates', t => {
  const provider = Promise.withResolvers(), staged = Promise.withResolvers(), release = Promise.withResolvers();
  return fixture(t, async f => {
    const known = f.input('capacity-known'), original = await f.engine.handle('job_submit', known); await provider.promise;
    for (let i = 0; i < 28; i++) await f.engine.handle('job_submit', f.input(`capacity-${i}`));
    await f.engine.settingsUpdate({ imageModel: GPT });
    const reference = f.input('capacity-stage', { referenceImage: `data:image/png;base64,${f.bytes.toString('base64')}` });
    const pending = f.engine.handle('job_submit', reference);
    try {
      await staged.promise; assert.equal(f.engine.activeWork(), 30);
      const copies = await Promise.all(Array.from({ length: 20 }, () => f.engine.handle('job_submit', known)));
      assert.ok(copies.every(job => job.id === original.id));
      assert.equal((await f.engine.handle('job_status', { clientRequestId: 'capacity-known' })).id, original.id);
      await assert.rejects(f.engine.handle('job_submit', f.input('over-capacity')), code('QUEUE_FULL'));
      assert.equal(f.engine.activeWork(), 30); assert.equal(posts(f).length, 1);
    } finally { release.resolve(); }
    await pending; await f.engine.close();
    assert.equal(posts(f).length, 1);
  }, { engine: { stagePrivateImageInputs: async options => { const group = await stagePrivateImages(options); staged.resolve(); await release.promise; return group; } },
    request: ({ method, init }) => { assert.equal(method, 'POST'); provider.resolve(); return new Promise((resolve, reject) => { if (init.signal.aborted) reject(init.signal.reason); else init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }); }); } });
});

test('actual manifest rename failure publishes no ID/job, removes private inputs, and leaves the ID reusable after unrelated save/restart', t => {
  const staged = Promise.withResolvers(), release = Promise.withResolvers(); let pause = true;
  return fixture(t, async f => {
    const input = f.input('reusable.ID', { referenceImage: `data:image/png;base64,${f.bytes.toString('base64')}` });
    const pending = f.engine.handle('job_submit', input), rejected = assert.rejects(pending, code('GENERATION_PERSISTENCE_UNAVAILABLE'));
    await staged.promise;
    const restore = await blockManifest(f.engine.store);
    try { release.resolve(); await rejected; assert.equal(f.engine.store.state.jobs.length, 0); assert.equal(posts(f).length, 0); }
    finally { await restore(); pause = false; }
    assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
    await f.engine.settingsUpdate({ quality: 'draft' });
    assert.equal(JSON.parse(await readFile(f.engine.store.file)).jobs.length, 0);
    await assert.rejects(f.engine.handle('job_status', { clientRequestId: input.clientRequestId }), code('CLIENT_REQUEST_NOT_FOUND'));
    await f.restart();
    assert.equal(f.engine.store.state.jobs.length, 0);
    await f.engine.settingsUpdate({ imageModel: GPT });
    const admitted = await f.engine.handle('job_submit', input);
    assert.equal((await waitFor(f.engine, admitted.id)).status, 'completed'); assert.equal(posts(f).length, 1);
  }, { settings: { imageModel: GPT }, engine: { stagePrivateImageInputs: async options => { const group = await stagePrivateImages(options); if (pause) { staged.resolve(); await release.promise; } return group; } } });
});

for (const gate of ['close', 'maintenance']) test(`${gate} before replacement rejects admission without a durable identity`, t => {
  const staged = Promise.withResolvers(), release = Promise.withResolvers();
  return fixture(t, async f => {
    const pending = f.engine.handle('job_submit', f.input('precommit.ID', { referenceImage: `data:image/png;base64,${f.bytes.toString('base64')}` }));
    const rejected = assert.rejects(pending, code(gate === 'close' ? 'ENGINE_CLOSED' : 'MAINTENANCE_BUSY'));
    await staged.promise;
    let closing;
    if (gate === 'close') closing = f.engine.close(); else f.engine.setMaintenanceMode(true);
    release.resolve(); await rejected; await closing;
    assert.equal(f.engine.store.state.jobs.length, 0); assert.equal(posts(f).length, 0);
    assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  }, { settings: { imageModel: GPT }, engine: { stagePrivateImageInputs: async options => { const group = await stagePrivateImages(options); staged.resolve(); await release.promise; return group; } } });
});

for (const gate of ['close', 'maintenance']) test(`${gate} immediately after successful manifest replacement never compensates the accepted identity away`, t => fixture(t, async f => {
  const replaced = Promise.withResolvers(), release = Promise.withResolvers(), originalWrite = f.engine.store.writeState.bind(f.engine.store);
  let held = false, writes = 0;
  f.engine.store.writeState = async (next, options) => {
    await originalWrite(next, options); writes++;
    if (!held && next.jobs.some(job => job.generation?.identity?.clientRequestId === 'postcommit.ID')) { held = true; replaced.resolve(); await release.promise; }
  };
  const input = f.input('postcommit.ID', { referenceImage: `data:image/png;base64,${f.bytes.toString('base64')}` });
  const pending = f.engine.handle('job_submit', input);
  await replaced.promise;
  let closing;
  try {
    const disk = JSON.parse(await readFile(f.engine.store.file)); assert.equal(disk.jobs[0].generation.identity.clientRequestId, 'postcommit.ID');
    const jobId = disk.jobs[0].id;
    if (gate === 'close') closing = f.engine.close(); else f.engine.setMaintenanceMode(true);
    await readFile(join(f.engine.store.root, 'image-inputs', jobId, '0'));
    assert.equal(writes, 1); assert.equal(f.engine.store.state.jobs.length, 0);
    await assert.rejects(createEngine({ dataDir: f.engine.store.root }), /另一个 EAC 服务/);
  } finally { release.resolve(); }
  const job = await pending; await closing;
  assert.equal((await f.engine.handle('job_status', { clientRequestId: 'postcommit.ID' })).id, job.id);
  assert.equal((await f.engine.handle('job_submit', input)).id, job.id);
  const persisted = JSON.parse(await readFile(f.engine.store.file)); assert.equal(persisted.jobs[0].id, job.id);
}, { settings: { imageModel: GPT } }));

for (const phase of ['running', 'submit_started']) test(`genuine ${phase} Store fault halts dispatch and unrelated saves cannot publish the pending terminal state`, t => fixture(t, async f => {
  const originalWrite = f.engine.store.writeState.bind(f.engine.store); let faulted = false;
  f.engine.store.writeState = async (next, options) => {
    const target = next.jobs.find(job => job.generation?.identity?.clientRequestId === `fault-${phase}`);
    if (!faulted && target?.status === 'running' && (phase === 'running' ? target.generation.submission.phase === 'not_sent' : target.generation.submission.phase === 'submit_started')) {
      faulted = true; const restore = await blockManifest(f.engine.store);
      try { await originalWrite(next, options); } finally { await restore(); }
      return;
    }
    await originalWrite(next, options);
  };
  const admitted = await f.engine.handle('job_submit', f.input(`fault-${phase}`)), view = await waitFor(f.engine, admitted.id);
  assert.equal(view.execution.state, 'halted'); assert.equal(view.persistence.pending, true);
  assert.equal(view.status, phase === 'running' ? 'queued' : 'running'); assert.equal(posts(f).length, 0);
  await f.engine.settingsUpdate({ quality: 'draft' });
  const disk = JSON.parse(await readFile(f.engine.store.file)); assert.equal(disk.jobs[0].status, view.status); assert.equal(disk.jobs[0].result, undefined);
  assert.equal((await f.engine.handle('job_submit', f.input(`fault-${phase}`))).id, admitted.id);
  assert.equal(posts(f).length, 0);
  await f.engine.close(); assert.equal(posts(f).length, 0);
  assert.equal(JSON.parse(await readFile(f.engine.store.file)).jobs[0].status, 'failed');
}));

test('genuine terminal Store fault retains validated bytes privately and reports the last durable status until local commit reconciliation', t => fixture(t, async f => {
  const originalWrite = f.engine.store.writeState.bind(f.engine.store); let faulted = false, candidate;
  f.engine.store.writeState = async (next, options) => {
    const target = next.jobs.find(job => job.generation?.identity?.clientRequestId === 'terminal-fault');
    if (!faulted && target?.status === 'completed') {
      faulted = true; candidate = target.result.candidates[0]; const restore = await blockManifest(f.engine.store);
      try { await originalWrite(next, options); } finally { await restore(); } return;
    }
    await originalWrite(next, options);
  };
  const admitted = await f.engine.handle('job_submit', f.input('terminal-fault')), view = await waitFor(f.engine, admitted.id);
  assert.equal(view.status, 'running'); assert.equal(view.result, undefined); assert.equal(view.persistence.pending, true);
  assert.deepEqual(await readFile(candidate.path), f.bytes); assert.equal(await f.engine.canServeFile(candidate.path), false);
  await f.engine.settingsUpdate({ quality: 'draft' });
  assert.equal(JSON.parse(await readFile(f.engine.store.file)).jobs[0].status, 'running');
  assert.equal(posts(f).length, 1);
  await f.engine.close();
  assert.equal((await f.engine.handle('job_status', { jobId: admitted.id })).status, 'completed');
  assert.equal(posts(f).length, 1);
}));

test('disconnecting an HTTP duplicate waiter does not cancel the shared staged admission and restart retains one POST', t => {
  const staged = Promise.withResolvers(), release = Promise.withResolvers(); let stages = 0;
  return fixture(t, async f => {
    const app = await f.app(), input = f.input('socket.ID', { referenceImage: `data:image/png;base64,${f.bytes.toString('base64')}` });
    const first = fetch(`${app.url}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
    await staged.promise;
    const waiter = http.request(`${app.url}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' } });
    waiter.on('error', () => {}); waiter.end(JSON.stringify(input));
    // Confirm the duplicate handler has registered by observing the shared lookup.
    const lookup = f.engine.handle('job_status', { clientRequestId: input.clientRequestId });
    waiter.destroy(); release.resolve();
    const response = await first, admitted = await response.json(); assert.equal(response.status, 202);
    assert.equal((await lookup).id, admitted.id); assert.equal((await waitFor(f.engine, admitted.id)).status, 'completed');
    assert.equal(stages, 1); assert.equal(posts(f).length, 1);
    await f.restart();
    assert.equal((await f.engine.handle('job_submit', input)).id, admitted.id); assert.equal(posts(f).length, 1);
  }, { settings: { imageModel: GPT }, engine: { stagePrivateImageInputs: async options => { stages++; const group = await stagePrivateImages(options); staged.resolve(); await release.promise; return group; } } });
});

for (const phase of ['before_marker', 'after_marker', 'accepted_before_checkpoint']) test(`actual child interruption ${phase} retains identity and never automatically resubmits`, { timeout: 30000 }, async t => {
  await mkdir(evidence, { recursive: true });
  const directory = await realpath(await mkdtemp(join(evidence, 'cut-'))), dataDir = join(directory, 'data');
  const engineUrl = pathToFileURL(fileURLToPath(new URL('../src/engine.mjs', import.meta.url))).href;
  const script = `import { createEngine } from ${JSON.stringify(engineUrl)};
import { appendFile } from 'node:fs/promises';
const phase = ${JSON.stringify(phase)}, dataDir = ${JSON.stringify(dataDir)};
const never = () => new Promise(() => {});
const engine = await createEngine({ dataDir, falGenerationOptions: { request: async (url, init = {}) => {
 if (init.method === 'POST') { await appendFile(${JSON.stringify(join(directory, 'posts.log'))}, 'POST\\n'); return new Response(JSON.stringify({ request_id: 'interrupted_remote' })); }
 throw new Error('Unexpected fixture GET');
} } });
const project = await engine.handle('design_project_create', { title: 'Interruption fixture', kind: 'motion' });
await engine.settingsUpdate(${JSON.stringify(settings)});
const write = engine.store.writeState.bind(engine.store);
engine.store.writeState = async (next, options) => {
 const job = next.jobs[0], marker = job?.generation?.submission?.phase;
 if (phase === 'accepted_before_checkpoint' && marker === 'accepted') { console.log('READY'); await never(); }
 await write(next);
 if (phase === 'before_marker' && job?.status === 'running' && marker === 'not_sent' || phase === 'after_marker' && marker === 'submit_started') { console.log('READY'); await never(); }
};
await engine.handle('job_submit', { projectId: project.id, type: 'image-generate', clientRequestId: 'interrupted.ID', params: { prompt: 'Original interruption intent', count: 1 } });
await never();`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '', stderr = '', engine, success = false;
  const ready = Promise.withResolvers();
  child.stdout.on('data', data => { stdout += data; if (stdout.includes('READY')) ready.resolve(); });
  child.stderr.on('data', data => { stderr += data; });
  child.once('exit', code => { if (!stdout.includes('READY')) ready.reject(new Error(`Child exited ${code}: ${stderr}`)); });
  try {
    await ready.promise; child.kill('SIGKILL'); await once(child, 'exit');
    engine = await createEngine({ dataDir, falGenerationOptions: { request: () => assert.fail('Restart must not submit') } });
    const view = await engine.handle('job_status', { clientRequestId: 'interrupted.ID' });
    assert.equal(view.status, 'failed');
    const original = engine.store.state.jobs[0];
    assert.equal(original.generation.submission.phase, phase === 'before_marker' ? 'not_sent' : 'unknown');
    const projectId = original.projectId;
    assert.equal((await engine.handle('job_submit', { projectId, type: 'image-generate', clientRequestId: 'interrupted.ID', params: { prompt: 'Original interruption intent', count: 1 } })).id, original.id);
    const paid = await readFile(join(directory, 'posts.log'), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
    assert.equal(paid ? paid.trim().split('\n').length : 0, phase === 'accepted_before_checkpoint' ? 1 : 0);
    success = true;
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await engine?.close();
    await writeFile(join(evidence, `child-${phase}.log`), JSON.stringify({ node: process.version, stdout, stderr, success }, null, 2));
    if (success) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    else t.diagnostic(`Retained interruption failure: ${directory}`);
  }
});
test('destroying the actual HTTP submit response after durable admission preserves lookup/replay and one provider POST after restart', t => fixture(t, async f => {
  const app = await f.app(), input = f.input('lost-response.ID'), admitted = Promise.withResolvers();
  const originalHandle = f.engine.handle.bind(f.engine);
  const originalCreateServer = http.createServer;
  // startServer keeps its Server private. Capture its real response object at
  // construction, then destroy only the submitted response after the commit.
  await app.close();
  let actualServer, destroySocket;
  http.createServer = (...args) => {
    const server = originalCreateServer(...args); actualServer = server;
    server.prependListener('request', (request, response) => { if (request.url === '/api/jobs' && request.method === 'POST') destroySocket = () => response.socket?.destroy(); });
    return server;
  };
  let actualApp;
  try { actualApp = await startServer({ engine: f.engine, port: 0 }); }
  finally { http.createServer = originalCreateServer; }
  f.engine.handle = async (name, args) => {
    const result = await originalHandle(name, args);
    if (name === 'job_submit' && args.clientRequestId === input.clientRequestId && destroySocket) {
      admitted.resolve(result); destroySocket(); destroySocket = null;
    }
    return result;
  };
  t.after(() => actualApp.close());
  const lost = fetch(`${actualApp.url}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  const rejected = assert.rejects(lost);
  const job = await admitted.promise; await rejected;
  assert.equal((await f.engine.handle('job_status', { clientRequestId: input.clientRequestId })).id, job.id);
  assert.equal((await waitFor(f.engine, job.id)).status, 'completed');
  assert.equal((await f.engine.handle('job_submit', input)).id, job.id); assert.equal(posts(f).length, 1);
  await actualApp.close();
  await f.restart();
  assert.equal((await f.engine.handle('job_submit', input)).id, job.id); assert.equal(posts(f).length, 1);
}));

test('unknown manifest outcomes reconcile before same-ID lookup or replay', t => fixture(t, async f => {
  const originalWrite = f.engine.store.writeState.bind(f.engine.store), uncertain = new Set();
  f.engine.store.writeState = async (next, options) => {
    await originalWrite(next, options);
    const id = next.jobs.find(job => ['uncertain.ID', 'uncertain-replay.ID'].includes(job.generation?.identity?.clientRequestId))?.generation.identity.clientRequestId;
    if (id && !uncertain.has(id)) {
      uncertain.add(id); f.engine.store.pendingWrite = { content: JSON.stringify(next, null, 2) };
      throw Object.assign(new Error('Ambiguous fixture outcome'), { writeOutcome: 'unknown' });
    }
  };
  const input = f.input('uncertain.ID');
  await assert.rejects(f.engine.handle('job_submit', input), code('GENERATION_PERSISTENCE_UNAVAILABLE'));
  assert.equal(f.engine.activeWork(), 1); assert.equal(f.engine.store.state.jobs.length, 0); assert.equal(posts(f).length, 0);
  await assert.rejects(f.engine.settingsUpdate({ quality: 'draft' }), code('GENERATION_PERSISTENCE_UNAVAILABLE'));
  const observed = await f.engine.handle('job_status', { clientRequestId: input.clientRequestId });
  assert.equal(observed.status, 'failed'); assert.equal(observed.persistence.pending, false); assert.equal(posts(f).length, 0);
  const replayed = await f.engine.handle('job_submit', input);
  assert.equal(replayed.id, observed.id); assert.equal(replayed.status, 'failed'); assert.equal(posts(f).length, 0);

  const replayInput = f.input('uncertain-replay.ID');
  await assert.rejects(f.engine.handle('job_submit', replayInput), code('GENERATION_PERSISTENCE_UNAVAILABLE'));
  const reconciledReplay = await f.engine.handle('job_submit', replayInput);
  assert.equal(reconciledReplay.status, 'failed'); assert.equal(posts(f).length, 0);
  await f.engine.close();
  const job = await f.engine.handle('job_status', { clientRequestId: input.clientRequestId });
  assert.equal(job.status, 'failed'); assert.equal(job.persistence.pending, false); assert.equal(posts(f).length, 0);
  await f.restart(); assert.equal((await f.engine.handle('job_submit', input)).id, job.id); assert.equal(posts(f).length, 0);
}));

test('an unknown but uncommitted admission releases its ID only after manifest reconciliation', t => fixture(t, async f => {
  const originalWrite = f.engine.store.writeState.bind(f.engine.store); let uncertain = false;
  f.engine.store.writeState = async (next, options) => {
    const candidate = next.jobs.find(job => job.generation?.identity?.clientRequestId === 'uncommitted.ID');
    if (candidate && !uncertain) {
      uncertain = true;
      f.engine.store.pendingWrite = { content: JSON.stringify(next, null, 2) };
      throw Object.assign(new Error('Ambiguous pre-commit fixture outcome'), { writeOutcome: 'unknown' });
    }
    return originalWrite(next, options);
  };
  const input = f.input('uncommitted.ID');
  await assert.rejects(f.engine.handle('job_submit', input), code('GENERATION_PERSISTENCE_UNAVAILABLE'));
  assert.equal(posts(f).length, 0);
  await assert.rejects(f.engine.handle('job_status', { clientRequestId: input.clientRequestId }), code('CLIENT_REQUEST_NOT_FOUND'));
  assert.equal(f.engine.activeWork(), 0); assert.equal(posts(f).length, 0);
  const admitted = await f.engine.handle('job_submit', input);
  const completed = await waitFor(f.engine, admitted.id);
  assert.equal(completed.status, 'completed', completed.error); assert.equal(posts(f).length, 1);
}));

for (const gate of ['close', 'maintenance']) test(`${gate} during a real admission temp-file write is checked again before manifest rename`, t => fixture(t, async f => {
  const written = Promise.withResolvers(), release = Promise.withResolvers(), write = fileSystem.writeFile;
  const hook = t.mock.method(fileSystem, 'writeFile', async (path, content, ...options) => {
    const value = await write(path, content, ...options);
    if (String(path).startsWith(f.engine.store.file + '.') && String(path).endsWith('.tmp')
      && JSON.parse(content).jobs.some(job => job.generation?.identity?.clientRequestId === 'guard-admission.ID')) {
      written.resolve(); await release.promise;
    }
    return value;
  });
  syncBuiltinESMExports();
  let closing;
  try {
    const pending = f.engine.handle('job_submit', f.input('guard-admission.ID'));
    const rejected = assert.rejects(pending, code(gate === 'close' ? 'ENGINE_CLOSED' : 'MAINTENANCE_BUSY'));
    await written.promise;
    if (gate === 'close') closing = f.engine.close(); else f.engine.setMaintenanceMode(true);
    release.resolve(); await rejected; await closing;
    assert.equal(f.engine.store.state.jobs.length, 0);
    assert.equal(JSON.parse(await readFile(f.engine.store.file)).jobs.length, 0);
    assert.equal(posts(f).length, 0);
  } finally { release.resolve(); hook.mock.restore(); syncBuiltinESMExports(); }
}));

test('cancellation during completed temp write wins before rename, clears image candidates and preserves accepted identity', t => fixture(t, async f => {
  const written = Promise.withResolvers(), release = Promise.withResolvers(), write = fileSystem.writeFile;
  let output;
  const hook = t.mock.method(fileSystem, 'writeFile', async (path, content, ...options) => {
    const value = await write(path, content, ...options);
    if (String(path).startsWith(f.engine.store.file + '.') && String(path).endsWith('.tmp')) {
      const job = JSON.parse(content).jobs.find(job => job.generation?.identity?.clientRequestId === 'cancel-completion.ID');
      if (job?.status === 'completed') { output = job.result.candidates[0].path; written.resolve(); await release.promise; }
    }
    return value;
  });
  syncBuiltinESMExports();
  try {
    const input = f.input('cancel-completion.ID'), admitted = await f.engine.handle('job_submit', input);
    await written.promise;
    assert.deepEqual(await readFile(output), f.bytes);
    assert.equal(await f.engine.canServeFile(output), false);
    await f.engine.handle('job_cancel', { jobId: admitted.id }); release.resolve();
    const cancelled = await waitFor(f.engine, admitted.id);
    assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.result, undefined); assert.equal(cancelled.persistence.pending, false);
    await assert.rejects(readFile(output), error => error.code === 'ENOENT');
    assert.equal(JSON.parse(await readFile(f.engine.store.file)).jobs[0].status, 'cancelled');
    assert.equal((await f.engine.handle('job_submit', input)).id, admitted.id); assert.equal(posts(f).length, 1);
  } finally { release.resolve(); hook.mock.restore(); syncBuiltinESMExports(); }
}));

test('temp cleanup failure after completed rename records bounded safe diagnostics and cannot reverse completion on late cancel', t => fixture(t, async f => {
  const replaced = Promise.withResolvers(), release = Promise.withResolvers(), remove = fileSystem.rm;
  let held = false;
  const hook = t.mock.method(fileSystem, 'rm', async (path, ...options) => {
    if (String(path).startsWith(f.engine.store.file + '.') && String(path).endsWith('.tmp')) {
      const disk = JSON.parse(await readFile(f.engine.store.file));
      if (disk.jobs.some(job => job.status === 'completed' && job.generation?.identity?.clientRequestId === 'cleanup-completion.ID')) {
        if (!held) { held = true; replaced.resolve(); await release.promise; }
        throw Object.assign(new Error('private-path-and-provider-secret'), { code: 'EACCES', path: 'C:/private/store.tmp' });
      }
    }
    return remove(path, ...options);
  });
  syncBuiltinESMExports();
  try {
    const input = f.input('cleanup-completion.ID'), admitted = await f.engine.handle('job_submit', input);
    await replaced.promise;
    await f.engine.handle('job_cancel', { jobId: admitted.id }); release.resolve();
    const completed = await waitFor(f.engine, admitted.id);
    assert.equal(completed.status, 'completed'); assert.equal(completed.persistence.pending, false);
    assert.deepEqual(await readFile(completed.result.candidates[0].path), f.bytes);
    for (let n = 0; n < 20; n++) assert.deepEqual(await f.engine.store.save(), { committed: true });
    assert.equal(f.engine.store.cleanupFailures.length, 16);
    for (const diagnostic of f.engine.store.cleanupFailures) {
      assert.deepEqual(Object.keys(diagnostic).sort(), ['at', 'code']);
      assert.equal(diagnostic.code, 'STATE_TEMP_CLEANUP_FAILED'); assert.ok(Number.isFinite(Date.parse(diagnostic.at)));
    }
    assert.equal((await f.engine.handle('job_submit', input)).status, 'completed'); assert.equal(posts(f).length, 1);
  } finally { release.resolve(); hook.mock.restore(); syncBuiltinESMExports(); }
}));

test('expectedEpoch is rechecked after temp write; an obsolete generation candidate cannot replace a newer execution', t => fixture(t, async f => {
  const admitted = await f.engine.handle('job_submit', f.input('epoch.ID')); await waitFor(f.engine, admitted.id);
  const write = fileSystem.writeFile, written = Promise.withResolvers(), release = Promise.withResolvers();
  const hook = t.mock.method(fileSystem, 'writeFile', async (path, content, ...options) => {
    const value = await write(path, content, ...options);
    if (String(path).startsWith(f.engine.store.file + '.') && String(path).endsWith('.tmp') && JSON.parse(content).jobs[0].stage === 'obsolete') {
      written.resolve(); await release.promise;
    }
    return value;
  });
  syncBuiltinESMExports();
  try {
    const pending = f.engine.store.commitGenerationJob({ jobId: admitted.id, expectedEpoch: 1, mutate: next => { next.stage = 'obsolete'; } });
    const rejected = assert.rejects(pending, code('GENERATION_EXECUTION_STALE'));
    await written.promise;
    f.engine.store.state.jobs[0].generation.execution.epoch = 2;
    release.resolve(); await rejected;
    assert.notEqual(JSON.parse(await readFile(f.engine.store.file)).jobs[0].stage, 'obsolete');
    assert.equal(f.engine.store.state.jobs[0].generation.execution.epoch, 2);
    assert.equal(posts(f).length, 1);
  } finally { release.resolve(); hook.mock.restore(); syncBuiltinESMExports(); }
}));
