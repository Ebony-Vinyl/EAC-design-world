import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createEngine } from '../../src/engine.mjs';
import { createMcpServer } from '../../src/mcp.mjs';
import { startServer } from '../../src/server.mjs';

export async function toolFixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'eac-transport-'));
  let engine, app;
  t.after(async () => {
    await app?.close();
    await engine?.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  engine = await createEngine({ dataDir });
  app = await startServer({ engine, port: 0, audioTemplateOptions: { dataDir } });
  return { dataDir, engine, app };
}

export async function mcpClient(t, endpoint) {
  const server = createMcpServer({ endpoint });
  const client = new Client({ name: 'eac-transport', version: '1' });
  const [caller, receiver] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await Promise.all([client.connect(caller), server.connect(receiver)]);
  return client;
}
