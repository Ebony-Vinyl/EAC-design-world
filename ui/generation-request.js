import { createElement, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';

const prefix = 'eac:generation-request:v1:';
const idPattern = /^[A-Za-z0-9._:-]{1,128}$/;
const storageMessage = '无法保存原请求编号，尚未发送生成请求。请允许此站点使用本地存储，检查可用空间后重试。';
const retainedMessage = '已保留原请求编号。修改表单不会改变原请求；请先查询原请求，确认后才能提交新的生成。';
const definitivelyRejected = failure => failure?.uncertain !== true && Number.isInteger(failure?.status)
  && failure.status >= 400 && failure.status < 500 && failure.status !== 408;
const freeze = value => {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};

// Browser bookkeeping only. The engine remains the authority for job identity.
// In particular, the original body (including private reference bytes) never enters storage.
function requestSession({ serviceTarget, projectDomain, projectId, type }) {
  const scope = { serviceTarget, projectDomain, projectId, type };
  const key = prefix + [serviceTarget, projectDomain, projectId, type].map(encodeURIComponent).join(':');
  let view = { record: null, job: null, busy: false, unknown: false, error: '', storageBlocked: false };
  let originalBody = null;
  const listeners = new Set();
  const publish = (patch, source) => {
    view = { ...view, ...patch };
    for (const listener of listeners) listener(view, source);
  };
  const read = () => {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return null;
    const record = JSON.parse(raw);
    if (record.version !== 1 || Object.entries(scope).some(([field, value]) => record[field] !== value)
      || typeof record.clientRequestId !== 'string' || !idPattern.test(record.clientRequestId) || typeof record.pending !== 'boolean'
      || typeof record.acknowledged !== 'boolean' || record.pending === record.acknowledged
      || typeof record.createdAt !== 'string' || typeof record.updatedAt !== 'string'
      || !(record.jobId === null || typeof record.jobId === 'string')) throw new Error('Invalid local request record');
    // Read only the closed, public bookkeeping fields, even after a manual storage edit.
    return { version: 1, ...scope, clientRequestId: record.clientRequestId, createdAt: record.createdAt,
      updatedAt: record.updatedAt, pending: record.pending, acknowledged: record.acknowledged, jobId: record.jobId };
  };
  const write = (record, expectedId) => {
    // An unmounted session can settle after a reopened panel has explicitly moved on.
    // It may reconcile its own ID, but must never overwrite that panel's newer record.
    if (expectedId !== undefined && read()?.clientRequestId !== expectedId) throw new Error('Original request record changed');
    const raw = JSON.stringify(record);
    window.localStorage.setItem(key, raw);
    if (window.localStorage.getItem(key) !== raw) throw new Error('Local request record was not saved');
  };
  const clearRejected = expectedId => {
    const stored = read();
    if (stored?.clientRequestId !== expectedId || !stored.pending || stored.acknowledged) throw new Error('Original request record changed');
    window.localStorage.removeItem(key);
    if (window.localStorage.getItem(key) !== null) throw new Error('Rejected request record was not removed');
  };
  try { view.record = read(); }
  catch { view.error = '无法读取原请求记录。请检查此站点的本地存储权限，保留原记录后重新打开面板。'; view.storageBlocked = true; }

  const acknowledge = (job, source) => {
    const record = view.record;
    if (!job || typeof job.id !== 'string' || !['queued', 'running', 'completed', 'failed', 'cancelled'].includes(job.status)
      || job.projectId !== undefined && job.projectId !== projectId || job.type !== undefined && job.type !== type
      || job.clientRequestId !== undefined && job.clientRequestId !== record.clientRequestId) {
      throw new Error('服务返回的任务与原请求不匹配，请查询原请求。');
    }
    const next = { ...record, pending: false, acknowledged: true, jobId: job.id, updatedAt: new Date().toISOString() };
    try { write(next, record.clientRequestId); }
    catch {
      publish({ job, unknown: false, storageBlocked: true, error: '已收到原任务，但本地编号映射未能保存。请检查存储权限后查询原请求；暂不提交新的生成。' }, source);
      return job;
    }
    originalBody = null;
    publish({ record: next, job, unknown: false, storageBlocked: false, error: '' }, source);
    return job;
  };
  const send = async () => {
    try {
      // Recheck persistence before every explicit send, including a same-ID resend.
      write(view.record, view.record.clientRequestId);
    } catch { publish({ error: storageMessage }); return null; }
    try { return acknowledge(await api('/jobs', { method: 'POST', body: originalBody }), 'submit'); }
    catch (failure) {
      if (definitivelyRejected(failure)) {
        const rejectedId = view.record?.clientRequestId;
        try { clearRejected(rejectedId); }
        catch {
          publish({ error: `${failure.message} 本次请求已被拒绝，但原编号未能安全清理；编号仍被保留，请先查询原请求并检查本地存储。`, unknown: false, storageBlocked: true });
          return null;
        }
        originalBody = null;
        publish({ record: null, job: null, unknown: false, storageBlocked: false,
          error: `${failure.message} 本次请求已被服务明确拒绝，原编号已清理。修改表单后可再次提交；将创建新的请求编号，不会自动重发本次请求。` });
        return null;
      }
      publish({ error: `${failure.message} ${retainedMessage}`, unknown: false });
      return null;
    }
  };
  const lookupOriginal = async () => {
    try {
      const job = await api(`/jobs?clientRequestId=${encodeURIComponent(view.record.clientRequestId)}`);
      return { job: acknowledge(job, 'lookup') };
    } catch (failure) {
      const unknown = failure.status === 404 && failure.code === 'CLIENT_REQUEST_NOT_FOUND';
      if (unknown) {
        const next = { ...view.record, pending: true, acknowledged: false, updatedAt: new Date().toISOString() };
        try { write(next, next.clientRequestId); } catch { /* Never replace another session's newer durable ID. */ }
        publish({ record: next, unknown: true, error: '' });
      } else publish({ error: `暂时无法查询原请求：${failure.message} 原编号已保留，请再次查询。`, unknown: false });
      return { unknown };
    }
  };
  const lookup = async () => {
    if (!view.record || view.busy) return;
    publish({ busy: true, error: '' });
    try { await lookupOriginal(); } finally { publish({ busy: false }); }
  };
  const submit = async body => {
    if (view.busy || view.record?.pending || view.storageBlocked) return;
    publish({ busy: true, error: '' });
    try {
      const stored = read();
      if (stored?.pending) {
        originalBody = null;
        publish({ record: stored, job: null, unknown: false, error: retainedMessage });
        await lookupOriginal();
        return;
      }
      let clientRequestId;
      try { clientRequestId = window.crypto.randomUUID(); }
      catch { publish({ error: '无法生成安全的请求编号。请通过 HTTPS 或本机地址打开此服务后重试。' }); return; }
      const now = new Date().toISOString();
      const record = { version: 1, ...scope, clientRequestId, createdAt: now, updatedAt: now, pending: true, acknowledged: false, jobId: null };
      const frozenBody = freeze(JSON.parse(JSON.stringify({ ...body, projectId, type, clientRequestId })));
      try { write(record); } catch { publish({ error: storageMessage }); return; }
      originalBody = frozenBody;
      publish({ record, job: null, unknown: false });
      return await send();
    } catch { publish({ error: storageMessage, storageBlocked: true }); }
    finally { publish({ busy: false }); }
  };
  const retry = async () => {
    if (view.busy || !view.record?.pending || !view.unknown || !originalBody) return;
    publish({ busy: true, error: '' });
    try {
      // A prior 404 can race an admission. Always look up again before explicit replay.
      const result = await lookupOriginal();
      if (result.unknown) return await send();
    } finally { publish({ busy: false }); }
  };
  return { key, snapshot: () => view, subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    canRetry: () => Boolean(originalBody && view.unknown && view.record?.pending), submit, lookup, retry };
}

export function useGenerationRequest({ projectDomain, projectId, type, onJob }) {
  const serviceTarget = window.location.origin;
  const session = useMemo(() => requestSession({ serviceTarget, projectDomain, projectId, type }), [serviceTarget, projectDomain, projectId, type]);
  const current = useRef(session), callback = useRef(onJob);
  current.current = session; callback.current = onJob;
  const [state, setState] = useState(() => ({ session, view: session.snapshot() }));
  useEffect(() => {
    const unsubscribe = session.subscribe((view, source) => {
      if (current.current !== session) return;
      setState({ session, view });
      if (source) callback.current?.(view.job, source);
    });
    const reconnect = () => { void session.lookup(); };
    reconnect(); // Empty panels make no identity lookup.
    window.addEventListener('online', reconnect);
    return () => { unsubscribe(); window.removeEventListener('online', reconnect); };
  }, [session]);
  const view = state.session === session ? state.view : session.snapshot();
  return { ...view, blocked: view.storageBlocked || Boolean(view.record?.pending), canRetry: session.canRetry(),
    submit: session.submit, lookup: session.lookup, retry: session.retry };
}

export function generationJobs(jobs = [], original) {
  return original && !jobs.some(job => job.id === original.id) ? [original, ...jobs] : jobs;
}

export function GenerationRequestNotice({ request, disabled = false }) {
  const { record, error, busy, unknown, canRetry } = request;
  return createElement('div', { className: 'generation-request', 'aria-label': '原生成请求', 'data-client-request-id': record?.clientRequestId },
    record && createElement('p', { className: 'muted' }, '原请求编号：', createElement('code', { style: { overflowWrap: 'anywhere' } }, record.clientRequestId)),
    record && createElement('p', { role: 'status' }, busy ? '正在确认原请求…' : record.pending
      ? unknown ? canRetry ? '暂未查到原任务。可以使用原编号和提交时的原始输入重试；不会使用当前编辑的表单。'
        : '暂未查到原任务。本次打开已没有原始输入，无法重发；原编号已保留，请继续查询原请求。'
        : retainedMessage
      : '已关联原任务。再次点击生成将创建新的请求编号。'),
    error && createElement('p', { role: 'alert' }, error),
    request.job?.persistence?.pending && createElement('p', { role: 'status' }, '原任务的本地状态保存尚未完成，请保留编号并查询原请求。'),
    record && createElement('button', { type: 'button', className: 'button secondary', disabled: disabled || busy, onClick: request.lookup }, '查询原请求'),
    canRetry && createElement('button', { type: 'button', className: 'button secondary', disabled: disabled || busy, onClick: request.retry }, '重试原请求'));
}
