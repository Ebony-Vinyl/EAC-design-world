import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdir, mkdtemp, readFile, writeFile, rm, realpath, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createEngine, publicGenerationJob } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { runMediaProcess } from '../src/media/index.mjs';
import { normalizeClientRequestId, normalizeGenerationRequest, bindGenerationRequest, replayGenerationRequest, generationCredentialMatches } from '../src/generation-request.mjs';
import { FAL_BASE } from '../src/fal-generation.mjs';
import { toolDefinitions } from '../src/tools.mjs';
import { createRemoteEngine, createToolRegistrations } from '../plugin/host.mjs';
import { mcpRoute } from '../src/mcp.mjs';

const evidence = process.env.EAC_F24_EVIDENCE || 'C:/Users/Administrator/.local/share/opencode/files/docs/eac-template-workflow-2026-12-11T16-29-35-884Z/f24-engine';
const FLUX = 'fal-ai/flux/schnell', GPT = 'openai/gpt-image-2/edit';
const settings = { imageApiBase: FAL_BASE, imageModel: FLUX, imageApiKey: 'fixture-image-key' };
const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const uri = bytes => `data:image/png;base64,${bytes.toString('base64')}`;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const code = expected => error => error.code === expected;
async function fixture(t, work, options = {}) {
  await mkdir(evidence, { recursive: true });
  const directory = await realpath(await mkdtemp(join(evidence, 'identity-')));
  const image = join(directory, 'red.png');
  await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=32x32', '-frames:v', '1', image]);
  const bytes = await readFile(image), requests = [];
  const request = async (value, init = {}) => {
    const url = String(value), method = init.method || 'GET';
    requests.push({ url, method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    if (options.request) return options.request({ url, method, init, bytes, requests });
    if (method === 'POST') return json({ request_id: 'identity_task' });
    if (url.endsWith('/status')) return json({ status: 'COMPLETED' });
    if (url.startsWith('https://v3.fal.media/')) { assert.equal(init.headers?.authorization, undefined); return new Response(bytes); }
    return json({ images: Array.from({ length: requests.find(r => r.method === 'POST').body.num_images || 1 }, () => ({ url: 'https://v3.fal.media/files/identity-fixture/output.png' })) });
  };
  let engine = await createEngine({ dataDir: join(directory, 'data'), falGenerationOptions: { request, pollIntervalMs: 1 }, ...options.engine });
  let app, success = false;
  try {
    const project = await engine.handle('design_project_create', { title: 'F24 identity fixture', kind: 'motion' });
    await engine.settingsUpdate({ ...settings, ...(options.settings || {}) });
    const f = { directory, project, bytes, requests, request,
      get engine() { return engine; },
      input(id, params = {}) { return { projectId: project.id, type: 'image-generate', ...(id !== undefined ? { clientRequestId: id } : {}), params: { prompt: 'Original fixture intent', count: 1, ...params } }; },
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
async function finished(engine, id) {
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    const job = await engine.handle('job_status', { jobId: id });
    if (!['queued', 'running'].includes(job.status) || job.persistence?.pending) return job;
    await new Promise(done => setTimeout(done, 10));
  }
  assert.fail('Generation job did not settle');
}
const posts = f => f.requests.filter(r => r.method === 'POST');

test('ID normalization preserves case and rejects invalid values without coercion', () => {
  assert.equal(normalizeClientRequestId(' \tCase.ID_:-1 \n'), 'Case.ID_:-1');
  assert.equal(normalizeClientRequestId(undefined), undefined);
  assert.equal(normalizeClientRequestId('a'.repeat(128)).length, 128);
  for (const id of [null, '', ' ', 1, {}, [], 'a'.repeat(129), 'a\nb', '中文', 'x/y', 'a\u007f']) assert.throws(() => normalizeClientRequestId(id), code('INVALID_ARGS'));
});

test('tagged input/binding vectors ignore caller key order and caller keys; credential scope excludes selected model', () => {
  const projectId = '11111111-1111-4111-8111-111111111111', jobId = '22222222-2222-4222-8222-222222222222';
  const args = { type: 'image-generate', projectId, params: { prompt: '  A\n B  ', count: 2, apiKey: 'must-not-persist' } };
  const normalized = normalizeGenerationRequest(args, settings);
  const expected = hash(['eac-generation-intent/v1', args.type, 'design', projectId, ['A\n B', 2, '1024x1024', []]]);
  assert.equal(normalized.requestHash, expected);
  assert.equal(normalizeGenerationRequest({ ...args, params: { apiKey: 'different', size: '1024x1024', count: 2, prompt: 'A\n B' } }, settings).requestHash, expected);
  const outputDirectory = resolve('C:/f24-output', projectId, jobId);
  const record = bindGenerationRequest({ ...args, jobId, normalized, settings, outputDirectory, clientRequestId: 'Vector.ID' });
  assert.equal(record.binding.credentialIdentity, hash(['eac-generation-credential/v1', 'imageApiKey', 'fal-queue', FAL_BASE, 'key', settings.imageApiKey]));
  assert.equal(record.binding.bindingHash, hash(['eac-generation-binding/v1', jobId, expected, 'fal-flux-schnell/v1', 'fal', 'fal-queue', FAL_BASE, FLUX, 'imageApiKey', record.binding.credentialIdentity, outputDirectory]));
  assert.equal(generationCredentialMatches(record, { ...settings, imageModel: 'not/the/original/model' }), true);
  assert.equal(generationCredentialMatches(record, { ...settings, imageApiKey: 'changed' }), false);
  assert.equal(generationCredentialMatches(record, { ...settings, imageApiBase: 'https://other.example/v1' }), false);
  assert.ok(!JSON.stringify(record).includes('must-not-persist'));
  assert.throws(() => replayGenerationRequest({ ...args, params: { prompt: 'different' } }, record), code('CLIENT_REQUEST_CONFLICT'));
});

test('unsupported IDs and all invalid ID shapes reject before provider access', t => fixture(t, async f => {
  for (const id of [null, '', 'x/y', 'a'.repeat(129)]) await assert.rejects(f.engine.handle('job_submit', f.input(id)), code('INVALID_ARGS'));
  for (const type of ['render', 'compose', 'voice', 'unknown']) await assert.rejects(f.engine.handle('job_submit', { ...f.input('unsupported'), type, params: {} }), code('INVALID_ARGS'));
  for (const params of [{ prompt: 'x', count: null }, { prompt: 'x', count: '1' }, { prompt: 'x', count: NaN }, { prompt: 'x', references: [] }]) await assert.rejects(f.engine.handle('job_submit', f.input('invalid-input', params)));
  assert.equal(posts(f).length, 0); assert.equal(f.engine.store.state.jobs.length, 0);
}));

test('completed ID replays across current base/key/model/outputRoot and project changes, cleanup, maintenance, close and restart', t => fixture(t, async f => {
  const input = f.input('  Original.ID  ', { apiKey: 'ignored-secret' });
  const admitted = await f.engine.handle('job_submit', input), done = await finished(f.engine, admitted.id);
  assert.equal(done.status, 'completed', done.error);
  const stored = f.engine.store.state.jobs[0], binding = structuredClone(stored.generation.binding);
  assert.equal(stored.params.credentialId, undefined); assert.equal(stored.params.apiKey, undefined);
  await f.engine.settingsUpdate({ imageApiBase: '', imageModel: '', imageApiKey: '', outputRoot: join(f.directory, 'different-output') });
  await f.engine.handle('design_artifact_save', { projectId: f.project.id, name: 'revision.md', revision: 0, content: 'project changed' });
  f.engine.setMaintenanceMode(true);
  assert.equal((await f.engine.handle('job_submit', input)).id, admitted.id);
  await assert.rejects(f.engine.handle('job_submit', f.input('Original.ID', { prompt: 'new intent' })), code('CLIENT_REQUEST_CONFLICT'));
  assert.equal(await f.engine.canServeFile(done.result.candidates[0].path), true);
  assert.deepEqual(stored.generation.binding, binding);
  await f.engine.close();
  assert.equal((await f.engine.handle('job_submit', input)).status, 'completed');
  await assert.rejects(f.engine.handle('job_submit', f.input('new-after-close')), code('ENGINE_CLOSED'));
  await f.restart();
  assert.equal((await f.engine.handle('job_status', { clientRequestId: 'Original.ID' })).id, admitted.id);
  assert.equal((await f.engine.handle('job_submit', input)).id, admitted.id);
  assert.equal(posts(f).length, 1);
}));

test('reference replay needs only original bytes, not cleaned stages; changed bytes/order/project/type conflict', t => fixture(t, async f => {
  const image2 = join(f.directory, 'blue.png');
  await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=32x32', '-frames:v', '1', image2]);
  const other = await readFile(image2), refs = [uri(f.bytes), uri(other)];
  const input = f.input('reference.ID', { referenceImages: refs });
  const admitted = await f.engine.handle('job_submit', input), done = await finished(f.engine, admitted.id);
  assert.equal(done.status, 'completed', done.error);
  assert.deepEqual(await readdir(join(f.engine.store.root, 'image-inputs')), []);
  await f.engine.settingsUpdate({ imageApiBase: '', imageModel: '', imageApiKey: '' });
  assert.equal((await f.engine.handle('job_submit', input)).id, admitted.id);
  for (const changed of [{ ...input, params: { ...input.params, referenceImages: [...refs].reverse() } },
    { ...input, params: { ...input.params, referenceImages: [refs[0], refs[0]] } },
    { ...input, projectId: 'different-project' }, { ...input, type: 'video-generate' }]) {
    await assert.rejects(f.engine.handle('job_submit', changed), code('CLIENT_REQUEST_CONFLICT'));
  }
  await assert.rejects(f.engine.handle('job_submit', f.input('reference.ID')));
  assert.equal(posts(f).length, 1);
}, { settings: { imageModel: GPT } }));

test('legacy no-ID payloads and different IDs remain independent; new no-ID generation retains binding', t => fixture(t, async f => {
  const jobs = [];
  for (const id of [undefined, undefined, 'A', 'a']) jobs.push(await f.engine.handle('job_submit', f.input(id)));
  for (const job of jobs) assert.equal((await finished(f.engine, job.id)).status, 'completed');
  assert.equal(new Set(jobs.map(job => job.id)).size, 4); assert.equal(posts(f).length, 4);
  assert.ok(f.engine.store.state.jobs.every(job => job.generation?.binding));
  assert.equal(jobs[0].clientRequestId, undefined); assert.equal(jobs[2].clientRequestId, 'A');
}));

test('failed and cancelled IDs replay their real terminal job without scheduling a replacement', t => fixture(t, async f => {
  const failed = await f.engine.handle('job_submit', f.input('failed'));
  assert.equal((await finished(f.engine, failed.id)).status, 'failed');
  assert.equal((await f.engine.handle('job_submit', f.input('failed'))).id, failed.id);
  const before = posts(f).length;
  const pending = await f.engine.handle('job_submit', f.input('cancelled'));
  await f.engine.handle('job_cancel', { jobId: pending.id });
  const terminal = await finished(f.engine, pending.id);
  assert.equal(terminal.status, 'cancelled');
  assert.equal((await f.engine.handle('job_submit', f.input('cancelled'))).id, pending.id);
  assert.ok(posts(f).length <= before + 1);
}, { request: async ({ method }) => method === 'POST' ? new Response('private-provider-body', { status: 503 }) : assert.fail('Unexpected provider GET') }));

test('one allowlist projection removes bindings, fingerprints, private paths, inputs and provider bodies at every job boundary', t => fixture(t, async f => {
  const admitted = await f.engine.handle('job_submit', f.input('public.ID'));
  const done = await finished(f.engine, admitted.id);
  assert.equal(done.status, 'completed');
  const internal = f.engine.store.state.jobs[0];
  internal.providerBody = { private: 'provider-body-secret' };
  internal.privatePath = 'C:/secret/private-stage'; internal.params.credentialId = 'credential-private-hash';
  internal.params.referenceImage = 'data:image/png;base64,private';
  const views = [await f.engine.handle('job_status', { jobId: internal.id }), await f.engine.handle('job_submit', f.input('public.ID')),
    (await f.engine.state({ includeTemplates: false })).jobs[0], (await f.engine.handle('motion_images', { projectId: f.project.id, action: 'list' })).jobs[0],
    await f.engine.handle('job_cancel', { jobId: internal.id })];
  for (const view of views) {
    const text = JSON.stringify(view);
    for (const forbidden of ['generation', 'credentialId', 'requestHash', 'bindingHash', 'credentialIdentity', 'credential-private-hash', 'provider-body-secret', 'C:/secret', 'data:image']) assert.ok(!text.includes(forbidden), forbidden);
    assert.equal(view.clientRequestId, 'public.ID'); assert.equal(view.persistence.pending, false);
    // Completed jobs can briefly carry a non-actionable recovery view before receipt cleanup finishes.
    if (view.recovery) assert.deepEqual(view.recovery, { canResume: false, canRetrySave: false, reason: 'completed', expiresAt: internal.generation.recovery.expiresAt });
  }
  const generic = { id: 'ordinary', type: 'compose', params: { x: 1 }, result: { arbitrary: true } };
  assert.deepEqual(publicGenerationJob(generic), generic);
}));

test('HTTP/native/MCP submission and exclusive ID lookup preserve the public job and actionable codes', t => fixture(t, async f => {
  const app = await f.app(), proxy = createRemoteEngine(app.url);
  const submit = createToolRegistrations(proxy, toolDefinitions).find(tool => tool.name === 'eac_job_submit');
  const status = createToolRegistrations(proxy, toolDefinitions).find(tool => tool.name === 'eac_job_status');
  const input = f.input('HTTP:Case._-1'), queued = await submit.execute(input);
  await finished(f.engine, queued.id);
  assert.equal((await status.execute({ clientRequestId: input.clientRequestId })).id, queued.id);
  assert.deepEqual(mcpRoute('job_status', { clientRequestId: ' HTTP:Case._-1 ' }), ['GET', '/api/jobs?clientRequestId=HTTP%3ACase._-1']);
  assert.deepEqual(mcpRoute('job_submit', input), ['POST', '/api/jobs', input]);
  const notFound = await fetch(`${app.url}/api/jobs?clientRequestId=unknown`);
  assert.equal(notFound.status, 404); assert.equal((await notFound.json()).code, 'CLIENT_REQUEST_NOT_FOUND');
  const replay = await fetch(`${app.url}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
  assert.equal(replay.status, 202); assert.equal((await replay.json()).id, queued.id);
  const conflict = await fetch(`${app.url}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...input, params: { prompt: 'different' } }) });
  assert.equal(conflict.status, 409); assert.equal((await conflict.json()).code, 'CLIENT_REQUEST_CONFLICT');
  await assert.rejects(proxy.handle('job_status', { clientRequestId: 'unknown' }), code('CLIENT_REQUEST_NOT_FOUND'));
  for (const invalid of [{}, { jobId: queued.id, clientRequestId: input.clientRequestId }, { clientRequestId: null }, { jobId: queued.id, other: 1 }]) {
    await assert.rejects(f.engine.handle('job_status', invalid), code('INVALID_ARGS'));
    await assert.rejects(status.execute(invalid), code('INVALID_ARGS'));
    assert.throws(() => mcpRoute('job_status', invalid), code('INVALID_ARGS'));
  }
  const recovery = await fetch(`${app.url}/api/jobs/${queued.id}/recover`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"resume"}' });
  assert.equal(recovery.status, 200);
  const recovered = await recovery.json();
  assert.equal(recovered.id, queued.id); assert.equal(recovered.status, 'completed'); assert.equal(posts(f).length, 1);
}));

test('loading legacy generation records preserves status and exposes legacy_no_binding without inventing identity', t => fixture(t, async f => {
  const job = { id: 'legacy-job', projectId: f.project.id, type: 'image-generate', params: { prompt: 'Legacy', credentialId: 'private-hash' }, status: 'completed', result: { candidates: [] } };
  f.engine.store.state.jobs.push(job); await f.engine.store.save(); await f.restart();
  const view = await f.engine.handle('job_status', { jobId: job.id });
  assert.equal(view.status, 'completed'); assert.equal(view.execution.reason, 'legacy_no_binding');
  assert.equal(view.clientRequestId, undefined); assert.equal(view.params.credentialId, undefined);
  assert.equal(f.engine.store.state.jobs[0].generation, undefined);
  assert.equal(posts(f).length, 0);
}));
test('video and fal voice execute the original binding through the existing queue and replay without new provider POSTs', t => {
  let mode = 'video', videoBytes, voiceBytes;
  return fixture(t, async f => {
    const video = join(f.directory, 'fixture.mp4'), audio = join(f.directory, 'fixture.wav');
    await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=4:d=5', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', video]);
    await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.3', '-c:a', 'pcm_s16le', audio]);
    videoBytes = await readFile(video); voiceBytes = await readFile(audio);
    const project = await f.engine.handle('project_create', { title: 'Generation domains', width: 320, height: 180 });
    const originalRevision = project.revision;
    await f.engine.settingsUpdate({ videoApiBase: FAL_BASE, videoModel: 'fal-ai/wan-25-preview/text-to-video', videoApiKey: 'fixture-video-key', ttsApiKey: 'fixture-voice-key' });
    const videoInput = { type: 'video-generate', projectId: project.id, clientRequestId: 'video.ID', params: { prompt: 'Original video' } };
    const videoJob = await f.engine.handle('job_submit', videoInput), videoDone = await finished(f.engine, videoJob.id);
    assert.equal(videoDone.status, 'completed', videoDone.error);
    assert.equal(videoDone.result.width, 320); assert.equal(videoDone.result.height, 180);
    assert.equal(videoDone.result.duration, 5);
    mode = 'voice';
    const voiceInput = { type: 'voice', projectId: project.id, clientRequestId: 'voice.ID', params: { provider: 'fal', language: 'en-US', voice: 'af_heart', text: ' Original narration ' } };
    const voiceJob = await f.engine.handle('job_submit', voiceInput), voiceDone = await finished(f.engine, voiceJob.id);
    assert.equal(voiceDone.status, 'completed', voiceDone.error);
    assert.equal(voiceDone.result.voice.id, 'af_heart'); assert.ok(voiceDone.result.duration > 0);
    for (const [name, job] of [['video_generations', videoDone], ['voice_generations', voiceDone]]) {
      const list = await f.engine.handle(name, { projectId: project.id, action: 'list' });
      assert.equal(list.jobs[0].id, job.id); assert.equal(list.jobs[0].generation, undefined); assert.equal(list.jobs[0].params.credentialId, undefined);
    }
    const internalVideo = f.engine.store.state.jobs.find(job => job.id === videoJob.id), internalVoice = f.engine.store.state.jobs.find(job => job.id === voiceJob.id);
    assert.equal(internalVideo.generation.binding.credentialSlot, 'videoApiKey'); assert.equal(internalVoice.generation.binding.credentialSlot, 'ttsApiKey');
    assert.equal(internalVideo.generation.binding.projectDomain, 'video'); assert.equal(internalVoice.generation.binding.projectDomain, 'video');
    await f.engine.settingsUpdate({ videoApiBase: '', videoModel: '', videoApiKey: '', ttsApiKey: '', outputRoot: join(f.directory, 'new-root') });
    assert.equal((await f.engine.handle('job_submit', videoInput)).id, videoJob.id);
    assert.equal((await f.engine.handle('job_submit', voiceInput)).id, voiceJob.id);
    assert.equal(await f.engine.canServeFile(videoDone.result.path), true); assert.equal(await f.engine.canServeFile(voiceDone.result.path), true);
    assert.equal((await f.engine.handle('project_get', { projectId: project.id })).revision, originalRevision);
    assert.equal(posts(f).length, 2);
  }, { request: async ({ method, url, init }) => {
    if (method === 'POST') {
      assert.equal(init.headers.authorization, mode === 'video' ? 'Key fixture-video-key' : 'Key fixture-voice-key');
      return json({ request_id: `${mode}_task` });
    }
    if (url.endsWith('/status')) return json({ status: 'COMPLETED' });
    if (url.startsWith('https://v3.fal.media/')) { assert.equal(init.headers?.authorization, undefined); return new Response(mode === 'video' ? videoBytes : voiceBytes); }
    return json(mode === 'video' ? { video: { url: 'https://v3.fal.media/files/fixture/video.mp4' } } : { audio: { url: 'https://v3.fal.media/files/fixture/voice.wav' } });
  } });
});
test('queued work pins original model and output path when current selection/root changes before dispatch', t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); let postCount = 0;
  return fixture(t, async f => {
    const first = await f.engine.handle('job_submit', f.input('blocking.ID')); await entered.promise;
    const second = await f.engine.handle('job_submit', f.input('queued-original.ID'));
    const stored = f.engine.store.state.jobs.find(job => job.id === second.id), originalDirectory = stored.generation.binding.outputDirectory;
    await f.engine.settingsUpdate({ imageModel: 'selected/new/model', outputRoot: join(f.directory, 'changed-root') });
    release.resolve();
    assert.equal((await finished(f.engine, first.id)).status, 'completed');
    const completed = await finished(f.engine, second.id); assert.equal(completed.status, 'completed', completed.error);
    assert.equal(completed.result.model, FLUX); assert.ok(completed.result.candidates[0].path.startsWith(originalDirectory));
    assert.equal(posts(f).length, 2); assert.ok(posts(f).every(post => post.url === `${FAL_BASE}/${FLUX}`));
  }, { request: async ({ method, url, bytes }) => {
    if (method === 'POST') { postCount++; if (postCount === 1) { entered.resolve(); await release.promise; } return json({ request_id: `bound_task_${postCount}` }); }
    if (url.endsWith('/status')) return json({ status: 'COMPLETED' });
    if (url.startsWith('https://v3.fal.media/')) return new Response(bytes);
    return json({ images: [{ url: 'https://v3.fal.media/files/bound/output.png' }] });
  } });
});

