import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { browserLaunchOptions } from '../src/browser.mjs';
import { createMotionComposition, createMotionLayer, motionToHtml } from '../src/motion-composition.mjs';
import { makeTemplatePackage } from '../src/template-package.mjs';
import { probeMedia } from '../src/media/index.mjs';

const fixtureRoot = process.env.EAC_TEMPLATE_TMP || join(tmpdir(), 'opencode', 'eac-template-workflow-ui');
const evidenceRoot = process.env.EAC_TEMPLATE_EVIDENCE || join(tmpdir(), 'opencode', 'eac-template-workflow-ui-evidence');
const license = { name: 'CC0-1.0', author: 'EAC UI fixture', redistributable: true };
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialog = page => page.getByRole('dialog');
const closed = page => dialog(page).waitFor({ state: 'detached' });
const closeDialog = async page => { await button(dialog(page), '关闭').click(); await closed(page); };
const copyForm = page => page.getByRole('region', { name: '创建独立副本', exact: true });
const input = (scope, name) => scope.getByRole('textbox', { name, exact: true });
const contentField = page => input(page, '文件内容');
const savedDetail = async page => {
  await button(page, '复用 / 分享已保存版本').click();
  await dialog(page).getByRole('heading', { name: '制作指南', exact: true }).waitFor();
};
const exportSection = page => dialog(page).locator('.tp-package-export');
const expandExport = page => exportSection(page).locator('summary').click();
const inspect = async (page, pkg) => {
  await input(dialog(page), '模板包 JSON').fill(JSON.stringify(pkg));
  await button(dialog(page), '检查 EAC 模板包').click();
  await dialog(page).getByRole('heading', { name: '包文件清单', exact: true }).waitFor();
};
const noOverflow = async page => {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'workspace must fit the viewport');
  assert.ok(await dialog(page).evaluate(element => element.scrollWidth <= element.clientWidth + 1));
};

async function withFixture(name, run) {
  await mkdir(fixtureRoot, { recursive: true });
  await mkdir(evidenceRoot, { recursive: true });
  const directory = await mkdtemp(join(fixtureRoot, `ui-${name}-`));
  const evidenceName = basename(directory);
  const engine = await createEngine({ dataDir: join(directory, 'data') });
  const app = await startServer({ engine, port: 0 });
  let browser, page, passed = false;
  const calls = [], errors = [], holds = [], resources = [], consoleMessages = [];
  try {
    browser = await chromium.launch({ ...browserLaunchOptions(chromium), downloadsPath: join(directory, 'downloads') });
    page = await browser.newPage({ viewport: { width: 1360, height: 1000 }, acceptDownloads: true });
    page.setDefaultTimeout(12000);
    await page.addInitScript(() => {
      window.workflowBlobTypes = [];
      const createObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = blob => { window.workflowBlobTypes.push(blob.type); return createObjectURL(blob); };
    });
    page.on('pageerror', error => errors.push({ message: error.message, stack: error.stack }));
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) consoleMessages.push(message.text()); });
    page.on('response', response => { if (new URL(response.url()).pathname.startsWith('/design-preview/')) resources.push({ url: response.url(), status: response.status(), headers: response.headers() }); });
    page.on('requestfailed', request => { if (new URL(request.url()).pathname.startsWith('/design-preview/')) resources.push({ url: request.url(), failure: request.failure()?.errorText }); });
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname.startsWith('/api/')) calls.push({ path: url.pathname, method: request.method(), body: request.postDataJSON() });
    });
    await page.route('**/api/library', route => route.fulfill({ json: { templates: [{
      id: 'missing-ui-catalog-fixture', name: 'Searchable fixture', kind: 'motion', source: 'fixture-library',
      description: 'Metadata for browser search only', category: 'Launch', tags: ['kinetic'], brand: { name: 'Acme' },
      recommendedUse: 'Product reveal', use: 'Presentation', aspect: '9:16', width: 1080, height: 1920, format: 'HTML',
    }], designSystems: [] } }));
    const fixture = {
      engine, app, page, directory, calls,
      hold: () => { const hold = Promise.withResolvers(); holds.push(hold); return hold; },
      open: query => page.goto(`${app.url}/?view=design&sessionId=template-workflow-ui&${query || ''}`),
      holdCopies: async () => {
        const hold = Promise.withResolvers(); holds.push(hold);
        await page.route('**/api/design/template-copies', async route => { await hold.promise; await route.continue(); });
        return hold;
      },
      screenshot: label => page.screenshot({ path: join(evidenceRoot, `${evidenceName}-${label}.png`), fullPage: true }),
      download: async () => {
        const pending = page.waitForEvent('download');
        await button(exportSection(page), '下载 EAC 模板包').click();
        const download = await pending;
        assert.match(download.suggestedFilename(), /\.eac-template\.json$/);
        assert.equal(await page.evaluate(() => window.workflowBlobTypes.at(-1)), 'application/json');
        const file = join(directory, download.suggestedFilename());
        await download.saveAs(file);
        return JSON.parse(await readFile(file, 'utf8'));
      },
    };
    await run(fixture);
    assert.deepEqual(errors, []);
    passed = true;
  } finally {
    for (const hold of holds) hold.resolve();
    if (!passed && page) await page.screenshot({ path: join(evidenceRoot, `${evidenceName}-failure.png`), fullPage: true }).catch(() => {});
    const frames = page ? await page.locator('iframe').evaluateAll(elements => elements.map(element => ({ src: element.src, srcdoc: element.getAttribute('srcdoc') }))).catch(() => []) : [];
    await writeFile(join(evidenceRoot, `${evidenceName}-requests.json`), JSON.stringify({ passed, directory, calls, errors, resources, consoleMessages, frames }, null, 2));
    await browser?.close(); await app.close(); await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    else console.error(`Retained failed template UI fixture: ${directory}`);
  }
}

