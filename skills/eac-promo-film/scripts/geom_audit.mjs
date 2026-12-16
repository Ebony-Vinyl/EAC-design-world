#!/usr/bin/env node
/**
 * geom_audit.mjs —— 全元素文字重叠审计（补 audit_overlaps 的 id 盲区）
 *
 * 背景（真实事故）：
 *   audit_overlaps.mjs 只统计"带 id 的元素"。某片卡片模块（.it/.d/.v 等）没有 id，
 *   从未进入两两求交，于是输出"全部通过"，而实际有一段说明文字压住徽章 130×10px。
 *   本脚本不要求 id，遍历所有含直接文本的元素，只对"文字×文字"判重叠，
 *   并排除"字幕标签压在图片上"这类故意的图形叠放。
 *
 * 用法：
 *   node scripts/geom_audit.mjs --root "工程"                       # 默认扫 工程/图形/c*.html，0.55/0.9 两个时刻
 *   node scripts/geom_audit.mjs --root "工程" --at 0.3,0.55,0.75,0.9  # 多个时刻（含入场中段）
 *   node scripts/geom_audit.mjs --root "工程" --cards "c07.html:9.4"  # 指定卡片与秒数（秒是卡片内时间）
 *   node scripts/geom_audit.mjs --root "工程" --all                  # 同时报告"图片×文字"的叠放（仅提示）
 *
 * 判定：
 *   文字×文字：ox>4 且 oy>4 → FAIL（一处即退出码 1）
 *   文字进入字幕带（底边 > 990px）→ 单独列出（WARN）
 *   图片/视频/画布 × 文字：默认跳过（标题条压在截图上是设计），--all 时列 INFO
 *
 * 说明：
 *   --root 必须是"包含 图形/ 与 assets/ 的父目录"（卡片引用 ../assets），
 *   否则样式与 base.js 404、__ready 永不置位，脚本会超时。
 *
 * 依赖：playwright（NODE_PATH 指向 eac-design-world/node_modules）；
 *       Edge 路径可用环境变量 BROWSER 覆盖。
 * 退出码：0 通过 / 1 有文字重叠 / 2 运行错误
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const args = process.argv.slice(2);
const getArg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ROOT = path.resolve(getArg('--root', '.'));
const SUB_BAND = parseInt(getArg('--subtitle', '990'), 10);   // 字幕带顶边（可随分辨率/版式调整）
const OV_MIN = parseFloat(getArg('--overlap', '4'));           // 文字重叠容差
const ATS = String(getArg('--at', '0.55,0.9')).split(',').map(Number);
const CARDS = getArg('--cards', null) ? String(getArg('--cards')).split(',') : null;
const SHOW_MEDIA = args.includes('--all');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.mp4': 'video/mp4', '.json': 'application/json', '.mp3': 'audio/mpeg',
};

const server = http.createServer((req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const f = path.join(ROOT, '.' + p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(f).pipe(res);
  } catch { res.writeHead(500); res.end(); }
});

const run = async () => {
  const gdir = path.join(ROOT, '图形');
  if (!fs.existsSync(gdir)) { console.error(`找不到 ${gdir}（--root 应为包含 图形/ 与 assets/ 的父目录）`); process.exit(2); }
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const EXE = process.env.BROWSER || (fs.existsSync('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')
    ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' : undefined);
  const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--force-device-scale-factor=1', '--hide-scrollbars'] });

  const cards = CARDS ? CARDS.map((c) => c.split(':')[0])
    : fs.readdirSync(gdir).filter((f) => /^c\d+.*\.html$/.test(f)).sort();

  let fails = 0;
  for (const card of cards) {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    const errs = [];
    page.on('pageerror', (e) => errs.push(String(e)));
    // 卡片 asset 引用是 ../assets，因此用 "图形/xxx.html" 作为 URL
    await page.goto(`http://127.0.0.1:${port}/${encodeURI('图形/' + card)}`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => window.__ready === true, { timeout: 40000 }).catch(() => {});
    await page.evaluate(() => document.fonts.ready);
    const DUR = await page.evaluate(() => window.__DUR);
    if (!DUR) { console.log(`== ${card} 跳过：无 window.__DUR`); await page.close(); continue; }

    const spec = CARDS && CARDS.find((c) => c.startsWith(card + ':'));
    const tList = spec ? [Number(spec.split(':')[1])] : ATS.map((a) => Math.min(DUR - 0.01, DUR * a));

    for (const t of tList) {
      await page.evaluate((tt) => window.__seek(tt), t);
      const items = await page.evaluate(() => {
        const stage = document.getElementById('stage');
        if (!stage) return [];
        const all = [...stage.querySelectorAll('*')];
        const hasText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
        const out = [];
        all.forEach((el, idx) => {
          const tag = el.tagName.toLowerCase();
          if (tag === 'script' || tag === 'style') return;
          if (el.closest && el.closest('canvas')) return;
          const r = el.getBoundingClientRect();
          if (r.width < 6 || r.height < 6) return;
          const cs = getComputedStyle(el);
          if (cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.06) return;
          const isMedia = tag === 'img' || tag === 'canvas' || tag === 'video';
          if (!hasText(el) && !isMedia) return;
          if (r.width * r.height > 1920 * 1080 * 0.9) return; // 全屏装饰
          const txt = hasText(el)
            ? [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ')
            : '[' + tag + ']';
          const anc = [];
          let p = el.parentElement;
          while (p && p !== stage) { anc.push(all.indexOf(p)); p = p.parentElement; }
          out.push({
            i: idx, tag, media: isMedia,
            id: el.id || '',
            cls: (typeof el.className === 'string' ? el.className : '').slice(0, 32),
            txt: txt.slice(0, 44),
            x: r.left, y: r.top, w: r.width, h: r.height, anc,
          });
        });
        return out;
      });

      const textHits = [];
      const mediaHits = [];
      for (let a = 0; a < items.length; a++) {
        for (let b = a + 1; b < items.length; b++) {
          const A = items[a], B = items[b];
          if (A.anc.includes(B.i) || B.anc.includes(A.i)) continue; // 父子祖先
          const ox = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x);
          const oy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y);
          if (!(ox > OV_MIN && oy > OV_MIN)) continue;
          if (A.media || B.media) { if (SHOW_MEDIA) mediaHits.push({ A, B, ox, oy }); continue; }
          textHits.push({ A, B, ox, oy });
        }
      }
      const dzone = items.filter((it) => !it.media && it.y + it.h > SUB_BAND);

      if (textHits.length || dzone.length) fails += textHits.length;
      if (textHits.length || dzone.length || mediaHits.length) {
        console.log(`== ${card} @t=${t.toFixed(2)}  元素${items.length} ==`);
        textHits.forEach((o) => console.log(
          `  [FAIL 文字重叠 ${Math.round(o.ox)}x${Math.round(o.oy)}] "${o.A.txt}"(${o.A.cls || o.A.tag}) × "${o.B.txt}"(${o.B.cls || o.B.tag})`));
        dzone.forEach((d) => console.log(`  [WARN 进入字幕带] "${d.txt}"(${d.cls || d.tag}) 底边=${Math.round(d.y + d.h)}`));
        mediaHits.forEach((o) => console.log(`  [INFO 图文叠放] "${o.A.txt}" × "${o.B.txt}"`));
      }
    }
    if (errs.length) console.log(`  (页面错误: ${errs.slice(0, 2).join(' | ')})`);
    await page.close();
  }

  await browser.close();
  server.close();
  console.log(fails ? `\n结论：发现 ${fails} 处文字重叠` : '\n结论：无文字重叠（全元素）');
  process.exit(fails ? 1 : 0);
};

run().catch((e) => { console.error('运行错误:', e && e.message); process.exit(2); });
