import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMediaProcess } from '../src/media/index.mjs';
import { runFalQueue } from '../src/fal-generation.mjs';
import { audioGenerationStatus, validateAudioSettings, prepareAudioGeneration,
  generateAudioCandidate, verifyAudioCandidate, discardAudioCandidate } from '../src/audio-generation.mjs';

const MUSIC = 'elevenlabs/music/v2.5', SFX = 'elevenlabs/sound-effects/v3';
const KEY = 'audio-fixture-secret', SIGNED = 'signed-fixture-private';
const settings = { audioApiKey: ` ${KEY} `, ttsApiKey: 'tts-only', imageApiKey: 'image-only', videoApiKey: 'video-only' };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
let root, audio, measured;

before(async () => {
  const scratch = process.env.EAC_AUDIO_TEST_ROOT || join(tmpdir(), 'eac-cloud-audio-fixtures');
  await fs.mkdir(scratch, { recursive: true });
  // Match the physical output root recorded by engine.generationOutputDirectory.
  root = await fs.realpath(await fs.mkdtemp(join(scratch, 'run-')));
  const path = join(root, 'tone.mp3');
  await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    'sine=frequency=523:sample_rate=44100:duration=2', '-c:a', 'libmp3lame', '-b:a', '128k', path]);
  audio = await fs.readFile(path);
  const probe = await runMediaProcess('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', path]);
  measured = JSON.parse(probe.stdout);
  console.log(`Retained F20 fixtures: ${root}`);
});

