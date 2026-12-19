import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { createRemoteEngine } from '../plugin/host.mjs';
import { mcpRoute } from '../src/mcp.mjs';
import { requireProductionTimeline } from '../src/production.mjs';

const shots = [{ id: 'opening', description: '首镜 | 产品实拍', narration: '脚本仍需合成', duration: 2, assetId: null, sourceIn: 0 },
  { id: 'detail', description: '展示细节', narration: '', duration: 1.5, assetId: null, sourceIn: 0 }];
async function fixture(t) {
  const parent = join(tmpdir(), 'opencode'); await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'eac-motion-guide-'));
  const engine = await createEngine({ dataDir: directory });
  let app, passed = false;
  t.after(async () => {
    try { await app?.close(); await engine.close(); }
    finally {
      if (passed) await rm(directory, { recursive: true, force: true });
      else console.error(`Retained Motion guide failure: ${directory}`);
    }
  });
  const project = await engine.handle('project_create', { title: 'Original guide source', brief: 'Creative brief is not an approved brand kit', width: 320, height: 180, fps: 24 });
  const plan = async (current = project) => (await engine.handle('production_workflow', { action: 'save-plan', projectId: current.id, revision: current.revision, shots })).project;
  return { engine, directory, project, plan, app: async () => (app ||= await startServer({ engine, port: 0 })), done: () => { passed = true; } };
}
const guide = (engine, project, action, extra = {}) => engine.handle('production_workflow', { action, projectId: project.id, revision: project.revision, ...extra });

