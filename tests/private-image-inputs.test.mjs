import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import childProcess from 'node:child_process';
import { constants } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  privateImagePolicy, firstFrameImagePolicy, rasterImageType, parsePrivateImage, normalizePrivateImages,
  stagePrivateImages, readPrivateImages, discardPrivateImages, recoverPrivateImages,
} from '../src/private-image-inputs.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const uri = (bytes, mime = 'image/png') => `data:${mime};base64,${bytes.toString('base64')}`;
const scratch = resolve(process.env.EAC_PRIVATE_INPUTS_TEST_ROOT || join(tmpdir(), 'opencode', 'eac-private-image-inputs'));
let suite, failures = 0;
const images = {};

function ffmpeg(args) {
  const result = childProcess.spawnSync('ffmpeg', ['-nostdin', '-v', 'error', ...args], { windowsHide: true, timeout: 15000, encoding: 'utf8' });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
}
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length); chunk.write(type, 4, 4, 'ascii'); data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}
function pngTransparency(bytes, data) {
  const chunks = [bytes.subarray(0, 8)];
  let inserted = false;
  for (let offset = 8; offset < bytes.length;) {
    const end = offset + 12 + bytes.readUInt32BE(offset), type = bytes.toString('ascii', offset + 4, offset + 8);
    if (data && type === 'IDAT' && !inserted) { chunks.push(pngChunk('tRNS', data)); inserted = true; }
    if (type !== 'tRNS') chunks.push(bytes.subarray(offset, end));
    offset = end;
  }
  return Buffer.concat(chunks);
}