test('template detail shows a failed fetch and permits retry without an unhandled page error or writes', { timeout: 45000 }, () => withFixture('detail-network-error', async fixture => {
  const { page, calls, engine } = fixture;
  const before = engine.designStore.snapshot();
  await fixture.open();
  const detailRoute = '**/api/tools/template_detail';
  await page.route(detailRoute, route => route.abort('failed'));
  await page.locator('.dw-template-card').first().getByRole('button', { name: /查看.*详情/ }).click();
  await dialog(page).getByRole('alert').filter({ hasText: '连接中断或请求超时' }).waitFor();
  await page.unroute(detailRoute);
  await page.route(detailRoute, route => route.fulfill({ json: {
    template: { id: 'missing-ui-catalog-fixture', name: 'Searchable fixture' },
    guides: [{ title: 'Network retry guide', text: 'Actual retry fixture content' }],
    prompts: [], dependencies: [], capabilities: {},
  } }));
  await button(dialog(page), '重试详情').click();
  await dialog(page).getByText('Actual retry fixture content', { exact: true }).waitFor();
  assert.equal(await dialog(page).getByRole('alert').count(), 0);
  assert.deepEqual(engine.designStore.snapshot(), before);
  assert.equal(calls.filter(call => call.path === '/api/tools/template_detail').length, 2);
  assert.equal(calls.filter(call => call.method !== 'GET' && call.path !== '/api/tools/template_detail').length, 0);
  await closeDialog(page);
}));

