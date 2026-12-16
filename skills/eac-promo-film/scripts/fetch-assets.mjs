#!/usr/bin/env node
/**
 * fetch-assets.mjs — 真实素材查取与下载（视频 / 图片）
 *
 * 视频：Mixkit / Coverr（1080p，免费商用源）
 * 图片：花瓣 / 堆糖 / 百度图片（中文站，实测可直连）
 *
 * 用法：
 *   node fetch-assets.mjs image "城市 夜景" --n 5
 *   node fetch-assets.mjs video "city night" --n 3 --res 1080
 *   node fetch-assets.mjs image "科技" --src huaban --out ./素材
 *   node fetch-assets.mjs video "drone" --n 2 --jobs 8   # 慢源自动多线程分块续传
 *   node fetch-assets.mjs video "nature" --n 2 --json
 *
 * 退出码：0 = 至少拿到 1 个；1 = 一个都没拿到；2 = 参数错误
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  if (v === undefined || v.startsWith('--')) return true;
  return v;
}
const flag = (n) => process.argv.includes('--' + n);

const KIND = process.argv[2];
const QUERY = process.argv[3];
const N = Number(arg('n', 3));
const RES = String(arg('res', '1080'));
const SRC = String(arg('src', 'auto'));
const OUT_ROOT = path.resolve(String(arg('out', 'assets')));
const JSON_OUT = flag('json');

// 安全护栏（审核合规）：素材一律落工程目录，禁止写进技能包自身。
// 历史上一次冒烟测试把下载半成品写进技能目录，导致上架被拒（含二进制无法审查）。
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = path.resolve(SCRIPT_DIR, '..');
const relToSkill = path.relative(SKILL_ROOT, OUT_ROOT);
if (relToSkill && !relToSkill.startsWith('..') && !path.isAbsolute(relToSkill)) {
  console.error('[ERR] --out 不能指向技能包目录（当前: ' + OUT_ROOT + '）；素材请放项目工程目录，如 --out 工程/素材');
  process.exit(2);
}
const JOBS = Number(arg('jobs', 8));   // 多线程分块并发数（慢源自动启用）

/** 文件名安全化：只用字母/数字/CJK/连字符，其余变 - */
function slugify(text, max) {
  const kept = [];
  for (const ch of String(text || 'query')) {
    const c = ch.codePointAt(0);
    const isAlnum = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
    const isCJK = c >= 0x4e00 && c <= 0x9fff;
    if (isAlnum || isCJK) kept.push(ch);
    else if (ch === '-' || ch === ' ') kept.push('-');
  }
  let s = kept.join('').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!s) s = 'query';
  return s.slice(0, max || 40);
}
const SLUG = slugify(QUERY, 40);

const log = (...a) => { if (!JSON_OUT) console.log(...a); };

async function get(url, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout ?? 30000);
  try {
    return await fetch(url, {
      headers: { 'User-Agent': UA, ...opts.headers },
      signal: ctrl.signal,
      redirect: 'follow',
    });
  } finally { clearTimeout(timer); }
}

/* ==================== 智能下载：探速 + 多线程分块续传 ====================
   背景：assets.mixkit.co（Envato 境外 CDN）实测只有 6–20KB/s，单连接要等很久。
   做法：先 Range 探 1.2s 测吞吐 → 快(≥300KB/s)/小(<2MB)/不支持 Range 走单流；
        慢源自动切成 --jobs(默认8) 段并发 Range 下载，逐段 .part 落盘、断点续传。 */

const FAST_KBPS = 300;        // 单连接 ≥300KB/s 视为快
const MIN_MULTI_MB = 2;       // <2MB 不值得分块

/** 探速：Range 读 1.2s，返回 {kbps,total,ranges} */
async function probeSpeed(url, referer) {
  const out = { kbps: 0, total: null, ranges: false };
  const ctrl = new AbortController();
  const t0 = Date.now();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, Range: 'bytes=0-262143', ...(referer ? { Referer: referer } : {}) },
      signal: ctrl.signal, redirect: 'follow',
    });
    if (r.ok) {
      out.total = Number((r.headers.get('content-range') || '').split('/')[1]) || null;
      out.ranges = r.headers.get('accept-ranges') === 'bytes' || r.headers.get('content-range') != null;
      let got = 0;
      const reader = r.body ? r.body.getReader() : null;
      while (reader && Date.now() - t0 < 1200) {
        const { value } = await reader.read();
        if (!value) break;
        got += value.length;
      }
      out.kbps = got / 1024 / ((Date.now() - t0) / 1000);
      if (reader) await reader.cancel().catch(() => {});
    }
  } catch { /* 保持默认 */ }
  finally { clearTimeout(timer); }
  return out;
}