test('replaced credential scope stops the next authenticated provider read without a retry POST or borrowing credentials', t => {
  const submitted = Promise.withResolvers(), accepted = Promise.withResolvers();
  return fixture(t, async f => {
    const input = f.input('scope-change.ID'), job = await f.engine.handle('job_submit', input);
    await submitted.promise;
    await f.engine.settingsUpdate({ imageApiKey: 'replaced-key' }); accepted.resolve();
    const failed = await finished(f.engine, job.id); assert.equal(failed.status, 'failed');
    assert.equal(posts(f).length, 1); assert.equal(f.requests.length, 1);
    assert.equal((await f.engine.handle('job_submit', input)).id, job.id); assert.equal(posts(f).length, 1);
  }, { request: async ({ method }) => { assert.equal(method, 'POST'); submitted.resolve(); await accepted.promise; return json({ request_id: 'original_scope_task' }); } });
});
test('real stdio MCP shares ID submission/replay/lookup, schema exclusivity and safe conflict codes with HTTP/native', t => fixture(t, async f => {
  const app = await f.app(), client = new Client({ name: 'f24-identity-fixture', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [fileURLToPath(new URL('../src/mcp.mjs', import.meta.url))], env: { ...process.env, EAC_URL: app.url }, stderr: 'pipe' }));
    const advertised = (await client.listTools()).tools;
    assert.deepEqual(advertised.filter(tool => /recover|resume|retry_save/.test(tool.name)).map(tool => tool.name), ['job_recover']);
    assert.deepEqual(advertised.find(tool => tool.name === 'job_status').inputSchema.oneOf, [{ required: ['jobId'] }, { required: ['clientRequestId'] }]);
    const input = f.input('MCP:encoded._-1');
    const submitted = await client.callTool({ name: 'job_submit', arguments: input });
    assert.ok(!submitted.isError, JSON.stringify(submitted));
    const job = JSON.parse(submitted.content[0].text); await finished(f.engine, job.id);
    for (const args of [{ jobId: job.id }, { clientRequestId: ' MCP:encoded._-1 ' }]) {
      const response = await client.callTool({ name: 'job_status', arguments: args });
      assert.ok(!response.isError); const value = JSON.parse(response.content[0].text);
      assert.equal(value.id, job.id); assert.equal(value.clientRequestId, input.clientRequestId); assert.equal(value.generation, undefined);
    }
    const proxy = createRemoteEngine(app.url);
    assert.equal((await proxy.handle('job_submit', input)).id, job.id);
    for (const [name, args, expected] of [
      ['job_submit', { ...input, params: { prompt: 'changed' } }, 'CLIENT_REQUEST_CONFLICT'],
      ['job_status', { clientRequestId: 'not-found' }, 'CLIENT_REQUEST_NOT_FOUND'],
      ['job_status', { jobId: job.id, clientRequestId: input.clientRequestId }, 'INVALID_ARGS'],
      ['job_status', { jobId: job.id, extra: true }, 'INVALID_ARGS']
    ]) {
      const response = await client.callTool({ name, arguments: args });
      assert.equal(response.isError, true); assert.equal(JSON.parse(response.content[0].text).code, expected);
    }
    assert.equal(posts(f).length, 1);
  } finally { await client.close().catch(() => {}); }
}));
