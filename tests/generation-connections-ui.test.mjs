import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../src/browser.mjs';
import { publicGenerationConnections, readGenerationConnections, updateGenerationConnections } from '../src/generation-connections.mjs';

test('connection editor keeps write-only drafts, saves explicit changes, fences stale writes and stops deleted routes', { timeout: 60000 }, async t => {
  const initial = readGenerationConnections();
  let config = updateGenerationConnections(undefined, { ...initial, routes: { ...initial.routes, image: 'one' }, profiles: [
    { id: 'one', name: '工作室', provider: 'fal', kind: 'image', enabled: true, source: 'stored', model: 'fal-ai/flux/schnell', apiKey: 'fixture-stored' },
  ] });
  const settings = () => ({ generationConnections: publicGenerationConnections({ generationConnections: config }, { env: { FAL_KEY: 'fixture-runtime' } }) });
  const { outputFiles } = await build({ stdin: { contents: `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import GenerationConnections from './ui/GenerationConnections';
    function App() {
      const [settings, setSettings] = useState(window.initial);
      const [hidden, setHidden] = useState(false);
      window.replaceSettings = setSettings;
      return <><button onClick={() => setHidden(!hidden)}>切换设置分区</button>
        <GenerationConnections settings={settings} hidden={hidden} onSave={async body => {
          const saved = await window.saveConnections(body);
          if (saved) setSettings(saved);
          return saved;
        }} /></>;
    }
    createRoot(document.getElementById('root')).render(<App />);`, loader: 'jsx', resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
    bundle: true, write: false, loader: { '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'silent' });
  const browser = await chromium.launch(browserLaunchOptions(chromium));
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [], writes = [];
  let fail = false;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh"><div id="root"></div></html>' }));
  await page.exposeFunction('saveConnections', body => {
    writes.push(body);
    if (fail) return false;
    config = updateGenerationConnections(config, body.generationConnections);
    return settings();
  });
  await page.goto('http://127.0.0.1/');
  await page.evaluate(value => { window.initial = value; }, settings());
  await page.addScriptTag({ content: outputFiles[0].text });
  const label = name => page.getByLabel(name, { exact: true });
  const button = name => page.getByRole('button', { name, exact: true });
  const save = async () => {
    await button('保存连接').click();
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some(item => item.textContent === '保存连接' && item.disabled));
  };
  assert.equal(await label('连接密钥').inputValue(), '');
  assert.doesNotMatch(await page.content(), /fixture-stored|fixture-runtime/);
  await label('连接名称').fill('默认工作室');
  await save();
  assert.deepEqual(Object.keys(writes[0]), ['generationConnections']);
  assert.equal(Object.hasOwn(writes[0].generationConnections.profiles[0], 'apiKey'), false);
  assert.equal(config.profiles[0].apiKey, 'fixture-stored');
  await label('连接密钥').fill('fixture-replacement');
  await button('切换设置分区').click();
  await button('切换设置分区').click();
  assert.equal(await label('连接密钥').inputValue(), 'fixture-replacement');
  fail = true;
  await button('保存连接').click();
  await page.getByRole('alert').waitFor();
  assert.equal(await label('连接密钥').inputValue(), 'fixture-replacement');
  fail = false;
  await save();
  assert.equal(await label('连接密钥').inputValue(), '');
  assert.equal(config.profiles[0].apiKey, 'fixture-replacement');
  await button('清除连接密钥').click();
  await save();
  assert.equal(writes.at(-1).generationConnections.profiles[0].apiKey, '');
  await button('添加连接').click();
  await label('连接密钥').fill('fixture-discard');
  await label('连接供应商').selectOption('wavespeed');
  assert.equal(await label('连接密钥').inputValue(), '');
  await label('连接供应商').selectOption('fal');
  await label('凭据来源').selectOption('environment');
  await button('设为图像默认').click();
  await save();
  assert.equal(config.routes.image, config.profiles[1].id);
  assert.equal(config.profiles[1].source, 'environment');
  assert.doesNotMatch(JSON.stringify(writes.at(-1)), /fixture-|configured/);
  await label('启用连接').uncheck();
  await save();
  assert.equal(config.profiles[1].enabled, false);
  await button('删除连接').click();
  assert.equal(await label('图像连接').inputValue(), 'off');
  await save();
  assert.equal(config.routes.image, 'off');
  assert.equal(config.profiles.length, 1);
  await label('连接名称').fill('过期草稿');
  config = updateGenerationConnections(config, { ...config, disabledProviders: ['fal'] });
  await page.evaluate(value => window.replaceSettings(value), settings());
  await page.getByText(/已在其他位置更新/).waitFor();
  assert.equal(await button('保存连接').isDisabled(), true);
  await button('放弃更改').click();
  assert.equal(await label('连接名称').inputValue(), '默认工作室');
  assert.equal(await label('fal.ai').isChecked(), false);
  assert.deepEqual(errors, []);
});
