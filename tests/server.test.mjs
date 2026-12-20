import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';

test('HTTP job recovery accepts only an action and returns the original public job', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'eac-job-recover-http-'));
  const engine = await createEngine({ dataDir });
  const calls = [];
  engine.handle = async (name, args) => {
    calls.push([name, args]);
    if (name !== 'job_recover') throw new Error(`Unexpected engine operation: ${name}`);
    if (args.jobId === 'done') return { id: 'done', status: 'completed', output: 'original' };
    const failure = {
      unavailable: ['RECOVERY_UNAVAILABLE', '此任务不能恢复'],
      busy: ['RECOVERY_BUSY', '另一个恢复操作正在运行'],
      expired: ['RECOVERY_EXPIRED', '恢复材料已到期'],
      credential: ['GENERATION_CREDENTIAL_MISMATCH', '原凭据不可用'],
      full: ['QUEUE_FULL', '队列已满'],
      persistence: ['RECOVERY_PERSISTENCE_FAILED', '本地恢复记录无法保存'],
    }[args.jobId];
    if (failure) throw Object.assign(new Error(failure[1]), { code: failure[0] });
    return { id: args.jobId, status: 'queued', progress: 0 };
  };

  let app;
  try {
    app = await startServer({ engine, port: 0, audioTemplateOptions: { dataDir } });
    const recover = (jobId, body) => fetch(`${app.url}/api/jobs/${encodeURIComponent(jobId)}/recover`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });

    const queuedResponse = await recover('queued', { action: 'retry_save' });
    assert.equal(queuedResponse.status, 202);
    assert.deepEqual(await queuedResponse.json(), { id: 'queued', status: 'queued', progress: 0 });
    assert.deepEqual(calls[0], ['job_recover', { jobId: 'queued', action: 'retry_save' }]);

    const completedResponse = await recover('done', { action: 'resume' });
    assert.equal(completedResponse.status, 200);
    assert.deepEqual(await completedResponse.json(), { id: 'done', status: 'completed', output: 'original' });

    const extraFieldResponse = await recover('queued', { action: 'resume', projectId: 'caller-selected' });
    assert.equal(extraFieldResponse.status, 400);
    assert.equal((await extraFieldResponse.json()).code, 'INVALID_ARGS');
    assert.equal(calls.length, 2);

    for (const [jobId, code, status] of [
      ['unavailable', 'RECOVERY_UNAVAILABLE', 409],
      ['busy', 'RECOVERY_BUSY', 409],
      ['expired', 'RECOVERY_EXPIRED', 410],
      ['credential', 'GENERATION_CREDENTIAL_MISMATCH', 409],
      ['full', 'QUEUE_FULL', 429],
      ['persistence', 'RECOVERY_PERSISTENCE_FAILED', 503],
    ]) {
      const response = await recover(jobId, { action: 'resume' });
      const value = await response.json();
      assert.equal(response.status, status, code);
      assert.equal(value.code, code);
    }
  } finally {
    if (app) await app.close();
    await engine.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
