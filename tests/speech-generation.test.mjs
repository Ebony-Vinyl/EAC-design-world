import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { createRemoteEngine } from '../plugin/host.mjs';
import { mcpRoute } from '../src/mcp.mjs';
import { browserLaunchOptions } from '../src/browser.mjs';
import { kokoroLanguages, prepareCloudVoice } from '../src/speech-generation.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const params = { provider: 'fal', text: 'Local audio fixture only', language: 'en-US', voice: 'af_heart', speed: 1 };
const terminal = job => !['queued', 'running'].includes(job.status);
async function until(engine, id, predicate = terminal) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const job = await engine.handle('job_status', { jobId: id });
    if (predicate(job)) return job;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail('Kokoro fixture did not reach the required state');
}
function voiceDirectory(f, job) {
  assert.equal(job.voiceOutputDir, undefined, 'private staging directories are excluded from job views');
  return f.engine.store.state.jobs.find(item => item.id === job.id).voiceOutputDir;
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'eac-kokoro-'));
  const encoded = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=523:sample_rate=24000:duration=2', '-c:a', 'pcm_s16le', join(directory, 'fixture.wav')], { windowsHide: true });
  assert.equal(encoded.status, 0, encoded.stderr?.toString());
  const audio = await readFile(join(directory, 'fixture.wav'));
  const requests = []; let fault = '', download;
  const request = async (value, init = {}) => {
    const url = new URL(value), headers = Object.fromEntries(new Headers(init.headers).entries());
    const row = { url: url.href, method: init.method || 'GET', headers, body: init.body ? JSON.parse(init.body) : null, redirect: init.redirect };
    requests.push(row);
    if (url.hostname === 'v3.fal.media') {
      assert.equal(headers.authorization, undefined, 'CDN requests must never receive the queue key');
      assert.equal(init.redirect, 'error');
      if (download) return download(init);
      if (fault === 'oversize') return new Response('x', { headers: { 'content-length': String(65 * 1024 * 1024) } });
      if (fault === 'invalid-audio') return new Response('this is not a WAV');
      if (fault === 'truncated-audio') return new Response(audio.subarray(0, 135));
      if (fault === 'stream-error') return new Response(new ReadableStream({ start(c) { c.error(new Error('tts-fixture-secret transport details')); } }));
      if (fault === 'redirect') return Response.redirect('https://foreign.example/private');
      return new Response(audio, { headers: { 'content-type': 'audio/wav' } });
    }
    assert.equal(url.origin, 'https://queue.fal.run');
    assert.equal(headers.authorization, 'Key tts-fixture-secret');
    assert.equal(init.redirect, 'error');
    if (row.method === 'POST') {
      const id = `kokoro_${requests.filter(r => r.method === 'POST').length}`;
      const root = `https://queue.fal.run/fal-ai/kokoro/requests/${id}`;
      return json({ request_id: id, status_url: fault === 'foreign-status' ? 'https://foreign.example/private' : `${root}/status`, response_url: root, cancel_url: `${root}/cancel` });
    }
    if (url.pathname.endsWith('/status')) {
      if (fault === 'provider-error') return json({ status: 'COMPLETED', error: 'tts-fixture-secret private body' });
      return json({ status: fault === 'poll' ? 'IN_PROGRESS' : 'COMPLETED' }, 202);
    }
    if (fault === 'result-error') return json({ error_type: 'failed', error: 'tts-fixture-secret' });
    if (fault === 'batch') return json({ audios: [
      { url: 'https://v3.fal.media/files/fixture/a.wav', timestamps: [{ text: 'provider-only', start: 0, end: 1 }] },
      { url: 'https://v3.fal.media/files/fixture/b.wav', words: [
        { word: 'Local audio', start: 0, end: 0.8 }, { word: 'fixture only', start: 1.1, end: 2 },
      ] },
    ] });
    return json({ audio: { url: fault === 'foreign-media' ? 'https://foreign.example/stolen.wav' : 'https://v3.fal.media/files/fixture/kokoro.wav' } });
  };
  const options = { dataDir: join(directory, 'data'), falGenerationOptions: { request, pollIntervalMs: 1 } };
  let engine = await createEngine(options), app, browser, passed = false;
  await engine.settingsUpdate({ ttsApiKey: 'tts-fixture-secret' });
  const project = await engine.handle('project_create', { title: 'Kokoro local fixture', width: 320, height: 180, fps: 12 });
  t.after(async () => {
    await browser?.close(); await app?.close(); await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    else console.error(`Retained Kokoro failure: ${directory}`);
  });
  return { directory, audio, requests, project, request, get engine() { return engine; },
    submit(extra = {}) { return engine.handle('job_submit', { projectId: project.id, type: 'voice', params: { ...params, ...extra } }); },
    setFault(value) { fault = value; }, setDownload(value) { download = value; },
    async app() { return app ||= await startServer({ engine, port: 0 }); },
    async browser() { return browser ||= await chromium.launch(browserLaunchOptions(chromium)); },
    async reopen() { await app?.close(); app = null; await engine.close(); engine = await createEngine(options); },
    done() { passed = true; } };
}

