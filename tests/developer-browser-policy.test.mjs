import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const entries = ['scripts/smoke.mjs', 'scripts/verify-picker.mjs', 'scripts/verify-picker-layout.mjs',
  'scripts/verify-open-design.mjs', 'scripts/demo-film.mjs', 'scripts/generate-library-previews.mjs',
  'ui/verify.mjs', 'scripts/provision-fonts.py'];
const state = { id: 'fixture-project', title: 'EAC design world · 实机示例', assets: [{}], clips: [{}] };
const modules = new Map([
  ['playwright', `export const chromium = { executablePath: () => '/missing-bundled-browser', launch: async options => globalThis.__eacBrowserPolicyProbe(options) };`],
  ['node:fs', `import { existsSync as exists } from 'node:fs'; export const existsSync = path => String(path).endsWith('/dist/index.html') || exists(path);
    export const readFileSync=path=>String(path).endsWith('data.js')?'window.FILMS=[];':'';
    export const createReadStream=()=>{throw new Error('unexpected real file stream')};`],
  ['node:fs/promises', `export const mkdir = async()=>{}, writeFile=async()=>{}, rm=async()=>{}, copyFile=async()=>{}, access=async()=>{};
    export const mkdtemp=async()=>'/fixture', realpath=async path=>path;
    export const readFile=async path=>String(path).endsWith('data.js') ? 'window.FILMS=[];' : String(path).endsWith('.css') ? '' : '${JSON.stringify({ designSystems: [], templates: [], output: '/fixture.mp4' })}';`],
  ['node:http', `export default {createServer:()=>({listen:(...args)=>args.at(-1)(), address:()=>({port:1234}), close:done=>done?.()})};`],
  ['vite', `export const createServer=async()=>({listen:async()=>{}, close:async()=>{},resolvedUrls:{local:['http://127.0.0.1:1234/']}});`],
  ['node:child_process', `export const spawn=()=>{throw new Error('unexpected process before browser launch')}, spawnSync=spawn;`],
  [resolve(root, 'src/paths.mjs'), `export const ROOT=${JSON.stringify(root)};`],
  [resolve(root, 'src/engine.mjs'), `export const createEngine=async()=>({close:async()=>{},handle:async name=>name==='job_status'?{status:'completed',result:{path:'/fixture.mp4',qa:{}}}: {id:'fixture-project'}});`],
  [resolve(root, 'src/server.mjs'), `export const startServer=async()=>({url:'http://127.0.0.1:1234',port:1234,close:async()=>{}});`],
  [resolve(root, 'src/catalog.mjs'), `export const templates=[];`],
  [resolve(root, 'src/render-template.mjs'), `export const renderTemplate=async()=>{};`],
  [resolve(root, 'src/media/index.mjs'), `export const composeMusic=async()=>{}, synthesizeVoice=async()=>{}, renderTimeline=async()=>{}, qualityCheck=async()=>{}, remapTranscriptToTimeline=()=>{};`],
]);

async function atLaunch(entry, explicitPath) {
  let source = await readFile(resolve(root, entry), 'utf8');
  if (entry.endsWith('.py')) {
    const marker = 'SMOKE_JS = r"""';
    const start = source.indexOf(marker);
    assert.ok(start >= 0);
    const end = source.indexOf('"""', start + marker.length);
    assert.ok(end > start);
    source = source.slice(start + marker.length, end);
  }
  const result = await build({ stdin: { contents: source, sourcefile: entry, resolveDir: entry.endsWith('.py') ? root : resolve(root, entry, '..') },
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    define: { 'import.meta.url': JSON.stringify(pathToFileURL(resolve(root, entry)).href) },
    banner: { js: `const console={log(){},error(){}}; const setTimeout=done=>queueMicrotask(done);
      const fetch=async()=>({ok:true,json:async()=>({projects:[${JSON.stringify(state)}],id:'fixture-job',status:'completed',result:{path:'/fixture.mp4'}})});` },
    plugins: [{ name: 'isolate-script-side-effects', setup(builder) {
      builder.onResolve({ filter: /.*/ }, args => {
        if (args.namespace === 'fixture') return { path: args.path, external: true };
        const key = args.path.startsWith('.') ? resolve(args.resolveDir, args.path) : args.path;
        if (modules.has(key)) return { path: key, namespace: 'fixture' };
        if (!args.path.startsWith('node:') && ![resolve(root, 'src/browser.mjs'), resolve(root, 'ui/api.js')].includes(key)) {
          throw new Error(`Unisolated script dependency: ${args.path}`);
        }
      });
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: modules.get(args.path), loader: 'js' }));
    } }],
  });
  const previous = process.env.EAC_BROWSER;
  const stop = new Error('stop before creating a real browser');
  let options;
  process.env.EAC_BROWSER = explicitPath;
  globalThis.__eacBrowserPolicyProbe = value => { options = value; throw stop; };
  try {
    await assert.rejects(import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}#${entry}-${encodeURIComponent(explicitPath)}`), error => error === stop || /浏览器不存在/.test(error.message));
    return options;
  } finally {
    if (previous === undefined) delete process.env.EAC_BROWSER;
    else process.env.EAC_BROWSER = previous;
    delete globalThis.__eacBrowserPolicyProbe;
  }
}

for (const entry of entries) {
  test(`${entry} uses the shared browser override without starting services or writing assets`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'eac-browser-测试 空格-'));
    const executable = join(directory, 'browser.exe');
    try {
      await writeFile(executable, 'fixture, never executed');
      assert.deepEqual(await atLaunch(entry, executable), { executablePath: executable, headless: true });
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  test(`${entry} rejects a missing explicit browser instead of silently falling back`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'eac-browser-missing-'));
    try { assert.equal(await atLaunch(entry, join(directory, 'missing.exe')), undefined); }
    finally { await rm(directory, { recursive: true, force: true }); }
  });
}
