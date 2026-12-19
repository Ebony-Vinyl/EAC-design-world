import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloudMediaStatus, cloudMediaUrl, cloudRequestProfile, cloudRequestProfiles, cloudVideoResponse,
  generateCloudMedia, matchesCloudBinding, resumeCloudMedia, validateCloudMediaParams } from '../src/cloud-media.mjs';
import { generateImageCandidates, prepareImageGeneration } from '../src/image-generation.mjs';
import { generateVideoCandidate, prepareVideoGeneration } from '../src/video-generation.mjs';
import { runMediaProcess } from '../src/media/index.mjs';

const key = 'fixture-media-credential';
const id = 'job_7127-a';
const common = { key, idempotencyKey: 'local-job-1', pollIntervalMs: 0, timeoutMs: 5000 };
const prompt = 'Mountain lake';
const wan = 'alibaba/wan-2.5/text-to-video';
const examples = [
  { provider: 'atlas', base: 'https://api.atlascloud.ai/api/v1', host: 'storage.atlascloud.ai',
    image: { model: 'google/nano-banana-2/text-to-image', submit: '/model/generateImage',
      body: { prompt, model: 'google/nano-banana-2/text-to-image', aspect_ratio: '1:1', resolution: '1k', output_format: 'png' } },
    video: { model: wan, submit: '/model/generateVideo', body: { model: wan, prompt, duration: 5, size: '1280*720' } },
    poll: () => `/model/prediction/${id}` },
  { provider: 'wavespeed', base: 'https://api.wavespeed.ai/api/v3', host: 'media.wavespeed.ai',
    image: { model: 'wavespeed-ai/flux-dev', submit: '/wavespeed-ai/flux-dev',
      body: { prompt, size: '1024*1024', enable_sync_mode: false, enable_base64_output: false } },
    video: { model: wan, submit: `/${wan}`, body: { prompt, duration: 5, size: '1280*720' } },
    poll: () => `/predictions/${id}/result` },
  { provider: 'opendesign', base: 'https://amr-link.open-design.ai/api/v1/media', host: 'media.open-design.ai',
    image: { model: 'gpt-image-2.6-flare', submit: '/images/generations',
      body: { prompt, model: 'gpt-image-2.6-flare', output: { aspect_ratio: '16:9', resolution: '2K' }, output_format: 'png', n: 1 } },
    video: { model: 'doubao-seedance-2-5-260628', submit: '/videos/tasks',
      body: { prompt, model: 'doubao-seedance-2-5-260628', duration: 5, resolution: '720p' } },
    poll: kind => `/${kind}s/tasks/${id}` },
];

function optionsFor(example, kind) {
  const params = { base: example.base, model: example[kind].model, prompt,
    ...(kind === 'video' ? { seconds: 5, size: '1280x720' } : example.provider === 'opendesign' ? { count: 1 } : { count: 1, size: '1024x1024' }) };
  return { ...common, kind, params };
}
const json = body => Response.json(body);
const accepted = () => json({ data: { id, status: 'created', urls: { get: 'https://untrusted.example/ignore' } } });

test('same Wan model on two native endpoints retains distinct bindings across admission and recovery', () => {
  const { params } = optionsFor(examples[0], 'video');
  const other = optionsFor(examples[1], 'video').params;
  assert.equal(params.model, other.model);
  const atlas = cloudRequestProfiles[cloudRequestProfile('video-generate', params)];
  const wave = cloudRequestProfiles[cloudRequestProfile('video-generate', other)];
  assert.notEqual(atlas.protocol, wave.protocol);
  const binding = { base: params.base, fullModelEndpoint: params.model, provider: 'atlas', protocol: atlas.protocol, credentialSlot: 'videoApiKey' };
  assert.equal(matchesCloudBinding('video', binding), true);
  for (const patch of [{ base: other.base }, { protocol: wave.protocol }, { provider: 'wavespeed' }, { credentialSlot: 'imageApiKey' }]) {
    assert.equal(matchesCloudBinding('video', { ...binding, ...patch }), false);
  }
  assert.throws(() => cloudRequestProfile('image-generate', params));
  assert.equal(cloudRequestProfile('image-generate', { base: 'https://service.example/v1' }), null);
  assert.deepEqual(validateCloudMediaParams('video', params), params);
  assert.throws(() => validateCloudMediaParams('video', { ...params, size: '720p-16:9' }));
});

