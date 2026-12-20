import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdir, mkdtemp, readFile, writeFile, copyFile, readdir, rm, unlink, link } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { DesignStore } from '../src/design-store.mjs';
import { renderTemplate } from '../src/render-template.mjs';
import { createMotionComposition, motionToHtml } from '../src/motion-composition.mjs';
import { probeMedia, runMediaProcess } from '../src/media/index.mjs';

const base = join(tmpdir(), 'opencode', 'eac-template-source-render');
const fixtureRoot = resolve(process.env.EAC_TEMPLATE_TMP || base, 'source-render');
const evidenceRoot = resolve(process.env.EAC_TEMPLATE_EVIDENCE || base, 'source-render');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const simpleHtml = '<!doctype html><html><body style="margin:0;background:rgb(17,34,51)"><div id="mark" style="width:40px;height:24px;background:rgb(240,80,40)"></div><script>window.__ready=true; window.__seek=t=>{document.getElementById("mark").style.transform="translateX("+(16+t*20)+"px)"}; window.DEMO={duration:1,fps:4};</script></body></html>';
const nestedHtml = '<!doctype html><html><head><link rel="stylesheet" href="../../styles/theme.css"></head><body><img id="mark" src="../../images/mark.svg"><script src="../../scripts/runtime.js"></script></body></html>';
const nestedResources = () => [
  { path: 'styles/theme.css', bytes: Buffer.from('@import "./palette.css"; html,body{margin:0;width:100%;height:100%;overflow:hidden} #mark{position:absolute;left:16px;top:12px;width:40px;height:24px}'), mime: 'text/css' },
  { path: 'styles/palette.css', bytes: Buffer.from('body{background:rgb(17,34,51)}'), mime: 'text/css' },
  { path: 'images/mark.svg', bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="24"><rect width="40" height="24" fill="rgb(240,80,40)"/></svg>'), mime: 'image/svg+xml' },
  { path: 'scripts/runtime.js', bytes: Buffer.from('window.DEMO={duration:1,fps:4}; window.__seek=t=>{document.getElementById("mark").style.left=(16+t*20)+"px"}; Promise.all([...document.images].map(image=>image.decode())).then(()=>{window.__ready=true});'), mime: 'text/javascript' },
];

async function fixture(t, fn) {
  await mkdir(fixtureRoot, { recursive: true });
  await mkdir(evidenceRoot, { recursive: true });
  const directory = await mkdtemp(join(fixtureRoot, 'case-'));
  let store, passed = false;
  try {
    store = await new DesignStore(join(directory, 'store')).init();
    await fn({ store, directory });
    await store.flush();
    passed = true;
  } catch (error) {
    const log = JSON.stringify({ test: t.name, node: process.version, browser: process.env.EAC_BROWSER,
      directory, error: error.stack, snapshot: store?.snapshot() }, null, 2);
    await writeFile(join(directory, 'failure.json'), log);
    await writeFile(join(evidenceRoot, `${directory.split(/[\\/]/).at(-1)}-failure.json`), log);
    t.diagnostic(`Retained source-render fixture: ${directory}`);
    throw error;
  } finally {
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const create = (store, overrides = {}) => store.createFromTemplate({ title: 'Original source-render fixture', kind: 'motion',
  editor: 'source', provenance: { source: 'original test fixture', license: 'CC0-1.0' },
  name: 'film.html', content: simpleHtml, ...overrides });
const options = (store, copy, directory, overrides = {}) => ({ designSource: { store, id: copy.artifact.id, revision: 1 },
  width: 160, height: 96, outputPath: join(directory, 'out', 'film.mp4'), ...overrides });

async function existingOutput(path) {
  await mkdir(dirname(path), { recursive: true });
  await runMediaProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=160x96:r=4:d=0.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path]);
  assert.equal((await probeMedia(path)).hasVideo, true);
  await writeFile(join(dirname(path), 'template-report.json'), '{"previouslyPublished":true}');
  return { bytes: await readFile(path), report: await readFile(join(dirname(path), 'template-report.json')) };
}
async function assertPreserved(path, previous) {
  assert.equal(hash(await readFile(path)), hash(previous.bytes));
  assert.deepEqual(await readFile(join(dirname(path), 'template-report.json')), previous.report);
  assert.deepEqual((await readdir(dirname(path))).sort(), ['film.mp4', 'template-report.json']);
}

async function decodedFrame(path, frame = 0) {
  const { stdout } = await runMediaProcess('ffmpeg', ['-v', 'error', '-xerror', '-i', path, '-vf', `select=eq(n\\,${frame})`,
    '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBytes: 160 * 96 * 3 + 100 });
  assert.equal(stdout.length, 160 * 96 * 3);
  return stdout;
}
function colorAt(bytes, x, y) {
  const color = [0, 0, 0];
  for (let dy = 0; dy < 8; dy++) for (let dx = 0; dx < 8; dx++) {
    const index = ((y + dy) * 160 + x + dx) * 3;
    color.forEach((_, channel) => { color[channel] += bytes[index + channel] / 64; });
  }
  return color.map(value => Math.round(value));
}
function assertColor(actual, expected) {
  assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) <= 7), `decoded color ${actual} differs from ${expected}`);
}

