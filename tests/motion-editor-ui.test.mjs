import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { browserLaunchOptions } from '../src/browser.mjs';
import { createMotionComposition, createMotionLayer, motionFromHtml } from '../src/motion-composition.mjs';

const seek = async (page, seconds) => {
  await page.getByRole('slider', { name: '播放位置', exact: true }).evaluate((element, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }, String(seconds));
  await page.waitForFunction(value => Number(document.querySelector('.me-stage')?.dataset.time) === value, seconds);
};
const waitSaved = (page, revision) => page.waitForFunction(value => document.querySelector('.me-toolbar [role=status]')?.textContent === `v${value}`, revision);

test('motion save releases its lock without a second project-state request', { timeout: 30000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-motion-save-state-'));
  const engine = await createEngine({ dataDir: directory });
  const project = await engine.handle('design_project_create', { title: 'Save response authority', kind: 'motion' });
  const composition = createMotionComposition();
  composition.layers.push({ ...createMotionLayer('text', composition, 'title'), text: 'Before save' });
  const artifact = await engine.handle('motion_composition', { action: 'save', projectId: project.id, name: 'motion.html', composition, revision: 0 });
  const app = await startServer({ engine, port: 0, dev: true });
  const gate = Promise.withResolvers();
  let browser, page, passed = false;
  try {
    browser = await chromium.launch(browserLaunchOptions(chromium));
    page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
    await page.goto(`${app.url}/?view=design&panel=motion&project=${project.id}&artifact=${artifact.id}`);
    await page.getByRole('textbox', { name: '动效文字', exact: true }).fill('Saved once');
    await page.route('**/api/design/state*', async route => { await gate.promise; await route.continue(); });
    await page.getByRole('button', { name: '保存动效', exact: true }).click();
    await waitSaved(page, 2);
    await page.waitForFunction(() => document.querySelector('.me-shell')?.getAttribute('aria-busy') === 'false', null, { timeout: 10000 });
    await page.getByRole('combobox', { name: '恢复动效版本', exact: true }).selectOption('1');
    await page.waitForFunction(() => document.querySelector('[aria-label="动效文字"]')?.value === 'Before save');
    await waitSaved(page, 3);
    assert.equal((await engine.designStore.readContent(artifact.id)).revision, 3);
    assert.equal(await page.getByRole('button', { name: '保存动效', exact: true }).isDisabled(), true);
    passed = true;
  } finally {
    gate.resolve();
    await page?.unrouteAll({ behavior: 'wait' });
    await browser?.close(); await app.close(); await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    else console.error(`Retained failed motion save fixture: ${directory}`);
  }
});

