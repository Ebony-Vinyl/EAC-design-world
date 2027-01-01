import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { join, resolve, dirname, basename } from 'node:path';
import { createGenerationRecovery } from '../src/generation-recovery.mjs';

const fixtureRoot = resolve(process.env.EAC_RECOVERY_STORE_FIXTURES || tmpdir());
const projectId = '11111111-1111-4111-8111-111111111111';
const bindingHash = 'a'.repeat(64);
const initialTime = Date.UTC(2026, 11, 12);
const ttl = 7 * 24 * 60 * 60 * 1000;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const code = value => error => error?.code === value;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lB0AAAAASUVORK5CYII=', 'base64');
const falUrl = 'https://v3.fal.media/files/original/output.png?X-Goog-Signature=private-signature&expires=123';
function makeJob(kind = 'image', protocol = kind === 'image' ? 'compatible-images' : kind === 'video' ? 'compatible-videos' : 'fal-queue', count = 1) {
  return { id: randomUUID(), projectId, type: kind === 'voice' ? 'voice' : `${kind}-generate`, status: 'failed',
    generation: { version: 1, binding: { version: 1, bindingHash, projectDomain: kind === 'image' ? 'design' : 'video', projectId,
      protocol, provider: protocol === 'fal-queue' ? 'fal' : 'compatible',
      fullModelEndpoint: kind === 'voice' ? 'fal-ai/kokoro/american-english' : protocol === 'fal-queue' ? kind === 'image' ? 'fal-ai/flux/schnell' : 'fal-ai/wan-25-preview/text-to-video' : 'fixture-model' },
    intent: kind === 'image' ? ['prompt', count, '1024x1024', []] : kind === 'video' ? ['prompt', 4, '1280x720', null, []] : ['fal', 'en-US', 'af_heart', 1, 'text'], execution: { epoch: 1, action: 'generate' } } };
}
const remoteFor = job => ({ id: 'original_remote_1', provider: job.generation.binding.provider, model: job.generation.binding.fullModelEndpoint });
const remoteEvent = job => ({ kind: 'remote', remote: remoteFor(job) });
const sourceEvent = (url = 'https://images.example.test/original.png?signature=original-private-signature') => ({ kind: 'output_sources', outputs: [{ index: 0, source: { kind: 'url', url } }] });
function api(f) { return createGenerationRecovery({ root: f.root, now: () => f.clock, ttlMs: f.ttlMs }); }
async function fixture(t, options = {}) {
  await fs.mkdir(fixtureRoot, { recursive: true });
  const directory = await fs.mkdtemp(join(fixtureRoot, 'receipt-'));
  const data = join(directory, 'data'); await fs.mkdir(data);
  const f = { directory, root: join(await fs.realpath(data), 'generation-recovery'), clock: initialTime, ttlMs: ttl, ...options };
  f.store = api(f);
  t.after(async () => {
    if (t.passed) await fs.rm(directory, { recursive: true, force: true });
    else console.error(`Retained recovery-store failure: ${directory}`);
  });
  return f;
}
const receiptPath = (f, job) => join(f.root, job.id, 'receipt.json');
async function rawReceipt(f, job) { return JSON.parse(await fs.readFile(receiptPath(f, job), 'utf8')); }
async function writeReceipt(f, job, value) { await fs.writeFile(receiptPath(f, job), JSON.stringify(value)); }
async function exists(path) { try { await fs.lstat(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }
async function allocate(f, job, index = 0, options = {}) {
  return f.store.allocateOutput({ job, epoch: job.generation.execution.epoch, index, ...options });
}
async function seal(f, job, output, bytes = png, options = {}) {
  await fs.writeFile(output.path, bytes);
  return f.store.sealOutput({ job, epoch: job.generation.execution.epoch, token: output.token, bytes: bytes.length,
    sha256: digest(bytes), mime: 'image/png', media: { width: 1, height: 1 }, ...options });
}
async function assertSafeReject(action, expected) {
  await assert.rejects(action, error => (!expected || error.code === expected)
    && !error.message.includes('private-signature') && !error.message.includes('DO-NOT-ECHO')
    && !error.message.includes(fixtureRoot) && !('cause' in error));
}
async function drainPrune(f, jobs, activeJobIds = [], entryBudget = 128, limit = 30) {
  const summaries = [];
  for (let n = 0; n < limit; n++) {
    const summary = await f.store.prune({ jobs, activeJobIds, now: f.clock, entryBudget });
    summaries.push(summary); assert.ok(summary.scanned <= entryBudget);
    if (!summary.more) return summaries;
  }
  assert.fail('bounded prune cursor did not finish');
}

test('read of an absent receipt is null without creating recovery directories', async t => {
  const f = await fixture(t), job = makeJob();
  assert.equal(await f.store.read({ job }), null); assert.equal(await exists(f.root), false);
});

test('R01 remote/source/allocation/sealed receipt survives a new authority with stable IDs and absolute expiry', async t => {
  const f = await fixture(t), job = makeJob('image', 'fal-queue');
  const first = await f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job) });
  assert.equal(first.checkpointSequence, 1); assert.deepEqual(first.remote, remoteFor(job));
  assert.equal(Date.parse(first.createdAt), initialTime); assert.equal(Date.parse(first.expiresAt), initialTime + ttl);
  f.clock += 5000;
  await f.store.checkpoint({ job, epoch: 1, event: sourceEvent(falUrl) });
  const output = await allocate(f, job), before = await rawReceipt(f, job);
  const sealed = await seal(f, job, output);
  assert.equal(sealed.checkpointSequence, 4); assert.equal(sealed.outputs[0].candidateId, before.outputs[0].candidateId);
  assert.equal(sealed.outputs[0].source.url, falUrl); assert.equal(sealed.outputs[0].complete, true);
  assert.equal(sealed.outputs[0].relativeStageName, basename(output.path));
  assert.equal(JSON.stringify(sealed).includes(f.directory), false);
  f.store = api(f);
  assert.deepEqual(await f.store.read({ job }), sealed);
  assert.equal(sealed.expiresAt, first.expiresAt);
  const read = await f.store.read({ job }); read.outputs[0].source.url = 'mutated-return';
  assert.equal((await f.store.read({ job })).outputs[0].source.url, falUrl);
});

