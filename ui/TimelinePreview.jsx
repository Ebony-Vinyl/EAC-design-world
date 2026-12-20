import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, SkipBack } from 'lucide-react';
import { fileUrl } from './api';
import { pictureInPictureRect } from '../src/clip-pip.mjs';

function PreviewMedia({ clip, frame, seconds, playing, onError, comparison = false }) {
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
  let inset;
  try { inset = pictureInPictureRect(clip, frame); }
  catch { return <span>画中画布局无效，请修正后保存</span>; }
  const style = inset ? { inset: 'auto', left: `${100 * inset.x / frame.width}%`, top: `${100 * inset.y / frame.height}%`,
    width: `${100 * inset.width / frame.width}%`, height: `${100 * inset.height / frame.height}%` } : undefined;
  if (clip.kind === 'image') return <img style={style} src={fileUrl(clip.path)} alt="时间线图片" />;
  const Tag = clip.kind === 'audio' ? 'audio' : 'video';
  return <Tag ref={media} style={style} src={fileUrl(clip.path)} muted={comparison} aria-label={comparison ? '参考片同步画面' : undefined} playsInline preload="auto" onLoadedMetadata={sync}
    onError={() => onError('浏览器无法解码该素材，请检查文件或使用兼容格式；FFmpeg 导出仍会校验源文件。')} />;
}

export default function TimelinePreview({ project, clips, seconds, onSeek, onPlaying, playing, total, busy }) {
  const [error, setError] = useState('');
  const [compareId, setCompareId] = useState('');
  const [compareError, setCompareError] = useState('');
  const videos = project.assets.filter(asset => asset.kind === 'video' && asset.duration > 0);
  const reference = videos.find(asset => asset.id === compareId);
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
  const frameStyle = { aspectRatio: `${project.width} / ${project.height}`, width: `min(100%, 720px, ${320 * project.width / project.height}px)` };
  return <section className="timeline-preview" aria-label="时间线画面预览">
    {videos.length > 0 && <label className="timeline-compare-selector">参考片对照<select disabled={busy} value={reference?.id || ''}
      onChange={event => { setCompareId(event.target.value); setCompareError(''); }}>
      <option value="">只看当前剪辑</option>
      {videos.map(asset => <option key={asset.id} value={asset.id}>{asset.name || asset.path.split(/[\\/]/).pop()}</option>)}
    </select></label>}
    <div className={reference ? 'timeline-compare-frames' : undefined}>
    <div className="timeline-preview-stage" style={frameStyle}>
      {ordered.map(({ clip, index }) => <PreviewMedia key={clip.id || index} clip={clip} frame={project} seconds={previewSeconds} playing={playing} onError={fail} />)}
      {beds.map(clip => <PreviewMedia key={clip.id} clip={clip} seconds={previewSeconds} playing={playing} onError={fail} />)}
      {!clips.some(clip => clip.kind !== 'audio' && previewSeconds >= clip.start && previewSeconds < clip.start + clip.duration) && <span>当前时间没有画面</span>}
    </div>
    {reference && <div className="timeline-preview-stage" style={frameStyle}>
      {previewSeconds >= reference.duration ? <span>参考片已结束</span> : <PreviewMedia key={reference.id} comparison frame={project}
        clip={{ ...reference, start: 0, volume: 0, sourceIn: 0 }} seconds={previewSeconds} playing={playing} onError={setCompareError} />}
    </div>}
    </div>
    {reference && <p className="muted">左侧为当前剪辑，右侧为静音参考片，按相同时间对照。{compareError}</p>}
    <div className="timeline-transport"><button type="button" className="icon-button" aria-label="返回时间线起点" disabled={busy} onClick={() => { onPlaying(false); onSeek(0); }}><SkipBack size={16} /></button>
      <button type="button" className="button secondary" aria-label={playing ? '暂停时间线' : '播放时间线'} disabled={busy || !clips.length} onClick={() => { setError(''); onPlaying(!playing); }}>{playing ? <Pause size={16} /> : <Play size={16} />}{playing ? '暂停' : '播放'}</button>
      <label>播放头 / 秒<input aria-label="时间线播放头秒数" type="number" min={0} max={total} step={1 / project.fps} value={Number(seconds.toFixed(3))} disabled={busy}
        onChange={event => { onPlaying(false); onSeek(Math.max(0, Math.min(total, Number(event.target.value) || 0))); }} /></label><span>{seconds.toFixed(2)} / {total.toFixed(2)}s</span>
    </div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <p className="muted">实时预览用于检查剪点、顺序、变速和原声；浏览器音量上限为 100%。调色、LUT、运镜、字幕和完整混音以导出的成片为准。</p>
  </section>;
}
