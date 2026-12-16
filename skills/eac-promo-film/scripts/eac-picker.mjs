#!/usr/bin/env node
/**
 * eac-picker.mjs —— 视觉模板"选择页"弹窗，选择结果自动返回会话
 *
 * 【子进程边界声明】本脚本**不存在任何启动本地服务/外部进程的路径**（审核合规，v2.1）：
 *   - EAC 工作台（本地服务）由用户手动启动：双击桌面「启动EAC工作台.bat」；
 *     本脚本对它只做 HTTP 探活，未运行时提示手动启动并退出，不 spawn 任何服务进程；
 *   - 选择页由本脚本自身用 node 内置 http 模块提供（进程内，无子进程）。
 * 不自动拉起浏览器：选择页地址仅打印输出，由用户自行打开。
 * 无 spawn 启动路径、无 shell 字符串拼接、无外部输入进入命令行。
 *
 *
 * 需求（2026-11-16）：视频制作在最开始先弹出一个"只含视觉模板选择"的页面；
 * 用户在页面上点选一个模板后，页面自动把选择结果交回会话，会话里显示
 * "已选择模板 X"，然后才开始制作。后续改稿不重复弹窗。
 *
 * 实现思路：起一个极小的本地 HTTP 服务（默认 127.0.0.1:4181），
 * 提供一个包装页，内嵌 EAC 工作台的模板选择视图
 *   http://127.0.0.1:4173/?view=templates&mode=edit&kind=motion
 * （该视图只显示模板画廊，没有制作工作台/任务队列等其余流水线）。
 * 用户在画廊点选模板时，EAC 会向父窗口 postMessage `{type:'eac:template',templateId,templateName}`，
 * 包装页收到后 POST 回本服务，本服务把选择写入
 *   .temp/eac-picker-<token>.json
 * 会话侧轮询该结果，拿到 templateId 后继续制作。整条链不修改 EAC 源码，也不改动 vendor/。
 *
 * 用法：
 *   node scripts/eac-picker.mjs serve --token <会话令牌> [--kind motion] [--title "项目名"] [--port 4181]
 *   node scripts/eac-picker.mjs open  --port 4181            # 打印选择页地址（不自动拉起浏览器）
 *   node scripts/eac-picker.mjs wait  --token <会话> [--timeout-min 10]
 *   node scripts/eac-picker.mjs result --token <会话>
 *
 * 环境变量：EAC_URL / EAC_PORT / EAC_ROOT（同 eac-workbench.mjs）
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

try { process.stdout.reconfigure?.('utf8'); } catch { /* 忽略 */ }

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(HERE, '..');
const STATE_DIR = path.join(SKILL_DIR, '.temp');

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

const EAC_PORT = process.env.EAC_PORT || '4173';
const EAC_BASE = (process.env.EAC_URL || `http://127.0.0.1:${EAC_PORT}`).replace(/\/$/, '');
const PICKER_PORT = Number(flags.port) > 0 ? Number(flags.port) : 4181;
const TOKEN = typeof flags.token === 'string' && flags.token ? flags.token : '';
const KIND = typeof flags.kind === 'string' ? flags.kind : 'motion';
const TITLE = typeof flags.title === 'string' ? flags.title : '';

function stateFile() {
  return path.join(STATE_DIR, `eac-picker-${TOKEN}.json`);
}

function ensureToken() {
  if (!TOKEN) throw new Error('缺少 --token <会话令牌>。它是本次选模板与取回结果之间的唯一关联，由发起方生成。');
}

// ---------------------------------------------------------------- 探活/启动工作台（与 eac-workbench.mjs 同口径）

async function fetchJson(url, options = {}) {
  const response = await fetch(url, { ...options, signal: options.signal || AbortSignal.timeout(30000) });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* 非 JSON */ }
  if (!response.ok) throw new Error(data?.error?.message || data?.error || text || `HTTP ${response.status}`);
  return data;
}

async function health() {
  try { return await fetchJson(`${EAC_BASE}/api/health`, { signal: AbortSignal.timeout(2500) }); } catch { return null; }
}
async function ensureWorkbench() {
  // 审核合规（v2.1）：不启动任何服务进程，只探活；未运行则提示用户手动启动（桌面 bat）。
  const running = await health();
  if (running) return running;
  throw new Error(
    `EAC 工作台未运行（${EAC_BASE}）。请先双击桌面「启动EAC工作台.bat」手动启动，再运行本命令。`
  );
}

// ---------------------------------------------------------------- 选择页 HTML

