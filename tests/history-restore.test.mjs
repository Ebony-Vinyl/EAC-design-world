import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Store } from '../src/store.mjs';
import { DesignStore } from '../src/design-store.mjs';
import { motionToHtml } from '../src/motion-composition.mjs';

async function setup(t, Type) {
  const root = await mkdtemp(join(tmpdir(), 'eac-history-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  return new Type(root).init();
}

async function expectPreserved(store, operation, expected) {
  const before = store.snapshot();
  const manifest = await readFile(store.file, 'utf8');
  await assert.rejects(operation, expected);
  assert.deepEqual(store.snapshot(), before);
  assert.equal(await readFile(store.file, 'utf8'), manifest);
  assert.deepEqual((await readdir(store.root)).filter(name => name.endsWith('.tmp')), []);
}

function missing(...names) {
  return error => {
    assert.equal(error.code, 'HISTORY_MEDIA_MISSING');
    assert.deepEqual(error.missingMedia, names);
    assert.match(error.message, /媒体缺失/);
    assert.ok(error.message.includes(names[0]));
    return true;
  };
}

async function video(t) {
  const store = await setup(t, Store);
  const path = join(store.root, 'source.mp4');
  await writeFile(path, 'source');
  const clip = { id: 'old', assetId: 'v', kind: 'video', path, duration: 2, start: 0, track: 0 };
  const project = {
    id: 'video', revision: 5, title: 'Current title', captions: [{ text: 'Current caption' }],
    assets: [{ id: 'v', kind: 'video', path }, { id: 'unused', kind: 'audio', path: join(store.root, 'unused.wav') }],
    clips: [{ ...clip, id: 'current', duration: 1 }], beatSheet: [{ shot: 1, purpose: 'Current' }],
    history: [{ revision: 2, clips: [clip], beatSheet: [{ shot: 1, purpose: 'Earlier' }] }],
  };
  store.state.projects.push(project);
  await store.save();
  return { store, project, clip, args: { projectId: project.id, revision: 5, historyRevision: 2 } };
}

test('video restores a saved cut, preserves the displaced cut and ignores unrelated missing assets', async t => {
  const { store, project, args } = await video(t);
  const restored = await store.restoreHistory(args);
  assert.equal(restored.revision, 6);
  assert.deepEqual(restored.clips, project.history[0].clips);
  assert.deepEqual(restored.beatSheet, project.history[0].beatSheet);
  assert.deepEqual(restored.captions, project.captions);
  assert.equal(restored.history.at(-1).revision, 5);
  assert.deepEqual(restored.history.at(-1).clips, project.clips);
  assert.deepEqual(restored.history.at(-1).beatSheet, project.beatSheet);
  await store.updateProject(project.id, next => { next.beatSheet[0].purpose = 'Edited'; }, 6);
  const reopened = await new Store(store.root).init();
  const undone = await reopened.restoreHistory({ ...args, revision: 7, historyRevision: 5 });
  assert.equal(undone.revision, 8);
  assert.deepEqual(undone.clips, project.clips);
  assert.deepEqual(undone.history[0], project.history[0]);
});

test('missing video, LUT and active audio are reported once without publishing a partial timeline', async t => {
  const { store, project, clip, args } = await video(t);
  clip.inputLut = join(store.root, 'input.cube');
  project.history[0].clips.push({ ...clip, id: 'repeat', start: 2 });
  project.musicPath = join(store.root, 'music.wav');
  project.voicePath = join(store.root, 'voice.wav');
  await store.save();
  await unlink(clip.path);
  await expectPreserved(store, () => store.restoreHistory(args), missing('source.mp4', 'input.cube', 'music.wav', 'voice.wav'));
});

test('history cannot rebind a video clip using a mismatched project asset ID or accept a stale revision', async t => {
  const { store, clip, args } = await video(t);
  for (const extra of [{ revision: undefined }, { revision: 4 }, { historyRevision: 5 }, { historyRevision: 3 }]) {
    await expectPreserved(store, () => store.restoreHistory({ ...args, ...extra }), /修订|版本/);
  }
  clip.assetId = 'unused';
  await store.save();
  await expectPreserved(store, () => store.restoreHistory(args), missing('source.mp4'));
});

test('a video source lost after validation aborts the write and leaves the same revision retryable', async t => {
  const { store, args, clip } = await video(t);
  await expectPreserved(store, () => store.restoreHistory(args, {
    validateTimeline: async () => unlink(clip.path),
  }), missing('source.mp4'));
  await writeFile(clip.path, 'source');
  assert.equal((await store.restoreHistory(args)).revision, 6);
});

test('an edit committed during timeline validation wins over the pending restore', async t => {
  const { store, project, args } = await video(t);
  const edit = () => store.updateProject(project.id, next => { next.title = 'Concurrent edit'; }, 5);
  await assert.rejects(store.restoreHistory(args, { validateTimeline: edit }), /修改/);
  const reopened = await new Store(store.root).init();
  assert.equal(reopened.project(project.id).title, 'Concurrent edit');
  assert.deepEqual(reopened.project(project.id).history, project.history);
  assert.deepEqual(reopened.project(project.id).clips, project.clips);
});

async function design(t) {
  const store = await setup(t, DesignStore);
  const { project, artifact } = await store.createFromTemplate({
    title: 'Design history', kind: 'motion', editor: 'source', provenance: { source: 'fixture' },
    name: 'scene', entryPath: 'pages/index.html', content: '<!doctype html><img src="../assets/frame.png">',
    resources: [{ path: 'assets/frame.png', bytes: Buffer.from('frame') }],
  });
  const current = await store.saveArtifact({ projectId: project.id, name: artifact.name, content: '<svg/>', revision: 1 });
  const resource = await store.resourceFile(artifact.id, 1, 'assets/frame.png');
  return { store, artifact, current, resource, args: { projectId: project.id, artifactId: artifact.id, revision: 2, historyRevision: 1 } };
}

test('design restore appends a revision with the original type, bytes and resource scope', async t => {
  const { store, artifact, current, args } = await design(t);
  const result = await store.restoreHistory(args);
  assert.equal(result.id, artifact.id);
  assert.equal(result.revision, 3);
  assert.equal(result.kind, 'html');
  assert.deepEqual(result.resourceContext, artifact.resourceContext);
  assert.equal(result.assetBase, `/design-preview/${artifact.id}/3/pages/`);
  assert.notEqual(result.path, artifact.path);
  assert.equal(await readFile(result.path, 'utf8'), await readFile(artifact.path, 'utf8'));
  assert.equal(await readFile(current.path, 'utf8'), '<svg/>');
  const reopened = await new DesignStore(store.root).init();
  assert.equal((await reopened.readContent(artifact.id)).revision, 3);
  assert.equal((await reopened.readContent(artifact.id, 2)).kind, 'svg');
  await expectPreserved(reopened, () => reopened.restoreHistory(args), /修订/);
});

test('a missing or tampered design resource blocks draft loading and restoration without changing the current source', async t => {
  const { store, artifact, resource, args } = await design(t);
  await writeFile(resource.path, 'other');
  for (const phase of ['tampered', 'missing']) {
    if (phase === 'missing') await unlink(resource.path);
    await assert.rejects(store.readContent(artifact.id, 1), missing('assets/frame.png'));
    await expectPreserved(store, () => store.restoreHistory(args), missing('assets/frame.png'));
    assert.equal((await store.readContent(artifact.id)).content, '<svg/>');
  }
});

test('design restore rejects a foreign artifact and a missing historical entry before creating files', async t => {
  const { store, artifact, args } = await design(t);
  const other = await store.createProject({ title: 'Other', kind: 'motion' });
  await expectPreserved(store, () => store.restoreHistory({ ...args, projectId: other.id }), /不属于/);
  await unlink(artifact.path);
  await expectPreserved(store, () => store.restoreHistory(args), missing(artifact.name));
  assert.deepEqual((await readdir(dirname(artifact.path))).sort(), ['r1.resources', 'r2.svg']);
});

test('history detects unlisted source dependencies while native self-contained motion remains restorable', async t => {
  const store = await setup(t, DesignStore);
  const project = await store.createProject({ title: 'Motion', kind: 'motion' });
  const save = (revision, content) => store.saveArtifact({ projectId: project.id, name: 'motion.html', revision, content });
  const first = await save(0, '<!doctype html><video src="missing.mp4"></video>');
  const native = motionToHtml({ version: 1, width: 1280, height: 720, fps: 30, duration: 2, background: '#111827', layers: [] });
  await save(1, native);
  await save(2, '<h1>Current</h1>');
  const args = { projectId: project.id, artifactId: first.id, revision: 3 };
  await expectPreserved(store, () => store.restoreHistory({ ...args, historyRevision: 1 }), missing('missing.mp4'));
  const restored = await store.restoreHistory({ ...args, historyRevision: 2 });
  assert.equal(restored.revision, 4);
  assert.equal((await store.readContent(first.id)).content, native);
});

test('design resource loss during publication discards the candidate and permits retry at the same version', async t => {
  const { store, artifact, args, resource } = await design(t);
  const commit = store.commit.bind(store);
  store.commit = async (...params) => {
    await unlink(resource.path);
    return commit(...params);
  };
  await expectPreserved(store, () => store.restoreHistory(args), missing('assets/frame.png'));
  assert.ok(!(await readdir(dirname(artifact.path))).includes('r3.html'));
  store.commit = commit;
  await writeFile(resource.path, 'frame');
  assert.equal((await store.restoreHistory(args)).revision, 3);
});
