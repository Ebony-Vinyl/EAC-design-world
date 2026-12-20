import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { createRemoteEngine, createToolRegistrations } from '../plugin/host.mjs';
import { mcpRoute } from '../src/mcp.mjs';
import { toolDefinitions } from '../src/tools.mjs';
import { motionToHtml, createMotionLayer } from '../src/motion-composition.mjs';
import { makeTemplatePackage } from '../src/template-package.mjs';
import { createTemplateCopy, templateDetail } from '../src/template-workflow.mjs';

const composition = text => ({ version: 1, width: 320, height: 180, fps: 12, duration: 1, background: '#112233', layers: [
  { ...createMotionLayer('text', { width: 320, height: 180, duration: 1 }, 'title'), text },
] });
const license = { name: 'CC0-1.0', author: 'Local fixture', redistributable: true };
const savedSource = (artifactId, revision) => ({ artifactId, revision });

const successfulFixtures = new WeakSet();
async function fixture(t) {
  const parent = process.env.EAC_TEMPLATE_TMP || join(tmpdir(), 'opencode');
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'eac-template-api-'));
  const engine = await createEngine({ dataDir: directory });
  let app;
  t.after(async () => {
    try { await app?.close(); await engine.close(); }
    finally {
      if (!successfulFixtures.has(t)) console.error(`Retained template workflow fixture: ${directory}`);
      else await rm(directory, { recursive: true, force: true });
    }
  });
  return { directory, engine, server: async () => (app ??= await startServer({ engine, port: 0 })) };
}
const finish = t => { successfulFixtures.add(t); };
const state = engine => ({ video: engine.store.snapshot(), design: engine.designStore.snapshot() });

