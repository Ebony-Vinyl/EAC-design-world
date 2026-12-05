import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { setDefaultResultOrder } from 'node:dns';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../src/browser.mjs';
import { templates } from '../src/catalog.mjs';
import { createEngine } from '../src/engine.mjs';
import { previewCsp } from '../src/preview-policy.mjs';
import { startServer } from '../src/server.mjs';

// startServer binds IPv4; exercise real localhost URLs without an IPv6-first lookup.
setDefaultResultOrder('ipv4first');

async function withServer(run) {
  const directory = await mkdtemp(join(tmpdir(), 'eac-preview-http-'));
  const engine = await createEngine({ dataDir: directory });
  const app = await startServer({ engine, port: 0 });
  try { return await run(engine, app, directory); }
  finally {
    await app.close();
    await engine.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('HTTP previews share the browser policy and preserve HEAD and download semantics', { timeout: 45000 }, t => withServer(async (engine, app, directory) => {
  const project = await engine.handle('design_project_create', { title: 'Policy fixtures', kind: 'website' });
  const imported = await engine.handle('project_create', { title: 'Imported policy fixtures' });
  const fixtures = [
    { name: 'page.html', kind: 'html', type: 'text/html; charset=utf-8', content: '<!doctype html><h1>Preview 中文</h1>' },
    { name: 'image.svg', kind: 'svg', type: 'image/svg+xml', content: '<svg xmlns="http://www.w3.org/2000/svg"><text>Preview</text></svg>' },
    { name: 'notes.md', kind: 'markdown', type: 'text/markdown; charset=utf-8', content: '# Preview 中文' },
  ];
  for (const fixture of fixtures) {
    const file = join(directory, fixture.name);
    await writeFile(file, fixture.content);
    fixture.path = await realpath(file);
  }
  // Seed persisted imported paths: HTML is not a probeable video/audio import.
  await engine.store.updateProject(imported.id, value => {
    value.assets = fixtures.map(({ name, path }) => ({ id: name, name, path, kind: 'image' }));
  });
  const alias = app.url.replace('127.0.0.1', 'localhost');
  for (const fixture of fixtures) {
    await t.test(`saved ${fixture.kind}`, async () => {
      const artifact = await engine.handle('design_artifact_save', { projectId: project.id, name: fixture.name, content: fixture.content });
      for (const method of ['GET', 'HEAD']) {
        const response = await fetch(`${app.url}${artifact.url}`, { method });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-security-policy'), previewCsp(fixture.kind, app.url));
        assert.equal(response.headers.get('content-type'), fixture.type);
        assert.equal(response.headers.get('content-length'), String(Buffer.byteLength(fixture.content)));
        assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('content-disposition'), null);
        assert.equal(await response.text(), method === 'HEAD' ? '' : fixture.content);
      }
      for (const method of ['GET', 'HEAD']) {
        const response = await fetch(`${app.url}${artifact.downloadUrl}`, { method });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-security-policy'), null);
        assert.match(response.headers.get('content-disposition'), /^attachment;/);
        assert.equal(response.headers.get('content-length'), String(Buffer.byteLength(fixture.content)));
        assert.equal(await response.text(), method === 'HEAD' ? '' : fixture.content);
      }
    });
    await t.test(`imported ${fixture.kind}`, async () => {
      for (const method of ['GET', 'HEAD']) {
        for (const download of ['', '&download=1']) {
          const response = await fetch(`${alias}/api/files?path=${encodeURIComponent(fixture.path)}${download}`, { method });
          assert.equal(response.status, 200);
          const sandboxed = fixture.kind !== 'markdown';
          assert.equal(response.headers.get('content-security-policy'), sandboxed ? previewCsp(fixture.kind, app.url) : null);
          assert.equal(response.headers.get('content-type'), fixture.type);
          assert.equal(response.headers.get('content-length'), String(Buffer.byteLength(fixture.content)));
          assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
          assert.equal(response.headers.get('content-disposition')?.startsWith('attachment;') ?? false, !sandboxed && Boolean(download));
          assert.equal(await response.text(), method === 'HEAD' ? '' : fixture.content);
        }
      }
    });
  }
  await t.test('optional template assetBase is limited to the current service origin', async () => {
    // Exercise this route even when optional source packs are not installed.
    const template = { id: 'preview-policy-fixture', source: 'motion-web' };
    templates.push(template);
    try {
      const project = await engine.handle('design_project_create', { title: 'Optional policy fixture', kind: 'motion', templateId: template.id });
      const content = `<base href="${app.url}/vendor/motion-web/"><h1>Local assets</h1>`;
      const artifact = await engine.handle('design_artifact_save', { projectId: project.id, name: 'optional.html', content });
      for (const method of ['GET', 'HEAD']) {
        const response = await fetch(`${app.url}${artifact.url}`, { method });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-security-policy'), previewCsp('html', app.url, app.url));
        assert.equal(response.headers.get('content-length'), String(Buffer.byteLength(content)));
        assert.equal(await response.text(), method === 'HEAD' ? '' : content);
      }
    } finally { templates.splice(templates.indexOf(template), 1); }
  });
}));

test('real HTTP previews block other loopback ports while current-port aliases load in an opaque origin', { timeout: 60000 }, () => withServer(async (engine, app, directory) => {
  const outputRoot = join(directory, 'outputs');
  await mkdir(outputRoot);
  await engine.settingsUpdate({ outputRoot });
  const files = {
    'asset.js': 'window.localScripts = (window.localScripts || 0) + 1;',
    'asset.css': '.probe { color: rgb(1, 2, 3); }',
    'asset.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>',
  };
  for (const [name, content] of Object.entries(files)) await writeFile(join(outputRoot, name), content);
  const fileUrl = name => `/api/files?path=${encodeURIComponent(join(outputRoot, name))}`;
  let hits = 0, browser;
  const collector = http.createServer((request, response) => {
    hits++;
    if (request.url.endsWith('.js')) { response.setHeader('content-type', 'text/javascript'); response.end('window.foreignScript = true;'); }
    else if (request.url.endsWith('.css')) { response.setHeader('content-type', 'text/css'); response.end('.probe { color: red !important; }'); }
    else { response.setHeader('content-type', 'image/svg+xml'); response.end(files['asset.svg']); }
  });
  await new Promise(done => collector.listen(0, '127.0.0.1', done));
  try {
    const local = [app.url, app.url.replace('127.0.0.1', 'localhost')];
    const foreign = local.map(origin => `${new URL(origin).protocol}//${new URL(origin).hostname}:${collector.address().port}`);
    const content = `<!doctype html><html><head><script>
      window.violations = [];
      addEventListener('securitypolicyviolation', event => violations.push({ directive: event.effectiveDirective, uri: event.blockedURI }));
    </script>${local.map(origin => `<link rel="stylesheet" href="${origin}${fileUrl('asset.css')}">`).join('')}
      ${foreign.map(origin => `<link rel="stylesheet" href="${origin}/asset.css">`).join('')}</head><body>
      <p class="probe">Local assets</p>
      ${local.map(origin => `<img class="local" src="${origin}${fileUrl('asset.svg')}"><script src="${origin}${fileUrl('asset.js')}"></script>`).join('')}
      ${foreign.map(origin => `<img class="foreign" src="${origin}/asset.svg"><script src="${origin}/asset.js"></script>`).join('')}
      <script>
        try { parent.document.body.dataset.escaped = 'yes'; } catch { document.body.dataset.parentBlocked = 'yes'; }
        try { localStorage.setItem('escaped', 'yes'); } catch { document.body.dataset.storageBlocked = 'yes'; }
        Promise.all(${JSON.stringify([...local, ...foreign])}.map(origin => fetch(origin + '/api/health', {mode:'no-cors'}).then(() => 'sent', () => 'blocked')))
          .then(results => { window.fetchResults = results; });
      </script></body></html>`;
    const project = await engine.handle('design_project_create', { title: 'Browser policy', kind: 'website' });
    const artifact = await engine.handle('design_artifact_save', { projectId: project.id, name: 'probe.html', content });
    await writeFile(join(outputRoot, 'probe.html'), content);
    // The service binds IPv4; pin localhost so IPv6 DNS ordering cannot mimic a CSP block.
    browser = await chromium.launch({ ...browserLaunchOptions(chromium), args: ['--host-resolver-rules=MAP localhost 127.0.0.1'] });
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(`${app.url}/api/health`);
    for (const path of [artifact.url, fileUrl('probe.html')]) {
      const element = await page.evaluateHandle(src => {
        const frame = document.createElement('iframe');
        frame.src = src;
        document.body.append(frame);
        return frame;
      }, `${app.url}${path}`);
      const frame = await element.asElement().contentFrame();
      await frame.waitForFunction(() => document.readyState === 'complete' && window.fetchResults?.length === 4);
      await frame.locator('img.local').evaluateAll(images => Promise.all(images.map(image => image.decode())));
      const result = await frame.evaluate(() => ({
        origin: self.origin, parentBlocked: document.body.dataset.parentBlocked, storageBlocked: document.body.dataset.storageBlocked,
        localScripts: window.localScripts, foreignScript: Boolean(window.foreignScript), color: getComputedStyle(document.querySelector('.probe')).color,
        localImages: [...document.querySelectorAll('img.local')].map(image => image.naturalWidth),
        foreignImages: [...document.querySelectorAll('img.foreign')].map(image => image.naturalWidth),
        fetchResults: window.fetchResults, violations: window.violations,
      }));
      assert.equal(result.origin, 'null');
      assert.equal(result.parentBlocked, 'yes');
      assert.equal(result.storageBlocked, 'yes');
      assert.equal(result.localScripts, 2);
      assert.equal(result.foreignScript, false);
      assert.equal(result.color, 'rgb(1, 2, 3)');
      assert.deepEqual(result.localImages, [8, 8]);
      assert.deepEqual(result.foreignImages, [0, 0]);
      assert.deepEqual(result.fetchResults, ['blocked', 'blocked', 'blocked', 'blocked']);
      for (const origin of foreign) {
        for (const [directive, extension] of [['script-src-elem', 'js'], ['style-src-elem', 'css'], ['img-src', 'svg']]) {
          assert.ok(result.violations.some(value => value.directive === directive && value.uri === `${origin}/asset.${extension}`), JSON.stringify(result));
        }
      }
      assert.equal(hits, 0);
      assert.equal(await page.locator('body').getAttribute('data-escaped'), null);
      await element.evaluate(frame => frame.remove());
      await element.dispose();
    }
  } finally {
    await browser?.close();
    await new Promise(done => { collector.close(done); collector.closeAllConnections(); });
  }
}));
