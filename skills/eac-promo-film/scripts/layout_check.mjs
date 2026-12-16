#!/usr/bin/env node
// layout_check.mjs v3 —— 模块化版式四项检测 + 可配置分区 + 未标注卡兜底
//
// 相比 v2 的变化：
//   1. 阈值不再硬编码：--profile / --zones / --width/--height / --slack 均可覆盖
//   2. 分区判定改为「交集面积占比最大者」，不再用中心点单点（横跨 A/B 的大模块不再误判）
//   3. 未标注 data-mod 的卡自动降级为「全元素文字重叠」检测，不再静默只报 WARN
//   4. P0 > 2 由 WARN 改为 FAIL（与文档口径一致）
//   5. 冗余判定覆盖「模块自带直接文本」的情况（用 Range 取文本真实渲染框，而非元素框）
//
// 用法:
//   node scripts/layout_check.mjs --root "工程/图形/cards" --at 0.9
//   node scripts/layout_check.mjs --root "…" --mode f --at 0.5 --cards "c02.html:5,c13.html:12.5"
//   node scripts/layout_check.mjs --root "…" --profile vertical        # 竖屏 9:16
//   node scripts/layout_check.mjs --root "…" --profile exhibition      # 展厅远看
//   node scripts/layout_check.mjs --root "…" --zones my-zones.json     # 完全自定义
//   node scripts/layout_check.mjs --root "…" --json
//
// 退出码: 0 全过(可含 WARN) / 1 有 FAIL / 2 运行错误
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch (e) { console.error('需要 playwright：设置 NODE_PATH 指向 eac-design-world/node_modules'); process.exit(2); }

const args = process.argv.slice(2);
const getArg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ROOT = path.resolve(getArg('--root', '工程/图形/cards'));
const AT = parseFloat(getArg('--at', '0.9'));
const MODE = getArg('--mode', 'focus');
const PROFILE = getArg('--profile', '');
const ZONES_FILE = getArg('--zones', '');
const CARDS_ARG = getArg('--cards', '');
const AS_JSON = args.includes('--json');

// ---------- 画布与分区配置 ----------
// 分区不是固定真理：它随「播放场景（会议室/展厅/竖屏/汇报）+ 所用模板的版式骨架 + 本镜内容」变化。
// 默认值只是 1920×1080 焦点式的起点，实际项目应通过 --profile / --zones 覆盖。
const W = parseInt(getArg('--width', '1920'), 10);
const H = parseInt(getArg('--height', '1080'), 10);

// 内置分区预设（坐标按 1920×1080 定义，其他分辨率自动按比例缩放）
const PROFILES = {
  // 会议室循环/汇报投屏：中央偏上首视，底部留字幕带
  focus: {
    subtitleY: 935, headerY: 100,
    zones: { A: [420, 200, 1500, 600], B: [100, 100, 1820, 850] },
  },
  // 双栏信息卡：左上黄金角为首视（左文右图 / 左图右文）
  f: {
    subtitleY: 935, headerY: 100,
    zones: { A: [100, 150, 980, 700], B: [100, 100, 1820, 850] },
  },
  // 展厅大屏：观众 3-5 米外，首视区更大更居中，边缘信息更难被看到
  exhibition: {
    subtitleY: 940, headerY: 90,
    zones: { A: [320, 160, 1600, 700], B: [80, 80, 1840, 880] },
  },
  // 手机竖屏 9:16：首视在上三分之一
  vertical: {
    width: 1080, height: 1920,
    subtitleY: 1660, headerY: 140,
    zones: { A: [80, 300, 1000, 900], B: [40, 140, 1040, 1600] },
  },
  // 汇报投屏：投影对比度低，首视收窄到中段
  projection: {
    subtitleY: 930, headerY: 110,
    zones: { A: [480, 240, 1440, 620], B: [140, 110, 1780, 840] },
  },
};

