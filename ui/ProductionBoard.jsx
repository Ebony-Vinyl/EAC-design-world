import React, { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Clapperboard, Plus, Trash2 } from 'lucide-react';
import Dialog from './Dialog.jsx';
import MotionGuide from './MotionGuide.jsx';
import { api, downloadUrl, fileUrl, jobNames, resultWarnings, statusNames } from './api.js';
import './production-board.css';

const stageNames = { pending: '待处理', ready: '已就绪', blocked: '待补全', running: '进行中', failed: '失败', completed: '已完成' };
const copyShots = project => structuredClone(project.production?.shots || []);

function shotsFromTimeline(project) {
  const assetFor = clip => (project.assets || []).find(asset => asset.id === clip.assetId || asset.path === clip.path);
  const clips = (project.clips || []).filter(clip => (clip.kind || assetFor(clip)?.kind) !== 'audio')
    .sort((first, second) => (first.start ?? 0) - (second.start ?? 0));
  if (!clips.length || clips.length > 128) throw new Error('当前时间线需要有 1 至 128 个画面片段。');
  let end = 0;
  return clips.map((clip, index) => {
    const asset = assetFor(clip);
    const kind = clip.kind || asset?.kind;
    const start = clip.start ?? end;
    const sourceIn = kind === 'image' ? 0 : clip.sourceIn ?? 0;
    if (!['video', 'image'].includes(kind) || !Number.isFinite(clip.duration) || clip.duration < 0.1
      || !Number.isFinite(sourceIn) || sourceIn < 0 || sourceIn > 3600) throw new Error('时间线包含无效的画面、时长或素材入点，请先在时间线中检查。');
    if ((clip.speed ?? 1) !== 1 || !Number.isFinite(start) || Math.abs(start - end) > 1 / (project.fps || 30)) {
      throw new Error('分镜仅支持连续、无叠轨且无变速的画面。请在设计工作台的「视频剪辑」中继续精修，或手动添加分镜。');
    }
    end = start + clip.duration;
    if (end > 3600) throw new Error('分镜总时长不能超过 3600 秒。');
    return { id: crypto.randomUUID(), description: (clip.description || clip.title || clip.name || asset?.name
      || clip.path?.split(/[\\/]/).pop() || `镜头 ${index + 1}`).slice(0, 1000),
    narration: (clip.narration || '').slice(0, 2000), duration: clip.duration, assetId: asset?.id || null, sourceIn };
  });
}

function checkedBoard(result, project) {
  if (result?.project?.id !== project.id || !Number.isFinite(result.project.revision)
    || result.project.revision < project.revision || !Array.isArray(result.stages)
    || !Array.isArray(result.missingAssets)
    || ['planApproved', 'readyToAssemble', 'timelineReady', 'renderCurrent', 'deliveryApproved'].some(key => typeof result[key] !== 'boolean')) {
    throw new Error('制作状态返回不完整或已过时，请重试。');
  }
  return result;
}

export default function ProductionBoard({ project, jobs = [], busy, onProject, onJob, onNavigate, onCreated, onOpen, connected = true, quality }) {
  if (!project) return <section className="workflow-step production-board" aria-label="制作看板"><p className="muted">先创建或选择项目，再开始分镜制作。</p></section>;
  return <ProjectBoard key={project.id} project={project} jobs={jobs} busy={busy} onProject={onProject} onJob={onJob} onNavigate={onNavigate} onCreated={onCreated} onOpen={onOpen} connected={connected} quality={quality} />;
}

