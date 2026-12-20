import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../src/browser.mjs';
import { probeMedia, runMediaProcess } from '../src/media/index.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixtureRoot = process.env.EAC_AUDIO_UI_TMP || join(tmpdir(), 'opencode', 'eac-cloud-audio-ui-fixtures');
const evidenceRoot = process.env.EAC_AUDIO_UI_EVIDENCE;
const profiles = {
  music: { kind: 'music', model: 'elevenlabs/music/v2.5', maximumText: 4100, seconds: { min: 3, max: 600, default: 30 }, forceInstrumental: { default: true }, outputFormat: 'mp3_44100_128' },
  sfx: { kind: 'sfx', model: 'elevenlabs/sound-effects/v3', maximumText: 450, seconds: { min: 0.5, max: 30, default: 5 }, promptInfluence: { min: 0, max: 1, default: 0.3 }, loop: { default: false }, outputFormat: 'mp3_44100_128' },
};
const provider = (available = true) => ({ provider: 'fal', available, profiles, detail: available ? '本地 HTTP 测试服务' : '请在设置中填写独立的音乐与音效 API Key（fal）' });
const project = (id = 'project-a') => ({ id, title: id, revision: 7, width: 1280, height: 720, fps: 30,
  assets: [{ id: 'original-audio', kind: 'audio', path: '/original/music.mp3' }], clips: [{ id: 'original-clip', assetId: 'original-audio', start: 0, duration: 2 }],
  musicPath: '/original/music.mp3', voicePath: '/original/voice.wav', voiceInfo: { name: '保留旁白' } });
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const panel = page => page.getByRole('region', { name: '音乐与音效候选', exact: true });
const setProps = (page, props) => page.evaluate(patch => window.setAudioProps(patch), props);

let bundleTask;
function bundle() {
  return bundleTask ||= (async () => {
    const source = await readFile(join(root, 'ui/main.jsx'), 'utf8');
    const settingsSource = [
      source.slice(source.indexOf('const editableSettings ='), source.indexOf('const pickerIdPattern =')),
      source.slice(source.indexOf('function Button('), source.indexOf('\nfunction Status(')),
      source.slice(source.indexOf('function SettingsView('), source.indexOf('\nfunction CapabilityList(')),
    ].join('\n');
    assert.ok(settingsSource.includes('settingKey="audioApiKey"'), 'test the actual settings field');
    const built = await build({
      stdin: { sourcefile: 'audio-ui-fixture.jsx', resolveDir: root, loader: 'jsx', contents: `
        import React, { useState, useEffect, useRef } from 'react';
        import { createRoot } from 'react-dom/client'; import { flushSync } from 'react-dom';
        import AudioGeneration from './ui/AudioGeneration.jsx'; import VideoWorkspace from './ui/VideoWorkspace.jsx';
        import { api } from './ui/api.js'; import './ui/styles.css'; import './ui/design-workspace.css';
        const Folder = () => null, Radio = Folder, Search = Folder, FileImage = Folder, Film = Folder, Check = Folder, X = Folder, LoaderCircle = Folder;
        const GenerationModels = () => null, CapabilityList = () => null;
        ${settingsSource}
        window.notifications = []; window.adoptions = [];
        const notify = (...args) => window.notifications.push(args);
        function Fixture() {
          const [props, setProps] = useState({project:null,busy:false,dirty:false}), [visible,setVisible]=useState(true);
          const [timelineDraft, setTimelineDraft] = useState('原有未保存时间线文本');
          const [settings,setSettings]=useState({outputRoot:'fixture-output',quality:'draft',audioApiKeyConfigured:true,ttsApiKeyConfigured:true});
          window.setAudioProps = patch => flushSync(() => setProps(current=>({...current,...patch})));
          const mode = new URLSearchParams(location.search).get('mode');
          if (mode === 'settings') return <SettingsView settings={settings} capabilities={[]} connected busy="" onSave={async body=>{
            try {setSettings(await api('/settings',{method:'PUT',body}));return true;} catch(error){window.notifications.push([error.message]);return false;}
          }}/>;
          if (mode === 'workspace') return <VideoWorkspace notify={notify}/>;
          return <main style={{padding:12,maxWidth:1000,margin:'auto',minWidth:0}}>
            <label>现有时间线草稿<textarea aria-label="现有时间线草稿" value={timelineDraft} onChange={event=>{setTimelineDraft(event.target.value);setProps(current=>({...current,dirty:true}));}}/></label>
            <button onClick={()=>setVisible(false)}>卸载音频面板</button>
            {visible && props.project && <AudioGeneration {...props} notify={notify} onAdopt={async(job,asMusic)=>{window.adoptions.push({jobId:job.id,asMusic});}}/>}
          </main>;
        }
        createRoot(document.getElementById('root')).render(<Fixture/>);` },
      bundle: true, write: false, outfile: 'audio-ui.js', logLevel: 'silent', define: { 'process.env.NODE_ENV': '"test"' },
      plugins: [{ name: 'unrelated-panel-fixtures', setup(build) {
        build.onResolve({ filter: /^(\.\/TimelineEditor|\.\/VideoGeneration|\.\/VoiceGeneration|\.\/MotionGuide|\.\/Dialog)$/ }, args =>
          args.importer.endsWith('VideoWorkspace.jsx') ? { path: args.path, namespace: 'audio-ui-stubs' } : null);
        build.onLoad({ filter: /.*/, namespace: 'audio-ui-stubs' }, args => ({ loader: 'jsx', resolveDir: root, contents: args.path === './TimelineEditor'
          ? `import React,{useState} from 'react'; export default function TimelineFixture({project,onDirty,onSave}){const [text,setText]=useState('原有时间线草稿');return <div><label>时间线草稿<textarea aria-label="时间线草稿" value={text} onChange={event=>{setText(event.target.value);onDirty(true)}}/></label><button onClick={async()=>{await onSave({revision:project.revision});onDirty(false)}}>保存测试草稿</button></div>}`
          : 'export default function UnrelatedPanel(){return null;}' }));
      } }],
    });
    return { js: built.outputFiles.find(file => file.path.endsWith('.js')).contents, css: built.outputFiles.find(file => file.path.endsWith('.css')).contents };
  })();
}