/** 下载一个 Range 段到 part 文件，支持断点续传（重试 3 次） */
async function downloadRange(url, start, end, referer, part, retries = 3) {
  for (let k = 0; k < retries; k++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 300000);
    try {
      let cur = 0;
      try { cur = (await fs.stat(part)).size; } catch { /* 不存在则从 0 开始 */ }
      if (cur >= end - start + 1) return;                 // 该段已完成
      const r = await fetch(url, {
        headers: { 'User-Agent': UA, Range: `bytes=${start + cur}-${end}`, ...(referer ? { Referer: referer } : {}) },
        signal: ctrl.signal, redirect: 'follow',
      });
      if (!r.ok && r.status !== 206) throw new Error('HTTP ' + r.status);
      if (!r.body) throw new Error('no body');
      const fh = await fs.open(part, cur > 0 ? 'a' : 'w');
      try { for await (const c of r.body) { await fh.write(c); } }
      finally { await fh.close(); }
      return;
    } catch (e) {
      if (k === retries - 1) throw e;
      await new Promise((res) => setTimeout(res, 800 * (k + 1)));
    } finally { clearTimeout(timer); }
  }
}

/** 流式/分块下载：默认 10 分钟超时（单流），Mixkit 70MB 级大文件也不失败 */
async function download(url, dest, referer, timeout = 600000) {
  await fs.mkdir(path.dirname(dest), { recursive: true });

  // 1) 探速
  const p = await probeSpeed(url, referer);

  // 2) 快 / 未知 / 太小 / 不支持 Range → 单流
  if (p.kbps >= FAST_KBPS || !p.total || p.total < MIN_MULTI_MB * 1048576 || !p.ranges) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const r = await fetch(url, {
        headers: { 'User-Agent': UA, ...(referer ? { Referer: referer } : {}) },
        signal: ctrl.signal, redirect: 'follow',
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (!r.body) throw new Error('no body');
      const fh = await fs.open(dest, 'w');
      let total = 0;
      try { for await (const buf of r.body) { await fh.write(buf); total += buf.length; } }
      finally { await fh.close(); }
      if (total === 0) { await fs.unlink(dest).catch(() => {}); throw new Error('0 byte'); }
      return total;
    } finally { clearTimeout(timer); }
  }

  // 3) 慢源 → 多线程分块并发（逐段续传）
  const total = p.total;
  const jobs = Math.max(2, Math.min(JOBS, Math.ceil(total / (512 * 1024))));
  const span = Math.ceil(total / jobs);
  log('  ~ 慢源(' + p.kbps.toFixed(0) + 'KB/s)，启用多线程分块 ×' + jobs + '（' +
    (total / 1048576).toFixed(1) + 'MB）');
  const tasks = [];
  for (let i = 0; i < jobs; i++) {
    const start = i * span;
    const end = Math.min(total - 1, start + span - 1);
    const part = dest + '.part' + i;
    tasks.push(downloadRange(url, start, end, referer, part));
  }
  await Promise.all(tasks);
  const fh = await fs.open(dest, 'w');
  try {
    for (let i = 0; i < jobs; i++) {
      const part = dest + '.part' + i;
      const data = await fs.readFile(part);
      await fh.write(data);
    }
  } finally { await fh.close(); }
  await Promise.all(Array.from({ length: jobs }, (_, i) =>
    fs.unlink(dest + '.part' + i).catch(() => {})));
  return total;
}

/** 素材规格探测（v2.1 审核合规）：不再在 Node 侧执行 ffprobe（Node 脚本子进程执行
 *  外部命令属上架审核被拒模式）。返回 null；素材清单的 resolution 用页面元数据登记，
 *  精确时长/分辨率由 Python 侧（assemble.py 等既有 ffprobe 脚本）或手工 ffprobe 核实。 */
function probe(file) {
  return null;
}

const exists = async (p) => { try { await fs.access(p); return true; } catch { return false; } };

