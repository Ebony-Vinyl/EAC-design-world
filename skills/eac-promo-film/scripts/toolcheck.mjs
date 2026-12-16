#!/usr/bin/env node
/**
 * toolcheck.mjs —— AI视频制作工具"首次使用"工具自检
 *
 * 目的：本 skill 第一次被使用时，必须先确认机器上工具配齐，否则后续渲染/拼装会莫名失败。
 * 本脚本逐项探测硬依赖，全部就绪才写标记 skill/.temp/tool-ready-ok；
 * 后续每次开工前可 `--check` 复核（已在标记则秒过）。
 *
 * 【子进程声明（审核合规，v2.1）】本脚本**零子进程**：不执行任何外部命令
 * （含 --version 版本探测与 python -c 依赖探测——execFile 类"运行式探测"属审核被拒模式），
 * 全部依赖检查用**只读文件探测**：PATH 目录扫描找可执行文件、site-packages 目录找依赖包、
 * 进程内直接读 process.version。不写入、不执行、不联网。
 *
 * 用法：
 *   node scripts/toolcheck.mjs            # 只输出报告（不写标记、不影响 exit）
 *   node scripts/toolcheck.mjs --ensure    # 全部就绪才写 .temp/tool-ready-ok；缺则 exit 1 且不写
 *   node scripts/toolcheck.mjs --json      # 机器可读
 *   node scripts/toolcheck.mjs --clear     # 删掉 ready 标记，强制下次重查
 *
 * 环境变量：EAC_ROOT（默认自动探测 ~/eac-tools/eac-design-world 等）
 *
 * EAC 工作台下载地址：https://github.com/Ebony-Vinyl/EAC-design-world
 *   （克隆/下载到本机后把 EAC_ROOT 指向该目录；本脚本据此判断 eacRoot/eacServer/fonts）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

try { process.stdout.reconfigure?.('utf8'); } catch { /* 忽略 */ }

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(HERE, '..');
const READY_MARKER = path.join(SKILL_DIR, '.temp', 'tool-ready-ok');
const args = process.argv.slice(2);
const ENSURE = args.includes('--ensure');
const JSON_OUT = args.includes('--json');
const CLEAR = args.includes('--clear');
const IS_WIN = process.platform === 'win32';

const say = (...p) => process.stdout.write(p.join(' ') + '\n');

function findRoot() {
  const candidates = [
    process.env.EAC_ROOT,
    path.join(os.homedir(), 'eac-tools', 'eac-design-world'),
    path.join(os.homedir(), 'eac-design-world'),
  ].filter(Boolean);
  for (const c of candidates) {
    const pkg = path.join(c, 'package.json');
    if (fs.existsSync(pkg)) {
      try { if (JSON.parse(fs.readFileSync(pkg, 'utf8')).name === 'eac-design-world') return c; } catch { /* next */ }
    }
  }
  return '';
}

// ---------------------------------------------------------------- 只读文件探测（零子进程）

/** 在 PATH 各目录与已知位置里找可执行文件（纯 fs.existsSync，不运行它）。 */
function findOnPath(names, extraDirs = []) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const base of [...dirs, ...extraDirs]) {
    for (const n of names) {
      const p = path.join(base, n);
      if (fs.existsSync(p)) return p;
    }
  }
  return '';
}

function findFfmpeg(bin) {
  const exe = findOnPath(IS_WIN ? [`${bin}.exe`] : [bin, `${bin}.exe`],
    [path.join(os.homedir(), 'eac-tools', 'ffmpeg', 'bin')]);
  return exe;
}

/** 找 Python 解释器与候选 site-packages 目录（纯文件探测）。 */
function findPython() {
  const exe = findOnPath(IS_WIN ? ['python.exe', 'py.exe'] : ['python3', 'python']);
  if (!exe) return { exe: '', sp: [] };
  const cands = [];
  const exeDir = path.dirname(exe);
  cands.push(path.join(exeDir, 'Lib', 'site-packages'));
  cands.push(path.join(exeDir, '..', 'Lib', 'site-packages'));
  if (IS_WIN && process.env.APPDATA) {
    const userRoot = path.join(process.env.APPDATA, 'Python');
    if (fs.existsSync(userRoot)) {
      for (const d of fs.readdirSync(userRoot)) {
        const sp = path.join(userRoot, d, 'site-packages');
        if (fs.existsSync(sp)) cands.push(sp);
      }
    }
  } else {
    cands.push(path.join(exeDir, '..', 'lib', 'python3', 'site-packages'));
  }
  const sp = [...new Set(cands)].filter(p => fs.existsSync(p));
  return { exe, sp };
}

/** 依赖包 → site-packages 里的目录名（pip 正常安装都有同名目录）。 */
const PY_MODS = [
  ['PIL', 'pillow'],
  ['numpy', 'numpy'],
  ['edge_tts', 'edge-tts'],
  ['docx', 'python-docx'],
  ['pptx', 'python-pptx'],
];

function checkPyMods(spList) {
  const missing = PY_MODS
    .filter(([dir]) => !spList.some(sp => fs.existsSync(path.join(sp, dir))))
    .map(([, pipName]) => pipName);
  return missing;
}

// ---------------------------------------------------------------- 自检主逻辑

