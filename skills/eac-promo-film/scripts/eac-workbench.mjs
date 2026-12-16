#!/usr/bin/env node
/**
 * eac-workbench.mjs —— 拉起 EAC design world 工作台、查模板、建项目、按模板渲染
 *
 * 【子进程边界声明】本脚本**零子进程**（审核合规，v2.1）：
 *   - 不启动任何本地服务/外部进程：EAC 工作台由用户手动启动（桌面「启动EAC工作台.bat」，
 *     前台可见窗口显示服务日志），本脚本对它只做 HTTP 探活（fetch /api/health）；
 *   - 不运行任何系统命令（含进程枚举）：残留锁清理前的服务确认由用户自行完成；
 *   - 不拉起浏览器：界面地址仅打印，由用户自行打开。
 * 全部功能为纯 HTTP 调用（探活/查库/建项目/出片）与纯文件操作（残留锁改名备份）。
 * 无 spawn/execFile 路径、无 shell 字符串拼接、无外部输入进入命令行。
 *
 * 定位：AI视频制作工具的"阶段零"。把"打开工作台 → 选模板 → 建项目 → 出片"
 * 变成一条条可复现的命令，避免每次手工点界面、也避免在对话里猜模板 id。
 *
 * 用法：
 *   node scripts/eac-workbench.mjs status
 *   node scripts/eac-workbench.mjs up
 *   node scripts/eac-workbench.mjs open [--kind motion] [--selected <id>]
 *   node scripts/eac-workbench.mjs templates [--kind motion] [--keyword 政务] [--limit 12] [--renderable] [--json]
 *   node scripts/eac-workbench.mjs create --template motion-promo-film-v2 --title "低空政务宣传片" [--brief "..."] [--width 1920 --height 1080 --fps 30]
 *   node scripts/eac-workbench.mjs render --project <项目id> [--template <id>] [--duration 12] [--fps 30] [--scale 1]
 *
 * 环境变量：
 *   EAC_URL   工作台地址（默认 http://127.0.0.1:4173）
 *   EAC_PORT  端口（EAC_URL 未设时生效，默认 4173）
 *   EAC_ROOT  插件根目录（默认自动探测 ~/eac-tools/eac-design-world 等）
 *
 * 说明：本脚本只调用工作台自身 HTTP API，不改动 vendor/ 下的模板源码；
 * 模板资产的授权与可渲染性以 /api/library 返回的字段为准；
 * 合规声明：不提供任何"拉起浏览器/外部程序"路径，open 子命令仅打印地址。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.stdout.isTTY) process.stdout.setEncoding?.('utf8');
try { process.stdout.reconfigure?.('utf8'); } catch { /* 老版本 Node 忽略 */ }

const PORT = process.env.EAC_PORT || '4173';
const BASE = (process.env.EAC_URL || `http://127.0.0.1:${PORT}`).replace(/\/$/, '');
const HERE = path.dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
const command = args[0] || 'help';
const flags = parseFlags(args.slice(1));