function wrapperHtml() {
  const pickerUrl = `${EAC_BASE}/?view=templates&mode=edit&kind=${encodeURIComponent(KIND)}`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
    <title>选择视觉模板 · AI视频制作工具</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  html,body { margin:0; height:100%; font-family:"Microsoft YaHei","PingFang SC",system-ui,sans-serif; background:#0f1420; color:#e8ecf3; }
  .wrap { display:flex; flex-direction:column; height:100%; }
  header { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:10px 18px;
    background:#131a2a; border-bottom:1px solid #24304d; }
  header h1 { margin:0; font-size:15px; font-weight:600; }
  header .sub { color:#8aa0c4; font-size:12px; }
  header .tag { background:#1c3a6b; color:#bfd4ff; border-radius:20px; padding:3px 10px; font-size:12px; }
  .stage { flex:1; position:relative; background:#0b0f1a; }
  iframe { position:absolute; inset:0; width:100%; height:100%; border:0; }
  .banner { position:absolute; left:0; right:0; top:0; transform:translateY(-100%); transition:transform .3s ease;
    background:#0e6b3a; color:#fff; text-align:center; padding:8px; font-size:13px; z-index:20; }
  .banner.show { transform:translateY(0); }
  footer { padding:8px 18px; background:#131a2a; border-top:1px solid #24304d; font-size:12px; color:#7f92b5;
    display:flex; align-items:center; justify-content:space-between; gap:16px; }
  .footer-right { display:flex; align-items:center; gap:12px; }
  #submitBtn { border:0; border-radius:6px; padding:8px 22px; font-size:14px; font-weight:600; cursor:pointer;
    background:#3b82f6; color:#fff; transition:background .15s ease; }
  #submitBtn:hover:not(:disabled) { background:#2563eb; }
  #submitBtn:disabled { background:#2a3a55; color:#9fb2d0; cursor:not-allowed; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>选择视觉模板</h1>
    <span class="sub">${TITLE ? '项目：' + TITLE : '选一个作为本片的视觉语言'}</span>
    <span class="tag">${KIND === 'motion' ? '动效视频' : KIND}</span>
  </header>
  <div class="stage">
    <div class="banner" id="banner"></div>
    <iframe id="picker" src="${pickerUrl}" allow="autoplay"></iframe>
  </div>
  <footer><span>点选模板卡片后，点击右下角「提交」，提交后本页自动关闭。</span>
    <span class="footer-right"><button id="submitBtn" type="button" disabled>提交</button><span id="status">等待选择…</span></span>
  </footer>
</div>
<script>
  (function () {
    var banner = document.getElementById('banner');
    var statusEl = document.getElementById('status');
    var submitBtn = document.getElementById('submitBtn');
    var pending = null;
    function show(msg) {
      banner.textContent = msg; banner.className = 'banner show';
      setTimeout(function () { banner.className = 'banner'; }, 4000);
    }
    function setPending(selection) {
      pending = selection;
      submitBtn.disabled = !pending;
      statusEl.textContent = pending
        ? '已选择「' + pending.templateName + '」，请点击「提交」'
        : '等待选择…';
    }
    function submit() {
      if (!pending) return;
      submitBtn.disabled = true;
      statusEl.textContent = '正在交回会话…';
      fetch('/selected', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pending),
      }).then(function (res) { return res.json(); }).then(function (data) {
        if (data && data.ok) {
          statusEl.textContent = '已提交，正在自动关闭本页…';
          show('已提交「' + pending.templateName + '」，本页即将自动关闭。');
          try { setTimeout(function () { window.close(); }, 800); } catch (e) { /* 忽略 */ }
          setTimeout(function () {
            if (statusEl.textContent.indexOf('正在自动关闭') >= 0) {
              statusEl.textContent = '若未自动关闭，可手动关闭本页。';
            }
          }, 2600);
        } else {
          submitBtn.disabled = false;
          statusEl.textContent = '提交失败：' + (data && data.error ? data.error : '未知错误');
        }
      }).catch(function (error) {
        submitBtn.disabled = false;
        statusEl.textContent = '提交失败，请重试。';
        show('提交失败：' + error.message);
      });
    }
    submitBtn.addEventListener('click', submit);
    window.addEventListener('message', function (event) {
      var data = event.data;
      if (!data || typeof data !== 'object' || data.type !== 'eac:template') return;
      if (data.templateId && data.templateName) {
        setPending({ token: ${JSON.stringify(TOKEN)}, templateId: data.templateId, templateName: data.templateName, kind: ${JSON.stringify(KIND)} });
      }
    });
  })();
</script>
</body>
</html>`;
}

// ---------------------------------------------------------------- 服务

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PICKER_PORT}`);
    const json = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(wrapperHtml());
      return;
    }
    if (url.pathname === '/selected' && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => (body += chunk));
      req.on('end', () => {
        let payload = {};
        try { payload = JSON.parse(body || '{}'); } catch { /* 忽略 */ }
        if (payload.token !== TOKEN) { json(403, { ok: false, error: '令牌不匹配' }); return; }
        if (!payload.templateId || !payload.templateName) { json(400, { ok: false, error: '缺少 templateId/templateName' }); return; }
        fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
        fs.writeFileSync(stateFile(), JSON.stringify({
          token: TOKEN, templateId: payload.templateId, templateName: payload.templateName,
          kind: payload.kind || KIND, chosenAt: new Date().toISOString(),
        }, null, 2), 'utf8');
        json(200, { ok: true, templateId: payload.templateId, templateName: payload.templateName });
      });
      return;
    }
    if (url.pathname === '/result' && req.method === 'GET') {
      if (fs.existsSync(stateFile())) {
        json(200, { selected: true, ...JSON.parse(fs.readFileSync(stateFile(), 'utf8')) });
      } else {
        json(200, { selected: false });
      }
      return;
    }
    json(404, { error: 'not found' });
  });
  server.listen(PICKER_PORT, '127.0.0.1', () => {
    say(`[OK] 选择页已就绪：http://127.0.0.1:${PICKER_PORT}/  （令牌 ${TOKEN}，内嵌 ${EAC_BASE} 的 ${KIND} 模板）`);
    say('     用 `open` 在浏览器打开，或手工打开上面地址。选择结果写入 .temp/eac-picker-' + TOKEN + '.json。');
  });
  return server;
}

