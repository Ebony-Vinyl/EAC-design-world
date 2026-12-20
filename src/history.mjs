import { constants } from 'node:fs';
import { access, lstat } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';

export function assertHistoryRevision(current, revision, historyRevision) {
  if (!Number.isSafeInteger(revision) || revision < 1 || revision === Number.MAX_SAFE_INTEGER || revision !== current) {
    throw new Error('当前修订已变化，请刷新后重试');
  }
  if (!Number.isSafeInteger(historyRevision) || historyRevision < 1 || historyRevision >= current) {
    throw new Error('请选择早于当前版本的历史修订');
  }
}

export function missingHistoryMedia(names) {
  const missingMedia = [...new Set(names)];
  const summary = missingMedia.slice(0, 5).join('、') + (missingMedia.length > 5 ? `等 ${missingMedia.length} 项` : '');
  return Object.assign(new Error(`历史版本的媒体缺失或已损坏，无法恢复（${summary}）。当前版本已保留。`),
    { code: 'HISTORY_MEDIA_MISSING', missingMedia });
}

async function available(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return false;
  try {
    const info = await lstat(path);
    if (!info.isFile() || !info.size) return false;
    await access(path, constants.R_OK);
    return true;
  } catch { return false; }
}

// Video history owns only the cut and its beat sheet. Never merge the whole
// historical record into a project or silently rebind an old ID to another file.
export function prepareTimelineRestore(project, historyRevision) {
  // A later edit of nested motion/grade values must not mutate retained history.
  const entry = structuredClone(project.history?.find(item => item.revision === historyRevision));
  if (!Array.isArray(entry?.clips)) throw new Error('时间线历史修订不存在或无效');
  const files = new Set();
  const missing = [];
  const clips = entry.clips.map((clip, index) => {
    const asset = project.assets.find(item => clip?.assetId != null ? item.id === clip.assetId : item.path === clip?.path);
    if (!asset?.path || (clip.path != null && clip.path !== asset.path) || (clip.kind != null && clip.kind !== asset.kind)) {
      missing.push((typeof clip?.path === 'string' && basename(clip.path)) || `片段 ${index + 1}`);
      return clip;
    }
    files.add(asset.path);
    if (clip.inputLut) files.add(clip.inputLut);
    if (clip.lut) files.add(clip.lut);
    return { ...clip, assetId: asset.id, path: asset.path, kind: asset.kind };
  });
  if (project.musicPath) files.add(project.musicPath);
  if (project.voicePath) files.add(project.voicePath);
  const checkMedia = async () => {
    const unavailable = await Promise.all([...files].map(async path => {
      if (await available(path)) return null;
      return (typeof path === 'string' && basename(path)) || '无效素材';
    }));
    const failures = [...missing, ...unavailable.filter(Boolean)];
    if (failures.length) throw missingHistoryMedia(failures);
  };
  const at = new Date().toISOString();
  const previous = { revision: project.revision, clips: project.clips, beatSheet: project.beatSheet, at };
  const next = { ...project, clips, revision: project.revision + 1, updatedAt: at, history: [...project.history, previous] };
  if (entry.beatSheet === undefined) delete next.beatSheet;
  else next.beatSheet = entry.beatSheet;
  return { next, checkMedia };
}
