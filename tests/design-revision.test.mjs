import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesignStore } from '../src/design-store.mjs';

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'eac-design-revision-'));
  const store = await new DesignStore(directory).init();
  t.after(async () => {
    await store.flush();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return store;
}

test('cross-type revisions retain their own kind and immutable bytes in existing manifests', async t => {
  const store = await setup(t);
  const project = await store.createProject({ title: 'Mixed revisions', kind: 'document' });
  const versions = [
    { kind: 'svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><text>First</text></svg>' },
    { kind: 'html', content: '<!doctype html><h1>Second</h1>' },
    { kind: 'markdown', content: '# Third' },
  ];
  let artifact;
  for (const [index, version] of versions.entries()) {
    artifact = await store.saveArtifact({ projectId: project.id, name: '作品', content: version.content, revision: index });
    assert.equal(artifact.kind, version.kind);
    assert.equal(store.state().projects[0].artifacts[0].kind, version.kind);
  }
  const manifest = JSON.parse(await readFile(store.file, 'utf8'));
  assert.equal(manifest.version, 1);
  assert.equal(manifest.projects[0].artifacts[0].kind, 'markdown');
  for (const revision of manifest.projects[0].artifacts[0].revisions) {
    assert.deepEqual(Object.keys(revision).sort(), ['bytes', 'createdAt', 'path', 'revision']);
  }
  const reopened = await new DesignStore(store.root).init();
  assert.deepEqual(JSON.parse(await readFile(store.file, 'utf8')), manifest);
  for (const [index, version] of versions.entries()) {
    const revision = index + 1;
    const content = await reopened.readContent(artifact.id, revision);
    const file = reopened.fileFor(artifact.id, revision);
    assert.equal(content.kind, version.kind);
    assert.equal(file.kind, version.kind);
    assert.equal(content.revision, revision);
    assert.equal(content.content, version.content);
    assert.equal(await readFile(file.path, 'utf8'), version.content);
  }
  assert.equal((await reopened.readContent(artifact.id)).kind, 'markdown');
  assert.equal(reopened.fileFor(artifact.id).kind, 'markdown');
});

test('current artifact views derive kind from their selected immutable path', async t => {
  const store = await setup(t);
  const project = await store.createProject({ title: 'Existing metadata', kind: 'image' });
  const saved = await store.saveArtifact({ projectId: project.id, name: 'image', content: '<svg/>' });
  const { artifact } = store.artifact(saved.id);
  artifact.kind = 'html';
  const current = store.state().projects[0].artifacts[0];
  assert.equal(current.kind, 'svg');
  assert.equal(current.path, saved.path);
  assert.equal(current.revision, saved.revision);
  assert.equal(artifact.kind, 'html', 'reading a view must not rewrite persisted metadata');
});

test('design session creation and filtering share truncation and preserve unscoped visibility', async t => {
  const store = await setup(t);
  const sessionId = '会话 '.repeat(67);
  assert.equal(sessionId.length, 201);
  const scoped = await store.createProject({ title: 'Long session', kind: 'website', sessionId });
  assert.equal(scoped.sessionId, sessionId.slice(0, 200));
  await store.createProject({ title: 'Other session', kind: 'website', sessionId: 'other' });
  const unscoped = [];
  for (const value of [undefined, null, '']) {
    const project = await store.createProject({ title: 'Unscoped', kind: 'deck', sessionId: value });
    assert.equal(project.sessionId, null);
    unscoped.push(project.id);
  }
  const ids = state => state.projects.map(project => project.id).sort();
  for (const query of [sessionId, sessionId.slice(0, 200)]) {
    const state = store.state(query);
    assert.equal(state.sessionId, scoped.sessionId);
    assert.deepEqual(ids(state), [scoped.id, ...unscoped].sort());
  }
  for (const value of [0, false, ' ']) {
    const project = await store.createProject({ title: 'String coercion', kind: 'document', sessionId: value });
    assert.equal(project.sessionId, String(value));
    assert.deepEqual(ids(store.state(value)), [project.id, ...unscoped].sort());
  }
  for (const query of [undefined, null, '']) {
    assert.equal(store.state(query).sessionId, null);
    assert.equal(store.state(query).projects.length, store.snapshot().projects.length);
  }
});
