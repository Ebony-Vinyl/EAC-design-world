import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fsPromises, { copyFile, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { probeMedia, renderTimeline, runMediaProcess } from '../src/media/index.mjs';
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
    '-i', 'testsrc2=s=160x90:r=12:d=1', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', source]);
  assert.equal((await probeMedia(source)).hasAudio, true);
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
const timeline = (path, options = {}) => renderTimeline({ project: timelineProject(), outputPath: path, ...options });

function timelineProject(input = source, role = 'video') {
  const clip = { path: input, kind: role === 'audio' ? 'audio' : 'video', duration: 0.25 };
  const project = { width: 96, height: 64, fps: 12, clips: [clip] };
  if (role === 'musicPath' || role === 'voicePath') {
    project.clips = [{ ...clip, path: source }];
    project[role] = input;
  }
  if (role === 'batched') project.clips = Array.from({ length: 11 }, (_, index) => ({ ...clip, id: `clip-${index}` }));
  return project;
}

async function assertSourceAliasRejected(t, input, alias,
  operation = () => review(alias, { path: input }), message = 'Review sheet must not replace source media.') {
  assert.notEqual(input, alias);
  const [inputStat, aliasStat] = await Promise.all([input, alias].map(path => stat(path, { bigint: true })));
  assert.equal(inputStat.dev, aliasStat.dev);
  assert.equal(inputStat.ino, aliasStat.ino, 'fixture paths identify the same physical file');
  const bytes = await readFile(input);
  const entries = await readdir(dirname(input));
  const children = observe(t, () => true);
  const error = await operation().then(() => null, error => error);
  assert.ok((await readFile(input)).equals(bytes), 'the physical source bytes must be preserved');
  assert.ok((await readFile(alias)).equals(bytes), 'the existing alias must still identify the original media');
  assert.deepEqual(await readdir(dirname(input)), entries, 'no staging directory or renamed source survives');
  assert.equal(error?.message, message);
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

for (const aliasType of ['case', 'junction', 'hardlink']) {
  for (const role of ['video', 'audio', 'musicPath', 'voicePath', ...(aliasType === 'junction' ? ['batched'] : [])]) {
    test(`timeline B22 rejects a real ${aliasType} alias of its ${role} input before media work`,
      { skip: aliasType === 'case' && process.platform !== 'win32' }, async t => {
        const parent = dirname(await output(t, 'unused.mp4'));
        const media = join(parent, 'media');
        await mkdir(media);
        const input = join(media, 'source.mp4');
        await copyFile(source, input);
        let alias = join(media, 'SOURCE.mp4');
        if (aliasType === 'case') {
          try { await stat(alias); } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            t.skip('The Windows fixture directory is case-sensitive');
            return;
          }
        } else if (aliasType === 'junction') {
          const directoryAlias = join(parent, 'alias');
          await symlink(media, directoryAlias, process.platform === 'win32' ? 'junction' : 'dir');
          alias = join(directoryAlias, 'source.mp4');
        } else {
          alias = join(media, 'linked.mp4');
          await link(input, alias);
        }
        await assertSourceAliasRejected(t, input, alias,
          () => timeline(alias, { project: timelineProject(input, role) }), 'Output must differ from every input path');
      });
  }
}

test('timeline B22 publishes over a different inode with identical source bytes', async t => {
  const path = await output(t, 'old-target.mp4');
  await copyFile(source, path);
  assert.notEqual((await stat(source, { bigint: true })).ino, (await stat(path, { bigint: true })).ino);
  const bytes = await readFile(source);
  const children = observe(t, isFfmpeg);
  const result = await timeline(path);
  assert.equal(result.path, path);
  assert.equal(result.hasVideo, true);
  assert.equal(result.hasAudio, true);
  await runMediaProcess('ffmpeg', ['-v', 'error', '-xerror', '-i', path, '-f', 'null', '-']);
  assert.notEqual(children[0].child.spawnargs.at(-1), path, 'timeline encoder still writes only to staging');
  assert.ok(!(await readFile(path)).equals(bytes), 'the unrelated old target is replaced');
  assert.ok((await readFile(source)).equals(bytes));
  assert.deepEqual(await readdir(dirname(path)), ['old-target.mp4']);
});

test('timeline B22 creates a different entry through a directory alias with absent parents', async t => {
  const parent = dirname(await output(t, 'unused.mp4'));
  const media = join(parent, 'media');
  const alias = join(parent, 'alias');
  await mkdir(media);
  await symlink(media, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const input = join(media, 'source.mp4');
  await copyFile(source, input);
  const bytes = await readFile(input);
  const path = join(alias, 'new', 'out.mp4');
  const result = await timeline(path, { project: timelineProject(input) });
  assert.equal(result.path, path);
  assert.equal((await probeMedia(path)).hasVideo, true);
  assert.ok((await readFile(input)).equals(bytes));
  assert.notEqual((await stat(input, { bigint: true })).ino, (await stat(path, { bigint: true })).ino);
  assert.deepEqual((await readdir(media)).sort(), ['new', 'source.mp4']);
  assert.deepEqual(await readdir(dirname(path)), ['out.mp4']);
});

for (const [name, operation] of [['review', review], ['timeline', timeline]]) {
  test(`${name} B22 preserves cancellation during physical identity checks`, async t => {
    const path = await output(t, name === 'review' ? 'cancel.jpg' : 'cancel.mp4');
    await writeFile(path, original);
    const controller = new AbortController();
    const nativeStat = fsPromises.stat;
    let checked = false;
    t.mock.method(fsPromises, 'stat', async (...args) => {
      const value = await nativeStat(...args);
      if (args[0] === source) { checked = true; controller.abort(); }
      return value;
    });
    const children = observe(t, () => true);
    await assert.rejects(operation(path, { signal: controller.signal }), { name: 'AbortError' });
    assert.equal(checked, true);
    assert.equal(children.length, 0);
    await assertPreserved(path);
  });

  test(`${name} B22 propagates physical identity errors other than ENOENT before media work`, async t => {
    const path = await output(t, name === 'review' ? 'denied.jpg' : 'denied.mp4');
    await writeFile(path, original);
    const denied = Object.assign(new Error('physical identity denied'), { code: 'EACCES' });
    const nativeStat = fsPromises.stat;
    t.mock.method(fsPromises, 'stat', (...args) => args[0] === path ? Promise.reject(denied) : nativeStat(...args));
    const children = observe(t, () => true);
    await assert.rejects(operation(path), error => error === denied);
    assert.equal(children.length, 0);
    await assertPreserved(path);
  });
}

test('review, template and timeline pre-cancellation create no work and preserve existing targets', async t => {
  const children = observe(t, () => true);
  const signal = AbortSignal.abort();
  for (const [name, operation] of [['review.jpg', review], ['template.mp4', template], ['timeline.mp4', timeline]]) {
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

test('custom templates render through aliased directories', { timeout: 30000 }, async t => {
  const path = await output(t, 'aliased.mp4');
  const alias = join(dirname(path), 'template-link');
  await symlink(directory, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const report = await template(path, { htmlPath: join(alias, basename(htmlPath)) });
  assert.equal(report.qa.ok, true);
  assert.equal(report.productionReady, true);
  assert.deepEqual(report.missingAssets, []);
  assert.equal((await probeMedia(path)).hasVideo, true);
});

test('missing template roots leave no staged output', async t => {
  const path = await output(t, 'missing.mp4');
  await assert.rejects(template(path, { htmlPath: join(dirname(path), 'missing/film.html') }), { code: 'ENOENT' });
  assert.deepEqual(await readdir(dirname(path)), []);
});

test('aliased template roots still reject asset links outside their physical root', { timeout: 30000 }, async t => {
  const path = await output(t, 'contained.mp4');
  const root = join(dirname(path), 'template');
  const outside = join(dirname(path), 'outside');
  const alias = join(dirname(path), 'template-link');
  await mkdir(root);
  await mkdir(outside);
  await writeFile(join(outside, 'private.txt'), 'must not be served');
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  await symlink(root, alias, type);
  await symlink(outside, join(root, 'escape'), type);
  await writeFile(join(root, 'film.html'), `<!doctype html><body style="background:#185b80"><script>
    window.__ready = true;
    window.__seek = async () => {
      const response = await fetch('/escape/private.txt');
      if (response.status !== 404) throw new Error('Escaping template asset was served');
    };
  </script>`);
  const report = await template(path, { htmlPath: join(alias, 'film.html') });
  assert.equal(report.qa.ok, true);
  assert.equal(report.productionReady, false);
  assert.equal(report.missingAssets.length, 1);
  assert.ok(report.missingAssets[0].endsWith('/escape/private.txt'));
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

test('Windows cancellation terminates launcher descendants holding inherited pipes', { skip: process.platform !== 'win32', timeout: 15000 }, async t => {
  const controller = new AbortController();
  const command = process.env.ComSpec || 'cmd.exe';
  const children = observe(t, child => child.spawnfile === command);
  const launcher = await output(t, 'launcher.cmd');
  await writeFile(launcher, `@"${process.execPath}" -e "console.log('descendant:'+process.pid);setInterval(()=>{},1000)"\r\n`);
  let descendant;
  let started;
  let stdout = '';
  const cleanDescendant = () => {
    if (descendant) { try { process.kill(descendant, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; } }
  };
  const safety = setTimeout(() => { controller.abort(); cleanDescendant(); }, 6000);
  try {
    await assert.rejects(runMediaProcess(command, ['/d', '/c', launcher], {
      signal: controller.signal, onStdout: chunk => {
        stdout += chunk;
        const match = /descendant:(\d+)/.exec(stdout);
        if (match && !descendant) {
          descendant = Number(match[1]);
          process.kill(descendant, 0);
          started = performance.now();
          controller.abort();
        }
      },
    }), { name: 'AbortError' });
    assert.ok(descendant, 'a real launcher descendant started before abort');
    assert.ok(performance.now() - started < 5000, 'cancellation must not wait for inherited pipes');
    assertClosed(children);
    assert.throws(() => process.kill(descendant, 0), { code: 'ESRCH' });
    descendant = undefined;
  } finally { clearTimeout(safety); controller.abort(); cleanDescendant(); }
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