test('speech batch restores a failed second download and keeps the selected transcript after restart', async t => {
  const f = await fixture(t);
  f.setFault('batch');
  let downloads = 0;
  f.setDownload(() => ++downloads === 2 ? new Response(null, { status: 503 }) : new Response(f.audio));
  const failed = await until(f.engine, (await f.submit()).id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.recovery.canRetrySave, true, failed.error);
  assert.equal(failed.result, undefined);
  await f.reopen();
  const saved = await f.engine.handle('job_recover', { jobId: failed.id, action: 'retry_save' });
  const job = await until(f.engine, saved.id);
  assert.equal(job.status, 'completed', job.error);
  assert.equal(downloads, 3);
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
  const [first, second] = job.result.outputs;
  assert.equal(first.path, job.result.path);
  assert.equal(first.segments, undefined);
  assert.equal(await f.engine.canServeFile(second.path), true);
  assert.deepEqual(second.segments, [{ text: 'Local audio', start: 0, end: 0.8 }, { text: 'fixture only', start: 1.1, end: 2 }]);
  assert.doesNotMatch(JSON.stringify(job), /provider-only|fal\.media/);
  const args = { action: 'adopt', projectId: f.project.id, revision: f.project.revision, jobId: job.id };
  await assert.rejects(f.engine.handle('voice_generations', { ...args, outputIndex: 2 }), /候选序号/);
  const adopted = await f.engine.handle('voice_generations', { ...args, outputIndex: 1 });
  assert.equal(adopted.voicePath, second.path);
  assert.deepEqual(adopted.assets[0].transcript.segments, second.segments);
  f.done();
});

test('Kokoro validates language-specific official voices and native speed before any paid submission', async t => {
  const f = await fixture(t);
  assert.equal(kokoroLanguages.length, 9);
  assert.equal(kokoroLanguages.reduce((n, lang) => n + lang.voices.length, 0), 54);
  for (const lang of kokoroLanguages) for (const voice of lang.voices) {
    const prepared = prepareCloudVoice({ ...params, language: lang.id, voice }, f.engine.store.state.settings);
    assert.equal(prepared.model, lang.model);
    assert.equal(prepared.voice, voice);
  }
  for (const extra of [{ language: 'guess' }, { language: undefined }, { voice: 'zf_xiaobei' }, { voice: '' }, { speed: 0 }, { speed: 5.1 }, { speed: '1' }, { text: ' ' }, { text: 'x'.repeat(5001) }, { provider: 'guess' }]) await assert.rejects(f.submit(extra));
  assert.equal(f.requests.length, 0);
  await f.engine.settingsUpdate({ imageApiKey: 'image-only', videoApiKey: 'video-only', ttsApiKey: '' });
  await assert.rejects(f.submit(), /云端配音 API Key/);
  assert.equal(f.requests.length, 0, 'other provider keys must not be reused');
  f.done();
});

