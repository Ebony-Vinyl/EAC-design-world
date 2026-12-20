import React, { useEffect, useState } from 'react';
import { api, fileUrl } from './api';

export function useTimelineMedia(project, enabled) {
  const [media, setMedia] = useState({}), [attempt, setAttempt] = useState(0);
  const assetIds = [...new Set(project.clips.map(clip => clip.assetId).filter(Boolean))].sort().join(',');
  useEffect(() => {
    if (!enabled || !assetIds) return;
    const controller = new AbortController();
    const timers = new Set();
    const read = async (assetId, initial = false) => {
      const path = `/projects/${encodeURIComponent(project.id)}/assets/${encodeURIComponent(assetId)}/timeline-media`;
      try {
        let next = await api(path, { signal: controller.signal });
        if (next.status === 'missing' || (initial && attempt > 0 && ['failed', 'cancelled'].includes(next.status))) next = await api(path, { method: 'POST', signal: controller.signal });
        if (controller.signal.aborted) return;
        setMedia(previous => ({ ...previous, [assetId]: next }));
        if (['queued', 'running'].includes(next.status)) {
          const timer = setTimeout(() => { timers.delete(timer); read(assetId); }, 1200);
          timers.add(timer);
        }
      } catch (error) { if (!controller.signal.aborted) setMedia(previous => ({ ...previous, [assetId]: { status: 'failed', error: error.message } })); }
    };
    assetIds.split(',').forEach(id => read(id, true));
    return () => { controller.abort(); timers.forEach(clearTimeout); };
  }, [project.id, assetIds, enabled, attempt]);
  return [media, () => setAttempt(value => value + 1)];
}

export default function TimelineClipMedia({ clip, media }) {
  if (media?.status !== 'completed' || !media.result) return null;
  const { thumbnails, waveform, duration } = media.result;
  const sourceIn = Number(clip.sourceIn || 0), consumed = clip.duration * Number(clip.speed || 1);
  const frames = Array.from({ length: 4 }, (_, index) => {
    const time = sourceIn + consumed * (index + 0.5) / 4;
    return thumbnails.findLast(item => item.time <= time) || thumbnails[0];
  }).filter(Boolean);
  return <span className="timeline-clip-media" aria-hidden="true">
    {frames.length > 0 && <span className="timeline-thumbnails">{frames.map((frame, index) => <img key={index} alt="" draggable={false} src={fileUrl(frame.path)} />)}</span>}
    {waveform && duration > 0 && consumed > 0 && <span className="timeline-waveform"><img alt="" draggable={false} src={fileUrl(waveform)} style={{ width: `${duration / consumed * 100}%`, left: `${-sourceIn / consumed * 100}%` }} /></span>}
  </span>;
}