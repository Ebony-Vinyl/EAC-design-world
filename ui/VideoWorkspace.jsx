import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AudioLines, Film, Plus, RefreshCw, Upload } from 'lucide-react';
import AudioTemplates from './AudioTemplates';
import { api, downloadUrl, fileUrl, statusNames } from './api';
import Dialog from './Dialog';
import TimelineEditor from './TimelineEditor';
import VideoGeneration from './VideoGeneration';
import VoiceGeneration from './VoiceGeneration';
import AudioGeneration from './AudioGeneration';
import MotionGuide from './MotionGuide';
import VideoCreationFlow from './VideoCreationFlow';
import { createFromBrief, createInfoCard, uploadVideoAsset } from './video-creation-flow.mjs';

export default function VideoWorkspace({ notify, source, onSourceUsed, onBusy }) {
  const [state, setState] = useState({ projects: [], jobs: [], gradingPresets: [] });
  const [projectId, setProjectId] = useState(() => { try { return sessionStorage.getItem('eac:video-project') || ''; } catch { return ''; } });
  const [busy, setBusy] = useState('');
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState(false);
  const [form, setForm] = useState({ title: '', width: 1280, height: 720, fps: 30 });
  const [path, setPath] = useState('');
  const [cardText, setCardText] = useState('');
  const fileInput = useRef(null), action = useRef(false), mounted = useRef(true);
  const projectEpoch = useRef(0);
  const project = state.projects.find(item => item.id === projectId);
  useEffect(() => { onBusy?.(busy ? 'save' : ''); }, [busy, onBusy]);
  useEffect(() => () => onBusy?.(''), [onBusy]);
  const refresh = useCallback(async signal => {
    const started = projectEpoch.current;
    const next = await api('/state?templates=0', { signal });
    // An older snapshot may omit a newly created project entirely.
    if (mounted.current && !signal?.aborted && started === projectEpoch.current) {
      setState(previous => ({ projects: next.projects.map(item => {
        const known = previous.projects.find(row => row.id === item.id);
        return known?.revision > item.revision ? known : item;
      }), jobs: next.jobs, gradingPresets: next.gradingPresets || [] }));
      setError('');
    }
    return next;
  }, []);
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    let timer;
    const poll = async () => {
      try { await refresh(controller.signal); }
      catch (failure) { if (!controller.signal.aborted) setError(failure.message); }
      finally { if (!controller.signal.aborted) timer = setTimeout(poll, 2000); }
    };
    poll();
    return () => { mounted.current = false; controller.abort(); clearTimeout(timer); };
  }, [refresh]);
  useEffect(() => {
    if (!projectId && state.projects.length) setProjectId(current => current || state.projects[0].id);
  }, [state.projects, projectId]);
  useEffect(() => {
    setCardText('');
    try { if (projectId) sessionStorage.setItem('eac:video-project', projectId); } catch { /* Selection is optional browser state. */ }
  }, [projectId]);
  const updateProject = updated => {
    if (!mounted.current) return;
    projectEpoch.current++;
    setState(previous => {
      if (previous.projects.some(item => item.id === updated.id && item.revision > updated.revision)) return previous;
      return { ...previous, projects: [updated, ...previous.projects.filter(item => item.id !== updated.id)] };
    });
  };
  const mutate = async (key, work, { inlineError = false } = {}) => {
    if (action.current) return null;
    action.current = true; setBusy(key);
    try { return await work(); }
    catch (failure) {
      if (inlineError) throw failure;
      if (mounted.current) { setError(failure.message); notify(failure.message, 'error'); }
      return null;
    }
    finally { action.current = false; if (mounted.current) setBusy(''); }
  };
  const create = event => {
    event.preventDefault();
    mutate('project', async () => {
      const created = await api('/projects', { method: 'POST', body: form });
      setDirty(false); updateProject(created); setProjectId(created.id); setDialog(false); notify('剪辑项目已创建');
    });
  };
  const startCreation = async (input, reference) => {
    return mutate('project', async () => {
      let next;
      try {
        next = await createFromBrief(input, reference, current => { next = current; });
        notify(reference ? `已按参考片创建 ${next.clips.length} 个可编辑片段` : '已保存分镜方案，可在制作流程中绑定素材');
      } catch (failure) {
        if (!next) throw failure;
        notify(`项目已创建，后续步骤未完成。${failure.message} 请检查当前项目后继续。`, 'error');
      }
      if (mounted.current) { setDirty(false); updateProject(next); setProjectId(next.id); setDialog(false); }
    }, { inlineError: true });
  };
  const importFiles = files => {
    if (!project || !files.length || busy) return;
    if (dirty) { notify('请先保存编排，再导入新素材；当前草稿已保留。', 'error'); return; }
    mutate('import', async () => {
      let count = 0;
      for (const file of files) {
        try { updateProject(await uploadVideoAsset(project.id, file)); count++; }
        catch (failure) { throw new Error(`${failure.message} 已导入 ${count} 个文件。`); }
      }
      notify(`已导入 ${count} 个素材，请从「添加项目素材」加入时间线`);
    });
  };
  const addCard = event => {
    event.preventDefault();
    if (!project || dirty || busy || !cardText.trim()) return;
    mutate('import', async () => {
      const file = await createInfoCard(project, cardText);
      updateProject(await uploadVideoAsset(project.id, file));
      setCardText(''); notify('信息卡已加入素材，可在「指定时段与组合创作」中叠加');
    });
  };
  const importPath = (value, usedSource = false) => {
    if (!project || dirty) return;
    mutate('import', async () => {
      updateProject(await api(`/projects/${encodeURIComponent(project.id)}/assets`, { method: 'POST', body: { path: value } }));
      setPath(''); if (usedSource) onSourceUsed?.();
      notify('素材已引用，请从「添加项目素材」加入时间线');
    });
  };
  const save = input => mutate('save', async () => {
    const updated = await api(`/projects/${encodeURIComponent(project.id)}/timeline`, { method: 'PUT', body: input });
    updateProject(updated); notify('时间线已保存'); return updated;
  });
  const restore = ({ revision, historyRevision }) => {
    if (!project || busy || dirty || revision !== project.revision) return null;
    return mutate('restore', async () => {
      const updated = await api(`/projects/${encodeURIComponent(project.id)}/timeline/restore`, {
        method: 'POST', body: { revision, historyRevision },
      });
      if (updated?.id !== project.id || updated.revision !== revision + 1 || !Array.isArray(updated.clips)
        || !updated.history?.some(item => item.revision === revision)) {
        throw new Error('无法确认恢复结果，请刷新后核对项目及修订。');
      }
      updateProject(updated); return updated;
    }, { inlineError: true });
  };
  const render = revision => mutate('render', async () => {
    const job = await api('/jobs', { method: 'POST', body: { type: 'render', projectId: project.id, params: { revision } } });
    setState(previous => ({ ...previous, jobs: [job, ...previous.jobs.filter(item => item.id !== job.id)] }));
    notify(`已提交修订 ${revision} 的 MP4 导出`);
  });
  const jobs = state.jobs.filter(job => job.projectId === project?.id && job.type === 'render').slice(0, 4);
  const importGenerated = (job, outputIndex) => {
    if (!project || dirty) return;
    mutate('import', async () => {
      const updated = await api(`/projects/${encodeURIComponent(project.id)}/generations`, { method: 'POST', body: { jobId: job.id, revision: project.revision, ...(outputIndex !== undefined && { outputIndex }) } });
      updateProject(updated); notify('视频已采纳为项目素材，请从「添加项目素材」加入时间线');
    });
  };
  const outputs = state.jobs.filter(job => job.status === 'completed' && ['render', 'render-motion', 'render-template'].includes(job.type) && job.result?.path);
  const referenceSources = [...new Map([...(project?.assets || []).filter(item => item.kind === 'video'),
    ...outputs.map(job => ({ path: job.result.path, name: job.result.path.split(/[\\/]/).pop() }))].map(item => [item.path, item])).values()];
  const adoptVoice = (job, outputIndex) => {
    if (!project || dirty) return;
    mutate('voice', async () => {
      const updated = await api(`/projects/${encodeURIComponent(project.id)}/voices`, { method: 'POST', body: { jobId: job.id, revision: project.revision, ...(outputIndex !== undefined && { outputIndex }) } });
      updateProject(updated); notify('配音已设为项目旁白，原旁白素材仍保留');
    });
  };
  const adoptAudio = (job, asMusic = false) => {
    if (!project || dirty || busy) return;
    return mutate('import', async () => {
      const action = asMusic ? 'set-music' : 'import';
      const updated = await api(`/projects/${encodeURIComponent(project.id)}/audio-generations`, {
        method: 'POST', body: { action, jobId: job.id, revision: project.revision },
      });
      updateProject(updated);
      notify(asMusic
        ? project.musicPath ? '已将候选设为项目配乐，原配乐引用已替换；其他素材与时间线保留。' : '已将候选设为项目配乐；未更改时间线。'
        : '已导入音频素材，请从「添加项目素材」加入时间线。');
    });
  };
  return <section className="video-workspace" aria-label="视频剪辑工作区" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); importFiles(Array.from(event.dataTransfer.files)); }}>
    <div className="section-toolbar"><div className="section-title"><Film size={17} /><h2>视频剪辑</h2></div><div className="button-row">
      <label>剪辑项目<select aria-label="选择剪辑项目" value={project?.id || ''} disabled={Boolean(busy)} onChange={event => { setDirty(false); setProjectId(event.target.value); }}><option value="">选择已有时间线</option>{state.projects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      <button className="button secondary" disabled={Boolean(busy)} onClick={() => setDialog(true)}><Plus size={14} />新建剪辑项目</button>
      <button className="button secondary" disabled={Boolean(busy) || dirty} onClick={() => setDialog('brief')}>简报 / 参考片创作</button>
      <button className="button secondary" onClick={() => setDialog('voices')}><AudioLines size={14} />本地音色</button>
      <button className="icon-button" aria-label="刷新剪辑项目" disabled={Boolean(busy)} onClick={() => refresh().catch(failure => setError(failure.message))}><RefreshCw size={15} /></button>
    </div></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {project ? <>
      <div className="video-import"><input ref={fileInput} type="file" multiple accept="video/*,audio/*,image/png,image/jpeg,image/webp,image/bmp" aria-label="选择剪辑素材文件" hidden
        onChange={event => { importFiles(Array.from(event.target.files)); event.target.value = ''; }} />
        <button className="button secondary" disabled={Boolean(busy) || dirty} onClick={() => fileInput.current.click()}><Upload size={14} />导入视频 / 音频 / 图片</button>
        <span className="muted">也可拖入文件。先导入素材，再加入下方时间线；支持引用现有项目继续剪辑。</span>
        {project.brief && <details className="video-project-brief"><summary>创作简报</summary><p>{project.brief}</p>
          {project.production?.shots?.length > 0 && <button className="button secondary" disabled={Boolean(busy) || dirty}
            onClick={() => window.location.assign(`/?view=workflow&projectId=${encodeURIComponent(project.id)}`)}>查看分镜与绑定素材</button>}
        </details>}
        <form onSubmit={addCard}><label>信息卡 / 关键词<input value={cardText} maxLength={60} disabled={Boolean(busy) || dirty} placeholder="输入卡片文字" onChange={event => setCardText(event.target.value)} /></label>
          <button className="button secondary" disabled={Boolean(busy) || dirty || !cardText.trim()}>生成信息卡素材</button></form>
        <form onSubmit={event => { event.preventDefault(); importPath(path); }}><label>本机素材路径<input aria-label="本机剪辑素材路径" value={path} onChange={event => setPath(event.target.value)} placeholder="粘贴本机视频、音频或图片完整路径" /></label><button className="button secondary" disabled={Boolean(busy) || dirty || !path.trim()}>引用素材</button></form>
        {outputs.length > 0 && <label>已有成片<select aria-label="引用已有成片" value="" disabled={Boolean(busy) || dirty} onChange={event => importPath(event.target.value)}><option value="">选择动效或视频输出…</option>{outputs.map(job => <option key={job.id} value={job.result.path}>{job.result.path.split(/[\\/]/).pop()} · {job.id.slice(0, 8)}</option>)}</select></label>}
        {source && <div className="button-row"><span>动效成片：{source.split(/[\\/]/).pop()}</span><button className="button primary" disabled={Boolean(busy) || dirty} onClick={() => importPath(source, true)}>引用这段动效</button></div>}
        <p className="muted">{project.assets.length} 个项目素材 · {project.width} × {project.height} · {project.fps} fps{dirty ? ' · 请先保存编排，再导入新素材' : ''}{busy === 'import' ? ' · 正在导入…' : ''}</p>
      </div>
      <TimelineEditor key={project.id} project={project} presets={state.gradingPresets} busy={Boolean(busy)} onSave={save} onRestore={restore} onExport={render} exportLabel="导出 MP4" onDirty={setDirty} showPreview showReview onReviewUpdate={updateProject} />
      <VideoGeneration key={`generation:${project.id}`} project={project} busy={busy} dirty={dirty} onImport={importGenerated} notify={notify} />
      <VoiceGeneration key={`voice:${project.id}`} project={project} busy={busy} dirty={dirty} onAdopt={adoptVoice} notify={notify} />
      <AudioGeneration key={`audio:${project.id}`} project={project} busy={busy} dirty={dirty} onAdopt={adoptAudio} notify={notify} />
      <MotionGuide key={`guide:${project.id}`} project={project} busy={busy} dirty={dirty} onProject={updateProject} onCreated={updateProject} onOpen={id => { if (!busy && !dirty) window.location.assign(`/?view=workflow&projectId=${encodeURIComponent(id)}`); }} />
      {jobs.map(job => <div className="video-export" key={job.id} role={job.status === 'failed' ? 'alert' : 'status'}>
        <span>修订 {job.params?.revision ?? job.result?.sourceRevision ?? '—'} · {statusNames[job.status]} · {Math.round((job.progress || 0) * 100)}%{job.error ? ` · ${job.error}` : ''}</span>
        {['queued', 'running'].includes(job.status) && <button className="button secondary" disabled={Boolean(busy)} onClick={() => mutate('cancel', async () => { await api(`/jobs/${job.id}/cancel`, { method: 'POST' }); await refresh(); })}>取消视频导出</button>}
        {job.status === 'completed' && job.result?.path && <><video aria-label="剪辑成片预览" controls preload="metadata" src={fileUrl(job.result.path)} /><a className="button primary" href={downloadUrl(job.result.path)} download>下载剪辑 MP4</a><span className="muted">技术质检{job.result.qa?.ok ? '通过' : '未确认'} · 请观看成片复核</span></>}
      </div>)}
    </> : <p className="muted">选择一个已有视频项目即可继续剪辑，或新建剪辑项目后导入视频。动效工程与视频时间线分别保留各自修订。</p>}
    {dialog === 'voices' && <Dialog title="本地音色" className="audio-template-dialog" onClose={() => setDialog(false)}>
      <AudioTemplates notify={notify} />
    </Dialog>}
    {dialog === 'brief' && <Dialog title="简报 / 参考片创作" className="video-creation-dialog" onClose={() => { if (!busy) setDialog(false); }}>
      <VideoCreationFlow sources={referenceSources} busy={Boolean(busy)} onCreate={startCreation} />
    </Dialog>}
    {dialog === true && <Dialog title="新建剪辑项目" onClose={() => { if (!busy) setDialog(false); }}><form className="dw-project-form" onSubmit={create}>
      <label>项目名称<input aria-label="剪辑项目名称" required maxLength={160} value={form.title} onChange={event => setForm(value => ({ ...value, title: event.target.value }))} /></label>
      {[['width', '视频宽度', 160, 3840, 2], ['height', '视频高度', 90, 3840, 2], ['fps', '视频帧率', 12, 60, 1]].map(([key, label, min, max, step]) => <label key={key}>{label}<input aria-label={label} type="number" required min={min} max={max} step={step} value={form[key]} onChange={event => setForm(value => ({ ...value, [key]: Number(event.target.value) }))} /></label>)}
      <button className="button primary" disabled={Boolean(busy)}>创建剪辑项目</button>
    </form></Dialog>}
  </section>;
}