test('saved-version detail, licensing, download and explicit atomic copy preserve original history and unsaved drafts', { timeout: 90000 }, () => withFixture('saved-copy', async fixture => {
  const { engine, page, calls } = fixture;
  const project = await engine.handle('design_project_create', { title: 'Original motion source', kind: 'motion', sessionId: 'template-workflow-ui' });
  const original = '<!doctype html><html><body><h1>Saved first version</h1></body></html>';
  const first = await engine.handle('design_artifact_save', { projectId: project.id, name: 'original.html', content: original });
  const latest = await engine.handle('design_artifact_save', { projectId: project.id, name: first.name, content: '<!doctype html><html><body><h1>Saved second version</h1></body></html>', revision: 1 });
  const before = engine.designStore.snapshot();
  await fixture.open(`panel=source&project=${project.id}&artifact=${first.id}`);
  await contentField(page).waitFor();
  await page.locator('.dw-history-row').getByRole('button', { name: /^v1/ }).click();
  await page.waitForFunction(expected => document.querySelector('[aria-label="文件内容"]')?.value === expected, original);
  const draft = `${original}\n<p>Unpublished draft</p>`;
  await contentField(page).fill(draft);
  await input(page, '文件名').fill('unsaved-name.html');
  const draftKey = `eac:draft:${project.id}:${first.id}`;
  await page.waitForFunction(key => JSON.parse(sessionStorage.getItem(key) || 'null')?.name === 'unsaved-name.html', draftKey);
  const storedDraft = await page.evaluate(key => sessionStorage.getItem(key), draftKey);
  await button(page, '导入 EAC 模板包').click();
  await inspect(page, sourcePackage());
  assert.deepEqual(engine.designStore.snapshot(), before, 'inspection preserves the selected source project');
  await closeDialog(page);
  assert.equal(await contentField(page).inputValue(), draft);
  assert.equal(await input(page, '文件名').inputValue(), 'unsaved-name.html');
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), draftKey), storedDraft);
  await savedDetail(page);
  await dialog(page).getByText(`成品 ID：${first.id} · 修订 v1。复用与下载仅使用此版本，未保存草稿保留在编辑器。`, { exact: true }).waitFor();
  await dialog(page).getByText('此来源未提供复现提示词。', { exact: true }).waitFor();
  assert.deepEqual(engine.designStore.snapshot(), before, 'detail is read-only');
  await expandExport(page);
  assert.equal(await button(exportSection(page), '下载 EAC 模板包').isDisabled(), true);
  assert.equal(await input(exportSection(page), '许可名称').inputValue(), '');
  await input(exportSection(page), '许可名称').fill('CC0-1.0');
  assert.equal(await button(exportSection(page), '下载 EAC 模板包').isDisabled(), true);
  await exportSection(page).getByRole('checkbox', { name: '我有权以该许可分享全部文件', exact: true }).check();
  const downloaded = await fixture.download();
  assert.equal(downloaded.schema, 'eac-template-package/v1');
  assert.equal(downloaded.files.find(file => file.role === 'entry').content, original);
  assert.ok(downloaded.files.every(file => file.license.name === 'CC0-1.0' && file.license.redistributable));
  const exported = calls.find(call => call.path === '/api/design/template-packages' && call.body?.action === 'export');
  assert.equal(exported.body.source.revision, 1);
  assert.deepEqual(exported.body.license, { name: 'CC0-1.0', redistributable: true });
  assert.deepEqual(engine.designStore.snapshot(), before, 'download does not create or save');
  await button(dialog(page), '创建独立副本').click();
  const form = copyForm(page);
  assert.equal(await form.getByRole('radio', { name: '原生动效', exact: true }).isDisabled(), true);
  await form.getByRole('radio', { name: '源码编辑', exact: true }).check();
  await input(form, '副本名称').fill('Independent source');
  const hold = await fixture.holdCopies();
  const copyRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/design/template-copies');
  await button(form, '创建独立副本').click(); await copyRequest;
  await form.locator('form').evaluate(element => { element.requestSubmit(); element.requestSubmit(); });
  assert.equal(await input(form, '副本名称').isDisabled(), true);
  assert.equal(calls.filter(call => call.path === '/api/design/template-copies').length, 1);
  assert.deepEqual(engine.designStore.snapshot(), before, 'held request cannot publish a partial empty project');
  hold.resolve();
  await button(form, '打开副本').waitFor();
  const copied = engine.designStore.snapshot().projects.find(item => item.id !== project.id);
  assert.ok(copied && copied.id !== project.id);
  assert.equal(copied.editor, 'source');
  assert.notEqual(copied.artifacts[0].id, first.id);
  assert.equal(copied.artifacts[0].revision, 1);
  assert.equal(copied.artifacts[0].revisions.length, 1);
  assert.equal(await contentField(page).inputValue(), draft);
  assert.equal(await input(page, '文件名').inputValue(), 'unsaved-name.html');
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), draftKey), storedDraft);
  assert.deepEqual(engine.designStore.snapshot().projects.find(item => item.id === project.id), before.projects[0]);
  assert.deepEqual(calls.filter(call => call.path === '/api/design/projects' || call.path === '/api/design/artifacts'), [], 'copy uses one server operation');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 880 });
    await noOverflow(page); await fixture.screenshot(String(width));
  }
  await button(form, '打开副本').click(); await closed(page);
  await page.waitForFunction(expected => document.querySelector('[aria-label="文件内容"]')?.value === expected, original);
  assert.equal(await page.locator('.me-shell').count(), 0, 'source motion never enters native editor');
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), draftKey), storedDraft);
  await page.getByRole('tab', { name: /^我的作品/ }).click();
  const originalCard = page.locator('.dw-project-card').filter({ has: page.getByRole('heading', { name: project.title, exact: true }) });
  await button(originalCard, '源码 / 复用').click();
  await page.waitForFunction(expected => document.querySelector('[aria-label="文件内容"]')?.value === expected, draft);
  assert.equal(await input(page, '文件名').inputValue(), 'unsaved-name.html');
  assert.equal((await engine.designStore.readContent(first.id)).revision, latest.revision);
}));