test('Motion.md uses the same pinned guide bytes over engine, HTTP, native proxy and MCP mappings', async t => {
  const f = await fixture(t), project = await f.plan(), app = await f.app();
  const empty = await guide(f.engine, project, 'get-guide');
  assert.equal(empty.guide, null); assert.equal(empty.markdown, '');
  const saved = await guide(f.engine, project, 'save-guide', { source: 'plan', notes: { brandKit: 'Only explicitly entered brand', soundCues: 'Quiet introductory cue' } });
  assert.equal(saved.project.revision, project.revision + 1); assert.equal(saved.guide.sourceRevision, project.revision);
  assert.match(saved.markdown, /Motion\.md/); assert.match(saved.markdown, /Only explicitly entered brand/);
  assert.equal(saved.stale, false); assert.equal(saved.versions.length, 1);
  const native = createRemoteEngine(app.url);
  assert.equal((await native.handle('production_workflow', { action: 'get-guide', projectId: project.id, guideId: saved.guide.id })).markdown, saved.markdown);
  const args = { action: 'get-guide', projectId: project.id, guideId: saved.guide.id };
  const [method, path, body] = mcpRoute('production_workflow', args);
  const mapped = await fetch(`${app.url}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.equal(mapped.status, 200); assert.equal((await mapped.json()).markdown, saved.markdown);
  const downloadPath = `${app.url}/api/projects/${project.id}/production/guide?guideId=${saved.guide.id}&download=1`;
  const response = await fetch(downloadPath);
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /text\/markdown/);
  assert.match(response.headers.get('content-disposition'), /filename="Motion.md"/);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.toString('utf8'), saved.markdown); assert.equal(bytes.length, Number(response.headers.get('content-length')));
  const head = await fetch(downloadPath, { method: 'HEAD' }); assert.equal(head.status, 200); assert.equal((await head.arrayBuffer()).byteLength, 0);
  assert.equal((await fetch(`${app.url}/api/projects/${project.id}/production/guide?download=1`)).status, 400);
  assert.equal((await fetch(`${app.url}/api/projects/${project.id}/production/guide`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 405);
  const disk = JSON.parse(await readFile(f.engine.store.file, 'utf8'));
  assert.deepEqual(disk.projects.find(p => p.id === project.id).motionGuides[0], saved.guide);
  const blocked = await fetch(`${app.url}/api/projects/${project.id}/production`, { method: 'POST', headers: { origin: 'https://untrusted.example', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'save-guide', source: 'plan', revision: saved.project.revision }) });
  assert.equal(blocked.status, 403);
  f.done();
});

test('Motion guides preserve media workflow approvals and ordinary projects without enabling production gates', async t => {
  const f = await fixture(t);
  const source = await f.engine.store.updateProject(f.project.id, p => {
    p.assets = [{ id: 'still', name: 'product.png', kind: 'image', path: 'C:/private/product.png', duration: 0 }];
    p.clips = [{ id: 'clip', assetId: 'still', path: 'C:/private/product.png', kind: 'image', start: 0, duration: 2, sourceIn: 0, speed: 1, track: 3, volume: 0.4 }];
    p.lastOutput = { path: 'C:/private/existing.mp4', revision: 1 };
  }, f.project.revision);
  const saved = await guide(f.engine, source, 'save-guide', { source: 'timeline' });
  assert.equal(saved.project.production, undefined); assert.doesNotThrow(() => requireProductionTimeline(saved.project));
  for (const key of ['clips', 'assets', 'lastOutput', 'history']) assert.deepEqual(saved.project[key], source[key]);
  assert.equal(saved.markdown.includes('C:/private'), false);
  const planned = await f.plan(saved.project);
  const approved = (await f.engine.handle('production_review', { projectId: planned.id, revision: planned.revision, stage: 'plan', note: 'Explicit original approval' })).project;
  const withGuide = await guide(f.engine, approved, 'save-guide', { source: 'plan' });
  assert.deepEqual(withGuide.project.production, approved.production);
  const second = await guide(f.engine, withGuide.project, 'save-guide', { source: 'plan', notes: { transitions: 'Editorial cue, not an applied effect' } });
  const old = await guide(f.engine, second.project, 'get-guide', { guideId: withGuide.guide.id });
  assert.equal(old.markdown, withGuide.markdown); assert.equal(second.guide.version, 3);
  f.done();
});

test('Guide reuse creates independent unbound shots and leaves source revisions, assets, history and approvals intact', async t => {
  const f = await fixture(t), planned = await f.plan();
  const saved = await guide(f.engine, planned, 'save-guide', { source: 'plan', notes: { replacements: 'Supply licensed product photography' } });
  const before = await f.engine.handle('project_get', { projectId: planned.id });
  const result = await guide(f.engine, before, 'reuse-guide', { guideId: saved.guide.id, title: 'Independent plan' });
  const created = result.project;
  assert.notEqual(created.id, before.id); assert.equal(created.revision, 1); assert.equal(result.sourceProjectId, before.id);
  assert.deepEqual(created.assets, []); assert.deepEqual(created.clips, []); assert.deepEqual(created.history, []);
  assert.equal(created.lastOutput, undefined); assert.equal(created.production.planApproval, undefined);
  assert.equal(created.production.assembledPlan, undefined); assert.equal(created.production.deliveryApproval, undefined);
  assert.deepEqual(created.production.shots.map(s => [s.description, s.narration, s.duration, s.assetId, s.sourceIn]), shots.map(s => [s.description, s.narration, s.duration, null, 0]));
  assert.ok(created.production.shots.every(s => !shots.some(original => original.id === s.id)));
  assert.deepEqual(await f.engine.handle('project_get', { projectId: before.id }), before);
  const changed = await f.engine.handle('production_workflow', { action: 'save-plan', projectId: created.id, revision: created.revision, shots: created.production.shots.map(s => ({ ...s, description: 'New independent description' })) });
  assert.equal(changed.project.revision, 2); assert.deepEqual(await f.engine.handle('project_get', { projectId: before.id }), before);
  assert.equal((await f.engine.state({ includeTemplates: false })).jobs.length, 0);
  f.done();
});

test('DESIGN.md references pin the selected immutable Markdown revision and survive later design changes', async t => {
  const f = await fixture(t), project = await f.plan();
  const design = await f.engine.handle('design_project_create', { title: 'Brand rules', kind: 'document' });
  let artifact = await f.engine.handle('design_artifact_save', { projectId: design.id, name: 'DESIGN', content: '# Original brand\nUse approved palette.' });
  artifact = await f.engine.handle('design_artifact_save', { projectId: design.id, name: 'DESIGN', content: '<!doctype html><h1>Current HTML</h1>', revision: 1 });
  const saved = await guide(f.engine, project, 'save-guide', { source: 'plan', designReference: { artifactId: artifact.id, revision: 1 } });
  assert.equal(saved.guide.designReference.revision, 1); assert.match(saved.markdown, /Original brand/); assert.equal(saved.guide.designReference.sha256.length, 64);
  artifact = await f.engine.handle('design_artifact_save', { projectId: design.id, name: 'DESIGN', content: '# Later palette', revision: 2 });
  assert.equal((await guide(f.engine, saved.project, 'get-guide')).markdown, saved.markdown);
  await assert.rejects(guide(f.engine, saved.project, 'save-guide', { source: 'plan', designReference: { artifactId: artifact.id, revision: 2 } }), /Markdown/);
  await assert.rejects(guide(f.engine, saved.project, 'save-guide', { source: 'plan', designReference: { artifactId: artifact.id, revision: 1, content: 'forged' } }), /固定修订/);
  f.done();
});

test('Guide conflicts, reference read races and failed persistence never publish partial saves or copies', async t => {
  const f = await fixture(t), project = await f.plan();
  await assert.rejects(guide(f.engine, project, 'save-guide', { revision: project.revision - 1, source: 'plan' }), /修订/);
  const design = await f.engine.handle('design_project_create', { title: 'Brand', kind: 'document' });
  const artifact = await f.engine.handle('design_artifact_save', { projectId: design.id, name: 'DESIGN.md', content: '# Fixed rules' });
  const read = f.engine.designStore.readContent.bind(f.engine.designStore);
  f.engine.designStore.readContent = async (...args) => {
    const result = await read(...args);
    await f.engine.store.updateProject(project.id, p => { p.brief = 'Changed while awaiting design revision'; }, project.revision);
    return result;
  };
  await assert.rejects(guide(f.engine, project, 'save-guide', { source: 'plan', designReference: { artifactId: artifact.id, revision: 1 } }), /变化/);
  f.engine.designStore.readContent = read;
  let current = await f.engine.handle('project_get', { projectId: project.id }); assert.equal(current.motionGuides, undefined);
  const writeState = f.engine.store.writeState.bind(f.engine.store), snapshot = f.engine.store.snapshot();
  f.engine.store.writeState = async () => { throw new Error('Deliberate local save failure'); };
  await assert.rejects(guide(f.engine, current, 'save-guide', { source: 'plan' }), /Deliberate local save failure/);
  assert.deepEqual(f.engine.store.snapshot(), snapshot);
  f.engine.store.writeState = writeState;
  const saved = await guide(f.engine, current, 'save-guide', { source: 'plan' }); current = saved.project;
  const beforeReuse = f.engine.store.snapshot();
  f.engine.store.writeState = async () => { throw new Error('Deliberate local copy failure'); };
  await assert.rejects(guide(f.engine, current, 'reuse-guide', { guideId: saved.guide.id, title: 'Must not appear' }), /Deliberate local copy failure/);
  assert.deepEqual(f.engine.store.snapshot(), beforeReuse);
  f.engine.store.writeState = writeState;
  f.done();
});

test('Guide snapshots persist across restart and unsupported timeline reuse preserves the actual source layout', async t => {
  const f = await fixture(t);
  const project = await f.engine.store.updateProject(f.project.id, p => {
    p.assets = [{ id: 'video', name: 'real-reference.mp4', kind: 'video', duration: 20, path: 'C:/original/reference.mp4' }];
    p.clips = [{ id: 'c1', assetId: 'video', kind: 'video', start: 0, duration: 2, sourceIn: 3, speed: 1, track: 0 },
      { id: 'c2', assetId: 'video', kind: 'video', start: 4, duration: 2, sourceIn: 7, speed: 2, track: 2 }];
  }, f.project.revision);
  const saved = await guide(f.engine, project, 'save-guide', { source: 'timeline' });
  const before = f.engine.store.snapshot();
  await assert.rejects(guide(f.engine, saved.project, 'reuse-guide', { guideId: saved.guide.id, title: 'Unsupported flattening' }), Error);
  assert.deepEqual(f.engine.store.snapshot(), before);
  await f.engine.close();
  const reopened = await createEngine({ dataDir: f.directory });
  try {
    const view = await guide(reopened, saved.project, 'get-guide', { guideId: saved.guide.id });
    assert.equal(view.markdown, saved.markdown); assert.deepEqual(view.guide, saved.guide); assert.equal(view.stale, false);
  } finally { await reopened.close(); }
  f.done();
});
test('Guide writes use shared native and MCP contracts and require current source revision', async t => {
  const f = await fixture(t), project = await f.plan(), app = await f.app(), native = createRemoteEngine(app.url);
  const saved = await native.handle('production_workflow', { projectId: project.id, action: 'save-guide', revision: project.revision,
    source: 'plan', notes: { approvedFacts: 'Explicitly confirmed by the user' } });
  assert.equal(saved.guide.notes.approvedFacts, 'Explicitly confirmed by the user');
  const [method, path, body] = mcpRoute('production_workflow', { projectId: project.id, action: 'reuse-guide',
    revision: saved.project.revision, guideId: saved.guide.id, title: 'MCP independent plan' });
  const response = await fetch(`${app.url}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(response.status, 200);
  const copied = (await response.json()).project;
  assert.equal(copied.title, 'MCP independent plan'); assert.deepEqual(copied.assets, []);
  assert.equal(copied.motionGuideOrigin.guideId, saved.guide.id);
  assert.equal(copied.motionGuideOrigin.guideNotes.notes.approvedFacts, saved.guide.notes.approvedFacts);
  await assert.rejects(native.handle('production_workflow', { projectId: project.id, action: 'reuse-guide',
    revision: project.revision, guideId: saved.guide.id, title: 'Stale must fail' }), /修订/);
  assert.equal((await f.engine.state({ includeTemplates: false })).projects.length, 2);
  f.done();
});
test('valid timeline IDs and empty description labels create independent plans without rewriting the source', async t => {
  const f = await fixture(t);
  const source = await f.engine.store.updateProject(f.project.id, p => {
    p.assets = [{ id: 'still', name: 'original.png', kind: 'image', path: 'C:/private/original.png' }];
    p.clips = [{ id: '镜头:1', assetId: 'still', kind: 'image', start: 0, duration: 1, description: '   ' },
      { id: 'long-'.repeat(24), assetId: 'still', kind: 'image', start: 1, duration: 1, description: '\t' }];
  }, f.project.revision);
  const saved = await guide(f.engine, source, 'save-guide', { source: 'timeline' });
  const copied = await guide(f.engine, saved.project, 'reuse-guide', { guideId: saved.guide.id, title: 'Unicode source reuse' });
  assert.equal(copied.project.production.shots.length, 2);
  assert.ok(copied.project.production.shots.every(shot => shot.description.trim() && shot.assetId === null));
  assert.deepEqual(f.engine.store.project(source.id).clips, source.clips);
  f.done();
});

test('unsupported scene-plan dimensions are refused without clamping a saved guide or creating a partial copy', async t => {
  const f = await fixture(t), planned = await f.plan();
  const legacy = await f.engine.store.updateProject(planned.id, p => { p.width = 16; p.height = 16; p.fps = 1; }, planned.revision);
  const saved = await guide(f.engine, legacy, 'save-guide', { source: 'plan' });
  const before = f.engine.store.snapshot();
  await assert.rejects(guide(f.engine, saved.project, 'reuse-guide', { guideId: saved.guide.id, title: 'Unsupported format' }), /画幅或帧率.*仍可下载/);
  assert.deepEqual(f.engine.store.snapshot(), before);
  f.done();
});