for (const example of examples) for (const kind of ['image', 'video']) {
  test(`${example.provider} ${kind} submits the reviewed payload once and resumes only the original task`, async () => {
    const { provider, base, host } = example;
    const options = optionsFor(example, kind);
    const workspace = provider === 'opendesign';
    const settings = { [`${kind}ApiBase`]: base, [`${kind}Model`]: example[kind].model, [`${kind}ApiKey`]: key };
    const status = cloudMediaStatus(kind, settings);
    assert.equal(status.available, true);
    assert.equal(status.maxReferences, 0);
    assert.equal(cloudMediaStatus(kind, { ...settings, [`${kind}Model`]: 'unsupported' }).available, false);
    assert.equal(cloudMediaStatus(kind, { ...settings, [`${kind}ApiKey`]: '' }).available, false);
    const url = `https://${host}/private/${kind}?signature=fixture-signed-url`;
    const calls = [], events = [], receipts = [];
    const done = () => workspace ? json({ task_id: id, status: 'succeeded', assets: [{ url }] })
      : json({ code: 200, data: { id, status: 'completed', outputs: [url] } });
    const request = async (target, init) => {
      calls.push({ target, ...init });
      if (calls.length === 1) return workspace ? json({ task_id: id }) : accepted();
      if (calls.length === 2) return workspace ? json({ task_id: id, status: 'running' }) : json({ data: { id, status: 'processing' } });
      return done();
    };
    const handlers = { request, onAccepted: async remote => receipts.push(remote), onRemote: async event => events.push(event) };
    const result = await generateCloudMedia({ ...options, ...handlers });
    const remote = { provider, id, model: example[kind].model };
    assert.deepEqual(receipts, [remote]);
    assert.deepEqual(events.map(event => event.status), ['queued', 'in_progress', 'completed']);
    assert.equal(result.id, id);
    if (kind === 'image') assert.deepEqual(result.images, [{ url }]);
    else assert.deepEqual(result.source, workspace ? { kind: 'opendesign-video', remoteId: id } : { kind: 'url', url });
    assert.deepEqual(await resumeCloudMedia({ ...options, ...handlers, remote }), result);
    assert.equal(receipts.length, 1);
    assert.deepEqual(calls.map(c => c.method), ['POST', 'GET', 'GET', 'GET']);
    assert.equal(calls[0].target, base + example[kind].submit);
    assert.deepEqual(JSON.parse(calls[0].body), example[kind].body);
    assert.equal(calls[0].headers['idempotency-key'], workspace ? common.idempotencyKey : undefined);
    for (const call of calls.slice(1)) {
      assert.equal(call.target, base + example.poll(kind));
      assert.equal(call.body, undefined);
      assert.equal(call.headers['idempotency-key'], undefined);
    }
    for (const call of calls) {
      assert.equal(call.headers.authorization, `Bearer ${key}`);
      assert.equal(call.redirect, 'error');
    }
    assert.doesNotMatch(JSON.stringify([status, events, receipts]), /fixture-media-credential|fixture-signed-url/);
  });
}

test('rejects unsafe requests, cross-profile resume and missing workspace identity before any request', async () => {
  let count = 0;
  const request = () => { count++; throw new Error('unexpected request'); };
  const { params, ...options } = optionsFor(examples[0], 'image');
  for (const override of [{ base: 'https://api.atlascloud.ai/api/v1/subpath' }, { model: '../other' }, { count: 2 },
    { size: '1x1' }, { referenceImages: [] }, { prompt: '' }, { seconds: 5 }]) {
    await assert.rejects(generateCloudMedia({ ...options, params: { ...params, ...override }, request }));
  }
  await assert.rejects(generateCloudMedia({ ...optionsFor(examples[2], 'video'), request, idempotencyKey: undefined }), /幂等/);
  for (const override of [{ id: 'x/y' }, { id: key }, { model: 'other' }, { provider: 'wavespeed' }, { id: '' }]) {
    await assert.rejects(resumeCloudMedia({ ...options, params, request, remote: { id, provider: 'atlas', model: params.model, ...override } }), /标识|绑定/);
  }
  assert.equal(count, 0);
});