async function fixture(t, options = {}) {
  const projectId = randomUUID(), id = randomUUID(), directory = join(root, projectId, id, 'audio-generation');
  const kind = options.kind || 'music', model = kind === 'music' ? MUSIC : SFX;
  const requestId = `audio_${id}`, requestRoot = `https://queue.fal.run/${model.split('/').slice(0, 2).join('/')}/requests/${requestId}`;
  const mediaUrl = options.mediaUrl || `https://v3.fal.media/files/fixture/candidate.mp3?signature=${SIGNED}`;
  const requests = [], remote = [];
  let polls = 0;
  const request = async (value, init = {}) => {
    const url = new URL(value), row = { url: url.href, method: init.method || 'GET',
      headers: Object.fromEntries(new Headers(init.headers).entries()), redirect: init.redirect,
      body: init.body ? JSON.parse(init.body) : undefined };
    requests.push(row);
    assert.equal(init.redirect, 'error');
    if (url.hostname === 'v3.fal.media') {
      assert.equal(row.headers.authorization, undefined, 'CDN must not receive a provider key');
      return options.download ? options.download(init, directory) : new Response(audio, { headers: { 'content-type': 'audio/mpeg' } });
    }
    assert.equal(url.origin, 'https://queue.fal.run');
    assert.equal(row.headers.authorization, `Key ${KEY}`);
    if (row.method === 'POST') {
      assert.equal(url.href, `https://queue.fal.run/${model}`);
      return options.submit ? options.submit(requestRoot, requestId) : json({ request_id: requestId,
        response_url: requestRoot, status_url: `${requestRoot}/status`, cancel_url: `${requestRoot}/cancel` });
    }
    if (url.href === `${requestRoot}/status`) {
      const states = options.states || ['IN_QUEUE', 'IN_PROGRESS', 'COMPLETED'];
      const status = states[Math.min(polls++, states.length - 1)];
      return options.status ? options.status(requestId) : json({ request_id: requestId, status }, status === 'COMPLETED' ? 200 : 202);
    }
    assert.equal(url.href, requestRoot, 'queries use owner/app, without the endpoint version');
    return options.result ? options.result() : json({ audio: { url: mediaUrl } });
  };
  const params = prepareAudioGeneration({ kind, prompt: '  Original local fixture  ', ...options.params }, settings);
  t.after(async () => {
    const evidence = join(root, `${id}-requests.json`);
    await fs.writeFile(evidence, JSON.stringify({ directory, requests, remote }, null, 2));
  });
  return { directory, id, projectId, requests, remote, params, request,
    run(extra = {}) { return generateAudioCandidate({ params, settings, outputDir: directory,
      signal: new AbortController().signal, onRemote: async value => { remote.push(value); await options.onRemote?.(value, directory); },
      falOptions: { request, pollIntervalMs: 1 }, ...extra }); } };
}
const entries = directory => fs.readdir(directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
const safeError = error => {
  assert.ok(error instanceof Error);
  assert.ok(!error.message.includes(KEY), error.message);
  assert.ok(!error.message.includes(SIGNED), error.message);
  assert.ok(!error.message.includes('https://'), error.message);
  return true;
};

test('F20 credentials are independent and prepared identities pin the kind, endpoint and trimmed key', async () => {
  assert.equal(validateAudioSettings(settings), KEY);
  for (const absent of [{}, { audioApiKey: '', ttsApiKey: KEY }, { audioApiKey: ' ', imageApiKey: KEY, videoApiKey: KEY }]) {
    assert.equal(validateAudioSettings(absent), '');
    assert.throws(() => prepareAudioGeneration({ kind: 'music', prompt: 'original' }, absent), /API Key/);
  }
  for (const key of [null, 12, false, {}, 'bad\nkey', 'bad\u007fkey', 'x'.repeat(4097)]) assert.throws(() => validateAudioSettings({ audioApiKey: key }), /API Key/);
  const previous = process.env.FAL_KEY;
  try {
    process.env.FAL_KEY = KEY;
    assert.equal((await audioGenerationStatus({ ttsApiKey: KEY })).available, false);
    assert.throws(() => prepareAudioGeneration({ kind: 'sfx', prompt: 'rain' }, {}), /API Key/);
  } finally { if (previous === undefined) delete process.env.FAL_KEY; else process.env.FAL_KEY = previous; }
  const music = prepareAudioGeneration({ kind: 'music', prompt: '  original music  ' }, settings);
  assert.deepEqual(music, { provider: 'fal', kind: 'music', model: MUSIC, prompt: 'original music', seconds: 30,
    forceInstrumental: true, credentialId: hash(JSON.stringify(['audio', 'https://queue.fal.run', MUSIC, KEY])) });
  const sfx = prepareAudioGeneration({ kind: 'sfx', prompt: 'rain' }, settings);
  assert.equal(sfx.seconds, 5); assert.equal(sfx.promptInfluence, 0.3); assert.equal(sfx.loop, false);
  assert.notEqual(sfx.credentialId, music.credentialId);
  assert.ok(!JSON.stringify([music, sfx, await audioGenerationStatus(settings)]).includes(KEY));
});

test('F20 rejects unknown, cross-profile and caller-forced controls without coercion', () => {
  for (const kind of ['music', 'sfx']) {
    const maximum = kind === 'music' ? 4100 : 450;
    assert.equal(prepareAudioGeneration({ kind, prompt: 'x'.repeat(maximum) }, settings).prompt.length, maximum);
    for (const extra of [{ prompt: '' }, { prompt: '  ' }, { prompt: 12 }, { prompt: 'x'.repeat(maximum + 1) },
      { seconds: null }, { seconds: '5' }, { seconds: NaN }, { seconds: Infinity },
      { provider: 'other' }, { model: kind === 'music' ? MUSIC : SFX }, { base: 'https://queue.fal.run' },
      { credentialId: 'caller-forced' }, { output_format: 'pcm_44100' }, { enable_safety_checker: false },
      { seed: 1 }, { composition_plan: {} }, { unknown: true }]) {
      assert.throws(() => prepareAudioGeneration({ kind, prompt: 'original', ...extra }, settings));
    }
  }
  for (const params of [null, [], { kind: '__proto__', prompt: 'x' }, { kind: 'voice', prompt: 'x' }, { prompt: 'x' },
    { kind: 'music', prompt: 'x', seconds: 2.999 }, { kind: 'music', prompt: 'x', seconds: 600.001 },
    { kind: 'sfx', prompt: 'x', seconds: 0.499 }, { kind: 'sfx', prompt: 'x', seconds: 30.001 },
    { kind: 'music', prompt: 'x', forceInstrumental: 'true' }, { kind: 'music', prompt: 'x', loop: false },
    { kind: 'music', prompt: 'x', promptInfluence: 0.3 }, { kind: 'sfx', prompt: 'x', forceInstrumental: true },
    { kind: 'sfx', prompt: 'x', promptInfluence: -0.1 }, { kind: 'sfx', prompt: 'x', promptInfluence: 1.1 },
    { kind: 'sfx', prompt: 'x', promptInfluence: NaN }, { kind: 'sfx', prompt: 'x', loop: 1 }]) {
    assert.throws(() => prepareAudioGeneration(params, settings));
  }
  for (const [kind, seconds] of [['music', 3], ['music', 600], ['sfx', 0.5], ['sfx', 30]]) {
    assert.equal(prepareAudioGeneration({ kind, seconds, prompt: 'original' }, settings).seconds, seconds);
  }
});

test('F20 status exposes reviewed kind profiles and preflights both media tools before POST', async t => {
  const status = await audioGenerationStatus(settings);
  assert.equal(status.provider, 'fal'); assert.equal(status.available, true);
  assert.equal(status.profiles.music.model, MUSIC); assert.equal(status.profiles.sfx.model, SFX);
  assert.equal(status.profiles.music.maximumText, 4100); assert.equal(status.profiles.sfx.maximumText, 450);
  const f = await fixture(t), previousPath = process.env.PATH;
  try {
    process.env.PATH = '';
    const unavailable = await audioGenerationStatus(settings);
    assert.equal(unavailable.available, false); assert.match(unavailable.detail, /FFmpeg.*FFprobe/);
    await assert.rejects(f.run(), /FFmpeg.*FFprobe/);
  } finally { process.env.PATH = previousPath; }
  assert.equal(f.requests.length, 0);
});

test('fal accepts numeric dotted version segments and rejects traversal, query, hash and encoded separators before I/O', async () => {
  for (const model of [MUSIC, 'owner/app/v2.5.1', 'fal-ai/flux/schnell']) {
    const root = `https://queue.fal.run/${model.split('/').slice(0, 2).join('/')}/requests/version_fixture`;
    const calls = [];
    const result = await runFalQueue({ model, body: {}, key: KEY, signal: new AbortController().signal,
      request: async (url, init) => { calls.push([url, init.method]); return json(init.method === 'POST'
        ? { request_id: 'version_fixture', response_url: root, status_url: `${root}/status` }
        : url.endsWith('/status') ? { status: 'COMPLETED' } : { audio: { url: 'https://v3.fal.media/fixture.mp3' } }); } });
    assert.equal(result.id, 'version_fixture');
    assert.deepEqual(calls, [[`https://queue.fal.run/${model}`, 'POST'], [`${root}/status`, 'GET'], [root, 'GET']]);
  }
  for (const model of ['owner/app/.', 'owner/app/..', 'owner/app/../v2.5', 'owner/app/./v2.5', 'owner/app//v2.5',
    'owner/app/v2..5', 'owner/app/v2.5.', 'owner/app/.v2.5', 'owner/app/foo.bar', 'owner/app/v2.5beta',
    'owner/app/v2.5?x=1', 'owner/app/v2.5#fragment', 'owner/app/v2%2e5', 'owner/app/v2%2f5',
    'owner/app/v2%5c5', 'owner/app/%2e%2e/v2.5', 'owner/app/v2\\5', '/owner/app/v2.5', 'owner/app/v2.5/']) {
    let calls = 0;
    await assert.rejects(runFalQueue({ model, body: {}, key: KEY, signal: new AbortController().signal,
      request: async () => { calls++; assert.fail('invalid model must fail before HTTP'); } }), /模型路径无效/);
    assert.equal(calls, 0, model);
  }
});

test('music uses native v2.5 fields, owner/app polling, real measured MP3 and exactly one paid POST', async t => {
  const f = await fixture(t, { params: { seconds: 3.1235, forceInstrumental: false } });
  const result = await f.run();
  assert.deepEqual(f.requests.filter(r => r.method === 'POST').map(r => r.body), [{ prompt: 'Original local fixture',
    music_length_ms: 3124, force_instrumental: false, output_format: 'mp3_44100_128', enable_safety_checker: true }]);
  assert.deepEqual(f.remote.map(r => r.status), ['queued', 'queued', 'in_progress', 'completed']);
  assert.equal(f.requests[0].url, `https://queue.fal.run/${MUSIC}`);
  assert.ok(!f.requests.slice(1).some(r => r.url.includes('/v2.5/requests/')));
  assert.equal(result.path, join(f.directory, 'candidate.mp3'));
  assert.equal(result.kind, 'music'); assert.equal(result.model, MUSIC);
  assert.equal(result.bytes, audio.length); assert.equal(result.sha256, hash(audio));
  assert.equal(result.sampleRate, 44100); assert.equal(result.channels, 1);
  assert.equal(result.duration, Number(measured.format.duration));
  assert.notEqual(result.duration, f.params.seconds, 'duration comes from the media, not the request');
  assert.equal(result.remoteId, f.remote[0].id);
  assert.deepEqual(await fs.readFile(result.path), audio);
  assert.deepEqual(await entries(f.directory), ['candidate.mp3']);
  assert.ok(!JSON.stringify(result).includes(KEY)); assert.ok(!JSON.stringify(result).includes(SIGNED));
  await verifyAudioCandidate(result);
});

test('SFX uses text, floating seconds, influence and loop without music aliases or implicit adoption', async t => {
  const f = await fixture(t, { kind: 'sfx', params: { seconds: 0.5, promptInfluence: 0.8, loop: true } });
  const result = await f.run();
  const posts = f.requests.filter(r => r.method === 'POST');
  assert.equal(posts.length, 1); assert.equal(posts[0].url, `https://queue.fal.run/${SFX}`);
  assert.deepEqual(posts[0].body, { text: 'Original local fixture', duration_seconds: 0.5, prompt_influence: 0.8,
    loop: true, output_format: 'mp3_44100_128', enable_safety_checker: true });
  assert.equal(result.kind, 'sfx'); assert.equal(result.model, SFX);
  assert.equal(result.duration, Number(measured.format.duration));
  assert.equal(result.voicePath, undefined); assert.equal(result.musicPath, undefined); assert.equal(result.assets, undefined);
});
test('execution refuses changed or forged model/credential/kind before HTTP and cannot override the pinned body via falOptions', async t => {
  const f = await fixture(t);
  for (const [params, current] of [
    [{ ...f.params, model: SFX }, settings], [{ ...f.params, credentialId: 'caller-forced' }, settings],
    [{ ...f.params, kind: 'sfx' }, settings], [{ ...f.params, base: 'https://other.example' }, settings],
    [{ ...f.params, provider: 'other' }, settings], [{ ...f.params, credentialId: undefined }, settings],
    [f.params, { ...settings, audioApiKey: 'changed-key' }], [f.params, { ...settings, audioApiKey: '' }],
  ]) await assert.rejects(f.run({ params, settings: current }), safeError);
  assert.equal(f.requests.length, 0);
  const result = await f.run({ falOptions: { request: f.request, pollIntervalMs: 1, model: SFX,
    key: 'forged-key', body: { output_format: 'pcm_44100' } } });
  assert.equal(result.model, MUSIC);
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
  assert.equal(f.requests[0].headers.authorization, `Key ${KEY}`);
  assert.equal(f.requests[0].body.output_format, 'mp3_44100_128');
});

test('candidate verification rejects same-size tampering, truncation, forged metadata and missing files', async t => {
  const f = await fixture(t), candidate = await f.run();
  for (const extra of [{ bytes: candidate.bytes + 1 }, { bytes: 0 }, { bytes: 65 * 1024 * 1024 },
    { sha256: 'bad' }, { kind: 'sfx', model: MUSIC }, { duration: NaN }, { duration: 601 }, { channels: 3 }, { sampleRate: 0 }]) {
    await assert.rejects(verifyAudioCandidate({ ...candidate, ...extra }), /已变化/);
  }
  const modified = Buffer.from(audio); modified[modified.length - 1] ^= 255;
  await fs.writeFile(candidate.path, modified);
  await assert.rejects(verifyAudioCandidate(candidate), /已变化/);
  await fs.writeFile(candidate.path, audio.subarray(0, 50));
  await assert.rejects(verifyAudioCandidate(candidate), /已变化/);
  await fs.rm(candidate.path);
  await assert.rejects(verifyAudioCandidate(candidate), error => safeError(error) && /不可读取/.test(error.message));
  const controller = new AbortController(); controller.abort(new Error(`${KEY} ${SIGNED}`));
  await assert.rejects(verifyAudioCandidate(candidate, controller.signal), error => safeError(error) && error.name === 'AbortError');
});

test('provider, transport and malformed response failures remain private and never duplicate paid submissions', async t => {
  const failures = [
    ['submit 503', { submit: () => json({ error: `${KEY} ${SIGNED}` }, 503) }],
    ['malformed submit JSON', { submit: () => new Response(`${KEY} not json`) }],
    ['invalid task ID', { submit: () => json({ request_id: '../unsafe' }) }],
    ['mismatched status URL', { submit: (requestRoot, id) => json({ request_id: id, status_url: `https://other.example/${SIGNED}` }) }],
    ['failed status', { status: () => json({ status: 'COMPLETED', error: `${KEY} ${SIGNED}`, error_type: 'runner_failed' }) }],
    ['unknown status', { status: () => json({ status: 'FAILED', detail: KEY }) }],
    ['wrong task ID', { status: () => json({ status: 'COMPLETED', request_id: 'another-task' }) }],
    ['failed result', { result: () => json({ error: `${KEY} ${SIGNED}`, error_type: 'runner_failed' }) }],
    ['SDK envelope is not REST output', { result: () => json({ data: { audio: { url: `https://v3.fal.media/${SIGNED}` } } }) }],
    ['missing audio URL', { result: () => json({ audio: {} }) }],
    ['foreign media', { result: () => json({ audio: { url: `https://other.example/${SIGNED}` } }) }],
    ['credential URL', { result: () => json({ audio: { url: `https://v3.fal.media/tone.mp3?key=${KEY}` } }) }],
    ['CDN redirect', { download: () => Response.redirect(`https://other.example/${SIGNED}`) }],
    ['CDN transport', { download: () => { throw new Error(`${KEY} https://v3.fal.media/${SIGNED}`); } }],
    ['CDN body stream', { download: () => new Response(new ReadableStream({ start(controller) { controller.error(new Error(`${KEY} ${SIGNED}`)); } })) }],
    ['remote callback', { onRemote: () => { throw new Error(`${KEY} ${SIGNED}`); } }],
  ];
  for (const [name, options] of failures) await t.test(name, async child => {
    const f = await fixture(child, options);
    await assert.rejects(f.run(), safeError);
    assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
    assert.ok(!f.requests.some(row => row.url.includes('other.example')));
    assert.deepEqual(await entries(f.directory), []);
  });
});

test('stream limits apply to both Content-Length and chunked downloads and release the source', async t => {
  for (const mode of ['header', 'stream']) await t.test(mode, async child => {
    let cancelled = false, chunks = 0;
    const f = await fixture(child, { download: () => new Response(new ReadableStream({
      pull(controller) { chunks++; controller.enqueue(new Uint8Array(1024 * 1024)); },
      cancel() { cancelled = true; },
    }), { headers: mode === 'header' ? { 'content-length': String(64 * 1024 * 1024 + 1) } : { 'content-length': '1' } }) });
    await assert.rejects(f.run(), error => safeError(error) && /64 MiB/.test(error.message));
    assert.equal(cancelled, true); assert.ok(chunks <= 67, `stream read ${chunks} MiB`);
    assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
    assert.deepEqual(await entries(f.directory), []);
  });
});

test('forced MP3 rejects corrupt bytes, truncated headers, WAV/video containers and disguised nested playlists', async t => {
  let nestedReads = 0;
  // A loopback sentinel belongs to this test only; no EAC service is started.
  const sentinel = createServer((_request, response) => { nestedReads++; response.end(audio); });
  await new Promise(resolve => sentinel.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => sentinel.close(resolve)));
  const nested = `http://127.0.0.1:${sentinel.address().port}/nested.mp3`;
  const wav = join(root, 'wrong-container.wav'), video = join(root, 'wrong-container.mp4');
  await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', '-c:a', 'pcm_s16le', wav]);
  await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=32x32:r=1:d=1', '-c:v', 'libx264', video]);
  for (const [name, bytes] of [['garbage', Buffer.from('not audio')], ['truncated', audio.subarray(0, 90)],
    ['WAV', await fs.readFile(wav)], ['video', await fs.readFile(video)],
    ['HLS', Buffer.from(`#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n${nested}\n#EXT-X-ENDLIST\n`)],
    ['concat', Buffer.from(`ffconcat version 1.0\nfile '${nested}'\n`)]]) await t.test(name, async child => {
    const f = await fixture(child, { download: () => new Response(bytes) });
    await assert.rejects(f.run(), error => safeError(error) && /可完整解码的 MP3/.test(error.message));
    assert.deepEqual(await entries(f.directory), []);
  });
  assert.equal(nestedReads, 0, 'probe/decode must not dereference a nested network input');
});

