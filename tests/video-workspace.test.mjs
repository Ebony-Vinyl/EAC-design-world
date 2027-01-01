import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, copyFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { chromium } from 'playwright';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { browserLaunchOptions } from '../src/browser.mjs';
import { editTimelineClip, splitTimelineClip, timelineLanes } from '../ui/timeline-edit.mjs';

function fixture(path) {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=12:d=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path], { windowsHide: true });
  assert.equal(result.status, 0, result.stderr?.toString());
}

test('splitting clips preserves source continuity at speed and does not mutate earlier cuts', () => {
  const clips = [{ id: 'first', start: 2, duration: 3, sourceIn: 0.5, speed: 2, track: 1, kind: 'video', grading: { exposure: 0.3 } }];
  const result = splitTimelineClip(clips, 0, 3, 'second');
  assert.deepEqual(result.map(clip => [clip.start, clip.duration, clip.sourceIn]), [[2, 1, 0.5], [3, 2, 2.5]]);
  assert.equal(clips[0].duration, 3);
  assert.notEqual(result[1].grading, clips[0].grading);
  assert.equal(result[1].sourceIn + result[1].duration * result[1].speed, clips[0].sourceIn + clips[0].duration * clips[0].speed);
  assert.equal(splitTimelineClip([{ ...clips[0], kind: 'image', sourceIn: 0 }], 0, 3, 'image-right')[1].sourceIn, 0);
  for (const seconds of [NaN, Infinity, 1, 2, 5, 6]) assert.throws(() => splitTimelineClip(clips, 0, seconds, 'right'), /播放头/);
  assert.throws(() => splitTimelineClip(clips, 0, 3, 'first'), /唯一/);
});

test('timeline edits use free gaps, stop trims at neighbours and preserve independent tracks and legacy lanes', () => {
  const clips = [
    { id: 'left', start: 0, duration: 2, track: 0 },
    { id: 'edited', start: 3, duration: 1, sourceIn: 1, speed: 2, track: 0 },
    { id: 'right', start: 5, duration: 2, track: 0 },
    { id: 'other-track', start: 0, duration: 6, track: 1 },
  ];
  const before = structuredClone(clips);
  assert.equal(editTimelineClip(clips, 1, { start: 1 }).start, 2);
  assert.equal(editTimelineClip(clips, 1, { start: 4.5 }).start, 4);
  assert.equal(editTimelineClip(clips, 1, { start: 8 }).start, 8);
  assert.equal(editTimelineClip(clips, 1, { duration: 5 }).duration, 2);
  const head = editTimelineClip(clips, 1, { start: 0 }, 'trim-start');
  assert.deepEqual([head.start, head.duration, head.sourceIn], [2.5, 1.5, 0]);
  assert.equal(editTimelineClip(clips, 1, { track: 1 }).start, 6);
  assert.equal(editTimelineClip(clips, 1, { track: 2, start: 0 }).start, 0);
  assert.deepEqual(clips, before);
  const legacy = [{ start: 0, duration: 4 }, { start: 1, duration: 1 }, { start: 2, duration: 1 }];
  const lanes = timelineLanes(legacy);
  assert.equal(lanes.length, 2);
  assert.deepEqual(lanes[1].items.map(item => item.index), [1, 2]);
  for (const { items } of lanes) for (let i = 1; i < items.length; i++) {
    assert.ok(items[i - 1].clip.start + items[i - 1].clip.duration <= items[i].clip.start);
  }
  assert.deepEqual(legacy.map(clip => clip.start), [0, 1, 2]);
});

