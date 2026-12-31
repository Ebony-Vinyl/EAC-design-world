import http from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import { readFile, stat, realpath } from 'node:fs/promises';
import { resolve, join, extname, relative, isAbsolute, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './paths.mjs';
import { getTemplates } from './catalog.mjs';
import { createEngine } from './engine.mjs';
import { creationLinks } from './creation-workflow.mjs';
import { toolErrorDetails } from './tool-error.mjs';
import { designArtifactKinds } from './design-store.mjs';
import { VERSION } from './version.mjs';
import { createMaintenance } from './maintenance.mjs';
import { RELEASE_PUBLIC_KEY } from './maintenance-key.mjs';
import { injectPreviewBridge, previewConfig } from './template-preview-bridge.mjs';
import { previewCsp } from './preview-policy.mjs';
import { createAudioTemplates } from './audio-templates.mjs';
import { isAudioTemplate } from './local-voice.mjs';

const mime = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp4': 'video/mp4',
  '.webm': 'video/webm', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.flac': 'audio/flac',
  '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.aac': 'audio/aac', '.bmp': 'image/bmp',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.glb': 'model/gltf-binary',
  '.hdr': 'application/octet-stream', '.exr': 'application/octet-stream',
  '.md': 'text/markdown; charset=utf-8', '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.pdf': 'application/pdf', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
};
const inside = (root, path) => {
  const rel = relative(root, path);
  return !rel.startsWith('..') && !isAbsolute(rel);
};
// The composer controls live inside the Harness dsh-app context and must reach this one
// endpoint across origins. Only this route relaxes CORS, and only for trusted origins.
const trustedOrigin = (value) => Boolean(value) && (
  /^dsh-app:/i.test(value) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(value) ||
  (process.env.EAC_COMPOSER_ORIGIN ? value === process.env.EAC_COMPOSER_ORIGIN : false)
);
function cors(response, request) {
  const origin = request.headers.origin;
  if (trustedOrigin(origin)) response.setHeader('access-control-allow-origin', origin);
  response.setHeader('access-control-allow-methods', 'GET, PUT, OPTIONS');
  response.setHeader('access-control-allow-headers', 'content-type');
  response.setHeader('vary', 'origin');
}
function json(response, code, value) {
  response.writeHead(code, { 'content-type': mime['.json'], 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}
async function body(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new Error('请求必须使用 application/json');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 6 * 1024 * 1024) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}
// Only these read-oriented tools are exposed over the generic HTTP mapping; mutations keep
// their dedicated endpoints so method and status semantics stay explicit.
const exposedTools = new Set(['template_read', 'template_detail', 'library_read', 'library_list']);
async function serveUntrusted(request, response, file, kind, origin) {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) { response.writeHead(404); response.end(); return; }
  const headers = {
    'content-type': mime[extname(file).toLowerCase()] || 'application/octet-stream',
    'content-length': info.size, 'x-content-type-options': 'nosniff',
    'content-security-policy': previewCsp(kind, origin),
    'cache-control': 'no-store',
  };
  response.writeHead(200, headers);
  if (request.method === 'HEAD') { response.end(); return; }
  createReadStream(file).pipe(response);
}
async function serveArtifact(request, response, file, { preview, origin, assetBase, resourceBase }) {
  const info = await stat(file.path).catch(() => null);
  if (!info?.isFile()) { response.writeHead(404); response.end(); return; }
  const extension = extname(file.path).toLowerCase();
  const type = mime[extension] || 'application/octet-stream';
  const headers = { 'content-type': type, 'content-length': info.size, 'x-content-type-options': 'nosniff' };
  if (preview) {
    headers['content-security-policy'] = previewCsp(file.kind, origin, assetBase, { resourceBase });
    headers['cache-control'] = 'no-store';
    if (resourceBase) headers['access-control-allow-origin'] = '*';
  } else {
    const fallback = file.name.replace(/[^A-Za-z0-9._-]+/g, '_');
    headers['content-disposition'] = `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(file.name)}`;
  }
  response.writeHead(200, headers);
  if (request.method === 'HEAD') { response.end(); return; }
  createReadStream(file.path).pipe(response);
}
async function serveFile(request, response, file, { download = false } = {}) {
  const info = await stat(file);
  if (!info.isFile()) { response.writeHead(404); response.end(); return; }
  const extension = extname(file).toLowerCase();
  const headers = { 'content-type': mime[extension] || 'application/octet-stream', 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff',
    ...(['.woff2', '.woff', '.ttf'].includes(extension) ? { 'access-control-allow-origin': '*' } : {}) };
  if (download) {
    const name = basename(file);
    const fallback = name.replace(/[^A-Za-z0-9._-]+/g, '_');
    headers['content-disposition'] = `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  }
  if (request.method === 'HEAD') {
    response.writeHead(200, { ...headers, 'content-length': info.size });
    response.end();
    return;
  }
  if (request.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range);
    if (!match || (!match[1] && !match[2])) { response.writeHead(416, { 'content-range': `bytes */${info.size}` }); response.end(); return; }
    const start = match[1] ? Number(match[1]) : Math.max(0, info.size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(Number(match[2]), info.size - 1) : info.size - 1;
    if (start > end || start >= info.size) { response.writeHead(416, { 'content-range': `bytes */${info.size}` }); response.end(); return; }
    response.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${info.size}`, 'content-length': end - start + 1 });
    createReadStream(file, { start, end }).pipe(response);
  } else {
    response.writeHead(200, { ...headers, 'content-length': info.size });
    createReadStream(file).pipe(response);
  }
}

