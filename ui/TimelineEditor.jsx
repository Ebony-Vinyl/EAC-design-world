import React, { useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, Palette, Plus, Redo2, RotateCcw, Scissors, Trash2, Undo2, Volume2 } from 'lucide-react';
import { hasScalarOverride, removeScalarOverride, resolveGradingValues } from './grading-values.mjs';
import TimelinePreview from './TimelinePreview';
import TimelineComposition, { ClipInset } from './TimelineComposition';
import TimelineHistory from './TimelineHistory';
import Dialog from './Dialog';
import TimelineReview from './TimelineReview';
import TimelineClipMedia, { useTimelineMedia } from './TimelineClipMedia';
import { editTimelineClip, splitTimelineClip, timelineLanes } from './timeline-edit.mjs';

const timelineDrafts = new Map();
function readTimelineDraft(key) {
  try { return timelineDrafts.get(key) || JSON.parse(sessionStorage.getItem(key) || 'null'); } catch { return null; }
}

const gradeFields = [
  ['exposure', '曝光', -2, 2], ['temperature', '色温', -1, 1],
  ['saturation', '饱和', -1, 1], ['contrast', '对比', -1, 1], ['vibrance', '自然饱和', -1, 1],
];

const CUSTOM_GRADE = '__custom';
const hasGradeFields = grading => Boolean(grading) && typeof grading === 'object' && Object.keys(grading).length > 0;
// Longest timeline duration a clip may keep, mirroring the service's own check: the source
// consumed is duration * speed, so the remaining source after the in-point bounds it. The asset
// duration lives on the project, not on the clip. Images have no intrinsic length and a missing
// asset leaves the drag unbounded, exactly as the numeric inputs already allow.
function sourceLimitFor(clip, assets = []) {
  if (clip.kind === 'image') return null;
  const asset = assets.find(item => item.id === clip.assetId || item.path === clip.path);
  const sourceDuration = Number(asset?.duration);
  const speed = Number(clip.speed || 1);
  if (!Number.isFinite(sourceDuration) || sourceDuration <= 0 || !Number.isFinite(speed) || speed <= 0) return null;
  return Math.max(0.1, (sourceDuration - Number(clip.sourceIn || 0)) / speed);
}
const SOURCE_LABELS = {
  default: '默认值', 'look-preset': '项目预设', look: '项目 look',
  'clip-preset': '片段预设', clip: '片段覆盖',
};

