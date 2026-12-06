import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, SkipBack } from 'lucide-react';
import { fileUrl } from './api';

function PreviewMedia({ clip, seconds, playing, onError }) {
  const media = useRef(null);
  const active = seconds >= clip.start && seconds < clip.start + clip.duration;
  const sync = () => {
    const element = media.current;
    if (!element || element.readyState < 1) return;
    const speed = Number(clip.speed || 1);
    let target = Number(clip.sourceIn || 0) + Math.max(0, Math.min(clip.duration, seconds - clip.start)) * speed;
    element.loop = Boolean(clip.loop);
    if (clip.loop && element.duration > 0) target %= element.duration;
    else if (target >= element.duration) { element.pause(); return; }
    element.playbackRate = speed;
    element.volume = Math.min(1, Math.max(0, Number(clip.volume ?? 1)));
    if (Number.isFinite(target) && Math.abs(element.currentTime - target) > (playing ? 0.15 : 0.001)) element.currentTime = target;
    if (active && playing) {
      if (element.paused) element.play().catch(error => { if (error.name !== 'AbortError') onError('浏览器无法播放该素材，可转换为 H.264/AAC MP4 后导入；原素材仍可用于 FFmpeg 导出。'); });
    } else element.pause();
  };
  useEffect(sync, [seconds, playing, clip]);
  if (!active) return null;
  if (clip.kind === 'image') return <img src={fileUrl(clip.path)} alt="时间线图片" />;
  const Tag = clip.kind === 'audio' ? 'audio' : 'video';
  return <Tag ref={media} src={fileUrl(clip.path)} playsInline preload="auto" onLoadedMetadata={sync}
    onError={() => onError('浏览器无法解码该素材，请检查文件或使用兼容格式；FFmpeg 导出仍会校验源文件。')} />;
}

export default function TimelinePreview({ project, clips, seconds, onSeek, onPlaying, playing, total, busy }) {
  const [error, setError] = useState('');
  const fail = message => { setError(message); onPlaying(false); };
  useEffect(() => {
    if (!playing) return;
    const initial = seconds >= total ? 0 : seconds;
    const started = performance.now();
    let frame;
    const tick = now => {
      if (document.hidden) { onPlaying(false); return; }
      const next = Math.min(total, initial + (now - started) / 1000);
      onSeek(next);
      if (next < total) frame = requestAnimationFrame(tick); else onPlaying(false);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, total]);
  useEffect(() => { if (busy) onPlaying(false); }, [busy]);
  const ordered = clips.map((clip, index) => ({ clip, index })).sort((a, b) => Number(a.clip.track || 0) - Number(b.clip.track || 0) || a.index - b.index);
  const beds = [['musicPath', 0.22], ['voicePath', 1]].flatMap(([key, volume]) => project[key] ? [{ id: key, kind: 'audio', path: project[key],
    start: 0, duration: total, volume, loop: key === 'musicPath', sourceIn: key === 'musicPath' ? Number(project.musicStart || 0) : 0 }] : []);
  const previewSeconds = Math.min(seconds, Math.max(0, total - 1 / project.fps));
  return <section className="timeline-preview" aria-label="时间线画面预览">
    <div className="timeline-preview-stage" style={{ aspectRatio: `${project.width} / ${project.height}`, width: `min(100%, 720px, ${320 * project.width / project.height}px)` }}>
      {ordered.map(({ clip, index }) => <PreviewMedia key={clip.id || index} clip={clip} seconds={previewSeconds} playing={playing} onError={fail} />)}
      {beds.map(clip => <PreviewMedia key={clip.id} clip={clip} seconds={previewSeconds} playing={playing} onError={fail} />)}
      {!clips.some(clip => clip.kind !== 'audio' && previewSeconds >= clip.start && previewSeconds < clip.start + clip.duration) && <span>当前时间没有画面</span>}
    </div>
    <div className="timeline-transport"><button type="button" className="icon-button" aria-label="返回时间线起点" disabled={busy} onClick={() => { onPlaying(false); onSeek(0); }}><SkipBack size={16} /></button>
      <button type="button" className="button secondary" aria-label={playing ? '暂停时间线' : '播放时间线'} disabled={busy || !clips.length} onClick={() => { setError(''); onPlaying(!playing); }}>{playing ? <Pause size={16} /> : <Play size={16} />}{playing ? '暂停' : '播放'}</button>
      <label>播放头 / 秒<input aria-label="时间线播放头秒数" type="number" min={0} max={total} step={1 / project.fps} value={Number(seconds.toFixed(3))} disabled={busy}
        onChange={event => { onPlaying(false); onSeek(Math.max(0, Math.min(total, Number(event.target.value) || 0))); }} /></label><span>{seconds.toFixed(2)} / {total.toFixed(2)}s</span>
    </div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <p className="muted">实时预览用于检查剪点、顺序、变速和原声；浏览器音量上限为 100%。调色、LUT、运镜、字幕和完整混音以导出的成片为准。</p>
  </section>;
}
