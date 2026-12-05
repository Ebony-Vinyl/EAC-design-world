import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { copyFile, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { probeMedia, runMediaProcess } from '../src/media/index.mjs';
import { createReviewSheet } from '../src/media/review.mjs';
import { renderTemplate } from '../src/render-template.mjs';

let directory, source, htmlPath;
const original = Buffer.from('keep the previously published media');
const isFfmpeg = child => /ffmpeg(?:\.exe)?$/i.test(child.spawnfile);
const isTemplateEncoder = child => isFfmpeg(child) && child.spawnargs.at(-1).endsWith('render.mp4');
const isReviewEncoder = child => isFfmpeg(child) && child.spawnargs.includes('-frames:v');

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'eac-publication-'));
  source = join(directory, "source 中文 'quoted'.mp4");
  htmlPath = join(directory, 'short-film.html');
  await runMediaProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi',
    '-i', 'testsrc2=s=160x90:r=12:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source]);
  await writeFile(htmlPath, `<!doctype html><html><body style="margin:0;background:#185b80">
    <div id="box" style="width:200px;height:200px;background:#f29d38"></div><script>
    window.__ready=true; window.__seek=t=>{document.getElementById('box').style.transform='translateX('+(50+t*100)+'px)'};
    </script></body></html>`);
});
after(async () => {
  if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function output(t, name) {
  const parent = await mkdtemp(join(directory, 'case-'));
  const path = join(parent, name);
  t.after(() => rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return path;
}

function observe(t, predicate, onSpawn) {
  const children = [];
  const spawn = childProcess.spawn;
  t.mock.method(childProcess, 'spawn', (...args) => {
    const child = spawn(...args);
    if (predicate(child)) {
      const entry = { child, closed: false };
      children.push(entry);
      child.once('close', () => { entry.closed = true; });
      onSpawn?.(child);
    }
    return child;
  });
  syncBuiltinESMExports();
  t.after(async () => {
    await Promise.all(children.filter(entry => !entry.closed).map(({ child }) => new Promise(done => {
      child.once('close', done);
      child.kill('SIGKILL');
    })));
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return children;
}

function assertClosed(children) {
  assert.ok(children.length, 'the requested OS process actually started');
  for (const { child, closed } of children) {
    assert.equal(closed, true, 'operation settled before its process closed');
    assert.throws(() => process.kill(child.pid, 0), { code: 'ESRCH' });
  }
}

async function assertPreserved(path) {
  assert.deepEqual(await readFile(path), original);
  assert.deepEqual(await readdir(dirname(path)), [basename(path)], 'no temporary output or report survives');
}

const review = (path, options = {}) => createReviewSheet({ path: source, outputPath: path, duration: 1, ...options });
const template = (path, options = {}) => renderTemplate({
  templateId: 'motion-promo-film', htmlPath, outputPath: path, duration: 0.5, fps: 6, scale: 0.2, ...options,
});

async function assertSourceAliasRejected(t, input, alias) {
  assert.notEqual(input, alias);
  const [inputStat, aliasStat] = await Promise.all([input, alias].map(path => stat(path, { bigint: true })));
  assert.equal(inputStat.dev, aliasStat.dev);
  assert.equal(inputStat.ino, aliasStat.ino, 'fixture paths identify the same physical file');
  const bytes = await readFile(input);
  const entries = await readdir(dirname(input));
  const children = observe(t, () => true);
  const error = await review(alias, { path: input }).then(() => null, error => error);
  assert.ok((await readFile(input)).equals(bytes), 'the physical source bytes must be preserved');
  assert.ok((await readFile(alias)).equals(bytes), 'the existing alias must still identify the original media');
  assert.deepEqual(await readdir(dirname(input)), entries, 'no staging directory or renamed source survives');
  assert.equal(error?.message, 'Review sheet must not replace source media.');
  assert.equal(children.length, 0, 'source aliases reject before encoding or probing');
}

// Keep process failure/timeout fixtures deterministic without a platform-specific fake ffmpeg.
function replaceEncoder(t, predicate, script) {
  const spawn = childProcess.spawn;
  t.mock.method(childProcess, 'spawn', (command, args, options) => {
    if (command === 'ffmpeg' && predicate(args)) return spawn(process.execPath, ['-e', script, args.at(-1)], options);
    return spawn(command, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
}

test('review sheet publishes a real decodable image with its existing result shape', async t => {
  const path = await output(t, "审片 'quoted'.jpg");
  await writeFile(path, original);
  const encoders = observe(t, isReviewEncoder);
  assert.deepEqual(await review(path), { path, sampleCount: 12, columns: 4, rows: 3, duration: 1, reviewRequired: true });
  const metadata = await probeMedia(path);
  assert.equal(metadata.hasVideo, true);
  assert.equal(metadata.width, 1940);
  assert.equal(metadata.height, 826);
  await runMediaProcess('ffmpeg', ['-v', 'error', '-xerror', '-i', path, '-frames:v', '1', '-f', 'null', '-']);
  assert.notEqual(encoders[0].child.spawnargs.at(-1), path, 'encoder writes only to staging');
  assert.deepEqual(await readdir(dirname(path)), [basename(path)]);
});

test('review missing input rejects and preserves the old target', async t => {
  const path = await output(t, 'missing.jpg');
  await writeFile(path, original);
  await assert.rejects(review(path, { path: join(directory, 'absent.mp4') }), /成片抽帧失败.*(?:absent|No such file)/s);
  await assertPreserved(path);
});

test('review zero-output encodes reject instead of returning success for an old or absent target', async t => {
  replaceEncoder(t, args => args.includes('-frames:v'), '');
  for (const exists of [true, false]) {
    const path = await output(t, 'no-frame.jpg');
    if (exists) await writeFile(path, original);
    await assert.rejects(review(path));
    if (exists) await assertPreserved(path);
    else assert.deepEqual(await readdir(dirname(path)), []);
  }
});

test('review rejects successful encoders that leave corrupt media', async t => {
  const path = await output(t, 'corrupt.jpg');
  await writeFile(path, original);
  replaceEncoder(t, args => args.includes('-frames:v'),
    "require('node:fs').writeFileSync(process.argv[1], 'not an image')");
  await assert.rejects(review(path));
  await assertPreserved(path);
});

test('review validates duration and source/output paths before starting a process', async t => {
  const children = observe(t, () => true);
  const path = await output(t, 'invalid.jpg');
  for (const duration of [0, -1, 3601, NaN, Infinity, '1']) {
    await assert.rejects(review(path, { duration }), /valid duration/);
  }
  await assert.rejects(review(source), /must not replace source/);
  for (const options of [{ path: undefined }, { outputPath: undefined }, { path: 'bad\0path' }, { outputPath: 'bad\0path' }]) {
    await assert.rejects(review(path, options), TypeError);
  }
  assert.equal(children.length, 0);
  assert.deepEqual(await readdir(dirname(path)), []);
});

test('review rejects a real Windows case alias without replacing source bytes', { skip: process.platform !== 'win32' }, async t => {
  const input = await output(t, 'source.mp4');
  await copyFile(source, input);
  const alias = join(dirname(input), 'SOURCE.mp4');
  try { await stat(alias); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    t.skip('The Windows fixture directory is case-sensitive');
    return;
  }
  await assertSourceAliasRejected(t, input, alias);
});

test('review rejects a real directory junction/symlink alias without replacing source bytes', async t => {
  const parent = dirname(await output(t, 'source.mp4'));
  const media = join(parent, 'media');
  const alias = join(parent, 'alias');
  await mkdir(media);
  const input = join(media, 'source.mp4');
  await copyFile(source, input);
  await symlink(media, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assertSourceAliasRejected(t, input, join(alias, 'source.mp4'));
});

test('review rejects a real hardlink alias without replacing either directory entry', async t => {
  const input = await output(t, 'source.mp4');
  const alias = join(dirname(input), 'linked.mp4');
  await copyFile(source, input);
  await link(input, alias);
  await assertSourceAliasRejected(t, input, alias);
});

test('review still creates a new output in a previously absent parent directory', async t => {
  const path = join(dirname(await output(t, 'unused.jpg')), 'new', 'sheet.jpg');
  const bytes = await readFile(source);
  const result = await review(path);
  assert.equal(result.path, path);
  assert.equal((await probeMedia(path)).hasVideo, true);
  assert.ok((await readFile(source)).equals(bytes));
  assert.deepEqual(await readdir(dirname(path)), ['sheet.jpg']);
});

test('review and template pre-cancellation create no work and preserve existing targets', async t => {
  const children = observe(t, () => true);
  const signal = AbortSignal.abort();
  for (const [name, operation] of [['review.jpg', review], ['template.mp4', template]]) {
    const path = await output(t, name);
    await writeFile(path, original);
    await assert.rejects(operation(path, { signal }), { name: 'AbortError' });
    await assertPreserved(path);
    const absent = join(dirname(path), 'absent', name);
    await assert.rejects(operation(absent, { signal }), { name: 'AbortError' });
    await assert.rejects(stat(dirname(absent)), { code: 'ENOENT' });
  }
  assert.equal(children.length, 0);
});

test('review active cancellation waits for the encoder to close and cleans staging', async t => {
  const path = await output(t, 'cancel.jpg');
  await writeFile(path, original);
  const controller = new AbortController();
  const children = observe(t, isReviewEncoder, child => child.once('spawn', () => controller.abort()));
  await assert.rejects(review(path, { signal: controller.signal }), { name: 'AbortError' });
  assertClosed(children);
  await assertPreserved(path);
});

test('review cancellation after encoding preserves the target before validation/publication', async t => {
  const path = await output(t, 'late-cancel.jpg');
  await writeFile(path, original);
  const controller = new AbortController();
  const children = observe(t, isReviewEncoder, child => child.once('close', () => controller.abort()));
  await assert.rejects(review(path, { signal: controller.signal }), { name: 'AbortError' });
  assertClosed(children);
  await assertPreserved(path);
});

test('review cancellation during validation preserves the target and closes ffprobe', async t => {
  const path = await output(t, 'probe-cancel.jpg');
  await writeFile(path, original);
  const controller = new AbortController();
  const children = observe(t, child => /ffprobe(?:\.exe)?$/i.test(child.spawnfile),
    child => child.once('spawn', () => controller.abort()));
  await assert.rejects(review(path, { signal: controller.signal }), { name: 'AbortError' });
  assertClosed(children);
  await assertPreserved(path);
});

test('review retains its two-minute encoder bound and waits for timeout close', async t => {
  const path = await output(t, 'timeout.jpg');
  await writeFile(path, original);
  replaceEncoder(t, args => args.includes('-frames:v'),
    "require('node:fs').writeFileSync(process.argv[1], 'partial image'); setInterval(()=>{},1000)");
  const setTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => setTimeout(callback, ms === 120_000 ? 500 : ms, ...args));
  const children = observe(t, child => child.spawnfile === process.execPath);
  const controller = new AbortController();
  const safety = setTimeout(() => controller.abort(), 5000);
  try {
    await assert.rejects(review(path, { signal: controller.signal }), /成片抽帧失败.*timed out after 120000ms/s);
    assertClosed(children);
    await assertPreserved(path);
  } finally { clearTimeout(safety); controller.abort(); }
});

test('short custom template encodes and passes QA without optional vendor assets', { timeout: 30000 }, async t => {
  const path = await output(t, 'short.mp4');
  await writeFile(path, original);
  const encoders = observe(t, isTemplateEncoder);
  const report = await template(path);
  assert.equal(report.path, path);
  assert.equal(report.duration, 0.5);
  assert.equal(report.fps, 6);
  assert.equal(report.deterministic, true);
  assert.equal(report.productionReady, true);
  assert.equal(report.qa.ok, true);
  assert.equal(report.qa.path, path);
  assert.deepEqual(report.missingAssets, []);
  assert.equal((await probeMedia(path)).hasVideo, true);
  assert.equal(encoders.length, 1);
  assert.deepEqual(encoders[0].child.spawnargs.slice(1, 5), ['-hide_banner', '-loglevel', 'error', '-y']);
  assert.deepEqual((await readdir(dirname(path))).sort(), ['short.mp4', 'template-report.json']);
});

test('template real encoding failure keeps error context, old target and no frames', { timeout: 30000 }, async t => {
  const path = await output(t, 'failed.mp4');
  await writeFile(path, original);
  await assert.rejects(template(path, { audioPath: join(directory, 'missing-audio.wav') }),
    /Template encoding failed:.*missing-audio/s);
  await assertPreserved(path);
});

test('template QA rejects a real truncated encode before publishing', { timeout: 30000 }, async t => {
  const path = await output(t, 'qa-failure.mp4');
  await writeFile(path, original);
  const spawn = childProcess.spawn;
  t.mock.method(childProcess, 'spawn', (command, args, options) => {
    if (command === 'ffmpeg' && args.at(-1).endsWith('render.mp4')) {
      args = [...args];
      args[args.indexOf('-t') + 1] = '0.01';
    }
    return spawn(command, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  await assert.rejects(template(path, { duration: 1 }), /质检失败.*Duration/s);
  await assertPreserved(path);
});

test('template cancellation after encoding preserves the target before QA/publication', { timeout: 30000 }, async t => {
  const path = await output(t, 'late-cancel.mp4');
  await writeFile(path, original);
  const controller = new AbortController();
  const children = observe(t, isTemplateEncoder, child => child.once('close', () => controller.abort()));
  await assert.rejects(template(path, { signal: controller.signal }), { name: 'AbortError' });
  assertClosed(children);
  await assertPreserved(path);
});

test('template active encoding cancellation closes the child and preserves the target', { timeout: 30000 }, async t => {
  const path = await output(t, 'cancel-template.mp4');
  await writeFile(path, original);
  const controller = new AbortController();
  const children = observe(t, isTemplateEncoder, child => child.once('spawn', () => controller.abort()));
  await assert.rejects(template(path, { signal: controller.signal }), { name: 'AbortError' });
  assertClosed(children);
  await assertPreserved(path);
});

test('template uses an explicit ten-minute encoding bound and waits for timeout close', { timeout: 30000 }, async t => {
  const path = await output(t, 'timeout.mp4');
  await writeFile(path, original);
  replaceEncoder(t, args => args.at(-1).endsWith('render.mp4'),
    "require('node:fs').writeFileSync(process.argv[1], 'partial output'); console.log('ready'); setInterval(()=>{},1000)");
  const setTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => setTimeout(callback, ms === 600_000 ? 500 : ms, ...args));
  const children = observe(t, child => child.spawnfile === process.execPath && child.spawnargs.at(-1).endsWith('render.mp4'));
  const controller = new AbortController();
  const safety = setTimeout(() => controller.abort(), 8000);
  try {
    await assert.rejects(template(path, { signal: controller.signal }), /Template encoding failed:.*timed out after 600000ms/s);
    assertClosed(children);
    await assertPreserved(path);
  } finally { clearTimeout(safety); controller.abort(); }
});

test('shared runner times out an actual blocked child and settles only after close', async t => {
  let ready = false;
  const children = observe(t, child => child.spawnfile === process.execPath);
  await assert.rejects(runMediaProcess(process.execPath, ['-e', "console.log('ready');setInterval(()=>{},1000)"], {
    timeout: 1000, onStdout: chunk => { ready ||= chunk.includes('ready'); },
  }), /timed out after 1000ms/);
  assert.equal(ready, true, 'the controlled child was running before timeout');
  assertClosed(children);
});