async function fixture(t, run) {
  await mkdir(fixtureRoot, { recursive: true });
  const directory = await mkdtemp(join(fixtureRoot, 'case-'));
const audioPath = join(directory, 'local-sine.mp3');
const uncAudioPath = '\\\\server\\share\\candidate.mp3';
  const requests = [], holds = [], pages = [], errors = [], externalRequests = [];
  let server, browser, passed = false;
  const f = { directory, requests, projects: [project()], jobs: [], providers: {}, errors, externalRequests, handler: null,
    settings: { outputRoot: 'fixture-output', quality: 'draft', audioApiKeyConfigured: true, ttsApiKeyConfigured: true },
    hold() { const hold = Promise.withResolvers(); holds.push(hold); return hold; },
    json(response, data, status = 200) { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(data)); },
  };
  f.uncAudioPath = uncAudioPath;
  try {
    const assets = await bundle();
    await writeFile(join(directory, 'audio-ui.js'), assets.js); await writeFile(join(directory, 'audio-ui.css'), assets.css);
    await runMediaProcess('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=0.75', '-ac', '2', '-c:a', 'libmp3lame', '-b:a', '128k', audioPath]);
    const audio = await readFile(audioPath), metadata = await probeMedia(audioPath);
    f.metadata = metadata;
    f.completed = (kind, id = `${kind}-candidate`, extra = {}) => ({ id, type: 'audio-generate', projectId: f.projects[0].id,
      params: { kind, prompt: `本地 ${kind} 样本` }, status: 'completed', progress: 1,
      result: { kind, path: audioPath, duration: metadata.duration, sampleRate: 44100, channels: 2, bytes: audio.length,
        sha256: 'a'.repeat(64), model: profiles[kind].model, remoteId: 'fixture-only' }, ...extra });
    server = createServer(async (request, response) => {
      try {
        const url = new URL(request.url, 'http://127.0.0.1'), path = url.pathname;
        let body;
        if (['POST', 'PUT'].includes(request.method)) {
          const chunks = []; for await (const chunk of request) chunks.push(chunk);
          body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        }
        const record = { method: request.method, path, body, clientRequestId: url.searchParams.get('clientRequestId') };
        if (path.startsWith('/api/')) requests.push(record);
        if (f.handler && await f.handler({ request, response, url, path, body, record })) return;
        if (path === '/audio-ui.js' || path === '/audio-ui.css') { response.setHeader('content-type', path.endsWith('.js') ? 'text/javascript' : 'text/css'); response.end(path.endsWith('.js') ? assets.js : assets.css); return; }
        if (path === '/api/files') {
          if (![audioPath, uncAudioPath].includes(url.searchParams.get('path'))) { response.writeHead(404); response.end(); return; }
          response.setHeader('content-type', 'audio/mpeg'); response.setHeader('content-length', audio.length); response.end(audio); return;
        }
        if (path === '/api/state') return f.json(response, { projects: f.projects, jobs: f.jobs, gradingPresets: [] });
        if (path === '/api/settings') {
          if (body) for (const [key, value] of Object.entries(body)) {
            if (key.endsWith('ApiKey')) f.settings[`${key}Configured`] = Boolean(value); else f.settings[key] = value;
          }
          return f.json(response, f.settings);
        }
        if (path === '/api/jobs' && request.method === 'POST') {
          const job = f.completed(body.params.kind, `generated-${f.jobs.length + 1}`, {
            params: body.params, projectId: body.projectId, clientRequestId: body.clientRequestId,
          });
          f.jobs.unshift(job); return f.json(response, job, 202);
        }
        if (path === '/api/jobs' && record.clientRequestId) {
          const match = f.jobs.find(job => job.clientRequestId === record.clientRequestId);
          return match ? f.json(response, match) : f.json(response, { code: 'CLIENT_REQUEST_NOT_FOUND', error: '未找到原请求' }, 404);
        }
        const status = /^\/api\/jobs\/([^/]+)$/.exec(path);
        if (status) return f.json(response, f.jobs.find(job => job.id === status[1]));
        const cancel = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(path);
        if (cancel) { const job = f.jobs.find(job => job.id === cancel[1]); job.status = 'cancelled'; return f.json(response, job); }
        const generations = /^\/api\/projects\/([^/]+)\/audio-generations$/.exec(path);
        if (generations) {
          const id = decodeURIComponent(generations[1]), current = f.projects.find(item => item.id === id);
          if (request.method === 'GET') return f.json(response, { provider: f.providers[id] || provider(), jobs: f.jobs.filter(job => job.projectId === id) });
          if (body.revision !== current.revision) return f.json(response, { error: '修订已变化，请刷新后重试 <b>保留草稿</b>' }, 409);
          const job = f.jobs.find(item => item.id === body.jobId);
          current.assets.push({ id: `adopt-${current.revision}`, kind: 'audio', path: job.result.path });
          if (body.action === 'set-music') current.musicPath = job.result.path;
          current.revision++;
          return f.json(response, current);
        }
        if (path.endsWith('/timeline') && request.method === 'PUT') { const current = f.projects[0]; current.revision++; return f.json(response, current); }
        if (path.startsWith('/api/')) return f.json(response, { error: `Unexpected fixture request: ${path}` }, 404);
        response.setHeader('content-type', 'text/html');
        response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/audio-ui.css"><div id="root"></div><script src="/audio-ui.js"></script></html>');
      } catch (error) { errors.push(error.stack); if (!response.headersSent) f.json(response, { error: error.message }, 500); else response.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    f.url = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch(browserLaunchOptions(chromium));
    f.open = async (mode = 'component', clock = false) => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 960 } }); pages.push(page);
      page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => { if (!request.url().startsWith(f.url) && !request.url().startsWith('data:')) externalRequests.push(request.url()); });
      if (clock) await page.clock.install();
      await page.goto(`${f.url}/?mode=${mode}`);
      if (mode === 'component') { await page.waitForFunction(() => typeof window.setAudioProps === 'function'); await setProps(page, { project: f.projects[0] }); }
      if (mode !== 'settings') await panel(page).waitFor();
      return page;
    };
    await run(f);
    assert.deepEqual(errors, []); assert.deepEqual(externalRequests, []);
    passed = true;
  } catch (error) {
    const failure = { test: t.name, error: error.stack, directory, requests, errors, externalRequests };
    await writeFile(join(directory, 'failure.json'), JSON.stringify(failure, null, 2));
    if (evidenceRoot) {
      await mkdir(evidenceRoot, { recursive: true });
      await writeFile(join(evidenceRoot, `${directory.split(/[\\/]/).at(-1)}-failure.json`), JSON.stringify(failure, null, 2));
    }
    t.diagnostic(`Failure fixture retained: ${directory}`);
    throw error;
  } finally {
    for (const hold of holds) hold.resolve();
    await browser?.close();
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    if (evidenceRoot && passed) {
      await mkdir(evidenceRoot, { recursive: true });
      await writeFile(join(evidenceRoot, `${directory.split(/[\\/]/).at(-1)}-requests.json`), JSON.stringify({ test: t.name, requests, proof: f.proof,
        source: 'Local sine MP3 and HTTP fixture; no cloud generation, backend integration or sound-quality claim.' }, null, 2));
    }
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('music and SFX send one exact request each, use separate defaults and real MP3 playback without automatic adoption', { timeout: 60000 }, t => fixture(t, async f => {
  const entered = f.hold(), release = f.hold();
  f.handler = async ({ path, response, body }) => {
    if (path === '/api/jobs' && body.params.kind === 'music') { entered.resolve(); await release.promise; }
    return false;
  };
  const page = await f.open(), scope = panel(page);
  await scope.getByText('音乐描述最多 4100 字，时长 3–600 秒。', { exact: true }).waitFor();
  assert.equal(await scope.getByLabel('音频时长', { exact: true }).inputValue(), '30');
  assert.equal(await scope.getByLabel('纯音乐', { exact: true }).isChecked(), true);
  assert.equal(await scope.getByLabel('音乐描述', { exact: true }).getAttribute('maxlength'), '4100');
  await scope.getByLabel('音乐描述', { exact: true }).fill('安静的原创器乐');
  const seconds = scope.getByLabel('音频时长', { exact: true });
  for (const value of ['2.9', '600.1']) {
    await seconds.fill(value); assert.equal(await seconds.evaluate(input => input.validity.valid), false);
    await scope.locator('form').evaluate(form => form.requestSubmit());
  }
  assert.equal(f.requests.filter(request => request.path === '/api/jobs').length, 0);
  await seconds.fill('3.5');
  assert.equal(await seconds.inputValue(), '3.5');
  await button(scope, '生成音乐候选').click(); await entered.promise;
  await scope.locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  assert.equal(await button(scope, '生成音乐候选').isDisabled(), true);
  assert.equal(f.requests.filter(request => request.path === '/api/jobs').length, 1);
  release.resolve();
  const music = scope.locator('[data-audio-generation]').first();
  await music.getByLabel('音乐候选试听', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('audio[aria-label="音乐候选试听"]')?.readyState >= 2);
  const decoded = await music.getByLabel('音乐候选试听', { exact: true }).evaluate(async element => {
    const context = new AudioContext();
    try { const data = await context.decodeAudioData(await (await fetch(element.currentSrc)).arrayBuffer()); await element.play(); return { duration: data.duration, channels: data.numberOfChannels, rate: data.sampleRate, playing: !element.paused }; }
    finally { element.pause(); await context.close(); }
  });
  assert.equal(decoded.channels, 2); assert.equal(decoded.playing, true); assert.ok(Math.abs(decoded.duration - 0.75) < 0.06);
  f.proof = { decoded, actualMetadata: { duration: f.metadata.duration, sampleRate: f.metadata.streams[0].sample_rate,
    channels: f.metadata.streams[0].channels }, noAutomaticAdoption: true };
  assert.equal(f.requests.filter(request => request.method === 'POST' && request.path.endsWith('audio-generations')).length, 0);
  assert.deepEqual(await page.evaluate(() => window.adoptions), []);
  await scope.getByLabel('音频类型', { exact: true }).selectOption('sfx');
  assert.equal(await scope.getByLabel('音频时长', { exact: true }).inputValue(), '5');
  assert.equal(await scope.getByLabel('提示词影响', { exact: true }).inputValue(), '0.3');
  assert.equal(await scope.getByLabel('循环音效', { exact: true }).isChecked(), false);
  assert.equal(await scope.getByLabel('纯音乐', { exact: true }).count(), 0);
  assert.equal(await scope.getByLabel('音效描述', { exact: true }).getAttribute('maxlength'), '450');
  await scope.getByLabel('音效描述', { exact: true }).fill('木门轻轻合上');
  for (const value of ['0.49', '30.1']) {
    await seconds.fill(value); assert.equal(await seconds.evaluate(input => input.validity.valid), false);
    await scope.locator('form').evaluate(form => form.requestSubmit());
  }
  await seconds.fill('0.5');
  for (const value of ['-0.1', '1.01']) {
    await scope.getByLabel('提示词影响', { exact: true }).fill(value);
    assert.equal(await scope.getByLabel('提示词影响', { exact: true }).evaluate(input => input.validity.valid), false);
    await scope.locator('form').evaluate(form => form.requestSubmit());
  }
  assert.equal(f.requests.filter(request => request.path === '/api/jobs').length, 1);
  await seconds.fill('0.5'); await scope.getByLabel('提示词影响', { exact: true }).fill('0.65');
  await scope.getByLabel('循环音效', { exact: true }).check();
  await button(scope, '生成音效候选').click();
  await scope.locator('[data-audio-generation="generated-2"]').waitFor();
  const posts = f.requests.filter(request => request.path === '/api/jobs');
  for (const post of posts) assert.match(post.body.clientRequestId, /^[\da-f-]{36}$/);
  assert.deepEqual(posts.map(({ body: { clientRequestId, ...body } }) => body), [
    { projectId: 'project-a', type: 'audio-generate', params: { kind: 'music', prompt: '安静的原创器乐', seconds: 3.5, forceInstrumental: true } },
    { projectId: 'project-a', type: 'audio-generate', params: { kind: 'sfx', prompt: '木门轻轻合上', seconds: 0.5, promptInfluence: 0.65, loop: true } },
  ]);
  await button(scope, '生成音效候选').click(); await scope.locator('[data-audio-generation="generated-3"]').waitFor();
  const ids = f.requests.filter(request => request.path === '/api/jobs' && request.method === 'POST').map(request => request.body.clientRequestId);
  assert.equal(ids.length, 3, 'regeneration adds exactly one explicit request');
  assert.equal(new Set(ids).size, 3);
}));

test('actual VideoWorkspace handler imports or sets music explicitly with current revision and retains assets, voice and clips', { timeout: 45000 }, t => fixture(t, async f => {
  f.jobs = [f.completed('music'), f.completed('sfx')];
  const before = structuredClone(f.projects[0]), page = await f.open('workspace'), scope = panel(page);
  await scope.locator('[data-audio-generation="sfx-candidate"]').waitFor();
  assert.equal(await button(scope, '导入音频素材').count(), 2); assert.equal(await button(scope, '设为项目配乐').count(), 1);
  await scope.getByText('设为项目配乐会替换当前配乐引用；已有素材与时间线保留。', { exact: true }).waitFor();
  assert.equal(f.projects[0].revision, 7);
  const sfx = scope.locator('[data-audio-generation="sfx-candidate"]');
  const entered = f.hold(), release = f.hold();
  f.handler = async ({ path, request }) => {
    if (path.endsWith('audio-generations') && request.method === 'POST') { entered.resolve(); await release.promise; }
    return false;
  };
  await button(sfx, '导入音频素材').click(); await entered.promise;
  assert.equal(await button(scope, '导入音频素材').first().isDisabled(), true);
  assert.equal(await button(scope, '设为项目配乐').isDisabled(), true);
  await button(sfx, '导入音频素材').evaluate(element => element.click());
  assert.equal(f.requests.filter(request => request.method === 'POST' && request.path.endsWith('audio-generations')).length, 1);
  release.resolve(); f.handler = null;
  await page.waitForFunction(() => window.notifications.some(item => item[0].includes('已导入音频素材')));
  assert.equal(f.projects[0].musicPath, before.musicPath); assert.equal(f.projects[0].revision, 8);
  await button(scope, '设为项目配乐').click();
  await page.waitForFunction(() => window.notifications.some(item => item[0].includes('原配乐引用已替换')));
  assert.equal(f.projects[0].musicPath, f.jobs[0].result.path); assert.equal(f.projects[0].revision, 9);
  assert.deepEqual(f.projects[0].assets[0], before.assets[0]); assert.deepEqual(f.projects[0].clips, before.clips); assert.equal(f.projects[0].voicePath, before.voicePath);
  assert.deepEqual(f.requests.filter(request => request.method === 'POST' && request.path.endsWith('audio-generations')).map(request => request.body), [
    { action: 'import', jobId: 'sfx-candidate', revision: 7 }, { action: 'set-music', jobId: 'music-candidate', revision: 8 },
  ]);
  await page.getByLabel('时间线草稿', { exact: true }).fill('保留尚未保存的实际文本');
  assert.equal(await button(scope, '导入音频素材').first().isDisabled(), true);
  assert.equal(await button(scope, '设为项目配乐').isDisabled(), true);
  assert.equal(await page.getByLabel('时间线草稿', { exact: true }).inputValue(), '保留尚未保存的实际文本');
  await button(page, '保存测试草稿').click();
  await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="音乐与音效候选"] button')].some(button => button.textContent === '导入音频素材' && !button.disabled));
  f.projects[0].revision++;
  await button(sfx, '导入音频素材').click();
  await page.getByRole('alert').filter({ hasText: '修订已变化，请刷新后重试 <b>保留草稿</b>' }).waitFor();
  assert.equal(await page.locator('b').filter({ hasText: '保留草稿' }).count(), 0, 'API errors render as literal text');
  assert.equal(await page.getByLabel('时间线草稿', { exact: true }).inputValue(), '保留尚未保存的实际文本');
}));