test('pinned nested source r1 renders an actual decoded H.264 video with CSS and image colors after r2 exists', { timeout: 60000 }, t => fixture(t, async ({ store, directory }) => {
  const copy = await create(store, { entryPath: 'scenes/nested #%/index#%.html', content: nestedHtml, resources: nestedResources() });
  await store.saveArtifact({ projectId: copy.project.id, name: 'film.html', revision: 1,
    content: simpleHtml.replace('rgb(17,34,51)', 'rgb(200,210,220)') });
  const settings = options(store, copy, directory);
  const report = await renderTemplate(settings);
  assert.equal(report.artifactId, copy.artifact.id);
  assert.equal(report.sourceRevision, 1);
  assert.equal(report.source, store.fileFor(copy.artifact.id, 1).path);
  assert.equal(await readFile(report.source, 'utf8'), nestedHtml);
  assert.equal(report.resourceScope, `/design-preview/${copy.artifact.id}/1/`);
  assert.equal(report.duration, 1);
  assert.equal(report.fps, 4);
  assert.equal(report.deterministic, true);
  assert.equal(report.qa.ok, true);
  assert.equal(report.productionReady, true);
  assert.equal(report.referencePreview, false);
  assert.deepEqual(report.missingAssets, []);
  const probe = await probeMedia(report.path);
  const video = probe.streams.find(stream => stream.codec_type === 'video');
  assert.equal(video.codec_name, 'h264');
  assert.equal(video.width, 160); assert.equal(video.height, 96);
  assert.equal(probe.fps, 4); assert.equal(probe.duration, 1);
  assert.equal(Number(video.nb_frames), 4);
  await runMediaProcess('ffmpeg', ['-v', 'error', '-xerror', '-i', report.path, '-f', 'null', '-']);
  const first = await decodedFrame(report.path), last = await decodedFrame(report.path, 3);
  const background = colorAt(first, 120, 70), image = colorAt(first, 24, 20);
  assertColor(background, [17, 34, 51]); assertColor(image, [240, 80, 40]);
  assertColor(colorAt(last, 20, 20), [17, 34, 51]);
  assertColor(colorAt(last, 40, 20), [240, 80, 40]);
  assert.equal((await store.readContent(copy.artifact.id)).revision, 2);
  assert.deepEqual((await readdir(dirname(report.path))).sort(), ['film.mp4', 'template-report.json']);
  await copyFile(report.path, join(evidenceRoot, 'nested-r1.mp4'));
  await copyFile(report.source, join(evidenceRoot, 'nested-r1-source.html'));
  await writeFile(join(evidenceRoot, 'nested-r1-receipt.json'), JSON.stringify({ node: process.version, browser: process.env.EAC_BROWSER,
    report, probe, decodedColors: { background, image }, sha256: hash(await readFile(report.path)), sourceSha256: hash(Buffer.from(nestedHtml)) }, null, 2));
}));

test('a single-file root package with an explicit empty context keeps its encoded entry and renders video', { timeout: 30000 }, t => fixture(t, async ({ store, directory }) => {
  const copy = await create(store, { entryPath: 'film#%.html', resources: [] });
  assert.deepEqual(copy.artifact.resourceContext, { entry: 'film#%.html', files: [] });
  const report = await renderTemplate(options(store, copy, directory));
  assert.equal(report.sourceRevision, 1);
  assert.equal(report.qa.ok, true);
  assert.equal((await probeMedia(report.path)).streams[0].codec_name, 'h264');
  assertColor(colorAt(await decodedFrame(report.path), 120, 70), [17, 34, 51]);
}));

