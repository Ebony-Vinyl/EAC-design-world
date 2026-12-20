import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ROOT } from '../src/paths.mjs';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { mcpRoute } from '../src/mcp.mjs';
import { createMotionComposition, createMotionLayer } from '../src/motion-composition.mjs';

test('MCP route forwards exactly the provided asset import selector', () => {
  const template = mcpRoute('asset_import', { projectId: 'p 1', templateId: 'sc-blur-slide' });
  assert.equal(template[0], 'POST');
  assert.equal(template[1], '/api/projects/p%201/assets');
  assert.deepEqual(template[2], { projectId: 'p 1', templateId: 'sc-blur-slide' });
  const path = mcpRoute('asset_import', { projectId: 'p 1', path: 'C:\\clips\\a.mp4' });
  assert.deepEqual(path[2], { projectId: 'p 1', path: 'C:\\clips\\a.mp4' });
  // No phantom keys: an absent selector must not reach the engine as undefined/null.
  assert.deepEqual(mcpRoute('asset_import', { projectId: 'p 1' })[2], { projectId: 'p 1' });
  assert.equal(mcpRoute('unknown_tool', {}), null);
  const motion = { action: 'save', projectId: 'p /1', revision: 0, composition: createMotionComposition() };
  assert.deepEqual(mcpRoute('motion_composition', motion), ['POST', '/api/design/projects/p%20%2F1/motion', motion]);
  assert.deepEqual(mcpRoute('motion_composition', { action: 'read', projectId: 'p', artifactId: 'a /2', revision: 1 }), ['GET', '/api/design/projects/p/motion/a%20%2F2?revision=1']);
  assert.throws(() => mcpRoute('motion_composition', { action: 'delete' }), /read.*save/);
});

test('real stdio MCP imports a Shotcraft templateId through the HTTP server', { timeout: 60000 }, async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'eac-mcp-transport-'));
  const engine = await createEngine({ dataDir });
  const app = await startServer({ engine, port: 0 });
  const client = new Client({ name: 'eac-mcp-transport', version: '1' });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [join(ROOT, 'src/mcp.mjs')],
      env: { ...process.env, EAC_URL: app.url }, stderr: 'pipe',
    }));
    const call = async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, JSON.stringify(result));
      return JSON.parse(result.content[0].text);
    };
    const tools = (await client.listTools()).tools.map(tool => tool.name);
    assert.ok(tools.includes('workspace_info'));
    assert.ok(tools.includes('asset_import'));
    assert.deepEqual(await call('workspace_info'), {
      url: app.url, productionUrl: `${app.url}/?view=workflow`, designUrl: `${app.url}/?view=design`, canvasUrl: `${app.url}/?view=canvas`,
    });
    const project = await call('project_create', { title: 'MCP template transport', width: 320, height: 180, fps: 12 });
    assert.deepEqual((await call('video_generations', { action: 'list', projectId: project.id })).jobs, []);
    const voices = await call('voice_generations', { action: 'list', projectId: project.id });
    assert.deepEqual(voices.jobs, []); assert.equal(voices.provider.languages.length, 9);
    const unavailableVoice = await client.callTool({ name: 'job_submit', arguments: { projectId: project.id, type: 'voice', params: { provider: 'fal', language: 'en-US', voice: 'af_heart', text: 'no configured key' } } });
    assert.equal(unavailableVoice.isError, true); assert.match(unavailableVoice.content[0].text, /API Key/);
    const models = await call('generation_models', { kind: 'image', action: 'list' });
    assert.equal(models.kind, 'image'); assert.ok(models.providers.some(provider => provider.id === 'compatible'));
    const missingService = await client.callTool({ name: 'generation_models', arguments: { kind: 'image', action: 'refresh' } });
    assert.equal(missingService.isError, true); assert.match(missingService.content[0].text, /API/);
    const imported = await call('asset_import', { projectId: project.id, templateId: 'sc-blur-slide' });
    assert.equal(imported.assets.length, 1);
    assert.equal(imported.assets[0].kind, 'video');
    assert.match(imported.assets[0].path.replace(/\\/g, '/'), /video-shotcraft\/media\/blur-slide\.mp4$/);
    // Both selectors are rejected by the engine, proving the MCP route did not invent one.
    const conflict = await client.callTool({ name: 'asset_import', arguments: { projectId: project.id, path: imported.assets[0].path, templateId: 'sc-blur-slide' } });
    assert.equal(conflict.isError, true);
    assert.match(conflict.content[0].text, /path|templateId/);
    const missing = await client.callTool({ name: 'asset_import', arguments: { projectId: project.id } });
    assert.equal(missing.isError, true);
    const design = await call('design_project_create', { title: 'MCP editable motion', kind: 'motion' });
    assert.deepEqual((await call('motion_images', { action: 'list', projectId: design.id })).jobs, []);
    const composition = createMotionComposition();
    composition.layers.push(createMotionLayer('text', composition, 'title'));
    const motion = await call('motion_composition', { action: 'save', projectId: design.id, name: 'motion.html', revision: 0, composition });
    const restored = await call('motion_composition', { action: 'read', projectId: design.id, artifactId: motion.id, revision: 1 });
    assert.deepEqual(restored.composition, composition);
    const stale = await client.callTool({ name: 'motion_composition', arguments: { action: 'save', projectId: design.id, name: motion.name, revision: 0, composition } });
    assert.equal(stale.isError, true);
    assert.match(stale.content[0].text, /其他保存更新/);
  } finally {
    await client.close().catch(() => {});
    await app.close();
    await engine.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('HTTP assets endpoint accepts templateId without a path', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'eac-http-assets-'));
  const engine = await createEngine({ dataDir });
  const app = await startServer({ engine, port: 0 });
  try {
    const project = await engine.handle('project_create', { title: 'HTTP template', width: 320, height: 180, fps: 12 });
    const response = await fetch(`${app.url}/api/projects/${project.id}/assets`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: 'sc-blur-slide' }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).assets.length, 1);
    const bad = await fetch(`${app.url}/api/projects/${project.id}/assets`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateId: 'sc-not-registered' }),
    });
    assert.equal(bad.status, 400);
  } finally {
    await app.close();
    await engine.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
