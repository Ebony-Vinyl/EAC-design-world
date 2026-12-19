import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, writeFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { FAL_BASE, falInput } from '../src/fal-generation.mjs';
import { imageGenerationStatus, prepareImageGeneration, generateImageCandidates } from '../src/image-generation.mjs';
import { videoGenerationStatus, prepareVideoGeneration, generateVideoCandidate } from '../src/video-generation.mjs';
import { modelCatalogConfig, modelCatalogView, refreshModelCatalog } from '../src/generation-models.mjs';
import { probeMedia, runMediaProcess } from '../src/media/index.mjs';

const GPT = 'openai/gpt-image-2/edit', I2V = 'fal-ai/wan-25-preview/image-to-video';
const FLUX = 'fal-ai/flux/schnell', T2V = 'fal-ai/wan-25-preview/text-to-video';
const settingsFor = (kind, model, base = FAL_BASE) => ({ [`${kind}ApiBase`]: base, [`${kind}Model`]: model, [`${kind}ApiKey`]: `fixture-${kind}-key` });
const imageSettings = settingsFor('image', GPT), videoSettings = settingsFor('video', I2V);
const prompt = 'Original local reference fixture';
const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYp0AAAAASUVORK5CYII=', 'base64');
const uri = bytes => `data:image/png;base64,${bytes.toString('base64')}`;
const internalImages = [{ bytes: tinyPng, mime: 'image/png' }, { bytes: Buffer.from([255, 216, 255, 217]), mime: 'image/jpeg' }];
const summary = { mime: 'image/png', bytes: tinyPng.length, sha256: 'a'.repeat(64), width: 1, height: 1 };
const credential = (kind, base, model, key) => createHash('sha256').update(JSON.stringify([kind, base, model, key.trim()])).digest('hex');
const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

test('profile contract: capabilities expose exact reference, count, size and resolution limits', () => {
  const gpt = imageGenerationStatus(imageSettings);
  assert.equal(gpt.available, true); assert.equal(gpt.edits, true); assert.equal(gpt.requiresReference, true);
  assert.equal(gpt.maxReferences, 16); assert.deepEqual(gpt.counts, [1]); assert.deepEqual(gpt.sizes, []);
  const compatible = imageGenerationStatus(settingsFor('image', 'compatible-image', 'http://127.0.0.1:8000/v1'));
  assert.equal(compatible.edits, true); assert.equal(compatible.requiresReference, false); assert.equal(compatible.maxReferences, 1);
  assert.deepEqual(compatible.counts, [1, 2, 3, 4]); assert.ok(compatible.sizes.includes('1536x1024'));
  const flux = imageGenerationStatus(settingsFor('image', FLUX));
  assert.equal(flux.edits, false); assert.equal(flux.maxReferences, 0); assert.deepEqual(flux.counts, [1, 2, 3, 4]);
  const wan = videoGenerationStatus(videoSettings);
  assert.equal(wan.requiresReference, true); assert.equal(wan.maxReferences, 1);
  assert.deepEqual(wan.seconds, [5, 10]); assert.deepEqual(wan.sizes, []); assert.deepEqual(wan.resolutions, ['480p', '720p', '1080p']);
  assert.deepEqual(videoGenerationStatus(settingsFor('video', T2V)).sizes, ['720p-16:9', '720p-9:16']);
});