test('unknown submissions, invalid polling responses and terminal failures never retry or surface bodies, URLs or keys', async () => {
  const options = optionsFor(examples[1], 'image');
  const privateDetail = `fixture-error ${key}`;
  for (const response of [() => { throw new Error(privateDetail); }, () => new Response(privateDetail, { status: 401 }),
    () => new Response(privateDetail), () => json({ data: { id, status: 'unknown' } }),
    () => json({ data: { id: 'wrong-task', status: 'completed', outputs: ['https://media.wavespeed.ai/test'] } }),
    () => json({ data: { id, status: 'timeout', error: privateDetail } }),
    () => json({ data: { id, status: 'failed', error: privateDetail } }),
    () => json({ data: { id, status: 'completed', outputs: [] } }),
    () => json({ data: { id, status: 'completed', outputs: ['https://media.wavespeed.ai/one', 'https://media.wavespeed.ai/two'] } }),
    () => json({ data: { id, status: 'completed', outputs: ['https://untrusted.example/private'] } }),
    () => new Response(' '.repeat(1024 * 1024 + 1))]) {
    const methods = [];
    await assert.rejects(generateCloudMedia({ ...options, request: async (_, init) => {
      methods.push(init.method); return methods.length === 1 ? accepted() : response();
    } }), error => !/fixture-|untrusted|wrong-task/.test(error.message));
    assert.deepEqual(methods, ['POST', 'GET']);
  }
  let sent = 0;
  await assert.rejects(generateCloudMedia({ ...options, request: async () => { sent++; throw new Error(privateDetail); } }), /结果未知/);
  assert.equal(sent, 1);
});

test('abort and receipt write failure stop a paid job before the first poll', async () => {
  const options = optionsFor(examples[0], 'video');
  for (const fail of [true, false]) {
    const controller = new AbortController();
    let calls = 0;
    await assert.rejects(generateCloudMedia({ ...options, signal: controller.signal, request: async () => { calls++; return accepted(); },
      onAccepted: async () => { if (fail) throw new Error('fixture-checkpoint'); controller.abort(); } }), fail ? /fixture-checkpoint/ : { name: 'AbortError' });
    assert.equal(calls, 1);
  }
});

test('signed downloads remain scoped to their provider and only the original OpenDesign content route receives Authorization', async () => {
  for (const url of ['http://localhost/private', 'https://api.atlascloud.ai/private', 'https://storage.atlascloud.ai.attacker.example/x',
    'https://storage.atlascloud.ai:8443/x', 'https://storage.atlascloud.ai/x?api_key=masked', 'https://storage.atlascloud.ai/x?token=fixture%2Dmedia%2Dcredential',
    'https://media.open-design.ai/file', 'https://user@storage.atlascloud.ai/x']) {
    assert.throws(() => cloudMediaUrl(url, { provider: 'atlas', key }));
  }
  const options = optionsFor(examples[2], 'video');
  const source = { kind: 'opendesign-video', remoteId: id };
  const remote = { provider: 'opendesign', model: options.params.model, id };
  const calls = [];
  const request = async (url, init) => {
    calls.push({ url, ...init });
    return calls.length === 1 ? Response.redirect('https://media.open-design.ai/signed.mp4', 302) : new Response('media');
  };
  await assert.rejects(cloudVideoResponse({ ...options, remote, source: { ...source, remoteId: 'other' }, request }), /不匹配/);
  assert.equal(calls.length, 0);
  const stream = await cloudVideoResponse({ ...options, remote, source, request });
  assert.equal(await stream.text(), 'media');
  assert.equal(calls[0].url, `${options.params.base}/videos/tasks/${id}/content`);
  assert.equal(calls[0].headers.authorization, `Bearer ${key}`);
  assert.equal(calls[0].redirect, 'manual');
  assert.equal(calls[1].headers, undefined);
  assert.equal(calls[1].redirect, 'error');
  let redirects = 0;
  await assert.rejects(cloudVideoResponse({ ...options, remote, source, request: async () => {
    redirects++; return Response.redirect('https://unknown.example/path', 302);
  } }), /下载失败/);
  assert.equal(redirects, 1);
});