test('compatible inline image allocation is itself durable and never invents a remote task', async t => {
  const f = await fixture(t), job = makeJob();
  const output = await allocate(f, job), first = await f.store.read({ job });
  assert.equal(first.checkpointSequence, 1); assert.equal(first.remote, undefined);
  assert.equal(first.outputs[0].complete, false);
  assert.deepEqual(await allocate(f, job), output);
  assert.equal((await f.store.read({ job })).checkpointSequence, 1);
  await seal(f, job, output);
  await assert.rejects(allocate(f, job), code('RECOVERY_OUTPUT_COMPLETE'));
});

test('concurrent distinct image indices serialize sequence and retain all original candidate IDs', async t => {
  const f = await fixture(t), job = makeJob('image', 'fal-queue', 4);
  const outputs = await Promise.all([0, 1, 2, 3].map(index => allocate(f, job, index)));
  const first = await f.store.read({ job });
  assert.equal(first.checkpointSequence, 4); assert.deepEqual(first.outputs.map(x => x.index), [0, 1, 2, 3]);
  assert.equal(new Set(first.outputs.map(x => x.candidateId)).size, 4);
  await Promise.all(outputs.map(output => seal(f, job, output)));
  const final = await f.store.read({ job });
  assert.equal(final.checkpointSequence, 8); assert.deepEqual(final.outputs.map(x => x.candidateId), first.outputs.map(x => x.candidateId));
});

test('new execution epochs retain sealed originals, replace only partial allocations and fence old tokens', async t => {
  const f = await fixture(t), job = makeJob('image', 'fal-queue', 2);
  const complete = await allocate(f, job, 0), partial = await allocate(f, job, 1);
  await seal(f, job, complete); const before = await f.store.read({ job });
  job.generation.execution.epoch = 2;
  const replacement = await allocate(f, job, 1);
  assert.notEqual(replacement.path, partial.path);
  await assert.rejects(f.store.sealOutput({ job, epoch: 1, token: partial.token, bytes: png.length, sha256: digest(png), mime: 'image/png', media: { width: 1, height: 1 } }), code('RECOVERY_STALE_EPOCH'));
  await assert.rejects(f.store.discardPartial({ job, epoch: 2, token: partial.token }), code('RECOVERY_STALE_EPOCH'));
  const after = await f.store.read({ job });
  assert.equal(after.sourceEpoch, 2); assert.deepEqual(after.outputs[0], before.outputs[0]);
  assert.deepEqual(after.outputs.map(x => x.candidateId), before.outputs.map(x => x.candidateId));
  assert.equal(after.expiresAt, before.expiresAt);
  await f.store.discardPartial({ job, epoch: 2, token: replacement.token });
  assert.equal(await exists(replacement.path), false);
});

test('stale snapshot objects cannot lower the observed epoch or reclaim another job token', async t => {
  const f = await fixture(t), job = makeJob(), stale = structuredClone(job), other = makeJob();
  const old = await allocate(f, job); job.generation.execution.epoch = 2;
  await allocate(f, job);
  await assert.rejects(f.store.allocateOutput({ job: stale, epoch: 1, index: 0 }), code('RECOVERY_STALE_EPOCH'));
  await assert.rejects(f.store.discardPartial({ job: other, epoch: 1, token: old.token }), code('RECOVERY_STALE_EPOCH'));
});

test('async check rejection or epoch invalidation immediately before receipt rename never commits', async t => {
  for (const mode of ['reject', 'epoch']) {
    const f = await fixture(t), job = makeJob('video');
    const first = await f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job) });
    let checks = 0;
    const pending = f.store.checkpoint({ job, epoch: 1,
      event: { kind: 'output_sources', outputs: [{ index: 0, source: { kind: 'compatible-video', remoteId: 'original_remote_1' } }] },
      check: async () => {
        await Promise.resolve();
        if (++checks === 4) {
          if (mode === 'epoch') job.generation.execution.epoch = 2;
          else throw new Error('DO-NOT-ECHO private-signature');
        }
      } });
    await assertSafeReject(pending, mode === 'epoch' ? 'RECOVERY_STALE_EPOCH' : 'RECOVERY_PERSISTENCE_FAILED');
    f.store = api(f); assert.deepEqual(await f.store.read({ job }), first);
    assert.equal((await fs.readdir(join(f.root, job.id))).filter(name => name.startsWith('.receipt-')).length, mode === 'epoch' ? 1 : 0);
  }
});

test('real receipt destination rename failure preserves prior durable bytes and never reports a commit', async t => {
  const f = await fixture(t), job = makeJob('video');
  const first = await f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job) });
  const path = receiptPath(f, job), backup = path + '.retained-fault', originalRename = fs.rename; let blocked = false;
  try {
    t.mock.method(fs, 'rename', async (from, to) => {
      if (to === path && basename(from).startsWith('.receipt-')) {
        await originalRename(path, backup); await fs.mkdir(path); blocked = true;
      }
      return originalRename(from, to);
    }); syncBuiltinESMExports();
    await assert.rejects(f.store.checkpoint({ job, epoch: 1,
      event: { kind: 'output_sources', outputs: [{ index: 0, source: { kind: 'compatible-video', remoteId: 'original_remote_1' } }] } }), code('RECOVERY_PERSISTENCE_FAILED'));
  } finally {
    t.mock.restoreAll(); syncBuiltinESMExports();
    if (blocked) { await fs.rmdir(path); await fs.rename(backup, path); }
  }
  assert.equal(blocked, true);
  f.store = api(f); assert.deepEqual(await f.store.read({ job }), first);
  assert.deepEqual((await fs.readdir(join(f.root, job.id))).sort(), ['receipt.json']);
  const retry = await f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job) }); assert.equal(retry.checkpointSequence, 2);
});

