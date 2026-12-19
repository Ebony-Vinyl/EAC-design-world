import { createHash, randomUUID } from 'node:crypto';

export function timelineSignature(project) {
  return createHash('sha256').update(JSON.stringify([project.width, project.height, project.fps,
    project.clips, project.captions || [], project.subtitleStyle || null, project.look || null,
    project.musicPath, project.musicStart, project.voicePath, project.fadeIn, project.fadeOut,
    project.sharpen, project.vignette, project.glow])).digest('hex');
}
export const reviewTimeline = project => structuredClone({ clips: project.clips, captions: project.captions || [],
  subtitleStyle: project.subtitleStyle, look: project.look ?? null });
const text = value => {
  if (typeof value !== 'string' || !value.trim() || value.length > 4000) throw new Error('批注或回复需要 1 至 4000 字');
  return value.trim();
};
const message = (role, content) => ({ id: randomUUID(), role, text: text(content), at: new Date().toISOString() });

export function changeTimelineReview(record, project, args, actor) {
  const allowed = actor === 'agent' ? ['reply', 'propose'] : ['comment', 'reply', 'status', 'request', 'reject'];
  if (!allowed.includes(args.action)) throw new Error('此入口不允许该审阅操作');
  const next = structuredClone(record);
  if (args.action === 'comment') {
    const duration = Math.max(0, ...project.clips.map(clip => clip.start + clip.duration));
    if (![args.start, args.end].every(Number.isFinite) || args.start < 0 || args.end < args.start || args.end > duration) throw new Error('批注时间段必须位于已保存时间线内');
    if (args.clipId && !project.clips.some(clip => clip.id === args.clipId && args.start >= clip.start - 0.001 && args.end <= clip.start + clip.duration + 0.001)) throw new Error('批注片段不存在或时间段不在片段内');
    if (next.threads.length >= 512) throw new Error('每个项目最多保留 512 条批注');
    next.threads.push({ id: randomUUID(), start: args.start, end: args.end, clipId: args.clipId || null,
      baseRevision: project.revision, signature: timelineSignature(project), status: 'open',
      messages: [message('user', args.text)], proposals: [], createdAt: new Date().toISOString() });
    return next;
  }
  const thread = next.threads.find(item => item.id === args.threadId);
  if (!thread) throw new Error('批注不存在');
  if (thread.messages.length >= 200) throw new Error('每条批注最多保留 200 条回复');
  if (args.action === 'reply') thread.messages.push(message(actor, args.text));
  if (args.action === 'status') {
    if (!['open', 'resolved'].includes(args.status)) throw new Error('批注状态必须为 open 或 resolved');
    thread.status = args.status;
    thread.messages.push(message('system', args.status === 'resolved' ? '用户标记为已处理' : '用户重新打开批注'));
  }
  if (args.action === 'request') {
    if (thread.status !== 'open') throw new Error('请先重新打开批注');
    thread.request = { revision: project.revision, signature: timelineSignature(project), at: new Date().toISOString() };
    thread.messages.push(message('system', '已准备 Agent 请求；请将提示词交给已连接 EAC 工具的 Agent。'));
  }
  if (args.action === 'propose') {
    if (thread.status !== 'open') throw new Error('批注已处理，请先重新打开');
    if (thread.proposals.length >= 32) throw new Error('每条批注最多保留 32 个提案');
    if (!args.timeline || !Array.isArray(args.timeline.clips)) throw new Error('提案需要经过验证的时间线');
    thread.proposals.push({ id: randomUUID(), summary: text(args.text), status: 'pending', baseRevision: project.revision,
      signature: timelineSignature(project), before: reviewTimeline(project), timeline: structuredClone(args.timeline), at: new Date().toISOString() });
    thread.messages.push(message('agent', args.text));
  }
  if (args.action === 'reject') {
    const proposal = thread.proposals.find(item => item.id === args.proposalId);
    if (proposal?.status !== 'pending') throw new Error('提案不存在或已处理');
    proposal.status = 'rejected';
    thread.messages.push(message('system', '用户拒绝了提案，时间线未改变'));
  }
  return next;
}

export function timelineReviewView(record, project) {
  const view = structuredClone(record);
  const signature = timelineSignature(project);
  view.projectId = project.id; view.projectRevision = project.revision;
  for (const thread of view.threads) {
    thread.stale = thread.signature !== signature;
    thread.proposals.forEach(proposal => { proposal.stale = proposal.baseRevision !== project.revision || proposal.signature !== signature; });
    thread.prompt = `请处理 EAC 视频时间线批注。先调用 eac_timeline_review（MCP 名称 timeline_review）action=get，projectId=${project.id}，读取最新批注和工程；也可用 project_get 查看素材。目标 threadId=${thread.id}。当前工程修订 ${project.revision}，审阅修订 ${record.revision}。\n批注数据：${JSON.stringify({ start: thread.start, end: thread.end, clipId: thread.clipId, messages: thread.messages.filter(item => item.role !== 'system') })}\n在 timeline_review 中用 reply 回复，用 propose 提交 clips（以及需要的 captions/look）、revision、reviewRevision、threadId 和 text 说明。保留源素材与不相关剪辑。不要直接调用 timeline_update 覆盖工程；提案由用户在 Review 面板预览并采纳。过时批注请先核对当前片段。`;
  }
  return view;
}