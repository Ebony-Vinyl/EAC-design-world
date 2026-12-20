import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine } from '../src/engine.mjs';

const deferred = () => { let resolve; const promise = new Promise(accept => { resolve = accept; }); return { promise, resolve }; };
async function setup(t, action) {
  const parent = join(tmpdir(), 'opencode'); await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'eac-guide-store-'));
  const engine = await createEngine({ dataDir: directory }); let passed = false;
  const releases = [];
  t.after(async () => { for (const release of releases) release(); await engine.close(); if (passed) await rm(directory, { recursive: true, force: true }); else console.error(`Retained queued Store fixture: ${directory}`); });
  let project = await engine.handle('project_create', { title: 'Private guide commit', width: 320, height: 180, fps: 24 });
  project = (await engine.handle('production_workflow', { projectId: project.id, revision: project.revision, action: 'save-plan', shots: [{ description: 'Source shot', duration: 1 }] })).project;
  let guideId;
  if (action === 'reuse-guide') { const saved = await engine.handle('production_workflow', { projectId: project.id, revision: project.revision, action: 'save-guide', source: 'plan' }); project = saved.project; guideId = saved.guide.id; }
  const run = () => engine.handle('production_workflow', { action, projectId: project.id, revision: project.revision, guideId, source: 'plan', title: 'Private independent copy' });
  function barrier({ fail = false, physicalFailure = false } = {}) {
    const release = deferred(), entered = deferred(), write = engine.store.writeState.bind(engine.store); let first = true;
    releases.push(release.resolve);
    engine.store.writeState = async state => {
      if (!first) return write(state); first = false; entered.resolve(); await release.promise;
      if (physicalFailure) {
        const backup = `${engine.store.file}.retained`;
        await rename(engine.store.file, backup); await mkdir(engine.store.file);
        try { return await write(state); }
        finally { await rm(engine.store.file, { recursive: true, force: true }); await rename(backup, engine.store.file); }
      }
      if (fail) throw new Error('Injected queued candidate persistence failure');
      return write(state);
    };
    return { entered: entered.promise, release: release.resolve };
  }
  return { engine, project, directory, run, barrier, done: () => { passed = true; } };
}
const outcome = promise => promise.then(value => ({ ok: true, value }), error => ({ ok: false, error }));
const disk = async store => JSON.parse(await readFile(store.file, 'utf8'));

for (const action of ['save-guide', 'reuse-guide']) for (const fail of [true, false]) {
  test(`${action}: ${fail ? 'failed' : 'successful'} private commit with queued settings and same-project edit`, async t => {
    const f = await setup(t, action), before = f.engine.store.snapshot(), gate = f.barrier({ fail });
    const a = outcome(f.run()); await gate.entered;
    assert.deepEqual(f.engine.store.snapshot(), before, 'uncommitted guide/copy and revision are invisible');
    assert.deepEqual(await disk(f.engine.store), before, 'paused write has not changed persisted state');
    const settings = f.engine.settingsUpdate({ quality: 'draft' });
    const edit = outcome(f.engine.store.updateProject(f.project.id, p => { p.brief = 'Concurrent edit preserved'; }, f.project.revision));
    gate.release();
    const [result, change] = await Promise.all([a, edit, settings]).then(([result, change]) => [result, change]);
    assert.equal(result.ok, !fail);
    if (fail) assert.match(result.error.message, /Injected queued/);
    const conflict = !fail && action === 'save-guide'; assert.equal(change.ok, !conflict);
    if (conflict) assert.match(change.error.message, /其他操作修改/);
    const persisted = await disk(f.engine.store), source = persisted.projects.find(p => p.id === f.project.id);
    assert.equal(persisted.settings.quality, 'draft');
    assert.equal(source.motionGuides?.length || 0, action === 'save-guide' ? Number(!fail) : 1);
    assert.equal(persisted.projects.length, action === 'reuse-guide' && !fail ? 2 : 1);
    if (!conflict) assert.equal(source.brief, 'Concurrent edit preserved');
    assert.deepEqual(persisted, f.engine.store.snapshot());
    f.done();
  });
}