test('dirty and busy props guard generation and adoption while keeping the host timeline draft and project-specific audio draft', { timeout: 30000 }, t => fixture(t, async f => {
  f.jobs = [f.completed('music')];
  const page = await f.open(), scope = panel(page);
  await scope.locator('[data-audio-generation]').waitFor();
  await scope.getByLabel('音乐描述', { exact: true }).fill('项目 A 的音乐草稿');
  await page.getByLabel('现有时间线草稿', { exact: true }).fill('这段时间线文本必须保留');
  assert.equal(await button(scope, '生成音乐候选').isDisabled(), true);
  assert.equal(await button(scope, '导入音频素材').isDisabled(), true);
  await scope.locator('form').evaluate(form => form.requestSubmit());
  await button(scope, '刷新音频候选').click();
  assert.equal(await page.getByLabel('现有时间线草稿', { exact: true }).inputValue(), '这段时间线文本必须保留');
  await setProps(page, { dirty: false, busy: 'import' });
  assert.equal(await button(scope, '生成音乐候选').isDisabled(), true);
  assert.equal(await scope.getByLabel('音乐描述', { exact: true }).isDisabled(), true);
  await setProps(page, { busy: false, project: project('project-b') });
  assert.equal(await scope.getByLabel('音乐描述', { exact: true }).inputValue(), '');
  await setProps(page, { project: project() });
  assert.equal(await scope.getByLabel('音乐描述', { exact: true }).inputValue(), '项目 A 的音乐草稿');
  assert.equal(f.requests.filter(request => request.method === 'POST').length, 0);
}));

