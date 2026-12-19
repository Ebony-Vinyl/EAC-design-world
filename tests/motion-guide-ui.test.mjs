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
import { createMotionGuide, motionGuideView } from '../src/motion-guide.mjs';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';

const fixtureProject = (overrides = {}) => ({ id: 'source-project', title: 'Original source', brief: 'Unconfirmed brief is not brand approval',
  revision: 7, width: 1280, height: 720, fps: 30, assets: [], clips: [], history: [], production: { shots: [
    { id: 'opening', description: 'Original opening', narration: 'Narration script only', duration: 2, assetId: null, sourceIn: 0 },
    { id: 'detail', description: 'Original detail', narration: '', duration: 1, assetId: null, sourceIn: 0 },
  ] }, ...overrides });
const withGuide = (project, notes = {}) => {
  const guide = createMotionGuide(project, { source: 'plan', notes });
  return { ...project, revision: project.revision + 1, motionGuides: [...(project.motionGuides || []), guide] };
};
const dto = (project, guideId) => ({ project: structuredClone(project), ...motionGuideView(project, guideId) });
const deferred = () => { let resolve; const promise = new Promise(accept => { resolve = accept; }); return { promise, resolve }; };
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const panel = page => page.getByRole('region', { name: 'Motion.md 创作指南', exact: true });
const setProps = (page, props) => page.evaluate(patch => window.setGuideProps(patch), props);