test('profile contract: GPT admits ordered references with count one and no size', () => {
  const sources = [uri(tinyPng), uri(tinyPng)];
  const prepared = prepareImageGeneration({ prompt, referenceImages: sources, credentialId: 'spoofed' }, imageSettings);
  assert.deepEqual(prepared.referenceImages, sources); assert.notEqual(prepared.referenceImages, sources);
  assert.equal(prepared.count, 1); assert.equal(Object.hasOwn(prepared, 'size'), false);
  assert.equal(prepared.credentialId, credential('image', FAL_BASE, GPT, 'fixture-image-key'));
  sources.reverse(); sources[0] = 'changed'; assert.notEqual(prepared.referenceImages[0], 'changed');
  for (const extra of [{}, { referenceImages: [] }, { referenceImages: Array(17).fill(uri(tinyPng)) },
    { referenceImage: uri(tinyPng), referenceImages: [uri(tinyPng)] }, { reference: summary }, { references: [summary] },
    { referenceImage: uri(tinyPng), count: 2 }, { referenceImage: uri(tinyPng), count: null },
    { referenceImage: uri(tinyPng), size: '1024x1024' }, { referenceImage: uri(tinyPng), size: null }]) {
    assert.throws(() => prepareImageGeneration({ prompt, ...extra }, imageSettings));
  }
  const internal = prepareImageGeneration({ prompt, count: 1, references: [summary] }, imageSettings, { internal: true });
  assert.equal(Object.hasOwn(internal, 'referenceImages'), false); assert.deepEqual(internal.references, [summary]);
  assert.throws(() => prepareImageGeneration({ prompt, referenceImage: uri(tinyPng) }, imageSettings, { internal: true }));
});

test('profile contract: Wan I2V requires exactly one input, resolution and five or ten seconds', () => {
  const prepared = prepareVideoGeneration({ prompt, referenceImage: uri(tinyPng), credentialId: 'spoofed' }, videoSettings);
  assert.deepEqual(prepared.referenceImages, [uri(tinyPng)]); assert.equal(prepared.seconds, 5); assert.equal(prepared.resolution, '1080p');
  assert.equal(Object.hasOwn(prepared, 'size'), false);
  assert.equal(prepared.credentialId, credential('video', FAL_BASE, I2V, 'fixture-video-key'));
  const internal = prepareVideoGeneration({ prompt, references: [summary] }, videoSettings, { internal: true });
  assert.deepEqual(internal.references, [summary]); assert.equal(internal.seconds, 5); assert.equal(internal.resolution, '1080p');
  assert.equal(Object.hasOwn(internal, 'referenceImages'), false);
  assert.throws(() => prepareVideoGeneration({ prompt, references: [summary], size: '720p-16:9' }, videoSettings, { internal: true }));
  for (const extra of [{}, { referenceImages: [] }, { referenceImages: [uri(tinyPng), uri(tinyPng)] },
    { referenceImage: uri(tinyPng), size: '720p-16:9' }, { referenceImage: uri(tinyPng), resolution: '4k' },
    { referenceImage: uri(tinyPng), seconds: 4 }, { references: [summary] }, { reference: summary }]) {
    assert.throws(() => prepareVideoGeneration({ prompt, ...extra }, videoSettings));
  }
  for (const model of [T2V, 'compatible-video']) {
    const settings = settingsFor('video', model, model === T2V ? FAL_BASE : 'http://127.0.0.1:8000/v1');
    assert.throws(() => prepareVideoGeneration({ prompt, referenceImage: uri(tinyPng) }, settings));
    assert.throws(() => prepareVideoGeneration({ prompt, references: [summary] }, settings));
  }
});