test('binary asset imports validate origin, names and data and keep owned files after publication', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-video-upload-'));
  const engine = await createEngine({ dataDir: directory });
  const app = await startServer({ engine, port: 0 });
  let passed = false;
  try {
    const path = join(directory, 'source.mp4'); fixture(path);
    const bytes = await readFile(path);
    const project = await engine.handle('project_create', { title: 'Upload boundaries', width: 160, height: 90, fps: 12 });
    const route = `/api/projects/${project.id}/assets/upload?name=`;
    const send = (name, body = bytes, headers = {}) => fetch(`${app.url}${route}${encodeURIComponent(name)}`, {
      method: 'POST', headers: { 'content-type': 'application/octet-stream', ...headers }, body,
    });
    assert.equal((await send('source.mp4', bytes, { origin: 'https://untrusted.invalid' })).status, 403);
    assert.equal((await send('source.mp4', bytes, { 'content-type': 'text/plain' })).status, 415);
    for (const name of ['../source.mp4', 'a\\b.mp4', 'CON.mp4', 'source.html', 'trailing.mp4.']) assert.equal((await send(name)).status, 400);
    assert.equal((await send('empty.mp4', Buffer.alloc(0))).status, 400);
    assert.equal((await send('invalid.mp4', Buffer.from('not a video'))).status, 400);
    await assert.rejects(engine.importUpload(project.id, 'large.mp4', (async function* () { yield { length: 512 * 1024 * 1024 + 1 }; })()), /512 MB/);
    await assert.rejects(engine.importUpload(project.id, 'interrupted.mp4', (async function* () { yield bytes.subarray(0, 100); throw new Error('upload interrupted'); })()), /upload interrupted/);
    const firstResponse = await send('同名素材.mp4'); assert.equal(firstResponse.status, 201);
    const first = await firstResponse.json();
    const secondResponse = await send('同名素材.mp4'); assert.equal(secondResponse.status, 201);
    const second = await secondResponse.json();
    assert.equal(first.assets.length, 1); assert.equal(second.assets.length, 2);
    assert.notEqual(second.assets[0].path, second.assets[1].path);
    for (const asset of second.assets) assert.deepEqual(await readFile(asset.path), bytes);
    assert.equal((await readdir(join(directory, 'uploads'))).length, 2, 'failed and interrupted uploads leave no staging directory');
    const served = await fetch(`${app.url}/api/files?path=${encodeURIComponent(second.assets[0].path)}`, { headers: { range: 'bytes=0-15' } });
    assert.equal(served.status, 206); assert.equal((await served.arrayBuffer()).byteLength, 16);
    const cut = await engine.handle('timeline_update', { projectId: project.id, revision: second.revision,
      clips: [{ id: 'video', assetId: second.assets[0].id, start: 0, duration: 1, sourceIn: 0 }] });
    await assert.rejects(engine.handle('job_submit', { projectId: project.id, type: 'render', params: { revision: cut.revision - 1 } }), /修订/);
    passed = true;
  } finally {
    await app.close(); await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    else console.error(`Retained failed upload fixture: ${directory}`);
  }
});