test('design rendering requires a real store, fixed HTML revision and explicit integer viewport', t => fixture(t, async ({ store, directory }) => {
  const copy = await create(store), settings = options(store, copy, directory);
  for (const storeValue of [{}, JSON.parse(JSON.stringify(store)), { readContent: () => simpleHtml }]) {
    await assert.rejects(renderTemplate({ ...settings, designSource: { store: storeValue, id: copy.artifact.id, revision: 1 } }), /DesignStore/);
  }
  for (const revision of [undefined, 0, -1, 1.5, '1', NaN]) {
    await assert.rejects(renderTemplate({ ...settings, designSource: { store, id: copy.artifact.id, revision } }), /固定 revision/);
  }
  for (const value of [undefined, null, 15, 4097, 160.5, '160', NaN, Infinity]) {
    for (const field of ['width', 'height']) await assert.rejects(renderTemplate({ ...settings, [field]: value }), /16 至 4096 的整数/);
  }
  for (const [name, content] of [['text.md', '# Not HTML'], ['shape.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>']]) {
    const other = await create(store, { name, content });
    await assert.rejects(renderTemplate(options(store, other, directory)), /仅支持 HTML/);
  }
  const native = await create(store, { editor: 'native', content: motionToHtml(createMotionComposition()) });
  await assert.rejects(renderTemplate(options(store, native, directory)), /render-motion/);
  await assert.rejects(renderTemplate({ ...settings, templateId: 'motion-promo-film' }), /不能.*混用/);
  await assert.rejects(readFile(settings.outputPath), { code: 'ENOENT' });
}));

test('tampered and missing declared resources fail before publication and preserve a real old MP4', { timeout: 30000 }, t => fixture(t, async ({ store, directory }) => {
  const copy = await create(store, { entryPath: 'scenes/nested/index.html', content: nestedHtml, resources: nestedResources() });
  const settings = options(store, copy, directory), previous = await existingOutput(settings.outputPath);
  const file = await store.resourceFile(copy.artifact.id, 1, 'styles/palette.css');
  const original = await readFile(file.path);
  await writeFile(file.path, Buffer.alloc(original.length, 120));
  await assert.rejects(renderTemplate(settings), /SHA-256|校验/);
  await assertPreserved(settings.outputPath, previous);
  await writeFile(file.path, original);
  await unlink(file.path);
  await assert.rejects(renderTemplate(settings), { code: 'ENOENT' });
  await assertPreserved(settings.outputPath, previous);
}));

test('runtime missing resources and absent seek/readiness are real failures without static-video publication', { timeout: 45000 }, t => fixture(t, async ({ store, directory }) => {
  const copy = await create(store, { content: simpleHtml.replace('<div id="mark"', '<img src="missing.png"><div id="mark"') });
  const settings = options(store, copy, directory), previous = await existingOutput(settings.outputPath);
  await assert.rejects(renderTemplate(settings), /资源加载|请求边界/);
  await assertPreserved(settings.outputPath, previous);
  const noSeek = await create(store, { content: '<!doctype html><body style="background:teal"><script>window.__ready=true</script>' });
  await assert.rejects(renderTemplate(options(store, noSeek, directory)), /__ready.*__seek/);
  await assertPreserved(settings.outputPath, previous);
  const noReady = await create(store, { content: '<!doctype html><body style="background:teal"><script>window.__seek=()=>{}</script>' });
  await assert.rejects(renderTemplate(options(store, noReady, directory)), /未就绪/);
  await assertPreserved(settings.outputPath, previous);
}));