test('profile contract: fal JSON uses only reviewed fields and never raw caller reference inputs', () => {
  assert.deepEqual(falInput('image', { model: GPT, prompt, count: 1 }, { images: internalImages }), {
    prompt, image_urls: internalImages.map(image => `data:${image.mime};base64,${image.bytes.toString('base64')}`),
  });
  assert.deepEqual(falInput('video', { model: I2V, prompt, seconds: 10, resolution: '480p' }, { images: internalImages.slice(0, 1) }), {
    prompt, image_url: uri(tinyPng), duration: '10', resolution: '480p',
  });
  for (const kind of ['image', 'video']) {
    const params = kind === 'image' ? { model: GPT, prompt, count: 1 } : { model: I2V, prompt, seconds: 5, resolution: '1080p' };
    assert.throws(() => falInput(kind, params));
    assert.throws(() => falInput(kind, { ...params, referenceImage: uri(tinyPng) }, { images: internalImages.slice(0, 1) }));
    assert.throws(() => falInput(kind, { ...params, referenceImages: [uri(tinyPng)] }, { images: internalImages.slice(0, 1) }));
  }
  assert.throws(() => falInput('image', { model: GPT, prompt, count: 2 }, { images: internalImages }));
  assert.throws(() => falInput('image', { model: GPT, prompt, count: 1, size: '1024x1024' }, { images: internalImages }));
  assert.throws(() => falInput('video', { model: I2V, prompt, seconds: 5, resolution: '1080p' }, { images: internalImages }));
  const flux = { model: FLUX, prompt, count: 2, size: '1536x1024' };
  assert.deepEqual(falInput('image', flux), { prompt, num_images: 2, image_size: { width: 1536, height: 1024 }, output_format: 'png' });
  assert.throws(() => falInput('image', flux, { images: internalImages }));
  assert.deepEqual(falInput('video', { model: T2V, prompt, seconds: 5, size: '720p-16:9' }), { prompt, duration: '5', resolution: '720p', aspect_ratio: '16:9' });
});

test('profile contract: cached catalogs retain reviewed profiles and selection without altering identity or cache', async () => {
  for (const [kind, settings, expected] of [['image', settingsFor('image', FLUX), GPT], ['video', settingsFor('video', T2V), I2V]]) {
    const cached = { identity: modelCatalogConfig(settings, kind).identity, refreshedAt: '2026-12-12T00:00:00Z', models: [{ id: settings[`${kind}Model`] }, { id: settings[`${kind}Model`] }, { id: 'unreviewed/model' }] };
    const original = structuredClone(cached), view = modelCatalogView(settings, kind, cached);
    assert.ok(view.models.some(model => model.id === expected && model.supported === true));
    assert.equal(new Set(view.models.map(model => model.id)).size, view.models.length);
    assert.equal(view.refreshedAt, cached.refreshedAt); assert.deepEqual(cached, original);
    await assert.rejects(refreshModelCatalog(modelCatalogConfig(settings, kind), { request: async () => new Response('fixture', { status: 503 }) }), /503/);
    assert.deepEqual(modelCatalogView(settings, kind, cached), view);
    const changed = modelCatalogView({ ...settings, [`${kind}ApiKey`]: 'rotated', [`${kind}Model`]: 'manual/selected' }, kind, cached);
    assert.equal(changed.refreshedAt, null); assert.ok(changed.models.some(model => model.id === expected));
    assert.ok(changed.models.some(model => model.id === 'manual/selected' && model.source === 'selected'));
    assert.ok(!changed.models.some(model => model.id === 'unreviewed/model'));
  }
});

