import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT } from '../src/paths.mjs';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';
import { browserLaunchOptions } from '../src/browser.mjs';
import { removeScalarOverride, resolveGradingValues } from '../ui/grading-values.mjs';

const CUBE = 'LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n';
const colorWorkflowReady = existsSync(join(ROOT, 'src', 'color-workflow.mjs'));

let directory;
let engine;
let app;
let browser;
let base;
let project;
let shot;
let inputLut;
let creativeLut;

function fixtureClips(id) {
  return [{ id: `${id}-clip`, assetId: `${id}-asset`, path: shot, kind: 'video', start: 0, duration: 2, sourceIn: 0, volume: 1, track: 0 }];
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'eac-export-ui-'));
  engine = await createEngine({ dataDir: directory });
  await engine.settingsUpdate({ outputRoot: join(directory, 'outputs'), jianyingDraftRoot: join(directory, 'drafts') });
  shot = join(directory, 'shot.mp4');
  const encoded = spawnSync('ffmpeg', ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=12:d=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', shot], { windowsHide: true });
  assert.equal(encoded.status, 0, encoded.stderr?.toString());
  inputLut = join(directory, 'camera.cube');
  creativeLut = join(directory, 'creative.cube');
  await writeFile(inputLut, CUBE);
  await writeFile(creativeLut, CUBE);
  project = await engine.handle('project_create', { title: 'Export panel regression', width: 160, height: 90, fps: 12 });
  await engine.handle('asset_import', { projectId: project.id, path: shot });
  const imported = await engine.handle('project_get', { projectId: project.id });
  shot = imported.assets[0].path;
  const seeded = await engine.handle('timeline_update', {
    projectId: project.id, revision: imported.revision,
    clips: fixtureClips('export').map((clip) => ({ ...clip, assetId: imported.assets[0].id })),
    captions: [{ start: 0.2, end: 1.2, text: '续剪字幕' }],
  });
  app = await startServer({ engine, port: 0 });
  // The service serves the built UI from dist, which is how the product actually runs. Going
  // through Vite's dev server instead made every load pay a 30-60 s transform of main.jsx and
  // pushed these cases past their waits.
  base = `${app.url}/`;
  browser = await chromium.launch(browserLaunchOptions(chromium));
});

