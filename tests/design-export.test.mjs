import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import http from 'node:http';
import { exportDesignArtifact } from '../src/design-export.mjs';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../src/browser.mjs';

async function fixtureDirectory(prefix) {
  const parent = process.env.EAC_TEMPLATE_TMP || tmpdir();
  await mkdir(parent, { recursive: true });
  return mkdtemp(join(parent, prefix));
}

async function pngPixel(path, x, y) {
  const browser = await chromium.launch(browserLaunchOptions(chromium));
  try {
    const page = await browser.newPage();
    return await page.evaluate(async ({ bytes, x, y }) => {
      const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
      return [...context.getImageData(x, y, 1, 1).data];
    }, { bytes: [...await readFile(path)], x, y });
  } finally { await browser.close(); }
}

test('real HTML deck exports PDF, PNG and a two-slide PowerPoint with explicit image fidelity', { timeout: 120000 }, async () => {
  const directory = await fixtureDirectory('eac-design-export-');
  const engine = await createEngine({ dataDir: directory });
  const app = await startServer({ engine, port: 0 });
  let passed = false;
  try {
    const project = await engine.handle('design_project_create', { title: 'Two slides', kind: 'deck' });
    const artifact = await engine.handle('design_artifact_save', { projectId: project.id, name: '演示稿.html', content: '<!doctype html><style>body{margin:0}.slide{width:1280px;height:720px;background:#227b70;color:white;font:64px system-ui}</style><section class="slide">One</section><section class="slide" style="background:#222">Two</section>' });
    for (const format of ['pdf', 'png', 'pptx']) {
      const response = await fetch(`${app.url}/api/design/artifacts/${artifact.id}/export/${format}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision: 1 }) });
      assert.equal(response.status, 201, `${format} export: ${await response.clone().text()}`);
      const result = await response.json();
      const download = await fetch(`${app.url}${result.url}`);
      assert.equal(download.status, 200);
      assert.match(download.headers.get('content-disposition'), /attachment/);
      const bytes = Buffer.from(await download.arrayBuffer());
      assert.ok(bytes.length > 500);
      if (format === 'pdf') assert.equal(bytes.subarray(0, 4).toString(), '%PDF');
      if (format === 'png') assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
      if (format === 'pptx') {
        assert.equal(bytes.subarray(0, 2).toString(), 'PK');
        assert.equal(result.slides, 2);
        assert.equal(result.editableElements, false);
        assert.match(result.warning, /整页图像/);
        const { default: JSZip } = await import('jszip');
        const zip = await JSZip.loadAsync(bytes);
        const slides = Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name));
        assert.equal(slides.length, 2);
        assert.match(await zip.file(slides[0]).async('string'), /<p:pic>/);
      }
    }
    assert.equal((await engine.designStore.readContent(artifact.id)).revision, 1);
    passed = true;
  } finally {
    try { await app.close(); await engine.close(); }
    finally {
      if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      else console.error(`Retained design export failure: ${directory}`);
    }
  }
});

test('historical revision exports use their own type after extensionless saves change kind', { timeout: 90000 }, async () => {
  const directory = await fixtureDirectory('eac-design-history-export-');
  const engine = await createEngine({ dataDir: directory });
  const app = await startServer({ engine, port: 0 });
  let passed = false;
  try {
    const project = await engine.handle('design_project_create', { title: 'Mixed exports', kind: 'document' });
    let artifact;
    for (const [index, content] of [
      '# Original Markdown',
      '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" fill="red"/></svg>',
      '<!doctype html><h1>Historical HTML</h1>',
    ].entries()) {
      artifact = await engine.handle('design_artifact_save', { projectId: project.id, name: 'Mixed', content, revision: index });
    }
    const request = (revision, format) => fetch(`${app.url}/api/design/artifacts/${artifact.id}/export/${format}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision }),
    });
    const markdown = await request(1, 'png');
    assert.equal(markdown.status, 400);
    assert.match((await markdown.json()).error, /Markdown/);
    await engine.handle('design_artifact_save', { projectId: project.id, name: 'Mixed', content: '# Current Markdown', revision: 3 });
    for (const [revision, format, signature] of [[2, 'png', 'PNG'], [3, 'pdf', '%PDF']]) {
      const response = await request(revision, format);
      assert.equal(response.status, 201, await response.clone().text());
      const result = await response.json();
      assert.equal(result.revision, revision);
      const download = await fetch(`${app.url}${result.url}`);
      assert.equal(download.status, 200);
      const bytes = Buffer.from(await download.arrayBuffer());
      assert.ok(bytes.length > 500);
      assert.equal(bytes.subarray(format === 'png' ? 1 : 0, 4).toString(), signature);
      if (format === 'png') assert.deepEqual(await pngPixel(result.path, 64, 64), [255, 0, 0, 255]);
    }
    assert.equal((await engine.designStore.readContent(artifact.id)).content, '# Current Markdown');
    passed = true;
  } finally {
    await app.close(); await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    else console.error(`Retained historical design export failure: ${directory}`);
  }
});

test('export resolves relative vendor assets and blocks requests to the API', { timeout: 45000 }, async () => {
  const directory = await fixtureDirectory('eac-export-assets-');
  const engine = await createEngine({ dataDir: directory });
  const requests = [];
  let passed = false;
  const server = http.createServer((request, response) => {
    requests.push(request.url);
    response.writeHead(200, { 'content-type': 'image/svg+xml' });
    response.end('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="red"/></svg>');
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const project = await engine.handle('design_project_create', { title: 'Relative assets', kind: 'website' });
    const artifact = await engine.handle('design_artifact_save', {
      projectId: project.id, name: 'index.html',
      content: '<!doctype html><img src="/vendor/relative.svg"><script>fetch("/api/design/projects",{method:"POST"}).catch(()=>{})</script>',
    });
    const result = await exportDesignArtifact({ store: engine.designStore, id: artifact.id, format: 'png', origin });
    assert.ok((await readFile(result.path)).length > 500);
    assert.deepEqual(requests, ['/vendor/relative.svg']);
    assert.deepEqual(await pngPixel(result.path, 60, 40), [255, 0, 0, 255]);
    passed = true;
  } finally {
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    else console.error(`Retained relative resource export failure: ${directory}`);
  }
});
