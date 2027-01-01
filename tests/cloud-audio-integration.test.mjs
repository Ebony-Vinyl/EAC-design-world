import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rename, rm, realpath, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createEngine } from '../src/engine.mjs';
import { runMediaProcess } from '../src/media/index.mjs';
import { startServer } from '../src/server.mjs';
import { createRemoteEngine, createToolRegistrations } from '../plugin/host.mjs';
import { createMcpServer, mcpRoute } from '../src/mcp.mjs';
import { toolDefinitions } from '../src/tools.mjs';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../src/browser.mjs';
import { syncBuiltinESMExports } from 'node:module';
import fsPromises from 'node:fs/promises';
import { Store } from '../src/store.mjs';

const KEY = 'f20-integration-audio-secret', SIGNED = 'f20-integration-signed-private';
const MUSIC = 'elevenlabs/music/v2.5', SFX = 'elevenlabs/sound-effects/v3';
const fingerprint = model => createHash('sha256').update(JSON.stringify(['audio', 'https://queue.fal.run', model, KEY])).digest('hex');
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const terminal = job => ['completed', 'failed', 'cancelled'].includes(job.status);
let root, audio, audioPath, otherAudio, videoPath;

before(async () => {
  const scratch = process.env.EAC_AUDIO_INTEGRATION_ROOT || join(tmpdir(), 'eac-cloud-audio-integration-fixtures');
  await mkdir(scratch, { recursive: true }); root = await mkdtemp(join(scratch, 'run-'));
  audioPath = join(root, 'original.mp3'); otherAudio = join(root, 'alternative.mp3'); videoPath = join(root, 'video.mp4');
  await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=2',
    '-c:a', 'libmp3lame', '-b:a', '128k', audioPath]);
  await copyFile(audioPath, otherAudio); audio = await readFile(audioPath);
  await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=320x180:r=12:d=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', videoPath]);
  console.log(`Retained F20 integration fixtures: ${root}`);
});
async function within(promise, label, milliseconds = 12000) {
  const controller = new AbortController();
  try { return await Promise.race([promise, delay(milliseconds, undefined, { signal: controller.signal }).then(() => assert.fail(`${label} did not settle`))]); }
  finally { controller.abort(); }
}
async function until(engine, id, predicate = terminal) {
  const end = Date.now() + 12000;
  while (Date.now() < end) {
    const job = await engine.handle('job_status', { jobId: id });
    if (predicate(job)) return job;
    await delay(10);
  }
  assert.fail(`job ${id} did not reach required state`);
}
function publicSafe(value) {
  const text = JSON.stringify(value);
  for (const privateValue of [KEY, SIGNED, fingerprint(MUSIC), fingerprint(SFX), 'credentialId', 'audioOutputDir']) {
    assert.ok(!text.includes(privateValue), `public output contains ${privateValue}`);
  }
}
async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(root, 'case-')), requests = [], tasks = new Map();
  let download, poll, states = ['IN_QUEUE', 'IN_PROGRESS', 'COMPLETED'], failure;
  const request = async (value, init = {}) => {
    const url = new URL(value), headers = Object.fromEntries(new Headers(init.headers).entries());
    const row = { url: url.href, method: init.method || 'GET', headers, redirect: init.redirect, body: init.body ? JSON.parse(init.body) : null };
    requests.push(row); assert.equal(init.redirect, 'error');
    if (url.hostname === 'v3.fal.media') {
      assert.equal(headers.authorization, undefined);
      if (download) return download(init);
      if (failure === 'media') return new Response('corrupt audio');
      return new Response(audio, { headers: { 'content-type': 'audio/mpeg' } });
    }
    assert.equal(url.origin, 'https://queue.fal.run'); assert.equal(headers.authorization, `Key ${KEY}`);
    if (row.method === 'POST') {
      const model = url.pathname.slice(1); assert.ok([MUSIC, SFX].includes(model));
      const id = `f20_${tasks.size + 1}`, base = `https://queue.fal.run/${model.split('/').slice(0, 2).join('/')}/requests/${id}`;
      tasks.set(id, { base, model, polls: 0 });
      return json({ request_id: id, status_url: `${base}/status`, response_url: base, cancel_url: `${base}/cancel` });
    }
    const task = [...tasks.values()].find(item => url.href === item.base || url.href === `${item.base}/status`);
    assert.ok(task, `unexpected request ${url.pathname}`);
    if (url.pathname.endsWith('/status')) {
      if (poll) return poll(init, task);
      if (failure === 'provider') return json({ status: 'COMPLETED', error: `${KEY} ${SIGNED}`, error_type: 'runner_failed' });
      return json({ status: states[Math.min(task.polls++, states.length - 1)] });
    }
    return json({ audio: { url: `https://v3.fal.media/files/fixture/candidate.mp3?signature=${SIGNED}` } });
  };
  const engineOptions = { dataDir: join(directory, 'data'), falGenerationOptions: { request, pollIntervalMs: 1 } };
  let engine = await createEngine(engineOptions), app;
  t.after(async () => {
    await app?.close();
    try { await within(engine.close(), 'fixture engine close'); }
    finally { await writeFile(join(directory, 'provider-requests.json'), JSON.stringify(requests, null, 2)); }
  });
  await engine.settingsUpdate({ audioApiKey: KEY, imageApiKey: 'f20-image-only', videoApiKey: 'f20-video-only', ttsApiKey: 'f20-tts-only' });
  let project = await engine.handle('project_create', { title: 'F20 integration', width: 320, height: 180, fps: 12 });
  if (options.timeline) {
    project = await engine.handle('asset_import', { projectId: project.id, path: videoPath });
    project = await engine.handle('timeline_update', { projectId: project.id, revision: project.revision,
      clips: [{ assetId: project.assets[0].id, duration: 1.5, start: 0, track: 0 }], musicPath: audioPath, musicStart: 0.4 });
    project = await engine.store.updateProject(project.id, p => {
      p.voicePath = audioPath; p.voiceInfo = { name: 'Retained narration' };
      p.credits = [{ type: 'video', text: 'keep original visual credit' }, { type: 'music', text: 'previous music credit' }];
    }, project.revision);
  }
  return { directory, project, requests, request, get engine() { return engine; },
    submit(params = {}, projectId = project.id) { return engine.handle('job_submit', { projectId, type: 'audio-generate', params: { kind: 'music', prompt: 'Original test music', ...params } }); },
    list() { return engine.handle('audio_generations', { projectId: project.id, action: 'list' }); },
    current() { return engine.handle('project_get', { projectId: project.id }); },
    setDownload(handler) { download = handler; }, setPoll(handler) { poll = handler; }, setStates(value) { states = value; }, setFailure(value) { failure = value; },
    async app() { return app ||= await startServer({ engine, port: 0,
      maintenanceOptions: { feedSources: [], fetchImpl: async () => { throw new Error('test forbids remote maintenance'); } },
      audioTemplateOptions: { dataDir: join(directory, 'audio-templates') } }); },
    async reopen() { await app?.close(); app = null; await engine.close(); engine = await createEngine(engineOptions); },
  };
}
function outputFor(f, job) { return f.engine.store.state.jobs.find(item => item.id === job.id).audioOutputDir; }
async function files(directory) { return readdir(directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; }); }
async function manualMusic(f, musicPath, extra = {}) {
  const project = await f.current();
  return f.engine.handle('timeline_update', { projectId: project.id, revision: project.revision, clips: project.clips, musicPath, ...extra });
}