async function componentFixture(t) {
  const bundle = await build({
    stdin: { contents: `import React, { useState } from 'react'; import { createRoot } from 'react-dom/client'; import { flushSync } from 'react-dom';
      import './ui/styles.css'; import MotionGuide from './ui/MotionGuide.jsx';
      window.projectUpdates = []; window.createdProjects = []; window.openedProjects = [];
      function Fixture() { const [props, setProps] = useState({ project: null, busy: false, dirty: false, connected: true });
        window.setGuideProps = patch => flushSync(() => setProps(current => ({ ...current, ...patch })));
        return props.project ? <main style={{padding:12,maxWidth:1000,margin:'auto'}}><MotionGuide key={props.project.id} {...props}
          onProject={project => { window.projectUpdates.push(project); setProps(current => ({ ...current, project: current.project?.id === project.id && current.project.revision <= project.revision ? project : current.project })); }}
          onCreated={project => window.createdProjects.push(project)} onOpen={id => window.openedProjects.push(id)} /></main> : null; }
      createRoot(document.getElementById('root')).render(<Fixture />);`, loader: 'jsx', sourcefile: 'motion-guide-fixture.jsx',
      resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
    bundle: true, write: false, outfile: 'fixture.js', logLevel: 'silent', define: { 'process.env.NODE_ENV': '"test"' },
  });
  const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
  const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text;
  const server = createServer((request, response) => {
    if (request.url === '/fixture.js') { response.setHeader('content-type', 'text/javascript'); response.end(js); }
    else if (request.url === '/fixture.css') { response.setHeader('content-type', 'text/css'); response.end(css); }
    else { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script src="/fixture.js"></script>'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch(browserLaunchOptions(chromium));
  const pages = [], holds = [];
  t.after(async () => { for (const hold of holds) hold.resolve(); for (const page of pages) await page.close(); await browser.close(); await new Promise(resolve => server.close(resolve)); });
  return {
    hold() { const hold = deferred(); holds.push(hold); return hold; },
    async open(handler, designs = { projects: [] }) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }); pages.push(page); page.setDefaultTimeout(8000);
      const errors = [];
      page.on('pageerror', failure => errors.push(failure.message));
      await page.route('**/api/projects/**', handler);
      await page.route('**/api/design/state*', route => route.fulfill({ json: designs }));
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await page.waitForFunction(() => typeof window.setGuideProps === 'function');
      t.after(() => assert.deepEqual(errors, []));
      return page;
    },
  };
}
const expand = async page => { await panel(page).locator(':scope > details > summary').click(); await button(panel(page), '保存 Motion.md 指南').waitFor({ state: 'visible' }); };
const ready = async page => { await page.waitForFunction(() => document.querySelector('[aria-label="Motion.md 创作指南"][aria-busy]')?.getAttribute('aria-busy') === 'false'); };
const field = (page, name) => panel(page).getByRole('textbox', { name, exact: true });

test('Motion guide controls protect drafts, fixed versions, request ownership and deliberate opening', { timeout: 90000 }, async t => {
  const fixture = await componentFixture(t);
  await t.test('collapsed panels make no reads; save locks controls, pins references and creates without switching', async () => {
    let project = fixtureProject(), reads = 0;
    const writes = [], hold = fixture.hold(), entered = fixture.hold();
    const page = await fixture.open(async route => {
      const request = route.request();
      if (request.method() === 'GET') { reads++; return route.fulfill({ json: dto(project, new URL(request.url()).searchParams.get('guideId') || undefined) }); }
      const body = request.postDataJSON(); writes.push(body);
      if (body.action === 'save-guide') {
        entered.resolve(); await hold.promise;
        project = withGuide(project, body.notes);
        return route.fulfill({ json: dto(project) });
      }
      return route.fulfill({ json: { project: fixtureProject({ id: 'independent-copy', revision: 1, title: body.title }), sourceProjectId: project.id, guideId: body.guideId } });
    }, { projects: [{ id: 'design-project', title: 'Brand rules', artifacts: [{ id: 'design-doc', name: 'DESIGN.md', kind: 'markdown', revision: 2, revisions: [{ revision: 1 }, { revision: 2 }] }] }] });
    await setProps(page, { project });
    await panel(page).waitFor(); assert.equal(reads, 0, 'collapsed guides do not add startup API reads');
    await expand(page); await ready(page);
    assert.equal(await field(page, 'Brand Kit').inputValue(), '', 'brief does not infer brand information');
    await field(page, 'Brand Kit').fill('<img src=x onerror=evil>|已确认品牌');
    await panel(page).getByLabel('设计文档', { exact: true }).selectOption('design-doc');
    await panel(page).getByLabel('设计文档固定版本', { exact: true }).selectOption('1');
    assert.ok(await page.evaluate(() => sessionStorage.getItem('eac:motion-guide-draft:source-project')));
    await setProps(page, { dirty: true });
    assert.equal(await button(panel(page), '保存 Motion.md 指南').isDisabled(), true);
    await setProps(page, { dirty: false });
    await button(panel(page), '保存 Motion.md 指南').click(); await entered.promise;
    await panel(page).locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
    assert.equal(await field(page, 'Brand Kit').isDisabled(), true);
    assert.equal(await panel(page).getByLabel('指南版本', { exact: true }).isDisabled(), true);
    assert.equal(writes.length, 1);
    hold.resolve(); await ready(page);
    await panel(page).getByRole('link', { name: '下载 Motion.md', exact: true }).waitFor();
    assert.equal(writes[0].revision, 7); assert.equal(writes[0].source, 'plan');
    assert.deepEqual(writes[0].designReference, { artifactId: 'design-doc', revision: 1 });
    assert.equal(await page.evaluate(() => sessionStorage.getItem('eac:motion-guide-draft:source-project')), null);
    const savedId = project.motionGuides[0].id;
    assert.match(await panel(page).getByRole('link', { name: '下载 Motion.md', exact: true }).getAttribute('href'), new RegExp(`guideId=${savedId}&download=1$`));
    await panel(page).getByLabel('新分镜工程名称', { exact: true }).fill('Independent scene plan');
    await button(panel(page), '从指南新建分镜工程').click(); await ready(page);
    assert.equal(writes[1].guideId, savedId); assert.equal(writes[1].revision, 8);
    assert.equal(await page.evaluate(() => window.createdProjects.length), 1);
    assert.deepEqual(await page.evaluate(() => window.openedProjects), []);
    await field(page, '声音提示').fill('unsaved notes');
    assert.equal(await button(panel(page), '打开新分镜工程').isDisabled(), true);
    await button(panel(page), '重载所选指南备注').click();
    await button(panel(page), '保留当前备注').click(); assert.equal(await field(page, '声音提示').inputValue(), 'unsaved notes');
    await button(panel(page), '重载所选指南备注').click(); await button(panel(page), '丢弃草稿并重载备注').click();
    await setProps(page, { dirty: true }); assert.equal(await button(panel(page), '打开新分镜工程').isDisabled(), true);
    await setProps(page, { dirty: false }); await button(panel(page), '打开新分镜工程').click();
    assert.deepEqual(await page.evaluate(() => window.openedProjects), ['independent-copy']);
    assert.equal(await page.evaluate(() => window.projectUpdates.length), 1, 'only guide save updates the source; reuse does not replace it');
  });

  await t.test('history, refresh and higher revisions never replace notes; conflicts retain their original base and remount draft', async () => {
    let project = withGuide(fixtureProject(), { brandKit: 'first saved brand' });
    const oldId = project.motionGuides[0].id;
    project = withGuide(project, { brandKit: 'latest saved brand' });
    const writes = [];
    const page = await fixture.open(route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: dto(project, new URL(route.request().url()).searchParams.get('guideId') || undefined) });
      writes.push(route.request().postDataJSON()); return route.fulfill({ status: 409, json: { error: '修订冲突，请核对来源' } });
    });
    await setProps(page, { project }); await expand(page); await ready(page);
    await field(page, 'Brand Kit').fill('local notes must survive');
    await panel(page).getByLabel('指南版本', { exact: true }).selectOption(oldId); await ready(page);
    assert.equal(await field(page, 'Brand Kit').inputValue(), 'local notes must survive');
    await button(panel(page), '刷新指南').click(); await ready(page);
    assert.equal(await field(page, 'Brand Kit').inputValue(), 'local notes must survive');
    project = { ...project, revision: project.revision + 1 };
    await setProps(page, { project }); await ready(page);
    await button(panel(page), '保存 Motion.md 指南').click(); await ready(page);
    await panel(page).getByRole('alert').filter({ hasText: '修订冲突' }).waitFor();
    assert.equal(writes[0].revision, 9); assert.equal(writes[0].notes.brandKit, 'local notes must survive');
    await setProps(page, { project: fixtureProject({ id: 'other-project', title: 'Other source' }) });
    await panel(page).waitFor();
    await setProps(page, { project }); await expand(page); await ready(page);
    assert.equal(await field(page, 'Brand Kit').inputValue(), 'local notes must survive');
    await button(panel(page), '重载所选指南备注').click(); await button(panel(page), '丢弃草稿并重载备注').click();
    assert.equal(await field(page, 'Brand Kit').inputValue(), 'latest saved brand');
    assert.deepEqual(await page.evaluate(() => window.projectUpdates), []);
  });

  await t.test('late reads and writes cannot update the next selected project', async () => {
    let project = fixtureProject();
    const heldRead = fixture.hold(), readEntered = fixture.hold(), heldWrite = fixture.hold(), writeEntered = fixture.hold();
    const page = await fixture.open(async route => {
      const id = new URL(route.request().url()).pathname.split('/')[3];
      if (id === 'source-project' && route.request().method() === 'GET') { readEntered.resolve(); await heldRead.promise; return route.fulfill({ json: dto(project) }).catch(() => {}); }
      if (route.request().method() === 'GET') return route.fulfill({ json: dto(fixtureProject({ id })) });
      writeEntered.resolve(); await heldWrite.promise;
      return route.fulfill({ json: dto(withGuide(fixtureProject({ id }), { brandKit: 'old delayed save' })) }).catch(() => {});
    });
    await setProps(page, { project }); await expand(page); await readEntered.promise;
    await setProps(page, { project: fixtureProject({ id: 'next-project' }) }); await expand(page); await ready(page);
    heldRead.resolve();
    assert.equal(await field(page, 'Brand Kit').inputValue(), '');
    await field(page, 'Brand Kit').fill('new draft'); await button(panel(page), '保存 Motion.md 指南').click(); await writeEntered.promise;
    await setProps(page, { project: fixtureProject({ id: 'third-project' }) }); await expand(page); await ready(page);
    heldWrite.resolve();
    await button(panel(page), '刷新指南').click(); await ready(page);
    assert.deepEqual(await page.evaluate(() => window.projectUpdates), []);
    assert.equal(await field(page, 'Brand Kit').inputValue(), '');
  });
  await t.test('a slow save never lowers a newer revision in the same source project', async () => {
    let project = fixtureProject();
    const hold = fixture.hold(), entered = fixture.hold();
    const saved = withGuide(project, { brandKit: 'saved at old revision' });
    const page = await fixture.open(async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: dto(project) });
      entered.resolve(); await hold.promise; return route.fulfill({ json: dto(saved) });
    });
    await setProps(page, { project }); await expand(page); await ready(page);
    await field(page, 'Brand Kit').fill('draft preserved during later source update');
    await button(panel(page), '保存 Motion.md 指南').click(); await entered.promise;
    project = { ...saved, revision: saved.revision + 1 };
    await setProps(page, { project }); hold.resolve();
    await panel(page).getByRole('status').filter({ hasText: '项目随后又有更新' }).waitFor(); await ready(page);
    assert.equal(await field(page, 'Brand Kit').inputValue(), 'draft preserved during later source update');
    assert.deepEqual(await page.evaluate(() => window.projectUpdates), []);
    assert.ok(await page.evaluate(() => sessionStorage.getItem('eac:motion-guide-draft:source-project')));
  });

  await t.test('session reload restores the original revision draft and disconnection disables writes', async () => {
    let project = fixtureProject(), unavailable = false;
    const writes = [];
    const page = await fixture.open(route => {
      if (unavailable) return route.abort('internetdisconnected');
      if (route.request().method() === 'GET') return route.fulfill({ json: dto(project) });
      writes.push(route.request().postDataJSON()); return route.fulfill({ status: 503, json: { error: '保存暂不可用' } });
    });
    await setProps(page, { project }); await expand(page); await ready(page);
    await field(page, 'Brand Kit').fill('retained after page reload');
    await page.reload(); await page.waitForFunction(() => typeof window.setGuideProps === 'function');
    project = { ...project, revision: 8 };
    await setProps(page, { project }); await expand(page); await ready(page);
    assert.equal(await field(page, 'Brand Kit').inputValue(), 'retained after page reload');
    await setProps(page, { connected: false });
    assert.equal(await button(panel(page), '保存 Motion.md 指南').isDisabled(), true);
    await setProps(page, { connected: true }); await ready(page);
    await button(panel(page), '保存 Motion.md 指南').click();
    await panel(page).getByRole('alert').filter({ hasText: '保存暂不可用' }).waitFor(); await ready(page);
    assert.equal(writes[0].revision, 7);
    assert.equal(await field(page, 'Brand Kit').inputValue(), 'retained after page reload');
    unavailable = true; await button(panel(page), '刷新指南').click();
    await panel(page).getByRole('alert').filter({ hasText: /连接中断或请求超时/ }).filter({ hasText: /可点击“刷新指南”重试；未保存内容仍保留/ }).waitFor(); await ready(page);
    assert.equal(await field(page, 'Brand Kit').inputValue(), 'retained after page reload');
    assert.equal(await button(panel(page), '保存 Motion.md 指南').isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => window.projectUpdates), []);
  });
});