test('successful receipt rename is the commit point and is not followed by fallible undo cleanup', async t => {
  const f = await fixture(t), job = makeJob();
  const result = await f.store.checkpoint({ job, epoch: 1, event: sourceEvent() });
  assert.equal(result.checkpointSequence, 1); assert.deepEqual(await f.store.read({ job }), result);
  assert.deepEqual(await fs.readdir(join(f.root, job.id)), ['receipt.json']);
});

test('remote checkpoint closed schema fixes original provider/model/ID and forbids compatible-image task invention', async t => {
  const f = await fixture(t), job = makeJob('image', 'fal-queue');
  for (const remote of [{ ...remoteFor(job), id: '../escape' }, { ...remoteFor(job), id: 'x'.repeat(161) },
    { ...remoteFor(job), provider: 'compatible' }, { ...remoteFor(job), model: 'other-model' },
    { ...remoteFor(job), status_url: 'https://evil.example.test/DO-NOT-ECHO' }]) {
    await assertSafeReject(f.store.checkpoint({ job, epoch: 1, event: { kind: 'remote', remote } }));
  }
  await f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job) });
  await assert.rejects(f.store.checkpoint({ job, epoch: 1, event: { kind: 'remote', remote: { ...remoteFor(job), id: 'replacement_task' } } }), code('RECOVERY_CONFLICT'));
  const image = makeJob(); await assert.rejects(f.store.checkpoint({ job: image, epoch: 1, event: remoteEvent(image) }), code('RECOVERY_CONFLICT'));
});

test('source schema preserves signed URLs exactly and rejects credentials, forbidden hosts, paths, and oversized sources', async t => {
  const f = await fixture(t), job = makeJob('image', 'fal-queue');
  const urls = ['https://foreign.example.test/a.png', 'http://v3.fal.media/a.png', 'https://user:DO-NOT-ECHO@v3.fal.media/a.png',
    'https://v3.fal.media/a.png#fragment', '/private/path', 'data:image/png;base64,AA==', 'https://v3.fal.media/' + 'x'.repeat(4096)];
  for (const key of ['api_key', 'API-KEY', 'key', 'authorization', 'auth', 'token', 'access_token', 'auth_token', 'bearer-token', 'credentials', 'password', 'secret']) urls.push(`https://v3.fal.media/a.png?${key}=DO-NOT-ECHO`);
  for (const url of urls) await assertSafeReject(f.store.checkpoint({ job, epoch: 1, event: sourceEvent(url) }));
  await assertSafeReject(f.store.checkpoint({ job, epoch: 1, event: { kind: 'output_sources', outputs: [{ index: 0, source: { kind: 'url', url: falUrl, apiKey: 'DO-NOT-ECHO' } }] } }));
  const stored = await f.store.checkpoint({ job, epoch: 1, event: sourceEvent(falUrl) }); assert.equal(stored.outputs[0].source.url, falUrl);
});

test('output_sources requires the exact bounded original batch with distinct indices and stable candidate IDs', async t => {
  const f = await fixture(t), job = makeJob('image', 'fal-queue', 2);
  for (const outputs of [[], [{ index: 0, source: { kind: 'url', url: falUrl } }],
    [0, 0].map(index => ({ index, source: { kind: 'url', url: falUrl } })), [0, 2].map(index => ({ index, source: { kind: 'url', url: falUrl } }))]) {
    await assertSafeReject(f.store.checkpoint({ job, epoch: 1, event: { kind: 'output_sources', outputs } }));
  }
  const first = await f.store.checkpoint({ job, epoch: 1, event: { kind: 'output_sources', outputs: [1, 0].map(index => ({ index, source: { kind: 'url', url: falUrl } })) } });
  const second = await f.store.checkpoint({ job, epoch: 1, event: { kind: 'output_sources', outputs: [0, 1].map(index => ({ index, source: { kind: 'url', url: falUrl + '0' } })) } });
  assert.deepEqual(second.outputs.map(x => x.candidateId), first.outputs.map(x => x.candidateId));
  assert.deepEqual(second.outputs.map(x => x.index), [0, 1]);
  for (const index of [-1, 2, 1.5, '0']) await assert.rejects(allocate(f, job, index), code('INVALID_RECOVERY_ARGS'));
});

test('compatible-video sources must use the original checkpointed ID and never arbitrary URLs', async t => {
  const f = await fixture(t), job = makeJob('video');
  const event = { kind: 'output_sources', outputs: [{ index: 0, source: { kind: 'compatible-video', remoteId: 'original_remote_1' } }] };
  await assert.rejects(f.store.checkpoint({ job, epoch: 1, event }), code('RECOVERY_CONFLICT'));
  await f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job) });
  await assertSafeReject(f.store.checkpoint({ job, epoch: 1, event: sourceEvent() }));
  const value = await f.store.checkpoint({ job, epoch: 1, event }); assert.equal(value.outputs[0].source.remoteId, 'original_remote_1');
  const wrong = structuredClone(event); wrong.outputs[0].source.remoteId = 'other_task';
  await assert.rejects(f.store.checkpoint({ job, epoch: 1, event: wrong }), code('RECOVERY_CONFLICT'));
});

