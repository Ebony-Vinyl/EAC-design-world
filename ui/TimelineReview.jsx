import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, MessageSquare, RotateCcw, X } from 'lucide-react';
import { api } from './api';

const time = value => `${Number(value).toFixed(2)}s`;
const clipName = clip => clip.path?.split(/[\\/]/).pop() || clip.id;
function ProposalChanges({ proposal }) {
  const before = proposal.before.clips, after = proposal.timeline.clips;
  const ids = [...new Set([...before, ...after].map(clip => clip.id))];
  const rows = ids.flatMap(id => {
    const a = before.find(clip => clip.id === id), b = after.find(clip => clip.id === id);
    if (JSON.stringify(a) === JSON.stringify(b)) return [];
    return [{ id, a, b }];
  });
  const cut = clip => clip ? `${time(clip.start)} / ${time(clip.duration)} / 入点 ${time(clip.sourceIn || 0)} / 轨 ${Number(clip.track || 0) + 1} / ${clip.speed || 1}× / 音量 ${clip.volume ?? 1}`
    + (clip.pip ? ` / 画中画 ${clip.pip.corner} · 宽 ${Math.round(clip.pip.width * 100)}% · 边距 ${Math.round(clip.pip.margin * 100)}%` : '') : '无';
  return <details className="review-changes"><summary>查看修改差异（{rows.length} 个片段）</summary>
    {rows.map(({ id, a, b }) => <div key={id}><strong>{clipName(b || a)}</strong><p>原：{cut(a)}</p><p>新：{cut(b)}</p>{a && b && ['grading', 'motion', 'windows', 'inputLut', 'lut'].some(key => JSON.stringify(a[key]) !== JSON.stringify(b[key])) && <p>效果参数也有修改，需导出复核。</p>}</div>)}
    {JSON.stringify(proposal.before.captions) !== JSON.stringify(proposal.timeline.captions) && <p>字幕：{proposal.before.captions.length} → {proposal.timeline.captions.length} 条</p>}
    {JSON.stringify(proposal.before.look) !== JSON.stringify(proposal.timeline.look) && <p>项目调色有修改，需导出复核。</p>}
  </details>;
}

