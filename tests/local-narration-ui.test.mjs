import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../src/browser.mjs';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { installTestPack } from './fixtures/local-kokoro.mjs';

test('local voice picker shares one install, plays a preview and preserves the project and default across workspaces', { timeout: 60000 }, async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'eac-local-narration-'));
  let engine, app, browser;
  try {
    engine = await createEngine({ dataDir });
    const { id: projectId } = await engine.handle('project_create', { title: '本地旁白' });
    const project = () => engine.handle('project_get', { projectId });
    const before = structuredClone(await project());
    app = await startServer({ engine, port: 0, audioTemplateOptions: {
      dataDir, download: async () => 'fixture', installKokoro: installTestPack,
    } });
    browser = await chromium.launch(browserLaunchOptions(chromium));
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(20000);
    const base = '/api/audio-templates';
    const requests = [];
    page.on('request', request => {
      if (request.method() === 'POST') requests.push(new URL(request.url()).pathname);
    });

    await page.goto(`${app.url}/?view=audio`);
    const button = (voice, name) => page.getByRole('article', { name: voice, exact: true }).getByRole('button', { name, exact: true });
    const pack = page.getByRole('region', { name: 'Kokoro 本地音色包' });
    assert.doesNotMatch(await pack.innerText(), /Python/);
    await pack.getByRole('button', { name: '下载到本地' }).click();
    await pack.getByText(/已安装/).waitFor();
    for (const voice of ['知夏', '小满', '云川', '松言']) assert.equal(await button(voice, '试听音色').isEnabled(), true);
    assert.equal(engine.store.state.settings.ttsVoice, '');
    await button('云川', '设为默认').click();
    await page.getByRole('status').filter({ hasText: '云川', hasNotText: '曼波' }).waitFor();
    await page.getByRole('article', { name: '云川', exact: true }).getByText('当前默认').waitFor();
    await button('小满', '试听音色').click();
    await page.waitForFunction(() => document.querySelector('audio[aria-label="小满试听"]')?.currentTime > 0);
    assert.deepEqual(requests, [`${base}/kokoro-zf-001/install`, `${base}/kokoro-zm-010/select`, `${base}/kokoro-zf-004/preview`]);
    assert.equal(engine.store.state.settings.ttsVoice, 'kokoro-zm-010');
    assert.deepEqual(await project(), before);

    await page.goto(`${app.url}/?view=design&panel=video`);
    await page.getByRole('button', { name: '本地音色', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '本地音色' });
    await dialog.getByRole('article', { name: '云川' }).getByText('当前默认').waitFor();
    await dialog.getByLabel('小满试听').focus();
    await page.keyboard.press('Tab');
    assert.equal(await dialog.evaluate(el => el.contains(document.activeElement) && document.activeElement.title !== '关闭'), true);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await dialog.evaluate(el => el.contains(document.activeElement)), true);
    // Chromium's native audio controls can consume Escape inside their shadow tree.
    await dialog.getByRole('button', { name: '关闭', exact: true }).focus();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  } finally {
    try { await browser?.close(); } finally {
      try { await app?.close(); } finally {
        try { await engine?.close(); } finally { await rm(dataDir, { recursive: true, force: true, maxRetries: 10 }); }
      }
    }
  }
});
