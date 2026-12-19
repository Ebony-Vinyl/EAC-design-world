import React, { useRef, useState } from 'react';
import { History } from 'lucide-react';
import Dialog from './Dialog';

function summary(entry) {
  const clips = entry.clips;
  if (!clips.length) return '空时间线';
  const duration = clips.reduce((end, clip) => Math.max(end, Number(clip?.start || 0) + Number(clip?.duration)), 0);
  return `${clips.length} 个片段${Number.isFinite(duration) ? ` · ${duration.toFixed(2)} 秒` : ''}`;
}

export default function TimelineHistory({ project, dirty, busy, onOpen, onRestore }) {
  const [opened, setOpened] = useState(null);
  const [historyRevision, setHistoryRevision] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const submitting = useRef(false);
  const entries = (Array.isArray(project.history) ? project.history : []).filter(item => Number.isSafeInteger(item?.revision) && item.revision > 0
    && item.revision < project.revision && Array.isArray(item.clips)).reverse();
  const entry = entries.find(item => item.revision === historyRevision);
  const stale = opened && (opened.id !== project.id || opened.revision !== project.revision);
  const disabled = busy || working || dirty || Boolean(stale);
  const open = () => {
    if (disabled) return;
    onOpen(); setHistoryRevision(''); setError('');
    setOpened({ id: project.id, revision: project.revision });
  };
  const restore = async () => {
    if (!entry || !opened || disabled || submitting.current) return;
    submitting.current = true; setWorking(true); setError('');
    try {
      const restored = await onRestore({ revision: opened.revision, historyRevision: entry.revision });
      if (restored) setOpened(null);
    } catch (failure) {
      if (failure.code === 'HISTORY_MEDIA_MISSING') {
        setError(`${failure.message} 请将缺失的素材、LUT 或音频文件放回原路径后重试。`);
      } else if (failure.uncertain) {
        setError(`${failure.message} 请先刷新项目，核对当前修订后再操作。`);
      } else setError(failure.message);
    } finally { submitting.current = false; setWorking(false); }
  };
  const close = () => { if (!submitting.current) setOpened(null); };
  return <div className="timeline-history">
    <button type="button" className="button secondary" disabled={busy || working || dirty || !entries.length} onClick={open}><History size={14} />剪辑历史</button>
    {dirty && entries.length > 0 && <span className="muted">请先保存当前草稿，再恢复历史剪辑。</span>}
    {opened && <Dialog title="恢复历史剪辑" className="timeline-history-dialog" onClose={close}>
      <div className="timeline-history-body">
        <p>{project.title} · 当前修订 {project.revision} · {summary(project)}</p>
        <label>历史剪辑快照<select value={historyRevision} disabled={disabled} onChange={event => { setHistoryRevision(Number(event.target.value) || ''); setError(''); }}>
          <option value="">选择历史修订…</option>
          {entries.map(item => <option key={item.revision} value={item.revision}>修订 {item.revision} · {summary(item)}{Number.isFinite(Date.parse(item.at)) ? ` · ${new Date(item.at).toLocaleString()}` : ''}</option>)}
        </select></label>
        {entry && <>
          {entry.clips.length ? <ol>{entry.clips.map((clip, i) => <li key={i}>{typeof clip?.path === 'string' ? clip.path.split(/[\\/]/).pop() : `片段 ${i + 1}`} · 轨道 {Number(clip?.track ?? 0) + 1} · {Number(clip?.start || 0).toFixed(2)} 秒起{clip?.pip ? ' · 画中画' : ''}</li>)}</ol>
            : <strong>所选快照为空，恢复后时间线将没有片段。</strong>}
          <p>将恢复修订 {entry.revision} 的剪辑和节拍表，另存为新修订。当前剪辑将加入历史，字幕、配乐、旁白和项目设置沿用当前版本。</p>
        </>}
        {stale && !working && <p className="inline-error" role="alert">当前修订已变化，请关闭后重新选择快照。</p>}
        {error && <p className="inline-error" role="alert">{error}</p>}
        {working && <p role="status">正在检查素材并恢复剪辑…</p>}
      </div>
      <div className="dialog-footer"><button type="button" className="button secondary" disabled={working} onClick={close}>取消</button>
        <button type="button" className="button primary" disabled={disabled || !entry} onClick={restore}>恢复为新修订</button></div>
    </Dialog>}
  </div>;
}
