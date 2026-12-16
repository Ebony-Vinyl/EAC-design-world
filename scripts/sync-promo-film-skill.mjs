#!/usr/bin/env node
/**
 * 同步 eac-promo-film skill 到工作区副本。
 *
 * 约定：插件内 skills/eac-promo-film/ 是唯一真相源。
 * 修改 skill 后运行本脚本，把最新内容同步到：
 *   1) 当前工作区 .dsh/skills/eac-promo-film-skill/
 *   2) 用户级 ~/.dsh/skills/eac-promo-film/（可选，--user）
 *
 * 用法：
 *   node scripts/sync-promo-film-skill.mjs [--workspace <path>] [--user]
 *
 * 不做删除式镜像：目标里多出来的文件（如本地备份、临时产物）保留，
 * 只覆盖插件里存在的文件，避免误删用户自己的东西。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

// 确保同步输出立即可见（spawnSync / CI 日志）
const log = (...a) => { process.stdout.write(a.join(' ') + '\n'); };

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_SRC = path.join(PLUGIN_ROOT, 'skills', 'eac-promo-film');

const IGNORE = new Set(['.git', '__pycache__', 'node_modules']);
const isIgnored = (name) =>
  IGNORE.has(name) || name.endsWith('.pyc') || /\.bak-/.test(name);

function walk(dir, base = '') {
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    if (isIgnored(f)) continue;
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) out.push(...walk(p, path.join(base, f)));
    else out.push(path.join(base, f));
  }
  return out;
}

function syncTo(dest, label) {
  fs.mkdirSync(dest, { recursive: true });
  const files = walk(SKILL_SRC);
  for (const rel of files) {
    const from = path.join(SKILL_SRC, rel);
    const to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
  log('[OK] ' + label + ' <- ' + files.length + ' files -> ' + dest);
}

const args = process.argv.slice(2);
const wsIdx = args.indexOf('--workspace');
const workspace = wsIdx >= 0 ? args[wsIdx + 1] : process.cwd();
const toUser = args.includes('--user');

if (!fs.existsSync(SKILL_SRC)) {
  console.error('找不到 skill 源: ' + SKILL_SRC);
  process.exit(1);
}

syncTo(path.join(workspace, '.dsh', 'skills', 'eac-promo-film-skill'), 'workspace');
if (toUser) {
  syncTo(path.join(os.homedir(), '.dsh', 'skills', 'eac-promo-film'), 'user');
}
log('完成。插件内 skills/ 是唯一真相源；下次改 skill 直接改那里再跑本脚本。');
