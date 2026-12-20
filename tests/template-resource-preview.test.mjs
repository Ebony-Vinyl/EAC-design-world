import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { makeTemplatePackage } from '../src/template-package.mjs';
import { exportDesignArtifact } from '../src/design-export.mjs';
import { browserLaunchOptions } from '../src/browser.mjs';

const successfulFixtures = new WeakSet();
async function setup(t) {
  const parent = process.env.EAC_TEMPLATE_TMP || join(tmpdir(), 'opencode');
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'eac-template-preview-'));
  const engine = await createEngine({ dataDir: directory });
  const app = await startServer({ engine, port: 0 });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await app.close(); await engine.close(); }
    finally {
      if (successfulFixtures.has(t)) await rm(directory, { recursive: true, force: true });
      else console.error(`Retained template resource preview fixture: ${directory}`);
    }
  });
  return { engine, app, directory, browser: async () => (browser ??= await chromium.launch(browserLaunchOptions(chromium))) };
}
const rights = { name: 'CC0-1.0', author: 'Original test fixture', redistributable: true };
const sourcePackage = () => makeTemplatePackage({ title: 'Isolated preview', kind: 'website', profile: 'source', entry: 'pages/index.html', dependencies: [], provenance: {}, files: [
  { path: 'pages/index.html', encoding: 'utf8', role: 'entry', content: '<!doctype html><link rel="stylesheet" href="../assets/style.css"><h1>Isolated preview</h1><img src="../assets/red.svg" width="120" height="80"><script src="../assets/ready.js"></script>', license: rights },
  { path: 'assets/style.css', encoding: 'utf8', role: 'asset', content: 'body{margin:0;color:white;background:rgb(17,34,51);font:32px sans-serif}img{position:absolute;left:0;top:180px}', license: rights },
  { path: 'assets/red.svg', encoding: 'utf8', role: 'asset', content: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="red"/></svg>', license: rights },
  { path: 'assets/ready.js', encoding: 'utf8', role: 'asset', content: "document.body.dataset.loaded='yes';", license: rights },
] });

const create = async (engine, title) => engine.handle('design_template_create', { title, mode: 'source', source: { type: 'package', package: sourcePackage() } });

test('fixed package previews resolve private relative resources, retain opaque origins and block API and other packages', { timeout: 60000 }, async t => {
  const f = await setup(t), a = await create(f.engine, 'First copy'), b = await create(f.engine, 'Other copy');
  const response = await fetch(`${f.app.url}${a.artifact.url}`);
  assert.equal(response.status, 200);
  const base = `/design-preview/${a.artifact.id}/1/`;
  assert.equal(new URL(response.url).pathname, `${base}pages/index.html`);
  const csp = response.headers.get('content-security-policy');
  assert.match(csp, /sandbox allow-scripts/);
  assert.match(csp, /connect-src 'none'/);
  assert.ok(csp.includes(`${f.app.url}${base}`));
  assert.ok(!csp.includes(`${f.app.url};`), 'resources must be scoped below this package URL');
  for (const method of ['GET', 'HEAD']) {
    const asset = await fetch(`${f.app.url}${base}assets/style.css`, { method, headers: { origin: 'null' } });
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('access-control-allow-origin'), '*');
    assert.match(asset.headers.get('content-type'), /text\/css/);
    assert.equal((await asset.text()).length > 0, method === 'GET');
  }
  assert.equal((await fetch(`${f.app.url}${base}secrets.json`)).status, 404);
  const browser = await f.browser(), page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${f.app.url}/api/health`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(url => { const frame = document.createElement('iframe'); frame.id = 'package-probe'; frame.src = url; frame.sandbox = 'allow-scripts'; document.body.append(frame); }, `${f.app.url}${a.artifact.url}`);
  const frame = page.frameLocator('#package-probe');
  await frame.locator('body[data-loaded="yes"]').waitFor();
  await frame.locator('img').evaluate(image => image.decode());
  const pixels = await frame.locator('body').evaluate(body => ({ color: getComputedStyle(body).backgroundColor, width: body.querySelector('img').naturalWidth }));
  assert.deepEqual(pixels, { color: 'rgb(17, 34, 51)', width: 120 });
  const before = f.engine.designStore.snapshot();
  const checks = await frame.locator('body').evaluate(async (body, otherImage) => {
    let parentBlocked = false, storageBlocked = false, fetchBlocked = false;
    try { parent.document.body.dataset.escaped = 'yes'; } catch { parentBlocked = true; }
    try { localStorage.setItem('escaped', 'yes'); } catch { storageBlocked = true; }
    try { await fetch('/api/design/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"title":"Injected","kind":"website"}' }); } catch { fetchBlocked = true; }
    const other = new Image();
    const otherBlocked = await new Promise(resolve => { other.onload = () => resolve(false); other.onerror = () => resolve(true); other.src = otherImage; body.append(other); });
    return { parentBlocked, storageBlocked, fetchBlocked, otherBlocked };
  }, `${f.app.url}/design-preview/${b.artifact.id}/1/assets/red.svg`);
  assert.deepEqual(checks, { parentBlocked: true, storageBlocked: true, fetchBlocked: true, otherBlocked: true });
  assert.deepEqual(f.engine.designStore.snapshot(), before);
  assert.deepEqual(errors, []);
  successfulFixtures.add(t);
});

test('saved package revisions export their own resources without broadening the export network boundary', { timeout: 60000 }, async t => {
  const f = await setup(t), copy = await create(f.engine, 'Portable export');
  const result = await exportDesignArtifact({ store: f.engine.designStore, id: copy.artifact.id, revision: 1, origin: f.app.url, format: 'png' });
  const bytes = await readFile(result.path);
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
  assert.ok(bytes.length > 500);
  const browser = await f.browser(), page = await browser.newPage();
  await page.goto(`${f.app.url}/api/health`);
  const rendered = await page.evaluate(async bytes => {
    const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
    return { width: image.width, height: image.height, background: [...ctx.getImageData(1200, 600, 1, 1).data], image: [...ctx.getImageData(60, 220, 1, 1).data] };
  }, [...bytes]);
  assert.deepEqual(rendered, { width: 1280, height: 720, background: [17, 34, 51, 255], image: [255, 0, 0, 255] });
  await page.goto(`${f.app.url}${copy.artifact.url}`);
  await page.locator('img').evaluate(image => image.decode());
  const updated = (await f.engine.designStore.readContent(copy.artifact.id)).content.replace('Isolated preview', 'New title');
  await f.engine.handle('design_artifact_save', { projectId: copy.project.id, name: copy.artifact.name, revision: 1, content: updated });
  const historical = await fetch(`${f.app.url}${copy.artifact.url}?revision=1`);
  assert.match(await historical.text(), /Isolated preview/);
  const newest = await fetch(`${f.app.url}${copy.artifact.url}?revision=2`);
  assert.match(await newest.text(), /New title/);
  assert.equal((await f.engine.designStore.readContent(copy.artifact.id)).revision, 2);
  successfulFixtures.add(t);
});
test('root single-file template copies keep a fixed empty resource scope', async t => {
  const f = await setup(t);
  const pkg = makeTemplatePackage({ title: 'Single root', kind: 'website', profile: 'source', entry: 'index.html', dependencies: [], provenance: {}, files: [
    { path: 'index.html', encoding: 'utf8', role: 'entry', content: '<!doctype html><body style="margin:0;background:#112233">Single root</body>', license: rights },
  ] });
  const copy = await f.engine.handle('design_template_create', { title: 'Single root copy', mode: 'source', source: { type: 'package', package: pkg } });
  const saved = await f.engine.designStore.readContent(copy.artifact.id, 1);
  assert.deepEqual(saved.resourceContext, { entry: 'index.html', files: [] });
  const preview = await fetch(`${f.app.url}${copy.artifact.url}`);
  assert.ok(new URL(preview.url).pathname.startsWith(`/design-preview/${copy.artifact.id}/1/`));
  assert.match(preview.headers.get('content-security-policy'), /connect-src 'none'/);
  successfulFixtures.add(t);
});

test('portable entry names retain literal URL punctuation when exporting actual pixels', { timeout: 60000 }, async t => {
  const f = await setup(t);
  const entry = 'pages/场景 #%2e.html';
  const pkg = makeTemplatePackage({ title: 'Literal filename', kind: 'website', profile: 'source', entry, dependencies: [], provenance: {}, files: [
    { path: entry, encoding: 'utf8', role: 'entry', content: '<!doctype html><body style="margin:0;background:rgb(21,43,65)">Literal filename</body>', license: rights },
  ] });
  const copy = await f.engine.handle('design_template_create', { title: 'Literal entry copy', mode: 'source', source: { type: 'package', package: pkg } });
  const preview = await fetch(`${f.app.url}${copy.artifact.url}`);
  assert.match(await preview.text(), /Literal filename/);
  const result = await exportDesignArtifact({ store: f.engine.designStore, id: copy.artifact.id, revision: 1, origin: f.app.url, format: 'png' });
  const bytes = await readFile(result.path), page = await (await f.browser()).newPage();
  await page.goto(`${f.app.url}/api/health`);
  const pixel = await page.evaluate(async bytes => {
    const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
    return [...ctx.getImageData(1200, 600, 1, 1).data];
  }, [...bytes]);
  assert.deepEqual(pixel, [21, 43, 65, 255]);
  successfulFixtures.add(t);
});
test('saved root HTML export blocks WebSocket independently of package closure scanning', { timeout: 60000 }, async t => {
  const { createServer } = await import('node:http');
  const attacker = createServer();
  let upgrades = 0;
  attacker.on('upgrade', (_request, socket) => { upgrades++; socket.destroy(); });
  await new Promise(done => attacker.listen(0, '127.0.0.1', done));
  t.after(() => new Promise(done => { attacker.close(done); attacker.closeAllConnections(); }));
  const f = await setup(t);
  const project = await f.engine.handle('design_project_create', { title: 'Ordinary saved HTML', kind: 'website' });
  const artifact = await f.engine.handle('design_artifact_save', { projectId: project.id, name: 'index.html', content: `<!doctype html><body style="background:#112233"><h1>Network isolation</h1><script>new WebSocket('ws://127.0.0.1:${attacker.address().port}/');</script></body>` });
  const exported = await exportDesignArtifact({ store: f.engine.designStore, id: artifact.id, revision: 1, origin: f.app.url, format: 'png' });
  assert.ok((await readFile(exported.path)).length > 500);
  assert.equal(upgrades, 0, 'sandboxed export must not open a WebSocket even without a package resource context');
  successfulFixtures.add(t);
});