test('Kokoro uses native prompt/voice/speed, root-app queries and real WAV decode without auto-adoption', async t => {
  const f = await fixture(t), app = await f.app(), proxy = createRemoteEngine(app.url);
  const job = await until(f.engine, (await f.submit({ language: 'zh-CN', voice: 'zm_yunyang', speed: 1.4, text: '本地音频测试样本', apiKey: 'discard-me' })).id);
  assert.equal(job.status, 'completed', job.error);
  assert.equal(job.params.apiKey, undefined);
  assert.equal(job.params.language, 'zh-CN');
  assert.deepEqual(await readFile(job.result.path), f.audio);
  assert.equal(job.result.sampleRate, 24000); assert.equal(job.result.channels, 1); assert.equal(job.result.duration, 2);
  assert.equal(job.remote.id, 'kokoro_1'); assert.equal(job.remote.provider, 'fal');
  const posts = f.requests.filter(r => r.method === 'POST');
  assert.equal(posts.length, 1); assert.equal(posts[0].url, 'https://queue.fal.run/fal-ai/kokoro/mandarin-chinese');
  assert.deepEqual(posts[0].body, { prompt: '本地音频测试样本', voice: 'zm_yunyang', speed: 1.4, enable_safety_checker: true });
  assert.ok(f.requests.some(r => r.url.endsWith('/fal-ai/kokoro/requests/kokoro_1/status')));
  assert.ok(!f.requests.some(r => /mandarin-chinese\/requests/.test(r.url)));
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  const list = await proxy.handle('voice_generations', { projectId: f.project.id, action: 'list' });
  assert.equal(list.provider.languages.find(l => l.id === 'zh-CN').voices.length, 8);
  assert.equal(list.jobs[0].id, job.id);
  const range = await fetch(`${app.url}/api/files?path=${encodeURIComponent(job.result.path)}`, { headers: { range: 'bytes=0-43' } });
  assert.equal(range.status, 206); assert.equal((await range.arrayBuffer()).byteLength, 44);
  const adopted = await proxy.handle('voice_generations', { projectId: f.project.id, action: 'adopt', jobId: job.id, revision: f.project.revision });
  assert.equal(adopted.voicePath, job.result.path); assert.equal(adopted.voiceInfo.id, 'zm_yunyang');
  assert.equal(adopted.assets.length, 1); assert.equal(adopted.assets[0].kind, 'audio'); assert.deepEqual(adopted.clips, []);
  const again = await proxy.handle('voice_generations', { projectId: f.project.id, action: 'adopt', jobId: job.id, revision: adopted.revision });
  assert.equal(again.revision, adopted.revision);
  assert.deepEqual(mcpRoute('voice_generations', { projectId: 'p /1', action: 'list' }), ['GET', '/api/projects/p%20%2F1/voices']);
  assert.deepEqual(mcpRoute('voice_generations', { projectId: 'p', action: 'adopt', jobId: 'j', revision: 1 }), ['POST', '/api/projects/p/voices', { projectId: 'p', action: 'adopt', jobId: 'j', revision: 1 }]);
  assert.throws(() => mcpRoute('voice_generations', { action: 'delete' }), /adopt/);
  assert.equal((await fetch(`${app.url}/api/projects/${f.project.id}/voices`, { method: 'DELETE' })).status, 405);
  const state = await f.engine.state({ includeTemplates: false });
  assert.equal(state.settings.ttsApiKeyConfigured, true); assert.equal(state.settings.ttsApiKey, undefined);
  assert.ok(!JSON.stringify(state).includes('tts-fixture-secret'));
  await f.reopen();
  assert.equal((await f.engine.handle('project_get', { projectId: f.project.id })).voicePath, job.result.path);
  assert.equal((await f.engine.handle('job_status', { jobId: job.id })).remote.id, 'kokoro_1');
  assert.equal(f.engine.store.state.settings.ttsApiKey, 'tts-fixture-secret');
  f.done();
});

