import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scanArchitecture, architectureViolations, dependencyCycles } from '../scripts/check-architecture.mjs';

async function fixture(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'eac-architecture-测试 '));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), text);
  }
  return scanArchitecture(root);
}

test('the first-party production and tooling graph respects architecture rules', async () => {
  const graph = await scanArchitecture();
  for (const entry of ['src/engine.mjs', 'ui/main.jsx', 'plugin/host.mjs', 'scripts/check-architecture.mjs', 'vite.config.mjs']) {
    assert.ok(graph.files.includes(entry), `scanner includes ${entry}`);
  }
  assert.ok(graph.edges.length > 0);
  assert.deepEqual(architectureViolations(graph), []);
});

test('aliased architecture roots retain relative graph names, cycles and escape rejection', async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'eac-architecture-alias-'));
  t.after(() => rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = join(temporary, 'source');
  const alias = join(temporary, 'alias');
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src/a.mjs'), "import './b.mjs'; import '../../outside.mjs';");
  await writeFile(join(root, 'src/b.mjs'), "import './a.mjs';");
  await writeFile(join(temporary, 'outside.mjs'), '');
  await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const graph = await scanArchitecture(alias);
  assert.deepEqual(graph.edges.map(({ from, to }) => [from, to]), [
    ['src/a.mjs', '../outside.mjs'], ['src/a.mjs', 'src/b.mjs'], ['src/b.mjs', 'src/a.mjs'],
  ]);
  assert.deepEqual(dependencyCycles(graph), [['src/a.mjs', 'src/b.mjs']]);
  assert.deepEqual(architectureViolations(graph), [
    'Import escapes the repository: src/a.mjs -> ../outside.mjs',
    'Dependency cycle: src/a.mjs <-> src/b.mjs',
  ]);
});

test('syntax inventory follows imports, re-exports and literal dynamic imports, not comments', async t => {
  const graph = await fixture(t, {
    'src/a.mjs': "import './b.mjs'; export { x } from './c.mjs'; await import('./d.mjs'); // import './ghost.mjs'\n",
    'src/b.mjs': '', 'src/c.mjs': 'export const x = 1;', 'src/d.mjs': '',
  });
  assert.deepEqual(graph.edges.map(edge => edge.to), ['src/b.mjs', 'src/c.mjs', 'src/d.mjs']);
  assert.deepEqual(architectureViolations(graph), []);
});

test('browser code cannot import Node builtins or runtime modules; the verification runner can', async t => {
  const graph = await fixture(t, {
    'ui/main.jsx': "import fs from 'node:fs'; import '../src/store.mjs'; export const App = () => <div/>;",
    'ui/verify.mjs': "import '../src/store.mjs'; import 'node:fs';",
    'src/store.mjs': '',
  });
  const failures = architectureViolations(graph);
  assert.equal(failures.length, 2);
  assert.ok(failures.every(message => message.includes('ui/main.jsx')));
});

test('runtime modules cannot reach adapters and foundational modules cannot reach catalog', async t => {
  const graph = await fixture(t, {
    'src/store.mjs': "import '../ui/main.js'; import '../plugin/host.mjs'; import '../scripts/task.mjs'; import './catalog.mjs';",
    'src/catalog.mjs': '', 'ui/main.js': '', 'plugin/host.mjs': '', 'scripts/task.mjs': '',
  });
  assert.equal(architectureViolations(graph).length, 4);
});

test('shared browser policy cannot acquire a transitive Node dependency', async t => {
  const graph = await fixture(t, {
    'ui/main.js': "import '../src/preview-policy.mjs';",
    'src/preview-policy.mjs': "import './store.mjs';", 'src/store.mjs': '',
  });
  assert.equal(architectureViolations(graph).length, 2);
});

test('shared motion document stays browser-safe without granting runtime modules UI access', async t => {
  const graph = await fixture(t, {
    'ui/editor.jsx': "import '../src/motion-composition.mjs';",
    'src/motion-composition.mjs': "import './store.mjs';", 'src/store.mjs': '',
  });
  assert.equal(architectureViolations(graph).length, 2);
});

test('cycles through re-exports and dynamic imports are rejected, including self-imports', async t => {
  const graph = await fixture(t, {
    'src/a.mjs': "export * from './b.mjs';", 'src/b.mjs': "await import('./a.mjs');",
    'src/self.mjs': "import './self.mjs';",
  });
  assert.deepEqual(dependencyCycles(graph), [['src/a.mjs', 'src/b.mjs'], ['src/self.mjs']]);
  assert.equal(architectureViolations(graph).filter(message => message.startsWith('Dependency cycle:')).length, 2);
});

test('shared dependencies in an acyclic diamond are not cycles', async t => {
  const graph = await fixture(t, {
    'src/a.mjs': "import './b.mjs'; import './c.mjs';", 'src/b.mjs': "import './d.mjs';",
    'src/c.mjs': "import './d.mjs';", 'src/d.mjs': '',
  });
  assert.deepEqual(dependencyCycles(graph), []);
  assert.deepEqual(architectureViolations(graph), []);
});

test('missing local imports fail rather than silently disappearing from the graph', async t => {
  const graph = await fixture(t, { 'src/a.mjs': "import './missing.mjs';" });
  assert.match(architectureViolations(graph).join('\n'), /Missing local import/);
});

test('invalid module syntax fails parsing', async t => {
  await assert.rejects(fixture(t, { 'src/a.mjs': 'export const = ;' }), /Build failed/);
});

test('module-name casing cannot bypass rules on case-insensitive filesystems', async t => {
  const graph = await fixture(t, { 'src/a.mjs': "import './B.mjs';", 'src/b.mjs': '' });
  assert.match(architectureViolations(graph).join('\n'), /Import casing differs/);
});

