import React, { useState } from 'react';
import { composeTimeline, editTimelineRange } from './timeline-composition.mjs';
import { pipCorners } from '../src/clip-pip.mjs';

const cornerNames = { 'top-left': '左上', 'top-right': '右上', 'bottom-left': '左下', 'bottom-right': '右下' };
const assetName = item => item.name || item.path?.split(/[\\/]/).pop() || item.id;
const available = item => item?.kind === 'image' ? 4 : item?.duration;
const round = seconds => Math.round(seconds * 1000) / 1000;

function InsetFields({ value, onChange, prefix = '画中画' }) {
  return <div className="video-creation-grid">
    <label>位置<select aria-label={`${prefix}位置`} value={value.corner} onChange={event => onChange({ ...value, corner: event.target.value })}>
      {pipCorners.map(key => <option key={key} value={key}>{cornerNames[key]}</option>)}
    </select></label>
    {[['width', '宽度', 15, 60], ['margin', '边距', 0, 15]].map(([key, label, min, max]) => <label key={key}>{label} · {Math.round(value[key] * 100)}%
      <input aria-label={`${prefix}${label}百分比`} type="range" min={min} max={max} value={Math.round(value[key] * 100)}
        onChange={event => onChange({ ...value, [key]: Number(event.target.value) / 100 })} />
    </label>)}
  </div>;
}

export function ClipInset({ clip, index, busy, onChange }) {
  if (!clip.pip) return null;
  return <fieldset className="video-clip-inset" disabled={busy}>
    <legend>画中画</legend>
    <InsetFields value={clip.pip} prefix={`片段 ${index + 1} 画中画`} onChange={onChange} />
    <button type="button" className="button secondary" onClick={() => onChange(null)}>恢复全屏画面</button>
  </fieldset>;
}