export default function TimelineReview({ project, range, onRange, seconds, selectedClip, dirty, editorBusy, focus,
  onThreads, onSeek, onPreview, onApplying, onApplied }) {
  const [record, setRecord] = useState({ revision: 0, threads: [] });
  const [active, setActive] = useState(''), [filter, setFilter] = useState('open');
  const [comment, setComment] = useState(''), [reply, setReply] = useState('');
  const [working, setWorking] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [prompt, setPrompt] = useState('');
  const locked = useRef(false), mounted = useRef(true);
  const path = `/projects/${encodeURIComponent(project.id)}/review`;
  const receive = useCallback(next => {
    setRecord(previous => next.revision >= previous.revision ? next : previous);
  }, []);
  const refresh = useCallback(async signal => {
    const next = await api(path, { signal });
    if (mounted.current) receive(next);
    return next;
  }, [path, receive]);
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController(); let timer;
    const poll = async () => {
      try { await refresh(controller.signal); }
      catch (failure) { if (!controller.signal.aborted) setError(failure.message); }
      finally { if (!controller.signal.aborted) timer = setTimeout(poll, 1500); }
    };
    poll();
    return () => { mounted.current = false; controller.abort(); clearTimeout(timer); };
  }, [refresh]);
  useEffect(() => { onThreads(record.threads); }, [record, onThreads]);
  useEffect(() => { if (focus?.id) { setActive(focus.id); setFilter('all'); setReply(''); } }, [focus]);
  useEffect(() => { refresh().catch(failure => { if (mounted.current) setError(failure.message); }); }, [project.revision, refresh]);
  const thread = record.threads.find(item => item.id === active);
  const mutate = async args => {
    if (locked.current) return null;
    if (['comment', 'request', 'accept', 'revert'].includes(args.action) && dirty) { setError('请先保存当前剪辑草稿，再针对已保存修订审阅。'); return null; }
    locked.current = true; setWorking(true); setError(''); setNotice('');
    const applying = ['accept', 'revert'].includes(args.action);
    if (applying) onApplying(true);
    try {
      const next = await api(path, { method: 'POST', body: { ...args, reviewRevision: record.revision, revision: project.revision } });
      if (!mounted.current) return next;
      receive(next);
      if (next.project) onApplied(next.project);
      return next;
    } catch (failure) {
      if (mounted.current) { setError(failure.message); refresh().catch(() => {}); }
      return null;
    } finally { locked.current = false; if (mounted.current) setWorking(false); if (applying) onApplying(false); }
  };
  const copyRequest = async () => {
    const next = await mutate({ action: 'request', threadId: thread.id });
    if (!next) return;
    const value = next.threads.find(item => item.id === thread.id).prompt;
    setPrompt(value);
    try { await navigator.clipboard.writeText(value); setNotice('请求已复制。粘贴到已连接 EAC 的 Agent 会话，回复和提案会显示在这里。'); }
    catch { setNotice('请求已准备；请复制下方提示词交给 Agent。'); }
  };
  const disabled = working || editorBusy;
  const visible = record.threads.filter(item => filter === 'all' || item.status === filter);
  return <aside className="timeline-review" aria-label="Review 协作审阅">
    <header><div><MessageSquare size={17} /><h2>Review</h2></div><span>{record.threads.filter(item => item.status === 'open').length} 条待处理</span></header>
    <p className="muted">在时间刻度上按住 Shift 拖选，或选中片段留下批注。Agent 提案由你预览和采纳。</p>
    <form onSubmit={async event => { event.preventDefault(); const next = await mutate({ action: 'comment', ...range, text: comment }); if (next) { setComment(''); setActive(next.threads.at(-1).id); setFilter('open'); } }}>
      <div className="button-row"><button className="button secondary" type="button" disabled={disabled} onClick={() => onRange({ start: seconds, end: seconds })}>批注播放头</button><button className="button secondary" type="button" disabled={disabled || !selectedClip} onClick={() => onRange({ start: selectedClip.start, end: selectedClip.start + selectedClip.duration, clipId: selectedClip.id })}>批注所选片段</button></div>
      <div className="review-range-fields">{[['start', '批注开始秒数'], ['end', '批注结束秒数']].map(([key, label]) => <label key={key}>{key === 'start' ? '开始' : '结束'}<input aria-label={label} type="number" min={0} max={Math.max(0, ...project.clips.map(clip => clip.start + clip.duration))} step={0.01} required disabled={disabled} value={range[key]} onChange={event => onRange({ ...range, [key]: Number(event.target.value), clipId: null })} /></label>)}</div>
      <label>时间段批注<textarea aria-label="时间段批注" required maxLength={4000} value={comment} disabled={disabled} onChange={event => setComment(event.target.value)} placeholder="例如：这段缩短一点，把下一镜提前" /></label>
      <button className="button primary" disabled={disabled || dirty || !comment.trim()}>添加批注</button>
      {dirty && <p className="muted">剪辑草稿仍保留，请先保存后添加时间段批注。</p>}
    </form>
    {error && <p role="alert" className="inline-error">{error}</p>}
    {notice && <p role="status" className="timeline-notice">{notice}</p>}
    <label>批注筛选<select aria-label="批注筛选" value={filter} onChange={event => setFilter(event.target.value)}><option value="open">待处理</option><option value="resolved">已处理</option><option value="all">全部</option></select></label>
    <nav className="review-thread-list" aria-label="时间段批注列表">{visible.map(item => <button type="button" key={item.id} aria-pressed={active === item.id} onClick={() => { setActive(item.id); setReply(''); setPrompt(''); onSeek(item.start); }}><strong>{time(item.start)}{item.end !== item.start ? `–${time(item.end)}` : ''}</strong><span>{item.messages[0].text}</span><small>{item.status === 'resolved' ? '已处理' : item.request ? '已请求 Agent' : '待处理'}{item.stale ? ' · 时间线已改变' : ''}</small></button>)}</nav>
    {!visible.length && <p className="muted">暂无{filter === 'resolved' ? '已处理' : ''}批注</p>}
    {thread && <section className="review-conversation" aria-label="批注对话">
      <div className="button-row"><button className="button secondary" disabled={disabled} onClick={() => onSeek(thread.start)}>{time(thread.start)}–{time(thread.end)}</button><button className="button secondary" disabled={disabled} onClick={() => mutate({ action: 'status', threadId: thread.id, status: thread.status === 'open' ? 'resolved' : 'open' })}>{thread.status === 'open' ? '标记已处理' : '重新打开'}</button></div>
      {thread.stale && <p className="review-warning">批注基于修订 {thread.baseRevision}。时间线已改变，请先核对位置；原批注时间保留。</p>}
      <ol>{thread.messages.map(item => <li key={item.id} data-role={item.role}><strong>{item.role === 'user' ? '你' : item.role === 'agent' ? 'Agent' : '记录'}</strong><p>{item.text}</p></li>)}</ol>
      <form onSubmit={async event => { event.preventDefault(); if (await mutate({ action: 'reply', threadId: thread.id, text: reply })) setReply(''); }}><label>回复<textarea aria-label="回复批注" maxLength={4000} required value={reply} disabled={disabled} onChange={event => setReply(event.target.value)} /></label><button className="button secondary" disabled={disabled || !reply.trim()}>发送回复</button></form>
      {thread.status === 'open' && <button className="button secondary" disabled={disabled || dirty} onClick={copyRequest}><Copy size={14} />复制请求给 Agent</button>}
      {prompt && <label>Agent 提示词<textarea aria-label="Agent 提示词" readOnly value={prompt} onFocus={event => event.target.select()} /></label>}
      {thread.proposals.map(proposal => <article className="review-proposal" key={proposal.id} data-proposal-id={proposal.id}><strong>Agent 提案 · {{ pending: '待审阅', accepted: '已采纳', rejected: '已拒绝', reverted: '已撤销' }[proposal.status]}</strong><p>{proposal.summary}</p><ProposalChanges proposal={proposal} />
        {proposal.status === 'pending' && <><p className="muted">基于修订 {proposal.baseRevision}{proposal.stale ? ' · 已过时，请重新提议' : ''}。预览显示剪点、图层、速度与原声；效果与字幕请导出复核。</p><div className="button-row"><button className="button secondary" disabled={disabled || dirty || proposal.stale} onClick={() => onPreview(proposal)}>预览提案</button><button className="button primary" disabled={disabled || dirty || proposal.stale} onClick={() => mutate({ action: 'accept', threadId: thread.id, proposalId: proposal.id })}><Check size={13} />采纳提案</button><button className="button secondary" disabled={disabled} onClick={() => mutate({ action: 'reject', threadId: thread.id, proposalId: proposal.id })}><X size={13} />拒绝</button></div></>}
        {proposal.status === 'accepted' && <button className="button secondary" disabled={disabled || dirty} onClick={() => mutate({ action: 'revert', threadId: thread.id, proposalId: proposal.id })}><RotateCcw size={13} />撤销采纳</button>}
      </article>)}
    </section>}
  </aside>;
}
