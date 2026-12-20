import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeTimelineReview, timelineReviewView } from '../src/timeline-review.mjs';

const project = { id: 'project', revision: 7, width: 160, height: 90, fps: 12, assets: [], clips: [
  { id: 'a', assetId: 'source', path: '/source.mp4', kind: 'video', start: 0, duration: 2, sourceIn: 0, track: 0 },
  { id: 'b', assetId: 'source', path: '/source.mp4', kind: 'video', start: 3, duration: 2, sourceIn: 4, track: 1 },
] };

test('review ranges, replies and requests preserve timeline and expose stale anchors', () => {
  const before = structuredClone(project);
  const review = changeTimelineReview({ revision: 0, threads: [] }, project, { action: 'comment', start: 1, end: 2, clipId: 'a', text: '这里短一点' }, 'user');
  const thread = review.threads[0];
  assert.equal(thread.messages[0].role, 'user');
  assert.deepEqual([thread.start, thread.end, thread.clipId], [1, 2, 'a']);
  const requested = changeTimelineReview(review, project, { action: 'request', threadId: thread.id }, 'user');
  const replied = changeTimelineReview(requested, project, { action: 'reply', threadId: thread.id, text: '会保留素材入点，先给出提案。' }, 'agent');
  assert.equal(replied.threads[0].messages.at(-1).role, 'agent');
  const view = timelineReviewView(replied, project);
  assert.equal(view.threads[0].stale, false);
  assert.match(view.threads[0].prompt, /timeline_review/);
  assert.match(view.threads[0].prompt, /这里短一点/);
  assert.equal(timelineReviewView(replied, { ...project, clips: [{ ...project.clips[0], duration: 1 }] }).threads[0].stale, true);
  assert.deepEqual(project, before);
});

test('review rejects forged approvals, out-of-range comments, unbounded messages and resolved proposals', () => {
  for (const args of [{start:-1,end:1}, {start:2,end:1}, {start:0,end:6}, {start:NaN,end:1}, {start:0,end:1,clipId:'missing'}]) {
    assert.throws(() => changeTimelineReview({ revision: 0, threads: [] }, project, {action:'comment',text:'x',...args}, 'user'));
  }
  for (const action of ['comment', 'request', 'status', 'accept', 'revert']) {
    assert.throws(() => changeTimelineReview({revision:0,threads:[]}, project, {action,text:'x',start:0,end:1}, 'agent'));
  }
  assert.throws(() => changeTimelineReview({revision:0,threads:[]}, project, {action:'comment',start:0,end:1,text:' '.repeat(2)}, 'user'));
  assert.throws(() => changeTimelineReview({revision:0,threads:[]}, project, {action:'comment',start:0,end:1,text:'x'.repeat(4001)}, 'user'));
});
import { mkdtemp, readFile, rm, mkdir, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { browserLaunchOptions } from '../src/browser.mjs';
import { createRemoteEngine, createToolRegistrations } from '../plugin/host.mjs';
import { mcpRoute } from '../src/mcp.mjs';
import { toolDefinitions } from '../src/tools.mjs';
import { createTimelineMedia } from '../src/media/timeline-media.mjs';

async function fixture() {
  const parent = process.env.EAC_REFERENCE_TMP || process.env.EAC_TEMPLATE_TMP || tmpdir();
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, 'eac-review-'));
  const path = join(directory, 'source.mp4');
  const result = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=12:d=6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path], { windowsHide: true });
  assert.equal(result.status, 0, result.stderr?.toString());
  const engine = await createEngine({ dataDir: directory });
  const created = await engine.handle('project_create', { title: '协作审阅验收', width: 160, height: 90, fps: 12 });
  const imported = await engine.handle('asset_import', { projectId: created.id, path });
  const project = await engine.handle('timeline_update', { projectId: created.id, revision: imported.revision, clips: [
    { id: 'a', assetId: imported.assets[0].id, start: 0, duration: 2, sourceIn: 0, track: 0 },
    { id: 'b', assetId: imported.assets[0].id, start: 3, duration: 2, sourceIn: 2, track: 1 },
  ] });
  return { engine, directory, project, path };
}
async function waitJob(engine, id) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const job = await engine.handle('job_status', { jobId: id });
    if (!['queued', 'running'].includes(job.status)) return job;
    await new Promise(done => setTimeout(done, 25));
  }
  assert.fail(`Job did not finish: ${id}`);
}

