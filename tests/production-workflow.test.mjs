import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { mcpRoute } from '../src/mcp.mjs';
import { createRemoteEngine } from '../plugin/host.mjs';
import { toolDefinitions } from '../src/tools.mjs';
import { prepareShotPlan, productionBoard, planFingerprint, renderFingerprint } from '../src/production.mjs';

const projectFixture = () => ({ id: 'project', brief: 'A real product', width: 160, height: 90, fps: 12,
  clips: [], assets: [{ id: 'video', path: '/source.mp4', kind: 'video', duration: 2, name: 'Source' },
    { id: 'image', path: '/image.png', kind: 'image', duration: 0 }, { id: 'audio', kind: 'audio' }] });
const shot = (overrides = {}) => ({ id: 'shot-1', description: 'Show the actual product', narration: 'Hello',
  duration: 0.5, assetId: 'video', sourceIn: 0.2, ...overrides });

async function setup(run, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'eac-production-'));
  const engine = await createEngine({ dataDir: directory, ...options });
  try { await run(engine, directory); }
  finally { await engine.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
async function importVideo(engine, directory, id) {
  const path = join(directory, 'source.mp4');
  const child = spawn('ffmpeg', ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'testsrc2=s=160x90:r=12:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path], { windowsHide: true });
  const [exit] = await once(child, 'close');
  assert.equal(exit, 0);
  return engine.handle('asset_import', { projectId: id, path });
}
async function finished(engine, id) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const job = await engine.handle('job_status', { jobId: id });
    if (!['queued', 'running'].includes(job.status)) return job;
    await new Promise(done => setTimeout(done, 30));
  }
  throw new Error('Production job deadline exceeded');
}
const workflow = (engine, project, action, extra = {}) => engine.handle('production_workflow', {
  projectId: project.id, revision: project.revision, action, ...extra,
});
const review = (engine, project, stage, note = '') => engine.handle('production_review', {
  projectId: project.id, revision: project.revision, stage, note,
});

test('shot plans accept missing material and reject invalid or foreign source ranges', () => {
  const project = projectFixture();
  const pending = prepareShotPlan(project, [shot({ assetId: null })]);
  assert.equal(pending[0].assetId, null);
  for (const input of [[], [null], [shot({ description: ' ' })], [shot({ description: 'x'.repeat(1001) })],
    [shot({ duration: '1' })], [shot({ duration: NaN })], [shot({ duration: 0 })],
    [shot({ sourceIn: -1 })], [shot({ duration: 2 })], [shot({ assetId: 'foreign' })],
    [shot({ assetId: 'audio' })], [shot({ assetId: 'image', sourceIn: 1 })],
    [shot(), shot()], [shot({ id: '../path' })], Array.from({ length: 129 }, (_, i) => shot({ id: `s${i}` })),
    [shot({ assetId: null, duration: 3600 }), shot({ id: 's2', assetId: null })]]) {
    assert.throws(() => prepareShotPlan(project, input), Error, JSON.stringify(input));
  }
  assert.equal(prepareShotPlan(project, [{ description: 'A still', duration: 1, assetId: 'image' }])[0].sourceIn, 0);
  assert.deepEqual(project, projectFixture(), 'validation never mutates source state');
});

