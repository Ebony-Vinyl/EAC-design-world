export function splitTimelineClip(clips, index, seconds, rightId) {
  const clip = clips[index];
  const first = seconds - Number(clip?.start);
  const second = Number(clip?.duration) - first;
  if (!clip || !Number.isFinite(first) || first < 0.01 || second < 0.01) throw new Error('请把播放头放在所选片段内部，分割后每段至少保留 0.01 秒');
  if (typeof rightId !== 'string' || !rightId || clips.some(item => item.id === rightId)) throw new Error('分割片段需要唯一 ID');
  return [...clips.slice(0, index), { ...clip, duration: first }, { ...structuredClone(clip), id: rightId,
    start: seconds, duration: second, sourceIn: clip.kind === 'image' ? 0 : Number(clip.sourceIn || 0) + first * Number(clip.speed || 1) }, ...clips.slice(index + 1)];
}

export function editTimelineClip(clips, index, patch, mode = 'move') {
  const clip = clips[index];
  const next = { ...clip, ...patch };
  const neighbours = clips.filter((item, current) => current !== index && Number(item.track || 0) === Number(next.track || 0))
    .slice().sort((a, b) => a.start - b.start);
  if (mode === 'trim-start') {
    const end = clip.start + clip.duration;
    const speed = Number(clip.speed || 1), sourceIn = Number(clip.sourceIn || 0);
    const previousEnd = Math.max(0, ...neighbours.filter(item => item.start < clip.start).map(item => item.start + item.duration));
    const lower = Math.max(previousEnd, clip.start - sourceIn / speed);
    if (lower > end - 0.01) return clip;
    next.start = Math.max(lower, Math.min(end - 0.01, next.start));
    next.duration = end - next.start;
    next.sourceIn = Math.max(0, sourceIn + (next.start - clip.start) * speed);
  } else if ('duration' in patch) {
    const following = neighbours.find(item => item.start >= next.start);
    next.duration = Math.max(0.01, Math.min(next.duration, following ? following.start - next.start : Infinity));
  } else if ('start' in patch || 'track' in patch) {
    let end = 0;
    const candidates = [];
    for (const item of neighbours) {
      if (item.start - end >= next.duration - 1e-9) candidates.push(Math.max(end, Math.min(next.start, item.start - next.duration)));
      end = Math.max(end, item.start + item.duration);
    }
    candidates.push(Math.max(end, next.start));
    next.start = candidates.reduce((best, start) => Math.abs(start - next.start) < Math.abs(best - next.start) ? start : best);
  }
  return next;
}

// Legacy EAC projects may stack clips on one stored track; show separate lanes without rewriting their cut.
export function timelineLanes(clips) {
  const groups = new Map();
  clips.forEach((clip, index) => {
    const track = Number(clip.track || 0);
    if (!groups.has(track)) groups.set(track, []);
    groups.get(track).push({ clip, index });
  });
  return [...groups].sort(([a], [b]) => a - b).flatMap(([track, items]) => {
    const lanes = [];
    for (const item of items.sort((a, b) => a.clip.start - b.clip.start || a.index - b.index)) {
      const lane = lanes.find(rows => rows.at(-1).clip.start + rows.at(-1).clip.duration <= item.clip.start + 1e-9);
      if (lane) lane.push(item); else lanes.push([item]);
    }
    return lanes.map((items, lane) => ({ track, lane, items }));
  });
}
