import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../src/browser.mjs';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';

const shot = { id: 'shot-one', description: '打开产品首页', narration: '欢迎使用产品', duration: 4, assetId: null, sourceIn: 0 };
function makeProject(overrides = {}) {
  return { id: 'project-one', revision: 7, title: '分镜测试', clips: [], assets: [
    { id: 'image-one', kind: 'image', name: '产品图片', path: 'C:/素材/product image.png' },
    { id: 'video-one', kind: 'video', name: '演示视频', path: 'C:/素材/demo.mp4', duration: 20 },
    { id: 'audio-one', kind: 'audio', name: '不可选音频', path: 'C:/素材/voice.wav' },
  ], production: { shots: [structuredClone(shot)] }, ...overrides };
}
function makeBoard(project, overrides = {}) {
  return { project: structuredClone(project), planApproved: false, readyToAssemble: false, timelineReady: false,
    renderCurrent: false, deliveryApproved: false, missingAssets: [{ shotId: shot.id, description: shot.description }], duration: 4,
    stages: [{ id: 'plan', label: '分镜方案', status: 'ready', detail: '等待人工确认' },
      { id: 'assets', label: '真实素材', status: 'blocked', detail: '待绑定真实画面' }], latestJob: null, ...overrides };
}
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
const description = page => page.getByRole('textbox', { name: '分镜 1 画面说明', exact: true });
async function setProps(page, props) { await page.evaluate(value => window.setBoardProps(value), props); }
async function ready(page) {
  await page.waitForFunction(() => document.querySelector('[aria-label="制作看板"][aria-busy]')?.getAttribute('aria-busy') === 'false');
}

