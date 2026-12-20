import { validateClipPip } from '../src/clip-pip.mjs';
import { splitTimelineClip } from './timeline-edit.mjs';

const epsilon = 1e-9;
const overlap = (clip, start, end) => clip.start < end - epsilon && clip.start + clip.duration > start + epsilon;
const uuid = () => crypto.randomUUID();

function checkBounds(start, end) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > 3600 || end - start < 0.01 - epsilon) {
    throw new Error('请选择 0 至 3600 秒内的有效时段，长度至少 0.01 秒');
  }
}

function source(asset, sourceIn, duration) {
  if (!asset || !['image', 'video', 'audio'].includes(asset.kind)) throw new Error('请选择项目内素材');
  if (!Number.isFinite(sourceIn) || sourceIn < 0 || sourceIn > 3600 || (asset.kind === 'image' && sourceIn !== 0)) throw new Error('素材入点无效，图片从 0 开始');
  if (asset.kind !== 'image' && (!Number.isFinite(asset.duration) || sourceIn + duration > asset.duration + epsilon)) {
    throw new Error('时段超出源素材时长，请缩短时段或调整素材入点');
  }
  return { assetId: asset.id, path: asset.path, kind: asset.kind, sourceIn, speed: 1 };
}

function checked(rows) {
  if (rows.length > 128) throw new Error('时间线最多保留 128 个片段，请先整理片段');
  return rows;
}

// Work on a local array and commit exactly once through TimelineEditor's undo stack.
// A single-clip edit targets only that clip, including legacy overlapping lanes.
export function editTimelineRange(clips, { start, end, index, track, action, asset, sourceIn = 0, volume = 0 }, id = uuid) {
  checkBounds(start, end);
  if (!['isolate', 'volume', 'replace', 'remove'].includes(action)) throw new Error('未知时段操作');
  if (action === 'volume' && (!Number.isFinite(volume) || volume < 0 || volume > 4)) throw new Error('音量倍数须在 0 至 4 之间');
  const selected = clips[index];
  if (index != null && (!selected || start < selected.start - epsilon || end > selected.start + selected.duration + epsilon)) {
    throw new Error('时段须位于所选片段内，跨片段修改请改选整条轨道');
  }
  let count = 0, changed = false;
  const result = [];
  clips.forEach((clip, i) => {
    const target = index != null ? i === index : Number(clip.track || 0) === track;
    if (!target || !overlap(clip, start, end)) { result.push(clip); return; }
    count++;
    let pieces = [clip];
    if (start > clip.start + epsilon) pieces = splitTimelineClip(pieces, 0, start, id());
    const middle = pieces.length - 1;
    if (end < clip.start + clip.duration - epsilon) pieces = splitTimelineClip(pieces, middle, end, id());
    changed ||= pieces.length > 1;
    const cut = pieces[middle];
    if (action === 'volume') {
      if (cut.kind === 'image') throw new Error('图片没有原声，请选择视频或音频');
      pieces[middle] = { ...cut, volume };
    } else if (action === 'replace') {
      if ((cut.kind === 'audio') !== (asset?.kind === 'audio')) throw new Error('请用画面替换画面，音频替换音频');
      const offset = asset?.kind === 'image' ? 0 : sourceIn + Math.max(0, cut.start - start);
      pieces[middle] = { ...cut, ...source(asset, offset, cut.duration) };
    } else if (action === 'remove') pieces.splice(middle, 1);
    result.push(...pieces);
  });
  if (!count) throw new Error('所选时段没有可修改的片段');
  if (!changed && action === 'isolate') throw new Error('所选时段已经对齐剪点');
  return checked(result);
}

// Insert a screen recording, card or B-roll above existing visuals. The existing
// audio remains audible unless the author explicitly enables the added source.
export function composeTimeline(clips, { base, asset, start, end, sourceIn = 0, pip, sound = false }, id = uuid) {
  checkBounds(start, end);
  const rows = [...clips];
  if (base) {
    if (base.kind !== 'video' || clips.some(clip => clip.kind !== 'audio')) throw new Error('请选择空白画面上的主视频');
    const duration = Math.min(base.duration, 3600);
    checkBounds(0, duration);
    const track = Math.max(-1, ...clips.map(clip => Number(clip.track || 0))) + 1;
    if (track > 100) throw new Error('轨道已达上限');
    rows.push({ id: id(), ...source(base, 0, duration), start: 0, duration, track, volume: 1 });
  }
  if (!asset || !['image', 'video'].includes(asset.kind)) throw new Error('请选择视频或图片作为叠加素材');
  const duration = end - start;
  const inset = validateClipPip(pip, asset.kind);
  const active = rows.filter(clip => overlap(clip, start, end));
  const visuals = active.filter(clip => clip.kind !== 'audio');
  if (inset && !visuals.length) throw new Error('画中画需要在所选时段内有主画面');
  let track = Math.max(-1, ...visuals.map(clip => Number(clip.track || 0))) + 1;
  while (active.some(clip => Number(clip.track || 0) === track)) track++;
  if (track > 100) throw new Error('所选时段的上层轨道已达上限');
  rows.push({ id: id(), ...source(asset, sourceIn, duration), start, duration, track,
    volume: sound && asset.kind === 'video' ? 1 : 0, ...(inset && { pip: inset }) });
  return checked(rows);
}