test('engine shutdown aborts and drains incomplete uploads before releasing its writer lock', { timeout: 10000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-video-upload-close-'));
  const engine = await createEngine({ dataDir: directory });
  try {
    const project = await engine.handle('project_create', { title: 'Interrupted upload' });
    const stream = new PassThrough();
    const upload = engine.importUpload(project.id, 'never-completed.mp4', stream);
    const rejection = assert.rejects(upload, /关闭|aborted|Premature close/i);
    stream.write(Buffer.from('partial upload'));
    await engine.close(); await rejection;
    assert.equal(engine.store.project(project.id).assets.length, 0);
    assert.deepEqual(await readdir(join(directory, 'uploads')), []);
    const reopened = await createEngine({ dataDir: directory }); await reopened.close();
  } finally { await engine.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('an explicitly requested render revision fails if edited while queued', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-video-queued-'));
  const gate = Promise.withResolvers(), entered = Promise.withResolvers();
  const engine = await createEngine({ dataDir: directory, transcribeMedia: async ({ signal }) => {
    entered.resolve(); await gate.promise; signal.throwIfAborted(); return { segments: [{ start: 0, end: 1, text: 'Queue test' }] };
  } });
  try {
    const path = join(directory, 'source.mp4'); fixture(path);
    const project = await engine.handle('project_create', { title: 'Queued revision', width: 160, height: 90, fps: 12 });
    const imported = await engine.handle('asset_import', { projectId: project.id, path });
    const cut = await engine.handle('timeline_update', { projectId: project.id, revision: imported.revision,
      clips: [{ assetId: imported.assets[0].id, start: 0, duration: 1, sourceIn: 0 }] });
    await engine.handle('job_submit', { projectId: project.id, type: 'transcribe', params: { assetId: imported.assets[0].id } });
    await entered.promise;
    const queued = await engine.handle('job_submit', { projectId: project.id, type: 'render', params: { revision: cut.revision } });
    assert.equal(queued.status, 'queued');
    await engine.handle('timeline_update', { projectId: project.id, revision: cut.revision, clips: [{ ...cut.clips[0], duration: 0.5 }] });
    gate.resolve();
    let job;
    const deadline = Date.now() + 15000;
    do {
      job = await engine.handle('job_status', { jobId: queued.id });
      if (!['queued', 'running'].includes(job.status)) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (Date.now() < deadline);
    assert.equal(job.status, 'failed'); assert.match(job.error, /排队期间时间线修订已变化/);
    assert.equal(engine.store.project(project.id).lastOutput, undefined);
  } finally { gate.resolve(); await engine.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('timeline prevents same-track collisions and scrubs actual media from its ruler and playhead', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-timeline-interaction-'));
  const engine = await createEngine({ dataDir: directory });
  const app = await startServer({ engine, port: 0 });
  let browser, page, passed = false;
  const observations = {};
  try {
    const path = join(directory, 'source.mp4'); fixture(path);
    const project = await engine.handle('project_create', { title: 'Timeline pointer checks', width: 160, height: 90, fps: 12 });
    const imported = await engine.handle('asset_import', { projectId: project.id, path });
    const seeded = await engine.handle('timeline_update', { projectId: project.id, revision: imported.revision, clips: [
      { id: 'first', assetId: imported.assets[0].id, start: 0, duration: 1.5, sourceIn: 0 },
      { id: 'second', assetId: imported.assets[0].id, start: 2, duration: 1.5, sourceIn: 1.5 },
    ] });
    browser = await chromium.launch(browserLaunchOptions(chromium));
    page = await browser.newPage({ viewport: { width: 1600, height: 1150 } });
    await page.goto(`${app.url}/?view=design&panel=video`);
    const start = page.getByRole('spinbutton', { name: '片段 2 开始 / 秒', exact: true });
    const duration = page.getByRole('spinbutton', { name: '片段 1 保留时长 / 秒', exact: true });
    await start.fill('0.5'); observations.numericStart = Number(await start.inputValue());
    await start.fill('2');
    await duration.fill('3'); observations.numericDuration = Number(await duration.inputValue());
    await duration.fill('1.5');
    const ruler = await page.locator('.timeline-ruler').boundingBox();
    const scale = Number(await page.locator('.timeline-ruler').getAttribute('data-duration'));
    await page.mouse.click(ruler.x + ruler.width * 0.875 / scale, ruler.y + ruler.height / 2);
    const seconds = page.getByRole('spinbutton', { name: '时间线播放头秒数', exact: true });
    observations.rulerClick = Number(await seconds.inputValue());
    await page.mouse.move(ruler.x + ruler.width * 0.875 / scale, ruler.y + ruler.height / 2);
    await page.mouse.down();
    await page.mouse.move(ruler.x + ruler.width * 2.625 / scale, ruler.y + ruler.height / 2, { steps: 8 });
    await page.mouse.up();
    observations.rulerDrag = Number(await seconds.inputValue());
    assert.equal(observations.numericStart, 1.5, 'numeric moves stop at the neighbouring clip');
    assert.equal(observations.numericDuration, 2, 'numeric trims stop at the following clip');
    assert.ok(Math.abs(observations.rulerClick - 0.875) <= 1 / 12, JSON.stringify(observations));
    assert.ok(Math.abs(observations.rulerDrag - 2.625) <= 1 / 12, JSON.stringify(observations));
    await page.waitForFunction(() => {
      const video = document.querySelector('.timeline-preview video');
      return video?.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - 2.125) < 0.1;
    });
    const pixels = () => page.locator('.timeline-preview video').evaluate(video => {
      const canvas = document.createElement('canvas'); canvas.width = 32; canvas.height = 18;
      const context = canvas.getContext('2d'); context.drawImage(video, 0, 0, 32, 18);
      return [...context.getImageData(0, 0, 32, 18).data];
    });
    const laterFrame = await pixels();
    const head = await page.locator('.timeline-playhead').boundingBox();
    await page.mouse.move(head.x + head.width / 2, head.y + 8);
    await page.mouse.down();
    await page.mouse.move(ruler.x + ruler.width * 0.4375 / scale, head.y + 8, { steps: 8 });
    await page.mouse.up();
    assert.ok(Math.abs(Number(await seconds.inputValue()) - 0.4375) <= 1 / 12, 'the visible playhead itself can be dragged');
    await page.waitForFunction(() => {
      const video = document.querySelector('.timeline-preview video');
      return video?.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - 0.4375) < 0.1;
    });
    assert.notDeepEqual(await pixels(), laterFrame, 'scrubbing changes the actual decoded picture');
    const slider = page.getByRole('slider', { name: '时间线播放头', exact: true });
    await slider.focus(); await page.keyboard.press('ArrowRight');
    assert.ok(Math.abs(Number(await seconds.inputValue()) - (0.4375 + 1 / 12)) < 0.002);
    await page.keyboard.press('End');
    assert.equal(Number(await seconds.inputValue()), 3.5);
    assert.equal(await page.getByText('当前时间没有画面', { exact: true }).count(), 0, 'the last frame remains visible at the end');
    await page.keyboard.press('Home');
    const track = await page.locator('.timeline-track > div').first().boundingBox();
    const block = await page.locator('.timeline-block').nth(1).boundingBox();
    await page.mouse.move(block.x + block.width / 2, block.y + block.height / 2);
    await page.mouse.down();
    await page.mouse.move(block.x + block.width / 2 - track.width * 0.5, block.y + block.height / 2, { steps: 8 });
    await page.mouse.up();
    assert.ok(Number(await start.inputValue()) >= 1.5, 'pointer moves cannot cover the preceding clip');
    await start.fill('2');
    const handle = await page.locator('.timeline-handle-end').first().boundingBox();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + track.width * 0.4, handle.y + handle.height / 2, { steps: 8 });
    await page.mouse.up();
    assert.equal(Number(await duration.inputValue()), 2, 'pointer trims stop at the following clip');
    await page.getByRole('button', { name: '保存编排', exact: true }).click();
    await page.waitForFunction(revision => [...document.querySelectorAll('[role=status]')].some(node => node.textContent === `已保存 · 修订 ${revision}`), seeded.revision + 1);
    const saved = await engine.handle('project_get', { projectId: project.id });
    assert.ok(saved.clips[0].start + saved.clips[0].duration <= saved.clips[1].start);
    passed = true;
  } finally {
    if (!passed) {
      const evidence = 'artifacts/architecture/video-workspace';
      await mkdir(evidence, { recursive: true });
      await writeFile(join(evidence, `interaction-failed-${Date.now()}.json`), JSON.stringify({ directory, observations }, null, 2));
      await page?.screenshot({ path: join(evidence, `interaction-failed-${Date.now()}.png`), fullPage: true }).catch(() => {});
      console.error(`Retained timeline interaction fixture: ${directory}`);
    }
    await browser?.close(); await app.close(); await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('timeline dragging changes layers and leaves adjustable gaps without changing source cuts', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-timeline-layers-'));
  const engine = await createEngine({ dataDir: directory });
  const app = await startServer({ engine, port: 0 });
  let browser, page, passed = false;
  try {
    const path = join(directory, 'source.mp4'); fixture(path);
    const project = await engine.handle('project_create', { title: 'Layers and spacing', width: 160, height: 90, fps: 12 });
    const imported = await engine.handle('asset_import', { projectId: project.id, path });
    const seeded = await engine.handle('timeline_update', { projectId: project.id, revision: imported.revision, clips: [
      { id: 'first', assetId: imported.assets[0].id, start: 0, duration: 1.5, sourceIn: 0, track: 0 },
      { id: 'second', assetId: imported.assets[0].id, start: 1.5, duration: 1.5, sourceIn: 1.5, track: 0 },
    ] });
    browser = await chromium.launch(browserLaunchOptions(chromium));
    page = await browser.newPage({ viewport: { width: 1600, height: 1150 } });
    await page.goto(`${app.url}/?view=design&panel=video`);
    const start = page.getByRole('spinbutton', { name: '片段 2 开始 / 秒', exact: true });
    const track = page.getByRole('spinbutton', { name: '片段 2 轨道序号', exact: true });
    const sourceIn = page.getByRole('spinbutton', { name: '片段 2 素材入点 / 秒', exact: true });
    const duration = page.getByRole('spinbutton', { name: '片段 2 保留时长 / 秒', exact: true });
    const waitForEdit = async (field, expected) => {
      const label = await field.getAttribute('aria-label');
      await page.waitForFunction(({ label, expected }) =>
        document.querySelector(`input[aria-label="${label}"]`)?.valueAsNumber === expected,
      { label, expected }, { timeout: 5000 });
    };
    const block = () => page.locator('.timeline-block').filter({ has: page.getByRole('separator', { name: '裁剪片段 2 开头', exact: true }) });
    await block().waitFor();
    const upperRow = page.locator('.timeline-track').filter({ hasText: '图层 2' });
    await page.locator('.timeline-surface').scrollIntoViewIfNeeded();
    let box = await block().boundingBox();
    const dropRow = await upperRow.boundingBox();
    // The empty upper row must be a real drop target, even when both clips start on one track.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, dropRow.y + dropRow.height / 2, { steps: 8 });
    await page.mouse.up();
    await waitForEdit(track, 1);
    assert.equal(Number(await track.inputValue()), 1, 'dragging up creates a separate upper video layer');
    assert.equal(Number(await start.inputValue()), 1.5, 'a vertical move preserves the timeline position');
    await start.fill('0');
    await page.getByRole('spinbutton', { name: '时间线播放头秒数', exact: true }).fill('0.5');
    await page.waitForFunction(() => {
      const videos = [...document.querySelectorAll('.timeline-preview video')];
      return videos.length === 2 && videos.every(video => video.readyState >= 2 && !video.seeking);
    });
    await page.locator('.timeline-preview-stage').scrollIntoViewIfNeeded();
    const preview = await page.locator('.timeline-preview-stage').evaluate(stage => {
      const r = stage.getBoundingClientRect();
      return document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2).find(element => element.tagName === 'VIDEO')?.currentTime;
    });
    assert.ok(Math.abs(preview - 2) < 0.1, `the upper visible track covers the lower picture (source time ${preview})`);
    const upper = await block().boundingBox();
    const lower = await page.locator('.timeline-block').filter({ has: page.getByRole('separator', { name: '裁剪片段 1 开头', exact: true }) }).boundingBox();
    assert.ok(upper.y < lower.y, 'the visually higher row is the composited upper layer');
    await track.fill('0');
    assert.equal(Number(await track.inputValue()), 0);
    assert.equal(Number(await start.inputValue()), 1.5, 'moving to an occupied track respects its neighbour');
    await page.getByRole('button', { name: '撤销剪辑', exact: true }).click();
    await waitForEdit(track, 1);
    assert.equal(Number(await track.inputValue()), 1);
    await page.getByRole('button', { name: '重做剪辑', exact: true }).click();
    await waitForEdit(track, 0);
    assert.equal(Number(await track.inputValue()), 0);
    await page.locator('.timeline-surface').scrollIntoViewIfNeeded();
    box = await block().boundingBox();
    const ruler = await page.locator('.timeline-ruler').boundingBox();
    const before = Number(await start.inputValue());
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + ruler.width * 0.1, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    const spaced = Number(await start.inputValue());
    assert.ok(spaced > before + 0.2, 'the last clip can move into the visible empty time after it');
    assert.equal(Number(await sourceIn.inputValue()), 1.5);
    assert.equal(Number(await duration.inputValue()), 1.5);
    await page.getByRole('button', { name: '撤销剪辑', exact: true }).click();
    await waitForEdit(start, before);
    assert.equal(Number(await start.inputValue()), before, 'one undo restores the whole multi-step gesture');
    await page.getByRole('button', { name: '重做剪辑', exact: true }).click();
    await waitForEdit(start, spaced);
    assert.equal(Number(await start.inputValue()), spaced);
    await page.getByRole('button', { name: '保存编排', exact: true }).click();
    await page.waitForFunction(revision => [...document.querySelectorAll('[role=status]')].some(node => node.textContent === `已保存 · 修订 ${revision}`), seeded.revision + 1);
    await page.reload();
    assert.equal(Number(await start.inputValue()), spaced, 'saved spacing survives a reload');
    assert.equal(Number(await track.inputValue()), 0);
    passed = true;
  } finally {
    if (!passed) {
      const evidence = 'artifacts/architecture/video-workspace';
      await mkdir(evidence, { recursive: true });
      await page?.screenshot({ path: join(evidence, `layers-failed-${Date.now()}.png`), fullPage: true }).catch(() => {});
      console.error(`Retained timeline layers fixture: ${directory}`);
    }
    await browser?.close(); await app.close(); await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('video workspace uploads, previews, splits, restores drafts, renders real audio/video and references the output', { timeout: 120000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-video-workspace-'));
  const engine = await createEngine({ dataDir: directory });
  const app = await startServer({ engine, port: 0 });
  let browser, page, passed = false;
  const evidence = 'artifacts/architecture/video-workspace';
  try {
    const path = join(directory, 'source.mp4'); fixture(path);
    const original = await readFile(path);
    const second = await engine.handle('project_create', { title: 'Reference output', width: 160, height: 90, fps: 12 });
    browser = await chromium.launch(browserLaunchOptions(chromium));
    page = await browser.newPage({ viewport: { width: 1600, height: 1150 } });
    const errors = []; page.on('pageerror', failure => errors.push(failure.message));
    await page.goto(`${app.url}/?view=design&panel=motion`);
    await page.getByRole('tab', { name: '视频剪辑', exact: true }).click();
    await page.getByRole('button', { name: '新建剪辑项目', exact: true }).click();
    await page.getByRole('textbox', { name: '剪辑项目名称' }).fill('视频时间线验收');
    for (const [label, value] of [['视频宽度', '160'], ['视频高度', '90'], ['视频帧率', '12']]) await page.getByRole('spinbutton', { name: label, exact: true }).fill(value);
    await page.getByRole('button', { name: '创建剪辑项目', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await page.getByLabel('选择剪辑素材文件', { exact: true }).setInputFiles(path);
    const assets = page.getByRole('combobox', { name: '添加时间线素材' });
    await assets.getByRole('option', { name: 'source.mp4 · video', exact: true }).waitFor({ state: 'attached' });
    await assets.selectOption({ label: 'source.mp4 · video' });
    await page.getByRole('spinbutton', { name: '片段 1 保留时长 / 秒', exact: true }).fill('2');
    await page.getByRole('spinbutton', { name: '片段 1 素材入点 / 秒', exact: true }).fill('0.5');
    await page.getByRole('spinbutton', { name: '片段 1 变速倍数', exact: true }).fill('1.5');
    await page.locator('.timeline-block').first().click();
    await page.getByRole('spinbutton', { name: '时间线播放头秒数', exact: true }).fill('0.75');
    await page.getByRole('button', { name: '在播放头处分割', exact: true }).click();
    assert.equal(await page.locator('.timeline-block').count(), 2);
    assert.equal(Number(await page.getByRole('spinbutton', { name: '片段 2 素材入点 / 秒', exact: true }).inputValue()), 1.625);
    await page.getByRole('button', { name: '撤销剪辑', exact: true }).click(); assert.equal(await page.locator('.timeline-block').count(), 1);
    await page.getByRole('button', { name: '重做剪辑', exact: true }).click(); assert.equal(await page.locator('.timeline-block').count(), 2);
    await page.waitForFunction(() => {
      const video = document.querySelector('.timeline-preview video');
      return video?.readyState >= 2 && Math.abs(video.currentTime - 1.625) < 0.1;
    });
    await page.getByRole('button', { name: '播放时间线', exact: true }).click();
    await page.waitForFunction(() => Number(document.querySelector('input[aria-label="时间线播放头秒数"]').value) > 0.9);
    await page.getByRole('button', { name: '暂停时间线', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '导入视频 / 音频 / 图片', exact: true }).isDisabled(), true);
    await page.getByRole('tab', { name: '动效编辑器', exact: true }).click();
    await page.getByRole('tab', { name: '视频剪辑', exact: true }).click();
    await page.locator('.timeline-block').nth(1).waitFor(); assert.equal(await page.locator('.timeline-block').count(), 2);
    await page.getByRole('button', { name: '导出 MP4', exact: true }).click();
    await page.getByText('请先保存当前编排，导出只使用已保存的修订。', { exact: true }).waitFor();
    const id = await page.getByRole('combobox', { name: '选择剪辑项目', exact: true }).inputValue();
    const beforeExport = engine.store.state.jobs.filter(job => job.projectId === id);
    assert.equal(beforeExport.filter(job => job.type === 'render').length, 0, 'dirty export cannot enqueue a render');
    assert.ok(beforeExport.length <= 1 && beforeExport.every(job => job.type === 'timeline-media'), 'only one source-preview job may exist before saving');
    await page.getByRole('button', { name: '保存编排', exact: true }).click();
    await page.getByRole('link', { name: '下载剪辑 MP4', exact: true }).waitFor();
    const job = engine.store.state.jobs.find(item => item.projectId === id && item.type === 'render');
    assert.equal(job.status, 'completed', job.error); assert.equal(job.result.qa.ok, true); assert.equal(job.result.qa.hasAudio, true);
    assert.ok(Math.abs(job.result.qa.duration - 2) < 0.1);
    const saved = await engine.handle('project_get', { projectId: id });
    assert.equal(saved.clips.length, 2); assert.equal(saved.clips[1].sourceIn, 1.625); assert.equal(saved.history.at(-1).clips.length, 0);
    assert.deepEqual(await readFile(path), original);
    await mkdir(evidence, { recursive: true });
    await page.screenshot({ path: join(evidence, 'video-editor.png'), fullPage: true });
    await copyFile(job.result.path, join(evidence, 'cut.mp4'));
    await writeFile(join(evidence, 'receipt.json'), JSON.stringify({ sourceRevision: job.result.sourceRevision, clips: saved.clips, qa: job.result.qa }, null, 2));
    await page.getByRole('combobox', { name: '选择剪辑项目', exact: true }).selectOption(second.id);
    await page.getByRole('combobox', { name: '引用已有成片', exact: true }).selectOption(job.result.path);
    await page.waitForFunction(() => document.querySelector('select[aria-label="添加时间线素材"]')?.options.length === 2);
    const referenced = await engine.handle('project_get', { projectId: second.id });
    assert.equal(referenced.assets[0].path, await realpath(job.result.path)); assert.equal(referenced.clips.length, 0);
    await assets.selectOption(referenced.assets[0].id);
    await page.getByRole('spinbutton', { name: '片段 1 保留时长 / 秒', exact: true }).fill('0.75');
    const external = await engine.handle('timeline_update', { projectId: second.id, revision: referenced.revision,
      clips: [{ id: 'external', assetId: referenced.assets[0].id, start: 0, duration: 0.5, sourceIn: 0 }] });
    await page.getByRole('button', { name: '重载已保存编排', exact: true }).waitFor();
    await page.getByRole('button', { name: '保存编排', exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('button[aria-label="刷新剪辑项目"]').disabled);
    assert.equal((await engine.handle('project_get', { projectId: second.id })).revision, external.revision);
    assert.equal(Number(await page.getByRole('spinbutton', { name: '片段 1 保留时长 / 秒', exact: true }).inputValue()), 0.75);
    await page.getByRole('button', { name: '重载已保存编排', exact: true }).click();
    await page.getByRole('button', { name: '保留草稿', exact: true }).click();
    assert.equal(Number(await page.getByRole('spinbutton', { name: '片段 1 保留时长 / 秒', exact: true }).inputValue()), 0.75);
    await page.getByRole('button', { name: '重载已保存编排', exact: true }).click();
    await page.getByRole('button', { name: '丢弃草稿并重载', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('input[aria-label="片段 1 保留时长 / 秒"]').value === '0.5');
    assert.equal(await page.evaluate(id => sessionStorage.getItem(`eac:timeline-draft:${id}`), second.id), null);
    for (const width of [390, 760, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `video workspace overflows at ${width}px`);
      await page.screenshot({ path: join(evidence, `width-${width}.png`), fullPage: true });
    }
    assert.deepEqual(errors, []); passed = true;
  } catch (failure) {
    await mkdir(evidence, { recursive: true });
    await page?.screenshot({ path: join(evidence, `failed-${Date.now()}.png`), fullPage: true }).catch(() => {});
    await writeFile(join(evidence, `failed-${Date.now()}.json`), JSON.stringify({ directory, state: engine.store.snapshot(), error: failure.stack }, null, 2));
    throw failure;
  } finally {
    await browser?.close(); await app.close(); await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    else console.error(`Retained failed video fixture: ${directory}`);
  }
});
