import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';

const SECRET_KEYS = ['pexelsApiKey', 'pixabayApiKey', 'jamendoClientId', 'imageApiKey', 'videoApiKey', 'ttsApiKey'];

let directory;
let engine;
let app;
let browser;
let base;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'eac-settings-secrets-'));
  engine = await createEngine({ dataDir: directory });
  await engine.settingsUpdate({ outputRoot: join(directory, 'outputs'), jianyingDraftRoot: join(directory, 'drafts') });
  // The service serves the built UI from dist, which is how the product actually runs. Going
  // through Vite's dev server instead made every load pay a 30-60 s transform of main.jsx and
  // pushed the saves in this file past their timeouts.
  app = await startServer({ engine, port: 0 });
  base = `${app.url}/`;
  browser = await chromium.launch({ headless: true, ...(process.env.EAC_BROWSER ? { executablePath: process.env.EAC_BROWSER } : process.platform === 'win32' ? { channel: 'msedge' } : {}) });
});

after(async () => {
  await browser?.close();
  await app?.close();
  await engine?.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function openSettings() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  // Vite transforms main.jsx on first request, so the workspace can take tens of seconds to
  // hydrate when the suite is running in parallel. Clicking before the first /api/state round
  // trip lands on the connection banner, not the nav. The template count only fills in once
  // that state has arrived, so wait for it rather than racing the cold start.
  await page.waitForFunction(() => {
    const count = document.querySelector('.app-topnav .nav-count')?.textContent?.trim();
    return Boolean(count) && count !== '0';
  }, undefined, { timeout: 180000 });
  await page.getByRole('button', { name: '设置', exact: true }).click({ timeout: 180000 });
  await page.getByRole('heading', { name: '输出与制作', exact: true }).waitFor();
  return { context, page, errors };
}

// The save button is disabled until the edit reaches React state, so clicking straight after
// fill() can hit a disabled button and never issue the PUT. The "in sync" label only returns
// after the follow-up /api/state refresh, which is slow enough on a loaded machine that the
// default 60 s page timeout can expire; wait on the state itself instead.
async function saveSettings(page) {
  await page.waitForFunction(() => {
    const node = [...document.querySelectorAll('button')].find(item => item.textContent?.includes('保存设置'));
    return node && !node.disabled;
  });
  await page.getByRole('button', { name: '保存设置', exact: true }).click();
  await page.waitForFunction(() => {
    const node = [...document.querySelectorAll('button')].find(item => item.textContent?.includes('保存设置'));
    return node && node.disabled;
  });
  // This suite runs the unbundled sources through Vite, whose first transform can take over a
  // minute on a loaded machine, so every wait here has to survive that cold start.
  await page.getByText('配置与服务保持同步', { exact: true }).waitFor({ timeout: 240000 });
}

test('public settings never expose raw provider secrets, only configured flags', async () => {
  await engine.settingsUpdate({ pexelsApiKey: 'pexels-secret', pixabayApiKey: 'pixabay-secret', jamendoClientId: 'jamendo-secret' });
  const state = await engine.state();
  for (const key of SECRET_KEYS) {
    assert.equal(Object.hasOwn(state.settings, key), false, `${key} must not be public`);
  }
  assert.equal(state.settings.pexelsApiKeyConfigured, true);
  assert.equal(state.settings.pixabayApiKeyConfigured, true);
  assert.equal(state.settings.jamendoClientIdConfigured, true);
});

test('settings show masked configured status without fetching key values and omit untouched secrets on save', { timeout: 600000 }, async () => {
  await engine.settingsUpdate({ pexelsApiKey: 'pexels-secret', pixabayApiKey: '', jamendoClientId: 'jamendo-secret' });
  const { context, page, errors } = await openSettings();
  try {
    const pexels = page.getByLabel('Pexels API Key', { exact: true });
    const pixabay = page.getByLabel('Pixabay API Key', { exact: true });
    const jamendo = page.getByLabel('Jamendo Client ID', { exact: true });
    assert.equal(await pexels.getAttribute('type'), 'password');
    assert.equal(await pixabay.getAttribute('type'), 'password');
    assert.equal(await jamendo.getAttribute('type'), 'password');
    assert.equal(await pexels.inputValue(), '', 'raw key values are never fetched into the form');
    assert.equal(await jamendo.inputValue(), '');
    assert.equal(await page.getByText('Pexels API Key 已配置', { exact: true }).count(), 1);
    assert.equal(await page.getByText('Jamendo Client ID 已配置', { exact: true }).count(), 1);
    assert.equal(await page.getByText('Pixabay API Key 未配置', { exact: true }).count(), 1);
    assert.equal(await page.getByRole('button', { name: '清除 Pexels API Key', exact: true }).count(), 1);
    assert.equal(await page.getByRole('button', { name: '清除 Pixabay API Key', exact: true }).count(), 0, 'no clear action for an unconfigured key');

    const puts = [];
    page.on('request', (request) => {
      if (request.method() === 'PUT' && /\/api\/settings$/.test(request.url())) puts.push(JSON.parse(request.postData() || '{}'));
    });

    await page.getByLabel('旁白声音', { exact: true }).fill('zh-CN-test');
    await saveSettings(page);
    assert.equal(puts.length, 1);
    for (const key of SECRET_KEYS) assert.equal(Object.hasOwn(puts[0], key), false, `${key} untouched must be omitted from the save body`);
    assert.equal(puts[0].ttsVoice, 'zh-CN-test');
    assert.equal(engine.store.state.settings.pexelsApiKey, 'pexels-secret', 'untouched secret keeps its stored value');

    await pexels.fill('pexels-new');
    await saveSettings(page);
    assert.equal(puts.at(-1).pexelsApiKey, 'pexels-new', 'an explicit new key is stored');
    assert.equal(Object.hasOwn(puts.at(-1), 'jamendoClientId'), false);
    assert.equal(engine.store.state.settings.pexelsApiKey, 'pexels-new');
    assert.equal(engine.store.state.settings.jamendoClientId, 'jamendo-secret');
    assert.equal(await page.getByLabel('Pexels API Key', { exact: true }).inputValue(), '', 'the form clears the secret after saving');

    await page.getByRole('button', { name: '清除 Jamendo Client ID', exact: true }).click();
    await saveSettings(page);
    assert.equal(puts.at(-1).jamendoClientId, '', 'an explicit clear sends an empty string for that key');
    assert.equal(Object.hasOwn(puts.at(-1), 'pexelsApiKey'), false, 'other secrets stay untouched');
    assert.equal(engine.store.state.settings.jamendoClientId, '');
    assert.equal(engine.store.state.settings.pexelsApiKey, 'pexels-new');
    await page.getByText('Jamendo Client ID 未配置', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('settings save stays disabled while its request is pending', { timeout: 60000 }, async () => {
  const { context, page } = await openSettings();
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  try {
    await page.route('**/api/settings', async route => {
      if (route.request().method() === 'PUT') { markStarted(); await blocked; }
      await route.continue();
    });
    await page.getByLabel('旁白声音', { exact: true }).fill('pending-settings-save');
    const save = page.getByRole('button', { name: '保存设置', exact: true });
    await save.click();
    await started;
    assert.equal(await save.isDisabled(), true);
    release();
    await page.getByText('配置与服务保持同步', { exact: true }).waitFor();
  } finally { release(); await context.close(); }
});