test('full decode rejects damage inside a file which still has valid MP3 probe metadata', async t => {
  const corrupt = Buffer.from(audio), start = Math.floor(corrupt.length / 2);
  corrupt.fill(255, start, start + 1600);
  const path = join(root, 'damaged-frames.mp3'); await fs.writeFile(path, corrupt);
  const probe = await runMediaProcess('ffprobe', ['-v', 'error', '-f', 'mp3', '-show_format', '-of', 'json', path]);
  assert.equal(JSON.parse(probe.stdout).format.format_name, 'mp3');
  await assert.rejects(runMediaProcess('ffmpeg', ['-nostdin', '-xerror', '-v', 'error', '-f', 'mp3', '-i', path, '-f', 'null', '-']));
  const f = await fixture(t, { download: () => new Response(corrupt) });
  await assert.rejects(f.run(), /可完整解码的 MP3/);
  assert.deepEqual(await entries(f.directory), []);
});

test('real MP3 upper boundaries allow only frame padding and reject overlong music and SFX', async t => {
  for (const [kind, seconds, accepted] of [['music', 600, true], ['sfx', 30, true], ['music', 601, false], ['sfx', 31, false]]) {
    await t.test(`${kind} ${seconds}s`, async child => {
      const path = join(root, `${kind}-${seconds}.mp3`);
      // Without Xing gapless metadata, FFprobe reports complete encoded frames.
      // Current FFprobe subtracts encoder delay/padding when Xing is present.
      await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
        'anullsrc=r=44100:cl=stereo', '-t', String(seconds), '-c:a', 'libmp3lame', '-b:a', '32k', '-write_xing', '0', path]);
      const bytes = await fs.readFile(path), f = await fixture(child, { kind, download: () => new Response(bytes) });
      if (accepted) {
        const candidate = await f.run();
        assert.ok(candidate.duration > seconds, 'fixture demonstrates actual MP3 container padding');
        assert.ok(candidate.duration <= seconds + 2 * 1152 / 44100);
        assert.equal(candidate.channels, 2); await verifyAudioCandidate(candidate);
      } else {
        await assert.rejects(f.run(), /时长上限/);
        assert.deepEqual(await entries(f.directory), []);
      }
    });
  }
});

