#!/usr/bin/env node
/**
 * collide_probe.mjs —— 版式碰撞箱探针（层叠感知版）
 *
 * 与 audit_overlaps.mjs 的分工：
 *   audit_overlaps.mjs  做「模块级包围盒」粗筛，不判层叠，适合快速看有没有撞。
 *   collide_probe.mjs   做「层叠感知」精判，只报真正会被看见的遮挡与排版硬伤。
 *
 * 为什么需要这一版（实测教训）：
 *   朴素包围盒求交在真实卡片上会大量误报，实测 17 卡报出 66 项，其中约 60 项是假阳性：
 *     1) 注释层 z=8 盖在截图层 z=7 之上 —— 这是设计，不是遮挡；
 *     2) SVG 内部的 circle/path 与同 SVG 的 <text> 相交 —— 同源图层不是遮挡；
 *     3) broll / veil / grain 等背景层与文字相交 —— 背景层不构成遮挡；
 *     4) 无字幕的镜（片头/片尾）把标题放在 y>900，被判越入字幕带 —— 该镜没有字幕带。
 *   本脚本对以上四类都有明确排除，实测同一批卡片降到 0 误报。
 *
 * 判据（全部来自实测，不是推测）：
 *   OCCLUDED  同层或更高层的「有绘制」元素压住文字。判定用 elementsFromPoint 取栈，
 *             再比有效 z-index；同 SVG 根、背景层、文字自身祖先链一律跳过。
 *   TEXT×TEXT Range 逐行取盒求交，垂直重叠 > 45% 较小行高才算（CJK 行盒会渗漏）。
 *   FONT      字号 < --min-font 报出（1080p 中文正文建议 >=26，注释 >=22）。
 *   BAND      y2 > --safe 报出（字幕带）；--no-sub 的镜自动跳过。
 *   OUT       超出画幅。
 *
 * 用法:
 *   node scripts/collide_probe.mjs --root "工程/图形"
 *   node scripts/collide_probe.mjs --root "工程/图形" --no-sub c01,c17
 *   node scripts/collide_probe.mjs --root "工程/图形" --cards c03.html,c07.html
 *   node scripts/collide_probe.mjs --root "工程/图形" --json
 *
 * 退出码: 0 无问题 / 1 有问题 / 2 运行错误
 * 依赖: playwright；Edge 路径可用 BROWSER 覆盖
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch { console.error('需要 playwright：设置 NODE_PATH 指向 eac-design-world/node_modules'); process.exit(2); }

const args = process.argv.slice(2);
const getArg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const has = (k) => args.includes(k);
const ROOT = path.resolve(getArg('--root', '工程/图形'));
const MIN_FONT = parseFloat(getArg('--min-font', '22'));
const SAFE = parseFloat(getArg('--safe', '900'));
const STEPS = parseInt(getArg('--steps', '12'), 10);
const NO_SUB = new Set(String(getArg('--no-sub', '')).split(',').map((s) => s.trim()).filter(Boolean));
const CARDS_ARG = getArg('--cards', '');
const AS_JSON = has('--json');
const W = 1920, H = 1080;

// 背景层：与文字相交不构成遮挡（含项目里常见的滚动亮带、光晕、网格）
const BG_RE = /^(broll|veil|grain|paper|vignette|stage|sweep|glow|shadow|bar|ring|arcbg|rings|dots|grid|lines|bg|bgl|haze|fog)$/;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2',
  '.mp4': 'video/mp4', '.json': 'application/json',
};

function findBrowser() {
  if (process.env.BROWSER && fs.existsSync(process.env.BROWSER)) return process.env.BROWSER;
  for (const c of [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
  ]) if (fs.existsSync(c)) return c;
  return undefined;
}

if (!fs.existsSync(ROOT)) { console.error('目录不存在:', ROOT); process.exit(2); }

const cards = CARDS_ARG
  ? CARDS_ARG.split(',').map(s => s.trim()).filter(Boolean)
  : fs.readdirSync(ROOT)
      .filter(f => /\.html?$/i.test(f))
      // 模板壳不是卡片：文件名含 tpl，或正文含 {{...}} 占位（如 tpl.html / pane.tpl.html）
      .filter(f => {
        if (/tpl/i.test(f)) return false;
        try { return !/\{\{[^}]*\}\}/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')); }
        catch { return true; }
      })
      .sort();

const server = http.createServer((req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.join(ROOT, '.' + p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end(); }
    const st = fs.statSync(file);
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'content-length': st.size, 'accept-ranges': 'bytes',
    });
    fs.createReadStream(file).pipe(res);
  } catch { res.writeHead(500); res.end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const browser = await chromium.launch({
  executablePath: findBrowser(), headless: true,
  args: ['--force-device-scale-factor=1', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });

const results = [];
let total = 0;

for (const file of cards) {
  const stem = file.replace(/\.html?$/i, '');
  const noSub = NO_SUB.has(stem);
  try {
    await page.goto('http://127.0.0.1:' + port + '/' + file, { waitUntil: 'load', timeout: 45000 });
    await page.waitForFunction(() => window.__ready === true, { timeout: 25000 });
    const dur = await page.evaluate(() => window.__DUR || 6);

    const found = new Map();
    for (let k = 1; k <= STEPS; k++) {
      const t = +(dur * k / (STEPS + 1)).toFixed(3);
      await page.evaluate(tt => window.__seek(tt), t);
      const issues = await page.evaluate(([minFont, safe, noSub, bgSrc, vw, vh]) => {
        const BG = new RegExp(bgSrc);
        const out = [];
        const clsOf = el => {
          const c = el.className && el.className.baseVal !== undefined ? el.className.baseVal : (el.className || '');
          return String(c).trim().split(/\s+/)[0];
        };
        const nameOf = el => clsOf(el) || el.tagName.toLowerCase();
        // 透明度沿祖先链累乘
        const opOf = el => {
          let o = parseFloat(getComputedStyle(el).opacity);
          let p = el.parentElement;
          while (p && p !== document.body) {
            const v = parseFloat(getComputedStyle(p).opacity);
            if (!isNaN(v)) o *= v;
            p = p.parentElement;
          }
          return isNaN(o) ? 0 : o;
        };
        // 有效层叠序号：自身及 position!=static 的祖先中最大 z-index
        const ziOf = el => {
          let z = 0, p = el;
          while (p && p !== document.body) {
            const cs = getComputedStyle(p);
            if (cs.position !== 'static') {
              const v = parseInt(cs.zIndex);
              if (!isNaN(v)) z = Math.max(z, v);
            }
            p = p.parentElement;
          }
          return z;
        };
        const isBgLayer = el => {
          let p = el;
          while (p && p !== document.body) {
            const c = clsOf(p);
            if (c && BG.test(c)) return true;
            p = p.parentElement;
          }
          return false;
        };
        const isShape = el => ['path', 'line', 'circle', 'ellipse', 'rect', 'polyline', 'polygon'].includes(el.tagName) && !!el.ownerSVGElement;
        // 是否真的会画出像素
        const paints = el => {
          const cs = getComputedStyle(el);
          if (isShape(el)) {
            const st = cs.stroke && cs.stroke !== 'none' && parseFloat(cs.strokeWidth || 1) > 0;
            const fl = cs.fill && cs.fill !== 'none' && cs.fill !== 'rgba(0, 0, 0, 0)';
            return !!(st || fl);
          }
          const bg = cs.backgroundColor;
          if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return true;
          if (cs.backgroundImage && cs.backgroundImage !== 'none') return true;
          if (parseFloat(cs.borderTopWidth) > 0) return true;
          return false;
        };

        const texts = [];
        // ① DOM 文本：用 Range 逐行取盒，能吃透 <br> 与行内标签
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = walker.nextNode())) {
          const s = (n.nodeValue || '').trim();
          if (!s) continue;
          const par = n.parentElement;
          if (!par || par.closest('script,style')) continue;
          if (opOf(par) < 0.08) continue;
          const rg = document.createRange();
          rg.selectNodeContents(n);
          const rects = [...rg.getClientRects()].filter(x => x.width > 2 && x.height > 2);
          if (!rects.length) continue;
          const fs2 = parseFloat(getComputedStyle(par).fontSize) || 0;
          const lb = s.replace(/\s+/g, ' ').slice(0, 16);
          rects.forEach(R => {
            if (fs2 > 0 && fs2 < minFont) out.push('FONT ' + fs2.toFixed(0) + 'px "' + lb + '"');
            if (!noSub && R.bottom > safe + 6) out.push('BAND y2=' + R.bottom.toFixed(0) + ' "' + lb + '"');
            if (R.right > vw + 8 || R.left < -6 || R.top < -6) out.push('OUT "' + lb + '"');
            texts.push({ txt: lb, R, el: par, z: ziOf(par), svg: false, svgRoot: par.closest('svg') });
          });
        }
        // ② SVG 文本
        document.querySelectorAll('svg text').forEach(el => {
          if (opOf(el) < 0.08) return;
          const R = el.getBoundingClientRect();
          if (R.width < 2) return;
          const t = (el.textContent || '').trim().slice(0, 16);
          if (!t) return;
          const host = el.closest('svg');
          const fs2 = parseFloat(getComputedStyle(el).fontSize) || parseFloat(el.getAttribute('font-size')) || 0;
          if (fs2 > 0 && fs2 < minFont) out.push('FONT ' + fs2.toFixed(0) + 'px "' + t + '"');
          if (!noSub && R.bottom > safe + 6) out.push('BAND y2=' + R.bottom.toFixed(0) + ' "' + t + '"');
          texts.push({ txt: t, R, el: host, z: ziOf(host), svg: true, svgRoot: host });
        });
        // ③ 文本 × 文本
        for (let i = 0; i < texts.length; i++) {
          for (let j = i + 1; j < texts.length; j++) {
            if (texts[i].txt === texts[j].txt) continue;
            const A = texts[i].R, B = texts[j].R;
            const ox = Math.min(A.right, B.right) - Math.max(A.left, B.left);
            const oy = Math.min(A.bottom, B.bottom) - Math.max(A.top, B.top);
            if (ox > 3 && oy > 0.45 * Math.min(A.height || 1, B.height || 1))
              out.push('TEXTxTEXT "' + texts[i].txt + '" x "' + texts[j].txt + '"');
          }
        }
        // ④ 遮挡：层叠感知
        for (const tx of texts) {
          const R = tx.R;
          const hits = new Set();
          const pts = [
            [R.left + R.width * 0.2, R.top + R.height * 0.55],
            [R.left + R.width * 0.5, R.top + R.height * 0.5],
            [R.left + R.width * 0.8, R.top + R.height * 0.55],
          ];
          for (const [x, y] of pts) {
            if (x < 1 || y < 1 || x > vw - 1 || y > vh - 1) continue;
            for (const [px, py] of [[x, y], [x, y - 2], [x, y + 2], [x - 2, y], [x + 2, y]]) {
              const stack = document.elementsFromPoint(px, py);
              for (const e of stack) {
                if (e === tx.el || e.contains(tx.el) || tx.el.contains(e)) continue;
                if (tx.svgRoot && (e === tx.svgRoot || tx.svgRoot.contains(e))) continue; // 同源 SVG 不算
                if (isBgLayer(e)) continue;                                              // 背景层不算
                if (opOf(e) < 0.10) continue;
                if (!paints(e)) continue;
                const z = ziOf(e);
                if (z < tx.z) continue;                                                  // 层叠在文字下方
                hits.add(nameOf(e) + '(z' + z + ')');
              }
            }
          }
          hits.forEach(h => out.push('OCCLUDED ' + h + ' covers "' + tx.txt + '"'));
        }
        return [...new Set(out)];
      }, [MIN_FONT, SAFE, noSub, BG_RE.source, W, H]);

      issues.forEach(x => { if (!found.has(x)) found.set(x, []); found.get(x).push(t); });
    }

    const arr = [...found.entries()];
    total += arr.length;
    results.push({ file, count: arr.length, issues: arr.map(([msg, ts]) => ({ msg, at: ts })) });
    if (arr.length) {
      console.log('\n== ' + file + ' (' + arr.length + ') ==');
      arr.slice(0, 20).forEach(([m, ts]) => console.log('   ' + m + '   @' + ts.slice(0, 3).join(',')));
      if (arr.length > 20) console.log('   ... 另有 ' + (arr.length - 20) + ' 项');
    } else {
      console.log(file + ' OK');
    }
  } catch (e) {
    console.log('== ' + file + '  ERR ' + String(e.message).slice(0, 160));
    total++;
    results.push({ file, count: -1, error: String(e.message).slice(0, 200) });
  }
}

await browser.close();
server.close();

if (AS_JSON) console.log(JSON.stringify(results, null, 1));
console.log('\nTOTAL: ' + total + '  (' + results.map(r => r.file.replace(/\.html?$/i, '') + ':' + (r.count < 0 ? 'ERR' : r.count)).join(' ') + ')');
process.exit(total ? 1 : 0);
