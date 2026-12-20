import React, { useEffect, useRef, useState } from 'react';
import { api } from './api.js';

const actions = { resume: '查询原远端任务', retry_save: '重新保存原结果', generate: '原生成任务' };
const reasons = {
  remote_interrupted: '原远端任务已保留，可以查询该任务继续处理。',
  output_available: '原结果来源已保留，可以重新保存。',
  save_failed: '原结果未能保存，可以按可用操作处理原结果。',
  local_output_available: '原结果已保留在本地，可以重新保存。',
  submission_unknown: '无法确认原生成请求在提供方的结果，当前没有可用的原任务恢复操作。',
  remote_not_found: '提供方暂未找到原任务，可在保留期限内再次查询；不会创建替代任务。',
  provider_failed: '提供方已报告原任务失败。',
  invalid_response: '原任务返回的数据未通过校验。',
  invalid_media: '原结果未通过媒体校验。',
  legacy_no_binding: '此历史任务缺少完整原始绑定，无法恢复。',
  expired: '原任务的恢复材料已超过本地保留期限。',
  recovery_expired: '原任务的恢复材料已超过本地保留期限。',
  credential_mismatch: '当前凭据或服务地址与原任务不匹配，无法访问原远端任务；可用的本地保存操作仍以按钮为准。',
  generation_credential_mismatch: '当前凭据或服务地址与原任务不匹配，无法访问原远端任务；可用的本地保存操作仍以按钮为准。',
  persistence_pending: '原任务的本地状态尚未保存完成，请先查询状态。',
  recovery_unavailable: '原任务当前没有可用的恢复操作。',
  completed: '原任务已完成，请预览后明确采纳候选。',
};
const errorMessages = {
  RECOVERY_BUSY: '原任务已有操作正在进行，请查询原任务状态。',
  RECOVERY_UNAVAILABLE: reasons.recovery_unavailable,
  RECOVERY_EXPIRED: reasons.expired,
  GENERATION_CREDENTIAL_MISMATCH: reasons.credential_mismatch,
  JOB_NOT_FOUND: '未找到原任务，请保留原编号并检查当前服务。',
  QUEUE_FULL: '当前队列已满，请稍后明确操作原任务。',
  STORE_UNAVAILABLE: '当前无法保存任务状态，请先查询原任务状态。',
  INVALID_ARGS: '此原任务操作未被服务接受，请刷新状态。',
  TRANSPORT_UNCERTAIN: '连接中断或请求超时，尚无法确认原任务操作是否已接受。',
  INVALID_RESPONSE: '尚无法确认服务返回的原任务状态，请继续查询。',
};
const reasonText = value => typeof value === 'string' ? reasons[value.toLowerCase()] || '原任务当前受到限制，请查询状态或检查服务设置。' : '';
const safeFailure = value => {
  const text = typeof value === 'string' ? value : typeof value?.message === 'string' ? value.message : typeof value?.error === 'string' ? value.error : '';
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, 600);
};
const epoch = job => Number.isSafeInteger(job?.execution?.epoch) && job.execution.epoch > 0 ? job.execution.epoch : 0;
const active = job => job?.execution?.state === 'active';
const inFlight = job => ['queued', 'running'].includes(job?.status) || active(job);
const phase = job => job?.status === 'completed' ? 5 : job?.execution?.state === 'halted' ? 4
  : ['failed', 'cancelled'].includes(job?.status) && !active(job) ? 3 : job?.status === 'running' ? 2 : 1;
const newer = (current, next) => !current || epoch(next) > epoch(current) || epoch(next) === epoch(current) && phase(next) >= phase(current);

// An ephemeral view of public responses, so a list request started before recovery
// cannot replace a later execution or a completed result with its older snapshot.
export function useGenerationRecoveryJobs(jobs, { projectId, type, refresh }) {
  const [observed, setObserved] = useState({});
  const merged = jobs.map(job => observed[job.id] && newer(job, observed[job.id]) ? observed[job.id] : job);
  const latest = useRef(merged); latest.current = merged;
  const onJob = next => {
    const current = latest.current.find(job => job.id === next.id);
    if (!current || next.projectId !== projectId || next.type !== type || !newer(current, next)) return;
    setObserved(previous => ({ ...previous, [next.id]: next }));
    refresh();
  };
  return { jobs: merged, onJob };
}

