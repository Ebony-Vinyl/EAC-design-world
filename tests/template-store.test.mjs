import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rename, readdir, rm, rmdir, unlink, symlink, lstat, realpath } from 'node:fs/promises';
import { join, dirname, resolve, relative, isAbsolute, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { DesignStore } from '../src/design-store.mjs';

const fixtureRoot = process.env.EAC_TEMPLATE_TEST_ROOT || join(tmpdir(), 'opencode', 'eac-template-store');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function relativeResourcePath(directory, file) {
  const path = relative(directory, file);
  assert.ok(path !== '' && !isAbsolute(path) && path.split(sep)[0] !== '..',
    `Expected resource ${file} below physical directory ${directory}`);
  return path;
}
const copyArgs = (overrides = {}) => ({
  title: 'Independent copy', brief: 'A local fixture', kind: 'motion', templateId: 'fixture-template',
  designSystemId: 'fixture-system', sessionId: 'fixture-session', editor: 'source',
  provenance: { source: 'fixture', templateId: 'fixture-template', license: 'test-only' },
  name: 'index.html', content: '<!doctype html><h1>Independent</h1>', ...overrides,
});
const sourceArgs = (overrides = {}) => copyArgs({
  entryPath: 'pages/index.html',
  resources: [{ path: 'assets/theme.css', bytes: Buffer.from('h1 { color: red; }'), mime: 'text/css' }],
  ...overrides,
});

async function withStore(t, fn) {
  await mkdir(fixtureRoot, { recursive: true });
  const directory = await mkdtemp(join(fixtureRoot, 'case-'));
  let store;
  let passed = false;
  try {
    store = await new DesignStore(join(directory, 'store')).init();
    await fn(store, directory);
    await store.flush();
    passed = true;
  } catch (error) {
    const failure = JSON.stringify({ test: t.name, error: error.stack, directory, snapshot: store?.snapshot() }, null, 2);
    await writeFile(join(directory, 'failure.json'), failure);
    if (process.env.EAC_TEMPLATE_EVIDENCE) {
      const evidence = join(process.env.EAC_TEMPLATE_EVIDENCE, 'design-store');
      await mkdir(evidence, { recursive: true });
      await writeFile(join(evidence, `${directory.split(/[\\/]/).at(-1)}-failure.json`), failure);
    }
    t.diagnostic(`Failure fixtures retained: ${directory}`);
    throw error;
  } finally {
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function blockManifest(store) {
  const backup = `${store.file}.backup`;
  await rename(store.file, backup);
  await mkdir(store.file);
  return async () => { await rmdir(store.file); await rename(backup, store.file); };
}

async function assertManifest(store, snapshot = store.snapshot()) {
  assert.deepEqual(JSON.parse(await readFile(store.file, 'utf8')), snapshot);
}

test('template creation returns public views and independent r1 IDs without inventing native content', t => withStore(t, async store => {
  const args = copyArgs({ editor: 'native' });
  const [first, second] = await Promise.all([store.createFromTemplate(args), store.createFromTemplate(args)]);
  assert.notEqual(first.project.id, second.project.id);
  assert.notEqual(first.artifact.id, second.artifact.id);
  assert.notEqual(first.artifact.path, second.artifact.path);
  for (const result of [first, second]) {
    assert.equal(result.artifact.revision, 1);
    assert.equal(result.artifact.revisions.length, 1);
    assert.equal(result.editor, 'native');
    assert.equal(result.project.editor, 'native');
    assert.deepEqual(result.provenance, args.provenance);
    assert.deepEqual(result.project.templateOrigin, args.provenance);
    assert.deepEqual(result.project, store.state(args.sessionId).projects.find(project => project.id === result.project.id));
    assert.deepEqual(result.project.artifacts, [result.artifact]);
    assert.equal((await store.readContent(result.artifact.id)).content, args.content);
    assert.equal('resourceContext' in result.artifact, false);
    assert.equal('assetBase' in result.artifact, false);
  }
  first.project.templateOrigin.source = 'changed';
  first.provenance.source = 'changed';
  assert.equal(store.project(first.project.id).templateOrigin.source, 'fixture');
  assert.doesNotMatch((await store.readContent(first.artifact.id)).content, /eac-motion|composition/i);
  await assertManifest(store);
}));

test('source resources are private byte copies and survive removal of their original source', t => withStore(t, async (store, directory) => {
  const originalDirectory = join(directory, 'original-source');
  await mkdir(originalDirectory);
  const original = join(originalDirectory, 'theme.css');
  await writeFile(original, 'h1 { color: red; }');
  const bytes = await readFile(original);
  const args = sourceArgs({ resources: [{ path: 'assets/theme.css', bytes, sha256: hash(bytes), mime: 'text/css' }] });
  const first = await store.createFromTemplate(args);
  const second = await store.createFromTemplate(args);
  bytes.fill(0);
  await rm(originalDirectory, { recursive: true });
  const expectedContext = { entry: args.entryPath, files: [{ path: 'assets/theme.css', sha256: hash(Buffer.from('h1 { color: red; }')), bytes: 18, mime: 'text/css' }] };
  for (const result of [first, second]) {
    assert.deepEqual(result.artifact.resourceContext, expectedContext);
    const resource = await store.resourceFile(result.artifact.id, 1, 'assets/theme.css');
    assert.equal(resource.mime, 'text/css');
    assert.equal(resource.bytes, 18);
    assert.equal(resource.kind, 'css');
    const resourceBytes = await readFile(resource.path);
    assert.equal(resourceBytes.toString('utf8'), 'h1 { color: red; }');
    assert.equal(resourceBytes.length, resource.bytes);
    assert.equal(hash(resourceBytes), expectedContext.files[0].sha256);
    // resourceFile returns a verified physical path; the caller's root may use an ancestor alias.
    const physicalDirectory = await realpath(join(store.files, result.artifact.id));
    assert.equal(relativeResourcePath(physicalDirectory, resource.path), join('r1.resources', 'assets', 'theme.css'));
    assert.notEqual(resource.path, original);
    const expectedBase = `/design-preview/${result.artifact.id}/1/pages/`;
    assert.equal(result.artifact.assetBase, expectedBase);
    assert.equal((await store.readContent(result.artifact.id, 1)).assetBase, expectedBase);
    assert.equal(store.fileFor(result.artifact.id, 1).assetBase, expectedBase);
  }
  assert.notEqual((await store.resourceFile(first.artifact.id, 1, 'assets/theme.css')).path,
    (await store.resourceFile(second.artifact.id, 1, 'assets/theme.css')).path);
  first.artifact.resourceContext.files[0].sha256 = 'mutated';
  (await store.readContent(first.artifact.id)).resourceContext.files.length = 0;
  store.fileFor(first.artifact.id).resourceContext.files.length = 0;
  assert.deepEqual(store.state().projects.find(project => project.id === first.project.id).artifacts[0].resourceContext, expectedContext);
}));

test('resource paths retain physical identity through an aliased ancestor directory', t => withStore(t, async (_store, directory) => {
  const physicalParent = join(directory, 'physical-parent');
  const aliasParent = join(directory, 'alias-parent');
  await mkdir(physicalParent);
  await symlink(resolve(physicalParent), aliasParent, process.platform === 'win32' ? 'junction' : 'dir');
  const store = await new DesignStore(join(aliasParent, 'store')).init();
  const result = await store.createFromTemplate(sourceArgs());
  const resource = await store.resourceFile(result.artifact.id, 1, 'assets/theme.css');
  const callerDirectory = join(store.files, result.artifact.id);
  const callerPath = join(callerDirectory, 'r1.resources', 'assets', 'theme.css');
  const physicalDirectory = await realpath(callerDirectory);
  assert.notEqual(callerDirectory, physicalDirectory, 'the fixture must exercise an aliased ancestor');
  assert.equal(resource.path, await realpath(callerPath));
  assert.notEqual(resource.path, callerPath, 'resourceFile must retain its physical-path contract');
  const [actualInfo, callerInfo] = await Promise.all([lstat(resource.path, { bigint: true }), lstat(callerPath, { bigint: true })]);
  assert.deepEqual([actualInfo.dev, actualInfo.ino], [callerInfo.dev, callerInfo.ino]);
  const bytes = await readFile(resource.path);
  assert.equal(bytes.toString('utf8'), 'h1 { color: red; }');
  assert.equal(resource.bytes, bytes.length);
  assert.equal(hash(bytes), result.artifact.resourceContext.files[0].sha256);
  assert.equal(relativeResourcePath(physicalDirectory, resource.path), join('r1.resources', 'assets', 'theme.css'));
  const sibling = join(`${physicalDirectory}-sibling`, 'r1.resources', 'assets', 'theme.css');
  assert.ok(sibling.startsWith(physicalDirectory), 'a sibling can share the full directory string prefix');
  for (const outside of [physicalDirectory, dirname(physicalDirectory), sibling]) {
    assert.throws(() => relativeResourcePath(physicalDirectory, outside), { code: 'ERR_ASSERTION' });
  }
  await store.flush();
}));

test('only explicit resources add resourceContext and a root entry has a root asset base', t => withStore(t, async store => {
  const omitted = await store.createFromTemplate(copyArgs());
  const explicit = await store.createFromTemplate(copyArgs({ resources: [] }));
  assert.equal('resourceContext' in (await store.readContent(omitted.artifact.id)), false);
  assert.equal('assetBase' in store.fileFor(omitted.artifact.id), false);
  assert.deepEqual(explicit.artifact.resourceContext, { entry: 'index.html', files: [] });
  assert.equal(explicit.artifact.assetBase, `/design-preview/${explicit.artifact.id}/1/`);
  await assert.rejects(store.resourceFile(explicit.artifact.id, 1, 'index.html'), { code: 'ENOENT' });
}));

test('valid package paths retain spaces and URL punctuation while assetBase encodes each directory', t => withStore(t, async store => {
  const paths = ['assets/theme space.css', 'assets/a#b%.css', 'assets/样式.css'];
  const result = await store.createFromTemplate(sourceArgs({
    entryPath: 'my pages/中文/index.html',
    resources: paths.map(path => ({ path, bytes: Buffer.from('fixture') })),
  }));
  assert.equal(result.artifact.assetBase, `/design-preview/${result.artifact.id}/1/my%20pages/%E4%B8%AD%E6%96%87/`);
  for (const path of paths) assert.equal(await readFile((await store.resourceFile(result.artifact.id, 1, path)).path, 'utf8'), 'fixture');
}));

test('later cross-type revisions retain a fixed r1 bundle and immutable historical metadata', t => withStore(t, async store => {
  const first = await store.createFromTemplate(sourceArgs({ name: 'scene' }));
  const r1 = structuredClone(store.artifact(first.artifact.id).artifact.revisions[0]);
  const initialResource = await store.resourceFile(first.artifact.id, 1, 'assets/theme.css');
  const second = await store.saveArtifact({ projectId: first.project.id, name: 'scene', content: '<svg/>', revision: 1 });
  assert.equal(second.kind, 'svg');
  assert.equal(second.revision, 2);
  assert.deepEqual(second.resourceContext, r1.resourceContext);
  assert.equal(second.assetBase, `/design-preview/${first.artifact.id}/2/pages/`);
  assert.deepEqual(store.artifact(first.artifact.id).artifact.revisions[0], r1);
  assert.equal((await store.resourceFile(first.artifact.id, 2, 'assets/theme.css')).path, initialResource.path);
  assert.equal((await store.readContent(first.artifact.id, 1)).content, '<!doctype html><h1>Independent</h1>');
  assert.equal((await store.readContent(first.artifact.id, 1)).kind, 'html');
  assert.equal(store.fileFor(first.artifact.id, 1).kind, 'html');
  assert.equal((await store.readContent(first.artifact.id, 2)).kind, 'svg');
  assert.equal(store.fileFor(first.artifact.id, 2).assetBase, second.assetBase);
  await assertManifest(store);
}));

test('resource copies and editor metadata survive restart without adding fields to legacy revisions', t => withStore(t, async store => {
  const legacyProject = await store.createProject({ title: 'Legacy', kind: 'document' });
  const legacyArtifact = await store.saveArtifact({ projectId: legacyProject.id, name: 'legacy.md', content: '# Legacy' });
  const copy = await store.createFromTemplate(sourceArgs({ editor: 'reference' }));
  const before = store.snapshot();
  const reopened = await new DesignStore(store.root).init();
  assert.deepEqual(reopened.snapshot(), before);
  assert.deepEqual(reopened.state(), store.state());
  assert.equal((await reopened.readContent(copy.artifact.id)).resourceContext.entry, 'pages/index.html');
  assert.equal(await readFile((await reopened.resourceFile(copy.artifact.id, 1, 'assets/theme.css')).path, 'utf8'), 'h1 { color: red; }');
  const legacy = reopened.project(legacyProject.id);
  assert.equal('editor' in legacy, false);
  assert.equal('templateOrigin' in legacy, false);
  assert.deepEqual(Object.keys(legacy.artifacts[0].revisions[0]).sort(), ['bytes', 'createdAt', 'path', 'revision']);
  assert.equal('resourceContext' in reopened.fileFor(legacyArtifact.id), false);
  await assertManifest(reopened, before);
}));

test('invalid resource paths, hashes, duplicates, metadata and limits never publish candidates', t => withStore(t, async store => {
  const invalidPaths = ['', '../escape.css', '/absolute.css', 'C:/escape.css', 'C:escape.css', '\\server\\file',
    'assets\\escape.css', 'assets/../escape.css', './escape.css', 'assets//escape.css', 'assets/',
    'assets/a?b.css', 'assets/a\u0000.css', 'assets/NUL.css', 'assets/a.'];
  const invalid = invalidPaths.map(path => ({ resources: [{ path, bytes: Buffer.from('x') }] }));
  invalid.push(
    { resources: null },
    { resources: [{ path: 'a.css', bytes: 'text' }] },
    { resources: [{ path: 'a.css', bytes: Buffer.from('x'), sha256: '0'.repeat(64) }] },
    { resources: [{ path: 'a.css', bytes: Buffer.from('x'), sha256: 'invalid' }] },
    { resources: [{ path: 'a.css', bytes: Buffer.from('x'), mime: 'text/css\r\nx-injected: yes' }] },
    { resources: [{ path: 'a.css', bytes: Buffer.from('x'), mime: 'css' }] },
    { resources: ['a.css', 'A.CSS'].map(path => ({ path, bytes: Buffer.alloc(0) })) },
    { resources: ['assets', 'assets/a.css'].map(path => ({ path, bytes: Buffer.alloc(0) })) },
    { resources: [{ path: 'pages/index.html', bytes: Buffer.from('duplicate entry') }] },
    { resources: Array.from({ length: 129 }, (_, index) => ({ path: `r${index}.css`, bytes: Buffer.alloc(0) })) },
    { resources: [{ path: 'big.bin', bytes: Buffer.alloc(4 * 1024 * 1024 + 1) }] },
    { resources: [{ path: 'a.bin', bytes: Buffer.alloc(2 * 1024 * 1024) }, { path: 'b.bin', bytes: Buffer.alloc(2 * 1024 * 1024 + 1) }] },
    { resources: [], entryPath: '../index.html' },
    { editor: 'unknown' }, { provenance: undefined }, { provenance: { invalid: NaN } },
    { content: Buffer.from('not text') }, { name: '../index.html' }, { content: 'x'.repeat(5 * 1024 * 1024 + 1) },
  );
  const before = store.snapshot();
  for (const overrides of invalid) {
    await assert.rejects(store.createFromTemplate(sourceArgs(overrides)));
    assert.deepEqual(store.snapshot(), before);
    await assertManifest(store, before);
  }
  assert.deepEqual(await readdir(store.files), []);
}));

test('exact resource count and byte limits are accepted and supplied hashes are checked', t => withStore(t, async store => {
  const resources = Array.from({ length: 128 }, (_, index) => ({ path: `assets/r${index}.bin`, bytes: Buffer.alloc(index === 127 ? 4 * 1024 * 1024 : 0) }));
  resources[127].sha256 = hash(resources[127].bytes).toUpperCase();
  const result = await store.createFromTemplate(sourceArgs({ resources }));
  assert.equal(result.artifact.resourceContext.files.length, 128);
  assert.equal(result.artifact.resourceContext.files.reduce((sum, file) => sum + file.bytes, 0), 4 * 1024 * 1024);
  assert.equal((await store.resourceFile(result.artifact.id, 1, 'assets/r127.bin')).bytes, 4 * 1024 * 1024);
}));

test('actual manifest rename failure leaves project creation private and later saves clean', t => withStore(t, async store => {
  const before = store.snapshot();
  const restore = await blockManifest(store);
  try {
    await assert.rejects(store.createProject({ title: 'Failed project', kind: 'motion' }));
    assert.deepEqual(store.snapshot(), before);
  } finally { await restore(); }
  await store.save();
  const valid = await store.createProject({ title: 'Valid project', kind: 'motion' });
  assert.deepEqual(store.state().projects.map(project => project.id), [valid.id]);
  await assertManifest(store);
}));

test('actual manifest rename failure cleans a prepared template bundle and never publishes its IDs', t => withStore(t, async store => {
  const before = store.snapshot();
  const restore = await blockManifest(store);
  try {
    await assert.rejects(store.createFromTemplate(sourceArgs({ title: 'Failed copy' })));
    assert.deepEqual(store.snapshot(), before);
    assert.deepEqual(await readdir(store.files), []);
  } finally { await restore(); }
  await store.save();
  const valid = await store.createFromTemplate(sourceArgs({ title: 'Valid copy' }));
  await store.createProject({ title: 'Ordinary project', kind: 'website' });
  assert.deepEqual(store.state().projects.map(project => project.title), ['Ordinary project', 'Valid copy']);
  assert.deepEqual(await readdir(store.files), [valid.artifact.id]);
  await assertManifest(store);
}));

test('actual manifest rename failure preserves r1 and permits retry of the same next revision', t => withStore(t, async store => {
  const first = await store.createFromTemplate(sourceArgs());
  const before = store.snapshot();
  const restore = await blockManifest(store);
  try {
    await assert.rejects(store.saveArtifact({ projectId: first.project.id, name: 'index.html', content: '<h1>Failed r2</h1>', revision: 1 }));
    assert.deepEqual(store.snapshot(), before);
    assert.equal((await store.readContent(first.artifact.id)).revision, 1);
    assert.deepEqual((await readdir(dirname(first.artifact.path))).sort(), ['r1.html', 'r1.resources']);
  } finally { await restore(); }
  await store.createProject({ title: 'After failure', kind: 'document' });
  await store.save();
  assert.equal(store.artifact(first.artifact.id).artifact.revision, 1);
  const second = await store.saveArtifact({ projectId: first.project.id, name: 'index.html', content: '<h1>Valid r2</h1>', revision: 1 });
  assert.equal(second.revision, 2);
  assert.equal((await store.readContent(first.artifact.id, 1)).content, copyArgs().content);
  assert.equal((await store.readContent(first.artifact.id)).content, '<h1>Valid r2</h1>');
  await assertManifest(store);
}));

test('actual artifact write failure preserves state and does not leak into a later project commit', t => withStore(t, async store => {
  const first = await store.createFromTemplate(copyArgs());
  const before = store.snapshot();
  const collision = join(dirname(first.artifact.path), 'r2.html');
  await mkdir(collision);
  await assert.rejects(store.saveArtifact({ projectId: first.project.id, name: 'index.html', content: '<h1>Failed</h1>', revision: 1 }));
  assert.deepEqual(store.snapshot(), before);
  assert.equal((await lstat(collision)).isDirectory(), true);
  await store.createProject({ title: 'Later', kind: 'document' });
  await store.save();
  assert.equal(store.artifact(first.artifact.id).artifact.revision, 1);
  await rmdir(collision);
  assert.equal((await store.saveArtifact({ projectId: first.project.id, name: 'index.html', content: '<h1>Retry</h1>', revision: 1 })).revision, 2);
  await assertManifest(store);
}));

test('actual resource write failure cleans earlier writes and keeps failed template IDs unpublished', t => withStore(t, async store => {
  const prepare = store.prepareResources;
  let failedId;
  let blocked;
  store.prepareResources = async function (artifact, resources, prepared) {
    failedId = artifact.id;
    blocked = join(this.files, artifact.id, 'r1.resources', resources[1].path);
    // Arrange a real filesystem collision; production writeFile must reject it.
    await mkdir(blocked, { recursive: true });
    return prepare.call(this, artifact, resources, prepared);
  };
  const before = store.snapshot();
  try {
    await assert.rejects(store.createFromTemplate(sourceArgs({ resources: [
      { path: 'a.css', bytes: Buffer.from('written before failure') },
      { path: 'b.css', bytes: Buffer.from('blocked by directory') },
    ] })), error => ['EEXIST', 'EISDIR', 'EPERM', 'EACCES'].includes(error.code));
  } finally { store.prepareResources = prepare; }
  assert.deepEqual(store.snapshot(), before);
  assert.throws(() => store.artifact(failedId), { code: 'ENOENT' });
  await assert.rejects(store.resourceFile(failedId, 1, 'a.css'), { code: 'ENOENT' });
  await assert.rejects(readFile(join(store.files, failedId, 'r1.html')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(dirname(blocked), 'a.css')), { code: 'ENOENT' });
  assert.equal((await lstat(blocked)).isDirectory(), true, 'an existing collision belongs to the fixture');
  await store.save();
  await store.createProject({ title: 'After resource failure', kind: 'website' });
  assert.equal(store.state().projects.length, 1);
  await assertManifest(store);
}));

test('all mutation methods share order and queued save captures state after earlier publication', t => withStore(t, async store => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const commit = store.commit;
  let paused = false;
  store.commit = async function (candidate) {
    if (!paused) { paused = true; entered.resolve(); await release.promise; }
    return commit.call(this, candidate);
  };
  const firstTask = store.createFromTemplate(sourceArgs({ title: 'First' }));
  await entered.promise;
  const ordinaryTask = store.createProject({ title: 'Second', kind: 'motion' });
  const saveTask = store.save();
  try { assert.deepEqual(store.state().projects, []); }
  finally { release.resolve(); }
  const [first, ordinary] = await Promise.all([firstTask, ordinaryTask, saveTask]);
  await assertManifest(store);
  assert.deepEqual(store.state().projects.map(project => project.id), [ordinary.id, first.project.id]);
  const third = await store.createFromTemplate(copyArgs({ title: 'Third' }));
  store.commit = commit;
  assert.deepEqual(store.state().projects.map(project => project.id), [third.project.id, ordinary.id, first.project.id]);
  const saves = await Promise.allSettled(['One', 'Two'].map(content => store.saveArtifact({
    projectId: first.project.id, name: 'index.html', content, revision: 1,
  })));
  assert.equal(saves.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(saves.filter(result => result.status === 'rejected').length, 1);
  assert.equal((await store.readContent(first.artifact.id)).revision, 2);
  await assertManifest(store);
}));

test('save queued behind a failed candidate never persists that candidate', t => withStore(t, async store => {
  const before = store.snapshot();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const commit = store.commit;
  const restore = await blockManifest(store);
  let first = true;
  store.commit = async function (candidate) {
    if (!first) return commit.call(this, candidate);
    first = false;
    entered.resolve();
    await release.promise;
    try { return await commit.call(this, candidate); }
    finally { await restore(); }
  };
  const failed = store.createFromTemplate(sourceArgs({ title: 'Never published' }));
  const rejection = assert.rejects(failed);
  await entered.promise;
  const saved = store.save();
  release.resolve();
  await Promise.all([rejection, saved]);
  store.commit = commit;
  assert.deepEqual(store.snapshot(), before);
  await assertManifest(store, before);
  await store.createProject({ title: 'Success after failure', kind: 'motion' });
  assert.deepEqual(store.state().projects.map(project => project.title), ['Success after failure']);
  await assertManifest(store);
}));

test('resource reads serve only listed paths in the selected published revision', t => withStore(t, async store => {
  const result = await store.createFromTemplate(sourceArgs());
  const bundle = join(store.files, result.artifact.id, 'r1.resources');
  await writeFile(join(bundle, 'unlisted.css'), 'unlisted');
  for (const path of ['unlisted.css', 'pages/index.html', 'r1.html', 'ASSETS/theme.css']) {
    await assert.rejects(store.resourceFile(result.artifact.id, 1, path), { code: 'ENOENT' });
  }
  for (const path of ['../r1.html', '/absolute.css', 'assets/../../projects.json', '%2e%2e/r1.html', 'assets\\theme.css']) {
    await assert.rejects(store.resourceFile(result.artifact.id, 1, path));
  }
  await assert.rejects(store.resourceFile(result.artifact.id, 99, 'assets/theme.css'), /修订号/);
  const legacy = await store.createProject({ title: 'No bundle', kind: 'website' });
  const artifact = await store.saveArtifact({ projectId: legacy.id, name: 'index.html', content: '<h1>Plain</h1>' });
  await assert.rejects(store.resourceFile(artifact.id, 1, 'assets/theme.css'), { code: 'ENOENT' });
}));

test('resource reads detect both same-size byte tampering and size changes', t => withStore(t, async store => {
  const result = await store.createFromTemplate(sourceArgs());
  const resource = await store.resourceFile(result.artifact.id, 1, 'assets/theme.css');
  await writeFile(resource.path, 'x'.repeat(resource.bytes));
  await assert.rejects(store.resourceFile(result.artifact.id, 1, 'assets/theme.css'), /SHA-256/);
  await writeFile(resource.path, 'different size');
  await assert.rejects(store.resourceFile(result.artifact.id, 1, 'assets/theme.css'), /大小/);
}));

test('resource reads reject a symlinked parent even when outside bytes have a matching hash', t => withStore(t, async (store, directory) => {
  const result = await store.createFromTemplate(sourceArgs());
  const assets = join(store.files, result.artifact.id, 'r1.resources', 'assets');
  const outside = join(directory, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'theme.css'), 'h1 { color: red; }');
  await rename(assets, `${assets}.original`);
  await symlink(resolve(outside), assets, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(store.resourceFile(result.artifact.id, 1, 'assets/theme.css'), /symlink|越界/);
}));

test('resource reads reject a symlinked file with otherwise matching bytes', t => withStore(t, async (store, directory) => {
  const result = await store.createFromTemplate(sourceArgs());
  const resource = await store.resourceFile(result.artifact.id, 1, 'assets/theme.css');
  const outside = join(directory, 'outside.css');
  await writeFile(outside, 'h1 { color: red; }');
  await unlink(resource.path);
  try { await symlink(outside, resource.path, 'file'); }
  catch (error) { if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error; t.skip(`File symlink unavailable: ${error.code}`); return; }
  await assert.rejects(store.resourceFile(result.artifact.id, 1, 'assets/theme.css'), /symlink/);
}));

test('artifact and template writes reject a replaced files directory symlink', t => withStore(t, async (store, directory) => {
  const project = await store.createProject({ title: 'Existing', kind: 'website' });
  const before = store.snapshot();
  const outside = join(directory, 'outside');
  await mkdir(outside);
  await rename(store.files, `${store.files}.original`);
  await symlink(resolve(outside), store.files, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(store.createFromTemplate(sourceArgs()), /symlink/);
  await assert.rejects(store.saveArtifact({ projectId: project.id, name: 'index.html', content: '<h1>Rejected</h1>' }), /symlink/);
  assert.deepEqual(store.snapshot(), before);
  assert.deepEqual(await readdir(outside), []);
  await assertManifest(store, before);
}));

test('resource writes reject a symlinked bundle parent without writing outside', t => withStore(t, async (store, directory) => {
  const outside = join(directory, 'outside');
  await mkdir(outside);
  const prepare = store.prepareResources;
  store.prepareResources = async function (artifact, resources, prepared) {
    const bundle = join(this.files, artifact.id, 'r1.resources');
    await mkdir(bundle);
    await symlink(resolve(outside), join(bundle, 'assets'), process.platform === 'win32' ? 'junction' : 'dir');
    return prepare.call(this, artifact, resources, prepared);
  };
  try { await assert.rejects(store.createFromTemplate(sourceArgs()), /symlink/); }
  finally { store.prepareResources = prepare; }
  assert.deepEqual(store.state().projects, []);
  assert.deepEqual(await readdir(outside), []);
  await assertManifest(store);
}));
