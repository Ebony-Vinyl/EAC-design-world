import { browserLaunchOptions } from './browser.mjs';
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, stat, readFile, writeFile, rm, realpath, rename } from 'node:fs/promises';
import { resolve, join, dirname, relative, isAbsolute, extname } from 'node:path';
import { createHash } from 'node:crypto';
import { ROOT } from './paths.mjs';
import { resolveTemplate } from './catalog.mjs';
import { qualityCheck, runMediaProcess, outputAliasesInput } from './media/index.mjs';
import { chromium } from 'playwright';
import { validateMotionComposition, motionFromHtml } from './motion-composition.mjs';
import { DesignStore } from './design-store.mjs';
import { validatePackagePath, packageLimits } from './template-package.mjs';
import { previewCsp } from './preview-policy.mjs';

const within = (root, file) => { const rel = relative(root, file); return !rel.startsWith('..') && !isAbsolute(rel); };
const motionAssetRoots = ['vendor/onetake/lib', 'vendor/motion-web', 'vendor/eac-motion'];
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.glb': 'model/gltf-binary', '.mp4': 'video/mp4' };

async function assetServer(root, entry) {
  const server = http.createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname);
      let file;
      if (pathname === '/__film.html') file = entry;
      else if (pathname.startsWith('/node_modules/')) file = resolve(ROOT, `.${pathname}`);
      else if (motionAssetRoots.some(directory => pathname.startsWith(`/${directory}/`))) file = resolve(ROOT, `.${pathname}`);
      else file = resolve(root, `.${pathname}`);
      const resolved = await realpath(file);
      if (resolved !== entry && !within(root, resolved) && !within(join(ROOT, 'node_modules'), resolved)
        && !motionAssetRoots.some(directory => within(join(ROOT, directory), resolved))) throw new Error('Path outside template');
      if (!(await stat(resolved)).isFile()) throw new Error('Not a file');
      res.writeHead(200, { 'content-type': types[extname(resolved)] || 'application/octet-stream' });
      createReadStream(resolved).pipe(res);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

const urlPath = path => path.split('/').map(encodeURIComponent).join('/');

async function fixedDesignSource({ store, id, revision }, width, height, signal) {
  if (!(store instanceof DesignStore)) throw new Error('designSource.store 必须是内部 DesignStore 实例');
  if (typeof id !== 'string' || !id || !Number.isInteger(revision) || revision < 1) throw new Error('源码视频渲染必须指定 artifactId 和固定 revision');
  if (![width, height].every(value => Number.isInteger(value) && value >= 16 && value <= 4096)) throw new Error('width 和 height 必须明确指定为 16 至 4096 的整数');
  const saved = await store.readContent(id, revision);
  if (saved.kind !== 'html') throw new Error('源码视频渲染仅支持 HTML 修订，不支持 Markdown 或 SVG');
  let native = false;
  try { motionFromHtml(saved.content, { canonical: true }); native = true; } catch {}
  if (native) throw new Error('原生动效请使用 render-motion');
  const source = store.fileFor(id, revision).path;
  const scope = `/design-preview/${encodeURIComponent(id)}/${revision}/`;
  const entry = validatePackagePath(saved.resourceContext?.entry || 'index.html');
  const entryUrl = scope + urlPath(entry);
  const files = new Map([[entryUrl, { bytes: Buffer.from(saved.content, 'utf8'), mime: 'text/html; charset=utf-8' }]]);
  const paths = [source];
  const resources = saved.resourceContext?.files || [];
  if (!Array.isArray(resources) || resources.length > packageLimits.files) throw new Error('源码资源数量无效');
  let total = 0;
  // Snapshot every published resource through the store's path/hash checks before
  // browser launch. The server serves these exact bytes, never a directory tree.
  for (const resource of resources) {
    signal?.throwIfAborted();
    const path = validatePackagePath(resource.path);
    const key = scope + urlPath(path);
    if (files.has(key)) throw new Error('源码资源路径重复');
    const file = await store.resourceFile(id, revision, path);
    paths.push(file.path);
    const bytes = await readFile(file.path);
    total += bytes.length;
    if (total > packageLimits.totalBytes || bytes.length !== resource.bytes
      || createHash('sha256').update(bytes).digest('hex') !== resource.sha256) throw new Error(`源码资源校验失败：${path}`);
    files.set(key, { bytes, mime: file.mime });
  }
  signal?.throwIfAborted();
  return { id, revision, source, scope, entryUrl, files, paths };
}