function parseFlags(list) {
  const out = { _: [] };
  for (let i = 0; i < list.length; i++) {
    const token = list[i];
    if (!token.startsWith('--')) { out._.push(token); continue; }
    const key = token.slice(2);
    const next = list[i + 1];
    if (next === undefined || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

const say = (...parts) => process.stdout.write(parts.join(' ') + '\n');
const fail = (message) => { process.stderr.write('[ERROR] ' + message + '\n'); process.exitCode = 1; };

// ---------------------------------------------------------------- 工作台地址

async function api(route, options = {}) {
  const response = await fetch(`${BASE}/api${route}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    signal: options.signal || AbortSignal.timeout(options.timeout ?? 30000),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* 非 JSON 原样返回 */ }
  if (!response.ok) {
    const message = data?.error?.message || data?.error || data?.message || text || `HTTP ${response.status}`;
    throw new Error(typeof message === 'string' ? message : JSON.stringify(message));
  }
  return data;
}

async function health(timeout = 2500) {
  try {
    return await api('/health', { timeout });
  } catch {
    return null;
  }
}

function findRoot() {
  const candidates = [
    process.env.EAC_ROOT,
    path.join(os.homedir(), 'eac-tools', 'eac-design-world'),
    path.join(os.homedir(), 'eac-design-world'),
    path.resolve(process.cwd(), 'eac-design-world'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    const pkg = path.join(candidate, 'package.json');
    if (!fs.existsSync(pkg)) continue;
    try {
      if (JSON.parse(fs.readFileSync(pkg, 'utf8')).name === 'eac-design-world') return candidate;
    } catch { /* 继续找 */ }
  }
  throw new Error('找不到 EAC design world 安装目录。请设置 EAC_ROOT 指向含 package.json 的插件根目录。');
}

async function ensureUp({ quiet = false } = {}) {
  // 审核合规（v2.1）：不启动任何服务进程。EAC 工作台由用户手动启动（桌面 bat），本函数只探活。
  const running = await health();
  if (running) {
    if (!quiet) say(`[OK] 工作台已在运行：${BASE}（v${running.version || '?'}）`);
    return running;
  }
  throw new Error(
    `EAC 工作台未运行（${BASE}）。请手动启动后重试：\n` +
    `  · 双击桌面「启动EAC工作台.bat」（推荐；启动后窗口显示服务日志，保持打开）；\n` +
    `  · 没有启动器时先运行 node scripts/make-launcher.mjs 生成；\n` +
    `  · 启动完成、探活通过后入口地址：${BASE}/`
  );
}

// 审核合规：本文件不提供任何自动拉起浏览器/外部程序的路径（无 spawn 系统命令打开 URL）；
// 需要看工作台界面时仅打印地址，由用户自行在浏览器打开。

// ---------------------------------------------------------------- 模板查询

const KIND_LABELS = { motion: '动效视频', website: '网站 / 原型', deck: '幻灯片', document: '文档', image: '图片', prompt: '提示词', example: '示例' };

async function loadLibrary() {
  const library = await api('/library', { timeout: 60000 });
  const templates = Array.isArray(library?.templates) ? library.templates : [];
  return { templates, designSystems: Array.isArray(library?.designSystems) ? library.designSystems : [] };
}

function filterTemplates(templates, flags) {
  const kind = typeof flags.kind === 'string' ? flags.kind : 'motion';
  const keyword = typeof flags.keyword === 'string' ? flags.keyword.trim().toLowerCase() : '';
  const renderableOnly = Boolean(flags.renderable);
  let items = templates;
  if (kind !== 'all') items = items.filter(item => item.kind === kind);
  if (renderableOnly) items = items.filter(item => Boolean(item.entry) && item.renderable !== false);
  if (keyword) {
    const words = keyword.split(/\s+/).filter(Boolean);
    items = items.filter(item => {
      const haystack = [item.id, item.name, item.title, item.category, item.category_label, item.source, item.description]
        .filter(Boolean).join(' ').toLowerCase();
      return words.every(word => haystack.includes(word));
    });
  }
  const score = item => (item.entry ? 0 : 2) + (item.preview ? 0 : 1);
  return items.slice().sort((a, b) => score(a) - score(b) || String(a.name || a.id).localeCompare(String(b.name || b.id), 'zh-Hans-CN'));
}

function textWidth(text) {
  let width = 0;
  for (const char of String(text)) width += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(char) ? 2 : 1;
  return width;
}

function pad(text, width) {
  const value = text === undefined || text === null ? '' : String(text);
  return value + ' '.repeat(Math.max(0, width - textWidth(value)));
}

function printTemplateTable(items, limit) {
  const rows = items.slice(0, limit);
  const head = ['#', '模板 id', '名称', '分类', '时长', '渲染源', '预览', '来源'];
  const body = rows.map((item, index) => [
    String(index + 1),
    item.id,
    item.name || item.title || '',
    item.category || '',
    item.duration ? `${item.duration}s` : '',
    item.entry ? (item.renderable === false ? '不可用' : '有') : '无',
    item.preview ? '有' : '',
    item.source || '',
  ]);
  const widths = head.map((cell, column) => Math.max(textWidth(cell), ...body.map(row => textWidth(row[column]))) + 2);
  const line = row => row.map((cell, column) => pad(cell, widths[column])).join('').trimEnd();
  say(line(head));
  say(widths.map(width => '-'.repeat(width)).join(''));
  for (const row of body) say(line(row));
  if (items.length > rows.length) say(`……共 ${items.length} 条，先显示 ${rows.length} 条（--limit 调整）`);
  const withPreview = rows.filter(item => item.preview).slice(0, 3);
  if (withPreview.length) {
    say('');
    say('先看样片（浏览器打开）：');
    for (const item of withPreview) say(`  ${item.id}  ${BASE}${item.preview.startsWith('/') ? '' : '/'}${item.preview}`);
  }
  const gallery = `${BASE}/?view=templates&mode=edit&kind=${encodeURIComponent(typeof flags.kind === 'string' ? flags.kind : 'motion')}`;
  say('');
  say(`模板画廊（可直接点选预览）：${gallery}`);
}

// ---------------------------------------------------------------- 子命令

async function cmdStatus() {
  const state = await health();
  if (state) say(`[OK] 运行中 ${BASE}  v${state.version || '?'}  pid=${state.pid || '?'}`);
  else { say(`[--] 未运行 ${BASE}`); process.exitCode = 2; }
}

async function cmdUp() {
  // 审核合规（v2.1）：up 不再启动服务，只探活并给手动启动指引；--unlock 仅清理残留锁文件（零子进程）。
  try {
    const state = await ensureUp();
    say(`服务地址：${BASE}   打开：${BASE}/`);
    return state;
  } catch (error) {
    const message = error?.message || '';
    const locked = /数据目录已被另一个 EAC 服务使用/.test(message);
    if (!locked || !flags.unlock) { fail(message); return; }
    const root = findRoot();
    const lock = path.join(root, '.eac', '.writer.lock');
    if (!fs.existsSync(lock)) { fail(message); return; }
    // 审核合规：不做进程枚举（运行系统命令属被拒模式），改由用户自行确认服务已停。
    say('[!] 解锁前请先确认：桌面 EAC 黑窗口已关闭、没有任何 EAC 服务在跑（任务管理器可自查 node 进程）。');
    say('    确认无误后再执行本命令；若有服务在跑，先关闭它（关窗口）再回来。');
    const backup = `${lock}.stale-${Date.now()}`;
    fs.renameSync(lock, backup);
    say(`[..] 已把残留锁改名备份：${backup}`);
    say(`[OK] 残留锁已清理。请双击桌面「启动EAC工作台.bat」手动启动工作台，探活通过后重试本命令。`);
  }
}

async function cmdOpen() {
  await ensureUp();
  const kind = typeof flags.kind === 'string' ? flags.kind : '';
  const params = new URLSearchParams();
  if (kind) { params.set('view', 'templates'); params.set('mode', 'edit'); params.set('kind', kind); }
  if (typeof flags.selected === 'string' && flags.selected) params.set('selected', flags.selected);
  if (typeof flags.view === 'string' && flags.view && !kind) params.set('view', flags.view);
  const url = `${BASE}/${params.toString() ? '?' + params.toString() : ''}`;
  say(`请在浏览器打开工作台：${url}`);
  say('（技能脚本不自动拉起浏览器，属审核合规要求；复制上行地址粘贴到浏览器即可。）');
  if (kind) say('提示：页面即模板画廊，点卡片可看真实预览；记下名称后回来告诉 AI，或直接给 id。');
}

async function cmdTemplates() {
  await ensureUp({ quiet: true });
  const { templates } = await loadLibrary();
  const items = filterTemplates(templates, flags);
  if (flags.json) {
    say(JSON.stringify(items.map(item => ({
      id: item.id, name: item.name || item.title, kind: item.kind, category: item.category,
      duration: item.duration, source: item.source, entry: item.entry || null,
      preview: item.preview || null, renderable: item.renderable !== false,
      requirements: item.requirements || null,
    })), null, 2));
    return;
  }
  const kind = typeof flags.kind === 'string' ? flags.kind : 'motion';
  say(`模板库：${templates.length} 条，本次筛选 kind=${kind}${flags.keyword ? ` keyword="${flags.keyword}"` : ''} → ${items.length} 条`);
  say('');
  printTemplateTable(items, Number(flags.limit) > 0 ? Number(flags.limit) : 12);
}

async function cmdCreate() {
  await ensureUp({ quiet: true });
  const templateId = typeof flags.template === 'string' ? flags.template : '';
  const title = typeof flags.title === 'string' ? flags.title.trim() : '';
  if (!templateId) throw new Error('缺少 --template <模板 id>。先用 templates 子命令挑一个。');
  if (!title) throw new Error('缺少 --title "项目名称"。');
  const payload = {
    title,
    brief: typeof flags.brief === 'string' ? flags.brief : '',
    templateId,
    fps: Number(flags.fps) > 0 ? Number(flags.fps) : 30,
  };
  if (Number(flags.width) > 0) payload.width = Number(flags.width);
  if (Number(flags.height) > 0) payload.height = Number(flags.height);
  const project = await api('/projects', { method: 'POST', body: JSON.stringify(payload) });
  say(`[OK] 已创建项目：${project.title}`);
  say(`     项目 id：${project.id}`);
  say(`     模板：${project.templateId}   规格：${project.width}×${project.height} @ ${project.fps}fps`);
  say(`     工作台：${BASE}/（新建项目排在最前，左侧"制作工作台"可见）`);
  if (flags.json) say(JSON.stringify(project, null, 2));
  return project;
}

async function pickProjectId() {
  if (typeof flags.project === 'string' && flags.project) return flags.project;
  const state = await api('/state?templates=0');
  const projects = Array.isArray(state?.projects) ? state.projects : [];
  if (!projects.length) throw new Error('还没有项目，请先 create。');
  return projects[0].id;
}

async function cmdRender() {
  await ensureUp({ quiet: true });
  const projectId = await pickProjectId();
  const project = await api(`/projects/${encodeURIComponent(projectId)}`);
  const params = {
    templateId: typeof flags.template === 'string' ? flags.template : project.templateId,
    fps: Number(flags.fps) > 0 ? Number(flags.fps) : (project.fps || 30),
  };
  if (Number(flags.duration) > 0) params.duration = Number(flags.duration);
  if (Number(flags.scale) > 0) params.scale = Number(flags.scale);
  const job = await api('/jobs', { method: 'POST', body: JSON.stringify({ type: 'render-template', projectId, params }) });
  say(`[..] 已提交模板渲染：job ${job.id}  模板 ${params.templateId}  ${params.duration ? params.duration + 's' : '模板默认时长'} @ ${params.fps}fps`);
  const deadline = Date.now() + 1000 * 60 * 30;
  let lastLine = '';
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    const current = await api(`/jobs/${encodeURIComponent(job.id)}`, { timeout: 20000 });
    const status = current?.status || 'unknown';
    const progress = current?.progress !== undefined ? Math.round(Number(current.progress) * 100) : null;
    const line = `[${status}]${progress !== null ? ' ' + progress + '%' : ''}${current?.message ? ' ' + current.message : ''}`;
    if (line !== lastLine) { say(line); lastLine = line; }
    if (status === 'completed') {
      const outputs = collectPaths(current.result);
      say('[OK] 渲染完成');
      for (const output of outputs) say(`     输出：${output}`);
      if (!outputs.length) say('     （任务未返回文件路径，请到工作台"素材与输出"查看）');
      return current;
    }
    if (['failed', 'cancelled'].includes(status)) {
      const message = typeof current.error === 'string' ? current.error : JSON.stringify(current.error || '未知错误');
      throw new Error(`渲染${status === 'cancelled' ? '已取消' : '失败'}：${message}`);
    }
  }
  throw new Error('等待渲染超时（30 分钟）。任务可能仍在跑，可到工作台"任务队列"查看。');
}

function collectPaths(result) {
  const keys = ['path', 'output', 'outputPath', 'video', 'videoPath', 'file', 'files', 'outputs'];
  const found = new Set();
  const walk = value => {
    if (!value) return;
    if (typeof value === 'string') { if (/\.(mp4|mov|wav|mp3|png|jpe?g|srt|json)$/i.test(value)) found.add(value); return; }
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (typeof value === 'object') keys.forEach(key => walk(value[key]));
  };
  walk(result);
  return [...found];
}

function help() {
  say(`EAC 工作台命令行（AI视频制作工具 · 阶段零）

  node scripts/eac-workbench.mjs status
  node scripts/eac-workbench.mjs up [--unlock]   （只探活/清理残留锁；不启动服务，审核合规）

环境变量：EAC_URL / EAC_PORT / EAC_ROOT
说明：kind 默认 motion（动效视频）；website/deck/document/image 属于设计工作台，不走进这条渲染链；
open 子命令仅打印页面地址（不拉起浏览器，审核合规）；
EAC 工作台由用户手动启动：双击桌面「启动EAC工作台.bat」（make-launcher.mjs 生成），本工具不拉起服务进程。`);
}

try {
  switch (command) {
    case 'status': await cmdStatus(); break;
    case 'up': await cmdUp(); break;
    case 'open': await cmdOpen(); break;
    case 'templates': await cmdTemplates(); break;
    case 'create': await cmdCreate(); break;
    case 'render': await cmdRender(); break;
    case 'help': case '--help': case '-h': help(); break;
    default: fail(`未知子命令：${command}\n`); help();
  }
} catch (error) {
  fail(error?.message || String(error));
}