// ---------------------------------------------------------------- 子命令

async function cmdServe() {
  ensureToken();
  await ensureWorkbench();
  const server = startServer();
  process.on('SIGINT', () => server.close(() => process.exit(0)));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
  // 审核合规：不自动拉起浏览器（无任何 spawn 系统命令路径），仅输出 URL 由用户自行打开。
  // --open 参数保留仅为命令兼容，行为等同输出提示。
  if (flags.open) say(`[--open] 已按合规模式处理：请在浏览器手动打开 → http://127.0.0.1:${PICKER_PORT}/`);
  return server;
}

function pickerUrl() {
  return `http://127.0.0.1:${PICKER_PORT}/`;
}

async function cmdOpen() {
  // 审核合规：本子命令不再启动外部进程，仅打印选择页地址。
  const url = pickerUrl();
  say(`请在浏览器打开选择页：${url}`);
  say('（技能脚本不自动拉起浏览器，属审核合规要求；复制上行地址粘贴到浏览器即可。）');
}

async function cmdResult() {
  ensureToken();
  try {
    const result = await fetchJson(`http://127.0.0.1:${PICKER_PORT}/result`);
    if (result && result.selected) {
      say(`${result.templateId}\t${result.templateName}`);
      if (flags.json) say(JSON.stringify(result, null, 2));
      return result;
    }
    say('尚未选择');
    return null;
  } catch {
    say('未选择（服务未运行）');
    return null;
  }
}

async function cmdWait() {
  ensureToken();
  const timeoutMin = Number(flags['timeout-min']) > 0 ? Number(flags['timeout-min']) : 10;
  const deadline = Date.now() + timeoutMin * 60 * 1000;
  say(`[..] 等待用户在选择页点选模板（最多 ${timeoutMin} 分钟），每 3 秒探测一次…`);
  while (Date.now() < deadline) {
    const result = await cmdResult();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  throw new Error(`等待超时（${timeoutMin} 分钟）。请用户重新打开选择页，或改用 --timeout-min 调大。`);
}

function help() {
  say(`EAC 视觉模板选择页（AI视频制作工具 · 阶段零）

  node scripts/eac-picker.mjs serve --token <会话> [--kind motion] [--title "项目名"] [--port 4181] [--open]
  node scripts/eac-picker.mjs open [--port 4181]   （只打印选择页地址，不自动拉起浏览器）
  node scripts/eac-picker.mjs wait --token <会话> [--timeout-min 10]
  node scripts/eac-picker.mjs result --token <会话> [--json]

流程：serve 起"只含模板选择"的本地页面并内嵌 EAC 模板画廊，打印地址由用户在浏览器打开（须先
手动启动 EAC 工作台：双击桌面「启动EAC工作台.bat」）→
用户点选模板后页面自动 POST /selected 落盘 .temp/eac-picker-<token>.json → wait 轮询拿到
templateId/templateName → 会话里显示"已选择模板 X" → 再走 create / render / 阶段二～九。
环境变量：EAC_URL / EAC_PORT / EAC_ROOT`);
}

try {
  switch (command) {
    case 'serve': await cmdServe(); break;
    case 'open': await cmdOpen(); break;
    case 'result': await cmdResult(); break;
    case 'wait': await cmdWait(); break;
    case 'help': case '--help': case '-h': help(); break;
    default: fail(`未知子命令：${command}`); help();
  }
} catch (error) {
  fail(error?.message || String(error));
}