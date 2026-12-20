import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../src/browser.mjs';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';

test('video history guards a draft and stale selection, reports a missing file, and restores old cuts as a new revision', { timeout: 90000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-video-history-'));
  let engine, app, browser;
  t.after(async () => {
    try { await browser?.close(); } finally {
      try { await app?.close(); } finally {
        try { await engine?.close(); } finally { await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
      }
    }
  });
  engine = await createEngine({ dataDir: directory });
  const currentPath = join(directory, 'current.png'), oldPath = join(directory, 'original.png');
  const result = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=160x90', '-frames:v', '1', currentPath], { windowsHide: true });
  assert.equal(result.status, 0, result.stderr?.toString());
  await copyFile(currentPath, oldPath);
  const { id: projectId } = await engine.handle('project_create', { title: '历史剪辑', width: 160, height: 90, fps: 12 });
  const getProject = () => engine.handle('project_get', { projectId });
  const save = (revision, clips) => engine.handle('timeline_update', { projectId, revision, clips });
  const original = await engine.handle('asset_import', { projectId, path: oldPath });
  const imported = await engine.handle('asset_import', { projectId, path: currentPath });
  const old = await save(imported.revision, [{ id: 'old', assetId: original.assets[0].id, duration: 2, start: 0, track: 2 }]);
  const initial = await save(old.revision, [{ id: 'current', assetId: imported.assets[1].id, duration: 3, start: 0 }]);
  await rm(oldPath);
  app = await startServer({ engine, port: 0 });
  browser = await chromium.launch(browserLaunchOptions(chromium));
  const page = await browser.newPage({ viewport: { width: 1500, height: 1050 } });
  page.setDefaultTimeout(12000);
  const errors = [], requests = [];
  page.on('pageerror', error => errors.push(error.message));
  const endpoint = `/api/projects/${projectId}/timeline/restore`;
  page.on('request', request => {
    if (new URL(request.url()).pathname === endpoint) requests.push([request.method(), request.postDataJSON()]);
  });
  await page.goto(`${app.url}/?view=design&panel=video`);
  const history = page.getByRole('button', { name: '剪辑历史', exact: true });
  const dialog = page.getByRole('dialog', { name: '恢复历史剪辑' });
  const select = dialog.getByLabel('历史剪辑快照');
  const confirm = dialog.getByRole('button', { name: '恢复为新修订' });
  const duration = page.getByLabel('片段 1 保留时长 / 秒', { exact: true });
  const head = page.getByLabel('时间线播放头秒数');
  const status = page.locator('.timeline-editing-area > p[role=status]');
  const savedAt = revision => status.filter({ hasText: `已保存 · 修订 ${revision}` }).waitFor();
  await savedAt(initial.revision);
  await duration.fill('4');
  await status.filter({ hasText: '草稿已暂存' }).waitFor();
  assert.equal(await history.isDisabled(), true);
  await page.reload();
  await status.filter({ hasText: '未保存' }).waitFor();
  assert.equal(await history.isDisabled(), true);
  assert.equal(await duration.inputValue(), '4');
  assert.deepEqual((await getProject()).clips, initial.clips);
  await page.getByRole('button', { name: '保存编排', exact: true }).click();
  await savedAt(initial.revision + 1);

  await history.click();
  assert.equal(await confirm.isDisabled(), true);
  await select.selectOption(String(imported.revision));
  await dialog.getByText(/所选快照为空/).waitFor();
  await select.selectOption(String(old.revision));
  const saved = await getProject();
  const latest = await save(saved.revision, [{ ...saved.clips[0], duration: 5 }]);
  await dialog.getByText(/当前修订已变化/).waitFor();
  assert.equal(await confirm.isDisabled(), true);
  await dialog.getByRole('button', { name: '取消' }).click();
  await savedAt(latest.revision);
  assert.deepEqual(requests, []);

  await head.fill('1');
  await history.click();
  await select.selectOption(String(old.revision));
  await confirm.click();
  await dialog.getByRole('alert').filter({ hasText: /original\.png.*放回原路径/ }).waitFor();
  assert.deepEqual(await getProject(), latest);
  assert.equal(await head.inputValue(), '1');
  assert.equal(await duration.inputValue(), '5');
  assert.equal(await select.inputValue(), String(old.revision));
  const payload = ['POST', { revision: latest.revision, historyRevision: old.revision }];
  assert.deepEqual(requests, [payload]);

  await copyFile(currentPath, oldPath);
  await confirm.click();
  await dialog.waitFor({ state: 'detached' });
  await savedAt(latest.revision + 1);
  assert.deepEqual(requests, [payload, payload]);
  assert.equal(await head.inputValue(), '0');
  assert.equal(await duration.inputValue(), '2');
  assert.equal(await page.getByLabel('选择剪辑项目', { exact: true }).inputValue(), projectId);
  const restored = await getProject();
  assert.deepEqual(restored.clips, old.clips);
  assert.deepEqual(restored.history.at(-1).clips, latest.clips);
  assert.equal(restored.history.at(-1).revision, latest.revision);
  assert.deepEqual(restored.assets, latest.assets);
  assert.equal(await page.getByRole('button', { name: '撤销剪辑' }).isDisabled(), true);
  await page.reload();
  await savedAt(restored.revision);
  await history.click();
  await select.selectOption(String(latest.revision));
  await dialog.getByRole('listitem').filter({ hasText: 'current.png' }).waitFor();
  assert.deepEqual(errors, []);
});
