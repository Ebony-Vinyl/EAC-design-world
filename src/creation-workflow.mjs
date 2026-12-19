import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { motionFromHtml } from './motion-composition.mjs';
import { renderFingerprint } from './production.mjs';

const guide = {
  action: 'guide',
  instructions: '先检查 status。宿主工具名加 eac_ 前缀，MCP 使用下列原名。用 library_list 搜索 kind=skill，再用 library_read 读取制作指南。',
  workflows: {
    motion: ['design_project_create kind=motion', 'motion_composition read / save 新文件 revision=0，更新带当前 revision',
      'motion_composition aspect_variant 可选，带 artifactId、源 revision 和 aspect',
      'creation_workflow preview', 'job_submit type=render-motion，params={artifactId,revision}'],
    source: ['design_project_create kind=motion', 'design_artifact_save 保存支持逐帧控制的 HTML',
      'creation_workflow preview', 'job_submit type=render-template，params={artifactId,revision,width,height}'],
    video: ['project_create', 'asset_import', 'project_get', 'timeline_update 带当前 revision',
      'creation_workflow preview', 'job_submit type=render，params={revision}'],
  },
  handoff: ['job_status 轮询同一任务直至 completed，失败或取消时停止',
    'creation_workflow deliver 带 projectId、jobId。preview 和 deliver 传同一 sessionId，duplicate=true 时不要重复展示。',
    '一起展示可编辑工程和一份核验视频，不能内嵌播放时使用视频链接。技术核验不能代替人工审片。'],
  http: {
    status: 'GET /api/state', library_list: 'POST /api/tools/library_list', library_read: 'POST /api/tools/library_read',
    design_project_create: 'POST /api/design/projects', design_artifact_save: 'POST /api/design/artifacts',
    design_state: 'GET /api/design/state', design_artifact_restore: 'POST /api/design/artifacts/restore',
    motion_composition: ['GET /api/design/projects/:projectId/motion/:artifactId?revision=N', 'POST /api/design/projects/:projectId/motion'],
    project_create: 'POST /api/projects', project_get: 'GET /api/projects/:projectId',
    asset_import: 'POST /api/projects/:projectId/assets', timeline_update: 'PUT /api/projects/:projectId/timeline',
    timeline_restore: 'POST /api/projects/:projectId/timeline/restore',
    job_submit: 'POST /api/jobs', job_status: 'GET /api/jobs/:jobId', job_cancel: 'POST /api/jobs/:jobId/cancel',
    creation_workflow: 'POST /api/creation-workflow',
  },
};

// Presentation is scoped to a live engine and conversation. A missing conversation
// ID must never let an unrelated caller suppress somebody else's result.
const presentations = new WeakMap();
function present(engine, sessionId, result) {
  if (sessionId) {
    const seen = presentations.get(engine) ?? new Set();
    presentations.set(engine, seen);
    const { action, projectId, artifactId, revision, jobId } = result;
    const key = JSON.stringify([sessionId, action, projectId, artifactId, revision, jobId]);
    if (seen.has(key)) return { action, projectId, revision, duplicate: true };
    seen.add(key);
    if (seen.size > 256) seen.delete(seen.values().next().value);
  }
  return { ...result, duplicate: false };
}

function invalid(message) {
  throw Object.assign(new Error(message), { code: 'INVALID_ARGS' });
}

function validate(args) {
  if (!args || !['guide', 'preview', 'deliver'].includes(args.action)) invalid('请选择 guide、preview 或 deliver');
  const fields = ['action', 'projectId', 'artifactId', 'revision', 'jobId', 'sessionId'];
  if (Object.keys(args).some(key => !fields.includes(key))) invalid('创作流程参数无效，请使用工程和任务 ID');
  for (const key of ['projectId', 'artifactId', 'jobId', 'sessionId']) {
    const value = args[key];
    if (value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 256)) invalid(`${key} 无效`);
  }
  if (args.action !== 'guide' && !args.projectId) invalid('请指定 projectId');
  if (args.action === 'deliver' && !args.jobId) invalid('请指定已完成的 jobId');
  if ((args.action === 'preview' || args.revision !== undefined) && (!Number.isSafeInteger(args.revision) || args.revision < 1)) {
    invalid('请指定已保存的 revision');
  }
}

const studio = projectId => `/?projectId=${encodeURIComponent(projectId)}`;

async function preview(engine, { projectId, artifactId, revision }) {
  if (artifactId) {
    const file = engine.designStore.fileFor(artifactId, revision);
    if (file.projectId !== projectId) throw new Error('预览文件不属于此工程');
    if (!(await stat(file.path)).isFile()) throw new Error('预览文件不可用');
    return { action: 'preview', projectId, artifactId, revision,
      previewUrl: `/api/design/artifacts/${encodeURIComponent(artifactId)}/preview?revision=${revision}` };
  }
  const project = engine.store.project(projectId);
  if (project.revision !== revision) throw new Error('时间线已更新，请读取当前修订后再预览');
  return { action: 'preview', projectId, revision, previewUrl: studio(projectId) };
}

