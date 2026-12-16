#!/usr/bin/env node
/**
 * Build an installable plugin zip from this working copy.
 *
 * This reuses the project's own packaging rules (`listPackageFiles` /
 * `copyRelease`) so the archive contains exactly what an official release ships:
 * package.json `files`, minus protected paths, optional large media and anything
 * under a dot directory. `node_modules` is never included — the installer runs
 * `npm ci`, and `dist/` is already built here.
 *
 * Usage:
 *   node scripts/pack-plugin.mjs [--out <dir>]
 */

import { mkdirSync, rmSync, existsSync, statSync, readFileSync, copyFileSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { listPackageFiles } from '../src/maintenance-updater.mjs';
import { VERSION } from '../src/version.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const OUT_DIR = outIndex >= 0 ? resolve(args[outIndex + 1]) : resolve(ROOT, '..');
const STAGE = join(OUT_DIR, '.eac-pack-stage');
const ZIP_NAME = `eac-design-world-v${VERSION}-plugin.zip`;
const ZIP_PATH = join(OUT_DIR, ZIP_NAME);

if (!existsSync(join(ROOT, 'dist', 'index.html'))) {
  console.error('dist/index.html is missing — run `npm run build` before packaging.');
  process.exit(1);
}

console.log(`packing eac-design-world v${VERSION}`);
console.log(`  source: ${ROOT}`);
console.log(`  output: ${ZIP_PATH}`);

rmSync(STAGE, { recursive: true, force: true });
mkdirSync(STAGE, { recursive: true });

const files = listPackageFiles(ROOT);

/* `listPackageFiles` walks the whole directory and only drops protected/optional
   paths, so it also picks up scratch files that happen to sit in the repo root
   (diagnostic JSON, tests, artifacts). An installable plugin must ship exactly the
   `files` whitelist from package.json, plus the root manifests the loader needs. */
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const allowPrefixes = pkg.files ?? [];
const allowRootFiles = new Set([
  'package.json', 'package-lock.json', 'README.md', 'LICENSE',
  'THIRD_PARTY_NOTICES.md', 'cordis.patch.yml', 'vite.config.mjs', 'index.html',
]);
const inWhitelist = (rel) => {
  if (allowRootFiles.has(rel)) return true;
  return allowPrefixes.some((entry) => rel === entry || rel.startsWith(`${entry}/`));
};
const selected = files.filter(inWhitelist);
const dropped = files.filter((rel) => !inWhitelist(rel));
if (dropped.length) {
  const preview = dropped.slice(0, 6).join(', ');
  console.log(`  excluded by package.json files: ${dropped.length} (${preview}${dropped.length > 6 ? ', …' : ''})`);
}

console.log(`  files selected: ${selected.length}`);

/* Sanity: the archive must carry a runnable backend and the built UI. */
const required = ['dist/index.html', 'src/server.mjs', 'plugin/host.mjs', 'src/playwright.mjs'];
for (const rel of required) {
  if (!selected.includes(rel)) {
    console.error(`refusing to package: missing ${rel}`);
    process.exit(1);
  }
}

/* Our local modifications must be present: the self-healing Playwright loader
   and the circular-world-film template are not in upstream 0.6.0. */
const expectations = [
  ['src/playwright.mjs', 'self-healing Playwright loader'],
  ['vendor/circular-world-film/entry.html', 'circular-world-film template entry'],
  ['vendor/circular-world-film/assets/timeline.json', 'circular-world-film frame clock'],
];
for (const [rel, label] of expectations) {
  if (!selected.includes(rel)) {
    console.error(`warning: ${label} (${rel}) is not in the package`);
  } else {
    console.log(`  ✓ ${label}`);
  }
}

for (const rel of selected) {
  const target = join(STAGE, ...rel.split('/'));
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(ROOT, ...rel.split('/')), target);
}

/* Zip with a top-level folder so extracting never scatters files. */
const zipScript = [
  'import pathlib,sys,zipfile',
  'root=pathlib.Path(sys.argv[1]); target=pathlib.Path(sys.argv[2]); prefix=sys.argv[3]',
  'with zipfile.ZipFile(target,"w",zipfile.ZIP_DEFLATED,compresslevel=6,allowZip64=True) as archive:',
  ' for file in sorted(root.rglob("*")):',
  '  if file.is_file(): archive.write(file,prefix+file.relative_to(root).as_posix())',
].join('\n');

if (existsSync(ZIP_PATH)) rmSync(ZIP_PATH);
execFileSync('python', ['-c', zipScript, STAGE, ZIP_PATH, 'eac-design-world/'], {
  windowsHide: true, timeout: 900000, stdio: 'inherit',
});

rmSync(STAGE, { recursive: true, force: true });

const size = statSync(ZIP_PATH).size;
console.log(`\ndone: ${ZIP_PATH}`);
console.log(`  size: ${(size / 1048576).toFixed(1)} MB`);
console.log(`  files: ${selected.length}`);