test('the private server lists only the pinned package and its CSP keeps a real browser opaque with fetch/forms blocked', { timeout: 30000 }, t => fixture(t, async ({ store, directory }) => {
  const content = simpleHtml.replace('window.__ready=true;', `window.__ready=true;
    let opaque=false; try { localStorage.setItem('escape','yes'); } catch { opaque=true; }
    if(!opaque) throw new Error('Source origin was not opaque');
    const form=document.createElement('form'); form.method='post'; form.action='/api/state'; document.body.append(form); form.submit();
    const originalSeek=window.__seek;
  `).replace('window.DEMO=', `window.fetchBlocked=fetch('/api/state').then(()=>false,()=>true); const render=window.__seek;
    window.__seek=async t=>{if(!await window.fetchBlocked)throw new Error('Fetch escaped'); render(t)}; window.DEMO=`);
  const copy = await create(store, { content, entryPath: 'scenes/nested/index.html', resources: nestedResources() });
  await store.saveArtifact({ projectId: copy.project.id, name: copy.artifact.name, revision: 1, content: simpleHtml });
  let server, formPosts = 0;
  const createServer = http.createServer;
  t.mock.method(http, 'createServer', handler => {
    server = createServer((req, res) => { if (req.method === 'POST' && req.url === '/api/state') formPosts++; handler(req, res); });
    return server;
  });
  const launch = chromium.launch;
  const statuses = {};
  t.mock.method(chromium, 'launch', async function (...args) {
    const origin = `http://127.0.0.1:${server.address().port}`, scope = `/design-preview/${copy.artifact.id}/1/`;
    const response = await fetch(`${origin}${scope}scenes/nested/index.html`);
    assert.equal(response.status, 200);
    const csp = response.headers.get('content-security-policy');
    assert.match(csp, /sandbox allow-scripts/); assert.doesNotMatch(csp, /allow-same-origin|allow-forms/);
    assert.match(csp, /connect-src 'none'/); assert.match(csp, /form-action 'none'/);
    assert.ok(csp.includes(`${origin}${scope}`));
    for (const path of ['/api/state', '/vendor/secret.js', '/node_modules/private.js', '/projects.json', '/__film.html',
      `/design-preview/${copy.artifact.id}/2/scenes/nested/index.html`, `${scope}unlisted.css`]) {
      statuses[path] = (await fetch(`${origin}${path}`)).status;
      assert.equal(statuses[path], 404, path);
    }
    assert.equal((await fetch(`${origin}${scope}styles/theme.css`)).status, 200);
    assert.equal((await fetch(`${origin}${scope}styles/theme.css`, { method: 'POST' })).status, 405);
    return launch.apply(this, args);
  });
  const report = await renderTemplate(options(store, copy, directory));
  assert.equal(report.qa.ok, true); assert.equal(report.sourceRevision, 1);
  assert.equal(formPosts, 0, 'the sandboxed page must never submit its form');
  await writeFile(join(evidenceRoot, 'server-scope.json'), JSON.stringify(statuses, null, 2));
}));

test('real browser routing blocks another revision and another origin before any network access', { timeout: 30000 }, t => fixture(t, async ({ store, directory }) => {
  let outsideRequests = 0;
  const outside = http.createServer((_req, res) => { outsideRequests++; res.end('outside'); });
  await new Promise(done => outside.listen(0, '127.0.0.1', done));
  try {
    const copy = await create(store), settings = options(store, copy, directory), previous = await existingOutput(settings.outputPath);
    const createServer = http.createServer;
    let server;
    t.mock.method(http, 'createServer', (...args) => { server = createServer(...args); return server; });
    const launch = chromium.launch;
    const attempts = [];
    t.mock.method(chromium, 'launch', async function (...args) {
      const browser = await launch.apply(this, args), newContext = browser.newContext.bind(browser);
      t.mock.method(browser, 'newContext', async contextOptions => {
        assert.equal(contextOptions.serviceWorkers, 'block');
        const context = await newContext(contextOptions), route = context.route.bind(context);
        t.mock.method(context, 'route', async (...routeArgs) => {
          await route(...routeArgs);
          const page = await context.newPage();
          for (const url of [`http://127.0.0.1:${outside.address().port}/outside`,
            `http://127.0.0.1:${server.address().port}/design-preview/${copy.artifact.id}/2/index.html`,
            `http://127.0.0.1:${server.address().port}/api/state`]) {
            await assert.rejects(page.goto(url, { timeout: 5000 }), /ERR_BLOCKED_BY_CLIENT|ERR_FAILED/);
            attempts.push(url);
          }
          // Edge 151 can keep close() pending after aborted main navigations.
          // The renderer owns this context and closes all pages with its browser.
        });
        return context;
      });
      return browser;
    });
    const controller = new AbortController();
    const safety = setTimeout(() => controller.abort(), 12000);
    try { await assert.rejects(renderTemplate({ ...settings, signal: controller.signal }), /请求边界/); }
    finally { clearTimeout(safety); }
    assert.equal(attempts.length, 3);
    assert.equal(outsideRequests, 0);
    await assertPreserved(settings.outputPath, previous);
    await writeFile(join(evidenceRoot, 'browser-route-denials.json'), JSON.stringify({ attempts, outsideRequests }, null, 2));
  } finally { await new Promise(done => { outside.close(done); outside.closeAllConnections(); }); }
}));

