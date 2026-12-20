import test from 'node:test';
import assert from 'node:assert/strict';
import { mcpClient, toolFixture } from './fixtures/tool-transport.mjs';
import { createMotionComposition } from '../src/motion-composition.mjs';
import { mcpRoute } from '../src/mcp.mjs';
import { createRemoteEngine, createToolRegistrations } from '../plugin/host.mjs';
import { toolDefinitions } from '../src/tools.mjs';

test('MCP and registered host tools post the complete variant request to the encoded motion route', async () => {
  const args = { action: 'aspect_variant', projectId: 'design /1', artifactId: 'file /2', aspect: 'portrait', revision: 7, name: 'Portrait.html' };
  const path = '/api/design/projects/design%20%2F1/motion';
  assert.deepEqual(mcpRoute('motion_composition', args), ['POST', path, args]);
  const calls = [];
  const remote = createRemoteEngine('http://eac.test', async (url, options) => {
    calls.push([url, options.method, JSON.parse(options.body)]);
    return Response.json({ id: 'copy', revision: 1 });
  });
  const tool = createToolRegistrations(remote, toolDefinitions).find(item => item.name === 'eac_motion_composition');
  assert.ok(tool.parameters.properties.action.enum.includes('aspect_variant'));
  assert.deepEqual(tool.parameters.properties.aspect.enum, ['landscape', 'portrait', 'square']);
  assert.deepEqual(tool.parameters.allOf[0].then.required, ['artifactId', 'aspect', 'revision']);
  assert.equal(tool.parameters.allOf[0].then.properties.revision.minimum, 1);
  for (const invalid of [
    { ...args, revision: undefined }, { ...args, revision: 0 }, { ...args, revision: 1.5 },
    { ...args, aspect: undefined }, { ...args, artifactId: undefined },
  ]) await assert.rejects(tool.execute(invalid), { code: 'INVALID_ARGS' });
  assert.deepEqual(await tool.execute(args), { id: 'copy', revision: 1 });
  await assert.rejects(tool.execute({ ...args, aspect: 'wide' }), { code: 'INVALID_ARGS' });
  assert.deepEqual(calls, [[`http://eac.test${path}`, 'POST', args]]);
});

test('HTTP and MCP create independent editable variants of the selected source revision', async t => {
  const { engine, app } = await toolFixture(t);
  const { id: projectId } = await engine.handle('design_project_create', { title: 'Formats', kind: 'motion' });
  const post = body => fetch(`${app.url}/api/design/projects/${projectId}/motion`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const composition = { ...createMotionComposition(), background: '#224466' };
  const original = await post({ revision: 0, name: 'motion.html', composition });
  assert.equal(original.status, 201);
  const { id: artifactId } = await original.json();
  const updated = await post({ action: 'save', revision: 1, name: 'motion.html', composition: { ...composition, background: '#ffffff' } });
  assert.equal((await updated.json()).revision, 2);
  const args = { action: 'aspect_variant', projectId, artifactId, aspect: 'square', revision: 1 };
  for (const revision of [undefined, 0, 1.5]) {
    const rejected = await post({ ...args, revision });
    assert.equal(rejected.status, 400);
    assert.match((await rejected.json()).error, /revision/);
  }
  for (const action of ['read', 'unknown', null]) {
    const rejected = await post({ ...args, action });
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).code, 'INVALID_ARGS');
  }
  const square = await post({ ...args, projectId: 'ignored-body-project' });
  assert.equal(square.status, 201);
  const copy = await square.json();
  assert.notEqual(copy.id, artifactId);
  const tool = createToolRegistrations(engine, toolDefinitions).find(item => item.name === 'eac_motion_composition');
  const read = id => tool.execute({ action: 'read', artifactId: id, projectId });
  assert.equal((await read(copy.id)).composition.background, composition.background);

  const client = await mcpClient(t, app.url);
  const definition = (await client.listTools()).tools.find(item => item.name === 'motion_composition');
  assert.deepEqual(definition.inputSchema.properties.aspect, tool.parameters.properties.aspect);
  assert.ok(definition.inputSchema.properties.action.enum.includes('aspect_variant'));
  assert.deepEqual(definition.inputSchema.allOf[0].then.required, ['artifactId', 'aspect', 'revision']);
  assert.equal(definition.inputSchema.allOf[0].then.properties.revision.minimum, 1);
  const call = input => client.callTool({ name: 'motion_composition', arguments: input });
  const invalid = await call({ ...args, revision: 0 });
  assert.equal(invalid.isError, true);
  assert.match(invalid.content[0].text, /revision/);
  const result = await call({ ...args, aspect: 'portrait', name: 'Portrait.html' });
  assert.ok(!result.isError, result.content[0].text);
  const portrait = JSON.parse(result.content[0].text);
  assert.equal(portrait.name, 'Portrait.html');
  const { composition: variant } = await read(portrait.id);
  assert.ok(variant.width < variant.height);
  assert.equal(variant.background, composition.background);
  assert.equal((await read(artifactId)).revision, 2);
});