test('R02 read rejects oversized/corrupt/unknown-field receipts and malformed immutable metadata safely', async t => {
  const f = await fixture(t), job = makeJob(); await allocate(f, job); const good = await rawReceipt(f, job);
  const invalid = [
    value => { value.version = 2; }, value => { value.jobId = randomUUID(); }, value => { value.bindingHash = 'b'.repeat(64); },
    value => { value.checkpointSequence = 0; }, value => { value.sourceEpoch = 0; }, value => { value.sourceEpoch = 2; },
    value => { value.createdAt = '2026-12-12'; }, value => { value.expiresAt = value.createdAt; },
    value => { value.apiKey = 'DO-NOT-ECHO'; }, value => { value.outputs[0].relativeStageName = '../../outside.bin'; },
    value => { value.outputs[0].relativeStageName = resolve('outside.bin'); }, value => { value.outputs[0].relativeStageName = 'output-' + randomUUID() + '-e1-' + randomUUID() + '.bin'; },
    value => { value.outputs[0].index = 4; }, value => { value.outputs[0].candidateId = 'not-uuid'; },
    value => { value.outputs[0].complete = true; }, value => { value.outputs[0].media = { url: falUrl }; },
  ];
  for (const change of invalid) {
    const value = structuredClone(good); change(value); await writeReceipt(f, job, value);
    await assertSafeReject(api(f).read({ job }));
  }
  await fs.writeFile(receiptPath(f, job), '{"DO-NOT-ECHO":'); await assertSafeReject(api(f).read({ job }), 'INVALID_RECOVERY_RECEIPT');
  await fs.writeFile(receiptPath(f, job), 'x'.repeat(64 * 1024 + 1)); await assertSafeReject(api(f).read({ job }), 'INVALID_RECOVERY_RECEIPT');
});

test('read validates provided job UUID/type/project/version/hash/epoch without re-deriving binding hashes', async t => {
  const f = await fixture(t), job = makeJob(); await allocate(f, job);
  const changes = [j => { j.id = '../outside'; }, j => { j.projectId = 'not-a-uuid'; }, j => { j.type = 'render'; },
    j => { j.generation.version = 2; }, j => { j.generation.binding.version = 2; }, j => { j.generation.binding.bindingHash = 'not-a-hash'; },
    j => { j.generation.binding.projectId = randomUUID(); }, j => { j.generation.execution.epoch = 0; }, j => { j.generation.intent[1] = 5; }];
  for (const change of changes) { const broken = structuredClone(job); change(broken); await assert.rejects(f.store.read({ job: broken }), code('INVALID_RECOVERY_ARGS')); }
  const wrong = structuredClone(job); wrong.generation.binding.bindingHash = 'b'.repeat(64);
  await assert.rejects(api(f).read({ job: wrong }), code('RECOVERY_CONFLICT'));
});

test('observed receipt sequence, candidate ID and first deadline cannot roll back or change in one authority', async t => {
  const f = await fixture(t), job = makeJob(); await allocate(f, job); const first = await rawReceipt(f, job);
  await f.store.checkpoint({ job, epoch: 1, event: sourceEvent() }); const second = await rawReceipt(f, job);
  await writeReceipt(f, job, first); await assert.rejects(f.store.read({ job }), code('INVALID_RECOVERY_RECEIPT'));
  for (const change of [v => { v.outputs[0].candidateId = randomUUID(); delete v.outputs[0].relativeStageName; },
    v => { v.expiresAt = new Date(initialTime + ttl + 1).toISOString(); }, v => { v.outputs[0].source.url += 'changed'; }]) {
    const value = structuredClone(second); change(value); await writeReceipt(f, job, value);
    await assert.rejects(f.store.read({ job }), code('INVALID_RECOVERY_RECEIPT'));
  }
});

test('R04 seal checks actual file hash/size, immutable inode, complete media schema and stream bounds', async t => {
  const f = await fixture(t), job = makeJob(), output = await allocate(f, job);
  await fs.writeFile(output.path, png);
  const input = { job, epoch: 1, token: output.token, bytes: png.length, sha256: digest(png), mime: 'image/png', media: { width: 1, height: 1 } };
  for (const changes of [{ bytes: png.length + 1 }, { sha256: '0'.repeat(64) }, { mime: 'audio/wav' },
    { media: { width: 8192, height: 8192 } }, { media: { width: 1, height: 1, url: falUrl } }, { media: { width: 1, height: 1, codec: 'h264' } }]) {
    await assertSafeReject(f.store.sealOutput({ ...input, ...changes }));
  }
  const displaced = output.path + '.retained-original'; await fs.rename(output.path, displaced); await fs.writeFile(output.path, png);
  await assert.rejects(f.store.sealOutput(input), code('RECOVERY_FILE_CHANGED'));
  await fs.unlink(output.path); await fs.rename(displaced, output.path);
  const file = await fs.open(output.path, 'r+'); try { await file.truncate(3 * 1024 * 1024 + 1); } finally { await file.close(); }
  await assertSafeReject(f.store.sealOutput(input));
});

test('read independently rehashes sealed bytes and detects a same-length mutation after restart', async t => {
  const f = await fixture(t), job = makeJob(), output = await allocate(f, job);
  await seal(f, job, output); const changed = Buffer.from(png); changed[changed.length - 1] ^= 1; await fs.writeFile(output.path, changed);
  await assert.rejects(api(f).read({ job }), code('RECOVERY_FILE_CHANGED'));
});

test('seal callback cannot mutate bytes after hashing and still commit a complete receipt', async t => {
  const f = await fixture(t), job = makeJob(), output = await allocate(f, job); await fs.writeFile(output.path, png);
  let checks = 0;
  await assert.rejects(f.store.sealOutput({ job, epoch: 1, token: output.token, bytes: png.length, sha256: digest(png), mime: 'image/png', media: { width: 1, height: 1 },
    check: async () => { if (++checks === 5) await fs.writeFile(output.path, Buffer.alloc(png.length, 1)); } }), code('RECOVERY_FILE_CHANGED'));
  assert.equal((await f.store.read({ job })).outputs[0].complete, false);
});

test('video and voice size/media bounds are validated with streamed file identity, without running decoders', async t => {
  for (const kind of ['video', 'voice']) {
    const f = await fixture(t), job = makeJob(kind), output = await allocate(f, job), bytes = Buffer.from('adapter-validated-test-bytes');
    await fs.writeFile(output.path, bytes);
    const input = { job, epoch: 1, token: output.token, bytes: bytes.length, sha256: digest(bytes),
      mime: kind === 'video' ? 'video/mp4' : 'audio/wav', media: kind === 'video' ? { width: 1280, height: 720, duration: 4, codec: 'h264' } : { duration: 2, sampleRate: 24000, channels: 1, codec: 'pcm_s16le' } };
    const invalidMedia = kind === 'video' ? [{ ...input.media, width: 159 }, { ...input.media, duration: Infinity }, { ...input.media, codec: 'vp9' }]
      : [{ ...input.media, duration: 601 }, { ...input.media, channels: 3 }, { ...input.media, sampleRate: 7999 }, { ...input.media, codec: 'aac' }];
    for (const media of invalidMedia) await assert.rejects(f.store.sealOutput({ ...input, media }), code('INVALID_RECOVERY_ARGS'));
    const sealed = await f.store.sealOutput(input); assert.equal(sealed.outputs[0].complete, true);
    assert.deepEqual((await api(f).read({ job })).outputs[0].media, input.media);
  }
});

