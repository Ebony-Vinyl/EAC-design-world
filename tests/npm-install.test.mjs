import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import * as packaging from '../scripts/pack-npm-runtime.mjs';

const readJson = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));

test('published runtime does not require an install lifecycle script to restore assets', () => {
  assert.equal(typeof packaging.npmRuntimeManifest, 'function');
  const original = {
    name: 'eac-design-world', version: '0.5.0', scripts: {
      postinstall: 'node src/npm-assets-restore.mjs', start: 'node src/server.mjs', build: 'vite build',
    }, files: ['src', 'dist'],
  };
  const runtime = packaging.npmRuntimeManifest(original);
  assert.equal(runtime.scripts.postinstall, undefined);
  assert.equal(runtime.scripts.start, original.scripts.start);
  assert.equal(runtime.scripts.build, 'node src/npm-assets-restore.mjs && vite build');
  assert.ok(runtime.files.includes('npm-asset-map.json'));
  assert.equal(original.scripts.postinstall, 'node src/npm-assets-restore.mjs');
  assert.deepEqual(packaging.npmRuntimeManifest(runtime), runtime);
  assert.throws(() => packaging.npmRuntimeManifest({ scripts: { postinstall: 'custom-install-step' } }), /postinstall/);
});

test('repository install metadata does not trigger pnpm build approval for EAC', async () => {
  const manifest = await readJson('../package.json');
  const lock = await readJson('../package-lock.json');
  for (const hook of ['preinstall', 'install', 'postinstall']) assert.equal(manifest.scripts[hook], undefined, hook);
  assert.equal(lock.packages[''].hasInstallScript, undefined);
});

test('npm packaging injects the path authority into older sources and restores assets after extraction', async t => {
  const npmCli = process.env.npm_execpath || join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  if (!existsSync(npmCli)) return t.skip('npm CLI is required for the archive round trip');
  const root = await mkdtemp(join(tmpdir(), 'eac npm 路径 spaces-'));
  try {
    const source = join(root, 'source');
    const media = join(source, 'vendor/video-shotcraft/media');
    await mkdir(media, { recursive: true });
    await mkdir(join(source, 'src'));
    await mkdir(join(source, 'dist'));
    await writeFile(join(source, 'package.json'), JSON.stringify({
      name: 'eac-paths-fixture', version: '0.0.0', type: 'module', files: ['src', 'dist', 'vendor'],
    }));
    await writeFile(join(source, 'src/catalog.mjs'), 'export const fixture = true;\n');
    await writeFile(join(source, 'dist/index.html'), '<!doctype html>');
    for (let i = 0; i < 150; i++) await writeFile(join(media, `${i}.mp4`), 'fixture');
    await writeFile(join(source, 'vendor/original.png'), Buffer.alloc(2048, 19));
    await copyFile(join(source, 'vendor/original.png'), join(source, 'vendor/duplicate.png'));
    const output = join(root, 'packed');
    const packed = await packaging.packNpmRuntime({ source, output, npmCli });
    assert.ok(packed.files.some(file => file.path === 'src/paths.mjs'));
    assert.equal(packed.deduplication.assets, 1);
    assert.equal(packed.deduplication.restoredFiles, packed.entryCount + packed.deduplication.assets);
    const install = join(root, 'installed 安装');
    await mkdir(install);
    const tar = createRequire(npmCli)('tar');
    await tar.x({ file: join(output, packed.filename), cwd: install });
    const packageRoot = join(install, 'package');
    const map = JSON.parse(await readFile(join(packageRoot, 'npm-asset-map.json'), 'utf8'));
    assert.equal(existsSync(join(packageRoot, map.assets[0].to)), false);
    const catalog = pathToFileURL(join(packageRoot, 'src/catalog.mjs')).href;
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      const { ROOT } = await import(new URL('./paths.mjs', ${JSON.stringify(catalog)}));
      assert.equal(ROOT, ${JSON.stringify(packageRoot)});
      assert.equal((await import(${JSON.stringify(catalog)})).fixture, true);
    `], { cwd: root, windowsHide: true, env: { ...process.env, npm_config_ignore_scripts: 'true' } });
    assert.deepEqual(await readFile(join(packageRoot, map.assets[0].from)), await readFile(join(packageRoot, map.assets[0].to)));
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