async function fixture(t, work) {
  const parent = process.env.EAC_REFERENCE_TMP || process.env.EAC_TEMPLATE_TMP || join(tmpdir(), 'opencode', 'eac-reference-profiles');
  await mkdir(parent, { recursive: true });
  const directory = await realpath(await mkdtemp(join(parent, 'reference-profile-')));
  try { await work(directory); }
  catch (error) {
    await writeFile(join(directory, 'failure.json'), JSON.stringify({ test: t.name, node: process.version, error: error.stack }, null, 2));
    t.diagnostic(`Retained reference profile failure: ${directory}`); throw error;
  }
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
async function raster(directory, name = 'red', size = '360x360', alpha = false) {
  const path = join(directory, `${name}-${size}-${alpha}.png`);
  await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${name}:s=${size},format=${alpha ? 'rgba' : 'rgb24'}`, '-frames:v', '1', path]);
  return readFile(path);
}
async function video(directory, name, { size = '320x320', sar = '1/1', seconds = 5 } = {}) {
  const path = join(directory, `${name}.mp4`);
  await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=4:d=${seconds}`, '-vf', `setsar=${sar}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path]);
  return path;
}
async function staged(directory, sources, policy) {
  const { stagePrivateImages } = await import('../src/private-image-inputs.mjs');
  const root = join(directory, 'image-inputs'), jobId = randomUUID();
  const summaries = await stagePrivateImages({ root, jobId, sources, policy });
  return { privateInputs: { root, jobId }, summaries };
}
const runtimeParams = (prepared, summaries) => { const { referenceImages, ...params } = prepared; return { ...params, references: summaries }; };

// These stubs exercise the official queue URL/auth/body contract entirely locally.
function falFixture(model, bytes, { count = 1 } = {}) {
  const requests = [], root = `${FAL_BASE}/${model.split('/').slice(0, 2).join('/')}/requests/reference_fixture`;
  const request = async (value, init = {}) => {
    const url = String(value), method = init.method || 'GET';
    requests.push({ url, method, headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
    assert.equal(init.redirect, 'error');
    if (url === 'https://v3.fal.media/files/reference-fixture/candidate') {
      assert.equal(init.headers?.authorization, undefined); return new Response(bytes);
    }
    assert.equal(init.headers.authorization, model.startsWith('openai/') || model === FLUX ? 'Key fixture-image-key' : 'Key fixture-video-key');
    if (method === 'POST') {
      assert.equal(url, `${FAL_BASE}/${model}`);
      return json({ request_id: 'reference_fixture', status_url: `${root}/status`, response_url: root, cancel_url: `${root}/cancel` });
    }
    if (url === `${root}/status`) return json({ status: 'COMPLETED' });
    assert.equal(url, root);
    return json(model === GPT || model === FLUX ? { images: Array.from({ length: count }, () => ({ url: 'https://v3.fal.media/files/reference-fixture/candidate' })) } : { video: { url: 'https://v3.fal.media/files/reference-fixture/candidate' } });
  };
  return { requests, request, pollIntervalMs: 1 };
}

test('credential identity rejects changed keys and missing own identity before any image or video request', t => fixture(t, async directory => {
  for (const kind of ['image', 'video']) {
    const prepare = kind === 'image' ? prepareImageGeneration : prepareVideoGeneration;
    const generate = kind === 'image' ? generateImageCandidates : generateVideoCandidate;
    const settings = settingsFor(kind, kind === 'image' ? FLUX : T2V), params = prepare({ prompt, ...(kind === 'image' ? { count: 1 } : {}) }, settings);
    let requests = 0;
    const request = async () => { requests++; throw new Error('Unexpected provider request'); };
    const outputDir = join(directory, kind);
    await assert.rejects(generate({ params, settings: { ...settings, [`${kind}ApiKey`]: 'rotated' }, outputDir, request, falOptions: { request } }), /设置.*变化/);
    const { credentialId, ...unbound } = params;
    await assert.rejects(generate({ params: unbound, settings, outputDir, request, falOptions: { request } }), /设置.*变化/);
    await assert.rejects(generate({ params: Object.assign(Object.create({ credentialId }), unbound), settings, outputDir, request, falOptions: { request } }), /设置.*变化/);
    assert.equal(requests, 0);
  }
}));

test('GPT ordered private rasters become exact image_urls and real decoded candidates', { timeout: 30000 }, t => fixture(t, async directory => {
  const red = await raster(directory), blue = await raster(directory, 'blue');
  const prepared = prepareImageGeneration({ prompt, referenceImages: [uri(red), uri(blue)] }, imageSettings);
  const group = await staged(directory, prepared.referenceImages);
  const remote = falFixture(GPT, red), events = [];
  const settings = { ...imageSettings };
  const pending = generateImageCandidates({ params: runtimeParams(prepared, group.summaries), settings,
    outputDir: join(directory, 'output'), privateInputs: group.privateInputs, falOptions: remote, onRemote: event => { events.push(event); } });
  settings.imageApiKey = 'changed-after-runtime-snapshot';
  const result = await pending;
  assert.deepEqual(remote.requests[0].body, { prompt, image_urls: [uri(red), uri(blue)] });
  assert.equal(result.candidates.length, 1); assert.equal(result.candidates[0].width, 360); assert.equal(result.candidates[0].height, 360);
  assert.deepEqual(await readFile(result.candidates[0].path), red); assert.deepEqual(result.references, group.summaries);
  assert.ok(events.some(event => event.id === 'reference_fixture' && event.status === 'completed'));
  assert.equal(Object.hasOwn(result, 'referenceImages'), false); assert.equal(Object.hasOwn(result, 'size'), false);
  assert.ok(!JSON.stringify(result).includes('base64,'));
}));

test('all private inputs are verified before a generation POST, including group hashes and frame geometry', { timeout: 30000 }, t => fixture(t, async directory => {
  const red = await raster(directory), blue = await raster(directory, 'blue');
  const prepared = prepareImageGeneration({ prompt, referenceImages: [uri(red), uri(blue)] }, imageSettings);
  const group = await staged(directory, prepared.referenceImages);
  let requests = 0;
  const request = async () => { requests++; throw new Error('Unverified input reached provider'); };
  const options = { settings: imageSettings, outputDir: join(directory, 'image-output'), privateInputs: group.privateInputs, request, falOptions: { request } };
  const corrupt = structuredClone(group.summaries); corrupt[1].sha256 = '0'.repeat(64);
  await assert.rejects(generateImageCandidates({ ...options, params: runtimeParams(prepared, corrupt) }));
  await assert.rejects(generateImageCandidates({ ...options, params: prepared }));
  await assert.rejects(generateImageCandidates({ ...options, params: runtimeParams(prepared, group.summaries), privateInputs: { ...group.privateInputs, jobId: randomUUID() } }));
  for (const bytes of [await raster(directory, 'red', '32x32'), await raster(directory, 'red', '360x360', true)]) {
    const frame = prepareVideoGeneration({ prompt, referenceImage: uri(bytes) }, videoSettings), input = await staged(directory, frame.referenceImages);
    await assert.rejects(generateVideoCandidate({ params: runtimeParams(frame, input.summaries), settings: videoSettings,
      privateInputs: input.privateInputs, outputDir: join(directory, randomUUID()), request, falOptions: { request } }));
  }
  assert.equal(requests, 0);
}));

test('compatible image edits send one multipart image with exact staged bytes, never files[]', { timeout: 30000 }, t => fixture(t, async directory => {
  const red = await raster(directory), received = [];
  const server = http.createServer(async (request, response) => {
    try {
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const form = await new Request('http://fixture.local', { method: 'POST', headers: { 'content-type': request.headers['content-type'] }, body: Buffer.concat(chunks) }).formData();
      const image = form.get('image');
      received.push({ path: request.url, fields: [...form.keys()], bytes: image instanceof Blob ? Buffer.from(await image.arrayBuffer()) : null });
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ data: [{ b64_json: red.toString('base64') }] }));
    } catch { response.writeHead(500); response.end(); }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  try {
    const settings = settingsFor('image', 'compatible-image', `http://127.0.0.1:${server.address().port}/v1`);
    const prepared = prepareImageGeneration({ prompt, count: 1, referenceImage: uri(red) }, settings);
    assert.throws(() => prepareImageGeneration({ prompt, referenceImages: [uri(red), uri(red)] }, settings));
    const input = await staged(directory, prepared.referenceImages);
    const result = await generateImageCandidates({ params: runtimeParams(prepared, input.summaries), settings, privateInputs: input.privateInputs, outputDir: join(directory, 'output') });
    assert.equal(received.length, 1); assert.equal(received[0].path, '/v1/images/edits');
    assert.deepEqual(received[0].fields.sort(), ['image', 'model', 'n', 'prompt', 'size']); assert.deepEqual(received[0].bytes, red);
    assert.deepEqual(await readFile(result.candidates[0].path), red);
  } finally { await new Promise(done => { server.close(done); server.closeAllConnections(); }); }
}));