function ProjectBoard({ project, jobs = [], busy, onProject, onJob, onNavigate, onCreated, onOpen, connected = true, quality }) {
  const [draft, setDraft] = useState(() => copyShots(project));
  const [baseRevision, setBaseRevision] = useState(project.revision);
  const [dirty, setDirty] = useState(false);
  const [board, setBoard] = useState(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState('');
  const [dialog, setDialog] = useState(null);
  const [planNote, setPlanNote] = useState('');
  const [deliveryNote, setDeliveryNote] = useState('');
  const dirtyRef = useRef(false);
  const submitting = useRef(false);
  const mounted = useRef(false);
  const readSequence = useRef(0);
  const readController = useRef(null);
  const writeController = useRef(null);
  const currentProject = board?.project.revision >= project.revision ? board.project : project;
  const jobsKey = JSON.stringify(jobs.map(job => [job.id, job.status, job.progress, job.stage]));
  const locked = Boolean(busy) || Boolean(pending) || (loading && !board) || !connected;
  const statusReady = Boolean(board && board.project.revision === currentProject.revision && !loading && !readError && connected);
  const assets = (currentProject.assets || []).filter(asset => ['video', 'image'].includes(asset.kind));
  const narration = draft.map(shot => shot.narration).filter(Boolean).join('\n');
  const output = currentProject.lastOutput;
  const warnings = resultWarnings(output);
  const activeJobs = jobs.filter(job => (!job.projectId || job.projectId === project.id) && ['queued', 'running'].includes(job.status));
  const renderRunning = activeJobs.some(job => ['render', 'produce'].includes(job.type))
    || ['queued', 'running'].includes(board?.latestJob?.status);
  const canAssemble = statusReady && board.readyToAssemble && !dirty && !locked && !renderRunning;
  const canRender = statusReady && board.timelineReady && board.planApproved && !dirty && !locked && !renderRunning;
  const canDeliver = statusReady && board.renderCurrent && !board.deliveryApproved && Boolean(output?.path)
    && !dirty && !locked && !activeJobs.length && !renderRunning && deliveryNote.trim().length > 0 && deliveryNote.length <= 2000;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      readSequence.current += 1;
      readController.current?.abort();
      writeController.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (dirtyRef.current || submitting.current) return;
    setDraft(copyShots(currentProject));
    setBaseRevision(currentProject.revision);
  }, [currentProject, dirty]);

  useEffect(() => {
    if (!connected) { setLoading(false); return; }
    if (submitting.current) return;
    const controller = new AbortController();
    readController.current = controller;
    const sequence = ++readSequence.current;
    setLoading(true);
    setReadError('');
    api(`/projects/${encodeURIComponent(project.id)}/production`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) })
      .then(result => {
        if (!controller.signal.aborted && sequence === readSequence.current) setBoard(checkedBoard(result, project));
      })
      .catch(err => {
        if (!controller.signal.aborted && sequence === readSequence.current) setReadError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted && sequence === readSequence.current) setLoading(false);
      });
    return () => controller.abort();
  }, [project.id, project.revision, jobsKey, connected, quality, refresh, pending]);

  const edit = change => {
    if (locked || submitting.current) return;
    if (!dirtyRef.current) setBaseRevision(currentProject.revision);
    dirtyRef.current = true;
    setDirty(true);
    setError('');
    setNotice('');
    setDraft(change);
  };
  const update = (id, key, value) => edit(rows => rows.map(shot => shot.id === id ? { ...shot, [key]: value } : shot));
  const move = (index, offset) => edit(rows => {
    const next = [...rows];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    return next;
  });
  const importTimeline = () => {
    if (locked || submitting.current) return;
    try {
      const shots = shotsFromTimeline(currentProject);
      edit(shots);
      setBaseRevision(currentProject.revision);
      setDialog(null);
      setNotice('已从当前时间线建立待保存分镜。请检查后保存并人工确认；当前剪辑与成片未改变。');
    } catch (err) { setDialog(null); setError(err.message); }
  };

  const submit = async action => {
    if (locked || submitting.current) return;
    if (['plan', 'delivery', 'assemble', 'render', 'voice'].includes(action) && dirtyRef.current) return;
    if (action === 'plan' && (!statusReady || !draft.length || board.planApproved)) return;
    if (action === 'delivery' && !canDeliver) return;
    if (action === 'assemble' && !canAssemble) return;
    if (action === 'render' && !canRender) return;
    if (action === 'voice' && (!narration.trim() || !onJob)) return;
    if (action === 'save-plan' && (!dirtyRef.current || draft.some(shot => !shot.description.trim()
      || shot.duration === '' || !Number.isFinite(Number(shot.duration)) || Number(shot.duration) <= 0
      || shot.sourceIn === '' || !Number.isFinite(Number(shot.sourceIn)) || Number(shot.sourceIn) < 0))) {
      setError('每个分镜需要画面说明、有效的正时长和非负素材入点。');
      return;
    }
    submitting.current = true;
    readController.current?.abort();
    readSequence.current += 1;
    const controller = new AbortController();
    writeController.current = controller;
    setLoading(false);
    setPending(action);
    setError('');
    setNotice('');
    try {
      if (['render', 'voice'].includes(action)) {
        const result = await (action === 'voice' ? onJob('voice', { text: narration }) : onJob('render'));
        if (!mounted.current || controller.signal.aborted) return;
        if (result === false) throw new Error('任务未提交，请查看任务错误后重试。');
        setNotice('已请求提交任务，请以任务队列中的状态为准。');
      } else {
        const review = ['plan', 'delivery'].includes(action);
        const body = review ? { stage: action, revision: currentProject.revision, note: action === 'plan' ? planNote : deliveryNote }
          : action === 'save-plan' ? { action, revision: baseRevision, shots: draft.map(shot => ({ ...shot, duration: Number(shot.duration), sourceIn: Number(shot.sourceIn) })) }
            : { action, revision: currentProject.revision };
        const result = checkedBoard(await api(`/projects/${encodeURIComponent(project.id)}/production${review ? '/review' : ''}`, {
          ...(action === 'reload' ? {} : { method: 'POST', body }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
        }), currentProject);
        if (!mounted.current || controller.signal.aborted) return;
        setBoard(result);
        if (['save-plan', 'reload'].includes(action)) {
          setDraft(copyShots(result.project));
          setBaseRevision(result.project.revision);
          dirtyRef.current = false;
          setDirty(false);
        }
        onProject?.(result.project);
        setDialog(null);
        setNotice(action === 'assemble' ? '已按分镜生成时间线，可继续精修；渲染需另行提交。'
          : action === 'reload' ? '已重载保存稿。' : action === 'save-plan' ? '分镜方案已保存，请人工确认方案。' : '人工确认已记录。');
      }
    } catch (err) {
      if (mounted.current && !controller.signal.aborted) setError(`${err.message}${dirtyRef.current ? ' 未保存分镜仍保留；可刷新制作状态，或确认丢弃后重载已保存稿。' : ''}`);
    } finally {
      if (mounted.current && !controller.signal.aborted) {
        submitting.current = false;
        setPending('');
      }
    }
  };

  return <section className="workflow-step production-board" aria-label="制作看板" aria-busy={loading || Boolean(pending)}>
    <div className="step-heading"><span><Clapperboard size={18} /></span><div><h2>分镜制作看板</h2><p>保存方案 → 人工确认 → 绑定真实素材 → 生成时间线 → 渲染审片</p></div></div>
    <div className="section-toolbar"><p className="muted" role="status">{dirty ? `有未保存分镜 · 编辑基于 r${baseRevision}` : `已保存修订 r${currentProject.revision}`} · {draft.length} 个分镜</p>
      <button type="button" className="button ghost" disabled={locked} onClick={() => setRefresh(value => value + 1)}>刷新制作状态</button></div>
    {onNavigate && <nav className="button-row production-actions" aria-label="项目制作入口">{[['assets', '导入素材'], ['jobs', '查看项目任务']].map(([target, label]) => <button key={target} type="button" className="button secondary" disabled={locked || dirty} onClick={() => onNavigate(target)}>{label}</button>)}</nav>}
    {onNavigate && dirty && <p className="muted">先保存分镜，或重载已保存稿，再前往素材或任务页面。</p>}
    {!connected && <p className="inline-error" role="alert">服务未连接，草稿仍保留；连接恢复后可继续。</p>}
    {loading && <p className="muted" role="status">正在读取制作状态…</p>}
    {pending && <p className="muted" role="status">{pending === 'save-plan' ? '正在保存分镜…' : '正在提交，请稍候…'}</p>}
    {readError && <div className="production-message" role="alert"><p>制作状态读取失败：{readError}</p><button type="button" className="button secondary" disabled={locked} onClick={() => setRefresh(value => value + 1)}>重试读取制作状态</button></div>}
    {board && !statusReady && <p className="muted">以下为上次读取的制作阶段，请以刷新成功后的状态为准。</p>}
    {board && <ol className="production-stages" aria-label="制作阶段">{board.stages.map(stage => <li key={stage.id} data-status={stage.status}><strong>{stage.label}</strong><span>{stageNames[stage.status] || '状态未知'}</span><p>{stage.detail}</p></li>)}</ol>}
    {dirty && currentProject.revision !== baseRevision && <p className="inline-error" role="alert">项目已更新到 r{currentProject.revision}，当前分镜仍基于 r{baseRevision}。草稿已保留；过时修订的保存会被服务端拒绝，请刷新状态或显式重载保存稿。</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {notice && <p className="production-message" role="status">{notice}</p>}
    <fieldset className="production-draft" disabled={locked} aria-label="分镜草稿">
      {!draft.length && <p className="muted">尚无分镜。添加画面说明与旁白，再绑定项目内的真实视频或图片。</p>}
      {draft.map((shot, index) => {
        const asset = assets.find(item => item.id === shot.assetId);
        return <article key={shot.id} className="production-shot" aria-label={`分镜 ${index + 1}`}>
          <div className="section-toolbar"><h3>分镜 {index + 1}</h3><div className="button-row">
            <button type="button" className="icon-button" aria-label={`上移分镜 ${index + 1}`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={16} /></button>
            <button type="button" className="icon-button" aria-label={`下移分镜 ${index + 1}`} disabled={index === draft.length - 1} onClick={() => move(index, 1)}><ArrowDown size={16} /></button>
            <button type="button" className="icon-button" aria-label={`删除分镜 ${index + 1}`} onClick={() => edit(rows => rows.filter(row => row.id !== shot.id))}><Trash2 size={16} /></button>
          </div></div>
          <div className="production-shot-content"><div className="production-shot-fields">
            <label>画面说明<textarea aria-label={`分镜 ${index + 1} 画面说明`} rows={2} maxLength={1000} value={shot.description} onChange={event => update(shot.id, 'description', event.target.value)} /></label>
            <label>分镜旁白 · 可选<textarea aria-label={`分镜 ${index + 1} 旁白`} rows={2} maxLength={2000} value={shot.narration || ''} onChange={event => update(shot.id, 'narration', event.target.value)} /></label>
            <div className="form-row"><label>时长 / 秒<input aria-label={`分镜 ${index + 1} 时长`} type="number" min={0.1} max={3600} step={0.1} value={shot.duration} onChange={event => update(shot.id, 'duration', event.target.value)} /></label>
              <label>素材入点 / 秒<input aria-label={`分镜 ${index + 1} 素材入点`} type="number" min={0} max={3600} step={0.1} disabled={asset?.kind === 'image'} value={shot.sourceIn ?? 0} onChange={event => update(shot.id, 'sourceIn', event.target.value)} /></label></div>
            <label>项目画面素材<select aria-label={`分镜 ${index + 1} 素材`} value={shot.assetId || ''} onChange={event => {
              const selected = assets.find(item => item.id === event.target.value);
              edit(rows => rows.map(row => row.id === shot.id ? { ...row, assetId: selected?.id || null, sourceIn: selected?.kind === 'image' ? 0 : row.sourceIn } : row));
            }}><option value="">暂不绑定素材</option>{shot.assetId && !asset && <option value={shot.assetId} disabled>原素材已不可用</option>}{assets.map(item => <option key={item.id} value={item.id}>{item.name || item.path?.split(/[\\/]/).pop() || item.id} · {item.kind === 'image' ? '图片' : '视频'}</option>)}</select></label>
          </div><div className="production-shot-preview">
            {asset?.path ? asset.kind === 'image' ? <img src={fileUrl(asset.path)} alt={`分镜 ${index + 1} 素材预览`} />
              : <video key={asset.path} src={fileUrl(asset.path)} aria-label={`分镜 ${index + 1} 素材预览`} controls preload="metadata" />
              : <p className="muted">未绑定可预览的真实素材，请选择项目视频或图片。</p>}
          </div></div>
        </article>;
      })}
      <button type="button" className="button secondary" onClick={() => edit(rows => [...rows, { id: crypto.randomUUID(), description: '', narration: '', duration: 4, assetId: null, sourceIn: 0 }])}><Plus size={15} />添加分镜</button>
    </fieldset>
    <div className="button-row production-actions"><button type="button" className="button secondary" disabled={locked || !currentProject.clips?.length} onClick={() => setDialog('timeline')}>从当前时间线建立分镜</button>
      <button type="button" className="button primary" disabled={!dirty || locked} onClick={() => submit('save-plan')}>保存分镜方案</button>
      <button type="button" className="button ghost" disabled={locked} onClick={() => setDialog('reload')}>重载已保存稿</button>
      {onJob && <button type="button" className="button secondary" disabled={locked || dirty || !narration.trim()} onClick={() => submit('voice')}>合成分镜旁白</button>}</div>
    <p className="muted">分镜旁白是文案，合成任务完成后才有真实配音。未保存草稿不会进入时间线或渲染。</p>
    {board?.missingAssets.length > 0 && <div className="production-message"><strong>已保存方案待补素材</strong><ul>{board.missingAssets.map(item => <li key={item.shotId}>{item.description || item.shotId}</li>)}</ul></div>}
    <div className="production-review"><h3>方案人工确认</h3><p className="muted">请检查已保存方案的画面、旁白、顺序和时长。确认由你显式提交，保存和生成均不会代替人工审批。</p>
      {dirty && <p className="muted">请先保存分镜草稿，再确认方案、生成时间线或提交渲染。</p>}
      <label>方案确认说明 · 可选<textarea aria-label="方案确认说明" rows={2} maxLength={2000} disabled={locked} value={planNote} onChange={event => setPlanNote(event.target.value)} /></label>
      <div className="button-row"><button type="button" className="button secondary" disabled={locked || dirty || !statusReady || !draft.length || board.planApproved} onClick={() => submit('plan')}>确认分镜方案</button>
        <button type="button" className="button secondary" disabled={!canAssemble} onClick={() => currentProject.clips?.length ? setDialog('assemble') : submit('assemble')}>按分镜生成时间线</button>
        <button type="button" className="button primary" disabled={!canRender || !onJob} onClick={() => submit('render')}>{['failed', 'cancelled'].includes(board?.latestJob?.status) ? '重试渲染成片' : '渲染成片'}</button></div>
      {currentProject.production?.planApproval && <p className="production-message">{board?.planApproved && statusReady ? '当前方案已人工确认' : '历史方案确认（当前状态以制作阶段为准）'} · {currentProject.production.planApproval.at}<br />{currentProject.production.planApproval.note || '未填写方案说明'}</p>}
    </div>
    {board?.latestJob && <div className="production-message" role={['failed', 'cancelled'].includes(board.latestJob.status) ? 'alert' : 'status'}><strong>最近任务：{jobNames[board.latestJob.type] || board.latestJob.type} · {statusNames[board.latestJob.status] || board.latestJob.status}</strong>
      {board.latestJob.stage && <p>{board.latestJob.stage}</p>}{board.latestJob.error && <p>{typeof board.latestJob.error === 'string' ? board.latestJob.error : JSON.stringify(board.latestJob.error)}</p>}
      {['failed', 'cancelled'].includes(board.latestJob.status) && <p>已有素材与输出仍保留，满足方案与时间线条件后可重试渲染。</p>}</div>}
    <div className="production-review"><h3>真实成片与人工审片</h3>
      {output?.path ? <>
        <p className="production-message" role="status">{statusReady && board.renderCurrent ? '当前成片' : '旧成片或状态未确认：内容可能已过时，不能确认交付。'}</p>
        <video className="production-output" key={output.path} src={fileUrl(output.path)} aria-label="最终成片预览" controls preload="metadata" />
        {output.review?.path && <a href={fileUrl(output.review.path)} target="_blank" rel="noreferrer"><img className="production-output" src={fileUrl(output.review.path)} alt="成片审片图" /></a>}
        <div className="button-row"><a className="button secondary" href={downloadUrl(output.path)} download>下载成片</a>{output.review?.path && <a className="button ghost" href={downloadUrl(output.review.path)} download>下载审片图</a>}</div>
        <p className="muted">技术质检：{output.qa?.ok === true ? '通过' : output.qa?.ok === false ? '未通过' : '未确认'}。技术质检不能代替对画面、文字、声音、版权和叙事的人工审片。</p>
        {warnings.length > 0 && <ul className="production-warnings" aria-label="成片质检提醒">{warnings.map(message => <li key={message}>{message}</li>)}</ul>}
        <label>审片记录 · 必填 1–2000 字<textarea aria-label="成片审片记录" rows={3} maxLength={2000} required disabled={locked} value={deliveryNote} onChange={event => setDeliveryNote(event.target.value)} /></label>
        <button type="button" className="button primary" disabled={!canDeliver} onClick={() => submit('delivery')}>确认成片交付</button>
        {currentProject.production?.deliveryApproval && <p className="production-message">{statusReady && board.deliveryApproved ? '当前成片已确认交付' : '历史成片审片记录'} · {currentProject.production.deliveryApproval.at}<br />{currentProject.production.deliveryApproval.note}</p>}
      </> : <p className="muted">尚无真实成片。生成时间线并提交渲染后，再观看输出与审片图。</p>}
    </div>
    <MotionGuide project={currentProject} busy={locked} dirty={dirty} connected={connected} onProject={onProject} onCreated={onCreated} onOpen={onOpen} />
    {dialog && <Dialog title={dialog === 'reload' ? '重载已保存分镜' : dialog === 'timeline' ? '从时间线建立分镜草稿' : '替换已保存时间线'} onClose={() => { if (!submitting.current) setDialog(null); }}>
      <div className="production-dialog-body"><p>{dialog === 'reload' ? '将丢弃当前未保存的分镜草稿，并重新读取已保存方案。确认继续？' : dialog === 'timeline'
        ? '将用当前顺序时间线的画面说明、旁白文案、时长、素材和入点替换分镜草稿。当前时间线、字幕、配乐与成片保持不变；不会自动保存或审批。以后重新生成时间线会重置片段音量、轨道和效果，请重新精修。确认继续？'
        : '将按当前已保存分镜替换已保存时间线，原时间线保留在项目历史中。此操作不会自动渲染。确认继续？'}</p></div>
      <footer className="dialog-footer"><button type="button" className="button secondary" disabled={locked} onClick={() => setDialog(null)}>取消</button><button type="button" className="button primary" disabled={locked || (dialog === 'assemble' && !canAssemble)} onClick={() => dialog === 'timeline' ? importTimeline() : submit(dialog === 'reload' ? 'reload' : 'assemble')}>{dialog === 'reload' ? '丢弃草稿并重载' : dialog === 'timeline' ? '替换分镜草稿' : '按分镜生成时间线'}</button></footer>
    </Dialog>}
  </section>;
}
