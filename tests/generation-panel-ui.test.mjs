import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../src/browser.mjs';
import { runMediaProcess } from '../src/media/index.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const entry = `
  import React, { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import './ui/styles.css';
  import './ui/design-workspace.css';
  import './ui/motion-editor.css';
  import VideoGeneration from './ui/VideoGeneration.jsx';
  import VoiceGeneration from './ui/VoiceGeneration.jsx';
  import AudioGeneration from './ui/AudioGeneration.jsx';
  import MotionImages from './ui/MotionImages.jsx';
  window.actions = [];
  const record = (job, ...args) => window.actions.push([job.id, ...args]);
  function Fixture() {
    const [props, setProps] = useState({ project: { id: 'demo', assets: [] }, busy: false, dirty: false });
    window.update = patch => setProps(previous => ({ ...previous, ...patch }));
    return <main style={{maxWidth: 960, padding: 10, margin: 'auto'}}>
      <div className="video-workspace">
        <VideoGeneration {...props} onImport={record} notify={() => {}} />
        <VoiceGeneration {...props} onAdopt={record} notify={() => {}} />
        <AudioGeneration {...props} onAdopt={record} notify={() => {}} />
      </div>
      <div className="me-shell"><MotionImages projectId="demo" editable onUse={record} notify={() => {}} /></div>
    </main>;
  }
  createRoot(document.getElementById('root')).render(<Fixture />);`;

const profile = {
  video: { available: true, model: 'video-text', seconds: [4, 8], sizes: ['1280x720', '720x1280'] },
  image: { available: true, model: 'image-text', edits: true, counts: [1, 2], sizes: ['1024x1024', '1536x1024'] },
  voice: { available: true, provider: 'fal', maximumText: 250, speed: { min: 0.75, max: 1.5, step: 0.25, default: 1.25 },
    languages: [{ id: 'zh-CN', name: '普通话', model: 'kokoro/zh', voices: ['zf_a', 'zf_b'] },
      { id: 'fr-FR', name: '法语', model: 'kokoro/fr', voices: ['ff_a'] }] },
  audio: { available: true, profiles: {
    music: { kind: 'music', model: 'music', maximumText: 180, seconds: { min: 3, max: 180, default: 20 }, forceInstrumental: { default: true } },
    sfx: { kind: 'sfx', model: 'sfx', maximumText: 80, seconds: { min: 1, max: 8, default: 3 },
      promptInfluence: { min: 0, max: 1, default: 0.25 }, loop: { default: false } },
  } },
};
const paths = { '/api/projects/demo/generations': 'video', '/api/projects/demo/voices': 'voice',
  '/api/design/projects/demo/images': 'image', '/api/projects/demo/audio-generations': 'audio' };
const label = (scope, name) => scope.getByLabel(name, { exact: true });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const region = (page, name) => page.getByRole('region', { name, exact: true });
const options = select => select.locator('option').evaluateAll(nodes => nodes.map(node => node.value));
const dimensions = panel => panel.evaluate(node => [node.offsetWidth, node.offsetHeight]);
const origin = 'http://127.0.0.1:8199';
let bundle;

async function fixture(t, { jobs = {}, files = {}, init } = {}) {
  bundle ??= build({ stdin: { contents: entry, loader: 'jsx', resolveDir: root }, bundle: true, write: false,
    outfile: 'panels.js', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent' });
  const { outputFiles } = await bundle;
  const browser = await chromium.launch(browserLaunchOptions(chromium));
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const posts = [], errors = [], providers = structuredClone(profile);
  page.setDefaultTimeout(6500);
  page.on('pageerror', error => errors.push(error.message));
  if (init) await page.addInitScript(init);
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
      '<!doctype html><link rel="stylesheet" href="/panels.css"><div id="root"></div><script src="/panels.js"></script>' });
    if (path === '/panels.js' || path === '/panels.css') return route.fulfill({
      contentType: path.endsWith('js') ? 'text/javascript' : 'text/css', body: Buffer.from(outputFiles.find(file => file.path.endsWith(path.slice(1))).contents),
    });
    if (path === '/api/files') {
      const name = url.searchParams.get('path'), bytes = files[name];
      if (!bytes) return route.fulfill({ status: 404 });
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers().range ?? '');
      const start = Number(range?.[1] ?? 0), end = Math.min(Number(range?.[2] || bytes.length - 1), bytes.length - 1);
      return route.fulfill({ status: range ? 206 : 200, contentType: name.endsWith('.wav') ? 'audio/wav' : 'video/webm',
        headers: { 'accept-ranges': 'bytes', ...(range && { 'content-range': `bytes ${start}-${end}/${bytes.length}` }) },
        body: bytes.subarray(start, end + 1) });
    }
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      posts.push({ path, ...body });
      return route.fulfill({ json: { ...body, id: `generated-${posts.length}`, status: 'completed', progress: 1 } });
    }
    const kind = paths[path];
    if (kind) return route.fulfill({ json: { provider: providers[kind], jobs: jobs[kind] || [] } });
    return route.fulfill({ status: 404 });
  });
  await page.goto(origin);
  await page.waitForFunction(() => document.querySelectorAll('[data-generation-panel][data-generation-model]').length === 4);
  return { page, posts, errors, providers, video: region(page, '视频生成候选'), voice: region(page, '云端配音候选'),
    image: region(page, '图像候选'), audio: region(page, '音乐与音效候选') };
}

const timeout = { timeout: 45000 };

test('F33 — resize with pointer and keyboard, fit the host, restore per pane and reset without touching requests', timeout, async t => {
  const { page, video, image, voice, audio, posts, errors } = await fixture(t);
  const handle = (panel, axis) => panel.getByRole('separator', { name: `调整生成面板${axis}`, exact: true });
  const [width] = await dimensions(video);
  const box = await handle(video, '宽度').boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - 200, y, { steps: 4 }); await page.mouse.up();
  assert.equal((await dimensions(video))[0], width - 200);
  await handle(video, '高度').press('Home');
  await handle(video, '高度').press('Shift+ArrowDown');
  await handle(image, '高度').press('Home');
  await handle(audio, '宽度').press('ArrowLeft');
  assert.deepEqual(await dimensions(video), [width - 200, 344]);
  assert.equal((await dimensions(image))[1], 280);
  assert.equal((await dimensions(audio))[0], width - 16);
  assert.equal((await dimensions(voice))[0], width);
  await label(video, '视频生成描述').fill('private draft');
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('[data-generation-panel][data-generation-model]').length === 4);
  assert.deepEqual(await dimensions(video), [width - 200, 344]);
  assert.equal((await dimensions(image))[1], 280);
  assert.equal((await dimensions(audio))[0], width - 16);
  assert.equal(await label(video, '视频生成描述').inputValue(), '');
  await page.setViewportSize({ width: 320, height: 640 });
  for (const panel of [video, voice, audio, image]) assert.ok((await dimensions(panel))[0] <= 300);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1200, height: 900 });
  assert.deepEqual(await dimensions(video), [width - 200, 344]);
  await button(video, '恢复默认面板尺寸').click();
  await page.reload();
  assert.equal((await dimensions(video))[0], width);
  assert.equal((await dimensions(image))[1], 280);
  assert.deepEqual(posts, []); assert.deepEqual(errors, []);
});

test('F33 — malformed preferences and denied writes leave controls usable', timeout, async t => {
  const { page, video, audio, errors, posts } = await fixture(t, { init: () => {
    localStorage.setItem('eac:generation-panel:v1:video', '{invalid');
    localStorage.setItem('eac:generation-panel:v1:audio', '{"height":-90,"width":100000}');
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('eac:generation-panel:')) throw new DOMException('Denied', 'SecurityError');
      return save.call(this, key, value);
    };
  } });
  assert.equal(await button(audio, '恢复默认面板尺寸').isDisabled(), true);
  assert.equal(await button(video, '恢复默认面板尺寸').isDisabled(), true);
  await video.getByRole('separator', { name: '调整生成面板高度' }).press('Home');
  assert.equal((await dimensions(video))[1], 280);
  await label(video, '视频生成描述').fill('still editable');
  assert.equal(await button(video, '生成视频候选').isEnabled(), true);
  assert.deepEqual(await page.evaluate(() => window.actions), []);
  assert.deepEqual(posts, []); assert.deepEqual(errors, []);
});

test('F33 — provider changes replace stale image and video options and send only visible model choices', timeout, async t => {
  const { page, image, video, providers, posts, errors } = await fixture(t);
  await label(image, '图像生成尺寸').selectOption('1536x1024');
  await label(image, '图像生成描述').fill('Keep my image draft');
  await label(video, '视频生成描述').fill('Keep my video draft');
  await label(video, '视频生成时长').selectOption('8');
  await label(video, '视频生成尺寸').selectOption('720x1280');
  providers.image = { ...profile.image, model: 'image-edit', counts: [1], requiresReference: true, maxReferences: 2, sizes: [] };
  providers.video = { ...profile.video, provider: 'fal', model: 'video-frame', seconds: [5, 10], requiresReference: true,
    resolutions: ['480p', '720p'], sizes: [] };
  await button(image, '刷新候选').click();
  await button(video, '刷新视频候选').click();
  await label(image, '选择图像参考文件').waitFor();
  await label(video, '选择视频首帧文件').waitFor();
  assert.equal(await label(image, '图像生成方式').inputValue(), 'edit');
  assert.deepEqual(await options(label(image, '图像候选数量')), ['1']);
  assert.equal(await label(image, '图像生成尺寸').count(), 0);
  assert.equal(await label(video, '视频生成尺寸').count(), 0);
  assert.deepEqual(await options(label(video, '视频生成时长')), ['5', '10']);
  assert.equal(await label(video, '视频生成时长').inputValue(), '5');
  assert.deepEqual(await options(label(video, '视频生成分辨率')), ['480p', '720p']);
  assert.equal(await button(video, '生成视频候选').isEnabled(), false);
  const png = await page.evaluate(() => document.createElement('canvas').toDataURL());
  const frame = { name: 'frame.png', mimeType: 'image/png', buffer: Buffer.from(png.split(',')[1], 'base64') };
  await label(image, '选择图像参考文件').setInputFiles(frame);
  await label(video, '选择视频首帧文件').setInputFiles(frame);
  await label(video, '视频生成分辨率').selectOption('720p');
  await submit(page, button(image, '生成编辑候选'));
  await submit(page, button(video, '生成视频候选'));
  assert.deepEqual(posts.map(post => post.params), [
    { prompt: 'Keep my image draft', count: 1, referenceImages: [png] },
    { prompt: 'Keep my video draft', seconds: 5, resolution: '720p', referenceImage: png },
  ]);
  assert.deepEqual(errors, []);
});

async function submit(page, control) {
  await Promise.all([page.waitForResponse(response => response.url() === `${origin}/api/jobs` && response.request().method() === 'POST'), control.click()]);
}

test('F33 — language-specific voice, speed and audio profiles drive bounds, defaults and submitted parameters', timeout, async t => {
  const { page, voice, audio, providers, posts, errors } = await fixture(t);
  assert.equal(await label(voice, '云端配音语言').inputValue(), 'zh-CN');
  const speed = label(voice, '云端配音语速');
  assert.deepEqual(await speed.evaluate(node => [node.min, node.max, node.step, node.value]), ['0.75', '1.5', '0.25', '1.25']);
  await label(voice, '云端配音文本').fill('Bonjour');
  await label(voice, '云端配音音色').selectOption('zf_b');
  await label(voice, '云端配音语言').selectOption('fr-FR');
  assert.deepEqual(await options(label(voice, '云端配音音色')), ['ff_a']);
  assert.equal(await voice.getAttribute('data-generation-model'), 'kokoro/fr');
  await speed.fill('1.75');
  assert.equal(await button(voice, '生成配音候选').isEnabled(), false);
  await speed.fill('1.5');
  await submit(page, button(voice, '生成配音候选'));
  assert.equal(await label(audio, '纯音乐').isChecked(), true);
  await label(audio, '音频时长').fill('48');
  await label(audio, '音频类型').selectOption('sfx');
  assert.equal(await label(audio, '音频时长').inputValue(), '3');
  assert.equal(await label(audio, '纯音乐').count(), 0);
  await label(audio, '循环音效').check();
  await label(audio, '提示词影响').fill('0.75');
  await label(audio, '音频类型').selectOption('music');
  assert.equal(await label(audio, '音频时长').inputValue(), '48');
  await label(audio, '音频类型').selectOption('sfx');
  await label(audio, '音效描述').fill('风声');
  const { loop, ...limited } = profile.audio.profiles.sfx;
  providers.audio = { available: true, profiles: { sfx: { ...limited, model: 'single-sfx', seconds: { min: 1, max: 4, default: 2 } } } };
  await button(audio, '刷新音频候选').click();
  await audio.getByText('模型：single-sfx', { exact: true }).waitFor();
  assert.deepEqual(await options(label(audio, '音频类型')), ['sfx']);
  assert.equal(await label(audio, '循环音效').count(), 0);
  assert.equal(await label(audio, '音频时长').getAttribute('max'), '4');
  await label(audio, '音频时长').fill('2');
  await submit(page, button(audio, '生成音效候选'));
  assert.deepEqual(posts.map(post => post.params), [
    { provider: 'fal', language: 'fr-FR', voice: 'ff_a', speed: 1.5, text: 'Bonjour' },
    { kind: 'sfx', prompt: '风声', seconds: 2, promptInfluence: 0.75 },
  ]);
  assert.deepEqual(errors, []);
});

const complete = (id, result) => ({ id, status: 'completed', progress: 1, params: { prompt: id, text: id }, result });
const audioOutput = (path, segments) => ({ path, duration: 2, channels: 1, sampleRate: 16000, segments });
const videoOutput = (path, width) => ({ path, width, height: 64, duration: 1 });
const render = async args => (await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', ...args, 'pipe:1'])).stdout;

async function assertPreview(scope, name, expected, download) {
  const media = label(scope, name);
  await media.evaluate(node => node.readyState >= 1 ? undefined : new Promise((resolve, reject) => {
    if (node.error) return reject(new Error(node.error.message));
    node.addEventListener('loadedmetadata', () => resolve(), { once: true });
    node.addEventListener('error', () => reject(new Error(node.error.message)), { once: true });
  }));
  assert.equal(new URL(await media.getAttribute('src'), origin).searchParams.get('path'), expected);
  const link = scope.getByRole('link', { name: download, exact: true });
  const target = new URL(await link.getAttribute('href'), origin);
  assert.equal(target.searchParams.get('path'), expected);
  assert.equal(target.searchParams.get('download'), '1');
}

test('F22 — switch completed outputs, seek voice segments and adopt the original job with exactly the selected index', timeout, async t => {
  const [movie, wave] = await Promise.all([
    render(['color=blue:size=64x64:rate=10:duration=1', '-c:v', 'libvpx', '-threads', '1', '-f', 'webm']),
    render(['sine=frequency=330:sample_rate=16000:duration=2', '-c:a', 'pcm_s16le', '-f', 'wav']),
  ]);
  const clips = [videoOutput('/one.webm', 64), videoOutput('/two.webm', 96)];
  const voices = [audioOutput('/one.wav'), audioOutput('/two.wav', [
    { start: 0, end: 0.5, text: '开头' }, { start: 1.25, end: 1.9, text: '第二句 <b>原文</b>' },
  ])];
  const { page, video, voice, posts, errors } = await fixture(t, {
    jobs: { video: [complete('video-batch', { outputs: clips }), complete('video-single', clips[0])],
      voice: [complete('voice-batch', { outputs: voices }), complete('voice-single', voices[0])] },
    files: { '/one.webm': movie, '/two.webm': movie, '/one.wav': wave, '/two.wav': wave },
  });
  const videos = video.locator('[data-video-generation="video-batch"]');
  const audios = voice.locator('[data-voice-generation="voice-batch"]');
  const singleVideo = video.locator('[data-video-generation="video-single"]');
  const singleVoice = voice.locator('[data-voice-generation="voice-single"]');
  assert.equal(await singleVideo.locator('select').count(), 0);
  assert.equal(await singleVoice.locator('select').count(), 0);
  await assertPreview(videos, '生成视频预览', '/one.webm', '下载生成视频');
  await assertPreview(audios, '云端配音试听', '/one.wav', '下载配音');
  await button(videos, '采纳为项目素材').click();
  await button(audios, '设为项目旁白').click();
  await label(videos, '切换视频候选').selectOption('1');
  await label(audios, '切换配音候选').selectOption('1');
  await assertPreview(videos, '生成视频预览', '/two.webm', '下载生成视频');
  await assertPreview(audios, '云端配音试听', '/two.wav', '下载配音');
  await videos.getByText('96 × 64 · 1.00 秒', { exact: true }).waitFor();
  await audios.getByText('第二句 <b>原文</b>', { exact: true }).waitFor();
  const second = audios.getByRole('button', { name: /00:01\.250/ });
  await second.click();
  const time = await label(audios, '云端配音试听').evaluate(node => node.currentTime);
  assert.ok(Math.abs(time - 1.25) < 0.02, `seek to the second segment, got ${time}`);
  assert.equal(await label(singleVoice, '云端配音试听').evaluate(node => node.currentTime), 0);
  await button(videos, '采纳为项目素材').click();
  await button(audios, '设为项目旁白').click();
  await button(singleVideo, '采纳为项目素材').click();
  await button(singleVoice, '设为项目旁白').click();
  assert.deepEqual(await page.evaluate(() => window.actions), [
    ['video-batch', 0], ['voice-batch', 0], ['video-batch', 1], ['voice-batch', 1], ['video-single'], ['voice-single'],
  ]);
  await page.evaluate(() => window.update({ project: { id: 'demo', assets: [{ path: '/two.webm' }], voicePath: '/two.wav' } }));
  assert.equal(await button(videos, '已导入项目').isDisabled(), true);
  assert.equal(await button(audios, '已设为项目旁白').isDisabled(), true);
  await label(audios, '切换配音候选').selectOption('0');
  assert.equal(await audios.getByRole('list', { name: '配音字幕' }).count(), 0);
  assert.equal(await button(audios, '设为项目旁白').isEnabled(), true);
  await page.evaluate(() => window.update({ dirty: true }));
  await label(videos, '切换视频候选').selectOption('0');
  assert.equal(await button(videos, '采纳为项目素材').isDisabled(), true);
  assert.equal(await button(audios, '设为项目旁白').isDisabled(), true);
  assert.deepEqual(posts, []); assert.deepEqual(errors, []);
});