test('Kokoro adoption rejects wrong ownership, stale revisions, unfinished jobs and changed files', async t => {
  const f = await fixture(t);
  const job = await until(f.engine, (await f.submit()).id);
  assert.equal(job.status, 'completed', job.error);
  const other = await f.engine.handle('project_create', { title: 'Other project' });
  await assert.rejects(f.engine.handle('voice_generations', { projectId: other.id, action: 'adopt', jobId: job.id, revision: other.revision }), /不属于/);
  await assert.rejects(f.engine.handle('voice_generations', { projectId: f.project.id, action: 'adopt', jobId: job.id, revision: 0 }), /修订/);
  await assert.rejects(f.engine.handle('voice_generations', { projectId: f.project.id, action: 'adopt', jobId: 'unknown', revision: 1 }), /不存在/);
  const corrupt = Buffer.from(f.audio); corrupt[corrupt.length - 1] ^= 255;
  await writeFile(job.result.path, corrupt);
  await assert.rejects(f.engine.handle('voice_generations', { projectId: f.project.id, action: 'adopt', jobId: job.id, revision: 1 }), /已变化/);
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  f.done();
});

test('Kokoro failures preserve project state, sanitize provider errors and never repeat paid POSTs', async t => {
  const f = await fixture(t);
  for (const fault of ['provider-error', 'result-error', 'foreign-status', 'foreign-media', 'redirect', 'invalid-audio', 'truncated-audio', 'oversize', 'stream-error']) {
    f.setFault(fault);
    const job = await until(f.engine, (await f.submit()).id);
    assert.equal(job.status, 'failed', `${fault}: ${job.error}`);
    assert.ok(!job.error.includes('tts-fixture-secret'), `${fault}: ${job.error}`);
    if (fault === 'foreign-status') {
      assert.equal(job.remote, undefined);
      assert.equal(job.recovery?.canResume, false);
    } else assert.ok(job.remote.id);
    assert.deepEqual(await readdir(voiceDirectory(f, job)), []);
    assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  }
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 9);
  f.done();
});

test('Kokoro publishes recovery flags with the first failed status before receipt refresh', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  f.setFault('foreign-status');
  const { store } = f.engine;
  const commit = store.commitGenerationJob.bind(store);
  const committed = Promise.withResolvers(), release = Promise.withResolvers();
  t.mock.method(store, 'commitGenerationJob', async options => {
    const job = await commit(options);
    if (job.status === 'failed') {
      committed.resolve(job.id);
      await release.promise;
    }
    return job;
  });
  try {
    const queued = await f.submit();
    assert.equal(await committed.promise, queued.id);
    const first = await f.engine.handle('job_status', { jobId: queued.id });
    assert.equal(first.status, 'failed');
    assert.equal(first.remote, undefined);
    assert.equal(first.recovery?.canResume, false);
    assert.equal(first.recovery?.canRetrySave, false);
    assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
    f.done();
  } finally {
    release.resolve();
  }
});

test('Kokoro cancellation and close remove private staged downloads and cannot serve their directory', async t => {
  const f = await fixture(t);
  for (const close of [false, true]) {
    const reached = Promise.withResolvers();
    f.setDownload(({ signal }) => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(f.audio.subarray(0, 80)); reached.resolve();
      signal.addEventListener('abort', () => controller.error(new Error('fixture cancelled')), { once: true });
    } })));
    const queued = await f.submit(); await reached.promise;
    const running = await f.engine.handle('job_status', { jobId: queued.id });
    const privateFile = join(voiceDirectory(f, running), 'private.txt'); await writeFile(privateFile, 'private');
    assert.equal(await f.engine.canServeFile(privateFile), false);
    await f.engine.settingsUpdate({ outputRoot: f.engine.store.root });
    assert.equal(await f.engine.canServeFile(privateFile), false, 'broad output root does not expose the voice publication directory');
    if (close) await f.engine.close(); else await f.engine.handle('job_cancel', { jobId: queued.id });
    // job_status remains readable after close only through persisted Store.
    const job = close ? f.engine.store.state.jobs.find(j => j.id === queued.id) : await until(f.engine, queued.id);
    assert.equal(job.status, 'cancelled', job.error);
    assert.equal(job.remote.id, running.remote.id);
    assert.deepEqual((await readdir(voiceDirectory(f, running))).sort(), ['private.txt']);
    assert.equal(await f.engine.canServeFile(privateFile), false);
    assert.deepEqual(f.engine.store.project(f.project.id), f.project);
  }
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 2);
  f.done();
});

