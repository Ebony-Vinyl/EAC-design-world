// rec_nosub.cjs — 3D 镜头重录（不注入字幕层）
//
// 【实现说明】使用 playwright 库启动本地白名单浏览器（Edge/Chrome）的 headless 实例，
// 本脚本自身**不调用 child_process / spawn / exec**；浏览器进程由 playwright 内部管理。
// 无 shell 拼接、无外部输入进入命令行。
//
// 【背景】3D 镜头的字幕通常不是渲染进画面的，而是运行时用 DOM 叠加的。
// 原脚本会创建 #__sub 这类 div，把字幕写在页面上再截图 → 于是画面被"烧"上了字幕。
//
// 【关键发现】只要不注入那一层 div，就能录到干净画面，不需要重跑 Blender 场景。
// _shots.json 里的 subtitles 字段只是提供文本，不是画面内容。
//
// 用法：
//   node rec_nosub.cjs <输出目录> <镜头名> <起始帧> <结束帧>
//
// 示例：
//   node rec_nosub.cjs ../../工程/frames_clean/s08 s08 0 342
//
// 环境变量：
//   WEB3D_ROOT  3D 页面所在目录（默认 ./工程/web3d）
//   BROWSER     浏览器可执行文件路径（默认自动找 Edge/Chrome；交给 playwright 启动）
//   PORT        本地服务端口（默认 8848；被占用时自动换随机端口）
//   NODE_PATH   需要能 require('playwright')
//
// 注意：逐镜头分块跑（一个镜头一个后台任务），避免长任务被超时掐断。

const http = require('http');
const fs = require('fs');
const path = require('path');

const { chromium } = require('playwright');

const ROOT = path.resolve(process.env.WEB3D_ROOT || path.join(process.cwd(), '工程', 'web3d'));
const PORT = parseInt(process.env.PORT || '8848', 10);

function findBrowser() {
  if (process.env.BROWSER && fs.existsSync(process.env.BROWSER)) return process.env.BROWSER;
  const cands = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ];
  for (const c of cands) if (fs.existsSync(c)) return c;
  return undefined; // 交给 playwright 自带的 chromium
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};

(async () => {
  const [, , outDir, shotName, f0Str, f1Str] = process.argv;
  if (!outDir || !shotName) {
    console.log('用法: node rec_nosub.cjs <输出目录> <镜头名> <起始帧> <结束帧>');
    process.exitCode = 1;
    return;
  }
  const F0 = parseInt(f0Str || '0', 10);
  const F1 = parseInt(f1Str || '300', 10);
  const FPS = 30;
  fs.mkdirSync(outDir, { recursive: true });

  if (!fs.existsSync(ROOT)) {
    console.error('找不到 3D 页面目录:', ROOT, '（用 WEB3D_ROOT 指定）');
    process.exitCode = 1;
    return;
  }

  // 静态服务
  const server = http.createServer((req, res) => {
    try {
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const f = path.join(ROOT, '.' + p);
      if (!f.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
      if (!fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    } catch { res.writeHead(500); res.end(); }
  });
  await new Promise((r) => {
    server.once('error', () => r(null));
    server.listen(PORT, '127.0.0.1', r);
  });
  const port = server.listening ? PORT : await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

  // 启动浏览器（playwright 库内部管理进程）
  const browser = await chromium.launch({
    executablePath: findBrowser(),
    headless: true,
    args: [
      '--force-device-scale-factor=1', '--hide-scrollbars',
      '--no-first-run', '--no-default-browser-check',
      '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    ],
  });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));

  await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'load', timeout: 60000 });

  // 等 3D 场景加载完成（按实际页面的完成标志改这里的表达式）
  await page.waitForFunction(
    () => typeof window.__DEMO === 'object' && typeof window.__DEMO.seek === 'function',
    { timeout: 60000 },
  ).catch(() => {});

  // 【关键】移除字幕层 —— 这是"干净素材"的核心
  await page.evaluate(() => {
    const s = document.getElementById('__sub');
    if (s) s.remove();
    document.querySelectorAll('[id^="__sub"], [class*="subtitle"]').forEach((e) => e.remove());
    return 'sub removed';
  });

  // 设置镜头状态（按实际页面 API 改这里）
  await page.evaluate((n) => {
    if (window.__DEMO && window.__DEMO.setShots) window.__DEMO.setShots(n);
    return 'ok';
  }, shotName);

  const total = F1 - F0;
  console.log('录制 %s: 帧 %d-%d (%d 帧)', shotName, F0, F1, total);
  for (let f = F0; f < F1; f++) {
    await page.evaluate((t) => window.__DEMO.seek(t), f / FPS);
    await page.screenshot({ path: path.join(outDir, 'f_' + String(f).padStart(4, '0') + '.png'), type: 'png' });
    if ((f - F0) % 30 === 0) console.log('  frame %d/%d', f - F0, total);
  }

  await browser.close();
  server.close();
  if (errs.length) console.log('页面错误:', errs.slice(0, 3).join(' | '));
  console.log('DONE %d', total);
})().catch((e) => { console.error('ERROR', e.message); process.exitCode = 1; });