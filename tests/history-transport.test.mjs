import test from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createRemoteEngine, createToolRegistrations } from '../plugin/host.mjs';
import { mcpRoute, workspaceTools } from '../src/mcp.mjs';
import { toolDefinitions } from '../src/tools.mjs';
import { runMediaProcess } from '../src/media/index.mjs';
import { mcpClient, toolFixture } from './fixtures/tool-transport.mjs';

const restoreTools = toolDefinitions.filter(tool => ['timeline_restore', 'design_artifact_restore'].includes(tool.name));
const post = (url, args) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(args) });

test('both restore tools require current and historical revisions and send the same IDs through host and MCP', async () => {
  const requests = [];
  const remote = createRemoteEngine('http://eac.test', async (url, options) => {
    requests.push([options.method, url, JSON.parse(options.body)]);
    return Response.json({ revision: 6 });
  });
  const registrations = createToolRegistrations(remote, restoreTools);
  for (const [name, path] of [['timeline_restore', '/api/projects/p%20%2F1/timeline/restore'],
    ['design_artifact_restore', '/api/design/artifacts/restore']]) {
    const tool = registrations.find(item => item.name === `eac_${name}`);
    const args = { projectId: 'p /1', revision: 5, historyRevision: 2 };
    if (name === 'design_artifact_restore') args.artifactId = 'file 1';
    assert.equal(tool.isConcurrencySafe(), false);
    assert.deepEqual(tool.parameters, workspaceTools.find(item => item.name === name).inputSchema);
    assert.deepEqual([...tool.parameters.required].sort(), Object.keys(args).sort());
    assert.deepEqual(mcpRoute(name, args), ['POST', path, args]);
    for (const key of ['revision', 'historyRevision']) {
      for (const value of [undefined, 0, 1.5, '2']) {
        await assert.rejects(tool.execute({ ...args, [key]: value }), { code: 'INVALID_ARGS' });
      }
    }
    await tool.execute(args);
    assert.deepEqual(requests.splice(0), [['POST', `http://eac.test${path}`, args]]);
  }
});

test('timeline restore uses the URL project, protects the displaced cut and reports missing footage across transports', async t => {
  const { engine, app, dataDir } = await toolFixture(t);
  const client = await mcpClient(t, app.url);
  const path = join(dataDir, 'shot.mp4');
  await runMediaProcess('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=12:d=1', '-c:v', 'libx264', path]);
  const { id: projectId } = await engine.handle('project_create', { title: 'Versions' });
  const imported = await engine.handle('asset_import', { projectId, path });
  const cut = (revision, duration) => engine.handle('timeline_update', {
    projectId, revision, clips: [{ assetId: imported.assets[0].id, start: 0, duration }],
  });
  const before = await cut(imported.revision, 0.75);
  const current = await cut(before.revision, 0.5);
  const url = `${app.url}/api/projects/${projectId}/timeline/restore`;
  const args = { projectId, revision: current.revision, historyRevision: before.revision };
  const response = await post(url, { ...args, projectId: 'wrong-project' });
  assert.equal(response.status, 200);
  const restored = await response.json();
  assert.equal(restored.revision, current.revision + 1);
  assert.deepEqual(restored.clips, before.clips);
  assert.deepEqual(restored.history.at(-1).clips, current.clips);
  const host = createToolRegistrations(createRemoteEngine(app.url), restoreTools).find(tool => tool.name === 'eac_timeline_restore');
  await assert.rejects(host.execute(args), /修订/);
  await rm(path);
  const undo = { projectId, revision: restored.revision, historyRevision: current.revision };
  const missing = await post(url, undo);
  assert.equal(missing.status, 409);
  const failure = await missing.json();
  assert.equal(failure.code, 'HISTORY_MEDIA_MISSING');
  assert.deepEqual(failure.missingMedia, ['shot.mp4']);
  await assert.rejects(host.execute(undo), { code: failure.code, missingMedia: failure.missingMedia });
  const result = await client.callTool({ name: 'timeline_restore', arguments: undo });
  assert.equal(result.isError, true);
  assert.deepEqual(JSON.parse(result.content[0].text), failure);
  assert.deepEqual(await fetch(`${app.url}/api/projects/${projectId}`).then(res => res.json()), restored);
});

test('MCP design restore preserves the current revision on missing media and adds an editable revision on success', async t => {
  const { engine, app } = await toolFixture(t);
  const client = await mcpClient(t, app.url);
  const { id: projectId } = await engine.handle('design_project_create', { title: 'Versions', kind: 'motion' });
  const save = (revision, content) => engine.handle('design_artifact_save', { projectId, revision, name: 'saved.html', content });
  const { id: artifactId } = await save(0, '<video src="gone.mp4"></video>');
  await save(1, '<h1>Earlier</h1>');
  await save(2, '<h1>Current</h1>');
  const args = { projectId, artifactId, revision: 3, historyRevision: 1 };
  const host = createToolRegistrations(engine, restoreTools).find(tool => tool.name === 'eac_design_artifact_restore');
  await assert.rejects(host.execute(args), { code: 'HISTORY_MEDIA_MISSING', missingMedia: ['gone.mp4'] });
  const restore = input => client.callTool({ name: 'design_artifact_restore', arguments: input });
  const missing = await restore(args);
  assert.equal(missing.isError, true);
  assert.deepEqual(JSON.parse(missing.content[0].text).missingMedia, ['gone.mp4']);
  const response = await restore({ ...args, historyRevision: 2 });
  assert.ok(!response.isError, response.content[0].text);
  const restored = JSON.parse(response.content[0].text);
  assert.equal(restored.id, artifactId);
  assert.equal(restored.revision, 4);
  const content = revision => fetch(`${app.url}${restored.contentUrl}?revision=${revision}`).then(res => res.json());
  assert.equal((await content(4)).content, '<h1>Earlier</h1>');
  assert.equal((await content(3)).content, '<h1>Current</h1>');
  const previous = await host.execute({ ...args, revision: 4, historyRevision: 3 });
  assert.equal(previous.revision, 5);
  assert.equal((await content(5)).content, '<h1>Current</h1>');
});
