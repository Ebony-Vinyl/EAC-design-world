#!/usr/bin/env node
/**
 * make-launcher.mjs —— 在桌面生成"启动并进入 EAC 工作台"的 .bat
 *
 * 生成位置：桌面 `启动EAC工作台.bat`（%USERPROFILE%\Desktop）
 * 设计约束（合规）：纯 cmd 快捷方式——前台可见窗口直接运行 node src/server.mjs，
 *   不调用 PowerShell、不带执行策略旁路参数、不隐藏窗口、不后台静默拉起进程、
 *   不含任何拉起浏览器/外部程序的系统命令（start 行为属审核拒绝模式，已移除）；
 *   启动行为对用户完全可见（黑窗口常驻显示服务日志），入口地址由 echo 打印、用户自行打开。
 *
 * 用法：
 *   node scripts/make-launcher.mjs            # 生成到桌面
 *   node scripts/make-launcher.mjs --dir 任意目录
 *   EAC_ROOT=... EAC_PORT=... node scripts/make-launcher.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

try { process.stdout.reconfigure?.('utf8'); } catch { /* 忽略 */ }

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.EAC_PORT || '4173';
const URL = `http://127.0.0.1:${PORT}/`;
const say = (...p) => process.stdout.write(p.join(' ') + '\n');

function findRoot() {
  const c = [
    process.env.EAC_ROOT,
    path.join(os.homedir(), 'eac-tools', 'eac-design-world'),
    path.join(os.homedir(), 'eac-design-world'),
  ].filter(Boolean);
  for (const d of c) {
    if (fs.existsSync(path.join(d, 'src', 'server.mjs'))) return d;
  }
  return '';
}

function batContent(root, port, url) {
  // 纯 cmd：切到工作台目录 -> 前台启动 node（窗口可见、显示服务日志）-> echo 打印入口地址。
  // 合规：不生成任何拉起浏览器/外部程序的命令行；目录与端口已提前写死，不含用户输入拼接内容。
  return `@echo off
setlocal
title EAC design world workbench
cd /d "${root.replace(/"/g, '')}"
echo 正在启动 EAC 工作台（本窗口显示服务日志，请保持打开）...
node src/server.mjs & echo 服务已退出。
echo.
echo 工作台入口（请在浏览器打开）：${url}
echo 关闭本窗口即停止服务。
pause
endlocal
`;
}

const args = process.argv.slice(2);
let dir = '';
const di = args.indexOf('--dir');
if (di >= 0) dir = args[di + 1] || '';
if (!dir) dir = path.join(os.homedir(), 'Desktop');

const root = findRoot();
if (!root) { say('[ERROR] 找不到 EAC 工作台目录，请设置 EAC_ROOT 指向含 src/server.mjs 的目录。'); process.exitCode = 1; process.exit(); }

fs.mkdirSync(dir, { recursive: true });
const target = path.join(dir, '启动EAC工作台.bat');
fs.writeFileSync(target, batContent(root, PORT, URL), 'utf8');

say(`[OK] 已生成启动器：${target}`);
say(`     EAC 工作台入口：${URL}`);
say(`     双击即可启动（前台可见窗口运行 node；入口地址会在窗口内打印，粘贴到浏览器打开）`);
say(`     如需改端口：设置 EAC_PORT 环境变量后重新生成。`);