test('pre-abort, polling cancel and streamed cancel stop locally, sanitize reasons and remove partial output', async t => {
  for (const phase of ['before', 'poll', 'download']) await t.test(phase, async child => {
    const controller = new AbortController(), reached = Promise.withResolvers();
    const f = await fixture(child, {
      states: phase === 'poll' ? ['IN_PROGRESS'] : undefined,
      onRemote: value => { if (phase === 'poll' && value.status === 'in_progress') reached.resolve(); },
      download: ({ signal }) => new Response(new ReadableStream({ start(stream) {
        stream.enqueue(audio.subarray(0, 100)); reached.resolve();
        signal.addEventListener('abort', () => stream.error(new Error(`${KEY} ${SIGNED}`)), { once: true });
      } })),
    });
    if (phase === 'before') controller.abort(new Error(`${KEY} ${SIGNED}`));
    const running = f.run({ signal: controller.signal });
    const rejected = assert.rejects(running, error => safeError(error) && error.name === 'AbortError');
    if (phase !== 'before') { await reached.promise; controller.abort(new Error(`${KEY} ${SIGNED}`)); }
    await rejected;
    assert.equal(f.requests.filter(row => row.method === 'POST').length, phase === 'before' ? 0 : 1);
    assert.ok(!f.requests.some(row => row.url.endsWith('/cancel')));
    assert.deepEqual(await entries(f.directory), []);
  });
});