test('list failures disable stale provider trust and retain literal errors until a successful explicit refresh', { timeout: 30000 }, t => fixture(t, async f => {
  f.jobs = [f.completed('music')];
  const page = await f.open(), scope = panel(page);
  await scope.locator('[data-audio-generation]').waitFor();
  await scope.getByLabel('音乐描述', { exact: true }).fill('不能在列表失败后继续付费提交');
  f.handler = async ({ path, request, response }) => {
    if (path.endsWith('audio-generations') && request.method === 'GET') { f.json(response, { error: '列表失败 <img src=x onerror=alert(1)>' }, 503); return true; }
    return false;
  };
  await button(scope, '刷新音频候选').click();
  await scope.getByRole('alert').getByText('列表失败 <img src=x onerror=alert(1)>', { exact: true }).waitFor();
  assert.equal(await button(scope, '生成音乐候选').isDisabled(), true);
  assert.equal(await button(scope, '导入音频素材').isDisabled(), true);
  assert.equal(await scope.locator('img').count(), 0);
  f.handler = null; f.providers['project-a'] = provider(false);
  await button(scope, '刷新音频候选').click();
  await scope.getByText('请在设置中填写独立的音乐与音效 API Key（fal）', { exact: true }).waitFor();
  assert.equal(await scope.getByRole('link', { name: '打开音乐与音效设置', exact: true }).getAttribute('href'), '/?view=settings');
  assert.equal(await button(scope, '生成音乐候选').isDisabled(), true);
  assert.equal(f.requests.filter(request => request.method === 'POST').length, 0);
}));