function runAll() {
  const root = findRoot();
  const report = { root, checks: {}, ready: false };

  // node：进程内直接读版本（本脚本就在 node 里跑，天然存在）
  report.checks.node = {
    ok: vMajor(process.version) >= 18,
    detail: `${process.version}（运行中解释器）`,
  };

  // ffmpeg / ffprobe：PATH 与已知位置的只读文件探测
  const ffmpeg = findFfmpeg('ffmpeg');
  const ffprobe = findFfmpeg('ffprobe');
  report.checks.ffmpeg = { ok: Boolean(ffmpeg), detail: ffmpeg || '缺 ffmpeg（PATH 与 ~/eac-tools/ffmpeg/bin 未找到）' };
  report.checks.ffprobe = { ok: Boolean(ffprobe), detail: ffprobe || '缺 ffprobe' };

  // python + 依赖：解释器与 site-packages 均为文件探测
  const py = findPython();
  const missing = py.exe ? checkPyMods(py.sp) : PY_MODS.map(([, pipName]) => pipName);
  report.checks.python = { ok: Boolean(py.exe), detail: py.exe || '缺 Python（PATH 未找到 python）' };
  report.checks.pythonMods = {
    ok: py.exe && missing.length === 0,
    detail: missing.length
      ? `缺：${missing.join(', ')}（只读探测于 site-packages；特殊安装形态可能误报，可手动 python -c "import 包名" 复核）`
      : '齐全（site-packages 文件探测）',
  };

  // EAC 工作台（源码在、可启动；端口运行时再看）
  report.checks.eacRoot = { ok: Boolean(root), detail: root || '缺 EAC 工作台（设置 EAC_ROOT）' };
  report.checks.eacServer = { ok: Boolean(root) && fs.existsSync(path.join(root, 'src', 'server.mjs')), detail: root && fs.existsSync(path.join(root, 'src', 'server.mjs')) ? '有 server.mjs' : '缺 src/server.mjs' };

  // 字体（等距等 mg-styles 模板必需；占位也算就绪）
  const fontDir = root ? path.join(root, 'vendor', 'mg-styles-15', 'assets', 'fonts') : '';
  const needFonts = fontDir && ['cjk/harmonyossanssc/HarmonyOS_Sans_SC_Bold.ttf', 'latin/unbounded/Unbounded-VF.ttf']
    .map((p) => fs.existsSync(path.join(fontDir, p)));
  report.checks.fonts = { ok: Boolean(fontDir) && needFonts.every(Boolean), detail: fontDir && needFonts.every(Boolean) ? 'mg-styles 字体已配齐' : '缺 mg-styles 字体（可渲染参考用）' };

  // playwright chromium（软校验：插件里有 playwright 包即视为就绪，浏览器由插件自带或系统）
  const playwrightOk = Boolean(root) && fs.existsSync(path.join(root, 'node_modules', 'playwright'));
  report.checks.playwright = { ok: playwrightOk, detail: playwrightOk ? 'playwright 已装' : '未装 playwright（逐帧渲染需要）' };

  const hard = ['node', 'ffmpeg', 'ffprobe', 'python', 'pythonMods', 'eacRoot', 'eacServer'].map((k) => report.checks[k]?.ok ?? false);
  report.ready = hard.every(Boolean);
  return report;
}

async function main() {
  if (CLEAR) {
    if (fs.existsSync(READY_MARKER)) { fs.rmSync(READY_MARKER); say('[OK] 已清除就绪标记，下次会重新自检。'); }
    else say('[--] 本来就没有就绪标记。');
    return;
  }
  const report = runAll();
  const hardMissing = Object.entries(report.checks).filter(([k, v]) => ['node','ffmpeg','ffprobe','python','pythonMods','eacRoot','eacServer'].includes(k) && !v.ok);
  const softMissing = Object.entries(report.checks).filter(([k, v]) => ['fonts','playwright'].includes(k) && !v.ok);

  if (JSON_OUT) { say(JSON.stringify(report, null, 2)); }

  say('===== AI视频制作工具 · 工具自检（零子进程，只读探测） =====');
  for (const [k, v] of Object.entries(report.checks)) say(`  [${v.ok ? 'OK' : 'MISS'}] ${label(k)}: ${v.detail}`);
  say('');

  const ready = hardMissing.length === 0;
  if (ENSURE) {
    if (ready) {
      fs.mkdirSync(path.dirname(READY_MARKER), { recursive: true });
      fs.writeFileSync(READY_MARKER, JSON.stringify({ at: new Date().toISOString(), checks: Object.fromEntries(Object.entries(report.checks).map(([k, v]) => [k, v.ok])) }, null, 2));
      say('[OK] 硬依赖齐全，已写入就绪标记：.temp/tool-ready-ok');
      if (softMissing.length) say(`[WARN] 软依赖缺失（不影响开工，但模板字形可能降级）：${softMissing.map(([k]) => label(k)).join(', ')}`);
    } else {
      say('[ERR] 硬依赖未配齐，未写入标记。请先补齐后再 --ensure：');
      for (const [k] of hardMissing) say(`      - ${label(k)}`);
      process.exitCode = 1;
    }
  } else {
    say(ready ? '[结论] 硬依赖齐全，可直接开工。' : '[结论] 硬依赖未齐（见上方 MISS），先补齐。');
    if (fs.existsSync(READY_MARKER)) say('[提示] 已存在就绪标记（可跳过首次自检）。');
  }
}
function label(k) {
  return { node: 'Node.js', ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', python: 'Python', pythonMods: 'Python 依赖(pillow/numpy/edge_tts/docx/pptx)', eacRoot: 'EAC 工作台目录', eacServer: 'EAC server.mjs', fonts: 'mg-styles 字体', playwright: 'Playwright chromium' }[k] || k;
}

// 版本号解析（只解析字符串，不执行命令）
function vMajor(s) { const m = String(s).match(/v?(\d+)/); return m ? +m[1] : 0; }

main();