test('stage evidence and approval signatures exclude polling metadata but include render content', () => {
  const project = projectFixture();
  const empty = productionBoard(project);
  assert.equal(empty.stages[0].status, 'pending');
  project.production = { shots: [shot({ assetId: null })] };
  assert.equal(productionBoard(project).missingAssets.length, 1);
  project.production.shots = [shot()];
  project.production.planApproval = { signature: planFingerprint(project) };
  project.production.assembledPlan = planFingerprint(project);
  project.clips = [{ id: 'cut', assetId: 'video', path: '/source.mp4', duration: 0.5, start: 0 }];
  const signature = renderFingerprint(project, 'production');
  project.lastOutput = { path: '/output.mp4', qa: { ok: true }, signature };
  project.production.deliveryApproval = { signature, outputPath: '/output.mp4' };
  assert.equal(productionBoard(project).deliveryApproved, true);
  assert.equal(productionBoard(project, [{ projectId: project.id, type: 'voice', status: 'queued' }]).deliveryApproved, false);
  project.revision = 100; project.updatedAt = 'later'; project.assets[0].analysis = { frames: [] };
  assert.equal(productionBoard(project).deliveryApproved, true);
  assert.equal(productionBoard(project, [], 'draft').renderCurrent, false);
  project.clips[0].duration = 0.6;
  assert.equal(productionBoard(project).renderCurrent, false);
  assert.equal(productionBoard(project).planApproved, true);
  project.production.shots[0].narration = 'A different script';
  assert.equal(productionBoard(project).planApproved, false);
  assert.equal(productionBoard(project).timelineReady, false);
  project.clips[0].duration = 0.5;
  project.production.planApproval.signature = planFingerprint(project);
  project.production.assembledPlan = planFingerprint(project);
  assert.equal(productionBoard(project).renderCurrent, false, 'a reapproved script never revives a render from a different plan');
  const failed = productionBoard(project, [{ id: 'failed', projectId: project.id, type: 'render', status: 'failed', error: 'native failure' }]);
  assert.equal(failed.stages.find(stage => stage.id === 'render').status, 'failed');
  assert.match(failed.stages.find(stage => stage.id === 'render').detail, /native failure/);
});

test('saved plans gate assembly, preserve previous cuts and survive restart without auto-approval', () => setup(async (engine, directory) => {
  let project = await engine.handle('project_create', { title: 'Shot planning', width: 160, height: 90, fps: 12 });
  project = await importVideo(engine, directory, project.id);
  const assetId = project.assets[0].id;
  const before = structuredClone(project);
  await assert.rejects(workflow(engine, project, 'assemble'), /确认/);
  await assert.rejects(workflow(engine, project, 'save-plan', { revision: 0, shots: [shot({ assetId })] }), /修改/);
  assert.deepEqual(await engine.handle('project_get', { projectId: project.id }), before);
  let board = await workflow(engine, project, 'save-plan', { shots: [shot({ assetId: null })] });
  await assert.rejects(review(engine, project, 'plan'), /修改/);
  await assert.rejects(workflow(engine, board.project, 'approve', { humanApproved: true }), /未知/);
  project = board.project;
  assert.equal(board.planApproved, false);
  assert.equal(board.missingAssets.length, 1);
  board = await review(engine, project, 'plan');
  project = board.project;
  assert.equal(board.readyToAssemble, false, 'approval never invents footage');
  board = await workflow(engine, project, 'save-plan', { shots: [shot({ assetId })] });
  project = board.project;
  assert.equal(board.planApproved, false, 'rebinding material requires a fresh decision');
  await assert.rejects(engine.handle('job_submit', { projectId: project.id, type: 'render' }), /确认/);
  await assert.rejects(engine.handle('job_submit', { projectId: project.id, type: 'produce' }), /分镜/);
  board = await review(engine, project, 'plan', 'Approved the actual shot');
  project = board.project;
  board = await workflow(engine, project, 'assemble');
  project = board.project;
  assert.equal(board.timelineReady, true);
  assert.equal(project.clips[0].sourceIn, 0.2);
  assert.equal(project.beatSheet[0].narration, 'Hello');
  assert.deepEqual(project.history.at(-1).clips, []);
  const previousClips = structuredClone(project.clips);
  board = await workflow(engine, project, 'save-plan', { shots: [shot({ assetId, duration: 0.8 })] });
  assert.equal(board.planApproved, false);
  assert.equal(board.timelineReady, false);
  assert.deepEqual(board.project.clips, previousClips, 'changing a plan never overwrites a saved cut');
  await engine.close();
  const reopened = await createEngine({ dataDir: directory });
  try {
    const restored = await reopened.handle('production_workflow', { projectId: project.id, action: 'get' });
    assert.equal(restored.project.production.shots[0].duration, 0.8);
    assert.equal(restored.planApproved, false);
    assert.deepEqual(restored.project.clips, previousClips);
  } finally { await reopened.close(); }
}));

