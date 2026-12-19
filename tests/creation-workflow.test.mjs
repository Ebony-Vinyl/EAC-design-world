import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { mcpClient, toolFixture } from './fixtures/tool-transport.mjs';
import { createMotionComposition, createMotionLayer } from '../src/motion-composition.mjs';
import { createRemoteEngine, createToolRegistrations } from '../plugin/host.mjs';
import { creationWorkflow } from '../src/creation-workflow.mjs';
import { productionInstructions, toolDefinitions } from '../src/tools.mjs';
import { runMediaProcess } from '../src/media/index.mjs';

async function render(engine, input) {
  const submitted = await engine.handle('job_submit', input);
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const job = await engine.handle('job_status', { jobId: submitted.id });
    if (!['queued', 'running'].includes(job.status)) {
      assert.equal(job.status, 'completed', job.error);
      return job;
    }
    await setTimeout(50);
  }
  assert.fail('Rendering timed out');
}

test('creation guide lists real tools and exposes the same steps through HTTP, host and MCP', async t => {
  const { app, engine } = await toolFixture(t);
  const guide = await fetch(`${app.url}/api/creation-workflow`).then(response => response.json());
  assert.equal(guide.action, 'guide');
  assert.match(productionInstructions, /creation_workflow guide/);
  for (const name of Object.keys(guide.http)) assert.ok(toolDefinitions.some(tool => tool.name === name), name);
  assert.match(guide.workflows.motion.join(' '), /motion_composition.*preview.*render-motion/);
  assert.match(guide.workflows.source.join(' '), /design_artifact_save.*render-template/);
  assert.match(guide.workflows.video.join(' '), /timeline_update.*render/);
  const tool = createToolRegistrations(engine, toolDefinitions).find(item => item.name === 'eac_creation_workflow');
  assert.deepEqual(await tool.execute({ action: 'guide' }), guide);
  const client = await mcpClient(t, app.url);
  const definition = (await client.listTools()).tools.find(item => item.name === 'creation_workflow');
  assert.deepEqual(definition.inputSchema.properties.action.enum, ['guide', 'preview', 'deliver']);
  const call = args => client.callTool({ name: 'creation_workflow', arguments: args });
  assert.deepEqual(JSON.parse((await call({ action: 'guide' })).content[0].text), guide);
  const invalid = await call({ action: 'deliver', projectId: 'p', jobId: 'job', path: 'chosen.mp4' });
  assert.equal(invalid.isError, true);
  assert.equal(JSON.parse(invalid.content[0].text).code, 'INVALID_ARGS');
  const denied = await fetch(`${app.url}/api/creation-workflow`, { headers: { origin: 'https://example.com' } });
  assert.equal(denied.status, 403);
});