const sourcePackage = () => makeTemplatePackage({
  title: 'Nested EAC source fixture', kind: 'motion', profile: 'source', entry: 'pages/index.html', provenance: { fixture: 'original UI test content' },
  guides: [{ title: 'Making guide', text: '# SKILL guide\nUse the saved layout and preserve the image.' }],
  prompts: [{ title: 'Reproduction prompt', text: 'An original blue title above a single red dot.' }],
  files: [
    { path: 'pages/index.html', role: 'entry', encoding: 'utf8', license, content: '<!doctype html><html><head><link rel="stylesheet" href="../style.css"></head><body><h1 id="title">Nested saved content</h1><img id="dot" src="../dot.png"><script src="../boot.js"></script></body></html>' },
    { path: 'style.css', role: 'asset', encoding: 'utf8', license, content: 'body{margin:0;background:#fff}h1{color:rgb(17,34,170)}' },
    { path: 'boot.js', role: 'asset', encoding: 'utf8', license, content: 'document.body.dataset.boot="source-fixture";' },
    { path: 'dot.png', role: 'asset', encoding: 'base64', license, content: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' },
    { path: 'docs/SKILL.md', role: 'guide', encoding: 'utf8', license, content: '# SKILL guide\nUse the saved layout and preserve the image.' },
    { path: 'notes/prompt.json', role: 'prompt', encoding: 'utf8', license, content: '{"prompt":"An original blue title above a single red dot."}' },
  ],
});

test('package inspect and errors are read-only; nested source assets, revision scopes and imported licenses survive reuse', { timeout: 90000 }, () => withFixture('package-source', async fixture => {
  const { engine, page, calls } = fixture;
  const source = sourcePackage();
  const before = engine.designStore.snapshot();
  await fixture.open();
  await button(page, '导入 EAC 模板包').click();
  const oversized = join(fixture.directory, 'oversized.eac-template.json');
  await writeFile(oversized, Buffer.alloc(6 * 1024 * 1024 + 1, 32));
  await dialog(page).getByLabel('EAC 模板包文件', { exact: true }).setInputFiles(oversized);
  await dialog(page).getByRole('alert').filter({ hasText: '超过 6 MiB' }).waitFor();
  assert.equal(calls.filter(call => call.body?.action === 'inspect').length, 0);
  await inspect(page, source);
  assert.deepEqual(engine.designStore.snapshot(), before);
  const inspection = dialog(page).locator('.tp-package-inspection');
  assert.equal(await inspection.locator('tbody tr').count(), source.files.length);
  assert.equal(await inspection.getByRole('region', { name: '制作指南', exact: true }).locator('pre').innerText(), source.guides[0].text);
  assert.equal(await inspection.getByRole('region', { name: '复现提示词', exact: true }).locator('pre').innerText(), source.prompts[0].text);
  assert.equal(await copyForm(page).getByRole('radio', { name: '原生动效', exact: true }).isDisabled(), true);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 880 }); await noOverflow(page); await fixture.screenshot(`inspect-${width}`);
  }
  const invalid = structuredClone(source); invalid.files[0].sha256 = '0'.repeat(64);
  await input(dialog(page), '模板包 JSON').fill(JSON.stringify(invalid));
  await button(dialog(page), '检查 EAC 模板包').click();
  await dialog(page).getByRole('alert').filter({ hasText: /sha256/i }).waitFor();
  assert.equal(await inspection.count(), 0);
  assert.deepEqual(engine.designStore.snapshot(), before);
  await inspect(page, source);
  await copyForm(page).getByRole('radio', { name: '源码编辑', exact: true }).check();
  await input(copyForm(page), '副本名称').fill('Nested source copy');
  await button(copyForm(page), '创建独立副本').click();
  await button(copyForm(page), '打开副本').waitFor();
  assert.equal(engine.designStore.snapshot().projects.length, 1);
  assert.equal(await page.locator('.dw-editor').count(), 0, 'creation keeps the library selected');
  const copy = engine.designStore.snapshot().projects[0];
  const artifactId = copy.artifacts[0].id;
  assert.equal(copy.editor, 'source');
  await button(copyForm(page), '打开副本').click(); await closed(page);
  await page.getByRole('tab', { name: '预览作品', exact: true }).click();
  const preview = page.frameLocator('.dw-editor-preview iframe');
  await preview.locator('body[data-boot="source-fixture"]').waitFor();
  assert.equal(await preview.locator('#title').evaluate(element => getComputedStyle(element).color), 'rgb(17, 34, 170)');
  await preview.locator('#dot').evaluate(image => image.decode());
  assert.equal(await preview.locator('#dot').evaluate(image => image.complete && image.naturalWidth === 1), true);
  const expectedRoot = `${fixture.app.url}/design-preview/${artifactId}/1/`;
  const srcDoc = await page.locator('.dw-editor-preview iframe').getAttribute('srcdoc');
  assert.match(srcDoc, new RegExp(`<base href="${expectedRoot}pages/">`));
  assert.ok(srcDoc.includes(`script-src 'unsafe-inline' ${expectedRoot}`));
  const saved = await engine.designStore.readContent(artifactId, 1);
  assert.equal(saved.content, source.files[0].content, 'base and CSP never modify persisted HTML');
  assert.ok(!saved.content.includes('<base'));
  await page.getByRole('tab', { name: '编辑内容', exact: true }).click();
  await contentField(page).fill(saved.content.replace('Nested saved content', 'Second saved revision'));
  await button(page, '保存新版本').click();
  await page.locator('.dw-editor-toolbar .tag').filter({ hasText: '修订 v2' }).waitFor();
  await page.locator('.dw-history-row').getByRole('button', { name: /^v1/ }).click();
  await page.waitForFunction(expected => document.querySelector('[aria-label="文件内容"]')?.value === expected, saved.content);
  const historical = await page.locator('.dw-editor-preview iframe').getAttribute('srcdoc');
  assert.ok(historical.includes(`${expectedRoot}pages/`));
  assert.ok(!historical.includes(`/design-preview/${artifactId}/2/`), 'history uses loaded revision, not the latest aggregate assetBase');
  await savedDetail(page); await expandExport(page);
  assert.equal(await input(exportSection(page), '许可名称').count(), 0, 'imported license cannot be replaced');
  const downloaded = await fixture.download();
  assert.ok(downloaded.files.every(file => file.license.name === license.name));
  assert.equal(downloaded.files.find(file => file.role === 'entry').content, source.files[0].content);
  const exported = calls.filter(call => call.body?.action === 'export').at(-1);
  assert.equal(Object.hasOwn(exported.body, 'license'), false);
  assert.equal(exported.body.source.revision, 1);
  assert.equal(engine.designStore.snapshot().projects.length, 1);
}));