test('Built video workspace downloads pinned Motion.md, guards real timeline drafts and opens an independent editable plan', { timeout: 90000 }, async t => {
  const fixtureParent = join(tmpdir(), 'opencode'); await mkdir(fixtureParent, { recursive: true });
  const directory = await mkdtemp(join(fixtureParent, 'eac-guide-ui-'));
  const evidence = process.env.EAC_GUIDE_EVIDENCE;
  const engine = await createEngine({ dataDir: join(directory, 'data') });
  let app, browser, page, passed = false;
  t.after(async () => {
    if (page) {
      if (!passed) await page.screenshot({ path: join(directory, 'failure.png') }).catch(error => console.error(error.message));
      await page.context().tracing.stop({ path: join(directory, 'trace.zip') }).catch(error => console.error(error.message));
    }
    await browser?.close(); await app?.close(); await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true }); else console.error(`Retained guide UI fixture: ${directory}`);
  });
  let project = await engine.handle('project_create', { title: 'Guide UI original', brief: 'Explicitly authored UI fixture', width: 320, height: 180, fps: 24 });
  const sourceImage = join(directory, 'independent-source.bmp');
  const { spawnSync } = await import('node:child_process');
  const generated = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=steelblue:s=320x180', '-frames:v', '1', '-y', sourceImage], { windowsHide: true });
  assert.equal(generated.status, 0, generated.stderr?.toString());
  project = await engine.handle('asset_import', { projectId: project.id, path: sourceImage });
  project = await engine.handle('timeline_update', { projectId: project.id, revision: project.revision, clips: [{ id: 'real-still', assetId: project.assets[0].id, start: 0, duration: 2, track: 0 }] });
  project = (await engine.handle('production_workflow', { projectId: project.id, action: 'save-plan', revision: project.revision, shots: fixtureProject().production.shots })).project;
  const design = await engine.handle('design_project_create', { title: 'Explicit brand rules', kind: 'document' });
  const document = await engine.handle('design_artifact_save', { projectId: design.id, name: 'DESIGN.md', content: '# Original palette\nOnly user supplied rules.' });
  const original = structuredClone(project), errors = [], writes = [];
  app = await startServer({ engine, port: 0 });
  browser = await chromium.launch(browserLaunchOptions(chromium));
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(12000);
  await page.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/')) writes.push({ path: new URL(request.url()).pathname, method: request.method(), body: request.postData() }); });
  await page.goto(`${app.url}/?view=design&panel=video`);
  await page.getByLabel('选择剪辑项目', { exact: true }).selectOption(project.id);
  await expand(page); await ready(page);
  const desktopGuideLayout = await panel(page).evaluate(element => ({
    guide: Math.round(element.getBoundingClientRect().width),
    workspace: Math.round(element.closest('.video-workspace').getBoundingClientRect().width),
  }));
  assert.equal(desktopGuideLayout.guide, desktopGuideLayout.workspace, 'desktop guides use the full video workspace width');
  await field(page, '转场提示').fill('用户提出的转场要求，尚未执行');
  await field(page, 'Brand Kit').fill('原创品牌 | 蓝色 <script>无执行</script>');
  await panel(page).getByLabel('设计文档', { exact: true }).selectOption(document.id);
  await panel(page).getByLabel('设计文档固定版本', { exact: true }).selectOption('1');
  await button(panel(page), '保存 Motion.md 指南').click();
  await panel(page).getByRole('link', { name: '下载 Motion.md', exact: true }).waitFor(); await ready(page);
  project = await engine.handle('project_get', { projectId: project.id });
  const savedId = project.motionGuides[0].id;
  const sourceAfterSave = structuredClone(project);
  assert.deepEqual(project.production, original.production); assert.deepEqual(project.clips, original.clips); assert.deepEqual(project.assets, original.assets);
  assert.equal(project.motionGuides[0].designReference.sha256.length, 64);
  const attachment = page.waitForEvent('download'); await panel(page).getByRole('link', { name: '下载 Motion.md', exact: true }).click();
  const download = await attachment; assert.equal(download.suggestedFilename(), 'Motion.md');
  const downloadFile = join(directory, 'Motion.md'); await download.saveAs(downloadFile);
  const expected = (await engine.handle('production_workflow', { projectId: project.id, action: 'get-guide', guideId: savedId })).markdown;
  assert.equal(await readFile(downloadFile, 'utf8'), expected);
  assert.doesNotMatch(expected, /<script>|independent-source\.bmp.*[A-Z]:/);
  await panel(page).getByText('查看 Motion.md 原文', { exact: true }).click();
  assert.equal(await panel(page).getByLabel('Motion.md 原始文本', { exact: true }).textContent(), expected);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 850 });
    assert.ok(await panel(page).evaluate(element => element.scrollWidth <= element.clientWidth + 1), `${width}px guide has no overflow`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}px page has no overflow`);
    if (evidence) { await mkdir(evidence, { recursive: true }); await page.screenshot({ path: join(evidence, `motion-guide-${width}.png`) }); }
  }
  const timeline = page.locator('.timeline-editor');
  const clipStart = timeline.getByRole('spinbutton', { name: '片段 1 开始 / 秒', exact: true });
  await clipStart.fill('0.5');
  assert.equal(await button(panel(page), '保存 Motion.md 指南').isDisabled(), true);
  assert.equal(await button(panel(page), '从指南新建分镜工程').isDisabled(), true);
  assert.deepEqual((await engine.handle('project_get', { projectId: project.id })).clips, original.clips);
  await timeline.getByRole('button', { name: '保存编排', exact: true }).click();
  await timeline.getByText(/已保存 · 修订/).waitFor(); await ready(page);
  await button(panel(page), '刷新指南').click(); await ready(page);
  await panel(page).getByLabel('新分镜工程名称', { exact: true }).fill('独立复用分镜');
  await button(panel(page), '从指南新建分镜工程').click();
  await button(panel(page), '打开新分镜工程').waitFor(); await ready(page);
  const all = (await engine.state({ includeTemplates: false })).projects;
  const copy = all.find(item => item.id !== project.id); assert.ok(copy);
  assert.equal(await page.getByLabel('选择剪辑项目', { exact: true }).inputValue(), project.id, 'copy creation leaves source selected');
  assert.deepEqual(copy.assets, []); assert.deepEqual(copy.clips, []); assert.equal(copy.production.shots.length, 2);
  assert.equal(copy.production.planApproval, undefined);
  const beforeOpen = await engine.handle('project_get', { projectId: project.id });
  await button(panel(page), '打开新分镜工程').click(); await page.waitForURL(`**/?view=workflow&projectId=${copy.id}`);
  const board = page.getByRole('region', { name: '制作看板', exact: true });
  await board.getByRole('textbox', { name: '分镜 1 画面说明', exact: true }).waitFor();
  assert.equal(await board.getByRole('textbox', { name: '分镜 1 画面说明', exact: true }).inputValue(), original.production.shots[0].description);
  await board.getByRole('textbox', { name: '分镜 1 画面说明', exact: true }).fill('副本独立修改');
  await board.getByRole('button', { name: '保存分镜方案', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="制作看板"]')?.textContent.includes('已保存修订 r2'));
  assert.deepEqual(await engine.handle('project_get', { projectId: project.id }), beforeOpen);
  assert.equal((await engine.handle('project_get', { projectId: copy.id })).production.shots[0].description, '副本独立修改');
  assert.equal(sourceAfterSave.motionGuides[0].sha256, beforeOpen.motionGuides[0].sha256);
  assert.deepEqual(errors, []);
  if (evidence) {
    await writeFile(join(evidence, 'Motion.md'), expected, 'utf8');
    await writeFile(join(evidence, 'motion-guide-ui-receipt.json'), JSON.stringify({ at: new Date().toISOString(), browser: browser.version(),
      sourceId: project.id, guideId: savedId, copyId: copy.id, fixedDownload: true, parentDraftGuard: true,
      sourcePreserved: true, independentPlanEditable: true, writes, errors }, null, 2));
  }
  passed = true;
});