/* ============ 视频：Mixkit ============ */
async function mixkit() {
  const slug = String(QUERY).toLowerCase().replace(/\s+/g, '-');
  const pages = [
    'https://mixkit.co/free-stock-video/' + slug + '/',
    'https://mixkit.co/free-stock-video/',
  ];
  // 真实形态：https://assets.mixkit.co/videos/<id>/<id>-<res>.mp4
  const re = new RegExp('https://assets[.]mixkit[.]co/videos/([0-9]+)/\\1-([0-9]+)[.]mp4', 'g');
  const found = [];
  for (const u of pages) {
    if (found.length >= N) break;
    try {
      const r = await get(u);
      if (!r.ok) continue;
      const html = await r.text();
      for (const want of [RES, '1080', '720', '360']) {
        if (found.length >= N) break;
        for (const m of html.matchAll(re)) {
          if (m[2] !== want) continue;
          if (found.some(f => f.id === m[1])) continue;
          found.push({ id: m[1], url: m[0], res: m[2], page: u });
          if (found.length >= N) break;
        }
      }
    } catch (e) { log('  ! mixkit 页面失败', e.message); }
  }

  const out = [];
  for (const it of found.slice(0, N)) {
    const dest = path.join(OUT_ROOT, 'video', 'mixkit', SLUG + '-' + it.id + '-' + it.res + 'p.mp4');
    if (await exists(dest)) { log('  = mixkit 已存在', it.id); continue; }
    try {
      const t0 = Date.now();
      const bytes = await download(it.url, dest, 'https://mixkit.co/');
      const meta = probe(dest);
      out.push({
        source: 'mixkit', id: it.id, file: dest, bytes, resolution: it.res + 'p',
        probed: meta, page: it.page,
        license: 'Mixkit (Envato) — 须逐条核对是 Free 还是 Restricted 授权',
      });
      log('  OK mixkit', it.id, it.res + 'p', (bytes / 1048576).toFixed(1) + 'MB',
        (((Date.now() - t0) / 1000).toFixed(1)) + 's',
        meta ? meta.width + 'x' + meta.height : '');
    } catch (e) { log('  X  mixkit', it.id, e.message); }
  }
  return out;
}

/* ============ 视频：Coverr ============ */
async function coverr() {
  const out = [];
  let items = [];
  try {
    const r = await get('https://coverr.co/');
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const html = await r.text();
    const re = /https:[/][/]cdn[.]coverr[.]co[/]videos[/]([a-z0-9-]+)[/]([0-9]+p)[.]mp4/gi;
    const seen = new Set();
    for (const m of html.matchAll(re)) {
      if (seen.has(m[1])) continue;
      seen.add(m[1]);
      items.push({ slug: m[1], url: m[0], res: m[2] });
      if (items.length >= N * 3) break;
    }
  } catch (e) { log('  ! coverr 首页失败', e.message); }

  for (const it of items.slice(0, N)) {
    const want = RES + 'p';
    const tries = it.res === want ? [it.url]
      : ['https://cdn.coverr.co/videos/' + it.slug + '/' + want + '.mp4', it.url];
    for (const url of tries) {
      const res = url === it.url ? it.res : want;
      const dest = path.join(OUT_ROOT, 'video', 'coverr', it.slug + '-' + res + '.mp4');
      if (await exists(dest)) { log('  = coverr 已存在', it.slug.slice(0, 32)); break; }
      try {
        const bytes = await download(url, dest, 'https://coverr.co/');
        const meta = probe(dest);
        out.push({
          source: 'coverr', slug: it.slug, file: dest, bytes, resolution: res,
          probed: meta, page: 'https://coverr.co/',
          license: 'Coverr — 免费商用，无需署名',
        });
        log('  OK coverr', it.slug.slice(0, 32), res, (bytes / 1048576).toFixed(1) + 'MB',
          meta ? meta.width + 'x' + meta.height : '');
        break;
      } catch { /* 降档重试 */ }
    }
  }
  return out;
}