test('native and reference package copies use explicit modes, new identities and deliberate opening', { timeout: 90000 }, () => withFixture('package-modes', async fixture => {
  const { engine, page, calls } = fixture;
  const composition = createMotionComposition();
  composition.layers.push({ ...createMotionLayer('text', composition, 'original-title'), text: 'Original native fixture' });
  const pkg = makeTemplatePackage({ title: 'Native EAC fixture', kind: 'motion', profile: 'native', entry: 'motion.html', composition,
    provenance: { fixture: true }, files: [{ path: 'motion.html', role: 'entry', encoding: 'utf8', content: motionToHtml(composition), license }] });
  await fixture.open();
  for (const mode of ['reference', 'native']) {
    const before = engine.designStore.snapshot();
    await button(page, '导入 EAC 模板包').click();
    await inspect(page, pkg);
    const form = copyForm(page);
    assert.equal(await form.getByRole('radio', { name: '原生动效', exact: true }).isDisabled(), false);
    await form.getByRole('radio', { name: mode === 'native' ? '原生动效' : '参考创作', exact: true }).check();
    await input(form, '副本名称').fill(`${mode} independent copy`);
    assert.deepEqual(engine.designStore.snapshot(), before);
    await button(form, '创建独立副本').click(); await button(form, '打开副本').waitFor();
    const after = engine.designStore.snapshot();
    const created = after.projects.find(item => !before.projects.some(original => original.id === item.id));
    assert.ok(created); assert.equal(created.editor, mode);
    assert.equal(created.artifacts[0].revision, 1);
    assert.equal(created.artifacts[0].revisions.length, 1);
    assert.equal(calls.filter(call => call.path === '/api/design/template-copies').at(-1).body.mode, mode);
    await button(form, '打开副本').click(); await closed(page);
    if (mode === 'reference') {
      await page.getByRole('tab', { name: '编辑内容', exact: true }).click();
      await contentField(page).waitFor();
      assert.equal(created.kind, 'document');
      assert.equal(await page.locator('.me-shell').count(), 0);
      assert.match(await contentField(page).inputValue(), /独立的参考简报/);
    } else {
      await page.locator('.me-shell').waitFor();
      await input(page, '动效文字').waitFor();
      assert.equal(await input(page, '动效文字').inputValue(), 'Original native fixture');
    }
  }
  const snapshot = engine.designStore.snapshot();
  const [first, second] = snapshot.projects;
  assert.notEqual(first.id, second.id);
  assert.notEqual(first.artifacts[0].id, second.artifacts[0].id);
  assert.equal(pkg.files[0].content, motionToHtml(composition), 'inspecting and copying never rewrites the imported package');
}));