export async function startServer({ engine: suppliedEngine, port = Number(process.env.EAC_PORT || 4173), dev = false, maintenanceOptions = {}, audioTemplateOptions = {} } = {}) {
  let engine, maintenance, vite, audioTemplates;
  let resolveReady, rejectReady;
  const ready = new Promise((accept, reject) => { resolveReady = accept; rejectReady = reject; });
  ready.catch(() => {});
  let origin;
  const server = http.createServer(async (request, response) => {
    try {
      await ready;
      const url = new URL(request.url, 'http://127.0.0.1');
      const host = request.headers.host?.split(':')[0];
      if (!['localhost', '127.0.0.1', '['].includes(host)) return json(response, 403, { error: 'Invalid host' });
      if (url.pathname.startsWith('/api/')) {
        const requestOrigin = request.headers.origin;
        const loopback = (value) => value === origin || value === origin.replace('127.0.0.1', 'localhost');
        const composerRoute = url.pathname === '/api/composer';
        if (requestOrigin && !loopback(requestOrigin) && !(composerRoute && trustedOrigin(requestOrigin))) {
          return json(response, 403, { error: '跨来源请求被拒绝' });
        }
        if (url.pathname === '/api/health') return json(response, 200, { ok: true, name: 'EAC design world', version: VERSION, pid: process.pid, instanceId: maintenance.status().instanceId });
        if (url.pathname === '/api/audio-templates' && request.method === 'GET') return json(response, 200, await audioTemplates.catalog(engine.store.state.settings.ttsVoice));
        const audioMatch = /^\/api\/audio-templates\/([a-z0-9-]+)\/(install|cancel|select|preview|sample)$/.exec(url.pathname);
        if (audioMatch && isAudioTemplate(audioMatch[1])) {
          const [, id, action] = audioMatch;
          if (action === 'sample' && ['GET', 'HEAD'].includes(request.method)) {
            const path = await audioTemplates.samplePath(id);
            if (!path) return json(response, 404, { error: '试听尚未生成' });
            return serveFile(request, response, path);
          }
          if (request.method !== 'POST') return json(response, 405, { error: '请求方法不支持' });
          await body(request);
          if (action === 'select') {
            await audioTemplates.assertAvailable(id);
            await engine.settingsUpdate({ ttsVoice: id === 'default' ? '' : id });
          } else if (action === 'install' && audioTemplates.packFor(id)) await audioTemplates.install(id);
          else if (action === 'cancel' && audioTemplates.packFor(id)) audioTemplates.cancel(id);
          else if (action === 'preview') await audioTemplates.preview(id);
          else return json(response, 404, { error: '音频模板操作不存在' });
          return json(response, action === 'select' ? 200 : 202, await audioTemplates.catalog(engine.store.state.settings.ttsVoice));
        }
        if (url.pathname === '/api/maintenance' && request.method === 'GET') return json(response, 200, maintenance.status());
        if (url.pathname.startsWith('/api/maintenance/') && ['POST', 'PUT'].includes(request.method)) {
          const input = await body(request);
          const action = url.pathname.slice('/api/maintenance/'.length);
          if (action === 'settings' && request.method === 'PUT') return json(response, 200, await maintenance.settingsUpdate(input));
          if (action === 'announcements/refresh') return json(response, 200, await maintenance.refreshAnnouncements());
          if (action === 'announcements/ack') return json(response, 200, await maintenance.acknowledge(input.ids));
          if (['check', 'apply', 'local', 'reload', 'rollback'].includes(action)) return json(response, 202, maintenance.start(action, input));
          return json(response, 404, { error: '维护接口不存在' });
        }
        if (composerRoute) {
          cors(response, request);
          if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return; }
          if (request.method === 'PUT') return json(response, 200, await engine.handle('composer_update', await body(request)));
          if (request.method === 'GET') return json(response, 200, await engine.handle('composer_get', { sessionId: url.searchParams.get('sessionId') ?? undefined }));
        }
        if (url.pathname === '/api/creation-workflow' && ['GET', 'POST'].includes(request.method)) {
          const args = request.method === 'GET' ? { action: 'guide' } : await body(request);
          const result = await engine.handle('creation_workflow', args);
          return json(response, 200, creationLinks(result, origin));
        }
        if (url.pathname === '/api/library' && request.method === 'GET') return json(response, 200, await engine.library());
        if (['/api/design/template-copies', '/api/design/template-packages'].includes(url.pathname)) {
          if (request.method !== 'POST') return json(response, 405, { error: '模板操作仅支持 POST' });
          return json(response, url.pathname.endsWith('template-copies') ? 201 : 200,
            await engine.handle(url.pathname.endsWith('template-copies') ? 'design_template_create' : 'template_package', await body(request)));
        }
        if (url.pathname === '/api/design/projects' && request.method === 'POST') return json(response, 201, await engine.handle('design_project_create', await body(request)));
        if (url.pathname === '/api/design/artifacts' && request.method === 'POST') return json(response, 201, await engine.handle('design_artifact_save', await body(request)));
        if (url.pathname === '/api/design/artifacts/restore' && request.method === 'POST') {
          const { projectId, artifactId, revision, historyRevision } = await body(request);
          return json(response, 201, await engine.handle('design_artifact_restore', { projectId, artifactId, revision, historyRevision }));
        }
        if (url.pathname === '/api/design/state' && request.method === 'GET') return json(response, 200, await engine.handle('design_state', { sessionId: url.searchParams.get('sessionId') ?? undefined }));
        const motionMatch = /^\/api\/design\/projects\/([^/]+)\/motion(?:\/([^/]+))?$/.exec(url.pathname);
        const motionImages = /^\/api\/design\/projects\/([^/]+)\/images(?:\/([^/]+))?$/.exec(url.pathname);
        if (motionImages && request.method === 'GET') return json(response, 200, await engine.handle('motion_images', {
          projectId: decodeURIComponent(motionImages[1]), action: motionImages[2] ? 'read' : 'list',
          ...(motionImages[2] ? { candidateId: decodeURIComponent(motionImages[2]) } : {}) }));
        if (motionMatch && request.method === 'POST' && !motionMatch[2]) {
          const input = await body(request);
          const { action = 'save' } = input;
          if (!['save', 'aspect_variant'].includes(action)) throw Object.assign(new Error('action 必须为 save 或 aspect_variant'), { code: 'INVALID_ARGS' });
          return json(response, 201, await engine.handle('motion_composition', {
            ...input, action, projectId: decodeURIComponent(motionMatch[1]),
          }));
        }
        if (motionMatch && request.method === 'GET' && motionMatch[2]) return json(response, 200,
          await engine.handle('motion_composition', { action: 'read', projectId: decodeURIComponent(motionMatch[1]), artifactId: decodeURIComponent(motionMatch[2]),
            ...(url.searchParams.has('revision') ? { revision: Number(url.searchParams.get('revision')) } : {}) }));
        const designExportMatch = /^\/api\/design\/artifacts\/([^/]+)\/export\/(pdf|pptx|png)$/.exec(url.pathname);
        if (designExportMatch && ['POST', 'GET'].includes(request.method)) {
          const id = decodeURIComponent(designExportMatch[1]);
          const format = designExportMatch[2];
          const input = request.method === 'POST' ? await body(request) : {};
          const revision = input.revision ?? (url.searchParams.has('revision') ? Number(url.searchParams.get('revision')) : undefined);
          if (request.method === 'POST') {
            const { exportDesignArtifact } = await import('./design-export.mjs');
            const result = await exportDesignArtifact({ store: engine.designStore, id, format, revision, origin });
            return json(response, 201, { ...result, url: `/api/design/artifacts/${id}/export/${format}?revision=${result.revision}` });
          }
          const source = engine.designStore.fileFor(id, revision);
          const path = join(engine.designStore.root, 'exports', source.id, `v${source.revision}.${format}`);
          return await serveArtifact(request, response, { ...source, path, name: source.name.replace(/\.[^.]+$/, '') + `.${format}` }, { preview: false });
        }
        const designArtifactMatch = /^\/api\/design\/artifacts\/([^/]+)\/(content|preview|download)$/.exec(url.pathname);
        if (designArtifactMatch && ['GET', 'HEAD'].includes(request.method)) {
          const id = decodeURIComponent(designArtifactMatch[1]);
          const action = designArtifactMatch[2];
          const revision = url.searchParams.get('revision') ?? undefined;
          if (action === 'content') return json(response, 200, await engine.designStore.readContent(id, revision ? Number(revision) : undefined));
          const file = engine.designStore.fileFor(id, revision ? Number(revision) : undefined);
          if (action === 'preview') {
            if (file.resourceContext) {
              const target = `/design-preview/${encodeURIComponent(id)}/${file.revision}/${file.resourceContext.entry.split('/').map(encodeURIComponent).join('/')}`;
              response.writeHead(302, { location: target, 'cache-control': 'no-store' });
              response.end(); return;
            }
            const project = engine.designStore.project(file.projectId);
            const template = getTemplates().find(item => item.id === project.templateId && ['motion-web', 'onetake'].includes(item.source));
            const assetBase = template ? origin : undefined;
            return await serveArtifact(request, response, file, { preview: true, origin, assetBase });
          }
          return await serveArtifact(request, response, file, { preview: false });
        }
        const toolMatch = /^\/api\/tools\/([A-Za-z_][A-Za-z0-9_]*)$/.exec(url.pathname);
        if (toolMatch && request.method === 'POST') {
          const name = toolMatch[1];
          if (!exposedTools.has(name)) return json(response, 404, { error: '接口不存在' });
          return json(response, 200, await engine.handle(name, await body(request)));
        }
        if (url.pathname === '/api/state' && request.method === 'GET') return json(response, 200, await engine.state({ includeTemplates: url.searchParams.get('templates') !== '0' }));
        if (url.pathname === '/api/settings' && request.method === 'PUT') return json(response, 200, await engine.settingsUpdate(await body(request)));
        if (url.pathname === '/api/generation/models') {
          if (request.method === 'GET') return json(response, 200, await engine.handle('generation_models', { kind: url.searchParams.get('kind'), action: 'list' }));
          if (request.method === 'POST') return json(response, 200, await engine.handle('generation_models', { ...await body(request), action: 'refresh' }));
          return json(response, 405, { error: '模型目录仅支持 GET / POST' });
        }
        if (url.pathname === '/api/files' && ['GET', 'HEAD'].includes(request.method)) {
          const path = url.searchParams.get('path') || '';
          if (!await engine.canServeFile(path)) return json(response, 403, { error: '文件不属于已导入素材或输出目录' });
          const extension = extname(path).toLowerCase();
          if (['.html', '.htm', '.svg'].includes(extension)) {
            return await serveUntrusted(request, response, resolve(path), extension === '.svg' ? 'svg' : 'html', origin);
          }
          return await serveFile(request, response, resolve(path), { download: url.searchParams.get('download') === '1' });
        }
        if (url.pathname === '/api/projects' && request.method === 'POST') return json(response, 201, await engine.handle('project_create', await body(request)));
        if (url.pathname === '/api/jobs' && request.method === 'GET') {
          if (url.searchParams.size !== 1 || url.searchParams.getAll('clientRequestId').length !== 1) throw Object.assign(new Error('任务查询参数无效'), { code: 'INVALID_ARGS' });
          return json(response, 200, await engine.handle('job_status', { clientRequestId: url.searchParams.get('clientRequestId') }));
        }
        if (url.pathname === '/api/jobs' && request.method === 'POST') return json(response, 202, await engine.handle('job_submit', await body(request)));
        const generationMatch = /^\/api\/projects\/([^/]+)\/generations$/.exec(url.pathname);
        if (generationMatch) {
          const projectId = decodeURIComponent(generationMatch[1]);
          if (request.method === 'GET') return json(response, 200, await engine.handle('video_generations', { projectId, action: 'list' }));
          if (request.method === 'POST') return json(response, 200, await engine.handle('video_generations', { ...await body(request), projectId, action: 'import' }));
          return json(response, 405, { error: '视频候选仅支持 GET / POST' });
        }
        const productionMatch = /^\/api\/projects\/([^/]+)\/production(\/review)?$/.exec(url.pathname);
        const guideMatch = /^\/api\/projects\/([^/]+)\/production\/guide$/.exec(url.pathname);
        if (guideMatch) {
          if (!['GET', 'HEAD'].includes(request.method)) return json(response, 405, { error: '指南读取仅支持 GET / HEAD' });
          const guideId = url.searchParams.get('guideId') ?? undefined;
          const result = await engine.handle('production_workflow', { projectId: decodeURIComponent(guideMatch[1]), action: 'get-guide', guideId });
          if (!url.searchParams.has('download')) return json(response, 200, result);
          if (!guideId || !result.guide) return json(response, 400, { error: '下载需要固定指南版本 guideId' });
          response.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': 'attachment; filename="Motion.md"',
            'content-length': Buffer.byteLength(result.markdown), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
          response.end(request.method === 'HEAD' ? undefined : result.markdown);
          return;
        }
        const voiceMatch = /^\/api\/projects\/([^/]+)\/voices$/.exec(url.pathname);
        const generatedAudioMatch = /^\/api\/projects\/([^/]+)\/audio-generations$/.exec(url.pathname);
        if (generatedAudioMatch) {
          const projectId = decodeURIComponent(generatedAudioMatch[1]);
          if (request.method === 'GET') return json(response, 200, await engine.handle('audio_generations', { projectId, action: 'list' }));
          if (request.method === 'POST') return json(response, 200, await engine.handle('audio_generations', { ...await body(request), projectId }));
          return json(response, 405, { error: '音频候选仅支持 GET / POST' });
        }
        if (voiceMatch) {
          const projectId = decodeURIComponent(voiceMatch[1]);
          if (request.method === 'GET') return json(response, 200, await engine.handle('voice_generations', { projectId, action: 'list' }));
          if (request.method === 'POST') return json(response, 200, await engine.handle('voice_generations', { ...await body(request), projectId, action: 'adopt' }));
          return json(response, 405, { error: '配音候选仅支持 GET / POST' });
        }
        if (productionMatch) {
          const projectId = decodeURIComponent(productionMatch[1]);
          if (request.method === 'GET' && !productionMatch[2]) return json(response, 200,
            await engine.handle('production_workflow', { projectId, action: 'get' }));
          if (request.method !== 'POST') return json(response, 405, { error: '请求方法不支持' });
          return json(response, 200, await engine.handle(productionMatch[2] ? 'production_review' : 'production_workflow',
            { ...await body(request), projectId }));
        }
        if (url.pathname === '/api/stock/search' && request.method === 'POST') return json(response, 200, await engine.handle('stock_search', await body(request)));
        const uploadMatch = /^\/api\/projects\/([^/]+)\/assets\/upload$/.exec(url.pathname);
        if (uploadMatch) {
          if (request.method !== 'POST') return json(response, 405, { error: '请求方法不支持' });
          if (request.headers['content-type'] !== 'application/octet-stream') return json(response, 415, { error: '上传素材必须使用 application/octet-stream' });
          return json(response, 201, await engine.importUpload(decodeURIComponent(uploadMatch[1]), url.searchParams.get('name'), request));
        }
        const mediaMatch = /^\/api\/projects\/([^/]+)\/assets\/([^/]+)\/timeline-media$/.exec(url.pathname);
        if (mediaMatch) {
          const projectId = decodeURIComponent(mediaMatch[1]), assetId = decodeURIComponent(mediaMatch[2]);
          if (request.method === 'GET') return json(response, 200, await engine.handle('timeline_media', { projectId, assetId }));
          if (request.method === 'POST') return json(response, 201, await engine.handle('job_submit', { projectId, type: 'timeline-media', params: { assetId } }));
          return json(response, 405, { error: '素材预览仅支持 GET / POST' });
        }
        const reviewMatch = /^\/api\/projects\/([^/]+)\/review(\/agent)?$/.exec(url.pathname);
        if (reviewMatch) {
          const projectId = decodeURIComponent(reviewMatch[1]);
          if (request.method === 'GET') return json(response, 200, await engine.handle('timeline_review', { projectId, action: 'get' }));
          if (request.method === 'POST') return json(response, 200, await engine.handle(reviewMatch[2] ? 'timeline_review' : 'timeline_review_user', { ...await body(request), projectId }));
          return json(response, 405, { error: '审阅仅支持 GET / POST' });
        }
        const restoreMatch = /^\/api\/projects\/([^/]+)\/timeline\/restore$/.exec(url.pathname);
        if (restoreMatch && request.method === 'POST') {
          const { revision, historyRevision } = await body(request);
          return json(response, 200, await engine.handle('timeline_restore', {
            projectId: decodeURIComponent(restoreMatch[1]), revision, historyRevision,
          }));
        }
        const projectMatch = /^\/api\/projects\/([^/]+)(?:\/(assets|plan|timeline|color))?$/.exec(url.pathname);
        if (projectMatch) {
          const projectId = decodeURIComponent(projectMatch[1]);
          if (request.method === 'GET' && !projectMatch[2]) return json(response, 200, await engine.handle('project_get', { projectId }));
          const methods = { assets: 'asset_import', plan: 'timeline_plan', timeline: 'timeline_update', color: 'color_workflow' };
          if (['POST', 'PUT'].includes(request.method) && methods[projectMatch[2]]) {
            return json(response, 200, await engine.handle(methods[projectMatch[2]], { ...await body(request), projectId }));
          }
        }
        const recoverSuffix = '/recover';
        if (request.method === 'POST' && url.pathname.startsWith('/api/jobs/') && url.pathname.endsWith(recoverSuffix)) {
          const jobId = decodeURIComponent(url.pathname.slice('/api/jobs/'.length, -recoverSuffix.length));
          if (!jobId || jobId.includes('/')) throw Object.assign(new Error('原任务 ID 无效'), { code: 'INVALID_ARGS' });
          const input = await body(request);
          if (Object.keys(input).some(key => key !== 'action')) throw Object.assign(new Error('原任务恢复参数无效'), { code: 'INVALID_ARGS' });
          const job = await engine.handle('job_recover', { jobId, action: input.action });
          return json(response, job.status === 'completed' ? 200 : 202, job);
        }
        const jobMatch = /^\/api\/jobs\/([^/]+)(\/cancel)?$/.exec(url.pathname);
        if (jobMatch && request.method === (jobMatch[2] ? 'POST' : 'GET')) {
          return json(response, 200, await engine.handle(jobMatch[2] ? 'job_cancel' : 'job_status', { jobId: jobMatch[1] }));
        }
        return json(response, 404, { error: '接口不存在' });
      }
      if (url.pathname.startsWith('/design-preview/')) {
        if (!['GET', 'HEAD'].includes(request.method)) return json(response, 405, { error: '资源预览仅支持 GET / HEAD' });
        const match = /^\/design-preview\/([^/]+)\/([1-9]\d*)\/(.+)$/.exec(url.pathname);
        if (!match) return json(response, 404, { error: '资源预览不存在' });
        const id = decodeURIComponent(match[1]), revision = Number(match[2]), path = decodeURIComponent(match[3]);
        const entry = engine.designStore.fileFor(id, revision);
        if (!entry.resourceContext) return json(response, 404, { error: '此修订没有资源包' });
        const file = path === entry.resourceContext.entry ? entry : await engine.designStore.resourceFile(id, revision, path);
        const resourceBase = new URL(`/design-preview/${encodeURIComponent(id)}/${revision}/`, origin).href;
        return await serveArtifact(request, response, file, { preview: true, origin, assetBase: resourceBase, resourceBase });
      }
      if (url.pathname.startsWith('/vendor/')) {
        const vendor = await realpath(join(ROOT, 'vendor'));
        const path = await realpath(resolve(ROOT, `.${decodeURIComponent(url.pathname)}`));
        if (!inside(vendor, path) || /(^|[\\/])\.git([\\/]|$)/.test(path)) return json(response, 403, { error: 'Forbidden' });
        // Preview HTML keeps its real document URL so opaque frames can load local assets.
        // Only validated preview requests get the bridge; the sandbox policy stays intact.
        const openDesign = inside(join(vendor, 'open-design'), path);
        const extension = extname(path).toLowerCase();
        if (['.html', '.htm'].includes(extension)) {
          const documentOrigin = host === 'localhost' ? origin.replace('127.0.0.1', 'localhost') : origin;
          const config = previewConfig(url.searchParams, documentOrigin);
          if (config) {
            const html = injectPreviewBridge(await readFile(path, 'utf8'), config);
            response.writeHead(200, {
              'content-type': mime[extension], 'content-length': Buffer.byteLength(html),
              'content-security-policy': previewCsp('html', origin),
              'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
            });
            response.end(request.method === 'HEAD' ? undefined : html);
            return;
          }
        }
        const optionalMotion = ['motion-web', 'onetake', 'eac-motion'].some(name => inside(join(vendor, name), path));
        const untrusted = (openDesign || optionalMotion) && ['.html', '.htm', '.svg'].includes(extension);
        if (untrusted) return await serveUntrusted(request, response, path, extension === '.svg' ? 'svg' : 'html', origin);
        return await serveFile(request, response, path);
      }
      if (vite) return vite.middlewares(request, response, () => { response.writeHead(404); response.end(); });
      const dist = resolve(ROOT, 'dist');
      const file = resolve(dist, `.${decodeURIComponent(url.pathname)}`);
      if (!inside(dist, file)) return json(response, 403, { error: 'Forbidden' });
      return await serveFile(request, response, existsSync(file) && (await stat(file)).isFile() ? file : join(dist, 'index.html'));
    } catch (error) {
      if (response.headersSent) { response.destroy(error); return; }
      const status = { INVALID_ARGS: 400, CLIENT_REQUEST_CONFLICT: 409, CLIENT_REQUEST_NOT_FOUND: 404, JOB_NOT_FOUND: 404,
        RECOVERY_UNAVAILABLE: 409, RECOVERY_BUSY: 409, RECOVERY_EXPIRED: 410, RECOVERY_PERSISTENCE_FAILED: 503,
        GENERATION_CREDENTIAL_MISMATCH: 409, QUEUE_FULL: 429, ENGINE_CLOSED: 503, MAINTENANCE_BUSY: 503,
        GENERATION_PERSISTENCE_UNAVAILABLE: 503, HISTORY_MEDIA_MISSING: 409 }[error.code] || (error.code === 'ENOENT' ? 404 : 400);
      return json(response, status, { error: error.message, ...toolErrorDetails(error) });
    }
  });
  try {
    await new Promise((accept, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', accept); });
  } catch (error) {
    rejectReady(error);
    throw error;
  }
  const actualPort = server.address().port;
  origin = `http://127.0.0.1:${actualPort}`;
  try {
    engine = suppliedEngine || await createEngine();
    audioTemplates = createAudioTemplates({ narrationDataDir: engine.narrationDataDir, ...audioTemplateOptions });
    maintenance = createMaintenance({ engine, manifestPublicKey: RELEASE_PUBLIC_KEY, ...maintenanceOptions });
    vite = dev ? await (await import('vite')).createServer({ root: ROOT, server: { middlewareMode: true }, appType: 'spa' }) : null;
    resolveReady();
  } catch (error) {
    rejectReady(error);
    await maintenance?.close();
    await audioTemplates?.close();
    await vite?.close();
    if (!suppliedEngine) await engine?.close();
    await new Promise(done => { server.close(done); server.closeAllConnections(); });
    throw error;
  }
  return {
    port: actualPort, url: origin, engine, maintenance, audioTemplates,
    async close() {
      await maintenance.close();
      await audioTemplates.close();
      await new Promise((done) => { server.close(done); server.closeAllConnections(); });
      await vite?.close();
      if (!suppliedEngine) await engine.close();
    }
  };
}

const entryPath = process.argv[1] ? await realpath(resolve(process.argv[1])).catch(() => null) : null;
if (entryPath && entryPath === await realpath(fileURLToPath(import.meta.url))) {
  const app = await startServer({ dev: process.argv.includes('--dev') });
  console.log(`EAC design world: ${app.url}`);
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    await app.close();
    process.exit(0);
  });
}