function GradingControls({ grading, look, presets, onChange, disabled }) {
  if (!presets.length) return null;
  const presetId = grading?.preset || '';
  // A grade that carries values but no preset id is hand-built (curves, HSL, custom scalars); it must
  // read as 自定义调色 instead of silently pretending to be "follow the project look".
  const custom = !presetId && hasGradeFields(grading);
  // The five scalar controls must show the value that actually renders: project look preset, then
  // explicit look, then clip preset, then explicit clip. Reading `grading[key] ?? 0` hid the inherited
  // value and made an untouched control look like an override to zero.
  const values = resolveGradingValues(look, grading, presets);
  const setScalar = (key, raw) => {
    const text = String(raw).trim();
    if (!text) {
      // Clearing the input removes the override so the inherited value applies again.
      return onChange(removeScalarOverride(grading, key));
    }
    const value = Number(text);
    // An explicit 0 is a real override of a preset/project value, so it is stored rather than dropped.
    if (!Number.isFinite(value)) return;
    onChange({ ...(grading || {}), [key]: value });
  };
  return <div className="grading-controls">
    <label>调色预设<select aria-label="调色预设" value={custom ? CUSTOM_GRADE : presetId} disabled={disabled} onChange={event => {
      const value = event.target.value;
      if (value === CUSTOM_GRADE) return;
      if (!value) return onChange(null);
      // Keep every non-preset field (advanced curves, hue-vs, zones, secondaries, scalars) so
      // choosing a look never discards hand-built work.
      onChange({ ...(grading || {}), preset: value });
    }}>
      <option value="">跟随项目 look</option>
      {custom && <option value={CUSTOM_GRADE} disabled>自定义调色</option>}
      {presets.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
    </select></label>
    {gradeFields.map(([key, label, min, max]) => {
      const resolved = values[key];
      const override = hasScalarOverride(grading, key);
      return <div key={key} className="grading-field" data-source={resolved.source} data-override={override ? 'true' : 'false'}>
        <label>{label}<input type="number" aria-label={`${label} ${key}`} min={min} max={max} step={0.05}
          disabled={disabled}
          value={resolved.value}
          onChange={event => setScalar(key, event.target.value)} /></label>
        <span className="grading-source" aria-label={`${label} 来源`}>
          {override ? '片段覆盖' : SOURCE_LABELS[resolved.source]}
          {override && <button type="button" className="grading-reset" aria-label={`重置${label}为继承值`} title="恢复为继承值" disabled={disabled}
            onClick={() => onChange(removeScalarOverride(grading, key))}><RotateCcw size={11} /></button>}
        </span>
      </div>;
    })}
  </div>;
}

export default function TimelineEditor({ project, onSave, onRestore, busy: externalBusy, presets = [], onExport, exportLabel = '导出续剪工程', onDirty, showPreview = false, showReview = false, onReviewUpdate }) {
  const [reviewApplying, setReviewApplying] = useState(false), [proposalPreview, setProposalPreview] = useState(null);
  const [reviewRange, setReviewRange] = useState({ start: 0, end: 0 });
  const [reviewThreads, setReviewThreads] = useState([]), [reviewRequest, setReviewRequest] = useState(null);
  const busy = externalBusy || reviewApplying || Boolean(proposalPreview);
  const draftKey = `eac:timeline-draft:${project.id}`;
  const [restored] = useState(() => readTimelineDraft(draftKey));
  const [clips, setClipState] = useState(() => structuredClone(restored?.clips || project.clips || []));
  const [timelineEnd, setTimelineEnd] = useState(() => Math.max(5, Math.ceil(Math.max(0, ...clips.map(clip => clip.start + clip.duration)) * 1.25)));
  const [look, setLook] = useState(() => structuredClone(restored ? restored.look : project.look ?? null));
  const [baseRevision, setBaseRevision] = useState(restored?.revision ?? project.revision);
  const [dirty, setDirty] = useState(Boolean(restored));
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [advanced, setAdvanced] = useState({});
  const [exportIntent, setExportIntent] = useState(false);
  const [drag, setDrag] = useState(null);
  const [selected, setSelected] = useState(null);
  const [seconds, setSeconds] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [past, setPast] = useState([]), [future, setFuture] = useState([]);
  const [draftStored, setDraftStored] = useState(true);
  const [discard, setDiscard] = useState(false);
  const surface = useRef(null), scrub = useRef(null);
  const currentClips = useRef(clips);
  currentClips.current = clips;
  const [media, retryMedia] = useTimelineMedia({ ...project, clips }, showPreview);
  useEffect(() => { setProposalPreview(null); }, [project.revision]);
  const setClips = (update, remember = true) => {
    if (busy) return;
    const previous = currentClips.current;
    const next = typeof update === 'function' ? update(previous) : update;
    if (remember) { setPast(items => [...items.slice(-49), previous]); setFuture([]); }
    currentClips.current = next; setClipState(next); setPlaying(false);
  };
  // A pointer gesture on a block ends with a click event too. Jumping the clip editor into view
  // after a drag would scroll the page out from under the gesture, so the click is only honoured
  // when the pointer never actually moved.
  const dragged = useRef(false);
  useEffect(() => {
    if (!dirty) { setClipState(structuredClone(project.clips || [])); setLook(structuredClone(project.look ?? null)); setBaseRevision(project.revision); setPast([]); setFuture([]); }
  }, [project.revision, dirty]);
  useEffect(() => { if (busy) { setDrag(null); scrub.current = null; setPlaying(false); } }, [busy]);
  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);
  useEffect(() => {
    const value = dirty ? { revision: baseRevision, clips, look } : null;
    if (value) timelineDrafts.set(draftKey, value); else timelineDrafts.delete(draftKey);
    try {
      if (value) sessionStorage.setItem(draftKey, JSON.stringify(value)); else sessionStorage.removeItem(draftKey);
      setDraftStored(true);
    } catch { setDraftStored(false); }
  }, [dirty, clips, look, baseRevision, draftKey]);
  useEffect(() => {
    const warn = event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const update = (index, key, value) => {
    setDirty(true); setClips(rows => rows.map((row, current) => current === index ? editTimelineClip(rows, index, { [key]: value }) : row));
  };
  const updateGrading = (index, grading) => {
    setDirty(true);
    setClips(rows => rows.map((row, current) => {
      if (current !== index) return row;
      const next = { ...row };
      if (grading === null) delete next.grading; else next.grading = grading;
      return next;
    }));
  };
  const updateMotion = (index, motion) => {
    setDirty(true);
    setClips(rows => rows.map((row, current) => {
      if (current !== index) return row;
      const next = { ...row };
      if (!motion) delete next.motion; else next.motion = motion;
      return next;
    }));
  };
  const updateLut = (index, key, value) => {
    setDirty(true);
    setClips(rows => rows.map((row, current) => {
      if (current !== index) return row;
      const next = { ...row };
      const text = typeof value === 'string' ? value.trim() : '';
      if (!text) delete next[key]; else next[key] = text;
      return next;
    }));
  };
  const total = Math.max(1, ...clips.map(clip => Number(clip.start) + Number(clip.duration)));
  const displayDuration = drag?.total ?? Math.max(total, timelineEnd);
  // Empty layers delete themselves: a track row exists only while a clip sits on it. One empty
  // row above the occupied tracks stays as the drop target that lifts a clip onto a new track.
  const trackIds = [...new Set(clips.map(clip => Number(clip.track || 0)))];
  const nextTrack = trackIds.length ? Math.max(...trackIds) + 1 : 0;
  if (nextTrack <= 100) trackIds.push(nextTrack);
  const clipLanes = timelineLanes(clips);
  const lanes = trackIds.flatMap(track => {
    const rows = clipLanes.filter(lane => lane.track === track);
    return rows.length ? rows : [{ track, lane: 0, items: [] }];
  }).sort((a, b) => Number(a.items.length > 0 && a.items.every(({ clip }) => clip.kind === 'audio')) - Number(b.items.length > 0 && b.items.every(({ clip }) => clip.kind === 'audio')) || b.track - a.track || a.lane - b.lane);
  // Freeze row positions and the time scale until release so moving a clip cannot move its own drop target.
  const displayedLanes = (drag?.lanes ?? lanes).map(slot => ({ ...slot, items: lanes.find(row => row.track === slot.track && row.lane === slot.lane)?.items || [] }));
  useEffect(() => { if (!drag) setTimelineEnd(end => total > end ? Math.max(total + 2, Math.ceil(total * 1.25)) : end); }, [total, drag]);
  useEffect(() => { setSeconds(value => Math.min(value, total)); }, [total]);
  const seekPointer = event => {
    const active = scrub.current;
    if (!active || busy || active.pointerId !== event.pointerId) return;
    const value = Math.max(0, Math.min(active.end, (event.clientX - active.left) / active.width * active.total));
    setSeconds(value);
    if (active.select) setReviewRange({ start: Math.round(Math.min(active.anchor, value) * 100) / 100, end: Math.round(Math.max(active.anchor, value) * 100) / 100 });
  };
  const beginScrub = event => {
    if (busy || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation(); setPlaying(false);
    const { left, width } = surface.current.querySelector('.timeline-ruler').getBoundingClientRect();
    scrub.current = { left, width, total: displayDuration, end: total, pointerId: event.pointerId, node: event.currentTarget,
      select: showReview && event.shiftKey, anchor: Math.max(0, Math.min(total, (event.clientX - left) / width * displayDuration)) };
    event.currentTarget.setPointerCapture(event.pointerId);
    seekPointer(event);
  };
  const endScrub = event => {
    const active = scrub.current;
    if (!active || active.pointerId !== event.pointerId) return;
    scrub.current = null;
    if (active.node.hasPointerCapture(event.pointerId)) active.node.releasePointerCapture(event.pointerId);
  };
  const seekKey = event => {
    if (busy) return;
    const steps = { ArrowLeft: -1 / project.fps, ArrowRight: 1 / project.fps, PageUp: -1, PageDown: 1 };
    if (event.key === 'Home' || event.key === 'End' || event.key in steps) {
      event.preventDefault(); setPlaying(false);
      setSeconds(value => event.key === 'Home' ? 0 : event.key === 'End' ? total : Math.max(0, Math.min(total, value + steps[event.key])));
    }
  };
  const undo = () => {
    if (busy || !past.length) return;
    setFuture(items => [currentClips.current, ...items]); setClips(past.at(-1), false); setPast(items => items.slice(0, -1)); setDirty(true); setSelected(null);
  };
  const redo = () => {
    if (busy || !future.length) return;
    setPast(items => [...items, currentClips.current]); setClips(future[0], false); setFuture(items => items.slice(1)); setDirty(true); setSelected(null);
  };
  const split = () => {
    if (busy) return;
    try { setClips(splitTimelineClip(clips, selected, seconds, crypto.randomUUID())); setDirty(true); setError(''); }
    catch (failure) { setError(failure.message); }
  };
  const applyComposition = (next, index) => {
    if (busy) return;
    setClips(next); setDirty(true); setSelected(index); setError('');
    setSeconds(Math.min(reviewRange.start, Math.max(0, ...next.map(clip => clip.start + clip.duration))));
    setReviewRange(({ start, end }) => ({ start, end }));
  };
  const openClipReview = (index, x, y) => {
    if (!showReview || busy) return;
    const clip = clips[index];
    if (!clip) return;
    setSelected(index); setPlaying(false);
    setReviewRequest({ mode: 'compose', clipIndex: index, clipId: clip.id, clipName: clip.path?.split(/[\\/]/).pop() || clip.id,
      start: Number(clip.start), end: Number(clip.start) + Number(clip.duration), x, y, token: crypto.randomUUID() });
  };
  // Clip bodies move in time and between tracks; edges only trim the source cut.
  const beginDrag = (event, index, mode) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy || event.button !== 0) return;
    const track = event.currentTarget.closest('.timeline-track > div');
    if (!track) return;
    const width = track.getBoundingClientRect().width;
    if (!width) return;
    const clip = clips[index];
    setSelected(index);
    setPlaying(false);
    dragged.current = false;
    // Every gesture is computed from the values captured here, never from the row currently in
    // state: `continueDrag` runs once per pointer move, so reading the live row would apply each
    // step on top of the previous one and compound the edit.
    const targets = [...surface.current.querySelectorAll('.timeline-track')].map(node => {
      const { top, bottom } = node.getBoundingClientRect();
      return { top, bottom, track: Number(node.dataset.track) };
    });
    setDrag({ index, mode, clips, lanes, targets, pointerId: event.pointerId, x: event.clientX, y: event.clientY, width, total: displayDuration,
      start: Number(clip.start), duration: Number(clip.duration),
      sourceIn: Number(clip.sourceIn || 0), speed: Number(clip.speed || 1), sourceLimit: sourceLimitFor(clip, project.assets) });
    surface.current.setPointerCapture(event.pointerId);
  };
  const continueDrag = event => {
    if (!drag || busy || event.pointerId !== drag.pointerId) return;
    // The timeline length is frozen at the gesture start: it is derived from the clips being
    // edited, so reading it live would rescale the px→seconds mapping under the cursor and make
    // the same pixel movement speed up as the clip grows.
    const secondsPerPixel = drag.total / drag.width;
    const delta = (event.clientX - drag.x) * secondsPerPixel;
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 2) return;
    setDirty(true);
    setClips(rows => rows.map((row, index) => {
      if (index !== drag.index) return row;
      let next = { ...row };
      if (drag.mode === 'move') {
        const track = drag.targets.find(target => event.clientY >= target.top && event.clientY < target.bottom)?.track ?? Number(drag.clips[index].track || 0);
        next = editTimelineClip(drag.clips, index, { track, start: Math.max(0, Math.round((drag.start + delta) * 100) / 100) });
      } else if (drag.mode === 'trim-start') {
        // Trimming the head converts timeline seconds to source seconds at the captured speed, so the same
        // footage stays under the cursor instead of sliding. It can only move right into the
        // clip's own footage or left over footage the clip still has before its in-point.
        const shift = Math.min(delta, drag.duration - 0.1);
        next = editTimelineClip(drag.clips, index, { start: Math.round((drag.start + shift) * 100) / 100 }, 'trim-start');
      } else {
        // A trailing trim cannot run past the end of the source material, which the service
        // rejects on save as a clip longer than its asset.
        const limit = drag.sourceLimit === null ? Infinity : Math.max(0.1, drag.sourceLimit);
        next = editTimelineClip(drag.clips, index, { duration: Math.min(limit, Math.max(0.1, Math.round((drag.duration + delta) * 100) / 100)) });
      }
      return next;
    }), !dragged.current);
    dragged.current = true;
  };
  const endDrag = event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (surface.current.hasPointerCapture(event.pointerId)) surface.current.releasePointerCapture(event.pointerId);
    setDrag(null);
  };
  const add = event => {
    const asset = project.assets.find(item => item.id === event.target.value);
    if (!asset) return;
    const track = asset.kind === 'audio' ? 1 : 0;
    setClips(rows => [...rows, { id: crypto.randomUUID(), assetId: asset.id, path: asset.path, kind: asset.kind,
      start: Math.max(0, ...rows.filter(clip => Number(clip.track || 0) === track).map(clip => Number(clip.start) + Number(clip.duration))),
      sourceIn: 0, duration: asset.kind === 'image' ? 4 : Math.min(asset.duration, 4), track, volume: 1 }]);
    setDirty(true); event.target.value = '';
  };
  const save = async () => {
    if (busy) return;
    setError(''); setNotice('');
    if (clips.some(clip => !Number.isFinite(Number(clip.start)) || Number(clip.start) < 0 || !Number.isFinite(Number(clip.duration)) || Number(clip.duration) <= 0)) {
      setError('每个片段需要有效的开始时间和正时长。'); return;
    }
    try {
      const updated = await onSave({ revision: baseRevision, clips, captions: project.captions || [], subtitleStyle: project.subtitleStyle, look });
      if (updated) {
        setDirty(false); setBaseRevision(updated.revision);
        if (exportIntent) { setExportIntent(false); setNotice(''); onExport?.(updated.revision); }
      }
    } catch (failure) { setError(failure.message); }
  };
  const restore = async input => {
    if (busy || dirty || drag || input.revision !== baseRevision || project.revision !== baseRevision) return null;
    const updated = await onRestore(input);
    if (updated) {
      const restoredClips = structuredClone(updated.clips || []);
      currentClips.current = restoredClips;
      setClipState(restoredClips); setBaseRevision(updated.revision); setDirty(false); setPast([]); setFuture([]);
      setLook(structuredClone(updated.look ?? null));
      setPlaying(false); setSeconds(0); setSelected(null); setAdvanced({}); setExportIntent(false);
      setTimelineEnd(Math.max(5, Math.ceil(Math.max(0, ...updated.clips.map(clip => clip.start + clip.duration)) * 1.25)));
      setReviewRange({ start: 0, end: 0 }); setReviewRequest(null); setError('');
      setNotice(`已将历史修订 ${input.historyRevision} 的剪辑恢复为修订 ${updated.revision}，原剪辑可从历史中找回。`);
    }
    return updated;
  };
  const exportSaved = () => {
    setError('');
    if (dirty) { setExportIntent(true); setNotice('请先保存当前编排，导出只使用已保存的修订。'); return; }
    setNotice('');
    onExport?.(baseRevision);
  };
  return <section className={`timeline-editor ${showReview ? 'has-review' : ''}`}><div className="timeline-editing-area">
    <div className="section-toolbar"><div className="section-title"><Scissors size={16} /><h2>多轨时间线</h2><span className="count">{clips.length} 个片段 · {total.toFixed(2)}s</span></div><div className="button-row"><button className="icon-button" aria-label="撤销剪辑" disabled={busy || !past.length} onClick={undo}><Undo2 size={15} /></button><button className="icon-button" aria-label="重做剪辑" disabled={busy || !future.length} onClick={redo}><Redo2 size={15} /></button><button className="button secondary" disabled={busy || selected === null} onClick={split}><Scissors size={14} />在播放头处分割</button><button className="button secondary" disabled={busy || !clips.length} onClick={exportSaved}><ExternalLink size={14} />{exportLabel}</button><button className="button primary" disabled={!dirty || busy} onClick={save}><Check size={14} />保存编排</button></div></div>
    {proposalPreview && <p className="timeline-notice timeline-preview-notice" role="status">提案剪点预览：{proposalPreview.summary}<button className="button secondary" onClick={() => { setProposalPreview(null); setPlaying(false); setSeconds(value => Math.min(value, total)); }}>返回当前剪辑</button></p>}
    {showPreview && <TimelinePreview project={project} clips={proposalPreview?.timeline.clips || clips} seconds={seconds} onSeek={setSeconds} playing={playing} onPlaying={setPlaying} total={proposalPreview ? Math.max(1, ...proposalPreview.timeline.clips.map(clip => clip.start + clip.duration)) : total} busy={Boolean(externalBusy || reviewApplying)} />}
    {showPreview && <div className="timeline-media-status" role="status">{Object.values(media).some(item => item.status === 'failed' || item.status === 'cancelled') ? <span>素材预览生成失败：{Object.values(media).filter(item => item.status === 'failed' || item.status === 'cancelled').map(item => item.error || '任务已取消').join('；')} <button className="button secondary" disabled={busy} onClick={retryMedia}>重新生成素材预览</button></span> : Object.values(media).some(item => ['queued', 'running'].includes(item.status)) ? '正在从原素材生成缩略图与音频波形…' : '缩略图与波形按素材入点和速度显示；无音轨的素材不显示波形。'}</div>}
    <p className="muted" role="status">{dirty ? `未保存 · ${draftStored ? '草稿已暂存' : '草稿仅保留在当前页面，请及时保存'}` : `已保存 · 修订 ${baseRevision}`}</p>
    {onRestore && <TimelineHistory project={project} dirty={dirty} busy={busy || Boolean(drag) || baseRevision !== project.revision}
      onOpen={() => setPlaying(false)} onRestore={restore} />}
    {notice && <p className="timeline-notice" role="status">{notice}</p>}
    {showPreview && <TimelineComposition key={baseRevision} clips={clips} assets={project.assets} range={reviewRange} onRange={setReviewRange}
      seconds={seconds} selected={selected} onSelect={setSelected} busy={busy} onApply={applyComposition} />}
    {presets.length > 0 && <div className="project-look-bar"><Palette size={14} /><span>项目 look</span>
      <select aria-label="项目级调色 look" value={look?.preset || (hasGradeFields(look) ? CUSTOM_GRADE : '')} disabled={busy} onChange={event => {
        setDirty(true);
        const value = event.target.value;
        if (value === CUSTOM_GRADE) return;
        setLook(value ? { ...(look || {}), preset: value } : null);
      }}>
        <option value="">不调色</option>
        {!look?.preset && hasGradeFields(look) && <option value={CUSTOM_GRADE} disabled>自定义调色</option>}
        {presets.map(preset => <option key={preset.id} value={preset.id}>{preset.name} · {preset.description}</option>)}
      </select>
      <span className="muted">片段未单独调色时沿用项目 look</span>
    </div>}
    {project.revision !== baseRevision && dirty && <p className="inline-error" role="alert">项目已被其他操作更新。当前未保存编排仍保留。<button className="button secondary" disabled={busy} onClick={() => setDiscard(true)}>重载已保存编排</button></p>}
    <div className="timeline-surface" ref={surface} onPointerMove={event => { continueDrag(event); seekPointer(event); }} onPointerUp={event => { endDrag(event); endScrub(event); }} onPointerCancel={event => { endDrag(event); endScrub(event); }}>
    <div className="timeline-ruler" data-duration={displayDuration} role="slider" aria-label="时间线播放头" aria-valuemin={0} aria-valuemax={total} aria-valuenow={seconds} aria-valuetext={`${seconds.toFixed(2)} 秒`} aria-disabled={Boolean(busy)} tabIndex={busy ? -1 : 0} onKeyDown={seekKey} onPointerDown={beginScrub}>
      {Array.from({ length: 9 }, (_, index) => <span key={index} style={{ left: `${index / 8 * 100}%` }}>{Number((displayDuration * index / 8).toFixed(2))}s</span>)}
    </div>
    <div className="timeline-tracks">{displayedLanes.map(({ track, lane, items }, index) => <div key={`${track}:${lane}`} data-track={track} className={`timeline-track ${items.length && items.every(({ clip }) => clip.kind === 'audio') ? 'timeline-audio' : 'timeline-video'} ${items.length ? '' : 'timeline-empty-track'}`} title={items.length ? `图层 ${displayedLanes.length - index}` : `空白图层 ${displayedLanes.length - index}，可拖入片段`} ><span>图层 {displayedLanes.length - index}</span><div onPointerDown={event => { if (event.target === event.currentTarget) beginScrub(event); }}>{items.map(({ clip, index }) => <button key={clip.id || index} disabled={busy} className={`timeline-block ${selected === index ? 'selected' : ''} ${drag?.index === index ? 'dragging' : ''}`} title={`${clip.path?.split(/[\\/]/).pop()} ${clip.start}s / ${clip.duration}s${clip.grading?.preset ? ` · ${clip.grading.preset}` : ''}（左右移动，上下换轨，拖两端裁剪${showReview ? '，右键批注' : ''}）`} style={{ left: `${Number(clip.start) / displayDuration * 100}%`, width: `${Number(clip.duration) / displayDuration * 100}%` }}
      onPointerDown={event => beginDrag(event, index, 'move')}
      onContextMenu={event => { if (!showReview || busy) return; event.preventDefault(); event.stopPropagation(); openClipReview(index, event.clientX, event.clientY); }}
      onKeyDown={event => { if (showReview && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); openClipReview(index, rect.left + rect.width / 2, rect.top + rect.height / 2); } }}
      onClick={() => { if (dragged.current) return; setSelected(index); document.getElementById(`clip-${index}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }}>
      <span className="timeline-handle timeline-handle-start" role="separator" aria-label={`裁剪片段 ${index + 1} 开头`} aria-orientation="vertical"
        onPointerDown={event => beginDrag(event, index, 'trim-start')} />
      {showPreview && <TimelineClipMedia clip={clip} media={media[clip.assetId]} />}
      {clip.kind === 'audio' ? <Volume2 size={12} /> : <Scissors size={12} />}<span className="timeline-block-label">{clip.path?.split(/[\\/]/).pop()}<small>{Number(clip.duration.toFixed(2))}s{clip.speed && clip.speed !== 1 ? ` · ${clip.speed}×` : ''}</small></span>
      <span className="timeline-handle timeline-handle-end" role="separator" aria-label={`裁剪片段 ${index + 1} 结尾`} aria-orientation="vertical"
        onPointerDown={event => beginDrag(event, index, 'trim-end')} />
    </button>)}</div></div>)}</div>
    {showReview && <div className="timeline-comment-pins">{reviewThreads.map((thread, index) => <button key={thread.id} type="button" title={thread.messages[0].text} aria-label={`跳转批注 ${index + 1}`} style={{ left: `${thread.start / displayDuration * 100}%` }} onClick={event => { setSeconds(Math.min(thread.start, total)); setPlaying(false); setReviewRequest({ mode: 'thread', threadId: thread.id, start: thread.start, end: thread.end, x: event.clientX, y: event.clientY, token: crypto.randomUUID() }); }}>{thread.status === 'resolved' ? '✓' : index + 1}</button>)}</div>}
    <div className="timeline-playhead-rail">{showReview && reviewRange.end > reviewRange.start && <span className="timeline-range" style={{ left: `${reviewRange.start / displayDuration * 100}%`, width: `${(reviewRange.end - reviewRange.start) / displayDuration * 100}%` }} />}<span className="timeline-playhead" aria-hidden="true" style={{ left: `${seconds / displayDuration * 100}%` }} onPointerDown={beginScrub} /></div>
    </div>
    <label className="timeline-add">添加项目素材<select aria-label="添加时间线素材" defaultValue="" disabled={busy} onChange={add}><option value="">选择素材…</option>{project.assets.map(asset => <option key={asset.id} value={asset.id}>{asset.name || asset.path.split(/[\\/]/).pop()} · {asset.kind}</option>)}</select></label>
    <div className="timeline-clip-list">{clips.map((clip, index) => <article key={clip.id || index} id={`clip-${index}`} className="timeline-clip-editor"><header><strong>{String(index + 1).padStart(2, '0')} · {clip.path?.split(/[\\/]/).pop()}</strong><button className="icon-button" aria-label={`删除片段 ${index + 1}`} disabled={busy} onClick={() => { setClips(rows => rows.filter((_, current) => current !== index)); setDirty(true); }}><Trash2 size={15} /></button></header><div className="timeline-fields">{[['start', '开始 / 秒', 0, 3600], ['sourceIn', '素材入点 / 秒', 0, 3600], ['duration', '保留时长 / 秒', 0.01, 3600], ['speed', '变速倍数', 0.25, 4], ['volume', '音量倍数', 0, 4], ['track', '轨道序号', 0, 100]].map(([key, label, min, max]) => <label key={key}>{label}<input type="number" aria-label={`片段 ${index + 1} ${label}`} min={min} max={max} step={key === 'track' ? 1 : 0.05} disabled={busy} value={clip[key] ?? (key === 'volume' || key === 'speed' ? 1 : 0)} onChange={event => update(index, key, Number(event.target.value))} /></label>)}</div>
      {clip.description && typeof clip.description === 'string' && <p className="muted">{clip.description}</p>}
      <ClipInset clip={clip} index={index} busy={busy} onChange={pip => update(index, 'pip', pip)} />
      {clip.kind !== 'audio' && <div className="grading-controls"><label>数字运镜<select aria-label={`片段 ${index + 1} 数字运镜`} value={clip.motion?.type || ''} disabled={busy}
        onChange={event => updateMotion(index, event.target.value ? { type: event.target.value, amount: clip.motion?.amount ?? 0.12 } : null)}>
        <option value="">无运镜</option>
        <option value="zoom-in">推近 zoom-in</option><option value="zoom-out">拉远 zoom-out</option>
        <option value="pan-left">左摇 pan-left</option><option value="pan-right">右摇 pan-right</option>
        <option value="pan-up">上摇 pan-up</option><option value="pan-down">下摇 pan-down</option>
      </select></label>{clip.motion && <label>幅度<input type="number" aria-label={`片段 ${index + 1} 运镜幅度`} min={0} max={0.5} step={0.02} disabled={busy} value={clip.motion.amount ?? 0.12}
        onChange={event => updateMotion(index, { ...clip.motion, amount: Number(event.target.value) })} /></label>}</div>}
      {clip.kind !== 'audio' && <GradingControls grading={clip.grading} look={look} presets={presets} disabled={busy} onChange={grading => updateGrading(index, grading)} />}
      {clip.kind !== 'audio' && <details className="lut-paths" open={Boolean(advanced[index])} onToggle={event => setAdvanced(current => ({ ...current, [index]: event.target.open }))}>
        <summary>高级：相机输入 LUT / 创意 LUT</summary>
        <div className="lut-fields">
          <label>相机输入 LUT（Log → 显示）<input type="text" aria-label={`片段 ${index + 1} 相机输入 LUT`} spellCheck={false} placeholder="D:\luts\camera-log.cube"
            disabled={busy} value={clip.inputLut || ''} onChange={event => updateLut(index, 'inputLut', event.target.value)} /></label>
          <label>创意 LUT（风格）<input type="text" aria-label={`片段 ${index + 1} 创意 LUT`} spellCheck={false} placeholder="D:\luts\creative-look.cube"
            disabled={busy} value={clip.lut || ''} onChange={event => updateLut(index, 'lut', event.target.value)} /></label>
        </div>
        <p className="muted">输入 LUT 用于相机 Log 还原，创意 LUT 叠加风格；两者都是本地 .cube 文件，保存时由服务端校验，预设调色不能替代 Log 还原。</p>
      </details>}
    </article>)}</div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <p className="muted timeline-note">保存保留原素材与历史剪辑。修改镜头后请重新生成字幕，再渲染检查成片；调色可先用「制作流程 → AI 调色迭代」生成对比预览。导出只使用已保存的修订。</p>
    {discard && <Dialog title="重载已保存编排" onClose={() => setDiscard(false)}><p>将丢弃当前未保存的剪辑草稿，载入项目最新的已保存编排。原素材和已保存历史保留。确认继续？</p><div className="dialog-footer"><button className="button secondary" onClick={() => setDiscard(false)}>保留草稿</button><button className="button primary" disabled={busy} onClick={() => { setPlaying(false); setDrag(null); setSelected(null); setDirty(false); setError(''); setNotice(''); setExportIntent(false); setDiscard(false); }}>丢弃草稿并重载</button></div></Dialog>}
  </div>{showReview && <TimelineReview project={project} request={reviewRequest} onRequest={setReviewRequest} onClose={() => setReviewRequest(null)} dirty={dirty} editorBusy={Boolean(externalBusy || reviewApplying)} onThreads={setReviewThreads}
      onSeek={value => { setSeconds(Math.min(value, total)); setPlaying(false); }}
      onPreview={proposal => { setProposalPreview(proposal); setPlaying(false); setSeconds(value => Math.min(value, Math.max(0, ...proposal.timeline.clips.map(clip => clip.start + clip.duration)))); }}
      onApplying={setReviewApplying} onApplied={updated => { setProposalPreview(null); setPlaying(false); setDirty(false); setSelected(null); onReviewUpdate?.(updated); }} onSaveDraft={save} />}
  </section>;
}