test('discardPartial persists candidate/source identity, removes only its allocation, and fences the consumed token', async t => {
  const f = await fixture(t), job = makeJob(); await f.store.checkpoint({ job, epoch: 1, event: sourceEvent() });
  const output = await allocate(f, job), before = await f.store.read({ job }); await fs.writeFile(output.path, 'partial');
  await f.store.discardPartial({ job, epoch: 1, token: output.token });
  assert.equal(await exists(output.path), false);
  const after = await f.store.read({ job }); assert.equal(after.outputs[0].relativeStageName, undefined);
  assert.equal(after.outputs[0].candidateId, before.outputs[0].candidateId); assert.deepEqual(after.outputs[0].source, before.outputs[0].source);
  await assert.rejects(f.store.discardPartial({ job, epoch: 1, token: output.token }), code('RECOVERY_STALE_EPOCH'));
  const replacement = await allocate(f, job); assert.notEqual(replacement.path, output.path);
  assert.equal((await f.store.read({ job })).outputs[0].candidateId, before.outputs[0].candidateId);
});

test('cancel and close remove partials but preserve sealed originals, sources, remote ID, and absolute expiry', async t => {
  for (const reason of ['cancel', 'close']) {
    const f = await fixture(t), job = makeJob('image', 'fal-queue', 2);
    await f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job) });
    await f.store.checkpoint({ job, epoch: 1, event: { kind: 'output_sources', outputs: [0, 1].map(index => ({ index, source: { kind: 'url', url: falUrl } })) } });
    const full = await allocate(f, job, 0), partial = await allocate(f, job, 1); await seal(f, job, full); await fs.writeFile(partial.path, 'partial');
    const before = await f.store.read({ job });
    const summary = await f.store.removeOwned({ job, reason, preservePublished: true });
    assert.equal(summary.errors.length, 0); assert.equal(await exists(partial.path), false); assert.equal(await exists(full.path), true);
    const after = await f.store.read({ job }); assert.equal(after.expiresAt, before.expiresAt);
    assert.deepEqual(after.remote, before.remote); assert.deepEqual(after.outputs[0], before.outputs[0]);
    assert.equal(after.outputs[1].relativeStageName, undefined); assert.deepEqual(after.outputs[1].source, before.outputs[1].source);
  }
});

test('completed private cleanup never touches publication or Store identity and is safe to repeat', async t => {
  const f = await fixture(t), job = makeJob(), output = await allocate(f, job); await seal(f, job, output);
  job.status = 'completed';
  const publicPath = join(f.directory, 'published.png'), statePath = join(f.directory, 'state.json');
  await fs.writeFile(publicPath, png); await fs.writeFile(statePath, 'original Store identity');
  job.result = { path: publicPath }; job.generation.binding.outputDirectory = f.directory;
  const summary = await f.store.removeOwned({ job, reason: 'completed', preservePublished: true });
  assert.equal(summary.removedDirectories, 1); assert.equal(await f.store.read({ job }), null);
  assert.deepEqual(await fs.readFile(publicPath), png); assert.equal(await fs.readFile(statePath, 'utf8'), 'original Store identity');
  assert.equal((await f.store.removeOwned({ job, reason: 'completed' })).removedFiles, 0);
  await assert.rejects(f.store.removeOwned({ job, reason: 'completed', preservePublished: false }), code('INVALID_RECOVERY_ARGS'));
});

test('cleanup preserves unknown files/directories and unrecognized or changed output files, reporting them safely', async t => {
  const f = await fixture(t), job = makeJob(), output = await allocate(f, job); await seal(f, job, output);
  job.status = 'completed';
  const note = join(dirname(output.path), 'user-note.txt'), unknown = join(dirname(output.path), 'unknown-folder');
  await fs.writeFile(note, 'do not remove'); await fs.mkdir(unknown); await fs.writeFile(join(unknown, 'nested.txt'), 'kept');
  await fs.writeFile(output.path, Buffer.alloc(png.length, 2));
  const summary = await f.store.removeOwned({ job, reason: 'completed' });
  assert.ok(summary.preserved >= 3); assert.ok(summary.errors.some(x => x.code === 'RECOVERY_FILE_CHANGED'));
  assert.equal(await exists(output.path), true); assert.equal(await fs.readFile(note, 'utf8'), 'do not remove');
  assert.equal(await fs.readFile(join(unknown, 'nested.txt'), 'utf8'), 'kept');
  assert.equal(await exists(receiptPath(f, job)), false);
});

test('R09 retention is fixed at the first durable checkpoint; exact expiry blocks new work but read remains diagnostic', async t => {
  const f = await fixture(t, { ttlMs: 1000 }), job = makeJob(); const output = await allocate(f, job), first = await f.store.read({ job });
  f.clock += 999; await f.store.checkpoint({ job, epoch: 1, event: sourceEvent() });
  assert.equal((await f.store.read({ job })).expiresAt, first.expiresAt);
  f.clock++; await assert.rejects(f.store.checkpoint({ job, epoch: 1, event: sourceEvent() }), code('RECOVERY_EXPIRED'));
  await assert.rejects(allocate(f, job), code('RECOVERY_EXPIRED'));
  await seal(f, job, output); // Existing bounded work may finish; no new allocation.
  assert.equal((await f.store.read({ job })).expiresAt, first.expiresAt);
  const summary = await f.store.removeOwned({ job, reason: 'expired' }); assert.equal(summary.removedDirectories, 1);
});

