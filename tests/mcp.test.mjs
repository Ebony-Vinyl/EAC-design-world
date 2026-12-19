import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer, mcpRoute, workspaceTools } from '../src/mcp.mjs';
import { createRemoteEngine, createToolRegistrations } from '../plugin/host.mjs';
import { toolDefinitions } from '../src/tools.mjs';

test('MCP exposes job_recover and forwards only the action', () => {
  const definition = workspaceTools.find(tool => tool.name === 'job_recover');
  assert.ok(definition);
  assert.deepEqual(Object.keys(definition.inputSchema.properties).sort(), ['action', 'jobId']);
  assert.deepEqual(definition.inputSchema.properties.action.enum, ['resume', 'retry_save']);
  assert.deepEqual(mcpRoute('job_recover', {
    jobId: 'job /1', action: 'retry_save', params: { prompt: 'forbidden' }, projectId: 'other', url: 'https://example.invalid',
  }), ['POST', '/api/jobs/job%20%2F1/recover', { action: 'retry_save' }]);
});

test('MCP and native job_recover preserve safe error codes', async () => {
  let mcpRequest;
  const mcpServer = createMcpServer({
    endpoint: 'http://eac.test',
    request: async (url, options) => {
      mcpRequest = { url, options };
      return { ok: false, status: 409, json: async () => ({ error: '恢复正在执行', code: 'RECOVERY_BUSY' }) };
    },
  });
  const client = new Client({ name: 'job-recover-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([client.connect(clientTransport), mcpServer.connect(serverTransport)]);
    const result = await client.callTool({
      name: 'job_recover',
      arguments: { jobId: 'job /1', action: 'resume', params: { prompt: 'forbidden' }, projectId: 'other' },
    });
    assert.equal(result.isError, true);
    assert.deepEqual(JSON.parse(result.content[0].text), { error: '恢复正在执行', code: 'RECOVERY_BUSY' });
    assert.equal(mcpRequest.url, 'http://eac.test/api/jobs/job%20%2F1/recover');
    assert.equal(mcpRequest.options.method, 'POST');
    assert.deepEqual(JSON.parse(mcpRequest.options.body), { action: 'resume' });
  } finally {
    await client.close().catch(() => {});
    await mcpServer.close().catch(() => {});
  }

  let nativeRequest;
  const remote = createRemoteEngine('http://eac.test', async (url, options) => {
    nativeRequest = { url, options };
    return { ok: false, status: 409, json: async () => ({ error: '恢复正在执行', code: 'RECOVERY_BUSY' }) };
  });
  const definition = toolDefinitions.find(tool => tool.name === 'job_recover');
  const [nativeTool] = createToolRegistrations(remote, [definition]);
  await assert.rejects(nativeTool.execute({ jobId: 'job /1', action: 'retry_save' }), error => error.code === 'RECOVERY_BUSY');
  assert.equal(nativeRequest.url, 'http://eac.test/api/jobs/job%20%2F1/recover');
  assert.equal(nativeRequest.options.method, 'POST');
  assert.deepEqual(JSON.parse(nativeRequest.options.body), { action: 'retry_save' });
});
