import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright';
import { browserLaunchOptions } from '../src/browser.mjs';
import { createEngine } from '../src/engine.mjs';
import { startServer } from '../src/server.mjs';

test('browser creation falls back to a real shot plan and edits a linked reference with a saved picture-in-picture card', { timeout: 120000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-creation-'));
  const engine = await createEngine({ dataDir: directory });
  const app = await startServer({ engine, port: 0 });
  let browser;
  try {
    const source = join(directory, 'reference.mp4');
    const result = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=12:d=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source], { windowsHide: true });
    assert.equal(result.status, 0, result.stderr?.toString());
    const bytes = await readFile(source);
    browser = await chromium.launch(browserLaunchOptions(chromium));
    const page = await browser.newPage({ viewport: { width: 1500, height: 1050 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const requests = [];
    await page.route('https://media.example/**', route => {
      const path = new URL(route.request().url()).pathname;
      requests.push(path);
      const headers = { 'access-control-allow-origin': '*' };
      if (path === '/private') return route.fulfill({ status: 403, headers, body: 'denied' });
      if (path === '/post') return route.fulfill({ headers, contentType: 'text/html', body:
        '<meta property="og:video" content="/video.mp4?temporary=1"><script>window.untrustedReferenceRan=true</script><img src="https://media.example/tracker">' });
      if (path === '/video.mp4') return route.fulfill({ headers, contentType: 'video/mp4', body: bytes });
      return route.abort();
    });
    await page.goto(`${app.url}/?view=design&panel=video`);
    const button = name => page.getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog', { name: '简报 / 参考片创作' });
    const selection = page.getByLabel('选择剪辑项目', { exact: true });
    const getProject = async () => engine.handle('project_get', { projectId: await selection.inputValue() });
    await button('简报 / 参考片创作').click();
    await dialog.getByLabel('新项目名称').fill('分镜计划');
    await dialog.getByLabel('创作简报', { exact: true }).fill('开场\n细节展示');
    await dialog.getByLabel('参考视频或社媒链接').fill('https://media.example/private');
    await button('读取参考链接').click();
    await dialog.getByRole('alert').getByText(/登录|跨域/).waitFor();
    await button('改用文字简报').click();
    assert.equal(await dialog.getByLabel('创作简报', { exact: true }).inputValue(), '开场\n细节展示');
    await button('按简报创建分镜项目').click();
    await dialog.waitFor({ state: 'detached' });
    const plan = await getProject();
    assert.deepEqual(plan.production.shots.map(shot => [shot.description, shot.duration, shot.assetId]), [['开场', 15, null], ['细节展示', 15, null]]);
    assert.equal(plan.production.planApproval, undefined); assert.equal(plan.clips.length, 0);
    await button('简报 / 参考片创作').click();
    await dialog.getByLabel('新项目名称').fill('参考片重剪');
    await dialog.getByLabel('参考视频或社媒链接').fill('https://media.example/post');
    await button('读取参考链接').click();
    await dialog.getByLabel('参考片剪点').fill('2');
    await button('从参考片创建时间线').click();
    await dialog.waitFor({ state: 'detached' });
    await page.locator('.timeline-block').nth(1).waitFor();
    const start = await getProject();
    assert.notEqual(start.id, plan.id);
    assert.deepEqual(start.clips.map(clip => [clip.start, clip.sourceIn, clip.duration]), [[0, 0, 2], [2, 2, 2]]);
    assert.deepEqual(await readFile(start.assets[0].path), bytes);
    assert.ok(!JSON.stringify(start).includes('temporary=1'));
    assert.deepEqual(requests, ['/private', '/post', '/video.mp4']);
    assert.equal(await page.evaluate(() => window.untrustedReferenceRan), undefined);
    await page.getByLabel('参考片对照').selectOption(start.assets[0].id);
    await page.getByLabel('时间线播放头秒数').fill('1.5');
    await page.waitForFunction(() => {
      const video = document.querySelector('video[aria-label="参考片同步画面"]');
      return video?.muted && video.readyState >= 2 && Math.abs(video.currentTime - 1.5) < 0.01;
    });
    await page.getByLabel('参考片对照').selectOption('');

    await page.getByLabel('信息卡 / 关键词').fill('本周重点');
    await button('生成信息卡素材').click();
    const assets = page.getByRole('combobox', { name: '添加时间线素材' });
    await assets.getByRole('option', { name: /信息卡-/ }).waitFor({ state: 'attached' });
    const editor = page.locator('.video-composition-timeline');
    await editor.locator('summary').click();
    const mode = editor.getByLabel('编辑操作');
    const setRange = async (start, end) => {
      await editor.getByLabel('时段开始 / 秒').fill(start);
      await editor.getByLabel('时段结束 / 秒').fill(end);
    };
    await mode.selectOption('volume');
    await editor.getByLabel('修改范围').selectOption('clip:0');
    await setRange('0.5', '1.5');
    await button('应用时段修改').click();
    await page.locator('.timeline-block').nth(3).waitFor();
    assert.equal(await button('生成信息卡素材').isDisabled(), true);
    await button('撤销剪辑').click();
    assert.equal(await page.locator('.timeline-block').count(), 2);
    await button('重做剪辑').click();
    await mode.selectOption('pip');
    const card = (await getProject()).assets.find(asset => asset.kind === 'image');
    await editor.getByLabel('叠加素材').selectOption(card.id);
    await editor.getByLabel('画中画位置', { exact: true }).selectOption('top-left');
    await setRange('1', '2.5');
    await button('加入组合画面').click();
    const preview = page.locator('.timeline-preview-stage img');
    await preview.waitFor();
    const rect = await preview.evaluate(image => {
      const frame = image.parentElement.getBoundingClientRect(), box = image.getBoundingClientRect();
      return { width: box.width / frame.width, left: (box.left - frame.left) / frame.width };
    });
    assert.ok(Math.abs(rect.width - 0.28) < 0.005 && Math.abs(rect.left - 0.04) < 0.005);
    await button('保存编排').click();
    await page.locator('.timeline-editing-area > p[role=status]').filter({ hasText: /已保存 · 修订/ }).waitFor();
    const saved = await getProject();
    assert.deepEqual(saved.clips.slice(0, 4).map(c => [c.start, c.sourceIn, c.volume]), [[0, 0, 1], [0.5, 0.5, 0], [1.5, 1.5, 1], [2, 2, 1]]);
    assert.equal(saved.clips[4].pip.corner, 'top-left');
    assert.equal(saved.clips[4].track, 1);
    await page.reload();
    await page.getByLabel('时间线播放头秒数').fill('1.5');
    await preview.waitFor();
    assert.equal((await getProject()).id, saved.id);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close(); await app.close(); await engine.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
