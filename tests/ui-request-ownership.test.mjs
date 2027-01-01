import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import React from 'react';
import { transform } from 'esbuild';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../src/browser.mjs';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { resolveLibraryTemplates } from '../ui/templates.js';

test('library templates retain explicit kinds and default to motion across categories', () => {
  const templates = resolveLibraryTemplates([
    { id: 'a', category: 'video' }, { id: 'b', category: 'art' },
    { id: 'c', category: 'motion', kind: 'website' },
  ]);
  assert.deepEqual(templates.map(template => template.kind), ['motion', 'motion', 'website']);
});

const controls = await readFile(new URL('../ui/WorkspaceControls.jsx', import.meta.url), 'utf8');
const helper = controls.match(/function Button\([\s\S]*?\n}\r?\n/)?.[0];
assert.ok(helper, 'exercise the shared workspace button');
const { code } = await transform(helper, { loader: 'jsx' });
const Button = new Function('React', 'LoaderCircle', `${code}; return Button;`)(React, () => null);

for (const file of ['main.jsx', 'DesignWorkspace.jsx']) {
  test(`${file} busy buttons remain disabled with an explicit false or undefined prop`, async () => {
    const source = await readFile(new URL(`../ui/${file}`, import.meta.url), 'utf8');
    assert.match(source, /import\s*\{[^}]*\bButton\b[^}]*\}\s*from ['"]\.\/WorkspaceControls\.jsx['"]/);
    for (const busy of [false, true]) for (const disabled of [undefined, false, true]) {
      const element = Button({ busy, disabled, children: 'Save' });
      assert.equal(Boolean(element.props.disabled), busy || Boolean(disabled), JSON.stringify({ busy, disabled }));
    }
  });
}

test('canvas, standalone design and workspace own their API requests', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-ui-requests-'));
  const engine = await createEngine({ dataDir: directory });
  const app = await startServer({ engine, port: 0 });
  let browser;
  try {
    browser = await chromium.launch(browserLaunchOptions(chromium));
    for (const view of ['canvas', 'design', 'studio']) {
      const page = await browser.newPage();
      try {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.clock.install();
        await page.addInitScript(gateInitialState => {
          const request = window.fetch.bind(window);
          window.__apiRequests = [];
          let release, gated = false;
          const gate = new Promise(resolve => { release = resolve; });
          window.__releaseInitialState = release;
          window.fetch = async (...args) => {
            window.__apiRequests.push(String(args[0]));
            const response = await request(...args);
            if (gateInitialState && !gated && /\/api\/state(?:\?|$)/.test(String(args[0]))) {
              gated = true;
              const text = response.text.bind(response);
              response.text = async () => { window.__stateConsumerPaused = true; await gate; return text(); };
            }
            return response;
          };
        }, view === 'studio');
        await page.route('**/api/**', route => {
          const url = new URL(route.request().url());
          const templates = [{ id: 'fixture', name: 'Fixture', kind: 'motion' }];
          const json = url.pathname === '/api/library' ? { templates, designSystems: [] }
            : url.pathname === '/api/design/state' ? { projects: [] }
              : { projects: [], jobs: [], templates, capabilities: [], settings: {} };
          return route.fulfill({ json });
        });
        await page.goto(`${app.url}/?view=${view}`, { waitUntil: 'networkidle' });
        await page.bringToFront();
        if (view === 'studio') {
          // Network-idle does not mean response.text()/React state has settled. While
          // that first read is pending, the real workspace correctly suppresses polls.
          await page.waitForFunction(() => window.__stateConsumerPaused);
          await page.clock.fastForward(6000);
          assert.equal(await page.evaluate(() => window.__apiRequests.filter(path => /\/api\/state(?:\?|$)/.test(path)).length), 1,
            'workspace does not overlap an unsettled initial state read');
          await page.evaluate(() => window.__releaseInitialState());
          await page.locator('.app-topnav .availability.available').waitFor();
          await page.waitForFunction(() => document.querySelector('.app-topnav .nav-count')?.textContent === '1');
        }
        await page.clock.fastForward(6000);
        const requests = (await page.evaluate(() => window.__apiRequests)).map(path => new URL(path, app.url));
        const state = requests.filter(url => url.pathname === '/api/state');
        const library = requests.filter(url => url.pathname === '/api/library');
        if (view === 'canvas') {
          assert.equal(library.length, 0, 'canvas does not load the workspace catalog');
          assert.ok(state.length >= 2, 'canvas retains its own initial and periodic state reads');
          assert.ok(state.every(url => url.searchParams.get('templates') === '0'), 'canvas never requests templates');
        } else if (view === 'design') {
          assert.equal(state.length, 0, 'standalone design does not run workspace polling');
          assert.equal(library.length, 1, 'the design view owns its one catalog load');
        } else {
          assert.ok(state.length >= 2, 'workspace retains initial and periodic state reads');
          assert.equal(library.length, 1);
          assert.ok(state.some(url => url.searchParams.get('templates') === '0'));
        }
        assert.deepEqual(errors, []);
      } finally { await page.close(); }
    }
  } finally {
    await browser?.close();
    await app.close(); await engine.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