async function designAssetServer(design) {
  const server = http.createServer((req, res) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const url = new URL(req.url, origin);
    const file = url.origin === origin && design.files.get(url.pathname);
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); res.end(); return; }
    if (!file) { res.writeHead(404); res.end(); return; }
    const headers = { 'content-type': file.mime, 'content-length': file.bytes.length,
      'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'access-control-allow-origin': '*',
      // A listed resource can become a document through navigation or a frame.
      // Every response must retain the scope and sandbox, not only the entry.
      'content-security-policy': previewCsp(file.mime.startsWith('image/svg+xml') ? 'svg' : 'html', origin, "'none'", { resourceBase: design.scope }) };
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : file.bytes);
  });
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  return server;
}

export async function renderTemplate({ templateId, htmlPath, outputPath, duration, fps, width, height, scale = 1, audioPath, signal, onProgress, nativeComposition, designSource }) {
  signal?.throwIfAborted();
  outputPath = resolve(outputPath);
  if (extname(outputPath).toLowerCase() !== '.mp4') throw new Error('模板输出必须是 MP4 文件');
  if (designSource !== undefined && (templateId !== undefined || htmlPath !== undefined || nativeComposition !== undefined)) throw new Error('designSource 不能与 templateId、htmlPath 或 nativeComposition 混用');
  const design = designSource === undefined ? null : await fixedDesignSource(designSource, width, height, signal);
  if (design && await outputAliasesInput(outputPath, design.paths)) throw new Error('源码视频输出不能替换源文件或资源');
  signal?.throwIfAborted();
  const native = nativeComposition === undefined ? null : validateMotionComposition(nativeComposition);
  const template = design ? { source: 'design', width, height } : native ? { id: 'eac-motion', source: 'eac', width: native.width, height: native.height, duration: native.duration } : await resolveTemplate(templateId);
  if (native && !htmlPath) throw new Error('原生动效渲染需要已保存的 HTML');
  if (template.previewMode === 'interactive' && htmlPath && resolve(ROOT, htmlPath) === resolve(ROOT, template.entry)) {
    throw new Error(`模板 ${template.id} 是原始实时交互页面；请用 record-browser 录制，或将定制合成另存为支持 __seek(t) 的 htmlPath`);
  }
  if (!design && !htmlPath && !template.entry) throw new Error(`模板 ${template.id} 只有提示词或示例，没有可渲染的源文件；请提交 htmlPath 或改用其它模板`);
  if (!htmlPath && template.previewMode === 'interactive') throw new Error(`模板 ${template.id} 是实时交互页面；请用 record-browser 录制实际操作，或先定制为支持 __seek(t) 的 htmlPath 再逐帧渲染`);
  if (!htmlPath && template.renderable === false) throw new Error(`模板 ${template.id} 的运行时依赖不可用（${template.status}），不能直接渲染；请补全依赖或提交定制 htmlPath`);
  const source = design ? design.source : resolve(ROOT, htmlPath || template.entry);
  const sourceRoot = htmlPath ? dirname(source) : template.source === 'mg-styles-15' ? join(ROOT, 'vendor/mg-styles-15') : dirname(source);
  if (template.id === '04-3d-render' && !htmlPath) throw new Error('此三维模板依赖预渲染 Blender 资产，请先生成其资产再渲染');
  scale = Number(scale);
  if (!Number.isFinite(scale) || scale < 0.2 || scale > 1) throw new Error('scale 必须为 0.2 至 1');
  const assetRoot = design ? null : await realpath(sourceRoot);
  await mkdir(dirname(outputPath), { recursive: true });
  const framesDir = await mkdtemp(join(dirname(outputPath), '.eac-frames-'));
  const stagedOutput = join(framesDir, 'render.mp4');
  let assets;
  let browser;
  const errors = [];
  const missing = new Set();
  const blocked = new Set();
  const ensureDesignResources = () => {
    if (design && (missing.size || blocked.size)) throw new Error(`源码资源加载或请求边界失败：${[...missing, ...blocked].slice(0, 8).join('; ')}`);
  };
  try {
    assets = design ? await designAssetServer(design) : await assetServer(assetRoot, source);
    const url = `http://127.0.0.1:${assets.address().port}`;
    browser = await chromium.launch(browserLaunchOptions(chromium));
    const abort = () => { void browser.close(); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      signal?.throwIfAborted();
      const context = await browser.newContext({ viewport: { width: template.width, height: template.height }, deviceScaleFactor: scale,
        ...(design ? { serviceWorkers: 'block', acceptDownloads: false } : {}) });
      if (design) await context.routeWebSocket('**/*', async socket => {
        blocked.add(`WebSocket: ${socket.url()}`);
        await socket.close({ code: 1008, reason: 'Source network isolation' });
      });
      if (design) await context.route('**/*', async route => {
        const request = route.request();
        const target = new URL(request.url());
        const data = target.protocol === 'data:' && ['image', 'font', 'media'].includes(request.resourceType());
        const allowed = target.origin === url && design.files.has(target.pathname) && ['GET', 'HEAD'].includes(request.method()) && !request.redirectedFrom();
        if (!allowed && !data) { blocked.add(request.url()); await route.abort('blockedbyclient'); return; }
        if (data) { await route.continue(); return; }
        try {
          // Playwright may follow a continued request's redirect without another
          // route callback. Fetch only the private URL and refuse every redirect.
          const response = await route.fetch({ maxRedirects: 0, timeout: 30_000 });
          if (response.status() >= 300 && response.status() < 400) {
            blocked.add(`redirect: ${request.url()}`);
            await route.abort('blockedbyclient');
          } else await route.fulfill({ response });
        } catch (error) {
          missing.add(`${request.url()}: ${error.message}`);
          await route.abort('failed').catch(() => {});
        }
      });
      const page = await context.newPage();
      await page.addInitScript(() => { window.__odMotionRender = true; });
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('response', (response) => { if (response.status() >= 400) missing.add(response.url()); });
      if (design) page.on('requestfailed', request => missing.add(`${request.url()}: ${request.failure()?.errorText || 'failed'}`));
      const entryRelative = design ? design.entryUrl : htmlPath ? '/__film.html' : `/${relative(sourceRoot, source).replaceAll('\\', '/')}`;
      await page.goto(`${url}${entryRelative}`, { waitUntil: 'load', timeout: 45000 });
      ensureDesignResources();
      try {
        await page.waitForFunction(({ allowCss, strict }) => {
          if (window.__ready === true) return true;
          if (strict) return false;
          if (allowCss && document.getAnimations().length > 0) return true;
          const values = window.__timelines;
          const timelines = Array.isArray(values) ? values : values instanceof Map ? [...values.values()] : values && typeof values === 'object' ? Object.values(values) : [];
          return timelines.some(timeline => typeof timeline?.seek === 'function');
        }, { allowCss: template.source === 'open-design', strict: Boolean(design) }, { timeout: 15000 });
        if (!design) await page.evaluate(allowCss => {
          const values = window.__timelines;
          const timelines = Array.isArray(values) ? values : values instanceof Map ? [...values.values()] : values && typeof values === 'object' ? Object.values(values) : [];
          for (const timeline of timelines) {
            if (typeof timeline?.pause === 'function') timeline.pause();
          }
          if (typeof window.renderAt !== 'function' && typeof window.__seek !== 'function' && timelines.length) {
            window.__seek = time => { for (const timeline of timelines) timeline.seek?.(time, false); };
            window.__ready = true;
          } else if (allowCss && typeof window.renderAt !== 'function' && typeof window.__seek !== 'function' && document.getAnimations().length) {
            const animations = document.getAnimations();
            animations.forEach(animation => animation.pause());
            window.__seek = time => animations.forEach(animation => { animation.currentTime = time * 1000; });
            window.__ready = true;
          }
        }, template.source === 'open-design');
      } catch (error) {
        signal?.throwIfAborted();
        throw new Error(`${design ? '源码模板未就绪，必须实现 window.__ready=true 与 __seek(t)' : '模板未就绪'}：${errors.join('; ') || error.message}。缺失资源：${[...missing].slice(0, 8).join(', ')}`);
      }
      if (design && !await page.evaluate(() => window.__ready === true && typeof window.__seek === 'function')) throw new Error('源码视频渲染需要明确实现 window.__ready 和 __seek(t)，不能将静态预览作为成片');
      await page.evaluate(() => document.fonts.ready);
      // OpenDesign composition contract: pages may declare window.__timelines and/or
      // data-duration attributes instead of window.DEMO. Derive fps/duration from all
      // of them so any declared composition can be driven deterministically via __seek.
      const config = await page.evaluate(() => {
        const timelines = window.__timelines;
        const timelineList = Array.isArray(timelines) ? timelines : timelines instanceof Map ? [...timelines.values()] : timelines && typeof timelines === 'object' ? Object.values(timelines) : [];
        const timelineDurations = timelineList.flatMap((entry) => {
          if (!entry || typeof entry !== 'object') return [];
          const duration = typeof entry.duration === 'function' ? entry.duration() : entry.duration;
          return [duration, entry.total, entry.end].filter((value) => Number.isFinite(value));
        });
        const dataDurations = [...document.querySelectorAll('[data-duration]')]
          .map((node) => Number(node.getAttribute('data-duration'))).filter((value) => Number.isFinite(value) && value > 0);
        const declared = [...timelineDurations, ...dataDurations];
        return {
          fps: window.DEMO?.fps || window.__FPS || window.__meta?.fps,
          duration: window.DEMO?.duration || window.__DUR || window.__meta?.dur,
          hasTimelines: timelineList.length > 0,
          maxDeclared: declared.length ? Math.max(...declared) : undefined,
        };
      });
      const rate = Number(fps || config.fps || 30);
      const seconds = Number(duration || config.duration || config.maxDeclared || template.duration);
      if (!Number.isFinite(rate) || rate < 1 || rate > 60 || !Number.isFinite(seconds) || seconds <= 0 || seconds > 600) throw new Error('无效渲染时长或帧率');
      const seek = async (t) => page.evaluate(async (time) => {
        for (const animation of document.getAnimations()) { animation.pause(); animation.currentTime = time * 1000; }
        let render = window.renderAt || window.__seek;
        if (typeof render !== 'function' && window.__timelines) {
          const timelines = Array.isArray(window.__timelines) ? window.__timelines : Object.values(window.__timelines);
          const timeline = timelines.find((entry) => entry && typeof entry.seek === 'function');
          if (timeline) render = timeline.seek.bind(timeline);
        }
        if (typeof render !== 'function') throw new Error('模板缺少 renderAt(t)、__seek(t) 或 __timelines.seek(t)');
        await render(time);
        await document.fonts.ready;
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      }, t);
      const hash = (data) => createHash('sha256').update(data).digest('hex');
      await seek(Math.min(1, seconds / 2));
      ensureDesignResources();
      const first = await page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' });
      await seek(Math.min(1, seconds / 2));
      const second = await page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' });
      const exactPixels = hash(first) === hash(second);
      const pixelCheck = exactPixels ? { meanDifference: 0, significantPixelRatio: 0 } : await page.evaluate(async ({ first, second }) => {
        const load = async (bytes) => {
          const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width; canvas.height = bitmap.height;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(bitmap, 0, 0);
          bitmap.close();
          return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        };
        const a = await load(first), b = await load(second);
        if (a.length !== b.length) return { meanDifference: 255, significantPixelRatio: 1 };
        let sum = 0, significant = 0;
        for (let i = 0; i < a.length; i += 4) {
          let largest = 0;
          for (let c = 0; c < 3; c++) { const difference = Math.abs(a[i + c] - b[i + c]); sum += difference; largest = Math.max(largest, difference); }
          if (largest > 3) significant++;
        }
        return { meanDifference: sum / (a.length / 4 * 3), significantPixelRatio: significant / (a.length / 4) };
      }, { first: [...first], second: [...second] });
      // GPU shadow dithering can change a few low bits without changing the timed composition.
      const deterministic = exactPixels || (pixelCheck.meanDifference < 0.5 && pixelCheck.significantPixelRatio < 0.0005);
      if (!deterministic) {
        await writeFile(join(dirname(outputPath), 'determinism-a.png'), first);
        await writeFile(join(dirname(outputPath), 'determinism-b.png'), second);
        await writeFile(join(dirname(outputPath), 'determinism.json'), JSON.stringify(pixelCheck, null, 2));
        throw new Error(`同一时间点的画面不一致，确定性检查失败；已保存两张对比帧。像素差异：${JSON.stringify(pixelCheck)}`);
      }
      const frameCount = Math.round(seconds * rate);
      for (let frame = 0; frame < frameCount; frame++) {
        signal?.throwIfAborted();
        await seek(frame / rate);
        await page.screenshot({ path: join(framesDir, `${String(frame).padStart(6, '0')}.jpg`), type: 'jpeg', quality: 96 });
        ensureDesignResources();
        if (frame % 15 === 0) onProgress?.(frame / frameCount);
      }
      if (errors.length) throw new Error(`模板运行错误：${errors.slice(0, 3).join('; ')}`);
      const args = ['-framerate', String(rate), '-i', join(framesDir, '%06d.jpg')];
      if (audioPath) args.push('-i', resolve(audioPath));
      args.push('-c:v', 'libx264', '-crf', '17', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2');
      if (audioPath) args.push('-af', 'loudnorm=I=-16:TP=-1.5:LRA=9', '-c:a', 'aac', '-b:a', '192k');
      args.push('-t', String(seconds), '-movflags', '+faststart', stagedOutput);
      try {
        // Templates support up to 600 seconds; encoding needs its own ten-minute bound.
        await runMediaProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { signal, timeout: 600_000 });
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        throw new Error(`Template encoding failed: ${error.message}`, { cause: error });
      }
      const qa = await qualityCheck({ path: stagedOutput, expectedDuration: seconds, signal });
      if (!qa.ok) throw new Error(`模板成片技术质检失败：${qa.errors.join('; ')}`);
      ensureDesignResources();
      signal?.throwIfAborted();
      await rename(stagedOutput, outputPath);
      qa.path = outputPath;
      const report = { path: outputPath, templateId: native ? template.id : templateId, source, duration: seconds, fps: rate, deterministic, exactPixels, pixelCheck, missingAssets: [...missing],
        referencePreview: !design && !htmlPath, qa, productionReady: qa.ok && missing.size === 0,
        ...(design ? { artifactId: design.id, sourceRevision: design.revision, resourceScope: design.scope } : {}),
        warning: !design && !htmlPath ? '此输出是原模板示例预览；用户成片须定制内容后提交 htmlPath。' : undefined };
      await writeFile(join(dirname(outputPath), 'template-report.json'), JSON.stringify(report, null, 2));
      return report;
    } finally { signal?.removeEventListener('abort', abort); }
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    await browser?.close();
    if (assets) await new Promise((done) => { assets.close(done); assets.closeAllConnections(); });
    if (within(dirname(outputPath), framesDir) && framesDir.includes('.eac-frames-')) await rm(framesDir, { recursive: true, force: true });
  }
}
