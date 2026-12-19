import test from 'node:test';
import assert from 'node:assert/strict';
import { createRemoteEngine, createToolRegistrations } from '../plugin/host.mjs';
import { mcpRoute, workspaceTools } from '../src/mcp.mjs';
import { toolDefinitions } from '../src/tools.mjs';

for (const [name, action, route] of [['voice_generations', 'adopt', 'voices'], ['video_generations', 'import', 'generations']]) {
  test(`${name} exposes zero-based output selection and preserves the original job and revision`, async () => {
    const calls = [];
    const remote = createRemoteEngine('http://eac.test', async (url, options) => {
      calls.push([url, JSON.parse(options.body)]);
      return Response.json({ revision: 8 });
    });
    const [tool] = createToolRegistrations(remote, toolDefinitions.filter(item => item.name === name));
    const definition = workspaceTools.find(item => item.name === name);
    const index = definition.inputSchema.properties.outputIndex;
    assert.equal(index.default, 0);
    assert.deepEqual(index, tool.parameters.properties.outputIndex);
    assert.match(index.description, /job\.result\.outputs/);
    if (action === 'adopt') assert.match(index.description, /时间戳.*transcript\.segments/);
    assert.match(toolDefinitions.find(item => item.name === 'job_submit').description, /audio-generate 支持顶层 clientRequestId/);
    assert.match(toolDefinitions.find(item => item.name === 'job_recover').description, /audio-generate/);
    assert.match(toolDefinitions.find(item => item.name === 'audio_generations').description, /job_status.*job_recover/);
    const args = { action, projectId: 'project', jobId: 'job', revision: 7 };
    const path = `/api/projects/project/${route}`;
    for (const input of [args, { ...args, outputIndex: 0 }, { ...args, outputIndex: 3 }]) {
      assert.deepEqual(mcpRoute(name, input), ['POST', path, input]);
      await tool.execute(input);
      assert.deepEqual(calls.at(-1), [`http://eac.test${path}`, input]);
    }
    for (const outputIndex of [-1, 1.5, 4, '1']) {
      await assert.rejects(tool.execute({ ...args, outputIndex }), { code: 'INVALID_ARGS' });
    }
    assert.equal(calls.length, 3);
  });
}