test('library searches brand, use and specifications; opening missing real details never creates or selects a project', { timeout: 60000 }, () => withFixture('library', async fixture => {
  const { engine, page, calls } = fixture;
  await fixture.open();
  const search = page.getByRole('textbox', { name: '搜索设计库', exact: true });
  for (const term of ['Acme', 'Product reveal', 'Presentation', 'kinetic', '9:16', '1080x1920', 'HTML', 'Launch', 'fixture-library', 'Acme HTML 1920']) {
    await search.fill(term);
    assert.equal(await page.locator('.dw-template-card').count(), 1, term);
  }
  await search.fill('unmatched');
  await page.getByText('没有匹配的创作模板', { exact: true }).waitFor();
  await search.fill('Acme');
  const before = engine.designStore.snapshot();
  await button(page, '查看Searchable fixture详情').click();
  await dialog(page).getByRole('alert').waitFor();
  assert.equal(await page.locator('.dw-selection-bar').count(), 0, 'thumbnail opens details without selecting a template');
  assert.deepEqual(engine.designStore.snapshot(), before);
  assert.equal(await button(dialog(page), '使用此模板').count(), 1, 'legacy picker selection remains separate');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 }); await noOverflow(page); await fixture.screenshot(String(width));
  }
  await button(dialog(page), '使用此模板').click(); await closed(page);
  assert.equal(await page.locator('.dw-selection-bar').count(), 1);
  await button(page, '用它新建作品').click();
  await dialog(page).getByRole('alert').waitFor();
  assert.equal(await page.getByRole('dialog', { name: '新建设计作品', exact: true }).count(), 0, 'template creation must read detail and choose a mode first');
  assert.equal(calls.filter(call => call.path === '/api/design/projects' || call.path === '/api/design/template-copies').length, 0);
  assert.deepEqual(engine.designStore.snapshot(), before);
  await closeDialog(page);
}));

const sourceRenderPanel = page => page.getByRole('region', { name: '源码动效 MP4 导出', exact: true });
async function createSourceCopy(fixture, title, content) {
  const pkg = makeTemplatePackage({ title, kind: 'motion', profile: 'source', entry: 'index.html', provenance: { fixture: true },
    files: [{ path: 'index.html', role: 'entry', encoding: 'utf8', content, license }] });
  const response = await fetch(`${fixture.app.url}/api/design/template-copies`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title, source: { type: 'package', package: pkg }, mode: 'source', sessionId: 'template-workflow-ui' }) });
  const result = await response.json();
  assert.equal(response.status, 201, JSON.stringify(result));
  return result;
}