test('prune skips active jobs and unexpired material; completed private cleanup ignores TTL and keeps published files', async t => {
  const f = await fixture(t, { ttlMs: 1000 }), active = makeJob(), expiredJob = makeJob(), unexpired = makeJob(), completed = makeJob();
  for (const job of [active, expiredJob, completed]) await allocate(f, job);
  const publication = join(f.directory, 'public-result.bin'); await fs.writeFile(publication, 'kept'); completed.status = 'completed'; completed.result = { path: publication };
  f.clock += 1000; await allocate(f, unexpired);
  await drainPrune(f, [active, expiredJob, unexpired, completed], new Set([active.id]), 2);
  assert.equal(await exists(receiptPath(f, active)), true); assert.equal(await exists(receiptPath(f, unexpired)), true);
  assert.equal(await exists(join(f.root, expiredJob.id)), false); assert.equal(await exists(join(f.root, completed.id)), false);
  assert.equal(await fs.readFile(publication, 'utf8'), 'kept');
  assert.equal(active.generation.binding.bindingHash, bindingHash);
});

test('R09 pruning resumes a shared <=128-entry budget through more than 128 entries, preserving unknown content', async t => {
  const f = await fixture(t, { ttlMs: 1 }), job = makeJob(); await allocate(f, job);
  for (let n = 0; n < 140; n++) await fs.writeFile(join(f.root, job.id, `unrelated-${n}.txt`), 'keep');
  f.clock++;
  const summaries = await drainPrune(f, [job], [], 128);
  assert.ok(summaries.length >= 2); assert.ok(summaries.every(x => x.scanned <= 128));
  assert.equal((await fs.readdir(join(f.root, job.id))).length, 140);
  assert.equal(summaries.reduce((sum, x) => sum + x.preserved, 0), 140);
});

test('prune rechecks active reservations and receipt identity between budget slices', async t => {
  const f = await fixture(t, { ttlMs: 1 }), job = makeJob(); const output = await allocate(f, job); f.clock++;
  const first = await f.store.prune({ jobs: [job], activeJobIds: [], now: f.clock, entryBudget: 1 }); assert.equal(first.more, true);
  const protectedPass = await f.store.prune({ jobs: [job], activeJobIds: [job.id], now: f.clock, entryBudget: 1 });
  assert.equal(await exists(output.path), true); assert.ok(protectedPass.preserved >= 1);
  await drainPrune(f, [job], [], 1); assert.equal(await exists(join(f.root, job.id)), false);
});

test('R10 prune can remove expired demonstrably owned orphans but preserves empty UUID dirs and malformed receipts', async t => {
  const f = await fixture(t, { ttlMs: 1 }), orphan = makeJob(); await allocate(f, orphan);
  const unknownId = randomUUID(), corruptId = randomUUID(); await fs.mkdir(join(f.root, unknownId)); await fs.mkdir(join(f.root, corruptId));
  await fs.writeFile(join(f.root, corruptId, 'receipt.json'), '{invalid');
  f.clock++; const summaries = await drainPrune(f, []);
  assert.equal(await exists(join(f.root, orphan.id)), false); assert.equal(await exists(join(f.root, unknownId)), true);
  assert.equal(await exists(join(f.root, corruptId, 'receipt.json')), true); assert.ok(summaries.some(x => x.errors.length));
});

test('R03 hard-linked receipt and output are rejected and never unlinked during cleanup', async t => {
  const f = await fixture(t), job = makeJob(), output = await allocate(f, job); await fs.writeFile(output.path, png);
  job.status = 'completed';
  const alias = join(f.directory, 'hard-link-output'); await fs.link(output.path, alias);
  await assert.rejects(f.store.sealOutput({ job, epoch: 1, token: output.token, bytes: png.length, sha256: digest(png), mime: 'image/png', media: { width: 1, height: 1 } }), code('RECOVERY_UNSAFE_PATH'));
  await assert.rejects(f.store.read({ job }), code('RECOVERY_UNSAFE_PATH'));
  const summary = await f.store.removeOwned({ job, reason: 'completed' }); assert.ok(summary.errors.some(x => x.code === 'RECOVERY_UNSAFE_PATH'));
  assert.deepEqual(await fs.readFile(alias), png); assert.equal(await exists(output.path), true);
  const second = makeJob(); await allocate(f, second); const receiptAlias = join(f.directory, 'receipt-hard-link'); await fs.link(receiptPath(f, second), receiptAlias);
  await assert.rejects(api(f).read({ job: second }), code('RECOVERY_UNSAFE_PATH'));
});

test('R03 symbolic file links cannot expose or remove outside files', async t => {
  const f = await fixture(t), job = makeJob(), output = await allocate(f, job), outside = join(f.directory, 'outside.bin');
  await fs.writeFile(outside, png); await fs.unlink(output.path);
  try { await fs.symlink(outside, output.path, 'file'); }
  catch (error) { if (error.code === 'EPERM') { t.skip('Actual symlink creation returned EPERM on this machine'); return; } throw error; }
  await assert.rejects(api(f).read({ job }), code('RECOVERY_UNSAFE_PATH'));
  await assert.rejects(f.store.removeOwned({ job, reason: 'completed' }), code('RECOVERY_CONFLICT'));
  job.status = 'completed';
  const summary = await f.store.removeOwned({ job, reason: 'completed' });
  assert.ok(summary.errors.some(error => error.code === 'RECOVERY_UNSAFE_PATH'));
  assert.ok((await fs.lstat(output.path)).isSymbolicLink());
  assert.deepEqual(await fs.readFile(outside), png);
});

