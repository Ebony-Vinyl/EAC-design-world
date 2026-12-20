import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { browserLaunchOptions } from '../src/browser.mjs';
import { createEngine } from '../src/engine.mjs';
import { createMotionComposition, createMotionLayer, motionFromHtml, motionToHtml } from '../src/motion-composition.mjs';
import { makeTemplatePackage } from '../src/template-package.mjs';
import { startServer } from '../src/server.mjs';

let directory, engine, app, ui, browser;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'eac-motion-tools-'));
  engine = await createEngine({ dataDir: directory });
  app = await startServer({ engine, port: 0 });
  ui = await createServer({ configFile: false, cacheDir: join(directory, 'vite'), logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, hmr: false, proxy: { '/api': { target: app.url, changeOrigin: true, headers: { origin: app.url } } } },
    optimizeDeps: { entries: ['index.html'] } });
  await ui.listen();
  browser = await chromium.launch(browserLaunchOptions(chromium));
});
after(async () => {
  await browser?.close(); await ui?.close(); await app?.close(); await engine?.close();
  if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const button = (root, name) => root.getByRole('button', { name, exact: true });
const field = (root, name) => root.getByLabel(name, { exact: true });
const waitSaved = (page, revision) => page.waitForFunction(value => document.querySelector('.me-toolbar [role=status]')?.textContent === `v${value}` && document.querySelector('.me-shell')?.ariaBusy === 'false', revision);
const read = async (id, revision) => motionFromHtml((await engine.designStore.readContent(id, revision)).content, { canonical: true });

async function editor(t, layers = []) {
  const project = await engine.handle('design_project_create', { title: t.name, kind: 'motion' });
  const composition = createMotionComposition();
  composition.layers = layers.map((input, i) => ({ ...createMotionLayer(input.type, composition, `layer-${i}`), ...input }));
  const save = (revision, doc) => engine.handle('motion_composition', { action: 'save', projectId: project.id, name: 'sample.html', revision, composition: doc });
  const source = layers.length ? await save(0, composition) : null;
  const page = await browser.newPage({ viewport: { width: 1450, height: 1080 } });
  const errors = [], requests = [];
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url().includes(`/api/design/projects/${project.id}/motion`)) requests.push(request.method() === 'GET' ? new URL(request.url()).search : request.postDataJSON());
  });
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.goto(`${ui.resolvedUrls.local[0]}?view=design&panel=motion&project=${project.id}${source ? `&artifact=${source.id}` : ''}`);
  await field(page, '动效文件名').waitFor();
  return { project, page, source, save, requests, files: field(page, '选择动效文件') };
}

test('three aspect copies use the selected saved revision across concurrent writes, save locks and drafts', async t => {
  const { page, project, source, save, requests, files } = await editor(t, [{ type: 'text', text: 'First' }]);
  assert.deepEqual(requests, ['?revision=1']);
  await field(page, '动效文字').fill('Second');
  await button(page, '合成设置').click();
  const variants = page.getByRole('group', { name: '创建画幅版本' });
  assert.equal(await variants.getByRole('button').count(), 3);
  assert.equal(await button(variants, '竖版').isDisabled(), true);
  await button(page, '保存动效').click(); await waitSaved(page, 2);
  await button(page, '添加矩形').click(); await button(page, '合成设置').click();
  await page.getByText('请先保存当前草稿。', { exact: true }).waitFor();
  assert.equal(await field(page, '恢复动效版本').isDisabled(), true);
  assert.equal(await button(variants, '横版').isDisabled(), true);
  await button(page, '撤销').click(); await waitSaved(page, 2);
  const third = await read(source.id, 2);
  third.layers[0].text = 'A newer revision'; await save(2, third);
  const gate = Promise.withResolvers();
  const path = `**/api/design/projects/${project.id}/motion`;
  await page.route(path, async route => { await gate.promise; await route.continue(); }, { times: 1 });
  try {
    const started = page.waitForRequest(path);
    await button(variants, '竖版').click(); await started;
    for (const control of [files, field(page, '选择动效项目'), button(page, '添加文字'), button(variants, '方版'), field(page, '动效文件名')]) assert.equal(await control.isDisabled(), true);
  } finally { gate.resolve(); }
  for (const [aspect, label, expected] of [['portrait', '竖版', [720, 1280]], ['landscape', '横版', [1280, 720]], ['square', '方版', [1080, 1080]]]) {
    if (aspect !== 'portrait') {
      await files.selectOption(source.id); await waitSaved(page, 2);
      await button(page, '合成设置').click(); await button(variants, label).click();
    }
    await waitSaved(page, 1);
    const copy = await files.inputValue();
    assert.notEqual(copy, source.id);
    const doc = await read(copy, 1);
    assert.deepEqual([doc.width, doc.height], expected);
    assert.equal(doc.layers[0].text, 'Second');
    assert.equal(await field(page, '动效文件名').inputValue(), `sample-${aspect}.html`);
    assert.deepEqual(requests.at(-2), { action: 'aspect_variant', artifactId: source.id, revision: 2, aspect, name: `sample-${aspect}.html` });
    assert.equal(requests.at(-1), '?revision=1');
  }
  assert.equal(requests.filter(request => request === '?revision=2').length, 2);
  assert.equal((await read(source.id)).layers[0].text, 'A newer revision');
});

