import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { browserLaunchOptions } from '../src/browser.mjs';

const dark = { background: 'rgb(20, 24, 33)', color: 'rgb(237, 241, 250)' };
const light = { background: 'rgb(243, 245, 249)', color: 'rgb(23, 25, 35)' };
const palette = page => page.evaluate(() => {
  const style = getComputedStyle(document.documentElement);
  return { background: style.backgroundColor, color: style.color };
});
// Recommendations remain mounted but hidden while the template dialog is open.
const waitTheme = (page, theme) => page.waitForFunction(value => document.documentElement?.dataset.theme === value, theme, { polling: 50 });

test('native themes follow the system, persist overrides and synchronize open workspaces', { timeout: 90000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-theme-ui-'));
  const engine = await createEngine({ dataDir: directory });
  const app = await startServer({ engine, port: 0 });
  let browser;
  try {
    browser = await chromium.launch(browserLaunchOptions(chromium));
    const context = await browser.newContext({ colorScheme: 'light', viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(app.url);
    await page.getByRole('combobox', { name: '界面主题' }).waitFor();
    assert.deepEqual(await palette(page), light);
    await page.emulateMedia({ colorScheme: 'dark' });
    await waitTheme(page, 'dark');
    assert.deepEqual(await palette(page), dark);
    assert.equal(await page.locator('meta[name="darkreader-lock"]').count(), 1);
    assert.equal(await page.locator('meta[name="color-scheme"]').getAttribute('content'), 'only dark');
    await page.getByRole('combobox', { name: '界面主题' }).selectOption('light');
    await page.reload();
    await waitTheme(page, 'light');
    assert.deepEqual(await palette(page), light);
    assert.equal(await page.getByRole('combobox', { name: '界面主题' }).inputValue(), 'light');
    const other = await context.newPage();
    await other.goto(`${app.url}/?view=canvas`);
    await other.getByRole('combobox', { name: '界面主题' }).selectOption('dark');
    await waitTheme(page, 'dark');
    assert.equal(await page.getByRole('combobox', { name: '界面主题' }).inputValue(), 'dark');
    await page.reload();
    await waitTheme(page, 'dark');
    await page.getByRole('combobox', { name: '界面主题' }).selectOption('system');
    await waitTheme(page, 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await waitTheme(page, 'light');
    await page.getByRole('combobox', { name: '界面主题' }).selectOption('dark');
    await mkdir('artifacts/architecture/native-theme', { recursive: true });
    for (const view of ['workflow', 'templates', 'maintenance', 'design']) {
      await page.goto(`${app.url}/?view=${view}`);
      await page.locator('#root > *').waitFor();
      await waitTheme(page, 'dark');
      assert.deepEqual(await palette(page), dark);
      if (view === 'templates') {
        await page.locator('.library-picker').waitFor();
        assert.equal(await page.locator('.library-picker').evaluate(element => getComputedStyle(element).getPropertyValue('--picker-ink').trim()), '#edf1fa');
        assert.equal(await page.locator('.library-search').evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(30, 36, 51, 0.85)');
        assert.equal(await page.locator('.library-search-row > select').evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(30, 36, 51, 0.85)');
      }
      await page.screenshot({ path: `artifacts/architecture/native-theme/${view}-dark.png` });
    }
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await page.goto(app.url);
      await page.getByRole('combobox', { name: '界面主题' }).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({ path: `artifacts/architecture/native-theme/workbench-dark-${width}.png` });
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close(); await app.close(); await engine.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('plugin synchronizes host themes into every owned frame without reloading or accepting forged messages', { timeout: 90000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-host-theme-'));
  const engine = await createEngine({ dataDir: directory });
  const app = await startServer({ engine, port: 0 });
  const fixture = await createServer({ server: { host: '127.0.0.1', port: 0 }, optimizeDeps: { entries: ['tests/fixtures/composer.html'] } });
  let browser;
  try {
    await fixture.listen();
    const url = fixture.resolvedUrls.local[0].replace(/\/$/, '');
    browser = await chromium.launch(browserLaunchOptions(chromium));
    const page = await browser.newPage({ colorScheme: 'light', viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${url}/tests/fixtures/composer.html?backend=${encodeURIComponent(app.url)}`);
    await page.addStyleTag({ content: ':root[data-theme=dark]{color-scheme:only dark;--dsw-alias-bg-base:#141821;--dsw-alias-label-primary:#edf1fa;--dsw-alias-label-secondary:#a0adc3;--dsw-alias-border-l1:#3c475e} :root[data-theme=dark] body{background:#141821;color:#edf1fa}' });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.getByRole('button', { name: '创作模式: 正常模式', exact: true }).click();
    await page.getByRole('menuitem', { name: '剪辑模式', exact: true }).click();
    const recommendations = await page.locator('iframe[data-eac-frame="recommendations"]').elementHandle();
    const inline = await recommendations.contentFrame();
    await waitTheme(inline, 'dark');
    assert.equal(await inline.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), false);
    await page.getByRole('textbox', { name: '测试草稿' }).fill('保留宿主中的未发送内容');
    await page.getByRole('button', { name: '作品预览画布', exact: true }).click();
    const canvasHandle = await page.locator('iframe[data-eac-frame="canvas"]').elementHandle();
    const canvas = await canvasHandle.contentFrame();
    await waitTheme(canvas, 'dark');
    await page.getByRole('button', { name: '打开插件维护', exact: true }).click();
    const settingsHandle = await page.locator('iframe[data-eac-frame="settings"]').elementHandle();
    const settings = await settingsHandle.contentFrame();
    await waitTheme(settings, 'dark');
    await page.getByRole('button', { name: '选择模板', exact: true }).click();
    const pickerHandle = await page.locator('iframe[data-eac-frame="templates"]').elementHandle();
    const picker = await pickerHandle.contentFrame();
    await waitTheme(picker, 'dark');
    assert.equal(await page.locator('.eac-picker-feedback').count(), 0);
    const wrappers = await page.locator('.eac-picker-frame').evaluateAll(elements => elements.map(element => getComputedStyle(element).backgroundColor));
    assert.ok(wrappers.includes('rgb(20, 24, 33)'));
    await picker.evaluate(() => { window.__themeLoadMarker = 'same document'; });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    for (const frame of [inline, canvas, settings, picker]) await waitTheme(frame, 'light');
    assert.equal(await picker.evaluate(() => window.__themeLoadMarker), 'same document');
    assert.equal(await page.getByRole('textbox', { name: '测试草稿' }).inputValue(), '保留宿主中的未发送内容');
    await picker.evaluate(() => {
      dispatchEvent(new MessageEvent('message', { source: parent, origin: 'https://untrusted.invalid', data: { type: 'eac:theme', theme: 'dark' } }));
      dispatchEvent(new MessageEvent('message', { source: window, origin: new URL(document.referrer).origin, data: { type: 'eac:theme', theme: 'dark' } }));
      dispatchEvent(new MessageEvent('message', { source: parent, origin: new URL(document.referrer).origin, data: { type: 'eac:theme', theme: 'invalid' } }));
    });
    assert.equal(await picker.evaluate(() => document.documentElement.dataset.theme), 'light');
    await canvas.getByRole('combobox', { name: '界面主题' }).selectOption('dark');
    for (const frame of [inline, settings, picker]) await waitTheme(frame, 'dark');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    for (const frame of [inline, canvas, settings, picker]) await waitTheme(frame, 'dark');
    await canvas.getByRole('combobox', { name: '界面主题' }).selectOption('system');
    for (const frame of [inline, canvas, settings, picker]) await waitTheme(frame, 'light');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await waitTheme(picker, 'dark');
    assert.equal(await page.locator('.eac-template-modal').evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(20, 24, 33)');
    assert.equal(await picker.locator('.library-search').evaluate(element => getComputedStyle(element).backgroundColor), 'rgba(30, 36, 51, 0.85)');
    await mkdir('artifacts/architecture/native-theme', { recursive: true });
    await page.screenshot({ path: 'artifacts/architecture/native-theme/plugin-host-dark.png' });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close(); await fixture.close(); await app.close(); await engine.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});