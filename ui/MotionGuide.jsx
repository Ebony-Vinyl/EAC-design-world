import React, { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import './motion-guide.css';

const noteFields = [
  ['transitions', '转场提示'],
  ['soundCues', '声音提示'],
  ['replacements', '素材替换要求'],
  ['brandKit', 'Brand Kit'],
  ['approvedFacts', '已确认产品事实'],
];
const sourceNames = { plan: '已保存分镜方案', timeline: '已保存时间线' };
const guideDrafts = new Map();
const draftKey = projectId => `eac:motion-guide-draft:${projectId}`;

function readGuideDraft(projectId) {
  if (guideDrafts.has(projectId)) return guideDrafts.get(projectId);
  try {
    const saved = JSON.parse(sessionStorage.getItem(draftKey(projectId)) || 'null');
    if (!saved || !Number.isSafeInteger(saved.baseRevision) || saved.baseRevision < 1
      || !['', 'plan', 'timeline'].includes(saved.draft?.source)
      || noteFields.some(([key]) => typeof saved.draft.notes?.[key] !== 'string')
      || ['artifactId', 'designRevision'].some(key => typeof saved.draft[key] !== 'string')) return null;
    const draft = {
      guideId: typeof saved.draft.guideId === 'string' ? saved.draft.guideId : '',
      source: saved.draft.source,
      notes: Object.fromEntries(noteFields.map(([key]) => [key, saved.draft.notes[key]])),
      artifactId: saved.draft.artifactId,
      designRevision: saved.draft.designRevision,
      designName: typeof saved.draft.designName === 'string' ? saved.draft.designName : '',
    };
    const restored = { draft, baseRevision: saved.baseRevision };
    guideDrafts.set(projectId, restored);
    return restored;
  } catch { return null; }
}

function storeGuideDraft(projectId, draft, baseRevision) {
  const saved = { draft, baseRevision };
  guideDrafts.set(projectId, saved);
  try { sessionStorage.setItem(draftKey(projectId), JSON.stringify(saved)); } catch { /* Keep the in-memory draft when browser storage is unavailable. */ }
}

function clearGuideDraft(projectId) {
  guideDrafts.delete(projectId);
  try { sessionStorage.removeItem(draftKey(projectId)); } catch { /* Browser storage may be unavailable. */ }
}

function sourcesFor(project) {
  return {
    plan: Boolean(project.production?.shots?.length),
    timeline: (project.clips || []).some(clip => {
      const kind = clip.kind || (project.assets || []).find(asset => asset.id === clip.assetId || asset.path === clip.path)?.kind;
      return kind === 'video' || kind === 'image';
    }),
  };
}

function draftFrom(guide, project) {
  const sources = sourcesFor(project);
  const origin = guide ? null : project.motionGuideOrigin;
  const notes = guide?.notes || origin?.guideNotes?.notes || {};
  const reference = guide ? guide.designReference : origin?.designReference;
  const source = guide?.source?.kind && sources[guide.source.kind]
    ? guide.source.kind
    : sources.plan ? 'plan' : sources.timeline ? 'timeline' : '';
  return {
    guideId: guide?.id || '',
    source,
    notes: Object.fromEntries(noteFields.map(([key]) => [key, typeof notes[key] === 'string' ? notes[key] : ''])),
    artifactId: reference?.artifactId || '',
    designRevision: reference?.revision == null ? '' : String(reference.revision),
    designName: reference?.name || reference?.artifactName || '',
  };
}

function checkedView(result, projectId) {
  if (result?.project?.id !== projectId || !Number.isSafeInteger(result.project.revision)
    || typeof result.markdown !== 'string' || typeof result.stale !== 'boolean' || !Array.isArray(result.versions)
    || !(result.guide === null || (typeof result.guide?.id === 'string' && result.guide.id
      && ['plan', 'timeline'].includes(result.guide.source?.kind)))
    || result.versions.some(item => typeof item?.id !== 'string' || !item.id)) {
    throw new Error('指南返回不完整，请刷新后重试。');
  }
  return result;
}

function dateLabel(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-CN');
}

export default function MotionGuide({ project, busy = false, dirty = false, connected = true, onProject, onCreated, onOpen }) {
  if (!project) return <section className="motion-guide" aria-label="Motion.md 创作指南"><p className="muted">请选择工程，再编写 Motion.md 创作指南。</p></section>;
  return <ProjectMotionGuide key={project.id} project={project} busy={busy} dirty={dirty} connected={connected} onProject={onProject} onCreated={onCreated} onOpen={onOpen} />;
}

function ProjectMotionGuide({ project, busy, dirty, connected, onProject, onCreated, onOpen }) {
  const [restored] = useState(() => readGuideDraft(project.id));
  const [expanded, setExpanded] = useState(false);
  const [readResult, setReadResult] = useState(null);
  const [requestedGuideId, setRequestedGuideId] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [designState, setDesignState] = useState(null);
  const [loading, setLoading] = useState(false);
  const [designLoading, setDesignLoading] = useState(false);
  const [pending, setPending] = useState('');
  const [readError, setReadError] = useState('');
  const [designError, setDesignError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState(() => restored?.draft || draftFrom(null, project));
  const [draftDirty, setDraftDirty] = useState(Boolean(restored));
  const [baseRevision, setBaseRevision] = useState(restored?.baseRevision ?? project.revision);
  const [confirmReload, setConfirmReload] = useState(false);
  const [newTitle, setNewTitle] = useState(() => `${project.title || '未命名项目'} · 分镜工程`.slice(0, 160));
  const [created, setCreated] = useState(null);
  const mounted = useRef(false);
  const submitting = useRef(false);
  const dirtyRef = useRef(Boolean(restored));
  const draftRef = useRef(draft);
  const baseRevisionRef = useRef(restored?.baseRevision ?? project.revision);
  const latestProject = useRef(project);
  const selection = useRef(requestedGuideId);
  const callbacks = useRef({ onProject, onCreated, onOpen });
  const readController = useRef(null);
  const designController = useRef(null);
  const writeController = useRef(null);
  const readSequence = useRef(0);
  const designSequence = useRef(0);
  const writeSequence = useRef(0);
  const readCache = useRef(null);
  const designCache = useRef(null);

  if (project.revision >= latestProject.current.revision) latestProject.current = project;
  selection.current = requestedGuideId;
  callbacks.current = { onProject, onCreated, onOpen };

  const currentProject = latestProject.current;
  const view = readResult?.data;
  const selectionMatches = Boolean(view && readResult.selection === requestedGuideId);
  const guide = selectionMatches ? view.guide : null;
  const locked = Boolean(busy || pending || loading || !connected);
  const viewReady = selectionMatches && view.project.revision === currentProject.revision && !readError;
  const sources = sourcesFor(currentProject);
  const notesTooLong = noteFields.some(([key]) => draft.notes[key].length > 4000);
  const hasReference = Boolean(draft.artifactId.trim() || draft.designRevision);
  const referenceInvalid = hasReference && (!draft.artifactId.trim() || !draft.designRevision.trim()
    || !Number.isSafeInteger(Number(draft.designRevision)) || Number(draft.designRevision) < 1);
  const canSave = !locked && !dirty && viewReady && Boolean(sources[draft.source]) && !notesTooLong && !referenceInvalid;
  const canReuse = !locked && !dirty && viewReady && Boolean(guide?.id) && Boolean(newTitle.trim()) && newTitle.length <= 160;
  const canOpen = !locked && !dirty && !draftDirty && Boolean(created?.id) && typeof onOpen === 'function';

  const designItems = (designState?.projects || []).flatMap(designProject => (designProject.artifacts || []).map(artifact => ({
    ...artifact,
    projectTitle: designProject.title || '未命名设计项目',
    projectId: designProject.id,
  })));
  const selectedDesign = designItems.find(item => item.id === draft.artifactId);
  const designRevisions = selectedDesign?.revisions || [];

  const installDraft = (savedGuide, savedProject) => {
    const next = draftFrom(savedGuide, savedProject);
    draftRef.current = next;
    setDraft(next);
    dirtyRef.current = false;
    setDraftDirty(false);
    baseRevisionRef.current = savedProject.revision;
    setBaseRevision(savedProject.revision);
    setConfirmReload(false);
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      readSequence.current += 1;
      designSequence.current += 1;
      writeSequence.current += 1;
      readController.current?.abort();
      designController.current?.abort();
      writeController.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!connected) {
      readCache.current = null;
      setLoading(false);
      return undefined;
    }
    if (!expanded || pending || submitting.current) {
      setLoading(false);
      return undefined;
    }
    if (readCache.current?.selection === requestedGuideId && readCache.current.refresh === refresh
      && readCache.current.revision >= latestProject.current.revision) {
      setLoading(false);
      return undefined;
    }

    const controller = new AbortController();
    readController.current = controller;
    const sequence = ++readSequence.current;
    const currentRead = () => mounted.current && !controller.signal.aborted && sequence === readSequence.current
      && selection.current === requestedGuideId && !submitting.current;
    const guideQuery = requestedGuideId ? `?guideId=${encodeURIComponent(requestedGuideId)}` : '';
    setLoading(true);
    setReadError('');
    api(`/projects/${encodeURIComponent(project.id)}/production/guide${guideQuery}`, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
    }).then(result => {
      if (!currentRead()) return;
      const next = checkedView(result, project.id);
      if (next.project.revision < latestProject.current.revision) throw new Error('项目已更新，请刷新指南后继续。');
      if (requestedGuideId && next.guide?.id !== requestedGuideId) throw new Error('未读到所选指南，请重试。');
      latestProject.current = next.project;
      readCache.current = { selection: requestedGuideId, refresh, revision: next.project.revision };
      setReadResult({ data: next, selection: requestedGuideId });
      if (!dirtyRef.current) installDraft(next.guide, next.project);
    }).catch(failure => {
      if (currentRead()) setReadError(failure.name === 'TimeoutError' ? '读取指南超时，请重试。' : failure.message);
    }).finally(() => {
      if (currentRead()) setLoading(false);
    });
    return () => controller.abort();
  }, [expanded, connected, project.id, project.revision, requestedGuideId, refresh, pending]);

  useEffect(() => {
    if (!connected) designCache.current = null;
    if (!expanded || !connected || pending || submitting.current || designCache.current === refresh) {
      setDesignLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    designController.current = controller;
    const sequence = ++designSequence.current;
    const currentRead = () => mounted.current && !controller.signal.aborted && sequence === designSequence.current && !submitting.current;
    setDesignLoading(true);
    setDesignError('');
    api('/design/state', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) }).then(result => {
      if (!currentRead()) return;
      if (!Array.isArray(result?.projects)) throw new Error('设计文档返回不完整，请重试。');
      designCache.current = refresh;
      setDesignState(result);
    }).catch(failure => {
      if (currentRead()) setDesignError(failure.name === 'TimeoutError' ? '读取设计文档超时，请重试。' : failure.message);
    }).finally(() => {
      if (currentRead()) setDesignLoading(false);
    });
    return () => controller.abort();
  }, [expanded, connected, project.id, refresh, pending]);

  const edit = change => {
    if (locked || !viewReady || submitting.current) return;
    if (!dirtyRef.current) {
      baseRevisionRef.current = latestProject.current.revision;
      setBaseRevision(baseRevisionRef.current);
    }
    dirtyRef.current = true;
    setDraftDirty(true);
    const next = { ...draftRef.current, ...change(draftRef.current) };
    draftRef.current = next;
    setDraft(next);
    storeGuideDraft(project.id, next, baseRevisionRef.current);
    setConfirmReload(false);
    setError('');
    setNotice('');
  };

  const reloadDraft = () => {
    if (locked || !viewReady || submitting.current) return;
    if (dirtyRef.current && !confirmReload) {
      setConfirmReload(true);
      return;
    }
    clearGuideDraft(project.id);
    installDraft(guide, currentProject);
    setError('');
    setNotice(guide ? '已载入所选指南的备注、来源和设计引用。' : currentProject.motionGuideOrigin ? '已重载创建工程时保留的创作备注。' : '已重载空白指南备注。');
  };

  const submit = async (action, event) => {
    event?.preventDefault();
    if (!expanded || submitting.current || (action === 'save-guide' ? !canSave : !canReuse)) return;
    const guideId = guide?.id;
    const body = action === 'save-guide' ? {
      action,
      revision: dirtyRef.current ? baseRevisionRef.current : latestProject.current.revision,
      source: draft.source,
      notes: { ...draft.notes },
      ...(hasReference ? { designReference: { artifactId: draft.artifactId.trim(), revision: Number(draft.designRevision) } } : {}),
    } : { action, revision: latestProject.current.revision, guideId, title: newTitle.trim() };

    submitting.current = true;
    readController.current?.abort();
    designController.current?.abort();
    readSequence.current += 1;
    designSequence.current += 1;
    const sequence = ++writeSequence.current;
    const controller = new AbortController();
    writeController.current = controller;
    const currentWrite = () => mounted.current && !controller.signal.aborted && sequence === writeSequence.current;
    setLoading(false);
    setPending(action);
    setError('');
    setNotice('');
    setConfirmReload(false);
    try {
      const result = await api(`/projects/${encodeURIComponent(project.id)}/production`, {
        method: 'POST',
        body,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
      });
      if (!currentWrite()) return;
      if (action === 'save-guide') {
        const next = checkedView(result, project.id);
        if (!next.guide) throw new Error('保存后未读到指南，请刷新核对；当前填写内容仍保留。');
        if (next.project.revision < latestProject.current.revision) {
          readCache.current = null;
          setRefresh(value => value + 1);
          setNotice('指南已保存，项目随后又有更新。当前备注已保留，正在重新读取指南，请核对后继续。');
          return;
        }
        latestProject.current = next.project;
        selection.current = '';
        setRequestedGuideId('');
        readCache.current = { selection: '', refresh, revision: next.project.revision };
        setReadResult({ data: next, selection: '' });
        setReadError('');
        clearGuideDraft(project.id);
        installDraft(next.guide, next.project);
        callbacks.current.onProject?.(next.project);
        setNotice(`已保存指南 v${next.guide.version}，可查看或下载 Motion.md。`);
      } else {
        if (!result?.project?.id || result.project.id === project.id || result.project.revision !== 1
          || result.sourceProjectId !== project.id || result.guideId !== guideId) {
          throw new Error('新工程返回不完整，请刷新工程列表核对。');
        }
        setCreated(result.project);
        callbacks.current.onCreated?.(result.project);
        setNotice('新分镜工程已创建，请在新工程中重新绑定素材。');
      }
    } catch (failure) {
      if (currentWrite()) setError(`${failure.name === 'TimeoutError' ? '提交超时，请刷新后核对结果。' : failure.message} 当前填写内容仍保留。`);
    } finally {
      if (currentWrite()) {
        submitting.current = false;
        setPending('');
      }
    }
  };

  const downloadHref = guide ? `/api/projects/${encodeURIComponent(project.id)}/production/guide?guideId=${encodeURIComponent(guide.id)}&download=1` : '';

  return <section className="motion-guide" aria-label="Motion.md 创作指南" aria-busy={loading || Boolean(pending)}>
    <details open={expanded} onToggle={event => { if (event.target === event.currentTarget) setExpanded(event.currentTarget.open); }}>
      <summary><span className="motion-guide-title">Motion.md 创作指南</span><span className="motion-guide-subtitle">{draftDirty ? '有未保存的指南草稿' : '记录创作要求，复用待换素材的分镜思路'}</span></summary>
      <div className="motion-guide-content">
        <div className="section-toolbar motion-guide-toolbar"><p className="muted" role="status">{draftDirty ? `有未保存的指南草稿 · 基于项目 r${baseRevision}` : `已保存项目 r${currentProject.revision}`}</p>
          <button type="button" className="button ghost" disabled={locked} onClick={() => { if (!submitting.current) setRefresh(value => value + 1); }}>刷新指南</button></div>
        {!connected && <p className="inline-error" role="alert">服务未连接，当前填写内容已保留。</p>}
        {loading && <p className="muted" role="status">正在读取指南…</p>}
        {designLoading && <p className="muted" role="status">正在读取可引用的设计文档…</p>}
        {pending && <p className="muted" role="status">{pending === 'save-guide' ? '正在保存指南…' : '正在创建分镜工程…'}</p>}
        {readError && <p className="inline-error" role="alert">{readError} 可点击“刷新指南”重试；未保存内容仍保留。</p>}
        {designError && <p className="inline-error" role="alert">{designError} 可点击“刷新指南”重试。</p>}
        {error && <p className="inline-error" role="alert">{error}</p>}
        {notice && <p className="motion-guide-message" role="status">{notice}</p>}
        {dirty && <p className="motion-guide-message" role="status">分镜或时间线有未保存的修改，请先保存，再保存指南、新建或打开分镜工程。</p>}
        {draftDirty && currentProject.revision !== baseRevision && <p className="inline-error" role="alert">项目已更新到 r{currentProject.revision}，当前指南草稿仍基于 r{baseRevision}。备注已保留，请核对后重载所选指南再编辑；保存仍使用原编辑修订。</p>}

        <div className="motion-guide-saved">
          <h3>已保存指南</h3>
          <label>指南版本<select aria-label="指南版本" value={requestedGuideId} disabled={locked || !view} onChange={event => {
            if (submitting.current) return;
            selection.current = event.target.value;
            setRequestedGuideId(event.target.value);
            setConfirmReload(false);
            setNotice('');
          }}><option value="">最新已保存指南</option>{(view?.versions || []).map(item => <option key={item.id} value={item.id}>v{item.version} · {sourceNames[item.source] || '创作指南'} · r{item.sourceRevision}{item.createdAt ? ` · ${dateLabel(item.createdAt)}` : ''}</option>)}</select></label>
          {selectionMatches && !guide && <p className="muted">无已保存指南。填写下方备注，保存第一份 Motion.md。</p>}
          {guide && <>
            <p className="muted">指南 v{guide.version} · {sourceNames[guide.source.kind]} · 来源项目 r{guide.sourceRevision}{guide.createdAt ? ` · ${dateLabel(guide.createdAt)}` : ''}</p>
            {view.stale && <p className="motion-guide-message">此指南基于较早的项目内容。下载与新建工程均使用所选的已保存版本。</p>}
            <a className="button secondary" href={downloadHref} download="Motion.md" aria-disabled={locked} tabIndex={locked ? -1 : undefined} onClick={event => { if (locked || submitting.current) event.preventDefault(); }}>下载 Motion.md</a>
            <details className="motion-guide-original"><summary>查看 Motion.md 原文</summary><pre tabIndex={0} aria-label="Motion.md 原始文本">{view.markdown}</pre></details>
          </>}
        </div>

        <form onSubmit={event => submit('save-guide', event)}>
          <h3>编写创作备注</h3>
          {draftDirty && <p className="muted" role="status">未保存备注、来源和设计引用已保留。{guide?.id !== draft.guideId ? '所选版本已切换，可显式重载它的备注。' : '刷新指南不会覆盖当前填写内容。'}</p>}
          <fieldset disabled={locked || !viewReady} aria-label="指南草稿">
            <label>指南来源<select aria-label="指南来源" value={draft.source} onChange={event => { const source = event.target.value; edit(() => ({ source })); }}>
              <option value="">选择已保存内容</option>
              {draft.source && !sources[draft.source] && <option value={draft.source} disabled>原来源已不可用，请重新选择</option>}
              {sources.plan && <option value="plan">已保存分镜方案</option>}{sources.timeline && <option value="timeline">已保存时间线</option>}
            </select></label>
            {!sources.plan && !sources.timeline && <p className="muted">先保存分镜方案，或在时间线中保存画面片段，再创建指南。</p>}
            <div className="motion-guide-notes">{noteFields.map(([key, label]) => <label key={key}><span className="motion-guide-field-heading"><span>{label}</span><small>{draft.notes[key].length} / 4000</small></span>
              <textarea aria-label={label} rows={3} maxLength={4000} value={draft.notes[key]} onChange={event => { const value = event.target.value; edit(previous => ({ notes: { ...previous.notes, [key]: value } })); }} />
            </label>)}</div>
            {notesTooLong && <p className="inline-error" role="alert">每项创作备注最多 4000 字，请缩短后保存。</p>}
            <h4>设计文档引用 · 可选</h4>
            <label>设计文档<select aria-label="设计文档" value={draft.artifactId} disabled={designLoading} onChange={event => {
              const artifactId = event.target.value;
              const artifact = designItems.find(item => item.id === artifactId);
              edit(() => ({ artifactId, designRevision: artifact?.revision == null ? '' : String(artifact.revision), designName: artifact?.name || '' }));
            }}>
              <option value="">不引用设计文档</option>
              {draft.artifactId && !selectedDesign && <option value={draft.artifactId} disabled>{draft.designName || '已固定的设计文档'} · 暂不可用</option>}
              {designItems.map(item => <option key={item.id} value={item.id}>{item.name || '未命名文档'} · {item.projectTitle}</option>)}
            </select></label>
            <label>固定版本<select aria-label="设计文档固定版本" value={draft.designRevision} disabled={!draft.artifactId || designLoading} onChange={event => { const designRevision = event.target.value; edit(() => ({ designRevision })); }}>
              <option value="">选择固定版本</option>
              {draft.designRevision && !designRevisions.some(item => String(item.revision) === draft.designRevision) && <option value={draft.designRevision} disabled>v{draft.designRevision} · 已固定</option>}
              {designRevisions.map(item => <option key={item.revision} value={item.revision}>v{item.revision}{item.createdAt ? ` · ${dateLabel(item.createdAt)}` : ''}</option>)}
            </select></label>
            <p className="muted">选择 Markdown 设计文档与固定版本；引用会固定当时的正文。也可选择文档的历史版本，保存时会检查所选版本。选“不引用设计文档”即可省略。</p>
            {draft.artifactId && !selectedDesign && !designLoading && <p className="muted">原设计引用与固定版本仍保留；可以刷新文档列表，或明确改选其他文档。</p>}
            {referenceInvalid && <p className="inline-error" role="alert">请选择设计文档和固定版本，或将两项留空。</p>}
          </fieldset>
          <div className="button-row"><button type="submit" className="button primary" disabled={!canSave}>{pending === 'save-guide' ? '正在保存指南…' : '保存 Motion.md 指南'}</button>
            <button type="button" className="button ghost" disabled={locked || !viewReady} onClick={reloadDraft}>重载所选指南备注</button></div>
          {confirmReload && <div className="motion-guide-message" role="alert"><p>将用所选指南的备注、来源和设计引用替换当前未保存内容。</p><div className="button-row">
            <button type="button" className="button secondary" disabled={locked} onClick={() => setConfirmReload(false)}>保留当前备注</button>
            <button type="button" className="button primary" disabled={locked || !viewReady} onClick={reloadDraft}>丢弃草稿并重载备注</button>
          </div></div>}
          <p className="muted">指南保存后可用于交接和复用；执行制作与人工审批需另行操作。Brand Kit 和产品事实请填写已确认内容。</p>
        </form>

        <div className="motion-guide-reuse">
          <h3>从指南新建工程</h3>
          <p className="muted">使用所选的已保存指南新建待换素材的分镜工程，素材需要重新绑定。时间线包含叠轨、间隙或变速时，可先下载指南，再调整后新建。</p>
          {draftDirty && <p className="muted">当前未保存备注尚未进入所选指南；如需一起复用，请先保存指南。</p>}
          <label>新分镜工程名称<input aria-label="新分镜工程名称" maxLength={160} value={newTitle} disabled={locked} onChange={event => setNewTitle(event.target.value)} /></label>
          <button type="button" className="button secondary" disabled={!canReuse} onClick={() => submit('reuse-guide')}>{pending === 'reuse-guide' ? '正在创建分镜工程…' : '从指南新建分镜工程'}</button>
          {created && <div className="motion-guide-message" role="status"><p>已创建“{created.title || newTitle}”。请在新工程中重新绑定素材。</p>
            <button type="button" className="button primary" disabled={!canOpen} onClick={() => { if (canOpen && !submitting.current && !dirtyRef.current) callbacks.current.onOpen?.(created.id); }}>打开新分镜工程</button>
            {draftDirty && <p>先保存指南草稿，或重载所选指南备注，再打开新工程。</p>}
          </div>}
        </div>
      </div>
    </details>
  </section>;
}