before(async () => {
  await fs.mkdir(scratch, { recursive: true });
  suite = await fs.realpath(await fs.mkdtemp(join(scratch, 'run-')));
  const fixtures = join(suite, 'fixtures'); await fs.mkdir(fixtures);
  for (const [name, width, height, format, extension] of [
    ['red', 64, 64, 'rgb24', 'png'], ['blue', 64, 64, 'rgb24', 'png'],
    ['jpeg', 64, 64, 'yuvj420p', 'jpg'], ['webp', 64, 64, 'yuv420p', 'webp'],
    ['minimum', 360, 360, 'rgb24', 'png'], ['maximum', 2000, 2000, 'rgb24', 'png'],
    ['narrow', 359, 360, 'rgb24', 'png'], ['short', 360, 359, 'rgb24', 'png'],
    ['wide', 2001, 360, 'rgb24', 'png'], ['tall', 360, 2001, 'rgb24', 'png'],
    ['rgba', 360, 360, 'rgba', 'png'], ['grayAlpha', 360, 360, 'ya8', 'png'],
    ['gray', 360, 360, 'gray', 'png'], ['palette', 360, 360, 'pal8', 'png'],
  ]) {
    const path = join(fixtures, `${name}.${extension}`);
    ffmpeg(['-f', 'lavfi', '-i', `testsrc=size=${width}x${height}:rate=1`, '-vf',
      `drawbox=color=${name === 'blue' ? 'blue' : 'red'}:t=fill,format=${format}`, '-frames:v', '1', '-threads', '1', path]);
    const mime = extension === 'jpg' ? 'image/jpeg' : `image/${extension}`;
    images[name] = { bytes: await fs.readFile(path), mime, width, height };
    images[name].src = uri(images[name].bytes, mime);
  }
  images.palette.bytes = pngTransparency(images.palette.bytes);
  images.palette.src = uri(images.palette.bytes);
  for (const [name, original, data] of [
    ['rgbTrns', images.minimum, Buffer.from([0, 255, 0, 0, 0, 0])],
    ['grayTrns', images.gray, Buffer.from([0, 0])],
    ['paletteTrns', images.palette, Buffer.from([0])],
  ]) {
    const bytes = pngTransparency(original.bytes, data), path = join(fixtures, `${name}.png`);
    await fs.writeFile(path, bytes);
    // The tRNS fixtures are real, decodable rasters, not just forged headers.
    ffmpeg(['-xerror', '-err_detect', 'explode', '-i', path, '-frames:v', '1', '-f', 'null', '-']);
    images[name] = { ...original, bytes, src: uri(bytes) };
  }
});
after(async () => {
  if (!suite) return;
  if (!failures) await fs.rm(suite, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  else console.error(`Retained private-image fixtures: ${suite}`);
});

function scenario(name, run) {
  test(name, { timeout: 60000, concurrency: false }, async t => {
    const directory = await fs.mkdtemp(join(suite, 'case-'));
    const root = join(directory, 'image-inputs'), jobId = randomUUID();
    const stage = (sources = [images.red.src], options = {}) => stagePrivateImages({ root, jobId, sources, ...options });
    const read = (summaries, options = {}) => readPrivateImages({ root, jobId, summaries, ...options });
    try {
      await run(t, { directory, root, jobId, stage, read });
      await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error) {
      failures++;
      console.error(`Retained private-image failure (${name}): ${directory}`);
      throw error;
    }
  });
}
const absent = path => assert.rejects(fs.lstat(path), { code: 'ENOENT' });
function mockBuiltin(t, target, name, replacement) {
  const original = target[name];
  const mocked = t.mock.method(target, name, (...args) => replacement(original, ...args));
  syncBuiltinESMExports();
  return () => { mocked.mock.restore(); syncBuiltinESMExports(); };
}

scenario('public normalization preserves order and duplicates, copies arrays and requires explicit input when requested', async () => {
  assert.ok(Object.isFrozen(privateImagePolicy)); assert.ok(Object.isFrozen(firstFrameImagePolicy));
  assert.deepEqual(privateImagePolicy, { maxCount: 16, maxBytes: 3 * 1024 * 1024, maxTotalBytes: 3 * 1024 * 1024,
    maxPixels: 16 * 1024 * 1024, maxTotalPixels: 16 * 1024 * 1024, timeoutMs: 30000 });
  assert.deepEqual(firstFrameImagePolicy, { maxCount: 1, minWidth: 360, minHeight: 360, maxWidth: 2000, maxHeight: 2000, noPngAlpha: true });
  assert.equal(normalizePrivateImages({}), undefined);
  assert.throws(() => normalizePrivateImages({}, { required: true }), /参考图/);
  assert.deepEqual(normalizePrivateImages({ referenceImage: images.red.src }), [images.red.src]);
  const sources = [images.blue.src, images.red.src, images.blue.src];
  const normalized = normalizePrivateImages({ referenceImages: sources });
  assert.deepEqual(normalized, sources); assert.notEqual(normalized, sources);
  sources[0] = images.red.src; assert.equal(normalized[0], images.blue.src);
  for (const image of [images.red, images.jpeg, images.webp]) {
    const parsed = parsePrivateImage(image.src);
    assert.deepEqual(Object.keys(parsed).sort(), ['bytes', 'mime']);
    assert.equal(parsed.mime, image.mime); assert.deepEqual(parsed.bytes, image.bytes);
    assert.equal(rasterImageType(parsed.bytes), image.mime.slice(6));
  }
});

scenario('invalid fields, paths, URLs, MIME and noncanonical base64 fail synchronously', async () => {
  const invalidInputs = [
    { referenceImage: images.red.src, referenceImages: [images.red.src] },
    { referenceImages: [] }, { referenceImages: images.red.src }, { referenceImages: new Array(1) },
    { referenceImages: Array(17).fill(images.red.src) }, { referenceImages: [null] },
    { referenceImage: 'https://example.invalid/private-secret.png' }, { referenceImage: 'C:/private-secret/input.png' },
    { referenceImage: '../private-secret.png' }, { referenceImage: images.red.bytes },
    { referenceImage: 'data:image/svg+xml;base64,PHN2Zy8+' }, { referenceImage: 'data:image/png;base64,YQ==' },
    { referenceImage: images.red.src.replace('image/png', 'image/jpeg') },
    { referenceImage: `${images.red.src}\n` }, { referenceImage: 'data:image/png;base64,iVBORw0KGgp=' },
    { referenceImage: 'data:image/png;base64,iVBORw0KGgo' }, { referenceImage: 'data:image/png;base64,iVBORw0K_Go=' },
  ];
  for (const input of invalidInputs) assert.throws(() => normalizePrivateImages(input), error => !error.message.includes('private-secret'));
  assert.throws(() => normalizePrivateImages({ referenceImages: [images.red.src, images.blue.src] }, { maxCount: 1 }), /1/);
  assert.throws(() => rasterImageType(Buffer.from('RIFF')), /PNG/);
  assert.throws(() => rasterImageType(new Uint8Array(12)), /PNG/);
});

scenario('raw and base64 group budgets reject before any filesystem creation', async (_t, { root, jobId }) => {
  const large = Buffer.alloc(Math.floor(privateImagePolicy.maxBytes * 0.6)); images.red.bytes.copy(large, 0, 0, 8);
  const tooLarge = Buffer.alloc(privateImagePolicy.maxBytes + 1); images.red.bytes.copy(tooLarge, 0, 0, 8);
  assert.throws(() => normalizePrivateImages({ referenceImage: uri(tooLarge) }), /大小/);
  assert.throws(() => normalizePrivateImages({ referenceImages: [uri(large), uri(large)] }), /整组/);
  await assert.rejects(stagePrivateImages({ root, jobId, sources: [uri(large), uri(large)] }), /整组/);
  await absent(root);
  const padded = Buffer.concat([images.red.bytes.subarray(0, 8), Buffer.alloc(2)]);
  assert.throws(() => normalizePrivateImages({ referenceImages: [uri(padded), uri(padded)] }, { maxTotalBytes: 20 }), /整组/,
    'separate base64 padding counts toward the aggregate encoded budget');
  for (const sources of [[], Array(17).fill(images.red.src), 'not-an-array', [images.red.src, 3]]) {
    await assert.rejects(stagePrivateImages({ root, jobId, sources }));
    await absent(root);
  }
});

scenario('one and sixteen real rasters stage and reread in order with only summaries persisted', async (_t, { root, jobId, stage, read }) => {
  const summaries = await stage();
  assert.deepEqual(summaries, [{ mime: images.red.mime, bytes: images.red.bytes.length, sha256: hash(images.red.bytes), width: 64, height: 64 }]);
  const decoded = await read(summaries);
  assert.deepEqual(Object.keys(decoded[0]).sort(), ['bytes', 'height', 'mime', 'sha256', 'width']);
  assert.deepEqual(decoded[0].bytes, images.red.bytes);
  if (process.platform !== 'win32') assert.equal((await fs.stat(join(root, jobId, '0'))).mode & 0o777, 0o600);
  await discardPrivateImages({ root, jobId });
  const sources = Array.from({ length: 16 }, (_, i) => (i % 2 ? images.blue : images.red).src);
  const batch = await stage(sources), inputs = await read(batch);
  assert.equal(batch.length, 16); assert.equal(inputs.length, 16);
  assert.ok(!JSON.stringify(batch).includes('data:'));
  for (let i = 0; i < 16; i++) {
    const expected = i % 2 ? images.blue : images.red;
    assert.deepEqual(Object.keys(batch[i]).sort(), ['bytes', 'height', 'mime', 'sha256', 'width']);
    assert.deepEqual(inputs[i].bytes, expected.bytes); assert.equal(inputs[i].sha256, hash(expected.bytes));
    assert.deepEqual(await fs.readFile(join(root, jobId, String(i))), expected.bytes);
  }
  assert.deepEqual((await fs.readdir(join(root, jobId))).sort(), Array.from({ length: 16 }, (_, i) => String(i)).sort());
  inputs[0].bytes.fill(0);
  assert.deepEqual((await read([batch[0]]))[0].bytes, images.red.bytes, 'returned buffers never mutate stored snapshots');
});

scenario('JPEG and WebP keep their original bytes and actual decoded dimensions', async (_t, { stage, read }) => {
  const expected = [images.jpeg, images.webp, images.jpeg];
  const summaries = await stage(expected.map(image => image.src)), inputs = await read(summaries);
  for (const [index, image] of expected.entries()) {
    assert.deepEqual(inputs[index].bytes, image.bytes); assert.equal(inputs[index].mime, image.mime);
    assert.equal(inputs[index].width, 64); assert.equal(inputs[index].height, 64);
  }
});

scenario('whole-group byte and pixel limits count duplicate images and clean the failed batch', async (_t, { root, jobId, stage }) => {
  const sources = [images.red.src, images.red.src];
  await assert.rejects(stage(sources, { policy: { maxTotalBytes: images.red.bytes.length * 2 - 1 } }), /整组/);
  await absent(root);
  await assert.rejects(stage(sources, { policy: { maxTotalPixels: 64 * 64 * 2 - 1 } }), /整组像素/);
  await absent(join(root, jobId));
  await assert.rejects(stage(undefined, { policy: { maxPixels: 64 * 64 - 1 } }), /单张/);
  await absent(join(root, jobId));
  await assert.rejects(stage(sources, { policy: firstFrameImagePolicy }), /1/);
});

scenario('first-frame policy accepts 360 and 2000 boundaries plus opaque gray and palette PNG', async (_t, { root, jobId, stage, read }) => {
  assert.equal(images.palette.bytes[25], 3); assert.equal(images.gray.bytes[25], 0);
  for (const image of [images.minimum, images.maximum, images.gray, images.palette]) {
    const summaries = await stage([image.src], { policy: firstFrameImagePolicy });
    assert.equal(summaries[0].width, image.width); assert.equal(summaries[0].height, image.height);
    assert.deepEqual((await read(summaries, { policy: firstFrameImagePolicy }))[0].bytes, image.bytes);
    await discardPrivateImages({ root, jobId });
  }
});

scenario('first-frame policy rejects each dimension boundary and alpha in IHDR or tRNS', async (_t, { root, jobId, stage }) => {
  for (const image of [images.narrow, images.short, images.wide, images.tall]) {
    await assert.rejects(stage([image.src], { policy: firstFrameImagePolicy }), /宽高/);
    await absent(join(root, jobId));
  }
  assert.equal(images.rgba.bytes[25], 6); assert.equal(images.grayAlpha.bytes[25], 4);
  for (const image of [images.rgba, images.grayAlpha, images.rgbTrns, images.grayTrns, images.paletteTrns]) {
    await assert.rejects(stage([image.src], { policy: firstFrameImagePolicy }), /alpha|tRNS/);
    await absent(join(root, jobId));
  }
});

scenario('dequeue reapplies first-frame, group and actual geometry rules to persisted summaries', async (_t, { root, jobId, stage, read }) => {
  const small = await stage();
  await assert.rejects(read(small, { policy: firstFrameImagePolicy }), /宽高/);
  await assert.rejects(read(small, { policy: { maxTotalBytes: small[0].bytes - 1 } }), /整组/);
  await assert.rejects(read(small, { policy: { maxTotalPixels: 64 * 64 - 1 } }), /整组像素/);
  await assert.rejects(read([{ ...small[0], width: 65 }]), /实际尺寸/);
  await discardPrivateImages({ root, jobId });
  const alpha = await stage([images.rgbTrns.src]);
  await assert.rejects(read(alpha, { policy: firstFrameImagePolicy }), /tRNS/);
  assert.deepEqual(await fs.readdir(join(root, jobId)), ['0'], 'failed reads remove their decode snapshots only');
});

scenario('a corrupt later raster publishes no summary and removes all earlier inputs and decode stages', async (_t, { root, jobId, stage }) => {
  const truncated = uri(images.blue.bytes.subarray(0, 24));
  await assert.rejects(stage([images.red.src, truncated]), error => /解码|尺寸无效/.test(error.message) && !error.message.includes(root));
  await absent(join(root, jobId));
  assert.deepEqual(await fs.readdir(root), []);
});

scenario('reads reject tampering, missing files, MIME, hash, malformed summaries and directory substitutes', async (_t, { root, jobId, stage, read }) => {
  const summaries = await stage();
  for (const changed of [
    { ...summaries[0], sha256: '0'.repeat(64) }, { ...summaries[0], mime: 'image/jpeg' },
    { ...summaries[0], bytes: summaries[0].bytes + 1 },
  ]) await assert.rejects(read([changed]), /变化/);
  for (const malformed of [[], Array(17).fill(summaries[0]), [null], [{}], [{ ...summaries[0], sha256: 'bad' }],
    [{ ...summaries[0], width: NaN }], [{ ...summaries[0], bytes: -1 }], [{ ...summaries[0], height: 0 }]]) await assert.rejects(read(malformed));
  const file = join(root, jobId, '0'), changed = Buffer.from(images.red.bytes); changed[changed.length - 1] ^= 1;
  await fs.writeFile(file, changed);
  await assert.rejects(read(summaries), /变化/);
  await fs.unlink(file); await assert.rejects(read(summaries), /不存在|不可用/);
  await fs.mkdir(file); await assert.rejects(read(summaries), /变化/);
  assert.deepEqual(await fs.readdir(join(root, jobId)), ['0']);
});

scenario('a dequeue decode uses the hashed buffer even if the original input is replaced during decoding', async (t, { root, jobId, stage, read }) => {
  const summaries = await stage();
  let replaced = false;
  const restore = mockBuiltin(t, fs, 'open', async (original, path, ...args) => {
    if (basename(String(path)).startsWith('.decode-') && !replaced) {
      replaced = true;
      await fs.writeFile(join(root, jobId, '0'), images.blue.bytes);
    }
    return original(path, ...args);
  });
  try {
    const inputs = await read(summaries);
    assert.equal(replaced, true); assert.deepEqual(inputs[0].bytes, images.red.bytes);
    await assert.rejects(read(summaries), /变化/);
    assert.deepEqual(await fs.readdir(join(root, jobId)), ['0']);
  } finally { restore(); }
});

scenario('dequeue rejects a corrupt raster even when its stored byte count and hash match', async (_t, { root, jobId, stage, read }) => {
  const summaries = await stage(), truncated = images.red.bytes.subarray(0, 24);
  await fs.writeFile(join(root, jobId, '0'), truncated);
  await assert.rejects(read([{ ...summaries[0], bytes: truncated.length, sha256: hash(truncated) }]), /解码|尺寸无效/);
  assert.deepEqual(await fs.readdir(join(root, jobId)), ['0']);
  assert.deepEqual(await fs.readFile(join(root, jobId, '0')), truncated, 'read failure does not own the original input');
});

scenario('cancelled dequeue drains a real decoder and removes only its own temporary snapshot', async (t, { root, jobId, stage, read }) => {
  const summaries = await stage(), controller = new AbortController(); let started = false;
  const restore = mockBuiltin(t, childProcess, 'spawn', (original, command, ...args) => {
    const child = original(command, ...args);
    if (command === 'ffmpeg') { started = true; controller.abort(); }
    return child;
  });
  try {
    await assert.rejects(read(summaries, { signal: controller.signal }), error => error.name === 'AbortError');
    assert.equal(started, true);
    assert.deepEqual(await fs.readdir(join(root, jobId)), ['0']);
    assert.deepEqual(await fs.readFile(join(root, jobId, '0')), images.red.bytes);
  } finally { restore(); }
  assert.deepEqual((await read(summaries))[0].bytes, images.red.bytes);
});

scenario('caller abort rejects before IO and interrupts a real decoder without retaining staged inputs', async (t, { root, jobId, stage }) => {
  const controller = new AbortController(); controller.abort(new Error('caller-private-secret'));
  await assert.rejects(stage(undefined, { signal: controller.signal }), error => error.name === 'AbortError' && !error.message.includes('private-secret'));
  await absent(root);
  const active = new AbortController(); let started = false;
  const restore = mockBuiltin(t, childProcess, 'spawn', (original, command, ...args) => {
    const child = original(command, ...args);
    if (command === 'ffmpeg') { started = true; active.abort(new Error('decoder-private-secret')); }
    return child;
  });
  try {
    await assert.rejects(stage(undefined, { signal: active.signal }), error => error.name === 'AbortError' && !error.message.includes('private-secret'));
    assert.equal(started, true); await absent(join(root, jobId));
  } finally { restore(); }
});

scenario('one shared deadline covers the whole admission group and the whole dequeue group without sleeps', async (t, { root, jobId, stage, read }) => {
  for (const mode of ['stage', 'read']) {
    const summaries = mode === 'read' ? await stage([images.red.src, images.blue.src]) : null;
    const timers = []; let decodeSnapshots = 0, expiredAfterFirst = false;
    const timeoutMock = t.mock.method(AbortSignal, 'timeout', timeoutMs => {
      assert.equal(timeoutMs, 30000);
      const timer = new AbortController(); timers.push(timer); return timer.signal;
    });
    const restore = mockBuiltin(t, fs, 'open', async (original, path, ...args) => {
      const name = basename(String(path));
      if (name.startsWith('.decode-') && (args[0] & constants.O_WRONLY)) decodeSnapshots++;
      if (name === '1') {
        assert.equal(decodeSnapshots, 1, 'the first raster has really completed probe/decode');
        expiredAfterFirst = true; timers[0].abort();
      }
      return original(path, ...args);
    });
    try {
      await assert.rejects(mode === 'stage' ? stage([images.red.src, images.blue.src]) : read(summaries), error => error.name === 'TimeoutError');
      assert.equal(expiredAfterFirst, true); assert.equal(timers.length, 1);
      if (mode === 'stage') await absent(join(root, jobId));
      else assert.deepEqual((await fs.readdir(join(root, jobId))).sort(), ['0', '1']);
    } finally { restore(); timeoutMock.mock.restore(); }
    await discardPrivateImages({ root, jobId });
  }
});

scenario('a real short deadline stops actual admission work and removes its partial group', async (_t, { root, jobId, stage }) => {
  await assert.rejects(stage(Array(16).fill(images.red.src), { policy: { timeoutMs: 1 } }), error => error.name === 'TimeoutError');
  await absent(join(root, jobId));
});

scenario('job collisions, root file substitutes and traversal are rejected without changing existing files', async (_t, { directory, root, jobId, stage, read }) => {
  const summaries = await stage();
  await assert.rejects(stage([images.blue.src]), /已存在/);
  assert.deepEqual((await read(summaries))[0].bytes, images.red.bytes);
  await discardPrivateImages({ root, jobId });
  await fs.writeFile(join(root, jobId), 'legacy-owned-input');
  await assert.rejects(stage(), /已存在/);
  assert.equal(await fs.readFile(join(root, jobId), 'utf8'), 'legacy-owned-input');
  for (const badId of ['../escape', '..', '', `${jobId}/0`, 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', ` ${jobId}`, `${jobId}\0`]) {
    await assert.rejects(stagePrivateImages({ root, jobId: badId, sources: [images.red.src] }));
    await assert.rejects(discardPrivateImages({ root, jobId: badId }));
  }
  for (const badRoot of ['relative/inputs', join(directory, 'unused', '..', 'escape') + '/..', null]) {
    await assert.rejects(stagePrivateImages({ root: badRoot, jobId: randomUUID(), sources: [images.red.src] }));
  }
  const fileRoot = join(directory, 'private-root-file'); await fs.writeFile(fileRoot, 'keep');
  await assert.rejects(stagePrivateImages({ root: fileRoot, jobId: randomUUID(), sources: [images.red.src] }));
  assert.equal(await fs.readFile(fileRoot, 'utf8'), 'keep');
  await absent(join(directory, 'escape'));
});

scenario('discard and recovery clean legacy files, orphan groups and decode snapshots while preserving unknown content', async (_t, { root, jobId, stage }) => {
  await discardPrivateImages({ root, jobId }); await absent(root);
  await recoverPrivateImages({ root });
  assert.equal((await fs.lstat(root)).isDirectory(), true);
  assert.deepEqual(await fs.readdir(root), []);
  await discardPrivateImages({ root, jobId });
  await stage();
  const legacy = randomUUID(), orphan = randomUUID(), decode = `.decode-${randomUUID()}`;
  await fs.writeFile(join(root, legacy), images.red.bytes);
  await fs.mkdir(join(root, orphan)); await fs.writeFile(join(root, orphan, '0'), images.blue.bytes);
  await fs.writeFile(join(root, orphan, decode), images.red.bytes);
  await fs.writeFile(join(root, 'unrelated-note.txt'), 'keep');
  const unrelated = join(root, 'unrelated-directory'); await fs.mkdir(unrelated); await fs.writeFile(join(unrelated, '0'), 'keep');
  await recoverPrivateImages({ root });
  assert.deepEqual((await fs.readdir(root)).sort(), ['unrelated-directory', 'unrelated-note.txt']);
  await discardPrivateImages({ root, jobId }); await recoverPrivateImages({ root });
  assert.equal(await fs.readFile(join(unrelated, '0'), 'utf8'), 'keep');
  const guarded = randomUUID(); await fs.mkdir(join(root, guarded));
  await fs.writeFile(join(root, guarded, '0'), images.red.bytes);
  await fs.writeFile(join(root, guarded, 'notes.txt'), 'keep');
  await fs.mkdir(join(root, guarded, '1')); await fs.writeFile(join(root, guarded, '1', 'marker'), 'keep');
  await discardPrivateImages({ root, jobId: guarded });
  await absent(join(root, guarded, '0'));
  assert.equal(await fs.readFile(join(root, guarded, 'notes.txt'), 'utf8'), 'keep');
  assert.equal(await fs.readFile(join(root, guarded, '1', 'marker'), 'utf8'), 'keep');
});

scenario('symlink and junction boundaries reject admission/read and never remove outside content', async (t, { directory, root, jobId, stage, read }) => {
  const outside = join(directory, 'outside'), alias = join(directory, 'alias');
  await fs.mkdir(outside); await fs.writeFile(join(outside, 'marker'), 'keep');
  try { await fs.symlink(outside, alias, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(error.code)) { t.skip(`directory links unavailable: ${error.code}`); return; }
    throw error;
  }
  await assert.rejects(stagePrivateImages({ root: alias, jobId, sources: [images.red.src] }), /链接/);
  await assert.rejects(stagePrivateImages({ root: join(alias, 'inputs'), jobId, sources: [images.red.src] }), /链接/);
  await assert.rejects(recoverPrivateImages({ root: alias }), /链接/);
  await assert.rejects(recoverPrivateImages({ root: join(alias, 'inputs') }), /链接/);
  await absent(join(outside, 'inputs'));
  const summaries = await stage(); await discardPrivateImages({ root, jobId });
  await fs.symlink(outside, join(root, jobId), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(stage(), /已存在/);
  await assert.rejects(read(summaries), /链接/);
  await discardPrivateImages({ root, jobId }); await recoverPrivateImages({ root });
  assert.equal((await fs.lstat(join(root, jobId))).isSymbolicLink(), true);
  assert.equal(await fs.readFile(join(outside, 'marker'), 'utf8'), 'keep');
});

scenario('input file symlinks cannot stand in for private snapshots', async (t, { directory, root, jobId, stage, read }) => {
  const summaries = await stage(), input = join(root, jobId, '0'), outside = join(directory, 'outside.png');
  await fs.writeFile(outside, images.red.bytes); await fs.unlink(input);
  try { await fs.symlink(outside, input, 'file'); }
  catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(error.code)) { t.skip(`file symlinks unavailable: ${error.code}`); return; }
    throw error;
  }
  await assert.rejects(read(summaries), /变化/);
  await discardPrivateImages({ root, jobId });
  assert.deepEqual(await fs.readFile(outside), images.red.bytes);
  assert.equal((await fs.lstat(input)).isSymbolicLink(), true);
});

scenario('input hardlinks cannot stand in for private snapshots and deletion preserves the other link', async (_t, { directory, root, jobId, stage, read }) => {
  const summaries = await stage(), input = join(root, jobId, '0'), outside = join(directory, 'outside.png');
  await fs.writeFile(outside, images.red.bytes); await fs.unlink(input); await fs.link(outside, input);
  await assert.rejects(read(summaries), /变化/);
  await discardPrivateImages({ root, jobId });
  await absent(join(root, jobId)); assert.deepEqual(await fs.readFile(outside), images.red.bytes);
});

scenario('invalid policy and unreadable or undecodable input errors contain no source data or private paths', async (_t, { directory, stage, read }) => {
  for (const policy of [{ maxCount: 17 }, { timeoutMs: 0 }, { timeoutMs: Infinity }, { maxBytes: -1 },
    { maxTotalPixels: NaN }, { minWidth: 500, maxWidth: 400 }, { noPngAlpha: 'yes' }]) await assert.rejects(stage(undefined, { policy }));
  const secretRoot = join(directory, 'private-secret-directory');
  await assert.rejects(stagePrivateImages({ root: secretRoot, jobId: randomUUID(), sources: [uri(images.red.bytes.subarray(0, 24))] }),
    error => !error.message.includes('private-secret') && !error.message.includes('data:'));
  await assert.rejects(read([{ mime: 'image/png', bytes: 1, sha256: '0'.repeat(64), width: 1, height: 1 }]),
    error => !error.message.includes(directory));
});