test('real render and review require current QA, unchanged files and explicit written delivery approval', { timeout: 90000 }, () => setup(async (engine, directory) => {
  let project = await engine.handle('project_create', { title: 'Native production', width: 160, height: 90, fps: 12 });
  project = await importVideo(engine, directory, project.id);
  project = (await workflow(engine, project, 'save-plan', { shots: [shot({ assetId: project.assets[0].id })] })).project;
  project = (await review(engine, project, 'plan')).project;
  project = (await workflow(engine, project, 'assemble')).project;
  await assert.rejects(review(engine, project, 'delivery', 'Looks right'), /渲染/);
  const source = project.assets[0].path;
  await rename(source, `${source}.held`);
  try {
    const broken = await engine.handle('job_submit', { projectId: project.id, type: 'render' });
    const failed = await finished(engine, broken.id);
    assert.equal(failed.status, 'failed');
    assert.ok(failed.error);
    const retained = await workflow(engine, project, 'get');
    assert.deepEqual(retained.project.clips, project.clips);
    assert.equal(retained.planApproved, true);
    assert.equal(retained.stages.find(stage => stage.id === 'render').status, 'failed');
  } finally { await rename(`${source}.held`, source); }
  const job = await engine.handle('job_submit', { projectId: project.id, type: 'render' });
  const rendered = await finished(engine, job.id);
  assert.equal(rendered.status, 'completed', rendered.error);
  assert.equal(rendered.result.qa.ok, true);
  let board = await workflow(engine, project, 'get');
  project = board.project;
  assert.equal(board.renderCurrent, true);
  assert.equal(board.deliveryApproved, false, 'technical QA never approves delivery');
  assert.ok((await readFile(project.lastOutput.path)).length > 1000);
  assert.ok((await readFile(project.lastOutput.review.path)).length > 1000);
  await assert.rejects(review(engine, project, 'delivery'), /文本/);
  const racedReview = assert.rejects(review(engine, project, 'delivery', 'A decision during a quality change'), /画质|剪辑/);
  await engine.settingsUpdate({ quality: 'draft' });
  await racedReview;
  assert.equal((await workflow(engine, project, 'get')).project.production.deliveryApproval, undefined);
  await engine.settingsUpdate({ quality: 'production' });
  board = await review(engine, project, 'delivery', 'Watched the actual cut and checked the frame sheet.');
  project = board.project;
  assert.equal(board.deliveryApproved, true);
  await engine.settingsUpdate({ quality: 'draft' });
  assert.equal((await workflow(engine, project, 'get')).deliveryApproved, false);
  await engine.settingsUpdate({ quality: 'production' });
  const edited = await engine.handle('timeline_update', { projectId: project.id, revision: project.revision,
    clips: project.clips.map(clip => ({ ...clip, duration: 0.8 })) });
  assert.equal((await workflow(engine, edited, 'get')).deliveryApproved, false);
  await assert.rejects(review(engine, edited, 'delivery', 'A stale decision'), /渲染/);
  const retry = await engine.handle('job_submit', { projectId: project.id, type: 'render' });
  assert.equal((await finished(engine, retry.id)).status, 'completed');
  board = await workflow(engine, edited, 'get');
  board = await review(engine, board.project, 'delivery', 'Reviewed the new cut and unchanged sheet.');
  assert.equal(board.deliveryApproved, true);
  await writeFile(board.project.lastOutput.review.path, 'changed outside the application');
  await assert.rejects(review(engine, board.project, 'delivery', 'Cannot approve replaced files'), /已变更/);
  const damaged = await workflow(engine, board.project, 'get');
  assert.equal(damaged.renderCurrent, false);
  assert.equal(damaged.deliveryApproved, false, 'an old approval cannot hide changed output files');
  assert.match(damaged.stages.find(stage => stage.id === 'render').detail, /文件不可验证/);
  await rm(board.project.lastOutput.path);
  assert.equal((await workflow(engine, board.project, 'get')).deliveryApproved, false);
}));