test('native editor supports real editing, keys, gesture undo, save locks, versions, conflicts and responsive themes', { timeout: 90000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-motion-editor-ui-'));
  const engine = await createEngine({ dataDir: directory });
  const project = await engine.handle('design_project_create', { title: 'Motion UI', kind: 'motion', sessionId: 'motion-session' });
  const composition = createMotionComposition();
  composition.layers.push({ ...createMotionLayer('text', composition, 'title'), text: 'MOVE YOUR STORY', name: '标题', fontSize: 80 });
  const artifact = await engine.handle('motion_composition', { action: 'save', projectId: project.id, name: 'motion.html', composition, revision: 0 });
  const app = await startServer({ engine, port: 0, dev: true });
  let browser, page;
  const requests = [];
  try {
    browser = await chromium.launch(browserLaunchOptions(chromium));
    page = await browser.newPage({ viewport: { width: 1500, height: 1100 }, colorScheme: 'light' });
    page.on('response', response => { if (response.url().includes('/api/')) requests.push({ path: new URL(response.url()).pathname, status: response.status() }); });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', failure => errors.push(failure.message));
    const url = `${app.url}/?view=design&panel=motion&project=${project.id}&artifact=${artifact.id}&sessionId=motion-session`;
    await page.goto(url);
    await page.getByRole('textbox', { name: '动效文字', exact: true }).waitFor();
    await page.getByRole('textbox', { name: '动效文字', exact: true }).fill('MAKE IT MOVE');
    await page.getByRole('button', { name: '淡入', exact: true }).click();
    await seek(page, 0.5);
    assert.ok(Math.abs(await page.locator('[data-layer-id="title"]').evaluate(element => Number(getComputedStyle(element).opacity)) - (1 - (1 - 0.5 / 0.7) ** 2)) < 0.001);
    await page.getByRole('button', { name: '添加矩形', exact: true }).click();
    await page.getByLabel('图层名称', { exact: true }).fill('品牌色块');
    await page.getByRole('spinbutton', { name: '时长（秒）', exact: true }).fill('4');
    await page.getByRole('spinbutton', { name: '起点（秒）', exact: true }).fill('1');
    await seek(page, 1);
    await page.getByRole('combobox', { name: '动画属性', exact: true }).selectOption('x');
    await page.getByRole('spinbutton', { name: 'X 位置', exact: true }).fill('200');
    await page.getByRole('button', { name: '切换当前关键帧', exact: true }).click();
    await seek(page, 2);
    await page.getByRole('spinbutton', { name: 'X 位置', exact: true }).fill('500');
    assert.equal(await page.locator('.me-diamond').count(), 2);
    await seek(page, 1.5);
    assert.equal(Number(await page.getByRole('spinbutton', { name: 'X 位置', exact: true }).inputValue()), 350);
    const block = page.getByRole('button', { name: '选择图层 品牌色块', exact: true, includeHidden: true });
    const box = await block.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 15, { steps: 3 }); await page.mouse.up();
    assert.ok(Number(await page.getByRole('spinbutton', { name: 'X 位置', exact: true }).inputValue()) > 350);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    assert.equal(Number(await page.getByRole('spinbutton', { name: 'X 位置', exact: true }).inputValue()), 350);
    assert.equal(await page.locator('.me-diamond').count(), 2);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    assert.equal(await page.locator('.me-diamond').count(), 3);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    assert.equal(await page.locator('.me-diamond').count(), 2, 'second gesture undo');
    const diamond = page.getByRole('button', { name: '拖动关键帧 2', exact: true });
    const keyBox = await diamond.boundingBox();
    await page.mouse.move(keyBox.x + keyBox.width / 2, keyBox.y + keyBox.height / 2);
    await page.mouse.down(); await page.mouse.move(keyBox.x + keyBox.width / 2 + 40, keyBox.y + keyBox.height / 2, { steps: 3 }); await page.mouse.up();
    assert.match(await page.getByRole('button', { name: '跳到关键帧 2', exact: true }).textContent(), /1.5s/);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    assert.match(await page.getByRole('button', { name: '跳到关键帧 2', exact: true }).textContent(), /1s/);
    await page.getByRole('spinbutton', { name: '旋转', exact: true }).fill('30');
    await page.getByRole('spinbutton', { name: '缩放', exact: true }).fill('1.5');
    const corner = () => block.evaluate(element => {
      const style = getComputedStyle(element), matrix = new DOMMatrix(style.transform);
      const width = Number.parseFloat(style.width), height = Number.parseFloat(style.height);
      return { x: Number.parseFloat(style.left) + width / 2 - matrix.a * width / 2 - matrix.c * height / 2,
        y: Number.parseFloat(style.top) + height / 2 - matrix.b * width / 2 - matrix.d * height / 2, width, height };
    });
    const beforeResize = await corner();
    const handle = await page.getByRole('button', { name: '调整图层大小', exact: true }).boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down(); await page.mouse.move(handle.x + handle.width / 2 + 25, handle.y + handle.height / 2 + 25, { steps: 3 }); await page.mouse.up();
    const afterResize = await corner();
    assert.ok(afterResize.width > beforeResize.width && afterResize.height > beforeResize.height);
    assert.ok(Math.abs(beforeResize.x - afterResize.x) < 0.01 && Math.abs(beforeResize.y - afterResize.y) < 0.01, 'rotated/scaled resize fixes the opposite corner');
    for (let step = 0; step < 3; step++) await page.getByRole('button', { name: '撤销', exact: true }).click();
    assert.equal(await page.locator('.me-diamond').count(), 2, 'resize undo preserves keys');
    await page.getByRole('button', { name: '锁定 品牌色块', exact: true }).click();
    assert.equal(await page.locator('.me-diamond').count(), 2, 'lock preserves keys');
    assert.equal(await page.getByRole('spinbutton', { name: 'X 位置', exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: '删除图层', exact: true }).isDisabled(), true);
    await page.getByRole('button', { name: '解锁 品牌色块', exact: true }).click();
    assert.equal(await page.locator('.me-diamond').count(), 2, 'unlock preserves keys');
    await page.getByRole('button', { name: '隐藏 品牌色块', exact: true }).click();
    assert.equal(await page.locator('.me-diamond').count(), 2, 'hide preserves keys');
    assert.equal(await block.evaluate(element => getComputedStyle(element).visibility), 'hidden');
    await page.getByRole('button', { name: '显示 品牌色块', exact: true }).click();
    assert.equal(await page.locator('.me-diamond').count(), 2, 'show preserves keys');
    await page.getByRole('button', { name: '图层下移', exact: true }).click();
    assert.equal(await page.locator('.me-diamond').count(), 2, 'lower preserves keys');
    assert.equal(await page.locator('.me-stage>[data-layer-id]').last().getAttribute('data-layer-id'), 'title');
    await page.getByRole('button', { name: '图层上移', exact: true }).click();
    assert.equal(await page.locator('.me-diamond').count(), 2, 'layer visibility/order must retain keys');
    await mkdir('artifacts/architecture/motion-editor', { recursive: true });
    await page.screenshot({ path: 'artifacts/architecture/motion-editor/canvas-keyframes.png', fullPage: true });
    const file = page.getByLabel('图片文件', { exact: true });
    const png = await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 16; canvas.height = 16; const context = canvas.getContext('2d'); context.fillStyle = '#4d6bfe'; context.fillRect(0, 0, 16, 16); return canvas.toDataURL('image/png').split(',')[1]; });
    await file.setInputFiles({ name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await page.locator('.me-layers').getByRole('button', { name: 'dot.png', exact: true }).waitFor();
    assert.equal(await page.locator('.me-stage img').count(), 1);
    await page.getByRole('spinbutton', { name: '圆角', exact: true }).fill('8');
    assert.equal(await page.locator('.me-stage img').evaluate(element => getComputedStyle(element).borderTopLeftRadius), '8px');
    await page.getByRole('button', { name: '删除图层', exact: true }).click();
    await page.locator('.me-layers').getByRole('button', { name: '品牌色块', exact: true }).click();
    assert.equal(await page.locator('.me-diamond').count(), 2, 'image import must retain other keys');
    await page.locator('.me-layers').getByRole('button', { name: '标题', exact: true }).click();

    let releaseSave, saveStarted;
    const blocked = new Promise(resolve => { releaseSave = resolve; });
    const started = new Promise(resolve => { saveStarted = resolve; });
    await page.route(`**/api/design/projects/${project.id}/motion`, async route => {
      const response = await route.fetch(); saveStarted(); await blocked; await route.fulfill({ response });
    });
    await page.getByRole('button', { name: '保存动效', exact: true }).click(); await started;
    assert.equal(await page.getByRole('textbox', { name: '动效文字', exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: '添加文字', exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole('combobox', { name: '选择动效项目', exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole('tab', { name: '编辑与预览', exact: true }).isDisabled(), true);
    releaseSave(); await page.unrouteAll({ behavior: 'wait' }); await waitSaved(page, 2);
    let saved = motionFromHtml((await engine.designStore.readContent(artifact.id)).content);
    assert.equal(saved.layers[0].text, 'MAKE IT MOVE');
    assert.equal(saved.layers[1].keyframes.x.length, 2, JSON.stringify(saved.layers[1]));
    const editorBody = await page.locator('.me-body').elementHandle();
    const restoreRequest = page.waitForRequest('**/api/design/artifacts/restore');
    await page.getByRole('combobox', { name: '恢复动效版本', exact: true }).selectOption('1');
    assert.deepEqual((await restoreRequest).postDataJSON(), { projectId: project.id, artifactId: artifact.id, revision: 2, historyRevision: 1 });
    await page.waitForFunction(() => document.querySelector('[aria-label="动效文字"]')?.value === 'MOVE YOUR STORY');
    assert.equal(await editorBody.evaluate(element => element.isConnected), true, 'history restore retains the editor and active control');
    await waitSaved(page, 3);
    assert.equal(await page.getByRole('button', { name: '保存动效', exact: true }).isDisabled(), true);
    assert.equal((await engine.designStore.readContent(artifact.id, 2)).revision, 2);
    const current = await engine.handle('motion_composition', { action: 'read', projectId: project.id, artifactId: artifact.id });
    current.composition.layers[0].text = 'AGENT UPDATE';
    await engine.handle('motion_composition', { action: 'save', projectId: project.id, name: artifact.name, revision: 3, composition: current.composition });
    await page.getByRole('textbox', { name: '动效文字', exact: true }).fill('PRESERVE MY DRAFT');
    await page.getByRole('button', { name: '保存动效', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '其他保存更新' }).waitFor();
    assert.equal(await page.getByRole('textbox', { name: '动效文字', exact: true }).inputValue(), 'PRESERVE MY DRAFT');
    await page.getByRole('tab', { name: /^我的作品/ }).click();
    await page.getByRole('button', { name: '打开编辑', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="动效文字"]')?.value === 'PRESERVE MY DRAFT');
    await page.reload();
    await page.waitForFunction(() => document.querySelector('[aria-label="动效文字"]')?.value === 'PRESERVE MY DRAFT');
    await page.getByRole('textbox', { name: '动效文件名', exact: true }).fill('recovered.html');
    await page.getByRole('button', { name: '另存动效', exact: true }).click(); await waitSaved(page, 1);
    const recovered = engine.designStore.state().projects[0].artifacts.find(item => item.name === 'recovered.html');
    assert.equal(motionFromHtml((await engine.designStore.readContent(recovered.id)).content).layers[0].text, 'PRESERVE MY DRAFT');
    await mkdir('artifacts/architecture/motion-editor', { recursive: true });
    for (const theme of ['light', 'dark']) {
      await page.getByRole('combobox', { name: '界面主题', exact: true }).selectOption(theme);
      await page.waitForFunction(value => [...document.querySelectorAll('.me-shell input:not([type=color]):not([type=range]),.me-shell select,.me-shell textarea')].every(element => getComputedStyle(element).backgroundColor === value), theme === 'dark' ? 'rgb(30, 36, 51)' : 'rgb(255, 255, 255)');
      await page.screenshot({ path: `artifacts/architecture/motion-editor/desktop-${theme}.png`, fullPage: true });
      const palette = await page.locator('.me-shell').evaluate(element => ({ background: getComputedStyle(element).backgroundColor, color: getComputedStyle(element.querySelector('input')).color }));
      assert.deepEqual(palette, theme === 'dark' ? { background: 'rgb(30, 36, 51)', color: 'rgb(237, 241, 250)' } : { background: 'rgb(255, 255, 255)', color: 'rgb(23, 25, 35)' });
    }
    for (const width of [760, 560, 390, 320]) {
      await page.setViewportSize({ width, height: 960 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `no document overflow at ${width}`);
      await page.screenshot({ path: `artifacts/architecture/motion-editor/width-${width}.png`, fullPage: true });
    }
    assert.deepEqual(errors, []);
  } catch (failure) {
    const evidence = 'artifacts/architecture/motion-editor';
    await mkdir(evidence, { recursive: true });
    if (page && !page.isClosed()) {
      await page.screenshot({ path: `${evidence}/ui-failure.png`, fullPage: true });
      const state = await page.evaluate(projectId => ({ status: document.querySelector('.me-toolbar [role=status]')?.textContent,
        busy: document.querySelector('.me-shell')?.getAttribute('aria-busy'), historyDisabled: document.querySelector('[aria-label="恢复动效版本"]')?.disabled,
        alerts: [...document.querySelectorAll('[role=alert]')].map(element => element.textContent),
        drafts: Object.fromEntries(Object.entries(sessionStorage).filter(([key]) => key.includes(projectId)).map(([key, value]) => [key, JSON.parse(value)])) }), project.id);
      await writeFile(`${evidence}/ui-failure.json`, JSON.stringify({ error: failure.message, requests, state, saved: await engine.designStore.readContent(artifact.id) }, null, 2));
    }
    throw failure;
  } finally { await browser?.close(); await app.close(); await engine.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('first save, file switches and real export cancellation retain independent drafts', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-motion-switch-'));
  const engine = await createEngine({ dataDir: directory });
  const project = await engine.handle('design_project_create', { title: 'Switch motions', kind: 'motion' });
  const composition = { ...createMotionComposition(), width: 320, height: 180, duration: 8, fps: 12 };
  composition.layers.push({ ...createMotionLayer('text', composition, 'other'), text: 'OTHER DOCUMENT' });
  const other = await engine.handle('motion_composition', { action: 'save', projectId: project.id, name: 'other.html', revision: 0, composition });
  const app = await startServer({ engine, port: 0, dev: true });
  let browser;
  try {
    browser = await chromium.launch(browserLaunchOptions(chromium));
    const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
    page.setDefaultTimeout(10000);
    await page.goto(`${app.url}/?view=design&panel=motion&project=${project.id}`);
    for (const [name, value] of [['画布宽度', '320'], ['画布高度', '180'], ['帧率', '12'], ['合成时长', '8']]) await page.getByRole('spinbutton', { name, exact: true }).fill(value);
    await page.getByRole('button', { name: '添加文字', exact: true }).click();
    const copy = page.getByRole('textbox', { name: '动效文字', exact: true });
    await copy.fill('FIRST DOCUMENT');
    await page.getByRole('textbox', { name: '动效文件名', exact: true }).fill('first.html');
    await page.getByRole('button', { name: '保存动效', exact: true }).focus();
    await page.keyboard.press('Space');
    await waitSaved(page, 1);
    const saved = engine.designStore.state().projects[0].artifacts.find(item => item.name === 'first.html');
    const files = page.getByRole('combobox', { name: '选择动效文件', exact: true });
    assert.equal(await files.inputValue(), saved.id);
    assert.equal(await copy.inputValue(), 'FIRST DOCUMENT');
    await copy.fill('FIRST DRAFT');
    await files.selectOption(other.id);
    await page.waitForFunction(() => document.querySelector('[aria-label="动效文字"]')?.value === 'OTHER DOCUMENT');
    await copy.fill('OTHER DRAFT');
    await files.selectOption(saved.id);
    await page.waitForFunction(() => document.querySelector('[aria-label="动效文字"]')?.value === 'FIRST DRAFT');
    await page.getByRole('button', { name: '保存动效', exact: true }).click();
    await waitSaved(page, 2);
    await files.selectOption(other.id);
    await page.waitForFunction(() => document.querySelector('[aria-label="动效文字"]')?.value === 'OTHER DRAFT');
    await files.selectOption(saved.id);
    await page.waitForFunction(() => document.querySelector('.me-toolbar [role=status]')?.textContent === 'v2');
    assert.equal(await copy.inputValue(), 'FIRST DRAFT');
    assert.equal(motionFromHtml((await engine.designStore.readContent(other.id)).content).layers[0].text, 'OTHER DOCUMENT');
    const rendering = page.waitForResponse(async response => {
      if (!/\/api\/jobs\/[^/]+$/.test(response.url()) || response.request().method() !== 'GET' || !response.ok()) return false;
      const job = await response.json();
      return job.type === 'render-motion' && job.status === 'running' && job.progress > 0;
    });
    await page.getByRole('button', { name: '导出 MP4', exact: true }).click();
    const running = await (await rendering).json();
    assert.equal(running.params.revision, 2);
    const cancelled = page.waitForResponse(response => response.url().endsWith(`/api/jobs/${running.id}/cancel`));
    await page.getByRole('button', { name: '取消导出', exact: true }).click();
    assert.ok((await cancelled).ok());
    await page.waitForFunction(() => document.querySelector('.me-job')?.textContent.includes('已取消'));
    const job = await engine.handle('job_status', { jobId: running.id });
    assert.equal(job.status, 'cancelled');
    assert.equal(job.result, undefined);
    const output = join(engine.store.state.settings.outputRoot, project.id, job.id);
    assert.ok(!(await readdir(output)).some(name => name.endsWith('.mp4') || name.startsWith('.eac-frames-')), 'cancel cleans partial encoding and capture frames');
    assert.equal(await copy.inputValue(), 'FIRST DRAFT');
  } finally { await browser?.close(); await app.close(); await engine.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('plugin opens its motion editor from left navigation in the main workspace', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-motion-host-'));
  const engine = await createEngine({ dataDir: directory });
  const app = await startServer({ engine, port: 0 });
  const fixture = await createServer({ server: { host: '127.0.0.1', port: 0 }, optimizeDeps: { entries: ['tests/fixtures/composer.html'] } });
  let browser;
  try {
    await fixture.listen();
    browser = await chromium.launch(browserLaunchOptions(chromium));
    const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
    await page.goto(`${fixture.resolvedUrls.local[0]}tests/fixtures/composer.html?backend=${encodeURIComponent(app.url)}`);
    await page.getByRole('navigation', { name: 'DSH 左侧导航', exact: true }).getByRole('button', { name: '动效编辑器', exact: true }).click();
    const directFrame = page.locator('.qa-main iframe');
    await directFrame.waitFor();
    const direct = new URL(await directFrame.getAttribute('src'));
    assert.equal(direct.origin, app.url);
    assert.equal(direct.searchParams.get('view'), 'design');
    assert.equal(direct.searchParams.get('panel'), 'motion');
    assert.equal(direct.searchParams.get('sessionId'), 'qa-composer-session', 'the global workbench follows the current conversation for handoff');
    assert.equal(await page.locator('.qa-sidebar').count(), 0, 'motion navigation never opens the right pane');
    await page.frameLocator('.qa-main iframe').getByRole('button', { name: '新建动效项目', exact: true }).waitFor();
    await page.getByRole('button', { name: '返回对话', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '创作模式: 正常模式', exact: true }).count(), 1, 'main panel does not change the composer mode');
    await page.getByRole('button', { name: '创作模式: 正常模式', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Design 模式', exact: true }).click();
    await page.getByRole('button', { name: '创作模式: 网站 / 原型', exact: true }).click();
    await page.getByRole('menuitem', { name: '动效设计', exact: true }).click();
    await page.locator('.eac-composer-controls').getByRole('button', { name: '动效编辑器', exact: true }).click();
    const frame = page.locator('.qa-main iframe');
    await frame.waitFor();
    const url = new URL(await frame.getAttribute('src'));
    assert.equal(url.origin, app.url);
    assert.equal(url.searchParams.get('view'), 'design');
    assert.equal(url.searchParams.get('panel'), 'motion');
    assert.equal(url.searchParams.get('sessionId'), 'qa-composer-session');
    await page.frameLocator('.qa-main iframe').getByRole('button', { name: '新建动效项目', exact: true }).waitFor();
    assert.equal((await engine.handle('design_state')).projects.length, 0);
  } finally { await browser?.close(); await fixture.close(); await app.close(); await engine.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