for (const [kind, action] of [['music', 'retry_save'], ['sfx', 'resume']]) {
  test(`${kind} keeps the same request ID and recovers by ${action} without a second paid request`, { timeout: 30000 }, async t => {
    const f = await fixture(t);
    const input = { projectId: f.project.id, type: 'audio-generate', clientRequestId: `original-${kind}`,
      params: { kind, prompt: 'Original test audio', ...(kind === 'sfx' ? { promptInfluence: 0.5, loop: true } : { forceInstrumental: false }) } };
    if (action === 'retry_save') f.setDownload(() => new Response(null, { status: 503 }));
    else f.setPoll(() => new Response(null, { status: 503 }));
    const [accepted, duplicate] = await Promise.all([f.engine.handle('job_submit', input), f.engine.handle('job_submit', input)]);
    assert.equal(accepted.id, duplicate.id);
    const failed = await until(f.engine, accepted.id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.recovery[action === 'resume' ? 'canResume' : 'canRetrySave'], true, failed.error);
    publicSafe(failed);
    f.setDownload(null); f.setPoll(null);
    await f.reopen();
    const queried = await f.engine.handle('job_status', { clientRequestId: input.clientRequestId });
    assert.equal(queried.id, accepted.id);
    assert.equal((await f.engine.handle('job_submit', input)).id, queried.id);
    await assert.rejects(f.engine.handle('job_submit', { ...input, params: { ...input.params, prompt: 'Changed prompt' } }),
      error => error.code === 'CLIENT_REQUEST_CONFLICT');
    const before = f.requests.length;
    const next = await f.engine.handle('job_recover', { jobId: queried.id, action });
    const saved = await until(f.engine, next.id);
    assert.equal(saved.status, 'completed', saved.error);
    assert.equal(saved.id, accepted.id);
    assert.equal(saved.result.kind, kind);
    assert.deepEqual(await readFile(saved.result.path), audio);
    assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
    if (action === 'retry_save') assert.equal(f.requests.length - before, 1);
    assert.deepEqual(await f.current(), f.project);
    publicSafe(saved);
  });
}
test('F20 settings are separate, write-only, atomic, restart-persistent and explicitly clearable', { timeout: 30000 }, async t => {
  const f = await fixture(t), saved = await f.engine.settingsUpdate({ quality: 'draft' });
  assert.equal(saved.audioApiKeyConfigured, true); assert.equal(saved.audioApiKey, undefined); publicSafe(saved);
  const before = structuredClone(f.engine.store.state.settings);
  await assert.rejects(f.engine.settingsUpdate({ audioApiKey: 'bad\nkey', quality: 'production' }), /API Key/);
  assert.deepEqual(f.engine.store.state.settings, before);
  await f.reopen(); assert.equal(f.engine.store.state.settings.audioApiKey, KEY);
  const listed = await f.list(); assert.equal(listed.provider.available, true); publicSafe(listed);
  await f.engine.settingsUpdate({ audioApiKey: '' });
  await assert.rejects(f.submit(), /API Key/);
  await f.reopen(); assert.equal(f.engine.store.state.settings.audioApiKey, '');
  assert.equal((await f.list()).provider.available, false);
  assert.equal(f.requests.length, 0, 'TTS/image/video keys cannot stand in for audio');
});