test('a queued render rechecks plan approval after earlier tasks release the queue', async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  await setup(async (engine, directory) => {
    let project = await engine.handle('project_create', { title: 'Queued approval' });
    project = await importVideo(engine, directory, project.id);
    const shots = [shot({ assetId: project.assets[0].id })];
    project = (await workflow(engine, project, 'save-plan', { shots })).project;
    project = (await review(engine, project, 'plan')).project;
    project = (await workflow(engine, project, 'assemble')).project;
    const transcription = await engine.handle('job_submit', { projectId: project.id, type: 'transcribe',
      params: { assetId: project.assets[0].id } });
    try {
      await entered.promise;
      const queued = await engine.handle('job_submit', { projectId: project.id, type: 'render' });
      const changed = await workflow(engine, project, 'save-plan', { shots: shots.map(item => ({ ...item, narration: 'Changed while waiting' })) });
      release.resolve();
      assert.equal((await finished(engine, transcription.id)).status, 'completed');
      const rejected = await finished(engine, queued.id);
      assert.equal(rejected.status, 'failed');
      assert.match(rejected.error, /确认/);
      assert.deepEqual((await workflow(engine, changed.project, 'get')).project.clips, project.clips);
    } finally { release.resolve(); }
  }, { transcribeMedia: async () => {
    entered.resolve();
    await release.promise;
    return { segments: [{ start: 0, end: 1, text: 'Recorded speech' }] };
  } });
});

test('HTTP/native/MCP share planning while approval stays outside advertised AI tools', () => setup(async engine => {
  const app = await startServer({ engine, port: 0 });
  try {
    const project = await engine.handle('project_create', { title: 'Transport proof' });
    const remote = createRemoteEngine(app.url);
    const saved = await remote.handle('production_workflow', { projectId: project.id, action: 'save-plan',
      revision: project.revision, shots: [shot({ assetId: null })] });
    const args = { projectId: project.id, action: 'get' };
    const [method, path] = mcpRoute('production_workflow', args);
    const response = await fetch(`${app.url}${path}`, { method });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).project.production, saved.project.production);
    assert.deepEqual((await remote.handle('production_workflow', args)).project.production, saved.project.production);
    assert.equal(toolDefinitions.some(tool => tool.name === 'production_review'), false);
    const definition = toolDefinitions.find(tool => tool.name === 'production_workflow');
    assert.deepEqual(definition.inputSchema.properties.action.enum, ['get', 'save-plan', 'assemble', 'get-guide', 'save-guide', 'reuse-guide']);
    assert.equal(mcpRoute('production_review', {}), null);
    assert.throws(() => remote.handle('production_review', {}), /Unknown/);
    const reviewPath = `${app.url}/api/projects/${project.id}/production/review`;
    assert.equal((await fetch(reviewPath)).status, 405);
    const post = (url, body, origin) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json',
      ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });
    assert.equal((await post(reviewPath, { stage: 'plan', revision: saved.project.revision }, 'https://foreign.example')).status, 403);
    assert.equal((await post(`${app.url}/api/tools/production_review`, {})).status, 404);
    const accepted = await post(reviewPath, { stage: 'plan', revision: saved.project.revision });
    assert.equal(accepted.status, 200);
    assert.equal((await accepted.json()).planApproved, true);
    assert.equal((await remote.handle('production_workflow', args)).deliveryApproved, false);
  } finally { await app.close(); }
}));