test('source motion exports only confirmed saved revisions, keeps dirty drafts and exposes real jobs, playback and downloads', { timeout: 90000 }, () => withFixture('source-render', async fixture => {
  const { page, engine, calls } = fixture;
  const html = '<!doctype html><html><head><style>body{margin:0;background:#124578;color:white}#box{position:absolute;top:8px;left:0;width:24px;height:24px;background:#ff7755}body[data-phase=end] #box{left:20px}</style></head><body><div id="box"></div><script>window.__meta={w:96,h:64,dur:0.3,fps:10};window.__seek=t=>{document.body.dataset.phase=t<0.15?"start":"end";};window.__ready=true;</script></body></html>';
  const copy = await createSourceCopy(fixture, 'Source render UI', html);
  const before = engine.designStore.snapshot();
  await fixture.open(`panel=source&project=${copy.project.id}&artifact=${copy.artifact.id}`);
  await page.getByRole('tab', { name: '编辑内容', exact: true }).click();
  const draft = html.replace('#ff7755', '#44ff44');
  await contentField(page).fill(draft);
  await input(page, '文件名').fill('unsaved-render-name.html');
  const draftKey = `eac:draft:${copy.project.id}:${copy.artifact.id}`;
  await page.waitForFunction(key => JSON.parse(sessionStorage.getItem(key) || 'null')?.name === 'unsaved-render-name.html', draftKey);
  const storedDraft = await page.evaluate(key => sessionStorage.getItem(key), draftKey);
  const panel = sourceRenderPanel(page);
  await panel.locator('summary').click();
  assert.equal(await panel.getByRole('spinbutton', { name: '视频宽度', exact: true }).inputValue(), '1280');
  assert.equal(await panel.getByRole('spinbutton', { name: '视频高度', exact: true }).inputValue(), '720');
  assert.equal(await button(panel, '导出已保存版本 MP4').isDisabled(), true);
  await panel.getByRole('spinbutton', { name: '视频宽度', exact: true }).fill('15');
  await panel.getByRole('checkbox', { name: '确认使用已保存修订 v1 与以上输出规格', exact: true }).check();
  assert.equal(await button(panel, '导出已保存版本 MP4').isDisabled(), true);
  await panel.getByRole('spinbutton', { name: '视频宽度', exact: true }).fill('96');
  await panel.getByRole('spinbutton', { name: '视频高度', exact: true }).fill('64');
  await panel.getByRole('spinbutton', { name: '时长（秒，可选）', exact: true }).fill('0.3');
  await panel.getByRole('spinbutton', { name: '帧率', exact: true }).fill('10');
  assert.equal(await panel.getByRole('checkbox').isChecked(), false, 'changing output settings requires confirmation again');
  assert.equal(await button(panel, '导出已保存版本 MP4').isDisabled(), true);
  await panel.getByRole('checkbox').check();
  const frameRate = panel.getByRole('spinbutton', { name: '帧率', exact: true });
  await frameRate.fill('12');
  await frameRate.fill('10');
  assert.equal(await panel.getByRole('checkbox').isChecked(), false, 'restoring earlier settings cannot reuse a stale confirmation');
  await panel.locator('form').evaluate(element => element.requestSubmit());
  assert.equal(calls.filter(call => call.path === '/api/jobs' && call.method === 'POST').length, 0);
  await panel.getByRole('checkbox').check();
  const hold = fixture.hold();
  await page.route('**/api/jobs', async route => { await hold.promise; await route.continue(); });
  const submission = page.waitForRequest(request => new URL(request.url()).pathname === '/api/jobs' && request.method() === 'POST');
  await button(panel, '导出已保存版本 MP4').click(); await submission;
  await panel.locator('form').evaluate(element => { element.requestSubmit(); element.requestSubmit(); });
  assert.equal(calls.filter(call => call.path === '/api/jobs' && call.method === 'POST').length, 1);
  assert.equal(await panel.getByRole('spinbutton', { name: '视频宽度', exact: true }).isDisabled(), true);
  hold.resolve();
  await panel.getByRole('link', { name: '下载源码动效 MP4', exact: true }).waitFor({ timeout: 60000 });
  await page.unroute('**/api/jobs');
  const body = calls.find(call => call.path === '/api/jobs' && call.method === 'POST').body;
  assert.deepEqual(body, { projectId: copy.project.id, type: 'render-template', params: { artifactId: copy.artifact.id, revision: 1, width: 96, height: 64, fps: 10, duration: 0.3 } });
  assert.equal(Object.hasOwn(body.params, 'content'), false);
  const job = engine.store.state.jobs.find(item => item.projectId === copy.project.id);
  assert.equal(job.status, 'completed', job.error);
  assert.ok(calls.some(call => call.path === `/api/jobs/${job.id}` && call.method === 'GET'), 'UI polls the existing job');
  const pendingDownload = page.waitForEvent('download');
  await panel.getByRole('link', { name: '下载源码动效 MP4', exact: true }).click();
  const download = await pendingDownload;
  const path = join(fixture.directory, 'saved-source.mp4');
  await download.saveAs(path);
  const media = await probeMedia(path);
  assert.equal(media.width, 96); assert.equal(media.height, 64); assert.equal(media.fps, 10);
  assert.ok(media.duration > 0 && media.duration < 0.5);
  const video = panel.getByLabel('源码动效成片预览', { exact: true });
  await video.evaluate(element => element.play());
  await page.waitForFunction(() => document.querySelector('[aria-label="源码动效成片预览"]')?.videoWidth === 96);
  const pixel = await video.evaluate(element => {
    element.pause();
    const canvas = document.createElement('canvas'); canvas.width = element.videoWidth; canvas.height = element.videoHeight;
    const context = canvas.getContext('2d'); context.drawImage(element, 0, 0);
    return [...context.getImageData(22, 12, 1, 1).data];
  });
  assert.ok(pixel[0] > 200 && pixel[1] < 150, `output must show saved red, not unsaved green: ${pixel}`);
  assert.equal(await contentField(page).inputValue(), draft);
  assert.equal(await input(page, '文件名').inputValue(), 'unsaved-render-name.html');
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), draftKey), storedDraft);
  assert.deepEqual(engine.designStore.snapshot(), before, 'rendering creates no artifact revisions and leaves the source selected');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await fixture.screenshot(`render-${width}`);
  }
  await panel.getByRole('spinbutton', { name: '时长（秒，可选）', exact: true }).fill('20');
  await panel.getByRole('spinbutton', { name: '帧率', exact: true }).fill('30');
  await panel.getByRole('checkbox').check();
  await button(panel, '导出已保存版本 MP4').click();
  await button(panel, '取消源码导出').click();
  await panel.getByRole('status').filter({ hasText: '已取消' }).waitFor();
  const cancelled = engine.store.state.jobs[0];
  assert.equal(cancelled.status, 'cancelled');
  assert.ok(calls.some(call => call.path === `/api/jobs/${cancelled.id}/cancel` && call.method === 'POST'));
  assert.equal(await contentField(page).inputValue(), draft);
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), draftKey), storedDraft);
  assert.deepEqual(engine.designStore.snapshot(), before);
}));