test('ordinary queue polling and explicit cancellation retain failures and never repeat a paid submission', { timeout: 30000 }, t => fixture(t, async f => {
  f.jobs = [f.completed('sfx', 'running-audio', { status: 'running', progress: 0.4, result: undefined })];
  const page = await f.open('component', true), scope = panel(page);
  await button(scope, '取消音频生成').waitFor();
  const reads = f.requests.filter(request => request.path.endsWith('audio-generations')).length;
  const nextRead = page.waitForResponse(response => response.url().endsWith('audio-generations'));
  await page.clock.runFor(1200); await nextRead;
  assert.equal(f.requests.filter(request => request.path.endsWith('audio-generations')).length, reads + 1);
  f.handler = async ({ path, response }) => {
    if (path.endsWith('/cancel')) { f.json(response, { error: '取消失败，请重试' }, 502); return true; }
    return false;
  };
  await button(scope, '取消音频生成').click(); await scope.getByText('取消失败，请重试', { exact: true }).waitFor();
  assert.equal(f.jobs[0].status, 'running');
  f.handler = null;
  await button(scope, '取消音频生成').click();
  await scope.getByRole('status').filter({ hasText: '已取消' }).waitFor();
  assert.equal(f.requests.filter(request => request.path.endsWith('/cancel')).length, 2);
  assert.equal(f.requests.filter(request => request.path === '/api/jobs').length, 0);
}));

