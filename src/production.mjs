import { createHash, randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const renderFields = ['width', 'height', 'fps', 'clips', 'captions', 'subtitleStyle', 'look',
  'musicPath', 'voicePath', 'musicStart', 'fadeIn', 'fadeOut', 'sharpen', 'vignette', 'glow'];
const visualAsset = (project, shot) => project.assets.find(asset => asset.id === shot.assetId
  && ['video', 'image'].includes(asset.kind));

function text(value, label, limit, required = false) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) {
    throw new Error(`${label}需要${required ? '非空' : ''}文本，最多 ${limit} 字`);
  }
  return value.trim();
}
function seconds(value, label, minimum) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > 3600) {
    throw new Error(`${label}必须是 ${minimum} 至 3600 之间的秒数`);
  }
  return value;
}

export function prepareShotPlan(project, shots) {
  if (!Array.isArray(shots) || !shots.length || shots.length > 128) throw new Error('请提供 1 至 128 个分镜');
  const ids = new Set();
  const result = shots.map((shot, index) => {
    if (!shot || typeof shot !== 'object' || Array.isArray(shot)) throw new Error(`分镜 ${index + 1} 必须是对象`);
    const id = shot.id === undefined ? randomUUID() : shot.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id) || ids.has(id)) throw new Error('分镜 ID 必须有效且唯一');
    ids.add(id);
    const next = { id, description: text(shot.description, '画面说明', 1000, true),
      narration: text(shot.narration, '分镜旁白', 2000), duration: seconds(shot.duration, '分镜时长', 0.1),
      assetId: shot.assetId ?? null, sourceIn: seconds(shot.sourceIn ?? 0, '素材入点', 0) };
    if (next.assetId !== null) {
      if (typeof next.assetId !== 'string' || !next.assetId) throw new Error('素材 ID 无效');
      const asset = visualAsset(project, next);
      if (!asset) throw new Error('分镜只能绑定项目内的视频或图片素材');
      if (asset.kind === 'image' && next.sourceIn !== 0) throw new Error('图片素材入点必须为 0');
      if (asset.kind === 'video' && (!Number.isFinite(asset.duration)
        || next.sourceIn + next.duration > asset.duration + 1 / project.fps)) throw new Error('分镜超出源素材时长');
    }
    return next;
  });
  if (result.reduce((sum, shot) => sum + shot.duration, 0) > 3600) throw new Error('分镜总时长不能超过 3600 秒');
  return result;
}

export function planFingerprint(project) {
  return digest({ brief: project.brief, width: project.width, height: project.height, fps: project.fps,
    shots: project.production?.shots ?? [], sources: (project.production?.shots ?? []).map(shot => {
      const asset = visualAsset(project, shot);
      return asset ? { id: asset.id, path: asset.path, kind: asset.kind, duration: asset.duration } : null;
    }) });
}

export function renderFingerprint(project, quality) {
  return digest({ quality: quality ?? 'draft', plan: project.production ? planFingerprint(project) : undefined,
    ...Object.fromEntries(renderFields.map(key => [key, project[key]])) });
}

export function productionBoard(project, jobs = [], quality = 'production') {
  const production = project.production;
  const shots = production?.shots ?? [];
  const signature = planFingerprint(project);
  const planApproved = shots.length > 0 && production.planApproval?.signature === signature;
  const missingAssets = shots.filter(shot => !visualAsset(project, shot))
    .map(shot => ({ shotId: shot.id, description: shot.description }));
  const readyToAssemble = planApproved && missingAssets.length === 0;
  const timelineReady = readyToAssemble && production.assembledPlan === signature && project.clips.length > 0;
  const output = project.lastOutput;
  const renderCurrent = timelineReady && output?.qa?.ok === true
    && output.signature === renderFingerprint(project, quality);
  const latestJob = jobs.find(job => job.projectId === project.id && ['render', 'produce'].includes(job.type)) ?? null;
  const active = latestJob && ['queued', 'running'].includes(latestJob.status);
  const busy = jobs.some(job => job.projectId === project.id && ['queued', 'running'].includes(job.status));
  const deliveryApproved = renderCurrent && !busy && production.deliveryApproval?.signature === output.signature
    && production.deliveryApproval?.outputPath === output.path;
  const failed = latestJob && ['failed', 'cancelled'].includes(latestJob.status);
  const stages = [
    { id: 'plan', label: '分镜方案', status: !shots.length ? 'pending' : planApproved ? 'completed' : 'ready',
      detail: !shots.length ? '先保存画面与旁白计划' : planApproved ? '方案已由用户确认' : '等待用户确认已保存的方案' },
    { id: 'assets', label: '真实素材', status: !shots.length ? 'pending' : missingAssets.length ? 'blocked' : 'completed',
      detail: missingAssets.length ? `${missingAssets.length} 个分镜尚未绑定项目素材` : shots.length ? '分镜均已绑定项目素材' : '不自动补造缺失画面' },
    { id: 'timeline', label: '剪辑编排', status: timelineReady ? 'completed' : readyToAssemble ? 'ready' : 'blocked',
      detail: timelineReady ? '已生成，可在时间线继续精修' : '确认方案并绑定素材后生成时间线' },
    { id: 'render', label: '渲染与技术质检', status: active ? 'running' : failed ? 'failed' : renderCurrent ? 'completed' : timelineReady ? 'ready' : 'blocked',
      detail: active ? latestJob.stage || '任务已进入现有制作队列' : failed ? latestJob.error || '任务已取消，可保留素材重试'
        : renderCurrent ? '当前内容的技术质检已通过' : '需渲染当前剪辑并检查真实输出' },
    { id: 'delivery', label: '人工审片', status: deliveryApproved ? 'completed' : renderCurrent && !busy ? 'ready' : 'blocked',
      detail: deliveryApproved ? '用户已记录交付确认' : '观看成片与审片图后记录结论；技术检查不能代替审片' },
  ];
  return { project: structuredClone(project), planApproved, readyToAssemble, timelineReady, renderCurrent,
    deliveryApproved, missingAssets, duration: shots.reduce((sum, shot) => sum + shot.duration, 0), stages,
    latestJob: latestJob ? { id: latestJob.id, type: latestJob.type, status: latestJob.status,
      error: latestJob.error, stage: latestJob.stage } : null };
}

