import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { VERSION } from '../src/version.mjs';
import { RELEASE_PUBLIC_KEY } from '../src/maintenance-key.mjs';
import { createPublicKey } from 'node:crypto';

test('release metadata agrees on the version and preserves the existing update trust root', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, VERSION);
  assert.equal(lock.version, VERSION);
  assert.equal(lock.packages[''].version, VERSION);
  assert.equal(createPublicKey({ key: Buffer.from(RELEASE_PUBLIC_KEY, 'base64'), format: 'der', type: 'spki' }).asymmetricKeyType, 'ed25519');
  assert.equal(RELEASE_PUBLIC_KEY, 'MCowBQYDK2VwAyEAMjXwBSNcXLJzJnOHsx8uV52CTW8EgommII5Qr41fecY=');
  for (const key of ['preinstall', 'install', 'postinstall']) assert.equal(pkg.scripts[key], undefined);
});

test('publishable sample scripts accept media inputs without developer-specific paths', async () => {
  for (const name of ['landscape', 'showcase', 'merged']) {
    const source = await readFile(new URL(`../scripts/demo-${name}.mjs`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /[A-Z]:\\\\(?:BaiduNetdiskDownload|密码)/);
    assert.match(source, /process\.env\.EAC_DEMO_/);
  }
});

test('runtime version comes from package metadata and remains a running snapshot', async t => {
  const root = await mkdtemp(join(tmpdir(), 'eac-version-测试 '));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  await mkdir(join(root, 'src'));
  await copyFile(new URL('../src/version.mjs', import.meta.url), join(root, 'src/version.mjs'));
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module', version: '9.8.7' }));
  const options = { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10000 };
  const running = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { VERSION } from './src/version.mjs';
    import { writeFileSync } from 'node:fs';
    writeFileSync('package.json', JSON.stringify({ type: 'module', version: '9.8.8' }));
    const cached = await import('./src/version.mjs');
    console.log(JSON.stringify([VERSION, cached.VERSION]));
  `], options);
  assert.deepEqual(JSON.parse(running), ['9.8.7', '9.8.7']);
  const restarted = execFileSync(process.execPath, ['--input-type=module', '-e',
    "import { VERSION } from './src/version.mjs'; console.log(VERSION);"], options);
  assert.equal(restarted.trim(), '9.8.8');
});