test('project changes abort stale list reads and unmount isolates a late acknowledgement without notifications or retry', { timeout: 30000 }, t => fixture(t, async f => {
  const listEntered = f.hold(), listRelease = f.hold();
  f.projects.push(project('project-b')); f.providers['project-b'] = provider(false);
  f.handler = async ({ path, request, response }) => {
    if (path === '/api/projects/project-a/audio-generations' && request.method === 'GET') {
      listEntered.resolve(); await listRelease.promise;
      if (!response.destroyed) f.json(response, { provider: provider(), jobs: [f.completed('music')] });
      return true;
    }
    return false;
  };
  const page = await f.open(); await listEntered.promise;
  const abortedList = page.waitForEvent('requestfailed', request => new URL(request.url()).pathname === '/api/projects/project-a/audio-generations');
  await setProps(page, { project: f.projects[1] }); await abortedList;
  await panel(page).getByText('请在设置中填写独立的音乐与音效 API Key（fal）', { exact: true }).waitFor();
  listRelease.resolve();
  assert.equal(await panel(page).getByLabel('音乐描述', { exact: true }).inputValue(), '');
  assert.equal(await button(panel(page), '生成音乐候选').isDisabled(), true);
  assert.equal(await panel(page).locator('[data-audio-generation]').count(), 0);
  f.handler = null;
  await setProps(page, { project: f.projects[0] });
  await panel(page).getByText('音乐描述最多 4100 字，时长 3–600 秒。', { exact: true }).waitFor();
  const entered = f.hold(), release = f.hold();
  f.handler = async ({ path }) => {
    if (path === '/api/jobs') { entered.resolve(); await release.promise; }
    return false;
  };
  await panel(page).getByLabel('音乐描述', { exact: true }).fill('卸载期间的明确提交');
  await button(panel(page), '生成音乐候选').click(); await entered.promise;
  await button(page, '卸载音频面板').click();
  release.resolve();
  await page.waitForFunction(() => Object.keys(localStorage).some(key => key.endsWith(':audio-generate')
    && JSON.parse(localStorage.getItem(key)).jobId === 'generated-1'));
  assert.equal(await panel(page).count(), 0);
  assert.deepEqual(await page.evaluate(() => window.notifications), []);
  assert.equal(f.requests.filter(request => request.path === '/api/jobs').length, 1);
}));

