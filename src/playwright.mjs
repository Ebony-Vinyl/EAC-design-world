import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let validated = null;

/**
 * Resolve Playwright's `chromium` with self-healing retry semantics.
 *
 * Why this exists: a top-level `import { chromium } from 'playwright'` makes a
 * transient failure permanent. Node caches a failed ESM evaluation for the whole
 * process lifetime, so if `node_modules/playwright` was mid-install (npm ci, plugin
 * update, antivirus lock) when the module was first evaluated, every later
 * render-template job re-throws the same TypeError until the service restarts —
 * the symptom users report as "playwright 未定义" / "still broken".
 *
 * CommonJS `require()` behaves differently: Node drops a half-initialized module
 * from the cache when evaluation throws, so the next call retries from disk.
 * We therefore validate through both loaders and cache only a value that is
 * proven usable, which keeps one bad moment from poisoning the service.
 */
export async function loadChromium() {
  if (validated) return validated;
  const failures = [];

  try {
    const namespace = await import('playwright');
    const candidate = namespace?.chromium ?? namespace?.default?.chromium;
    if (typeof candidate?.launch === 'function') return (validated = candidate);
    failures.push(`ESM 导入未提供 chromium.launch（${describe(namespace)}）`);
  } catch (error) {
    failures.push(`ESM 导入失败：${message(error)}`);
  }

  try {
    const module = require('playwright');
    const candidate = module?.chromium ?? module?.default?.chromium;
    if (typeof candidate?.launch === 'function') return (validated = candidate);
    failures.push(`CommonJS 导入未提供 chromium.launch（${describe(module)}）`);
  } catch (error) {
    failures.push(`CommonJS 导入失败：${message(error)}`);
  }

  throw new Error([
    '无法加载 Playwright（render-template 需要它逐帧驱动浏览器）。',
    ...failures.map(line => `  · ${line}`),
    `  · 解析路径：${resolvedPlaywrightPath()}`,
    '修复方式：在插件目录（EAC-design-world）执行 `npm ci`，然后重启 Harness 以清除进程内的模块缓存。',
    '若仅缺少浏览器可执行文件，可设置 EAC_BROWSER 指向 Chrome/Edge，或执行 `npx playwright install chromium`。',
  ].join('\n'));
}

function resolvedPlaywrightPath() {
  try { return require.resolve('playwright'); }
  catch (error) { return `未解析到包（${message(error)}）`; }
}

function describe(value) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  const keys = Object.keys(value).slice(0, 6);
  return `导出的键：${keys.length ? keys.join(', ') : '无'}`;
}

function message(error) {
  return error?.message || String(error);
}
