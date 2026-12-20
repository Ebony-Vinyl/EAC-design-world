import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../src/paths.mjs';

const run = (code, options = {}) => execFileSync(process.execPath, ['--input-type=module', '-e', code], {
  encoding: 'utf8', windowsHide: true, timeout: 30000, ...options,
});

test('installation paths and infrastructure work with Unicode/spaces and without a catalog or asset restoration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'eac paths 中文 #%-'));
  try {
    await mkdir(join(root, 'src'));
    for (const file of ['paths.mjs', 'history.mjs', 'store.mjs', 'local-runtime.mjs', 'version.mjs']) {
      await copyFile(new URL(`../src/${file}`, import.meta.url), join(root, 'src', file));
    }
    await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module', version: '0.0.0' }));
    await writeFile(join(root, 'npm-asset-map.json'), 'invalid map: paths must not restore assets');
    const paths = pathToFileURL(join(root, 'src/paths.mjs')).href;
    const result = JSON.parse(run(`
      import assert from 'node:assert/strict';
      import { isAbsolute, join } from 'node:path';
      const paths = await import(${JSON.stringify(paths)});
      assert.deepEqual(Object.keys(paths), ['ROOT']);
      assert.ok(isAbsolute(paths.ROOT));
      assert.notEqual(paths.ROOT, process.cwd());
      assert.notEqual(paths.ROOT, process.env.EAC_DATA_DIR);
      delete process.env.EAC_DATA_DIR;
      const { Store } = await import(new URL('./store.mjs', ${JSON.stringify(paths)}));
      assert.equal(new Store().root, join(paths.ROOT, '.eac'));
      await import(new URL('./local-runtime.mjs', ${JSON.stringify(paths)}));
      console.log(JSON.stringify(paths.ROOT));
    `, { cwd: tmpdir(), env: { ...process.env, EAC_DATA_DIR: join(root, 'user data') } }));
    assert.equal(await realpath(result), await realpath(root));
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

for (const first of ['open-design-library.mjs', 'catalog.mjs']) {
  test(`fresh process imports ${first} first without a TDZ or different library instance`, () => {
    const second = first === 'catalog.mjs' ? 'open-design-library.mjs' : 'catalog.mjs';
    const url = file => pathToFileURL(join(ROOT, 'src', file)).href;
    run(`
      import assert from 'node:assert/strict';
      await import(${JSON.stringify(url(first))});
      await import(${JSON.stringify(url(second))});
      const catalog = await import(${JSON.stringify(url('catalog.mjs'))});
      const library = await import(${JSON.stringify(url('open-design-library.mjs'))});
      assert.ok(library.openDesignTemplates.length > 0);
      assert.equal((await catalog.loadLibrary()).openDesignTemplates, library.openDesignTemplates);
      assert.ok(catalog.getTemplates().length >= catalog.templates.length);
    `, { cwd: tmpdir() });
  });
}