test('staging failures cannot spend credits early or overwrite/delete an existing candidate', async t => {
  const parent = join(root, 'output-parent-is-file'); await fs.writeFile(parent, 'keep');
  const f = await fixture(t);
  await assert.rejects(f.run({ outputDir: join(parent, 'audio-generation') }), safeError);
  assert.equal(f.requests.length, 0); assert.equal(await fs.readFile(parent, 'utf8'), 'keep');
  await fs.mkdir(f.directory, { recursive: true });
  const existing = join(f.directory, 'candidate.mp3'); await fs.writeFile(existing, 'previous candidate');
  await assert.rejects(f.run(), safeError);
  assert.equal(f.requests.length, 0); assert.equal(await fs.readFile(existing, 'utf8'), 'previous candidate');
  for (const phase of ['stream-open', 'rename']) await t.test(phase, async child => {
    const g = await fixture(child, { onRemote: async (value, directory) => {
      if (phase === 'stream-open' && value.status === 'queued') {
        const stage = (await fs.readdir(directory)).find(name => name.startsWith('.stage-'));
        await fs.mkdir(join(directory, stage, 'candidate.mp3'), { recursive: true });
      }
      if (phase === 'rename' && value.status === 'completed') await fs.mkdir(join(directory, 'candidate.mp3'));
    } });
    await assert.rejects(g.run(), safeError);
    assert.equal(g.requests.filter(row => row.method === 'POST').length, 1);
    assert.deepEqual(await entries(g.directory), phase === 'rename' ? ['candidate.mp3'] : []);
    if (phase === 'rename') assert.equal((await fs.lstat(join(g.directory, 'candidate.mp3'))).isDirectory(), true);
  });
});