function loadZones() {
  // 优先级：--zones 文件 > --profile 预设 > --mode 兼容 > focus
  let cfg = null;
  if (ZONES_FILE) {
    cfg = JSON.parse(fs.readFileSync(path.resolve(ZONES_FILE), "utf-8"));
  } else if (PROFILE && PROFILES[PROFILE]) {
    cfg = PROFILES[PROFILE];
  } else if (PROFILES[MODE]) {
    cfg = PROFILES[MODE];
  } else {
    cfg = PROFILES.focus;
  }
  // 文件里可带自定义分辨率
  const cw = cfg.width || W, ch = cfg.height || H;
  const sx = cw === 1920 ? 1 : cw / 1920;
  const sy = ch === 1080 ? 1 : ch / 1080;
  const sc = (r) => [Math.round(r[0] * sx), Math.round(r[1] * sy), Math.round(r[2] * sx), Math.round(r[3] * sy)];
  return {
    W: cw, H: ch,
    subtitleY: Math.round(cfg.subtitleY * sy),
    headerY: Math.round(cfg.headerY * sy),
    zones: Object.fromEntries(Object.entries(cfg.zones).map(([k, v]) => [k, sc(v)])),
  };
}
const ZC = loadZones();

// ---------- 阈值（可覆盖） ----------
// 冗余阈值随字号体系与分辨率变；默认值是 1920×1080、正文 30px 档的经验值。
const SLACK = (getArg('--slack', '') || '').split(',').map(Number).filter((n) => !Number.isNaN(n));
const SLACK_WARN = SLACK[0] || 36;
const SLACK_WARN_RATIO = SLACK[1] || 0.12;
const SLACK_FAIL = SLACK[2] || 72;
const SLACK_FAIL_RATIO = SLACK[3] || 0.25;
const OVERLAP_MIN = parseFloat(getArg('--overlap', '4'));
const OVERFLOW_TOL = parseFloat(getArg('--overflow', '4'));
const GAP_MIN = SLACK_WARN;   // 间隙安全线沿用冗余 WARN 阈值，保持一致口径

// 分区判定：按「A > B > C」的注意力序，取模块覆盖率达到阈值的最高区。
// 不用中心点单点（横跨 A/B 会误判），也不用纯面积最大（完全落在 B 内的模块无区分度）。
// 阈值：模块与某区交集 / 模块面积 >= 0.35 才算「落在这个区」；D 区单独按 50% 判。
function zoneOf(m) {
  const interArea = (r) => {
    const ox = Math.min(m.x + m.w, r[2]) - Math.max(m.x, r[0]);
    const oy = Math.min(m.y + m.h, r[3]) - Math.max(m.y, r[1]);
    return ox > 0 && oy > 0 ? ox * oy : 0;
  };
  const area = m.w * m.h || 1;
  // D 区：与字幕带/页眉带重叠面积过半
  const subTop = ZC.subtitleY, headBot = ZC.headerY;
  const dSub = Math.max(0, Math.min(m.y + m.h, ZC.H) - Math.max(m.y, subTop)) * m.w;
  const dHead = Math.max(0, Math.min(m.y + m.h, headBot) - Math.max(m.y, 0)) * m.w;
  if ((dSub + dHead) / area > 0.5) return "D";
  // 按 A > B 顺序判覆盖率；都不达标则 C
  for (const name of ["A", "B"]) {
    const r = ZC.zones[name];
    if (!r) continue;
    if (interArea(r) / area >= 0.35) return name;
  }
  return "C";
}

const MATCH = { "0A": "OK", "0B": "WARN", "0C": "FAIL", "0D": "FAIL",
                "1A": "OK", "1B": "OK", "1C": "WARN", "1D": "FAIL",
                "2A": "OK", "2B": "OK", "2C": "OK", "2D": "OK" };

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json' };

function findBrowser() {
  if (process.env.BROWSER && fs.existsSync(process.env.BROWSER)) return process.env.BROWSER;
  const cands = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  for (const c of cands) if (fs.existsSync(c)) return c;
  return null;
}