test('audio errors disable only candidate adoption, local downloads remain safe and 320/390 layouts have no page overflow', { timeout: 30000 }, t => fixture(t, async f => {
  f.jobs = [f.completed('music'), f.completed('sfx', 'broken-audio')];
  f.jobs[0].params.prompt = '很长的候选描述'.repeat(50);
  f.jobs[1].result.path = join(f.directory, 'missing.mp3');
  f.jobs.push({ ...f.completed('music', 'remote-rejected'), result: { ...f.jobs[0].result, path: 'https://example.invalid/audio.mp3?key=private-token' } });
  const page = await f.open(), scope = panel(page);
  await scope.getByText('候选音频无法播放，请检查文件或重新生成。', { exact: true }).waitFor();
  const broken = scope.locator('[data-audio-generation="broken-audio"]');
  assert.equal(await button(broken, '导入音频素材').isDisabled(), true);
  assert.equal(await page.getByLabel('现有时间线草稿', { exact: true }).inputValue(), '原有未保存时间线文本');
  assert.equal(await scope.locator('[data-audio-generation="remote-rejected"] audio').count(), 0);
  await scope.getByText('候选音频路径无效，请刷新列表或重新生成。', { exact: true }).waitFor();
  assert.ok(!(await page.content()).includes('private-token'));
  const link = scope.locator('[data-audio-generation="music-candidate"]').getByRole('link', { name: '下载音频', exact: true });
  const href = new URL(await link.getAttribute('href'), f.url);
  assert.equal(href.pathname, '/api/files'); assert.equal(href.searchParams.get('path'), f.jobs[0].result.path); assert.equal(href.searchParams.get('download'), '1');
  await scope.getByText(`${f.metadata.duration.toFixed(2)} 秒 · 44100 Hz · 2 声道`, { exact: true }).first().waitFor();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `no full-page overflow at ${width}`);
    if (evidenceRoot) { await mkdir(evidenceRoot, { recursive: true }); await page.screenshot({ path: join(evidenceRoot, `audio-candidates-${width}.png`), fullPage: true }); }
  }
  assert.equal(f.projects[0].revision, 7); assert.equal(f.projects[0].musicPath, '/original/music.mp3');
}));