test('new compositions need a save and a rejected variant releases the lock on the source', async t => {
  const { page, files, project } = await editor(t);
  assert.equal(await page.getByRole('group', { name: '创建画幅版本' }).count(), 0);
  await button(page, '保存动效').click(); await waitSaved(page, 1);
  const id = await files.inputValue();
  await page.route(`**/api/design/projects/${project.id}/motion`, route => route.fulfill({ status: 400, json: { error: '创建画幅失败' } }), { times: 1 });
  await button(page, '方版').click(); await page.getByRole('alert').filter({ hasText: '创建画幅失败' }).waitFor();
  assert.equal(await files.inputValue(), id);
  assert.equal(await button(page, '方版').isEnabled(), true);
  await button(page, '添加矩形').click();
  assert.equal(await page.locator('.me-stage [data-layer-id]').count(), 1);
  assert.equal((await read(id)).layers.length, 0);
});

test('source editor restores selected history through the guarded endpoint and preserves failed restores and drafts', async t => {
  const project = await engine.handle('design_project_create', { title: 'Guarded source restore', kind: 'document' });
  const first = await engine.handle('design_artifact_save', { projectId: project.id, name: 'source.html', content: '<h1>Version one</h1>' });
  await engine.handle('design_artifact_save', { projectId: project.id, name: first.name, content: '<h1>Version two</h1>', revision: first.revision });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.goto(`${ui.resolvedUrls.local[0]}?view=design&panel=source&project=${project.id}&artifact=${first.id}`);
  const content = field(page, '文件内容');
  await content.waitFor();
  await page.locator('.dw-history-row').getByRole('button', { name: /^v1/ }).click();
  await page.waitForFunction(() => document.querySelector('.dw-editor-toolbar .tag')?.textContent?.includes('v1'));
  assert.equal(await content.inputValue(), '<h1>Version one</h1>');
  const restoreButton = button(page, '恢复 v1 为新版本');
  const requestPromise = page.waitForRequest('**/api/design/artifacts/restore');
  await restoreButton.click();
  const request = await requestPromise;
  assert.deepEqual(request.postDataJSON(), { projectId: project.id, artifactId: first.id, revision: 2, historyRevision: 1 });
  await page.waitForFunction(() => document.querySelector('.dw-editor-toolbar .tag')?.textContent?.includes('v3'));
  assert.equal(await content.inputValue(), '<h1>Version one</h1>');
  assert.equal((await engine.designStore.readContent(first.id)).revision, 3);

  await page.locator('.dw-history-row').getByRole('button', { name: /^v2/ }).click();
  await page.waitForFunction(() => document.querySelector('.dw-editor-toolbar .tag')?.textContent?.includes('v2'));
  await page.route('**/api/design/artifacts/restore', route => route.fulfill({ status: 409,
    json: { error: '历史版本媒体缺失，当前版本已保留。', code: 'HISTORY_MEDIA_MISSING', missingMedia: ['asset.png'] } }));
  await button(page, '恢复 v2 为新版本').click();
  await page.getByRole('alert').filter({ hasText: '历史版本媒体缺失' }).waitFor();
  assert.equal((await engine.designStore.readContent(first.id)).revision, 3);
  assert.equal((await engine.designStore.readContent(first.id)).content, '<h1>Version one</h1>');
  assert.equal(await content.inputValue(), '<h1>Version two</h1>');

  await content.fill('<h1>Unsaved draft</h1>');
  assert.equal(await button(page, '恢复 v2 为新版本').isDisabled(), true);
  assert.equal(await content.inputValue(), '<h1>Unsaved draft</h1>');
});

test('charts, annotations and static HTML are editable motion layers with undo history', async t => {
  const { page } = await editor(t, [{ type: 'text', text: 'Opening title' }]);
  const originalCount = await page.locator('.me-layers li').count();
  await button(page, '图表').click();
  await button(page, '生成可编辑图表').click();
  await page.getByRole('dialog', { name: '图表' }).waitFor({ state: 'detached' });
  assert.equal(await page.locator('.me-layers li').count(), originalCount + 10);
  assert.ok(await page.locator('.me-stage [data-layer-id^="chart-bar-"]').count() > 0);
  await button(page, '撤销').click();
  assert.equal(await page.locator('.me-layers li').count(), originalCount);
  await button(page, '图表').click(); await button(page, '生成可编辑图表').click();
  await button(page, '编辑图表数据').click();
  await field(page, '第 1 项数值').fill('91');
  await button(page, '更新图表图层').click();
  await page.getByRole('dialog', { name: '编辑图表' }).waitFor({ state: 'detached' });
  assert.ok(await page.locator('.me-layers').getByText('数值 · 第一项', { exact: true }).count());

  await button(page, '标注').click();
  await button(page, '添加标注图层').click();
  await page.getByRole('dialog', { name: '标注' }).waitFor({ state: 'detached' });
  assert.ok(await page.locator('.me-layers').getByText('标注 · 说明', { exact: true }).count());

  await button(page, 'HTML 图层').click();
  await field(page, 'HTML 源码').fill('<style>.title{color:#ff0000;background-color:#001122;font-size:40px}</style><p class="title">Imported title</p><script>document.body.dataset.bad="1"</script>');
  await button(page, '提取为可编辑图层').click();
  await page.getByRole('dialog', { name: 'HTML 图层' }).waitFor({ state: 'detached' });
  assert.ok(await page.locator('.me-layers').getByText(/HTML ·/).count() > 0);
  assert.equal(await page.locator('.me-stage').getAttribute('data-bad'), null);
  assert.ok(await page.locator('.me-stage').getByText('Imported title', { exact: true }).count());
});