test('native queue, HTTP, Harness and MCP share real music/SFX candidates with no automatic project adoption', { timeout: 30000 }, async t => {
  const f = await fixture(t, { timeline: true }), app = await f.app(), proxy = createRemoteEngine(app.url);
  const submitted = await proxy.handle('job_submit', { projectId: f.project.id, type: 'audio-generate',
    params: { kind: 'music', prompt: 'Original film score', seconds: 3.1235, forceInstrumental: false } });
  publicSafe(submitted);
  const music = await until(f.engine, submitted.id); assert.equal(music.status, 'completed', music.error); publicSafe(music);
  const sfx = await until(f.engine, (await f.submit({ kind: 'sfx', prompt: 'Gentle chime', seconds: 0.5, promptInfluence: 0.8, loop: true })).id);
  assert.equal(sfx.status, 'completed', sfx.error);
  const posts = f.requests.filter(row => row.method === 'POST'); assert.equal(posts.length, 2);
  assert.deepEqual(posts.map(row => [row.url, row.body]), [
    [`https://queue.fal.run/${MUSIC}`, { prompt: 'Original film score', music_length_ms: 3124, force_instrumental: false, output_format: 'mp3_44100_128', enable_safety_checker: true }],
    [`https://queue.fal.run/${SFX}`, { text: 'Gentle chime', duration_seconds: 0.5, prompt_influence: 0.8, loop: true, output_format: 'mp3_44100_128', enable_safety_checker: true }],
  ]);
  for (const candidate of [music.result, sfx.result]) {
    assert.deepEqual(await readFile(candidate.path), audio); assert.equal(candidate.duration, 2);
    assert.equal(candidate.sampleRate, 44100); assert.equal(candidate.channels, 1);
    assert.equal(candidate.sha256, createHash('sha256').update(audio).digest('hex'));
  }
  assert.ok(f.requests.some(row => row.url.includes('/elevenlabs/music/requests/f20_1/status')));
  assert.ok(f.requests.some(row => row.url.includes('/elevenlabs/sound-effects/requests/f20_2/status')));
  assert.ok(!f.requests.some(row => /\/v(?:2\.5|3)\/requests\//.test(row.url)));
  assert.deepEqual(await f.current(), f.project);
  const definition = toolDefinitions.find(item => item.name === 'audio_generations'); assert.ok(definition);
  assert.deepEqual(definition.inputSchema.properties.action.enum, ['list', 'import', 'set-music']);
  const native = createToolRegistrations(f.engine, [definition])[0];
  assert.equal(native.name, 'eac_audio_generations'); assert.equal(native.isConcurrencySafe(), false);
  const list = await native.execute({ action: 'list', projectId: f.project.id });
  assert.deepEqual(await proxy.handle('audio_generations', { action: 'list', projectId: f.project.id }), list);
  publicSafe(list); publicSafe(await f.engine.state({ includeTemplates: false }));
  const range = await fetch(`${app.url}/api/files?path=${encodeURIComponent(music.result.path)}`, { headers: { range: 'bytes=0-43' } });
  assert.equal(range.status, 206); assert.equal((await range.arrayBuffer()).byteLength, 44);
  for (const method of ['DELETE', 'PUT', 'PATCH']) assert.equal((await fetch(`${app.url}/api/projects/${f.project.id}/audio-generations`, { method })).status, 405);
  assert.equal((await fetch(`${app.url}/api/tools/audio_generations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 404);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcp = createMcpServer({ endpoint: app.url }), client = new Client({ name: 'f20-integration', version: '1' });
  t.after(async () => { await client.close(); await mcp.close(); });
  await mcp.connect(serverTransport); await client.connect(clientTransport);
  assert.ok((await client.listTools()).tools.some(item => item.name === 'audio_generations'));
  const result = await client.callTool({ name: 'audio_generations', arguments: { action: 'list', projectId: f.project.id } });
  assert.ok(!result.isError, JSON.stringify(result)); assert.deepEqual(JSON.parse(result.content[0].text), list);
  const invalid = await client.callTool({ name: 'audio_generations', arguments: { action: 'delete', projectId: f.project.id } });
  assert.equal(invalid.isError, true);
});

test('audio routing URI-encodes project IDs and forwards explicit import/set-music without hidden arguments', async () => {
  const projectId = 'p /?#中文', path = '/api/projects/p%20%2F%3F%23%E4%B8%AD%E6%96%87/audio-generations', calls = [];
  const proxy = createRemoteEngine('http://127.0.0.1:4173', async (url, init) => { calls.push([url, init.method, init.body ? JSON.parse(init.body) : undefined]); return json({ ok: true }); });
  for (const action of ['list', 'import', 'set-music']) {
    const args = { action, projectId, jobId: 'j /1', revision: 7 };
    assert.deepEqual(mcpRoute('audio_generations', args), action === 'list' ? ['GET', path] : ['POST', path, args]);
    await proxy.handle('audio_generations', args);
    assert.deepEqual(calls.at(-1), [`http://127.0.0.1:4173${path}`, action === 'list' ? 'GET' : 'POST', action === 'list' ? undefined : args]);
  }
  assert.throws(() => mcpRoute('audio_generations', { action: 'delete' }), /list.*import.*set-music/);
});

test('explicit adoption enforces project/hash/revision/type, preserves prior media and is idempotent', { timeout: 30000 }, async t => {
  const f = await fixture(t, { timeline: true }), app = await f.app(), proxy = createRemoteEngine(app.url);
  const music = await until(f.engine, (await f.submit()).id), sfx = await until(f.engine, (await f.submit({ kind: 'sfx', prompt: 'Rain' })).id);
  assert.equal(music.status, 'completed', music.error); assert.equal(sfx.status, 'completed', sfx.error);
  const other = await f.engine.handle('project_create', { title: 'Other project' });
  const adopt = (action, jobId, revision, projectId = f.project.id) => proxy.handle('audio_generations', { action, jobId, revision, projectId });
  await assert.rejects(adopt('import', music.id, other.revision, other.id), /不属于/);
  await assert.rejects(adopt('import', music.id, f.project.revision - 1), /修订/);
  await assert.rejects(adopt('import', music.id, undefined), /修订/);
  await assert.rejects(adopt('set-music', sfx.id, f.project.revision), /仅音乐/);
  const imported = await adopt('import', sfx.id, f.project.revision);
  assert.equal(imported.assets.length, f.project.assets.length + 1); assert.equal(imported.revision, f.project.revision + 1);
  assert.equal(imported.musicPath, f.project.musicPath); assert.equal(imported.musicSelectionRevision, f.project.musicSelectionRevision);
  assert.equal(imported.musicStart, 0.4); assert.equal(imported.voicePath, f.project.voicePath); assert.deepEqual(imported.clips, f.project.clips);
  assert.deepEqual(await adopt('import', sfx.id, imported.revision), imported);
  const selected = await adopt('set-music', music.id, imported.revision);
  assert.equal(selected.musicPath, music.result.path); assert.equal(selected.musicStart, 0);
  assert.equal(selected.musicSelectionRevision, imported.musicSelectionRevision + 1); assert.equal(selected.revision, imported.revision + 1);
  assert.equal(selected.assets.length, f.project.assets.length + 2); assert.deepEqual(selected.clips, f.project.clips); assert.equal(selected.voicePath, f.project.voicePath);
  for (const asset of f.project.assets) assert.ok(selected.assets.some(item => item.id === asset.id));
  assert.deepEqual(selected.credits, [{ type: 'video', text: 'keep original visual credit' }]);
  assert.deepEqual(await adopt('set-music', music.id, selected.revision), selected);
  const corrupt = Buffer.from(audio); corrupt[corrupt.length - 1] ^= 255; await writeFile(music.result.path, corrupt);
  await assert.rejects(adopt('import', music.id, selected.revision), /已变化/);
  // The HTTP response omits undefined properties; compare the same public JSON representation.
  assert.deepEqual(JSON.parse(JSON.stringify(await f.current())), selected);
  await f.reopen(); assert.deepEqual(JSON.parse(JSON.stringify(await f.current())), selected);
  assert.equal((await f.list()).jobs.find(job => job.id === music.id).remote.id, music.remote.id);
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 2);
});
function gate(t) {
  const hold = Promise.withResolvers();
  t.after(() => hold.resolve());
  return hold;
}
async function aborted(signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
}
function streamHold(t, f) {
  const entered = gate(t), release = gate(t), receipt = { cancelled: false };
  f.setDownload(async ({ signal }) => new Response(new ReadableStream({
    async start(controller) {
      const abort = () => { receipt.cancelled = true; try { controller.error(signal.reason); } catch {} };
      signal.addEventListener('abort', abort, { once: true });
      controller.enqueue(audio.subarray(0, 4096)); entered.resolve();
      await release.promise;
      signal.removeEventListener('abort', abort);
      if (!signal.aborted) { controller.enqueue(audio.subarray(4096)); controller.close(); }
    },
    cancel() { receipt.cancelled = true; },
  }), { headers: { 'content-type': 'audio/mpeg' } }));
  return { entered, release, receipt };
}

test('polling and partial-download cancellation clean private files, reject unfinished adoption and never repeat POST', { timeout: 40000 }, async t => {
  for (const phase of ['poll', 'download']) await t.test(phase, async t => {
    const f = await fixture(t), entered = gate(t);
    let held;
    if (phase === 'poll') f.setPoll(async ({ signal }) => { entered.resolve(); await aborted(signal); });
    else held = streamHold(t, f);
    const job = await f.submit();
    await within((held?.entered || entered).promise, `${phase} entered`);
    const running = await f.engine.handle('job_status', { jobId: job.id });
    assert.equal(running.status, 'running'); assert.ok(running.remote.id); publicSafe(running);
    await assert.rejects(f.engine.handle('audio_generations', { projectId: f.project.id, action: 'import', jobId: job.id, revision: f.project.revision }), /未完成/);
    await f.engine.handle('job_cancel', { jobId: job.id });
    const cancelled = await until(f.engine, job.id);
    assert.equal(cancelled.status, 'cancelled', cancelled.error); assert.equal(cancelled.result, undefined); publicSafe(cancelled);
    assert.deepEqual(await files(outputFor(f, job)), []);
    if (held) { assert.equal(held.receipt.cancelled, true); held.release.resolve(); }
    await f.reopen(); assert.equal((await f.engine.handle('job_status', { jobId: job.id })).status, 'cancelled');
    assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
    assert.deepEqual(await f.current(), f.project);
  });
});

test('queued audio refuses changed credentials and provider errors remain redacted across all public views', { timeout: 30000 }, async t => {
  const f = await fixture(t), entered = gate(t);
  f.setPoll(async ({ signal }) => { entered.resolve(); await aborted(signal); });
  const first = await f.submit(); await within(entered.promise, 'first queue occupant');
  const queued = await f.submit({ kind: 'sfx', prompt: 'Queued secret-bound request' }); assert.equal(queued.status, 'queued');
  await f.engine.settingsUpdate({ audioApiKey: 'different-audio-test-key' });
  await f.engine.handle('job_cancel', { jobId: first.id });
  const rejected = await until(f.engine, queued.id);
  assert.equal(rejected.status, 'failed'); assert.match(rejected.error, /(?:配置|设置).*变化|密钥/);
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
  await f.engine.settingsUpdate({ audioApiKey: KEY }); f.setPoll(null); f.setFailure('provider');
  const failed = await until(f.engine, (await f.submit()).id); assert.equal(failed.status, 'failed'); publicSafe(failed);
  assert.deepEqual(await files(outputFor(f, failed)), []);
  publicSafe(await f.list()); publicSafe(await f.engine.state({ includeTemplates: false }));
  const app = await f.app(); publicSafe(await (await fetch(`${app.url}/api/state?includeTemplates=false`)).json());
  await f.reopen(); assert.equal(f.requests.filter(row => row.method === 'POST').length, 2);
  assert.deepEqual(await f.current(), f.project);
});

test('close cancels running downloads and queued work, durably cleans stages and never resumes paid work', { timeout: 30000 }, async t => {
  const f = await fixture(t), held = streamHold(t, f), first = await f.submit();
  await within(held.entered.promise, 'download start before close');
  const queued = await f.submit({ kind: 'sfx', prompt: 'Do not run after close' });
  await within(f.engine.close(), 'close during download'); held.release.resolve();
  assert.equal(held.receipt.cancelled, true);
  for (const job of [first, queued]) assert.equal((await f.engine.handle('job_status', { jobId: job.id })).status, 'cancelled');
  assert.deepEqual(await files(outputFor(f, first)), []);
  await f.reopen(); assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
  assert.deepEqual(await f.current(), f.project);
});

test('startup cleans interrupted/failed/cancelled owned stages only and retains completed results without remote resubmission', { timeout: 30000 }, async t => {
  const f = await fixture(t), complete = await until(f.engine, (await f.submit()).id);
  assert.equal(complete.status, 'completed', complete.error);
  await f.engine.close();
  const disk = JSON.parse(await readFile(f.engine.store.file, 'utf8')), jobs = [];
  for (const status of ['queued', 'running', 'failed', 'cancelled']) {
    const id = randomUUID(), directory = join(f.directory, 'data', 'outputs', f.project.id, id, 'audio-generation');
    await mkdir(join(directory, '.stage-Ab1234'), { recursive: true });
    await writeFile(join(directory, 'candidate.mp3'), audio); await writeFile(join(directory, '.stage-Ab1234', 'partial.mp3'), audio.subarray(0, 200));
    await writeFile(join(directory, 'keep-me.txt'), 'unrelated file retained');
    const job = { id, projectId: f.project.id, type: 'audio-generate', status, params: disk.jobs[0].params,
      audioOutputDir: await realpath(directory), createdAt: new Date().toISOString() };
    disk.jobs.push(job); jobs.push(job);
  }
  const foreignDirectory = join(f.directory, 'foreign-owner', 'audio-generation');
  await mkdir(foreignDirectory, { recursive: true }); await writeFile(join(foreignDirectory, 'candidate.mp3'), audio);
  const foreign = { ...structuredClone(jobs[2]), id: randomUUID(), audioOutputDir: await realpath(foreignDirectory) }; disk.jobs.push(foreign);
  await writeFile(f.engine.store.file, JSON.stringify(disk, null, 2));
  await f.reopen();
  for (const job of jobs) {
    const current = await f.engine.handle('job_status', { jobId: job.id });
    assert.equal(current.status, job.status === 'cancelled' ? 'cancelled' : 'failed');
    assert.deepEqual(await files(job.audioOutputDir), ['keep-me.txt']); publicSafe(current);
  }
  assert.deepEqual(await readFile(complete.result.path), audio);
  assert.deepEqual(await readFile(join(foreignDirectory, 'candidate.mp3')), audio, 'startup cannot delete an unrelated directory');
  assert.equal((await f.engine.handle('job_status', { jobId: complete.id })).status, 'completed');
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
});

test('HTTP keeps stages and noncompleted candidates private under broad or changed roots and only serves exact completed results', { timeout: 30000 }, async t => {
  const f = await fixture(t), app = await f.app(), held = streamHold(t, f);
  await f.engine.settingsUpdate({ outputRoot: f.directory });
  const job = await f.submit(); await within(held.entered.promise, 'private staged download');
  const directory = outputFor(f, job), sibling = join(directory, 'private-note.txt'); await writeFile(sibling, SIGNED);
  const stage = (await files(directory)).find(name => name.startsWith('.stage-')); assert.ok(stage);
  const staged = join(directory, stage, 'candidate.mp3');
  const get = file => fetch(`${app.url}/api/files?path=${encodeURIComponent(file)}`);
  assert.equal((await get(staged)).status, 403); assert.equal((await get(sibling)).status, 403);
  assert.equal((await get(f.engine.store.file)).status, 403);
  held.release.resolve(); const completed = await until(f.engine, job.id); assert.equal(completed.status, 'completed', completed.error);
  assert.equal((await get(completed.result.path)).status, 200); assert.equal((await get(sibling)).status, 403);
  await f.engine.settingsUpdate({ outputRoot: join(f.directory, 'changed-output') });
  assert.equal((await get(completed.result.path)).status, 200); assert.equal((await get(sibling)).status, 403);
  await f.engine.store.enqueue(async () => {
    f.engine.store.state.projects = f.engine.store.state.projects.filter(project => project.id !== f.project.id);
    await f.engine.store.writeState(f.engine.store.state);
  });
  assert.equal((await get(completed.result.path)).status, 403);
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
});

// Intercept only to establish a bounded write barrier. The failure itself comes
// from Store.writeState's real fs.rename against an actual state.json directory.
async function manifestFault(t, f, matches) {
  const original = f.engine.store.writeState.bind(f.engine.store), entered = gate(t), release = gate(t);
  const stateFile = f.engine.store.file, backup = join(f.directory, 'retained-state-before-fault.json');
  let armed = true, active = false, restored = false;
  const failures = [];
  f.engine.store.writeState = async candidate => {
    if (armed && matches(candidate)) {
      armed = false;
      await rename(stateFile, backup); await mkdir(stateFile); active = true;
      entered.resolve(structuredClone(candidate)); await within(release.promise, 'manifest write barrier release');
    }
    try { return await original(candidate); }
    catch (error) {
      failures.push({ code: error.code, syscall: error.syscall, path: error.path, dest: error.dest }); throw error;
    }
  };
  const restore = async () => {
    if (restored) return; restored = true;
    f.engine.store.writeState = original;
    if (active) { await rm(stateFile, { recursive: true }); await copyFile(backup, stateFile); }
    await writeFile(join(f.directory, 'rename-faults.json'), JSON.stringify(failures, null, 2));
  };
  t.after(async () => { release.resolve(); await f.engine.store.tail.catch(() => {}); await restore(); });
  return { entered, release, failures, backup, restore };
}

test('running manifest rename failure prevents POST and is reconciled locally without admitting the queued job again', { timeout: 30000 }, async t => {
  const f = await fixture(t), fault = await manifestFault(t, f, state => state.jobs.some(job => job.type === 'audio-generate' && job.status === 'running'));
  const job = await f.submit(); await within(fault.entered.promise, 'running durable admission');
  assert.equal((await f.engine.handle('job_status', { jobId: job.id })).status, 'queued'); assert.equal(f.requests.length, 0);
  fault.release.resolve();
  const pending = await until(f.engine, job.id, job => job.persistence?.pending);
  assert.equal(pending.status, 'queued'); assert.equal(pending.result, undefined); publicSafe(pending);
  assert.ok(fault.failures.length >= 1); assert.ok(fault.failures.every(row => row.syscall === 'rename'));
  assert.equal(f.requests.length, 0);
  await fault.restore();
  await f.engine.settingsUpdate({ quality: 'draft' });
  assert.equal((await f.engine.handle('job_status', { jobId: job.id })).persistence.pending, true);
  const disk = JSON.parse(await readFile(f.engine.store.file, 'utf8')); assert.equal(disk.jobs.find(row => row.id === job.id).status, 'queued');
  const next = await until(f.engine, (await f.submit({ kind: 'sfx', prompt: 'Wake the pump without repeating failed admission' })).id);
  assert.equal(next.status, 'completed', next.error);
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1, 'only the new job may reach the provider');
  const repaired = await f.engine.handle('job_status', { jobId: job.id });
  assert.equal(repaired.persistence.pending, false);
  assert.equal(repaired.status, 'failed');
  await f.engine.close();
  const reconciled = JSON.parse(await readFile(f.engine.store.file, 'utf8')).jobs.find(row => row.id === job.id);
  assert.equal(reconciled.status, 'failed'); assert.match(reconciled.error, /保存失败/);
  await f.reopen(); assert.equal(f.requests.filter(row => row.method === 'POST').length, 1); assert.equal((await f.engine.handle('job_status', { jobId: job.id })).persistence.pending, false);
});

test('terminal manifest rename failure never exposes optimistic completion through status/state/list/HTTP and never repeats POST', { timeout: 30000 }, async t => {
  const f = await fixture(t), app = await f.app(), fault = await manifestFault(t, f, state => state.jobs.some(job => job.type === 'audio-generate' && job.status === 'completed'));
  const job = await f.submit(); const proposed = await within(fault.entered.promise, 'terminal durability barrier');
  const candidate = proposed.jobs.find(row => row.id === job.id).result;
  assert.deepEqual(await readFile(candidate.path), audio);
  const inspect = async () => {
    const status = await f.engine.handle('job_status', { jobId: job.id }), list = await f.list(), state = await f.engine.state({ includeTemplates: false });
    for (const row of [status, list.jobs.find(row => row.id === job.id), state.jobs.find(row => row.id === job.id)]) {
      assert.equal(row.status, 'running'); assert.equal(row.result, undefined); publicSafe(row);
    }
    const response = await fetch(`${app.url}/api/files?path=${encodeURIComponent(candidate.path)}`); assert.equal(response.status, 403);
  };
  await inspect(); fault.release.resolve();
  const pending = await until(f.engine, job.id, row => row.persistence?.pending); assert.equal(pending.status, 'running');
  await inspect(); assert.ok(fault.failures.some(row => row.syscall === 'rename'));
  await fault.restore(); await f.engine.settingsUpdate({ quality: 'draft' });
  const saved = JSON.parse(await readFile(f.engine.store.file, 'utf8')).jobs.find(row => row.id === job.id);
  assert.equal(saved.status, 'running'); assert.equal(saved.result, undefined);
  await f.engine.close(); await f.reopen();
  const durable = await f.engine.handle('job_status', { jobId: job.id });
  assert.equal(durable.status, 'completed');
  assert.equal(durable.persistence.pending, false);
  assert.deepEqual(await readFile(durable.result.path), audio);
  assert.equal(await f.engine.canServeFile(durable.result.path), true);
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
});

async function assignmentBarrier(t, f, matches) {
  const original = f.engine.store.updateProject.bind(f.engine.store), entered = gate(t), release = gate(t);
  let once = true;
  f.engine.store.updateProject = async (id, change, ...args) => {
    if (once && id === f.project.id) {
      const before = f.engine.store.project(id), probe = structuredClone(before);
      change(probe);
      if (matches(probe, before)) { once = false; entered.resolve(probe); await within(release.promise, 'generated music assignment'); }
    }
    return original(id, change, ...args);
  };
  t.after(() => { release.resolve(); f.engine.store.updateProject = original; });
  return { entered, release };
}

test('B17 compose commits retain generated assets while manual A-to-B-to-A selections or clear win inside the write', { timeout: 40000 }, async t => {
  for (const selection of ['A-B-A', 'clear']) await t.test(selection, async t => {
    const f = await fixture(t, { timeline: true }), barrier = await assignmentBarrier(t, f,
      (after, before) => after.assets.some(asset => asset.name === 'music.wav' && !before.assets.some(old => old.path === asset.path)));
    const job = await f.engine.handle('job_submit', { projectId: f.project.id, type: 'compose', params: { duration: 1 } });
    const proposed = await within(barrier.entered.promise, 'compose generated asset write');
    const generated = proposed.assets.find(asset => asset.name === 'music.wav'); assert.ok(generated);
    assert.ok((await readFile(generated.path)).length > 1000);
    let selected;
    if (selection === 'A-B-A') { await manualMusic(f, otherAudio); selected = await manualMusic(f, audioPath, { musicStart: 0.6 }); }
    else selected = await manualMusic(f, '');
    assert.equal(selected.musicSelectionRevision, f.project.musicSelectionRevision + (selection === 'A-B-A' ? 2 : 1));
    barrier.release.resolve(); const result = await until(f.engine, job.id); assert.equal(result.status, 'completed', result.error);
    assert.equal(result.result.musicAssigned, false);
    const after = await f.current();
    assert.equal(after.musicPath, selected.musicPath); assert.equal(after.musicStart, selected.musicStart);
    assert.equal(after.musicSelectionRevision, selected.musicSelectionRevision); assert.deepEqual(after.credits, selected.credits);
    assert.deepEqual(after.clips, selected.clips); assert.equal(after.voicePath, selected.voicePath);
    assert.ok(after.assets.some(asset => asset.path === generated.path));
    for (const asset of selected.assets) assert.ok(after.assets.some(row => row.id === asset.id));
  });
});

test('B17 real stock HTTP download retains new media and attribution while a newer manual clear keeps selection and credits', { timeout: 30000 }, async t => {
  const f = await fixture(t, { timeline: true }), entered = gate(t), release = gate(t), requests = [];
  const mediaServer = createServer(async (request, response) => {
    requests.push(request.url); response.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': audio.length });
    response.write(audio.subarray(0, 4096)); entered.resolve(); await release.promise; response.end(audio.subarray(4096));
  });
  await new Promise(resolve => mediaServer.listen(0, '127.0.0.1', resolve));
  t.after(async () => { release.resolve(); await new Promise(resolve => { mediaServer.close(resolve); mediaServer.closeAllConnections(); }); });
  const downloadUrl = `http://127.0.0.1:${mediaServer.address().port}/stock.mp3`, originalFetch = globalThis.fetch;
  globalThis.fetch = (value, options) => String(value).startsWith('https://api.jamendo.com/v3.0/tracks/?')
    ? Promise.resolve(json({ headers: { code: 0 }, results: [{ id: 'f20stock', name: 'Retained stock fixture', artist_name: 'Fixture artist',
      duration: 2, audiodownload: downloadUrl, shareurl: 'https://www.jamendo.com/track/f20stock', license_ccurl: 'https://creativecommons.org/licenses/by/4.0/' }] }))
    : originalFetch(value, options);
  t.after(() => { globalThis.fetch = originalFetch; });
  await f.engine.settingsUpdate({ jamendoClientId: 'local-fixture-only' });
  const job = await f.engine.handle('job_submit', { projectId: f.project.id, type: 'stock-download', params: { provider: 'jamendo', kind: 'music', id: 'f20stock', setAsMusic: true } });
  await within(entered.promise, 'actual stock HTTP bytes before manual change');
  const selected = await manualMusic(f, ''); release.resolve();
  const completed = await until(f.engine, job.id); assert.equal(completed.status, 'completed', completed.error);
  assert.deepEqual(await readFile(completed.result.path), audio); assert.equal(requests.length, 1);
  // Downloads expose the requested output path and the imported asset's canonical path.
  assert.equal(completed.result.assetPath, await realpath(completed.result.path));
  const after = await f.current(), asset = after.assets.find(asset => asset.path === completed.result.assetPath);
  assert.ok(asset); assert.equal(asset.source.author, 'Fixture artist'); assert.match(asset.source.license, /creativecommons/);
  assert.equal(after.musicPath, selected.musicPath); assert.equal(after.musicStart, selected.musicStart);
  assert.equal(after.musicSelectionRevision, selected.musicSelectionRevision); assert.deepEqual(after.credits, selected.credits);
  assert.equal(after.voicePath, selected.voicePath); assert.deepEqual(after.clips, selected.clips);
});


test('B17 same-candidate reselection resets nonzero offset, remains idempotent when satisfied, and wins against in-flight compose', { timeout: 40000 }, async t => {
  const f = await fixture(t, { timeline: true }), generated = await until(f.engine, (await f.submit()).id);
  assert.equal(generated.status, 'completed', generated.error);
  const candidate = generated.result.path;
  const offset = await manualMusic(f, candidate, { musicStart: 0.65 });
  assert.equal(offset.musicPath, candidate); assert.equal(offset.musicStart, 0.65);
  const reset = await f.engine.handle('audio_generations', { projectId: f.project.id, action: 'set-music', jobId: generated.id, revision: offset.revision });
  assert.equal(reset.musicPath, candidate); assert.equal(reset.musicStart, 0);
  assert.equal(reset.musicSelectionRevision, offset.musicSelectionRevision + 1);
  assert.equal(reset.revision, offset.revision + 1);
  assert.equal(reset.assets.filter(asset => asset.path === candidate).length, 1);
  const noop = await f.engine.handle('audio_generations', { projectId: f.project.id, action: 'set-music', jobId: generated.id, revision: reset.revision });
  assert.deepEqual(noop, reset);
  const barrier = await assignmentBarrier(t, f,
    (after, before) => after.assets.some(asset => asset.name === 'music.wav' && !before.assets.some(old => old.path === asset.path)));
  const compose = await f.engine.handle('job_submit', { projectId: f.project.id, type: 'compose', params: { duration: 1 } });
  const proposed = await within(barrier.entered.promise, 'same-candidate compose assignment');
  const producedAsset = proposed.assets.find(asset => asset.name === 'music.wav'); assert.ok(producedAsset);
  const selectedAgain = await f.engine.handle('audio_generations', { projectId: f.project.id, action: 'set-music', jobId: generated.id,
    revision: (await f.current()).revision });
  assert.equal(selectedAgain.musicPath, candidate); assert.equal(selectedAgain.musicStart, 0);
  assert.equal(selectedAgain.musicSelectionRevision, reset.musicSelectionRevision + 1);
  assert.equal(selectedAgain.assets.filter(asset => asset.path === candidate).length, 1);
  barrier.release.resolve();
  const finished = await until(f.engine, compose.id); assert.equal(finished.status, 'completed', finished.error);
  assert.equal(finished.result.musicAssigned, false);
  const after = await f.current();
  assert.equal(after.musicPath, candidate); assert.equal(after.musicStart, 0);
  assert.equal(after.musicSelectionRevision, selectedAgain.musicSelectionRevision);
  assert.ok(after.assets.some(asset => asset.path === candidate)); assert.ok(after.assets.some(asset => asset.path === producedAsset.path));
  assert.deepEqual(after.clips, reset.clips); assert.equal(after.voicePath, reset.voicePath);
});

test('audio cancellation before completed-manifest rename wins, awaits work, cleans the candidate and stays consistent', { timeout: 35000 }, async t => {
  const f = await fixture(t), app = await f.app(), entered = gate(t), release = gate(t);
  const originalWriteState = f.engine.store.writeState.bind(f.engine.store);
  let barrierUsed = false, forwardedOptions, candidatePath;
  f.engine.store.writeState = async (state, ...options) => {
    const row = state.jobs.find(job => job.type === 'audio-generate' && job.status === 'completed');
    if (!barrierUsed && row) {
      barrierUsed = true; forwardedOptions = options[0]; candidatePath = row.result?.path;
      entered.resolve(); await within(release.promise, 'pre-rename cancellation release');
    }
    return originalWriteState(state, ...options);
  };
  const job = await f.submit(); await within(entered.promise, 'completed state before rename');
  assert.equal((await readFile(candidatePath)).byteLength, audio.length);
  const cancelEntered = gate(t), originalHandle = f.engine.handle.bind(f.engine);
  f.engine.handle = (name, args = {}) => {
    const result = originalHandle(name, args);
    if (name === 'job_cancel' && args.jobId === job.id) cancelEntered.resolve();
    return result;
  };
  const cancellation = f.engine.handle('job_cancel', { jobId: job.id });
  await within(cancelEntered.promise, 'job_cancel abort dispatched'); release.resolve();
  const response = await within(cancellation, 'job_cancel awaited active audio work');
  assert.equal(response.status, 'cancelled'); assert.equal(response.result, undefined);
  assert.equal(typeof forwardedOptions?.check, 'function', 'writeState wrapper must forward the new { check } option');
  const status = await f.engine.handle('job_status', { jobId: job.id });
  const listed = await f.list(), state = await f.engine.state({ includeTemplates: false });
  for (const row of [status, listed.jobs.find(item => item.id === job.id), state.jobs.find(item => item.id === job.id)]) {
    assert.equal(row.status, 'cancelled'); assert.equal(row.result, undefined); publicSafe(row);
  }
  const disk = JSON.parse(await readFile(f.engine.store.file, 'utf8')).jobs.find(item => item.id === job.id);
  assert.equal(disk.status, 'cancelled'); assert.equal(disk.result, undefined);
  await assert.rejects(readFile(candidatePath), { code: 'ENOENT' });
  assert.equal((await fetch(`${app.url}/api/files?path=${encodeURIComponent(candidatePath)}`)).status, 403);
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
  f.engine.store.writeState = originalWriteState;
});

test('audio cancellation after completed rename loses to the durable completed result', { timeout: 35000 }, async t => {
  const f = await fixture(t), app = await f.app(), entered = gate(t), release = gate(t);
  const originalWriteState = f.engine.store.writeState.bind(f.engine.store);
  let barrierUsed = false, forwardedOptions, candidatePath;
  f.engine.store.writeState = async (state, ...options) => {
    const row = state.jobs.find(job => job.type === 'audio-generate' && job.status === 'completed');
    if (!barrierUsed && row) {
      barrierUsed = true; forwardedOptions = options[0];
      const result = await originalWriteState(state, ...options);
      candidatePath = row.result?.path; entered.resolve(); await within(release.promise, 'post-rename cancellation release');
      return result;
    }
    return originalWriteState(state, ...options);
  };
  const job = await f.submit(); await within(entered.promise, 'completed state after durable rename');
  assert.equal((await readFile(candidatePath)).byteLength, audio.length);
  const diskBeforeCancel = JSON.parse(await readFile(f.engine.store.file, 'utf8')).jobs.find(item => item.id === job.id);
  assert.equal(diskBeforeCancel.status, 'completed'); assert.equal(diskBeforeCancel.result.path, candidatePath);
  const cancelEntered = gate(t), originalHandle = f.engine.handle.bind(f.engine);
  f.engine.handle = (name, args = {}) => {
    const result = originalHandle(name, args);
    if (name === 'job_cancel' && args.jobId === job.id) cancelEntered.resolve();
    return result;
  };
  const cancellation = f.engine.handle('job_cancel', { jobId: job.id });
  await within(cancelEntered.promise, 'post-rename job_cancel dispatched'); release.resolve();
  const response = await within(cancellation, 'post-rename job_cancel awaited active work');
  assert.equal(response.status, 'completed'); assert.equal(response.result.path, candidatePath);
  assert.equal(typeof forwardedOptions?.check, 'function');
  for (const row of [await f.engine.handle('job_status', { jobId: job.id }), (await f.list()).jobs.find(item => item.id === job.id),
    (await f.engine.state({ includeTemplates: false })).jobs.find(item => item.id === job.id)]) {
    assert.equal(row.status, 'completed'); assert.equal(row.result.path, candidatePath); publicSafe(row);
  }
  const disk = JSON.parse(await readFile(f.engine.store.file, 'utf8')).jobs.find(item => item.id === job.id);
  assert.equal(disk.status, 'completed'); assert.equal(disk.result.path, candidatePath);
  assert.equal((await fetch(`${app.url}/api/files?path=${encodeURIComponent(candidatePath)}`)).status, 200);
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
  f.engine.store.writeState = originalWriteState;
});

test('Store preserves a real rename if injected post-rename cleanup fails and still throws ordinary precommit rename errors', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(root, 'store-cleanup-')), store = new Store(directory);
  const nextState = { version: 1, projects: [], jobs: [], settings: { marker: 'published-before-cleanup' } };
  const originalRemove = fsPromises.rm; let injected = false, observedPublishedBytes = false;
  fsPromises.rm = async (path, ...args) => {
    if (!injected && String(path).startsWith(store.root) && String(path).endsWith('.tmp')) {
      observedPublishedBytes = (await readFile(store.file, 'utf8')) === JSON.stringify(nextState, null, 2);
      injected = true;
      throw Object.assign(new Error(`PRIVATE_CLEANUP_INJECTED ${path}`), { code: 'EIO', path: String(path) });
    }
    return originalRemove(path, ...args);
  };
  syncBuiltinESMExports();
  try {
    await assert.doesNotReject(store.writeState(nextState), 'cleanup after successful rename must not reverse the commit');
  } finally {
    fsPromises.rm = originalRemove; syncBuiltinESMExports();
  }
  assert.equal(injected, true); assert.equal(observedPublishedBytes, true);
  assert.deepEqual(JSON.parse(await readFile(store.file, 'utf8')), nextState);
  assert.ok(Array.isArray(store.cleanupFailures)); assert.ok(store.cleanupFailures.length > 0);
  const summary = JSON.stringify(store.cleanupFailures);
  assert.ok(!summary.includes(store.root)); assert.ok(!summary.includes('PRIVATE_CLEANUP_INJECTED'));
  assert.ok(!summary.includes('.tmp')); assert.ok(!summary.includes('EIO path'));
  const backup = join(directory, 'retained-valid-state.json');
  await rename(store.file, backup); await mkdir(store.file);
  // Compare with the actual file-over-directory failure on this filesystem.
  const probe = join(directory, 'rename-probe');
  await writeFile(probe, 'probe');
  let renameCode;
  await assert.rejects(rename(probe, store.file), error => {
    assert.equal(error.syscall, 'rename');
    assert.ok(['EPERM', 'EACCES', 'EISDIR', 'ENOTDIR'].includes(error.code));
    renameCode = error.code;
    return true;
  });
  await assert.rejects(store.writeState({ ...nextState, settings: { marker: 'must-not-publish' } }), error => {
    assert.equal(error.syscall, 'rename'); assert.equal(error.code, renameCode);
    assert.ok(String(error.path).startsWith(store.file + '.')); assert.equal(error.dest, store.file); return true;
  }, 'ordinary precommit rename failure remains the original filesystem error');
  assert.deepEqual(JSON.parse(await readFile(backup, 'utf8')), nextState);
});
test('actual built workbench plays music/SFX, keeps unsaved timeline drafts and explicitly imports/assigns at 320/390 widths', { timeout: 90000 }, async t => {
  const f = await fixture(t, { timeline: true }), app = await f.app(), browser = await chromium.launch(browserLaunchOptions(chromium));
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } }), errors = [], external = [], writes = [], assets = [], proof = {};
  page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === app.url && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) writes.push({ path: url.pathname, method: request.method(), body: request.postDataJSON() });
  });
  page.on('response', response => { if (new URL(response.url()).pathname.startsWith('/assets/')) assets.push({ url: response.url(), status: response.status() }); });
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(app.url + '/') || /^(data:|blob:|about:)/.test(url)) return route.continue();
    external.push(url); return route.abort();
  });
  const evidence = process.env.EAC_AUDIO_INTEGRATION_EVIDENCE;
  const audioPanel = () => page.getByRole('region', { name: '音乐与音效候选', exact: true });
  try {
    const response = await page.goto(`${app.url}/?view=design&panel=video`); assert.equal(response.status(), 200);
    await page.getByLabel('选择剪辑项目', { exact: true }).selectOption(f.project.id);
    const section = audioPanel();
    await section.getByLabel('音乐描述', { exact: true }).fill('明确标注的本地音乐样本，仅验证候选流程。');
    await section.getByLabel('音频时长', { exact: true }).fill('3.5'); await section.getByLabel('纯音乐', { exact: true }).uncheck();
    const admitted = page.waitForResponse(response => new URL(response.url()).pathname === '/api/jobs' && response.request().method() === 'POST');
    await section.getByRole('button', { name: '生成音乐候选', exact: true }).click();
    const musicSubmission = await (await admitted).json(), music = await until(f.engine, musicSubmission.id);
    assert.equal(music.status, 'completed', music.error);
    await section.getByRole('button', { name: '刷新音频候选', exact: true }).click();
    const musicArticle = section.locator(`[data-audio-generation="${music.id}"]`); await musicArticle.getByLabel('音乐候选试听', { exact: true }).waitFor();
    await section.getByLabel('音频类型', { exact: true }).selectOption('sfx');
    await section.getByLabel('音效描述', { exact: true }).fill('明确标注的本地音效样本。');
    await section.getByLabel('音频时长', { exact: true }).fill('0.5'); await section.getByLabel('提示词影响', { exact: true }).fill('0.8');
    await section.getByLabel('循环音效', { exact: true }).check();
    const sfxAdmitted = page.waitForResponse(response => new URL(response.url()).pathname === '/api/jobs' && response.request().method() === 'POST');
    await section.getByRole('button', { name: '生成音效候选', exact: true }).click();
    const sfxSubmission = await (await sfxAdmitted).json(), sfx = await until(f.engine, sfxSubmission.id);
    assert.equal(sfx.status, 'completed', sfx.error);
    await section.getByRole('button', { name: '刷新音频候选', exact: true }).click();
    const sfxArticle = section.locator(`[data-audio-generation="${sfx.id}"]`);
    await sfxArticle.getByLabel('音效候选试听', { exact: true }).waitFor();
    assert.equal(await sfxArticle.getByRole('button', { name: '设为项目配乐', exact: true }).count(), 0);
    proof.decoded = [];
    for (const [article, name] of [[musicArticle, '音乐候选试听'], [sfxArticle, '音效候选试听']]) {
      const element = article.getByLabel(name, { exact: true });
      await element.evaluate(element => element.load());
      await page.waitForFunction(label => { const element = document.querySelector(`audio[aria-label="${label}"]`); return element?.readyState >= 2 && !element.error; }, name);
      const decoded = await element.evaluate(async element => {
        const context = new AudioContext({ sampleRate: 44100 });
        try {
          const buffer = await context.decodeAudioData(await (await fetch(element.currentSrc)).arrayBuffer());
          await element.play(); return { duration: buffer.duration, channels: buffer.numberOfChannels, sampleRate: buffer.sampleRate, frames: buffer.length, playing: !element.paused };
        } finally { element.pause(); await context.close(); }
      });
      assert.deepEqual(decoded, { duration: 2, channels: 1, sampleRate: 44100, frames: 88200, playing: true }); proof.decoded.push(decoded);
    }
    assert.deepEqual(await f.current(), f.project, 'generating and playing candidates never adopts them');
    assert.equal(writes.filter(row => row.path.endsWith('/audio-generations')).length, 0);
    await page.getByLabel('片段 1 保留时长 / 秒', { exact: true }).fill('1.25');
    await section.getByText('请先保存编排，再提交或采纳候选；当前草稿已保留。', { exact: true }).waitFor();
    for (const article of [musicArticle, sfxArticle]) assert.equal(await article.getByRole('button', { name: '导入音频素材', exact: true }).isDisabled(), true);
    assert.equal(await musicArticle.getByRole('button', { name: '设为项目配乐', exact: true }).isDisabled(), true);
    assert.equal(await section.getByRole('button', { name: '生成音效候选', exact: true }).isDisabled(), true);
    const draftKey = `eac:timeline-draft:${f.project.id}`, draft = await page.evaluate(key => sessionStorage.getItem(key), draftKey);
    assert.equal(JSON.parse(draft).clips[0].duration, 1.25);
    await page.reload();
    await audioPanel().getByText('请先保存编排，再提交或采纳候选；当前草稿已保留。', { exact: true }).waitFor();
    assert.equal(await page.evaluate(key => sessionStorage.getItem(key), draftKey), draft);
    assert.equal(await page.getByLabel('片段 1 保留时长 / 秒', { exact: true }).inputValue(), '1.25');
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === `/api/projects/${f.project.id}/timeline` && response.request().method() === 'PUT');
    await page.getByRole('button', { name: '保存编排', exact: true }).click(); assert.equal((await saved).status(), 200);
    await page.getByText(`已保存 · 修订 ${f.project.revision + 1}`, { exact: true }).waitFor();
    const savedProject = await f.current(); assert.equal(savedProject.clips[0].duration, 1.25);
    await page.waitForFunction(key => sessionStorage.getItem(key) === null, draftKey);
    const importResponse = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/audio-generations') && response.request().method() === 'POST');
    await sfxArticle.getByRole('button', { name: '导入音频素材', exact: true }).click(); assert.equal((await importResponse).status(), 200);
    const imported = await f.current(); assert.equal(imported.assets.length, savedProject.assets.length + 1);
    assert.equal(imported.musicPath, savedProject.musicPath); assert.equal(imported.musicStart, savedProject.musicStart);
    assert.deepEqual(imported.clips, savedProject.clips); assert.equal(imported.voicePath, savedProject.voicePath);
    const assignResponse = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/audio-generations') && response.request().method() === 'POST');
    await musicArticle.getByRole('button', { name: '设为项目配乐', exact: true }).click(); assert.equal((await assignResponse).status(), 200);
    const selected = await f.current();
    assert.equal(selected.musicPath, music.result.path); assert.equal(selected.musicStart, 0);
    assert.equal(selected.musicSelectionRevision, f.project.musicSelectionRevision + 1);
    assert.equal(selected.assets.length, f.project.assets.length + 2); assert.deepEqual(selected.clips, savedProject.clips);
    assert.equal(selected.voicePath, f.project.voicePath);
    for (const original of f.project.assets) assert.ok(selected.assets.some(asset => asset.id === original.id));
    const adoptionWrites = writes.filter(row => row.path.endsWith('/audio-generations'));
    assert.deepEqual(adoptionWrites.map(row => row.body), [
      { action: 'import', jobId: sfx.id, revision: savedProject.revision }, { action: 'set-music', jobId: music.id, revision: imported.revision },
    ]);
    assert.deepEqual(f.requests.filter(row => row.method === 'POST').map(row => row.body), [
      { prompt: '明确标注的本地音乐样本，仅验证候选流程。', music_length_ms: 3500, force_instrumental: false, output_format: 'mp3_44100_128', enable_safety_checker: true },
      { text: '明确标注的本地音效样本。', duration_seconds: 0.5, prompt_influence: 0.8, loop: true, output_format: 'mp3_44100_128', enable_safety_checker: true },
    ]);
    proof.layouts = [];
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: width === 1440 ? 1050 : 844 });
      await section.scrollIntoViewIfNeeded();
      const layout = await section.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { width: innerWidth, documentWidth: document.documentElement.scrollWidth, left: rect.left, right: rect.right,
          overflow: [...element.querySelectorAll('select, textarea, input, button, audio, a')].filter(node => {
            const box = node.getBoundingClientRect(); return box.width && (box.left < -1 || box.right > innerWidth + 1);
          }).map(node => ({ tag: node.tagName, label: node.getAttribute('aria-label') || node.textContent.trim(), left: node.getBoundingClientRect().left, right: node.getBoundingClientRect().right })) };
      });
      proof.layouts.push(layout);
      if (evidence) await page.screenshot({ path: join(evidence, `cloud-audio-built-${width}.png`), fullPage: true });
    }
    assert.ok(assets.some(asset => /\/assets\/index-.+\.js$/.test(asset.url) && asset.status === 200), 'acceptance loads the actual dist entry bundle');
    assert.deepEqual(errors, []); assert.deepEqual(external, []);
    assert.ok(proof.layouts.every(layout => layout.documentWidth <= layout.width + 1 && layout.left >= -1 && layout.right <= layout.width + 1 && layout.overflow.length === 0), JSON.stringify(proof.layouts));
    proof.revision = selected.revision; proof.jobs = [music.id, sfx.id]; proof.noAutoAdoption = true; proof.draftRestoredAfterReload = true; proof.adoptions = adoptionWrites;
  } catch (error) {
    proof.failure = error.stack;
    if (evidence) await page.screenshot({ path: join(evidence, 'cloud-audio-built-failure.png'), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    const receipt = { at: new Date().toISOString(), test: t.name, fixture: f.directory,
      source: 'Actual existing dist served by startServer, real local FFmpeg MP3, local fal protocol fixture; no cloud inference or quality claim.',
      proof, assets, writes, errors, external };
    await writeFile(join(f.directory, 'built-ui-receipt.json'), JSON.stringify(receipt, null, 2));
    if (evidence) await writeFile(join(evidence, 'cloud-audio-built-receipt.json'), JSON.stringify(receipt, null, 2));
    await browser.close();
  }
});