test('static source HTML shows the actual failed render job and preserves source drafts', { timeout: 90000 }, () => withFixture('source-static-error', async fixture => {
  const { page, engine } = fixture;
  const html = '<!doctype html><html><body><h1>Static original fixture</h1><script>window.__ready=true;</script></body></html>';
  const copy = await createSourceCopy(fixture, 'Static source UI', html);
  const before = engine.designStore.snapshot();
  await fixture.open(`panel=source&project=${copy.project.id}&artifact=${copy.artifact.id}`);
  await page.getByRole('tab', { name: '编辑内容', exact: true }).click();
  const draft = `${html}\n<p>Unpublished static edits</p>`;
  await contentField(page).fill(draft);
  const panel = sourceRenderPanel(page);
  await panel.locator('summary').click();
  await panel.getByRole('spinbutton', { name: '视频宽度', exact: true }).fill('96');
  await panel.getByRole('spinbutton', { name: '视频高度', exact: true }).fill('64');
  await panel.getByRole('spinbutton', { name: '时长（秒，可选）', exact: true }).fill('0.3');
  await panel.getByRole('checkbox').check();
  await button(panel, '导出已保存版本 MP4').click();
  await panel.locator('.dw-source-job').getByRole('alert').waitFor({ timeout: 60000 });
  const job = engine.store.state.jobs.find(item => item.projectId === copy.project.id);
  assert.equal(job.status, 'failed');
  assert.match(job.error, /renderAt|__seek|timeline|时间轴|协议/);
  assert.equal(await panel.locator('.dw-source-job').getByRole('alert').innerText(), job.error);
  assert.equal(await panel.getByRole('link', { name: '下载源码动效 MP4', exact: true }).count(), 0);
  assert.equal(await panel.getByLabel('源码动效成片预览', { exact: true }).count(), 0);
  assert.equal(await contentField(page).inputValue(), draft);
  assert.deepEqual(engine.designStore.snapshot(), before);
}));