test('cancellation immediately after rename removes the published file as well as its stage', async t => {
  const controller = new AbortController(), original = fs.rename;
  t.mock.method(fs, 'rename', async (...args) => { await original(...args); controller.abort(new Error(`${KEY} ${SIGNED}`)); });
  const f = await fixture(t);
  await assert.rejects(f.run({ signal: controller.signal }), error => safeError(error) && error.name === 'AbortError');
  assert.deepEqual(await entries(f.directory), []);
});

test('a post-rename stage-cleanup failure removes the publication and reports a safe failure', async t => {
  const original = fs.rm; let injected = false;
  t.mock.method(fs, 'rm', async (path, options) => {
    if (!injected && String(path).includes('.stage-')) { injected = true; throw new Error(`${KEY} ${SIGNED}`); }
    return original(path, options);
  });
  const f = await fixture(t);
  await assert.rejects(f.run(), safeError);
  assert.equal(injected, true); assert.deepEqual(await entries(f.directory), []);
});

test('discard only removes the recorded UUID-owned candidate and stages, leaving unrelated and linked directories intact', async t => {
  const f = await fixture(t), outside = join(root, 'cleanup-outside');
  await fs.mkdir(f.directory, { recursive: true }); await fs.mkdir(outside);
  await fs.writeFile(join(outside, 'candidate.mp3'), 'outside');
  await fs.writeFile(join(f.directory, 'candidate.mp3'), 'owned');
  await fs.writeFile(join(f.directory, 'keep.txt'), 'unrelated');
  await fs.mkdir(join(f.directory, '.stage-Ab123Z')); await fs.writeFile(join(f.directory, '.stage-Ab123Z', 'partial'), 'owned');
  await fs.mkdir(join(f.directory, '.stage-too-long')); await fs.writeFile(join(f.directory, '.stage-too-long', 'keep'), 'unrelated');
  await fs.symlink(outside, join(f.directory, '.stage-LiNk00'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const job of [{ id: f.id, projectId: f.projectId, audioOutputDir: outside },
    { id: randomUUID(), projectId: f.projectId, audioOutputDir: f.directory },
    { id: f.id, projectId: randomUUID(), audioOutputDir: f.directory },
    { id: '../unsafe', projectId: f.projectId, audioOutputDir: f.directory }]) await discardAudioCandidate(job);
  assert.equal(await fs.readFile(join(f.directory, 'candidate.mp3'), 'utf8'), 'owned');
  const alias = join(root, 'output-alias'), physical = join(root, 'physical-output');
  const relative = join(f.projectId, f.id, 'audio-generation');
  await fs.mkdir(join(physical, relative), { recursive: true });
  await fs.writeFile(join(physical, relative, 'candidate.mp3'), 'aliased');
  await fs.symlink(physical, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await discardAudioCandidate({ id: f.id, projectId: f.projectId, audioOutputDir: join(alias, relative) });
  assert.equal(await fs.readFile(join(physical, relative, 'candidate.mp3'), 'utf8'), 'aliased');
  await discardAudioCandidate({ id: f.id, projectId: f.projectId, audioOutputDir: f.directory, result: { path: join(outside, 'candidate.mp3') } });
  assert.deepEqual((await entries(f.directory)).sort(), ['.stage-LiNk00', '.stage-too-long', 'keep.txt']);
  assert.equal(await fs.readFile(join(outside, 'candidate.mp3'), 'utf8'), 'outside');
  const linkedProject = randomUUID(), linkedJob = randomUUID(), actualJob = join(root, 'actual-linked-job');
  await fs.mkdir(join(root, linkedProject)); await fs.mkdir(join(actualJob, 'audio-generation'), { recursive: true });
  await fs.writeFile(join(actualJob, 'audio-generation', 'candidate.mp3'), 'linked parent');
  await fs.symlink(actualJob, join(root, linkedProject, linkedJob), process.platform === 'win32' ? 'junction' : 'dir');
  await discardAudioCandidate({ id: linkedJob, projectId: linkedProject, audioOutputDir: join(root, linkedProject, linkedJob, 'audio-generation') });
  assert.equal(await fs.readFile(join(actualJob, 'audio-generation', 'candidate.mp3'), 'utf8'), 'linked parent');
  await discardAudioCandidate({ id: randomUUID(), projectId: randomUUID(), audioOutputDir: join(root, 'missing') });
});


test('decoded duration cannot be shortened by a forged Xing frame count', async t => {
  const path = join(root, 'forged-xing-source.mp3');
  await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    'anullsrc=r=44100:cl=mono', '-t', '31', '-c:a', 'libmp3lame', '-b:a', '128k', path]);
  const forged = Buffer.from(await fs.readFile(path));
  const xing = Math.max(forged.indexOf(Buffer.from('Info')), forged.indexOf(Buffer.from('Xing')));
  assert.ok(xing > 0, 'fixture must contain a Xing/Info frame count');
  assert.ok(forged.readUInt32BE(xing + 4) & 1, 'Xing frame-count flag is present');
  forged.writeUInt32BE(80, xing + 8);
  const forgedPath = join(root, 'forged-xing-duration.mp3'); await fs.writeFile(forgedPath, forged);
  const probe = await runMediaProcess('ffprobe', ['-v', 'error', '-f', 'mp3', '-show_format', '-of', 'json', forgedPath]);
  assert.ok(Number(JSON.parse(probe.stdout).format.duration) < 30, 'fixture advertises a false duration below the SFX limit');
  const f = await fixture(t, { kind: 'sfx', download: () => new Response(forged) });
  await assert.rejects(f.run(), /时长上限/);
  assert.deepEqual(await entries(f.directory), []);
});