test('actual built settings hide stored audio keys, preserve untouched credentials and clear only the separate audio key', { timeout: 45000 }, async t => {
  const f = await fixture(t), app = await f.app(), browser = await chromium.launch(browserLaunchOptions(chromium));
  const page = await browser.newPage(), writes = [], errors = [];
  page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/settings' && request.method() === 'PUT') writes.push(request.postDataJSON()); });
  try {
    await page.goto(`${app.url}/?view=settings`);
    const input = page.getByLabel('音乐与音效 API Key（fal）', { exact: true });
    await input.waitFor(); assert.equal(await input.inputValue(), ''); assert.equal(await input.getAttribute('type'), 'password');
    assert.ok(!(await page.content()).includes(KEY));
    await page.getByLabel('默认画质', { exact: true }).selectOption('draft');
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/settings' && response.request().method() === 'PUT');
    await page.getByRole('button', { name: '保存设置', exact: true }).click(); assert.equal((await saved).status(), 200);
    assert.equal(Object.hasOwn(writes[0], 'audioApiKey'), false); assert.equal(f.engine.store.state.settings.audioApiKey, KEY);
    await page.getByRole('button', { name: '清除 音乐与音效 API Key（fal）', exact: true }).click();
    const cleared = page.waitForResponse(response => new URL(response.url()).pathname === '/api/settings' && response.request().method() === 'PUT');
    await page.getByRole('button', { name: '保存设置', exact: true }).click(); assert.equal((await cleared).status(), 200);
    assert.equal(writes[1].audioApiKey, '');
    for (const key of ['ttsApiKey', 'imageApiKey', 'videoApiKey']) assert.equal(Object.hasOwn(writes[1], key), false);
    assert.equal(f.engine.store.state.settings.ttsApiKey, 'f20-tts-only'); assert.equal(f.engine.store.state.settings.audioApiKey, '');
    await page.reload(); assert.equal(await input.inputValue(), '');
    await page.getByText('音乐与音效 API Key（fal） 未配置', { exact: true }).waitFor();
    assert.deepEqual(errors, []); assert.equal(f.requests.length, 0);
    const evidence = process.env.EAC_AUDIO_INTEGRATION_EVIDENCE;
    if (evidence) await writeFile(join(evidence, 'cloud-audio-built-settings-receipt.json'), JSON.stringify({ at: new Date().toISOString(), writes, errors, fixture: f.directory, clearOnlyAudio: true, untouchedKeysRetained: true }, null, 2));
  } finally { await browser.close(); }
});