test('valid Windows UNC output paths remain playable and explicitly adoptable', { timeout: 30000 }, t => fixture(t, async f => {
  f.jobs = [f.completed('music', 'unc-music', { result: { ...f.completed('music').result, path: f.uncAudioPath } })];
  const page = await f.open(), article = panel(page).locator('[data-audio-generation="unc-music"]');
  await article.getByLabel('音乐候选试听', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('audio[aria-label="音乐候选试听"]')?.readyState >= 2);
  assert.equal(await article.getByText('候选音频路径无效，请刷新列表或重新生成。', { exact: true }).count(), 0);
  const adopt = article.getByRole('button', { name: '设为项目配乐', exact: true });
  assert.equal(await adopt.isDisabled(), false);
  await adopt.click();
  assert.deepEqual(await page.evaluate(() => window.adoptions), [{ jobId: 'unc-music', asMusic: true }]);
}));

test('a rejected paid submission renders the literal failure, retains the prompt and submits again only on another explicit click', { timeout: 30000 }, t => fixture(t, async f => {
  const page = await f.open(), scope = panel(page);
  await scope.getByText('音乐描述最多 4100 字，时长 3–600 秒。', { exact: true }).waitFor();
  const prompt = scope.getByLabel('音乐描述', { exact: true });
  await prompt.fill('提交失败也保留的音乐草稿');
  f.handler = async ({ path, response }) => {
    if (path === '/api/jobs') { f.json(response, { error: '额度不足 <script>不能执行</script>' }, 402); return true; }
    return false;
  };
  await button(scope, '生成音乐候选').click();
  await scope.getByRole('alert').filter({ hasText: '额度不足 <script>不能执行</script>' }).waitFor();
  assert.equal(await prompt.inputValue(), '提交失败也保留的音乐草稿');
  assert.equal(await scope.locator('script').count(), 0);
  assert.equal(await button(scope, '生成音乐候选').isDisabled(), false);
  assert.deepEqual(await page.evaluate(() => window.notifications), []);
  assert.equal(f.requests.filter(request => request.path === '/api/jobs').length, 1);
  assert.equal(f.jobs.length, 0);
  f.handler = null;
  await button(scope, '生成音乐候选').click();
  await scope.locator('[data-audio-generation]').waitFor();
  assert.equal(f.requests.filter(request => request.path === '/api/jobs').length, 2);
  assert.deepEqual(await page.evaluate(() => window.adoptions), []);
}));

test('actual settings helpers keep audio credentials independent, omit untouched blanks, explicitly clear and erase successful secret drafts', { timeout: 30000 }, t => fixture(t, async f => {
  const page = await f.open('settings'), field = page.getByLabel('音乐与音效 API Key（fal）', { exact: true });
  await field.waitFor();
  assert.equal(await field.getAttribute('type'), 'password'); assert.equal(await field.inputValue(), '');
  assert.equal(await field.getAttribute('placeholder'), '已配置 · 留空保持不变');
  await page.getByLabel('默认画质', { exact: true }).selectOption('production');
  await button(page, '保存设置').click();
  await page.getByText('配置与服务保持同步', { exact: true }).waitFor();
  assert.equal(Object.hasOwn(f.requests.find(request => request.path === '/api/settings').body, 'audioApiKey'), false);
  await field.fill('  fixture-audio-secret  '); await button(page, '保存设置').click();
  await page.getByText('配置与服务保持同步', { exact: true }).waitFor();
  assert.equal(await field.inputValue(), '');
  const writes = f.requests.filter(request => request.path === '/api/settings');
  assert.equal(writes[1].body.audioApiKey, 'fixture-audio-secret'); assert.equal(Object.hasOwn(writes[1].body, 'ttsApiKey'), false);
  await button(page, '清除 音乐与音效 API Key（fal）').click();
  await page.getByText('保存后清除', { exact: true }).waitFor(); await button(page, '保存设置').click();
  await page.getByText('音乐与音效 API Key（fal） 未配置', { exact: true }).waitFor();
  assert.equal(f.requests.filter(request => request.path === '/api/settings')[2].body.audioApiKey, '');
  assert.equal(f.settings.ttsApiKeyConfigured, true);
  assert.equal(await page.getByLabel('云端配音 API Key', { exact: true }).inputValue(), '');
  assert.ok(!(await page.content()).includes('fixture-audio-secret'));
}));