test('ProductionBoard protects drafts, review intent and request ownership', { timeout: 90000 }, async t => {
  const bundle = await build({
    stdin: { contents: `import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import './ui/styles.css';
      import ProductionBoard from './ui/ProductionBoard.jsx';
      window.projectUpdates = []; window.jobCalls = []; window.navigationCalls = [];
      function Fixture() {
        const [props, setProps] = useState({ project: null, jobs: [], busy: false, connected: true });
        window.setBoardProps = patch => setProps(current => ({ ...current, ...patch }));
        return <main style={{padding:12,maxWidth:1000,margin:'auto'}}><ProductionBoard {...props}
          onProject={project => { window.projectUpdates.push(project); setProps(current => ({ ...current, project })); }}
          onNavigate={target => window.navigationCalls.push(target)}
          onJob={async (...args) => { window.jobCalls.push(args); return true; }} /></main>;
      }
      createRoot(document.getElementById('root')).render(<Fixture />);`,
    loader: 'jsx', sourcefile: 'production-board-fixture.jsx', resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
    bundle: true, write: false, outfile: 'fixture.js', logLevel: 'silent', define: { 'process.env.NODE_ENV': '"test"' },
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text;
  const server = createServer((request, response) => {
    if (request.url === '/fixture.js') { response.setHeader('Content-Type', 'text/javascript'); response.end(js); }
    else if (request.url === '/fixture.css') { response.setHeader('Content-Type', 'text/css'); response.end(css); }
    else if (request.url.startsWith('/api/files?')) {
      response.setHeader('Content-Type', 'image/svg+xml');
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#edf0f6"/></svg>');
    } else { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script>'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  const open = async handler => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/projects/**', handler);
    await page.goto(origin);
    await page.waitForFunction(() => typeof window.setBoardProps === 'function');
    t.after(async () => { assert.deepEqual(errors, []); await page.close(); });
    return page;
  };
  try {
    browser = await chromium.launch(browserLaunchOptions(chromium));

    await t.test('existing cuts become explicit drafts without changing clips, approvals or outputs', async () => {
      let project = makeProject({ production: undefined, clips: [
        { id: 'still', kind: 'image', path: 'C:/素材/product image.png', start: 3, duration: 2, volume: 0 },
        { id: 'music', kind: 'audio', assetId: 'audio-one', start: 0, duration: 5 },
        { id: 'opening', kind: 'video', assetId: 'video-one', start: 0, duration: 3, sourceIn: 1.5, narration: '真实旁白文案', description: '原剪辑开场' },
      ], lastOutput: { path: 'C:/输出/existing.mp4' } });
      const originalClips = structuredClone(project.clips);
      const writes = [];
      const page = await open(route => {
        if (route.request().method() === 'GET') return route.fulfill({ json: makeBoard(project) });
        const body = route.request().postDataJSON(); writes.push(body);
        project = { ...project, revision: project.revision + 1, production: { shots: body.shots } };
        return route.fulfill({ json: makeBoard(project) });
      });
      await setProps(page, { project }); await ready(page);
      await button(page, '从当前时间线建立分镜').click();
      const dialog = page.getByRole('dialog', { name: '从时间线建立分镜草稿', exact: true });
      await dialog.waitFor();
      assert.match(await dialog.innerText(), /不会自动保存或审批/);
      assert.equal(await page.getByRole('article').count(), 0);
      await button(page, '取消').click();
      assert.equal(writes.length, 0);
      await button(page, '从当前时间线建立分镜').click();
      await button(page, '替换分镜草稿').click();
      assert.equal(await page.getByRole('article').count(), 2, 'audio is excluded and visuals are ordered by start');
      assert.equal(await description(page).inputValue(), '原剪辑开场');
      assert.equal(await page.getByRole('spinbutton', { name: '分镜 1 素材入点', exact: true }).inputValue(), '1.5');
      assert.equal(await page.getByRole('combobox', { name: '分镜 2 素材', exact: true }).inputValue(), 'image-one', 'path-only clips bind existing assets');
      assert.equal(writes.length, 0, 'draft extraction never calls the server');
      assert.equal(await button(page, '精修时间线').isDisabled(), true, 'save is required before using project shortcuts');
      await description(page).fill('暂时保留的草稿');
      await button(page, '从当前时间线建立分镜').click(); await button(page, '取消').click();
      assert.equal(await description(page).inputValue(), '暂时保留的草稿');
      project = { ...project, revision: 8 };
      await setProps(page, { project }); await ready(page);
      await button(page, '从当前时间线建立分镜').click(); await button(page, '替换分镜草稿').click();
      await button(page, '保存分镜方案').click(); await ready(page);
      assert.equal(writes[0].revision, 8, 'replacement drafts use the current timeline revision');
      assert.equal(writes[0].action, 'save-plan');
      assert.equal(writes[0].shots[0].narration, '真实旁白文案');
      assert.equal(writes[0].shots[1].sourceIn, 0);
      assert.equal(new Set(writes[0].shots.map(shot => shot.id)).size, 2);
      assert.deepEqual(project.clips, originalClips);
      assert.deepEqual(project.lastOutput, { path: 'C:/输出/existing.mp4' });
      assert.equal(project.production.planApproval, undefined);
      for (const name of ['导入素材', '精修时间线', '查看项目任务']) await button(page, name).click();
      assert.deepEqual(await page.evaluate(() => window.navigationCalls), ['assets', 'timeline', 'jobs']);
      await setProps(page, { busy: 'render' });
      await page.waitForFunction(() => [...document.querySelectorAll('button')].find(element => element.textContent === '从当前时间线建立分镜')?.disabled);
      for (const name of ['从当前时间线建立分镜', '导入素材', '精修时间线', '查看项目任务']) assert.equal(await button(page, name).isDisabled(), true, name);
    });

    await t.test('unsupported timeline structures leave the existing draft intact', async () => {
      let project = makeProject();
      const page = await open(route => route.fulfill({ json: makeBoard(project) }));
      await setProps(page, { project }); await ready(page);
      await description(page).fill('不能被错误导入覆盖');
      const clip = { id: 'visual', kind: 'video', assetId: 'video-one', start: 0, duration: 2 };
      for (const clips of [
        [{ ...clip, speed: 2 }], [{ ...clip, start: 1 }],
        [clip, { ...clip, id: 'overlap', start: 1 }], [{ ...clip, duration: 0 }],
        [{ ...clip, kind: 'audio', assetId: 'audio-one' }],
        Array.from({ length: 129 }, (_, index) => ({ ...clip, id: `clip-${index}`, start: index * 2 })),
      ]) {
        project = { ...project, revision: project.revision + 1, clips };
        await setProps(page, { project }); await ready(page);
        await button(page, '从当前时间线建立分镜').click(); await button(page, '替换分镜草稿').click();
        await page.getByRole('alert').filter({ hasText: /分镜仅支持|无效的画面|需要有/ }).waitFor();
        assert.equal(await description(page).inputValue(), '不能被错误导入覆盖');
      }
      assert.deepEqual(await page.evaluate(() => window.projectUpdates), []);
    });

    await t.test('polling preserves draft and captured revision; conflicts require explicit discard', async () => {
      let project = makeProject();
      let reads = 0;
      const writes = [];
      const page = await open(route => {
        if (route.request().method() === 'GET') { reads += 1; return route.fulfill({ json: makeBoard(project) }); }
        writes.push(route.request().postDataJSON());
        return route.fulfill({ status: 409, json: { error: '修订过时，请刷新项目' } });
      });
      await setProps(page, { project }); await ready(page);
      await description(page).fill('轮询不能覆盖的草稿');
      await page.clock.install();
      await page.evaluate(project => { window.pollProject = project; setInterval(() => window.setBoardProps({ project: structuredClone(window.pollProject) }), 2500); }, project);
      await page.clock.fastForward(7500);
      assert.equal(await description(page).inputValue(), '轮询不能覆盖的草稿');
      project = makeProject({ revision: 8, production: { shots: [{ ...shot, description: '服务端新保存稿' }] } });
      await setProps(page, { project, jobs: [{ id: 'voice-poll', status: 'running', progress: 30, stage: '合成中' }] }); await ready(page);
      assert.equal(await description(page).inputValue(), '轮询不能覆盖的草稿');
      assert.ok(reads >= 2);
      await button(page, '保存分镜方案').click();
      await page.getByRole('alert').filter({ hasText: '修订过时，请刷新项目' }).waitFor(); await ready(page);
      assert.equal(writes[0].action, 'save-plan');
      assert.equal(writes[0].revision, 7);
      assert.deepEqual(writes[0].shots, [{ ...shot, description: '轮询不能覆盖的草稿' }]);
      assert.equal(await description(page).inputValue(), '轮询不能覆盖的草稿');
      assert.equal(await button(page, '确认分镜方案').isDisabled(), true);
      assert.equal(await button(page, '合成分镜旁白').isDisabled(), true, 'unsaved narration cannot mutate project audio');
      assert.equal(await page.evaluate(() => window.projectUpdates.length), 0);
      await button(page, '重载已保存稿').click();
      await page.getByRole('dialog', { name: '重载已保存分镜', exact: true }).waitFor();
      await button(page, '取消').click();
      assert.equal(await description(page).inputValue(), '轮询不能覆盖的草稿');
      await button(page, '重载已保存稿').click();
      await button(page, '丢弃草稿并重载').click(); await ready(page);
      assert.equal(await description(page).inputValue(), '服务端新保存稿');
      assert.equal(await button(page, '保存分镜方案').isDisabled(), true);
      assert.equal(writes.length, 1, 'reload is a GET and never approves a plan');
    });

    await t.test('save locks every draft mutation and applies only the accepted result', async () => {
      let project = makeProject();
      const started = deferred(); const release = deferred();
      let saved;
      const page = await open(async route => {
        if (route.request().method() === 'GET') return route.fulfill({ json: makeBoard(project) });
        saved = route.request().postDataJSON(); started.resolve(); await release.promise;
        project = { ...project, revision: 8, production: { shots: saved.shots } };
        return route.fulfill({ json: makeBoard(project) });
      });
      await setProps(page, { project }); await ready(page);
      await button(page, '添加分镜').click();
      await page.getByRole('textbox', { name: '分镜 2 画面说明', exact: true }).fill('第二镜头');
      await page.getByRole('spinbutton', { name: '分镜 2 时长', exact: true }).fill('3.5');
      await button(page, '上移分镜 2').click();
      await description(page).fill('首镜头新草稿');
      await button(page, '保存分镜方案').click(); await started.promise;
      try {
        assert.equal(await description(page).isDisabled(), true);
        for (const name of ['添加分镜', '删除分镜 1', '下移分镜 1', '保存分镜方案', '确认分镜方案', '重载已保存稿']) assert.equal(await button(page, name).isDisabled(), true, name);
        assert.equal(await page.getByRole('combobox', { name: '分镜 1 素材', exact: true }).isDisabled(), true);
        assert.equal(await page.getByRole('textbox', { name: '方案确认说明', exact: true }).isDisabled(), true);
        await setProps(page, { project: structuredClone(project), jobs: [{ id: 'poll', status: 'running', progress: 60, stage: '处理中' }] });
        assert.equal(await description(page).inputValue(), '首镜头新草稿');
      } finally { release.resolve(); }
      await page.waitForFunction(() => window.projectUpdates.length === 1); await ready(page);
      assert.equal(saved.revision, 7);
      assert.match(saved.shots[0].id, /^[0-9a-f]{8}-[0-9a-f-]{27}$/);
      assert.equal(saved.shots[0].duration, 3.5);
      assert.equal(saved.shots[0].assetId, null);
      assert.equal(await description(page).inputValue(), '首镜头新草稿');
      assert.equal(await button(page, '保存分镜方案').isDisabled(), true);
      await setProps(page, { busy: 'render' });
      assert.equal(await description(page).isDisabled(), true);
      await setProps(page, { busy: false });
      await button(page, '删除分镜 2').click();
      assert.equal(await page.getByRole('article').count(), 1);
    });

    await t.test('approval is explicit, timeline replacement is confirmed and queue submission stays native', async () => {
      let project = makeProject({ clips: [{ id: 'old-clip' }] });
      let approved = false; let timeline = false;
      const writes = [];
      const response = () => makeBoard(project, { planApproved: approved, readyToAssemble: approved, timelineReady: timeline, missingAssets: [] });
      const page = await open(route => {
        if (route.request().method() === 'GET') return route.fulfill({ json: response() });
        const body = route.request().postDataJSON(); writes.push(body);
        project = { ...project, revision: project.revision + 1 };
        if (body.stage === 'plan') {
          approved = true;
          project.production = { ...project.production, planApproval: { at: '2026-12-05T10:00:00Z', note: body.note } };
        }
        if (body.action === 'assemble') timeline = true;
        return route.fulfill({ json: response() });
      });
      await setProps(page, { project }); await ready(page);
      assert.equal(writes.length, 0);
      assert.equal(await button(page, '按分镜生成时间线').isDisabled(), true);
      await page.getByRole('textbox', { name: '方案确认说明', exact: true }).fill('逐镜检查通过');
      assert.equal(writes.length, 0, 'typing a note never approves');
      await button(page, '确认分镜方案').click(); await ready(page);
      assert.deepEqual(writes[0], { stage: 'plan', revision: 7, note: '逐镜检查通过' });
      await button(page, '按分镜生成时间线').click();
      const dialog = page.getByRole('dialog', { name: '替换已保存时间线', exact: true });
      await dialog.waitFor();
      assert.equal(writes.length, 1, 'opening a confirmation never replaces the timeline');
      assert.match(await dialog.innerText(), /原时间线保留在项目历史中/);
      await dialog.getByRole('button', { name: '按分镜生成时间线', exact: true }).click(); await ready(page);
      assert.deepEqual(writes[1], { action: 'assemble', revision: 8 });
      assert.deepEqual(await page.evaluate(() => window.jobCalls), [], 'assembling never auto-renders');
      await button(page, '渲染成片').click(); await ready(page);
      await button(page, '合成分镜旁白').click(); await ready(page);
      assert.deepEqual(await page.evaluate(() => window.jobCalls), [['render'], ['voice', { text: shot.narration }]]);
      assert.equal(writes.length, 2, 'voice and render use the existing parent queue');
    });

    await t.test('delivery requires a current real output and a written human review; failures remain retryable', async () => {
      let project = makeProject({ lastOutput: { path: 'C:/输出/final.mp4', review: { path: 'C:/输出/review.png' }, qa: { ok: true, warnings: ['请检查画面文字'] } } });
      let current = false; let delivered = false;
      let latestJob = { id: 'render-old', type: 'render', status: 'failed', stage: '编码失败', error: '测试失败原因' };
      const writes = [];
      const response = () => makeBoard(project, { planApproved: true, readyToAssemble: true, timelineReady: true, renderCurrent: current, deliveryApproved: delivered, latestJob });
      const page = await open(route => {
        if (route.request().method() === 'GET') return route.fulfill({ json: response() });
        const body = route.request().postDataJSON(); writes.push(body); delivered = true;
        project = { ...project, revision: 8, production: { ...project.production, deliveryApproval: { at: '2026-12-05T11:00:00Z', note: body.note } } };
        return route.fulfill({ json: response() });
      });
      await setProps(page, { project }); await ready(page);
      assert.equal(new URL(await page.locator('video[aria-label="最终成片预览"]').getAttribute('src'), origin).searchParams.get('path'), project.lastOutput.path);
      assert.equal(await page.getByRole('img', { name: '成片审片图', exact: true }).count(), 1);
      assert.equal(new URL(await page.getByRole('link', { name: '下载成片', exact: true }).getAttribute('href'), origin).searchParams.get('download'), '1');
      await page.getByRole('alert').filter({ hasText: '测试失败原因' }).waitFor();
      await page.getByText('请检查画面文字', { exact: true }).waitFor();
      await page.getByRole('textbox', { name: '成片审片记录', exact: true }).fill('已完整观看，画面与声音正常');
      assert.equal(await button(page, '确认成片交付').isDisabled(), true, 'old output stays visible but cannot be approved');
      await button(page, '重试渲染成片').click(); await ready(page);
      assert.deepEqual(await page.evaluate(() => window.jobCalls), [['render']]);
      latestJob = { ...latestJob, status: 'cancelled', error: null, stage: null };
      await setProps(page, { jobs: [{ ...latestJob, progress: 40 }] }); await ready(page);
      await page.getByRole('alert').filter({ hasText: '已取消' }).waitFor();
      current = true; latestJob = { ...latestJob, status: 'completed' };
      await button(page, '刷新制作状态').click(); await ready(page);
      await page.getByRole('textbox', { name: '成片审片记录', exact: true }).fill('   ');
      assert.equal(await button(page, '确认成片交付').isDisabled(), true);
      await page.getByRole('textbox', { name: '成片审片记录', exact: true }).fill('已完整观看，画面与声音正常');
      assert.equal(writes.length, 0);
      await button(page, '确认成片交付').click(); await ready(page);
      assert.deepEqual(writes, [{ stage: 'delivery', revision: 7, note: '已完整观看，画面与声音正常' }]);
      assert.equal(await button(page, '确认成片交付').isDisabled(), true);
      assert.match(await page.locator('.production-review').last().innerText(), /当前成片已确认交付/);
    });

    await t.test('quality changes alone refresh delivery eligibility without changing the project revision or losing drafts', async () => {
      const project = makeProject({ lastOutput: { path: 'C:/输出/quality.mp4', qa: { ok: true } } });
      let reads = 0; let current = true;
      const page = await open(route => {
        reads += 1;
        return route.fulfill({ json: makeBoard(project, { planApproved: true, timelineReady: true, renderCurrent: current,
          stages: [{ id: 'render', label: '渲染与技术质检', status: current ? 'completed' : 'failed', detail: current ? '当前画质成片' : '当前画质与旧成片不同' }] }) });
      });
      await setProps(page, { project, quality: 'draft' }); await ready(page);
      await page.getByRole('textbox', { name: '成片审片记录', exact: true }).fill('已看过该版本');
      assert.equal(await button(page, '确认成片交付').isDisabled(), false);
      const before = reads;
      current = false;
      await setProps(page, { quality: 'production' }); await ready(page);
      assert.equal(reads, before + 1, 'quality refreshes even when revision stays 7');
      assert.equal(await button(page, '确认成片交付').isDisabled(), true);
      await page.getByText('当前画质与旧成片不同', { exact: true }).waitFor();
      await description(page).fill('画质变化也不能丢草稿');
      await setProps(page, { quality: 'draft' }); await ready(page);
      assert.equal(await description(page).inputValue(), '画质变化也不能丢草稿');
    });

    await t.test('failed reads are visible and retryable; job progress refreshes state without losing drafts', async () => {
      const project = makeProject(); let fail = true; let reads = 0;
      const page = await open(route => {
        reads += 1;
        return route.fulfill(fail ? { status: 503, json: { error: '制作服务暂不可用' } } : { json: makeBoard(project) });
      });
      await setProps(page, { project }); await ready(page);
      await page.getByRole('alert').filter({ hasText: '制作状态读取失败' }).waitFor();
      assert.equal(await button(page, '确认分镜方案').isDisabled(), true);
      assert.equal(await page.getByRole('list', { name: '制作阶段', exact: true }).count(), 0);
      fail = false; await button(page, '重试读取制作状态').click(); await ready(page);
      await description(page).fill('状态变化时保留');
      for (const job of [
        { id: 'voice-one', status: 'running', progress: 0, stage: '准备' },
        { id: 'voice-one', status: 'running', progress: 20, stage: '准备' },
        { id: 'voice-one', status: 'running', progress: 20, stage: '合成' },
        { id: 'voice-one', status: 'completed', progress: 100, stage: '完成' },
      ]) {
        const before = reads;
        const refreshed = page.waitForResponse(response => response.request().method() === 'GET'
          && new URL(response.url()).pathname === `/api/projects/${project.id}/production`);
        await setProps(page, { jobs: [job] });
        await refreshed;
        await ready(page);
        assert.ok(reads > before);
      }
      assert.equal(await description(page).inputValue(), '状态变化时保留');
      await setProps(page, { connected: false });
      assert.equal(await description(page).isDisabled(), true);
      await setProps(page, { connected: true }); await ready(page);
      assert.equal(await description(page).inputValue(), '状态变化时保留');
    });

    await t.test('switching projects aborts obsolete reads and suppresses obsolete write callbacks', async () => {
      const first = makeProject();
      const second = makeProject({ id: 'project-two', revision: 2, production: { shots: [{ ...shot, id: 'shot-two', description: '第二项目内容' }] } });
      const readStarted = deferred(); const readRelease = deferred();
      const writeStarted = deferred(); const writeRelease = deferred();
      let holdRead = true;
      const page = await open(async route => {
        const isFirst = route.request().url().includes('/project-one/');
        if (isFirst && route.request().method() === 'GET' && holdRead) { readStarted.resolve(); await readRelease.promise; }
        if (isFirst && route.request().method() === 'POST') { writeStarted.resolve(); await writeRelease.promise; }
        return route.fulfill({ json: makeBoard(isFirst ? { ...first, revision: route.request().method() === 'POST' ? 8 : 7 } : second) });
      });
      await setProps(page, { project: first }); await readStarted.promise;
      await page.getByText('正在读取制作状态…', { exact: true }).waitFor();
      assert.equal(await description(page).isDisabled(), true);
      await setProps(page, { project: second }); await ready(page);
      readRelease.resolve(); holdRead = false;
      assert.equal(await description(page).inputValue(), '第二项目内容');
      await setProps(page, { project: first }); await ready(page);
      await description(page).fill('第一项目未完成保存');
      await button(page, '保存分镜方案').click(); await writeStarted.promise;
      await setProps(page, { project: second }); await ready(page);
      writeRelease.resolve();
      await page.unrouteAll({ behavior: 'wait' });
      assert.equal(await description(page).inputValue(), '第二项目内容');
      assert.deepEqual(await page.evaluate(() => window.projectUpdates), [], 'obsolete saves cannot change the selected project');
    });

    await t.test('real media bindings, empty state and 320/390 layouts stay usable', async () => {
      const project = makeProject({ production: { shots: [{ ...shot, description: '很长的画面说明'.repeat(50) }] } });
      const page = await open(route => route.fulfill({ json: makeBoard(project) }));
      await page.getByText('先创建或选择项目，再开始分镜制作。', { exact: true }).waitFor();
      assert.equal(await page.locator('video').count(), 0);
      await setProps(page, { project }); await ready(page);
      assert.equal(await page.locator('video').count(), 0, 'there is no fabricated output or unbound preview');
      const select = page.getByRole('combobox', { name: '分镜 1 素材', exact: true });
      assert.equal(await select.locator('option').filter({ hasText: '不可选音频' }).count(), 0);
      await select.selectOption('image-one');
      const image = page.getByRole('img', { name: '分镜 1 素材预览', exact: true });
      assert.equal(new URL(await image.getAttribute('src'), origin).searchParams.get('path'), project.assets[0].path);
      assert.equal(await page.getByRole('spinbutton', { name: '分镜 1 素材入点', exact: true }).isDisabled(), true);
      await select.selectOption('video-one');
      assert.equal(new URL(await page.locator('video[aria-label="分镜 1 素材预览"]').getAttribute('src'), origin).searchParams.get('path'), project.assets[1].path);
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 850 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}px board has no horizontal overflow`);
        await button(page, '重载已保存稿').click();
        await page.getByRole('dialog', { name: '重载已保存分镜', exact: true }).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}px confirmation fits`);
        await button(page, '取消').click();
      }
    });

    await t.test('the mounted workflow plans, renders a playable video and records explicit delivery through real HTTP', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'eac-production-board-ui-'));
      const productionRefresh = deferred();
      let holdProductionRefresh = false;
      let engine; let app; let page;
      try {
        engine = await createEngine({ dataDir: directory });
        let project = await engine.handle('project_create', { title: '真实分镜界面联调', width: 160, height: 90, fps: 12 });
        const path = join(directory, 'real-project-image.jpg');
        await writeFile(path, await readFile(new URL('../public/eac-avatar.jpg', import.meta.url)));
        project = await engine.handle('asset_import', { projectId: project.id, path });
        project = await engine.handle('timeline_update', { projectId: project.id, revision: project.revision,
          clips: [{ id: 'existing-cut', assetId: project.assets[0].id, path, kind: 'image', start: 0, duration: 4, sourceIn: 0 }] });
        const originalClips = structuredClone(project.clips);
        app = await startServer({ engine, port: 0 });
        const mainBundle = await build({ entryPoints: [fileURLToPath(new URL('../ui/main.jsx', import.meta.url))],
          bundle: true, write: false, format: 'esm', outfile: 'mounted-workflow.js', logLevel: 'silent', define: { 'process.env.NODE_ENV': '"test"' } });
        page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        page.setDefaultTimeout(10000);
        const errors = [];
        const requests = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('request', request => { if (request.url().includes('/api/')) requests.push(request.url()); });
        await page.route(`${app.url}/**`, async route => {
          const path = new URL(route.request().url()).pathname;
          if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/mounted-workflow.css"><div id="root"></div><script type="module" src="/mounted-workflow.js"></script>' });
          const file = mainBundle.outputFiles.find(file => file.path.endsWith(path.slice(1)));
          if (file) return route.fulfill({ contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript', body: file.text });
          if (holdProductionRefresh && route.request().method() === 'GET'
            && path === `/api/projects/${project.id}/production`) await productionRefresh.promise;
          return route.continue();
        });
        await page.goto(`${app.url}/?view=workflow`, { waitUntil: 'domcontentloaded' });
        const board = page.getByRole('region', { name: '制作看板', exact: true }).filter({ has: page.getByRole('heading', { name: '分镜制作看板', exact: true }) });
        try { await board.getByRole('heading', { name: '分镜制作看板', exact: true }).waitFor(); }
        catch (error) { throw new Error(`${error.message}\nPage errors: ${JSON.stringify(errors)}\nVisible text: ${(await page.locator('body').innerText()).slice(0, 2000)}`); }
        try { await ready(page); }
        catch (error) { throw new Error(`${error.message}\nPage errors: ${JSON.stringify(errors)}\nRequests: ${JSON.stringify(requests)}\nBoard: ${await board.innerText()}`); }
        for (const [name, heading] of [['导入素材', '项目素材'], ['精修时间线', '多轨时间线'], ['查看项目任务', null]]) {
          await button(page, name).click();
          if (heading) await page.getByRole('heading', { name: heading, exact: true }).waitFor();
          else assert.equal(await page.getByRole('tab', { name: /^项目任务/ }).getAttribute('aria-selected'), 'true');
          await page.getByRole('navigation', { name: '工作空间导航', exact: true }).getByRole('button', { name: '制作流程', exact: true }).click();
          await ready(page);
        }
        await board.getByRole('button', { name: '从当前时间线建立分镜', exact: true }).click();
        await button(page, '替换分镜草稿').click();
        assert.equal((await engine.handle('project_get', { projectId: project.id })).production, undefined);
        await description(page).fill('通过原生接口保存的分镜');
        await page.getByRole('combobox', { name: '分镜 1 素材', exact: true }).selectOption(project.assets[0].id);
        await button(page, '保存分镜方案').click(); await ready(page);
        project = await engine.handle('project_get', { projectId: project.id });
        assert.equal(project.production.shots[0].description, '通过原生接口保存的分镜');
        assert.equal(project.production.shots[0].assetId, project.assets[0].id);
        assert.equal(project.production.planApproval, undefined);
        await page.getByRole('textbox', { name: '方案确认说明', exact: true }).fill('用户已逐镜核对');
        await button(page, '确认分镜方案').click(); await ready(page);
        project = await engine.handle('project_get', { projectId: project.id });
        assert.equal(project.production.planApproval.note, '用户已逐镜核对');
        await button(page, '按分镜生成时间线').click();
        holdProductionRefresh = true;
        const refreshing = page.waitForRequest(request => request.method() === 'GET'
          && new URL(request.url()).pathname === `/api/projects/${project.id}/production`);
        await page.getByRole('dialog', { name: '替换已保存时间线', exact: true }).getByRole('button', { name: '按分镜生成时间线', exact: true }).click();
        await refreshing;
        assert.equal(await board.getByRole('button', { name: '渲染成片', exact: true }).isDisabled(), true, 'render waits for the current board read');
        project = await engine.handle('project_get', { projectId: project.id });
        assert.equal(project.clips.length, 1);
        assert.equal(project.clips[0].assetId, project.assets[0].id);
        assert.deepEqual(project.history.at(-1).clips, originalClips);
        assert.equal(project.lastOutput, undefined, 'assembly does not produce a fake output');
        const state = await engine.handle('production_workflow', { projectId: project.id, action: 'get' });
        assert.equal(state.timelineReady, true);
        holdProductionRefresh = false;
        productionRefresh.resolve();
        await board.locator('button:enabled').filter({ hasText: '渲染成片' }).waitFor();
        assert.equal(await board.getByRole('button', { name: '渲染成片', exact: true }).isDisabled(), false);
        await board.getByRole('button', { name: '渲染成片', exact: true }).click();
        const video = board.locator('video[aria-label="最终成片预览"]');
        await video.waitFor({ state: 'visible', timeout: 30000 });
        const playback = await video.evaluate(async element => {
          element.muted = true;
          await element.play();
          element.pause();
          return { duration: element.duration, width: element.videoWidth, height: element.videoHeight };
        });
        assert.ok(playback.duration >= 3.9 && playback.duration <= 4.1, JSON.stringify(playback));
        assert.deepEqual([playback.width, playback.height], [160, 90]);
        assert.ok(await board.getByRole('img', { name: '成片审片图', exact: true }).evaluate(async image => {
          await image.decode();
          return image.naturalWidth;
        }) > 0);
        assert.equal((await engine.handle('production_workflow', { projectId: project.id, action: 'get' })).deliveryApproved, false);
        await board.getByRole('textbox', { name: '成片审片记录', exact: true }).fill('已播放真实视频并核对审片图；静态图片片段符合本次测试计划。');
        await board.locator('button:enabled').filter({ hasText: '确认成片交付' }).waitFor({ timeout: 30000 });
        await board.getByRole('button', { name: '确认成片交付', exact: true }).click();
        await ready(page);
        assert.equal((await engine.handle('production_workflow', { projectId: project.id, action: 'get' })).deliveryApproved, true);
        const artifacts = fileURLToPath(new URL('../artifacts/architecture/openmontage-ui/', import.meta.url));
        await mkdir(artifacts, { recursive: true });
        await page.evaluate(async () => { window.scrollTo(0, 0); await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
        await page.screenshot({ path: join(artifacts, 'production-board-desktop.png'), fullPage: true });
        for (const width of [390, 320]) {
          await page.setViewportSize({ width, height: 850 });
          assert.ok(await board.evaluate(element => element.scrollWidth <= element.clientWidth + 1), `${width}px mounted board has no internal overflow`);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}px workflow has no horizontal overflow`);
          await page.evaluate(() => { window.scrollTo(0, 0); });
          await page.screenshot({ path: join(artifacts, `production-board-${width}.png`), fullPage: true });
        }
        assert.equal(await page.getByRole('region', { name: '制作看板', exact: true }).count(), 1, 'project loading replaces the empty board without leaving duplicate accessible regions');
        assert.deepEqual(errors, []);
      } finally {
        productionRefresh.resolve();
        await page?.close(); await app?.close(); await engine?.close();
        await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    });
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
