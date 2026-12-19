import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMotionComposition, createMotionLayer, motionFromHtml, motionToHtml, motionLayerStyle, sampleMotionLayer, validateMotionComposition } from '../src/motion-composition.mjs';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { createRemoteEngine, createToolRegistrations } from '../plugin/host.mjs';
import { toolDefinitions } from '../src/tools.mjs';

const document = () => {
  const doc = createMotionComposition();
  doc.layers.push(createMotionLayer('text', doc, 'title'));
  return doc;
};
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'eac-motion-document-'));
  const engine = await createEngine({ dataDir: directory });
  const project = await engine.handle('design_project_create', { title: 'Native motion', kind: 'motion' });
  t.after(async () => { await engine.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return { engine, project };
}

test('native motion round-trips self-contained documents without treating copy as HTML', () => {
  const doc = document();
  doc.layers[0].text = '</script><script>window.pwned=true</script> & <img src=x>';
  const html = motionToHtml(doc);
  assert.deepEqual(motionFromHtml(html, { canonical: true }), validateMotionComposition(doc));
  assert.ok(!html.includes(doc.layers[0].text));
  assert.match(html, /window\.__seek/);
  assert.throws(() => motionFromHtml('<h1>existing HTML</h1>'), /普通源码作品/);
  assert.throws(() => motionFromHtml(html + '<p>custom</p>', { canonical: true }), /源码已被定制/);
});

test('sampling uses layer-local time, outgoing easing and half-open visibility', () => {
  const layer = document().layers[0];
  layer.start = 2; layer.duration = 4;
  layer.keyframes.x = [{ time: 0, value: 20, easing: 'ease-in' }, { time: 2, value: 100, easing: 'hold' }, { time: 4, value: 300, easing: 'linear' }];
  assert.equal(sampleMotionLayer(layer, 1).x, 20);
  assert.equal(sampleMotionLayer(layer, 3).x, 40);
  assert.equal(sampleMotionLayer(layer, 4).x, 100);
  assert.equal(sampleMotionLayer(layer, 5).x, 100);
  assert.equal(sampleMotionLayer(layer, 6).x, 300);
  assert.equal(motionLayerStyle(layer, 1).visibility, 'hidden');
  assert.equal(motionLayerStyle(layer, 2).visibility, 'visible');
  assert.equal(motionLayerStyle(layer, 6).visibility, 'hidden');
});

test('generated motion revisions stay canonical across Windows and Unix source line endings', async () => {
  const source = (await readFile(new URL('../src/motion-composition.mjs', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  const variants = await Promise.all([source, source.replaceAll('\n', '\r\n')].map(text => import(`data:text/javascript,${encodeURIComponent(text)}`)));
  const doc = document();
  const html = variants.map(module => module.motionToHtml(doc));
  assert.equal(html[0], html[1]);
  assert.ok(!html[0].includes('\r'));
  for (const module of variants) assert.deepEqual(module.motionFromHtml(html[0], { canonical: true }), validateMotionComposition(doc));
});

test('motion trust boundary rejects invalid geometry, timing, keys and external media', async t => {
  const cases = [
    ['version', doc => { doc.version = 2; }], ['non-finite', doc => { doc.layers[0].x = Infinity; }],
    ['string-number', doc => { doc.width = '1280'; }], ['fractional-size', doc => { doc.height = 720.5; }],
    ['duration', doc => { doc.duration = 121; }], ['duplicate-id', doc => { doc.layers.push(structuredClone(doc.layers[0])); }],
    ['overshoot', doc => { doc.layers[0].start = 1; }], ['negative', doc => { doc.layers[0].duration = -1; }],
    ['url-color', doc => { doc.layers[0].fill = 'url(https://example.com)'; }],
    ['font-css', doc => { doc.layers[0].fontFamily = 'url(https://example.com)'; }],
    ['image-url', doc => { Object.assign(doc.layers[0], { type: 'image', src: 'https://example.com/a.png' }); }],
    ['svg-image', doc => { Object.assign(doc.layers[0], { type: 'image', src: 'data:image/svg+xml;base64,PHN2Zy8+' }); }],
    ['unknown-key', doc => { doc.layers[0].keyframes.background = []; }],
    ['unordered', doc => { doc.layers[0].keyframes.x = [{ time: 2, value: 1 }, { time: 1, value: 2 }]; }],
    ['duplicate-time', doc => { doc.layers[0].keyframes.x = [{ time: 1, value: 1 }, { time: 1, value: 2 }]; }],
    ['key-beyond-end', doc => { doc.layers[0].keyframes.x = [{ time: 7, value: 1 }]; }],
    ['easing', doc => { doc.layers[0].keyframes.x = [{ time: 1, value: 1, easing: 'spring' }]; }],
  ];
  for (const [name, change] of cases) await t.test(name, () => { const doc = document(); change(doc); assert.throws(() => validateMotionComposition(doc)); });
});

test('engine shares immutable revisions and refuses lost updates, wrong ownership and custom-source overwrites', async t => {
  const { engine, project } = await fixture(t);
  const composition = document();
  const save = input => engine.handle('motion_composition', { action: 'save', projectId: project.id, name: 'motion.html', composition, ...input });
  await assert.rejects(save({}), /revision/);
  const first = await save({ revision: 0 });
  const original = await readFile(first.path, 'utf8');
  composition.layers[0].text = 'Manual + agent editing';
  const results = await Promise.allSettled([save({ revision: 1 }), save({ revision: 1 })]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.match(results.find(result => result.status === 'rejected').reason.message, /其他保存更新/);
  assert.equal(await readFile(first.path, 'utf8'), original);
  assert.equal((await engine.designStore.readContent(first.id)).revision, 2);
  const read = await engine.handle('motion_composition', { action: 'read', projectId: project.id, artifactId: first.id, revision: 1 });
  assert.equal(read.composition.layers[0].text, '写下你的故事');
  const other = await engine.handle('design_project_create', { title: 'Other motion', kind: 'motion' });
  await assert.rejects(engine.handle('motion_composition', { action: 'read', projectId: other.id, artifactId: first.id }), /不属于/);
  await assert.rejects(engine.handle('job_submit', { projectId: other.id, type: 'render-motion', params: { artifactId: first.id, revision: 1 } }), /不属于/);
  await assert.rejects(engine.handle('job_submit', { projectId: project.id, type: 'render-motion', params: { artifactId: first.id } }), /修订号/);
  const custom = await engine.handle('design_artifact_save', { projectId: project.id, name: 'custom.html', content: original + '<p>custom source</p>' });
  await assert.rejects(save({ name: custom.name, revision: 1 }), /源码已被定制/);
  await assert.rejects(save({ name: ` ${custom.name}`, revision: 1 }), /源码已被定制/);
  await assert.rejects(engine.handle('job_submit', { projectId: project.id, type: 'render-motion', params: { artifactId: custom.id, revision: 1 } }), /源码已被定制/);
  assert.equal((await engine.designStore.readContent(custom.id)).revision, 1);
});

test('dedicated motion HTTP routes preserve same-origin writes and generic-tool restrictions', async t => {
  const { engine, project } = await fixture(t);
  const app = await startServer({ engine, port: 0 });
  t.after(() => app.close());
  const route = `${app.url}/api/design/projects/${project.id}/motion`;
  const body = JSON.stringify({ name: 'motion.html', composition: document(), revision: 0 });
  const denied = await fetch(route, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://example.com' }, body });
  assert.equal(denied.status, 403);
  const response = await fetch(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  assert.equal(response.status, 201);
  const saved = await response.json();
  const read = await fetch(`${route}/${saved.id}?revision=1`).then(response => response.json());
  assert.equal(read.composition.layers[0].type, 'text');
  const generic = await fetch(`${app.url}/api/tools/motion_composition`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  assert.equal(generic.status, 404);
});

test('native registration and remote service proxy edit the same immutable motion revisions', async t => {
  const { engine, project } = await fixture(t);
  const app = await startServer({ engine, port: 0 });
  t.after(() => app.close());
  const tool = createToolRegistrations(engine, toolDefinitions).find(item => item.name === 'eac_motion_composition');
  const composition = document();
  const saved = await tool.execute({ action: 'save', projectId: project.id, name: 'motion.html', revision: 0, composition });
  const proxy = createRemoteEngine(app.url);
  assert.deepEqual((await proxy.handle('motion_composition', { action: 'read', projectId: project.id, artifactId: saved.id, revision: 1 })).composition, composition);
  composition.layers[0].text = 'Remote update';
  const updated = await proxy.handle('motion_composition', { action: 'save', projectId: project.id, name: saved.name, revision: 1, composition });
  assert.equal(updated.revision, 2);
  const native = await tool.execute({ action: 'read', projectId: project.id, artifactId: saved.id });
  assert.equal(native.composition.layers[0].text, 'Remote update');
  await assert.rejects(proxy.handle('motion_composition', { action: 'save', projectId: project.id, name: saved.name, revision: 1, composition }), /其他保存更新/);
});