test('FLUX retains its existing JSON and real candidate publication without reference inputs', { timeout: 30000 }, t => fixture(t, async directory => {
  const red = await raster(directory), settings = settingsFor('image', FLUX);
  assert.throws(() => prepareImageGeneration({ prompt, referenceImage: uri(red) }, settings));
  const params = prepareImageGeneration({ prompt, count: 2 }, settings), remote = falFixture(FLUX, red, { count: 2 });
  const result = await generateImageCandidates({ params, settings, outputDir: join(directory, 'output'), falOptions: remote });
  assert.deepEqual(remote.requests[0].body, { prompt, num_images: 2, image_size: { width: 1024, height: 1024 }, output_format: 'png' });
  assert.equal(result.candidates.length, 2);
}));

test('Wan I2V accepts a real square H264 MP4 and records actual dimensions while T2V rejects it', { timeout: 30000 }, t => fixture(t, async directory => {
  const red = await raster(directory, 'red', '360x480'), movie = await readFile(await video(directory, 'square'));
  const prepared = prepareVideoGeneration({ prompt, referenceImage: uri(red) }, videoSettings), group = await staged(directory, prepared.referenceImages);
  const remote = falFixture(I2V, movie);
  const result = await generateVideoCandidate({ params: runtimeParams(prepared, group.summaries), settings: videoSettings, outputDir: join(directory, 'i2v'), privateInputs: group.privateInputs, falOptions: remote });
  assert.deepEqual(remote.requests[0].body, { prompt, image_url: uri(red), duration: '5', resolution: '1080p' });
  assert.equal(result.width, 320); assert.equal(result.height, 320); assert.equal(result.duration, 5);
  assert.deepEqual(result.references, group.summaries); assert.deepEqual(await readFile(result.path), movie);
  const settings = settingsFor('video', T2V), params = prepareVideoGeneration({ prompt }, settings), t2v = falFixture(T2V, movie);
  await assert.rejects(generateVideoCandidate({ params, settings, outputDir: join(directory, 't2v'), falOptions: t2v }), /比例/);
  assert.deepEqual(await readdir(join(directory, 't2v')), []);
}));