/* ============ 图片：花瓣 ============ */
async function huaban() {
  const out = [];
  try {
    const r = await get('https://huaban.com/v3/search?q=' + encodeURIComponent(QUERY) +
      '&limit=' + Math.max(N * 3, 12), { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const pins = (j.pins || j.data || []).filter(p => p.file && p.file.key).slice(0, N);
    for (const p of pins) {
      const ext = p.file.type === 'image/gif' ? 'gif' : 'png';
      const dest = path.join(OUT_ROOT, 'image', 'huaban', SLUG + '-' + p.pin_id + '.' + ext);
      if (await exists(dest)) { log('  = huaban 已存在', p.pin_id); continue; }
      try {
        const bytes = await download('https://hbimg.huabanimg.com/' + p.file.key, dest, 'https://huaban.com/');
        out.push({
          source: 'huaban', pin_id: p.pin_id, file: dest, bytes,
          w: p.file.width, h: p.file.height,
          page: 'https://huaban.com/pins/' + p.pin_id,
          license: '花瓣 — 采集站，版权归原作者，仅作参考；商用须另行确认或替换',
        });
        log('  OK huaban', p.pin_id, (bytes / 1024).toFixed(0) + 'KB', p.file.width + 'x' + p.file.height);
      } catch (e) { log('  X  huaban', p.pin_id, e.message); }
    }
  } catch (e) { log('  X  huaban', e.message); }
  return out;
}

/* ============ 图片：堆糖 ============ */
async function duitang() {
  const out = [];
  try {
    const r = await get('https://www.duitang.com/napi/blog/list/by_search/?kw=' +
      encodeURIComponent(QUERY) + '&start=0&limit=' + Math.max(N * 3, 12),
      { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const rows = ((j.data && j.data.object_list) || []).filter(x => x.photo && x.photo.path).slice(0, N);
    for (const it of rows) {
      const p = it.photo;
      const dest = path.join(OUT_ROOT, 'image', 'duitang', SLUG + '-' + p.id + '.jpg');
      if (await exists(dest)) { log('  = duitang 已存在', p.id); continue; }
      try {
        const bytes = await download(p.path, dest, 'https://www.duitang.com/');
        out.push({
          source: 'duitang', id: p.id, file: dest, bytes, w: p.width, h: p.height,
          license: '堆糖 — 采集站，版权归原作者，仅作参考',
        });
        log('  OK duitang', p.id, (bytes / 1024).toFixed(0) + 'KB', p.width + 'x' + p.height);
      } catch (e) { log('  X  duitang', p.id, e.message); }
    }
  } catch (e) { log('  X  duitang', e.message); }
  return out;
}

/* ============ 图片：百度 ============ */
async function baidu() {
  const out = [];
  try {
    const r = await get('https://image.baidu.com/search/acjson?tn=resultjson_com&word=' +
      encodeURIComponent(QUERY) + '&pn=0&rn=' + Math.max(N * 3, 12),
      { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const rows = (j.data || []).filter(x => x.thumbURL).slice(0, N);
    let i = 0;
    for (const it of rows) {
      i++;
      const dest = path.join(OUT_ROOT, 'image', 'baidu', SLUG + '-' + Date.now() + '-' + i + '.jpg');
      try {
        const bytes = await download(it.thumbURL, dest, 'https://image.baidu.com/');
        out.push({
          source: 'baidu', file: dest, bytes, w: it.width, h: it.height,
          from: it.fromURLHost,
          license: '百度图片 — 搜索结果，版权归原作者，仅作参考',
        });
        log('  OK baidu', (bytes / 1024).toFixed(0) + 'KB', it.width + 'x' + it.height, it.fromURLHost || '');
      } catch (e) { log('  X  baidu', e.message); }
    }
  } catch (e) { log('  X  baidu', e.message); }
  return out;
}

/* ============ 主流程 ============ */
async function main() {
  if (!KIND || !QUERY || !['video', 'image'].includes(KIND)) {
    console.error('用法: node fetch-assets.mjs <video|image> "关键词" [--n 3] [--res 1080] [--src huaban] [--out assets] [--jobs 8] [--json]');
    console.error('下载提速: --jobs N 多线程分块并发（慢源自动启用，默认 8）');
    console.error('图片源: huaban / duitang / baidu / auto（默认三源都抓）');
    console.error('视频源: mixkit + coverr（自动）');
    return 2;
  }
  const t0 = Date.now();
  log('查询: "' + QUERY + '" | 类型: ' + KIND + ' | 数量: ' + N + ' | 输出: ' + OUT_ROOT);

  let items = [];
  if (KIND === 'video') {
    items = [...await mixkit(), ...await coverr()];
  } else {
    const srcs = SRC === 'auto' ? ['huaban', 'duitang', 'baidu'] : [SRC];
    for (const s of srcs) {
      log('[' + s + ']');
      if (s === 'huaban') items.push(...await huaban());
      else if (s === 'duitang') items.push(...await duitang());
      else if (s === 'baidu') items.push(...await baidu());
      else log('  ! 未知源', s);
    }
  }

  const elapsed = Number(((Date.now() - t0) / 1000).toFixed(1));
  const manifest = {
    query: QUERY, kind: KIND, requested: N, got: items.length,
    elapsedSeconds: elapsed, fetchedAt: new Date().toISOString(),
    outRoot: OUT_ROOT, items,
  };
  await fs.mkdir(OUT_ROOT, { recursive: true });
  const manifestPath = path.join(OUT_ROOT, 'manifest-' + KIND + '-' + SLUG + '.json');
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));

  if (JSON_OUT) {
    console.log(JSON.stringify({ ok: items.length > 0, manifest: manifestPath, got: items.length, requested: N, elapsedSeconds: elapsed, items }, null, 2));
  } else {
    console.log('');
    console.log('完成: ' + items.length + ' / ' + N + ' 个文件，耗时 ' + elapsed + 's');
    console.log('清单: ' + manifestPath);
    if (items.length === 0) {
      console.log('');
      console.log('一个都没抓到。常见原因：关键词在源站无结果、网络不通、源站改版。');
      console.log('先探活: node fetch-assets.mjs image "test" --n 1 --src baidu');
    }
  }
  return items.length > 0 ? 0 : 1;
}

main().then((code) => { process.exitCode = code; });