test('selected motion layers save as reusable component files and insert at a fixed revision', async t => {
  const { page, project, source } = await editor(t, [{ type: 'text', text: 'Reusable title' }]);
  await button(page, '组件').click();
  const dialog = page.getByRole('dialog', { name: '组件' });
  await field(dialog, '组件文件名').fill('title-component.html');
  await button(dialog, '保存所选为组件文件').click();
  await page.waitForFunction(() => [...document.querySelector('[aria-label="插入动效组件"]').options].some(option => option.textContent.includes('title-component.html')));
  const component = await engine.designStore.state().projects.find(item => item.id === project.id).artifacts.find(item => item.name === 'title-component.html');
  assert.ok(component);
  await page.waitForFunction(id => [...document.querySelector('[aria-label="插入动效组件"]').options].some(option => option.value === id), component.id);
  await field(dialog, '插入动效组件').selectOption(component.id);
  await page.getByRole('dialog', { name: '组件' }).waitFor({ state: 'detached' });
  assert.equal(await page.locator('.me-layers li').count(), 2);
  assert.equal(await field(page, '动效文字').inputValue(), 'Reusable title');
});

test('native EAC packages are inspected, inserted and exported with an explicit redistribution license', async t => {
  const { page } = await editor(t, [{ type: 'text', text: 'Existing title' }]);
  const composition = createMotionComposition();
  composition.layers.push({ ...createMotionLayer('text', composition, 'packaged-title'), text: 'Portable title' });
  const pkg = makeTemplatePackage({
    profile: 'native', title: 'Portable component', kind: 'motion', entry: 'index.html',
    files: [{ path: 'index.html', encoding: 'base64', content: Buffer.from(motionToHtml(composition)).toString('base64'), role: 'entry',
      license: { name: 'CC0-1.0', redistributable: true } }],
    provenance: { source: 'motion-tools-ui-test' }, composition,
  });

  await button(page, '组件').click();
  let dialog = page.getByRole('dialog', { name: '组件' });
  await field(dialog, '选择 EAC 模板包').setInputFiles({ name: 'portable.eac-template.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(pkg)) });
  await dialog.getByText('Portable component', { exact: true }).waitFor();
  await button(dialog, '插入模板图层').click();
  await page.getByRole('dialog', { name: '组件' }).waitFor({ state: 'detached' });
  assert.equal(await page.locator('.me-layers li').count(), 2);
  assert.equal(await field(page, '动效文字').inputValue(), 'Portable title');

  await button(page, '组件').click(); dialog = page.getByRole('dialog', { name: '组件' });
  await field(dialog, '组件文件名').fill('portable-copy.html');
  await button(dialog, '保存所选为组件文件').click();
  await dialog.locator('.tp-package-export summary').click();
  await page.getByRole('textbox', { name: '许可名称', exact: true }).waitFor();
  await field(page, '许可名称').fill('CC0-1.0');
  await page.getByRole('checkbox', { name: '我有权以该许可分享全部文件', exact: true }).check();
  const exported = page.waitForResponse(response => new URL(response.url()).pathname === '/api/design/template-packages' && response.request().method() === 'POST');
  await button(dialog.locator('.tp-package-export'), '下载 EAC 模板包').click();
  const response = await exported;
  assert.equal(response.status(), 200);
  const exportedPackage = await response.json();
  assert.equal(exportedPackage.profile, 'native');
  assert.equal(exportedPackage.composition.layers.length, 1);
  assert.equal(exportedPackage.composition.layers[0].text, 'Portable title');
  assert.match(exportedPackage.files[0].license.name, /composition: CC0-1\.0$/);

  const reinspection = page.waitForResponse(result => new URL(result.url()).pathname === '/api/design/template-packages' && result.request().method() === 'POST');
  await field(dialog, '选择 EAC 模板包').setInputFiles({ name: 'portable-copy.eac-template.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exportedPackage)) });
  assert.equal((await reinspection).status(), 200);
  await button(dialog, '插入模板图层').click();
  await page.getByRole('dialog', { name: '组件' }).waitFor({ state: 'detached' });
  assert.equal(await page.locator('.me-layers li').count(), 3);
});
