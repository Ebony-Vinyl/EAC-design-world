import { api } from './api.js';

const ASPECTS = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [1080, 1080] };

export function makeVideoProjectInput({ title, summary, audience, aspectRatio = '16:9', duration, referenceName }) {
  const dimensions = ASPECTS[aspectRatio];
  if (!Array.isArray(dimensions)) throw new Error('请选择支持的画幅');
  const name = title.trim();
  if (!name || name.length > 160) throw new Error('请输入 1 至 160 字的项目名称');
  const brief = [summary.trim(), audience?.trim() && `目标受众：${audience.trim()}`,
    referenceName ? `参考素材：${referenceName}` : `目标时长：${duration} 秒`].filter(Boolean).join('\n');
  return { title: name, brief, width: dimensions[0], height: dimensions[1], fps: 30 };
}

// A text-only brief becomes an unapproved production plan. Reference cuts are
// ordinary timeline edits with absolute source offsets and no plan approval.
export function briefShots(summary, duration) {
  const lines = summary.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length || lines.length > 128 || lines.some(line => line.length > 1000)) {
    throw new Error('请按行填写 1 至 128 个分镜，每行最多 1000 字');
  }
  if (!Number.isFinite(duration) || duration > 3600 || duration < Math.max(1, lines.length / 10)) {
    throw new Error('总时长须在 1 到 3600 秒内，每个分镜至少 0.1 秒');
  }
  const step = Math.floor(duration * 1000 / lines.length) / 1000;
  let start = 0;
  return lines.map((description, i) => {
    const seconds = i === lines.length - 1 ? Math.max(0.1, duration - start) : step;
    start += seconds;
    return { description, duration: seconds };
  });
}

export function referenceCuts(duration, markers = '') {
  if (!Number.isFinite(duration) || duration < 0.01 || duration > 3600) throw new Error('参考片时长须在 0.01 至 3600 秒内，长视频请先截取需要的部分');
  const cuts = markers.trim() ? markers.trim().split(/[\s,，、]+/).map(Number) : [];
  if (cuts.length > 127) throw new Error('参考片最多可拆为 128 段');
  const points = [0, ...cuts, duration];
  return points.slice(1).map((end, index) => {
    const start = points[index];
    if (!Number.isFinite(end) || end - start < 0.01 - 1e-9) throw new Error('剪点须按时间递增，位于视频内且每段至少 0.01 秒');
    return { start, sourceIn: start, duration: Math.max(0.01, end - start) };
  });
}

export async function uploadVideoAsset(projectId, file) {
  if (!file.size || file.size > 512 * 1024 * 1024) throw new Error(`${file.name}：文件不能为空，单个上传不超过 512 MB；更大的本机素材可按路径引用。`);
  return api(`/projects/${encodeURIComponent(projectId)}/assets/upload?name=${encodeURIComponent(file.name)}`, {
    method: 'POST', body: file, signal: AbortSignal.timeout(120000),
  });
}

// Publish only into a newly created project. If a later step fails, the caller
// opens the partial project so a retry cannot silently duplicate the import.
export async function createFromBrief(form, reference, onProgress) {
  const input = makeVideoProjectInput({ ...form, referenceName: reference?.name });
  const shots = reference ? null : briefShots(form.summary, form.duration);
  if (reference?.duration) referenceCuts(reference.duration, form.markers);
  const created = await api('/projects', { method: 'POST', body: input });
  onProgress(created);
  const prefix = `/projects/${encodeURIComponent(created.id)}`;
  if (!reference) {
    const board = await api(`${prefix}/production`, { method: 'POST', body: { action: 'save-plan', revision: created.revision, shots } });
    return board.project;
  }
  const imported = reference.file ? await uploadVideoAsset(created.id, reference.file)
    : await api(`${prefix}/assets`, { method: 'POST', body: { path: reference.path } });
  onProgress(imported);
  if (imported.assets.length !== 1 || imported.clips.length || imported.revision !== created.revision + 1) {
    throw new Error('项目在导入期间发生变化，请检查当前素材和时间线');
  }
  const asset = imported.assets[0];
  if (asset.kind !== 'video') throw new Error('导入内容没有视频流，请选择其他参考片');
  const descriptions = form.summary.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const clips = referenceCuts(asset.duration, form.markers).map((cut, index) => ({ ...cut, assetId: asset.id,
    track: 0, volume: 1, description: descriptions[index]?.slice(0, 1000) || `参考镜头 ${index + 1}` }));
  return api(`${prefix}/timeline`, { method: 'PUT', body: { revision: imported.revision, clips } });
}

export async function createInfoCard(project, text) {
  const title = text.trim();
  if (!title || Array.from(title).length > 60) throw new Error('请填写 1 到 60 字的信息卡或关键词');
  const canvas = document.createElement('canvas');
  canvas.width = project.width;
  canvas.height = project.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器无法生成图片，请改用本地图片');
  const { width, height } = canvas;
  ctx.fillStyle = '#12243c'; ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#6ce2c1'; ctx.fillRect(0, 0, width * 0.026, height);
  ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  let size = Math.max(1, Math.round(Math.min(width, height) * 0.14));
  let lines;
  do {
    ctx.font = `bold ${size}px sans-serif`;
    lines = [''];
    for (const char of title) {
      if (ctx.measureText(lines.at(-1) + char).width > width * 0.85) lines.push('');
      lines[lines.length - 1] += char;
    }
    if (size * 1.3 * lines.length <= height * 0.82 || size <= 1) break;
    size--;
  } while (size > 0);
  lines.forEach((line, index) => ctx.fillText(line, width / 2, height / 2 + (index - (lines.length - 1) / 2) * size * 1.3));
  const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!png) throw new Error('信息卡图片生成失败');
  return new File([png], `信息卡-${Date.now()}.png`, { type: png.type });
}
