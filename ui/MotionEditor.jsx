import React, { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, Circle, Copy, Diamond, Eye, EyeOff, Film, ImagePlus, Layers3, LockKeyhole, Pause, Play, Plus, Redo2, Save, SkipBack, Square, Trash2, Type, Undo2, UnlockKeyhole } from 'lucide-react';
import { api, createMotionVariant, downloadUrl, readMotionComposition, restoreDesignArtifact, saveMotionComposition, statusNames } from './api';
import { createMotionComposition, createMotionLayer, motionEasings, motionLayerStyle, motionProperties, replaceMotionImage, sampleMotionLayer, validateMotionComposition } from '../src/motion-composition.mjs';
import MotionImages from './MotionImages';
import MotionTools from './MotionTools';
import { selectedChart } from './motion-layers.mjs';
import './motion-editor.css';

const drafts = new Map();
const propertyLabels = { x: 'X 位置', y: 'Y 位置', scale: '缩放', rotation: '旋转', opacity: '不透明度' };
const easingLabels = { linear: '线性', 'ease-in': '渐入', 'ease-out': '渐出', 'ease-in-out': '渐入渐出', hold: '保持' };
const aspects = { landscape: '横版', portrait: '竖版', square: '方版' };
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const rounded = value => Math.round(value * 1000) / 1000;
const snapTime = (time, fps) => Math.round(time * fps) / fps;
const id = () => `layer-${crypto.randomUUID()}`;
const isTyping = target => target?.closest('input,textarea,select,[contenteditable="true"]');
function readDraft(key) {
  try { return drafts.get(key) || JSON.parse(sessionStorage.getItem(key) || 'null'); } catch { return null; }
}
function persistDraft(key, draft) {
  if (draft) drafts.set(key, draft); else drafts.delete(key);
  try {
    if (draft) sessionStorage.setItem(key, JSON.stringify(draft)); else sessionStorage.removeItem(key);
    return true;
  } catch { return false; }
}
function Button({ icon: Icon, children, label, ...props }) {
  return <button type="button" className="button secondary" title={label} aria-label={label} {...props}>{Icon && <Icon size={14} />}{children}</button>;
}
function Numeric({ label, value, onChange, min, max, step = 1, disabled }) {
  return <label>{label}<input type="number" aria-label={label} value={rounded(value)} min={min} max={max} step={step} disabled={disabled}
    onChange={event => { if (event.target.value !== '' && Number.isFinite(event.target.valueAsNumber)) onChange(event.target.valueAsNumber); }} /></label>;
}

function propertyAt(layer, property, value, seconds) {
  if (!layer.keyframes[property]?.length) return { ...layer, [property]: value };
  const time = clamp(seconds - layer.start, 0, layer.duration);
  const frames = layer.keyframes[property].filter(frame => Math.abs(frame.time - time) > 0.0005);
  const old = layer.keyframes[property].find(frame => Math.abs(frame.time - time) <= 0.0005);
  frames.push({ time, value, easing: old?.easing || 'linear' });
  return { ...layer, keyframes: { ...layer.keyframes, [property]: frames.sort((a, b) => a.time - b.time) } };
}