test('Kokoro refuses a queued job after its credential changes without a paid retry or local fallback', async t => {
  const f = await fixture(t), reached = Promise.withResolvers(), release = Promise.withResolvers();
  f.setDownload(async () => { reached.resolve(); await release.promise; return new Response(f.audio); });
  const first = await f.submit(); await reached.promise;
  const queued = await f.submit();
  await f.engine.settingsUpdate({ ttsApiKey: 'changed-fixture-key' });
  release.resolve();
  assert.equal((await until(f.engine, first.id)).status, 'completed');
  const failed = await until(f.engine, queued.id);
  assert.equal(failed.status, 'failed'); assert.match(failed.error, /设置已变化/);
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  f.done();
});

test('Kokoro restart marks interrupted jobs failed, preserves provider ID and removes only owned publications', async t => {
  const f = await fixture(t);
  const queued = await f.submit(); const job = await until(f.engine, queued.id);
  assert.equal(job.status, 'completed', job.error);
  const ownDir = voiceDirectory(f, job);
  const privateFile = join(ownDir, 'keep-me.txt'); await writeFile(privateFile, 'retained');
  const liveJob = f.engine.store.state.jobs.find(j => j.id === job.id);
  liveJob.status = 'running'; delete liveJob.result; await f.engine.store.save();
  await f.reopen();
  const interrupted = await f.engine.handle('job_status', { jobId: job.id });
  assert.equal(interrupted.status, 'failed'); assert.match(interrupted.error, /中断/); assert.equal(interrupted.remote.id, job.remote.id);
  assert.deepEqual(await readdir(ownDir), ['keep-me.txt']);
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 1, 'restart cannot resubmit a paid request');
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  f.done();
});