test('preview coalesces concurrent requests only in the same conversation and revision', async t => {
  const { engine, app } = await toolFixture(t);
  const { id: projectId } = await engine.handle('design_project_create', { title: 'Workspace', kind: 'motion' });
  const save = revision => engine.handle('motion_composition', { projectId, action: 'save', name: 'motion.html', revision,
    composition: { ...createMotionComposition(), background: revision ? '#336699' : '#009988' } });
  const { id: artifactId } = await save(0);
  const args = { action: 'preview', projectId, artifactId, revision: 1 };
  const tool = createToolRegistrations(engine, toolDefinitions, { origin: app.url }).find(item => item.name === 'eac_creation_workflow');
  const remote = createRemoteEngine(app.url);
  const preview = input => remote.handle('creation_workflow', { ...args, sessionId: 'chat', ...input });
  const results = await Promise.all([tool.execute(args, { agent: { id: 'chat' } }), preview({})]);
  assert.equal(results.filter(result => result.duplicate).length, 1);
  assert.equal(results.filter(result => result.previewUrl).length, 1);
  const link = results.find(result => result.previewUrl).previewUrl;
  assert.equal(link, `${app.url}/api/design/artifacts/${artifactId}/preview?revision=1`);
  const response = await fetch(link);
  assert.ok(response.headers.get('content-security-policy'));
  assert.match(await response.text(), /#009988/);
  assert.equal((await preview({ sessionId: 'other' })).previewUrl, link);
  await assert.rejects(preview({ projectId: 'other' }), /不属于/);
  await save(1);
  assert.match((await preview({ revision: 2 })).previewUrl, /revision=2$/);
  assert.equal((await preview({})).previewUrl, undefined);
});

test('motion handoff pairs a single playable QA-checked MP4 with the actual editable source', { timeout: 60000 }, async t => {
  const { engine, app } = await toolFixture(t);
  const { id: projectId } = await engine.handle('design_project_create', { title: 'Review', kind: 'motion' });
  const composition = { ...createMotionComposition(), width: 320, height: 180, fps: 6, duration: 1 };
  const layer = createMotionLayer('rect', composition, 'mark');
  layer.keyframes.x = [{ time: 0, value: 5, easing: 'linear' }, { time: 1, value: 130, easing: 'linear' }];
  composition.layers.push(layer);
  const save = revision => engine.handle('motion_composition', { action: 'save', projectId, revision, name: 'native.html', composition });
  const { id: artifactId, revision } = await save(0);
  const job = await render(engine, { projectId, type: 'render-motion', params: { artifactId, revision } });
  const args = { action: 'deliver', jobId: job.id, projectId, artifactId, revision, sessionId: 'review' };
  const tool = createToolRegistrations(createRemoteEngine(app.url), toolDefinitions).find(item => item.name === 'eac_creation_workflow');
  await assert.rejects(tool.execute({ ...args, projectId: 'foreign' }), /不属于/);
  await assert.rejects(tool.execute({ ...args, revision: 2 }), /不匹配/);
  const result = await tool.execute(args);
  assert.ok(result.reviewRequired);
  assert.equal(result.workspaceUrl, `${app.url}/?view=design&panel=motion&project=${projectId}&artifact=${artifactId}`);
  assert.equal(result.video.verified, true);
  assert.equal(result.video.width, 320);
  const stream = await fetch(result.video.url, { headers: { range: 'bytes=0-31' } });
  assert.equal(stream.status, 206);
  assert.equal(stream.headers.get('content-type'), 'video/mp4');
  assert.equal(Buffer.from(await stream.arrayBuffer()).toString('ascii', 4, 8), 'ftyp');
  const [message] = tool.output.render(args, result);
  assert.ok(message.text.includes(result.workspaceUrl));
  assert.equal(message.text.split(result.video.url).length, 2);
  assert.match(message.text, /仍需人工审片/);
  const duplicate = await tool.execute(args);
  assert.equal(duplicate.duplicate, true);
  assert.ok(!duplicate.video && !duplicate.workspaceUrl);
  await save(1);
  await assert.rejects(tool.execute(args), /源文件已更新/);
  await appendFile(job.result.path, 'changed');
  await assert.rejects(tool.execute(args), /已变更/);
});

test('timeline handoff accepts the render publication revision bump but rejects changes to the cut', { timeout: 60000 }, async t => {
  const { engine, dataDir } = await toolFixture(t);
  const path = join(dataDir, 'input.mp4');
  await runMediaProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=12:d=1.5',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path], { timeout: 15000 });
  const { id: projectId } = await engine.handle('project_create', { title: 'Timeline', width: 160, height: 90, fps: 12 });
  await engine.handle('asset_import', { projectId, path });
  const plan = await engine.handle('timeline_plan', { projectId, duration: 1.2, bpm: 100 });
  const preview = await creationWorkflow(engine, { action: 'preview', projectId, revision: plan.revision });
  const job = await render(engine, { projectId, type: 'render', params: { revision: plan.revision } });
  const args = { action: 'deliver', projectId, jobId: job.id, revision: plan.revision };
  const result = await creationWorkflow(engine, args);
  assert.equal(result.workspaceUrl, preview.previewUrl);
  assert.equal(result.workspaceUrl, `/?projectId=${projectId}`);
  assert.ok(result.video.verified && result.reviewRequired);
  const current = await engine.handle('project_get', { projectId });
  assert.ok(current.revision > plan.revision);
  await engine.handle('timeline_update', { projectId, revision: current.revision, clips: [{ ...current.clips[0], duration: 0.5 }] });
  await assert.rejects(creationWorkflow(engine, args), /与当前剪辑/);
  await assert.rejects(creationWorkflow(engine, { action: 'preview', projectId, revision: plan.revision }), /时间线已更新/);
});
