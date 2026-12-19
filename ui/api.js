export async function api(path, options = {}) {
  const { signal, ...rest } = options;
  const binary = rest.body instanceof Blob;
  let response, text;
  try {
    response = await fetch(`/api${path}`, {
      ...rest,
      signal: signal || AbortSignal.timeout(20000),
      headers: { 'Content-Type': binary ? 'application/octet-stream' : 'application/json', ...rest.headers },
      ...(rest.body !== undefined ? { body: binary ? rest.body : JSON.stringify(rest.body) } : {}),
    });
    text = await response.text();
  } catch (failure) {
    const error = new Error('连接中断或请求超时，尚无法确认请求结果。', { cause: failure });
    error.name = failure?.name || 'Error';
    error.code = 'TRANSPORT_UNCERTAIN';
    error.status = response?.status;
    error.uncertain = true;
    throw error;
  }
  let data;
  try { data = text ? JSON.parse(text) : null; }
  catch {
    const error = new Error(response.ok ? '服务返回了无法识别的数据。' : `请求失败（${response.status}），请检查 API 服务。`);
    error.code = 'INVALID_RESPONSE'; error.status = response.status; error.uncertain = true;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(data?.error?.message || data?.error || data?.message || `请求失败（${response.status}）`);
    if (typeof data?.code === 'string') error.code = data.code;
    error.status = response.status;
    throw error;
  }
  return data;
}

export async function restoreDesignArtifact({ projectId, artifactId, revision, historyRevision }) {
  if (!projectId || !artifactId || !Number.isSafeInteger(revision) || !Number.isSafeInteger(historyRevision)
    || historyRevision < 1 || historyRevision >= revision) throw new Error('请选择早于当前版本的历史修订。');
  const saved = await api('/design/artifacts/restore', { method: 'POST', body: { projectId, artifactId, revision, historyRevision } });
  if (saved?.id !== artifactId || saved.projectId !== projectId || saved.revision !== revision + 1) {
    throw new Error('无法确认恢复后的文件和修订号，请刷新作品列表。');
  }
  return saved;
}

const motionPath = projectId => `/design/projects/${encodeURIComponent(projectId)}/motion`;

function requireMotionSource(artifactId, revision) {
  if (!artifactId || !Number.isSafeInteger(revision) || revision < 1) throw new Error('请选择已保存的动效文件和版本。');
}

export async function readMotionComposition(projectId, artifactId, revision, signal) {
  requireMotionSource(artifactId, revision);
  const result = await api(`${motionPath(projectId)}/${encodeURIComponent(artifactId)}?revision=${revision}`, { signal });
  if (result.id !== artifactId || result.revision !== revision) throw new Error('动效文件或修订号不匹配，请刷新后重试。');
  return result;
}

export function saveMotionComposition(projectId, { name, composition, revision }) {
  return api(motionPath(projectId), { method: 'POST', body: { name, composition, revision } });
}

export function createMotionVariant(projectId, { artifactId, revision, aspect, name }) {
  requireMotionSource(artifactId, revision);
  return api(motionPath(projectId), { method: 'POST', body: { action: 'aspect_variant', artifactId, revision, aspect, name } });
}

export async function readMotionHtml(projectId, artifactId, revision, signal) {
  requireMotionSource(artifactId, revision);
  const result = await api(`/design/artifacts/${encodeURIComponent(artifactId)}/content?revision=${revision}`, { signal });
  if (result.projectId !== projectId || result.id !== artifactId || result.revision !== revision || result.kind !== 'html') throw new Error('请选择当前项目的 HTML 文件和版本。');
  return result.content;
}

export async function inspectMotionPackage(pkg, signal) {
  const result = await api('/design/template-packages', { method: 'POST', body: { action: 'inspect', package: pkg }, signal });
  if (result.profile !== 'native' || !result.capabilities?.native?.available || !result.source?.package?.composition) throw new Error('请选择包含原生动效图层的 EAC 模板包。');
  return result;
}

export function fileUrl(path) {
  if (!path || typeof path !== 'string') return '';
  if (path.startsWith('/api/files?') || path.startsWith('/vendor/') || /^https?:\/\//i.test(path)) return path;
  return `/api/files?path=${encodeURIComponent(path)}`;
}

/** Attachment URL: forces Content-Disposition on the server instead of inline preview. */
export function downloadUrl(path) {
  if (!path || typeof path !== 'string') return '';
  if (/^https?:\/\//i.test(path)) return path;
  const base = path.startsWith('/api/files?') ? path : `/api/files?path=${encodeURIComponent(path)}`;
  return `${base}${base.includes('?') ? '&' : '?'}download=1`;
}

export function outputPaths(result) {
  if (!result) return [];
  if (typeof result === 'string') return [result];
  if (Array.isArray(result)) return result.flatMap(outputPaths);
  if (typeof result !== 'object') return [];
  const keys = ['path', 'output', 'outputPath', 'outputFile', 'file', 'video', 'videoPath', 'audio', 'audioPath', 'srtPath', 'jsonPath', 'files', 'outputs', 'review'];
  return [...new Set(keys.flatMap(key => outputPaths(result[key])))];
}

export function resultWarnings(result) {
  if (!result || typeof result !== 'object') return [];
  const warnings = [result.warning, ...(Array.isArray(result.warnings) ? result.warnings : []),
    ...(Array.isArray(result.qa?.warnings) ? result.qa.warnings : []),
    ...(result.reviewRequired ? [result.reviewInstruction || '请人工复核转录文字、保留片段与成片。'] : []),
    ...(Array.isArray(result.steps) ? result.steps.flatMap(step => resultWarnings(step.result)) : [])];
  return [...new Set(warnings.filter(value => typeof value === 'string' && value.trim()))];
}

export const jobNames = {
  'render-motion': '动效合成导出', 'image-generate': '图像候选生成', 'video-generate': '视频候选生成', 'audio-generate': '音乐与音效候选', 'timeline-media': '时间线缩略图与波形',
  'record-browser': '网页录制', render: '项目渲染', compose: '原创配乐',
  voice: '旁白生成', analyze: '素材分析', 'render-template': '模板渲染',
  produce: '一键制作', 'record-desktop': '桌面录制', beats: '节拍分析',
  transcribe: '语音转录', 'rough-cut': '口播初剪', captions: '时间线字幕',
  'grade-preview': '调色对比预览', scopes: '示波器图', 'stock-download': '网络素材下载', export: '剪辑工程导出',
};

export const statusNames = {
  queued: '排队中', running: '进行中', completed: '已完成', failed: '失败', cancelled: '已取消',
};