test('R03 job-directory junctions and root-directory junctions are rejected independently of file-symlink support', async t => {
  const f = await fixture(t), first = makeJob(); await allocate(f, first);
  const other = makeJob(), outsideDirectory = join(f.directory, 'outside-directory'); await fs.mkdir(outsideDirectory);
  await fs.writeFile(join(outsideDirectory, 'keep.txt'), 'outside');
  try { await fs.symlink(outsideDirectory, join(f.root, other.id), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (error.code === 'EPERM') { t.skip('Actual directory-link creation returned EPERM'); return; } throw error; }
  await assert.rejects(api(f).read({ job: other }), code('RECOVERY_UNSAFE_PATH'));
  await fs.rename(f.root, f.root + '.original');
  await fs.symlink(outsideDirectory, f.root, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(api(f).read({ job: first }), code('RECOVERY_UNSAFE_PATH'));
  assert.equal(await fs.readFile(join(outsideDirectory, 'keep.txt'), 'utf8'), 'outside');
});

test('physical root accepts a legitimate ancestor alias once but rejects root and pinned-parent replacement', async t => {
  const f = await fixture(t), alias = join(f.directory, 'data-alias');
  try { await fs.symlink(dirname(f.root), alias, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (error.code === 'EPERM') { t.skip('Actual ancestor-alias creation returned EPERM'); return; } throw error; }
  const store = createGenerationRecovery({ root: join(alias, 'generation-recovery') }), job = makeJob();
  const allocated = await store.allocateOutput({ job, epoch: 1, index: 0 });
  assert.equal(dirname(dirname(allocated.path)), f.root);
  await fs.rename(f.root, f.root + '.original'); await fs.mkdir(f.root);
  await assert.rejects(store.read({ job }), code('RECOVERY_UNSAFE_PATH'));
  const fresh = api(f), other = makeJob(); await fresh.allocateOutput({ job: other, epoch: 1, index: 0 });
  const parent = dirname(f.root); await fs.rename(parent, parent + '.original'); await fs.mkdir(parent);
  await assert.rejects(fresh.read({ job: other }), code('RECOVERY_UNSAFE_PATH'));
});

test('public API performs no provider request, subprocess/decode, Store operation, or public-path publication', async t => {
  const f = await fixture(t), job = makeJob('image', 'fal-queue');
  const denied = () => { throw new Error('Unexpected network or process'); };
  try {
    t.mock.method(globalThis, 'fetch', denied); t.mock.method(childProcess, 'spawn', denied); t.mock.method(childProcess, 'spawnSync', denied); syncBuiltinESMExports();
    await f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job) }); await f.store.checkpoint({ job, epoch: 1, event: sourceEvent(falUrl) });
    const output = await allocate(f, job); await seal(f, job, output);
    assert.equal((await f.store.read({ job })).outputs[0].complete, true);
    await f.store.removeOwned({ job, reason: 'close' });
    await drainPrune(f, [job]);
    assert.equal(globalThis.fetch.mock.callCount(), 0); assert.equal(childProcess.spawn.mock.callCount(), 0); assert.equal(childProcess.spawnSync.mock.callCount(), 0);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

test('async callback errors cannot forge a recovery code and leak private content', async t => {
  const f = await fixture(t), job = makeJob();
  await assertSafeReject(allocate(f, job, 0, { check: async () => {
    throw Object.assign(new Error('DO-NOT-ECHO private-signature ' + f.directory), { code: 'RECOVERY_CONFLICT', cause: new Error('private') });
  } }), 'RECOVERY_CONFLICT');
  assert.equal(await exists(f.root), false);
});

test('checks run before first directory creation and prevent invalidated epochs from creating private state', async t => {
  const f = await fixture(t), job = makeJob(); let calls = 0;
  await assert.rejects(allocate(f, job, 0, { check: async () => {
    await Promise.resolve(); if (++calls === 2) job.generation.execution.epoch++;
  } }), code('RECOVERY_STALE_EPOCH'));
  assert.equal(await exists(f.root), false); assert.equal(calls, 2);
});

test('remote checkpoint equivalence ignores object property insertion order', async t => {
  const f = await fixture(t), job = makeJob('video'); await f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job) });
  const remote = remoteFor(job);
  const saved = await f.store.checkpoint({ job, epoch: 1, event: { kind: 'remote', remote: { model: remote.model, provider: remote.provider, id: remote.id } } });
  assert.equal(saved.checkpointSequence, 2);
  await writeReceipt(f, job, { ...saved, remote: { model: remote.model, id: remote.id, provider: remote.provider } });
  assert.equal((await f.store.read({ job })).remote.id, remote.id);
});

test('higher sequence does not authorize dropping a sealed output or changing the original remote', async t => {
  const f = await fixture(t), job = makeJob('image', 'fal-queue');
  await f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job) }); const output = await allocate(f, job); await seal(f, job, output);
  const original = await rawReceipt(f, job);
  for (const mutate of [value => { value.outputs[0].complete = false; for (const key of ['bytes', 'sha256', 'mime', 'media']) delete value.outputs[0][key]; },
    value => { value.remote.id = 'changed_original'; }]) {
    const changed = structuredClone(original); changed.checkpointSequence++; mutate(changed); await writeReceipt(f, job, changed);
    await assert.rejects(f.store.read({ job }), code('INVALID_RECOVERY_RECEIPT'));
  }
});

test('higher sequence can refresh a validated URL for the same stable candidate', async t => {
  const f = await fixture(t), job = makeJob('image', 'fal-queue');
  await f.store.checkpoint({ job, epoch: 1, event: sourceEvent(falUrl) });
  const changed = sourceEvent(falUrl.replace('private-signature', 'refreshed-signature'));
  const refreshed = await f.store.checkpoint({ job, epoch: 1, event: changed });
  assert.equal(refreshed.outputs[0].source.url, changed.outputs[0].source.url);
  assert.equal(refreshed.outputs[0].candidateId, (await f.store.read({ job })).outputs[0].candidateId);
});