function startServer(root) {
  const srv = http.createServer((q, s) => {
    try {
      const p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
      const f = path.join(root, '.' + p);
      if (!f.startsWith(root) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { s.writeHead(404); return s.end(); }
      s.writeHead(200, { 'content-type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(f).pipe(s);
    } catch { s.writeHead(500); s.end(); }
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

// 页面内采集：模块数据 + 未标注卡的全元素文字框（兜底用）
async function collect(page) {
  return page.evaluate(() => {
    // 取元素的「真实内容框」：有直接文本时用 Range 量文本渲染范围，而非元素框
    const textRectOf = (el) => {
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (const n of el.childNodes) {
        if (n.nodeType !== 3 || !n.textContent.trim()) continue;
        const rg = document.createRange();
        rg.selectNodeContents(n);
        for (const b of rg.getClientRects()) {
          if (b.width < 1 || b.height < 1) continue;
          x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y);
          x2 = Math.max(x2, b.x + b.width); y2 = Math.max(y2, b.y + b.height);
        }
      }
      return x2 > x1 ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : null;
    };

    const mods = [];
    for (const m of document.querySelectorAll('[data-mod]')) {
      const r = m.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const content = [];
      const own = textRectOf(m);
      if (own) content.push(own);
      for (const el of m.querySelectorAll('*')) {
        if (el.closest('[data-mod]') !== m) continue;
        if (el.hasAttribute('data-deco')) continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
        if (['IMG', 'CANVAS', 'VIDEO'].includes(el.tagName)) {
          const b = el.getBoundingClientRect();
          if (b.width > 1 && b.height > 1) content.push({ x: b.x, y: b.y, w: b.width, h: b.height });
        } else {
          const t = textRectOf(el);
          if (t) content.push(t);
        }
      }
      const cls = typeof m.className === "string" && m.className ? "." + m.className.split(/\s+/).slice(0, 2).join(".") : "";
      mods.push({
        sel: (m.id ? '#' + m.id : '') + cls || m.tagName.toLowerCase(),
        p: m.dataset.p || '1',
        x: r.x, y: r.y, w: r.width, h: r.height,
        ownText: !!own, content,
      });
    }

    // 兜底数据：所有含直接文本的可见元素（不要求 data-mod / id）
    const texts = [];
    const stage = document.getElementById('stage') || document.body;
    for (const el of stage.querySelectorAll('*')) {
      if (el.hasAttribute('data-deco')) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
      const t = textRectOf(el);
      if (!t || t.w < 2 || t.h < 2) continue;
      const cls = typeof el.className === 'string' && el.className ? '.' + el.className.split(/\s+/).slice(0, 2).join('.') : '';
      texts.push({ sel: (el.id ? '#' + el.id : '') + cls || el.tagName.toLowerCase(), x: t.x, y: t.y, w: t.w, h: t.h });
    }
    return { mods, texts };
  });
}

function unionOf(rects) {
  const x1 = Math.min(...rects.map((r) => r.x)), y1 = Math.min(...rects.map((r) => r.y));
  const x2 = Math.max(...rects.map((r) => r.x + r.w)), y2 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

// 兜底：未标注卡的「文字×文字」重叠（与 geom_audit 同口径）
function fallbackTextOverlap(texts) {
  const fail = [], warn = [];
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
    const a = texts[i], b = texts[j];
    const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (ox > OVERLAP_MIN && oy > OVERLAP_MIN) {
      // 父子/包含关系跳过
      const contains = (p, q) => p.x <= q.x + 1 && p.y <= q.y + 1 && p.x + p.w >= q.x + q.w - 1 && p.y + p.h >= q.y + q.h - 1;
      if (contains(a, b) || contains(b, a)) continue;
      fail.push(`文字重叠 ${a.sel} × ${b.sel}  ${Math.round(ox)}×${Math.round(oy)}px → 重排`);
    }
  }
  for (const t of texts) {
    if (t.y + t.h > ZC.subtitleY) warn.push(`文字进入字幕带 ${t.sel}（底边 ${Math.round(t.y + t.h)} > ${ZC.subtitleY}）`);
  }
  return { fail, warn, checked: texts.length };
}

function checkCard(name, data) {
  const issues = { fail: [], warn: [], ok: [], counts: { P0: 0, P1: 0, P2: 0, A: 0, B: 0, C: 0, D: 0 }, fallback: false };
  const M = data.mods;

  // 兜底：未标注 data-mod 不再静默通过，自动跑文字重叠检测
  if (!M.length) {
    issues.fallback = true;
    const fb = fallbackTextOverlap(data.texts || []);
    issues.fail.push(...fb.fail);
    issues.warn.push(...fb.warn);
    issues.warn.push(`卡片未标注 data-mod —— 已自动降级为文字重叠检测（${fb.checked} 个文字块）；补标注后可做完整四项检查`);
    return issues;
  }
  for (const n of ['0', '1', '2']) issues.counts['P' + n] = M.filter((m) => m.p === n).length;

  M.forEach((m, i) => {
    const id = `模块${i + 1}(${m.sel || "-"})`;
    const box = { x: m.x, y: m.y, w: m.w, h: m.h };
    const z = zoneOf(m);
    issues.counts[z]++;

    // 1) 溢出  2) 冗余（ownText 也判，用文本真实渲染框）
    if (m.content.length) {
      const u = unionOf(m.content);
      if (u.x < m.x - OVERFLOW_TOL || u.y < m.y - OVERFLOW_TOL ||
          u.x + u.w > m.x + m.w + OVERFLOW_TOL || u.y + u.h > m.y + m.h + OVERFLOW_TOL) {
        issues.fail.push(`${id}[P${m.p}] 内容溢出碰撞箱：内容 ${Math.round(u.w)}×${Math.round(u.h)} 超出框 ${Math.round(m.w)}×${Math.round(m.h)}（容差 ${OVERFLOW_TOL}px）→ 改内容驱动尺寸或扩大容器`);
      } else {
        const slack = { 右: (m.x + m.w) - (u.x + u.w), 左: u.x - m.x, 下: (m.y + m.h) - (u.y + u.h), 上: u.y - m.y };
        for (const [side, px] of Object.entries(slack)) {
          if (px < SLACK_WARN) continue;
          const base = side === '左' || side === '右' ? u.w : u.h;
          const ratio = base > 0 ? px / base : 1;
          if (px >= SLACK_FAIL && ratio >= SLACK_FAIL_RATIO) {
            issues.fail.push(`${id}[P${m.p}] ${side}侧冗余 ${Math.round(px)}px（内容该向 ${Math.round(base)}px 的 ${(ratio * 100).toFixed(0)}%）→ 边框明显虚大，收紧容器或让内容撑满`);
          } else if (ratio >= SLACK_WARN_RATIO) {
            issues.warn.push(`${id}[P${m.p}] ${side}侧空隙 ${Math.round(px)}px（${(ratio * 100).toFixed(0)}%）偏大 → 可收紧`);
          }
        }
      }
    } else {
      issues.warn.push(`${id}[P${m.p}] 模块内无可见内容（纯空容器或全部为装饰）→ 建议检查`);
    }

    // 4) 分区匹配
    const verdict = MATCH[m.p + z] || "OK";
    const line = `${id}[P${m.p}] → ${z} 区`;
    if (verdict === "FAIL") issues.fail.push(`${line} —— 匹配失败：${m.p === "0" ? "核心内容落在低注意力区" : "内容进入字幕/页眉带"}`);
    else if (verdict === "WARN") issues.warn.push(`${line} —— 匹配欠优（${m.p === "0" ? "P0 未在 A 首视区" : "P1 内容在边缘区"}）`);
    else issues.ok.push(line);
  });

  // 3) 重叠
  for (let i = 0; i < M.length; i++) for (let j = i + 1; j < M.length; j++) {
    const a = M[i], b = M[j];
    const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (ox > OVERLAP_MIN && oy > OVERLAP_MIN) {
      issues.fail.push(`模块${i + 1}(${a.sel || "-"}) × 模块${j + 1}(${b.sel || "-"}) 重叠 ${Math.round(ox)}×${Math.round(oy)}px → 碰撞，重排`);
    }
  }
  // P0 过多：文档口径是"主题不清需回炉"，与 WARN 不符，改 FAIL
  if (issues.counts.P0 > 2) issues.fail.push(`P0 核心模块 ${issues.counts.P0} 个（>2）—— 主题不清，必须拆分镜头或降级部分模块`);
  return issues;
}

(async () => {
  const browserPath = findBrowser();
  if (!browserPath) { console.error('找不到 Edge/Chrome'); process.exit(2); }
  const srv = await startServer(ROOT);
  const port = srv.address().port;
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  let targets;
  if (CARDS_ARG) {
    targets = CARDS_ARG.split(',').map((s) => { const [f, t] = s.trim().split(':'); return { f, t: parseFloat(t) }; });
  } else {
    const all = fs.readdirSync(ROOT).filter((f) => /^c\d+.*\.html$/.test(f)).sort();
    targets = all.map((f) => ({ f, t: null }));
  }
  const report = { mode: MODE, profile: PROFILE || MODE, canvas: [ZC.W, ZC.H], zones: ZC, cards: [] };
  let hasFail = false, hasAny = false, fallbackCards = 0;
  for (const { f, t } of targets) {
    const page = await browser.newPage({ viewport: { width: ZC.W, height: ZC.H } });
    try {
      await page.goto(`http://127.0.0.1:${port}/${f}`, { waitUntil: "load", timeout: 30000 });
      await page.waitForFunction(() => window.__ready === true, { timeout: 15000 }).catch(() => {});
      let at = t;
      if (at == null) { const d = await page.evaluate(() => window.__DUR || 10); at = d * AT; }
      await page.evaluate((x) => window.__seek && window.__seek(x), at);
      const data = await collect(page);
      const issues = checkCard(f, data);
      hasAny = true;
      if (issues.fail.length) hasFail = true;
      if (issues.fallback) fallbackCards++;
      report.cards.push({ card: f, at: +at.toFixed(2), mods: data.mods.length, ...issues });
      if (!AS_JSON) {
        const head = data.mods.length
          ? `模块 ${data.mods.length} 个（P0×${issues.counts.P0} P1×${issues.counts.P1} P2×${issues.counts.P2}；A×${issues.counts.A} B×${issues.counts.B} C×${issues.counts.C} D×${issues.counts.D}）`
          : "未标注 data-mod（已降级为文字重叠检测）";
        console.log(`\n== ${f} @t=${at.toFixed(2)}  分区=${report.profile}  ${head} ==`);
        for (const l of issues.fail) console.log("  [FAIL] " + l);
        for (const l of issues.warn) console.log("  [WARN] " + l);
        if (!issues.fail.length && !issues.warn.length) console.log("  全部通过");
        else if (!issues.fail.length) console.log(`  （${issues.warn.length} 项 WARN 无 FAIL）`);
      }
    } catch (e) {
      report.cards.push({ card: f, error: String(e).slice(0, 120) });
      if (!AS_JSON) console.log(`\n== ${f} ==\n  [ERR] ${String(e).slice(0, 120)}`);
    }
    await page.close();
  }
  await browser.close(); srv.close();
  if (AS_JSON) console.log(JSON.stringify(report, null, 1));
  else {
    if (fallbackCards) console.log(`\n注意：${fallbackCards} 张卡未标注 data-mod，仅做了文字重叠检测（溢出/冗余/分区匹配未覆盖）`);
    console.log(`\n${hasFail ? "存在 FAIL，需修版后重跑" : (hasAny ? "无 FAIL" : "未发现可检卡片")}`);
  }
  process.exit(hasFail ? 1 : 0);
})();