test('Kokoro Chromium selects language/voice/speed, decodes audio, guards dirty drafts and explicitly adopts', { timeout: 60000 }, async t => {
  const f = await fixture(t), app = await f.app(), browser = await f.browser();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } }), errors = [];
  page.setDefaultTimeout(10000); page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${app.url}/?view=design&panel=video`);
  await page.getByLabel('选择剪辑项目', { exact: true }).selectOption(f.project.id);
  const section = page.getByRole('region', { name: '云端配音候选', exact: true });
  await section.getByLabel('云端配音语言', { exact: true }).selectOption('zh-CN');
  await section.getByLabel('云端配音音色', { exact: true }).selectOption('zf_xiaoxiao');
  await section.getByLabel('云端配音语速', { exact: true }).fill('1.3');
  await section.getByLabel('云端配音文本', { exact: true }).fill('明确标注的本地音频样本，用于验证候选流程。');
  await section.getByRole('button', { name: '生成配音候选', exact: true }).click();
  const audio = section.getByLabel('云端配音试听', { exact: true }); await audio.waitFor();
  await page.waitForFunction(() => { const audio = document.querySelector('audio[aria-label="云端配音试听"]'); return audio?.readyState >= 2 && audio.duration === 2 && !audio.error; });
  const decoded = await audio.evaluate(async element => {
    const context = new AudioContext({ sampleRate: 24000 });
    try { const buffer = await context.decodeAudioData(await (await fetch(element.currentSrc)).arrayBuffer()); await element.play(); return { channels: buffer.numberOfChannels, duration: buffer.duration, sampleRate: buffer.sampleRate, frames: buffer.length, playing: !element.paused }; }
    finally { element.pause(); await context.close(); }
  });
  assert.deepEqual(decoded, { channels: 1, duration: 2, sampleRate: 24000, frames: 48000, playing: true });
  const before = await f.engine.handle('project_get', { projectId: f.project.id }); assert.deepEqual(before, f.project);
  await page.getByLabel('项目级调色 look', { exact: true }).selectOption({ index: 1 });
  await section.getByText('请先保存编排，再采纳配音；当前草稿已保留。', { exact: true }).waitFor();
  assert.equal(await section.getByRole('button', { name: '设为项目旁白', exact: true }).isDisabled(), true);
  const saved = page.waitForResponse(r => new URL(r.url()).pathname === `/api/projects/${f.project.id}/timeline` && r.request().method() === 'PUT');
  await page.getByRole('button', { name: '保存编排', exact: true }).click();
  assert.equal((await saved).status(), 200);
  await page.getByText(`已保存 · 修订 ${f.project.revision + 1}`, { exact: true }).waitFor();
  assert.equal(await section.getByRole('button', { name: '设为项目旁白', exact: true }).isEnabled(), true);
  const adopt = page.waitForResponse(r => r.url() === `${app.url}/api/projects/${f.project.id}/voices` && r.request().method() === 'POST');
  await section.getByRole('button', { name: '设为项目旁白', exact: true }).click();
  assert.equal((await adopt).status(), 200);
  await section.getByRole('button', { name: '已设为项目旁白', exact: true }).waitFor();
  const project = await f.engine.handle('project_get', { projectId: f.project.id });
  assert.equal(project.voiceInfo.id, 'zf_xiaoxiao'); assert.equal(project.revision, f.project.revision + 2); assert.equal(project.assets.length, 1); assert.deepEqual(project.clips, []);
  const post = f.requests.find(r => r.method === 'POST'); assert.equal(post.body.speed, 1.3); assert.equal(post.body.voice, 'zf_xiaoxiao');
  const evidence = process.env.EAC_KOKORO_EVIDENCE;
  if (evidence) await page.screenshot({ path: join(evidence, 'kokoro-browser-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  if (evidence) {
    await page.screenshot({ path: join(evidence, 'kokoro-browser-mobile.png'), fullPage: true });
    await writeFile(join(evidence, 'browser-receipt.json'), JSON.stringify({ at: new Date().toISOString(), source: 'explicit local PCM tone fixture; no cloud inference or voice quality claim', decoded, nativeRequest: post.body, modelUrl: post.url, dirtyGuard: true, explicitAdoption: true, revision: project.revision, mobile: 390, errors }, null, 2));
  }
  assert.deepEqual(errors, []);
  f.done();
});
test('Kokoro enforces streamed byte bounds and rejects actual video, stereo overflow and excessive duration', async t => {
  const f = await fixture(t);
  const variants = [
    ['video.mkv', ['-f', 'lavfi', '-i', 'color=s=160x90:r=1:d=1', '-f', 'lavfi', '-i', 'sine=duration=1', '-c:v', 'libx264', '-c:a', 'pcm_s16le', '-shortest']],
    ['channels.wav', ['-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=5.1', '-t', '1', '-c:a', 'pcm_s16le']],
    ['long.wav', ['-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '601', '-c:a', 'pcm_s16le']],
  ];
  for (const [file, args] of variants) {
    const result = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', ...args, join(f.directory, file)], { windowsHide: true });
    assert.equal(result.status, 0, result.stderr?.toString());
    const invalid = await readFile(join(f.directory, file));
    f.setDownload(async () => new Response(invalid));
    const job = await until(f.engine, (await f.submit()).id);
    assert.equal(job.status, 'failed', file); assert.match(job.error, /可解码的 PCM WAV/);
    assert.deepEqual(await readdir(voiceDirectory(f, job)), []);
  }
  f.setDownload(async () => new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < 65; i++) controller.enqueue(new Uint8Array(1024 * 1024));
    controller.close();
  } })));
  const oversized = await until(f.engine, (await f.submit()).id);
  assert.equal(oversized.status, 'failed'); assert.match(oversized.error, /64 MB/); assert.deepEqual(await readdir(voiceDirectory(f, oversized)), []);
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  f.done();
});

test('Kokoro polling cancellation and queued cancellation preserve IDs without provider cancel/resubmission', async t => {
  const f = await fixture(t);
  f.setFault('poll');
  const running = await f.submit();
  await until(f.engine, running.id, job => job.remote?.status === 'in_progress');
  const queued = await f.submit();
  await f.engine.handle('job_cancel', { jobId: queued.id });
  await f.engine.handle('job_cancel', { jobId: running.id });
  assert.equal((await until(f.engine, queued.id)).status, 'cancelled');
  const cancelled = await until(f.engine, running.id);
  assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.remote.id, 'kokoro_1');
  assert.equal(f.requests.filter(row => row.method === 'POST').length, 1);
  assert.ok(!f.requests.some(row => row.url.endsWith('/cancel')));
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  f.done();
});

test('Kokoro Settings keeps its credential write-only across ordinary saves and explicit clearing', { timeout: 60000 }, async t => {
  const f = await fixture(t), app = await f.app(), browser = await f.browser(), page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(`${app.url}/?view=settings`);
  const key = page.getByLabel('云端配音 API Key', { exact: true });
  await key.waitFor(); assert.equal(await key.inputValue(), '');
  assert.ok(!await page.content().then(content => content.includes('tts-fixture-secret')));
  await page.getByLabel('旁白声音', { exact: true }).fill('local-voice-preserved');
  let save = page.waitForResponse(r => new URL(r.url()).pathname === '/api/settings' && r.request().method() === 'PUT');
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  const saved = await save; assert.equal(saved.status(), 200); assert.equal(saved.request().postDataJSON().ttsApiKey, undefined);
  await page.getByText('配置与服务保持同步', { exact: true }).waitFor();
  assert.equal(f.engine.store.state.settings.ttsApiKey, 'tts-fixture-secret');
  await page.getByRole('button', { name: '清除 云端配音 API Key', exact: true }).click();
  save = page.waitForResponse(r => new URL(r.url()).pathname === '/api/settings' && r.request().method() === 'PUT');
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  assert.equal((await save).request().postDataJSON().ttsApiKey, '');
  await page.getByText('配置与服务保持同步', { exact: true }).waitFor();
  assert.equal(f.engine.store.state.settings.ttsApiKey, ''); assert.equal(f.engine.store.state.settings.ttsVoice, 'local-voice-preserved');
  await assert.rejects(f.submit(), /API Key/);
  const settings = { ...f.engine.store.state.settings };
  await assert.rejects(f.engine.settingsUpdate({ ttsApiKey: 'bad\nkey', ttsVoice: 'must-not-be-saved' }), /API Key/);
  assert.deepEqual(f.engine.store.state.settings, settings);
  f.done();
});
test('Kokoro private Store credentials cannot be served through a broad output directory', async t => {
  const f = await fixture(t), app = await f.app();
  await f.engine.settingsUpdate({ outputRoot: f.engine.store.root });
  const response = await fetch(`${app.url}/api/files?path=${encodeURIComponent(f.engine.store.file)}`);
  assert.equal(response.status, 403);
  assert.equal(await f.engine.canServeFile(f.engine.store.file), false);
  const temporary = `${f.engine.store.file}.fixture.tmp`;
  await writeFile(temporary, JSON.stringify({ ttsApiKey: 'private' }));
  assert.equal(await f.engine.canServeFile(temporary), false);
  f.done();
});
test('Kokoro preflights local encoders before a paid submit and exposes their unavailability', async t => {
  const f = await fixture(t), previousPath = process.env.PATH;
  try {
    process.env.PATH = '';
    const listed = await f.engine.handle('voice_generations', { projectId: f.project.id, action: 'list' });
    assert.equal(listed.provider.available, false); assert.match(listed.provider.detail, /FFmpeg.*FFprobe/);
    const job = await until(f.engine, (await f.submit()).id);
    assert.equal(job.status, 'failed'); assert.match(job.error, /FFmpeg.*FFprobe/);
    assert.equal(f.requests.length, 0);
  } finally { process.env.PATH = previousPath; }
  assert.deepEqual(await f.engine.handle('project_get', { projectId: f.project.id }), f.project);
  f.done();
});

test('Kokoro forced WAV demux rejects disguised playlists without reading nested network resources', async t => {
  const f = await fixture(t), { createServer } = await import('node:http');
  let nestedReads = 0;
  const server = createServer((_request, response) => { nestedReads++; response.end(f.audio); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const nested = `http://127.0.0.1:${server.address().port}/nested.wav`;
    for (const disguised of [`#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n${nested}\n#EXT-X-ENDLIST\n`, `ffconcat version 1.0\nfile '${nested}'\n`]) {
      f.setDownload(async () => new Response(disguised));
      const job = await until(f.engine, (await f.submit()).id);
      assert.equal(job.status, 'failed'); assert.match(job.error, /可解码的 PCM WAV/);
      assert.deepEqual(await readdir(voiceDirectory(f, job)), []);
    }
    assert.equal(nestedReads, 0);
  } finally { await new Promise(resolve => server.close(resolve)); }
  f.done();
});