for (const action of ['save-guide', 'reuse-guide']) {
  test(`${action}: real atomic replacement failure cannot leak into the next successful disk save`, async t => {
    const f = await setup(t, action), before = f.engine.store.snapshot(), gate = f.barrier({ physicalFailure: true });
    const a = outcome(f.run()); await gate.entered;
    const settings = f.engine.settingsUpdate({ quality: 'draft' });
    gate.release(); const result = await a; await settings;
    assert.equal(result.ok, false); assert.match(result.error.code, /EISDIR|EPERM|EACCES|EEXIST/);
    const persisted = await disk(f.engine.store);
    assert.deepEqual(persisted.projects, before.projects); assert.equal(persisted.settings.quality, 'draft');
    assert.ok((await readdir(f.directory)).every(name => !name.endsWith('.tmp') && !name.endsWith('.retained')));
    f.done();
  });
}

test('queued background edits, linked review commits and ordinary project insertion preserve a successfully committed guide', async t => {
  const f = await setup(t, 'save-guide'), gate = f.barrier();
  const a = outcome(f.run()); await gate.entered;
  const background = f.engine.store.updateProject(f.project.id, p => { p.voiceInfo = { name: 'Concurrent local voice' }; });
  const ordinary = { ...structuredClone(f.project), id: 'ordinary-new-project', revision: 1, title: 'Ordinary concurrent creation' };
  f.engine.store.state.projects.unshift(ordinary);
  const ordinarySave = f.engine.store.save();
  const linked = f.engine.store.updateProject(f.project.id, p => { p.brief = 'Linked review edit'; }, f.project.revision + 2,
    { revision: 0, mutate: review => { review.threads.push({ id: 'original-review-thread' }); } });
  const independent = f.engine.store.updateReview(f.project.id, review => { review.threads.push({ id: 'independent-review-thread' }); }, 1, f.project.revision + 3);
  gate.release(); const result = await a; assert.equal(result.ok, true);
  await Promise.all([background, ordinarySave, linked, independent]);
  assert.equal(f.engine.store.state.projects.find(p => p.id === ordinary.id), ordinary, 'unrelated live project identity is retained');
  const source = f.engine.store.project(f.project.id);
  assert.equal(source.motionGuides.length, 1); assert.equal(source.voiceInfo.name, 'Concurrent local voice');
  assert.equal(source.brief, 'Linked review edit');
  assert.deepEqual(f.engine.store.review(source.id).threads.map(thread => thread.id), ['original-review-thread', 'independent-review-thread']);
  const beforeConflict = f.engine.store.snapshot();
  await assert.rejects(f.engine.store.updateReview(source.id, review => { review.threads.push({ id: 'must-not-appear' }); }, 1, source.revision), /批注/);
  assert.deepEqual(f.engine.store.snapshot(), beforeConflict); assert.deepEqual(await disk(f.engine.store), beforeConflict);
  f.done();
});

test('a guide queued behind a project edit checks revision in its Store slot and never overwrites that edit', async t => {
  const f = await setup(t, 'save-guide'), gate = f.barrier();
  const edit = f.engine.store.updateProject(f.project.id, p => { p.brief = 'Earlier queued edit'; }, f.project.revision);
  await gate.entered;
  const a = outcome(f.run()); gate.release(); await edit; const result = await a;
  assert.equal(result.ok, false); assert.match(result.error.message, /修订|修改/);
  assert.equal(f.engine.store.project(f.project.id).motionGuides, undefined);
  assert.equal((await disk(f.engine.store)).projects[0].brief, 'Earlier queued edit');
  f.done();
});

test('close drains an admitted guide commit and rejects one that has not entered its Store slot', async t => {
  const f = await setup(t, 'save-guide'), gate = f.barrier();
  const a = outcome(f.run()); await gate.entered;
  const second = outcome(f.run());
  const close = f.engine.close(); gate.release();
  const [firstResult, secondResult] = await Promise.all([a, second, close]).then(([firstResult, secondResult]) => [firstResult, secondResult]);
  assert.equal(firstResult.ok, true); assert.equal(secondResult.ok, false); assert.match(secondResult.error.message, /关闭/);
  assert.equal((await disk(f.engine.store)).projects[0].motionGuides.length, 1);
  f.done();
});
test('two guides admitted at the same revision conflict inside the Store slot after the first commit', async t => {
  const f = await setup(t, 'save-guide'), gate = f.barrier();
  const first = outcome(f.run()); await gate.entered;
  const second = outcome(f.run());
  gate.release(); const [a, b] = await Promise.all([first, second]);
  assert.equal(a.ok, true); assert.equal(b.ok, false); assert.match(b.error.message, /其他操作修改/);
  assert.equal(f.engine.store.project(f.project.id).motionGuides.length, 1);
  assert.deepEqual(await disk(f.engine.store), f.engine.store.snapshot());
  f.done();
});