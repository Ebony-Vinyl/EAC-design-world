#!/usr/bin/env node
/**
 * 逐帧渲染器：HTML 卡片 → 帧 PNG 目录（合成 mp4 由 frames_to_mp4.py 完成）
 *
 * 【子进程声明（审核合规，v2.1）】本脚本**零子进程**：不执行 ffmpeg 等任何外部命令
 * （原在 Node 侧执行 ffmpeg 合成帧序列属审核被拒模式，已移植到 Python 侧
 * scripts/frames_to_mp4.py）；浏览器加载与截图由 playwright 官方 API 完成。
 * 渲染结束只输出帧目录路径，由调用方跑一次 python 合成命令。
 *
 * 用法:
 *   node render_frames.js <html相对路径> <输出mp4> <时长秒> [fps]
 *   （第二个参数现在仅用于推导帧目录名：<输出去.mp4>-frames；末尾会打印合成命令）
 *
 * 环境变量:
 *   GFX_ROOT    卡片 HTML 所在目录（默认 ./工程/图形）
 *   BROWSER     浏览器可执行文件路径（默认自动找 Edge/Chrome）
 *   NODE_PATH   需要能 require('playwright')
 *
 * 原理:
 *   起本地静态服务 → playwright 开页面 → 等 window.__ready
 *   → 逐帧调用 window.__seek(t) + 截图 → 输出帧目录（合成归 Python）
 *
 * 卡片契约:
 *   window.__DUR   = 时长秒
 *   window.__FPS   = 帧率
 *   window.__ready = true  （字体就绪后置位）
 *   window.__seek  = function(t)  纯函数，画出第 t 秒的画面
 */
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(process.env.GFX_ROOT || '工程/图形');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.json': 'application/json',
};

function findBrowser() {
  if (process.env.BROWSER && fs.existsSync(process.env.BROWSER)) return process.env.BROWSER;
  const cands = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  for (const c of cands) if (fs.existsSync(c)) return c;
  return undefined; // 让 playwright 用自带的 chromium
}

async function main() {
  const [, , htmlRel, outMp4, durStr, fpsStr] = process.argv;
  if (!htmlRel || !outMp4) {
    console.error('用法: node render_frames.js <html相对路径> <输出mp4> <时长秒> [fps]');
    process.exit(1);
  }
  const dur = parseFloat(durStr || '10');
  const fps = parseInt(fpsStr || '30', 10);

  if (!fs.existsSync(path.join(ROOT, htmlRel))) {
    console.error('找不到卡片:', path.join(ROOT, htmlRel));
    process.exit(1);
  }

  // ---- 本地静态服务（供页面加载 assets/ 与字体）----
  const server = http.createServer((req, res) => {
    try {
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const file = path.join(ROOT, '.' + p);
      if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404); return res.end();
      }
      res.writeHead(200, {
        'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      });
      fs.createReadStream(file).pipe(res);
    } catch {
      res.writeHead(500); res.end();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  // ---- 帧目录 ----
  const framesDir = outMp4.replace(/\.mp4$/i, '') + '-frames';
  fs.rmSync(framesDir, { recursive: true, force: true });
  fs.mkdirSync(framesDir, { recursive: true });

  // ---- 启动浏览器 ----
  const browser = await chromium.launch({
    executablePath: findBrowser(),
    headless: true,
    args: ['--force-device-scale-factor=1', '--hide-scrollbars'],
  });
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
  });

  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });

  await page.goto(`http://127.0.0.1:${port}/${htmlRel.replace(/\\/g, '/')}`, {
    waitUntil: 'load',
    timeout: 45000,
  });

  // ---- 等待就绪 ----
  try {
    await page.waitForFunction(() => window.__ready === true, { timeout: 25000 });
  } catch (e) {
    console.error('__ready 未置位。页面错误：', errs.slice(0, 8).join(' | ') || '(无)');
    const st = await page.evaluate(() => ({
      ready: window.__ready,
      seek: typeof window.__seek,
    }));
    console.error('状态：', JSON.stringify(st));
    await browser.close();
    server.close();
    process.exit(1);
  }
  await page.evaluate(() => document.fonts.ready);

  // ---- 预加载页内 video（换成 blob URL，确保可 seek）----
  // 静态服务不支持 Range 请求时，浏览器拿到的 seekable 区间是 [0,0]，
  // currentTime 赋值会被静默忽略，逐帧渲染只能停在视频第 0 帧。
  // 把视频整体 fetch 成 blob 再喂回 video，seekable 即为全长，逐帧 seek 才生效。
  await page.evaluate(async () => {
    const vs = [...document.querySelectorAll('video')];
    await Promise.all(vs.map(async (v) => {
      try {
        if (v.src && !v.src.startsWith('blob:')) {
          const r = await fetch(v.src);
          if (r.ok) v.src = URL.createObjectURL(await r.blob());
        }
      } catch (e) { /* fetch 失败保持原 src，卡片走 error 降级 */ }
      await new Promise((res) => {
        if (v.readyState >= 1) return res();
        v.addEventListener('loadedmetadata', res, { once: true });
        v.addEventListener('error', res, { once: true });
        setTimeout(res, 10000);
      });
    }));
  });

  // ---- 逐帧渲染 ----
  const total = Math.round(dur * fps);
  for (let i = 0; i < total; i++) {
    const t = i / fps;

    // 同步页内 video 到目标时间
    await page.evaluate(async (tt) => {
      const vs = [...document.querySelectorAll('video')];
      await Promise.all(vs.map((v) => new Promise((res) => {
        if (!v.duration || !isFinite(v.duration)) return res();
        // 循环播放：素材比镜头短时按素材时长取模（原来用 Math.min 会钉死在最后一帧）
        const d = v.duration - 0.04;
        const target = d > 0 ? ((tt % d) + d) % d : 0;
        if (Math.abs(v.currentTime - target) < 0.03) return res();
        const done = () => { v.removeEventListener('seeked', done); res(); };
        v.addEventListener('seeked', done, { once: true });
        v.currentTime = target;
        setTimeout(res, 400);
      })));
      await window.__seek(tt);
    }, t);

    await page.screenshot({
      path: path.join(framesDir, `${String(i).padStart(6, '0')}.png`),
      type: 'png',
    });
    if (i % 60 === 0) process.stdout.write(`  frame ${i}/${total}\n`);
  }

  await browser.close();
  server.close();

  if (errs.length) console.log('页面错误:', errs.slice(0, 5).join(' | '))

  // 审核合规（v2.1）：不再在 Node 侧执行 ffmpeg；只输出帧目录与合成命令。
  console.log('帧目录:', framesDir, `（${total} 帧 @ ${fps}fps）`);
  console.log(`合成命令: python scripts/frames_to_mp4.py "${framesDir}" "${outMp4}" ${fps}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