export default function GenerationRecovery(props) {
  return <RecoveryControls key={`${props.projectId}:${props.type}:${props.job.id}`} {...props} />;
}

function RecoveryControls({ job, projectId, type, busy = false, onJob }) {
  const [working, setWorking] = useState(''), [uncertain, setUncertain] = useState(false);
  const [operationError, setOperationError] = useState(''), [readError, setReadError] = useState('');
  const [now, setNow] = useState(Date.now);
  const mounted = useRef(false), operation = useRef(false), timer = useRef(null), controller = useRef(null), failures = useRef(0);
  const ambiguous = useRef(null), readStatusRef = useRef(null), current = useRef(null);
  const firstFailure = useRef(safeFailure(job.firstFailure) || safeFailure(job.error));
  if (!firstFailure.current) firstFailure.current = safeFailure(job.firstFailure);
  current.current = { job, projectId, type, busy, onJob };
  const clearPoll = () => { clearTimeout(timer.current); timer.current = null; };
  const schedule = (delay = 1000) => {
    clearPoll();
    if (mounted.current) timer.current = setTimeout(() => { void readStatusRef.current(); }, delay);
  };
  const owns = candidate => candidate?.id === job.id && candidate.projectId === projectId && candidate.type === type;
  const accept = candidate => {
    if (!owns(candidate) || !epoch(candidate) || !['generate', 'resume', 'retry_save'].includes(candidate.execution?.action)
      || !['idle', 'active', 'halted'].includes(candidate.execution?.state)) {
      const failure = new Error('Invalid public job response'); failure.code = 'INVALID_RESPONSE'; failure.uncertain = true; throw failure;
    }
    if (!newer(current.current.job, candidate)) return current.current.job;
    current.current.onJob?.(candidate);
    return candidate;
  };
  const readStatus = async () => {
    if (!mounted.current || operation.current) return;
    operation.current = true; clearPoll(); setWorking('read');
    const abort = new AbortController(); controller.current = abort;
    let poll = false;
    try {
      const result = await api(`/jobs/${encodeURIComponent(job.id)}`, { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]) });
      if (!mounted.current) return;
      const received = accept(result);
      setReadError(''); failures.current = 0;
      if (ambiguous.current && (epoch(received) > ambiguous.current.epoch || received.status === 'completed')) ambiguous.current = null;
      setUncertain(Boolean(ambiguous.current));
      poll = inFlight(received) || Boolean(ambiguous.current);
      // A stable old epoch does not prove a timed-out admission will never appear.
      if (ambiguous.current) failures.current = ambiguous.current.reads = (ambiguous.current.reads || 0) + 1;
    } catch (failure) {
      if (!mounted.current) return;
      setReadError(errorMessages[failure.code] || '暂时无法查询原任务状态，原任务与失败信息已保留。');
      failures.current++; poll = true;
    } finally {
      operation.current = false;
      if (mounted.current) {
        setWorking('');
        if (poll && failures.current < 5) schedule();
      }
    }
  };
  readStatusRef.current = readStatus;
  const expiry = typeof job.recovery?.expiresAt === 'string' ? Date.parse(job.recovery.expiresAt) : NaN;
  const expired = Boolean(job.recovery) && (!Number.isFinite(expiry) || expiry <= now);
  const credentialBlock = ['credential_mismatch', 'generation_credential_mismatch'].includes(job.recovery?.blockedReason?.toLowerCase?.());
  const allowed = action => {
    const latest = current.current;
    const capability = action === 'resume' ? latest.job.recovery?.canResume === true : latest.job.recovery?.canRetrySave === true;
    const blocked = latest.job.recovery?.blockedReason;
    return owns(latest.job) && capability && !latest.busy && !active(latest.job)
      && !['queued', 'running', 'completed'].includes(latest.job.status)
      && !latest.job.persistence?.pending && !ambiguous.current && !expired
      && (!blocked || action === 'retry_save' && credentialBlock);
  };
  const recover = async action => {
    if (operation.current || !allowed(action)) return;
    operation.current = true; clearPoll(); setWorking(action); setOperationError(''); setReadError(''); failures.current = 0;
    const initialEpoch = epoch(current.current.job), abort = new AbortController(); controller.current = abort;
    let reconcile = false, poll = false;
    try {
      const result = await api(`/jobs/${encodeURIComponent(job.id)}/recover`, { method: 'POST', body: { action },
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]) });
      if (!mounted.current) return;
      const received = accept(result); poll = inFlight(received);
    } catch (failure) {
      if (!mounted.current) return;
      setOperationError(errorMessages[failure.code] || '原任务操作未能确认，请查询原任务状态。');
      if (failure.uncertain || !failure.status || failure.status >= 500) {
        ambiguous.current = { epoch: initialEpoch, action, reads: 0 }; setUncertain(true);
      }
      reconcile = true;
    } finally {
      operation.current = false;
      if (mounted.current) {
        setWorking('');
        if (reconcile) void readStatusRef.current();
        else if (poll) schedule();
      }
    }
  };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; clearPoll(); controller.current?.abort(); };
  }, []);
  useEffect(() => {
    if (inFlight(job)) schedule(0);
    return clearPoll;
  }, [job.status, job.execution?.epoch, job.execution?.state, job.execution?.action]);
  useEffect(() => {
    setNow(Date.now());
    if (!Number.isFinite(expiry) || expiry <= Date.now()) return;
    const timeout = setTimeout(() => setNow(Date.now()), Math.min(2147483647, expiry - Date.now() + 1));
    return () => clearTimeout(timeout);
  }, [expiry]);
  const available = Boolean(job.recovery || job.execution || job.firstFailure);
  if (!available && !job.firstFailure) return null;
  return <div className="generation-recovery" aria-label="原任务恢复" data-recovery-job={job.id} aria-busy={Boolean(working)}>
    {firstFailure.current && <p role="alert">首次失败：{firstFailure.current}</p>}
    {job.execution && <p role="status">{actions[job.execution.action] || '原任务操作'} · 第 {epoch(job)} 次执行 · {job.status === 'queued' ? '排队中' : inFlight(job) ? '进行中' : job.execution.state === 'halted' ? '已暂停' : '当前执行已停止'}</p>}
    {job.persistence?.pending && <p role="status">{reasons.persistence_pending}</p>}
    {job.recovery?.reason && <p>{reasonText(job.recovery.reason)}</p>}
    {job.recovery?.blockedReason && <p role="status">{reasonText(job.recovery.blockedReason)}</p>}
    {expired && <p role="status">{reasons.expired}</p>}
    {Number.isFinite(expiry) && <p className="muted">本地恢复材料保留至 <time dateTime={job.recovery.expiresAt}>{new Date(expiry).toLocaleString()}</time>，提供方任务与链接的有效期可能不同。</p>}
    {job.recovery?.canResume === true && <button type="button" className="button secondary" disabled={Boolean(working) || !allowed('resume')} onClick={() => recover('resume')}>{actions.resume}</button>}
    {job.recovery?.canRetrySave === true && <button type="button" className="button secondary" disabled={Boolean(working) || !allowed('retry_save')} onClick={() => recover('retry_save')}>{actions.retry_save}</button>}
    <button type="button" className="button secondary" disabled={Boolean(working) || !owns(job)} onClick={readStatus}>查询原任务状态</button>
    {working && <p role="status">{working === 'read' ? '正在查询原任务状态…' : `正在提交「${actions[working]}」操作…`}</p>}
    {uncertain && <p role="status">尚无法确认原任务操作是否已接受。正在保留原任务编号进行状态核对；不会自动重复提交，请继续查询原任务状态。</p>}
    {operationError && <p role="alert">本次操作：{operationError}</p>}
    {readError && <p role="alert">状态查询：{readError}</p>}
    <p className="muted">这些操作只处理原任务，完成后仍需预览并明确采纳。取消仅停止本地等待与下载，远端任务可能继续运行并计费。</p>
  </div>;
}