after(async () => {
  await browser?.close();
  await app?.close();
  await engine?.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function openPage() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  page.setDefaultNavigationTimeout(120000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { context, page, errors };
}

// Saving is disabled until the edit reaches React state, so a bare click right after fill()
// or selectOption() can land on a disabled button and silently drop the save.
async function saveTimeline(page) {
  const button = page.getByRole('button', { name: '保存编排', exact: true });
  await page.waitForFunction(() => {
    const node = [...document.querySelectorAll('button')].find(item => item.textContent?.includes('保存编排'));
    return node && !node.disabled;
  });
  await button.click();
  await page.getByText(/时间线已保存/).waitFor();
}

async function openExportPanel(page) {
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  // Vite transforms main.jsx on first request, so the workspace can take tens of seconds to
  // hydrate on a loaded machine. Clicking while the first /api/state round trip is still in
  // flight lands on the connection banner instead of the nav, and Playwright then blocks on a
  // renderer that is still busy. The template count only fills in once that state has arrived,
  // so it is the real readiness signal; wait for it instead of racing the cold start.
  await page.waitForFunction(() => {
    const count = document.querySelector('.app-topnav .nav-count')?.textContent?.trim();
    return Boolean(count) && count !== '0';
  }, undefined, { timeout: 180000 });
  await page.locator('.app-topnav').getByRole('button', { name: /^制作流程/ }).click({ timeout: 180000 });
  await page.getByRole('heading', { name: '导出续剪工程', exact: true }).waitFor();
  await page.getByRole('group', { name: '导出目标', exact: true }).waitFor();
}

const exportJobCount = () => engine.store.state.jobs.filter((job) => job.type === 'export').length;

test('export panel exports only the selected targets and never double submits', { timeout: 420000 }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await openExportPanel(page);
    await page.getByText(/导出已保存修订 r\d+/).waitFor();
    const group = page.getByRole('group', { name: '导出目标', exact: true });
    assert.equal(await group.getByRole('checkbox').count(), 5);
    for (const label of ['导出目标 剪映草稿', '导出目标 Premiere · Resolve XML', '导出目标 SRT 字幕', '导出目标 .cube LUT', '导出目标 交付说明']) {
      assert.equal(await group.getByRole('checkbox', { name: label, exact: true }).isChecked(), true, label);
    }
    await page.getByRole('button', { name: '清空选择', exact: true }).click();
    assert.equal(await group.getByRole('checkbox', { name: '导出目标 SRT 字幕', exact: true }).isChecked(), false);
    await page.getByRole('button', { name: '全部', exact: true }).click();
    assert.equal(await group.getByRole('checkbox', { name: '导出目标 SRT 字幕', exact: true }).isChecked(), true);
    await group.getByRole('checkbox', { name: '导出目标 .cube LUT', exact: true }).uncheck();
    await group.getByRole('checkbox', { name: '导出目标 交付说明', exact: true }).uncheck();

    let posts = 0;
    page.on('request', (request) => { if (request.method() === 'POST' && /\/api\/jobs$/.test(request.url())) posts += 1; });
    const exportedRevision = (await engine.handle('project_get', { projectId: project.id })).revision;
    await page.getByText(new RegExp(`导出已保存修订 r${exportedRevision}`)).waitFor();
    await page.getByRole('button', { name: '开始导出', exact: true }).dblclick();
    // The result card only appears once the 2.5 s /api/state poll picks the finished job up.
    // The export itself takes ~200 ms, but under parallel suite load this Vite dev page needs
    // far longer than the default 60 s to run that poll and re-render, so wait generously.
    await page.getByText(/导出完成 · 共 \d+ 个文件/).waitFor({ timeout: 240000 });
    assert.equal(posts, 1, 'double click must submit a single export job');

    const job = engine.store.state.jobs.find((item) => item.type === 'export');
    assert.deepEqual(job.params.targets, ['jianying', 'premiere-xml', 'srt']);
    assert.equal(job.status, 'completed');
    assert.ok(job.result.files.length >= 3, 'export must produce real files');
    assert.equal(job.result.sourceRevision, exportedRevision, 'result reports the exported revision');
    await page.getByText(new RegExp(`导出完成 · 共 \\d+ 个文件`)).waitFor({ timeout: 240000 });
    await page.getByText(`修订 r${exportedRevision}`, { exact: true }).waitFor({ timeout: 240000 });

    const links = page.getByRole('link').filter({ hasText: /\.(xml|srt|json|meta|draft_content)$/ });
    assert.ok(await links.count() >= 2, 'result lists downloadable files');
    const href = await links.first().getAttribute('href');
    assert.match(href, /^\/api\/files\?path=.+&download=1$/);
    const response = await page.request.get(new URL(href, base).href);
    assert.equal(response.status(), 200);
    assert.match(response.headers()['content-disposition'] || '', /^attachment;/);
    assert.ok((await response.body()).length > 0);

    await page.getByRole('button', { name: '复制导出目录', exact: true }).click();
    await page.getByText(/已复制|请手动复制/).waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(copied.length > 0);
    assert.ok(job.result.files.some((file) => file.startsWith(copied)) || copied === job.result.draftFolder || copied.includes('outputs'), copied);

    await page.getByRole('button', { name: '复制剪映草稿目录', exact: true }).click();
    await page.getByText(/已复制|请手动复制/).waitFor();

    await engine.store.state.jobs.unshift({
      id: 'failed-export-fixture', type: 'export', projectId: project.id, status: 'failed',
      error: '磁盘空间不足（模拟失败）', params: { targets: ['srt'] }, createdAt: new Date().toISOString(),
    });
    await engine.store.save();
    await page.getByText('磁盘空间不足（模拟失败）').waitFor({ timeout: 30000 });
    const before = exportJobCount();
    await page.getByRole('button', { name: '重试导出', exact: true }).click();
    const deadline = Date.now() + 90000;
    while (exportJobCount() < before + 1) {
      assert.ok(Date.now() < deadline, 'retry must submit a fresh export job');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const retried = engine.store.state.jobs[0];
    assert.equal(retried.type, 'export');
    assert.notEqual(retried.status, 'failed');
    assert.deepEqual(retried.params.targets, ['srt']);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('timeline exposes camera and creative LUT paths and blocks exporting unsaved edits', { timeout: 180000 }, async () => {
  const { context, page, errors } = await openPage();
  try {
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.getByRole('tab', { name: '时间线编辑', exact: true }).click();
    await page.getByRole('heading', { name: '多轨时间线', exact: true }).waitFor();
    await page.getByText('高级：相机输入 LUT / 创意 LUT').click();
    const input = page.getByRole('textbox', { name: '片段 1 相机输入 LUT', exact: true });
    const creative = page.getByRole('textbox', { name: '片段 1 创意 LUT', exact: true });
    await input.fill(inputLut);
    await creative.fill(creativeLut);
    await page.getByRole('spinbutton', { name: '片段 1 开始 / 秒', exact: true }).fill('0.1');
    await page.getByRole('button', { name: '导出续剪工程', exact: true }).click();
    await page.getByText(/请先保存当前编排/).waitFor();
    assert.equal(await page.getByRole('heading', { name: '多轨时间线', exact: true }).count(), 1);

    await saveTimeline(page);
    await page.getByRole('heading', { name: '导出续剪工程', exact: true }).waitFor();
    const saved = await engine.handle('project_get', { projectId: project.id });
    assert.equal(saved.clips[0].inputLut, await realpath(inputLut));
    assert.equal(saved.clips[0].lut, await realpath(creativeLut));
    await page.getByText(new RegExp(`导出已保存修订 r${saved.revision}`)).waitFor();
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('custom grading without a preset is labelled as such and explicit zeros survive edits', { timeout: 180000 }, async () => {
  const { context, page, errors } = await openPage();
  try {
    // Grading state is project-wide, so this case runs on its own project instead of the
    // shared fixture one; otherwise a look left behind by another test changes what it reads.
    const scratch = await engine.handle('project_create', { title: 'Custom grading regression', width: 160, height: 90, fps: 12 });
    const imported = await engine.handle('asset_import', { projectId: scratch.id, path: shot });
    const projectId = scratch.id;
    const seeded = await engine.handle('timeline_update', {
      projectId, revision: imported.revision,
      clips: [{ ...fixtureClips('grading')[0], assetId: imported.assets[0].id }],
    });
    const current = await engine.handle('project_get', { projectId });
    const customLook = { exposure: -0.1, curves: { master: [[0, 0], [1, 0.92]] } };
    const customClip = { exposure: 0, curves: { master: [[0, 0.02], [1, 1]] } };
    await engine.handle('timeline_update', {
      projectId, revision: current.revision,
      clips: [{ ...current.clips[0], grading: customClip }],
      look: customLook,
    });
    await context.addInitScript(id => {
      try { localStorage.setItem('eac:project', id); } catch { /* first about:blank pass */ }
    }, projectId);
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.getByRole('tab', { name: '时间线编辑', exact: true }).click();
    await page.getByRole('heading', { name: '多轨时间线', exact: true }).waitFor();

    const lookSelect = page.getByRole('combobox', { name: '项目级调色 look', exact: true });
    assert.equal(await lookSelect.inputValue(), '__custom');
    assert.equal(await lookSelect.locator('option:checked').innerText(), '自定义调色');
    assert.equal(await page.getByRole('option', { name: '不调色', exact: true }).count(), 1);
    const clipSelect = page.getByRole('combobox', { name: '调色预设', exact: true }).first();
    assert.equal(await clipSelect.inputValue(), '__custom');
    assert.equal(await clipSelect.locator('option:checked').innerText(), '自定义调色');
    const clipExposure = page.getByRole('spinbutton', { name: '曝光 exposure', exact: true }).first();
    assert.equal(await clipExposure.inputValue(), '0');
    assert.equal(await clipExposure.isEditable(), true);
    assert.equal(await page.getByRole('spinbutton', { name: '对比 contrast', exact: true }).first().isEditable(), true);

    await clipExposure.fill('0.15');
    await saveTimeline(page);
    let saved = await engine.handle('project_get', { projectId });
    assert.equal(saved.clips[0].grading.exposure, 0.15);
    assert.deepEqual(saved.clips[0].grading.curves, customClip.curves, 'advanced curves must survive a scalar edit');
    assert.equal(saved.clips[0].grading.preset, undefined);

    await page.getByRole('button', { name: '保存编排', exact: true }).waitFor();
    await clipExposure.fill('0');
    await saveTimeline(page);
    saved = await engine.handle('project_get', { projectId });
    assert.equal(saved.clips[0].grading.exposure, 0, 'an explicit zero must be kept, not dropped back to the look');
    assert.deepEqual(saved.clips[0].grading.curves, customClip.curves);

    await clipSelect.selectOption({ label: '青橙电影' });
    // Saving is disabled until the select's change reaches React state, so wait for the
    // button to become enabled instead of racing it.
    await page.getByRole('button', { name: '保存编排', exact: true }).and(page.locator(':not([disabled])')).waitFor();
    await saveTimeline(page);
    saved = await engine.handle('project_get', { projectId });
    assert.equal(saved.clips[0].grading.preset, 'teal-orange');
    assert.deepEqual(saved.clips[0].grading.curves, customClip.curves, 'switching a preset must keep existing advanced curves');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('saving camera LUT rejects a malformed cube without touching the revision', { timeout: 120000, skip: !colorWorkflowReady }, async () => {
  const broken = join(directory, 'broken.cube');
  await writeFile(broken, 'LUT_3D_SIZE 2\n0 0 0\n');
  const current = await engine.handle('project_get', { projectId: project.id });
  await assert.rejects(engine.handle('timeline_update', {
    projectId: current.id, revision: current.revision,
    clips: [{ ...current.clips[0], inputLut: broken }],
  }), /LUT|cube|不存在|无效/i);
  assert.equal((await engine.handle('project_get', { projectId: project.id })).revision, current.revision);
});

test('grading value resolver applies look preset, explicit look, clip preset then clip override', () => {
  const presets = [
    { id: 'golden-hour', params: { exposure: 0.1, temperature: 0.35, saturation: 0.12, contrast: 0.02 } },
    { id: 'moody-blue', params: { temperature: -0.3, saturation: -0.1, vibrance: 0.2 } },
  ];
  const fromPreset = resolveGradingValues({ preset: 'golden-hour' }, { contrast: 0.2 }, presets);
  assert.equal(fromPreset.exposure.value, 0.1);
  assert.equal(fromPreset.exposure.source, 'look-preset');
  assert.equal(fromPreset.temperature.value, 0.35);
  assert.equal(fromPreset.saturation.value, 0.12);
  assert.equal(fromPreset.contrast.value, 0.2);
  assert.equal(fromPreset.contrast.source, 'clip');
  assert.equal(fromPreset.vibrance.value, 0);
  assert.equal(fromPreset.vibrance.source, 'default');

  const clipPresetWins = resolveGradingValues({ temperature: 0.9 }, { preset: 'moody-blue' }, presets);
  assert.equal(clipPresetWins.temperature.value, -0.3, 'a clip preset resolves before the explicit project look');
  assert.equal(clipPresetWins.temperature.source, 'clip-preset');
  assert.equal(clipPresetWins.saturation.value, -0.1);
  assert.equal(clipPresetWins.vibrance.value, 0.2);

  const explicitLook = resolveGradingValues({ preset: 'golden-hour', exposure: -0.5 }, null, presets);
  assert.equal(explicitLook.exposure.value, -0.5);
  assert.equal(explicitLook.exposure.source, 'look');
  assert.equal(explicitLook.temperature.value, 0.35);

  const zeroOverride = resolveGradingValues({ preset: 'golden-hour' }, { exposure: 0 }, presets);
  assert.equal(zeroOverride.exposure.value, 0, 'an explicit zero overrides the preset value');
  assert.equal(zeroOverride.exposure.source, 'clip');
});

test('removing a scalar override keeps advanced grading fields and clears empty grades', () => {
  const curves = { master: [[0, 0], [1, 0.9]] };
  assert.deepEqual(removeScalarOverride({ exposure: 0, contrast: 0.2, curves }, 'exposure'), { contrast: 0.2, curves });
  assert.equal(removeScalarOverride({ exposure: 0 }, 'exposure'), null);
  assert.deepEqual(removeScalarOverride({ preset: 'teal-orange', exposure: 0 }, 'exposure'), { preset: 'teal-orange' });
  assert.equal(removeScalarOverride(null, 'exposure'), null);
  const original = { curves };
  assert.deepEqual(removeScalarOverride(original, 'exposure'), { curves }, 'a missing override is returned unchanged');
  assert.deepEqual(original, { curves }, 'the input grading is never mutated');
});

test('timeline scalar controls show inherited preset values, mark overrides and reset to inherited', { timeout: 180000 }, async () => {
  const { context, page, errors } = await openPage();
  try {
    // Its own project, for the same reason as the custom-grading case above.
    const scratch = await engine.handle('project_create', { title: 'Scalar override regression', width: 160, height: 90, fps: 12 });
    const imported = await engine.handle('asset_import', { projectId: scratch.id, path: shot });
    await engine.handle('timeline_update', {
      projectId: scratch.id, revision: imported.revision,
      clips: [{ ...fixtureClips('scalar')[0], assetId: imported.assets[0].id }],
    });
    const current = await engine.handle('project_get', { projectId: scratch.id });
    const curves = { master: [[0, 0], [1, 0.92]] };
    await engine.handle('timeline_update', {
      projectId: scratch.id, revision: current.revision,
      clips: [{ ...current.clips[0], grading: { contrast: 0.2, curves } }],
      look: { preset: 'golden-hour' },
    });
    await context.addInitScript(id => {
      try { localStorage.setItem('eac:project', id); } catch { /* first about:blank pass */ }
    }, scratch.id);
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.getByRole('tab', { name: '时间线编辑', exact: true }).click();
    await page.getByRole('heading', { name: '多轨时间线', exact: true }).waitFor();

    const exposure = page.getByRole('spinbutton', { name: '曝光 exposure', exact: true }).first();
    const contrast = page.getByRole('spinbutton', { name: '对比 contrast', exact: true }).first();
    const temperature = page.getByRole('spinbutton', { name: '色温 temperature', exact: true }).first();
    assert.equal(await exposure.inputValue(), '0.1', 'the inherited preset exposure is shown, not 0');
    assert.equal(await temperature.inputValue(), '0.35', 'the inherited preset temperature is shown');
    assert.equal(await contrast.inputValue(), '0.2');
    assert.equal(await page.locator('.grading-field[data-source="look-preset"]').count() >= 3, true);
    assert.equal(await page.locator('.grading-field[data-source="clip"]').count(), 1);
    await page.getByText('片段覆盖', { exact: true }).waitFor();

    await exposure.fill('0');
    await saveTimeline(page);
    let saved = await engine.handle('project_get', { projectId: scratch.id });
    assert.equal(saved.clips[0].grading.exposure, 0, 'an explicit zero is stored as a real override');
    assert.deepEqual(saved.clips[0].grading.curves, curves, 'advanced curves survive a scalar edit');

    await contrast.fill('');
    await saveTimeline(page);
    saved = await engine.handle('project_get', { projectId: scratch.id });
    assert.equal(saved.clips[0].grading.contrast, undefined, 'clearing the input removes the override');
    assert.equal(saved.clips[0].grading.exposure, 0);
    assert.deepEqual(saved.clips[0].grading.curves, curves);

    await page.getByRole('button', { name: '重置曝光为继承值', exact: true }).click();
    assert.equal(await exposure.inputValue(), '0.1', 'reset restores the inherited preset value');
    await saveTimeline(page);
    saved = await engine.handle('project_get', { projectId: scratch.id });
    assert.equal(saved.clips[0].grading.exposure, undefined);
    assert.equal(saved.clips[0].grading.contrast, undefined);
    assert.deepEqual(saved.clips[0].grading.curves, curves, 'reset must not discard advanced grading fields');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test('dragging a timeline block moves it and edge handles trim without breaking the numeric fields', { timeout: 240000 }, async () => {
  const { context, page, errors } = await openPage();
  try {
    // A dedicated project keeps this test from changing the seed clip the other cases read.
    const scratch = await engine.handle('project_create', { title: 'Timeline drag regression', width: 160, height: 90, fps: 12 });
    const imported = await engine.handle('asset_import', { projectId: scratch.id, path: shot });
    const seeded = await engine.handle('timeline_update', {
      projectId: scratch.id, revision: imported.revision,
      clips: [{ ...fixtureClips('drag')[0], assetId: imported.assets[0].id }],
    });
    assert.equal(seeded.clips[0].start, 0);
    // The workspace picks its active project from localStorage on first render, so seed the
    // value before any document script runs instead of navigating twice and racing the reset.
    await context.addInitScript(id => {
      try { localStorage.setItem('eac:project', id); } catch { /* first about:blank pass */ }
    }, scratch.id);
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    // Wait for the workspace to finish its first /api/state round trip; clicking while the
    // connection banner is up lands on the banner instead of the tab.
    await page.locator('.connection-banner').waitFor({ state: 'hidden' }).catch(() => {});
    await page.getByRole('tab', { name: '时间线编辑', exact: true }).click();
    await page.getByRole('heading', { name: '多轨时间线', exact: true }).waitFor();
    // Guard against silently dragging the wrong project's clip. The indicator span exists in
    // two places (header and heading actions) and one copy is display:none, so only its text
    // is meaningful here.
    assert.ok(await page.locator('.current-project', { hasText: 'Timeline drag regression' }).count() > 0,
      'the workspace must show the scratch project as active');
    const block = page.locator('.timeline-block').first();
    await block.waitFor();
    const before = await block.boundingBox();
    const startField = page.getByRole('spinbutton', { name: '片段 1 开始 / 秒', exact: true });
    const durationField = page.getByRole('spinbutton', { name: '片段 1 保留时长 / 秒', exact: true });
    const sourceInField = page.getByRole('spinbutton', { name: '片段 1 素材入点 / 秒', exact: true });
    const initialStart = Number(await startField.inputValue());
    const initialDuration = Number(await durationField.inputValue());
    const initialSourceIn = Number(await sourceInField.inputValue());

    // Drag the body to the right: the clip starts later, its duration is unchanged.
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width / 2 + 60, before.y + before.height / 2, { steps: 6 });
    await page.mouse.up();
    const movedStart = Number(await startField.inputValue());
    assert.ok(movedStart > initialStart, `expected the clip to start later, got ${movedStart} (was ${initialStart})`);
    assert.equal(Number(await durationField.inputValue()), initialDuration);
    assert.equal(Number(await sourceInField.inputValue()), initialSourceIn, 'moving must not change the source in-point');

    // Dragging the head right must move start and sourceIn by the same amount once, not once
    // per pointer event: continueDrag re-ran on every move, so reading the live row compounded
    // the shift and sourceIn drifted away from start.
    const startHandle = block.locator('.timeline-handle-start');
    const startBox = await startHandle.boundingBox();
    const beforeTrimStart = { start: Number(await startField.inputValue()), duration: Number(await durationField.inputValue()), sourceIn: Number(await sourceInField.inputValue()) };
    await page.mouse.move(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(startBox.x + startBox.width / 2 + 40, startBox.y + startBox.height / 2, { steps: 8 });
    await page.mouse.up();
    const trimmedStart = Number(await startField.inputValue());
    const trimmedSourceIn = Number(await sourceInField.inputValue());
    assert.ok(trimmedStart > beforeTrimStart.start, 'trimming the head must move the start later');
    assert.ok(trimmedSourceIn > beforeTrimStart.sourceIn, 'trimming the head must advance the source in-point');
    const startDelta = trimmedStart - beforeTrimStart.start;
    const sourceDelta = trimmedSourceIn - beforeTrimStart.sourceIn;
    assert.ok(Math.abs(startDelta - sourceDelta) < 0.02, `start and sourceIn must advance together, got ${startDelta} vs ${sourceDelta}`);
    const durationDelta = beforeTrimStart.duration - Number(await durationField.inputValue());
    assert.ok(Math.abs(durationDelta - startDelta) < 0.02, `trimming the head must shorten the clip by the same amount, got ${durationDelta} vs ${startDelta}`);

    // Drag the trailing handle: the clip gets longer, the start stays put.
    const handle = block.locator('.timeline-handle-end');
    const handleBox = await handle.boundingBox();
    const beforeTrimEnd = Number(await durationField.inputValue());
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox.x + handleBox.width / 2 + 40, handleBox.y + handleBox.height / 2, { steps: 6 });
    await page.mouse.up();
    assert.equal(Number(await startField.inputValue()), trimmedStart);
    assert.ok(Number(await durationField.inputValue()) > beforeTrimEnd, 'trailing trim must lengthen the clip');

    // A trailing trim cannot run past the end of the source: the service rejects that clip on
    // save, so the drag has to stop at the material it actually has.
    const assetDuration = (await engine.handle('project_get', { projectId: scratch.id })).assets[0].duration;
    const farBox = await handle.boundingBox();
    await page.mouse.move(farBox.x + farBox.width / 2, farBox.y + farBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(farBox.x + farBox.width / 2 + 3000, farBox.y + farBox.height / 2, { steps: 10 });
    await page.mouse.up();
    const clamped = Number(await durationField.inputValue());
    assert.ok(clamped + Number(await sourceInField.inputValue()) <= assetDuration + 0.05,
      `trailing trim must stop at the source length, got duration ${clamped} + sourceIn ${await sourceInField.inputValue()} > ${assetDuration}`);

    await saveTimeline(page);
    const saved = await engine.handle('project_get', { projectId: scratch.id });
    assert.equal(saved.clips[0].start, trimmedStart);
    assert.ok(saved.clips[0].duration > initialDuration);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

async function openTimelineFixture(context, page, clip) {
  const scratch = await engine.handle('project_create', { title: 'Timeline draft regression', width: 160, height: 90, fps: 12 });
  const imported = await engine.handle('asset_import', { projectId: scratch.id, path: shot });
  const seeded = await engine.handle('timeline_update', {
    projectId: scratch.id, revision: imported.revision,
    clips: [{ ...fixtureClips('draft')[0], assetId: imported.assets[0].id, ...clip }],
  });
  await context.addInitScript(id => localStorage.setItem('eac:project', id), scratch.id);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: '时间线编辑', exact: true }).click();
  await page.getByRole('heading', { name: '多轨时间线', exact: true }).waitFor();
  return seeded;
}

for (const outcome of ['success', 'failure', 'conflict']) {
  test(`timeline locks every draft input during a delayed save and preserves it after ${outcome}`, { timeout: 120000 }, async () => {
    const { context, page, errors } = await openPage();
    const gate = Promise.withResolvers();
    const received = Promise.withResolvers();
    try {
      const seeded = await openTimelineFixture(context, page, {
        start: 0.4, duration: 1, sourceIn: 0.5,
        motion: { type: 'zoom-in', amount: 0.12 }, grading: { exposure: 0.15 },
      });
      await page.getByText('高级：相机输入 LUT / 创意 LUT').click();
      const start = page.getByRole('spinbutton', { name: '片段 1 开始 / 秒', exact: true });
      await start.fill('0.5');
      const save = page.getByRole('button', { name: '保存编排', exact: true });
      const endpoint = `**/api/projects/${seeded.id}/timeline`;
      let submitted;
      await page.route(endpoint, async route => {
        submitted = route.request().postDataJSON();
        const response = outcome === 'failure' ? null : await route.fetch();
        received.resolve();
        await gate.promise;
        if (response) await route.fulfill({ response });
        else await route.fulfill({ status: 503, json: { error: 'Delayed timeline failure' } });
      });
      if (outcome === 'conflict') {
        await engine.handle('timeline_update', {
          projectId: seeded.id, revision: seeded.revision, clips: seeded.clips, look: { preset: 'golden-hour' },
        });
      }
      // Keep an actual pointer gesture active when the keyboard submits the save.
      await save.focus();
      const box = await page.locator('.timeline-block').first().boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 30, y, { steps: 6 });
      assert.ok(Number(await start.inputValue()) > 0.5);
      const draft = () => page.locator('.timeline-editor input, .timeline-editor select').evaluateAll(nodes => nodes.map(node => node.value));
      const snapshot = await draft();
      await page.keyboard.press('Enter');
      await received.promise;
      const controls = await page.locator('.timeline-editor input, .timeline-editor select, .timeline-clip-editor button, .timeline-block')
        .evaluateAll(nodes => nodes.map(node => ({ label: node.getAttribute('aria-label') || node.className, disabled: node.matches(':disabled') })));
      assert.deepEqual(controls.filter(node => !node.disabled), [], 'all draft mutations must be disabled until the save settles');
      assert.equal(await save.isDisabled(), true);
      await page.mouse.move(x + 60, y, { steps: 6 });
      assert.deepEqual(await draft(), snapshot, 'an in-flight drag must not change the submitted draft');
      gate.resolve();
      if (outcome === 'success') await page.getByText(/时间线已保存/).waitFor();
      else await page.getByText(outcome === 'failure' ? 'Delayed timeline failure' : /修订|revision|冲突/i).first().waitFor();
      await page.waitForFunction(() => !document.querySelector('.timeline-clip-editor input')?.disabled);
      // Releasing the save must not revive a gesture that began before it.
      await page.mouse.move(x + 90, y, { steps: 6 });
      await page.mouse.up();
      assert.deepEqual(await draft(), snapshot, 'success, failure and conflict must retain the submitted values');
      assert.equal(await save.isDisabled(), outcome === 'success', 'only success clears dirty');
      const current = await engine.handle('project_get', { projectId: seeded.id });
      assert.equal(current.revision, seeded.revision + (outcome === 'failure' ? 0 : 1));
      assert.deepEqual(current.clips, outcome === 'success' ? submitted.clips : seeded.clips);
      await page.unroute(endpoint);
      if (outcome === 'failure') {
        await saveTimeline(page);
        assert.equal(await save.isDisabled(), true, 'a failed save can be retried with its draft');
        assert.equal((await engine.handle('project_get', { projectId: seeded.id })).clips[0].start, submitted.clips[0].start);
      }
      if (outcome === 'conflict') {
        await page.getByText(/当前未保存编排仍保留/).waitFor();
        await start.fill('0.7');
        assert.equal(await start.inputValue(), '0.7', 'a conflict leaves the retained draft editable');
      }
      assert.deepEqual(errors, []);
    } finally { gate.resolve(); await context.close(); }
  });
}

for (const speed of [0.5, 1, 2]) {
  test(`timeline head trims use source seconds at ${speed}x and save at both boundaries`, { timeout: 120000 }, async () => {
    const { context, page, errors } = await openPage();
    try {
      const seeded = await openTimelineFixture(context, page, { start: 3, duration: 1, sourceIn: 1, speed });
      const start = page.getByRole('spinbutton', { name: '片段 1 开始 / 秒', exact: true });
      const duration = page.getByRole('spinbutton', { name: '片段 1 保留时长 / 秒', exact: true });
      const sourceIn = page.getByRole('spinbutton', { name: '片段 1 素材入点 / 秒', exact: true });
      const values = async () => ({ start: Number(await start.inputValue()), duration: Number(await duration.inputValue()), sourceIn: Number(await sourceIn.inputValue()) });
      const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 0.025, `${label}: ${actual} vs ${expected}`);
      const drag = async (edge, delta) => {
        const before = await values();
        const track = await page.locator('.timeline-track > div').first().boundingBox();
        const handle = await page.locator(`.timeline-handle-${edge}`).first().boundingBox();
        const x = handle.x + handle.width / 2;
        const y = handle.y + handle.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + delta * track.width / Math.max(1, before.start + before.duration), y, { steps: 8 });
        await page.mouse.up();
        return values();
      };
      const saveAndCheck = async expected => {
        await saveTimeline(page);
        await page.waitForFunction(() => {
          const button = [...document.querySelectorAll('button')].find(node => node.textContent?.includes('保存编排'));
          const motion = document.querySelector('.timeline-clip-editor select');
          return button?.disabled && motion && !motion.disabled;
        });
        const saved = await engine.handle('project_get', { projectId: seeded.id });
        for (const key of ['start', 'duration', 'sourceIn']) near(saved.clips[0][key], expected[key], `saved ${key}`);
        assert.equal(saved.clips[0].speed, speed);
        assert.equal(await page.getByRole('button', { name: '保存编排', exact: true }).isDisabled(), true);
      };
      let before = await values();
      let after = await drag('start', 0.25);
      near(after.start - before.start, 0.25, 'head trim uses the frozen gesture scale');
      near(after.sourceIn - before.sourceIn, 0.25 * speed, 'head trim converts timeline to source seconds');
      near(after.start + after.duration, before.start + before.duration, 'head trim preserves the timeline out-point');
      near(after.sourceIn + after.duration * speed, before.sourceIn + before.duration * speed, 'head trim preserves the source out-point');
      await saveAndCheck(after);
      before = after;
      after = await drag('start', -0.15);
      near(before.start - after.start, 0.15, 'head extension moves left');
      near(before.sourceIn - after.sourceIn, 0.15 * speed, 'head extension converts timeline to source seconds');
      await saveAndCheck(after);
      after = await drag('start', -10);
      near(after.sourceIn, 0, 'head extension stops at the source beginning');
      near(after.start, 3 - 1 / speed, 'source beginning bounds timeline extension by speed');
      near(after.duration, 1 + 1 / speed, 'head extension keeps the out-point');
      await saveAndCheck(after);
      after = await drag('start', 10);
      near(after.duration, 0.1, 'head trim keeps the minimum duration');
      await saveAndCheck(after);
      await start.fill('0.2');
      await sourceIn.fill('2');
      await duration.fill('0.5');
      after = await drag('start', -10);
      near(after.start, 0, 'head extension cannot create a negative timeline start');
      near(after.sourceIn, 2 - 0.2 * speed, 'timeline beginning preserves the source conversion');
      await saveAndCheck(after);
      after = await drag('end', 10);
      near(after.duration, (seeded.assets[0].duration - after.sourceIn) / speed, 'tail trim still honours sourceLimitFor');
      await saveAndCheck(after);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}