export default function TimelineComposition({ clips, assets, range, onRange, seconds, selected, onSelect, busy, onApply }) {
  const hasVisual = clips.some(clip => clip.kind !== 'audio');
  const [mode, setMode] = useState(hasVisual ? 'isolate' : 'pip');
  const [track, setTrack] = useState(0);
  const [baseId, setBaseId] = useState(''), [assetId, setAssetId] = useState('');
  const [sourceIn, setSourceIn] = useState(0), [volume, setVolume] = useState(0);
  const [sound, setSound] = useState(false);
  const [pip, setPip] = useState({ version: 1, corner: 'bottom-right', width: 0.28, margin: 0.04 });
  const [message, setMessage] = useState(''), [error, setError] = useState('');
  const overlay = mode === 'pip' || mode === 'overlay';
  const needsSource = overlay || mode === 'replace';
  const tracks = [...new Set(clips.map(clip => Number(clip.track || 0)))].sort((a, b) => a - b);
  const target = clips[selected];
  const targetTrack = tracks.includes(track) ? track : tracks[0];
  const base = !hasVisual && overlay ? assets.find(item => item.id === baseId) : null;
  const asset = assets.find(item => item.id === assetId);
  const changeRange = patch => onRange({ start: range.start, end: range.end, ...patch });
  const selectClip = index => {
    const clip = clips[index];
    onSelect(index);
    changeRange({ start: clip.start, end: clip.start + clip.duration });
  };
  const chooseSource = id => {
    setAssetId(id); setSourceIn(0);
    const item = assets.find(entry => entry.id === id);
    if (!item || !overlay || range.end > range.start) return;
    const start = range.start || seconds;
    const end = Math.min(start + available(item), base?.duration ?? (hasVisual ? Math.max(...clips.map(clip => clip.start + clip.duration)) : 3600));
    if (end > start) changeRange({ start, end });
  };
  const apply = () => {
    if (busy) return;
    setMessage(''); setError('');
    try {
      const options = { start: range.start, end: range.end, asset, sourceIn: asset?.kind === 'image' ? 0 : sourceIn };
      const next = overlay ? composeTimeline(clips, { ...options, base, pip: mode === 'pip' ? pip : null, sound })
        : editTimelineRange(clips, { ...options, action: mode, index: target ? selected : null, track: targetTrack, volume });
      onApply(next, overlay ? next.length - 1 : null);
      setMessage('已应用到草稿。可预览、撤销或保存编排。');
    } catch (failure) { setError(failure.message); }
  };
  return <details className="video-composition-timeline">
    <summary>指定时段与组合创作</summary>
    <fieldset disabled={busy} onChange={() => { setError(''); setMessage(''); }}>
      <p className="muted">按住 Shift 在刻度上拖选时段，或在下方填写起止秒数。片段修改保留区间外的剪点与源素材位置。</p>
      <div className="video-creation-grid">
        <label>编辑操作<select value={mode} onChange={event => { setMode(event.target.value); setAssetId(''); setSourceIn(0); }}>
          <option value="isolate">按时段拆分</option><option value="replace">等时替换素材</option><option value="volume">调音量 / 静音</option>
          <option value="remove">移除时段并留空</option><option value="pip">画中画 · 口播、录屏或信息卡</option><option value="overlay">全屏插片 · 补充镜头或信息卡</option>
        </select></label>
        {!overlay && <label>修改范围<select value={target ? `clip:${selected}` : `track:${targetTrack}`} onChange={event => {
          const [kind, value] = event.target.value.split(':');
          if (kind === 'clip') selectClip(Number(value)); else { onSelect(null); setTrack(Number(value)); }
        }}>
          {tracks.map(item => <option key={item} value={`track:${item}`}>轨道 {item} 的全部相交片段</option>)}
          {clips.map((clip, i) => <option key={clip.id || i} value={`clip:${i}`}>片段 {i + 1} · {assetName(clip)}</option>)}
        </select></label>}
        {overlay && !hasVisual && <label>主画面<select value={baseId} onChange={event => setBaseId(event.target.value)}>
          <option value="">选择口播或录屏…</option>{assets.filter(item => item.kind === 'video').map(item => <option key={item.id} value={item.id}>{assetName(item)}</option>)}
        </select></label>}
        {needsSource && <label>{overlay ? '叠加素材' : '替换素材'}<select value={assetId} onChange={event => chooseSource(event.target.value)}>
          <option value="">选择项目素材…</option>{assets.filter(item => !overlay || item.kind !== 'audio').map(item => <option key={item.id} value={item.id}>{assetName(item)} · {item.kind}</option>)}
        </select></label>}
        {needsSource && asset && asset.kind !== 'image' && <label>新素材入点 / 秒<input type="number" min="0" max={asset.duration} step="0.01" value={sourceIn} onChange={event => setSourceIn(Number(event.target.value))} /></label>}
        {mode === 'volume' && <label>时段音量倍数<input type="number" min="0" max="4" step="0.05" value={volume} onChange={event => setVolume(Number(event.target.value))} /></label>}
        {['start', 'end'].map(key => <label key={key}>{key === 'start' ? '时段开始' : '时段结束'} / 秒<input type="number" min="0" max="3600" step="0.01" value={range[key]}
          onChange={event => changeRange({ [key]: Number(event.target.value) })} /></label>)}
      </div>
      <div className="video-creation-actions">
        <button type="button" className="button secondary" onClick={() => changeRange({ start: round(seconds) })}>播放头设为起点</button>
        <button type="button" className="button secondary" onClick={() => changeRange({ end: round(seconds) })}>播放头设为终点</button>
        {target && <button type="button" className="button secondary" onClick={() => selectClip(selected)}>使用整段</button>}
      </div>
      {mode === 'pip' && <InsetFields value={pip} onChange={setPip} />}
      {overlay && <p className="muted">主画面原声保留。可将录屏、人物视频、补充镜头或生成的信息卡放到上层。</p>}
      {overlay && asset?.kind === 'video' && <label className="video-include-sound"><input type="checkbox" checked={sound} onChange={event => setSound(event.target.checked)} />同时播放叠加素材原声</label>}
      <button type="button" className="button primary" disabled={needsSource ? !asset : !clips.length} onClick={apply}>{overlay ? '加入组合画面' : '应用时段修改'}</button>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </fieldset>
  </details>;
}