test('a real HTTP redirect from a permitted package URL cannot escape the browser route', { timeout: 30000 }, t => fixture(t, async ({ store, directory }) => {
  let outsideRequests = 0;
  const outside = http.createServer((_req, res) => { outsideRequests++; res.end(simpleHtml); });
  await new Promise(done => outside.listen(0, '127.0.0.1', done));
  try {
    const copy = await create(store), settings = options(store, copy, directory), previous = await existingOutput(settings.outputPath);
    const createServer = http.createServer;
    t.mock.method(http, 'createServer', handler => createServer((req, res) => {
      if (req.url.endsWith('/index.html')) {
        res.writeHead(302, { location: `http://127.0.0.1:${outside.address().port}/outside` }); res.end();
      } else handler(req, res);
    }));
    await assert.rejects(renderTemplate(settings), /ERR_BLOCKED_BY_CLIENT|ERR_FAILED/);
    assert.equal(outsideRequests, 0);
    await assertPreserved(settings.outputPath, previous);
  } finally { await new Promise(done => { outside.close(done); outside.closeAllConnections(); }); }
}));

test('real FFmpeg encoding failures preserve the previous MP4 and native runner cancellation closes its encoder', { timeout: 45000 }, t => fixture(t, async ({ store, directory }) => {
  const copy = await create(store), settings = options(store, copy, directory), previous = await existingOutput(settings.outputPath);
  await assert.rejects(renderTemplate({ ...settings, audioPath: join(directory, 'missing.wav') }), /Template encoding failed/);
  await assertPreserved(settings.outputPath, previous);
  const controller = new AbortController();
  const spawn = childProcess.spawn;
  let encoder, closed = false;
  t.mock.method(childProcess, 'spawn', (...args) => {
    const child = spawn(...args);
    if (args[0] === 'ffmpeg' && args[1].at(-1).endsWith('render.mp4')) {
      encoder = child;
      child.once('spawn', () => controller.abort());
      child.once('close', () => { closed = true; });
    }
    return child;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(renderTemplate({ ...settings, signal: controller.signal }), { name: 'AbortError' });
    assert.ok(encoder, 'a real ffmpeg encoder started'); assert.equal(closed, true);
    assert.throws(() => process.kill(encoder.pid, 0), { code: 'ESRCH' });
    await assertPreserved(settings.outputPath, previous);
  } finally { controller.abort(); t.mock.restoreAll(); syncBuiltinESMExports(); }
}));

test('pre-cancellation and an output alias cannot write into immutable source resources', t => fixture(t, async ({ store, directory }) => {
  const copy = await create(store, { resources: [{ path: 'untouched.mp4', bytes: Buffer.from('immutable resource bytes') }] });
  const resource = await store.resourceFile(copy.artifact.id, 1, 'untouched.mp4');
  const previous = await readFile(resource.path);
  await assert.rejects(renderTemplate(options(store, copy, directory, { outputPath: resource.path })), /不能替换源文件或资源/);
  const alias = join(directory, 'alias.mp4');
  await link(resource.path, alias);
  await assert.rejects(renderTemplate(options(store, copy, directory, { outputPath: alias })), /不能替换源文件或资源/);
  assert.deepEqual(await readFile(resource.path), previous);
  await assert.rejects(renderTemplate(options(store, copy, directory, { signal: AbortSignal.abort() })), { name: 'AbortError' });
  await assert.rejects(readdir(join(directory, 'out')), { code: 'ENOENT' });
}));

test('the existing templateId and custom htmlPath renderer still produces a QA-checked video', { timeout: 30000 }, t => fixture(t, async ({ directory }) => {
  const htmlPath = join(directory, 'legacy-film.html');
  await writeFile(htmlPath, simpleHtml);
  const report = await renderTemplate({ templateId: 'motion-promo-film', htmlPath, outputPath: join(directory, 'legacy', 'film.mp4'),
    duration: 0.5, fps: 4, scale: 0.2 });
  assert.equal(report.templateId, 'motion-promo-film'); assert.equal(report.source, htmlPath);
  assert.equal(report.qa.ok, true); assert.equal(report.productionReady, true);
  assert.equal('sourceRevision' in report, false);
  assert.equal((await probeMedia(report.path)).hasVideo, true);
}));

test('secondary source documents retain opaque sandboxing after real navigation', { timeout: 30000 }, t => fixture(t, async ({ store, directory }) => {
  const observed = [], headers = {};
  let renderError, report;
  try {
    const secondary = simpleHtml.replace('window.__ready=true;', `
      window.sandboxOpaque=false;
      try { localStorage.setItem('source-navigation-probe','yes'); } catch { window.sandboxOpaque=true; }
      window.__ready=true;
    `);
    const copy = await create(store, { entryPath: 'index.html', content: '<!doctype html><script>location.replace("./secondary.html")</script>', resources: [
      { path: 'secondary.html', bytes: Buffer.from(secondary) },
      { path: 'secondary.svg', bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="red"/></svg>') },
    ] });
    const createServer = http.createServer;
    let server;
    t.mock.method(http, 'createServer', (...args) => { server = createServer(...args); return server; });
    const launch = chromium.launch;
    t.mock.method(chromium, 'launch', async function (...args) {
      const origin = `http://127.0.0.1:${server.address().port}`, scope = `/design-preview/${copy.artifact.id}/1/`;
      for (const path of ['secondary.html', 'secondary.svg']) {
        const response = await fetch(origin + scope + path);
        headers[path] = { status: response.status, csp: response.headers.get('content-security-policy') };
      }
      const browser = await launch.apply(this, args), newContext = browser.newContext.bind(browser);
      t.mock.method(browser, 'newContext', async (...contextArgs) => {
        const context = await newContext(...contextArgs), newPage = context.newPage.bind(context);
        t.mock.method(context, 'newPage', async (...pageArgs) => {
          const page = await newPage(...pageArgs), screenshot = page.screenshot.bind(page);
          t.mock.method(page, 'screenshot', async (...captureArgs) => {
            observed.push(await page.evaluate(() => ({ url: location.href, origin: self.origin, opaque: window.sandboxOpaque })));
            return screenshot(...captureArgs);
          });
          return page;
        });
        return context;
      });
      return browser;
    });
    try { report = await renderTemplate(options(store, copy, directory)); }
    catch (error) { renderError = error.message; }
    await writeFile(join(evidenceRoot, 'secondary-document-isolation.json'), JSON.stringify({ observed, headers, renderError, report }, null, 2));
    assert.equal(renderError, undefined, renderError);
    assert.equal(report.qa.ok, true);
    assert.ok(observed.length >= 3, 'real secondary document reached frame capture');
    assert.ok(observed.every(row => row.url.endsWith('/secondary.html') && row.opaque === true && row.origin === 'null'), JSON.stringify(observed));
    for (const [path, response] of Object.entries(headers)) {
      assert.equal(response.status, 200);
      assert.match(response.csp, /sandbox/);
      assert.doesNotMatch(response.csp, /allow-same-origin|allow-forms/);
      assert.ok(response.csp.includes("default-src 'none'"), path);
    }
  } finally { t.mock.restoreAll(); }
}));
test('saved source has an independent WebSocket route guard when a document response omits CSP', { timeout: 30000 }, t => fixture(t, async ({ store, directory }) => {
  const attacker = http.createServer();
  let upgrades = 0;
  attacker.on('upgrade', (_request, socket) => { upgrades++; socket.destroy(); });
  await new Promise(done => attacker.listen(0, '127.0.0.1', done));
  try {
    const copy = await create(store, { content: simpleHtml.replace('window.__ready=true;', `window.__ready=true; const socket=new WebSocket('ws://127.0.0.1:${attacker.address().port}/'); socket.onerror=()=>{};`) });
    const createServer = http.createServer;
    t.mock.method(http, 'createServer', handler => createServer((request, response) => {
      const writeHead = response.writeHead.bind(response);
      response.writeHead = (status, headers) => {
        const withoutPolicy = { ...headers };
        delete withoutPolicy['content-security-policy'];
        return writeHead(status, withoutPolicy);
      };
      handler(request, response);
    }));
    const settings = options(store, copy, directory), previous = await existingOutput(settings.outputPath);
    await assert.rejects(renderTemplate(settings), /WebSocket/);
    assert.equal(upgrades, 0);
    await assertPreserved(settings.outputPath, previous);
  } finally { await new Promise(done => { attacker.close(done); attacker.closeAllConnections(); }); }
}));
