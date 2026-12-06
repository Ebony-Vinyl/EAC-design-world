import React, { useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, Palette, Plus, Redo2, RotateCcw, Scissors, Trash2, Undo2, Volume2 } from 'lucide-react';
import { hasScalarOverride, removeScalarOverride, resolveGradingValues } from './grading-values.mjs';
import TimelinePreview from './TimelinePreview';
import Dialog from './Dialog';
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

export default function TimelineEditor({ project, onSave, busy, presets = [], onExport, exportLabel = '导出续剪工程', onDirty, showPreview = false }) {
  const draftKey = `eac:timeline-draft:${project.id}`;
  const [restored] = useState(() => readTimelineDraft(draftKey));
  const [clips, setClipState] = useState(() => structuredClone(restored?.clips || project.clips || []));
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
  const update = (index, key, value) => { setDirty(true); setClips(rows => rows.map((row, current) => current === index ? editTimelineClip(rows, index, { [key]: value }) : row)); };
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
  const lanes = timelineLanes(clips);
  useEffect(() => { setSeconds(value => Math.min(value, total)); }, [total]);
  const seekPointer = event => {
    const active = scrub.current;
    if (!active || busy || active.pointerId !== event.pointerId) return;
    setSeconds(Math.max(0, Math.min(active.total, (event.clientX - active.left) / active.width * active.total)));
  };
  const beginScrub = event => {
    if (busy || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation(); setPlaying(false);
    const { left, width } = surface.current.querySelector('.timeline-ruler').getBoundingClientRect();
    scrub.current = { left, width, total, pointerId: event.pointerId, node: event.currentTarget };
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
  // Dragging a clip moves it in time; dragging its edges trims it. Both keep the clip inside
  // [0, timeline] and honour the existing numeric fields, which stay authoritative for saving.
  const beginDrag = (event, index, mode) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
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
    setDrag({ index, mode, clips, x: event.clientX, width, total,
      start: Number(clip.start), duration: Number(clip.duration),
      sourceIn: Number(clip.sourceIn || 0), speed: Number(clip.speed || 1), sourceLimit: sourceLimitFor(clip, project.assets) });
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const continueDrag = event => {
    if (!drag || busy) return;
    // The timeline length is frozen at the gesture start: it is derived from the clips being
    // edited, so reading it live would rescale the px→seconds mapping under the cursor and make
    // the same pixel movement speed up as the clip grows.
    const secondsPerPixel = drag.total / drag.width;
    const delta = (event.clientX - drag.x) * secondsPerPixel;
    if (Math.abs(event.clientX - drag.x) < 2) return;
    setDirty(true);
    setClips(rows => rows.map((row, index) => {
      if (index !== drag.index) return row;
      let next = { ...row };
      if (drag.mode === 'move') {
        next = editTimelineClip(drag.clips, index, { start: Math.max(0, Math.round((drag.start + delta) * 100) / 100) });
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
    event.currentTarget.releasePointerCapture?.(event.pointerId);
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
  const exportSaved = () => {
    setError('');
    if (dirty) { setExportIntent(true); setNotice('请先保存当前编排，导出只使用已保存的修订。'); return; }
    setNotice('');
    onExport?.(baseRevision);
  };
  return <section className="timeline-editor">
    <div className="section-toolbar"><div className="section-title"><Scissors size={16} /><h2>多轨时间线</h2><span className="count">{clips.length} 个片段 · {total.toFixed(2)}s</span></div><div className="button-row"><button className="icon-button" aria-label="撤销剪辑" disabled={busy || !past.length} onClick={undo}><Undo2 size={15} /></button><button className="icon-button" aria-label="重做剪辑" disabled={busy || !future.length} onClick={redo}><Redo2 size={15} /></button><button className="button secondary" disabled={busy || selected === null} onClick={split}><Scissors size={14} />在播放头处分割</button><button className="button secondary" disabled={busy || !clips.length} onClick={exportSaved}><ExternalLink size={14} />{exportLabel}</button><button className="button primary" disabled={!dirty || busy} onClick={save}><Check size={14} />保存编排</button></div></div>
    {showPreview && <TimelinePreview project={project} clips={clips} seconds={seconds} onSeek={setSeconds} playing={playing} onPlaying={setPlaying} total={total} busy={busy} />}
    <p className="muted" role="status">{dirty ? `未保存 · ${draftStored ? '草稿已暂存' : '草稿仅保留在当前页面，请及时保存'}` : `已保存 · 修订 ${baseRevision}`}</p>
    {notice && <p className="timeline-notice" role="status">{notice}</p>}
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
    <div className="timeline-surface" ref={surface} onPointerMove={seekPointer} onPointerUp={endScrub} onPointerCancel={endScrub}>
    <div className="timeline-ruler" role="slider" aria-label="时间线播放头" aria-valuemin={0} aria-valuemax={total} aria-valuenow={seconds} aria-valuetext={`${seconds.toFixed(2)} 秒`} aria-disabled={Boolean(busy)} tabIndex={busy ? -1 : 0} onKeyDown={seekKey} onPointerDown={beginScrub}>
      {Array.from({ length: 9 }, (_, index) => <span key={index} style={{ left: `${index / 8 * 100}%` }}>{Number((total * index / 8).toFixed(2))}s</span>)}
    </div>
    <div className="timeline-tracks">{lanes.map(({ track, lane, items }) => <div key={`${track}:${lane}`} className={`timeline-track ${items.every(({ clip }) => clip.kind === 'audio') ? 'timeline-audio' : 'timeline-video'}`}><span>{items.every(({ clip }) => clip.kind === 'audio') ? '音频' : '视频'} {track + 1}{lane > 0 ? ` · ${lane + 1}` : ''}</span><div onPointerDown={event => { if (event.target === event.currentTarget) beginScrub(event); }} onPointerMove={continueDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>{items.map(({ clip, index }) => <button key={clip.id || index} disabled={busy} className={`timeline-block ${selected === index ? 'selected' : ''} ${drag?.index === index ? 'dragging' : ''}`} title={`${clip.path?.split(/[\\/]/).pop()} ${clip.start}s / ${clip.duration}s${clip.grading?.preset ? ` · ${clip.grading.preset}` : ''}（拖动移动，拖两端裁剪）`} style={{ left: `${Number(clip.start) / total * 100}%`, width: `${Number(clip.duration) / total * 100}%` }}
      onPointerDown={event => beginDrag(event, index, 'move')}
      onClick={() => { if (dragged.current) return; setSelected(index); document.getElementById(`clip-${index}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }}>
      <span className="timeline-handle timeline-handle-start" role="separator" aria-label={`裁剪片段 ${index + 1} 开头`} aria-orientation="vertical"
        onPointerDown={event => beginDrag(event, index, 'trim-start')} />
      {clip.kind === 'audio' ? <Volume2 size={12} /> : <Scissors size={12} />}<span>{clip.path?.split(/[\\/]/).pop()}<small>{Number(clip.duration.toFixed(2))}s{clip.speed && clip.speed !== 1 ? ` · ${clip.speed}×` : ''}</small></span>
      <span className="timeline-handle timeline-handle-end" role="separator" aria-label={`裁剪片段 ${index + 1} 结尾`} aria-orientation="vertical"
        onPointerDown={event => beginDrag(event, index, 'trim-end')} />
    </button>)}</div></div>)}</div>
    <div className="timeline-playhead-rail"><span className="timeline-playhead" aria-hidden="true" style={{ left: `${seconds / total * 100}%` }} onPointerDown={beginScrub} /></div>
    </div>
    <label className="timeline-add">添加项目素材<select aria-label="添加时间线素材" defaultValue="" disabled={busy} onChange={add}><option value="">选择素材…</option>{project.assets.map(asset => <option key={asset.id} value={asset.id}>{asset.name || asset.path.split(/[\\/]/).pop()} · {asset.kind}</option>)}</select></label>
    <div className="timeline-clip-list">{clips.map((clip, index) => <article key={clip.id || index} id={`clip-${index}`} className="timeline-clip-editor"><header><strong>{String(index + 1).padStart(2, '0')} · {clip.path?.split(/[\\/]/).pop()}</strong><button className="icon-button" aria-label={`删除片段 ${index + 1}`} disabled={busy} onClick={() => { setClips(rows => rows.filter((_, current) => current !== index)); setDirty(true); }}><Trash2 size={15} /></button></header><div className="timeline-fields">{[['start', '开始 / 秒', 0, 3600], ['sourceIn', '素材入点 / 秒', 0, 3600], ['duration', '保留时长 / 秒', 0.01, 3600], ['speed', '变速倍数', 0.25, 4], ['volume', '音量倍数', 0, 4], ['track', '轨道序号', 0, 100]].map(([key, label, min, max]) => <label key={key}>{label}<input type="number" aria-label={`片段 ${index + 1} ${label}`} min={min} max={max} step={key === 'track' ? 1 : 0.05} disabled={busy} value={clip[key] ?? (key === 'volume' || key === 'speed' ? 1 : 0)} onChange={event => update(index, key, Number(event.target.value))} /></label>)}</div>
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
  </section>;
}