export function assembleShotPlan(project) {
  const board = productionBoard(project);
  if (!board.readyToAssemble) throw new Error('请先确认分镜方案，并为全部分镜绑定真实素材');
  const shots = prepareShotPlan(project, project.production.shots);
  let start = 0;
  const clips = shots.map(shot => {
    const asset = visualAsset(project, shot);
    const clip = { id: shot.id, assetId: asset.id, path: asset.path, kind: asset.kind,
      start, duration: shot.duration, sourceIn: shot.sourceIn, speed: 1, volume: 1, track: 0 };
    start += shot.duration;
    return clip;
  });
  const beatSheet = shots.map((shot, index) => ({ shot: index + 1, start: clips[index].start,
    end: clips[index].start + shot.duration, asset: visualAsset(project, shot).name,
    purpose: shot.description, narration: shot.narration, review: '需审查实际画面和叙事' }));
  return { clips, beatSheet };
}

export function requireProductionTimeline(project) {
  if (project.production && !productionBoard(project).timelineReady) {
    throw new Error('分镜项目需先确认当前方案、绑定素材并生成时间线，再提交渲染');
  }
}

async function verifyOutputFiles(project) {
  for (const file of [project.lastOutput, project.lastOutput?.review]) {
    if (!file?.path || !file.identity) throw new Error('成片或审片图缺少文件验证信息，请重新渲染');
    const info = await stat(file.path);
    if (!info.isFile() || info.size === 0 || info.size !== file.identity.size || info.mtimeMs !== file.identity.mtimeMs) {
      throw new Error('成片或审片图已变更，请重新渲染后审查');
    }
  }
}

export async function readProductionBoard(project, jobs, quality) {
  const board = productionBoard(project, jobs, quality);
  if (!board.renderCurrent) return board;
  try { await verifyOutputFiles(project); }
  catch (error) {
    board.renderCurrent = false;
    board.deliveryApproved = false;
    const render = board.stages.find(stage => stage.id === 'render');
    if (render.status !== 'running') render.status = 'failed';
    render.detail = `输出文件不可验证，请重新渲染：${error.message}`;
    board.stages.find(stage => stage.id === 'delivery').status = 'blocked';
    board.stages.find(stage => stage.id === 'delivery').detail = '当前输出不可验证，原审片记录不再作为交付依据';
  }
  return board;
}

export async function reviewProduction(project, { stage, note }, jobs, quality) {
  if (!['plan', 'delivery'].includes(stage)) throw new Error('审查阶段必须是 plan 或 delivery');
  const reviewNote = text(note, '审片记录', 2000, stage === 'delivery');
  if (!project.production?.shots?.length) throw new Error('请先保存分镜方案');
  const board = productionBoard(project, jobs, quality);
  if (stage === 'delivery') {
    if (!board.renderCurrent || jobs.some(job => job.projectId === project.id
      && ['queued', 'running'].includes(job.status))) throw new Error('请等待制作任务结束，并重新渲染和审查当前成片');
    await verifyOutputFiles(project);
  }
  return { signature: stage === 'plan' ? planFingerprint(project) : project.lastOutput.signature,
    ...(stage === 'delivery' ? { outputPath: project.lastOutput.path } : {}),
    at: new Date().toISOString(), note: reviewNote };
}