test('review API and agent transports keep approval, revisions, history and restart persistence', { timeout: 60000 }, async () => {
  const { engine, directory, project } = await fixture();
  const app = await startServer({ engine, port: 0 });
  let passed = false;
  try {
    const user = args => engine.handle('timeline_review_user', { projectId: project.id, ...args });
    const agent = createRemoteEngine(app.url);
    const tool = createToolRegistrations(agent, toolDefinitions).find(item => item.name === 'eac_timeline_review');
    const get = () => agent.handle('timeline_review', { projectId: project.id, action: 'get' });
    let review = await user({ action: 'comment', revision: project.revision, reviewRevision: 0, start: 0.5, end: 1.5, text: '缩短第一段，把第二段提前到 2 秒' });
    const threadId = review.threads[0].id;
    assert.equal((await engine.handle('project_get', { projectId: project.id })).revision, project.revision);
    await assert.rejects(user({ action: 'reply', reviewRevision: 0, threadId, text: '过时回复' }), /批注已被/);
    review = await user({ action: 'request', revision: project.revision, reviewRevision: review.revision, threadId });
    review = await tool.execute({ projectId: project.id, action: 'reply', reviewRevision: review.revision, threadId, text: '保留素材入点，先提交提案供你预览。' });
    const clips = project.clips.map((clip, i) => ({ ...clip, ...(i ? { start: 2 } : { duration: 1 }) }));
    await assert.rejects(agent.handle('timeline_review', { projectId: project.id, action: 'propose', revision: project.revision, reviewRevision: review.revision, threadId, text: '越界', clips: [{ ...clips[0], sourceIn: 40 }] }), /超出/);
    await assert.rejects(agent.handle('timeline_review', { projectId: project.id, action: 'propose', revision: project.revision, reviewRevision: review.revision, threadId, text: '碰撞', clips: [clips[0], { ...clips[1], start: 0, track: 0 }] }), /重叠/);
    review = await tool.execute({ projectId: project.id, action: 'propose', revision: project.revision, reviewRevision: review.revision, threadId, text: '第一段缩短到 1 秒，第二段 2 秒开始，源入点不变。', clips });
    assert.deepEqual((await engine.handle('project_get', { projectId: project.id })).clips, project.clips);
    const proposalId = review.threads[0].proposals[0].id;
    await assert.rejects(agent.handle('timeline_review', { projectId: project.id, action: 'accept', revision: project.revision, reviewRevision: review.revision, threadId, proposalId }), /只有用户/);
    await assert.rejects(user({ action: 'accept', revision: project.revision, reviewRevision: review.revision - 1, threadId, proposalId }), /批注已被/);
    assert.deepEqual((await engine.handle('project_get', { projectId: project.id })).clips, project.clips);
    review = await user({ action: 'accept', revision: project.revision, reviewRevision: review.revision, threadId, proposalId });
    assert.deepEqual(review.project.clips, clips);
    assert.equal(review.project.history.at(-1).revision, project.revision);
    assert.equal(review.threads[0].status, 'resolved');
    review = await user({ action: 'revert', revision: review.project.revision, reviewRevision: review.revision, threadId, proposalId });
    assert.deepEqual(review.project.clips, project.clips);
    assert.equal(review.threads[0].status, 'open');
    assert.equal(review.threads[0].proposals[0].status, 'reverted');
    review = await tool.execute({ projectId: project.id, action: 'propose', revision: review.project.revision, reviewRevision: review.revision, threadId, text: '再提议', clips });
    const pending = review.threads[0].proposals.at(-1);
    const current = await engine.handle('project_get', { projectId: project.id });
    const edited = await engine.handle('timeline_update', { projectId: project.id, revision: current.revision, clips: current.clips.map(clip => ({ ...clip, volume: 0.5 })) });
    await assert.rejects(user({ action: 'accept', revision: edited.revision, reviewRevision: review.revision, threadId, proposalId: pending.id }), /过时/);
    review = await get(); assert.equal(review.threads[0].proposals.at(-1).stale, true);
    assert.equal(review.threads[0].stale, true);
    const rejected = await user({ action: 'reject', reviewRevision: review.revision, threadId, proposalId: pending.id });
    assert.equal(rejected.threads[0].proposals.at(-1).status, 'rejected');
    assert.deepEqual((await engine.handle('project_get', { projectId: project.id })).clips, edited.clips);
    review = await tool.execute({ projectId: project.id, action: 'propose', revision: edited.revision, reviewRevision: rejected.revision, threadId, text: '按当前修订重新提案', clips });
    const lastProposalId = review.threads[0].proposals.at(-1).id;
    review = await user({ action: 'accept', revision: edited.revision, reviewRevision: review.revision, threadId, proposalId: lastProposalId });
    const later = await engine.handle('timeline_update', { projectId: project.id, revision: review.project.revision, clips: review.project.clips.map(clip => ({ ...clip, volume: 0.75 })) });
    await assert.rejects(user({ action: 'revert', revision: later.revision, reviewRevision: review.revision, threadId, proposalId: lastProposalId }), /采纳后时间线已被修改/);
    assert.deepEqual((await engine.handle('project_get', { projectId: project.id })).clips, later.clips, 'undo must preserve edits made after acceptance');
    const foreign = await fetch(`${app.url}/api/projects/${project.id}/review`, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' });
    assert.equal(foreign.status, 403);
    const forged = await fetch(`${app.url}/api/projects/${project.id}/review/agent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'status', threadId, reviewRevision: review.revision, status: 'resolved' }) });
    assert.equal(forged.status, 400);
    assert.deepEqual(mcpRoute('timeline_review', { projectId: project.id, action: 'get' }), ['GET', `/api/projects/${project.id}/review/agent`]);
    assert.equal(mcpRoute('timeline_review', { projectId: project.id, action: 'reply' })[0], 'POST');
    const revision = review.revision;
    await app.close(); await engine.close();
    const reopened = await createEngine({ dataDir: directory });
    try { const restored = await reopened.handle('timeline_review', { projectId: project.id, action: 'get' }); assert.equal(restored.revision, revision); assert.equal(restored.threads[0].messages[0].text, '缩短第一段，把第二段提前到 2 秒'); }
    finally { await reopened.close(); }
    passed = true;
  } finally { await app.close(); await engine.close(); if (passed) await rm(directory, { recursive: true, force: true }); else console.error('Review failure retained:', directory); }
});

test('queued timeline media decodes real thumbnails and audio waveform without changing source or project revision', { timeout: 60000 }, async () => {
  const { engine, directory, project, path } = await fixture(); let passed = false;
  try {
    const before = await readFile(path), asset = project.assets[0];
    const jobs = await Promise.all([1, 2].map(() => engine.handle('job_submit', { projectId: project.id, type: 'timeline-media', params: { assetId: asset.id } })));
    assert.equal(jobs[0].id, jobs[1].id);
    const job = await waitJob(engine, jobs[0].id);
    assert.equal(job.status, 'completed', job.error);
    assert.equal(job.result.thumbnails.length, 12);
    const image = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', job.result.thumbnails[0].path], { windowsHide: true });
    assert.deepEqual(JSON.parse(image.stdout.toString()).streams.map(({ width, height }) => [width, height]), [[160, 90]]);
    const waveform = spawnSync('ffmpeg', ['-v', 'error', '-i', job.result.waveform, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { windowsHide: true, maxBuffer: 1024 * 1024 });
    assert.equal(waveform.status, 0, waveform.stderr?.toString());
    assert.ok([...waveform.stdout].filter(value => value > 0).length > 1000, 'decoded waveform contains nonzero pixels');
    assert.equal((await engine.handle('project_get', { projectId: project.id })).revision, project.revision);
    assert.deepEqual(await readFile(path), before);
    assert.equal((await engine.handle('timeline_media', { projectId: project.id, assetId: asset.id })).status, 'completed');
    const info = await stat(path); await utimes(path, info.atime, new Date(info.mtimeMs + 1000));
    assert.equal((await engine.handle('timeline_media', { projectId: project.id, assetId: asset.id })).status, 'missing', 'source identity invalidates cached previews');
    const controller = new AbortController(); controller.abort(new Error('cancel test'));
    await assert.rejects(createTimelineMedia({ asset, outputDir: join(directory, 'aborted'), signal: controller.signal }), /cancel test/);
    passed = true;
  } finally { await engine.close(); if (passed) await rm(directory, { recursive: true, force: true }); else console.error('Media failure retained:', directory); }
});

test('real Review UI selects ranges, receives agent proposals, previews, accepts and reverts with source media', { timeout: 60000 }, async () => {
  const { engine, directory, project } = await fixture();
  const app = await startServer({ engine, port: 0 }); let browser, page, passed = false;
  const evidence = process.env.EAC_REFERENCE_EVIDENCE ? join(process.env.EAC_REFERENCE_EVIDENCE, 'review-ui') : join(process.cwd(), 'artifacts', 'architecture', 'motion-editor'); await mkdir(evidence, { recursive: true });
  try {
    browser = await chromium.launch(browserLaunchOptions(chromium));
    const context = await browser.newContext({ viewport: { width: 1800, height: 1250 }, permissions: ['clipboard-read', 'clipboard-write'] });
    page = await context.newPage(); const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${app.url}/?view=design&panel=video`);
    const composer = () => page.getByRole('dialog', { name: '片段批注' });
    const conversation = () => page.getByRole('dialog', { name: '批注对话' });
    const firstClip = page.locator('.timeline-block').filter({ has: page.getByRole('separator', { name: '裁剪片段 1 开头', exact: true }) });
    await firstClip.click({ button: 'right' });
    await composer().waitFor();
    assert.equal(await composer().getByLabel('片段批注', { exact: true }).inputValue(), '');
    await composer().getByLabel('片段批注', { exact: true }).fill('第一段短一点，第二段提前。');
    await composer().getByRole('button', { name: '添加批注', exact: true }).click();
    await page.getByRole('button', { name: '跳转批注 1', exact: true }).waitFor();
    await page.getByRole('button', { name: '跳转批注 1', exact: true }).click();
    await conversation().waitFor();
    await conversation().getByLabel('回复批注', { exact: true }).fill('保留第二段素材入点。'); await conversation().getByRole('button', { name: '发送回复', exact: true }).click();
    await conversation().getByRole('button', { name: '一键交给 Agent', exact: true }).click();
    await conversation().getByLabel('Agent 提示词', { exact: true }).waitFor();
    await conversation().getByText('交接未完成，请求已复制。粘贴到原会话后继续。', { exact: true }).waitFor();
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /timeline_review/);
    let record = await engine.handle('timeline_review', { projectId: project.id, action: 'get' });
    const threadId = record.threads[0].id;
    record = await engine.handle('timeline_review', { projectId: project.id, action: 'propose', revision: project.revision, reviewRevision: record.revision, threadId, text: '保留入点，第一段 1 秒，第二段提前到 2 秒。', clips: project.clips.map((clip, i) => ({ ...clip, ...(i ? { start: 2 } : { duration: 1 }) })) });
    await conversation().getByRole('button', { name: '预览提案', exact: true }).click();
    assert.equal(await page.getByRole('spinbutton', { name: '片段 1 保留时长 / 秒', exact: true }).isDisabled(), true);
    assert.equal((await engine.handle('project_get', { projectId: project.id })).revision, project.revision);
    assert.equal(await page.evaluate(id => sessionStorage.getItem(`eac:timeline-draft:${id}`), project.id), null);
    await page.getByRole('spinbutton', { name: '时间线播放头秒数', exact: true }).fill('2.5');
    await page.waitForFunction(() => [...document.querySelectorAll('.timeline-preview video')].some(video => video.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - 2.5) < 0.1));
    await page.getByRole('button', { name: '返回当前剪辑', exact: true }).click();
    await page.getByRole('spinbutton', { name: '片段 1 保留时长 / 秒', exact: true }).fill('1.75');
    await page.getByRole('button', { name: '跳转批注 1', exact: true }).click();
    await conversation().waitFor();
    assert.equal(await conversation().getByRole('button', { name: '采纳提案', exact: true }).isDisabled(), true);
    const draft = await page.evaluate(id => sessionStorage.getItem(`eac:timeline-draft:${id}`), project.id); assert.ok(draft);
    await conversation().getByLabel('回复批注', { exact: true }).fill('草稿先保留。'); await conversation().getByRole('button', { name: '发送回复', exact: true }).click();
    assert.equal(await page.evaluate(id => sessionStorage.getItem(`eac:timeline-draft:${id}`), project.id), draft);
    await page.getByRole('button', { name: '撤销剪辑', exact: true }).click();
    await page.getByRole('button', { name: '保存编排', exact: true }).click();
    await page.waitForFunction(() => !sessionStorage.getItem([...Object.keys(sessionStorage)].find(key => key.startsWith('eac:timeline-draft:')) || 'missing'));
    await page.getByRole('button', { name: '跳转批注 1', exact: true }).click();
    await conversation().waitFor();
    await conversation().getByText('已过时，请重新提议', { exact: false }).waitFor();
    const latest = await engine.handle('project_get', { projectId: project.id });
    record = await engine.handle('timeline_review', { projectId: project.id, action: 'get' });
    await engine.handle('timeline_review', { projectId: project.id, action: 'propose', revision: latest.revision, reviewRevision: record.revision, threadId, text: '基于最新修订重新提议。', clips: latest.clips.map((clip, i) => ({ ...clip, ...(i ? { start: 2 } : { duration: 1 }) })) });
    const proposals = conversation().locator('.review-proposal');
    await proposals.nth(1).getByRole('button', { name: '采纳提案', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('input[aria-label="片段 1 保留时长 / 秒"]')?.value === '1');
    assert.equal((await engine.handle('project_get', { projectId: project.id })).clips[1].start, 2);
    await proposals.nth(1).getByRole('button', { name: '撤销采纳', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('input[aria-label="片段 1 保留时长 / 秒"]')?.value === '2');
    await page.waitForFunction(() => document.querySelectorAll('.timeline-thumbnails img').length === 8 && [...document.querySelectorAll('.timeline-clip-media img')].every(image => image.complete && image.naturalWidth > 0));
    assert.equal(await page.locator('.timeline-waveform img').count(), 2);
    await page.reload(); await page.getByRole('button', { name: '跳转批注 1', exact: true }).click();
    await conversation().getByText('基于最新修订重新提议。', { exact: true }).first().waitFor();
    assert.equal(await page.locator('.timeline-review').count(), 0, 'Review is not a separate panel');
    const layout = await conversation().boundingBox();
    assert.ok(layout.x >= 0 && layout.y >= 0 && layout.x + layout.width <= 1800 && layout.y + layout.height <= 1250, 'Review popover stays inside the viewport');
    assert.deepEqual(errors, []);
    await page.screenshot({ path: join(evidence, 'review-ui-desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 1000, height: 1000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'narrow view fits without horizontal overflow');
    passed = true;
  } finally {
    if (!passed && page) await page.screenshot({ path: join(evidence, 'review-ui-failure.png'), fullPage: true }).catch(() => {});
    await browser?.close(); await app.close(); await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true }); else console.error('Review UI failure retained:', directory);
  }
});
test('audio-only, silent-video and still-image previews keep their actual media capabilities', { timeout: 60000 }, async () => {
  const { engine, directory, project, path } = await fixture(); let passed = false;
  try {
    const sources = [
      ['audio.wav', ['-vn', '-c:a', 'pcm_s16le'], 0, true],
      ['silent.mp4', ['-an', '-c:v', 'copy'], 12, false],
      ['still.jpg', ['-an', '-frames:v', '1'], 1, false],
    ];
    for (const [name, args, count, hasWaveform] of sources) {
      const file = join(directory, name);
      const encoded = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', path, ...args, file], { windowsHide: true });
      assert.equal(encoded.status, 0, encoded.stderr?.toString());
      const imported = await engine.handle('asset_import', { projectId: project.id, path: file });
      const asset = imported.assets.find(item => item.name === name);
      const job = await waitJob(engine, (await engine.handle('job_submit', { projectId: project.id, type: 'timeline-media', params: { assetId: asset.id } })).id);
      assert.equal(job.status, 'completed', job.error);
      assert.equal(job.result.thumbnails.length, count);
      assert.equal(Boolean(job.result.waveform), hasWaveform);
      assert.equal((await engine.handle('project_get', { projectId: project.id })).revision, imported.revision);
    }
    passed = true;
  } finally { await engine.close(); if (passed) await rm(directory, { recursive: true, force: true }); else console.error('Media capability fixture retained:', directory); }
});
test('timeline-media submissions deduplicate while the first admission is still writing privately', { timeout: 60000 }, async t => {
  const { engine, directory, project } = await fixture();
  const writing = Promise.withResolvers(), secondQueued = Promise.withResolvers(), release = Promise.withResolvers();
  const write = engine.store.writeState.bind(engine.store), enqueue = engine.store.enqueue.bind(engine.store);
  let submissions = 0, held = false, passed = false;
  t.mock.method(engine.store, 'enqueue', work => {
    if (++submissions === 2) secondQueued.resolve();
    return enqueue(work);
  });
  t.mock.method(engine.store, 'writeState', async state => {
    if (!held && state.jobs.some(job => job.type === 'timeline-media')) {
      held = true; writing.resolve(); await release.promise;
    }
    return write(state);
  });
  try {
    const submit = () => engine.handle('job_submit', { projectId: project.id, type: 'timeline-media', params: { assetId: project.assets[0].id } });
    const first = submit();
    await writing.promise;
    assert.equal(engine.store.state.jobs.length, 0, 'an unwritten admission is not visible or runnable');
    const second = submit();
    await secondQueued.promise;
    release.resolve();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.id, b.id, 'the write queue rechecks an identical in-flight source preview');
    assert.equal(engine.store.state.jobs.filter(job => job.type === 'timeline-media').length, 1);
    const completed = await waitJob(engine, a.id);
    assert.equal(completed.status, 'completed', completed.error);
    assert.equal(JSON.parse(await readFile(engine.store.file, 'utf8')).jobs.filter(job => job.type === 'timeline-media').length, 1);
    assert.equal((await engine.handle('project_get', { projectId: project.id })).revision, project.revision);
    passed = true;
  } finally {
    release.resolve();
    await engine.close();
    if (passed) await rm(directory, { recursive: true, force: true });
    else console.error('Private admission deduplication failure retained:', directory);
  }
});