test('Atlas image and OpenDesign video traverse provider adapters, validated downloads and local media publication', { timeout: 120000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-cloud-adapter-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aYp0AAAAASUVORK5CYII=', 'base64');
  const imageSettings = { imageApiBase: examples[0].base, imageModel: examples[0].image.model, imageApiKey: key };
  const imageParams = prepareImageGeneration({ prompt, count: 1 }, imageSettings);
  const imageCalls = [];
  const imageRequest = async (target, init = {}) => {
    imageCalls.push({ target: String(target), ...init });
    if (String(target) === examples[0].base + examples[0].image.submit) return json({ code: 200, data: { id, status: 'queued' } });
    if (String(target) === examples[0].base + examples[0].poll()) return json({ code: 200, data: { id, status: 'completed', outputs: ['https://storage.atlascloud.ai/generated/image.png'] } });
    if (String(target) === 'https://storage.atlascloud.ai/generated/image.png') return new Response(imageBytes);
    throw new Error('unexpected Atlas request');
  };
  const image = await generateImageCandidates({ params: imageParams, settings: imageSettings, outputDir: join(directory, 'images'), request: imageRequest, onRemote: async () => {} });
  assert.equal(image.candidates.length, 1);
  assert.deepEqual(await readFile(image.candidates[0].path), imageBytes);
  assert.deepEqual(imageCalls.map(call => call.method || 'GET'), ['POST', 'GET', 'GET']);
  assert.equal(imageCalls[0].headers.authorization, `Bearer ${key}`);
  assert.equal(new Headers(imageCalls[2].headers).get('authorization'), null);

  const videoPath = join(directory, 'source.mp4');
  await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=5:d=5', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', videoPath]);
  const videoBytes = await readFile(videoPath);
  const videoSettings = { videoApiBase: examples[2].base, videoModel: examples[2].video.model, videoApiKey: key };
  const videoParams = prepareVideoGeneration({ prompt }, videoSettings);
  const videoCalls = [];
  const videoRequest = async (target, init = {}) => {
    videoCalls.push({ target: String(target), ...init });
    if (String(target) === examples[2].base + examples[2].video.submit) return json({ task_id: id });
    if (String(target) === examples[2].base + examples[2].poll('video')) return videoCalls.filter(call => call.method === 'GET').length === 1
      ? json({ task_id: id, status: 'running' }) : json({ task_id: id, status: 'succeeded', assets: [] });
    if (String(target) === examples[2].base + `/videos/tasks/${id}/content`) return new Response(videoBytes);
    throw new Error('unexpected OpenDesign request');
  };
  const video = await generateVideoCandidate({ params: videoParams, settings: videoSettings, outputDir: join(directory, 'videos'), request: videoRequest,
    idempotencyKey: 'engine-job-1', pollIntervalMs: 0, onRemote: async () => {} });
  assert.equal(video.remoteId, id);
  assert.equal(video.width, 1280);
  assert.equal(video.height, 720);
  assert.deepEqual(await readFile(video.path), videoBytes);
  assert.equal(videoCalls[0].headers.authorization, `Bearer ${key}`);
  assert.equal(videoCalls[0].headers['idempotency-key'], 'engine-job-1');
  const content = videoCalls.find(call => call.target.endsWith(`/videos/tasks/${id}/content`));
  assert.equal(content.headers.authorization, `Bearer ${key}`);
  assert.equal(videoCalls.filter(call => call.method === 'POST').length, 1);
});