export function sourcePackage() {
  return makeTemplatePackage({ title: 'Portable source', profile: 'source', kind: 'website', entry: 'pages/index.html', provenance: { author: 'Local fixture' },
    guides: [{ title: 'Use', text: 'Change the title and keep the resource attribution.' }], prompts: [{ title: 'Prompt', text: 'Create a title card.' }], dependencies: [], files: [
      { path: 'pages/index.html', role: 'entry', encoding: 'utf8', content: '<!doctype html><link rel="stylesheet" href="../assets/style.css"><h1>Portable source</h1><img src="../assets/red.svg" width="120" height="80">', license },
      { path: 'assets/style.css', role: 'asset', encoding: 'utf8', content: 'body{margin:0;background:#112233;color:white;font:30px sans-serif}', license },
      { path: 'assets/red.svg', role: 'asset', encoding: 'utf8', content: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="red"/></svg>', license },
    ] });
}

test('real catalog details distinguish production guides, prompt JSON and reference capabilities without mutations', async t => {
  const { engine } = await fixture(t), before = state(engine);
  const guide = await engine.handle('template_detail', { templateId: 'motion-promo-film' });
  assert.ok(guide.guides[0].text.includes('#'));
  assert.deepEqual(guide.prompts, []);
  assert.equal(guide.capabilities.native.available, false);
  assert.equal(guide.capabilities.package.available, false);
  const prompt = await engine.handle('template_detail', { templateId: 'od-pv-3d-animated-boy-building-lego' });
  assert.equal(prompt.guides.length, 0);
  assert.match(prompt.prompts[0].text, /Scene: A boy/);
  assert.equal(prompt.capabilities.source.available, false);
  assert.equal(prompt.capabilities.reference.available, true);
  const shotcraft = (await engine.library()).templates.find(item => item.source === 'video-shotcraft');
  assert.ok(shotcraft);
  const recipe = await engine.handle('template_detail', { templateId: shotcraft.id });
  assert.ok(recipe.guides[0].text.length > 0);
  assert.deepEqual(recipe.prompts, []);
  assert.deepEqual(state(engine), before);
  await assert.rejects(engine.handle('design_template_create', { source: prompt.source, mode: 'native', title: 'Bad mode' }), /入口|普通|图层/);
  assert.deepEqual(state(engine), before);
  const copy = await engine.handle('design_template_create', { source: prompt.source, mode: 'reference', title: 'Recreation brief' });
  assert.equal(copy.editor, 'reference');
  assert.equal(copy.project.kind, 'document');
  assert.equal(copy.artifact.revision, 1);
  assert.match((await engine.designStore.readContent(copy.artifact.id)).content, /Scene: A boy/);
  assert.deepEqual(engine.store.snapshot(), before.video);
  finish(t);
});

test('fixed historical native revisions create independent r1 copies and explicit local licensing exports only saved bytes', async t => {
  const { engine } = await fixture(t);
  const original = await engine.handle('design_project_create', { title: 'Original motion', kind: 'motion' });
  const first = await engine.handle('motion_composition', { action: 'save', projectId: original.id, revision: 0, name: 'motion.html', composition: composition('First revision') });
  await engine.handle('motion_composition', { action: 'save', projectId: original.id, revision: 1, name: 'motion.html', composition: composition('Second revision') });
  const originalSnapshot = engine.designStore.snapshot();
  const detail = await engine.handle('template_detail', savedSource(first.id, 1));
  assert.equal(detail.capabilities.native.available, true);
  assert.equal(detail.capabilities.package.available, false);
  const a = await engine.handle('design_template_create', { source: detail.source, mode: 'native', title: 'Copy A' });
  const b = await engine.handle('design_template_create', { source: detail.source, mode: 'native', title: 'Copy B' });
  assert.notEqual(a.project.id, b.project.id);
  assert.notEqual(a.artifact.id, b.artifact.id);
  assert.notEqual(a.project.id, original.id);
  assert.equal(a.artifact.revision, 1);
  assert.equal(b.artifact.revision, 1);
  assert.equal((await engine.designStore.readContent(a.artifact.id)).content, motionToHtml(composition('First revision')));
  assert.deepEqual(engine.designStore.snapshot().projects.find(p => p.id === original.id), originalSnapshot.projects[0]);
  await engine.handle('motion_composition', { action: 'save', projectId: a.project.id, revision: 1, name: 'motion.html', composition: composition('Only copy A changed') });
  assert.equal((await engine.designStore.readContent(b.artifact.id)).content, motionToHtml(composition('First revision')));
  const beforeExport = state(engine);
  await assert.rejects(engine.handle('template_package', { action: 'export', source: detail.source }), /许可/);
  const pkg = await engine.handle('template_package', { action: 'export', source: detail.source, license });
  assert.equal(pkg.profile, 'native');
  assert.equal(pkg.files.find(row => row.role === 'entry').content, motionToHtml(composition('First revision')));
  assert.match(pkg.files.find(row => row.role === 'entry').license.name, /AGPL-3.0-or-later/);
  assert.deepEqual(pkg.provenance.eacRuntime.compositionLicense, license);
  assert.match(pkg.files.find(row => row.path === '.eac/runtime/LICENSE.txt').content, /GNU AFFERO GENERAL PUBLIC LICENSE/);
  assert.match(pkg.files.find(row => row.path === '.eac/runtime/motion-composition.source.txt').content, /export function motionToHtml/);
  const inspected = await engine.handle('template_package', { action: 'inspect', package: pkg });
  assert.equal(inspected.capabilities.native.available, true);
  const encoded = structuredClone(pkg);
  const encodedEntry = encoded.files.find(row => row.path === encoded.entry);
  encodedEntry.content = Buffer.from(encodedEntry.content).toString('base64');
  encodedEntry.encoding = 'base64';
  assert.equal((await engine.handle('template_package', { action: 'inspect', package: encoded })).capabilities.native.available, true);
  assert.deepEqual(state(engine), beforeExport);
  const imported = await engine.handle('design_template_create', { source: inspected.source, mode: 'native', title: 'Imported native' });
  assert.equal((await engine.handle('motion_composition', { action: 'read', projectId: imported.project.id, artifactId: imported.artifact.id, revision: 1 })).composition.layers[0].text, 'First revision');
  await engine.handle('motion_composition', { action: 'save', projectId: imported.project.id, name: imported.artifact.name, revision: 1, composition: composition('Edited independent native') });
  const edited = await engine.handle('template_detail', { artifactId: imported.artifact.id, revision: 2 });
  const reshared = await engine.handle('template_package', { action: 'export', source: edited.source, license: { name: 'Attempted override', redistributable: true } });
  assert.equal(reshared.composition.layers[0].text, 'Edited independent native');
  assert.deepEqual(reshared.provenance.eacRuntime.compositionLicense, license);
  assert.match(reshared.files.find(row => row.role === 'entry').license.name, /EAC runtime: AGPL-3.0-or-later; composition: CC0-1.0/);
  for (const row of pkg.files.filter(row => row.path.startsWith('.eac/runtime/'))) {
    const retained = reshared.files.find(file => file.path === row.path);
    assert.deepEqual(retained, row, `Runtime attribution/source must survive copy, edit and re-export: ${row.path}`);
    for (const revision of [1, 2]) {
      const stored = await engine.designStore.resourceFile(imported.artifact.id, revision, row.path);
      assert.deepEqual(await readFile(stored.path), Buffer.from(row.content, row.encoding === 'utf8' ? 'utf8' : 'base64'));
    }
  }
  assert.equal((await engine.handle('motion_composition', { action: 'read', projectId: imported.project.id, artifactId: imported.artifact.id, revision: 1 })).composition.layers[0].text, 'First revision');
  finish(t);
});

test('portable package check and export preserve per-file rights, copied resources and original source', async t => {
  const { engine } = await fixture(t), before = state(engine), pkg = sourcePackage();
  const inspected = await engine.handle('template_package', { action: 'inspect', package: pkg });
  assert.equal(inspected.files.length, 3);
  assert.equal(inspected.capabilities.native.available, false);
  assert.equal(inspected.capabilities.source.available, true);
  assert.deepEqual(state(engine), before);
  const imported = await engine.handle('design_template_create', { source: inspected.source, mode: 'source', title: 'Portable copy' });
  assert.equal(imported.editor, 'source');
  const saved = await engine.designStore.readContent(imported.artifact.id, 1);
  assert.equal(saved.resourceContext.entry, 'pages/index.html');
  assert.ok(saved.assetBase.endsWith('/pages/'));
  assert.equal(saved.resourceContext.files.length, 2);
  const detail = await engine.handle('template_detail', savedSource(saved.id, 1));
  const exported = await engine.handle('template_package', { action: 'export', source: detail.source, license: { name: 'Attempted relicense', redistributable: true } });
  assert.deepEqual(exported.files.map(row => [row.path, row.sha256, row.license]), pkg.files.map(row => [row.path, row.sha256, row.license]));
  const oldResource = await engine.designStore.resourceFile(saved.id, 1, 'assets/red.svg');
  const oldBytes = await readFile(oldResource.path);
  await engine.handle('design_artifact_save', { projectId: imported.project.id, name: saved.name, content: saved.content.replace('Portable source', 'Second version'), revision: 1 });
  assert.equal((await engine.designStore.readContent(saved.id, 1)).content, saved.content);
  assert.deepEqual(await readFile((await engine.designStore.resourceFile(saved.id, 2, 'assets/red.svg')).path), oldBytes);
  assert.equal((await engine.handle('template_package', { action: 'export', source: detail.source })).files[0].content, saved.content);
  finish(t);
});

test('HTTP, native and MCP expose matching read/copy/package semantics and reject origins and mutation tunnelling', async t => {
  const f = await fixture(t), app = await f.server(), native = createRemoteEngine(app.url);
  const request = async (name, input) => {
    const [method, path, body] = mcpRoute(name, input);
    const response = await fetch(`${app.url}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const result = await response.json();
    assert.ok(response.ok, result.error);
    return result;
  };
  const detail = await native.handle('template_detail', { templateId: 'od-pv-3d-animated-boy-building-lego' });
  assert.deepEqual(await request('template_detail', { templateId: 'od-pv-3d-animated-boy-building-lego' }), detail);
  for (const name of ['template_detail', 'design_template_create', 'template_package']) {
    const definition = toolDefinitions.find(tool => tool.name === name);
    assert.ok(definition);
    const registration = createToolRegistrations(f.engine, [definition])[0];
    assert.equal(registration.isConcurrencySafe(), name === 'template_detail');
  }
  const inspected = await request('template_package', { action: 'inspect', package: sourcePackage() });
  const created = await native.handle('design_template_create', { source: inspected.source, mode: 'source', title: 'Remote copy' });
  assert.equal(created.artifact.revision, 1);
  assert.equal(f.engine.designStore.state().projects.length, 1);
  const cross = await fetch(`${app.url}/api/design/template-copies`, { method: 'POST', headers: { origin: 'null', 'content-type': 'application/json' }, body: JSON.stringify({ source: detail.source, mode: 'reference', title: 'Cross origin' }) });
  assert.equal(cross.status, 403);
  assert.equal((await fetch(`${app.url}/api/tools/design_template_create`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 404);
  assert.equal((await fetch(`${app.url}/api/design/template-copies`)).status, 405);
  assert.equal(f.engine.designStore.state().projects.length, 1);
  finish(t);
});

test('changing a catalog source rejects an accepted digest without publishing a candidate', async t => {
  const { engine, directory } = await fixture(t);
  const entry = join(directory, 'installed', 'vendor', 'fixture', 'index.html');
  await mkdir(join(directory, 'installed', 'vendor', 'fixture'), { recursive: true });
  const { writeFile } = await import('node:fs/promises');
  await writeFile(entry, '<!doctype html><h1>Original</h1>');
  const context = { store: engine.designStore, root: join(directory, 'installed'), readCatalog: async id => ({ id, name: 'Catalog fixture', source: 'fixture', kind: 'website', entry: 'vendor/fixture/index.html', license: 'CC0-1.0', redistributable: true }) };
  const detail = await templateDetail({ templateId: 'fixture' }, context), before = state(engine);
  assert.equal(detail.capabilities.source.available, true);
  await writeFile(entry, '<!doctype html><h1>Changed externally</h1>');
  await assert.rejects(createTemplateCopy({ source: detail.source, mode: 'source', title: 'Stale' }, context), /已改变/);
  assert.deepEqual(state(engine), before);
  finish(t);
});

test('base64-encoded text entries and nested single-file identities survive import and re-export', async t => {
  const { engine } = await fixture(t);
  const content = '<!doctype html><h1>Nested source</h1>';
  const pkg = makeTemplatePackage({ title: 'Nested single file', profile: 'source', kind: 'website', entry: 'pages/scene.html', dependencies: [], provenance: {}, files: [
    { path: 'pages/scene.html', role: 'entry', encoding: 'base64', content: Buffer.from(content).toString('base64'), license },
  ] });
  const copy = await engine.handle('design_template_create', { source: { type: 'package', package: pkg }, mode: 'source', title: 'Nested copy' });
  const saved = await engine.designStore.readContent(copy.artifact.id, 1);
  assert.equal(saved.content, content);
  assert.equal(saved.resourceContext.entry, 'pages/scene.html');
  const detail = await engine.handle('template_detail', { artifactId: saved.id, revision: 1 });
  assert.equal(detail.capabilities.package.available, true);
  const exported = await engine.handle('template_package', { action: 'export', source: detail.source });
  assert.equal(exported.entry, 'pages/scene.html');
  assert.equal(exported.files[0].sha256, pkg.files[0].sha256);
  assert.deepEqual(exported.files[0].license, pkg.files[0].license);
  finish(t);
});

test('engine close drains a previously admitted copy while its fixed source read is pending', async t => {
  const { engine } = await fixture(t);
  const project = await engine.handle('design_project_create', { title: 'Close source', kind: 'website' });
  const artifact = await engine.handle('design_artifact_save', { projectId: project.id, name: 'index.html', content: '<!doctype html><h1>Close snapshot</h1>' });
  const detail = await engine.handle('template_detail', { artifactId: artifact.id, revision: 1 });
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const read = engine.designStore.readContent.bind(engine.designStore);
  engine.designStore.readContent = async (...args) => { entered.resolve(); await release.promise; return read(...args); };
  const copying = engine.handle('design_template_create', { source: detail.source, mode: 'source', title: 'Admitted copy' });
  await entered.promise;
  let closed = false;
  const closing = engine.close().then(() => { closed = true; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(closed, false, 'close must wait for admitted material reads and publication');
  } finally { release.resolve(); }
  const result = await copying;
  await closing;
  assert.equal(result.artifact.revision, 1);
  const disk = JSON.parse(await readFile(engine.designStore.file, 'utf8'));
  assert.ok(disk.projects.some(row => row.id === result.project.id));
  await assert.rejects(engine.handle('design_template_create', { source: detail.source, mode: 'source', title: 'Too late' }), /关闭/);
  finish(t);
});
test('saved source rendering rejects invalid revisions, dimensions, ownership and formats before admitting a job', async t => {
  const { engine } = await fixture(t);
  const project = await engine.handle('design_project_create', { title: 'Source motion', kind: 'motion' });
  const other = await engine.handle('design_project_create', { title: 'Other motion', kind: 'motion' });
  const artifact = await engine.handle('design_artifact_save', { projectId: project.id, name: 'motion.html', content: '<!doctype html><h1>Saved source</h1>' });
  const markdown = await engine.handle('design_artifact_save', { projectId: project.id, name: 'notes.md', content: '# Notes' });
  const before = state(engine);
  const submit = (params, projectId = project.id) => engine.handle('job_submit', { projectId, type: 'render-template', params: { artifactId: artifact.id, revision: 1, width: 320, height: 180, ...params } });
  await assert.rejects(submit({ revision: undefined }), /修订/);
  await assert.rejects(submit({ revision: 2 }), /修订/);
  for (const width of [15, 4097, 320.5, '320', null]) await assert.rejects(submit({ width }), /画幅/);
  await assert.rejects(submit({}, other.id), /不属于/);
  await assert.rejects(submit({ artifactId: markdown.id }), /HTML/);
  assert.deepEqual(state(engine), before);
  finish(t);
});

test('closing drains pending saved-source job admission and refuses publication after closing', async t => {
  const { engine } = await fixture(t);
  const project = await engine.handle('design_project_create', { title: 'Close source export', kind: 'motion' });
  const artifact = await engine.handle('design_artifact_save', { projectId: project.id, name: 'motion.html', content: '<!doctype html><h1>Close source</h1>' });
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const read = engine.designStore.readContent.bind(engine.designStore);
  engine.designStore.readContent = async (...args) => { entered.resolve(); await release.promise; return read(...args); };
  const submitted = engine.handle('job_submit', { projectId: project.id, type: 'render-template', params: { artifactId: artifact.id, revision: 1, width: 320, height: 180 } });
  const rejected = assert.rejects(submitted, /关闭/);
  await entered.promise;
  let closed = false;
  const closing = engine.close().then(() => { closed = true; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(closed, false, 'close must retain the writer lock during source validation');
  } finally { release.resolve(); }
  await rejected;
  await closing;
  assert.deepEqual(engine.store.state.jobs, []);
  const disk = JSON.parse(await readFile(engine.store.file, 'utf8'));
  assert.deepEqual(disk.jobs, []);
  finish(t);
});