export default function MotionEditor({ project, artifactId, onSelectArtifact, onSaved, onBusy, onSource, onEditVideo, notify }) {
  const artifact = project.artifacts?.find(item => item.id === artifactId);
  const draftKey = `eac:motion-draft:${project.id}:${artifactId || 'new'}`;
  const [composition, setComposition] = useState(null);
  const [name, setName] = useState('motion.html');
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [draftStored, setDraftStored] = useState(true);
  const [selectedId, setSelectedId] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [property, setProperty] = useState('opacity');
  const [past, setPast] = useState([]);
  const [future, setFuture] = useState([]);
  const [job, setJob] = useState(null);
  const [jobError, setJobError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [showImages, setShowImages] = useState(false);
  const [tool, setTool] = useState('');
  const [scale, setScale] = useState(0.5);
  const preview = useRef(null), imageInput = useRef(null), gesture = useRef(null);
  const current = useRef(null), baseline = useRef(null), baselineName = useRef(''), draft = useRef(null), generation = useRef(0), locked = useRef(true);
  current.current = composition;
  const selected = composition?.layers.find(layer => layer.id === selectedId);
  const values = selected ? sampleMotionLayer(selected, seconds) : null;
  const dirty = Boolean(composition && (JSON.stringify(composition) !== baseline.current || name !== baselineName.current));
  const editable = !loading && !saving && Boolean(composition);
  const savedCurrent = editable && !importing && !dirty && revision > 0 && revision === artifact?.revision;
  const activeJob = job && ['queued', 'running'].includes(job.status);

  useEffect(() => {
    const version = ++generation.current;
    const controller = new AbortController();
    locked.current = true; gesture.current = null;
    setLoading(true); setSaving(false); setImporting(false); setPlaying(false); setError(''); setComposition(null); setPast([]); setFuture([]); setSeconds(0); setSelectedId('');
    const load = async () => {
      try {
        const result = artifactId ? await readMotionComposition(project.id, artifactId, artifact?.revision, controller.signal) : null;
        if (version !== generation.current) return;
        const savedDraft = readDraft(draftKey);
        const base = result?.composition || createMotionComposition();
        const restored = savedDraft ? validateMotionComposition(savedDraft.composition) : null;
        let nextName = 'motion.html';
        for (let suffix = 2; project.artifacts?.some(item => item.name === nextName); suffix++) nextName = `motion-${suffix}.html`;
        baseline.current = savedDraft && savedDraft.revision !== (result?.revision || 0) ? null : JSON.stringify(base);
        baselineName.current = result?.name || nextName;
        setComposition(restored || base); setName(savedDraft?.name || result?.name || nextName);
        setRevision(savedDraft?.revision ?? result?.revision ?? 0);
        draft.current = savedDraft ? { key: draftKey, value: savedDraft } : null;
        setSelectedId((restored || base).layers.at(-1)?.id || '');
        locked.current = false;
      } catch (failure) { if (version === generation.current && !controller.signal.aborted) setError(failure.message); }
      finally { if (version === generation.current) setLoading(false); }
    };
    load();
    return () => {
      ++generation.current; controller.abort(); gesture.current = null; locked.current = true;
      if (draft.current) persistDraft(draft.current.key, draft.current.value);
      draft.current = null;
    };
  }, [project.id, artifactId]);

  useEffect(() => {
    if (!composition || loading) return;
    const value = dirty ? { composition, name, revision } : null;
    draft.current = value ? { key: draftKey, value } : null;
    if (value) drafts.set(draftKey, value); else persistDraft(draftKey, null);
    const timer = setTimeout(() => setDraftStored(persistDraft(draftKey, value)), 250);
    return () => clearTimeout(timer);
  }, [composition, name, revision, loading, dirty, draftKey]);
  useEffect(() => {
    const persist = () => { if (draft.current) persistDraft(draft.current.key, draft.current.value); };
    const unload = event => { if (draft.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('pagehide', persist); window.addEventListener('beforeunload', unload);
    return () => { window.removeEventListener('pagehide', persist); window.removeEventListener('beforeunload', unload); };
  }, []);
  useEffect(() => {
    if (!preview.current || !composition) return;
    const resize = () => setScale(Math.min((preview.current.clientWidth - 36) / composition.width, (preview.current.clientHeight - 36) / composition.height, 1));
    const observer = new ResizeObserver(resize);
    observer.observe(preview.current); resize();
    return () => observer.disconnect();
  }, [composition?.width, composition?.height, loading]);
  useEffect(() => {
    if (!playing || !composition) return;
    const started = performance.now(), initial = seconds >= composition.duration ? 0 : seconds;
    let frame;
    const tick = now => {
      if (document.hidden) { setPlaying(false); return; }
      const time = initial + (now - started) / 1000;
      setSeconds(Math.min(time, composition.duration));
      if (time < composition.duration) frame = requestAnimationFrame(tick); else setPlaying(false);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, composition?.duration]);
  useEffect(() => {
    if (!activeJob || jobError) return;
    let active = true;
    const timer = setTimeout(async () => {
      try { const result = await api(`/jobs/${job.id}`); if (active) setJob(result); }
      catch (failure) { if (active) setJobError(failure.message); }
    }, 1000);
    return () => { active = false; clearTimeout(timer); };
  }, [job, jobError]);

  const apply = (next, remember = true) => {
    if (locked.current) return;
    try {
      const valid = validateMotionComposition(next);
      const previous = current.current;
      if (remember) { setPast(items => [...items.slice(-49), previous]); setFuture([]); }
      current.current = valid; setComposition(valid);
      draft.current = { key: draftKey, value: { composition: valid, name, revision } };
      drafts.set(draftKey, draft.current.value);
      return true;
    } catch (failure) { notify(failure.message, 'error'); }
  };
  const changeLayer = (layer, remember = true) => apply({ ...current.current, layers: current.current.layers.map(item => item.id === layer.id ? layer : item) }, remember);
  const applyLayers = (doc, layer) => {
    if (!layer || !apply(doc)) return;
    setSelectedId(layer.id); setSeconds(layer.start); setPlaying(false); setTool('');
  };
  const useImageCandidate = (candidate, layerId) => {
    if (locked.current) { notify('正在读取或保存动效，请完成后再采纳图片', 'error'); return false; }
    try {
      const doc = current.current;
      if (layerId) return apply(replaceMotionImage(doc, layerId, candidate.src));
      const fit = Math.min(doc.width * 0.7 / candidate.width, doc.height * 0.7 / candidate.height, 1);
      const width = candidate.width * fit, height = candidate.height * fit;
      const layer = { ...createMotionLayer('image', doc, id()), src: candidate.src, name: '生成图片', width, height, x: (doc.width - width) / 2, y: (doc.height - height) / 2 };
      const changed = apply({ ...doc, layers: [...doc.layers, layer] });
      if (changed) { setSelectedId(layer.id); setPlaying(false); }
      return changed;
    } catch (failure) { notify(failure.message, 'error'); return false; }
  };
  const updateProperty = (key, value) => changeLayer(propertyAt(selected, key, value, snapTime(seconds, composition.fps)));
  const undo = () => {
    if (locked.current || !past.length) return;
    const previous = current.current;
    setFuture(items => [previous, ...items]);
    apply(past.at(-1), false); setPast(items => items.slice(0, -1)); setPlaying(false);
  };
  const redo = () => {
    if (locked.current || !future.length) return;
    const previous = current.current;
    setPast(items => [...items, previous]);
    apply(future[0], false); setFuture(items => items.slice(1)); setPlaying(false);
  };
  const removeLayer = () => {
    if (!selected || selected.locked) return;
    apply({ ...composition, layers: composition.layers.filter(layer => layer.id !== selected.id) }); setSelectedId('');
  };
  const add = type => {
    if (locked.current) return;
    const layer = createMotionLayer(type, composition, id());
    apply({ ...composition, layers: [...composition.layers, layer] }); setSelectedId(layer.id); setPlaying(false);
  };
  const duplicate = () => {
    if (!selected || selected.locked) return;
    const layer = { ...structuredClone(selected), id: id(), name: `${selected.name.slice(0, 95)} 副本`, x: selected.x + 20, y: selected.y + 20 };
    apply({ ...composition, layers: [...composition.layers, layer] }); setSelectedId(layer.id);
  };
  const moveLayer = direction => {
    const layers = [...composition.layers], index = layers.findIndex(layer => layer.id === selectedId), target = index + direction;
    if (target < 0 || target >= layers.length) return;
    [layers[index], layers[target]] = [layers[target], layers[index]]; apply({ ...composition, layers });
  };
  useEffect(() => {
    const key = event => {
      if (tool || isTyping(event.target) || !event.target?.closest('.me-shell') || !editable) return;
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo(); }
      else if (modifier && event.key.toLowerCase() === 'd') { event.preventDefault(); duplicate(); }
      else if (event.code === 'Space' && !event.target.closest('button,a')) { event.preventDefault(); setPlaying(value => !value); }
      else if (['Delete', 'Backspace'].includes(event.key)) { event.preventDefault(); removeLayer(); }
      else if (selected && !selected.locked && event.key.startsWith('Arrow')) {
        event.preventDefault(); const amount = event.shiftKey ? 10 : 1;
        if (['ArrowLeft', 'ArrowRight'].includes(event.key)) updateProperty('x', values.x + (event.key === 'ArrowLeft' ? -amount : amount));
        else updateProperty('y', values.y + (event.key === 'ArrowUp' ? -amount : amount));
      }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  });

  const startGesture = (event, type, layer, frameIndex) => {
    if (locked.current || layer.locked || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation(); setPlaying(false); setSelectedId(layer.id);
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { type, layer, frameIndex, x: event.clientX, y: event.clientY, composition: current.current, seconds: snapTime(seconds, composition.fps) };
  };
  const moveGesture = event => {
    const drag = gesture.current;
    if (!drag || locked.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    if (!drag.moved && event.clientX === drag.x && event.clientY === drag.y) return;
    if (!drag.moved) { setPast(items => [...items.slice(-49), drag.composition]); setFuture([]); drag.moved = true; }
    const dx = (event.clientX - drag.x) / scale, dy = (event.clientY - drag.y) / scale;
    let layer = drag.layer;
    if (drag.type === 'move') {
      const initial = sampleMotionLayer(layer, drag.seconds);
      layer = propertyAt(propertyAt(layer, 'x', rounded(initial.x + dx), drag.seconds), 'y', rounded(initial.y + dy), drag.seconds);
    } else if (drag.type === 'resize') {
      const initial = sampleMotionLayer(layer, drag.seconds), radians = initial.rotation * Math.PI / 180;
      const cos = Math.cos(radians), sin = Math.sin(radians);
      const width = Math.max(1, rounded(layer.width + (cos * dx + sin * dy) / initial.scale));
      const height = Math.max(1, rounded(layer.height + (-sin * dx + cos * dy) / initial.scale));
      const dw = (width - layer.width) / 2, dh = (height - layer.height) / 2;
      layer = propertyAt(propertyAt({ ...layer, width, height }, 'x', initial.x + initial.scale * (cos * dw - sin * dh) - dw, drag.seconds),
        'y', initial.y + initial.scale * (sin * dw + cos * dh) - dh, drag.seconds);
    }
    else if (drag.type === 'timing') layer = { ...layer, start: clamp(snapTime(layer.start + (event.clientX - drag.x) / 80, composition.fps), 0, composition.duration - layer.duration) };
    else if (drag.type === 'keyframe') {
      const frames = layer.keyframes[property].map((frame, index) => index === drag.frameIndex ? { ...frame,
        time: clamp(snapTime(frame.time + (event.clientX - drag.x) / 80, composition.fps), 0, layer.duration) } : frame);
      frames.sort((a, b) => a.time - b.time);
      if (frames.some((frame, index) => index && Math.abs(frame.time - frames[index - 1].time) < 0.0005)) return;
      layer = { ...layer, keyframes: { ...layer.keyframes, [property]: frames } };
    }
    changeLayer(layer, false);
  };
  const endGesture = event => { gesture.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); };
  const dragProps = { onPointerMove: moveGesture, onPointerUp: endGesture, onPointerCancel: endGesture, onLostPointerCapture: () => { gesture.current = null; } };
  const toggleKeyframe = () => {
    const time = clamp(snapTime(seconds, composition.fps) - selected.start, 0, selected.duration);
    const frames = selected.keyframes[property] || [];
    const exists = frames.some(frame => Math.abs(frame.time - time) < 0.0005);
    changeLayer({ ...selected, keyframes: { ...selected.keyframes, [property]: exists ? frames.filter(frame => Math.abs(frame.time - time) >= 0.0005)
      : [...frames, { time, value: values[property], easing: 'ease-in-out' }].sort((a, b) => a.time - b.time) } });
  };
  const preset = kind => {
    const end = Math.min(0.7, selected.duration);
    const key = kind === 'fade' ? 'opacity' : kind === 'slide' ? 'y' : 'scale';
    const target = selected[key];
    changeLayer({ ...selected, keyframes: { ...selected.keyframes, [key]: [{ time: 0, value: kind === 'slide' ? target + 80 : kind === 'pop' ? 0.7 : 0, easing: 'ease-out' }, { time: end, value: target, easing: 'linear' }] } });
    setProperty(key); setSeconds(selected.start); setPlaying(false);
  };
  const timing = (key, value) => {
    const layer = { ...selected, [key]: snapTime(value, composition.fps) };
    if (key === 'duration' && Object.values(layer.keyframes).some(frames => frames.some(frame => frame.time > layer.duration))) {
      notify('请先移动或删除超出新时长的关键帧，再缩短图层。', 'error'); return;
    }
    changeLayer(layer);
  };
  const importImage = async event => {
    const file = event.target.files?.[0]; event.target.value = '';
    if (!file || locked.current) return;
    const version = generation.current; setImporting(true);
    try {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 3 * 1024 * 1024) throw new Error('请选择不超过 3 MB 的 PNG、JPEG 或 WebP 图片');
      const bitmap = await createImageBitmap(file);
      const size = { width: bitmap.width, height: bitmap.height }; bitmap.close();
      const src = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('图片读取失败')); reader.readAsDataURL(file); });
      if (version !== generation.current || locked.current) return;
      const doc = current.current, fit = Math.min(doc.width * 0.7 / size.width, doc.height * 0.7 / size.height, 1);
      const width = Math.max(1, size.width * fit), height = Math.max(1, size.height * fit);
      const layer = { ...createMotionLayer('image', doc, id()), src, name: file.name.slice(0, 100), width, height, x: (doc.width - width) / 2, y: (doc.height - height) / 2 };
      apply({ ...doc, layers: [...doc.layers, layer] }); setSelectedId(layer.id);
    } catch (failure) { notify(failure.message, 'error'); }
    finally { if (version === generation.current) setImporting(false); }
  };
  const withSaveLock = async operation => {
    if (locked.current || importing) return;
    const version = generation.current;
    locked.current = true; gesture.current = null; setPlaying(false); setSaving(true); onBusy(true);
    try { return await operation(version); }
    catch (failure) { if (version === generation.current) notify(failure.message, 'error'); }
    finally { if (version === generation.current) { locked.current = false; setSaving(false); } onBusy(false); }
  };
  const acceptBaseline = (saved, snapshot) => {
    persistDraft(draftKey, null); draft.current = null;
    baseline.current = JSON.stringify(snapshot); baselineName.current = saved.name;
    setName(saved.name); setRevision(saved.revision);
  };
  const save = ({ aspect, component } = {}) => {
    if (aspect && !savedCurrent) return;
    const filename = component?.name ?? (aspect ? `${artifact.name.replace(/\.html$/i, '')}-${aspect}.html` : name.trim());
    if (!filename) return;
    if (project.artifacts?.some(item => (component || item.id !== artifactId) && item.name === filename)) { notify('同名文件已存在，请使用其他文件名。', 'error'); return; }
    return withSaveLock(async version => {
      const snapshot = component?.composition ?? current.current;
      const saved = aspect
        ? await createMotionVariant(project.id, { artifactId, revision, aspect, name: filename })
        : await saveMotionComposition(project.id, { name: filename, composition: snapshot, revision: !component && artifact?.name === filename ? revision : 0 });
      if (version !== generation.current) return;
      if (aspect) notify(`已从 v${revision} 创建${aspects[aspect]}独立版本 ${saved.name}`);
      else if (component) notify(`已将 ${snapshot.layers.length} 个图层存为组件 ${saved.name}`);
      else {
        acceptBaseline(saved, snapshot);
        notify(`已保存 ${saved.name} · v${saved.revision}`);
      }
      await onSaved(saved, { select: !component });
      return saved;
    });
  };
  const restore = historyRevision => {
    if (!savedCurrent || historyRevision < 1 || historyRevision >= revision) return;
    return withSaveLock(async request => {
      const saved = await restoreDesignArtifact({ projectId: project.id, artifactId, revision, historyRevision });
      if (request !== generation.current) return;
      await onSaved(saved);
      try {
        const result = await readMotionComposition(project.id, artifactId, saved.revision);
        if (request !== generation.current) return;
        acceptBaseline(saved, result.composition);
        setComposition(result.composition); setPast([]); setFuture([]); setSeconds(0);
        setSelectedId(result.composition.layers.at(-1)?.id || '');
        notify(`已将 v${historyRevision} 恢复为新版本 v${saved.revision}`);
      } catch (failure) {
        if (request === generation.current) setError(`已恢复为 v${saved.revision}，读取动效失败。${failure.message}`);
      }
    });
  };
  const exportVideo = async () => {
    if (dirty || !artifact || activeJob || locked.current || exporting) return;
    setExporting(true); setJobError('');
    try { setJob(await api('/jobs', { method: 'POST', body: { projectId: project.id, type: 'render-motion', params: { artifactId, revision } } })); }
    catch (failure) { notify(failure.message, 'error'); }
    finally { setExporting(false); }
  };

  return <section className="me-shell" aria-label="动效编辑器" aria-busy={loading || saving}>
    <aside className="me-files">
      <strong><Film size={15} />动效合成</strong>
      <select aria-label="选择动效文件" value={artifactId || ''} disabled={saving} onChange={event => onSelectArtifact(event.target.value)}>
        <option value="">新建合成</option>{project.artifacts?.filter(item => item.kind === 'html').map(item => <option key={item.id} value={item.id}>{item.name} · v{item.revision}</option>)}
      </select>
      <Button icon={Plus} disabled={saving} onClick={() => onSelectArtifact('')}>新建合成</Button>
      {artifact && <Button disabled={saving} onClick={onSource}>源码编辑</Button>}
    </aside>
    {loading && !composition ? <div className="me-loading" role="status">正在读取动效合成…</div> : error ? <div className="me-loading" role="alert"><p>{error}</p><Button onClick={onSource}>打开源码编辑</Button><Button onClick={() => onSelectArtifact('')}>新建独立合成</Button></div> : composition && <>
      <header className="me-toolbar">
        <input aria-label="动效文件名" value={name} disabled={!editable} onChange={event => setName(event.target.value)} />
        <span className="muted" role="status">{revision ? `v${revision}` : '未保存'}{dirty ? draftStored ? ' · 草稿已暂存' : ' · 草稿仅保留在本页，请及时保存' : ''}</span>
        <Button icon={Undo2} label="撤销" disabled={!editable || !past.length} onClick={undo} /><Button icon={Redo2} label="重做" disabled={!editable || !future.length} onClick={redo} />
        <Button icon={Save} disabled={!editable || importing || !dirty && Boolean(artifact)} onClick={() => save()}>{saving ? '正在保存…' : artifact && name.trim() !== artifact.name ? '另存动效' : '保存动效'}</Button>
        <Button icon={Film} disabled={!editable || dirty || !artifact || Boolean(activeJob) || exporting} onClick={exportVideo}>{exporting ? '提交中…' : '导出 MP4'}</Button>
        <Button icon={ImagePlus} aria-expanded={showImages} onClick={() => setShowImages(value => !value)}>图像候选</Button>
        {['组件', '图表', '标注', 'HTML 图层'].map(label => <Button key={label} disabled={!editable || importing} onClick={() => { setPlaying(false); setTool(label); }}>{label}</Button>)}
        {artifact && <a className="button secondary" href={`${artifact.downloadUrl}?revision=${revision}`} download>下载 HTML</a>}
      </header>
      {showImages && <MotionImages key={draftKey} projectId={project.id} selected={selected} editable={editable} onUse={useImageCandidate} notify={notify} />}
      {tool && <MotionTools tool={tool} project={project} artifact={artifact} composition={composition} selected={selected}
        canExport={savedCurrent} saving={saving} onSave={component => save({ component })} onBusy={onBusy} onApply={applyLayers} onClose={() => setTool('')} />}
      <div className="me-body">
        <aside className="me-layers" aria-label="图层面板">
          <h3><Layers3 size={14} />图层<span>{composition.layers.length}</span></h3>
          <div className="me-add"><Button icon={Type} label="添加文字" disabled={!editable} onClick={() => add('text')} /><Button icon={Square} label="添加矩形" disabled={!editable} onClick={() => add('rect')} /><Button icon={Circle} label="添加椭圆" disabled={!editable} onClick={() => add('ellipse')} /><Button icon={ImagePlus} label="导入图片" disabled={!editable || importing} onClick={() => imageInput.current.click()} /><input ref={imageInput} type="file" accept="image/png,image/jpeg,image/webp" aria-label="图片文件" hidden onChange={importImage} /></div>
          <ul>{composition.layers.slice().reverse().map(layer => <li key={layer.id} className={selectedId === layer.id ? 'selected' : ''}>
            <button className="me-layer-name" aria-pressed={selectedId === layer.id} onClick={() => setSelectedId(layer.id)}>{layer.type === 'text' ? <Type size={13} /> : <Square size={13} />}<span>{layer.name}</span></button>
            <button aria-label={`${layer.visible ? '隐藏' : '显示'} ${layer.name}`} disabled={!editable || layer.locked} onClick={() => changeLayer({ ...layer, visible: !layer.visible })}>{layer.visible ? <Eye size={13} /> : <EyeOff size={13} />}</button>
            <button aria-label={`${layer.locked ? '解锁' : '锁定'} ${layer.name}`} disabled={!editable} onClick={() => changeLayer({ ...layer, locked: !layer.locked })}>{layer.locked ? <LockKeyhole size={13} /> : <UnlockKeyhole size={13} />}</button>
          </li>)}</ul>
          {!composition.layers.length && <p className="muted me-hint">添加文字、图形或图片，开始搭建画面。</p>}
          <div className="me-layer-actions"><Button icon={ArrowUp} label="图层上移" disabled={!editable || !selected || selected.locked} onClick={() => moveLayer(1)} /><Button icon={ArrowDown} label="图层下移" disabled={!editable || !selected || selected.locked} onClick={() => moveLayer(-1)} /><Button icon={Copy} label="复制图层" disabled={!editable || !selected || selected.locked} onClick={duplicate} /><Button icon={Trash2} label="删除图层" disabled={!editable || !selected || selected.locked} onClick={removeLayer} /></div>
        </aside>
        <div className="me-preview" ref={preview} aria-label="动效画面">
          <div className="me-stage-fit" style={{ width: composition.width * scale, height: composition.height * scale }}>
            <div className="me-stage" data-time={seconds} style={{ width: composition.width, height: composition.height, transform: `scale(${scale})`, background: composition.background }} onClick={event => { if (event.target === event.currentTarget) setSelectedId(''); }}>
              {composition.layers.map(layer => <div key={layer.id} role="button" tabIndex={layer.visible ? 0 : -1} aria-label={`选择图层 ${layer.name}`} aria-pressed={selectedId === layer.id}
                data-layer-id={layer.id} className={`me-object ${selectedId === layer.id ? 'selected' : ''}`} style={{ ...motionLayerStyle(layer, seconds), cursor: layer.locked ? 'default' : 'move' }}
                onClick={event => { event.stopPropagation(); setSelectedId(layer.id); }} onKeyDown={event => { if (event.key === 'Enter') setSelectedId(layer.id); }}
                onPointerDown={event => startGesture(event, 'move', layer)} {...dragProps}>
                {layer.type === 'image' ? <img src={layer.src} alt={layer.name} draggable={false} /> : layer.type === 'text' ? layer.text : null}
                {selectedId === layer.id && !layer.locked && !playing && <button className="me-resize" aria-label="调整图层大小" disabled={!editable} onPointerDown={event => startGesture(event, 'resize', layer)} {...dragProps} />}
              </div>)}
            </div>
          </div>
          <small className="me-preview-meta">{composition.width} × {composition.height} · {composition.fps} fps · {Math.round(scale * 100)}%</small>
        </div>
        <aside className="me-inspector" aria-label="动效属性">
          <h3>{selected ? '图层属性' : '合成设置'}</h3>
          {selected ? <>
            <fieldset disabled={!editable || selected.locked}>
              <label>图层名称<input value={selected.name} maxLength={100} onChange={event => changeLayer({ ...selected, name: event.target.value })} /></label>
              {selectedChart(composition, selected.id) && <Button onClick={() => { setPlaying(false); setTool('编辑图表'); }}>编辑图表数据</Button>}
              {selected.type === 'text' && <><label>文字内容<textarea aria-label="动效文字" rows={3} value={selected.text} onChange={event => changeLayer({ ...selected, text: event.target.value })} /></label><div className="me-field-grid"><Numeric label="字号" value={selected.fontSize} min={6} max={800} onChange={value => changeLayer({ ...selected, fontSize: value })} /><label>字重<select value={selected.fontWeight} onChange={event => changeLayer({ ...selected, fontWeight: Number(event.target.value) })}>{[400, 500, 600, 700, 800].map(weight => <option key={weight}>{weight}</option>)}</select></label></div><label>字体<select value={selected.fontFamily} onChange={event => changeLayer({ ...selected, fontFamily: event.target.value })}><option value="sans-serif">无衬线</option><option value="serif">衬线</option><option value="monospace">等宽</option></select></label><label>文字对齐<select value={selected.textAlign} onChange={event => changeLayer({ ...selected, textAlign: event.target.value })}><option value="left">居左</option><option value="center">居中</option><option value="right">居右</option></select></label></>}
              <label>颜色<input type="color" aria-label="图层颜色" value={selected.fill} onChange={event => changeLayer({ ...selected, fill: event.target.value })} /></label>
              <div className="me-field-grid">{motionProperties.map(key => <Numeric key={key} label={propertyLabels[key]} value={values[key]} step={key === 'scale' || key === 'opacity' ? 0.05 : 1} onChange={value => updateProperty(key, value)} />)}<Numeric label="宽度" value={selected.width} min={1} max={16000} onChange={value => changeLayer({ ...selected, width: value })} /><Numeric label="高度" value={selected.height} min={1} max={16000} onChange={value => changeLayer({ ...selected, height: value })} /><Numeric label="圆角" value={selected.rounding} min={0} max={800} onChange={value => changeLayer({ ...selected, rounding: value })} /><Numeric label="起点（秒）" value={selected.start} min={0} max={composition.duration - selected.duration} step={1 / composition.fps} onChange={value => timing('start', value)} /><Numeric label="时长（秒）" value={selected.duration} min={1 / composition.fps} max={composition.duration - selected.start} step={1 / composition.fps} onChange={value => timing('duration', value)} /></div>
              <h3>入场动画</h3><div className="me-presets"><Button onClick={() => preset('fade')}>淡入</Button><Button onClick={() => preset('slide')}>上移</Button><Button onClick={() => preset('pop')}>缩放</Button></div>
              <h3>关键帧</h3><label>动画属性<select aria-label="动画属性" value={property} onChange={event => setProperty(event.target.value)}>{motionProperties.map(key => <option value={key} key={key}>{propertyLabels[key]}</option>)}</select></label>
              <Button icon={Diamond} onClick={toggleKeyframe}>切换当前关键帧</Button>
              <p className="me-hint muted">已有动画的属性修改会写入当前帧；关键帧时间相对图层起点。段落缓动使用前一帧设置。</p>
              {(selected.keyframes[property] || []).map((frame, index) => <div className="me-keyframe" key={`${property}-${index}`}>
                <button aria-label={`跳到关键帧 ${index + 1}`} onClick={() => { setPlaying(false); setSeconds(selected.start + frame.time); }}><Diamond size={11} />{rounded(frame.time)}s</button>
                <select aria-label={`关键帧 ${index + 1} 缓动`} value={frame.easing} onChange={event => changeLayer({ ...selected, keyframes: { ...selected.keyframes, [property]: selected.keyframes[property].map((item, at) => at === index ? { ...item, easing: event.target.value } : item) } })}>{motionEasings.map(easing => <option key={easing} value={easing}>{easingLabels[easing]}</option>)}</select>
                <button aria-label={`删除关键帧 ${index + 1}`} onClick={() => changeLayer({ ...selected, keyframes: { ...selected.keyframes, [property]: selected.keyframes[property].filter((_, at) => at !== index) } })}><Trash2 size={12} /></button>
              </div>)}
            </fieldset>
            <Button onClick={() => setSelectedId('')}>合成设置</Button>
          </> : <fieldset disabled={!editable}>
            <label>画幅<select aria-label="画幅预设" value="" onChange={event => { const [width, height] = event.target.value.split('x').map(Number); apply({ ...composition, width, height }); }}><option value="" disabled>选择画幅</option><option value="1280x720">横屏 16:9</option><option value="720x1280">竖屏 9:16</option><option value="1080x1080">方形 1:1</option></select></label>
            {artifact && <>
              <h3>创建独立画幅版本</h3>
              <div className="me-presets" role="group" aria-label="创建画幅版本">
                {Object.entries(aspects).map(([aspect, label]) => <Button key={aspect} disabled={!savedCurrent} onClick={() => save({ aspect })}>{label}</Button>)}
              </div>
              <p className="me-hint muted">{dirty ? '请先保存当前草稿。' : revision !== artifact.revision ? '文件已更新，请重新打开。' : `从 v${revision} 创建新文件，保留原画幅。`}</p>
            </>}
            <div className="me-field-grid"><Numeric label="画布宽度" value={composition.width} min={160} max={3840} onChange={value => apply({ ...composition, width: value })} /><Numeric label="画布高度" value={composition.height} min={160} max={3840} onChange={value => apply({ ...composition, height: value })} /><Numeric label="合成时长" value={composition.duration} min={1 / composition.fps} max={120} step={1 / composition.fps} onChange={value => { apply({ ...composition, duration: value }); setSeconds(time => Math.min(time, value)); }} /><Numeric label="帧率" value={composition.fps} min={1} max={60} onChange={value => apply({ ...composition, fps: value })} /></div>
            <label>画布背景<input type="color" aria-label="画布背景" value={composition.background} onChange={event => apply({ ...composition, background: event.target.value })} /></label>
            <p className="me-hint muted">画布坐标使用像素，旋转使用角度。保存保留旧版本，导出使用选定的已保存版本。</p>
          </fieldset>}
          {artifact && <label className="me-history">版本历史<select aria-label="恢复动效版本" value="" disabled={!savedCurrent || revision < 2} onChange={event => restore(Number(event.target.value))}>
            <option value="" disabled>{dirty ? '请先保存草稿' : '恢复为新版本'}</option>
            {artifact.revisions?.filter(item => item.revision < revision).reverse().map(item => <option key={item.revision} value={item.revision}>v{item.revision}</option>)}
          </select></label>}
        </aside>
      </div>
      <div className="me-transport">
        <Button icon={SkipBack} label="回到开头" onClick={() => { setPlaying(false); setSeconds(0); }} /><Button icon={playing ? Pause : Play} label={playing ? '暂停动效' : '播放动效'} onClick={() => setPlaying(value => !value)} />
        <output>{seconds.toFixed(2)} / {composition.duration.toFixed(2)} s</output>
        <input type="range" aria-label="播放位置" min={0} max={composition.duration} step={1 / composition.fps} value={seconds} onChange={event => { setPlaying(false); setSeconds(Number(event.target.value)); }} />
        <small className="muted">空格播放 · 方向键移动 · Ctrl/⌘ Z 撤销</small>
      </div>
      <div className="me-timeline" aria-label="动效时间线"><div style={{ minWidth: 180 + composition.duration * 80 }}>
        <div className="me-timeline-row me-ruler"><span>时间 / 秒</span><div onPointerDown={event => { const box = event.currentTarget.getBoundingClientRect(); setPlaying(false); setSeconds(clamp(snapTime((event.clientX - box.left) / 80, composition.fps), 0, composition.duration)); }} style={{ width: composition.duration * 80 }}>{Array.from({ length: Math.floor(composition.duration) + 1 }, (_, index) => <small key={index} style={{ left: index * 80 }}>{index}</small>)}</div></div>
        {composition.layers.slice().reverse().map(layer => <div className={`me-timeline-row ${selectedId === layer.id ? 'selected' : ''}`} key={layer.id}>
          <button onClick={() => setSelectedId(layer.id)}>{layer.name}</button><div className="me-track" style={{ width: composition.duration * 80 }}>
            <button className="me-clip" aria-label={`移动时间线图层 ${layer.name}`} style={{ left: layer.start * 80, width: layer.duration * 80 }} disabled={!editable || layer.locked} onPointerDown={event => startGesture(event, 'timing', layer)} {...dragProps}>{layer.name}</button>
            {(selectedId === layer.id ? layer.keyframes[property] || [] : []).map((frame, index) => <button key={index} className="me-diamond" aria-label={`拖动关键帧 ${index + 1}`} style={{ left: (layer.start + frame.time) * 80 }} disabled={!editable || layer.locked} onClick={() => { setPlaying(false); setSeconds(layer.start + frame.time); }} onPointerDown={event => startGesture(event, 'keyframe', layer, index)} {...dragProps}><Diamond size={12} fill="currentColor" /></button>)}
            <i className="me-playhead" style={{ left: Math.min(seconds, composition.duration) * 80 }} />
          </div>
        </div>)}
        {!composition.layers.length && <p className="me-hint muted">图层会按自己的起点与时长出现在这里。拖动片段调整起点，拖动菱形调整关键帧。</p>}
      </div></div>
      {job && <div className="me-job" role="status"><Check size={14} /><span>导出 v{job.params?.revision} · {statusNames[job.status]} {Math.round((job.progress || 0) * 100)}%{job.error && ` · ${job.error}`}</span>{activeJob && <Button onClick={async () => { try { setJob(await api(`/jobs/${job.id}/cancel`, { method: 'POST' })); } catch (failure) { notify(failure.message, 'error'); } }}>取消导出</Button>}{job.result?.path && <a className="button primary" href={downloadUrl(job.result.path)} download>下载 MP4</a>}{job.status === 'completed' && job.result?.path && onEditVideo && <Button icon={Film} onClick={() => onEditVideo(job.result.path)}>在视频时间线中剪辑</Button>}{job.result?.qa && <span>技术质检{job.result.qa.ok ? '通过' : '未通过'} · 仍需人工审片</span>}{jobError && <><span role="alert">读取进度失败：{jobError}</span><Button onClick={() => { setJobError(''); setJob({ ...job }); }}>重新读取</Button></>}</div>}
    </>}
  </section>;
}