test('Wan I2V refuses non-neutral SAR and rotation from actual probed MP4 fixtures', { timeout: 30000 }, t => fixture(t, async directory => {
  const red = await raster(directory), prepared = prepareVideoGeneration({ prompt, referenceImage: uri(red) }, videoSettings);
  const input = await staged(directory, prepared.referenceImages), sar = await video(directory, 'sar', { sar: '2/1' });
  const plain = await video(directory, 'plain'), rotated = join(directory, 'rotated.mp4');
  // Set stream display side data explicitly; a legacy rotate metadata tag does
  // not create a display matrix on current FFmpeg. Stream copy preserves pixels.
  await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-display_rotation:v:0', '90', '-i', plain, '-c', 'copy', rotated]);
  const sarMetadata = await probeMedia(sar), rotationMetadata = await probeMedia(rotated);
  assert.equal(sarMetadata.streams.find(stream => stream.codec_type === 'video').sample_aspect_ratio, '2:1');
  assert.ok(rotationMetadata.streams.some(stream => stream.side_data_list?.some(data => data.side_data_type === 'Display Matrix' && Math.abs(data.rotation) === 90)));
  for (const [name, path] of [['sar', sar], ['rotation', rotated]]) {
    const outputDir = join(directory, name + '-output'), remote = falFixture(I2V, await readFile(path));
    await assert.rejects(generateVideoCandidate({ params: runtimeParams(prepared, input.summaries), settings: videoSettings, privateInputs: input.privateInputs, outputDir, falOptions: remote }), /H\.264|比例|几何/);
    assert.deepEqual(await readdir(outputDir), []);
  }
}));
