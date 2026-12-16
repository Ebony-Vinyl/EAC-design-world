#!/usr/bin/env node
/**
 * audit_overlaps.mjs —— HTML 卡片模块级重叠扫描（包围盒两两求交）
 *
 * 联络表缩略图看不出 20–30px 的遮挡，抽帧又容易抽在动画未完成的时刻。
 * 本脚本按最终静止时刻取元素包围盒，直接报出重叠对。
 *
 * 用法:
 *   node scripts/audit_overlaps.mjs --root "工程/图形"
 *   node scripts/audit_overlaps.mjs --root "工程/图形" --at 0.9
 *   node scripts/audit_overlaps.mjs --root "工程/图形" --cards "s08.html:8.5,s10.html:11"
 *
 * 参数:
 *   --root   卡片目录（默认 ./工程/图形）
 *   --at     扫描时刻占 __DUR 的比例（默认 0.9，即动画基本完成时）
 *   --cards  指定卡片与时刻（逗号分隔 name:seconds），覆盖 --at
 *   --json   输出 JSON
 *
 * 过滤规则:
 *   1) 面积 > 90% 画面的全屏装饰层跳过（网格/渐变/星空）
 *   2) 互为父子包含关系的元素对跳过（正常嵌套）
 *   3) 透明度为 0、尺寸 < 4px 的元素跳过
 *
 * 退出码: 0 无重叠 / 1 发现重叠 / 2 运行错误
 *
 * 说明: 本文件用 .mjs，因为 eac-design-world 的 package.json 声明了
 *       "type": "module"，同目录下的 .js 会被当作 ESM，无法用 require。
 *
 * 依赖: playwright（NODE_PATH 指向 eac-design-world/node_modules）
 *       Edge 路径可用环境变量 BROWSER 覆盖
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// ESM 不认 NODE_PATH，用 createRequire 桥接（与 render_frames.js 同一套解析方式）
const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (e) {
  console.error('需要 playwright：设置 NODE_PATH 指向 eac-design-world/node_modules');
  process.exit(2);
}

const args = process.argv.slice(2);
const getArg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ROOT = path.resolve(getArg('--root', '工程/图形'));
const AT = parseFloat(getArg('--at', '0.9'));
const CARDS_ARG = getArg('--cards', '');
const AS_JSON = args.includes('--json');
const MIN_OVERLAP = 4;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.json': 'application/json',
};

function findBrowser() {
  if (process.env.BROWSER && fs.existsSync(process.env.BROWSER)) return process.env.BROWSER;
  const cands = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
  ];
  for (const c of cands) if (fs.existsSync(c)) return c;
  return undefined;
}

if (!fs.existsSync(ROOT)) { console.error('目录不存在:', ROOT); process.exit(2); }

const cards = CARDS_ARG
  ? CARDS_ARG.split(',').map((s) => {
      const [n, t] = s.split(':');
      return { file: n.trim(), at: t ? parseFloat(t) : null };
    })
  : fs.readdirSync(ROOT)
      .filter((f) => /\.html?$/i.test(f))
      // 模板壳不是卡片：文件名含 tpl，或正文含 {{...}} 占位（如 tpl.html / pane.tpl.html）
      .filter((f) => {
        if (/tpl/i.test(f)) return false;
        try { return !/\{\{[^}]*\}\}/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')); }
        catch { return true; }
      })
      .sort()
      .map((f) => ({ file: f, at: null }));

const server = http.createServer((req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, '.' + p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); return res.end();
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch { res.writeHead(500); res.end(); }
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const browser = await chromium.launch({ executablePath: findBrowser(), headless: true,
  args: ['--force-device-scale-factor=1', '--hide-scrollbars'] });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });

const report = [];
let bad = 0;

for (const c of cards) {
  const file = c.file;
  if (!fs.existsSync(path.join(ROOT, file))) { console.log('跳过（不存在）:', file); continue; }
  try {
    await page.goto(`http://127.0.0.1:${port}/${file.replace(/\\/g, '/')}`, { waitUntil: 'load', timeout: 45000 });
    await page.waitForFunction(() => window.__ready === true, { timeout: 25000 });
    await page.evaluate(async () => {
      const vs = [...document.querySelectorAll('video')];
      await Promise.all(vs.map((v) => new Promise((res) => {
        if (v.readyState >= 1) return res();
        v.addEventListener('loadedmetadata', res, { once: true });
        v.addEventListener('error', res, { once: true });
        setTimeout(res, 5000);
      })));
    });
    const dur = await page.evaluate(() => window.__DUR || 10);
    const t = c.at !== null ? c.at : Math.min(dur - 0.2, dur * AT);
    await page.evaluate((tt) => window.__seek(tt), t);
    await page.waitForTimeout(120);

    const boxes = await page.evaluate(() => {
      const out = [];
      const all = [...document.querySelectorAll('body *')];
      const seen = new Set();
      // 稳定标识：有 id 用 id；否则用 data-mod / 类名 + 同签名序号，保证无 id 元素也能参与求交
      const sig = (el) => {
        const cls = typeof el.className === 'string' && el.className.trim()
          ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
        return el.tagName.toLowerCase() + cls;
      };
      const counter = new Map();
      for (const el of all) {
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        if (st.visibility === 'hidden' || parseFloat(st.opacity) === 0) continue;
        if (r.width < 4 || r.height < 4) continue;
        if (r.width * r.height > 1920 * 1080 * 0.9) continue;   // 全屏装饰层
        // 无文字元素（光晕/线条/箭头/轮廓）：装饰件，跳过
        if (!el.textContent || el.textContent.trim().length === 0) continue;
        // 低透明度水印（如背景大字）：跳过
        const op = parseFloat(st.opacity);
        if (!isNaN(op) && op < 0.35) continue;
        // 透明容器（无背景无边框、含子元素）：包围盒含外边距，不可靠，跳过
        const bg = st.backgroundColor || '';
        const hasBg = bg !== 'transparent' && !/rgba\(0,\s*0,\s*0,\s*0\)/.test(bg);
        const hasBorder = parseFloat(st.borderTopWidth) > 0 || parseFloat(st.borderLeftWidth) > 0;
        if (el.children.length > 0 && !hasBg && !hasBorder) continue;
        // 无 id 时生成可读标识（data-mod 优先），并加序号避免同名混淆
        let name;
        if (el.id) name = '#' + el.id;
        else {
          const s = sig(el);
          const n = (counter.get(s) || 0) + 1;
          counter.set(s, n);
          name = s + (n > 1 ? '[' + n + ']' : '');
          if (el.hasAttribute('data-mod')) name += '*';
        }
        if (seen.has(name)) continue;
        seen.add(name);
        out.push({ id: name, x: Math.round(r.x), y: Math.round(r.y),
                   r: Math.round(r.right), b: Math.round(r.bottom) });
      }
      return out;
    });

    const contains = (A, B, tol = 2) =>
      A.x <= B.x + tol && A.y <= B.y + tol && A.r >= B.r - tol && A.b >= B.b - tol;

    const pairs = [];
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const A = boxes[i], B = boxes[j];
        if (contains(A, B) || contains(B, A)) continue;         // 任意层级嵌套（装饰/子块）
        const ox = Math.min(A.r, B.r) - Math.max(A.x, B.x);
        const oy = Math.min(A.b, B.b) - Math.max(A.y, B.y);
        if (ox > MIN_OVERLAP && oy > MIN_OVERLAP) pairs.push({ a: A.id, b: B.id, w: ox, h: oy });
      }
    }

    report.push({ file, t: +t.toFixed(2), boxes: boxes.length, overlaps: pairs });
    console.log(`== ${file} @t=${t.toFixed(2)}  ${pairs.length ? 'OVERLAP' : 'OK'}  (${boxes.length} 元素)`);
    for (const p of pairs) {
      const A = boxes.find((x) => x.id === p.a);
      console.log(`   ${p.a}(${A.x},${A.y}-${A.r},${A.b}) x ${p.b}  ${p.w}x${p.h}px`);
      bad++;
    }
  } catch (e) {
    console.log(`== ${file}  ERR ${String(e.message).slice(0, 120)}`);
    bad++;
  }
}

await browser.close();
server.close();

if (AS_JSON) console.log(JSON.stringify(report, null, 1));
console.log(bad ? `\n发现 ${bad} 处重叠` : '\n全部通过：无模块级重叠');
process.exit(bad ? 1 : 0);