test('temp receipt mutation in the final callback is rejected without changing the prior checkpoint', async t => {
  const f = await fixture(t), job = makeJob('video'); const first = await f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job) });
  let checks = 0;
  await assert.rejects(f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job), check: async () => {
    if (++checks === 4) {
      const entries = await fs.readdir(join(f.root, job.id)); const temporary = entries.find(name => name.startsWith('.receipt-'));
      const content = await fs.readFile(join(f.root, job.id, temporary)); content[0] = 91;
      await fs.writeFile(join(f.root, job.id, temporary), content);
    }
  } }), code('RECOVERY_FILE_CHANGED'));
  assert.deepEqual(await f.store.read({ job }), first);
});

test('receipt replaced by the final callback is not overwritten by an older checkpoint', async t => {
  const f = await fixture(t), job = makeJob('video'); await f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job) });
  let checks = 0;
  await assert.rejects(f.store.checkpoint({ job, epoch: 1, event: remoteEvent(job), check: async () => {
    if (++checks === 4) await fs.writeFile(receiptPath(f, job), '{"other":"DO-NOT-ECHO"}');
  } }), code('RECOVERY_CONFLICT'));
  assert.equal(await fs.readFile(receiptPath(f, job), 'utf8'), '{"other":"DO-NOT-ECHO"}');
});

test('discard receipt commit survives real post-commit unlink failure and partial cleanup can retry safely', async t => {
  const f = await fixture(t), job = makeJob(), output = await allocate(f, job);
  const originalUnlink = fs.unlink, displaced = output.path + '.fault-backup'; let blocked = false;
  try {
    t.mock.method(fs, 'unlink', async path => {
      if (path === output.path) { await fs.rename(path, displaced); await fs.mkdir(path); blocked = true; }
      return originalUnlink(path);
    }); syncBuiltinESMExports();
    await assert.rejects(f.store.discardPartial({ job, epoch: 1, token: output.token }), code('RECOVERY_PERSISTENCE_FAILED'));
  } finally {
    t.mock.restoreAll(); syncBuiltinESMExports();
    if (blocked) { await fs.rmdir(output.path); await fs.rename(displaced, output.path); }
  }
  const receipt = await f.store.read({ job }); assert.equal(receipt.outputs[0].relativeStageName, undefined);
  assert.equal(receipt.checkpointSequence, 2);
  await assert.rejects(f.store.discardPartial({ job, epoch: 1, token: output.token }), code('RECOVERY_STALE_EPOCH'));
  await f.store.removeOwned({ job, reason: 'close' }); assert.equal(await exists(output.path), false);
});

test('prune notices an active reservation added during an awaited filesystem identity check', async t => {
  const f = await fixture(t, { ttlMs: 1 }), job = makeJob(), output = await allocate(f, job); f.clock++;
  await f.store.prune({ jobs: [job], activeJobIds: [], now: f.clock, entryBudget: 1 });
  const active = new Set(), originalLstat = fs.lstat; let added = false;
  let result;
  try {
    t.mock.method(fs, 'lstat', async (path, options) => {
      const info = await originalLstat(path, options);
      if (path === output.path) { active.add(job.id); added = true; }
      return info;
    }); syncBuiltinESMExports();
    result = await f.store.prune({ jobs: [job], activeJobIds: active, now: f.clock, entryBudget: 128 });
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
  assert.equal(added, true); assert.equal(await exists(output.path), true); assert.equal(await exists(receiptPath(f, job)), true);
  assert.ok(result.errors.some(item => item.code === 'RECOVERY_CONFLICT'));
});

test('prune verifies completed-job binding changes between budget slices before touching any output', async t => {
  const f = await fixture(t), job = makeJob(), output = await allocate(f, job); job.status = 'completed';
  await f.store.prune({ jobs: [job], activeJobIds: [], now: f.clock, entryBudget: 1 });
  const replacement = structuredClone(job); replacement.generation.binding.bindingHash = 'c'.repeat(64);
  const summary = await f.store.prune({ jobs: [replacement], activeJobIds: [], now: f.clock, entryBudget: 128 });
  assert.equal(await exists(output.path), true); assert.equal(await exists(receiptPath(f, job)), true);
  assert.ok(summary.errors.some(item => item.code === 'RECOVERY_CONFLICT'));
});

test('queued and running jobs cannot be pruned even when the caller active set is empty', async t => {
  const f = await fixture(t, { ttlMs: 1 }), active = makeJob(), running = makeJob(), expired = makeJob();
  active.status = 'queued'; running.status = 'running';
  for (const job of [active, running, expired]) await allocate(f, job); f.clock++;
  await drainPrune(f, [active, running, expired], [], 128);
  assert.equal(await exists(receiptPath(f, active)), true); assert.equal(await exists(receiptPath(f, running)), true);
  assert.equal(await exists(join(f.root, expired.id)), false);
});

test('read rejects type/project inconsistencies and changed engine-validated bindings without rehashing them', async t => {
  const f = await fixture(t), job = makeJob(); await allocate(f, job);
  const wrongType = structuredClone(job); wrongType.type = 'video-generate';
  await assert.rejects(api(f).read({ job: wrongType }), code('INVALID_RECOVERY_ARGS'));
  wrongType.generation.binding.projectDomain = 'video'; wrongType.generation.binding.protocol = 'compatible-videos';
  wrongType.generation.binding.bindingHash = 'b'.repeat(64);
  await assert.rejects(api(f).read({ job: wrongType }), code('RECOVERY_CONFLICT'));
  const wrongProject = structuredClone(job); wrongProject.projectId = randomUUID();
  await assert.rejects(api(f).read({ job: wrongProject }), code('INVALID_RECOVERY_ARGS'));
  const wrongModel = structuredClone(job); wrongModel.generation.binding.fullModelEndpoint = 'model-' + 'x'.repeat(161);
  await assert.rejects(api(f).read({ job: wrongModel }), code('INVALID_RECOVERY_ARGS'));
});

test('stale executor cannot downgrade a live epoch even through read', async t => {
  const f = await fixture(t), job = makeJob(), stale = structuredClone(job); await allocate(f, job);
  job.generation.execution.epoch = 2; await allocate(f, job);
  await assert.rejects(f.store.read({ job: stale }), code('RECOVERY_STALE_EPOCH'));
});
