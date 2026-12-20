import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, MessageSquare, RotateCcw, Send, X } from 'lucide-react';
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

export default function TimelineReview({ project, request, onRequest, onClose, dirty, editorBusy, onThreads,
  onSeek, onPreview, onApplying, onApplied, onSaveDraft }) {
  const [record, setRecord] = useState({ revision: 0, threads: [] });
  const [comment, setComment] = useState(''), [reply, setReply] = useState('');
  const [working, setWorking] = useState(false), [saving, setSaving] = useState(false), [handoffBusy, setHandoffBusy] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [prompt, setPrompt] = useState('');
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const ref = useRef(null), textarea = useRef(null), closeRef = useRef(onClose);
  const locked = useRef(false), mounted = useRef(true);
  closeRef.current = onClose;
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
  useEffect(() => { refresh().catch(failure => { if (mounted.current) setError(failure.message); }); }, [project.revision, refresh]);
  const thread = request?.mode === 'thread' ? record.threads.find(item => item.id === request.threadId) : null;
  const clipThreads = request?.mode === 'compose' ? record.threads.filter(item => {
    const start = Number(item.start), end = Number(item.end);
    return end === start ? start >= request.start && start <= request.end : start < request.end && end > request.start;
  }) : [];
  const threadReady = Boolean(thread);
  useEffect(() => {
    setComment(''); setReply(''); setPrompt(''); setError(''); setNotice('');
  }, [request?.token]);
  useLayoutEffect(() => {
    if (!request || !ref.current) return;
    const element = ref.current;
    const place = () => {
      if (!element) return;
      const rect = element.getBoundingClientRect(), margin = 12;
      setPosition({
        left: Math.max(margin, Math.min(request.x, window.innerWidth - rect.width - margin)),
        top: Math.max(margin, Math.min(request.y, window.innerHeight - rect.height - margin)),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener('resize', place);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); };
  }, [request, threadReady, clipThreads.length]);
  useEffect(() => {
    if (!request) return;
    if (request.mode === 'compose') textarea.current?.focus();
    else ref.current?.focus();
    const handler = event => {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); closeRef.current();
      } else if (event.type === 'pointerdown' && !ref.current?.contains(event.target)) closeRef.current();
    };
    document.addEventListener('pointerdown', handler, true);
    document.addEventListener('keydown', handler, true);
    return () => {
      document.removeEventListener('pointerdown', handler, true);
      document.removeEventListener('keydown', handler, true);
    };
  }, [request]);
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
  const handoffRequest = async () => {
    if (!thread) return;
    const next = await mutate({ action: 'request', threadId: thread.id });
    if (!next) return;
    const value = next.threads.find(item => item.id === thread.id)?.prompt || '';
    setPrompt(value);
    const copyFallback = async message => {
      try { await navigator.clipboard.writeText(value); setNotice('交接未完成，请求已复制。粘贴到原会话后继续。'); }
      catch { setNotice(message || '请求已准备；请复制下方提示词交给 Agent。'); }
    };
    if (!window.parent || window.parent === window) { await copyFallback(); return; }
    const targetOrigin = (() => {
      try {
        const origin = document.referrer ? new URL(document.referrer).origin : '*';
        return origin === 'null' ? '*' : origin;
      } catch { return '*'; }
    })();
    const requestId = crypto.randomUUID();
    setHandoffBusy(true);
    setNotice('正在一键交给原会话 Agent…');
    await new Promise(resolve => {
      let settled = false;
      const finish = async ok => {
        if (settled) return;
        settled = true;
        window.removeEventListener('message', receive);
        window.clearTimeout(timer);
        setHandoffBusy(false);
        if (ok) setNotice('已一键交给原会话 Agent，继续按批注处理。');
        else await copyFallback('未能确认 Agent 交接，请重试或复制下方提示词。');
        resolve();
      };
      const receive = event => {
        if (event.source !== window.parent || event.data?.type !== 'eac:review-handoff-result' || event.data.requestId !== requestId) return;
        finish(Boolean(event.data.ok));
      };
      const timer = window.setTimeout(() => finish(false), 10000);
      window.addEventListener('message', receive);
      try { window.parent.postMessage({ type: 'eac:review-handoff', projectId: project.id, threadId: thread.id, prompt: value, requestId }, targetOrigin); }
      catch { finish(false); }
    });
  };
  const submitComment = async event => {
    event.preventDefault();
    const next = await mutate({ action: 'comment', start: request.start, end: request.end, clipId: request.clipId, text: comment });
    if (next) { setComment(''); onClose(); }
  };
  const saveDraft = async () => {
    if (!onSaveDraft || saving) return;
    setSaving(true);
    try { await onSaveDraft(); } finally { setSaving(false); }
  };
  const openThread = item => onRequest({ mode: 'thread', threadId: item.id, start: item.start, end: item.end,
    x: request.x, y: request.y, token: crypto.randomUUID() });
  const disabled = working || saving || editorBusy || handoffBusy;
  if (!request) return null;
  const composing = request.mode === 'compose';
  return <section ref={ref} tabIndex={-1} role="dialog" aria-modal="false" aria-label={composing ? '片段批注' : '批注对话'} className="timeline-review-popover" style={{ left: position.left, top: position.top }}>
    <header><div><MessageSquare size={16} /><strong>{composing ? '片段批注' : '批注对话'}</strong></div><button type="button" className="icon-button" aria-label="关闭批注" onClick={onClose}><X size={15} /></button></header>
    <p className="timeline-review-target">{composing ? `${request.clipName} · ` : ''}{time(request.start)}–{time(request.end)}</p>
    {composing ? <>
      {clipThreads.length > 0 && <div className="review-clip-threads"><span className="muted">此片段已有 {clipThreads.length} 条批注</span><nav className="review-thread-list" aria-label="此片段的批注">{clipThreads.map(item => <button type="button" key={item.id} onClick={() => openThread(item)}><strong>{time(item.start)}–{time(item.end)}</strong><span>{item.messages[0].text}</span><small>{item.status === 'resolved' ? '已处理' : item.request ? '已请求 Agent' : '待处理'}{item.stale ? ' · 时间线已改变' : ''}</small></button>)}</nav></div>}
      <form onSubmit={submitComment}>
        <label>片段批注<textarea ref={textarea} aria-label="片段批注" required maxLength={4000} value={comment} disabled={disabled} onChange={event => setComment(event.target.value)} placeholder="例如：这里缩短一点，把下一镜提前" /></label>
        <div className="button-row"><button className="button secondary" type="button" disabled={disabled} onClick={onClose}>取消</button><button className="button primary" disabled={disabled || dirty || !comment.trim()}>添加批注</button></div>
        {dirty && <div className="review-dirty"><p>剪辑草稿仍保留，请先保存后添加批注。</p><button className="button secondary" type="button" disabled={disabled} onClick={saveDraft}>保存编排</button></div>}
      </form>
    </> : thread ? <section className="review-conversation" aria-label="批注对话">
      <div className="button-row"><button className="button secondary" disabled={disabled} onClick={() => onSeek(thread.start)}>{time(thread.start)}–{time(thread.end)}</button><button className="button secondary" disabled={disabled} onClick={() => mutate({ action: 'status', threadId: thread.id, status: thread.status === 'open' ? 'resolved' : 'open' })}>{thread.status === 'open' ? '标记已处理' : '重新打开'}</button></div>
      {thread.stale && <p className="review-warning">批注基于修订 {thread.baseRevision}。时间线已改变，请先核对位置；原批注时间保留。</p>}
      <ol>{thread.messages.map(item => <li key={item.id} data-role={item.role}><strong>{item.role === 'user' ? '你' : item.role === 'agent' ? 'Agent' : '记录'}</strong><p>{item.text}</p></li>)}</ol>
      <form onSubmit={async event => { event.preventDefault(); if (await mutate({ action: 'reply', threadId: thread.id, text: reply })) setReply(''); }}><label>回复<textarea aria-label="回复批注" maxLength={4000} required value={reply} disabled={disabled} onChange={event => setReply(event.target.value)} /></label><button className="button secondary" disabled={disabled || !reply.trim()}>发送回复</button></form>
      {thread.status === 'open' && <button className="button secondary" disabled={disabled || dirty} onClick={handoffRequest}><Send size={14} />一键交给 Agent</button>}
      {prompt && <label>Agent 提示词<textarea aria-label="Agent 提示词" readOnly value={prompt} onFocus={event => event.target.select()} /></label>}
      {thread.proposals.map(proposal => <article className="review-proposal" key={proposal.id} data-proposal-id={proposal.id}><strong>Agent 提案 · {{ pending: '待审阅', accepted: '已采纳', rejected: '已拒绝', reverted: '已撤销' }[proposal.status]}</strong><p>{proposal.summary}</p><ProposalChanges proposal={proposal} />
        {proposal.status === 'pending' && <><p className="muted">基于修订 {proposal.baseRevision}{proposal.stale ? ' · 已过时，请重新提议' : ''}。预览显示剪点、图层、速度与原声；效果与字幕请导出复核。</p><div className="button-row"><button className="button secondary" disabled={disabled || dirty || proposal.stale} onClick={() => onPreview(proposal)}>预览提案</button><button className="button primary" disabled={disabled || dirty || proposal.stale} onClick={() => mutate({ action: 'accept', threadId: thread.id, proposalId: proposal.id })}><Check size={13} />采纳提案</button><button className="button secondary" disabled={disabled} onClick={() => mutate({ action: 'reject', threadId: thread.id, proposalId: proposal.id })}><X size={13} />拒绝</button></div></>}
        {proposal.status === 'accepted' && <button className="button secondary" disabled={disabled || dirty} onClick={() => mutate({ action: 'revert', threadId: thread.id, proposalId: proposal.id })}><RotateCcw size={13} />撤销采纳</button>}
      </article>)}
    </section> : <p className="muted">正在加载批注…</p>}
    {error && <p role="alert" className="inline-error">{error}</p>}
    {notice && <p role="status" className="timeline-notice">{notice}</p>}
  </section>;
}
