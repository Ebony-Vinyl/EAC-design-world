import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile, lstat, readdir, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { FAL_BASE, submitFalQueue, resumeFalQueue, runFalQueue, validateFalModel, validateFalRemote, falMediaUrl } from '../src/fal-generation.mjs';
import { prepareImageGeneration, generateImageCandidates, resumeImageCandidates, retrySaveImageCandidates, validateGeneratedImage } from '../src/image-generation.mjs';
import { prepareVideoGeneration, generateVideoCandidate, resumeVideoCandidate, retrySaveVideoCandidate, validateGeneratedVideo } from '../src/video-generation.mjs';
import { prepareCloudVoice, generateVoiceCandidate, resumeVoiceCandidate, retrySaveVoiceCandidate, validateGeneratedVoice } from '../src/speech-generation.mjs';

const fixtureRoot = process.env.EAC_RECOVERY_ADAPTER_FIXTURES || join(tmpdir(), 'opencode', 'eac-generation-recovery-adapter-fixtures-2026-12-12');
const imageModel = 'fal-ai/flux/schnell', videoModel = 'fal-ai/wan-25-preview/text-to-video';
const key = 'private-adapter-key', secretQuery = 'retained-private-signature';
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
let runDirectory, image, video, compatibleVideo, voice;
before(async () => {
  await mkdir(fixtureRoot, { recursive: true });
  runDirectory = await mkdtemp(join(fixtureRoot, 'run-'));
  const encode = async (name, args) => {
    const path = join(runDirectory, name), encoded = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', ...args, path], { windowsHide: true });
    assert.equal(encoded.status, 0, encoded.stderr?.toString());
    return readFile(path);
  };
  image = await encode('image.png', ['-f', 'lavfi', '-i', 'testsrc2=s=320x180', '-frames:v', '1']);
  video = await encode('video.mp4', ['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=6:d=5', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']);
  compatibleVideo = await encode('compatible.mp4', ['-f', 'lavfi', '-i', 'color=c=blue:s=1280x720:r=6:d=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']);
  voice = await encode('voice.wav', ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000:duration=2', '-c:a', 'pcm_s16le']);
});
const settingsFor = kind => kind === 'image' ? { imageApiBase: FAL_BASE, imageModel, imageApiKey: key }
  : kind === 'video' ? { videoApiBase: FAL_BASE, videoModel, videoApiKey: key } : { ttsApiKey: key };
const prepared = (kind, extra = {}) => kind === 'image' ? prepareImageGeneration({ prompt: 'Original prompt', count: 1, ...extra }, settingsFor(kind))
  : kind === 'video' ? prepareVideoGeneration({ prompt: 'Original video', ...extra }, settingsFor(kind))
    : prepareCloudVoice({ provider: 'fal', language: 'zh-CN', voice: 'zm_yunyang', speed: 1.4, text: '原始配音', ...extra }, settingsFor(kind));
const methods = {
  image: { generate: generateImageCandidates, resume: resumeImageCandidates, retry: retrySaveImageCandidates },
  video: { generate: generateVideoCandidate, resume: resumeVideoCandidate, retry: retrySaveVideoCandidate },
  voice: { generate: generateVoiceCandidate, resume: resumeVoiceCandidate, retry: retrySaveVoiceCandidate },
};
async function caseDirectory(name) { return mkdtemp(join(runDirectory, `${name}-`)); }
function officialFixture(kind, { count = 1, media, acceptance, status, result, statusHttp, throwGet } = {}) {
  const requests = [], model = prepared(kind).model, id = `${kind}_original`;
  const root = `${FAL_BASE}/${model.split('/').slice(0, 2).join('/')}/requests/${id}`;
  const suffix = kind === 'image' ? 'png' : kind === 'video' ? 'mp4' : 'wav';
  const sourceUrl = `https://v3.fal.media/files/fixture/${kind}.${suffix}?signature=${secretQuery}`;
  const request = async (value, init = {}) => {
    const url = new URL(value), method = init.method || 'GET', headers = Object.fromEntries(new Headers(init.headers).entries());
    init.signal?.throwIfAborted();
    requests.push({ url: url.href, method, headers, redirect: init.redirect, body: init.body ? JSON.parse(init.body) : undefined });
    if (url.hostname === 'v3.fal.media') {
      assert.equal(headers.authorization, undefined); assert.equal(init.redirect, 'error');
      return media instanceof Function ? media(init, requests) : new Response(media || (kind === 'image' ? image : kind === 'video' ? video : voice));
    }
    assert.equal(url.origin, FAL_BASE); assert.equal(headers.authorization, `Key ${key}`); assert.equal(init.redirect, 'error');
    if (method === 'POST') {
      assert.equal(url.href, `${FAL_BASE}/${model}`);
      return json(acceptance || { request_id: id, status_url: `${root}/status`, response_url: root, cancel_url: `${root}/cancel` });
    }
    assert.ok([root, `${root}/status`].includes(url.href), `Original owner/app query required: ${url.pathname}`);
    if (throwGet) throw new Error(`${key} ${secretQuery} private transport`);
    if (url.href.endsWith('/status')) return json(status || { request_id: id, status: 'COMPLETED' }, statusHttp || 200);
    return json(result || (kind === 'image' ? { images: Array.from({ length: count }, () => ({ url: sourceUrl })) } : kind === 'video' ? { video: { url: sourceUrl } } : { audio: { url: sourceUrl } }));
  };
  return { requests, request, pollIntervalMs: 0, remote: { id, provider: 'fal', model }, sourceUrl, root };
}
async function diskPort(directory, count = 1, hooks = {}) {
  const privateDirectory = join(directory, 'private'); await mkdir(privateDirectory, { recursive: true });
  const receiptPath = join(privateDirectory, 'receipt.json');
  const receipt = { outputs: Array.from({ length: count }, (_, index) => ({ index, candidateId: randomUUID(), complete: false })) };
  const events = [], allocations = new Map(), discarded = [];
  const persist = () => writeFile(receiptPath, JSON.stringify(receipt));
  await persist();
  const port = {
    async checkpoint(event) {
      events.push(structuredClone(event));
      if (hooks.checkpoint) await hooks.checkpoint(event);
      if (event.kind === 'remote') receipt.remote = structuredClone(event.remote);
      else for (const output of event.outputs) receipt.outputs[output.index].source = structuredClone(output.source);
      await persist();
    },
    output: {
      async allocate({ index }) {
        if (hooks.allocate) await hooks.allocate(index);
        const token = randomUUID(), path = join(privateDirectory, `${token}.raw`);
        await writeFile(path, '', { flag: 'wx', mode: 0o600 });
        allocations.set(token, { index, path });
        return { token, path, candidateId: receipt.outputs[index].candidateId };
      },
      async seal({ token, ...metadata }) {
        const owned = allocations.get(token); assert.ok(owned);
        const bytes = await readFile(owned.path);
        assert.equal(bytes.length, metadata.bytes); assert.equal(hash(bytes), metadata.sha256);
        assert.ok(metadata.media);
        Object.assign(receipt.outputs[owned.index], metadata, { complete: true, path: owned.path });
        await persist();
        if (hooks.seal) await hooks.seal(receipt.outputs[owned.index]);
      },
      async discardPartial({ token }) {
        discarded.push(token); const owned = allocations.get(token);
        if (owned && !receipt.outputs[owned.index].complete) await rm(owned.path, { force: true });
      },
    },
  };
  return { port, receipt, events, allocations, discarded, async read() { return JSON.parse(await readFile(receiptPath, 'utf8')); } };
}
const assertNoPost = requests => assert.equal(requests.filter(row => row.method === 'POST').length, 0);
const assertSafe = error => !error.message.includes(key) && !error.message.includes(secretQuery) && !error.message.includes(runDirectory);

// These tests use deterministic official-host Responses, not cloud inference.
test('fal model grammar supports dotted version segments only and validates IDs before use', () => {
  for (const model of ['fal-ai/wan/v2.5/text-to-video', imageModel, 'fal-ai/kokoro/mandarin-chinese']) assert.equal(validateFalModel(model), model);
  for (const model of ['fal-ai', 'fal-ai/wan-2.5', 'fal-ai/wan/2.5', 'fal-ai/wan/v2.', 'fal-ai/wan/../app', '/fal-ai/wan', 'fal-ai/wan?key=x']) assert.throws(() => validateFalModel(model));
  for (const id of ['../other', key, `prefix-${key}`, 'bad/id', 'bad.id']) assert.throws(() => validateFalRemote({ id, model: imageModel, key }));
});

test('fal acceptance validates all convenience URLs before either callback or any GET', async () => {
  for (const field of ['status_url', 'response_url', 'cancel_url']) {
    let callbacks = 0; const requests = [];
    const request = async (url, init) => { requests.push({ method: init.method }); return json({ request_id: 'accepted', [field]: 'https://hostile.example/private' }); };
    await assert.rejects(runFalQueue({ model: imageModel, body: {}, key, request, onAccepted() { callbacks++; }, onRemote() { callbacks++; } }), assertSafe);
    assert.equal(callbacks, 0); assert.deepEqual(requests, [{ method: 'POST' }]);
  }
});

test('submit primitive returns only validated original identity and dotted variants query the owner/app root', async () => {
  const model = 'fal-ai/wan/v2.5/text-to-video', calls = [];
  const request = async (url, init) => {
    calls.push({ url, method: init.method });
    return json(init.method === 'POST' ? { request_id: 'original' } : String(url).endsWith('/status') ? { status: 'COMPLETED' } : { video: {} });
  };
  const remote = await submitFalQueue({ model, body: { prompt: 'p' }, key, request });
  assert.deepEqual(remote, { id: 'original', provider: 'fal', model });
  await resumeFalQueue({ ...remote, key, request });
  assert.deepEqual(calls, [{ url: `${FAL_BASE}/${model}`, method: 'POST' }, { url: `${FAL_BASE}/fal-ai/wan/requests/original/status`, method: 'GET' }, { url: `${FAL_BASE}/fal-ai/wan/requests/original`, method: 'GET' }]);
});

for (const kind of ['image', 'video', 'voice']) {
  test(`${kind}: remote checkpoint rejection propagates the exact error and stops polling/downloading`, async () => {
    const directory = await caseDirectory(`${kind}-fault`), f = officialFixture(kind), failure = Object.assign(new TypeError('checkpoint rejected'), { code: 'PERSISTENCE_FAILED' });
    let publicCallbacks = 0;
    const p = await diskPort(directory, 1, { checkpoint() { throw failure; } });
    await assert.rejects(methods[kind].generate({ params: prepared(kind), settings: settingsFor(kind), outputDir: join(directory, 'out'), falOptions: f, port: p.port, onRemote() { publicCallbacks++; } }), error => error === failure);
    assert.equal(f.requests.length, 1); assert.equal(f.requests[0].method, 'POST'); assert.equal(publicCallbacks, 0);
  });
  test(`${kind}: source checkpoint rejection stops media download, preserving original remote receipt`, async () => {
    const directory = await caseDirectory(`${kind}-sources-fault`), f = officialFixture(kind), failure = Object.assign(new Error('source checkpoint rejected'), { code: 'STORE_FAILED' });
    const p = await diskPort(directory, 1, { checkpoint(event) { if (event.kind === 'output_sources') throw failure; } });
    await assert.rejects(methods[kind].generate({ params: prepared(kind), settings: settingsFor(kind), outputDir: join(directory, 'out'), falOptions: f, port: p.port }), error => error === failure);
    assert.equal(f.requests.length, 3); assert.ok(f.requests.every(row => new URL(row.url).hostname === 'queue.fal.run'));
    assert.deepEqual((await p.read()).remote, f.remote);
  });
  test(`${kind}: resume uses original task/model and language, needs no cleaned private input and never POSTs`, async () => {
    const directory = await caseDirectory(`${kind}-resume`), f = officialFixture(kind), p = await diskPort(directory), publicEvents = [];
    const params = prepared(kind);
    // A retained digest can remain after private input cleanup; recovery never
    // tries to upload/read it or use today's selected model.
    if (kind !== 'voice') params.references = [{ mime: 'image/png', bytes: 123, sha256: 'a'.repeat(64), width: 360, height: 360 }];
    const result = await methods[kind].resume({ params, settings: { ...settingsFor(kind), imageModel: 'new-model', videoModel: 'new-model' }, outputDir: join(directory, 'out'), falOptions: f, port: p.port, remote: f.remote, onRemote(event) { publicEvents.push(event); } });
    assertNoPost(f.requests); assert.equal(f.requests.length, 3);
    assert.equal(f.requests[0].url, `${f.root}/status`); assert.equal(f.requests[1].url, f.root);
    assert.ok(!JSON.stringify(publicEvents).includes(secretQuery)); assert.ok(!JSON.stringify(publicEvents).includes('url'));
    assert.equal((await p.read()).outputs[0].complete, true);
    if (kind === 'image') { assert.equal(result.model, imageModel); assert.equal(result.candidates[0].id, p.receipt.outputs[0].candidateId); }
    else if (kind === 'video') { assert.equal(result.model, videoModel); assert.equal(result.width, 320); }
    else { assert.equal(result.voice.model, 'fal-ai/kokoro/mandarin-chinese'); assert.equal(result.voice.language, 'zh-CN'); assert.equal(result.sampleRate, 24000); }
  });
  test(`${kind}: sealed output survives publication failure, retries without credentials or any provider access`, async () => {
    const directory = await caseDirectory(`${kind}-local-save`), outputDir = join(directory, 'out'), f = officialFixture(kind), params = prepared(kind);
    const blocker = join(outputDir, kind === 'image' ? 'candidates' : kind === 'video' ? 'candidate.mp4' : 'candidate.wav');
    const p = await diskPort(directory, 1, { async seal() { await mkdir(blocker); await writeFile(join(blocker, 'unrelated'), 'preserve'); } });
    await assert.rejects(methods[kind].generate({ params, settings: settingsFor(kind), outputDir, falOptions: f, port: p.port }), error => error.code === 'GENERATION_SAVE_FAILED' && assertSafe(error));
    const receipt = await p.read(), sealedPath = receipt.outputs[0].path;
    assert.equal(receipt.outputs[0].complete, true); assert.equal((await lstat(sealedPath)).isFile(), true);
    assert.equal(await readFile(join(blocker, 'unrelated'), 'utf8'), 'preserve');
    await rm(join(blocker, 'unrelated')); await rm(blocker, { recursive: true });
    let forbidden = 0; const request = async () => { forbidden++; throw new Error('provider must be offline'); };
    const result = await methods[kind].retry({ params, settings: {}, outputDir, falOptions: { request }, request, port: p.port, receipt });
    assert.equal(forbidden, 0); assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
    const path = kind === 'image' ? result.candidates[0].path : result.path;
    assert.deepEqual(await readFile(path), kind === 'image' ? image : kind === 'video' ? video : voice);
    assert.equal((await lstat(sealedPath)).isFile(), true, 'sealed original is retained until engine completion commit');
    const again = await methods[kind].retry({ params, settings: {}, outputDir, falOptions: { request }, request, port: p.port, receipt });
    assert.deepEqual(again, result, 'identical uncommitted publication is reusable without overwrite');
    await writeFile(path, 'different final bytes');
    await assert.rejects(methods[kind].retry({ params, settings: {}, outputDir, falOptions: { request }, request, port: p.port, receipt }), error => error.code === 'GENERATION_SAVE_FAILED');
    assert.equal(await readFile(path, 'utf8'), 'different final bytes');
  });
}

test('fal resume errors/404/mismatched IDs/malformed states are honest GET failures without replacement generation', async () => {
  for (const fault of [ { status: { status: 'FAILED', error: `${key} private failure` } }, { status: { status: 'mystery' } }, { status: { status: 'COMPLETED', request_id: 'other' } }, { statusHttp: 404 }, { throwGet: true }, { result: { error: `${key} body` } }, { result: { request_id: 'different', images: [] } } ]) {
    const directory = await caseDirectory('remote-failure'), f = officialFixture('image', fault), p = await diskPort(directory);
    await assert.rejects(resumeImageCandidates({ params: prepared('image'), settings: settingsFor('image'), remote: f.remote, outputDir: join(directory, 'out'), falOptions: f, port: p.port }), assertSafe);
    assertNoPost(f.requests); assert.ok(f.requests.length <= 2); assert.equal(p.events.length, 0);
  }
});

test('fal media allowlist and actual-secret exclusion reject hostile output sources before a source checkpoint', async () => {
  for (const url of ['https://evil.fal.media.evil.example/file', 'http://fal.media/file', 'https://fal.media:8443/file', 'https://storage.googleapis.com/other/file', `https://fal.media/file?key=${key}`, `https://fal.media/${key}/file`]) {
    assert.throws(() => falMediaUrl(url, { key }));
    const directory = await caseDirectory('hostile-source'), f = officialFixture('image', { result: { images: [{ url }] } }), p = await diskPort(directory);
    await assert.rejects(resumeImageCandidates({ params: prepared('image'), settings: settingsFor('image'), remote: f.remote, outputDir: join(directory, 'out'), falOptions: f, port: p.port }), assertSafe);
    assertNoPost(f.requests); assert.equal(p.events.length, 0); assert.equal(f.requests.length, 2);
  }
});

async function compatibleFixture(t, options = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const row = { path: req.url, method: req.method, headers: req.headers, bytes: Buffer.concat(chunks) }; requests.push(row);
    if (options.handle) return options.handle(row, res);
    if (req.url === '/v1/videos/original_video/content') { res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end(compatibleVideo); }
    if (req.url === '/v1/image-source') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(image); }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/v1/images/generations') return res.end(JSON.stringify({ data: options.inline === false ? [{ url: `http://127.0.0.1:${server.address().port}/v1/image-source?signature=${secretQuery}` }] : [{ b64_json: image.toString('base64') }] }));
    res.end(JSON.stringify({ id: 'original_video', status: req.method === 'POST' ? 'queued' : 'completed', progress: 37 }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  return { requests, base, settings: { imageApiBase: base, imageModel: 'original-image', imageApiKey: key, videoApiBase: base, videoModel: 'original-video', videoApiKey: key } };
}

test('compatible video resume polls original ID; retry-save reads only original content and never POSTs or polls', async t => {
  const f = await compatibleFixture(t), directory = await caseDirectory('compatible-video'), params = prepareVideoGeneration({ prompt: 'Pinned' }, f.settings);
  const p = await diskPort(directory), remote = { id: 'original_video', provider: 'compatible', model: params.model };
  const result = await resumeVideoCandidate({ params, settings: { ...f.settings, videoModel: 'changed-selection' }, outputDir: join(directory, 'resume'), port: p.port, remote, pollIntervalMs: 0 });
  assert.deepEqual(f.requests.map(row => row.path), ['/v1/videos/original_video', '/v1/videos/original_video/content']);
  assertNoPost(f.requests); assert.equal(result.model, 'original-video'); assert.equal(result.width, 1280);
  const receipt = await p.read(); receipt.remote = remote; receipt.outputs[0].complete = false; delete receipt.outputs[0].path;
  const before = f.requests.length;
  await retrySaveVideoCandidate({ params, settings: f.settings, outputDir: join(directory, 'retry'), port: p.port, receipt });
  assert.deepEqual(f.requests.slice(before).map(row => row.path), ['/v1/videos/original_video/content']);
  assert.equal(f.requests.at(-1).headers.authorization, `Bearer ${key}`);
});

test('compatible video initial generate checkpoints its original remote and completed content before download', async t => {
  const f = await compatibleFixture(t), directory = await caseDirectory('compatible-video-generate'), p = await diskPort(directory);
  const params = prepareVideoGeneration({ prompt: 'Pinned' }, f.settings);
  const result = await generateVideoCandidate({ params, settings: { ...f.settings, videoModel: 'new-selection' }, outputDir: join(directory, 'out'), port: p.port, pollIntervalMs: 0 });
  assert.equal(result.model, params.model); assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
  assert.deepEqual(p.events, [{ kind: 'remote', remote: { id: 'original_video', provider: 'compatible', model: 'original-video' } }, { kind: 'output_sources', outputs: [{ index: 0, source: { kind: 'compatible-video', remoteId: 'original_video' } }] }]);
  assert.equal((await p.read()).outputs[0].complete, true);
});

test('compatible image has no resume, no invented remote, and inline bytes recover after a durable seal', async t => {
  const f = await compatibleFixture(t), directory = await caseDirectory('compatible-inline'), outputDir = join(directory, 'out'), failure = Object.assign(new Error('stop after durable seal'), { code: 'STORE_FAILED' });
  const p = await diskPort(directory, 1, { seal() { throw failure; } }), params = prepareImageGeneration({ prompt: 'Inline original', count: 1 }, f.settings);
  await assert.rejects(generateImageCandidates({ params, settings: { ...f.settings, imageModel: 'changed-selection' }, outputDir, port: p.port }), error => error === failure);
  assert.equal(f.requests.length, 1); assert.equal(f.requests[0].method, 'POST'); assert.equal(p.events.length, 0, 'inline bytes never become metadata-only source receipts');
  const receipt = await p.read(); assert.equal(receipt.outputs[0].complete, true); assert.equal(receipt.remote, undefined);
  await assert.rejects(resumeImageCandidates({ params, settings: {}, outputDir, port: p.port }), error => error.code === 'RECOVERY_UNAVAILABLE');
  const result = await retrySaveImageCandidates({ params, settings: {}, outputDir, receipt, port: p.port, request: async () => assert.fail('local sealed retry must not access provider') });
  assert.deepEqual(await readFile(result.candidates[0].path), image); assert.equal(result.candidates[0].id, receipt.outputs[0].candidateId);
  assert.equal(f.requests.length, 1);
});

test('compatible image source checkpoint survives download failure and retry is credential-free GET only', async t => {
  let base;
  const f = await compatibleFixture(t, { handle(row, res) {
    if (row.method === 'POST') { res.writeHead(200); return res.end(JSON.stringify({ data: [{ url: `${base}/source?signature=${secretQuery}` }] })); }
    assert.equal(row.headers.authorization, undefined); res.writeHead(200); res.end(image);
  } }); base = f.base;
  const directory = await caseDirectory('compatible-source'), p = await diskPort(directory), params = prepareImageGeneration({ prompt: 'URL image', count: 1 }, f.settings), failure = new Error('allocate unavailable');
  const originalAllocate = p.port.output.allocate; p.port.output.allocate = async () => { throw failure; };
  await assert.rejects(generateImageCandidates({ params, settings: f.settings, outputDir: join(directory, 'out'), port: p.port }), error => error === failure);
  assert.equal(f.requests.length, 1); const receipt = await p.read(); assert.equal(receipt.outputs[0].source.kind, 'url');
  p.port.output.allocate = originalAllocate;
  await retrySaveImageCandidates({ params, settings: {}, outputDir: join(directory, 'out'), port: p.port, receipt });
  assert.deepEqual(f.requests.map(row => row.method), ['POST', 'GET']);
});

test('image batch preserves sealed first output and stable IDs when the second fails; publication stays all-or-none', async () => {
  const directory = await caseDirectory('batch'), p = await diskPort(directory, 2), params = prepared('image', { count: 2 });
  let downloads = 0;
  const f = officialFixture('image', { count: 2, media() { return new Response(++downloads === 2 ? Buffer.from('invalid second image') : image); } });
  await assert.rejects(generateImageCandidates({ params, settings: settingsFor('image'), outputDir: join(directory, 'out'), falOptions: f, port: p.port }), assertSafe);
  const receipt = await p.read(); assert.equal(receipt.outputs[0].complete, true); assert.equal(receipt.outputs[1].complete, false);
  assert.deepEqual(await readdir(join(directory, 'out')), []);
  let retryGets = 0; const retryRequest = async (_url, init) => { assert.equal(init.method, undefined); retryGets++; return new Response(image); };
  const result = await retrySaveImageCandidates({ params, settings: {}, outputDir: join(directory, 'out'), port: p.port, receipt, falOptions: { request: retryRequest } });
  assert.equal(retryGets, 1); assert.deepEqual(result.candidates.map(row => row.id), receipt.outputs.map(row => row.candidateId));
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
});

test('retry-save rejects unowned complete paths, hash tampering and forged media without provider access', async () => {
  const directory = await caseDirectory('tamper'), p = await diskPort(directory), params = prepared('image'), f = officialFixture('image');
  await resumeImageCandidates({ params, settings: settingsFor('image'), outputDir: join(directory, 'generated'), remote: f.remote, falOptions: f, port: p.port });
  const receipt = await p.read();
  await assert.rejects(retrySaveImageCandidates({ params, outputDir: join(directory, 'no-port'), receipt, request: async () => assert.fail('no request') }), error => error.code === 'RECOVERY_UNAVAILABLE');
  const badMedia = structuredClone(receipt); badMedia.outputs[0].media.width++;
  await assert.rejects(retrySaveImageCandidates({ params, outputDir: join(directory, 'bad-media'), port: p.port, receipt: badMedia, request: async () => assert.fail('no request') }), assertSafe);
  await writeFile(receipt.outputs[0].path, 'altered');
  await assert.rejects(retrySaveImageCandidates({ params, outputDir: join(directory, 'bad-hash'), port: p.port, receipt, request: async () => assert.fail('no request') }), assertSafe);
});

test('actual raster, H264 geometry/duration, and forced PCM WAV validators reject invalid or disguised bytes safely', async () => {
  const directory = await caseDirectory('validators'), path = join(directory, 'invalid-output');
  await writeFile(path, '#EXTM3U\n#EXTINF:2,\nhttps://hostile.example/private.wav\n');
  for (const validate of [() => validateGeneratedImage(path), () => validateGeneratedVideo(path, prepared('video')), () => validateGeneratedVoice(path)]) await assert.rejects(validate(), assertSafe);
  await writeFile(path, image.subarray(0, 40)); await assert.rejects(validateGeneratedImage(path), assertSafe);
  await writeFile(path, video); await assert.rejects(validateGeneratedVideo(path, { ...prepared('video'), seconds: 10 }), assertSafe);
  await writeFile(path, voice.subarray(0, 135)); await assert.rejects(validateGeneratedVoice(path), assertSafe);
});

test('abort during a known output download removes partial port output, retains its source and sends no POST/cancel', async () => {
  const directory = await caseDirectory('abort'), p = await diskPort(directory), controller = new AbortController();
  const f = officialFixture('voice', { media() {
    return new Response(new ReadableStream({ start(c) {
      c.enqueue(voice.subarray(0, 64));
      controller.signal.addEventListener('abort', () => c.error(controller.signal.reason), { once: true });
      queueMicrotask(() => controller.abort());
    } }));
  } });
  await assert.rejects(resumeVoiceCandidate({ params: prepared('voice'), settings: settingsFor('voice'), outputDir: join(directory, 'out'), remote: f.remote, falOptions: f, port: p.port, signal: controller.signal }));
  assertNoPost(f.requests); assert.ok(f.requests.every(row => !row.url.endsWith('/cancel')));
  assert.equal(p.discarded.length, 1); assert.equal((await p.read()).outputs[0].complete, false);
  for (const allocation of p.allocations.values()) await assert.rejects(lstat(allocation.path), error => error.code === 'ENOENT');
});
for (const kind of ['image', 'video', 'voice']) {
  test(`${kind}: bounded oversized and broken media streams fail safely with no publication or replacement POST`, async () => {
    for (const failure of ['oversize', 'broken', 'redirect']) {
      const directory = await caseDirectory(`${kind}-${failure}`), p = await diskPort(directory);
      const f = officialFixture(kind, { media() {
        if (failure === 'oversize') return new Response('x', { headers: { 'content-length': String(300 * 1024 * 1024) } });
        if (failure === 'redirect') return Response.redirect(`https://other.example/${key}?signature=${secretQuery}`);
        return new Response(new ReadableStream({ start(c) { c.error(new TypeError(`${key} ${secretQuery} transport failure`)); } }));
      } });
      await assert.rejects(methods[kind].resume({ params: prepared(kind), settings: settingsFor(kind), outputDir: join(directory, 'out'), port: p.port, remote: f.remote, falOptions: f }), assertSafe);
      assertNoPost(f.requests); assert.equal((await p.read()).outputs[0].complete, false);
      assert.deepEqual(await readdir(join(directory, 'out')).catch(error => { if (error.code === 'ENOENT') return []; throw error; }), []);
      assert.equal(p.events.length, 1, 'valid original source remains checkpointed');
    }
  });
  test(`${kind}: legacy no-port generation still returns the original decoded public result`, async () => {
    const directory = await caseDirectory(`${kind}-legacy`), f = officialFixture(kind), params = prepared(kind);
    const result = await methods[kind].generate({ params, settings: settingsFor(kind), outputDir: join(directory, 'out'), falOptions: f });
    assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
    assert.deepEqual(await readFile(kind === 'image' ? result.candidates[0].path : result.path), kind === 'image' ? image : kind === 'video' ? video : voice);
    assert.ok(!JSON.stringify(result).includes(secretQuery));
    if (kind === 'voice') assert.deepEqual(f.requests[0].body, { prompt: params.text, voice: params.voice, speed: params.speed, enable_safety_checker: true });
  });
}

test('legacy video cancellation after publication removes the final candidate and its stage', async t => {
  const f = await compatibleFixture(t), directory = await caseDirectory('legacy-cancel'), controller = new AbortController();
  const { rename } = await import('node:fs/promises');
  await assert.rejects(generateVideoCandidate({ params: prepareVideoGeneration({ prompt: 'Legacy cancel' }, f.settings), settings: f.settings, outputDir: join(directory, 'out'), signal: controller.signal, pollIntervalMs: 0,
    async publishCandidate(staged, target) { await rename(staged, target); controller.abort(); } }));
  assert.deepEqual(await readdir(join(directory, 'out')), []);
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
});

test('fal malformed JSON, null acceptance and malformed status/results are bounded safe failures without follow-up POSTs', async () => {
  for (const malformed of ['null', '[]', 'not-json']) {
    const calls = [];
    await assert.rejects(runFalQueue({ model: imageModel, body: {}, key, request: async (_url, init) => { calls.push(init.method); return new Response(malformed); } }), assertSafe);
    assert.deepEqual(calls, ['POST']);
    const gets = [];
    await assert.rejects(resumeFalQueue({ model: imageModel, id: 'retained', key, request: async (_url, init) => { gets.push(init.method); return new Response(malformed); } }), assertSafe);
    assert.deepEqual(gets, ['GET']);
  }
});

test('fal adapter rejects hostile acceptance without any receipt or public onRemote checkpoint', async () => {
  const directory = await caseDirectory('hostile-acceptance-adapter'), f = officialFixture('image', { acceptance: { request_id: 'retained', cancel_url: 'https://hostile.example/cancel' } }), p = await diskPort(directory);
  let callbacks = 0;
  await assert.rejects(generateImageCandidates({ params: prepared('image'), settings: settingsFor('image'), outputDir: join(directory, 'out'), falOptions: f, port: p.port, onRemote() { callbacks++; } }), assertSafe);
  assert.equal(f.requests.length, 1); assert.equal(p.events.length, 0); assert.equal(callbacks, 0);
});

test('compatible video validates mismatched/failed states and persistence faults without status, content or generation retry', async t => {
  let mode = 'mismatched';
  const f = await compatibleFixture(t, { handle(row, res) {
    res.writeHead(mode === 'not-found' ? 404 : 200);
    if (mode === 'malformed') return res.end('null');
    res.end(JSON.stringify({ id: mode === 'mismatched' ? 'different_video' : 'original_video', status: mode === 'failed' ? 'failed' : mode === 'unknown' ? 'mystery' : 'completed', error: mode === 'failed' ? key : undefined }));
  } });
  const params = prepareVideoGeneration({ prompt: 'Original' }, f.settings), remote = { id: 'original_video', provider: 'compatible', model: params.model };
  for (mode of ['mismatched', 'failed', 'unknown', 'not-found', 'malformed']) {
    const before = f.requests.length, directory = await caseDirectory('compatible-state-error'), p = await diskPort(directory);
    await assert.rejects(resumeVideoCandidate({ params, settings: f.settings, outputDir: join(directory, 'out'), remote, port: p.port }), assertSafe);
    assert.deepEqual(f.requests.slice(before).map(row => ({ method: row.method, path: row.path })), [{ method: 'GET', path: '/v1/videos/original_video' }]);
    assert.equal(p.events.length, 0);
  }
  mode = 'completed'; const directory = await caseDirectory('compatible-checkpoint-fault'), failure = Object.assign(new TypeError('local disk fault'), { code: 'DISK_FAILED' }), p = await diskPort(directory, 1, { checkpoint() { throw failure; } });
  const before = f.requests.length;
  await assert.rejects(generateVideoCandidate({ params, settings: f.settings, outputDir: join(directory, 'out'), port: p.port }), error => error === failure);
  assert.deepEqual(f.requests.slice(before).map(row => ({ method: row.method, path: row.path })), [{ method: 'POST', path: '/v1/videos' }]);
});

test('compatible image source validation rejects credentials before checkpoint or download', async t => {
  let base;
  const f = await compatibleFixture(t, { handle(_row, res) { res.writeHead(200); res.end(JSON.stringify({ data: [{ url: `${base}/source?api_key=${key}` }] })); } }); base = f.base;
  const directory = await caseDirectory('compatible-image-hostile'), p = await diskPort(directory), params = prepareImageGeneration({ prompt: 'Original', count: 1 }, f.settings);
  await assert.rejects(generateImageCandidates({ params, settings: f.settings, outputDir: join(directory, 'out'), port: p.port }), assertSafe);
  assert.equal(p.events.length, 0); assert.equal(f.requests.length, 1);
});

test('image identity remains stable with fresh allocation tokens even when older port returns no candidateId', async () => {
  const directory = await caseDirectory('older-port'), p = await diskPort(directory), params = prepared('image'), f = officialFixture('image');
  const allocate = p.port.output.allocate;
  p.port.output.allocate = async options => { const { candidateId, ...result } = await allocate(options); return result; };
  const outputDir = join(directory, 'out');
  const first = await resumeImageCandidates({ params, settings: settingsFor('image'), outputDir, port: p.port, remote: f.remote, falOptions: f });
  // A same-task explicit query may produce another owned output allocation;
  // candidate identity is bound to the original job's directory and index.
  const second = await resumeImageCandidates({ params, settings: settingsFor('image'), outputDir, port: p.port, remote: f.remote, falOptions: f });
  assert.equal(p.allocations.size, 2); assert.equal(first.candidates[0].id, second.candidates[0].id); assertNoPost(f.requests);
});
test('inline compatible image is sealed before a later failure to create its publication stage', async t => {
  const f = await compatibleFixture(t), directory = await caseDirectory('inline-stage-fault'), outputDir = join(directory, 'out');
  const p = await diskPort(directory, 1, { async seal() { await rmdir(outputDir); await writeFile(outputDir, 'publication blocked'); } });
  const params = prepareImageGeneration({ prompt: 'Original inline bytes', count: 1 }, f.settings);
  await assert.rejects(generateImageCandidates({ params, settings: f.settings, outputDir, port: p.port }), error => error.code === 'GENERATION_SAVE_FAILED');
  const receipt = await p.read(); assert.equal(receipt.outputs[0].complete, true);
  assert.deepEqual(await readFile(receipt.outputs[0].path), image);
  assert.equal(await readFile(outputDir, 'utf8'), 'publication blocked'); await rm(outputDir);
  const result = await retrySaveImageCandidates({ params, settings: {}, outputDir, port: p.port, receipt, request: async () => assert.fail('must use sealed bytes') });
  assert.deepEqual(await readFile(result.candidates[0].path), image); assert.equal(f.requests.length, 1);
});

test('actual video recovery rejects rotated and non-neutral SAR MP4 without provider calls', async () => {
  const directory = await caseDirectory('geometry'), plain = join(runDirectory, 'video.mp4');
  for (const [name, args] of [ ['rotation', ['-display_rotation:v:0', '90', '-i', plain, '-c', 'copy']], ['sar', ['-i', plain, '-vf', 'setsar=2/1', '-c:v', 'libx264', '-preset', 'ultrafast']] ]) {
    const path = join(directory, `${name}.mp4`), encoded = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', ...args, path], { windowsHide: true });
    assert.equal(encoded.status, 0, encoded.stderr?.toString());
    await assert.rejects(validateGeneratedVideo(path, prepared('video')), assertSafe);
  }
});

test('compatible video download transport throwing a primitive stays safe and cannot trigger submission', async () => {
  const directory = await caseDirectory('primitive-transport'), settings = { videoApiBase: 'http://127.0.0.1:1/v1', videoModel: 'original-video', videoApiKey: key };
  const params = prepareVideoGeneration({ prompt: 'Pinned' }, settings), p = await diskPort(directory), remote = { id: 'original_video', provider: 'compatible', model: params.model };
  let requests = 0;
  await assert.rejects(resumeVideoCandidate({ params, settings, outputDir: join(directory, 'out'), port: p.port, remote, request: async () => { requests++; throw null; } }), error => assertSafe(error) && /连接失败/.test(error.message));
  assert.equal(requests, 1);
});