async function designWorkspace(engine, job) {
  const { projectId, params, result } = job;
  const { artifactId, sourceRevision: revision } = result;
  if (!artifactId || !Number.isSafeInteger(revision) || revision < 1 || artifactId !== params?.artifactId || revision !== params.revision
      || result.productionReady !== true || result.referencePreview || result.missingAssets?.length) {
    throw new Error('请从已保存的动效或源码版本重新导出，不能交付示例或缺少素材的预览');
  }
  const source = await engine.designStore.readContent(artifactId, revision);
  if (source.projectId !== projectId || source.kind !== 'html' || engine.designStore.project(projectId).kind !== 'motion') {
    throw new Error('源文件与动效工程不匹配');
  }
  if (job.type === 'render-motion') motionFromHtml(source.content, { canonical: true });
  if (engine.designStore.fileFor(artifactId).revision !== revision) throw new Error('源文件已更新，请导出当前修订');
  const panel = job.type === 'render-motion' ? 'motion' : 'source';
  const query = new URLSearchParams({ view: 'design', panel, project: projectId, artifact: artifactId });
  return { artifactId, revision, workspaceUrl: `/?${query}`, reviewRequired: true };
}

async function videoWorkspace(engine, job, info) {
  const { projectId, result } = job;
  const project = engine.store.project(projectId);
  const output = project.lastOutput;
  if (output?.path !== result.path || output.qa?.ok !== true || output.signature !== renderFingerprint(project, engine.store.state.settings.quality)
      || output.identity?.size !== info.size || output.identity.mtimeMs !== info.mtimeMs
      || (job.type === 'render' && result.sourceRevision !== output.revision)) {
    throw new Error('成片与当前剪辑或画质不匹配，请重新渲染');
  }
  let reviewRequired = true;
  if (project.production) {
    const board = await engine.handle('production_workflow', { projectId, action: 'get' });
    if (!board.renderCurrent || board.project.lastOutput?.path !== result.path) throw new Error('当前制作流程的成片或审片图已失效');
    reviewRequired = !board.deliveryApproved;
  }
  // Publishing a render and recording a review both advance the project revision.
  // The render fingerprint, not equality with the live revision, identifies its content.
  return { revision: output.revision, workspaceUrl: studio(projectId), reviewRequired };
}

async function deliver(engine, { projectId, jobId, artifactId, revision }) {
  const job = await engine.handle('job_status', { jobId });
  if (job.projectId !== projectId || job.id !== jobId) throw new Error('任务不属于此工程');
  if (job.status !== 'completed' || !['render-motion', 'render-template', 'render', 'produce'].includes(job.type)) {
    throw new Error('请指定已完成的工程渲染任务');
  }
  const { path, qa } = job.result ?? {};
  if (qa?.ok !== true || qa.hasVideo !== true || !path || qa.path !== path || extname(path).toLowerCase() !== '.mp4'
      || !(await engine.canServeFile(path))) throw new Error('缺少已通过技术质检且可播放的 MP4');
  const info = await stat(path);
  if (!info.isFile() || !info.size || info.size !== qa.size || info.mtimeMs > Date.parse(job.finishedAt) + 1) {
    throw new Error('成片已变更，请重新渲染');
  }
  const { probeMedia } = await import('./media/index.mjs');
  const media = await probeMedia(path);
  if (!media.hasVideo || media.duration <= 0 || media.duration !== qa.duration || media.width !== qa.width || media.height !== qa.height
      || media.size !== info.size || !media.format.format_name?.split(',').includes('mp4')) {
    throw new Error('实际视频与质检结果不匹配');
  }
  const workspace = ['render-motion', 'render-template'].includes(job.type)
    ? await designWorkspace(engine, job) : await videoWorkspace(engine, job, info);
  if ((artifactId && workspace.artifactId !== artifactId) || (revision !== undefined && workspace.revision !== revision)) {
    throw new Error('渲染任务与指定源文件或修订号不匹配');
  }
  return { action: 'deliver', projectId, jobId, ...workspace,
    video: { verified: true, url: `/api/files?path=${encodeURIComponent(path)}`, mimeType: 'video/mp4',
      duration: media.duration, width: media.width, height: media.height, warnings: qa.warnings ?? [] } };
}

export async function creationWorkflow(engine, args) {
  validate(args);
  if (args.action === 'guide') return structuredClone(guide);
  const result = args.action === 'preview' ? await preview(engine, args) : await deliver(engine, args);
  return present(engine, args.sessionId, result);
}

// Only the transport knows the actual listener port. Never use a caller-supplied
// origin or a Host header to construct links sent to the conversation.
export function creationLinks(result, origin) {
  if (!origin || result.duplicate || result.action === 'guide') return result;
  if (result.previewUrl) return { ...result, previewUrl: new URL(result.previewUrl, origin).href };
  if (result.video) return { ...result, workspaceUrl: new URL(result.workspaceUrl, origin).href,
    video: { ...result.video, url: new URL(result.video.url, origin).href } };
  return result;
}