test('TypeScript and CommonJS imports use the same browser boundary rules', async t => {
  const graph = await fixture(t, {
    'ui/main.tsx': "import fs from 'fs'; export const App = () => <div/>;",
    'ui/helper.cjs': "const fs = require('node:fs'); module.exports = fs;",
  });
  assert.equal(architectureViolations(graph).length, 2);
});

test('Vite-style extensionless imports resolve to the actual module, including hidden cycles', async t => {
  const graph = await fixture(t, {
    'ui/main.jsx': "import './helper';", 'ui/helper.jsx': "import './main';",
  });
  assert.deepEqual(dependencyCycles(graph), [['ui/helper.jsx', 'ui/main.jsx']]);
  assert.equal(architectureViolations(graph).length, 1);
});

test('package self-references resolve through exports and cannot bypass the runtime boundary', async t => {
  const graph = await fixture(t, {
    'package.json': JSON.stringify({ name: 'eac-fixture', type: 'module', exports: { './client': './plugin/client.js' } }),
    'src/a.mjs': "import 'eac-fixture/client';", 'plugin/client.js': '',
  });
  assert.equal(graph.edges[0].to, 'plugin/client.js');
  assert.match(architectureViolations(graph).join('\n'), /Runtime depends on an entry-point/);
});

test('file URLs are local dependencies and cannot bypass browser isolation', async t => {
  const root = await mkdtemp(join(tmpdir(), 'eac-file-url-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  await mkdir(join(root, 'src')); await mkdir(join(root, 'ui'));
  await writeFile(join(root, 'src/store.mjs'), '');
  await writeFile(join(root, 'ui/main.js'), `import ${JSON.stringify(pathToFileURL(join(root, 'src/store.mjs')).href)};`);
  const graph = await scanArchitecture(root);
  assert.equal(graph.edges[0].to, 'src/store.mjs');
  assert.match(architectureViolations(graph).join('\n'), /Browser code depends/);
});

test('Windows cross-drive and UNC targets are checkout escapes on every platform', () => {
  for (const to of ['C:/outside/task.cjs', '//server/share/task.cjs']) {
    const graph = { files: ['src/a.mjs'], edges: [{ from: 'src/a.mjs', to, local: true, exists: true }] };
    assert.match(architectureViolations(graph).join('\n'), /Import escapes the repository/);
  }
});

test('file URL aliases preserve physical targets, missing imports and browser boundaries', async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'eac-file-url-alias-'));
  t.after(() => rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = join(temporary, 'source');
  const alias = join(temporary, 'alias');
  await mkdir(join(root, 'src'), { recursive: true });
  await mkdir(join(root, 'ui'));
  await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(root, 'src/store.mjs'), '');
  await writeFile(join(temporary, 'outside.mjs'), '');
  const urls = ['src/store.mjs', 'src/missing.mjs', '../outside.mjs']
    .map(file => pathToFileURL(join(alias, file)).href);
  await writeFile(join(root, 'ui/main.js'), urls.map(url => `import ${JSON.stringify(url)};`).join('\n'));
  const graph = await scanArchitecture(root);
  assert.deepEqual(graph.edges.filter(edge => edge.exists).map(edge => edge.to), ['../outside.mjs', 'src/store.mjs']);
  assert.equal(graph.edges.filter(edge => !edge.exists).length, 1);
  const violations = architectureViolations(graph);
  assert.ok(violations.includes('Browser code depends on Node/runtime code: ui/main.js -> src/store.mjs'));
  assert.ok(violations.includes('Import escapes the repository: ui/main.js -> ../outside.mjs'));
  assert.ok(violations.some(message => message.startsWith('Missing local import:') && message.endsWith('/missing.mjs')));
});

test('Vite raw/url references are assets, while Node query imports remain executable edges', async t => {
  const graph = await fixture(t, {
    'ui/a.jsx': "import './b.js?raw'; import '../src/task.mjs?url';",
    'ui/b.js': "import './a.jsx';", 'src/task.mjs': "import './worker.mjs?raw';", 'src/worker.mjs': '',
  });
  assert.deepEqual(dependencyCycles(graph), []);
  assert.deepEqual(architectureViolations(graph), []);
  assert.equal(graph.edges.find(edge => edge.from === 'src/task.mjs').asset, false);
});

test('new native module loaders cannot bypass the ESM graph with createRequire', async t => {
  const graph = await fixture(t, {
    'src/a.mjs': "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); require('../scripts/task.cjs');",
    'scripts/task.cjs': '',
  });
  assert.match(architectureViolations(graph).join('\n'), /Native module loading belongs to maintenance-reload/);
});

test('extensionless imports with wrong casing cannot hide dependencies on Windows', async t => {
  const graph = await fixture(t, {
    'ui/api.js': "import './TEMPLATES';", 'ui/templates.js': "import './API';",
  });
  assert.ok(architectureViolations(graph).length >= 2);
  const windows = { files: ['ui/api.js', 'ui/templates.js'], edges: [
    { from: 'ui/api.js', requested: 'ui/TEMPLATES', resolvedSpelling: 'ui/TEMPLATES.js',
      to: 'ui/templates.js', local: true, exists: true },
  ] };
  assert.match(architectureViolations(windows).join('\n'), /Import casing differs/);
});

test('valued or encoded asset flags retain executable edges, matching Vite', async t => {
  for (const query of ['raw=false', '%72aw', 'url=false']) {
    const graph = await fixture(t, {
      'ui/api.js': `import './templates.js?${query}';`, 'ui/templates.js': "import './api.js';",
    });
    assert.deepEqual(dependencyCycles(graph), [['ui/api.js', 'ui/templates.js']], query);
    assert.equal(architectureViolations(graph).length, 1, query);
  }
});
