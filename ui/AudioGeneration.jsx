import React, { useEffect, useRef, useState } from 'react';
import { api, downloadUrl, fileUrl, statusNames } from './api';
import { GenerationPanel, ModelParameterFields } from './GenerationPanel.jsx';
import { GenerationRequestNotice, generationJobs, useGenerationRequest } from './generation-request.js';
import GenerationRecovery, { useGenerationRecoveryJobs } from './GenerationRecovery.jsx';

function profileFor(provider, kind) {
  const profile = provider?.profiles?.[kind];
  if (!profile || profile.kind !== kind || !validRange(profile.seconds) || !Number.isInteger(profile.maximumText)
    || (kind === 'sfx' && profile.promptInfluence && !validRange(profile.promptInfluence))) return null;
  return profile;
}

function validRange(range) {
  return Number.isFinite(range?.min) && Number.isFinite(range.max) && Number.isFinite(range.default)
    && range.min <= range.default && range.default <= range.max;
}

function audioFields(profile) {
  if (!profile) return [];
  const fields = [{ key: 'seconds', type: 'number', label: '时长（秒）', ariaLabel: '音频时长', range: profile.seconds }];
  if (profile.kind === 'music' && profile.forceInstrumental) {
    fields.push({ key: 'forceInstrumental', type: 'checkbox', label: '纯音乐', range: profile.forceInstrumental });
  }
  if (profile.kind === 'sfx') {
    if (profile.promptInfluence) fields.push({ key: 'promptInfluence', type: 'number', label: '提示词影响', range: profile.promptInfluence });
    if (profile.loop) fields.push({ key: 'loop', type: 'checkbox', label: '循环音效', range: profile.loop });
  }
  return fields;
}

function readDraft(projectId) {
  try { return JSON.parse(sessionStorage.getItem(`eac:audio-generation:${projectId}`) || 'null') || {}; }
  catch { return {}; }
}

export default function AudioGeneration({ project, busy, dirty, onAdopt, notify }) {
  return <AudioGenerationPanel key={project.id} project={project} busy={busy} dirty={dirty} onAdopt={onAdopt} notify={notify} />;
}

function AudioGenerationPanel({ project, busy, dirty, onAdopt, notify }) {
  const draft = useRef(readDraft(project.id));
  const [snapshot, setSnapshot] = useState(null), [readError, setReadError] = useState(''), [error, setError] = useState('');
  const [kind, setKind] = useState(draft.current.kind === 'sfx' ? 'sfx' : 'music'), [values, setValues] = useState(draft.current.values || {});
  const [prompt, setPrompt] = useState(draft.current.prompt || ''), [version, setVersion] = useState(0), [submitting, setSubmitting] = useState(false);
  const [mediaErrors, setMediaErrors] = useState({});
  const operation = useRef(false), mounted = useRef(true), operations = useRef(new Set()), projectId = project.id;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; for (const controller of operations.current) controller.abort(); };
  }, []);
  useEffect(() => {
    try { sessionStorage.setItem(`eac:audio-generation:${project.id}`, JSON.stringify({ kind, values, prompt })); }
    catch { /* Draft recovery is optional browser state. */ }
  }, [project.id, kind, values, prompt]);
  const current = snapshot?.projectId === projectId ? snapshot.data : null;
  const refresh = () => { setError(''); setVersion(value => value + 1); };
  const generation = useGenerationRequest({ projectDomain: 'video', projectId, type: 'audio-generate', onJob: (_job, source) => {
    refresh();
    if (source === 'submit') notify('已提交音频候选。完成后试听，再选择是否导入素材或将音乐设为配乐。');
  } });
  const recovery = useGenerationRecoveryJobs(generationJobs(current?.jobs, generation.job), { projectId, type: 'audio-generate', refresh });
  const jobs = recovery.jobs;
  const provider = current?.provider;
  const kinds = ['music', 'sfx'].filter(value => profileFor(provider, value));
  const profile = profileFor(provider, kind);
  const fields = audioFields(profile).map(field => ({ ...field,
    value: values[kind]?.[field.key] ?? field.range.default,
    onChange: value => setValues(previous => ({ ...previous, [kind]: { ...previous[kind], [field.key]: value } })),
  }));
  const valid = fields.every(({ type, value, range }) => type === 'checkbox' ? typeof value === 'boolean'
    : Number.isFinite(value) && value >= range.min && value <= range.max);
  const promptLength = Array.from(prompt.trim()).length;
  const locked = submitting || Boolean(busy) || dirty || generation.busy;
  const disabled = !current || !profile || !provider?.available || Boolean(readError) || locked || generation.blocked;

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    const refresh = async () => {
      try {
        const data = await api(`/projects/${encodeURIComponent(projectId)}/audio-generations`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setSnapshot({ projectId, data }); setReadError('');
        if (data.jobs?.some(job => ['queued', 'running'].includes(job.status))) timer = setTimeout(refresh, 1100);
      } catch (failure) {
        if (!controller.signal.aborted) setReadError(failure.message);
      }
    };
    refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [projectId, version]);

  useEffect(() => {
    if (!profileFor(provider, kind)) {
      const fallback = kind === 'music' ? 'sfx' : 'music';
      if (profileFor(provider, fallback)) setKind(fallback);
    }
  }, [provider, kind]);

  const changeKind = value => {
    if (operation.current || !kinds.includes(value)) return;
    setKind(value);
    setPrompt('');
    setError('');
  };
  const generate = async event => {
    event.preventDefault();
    if (operation.current || disabled || !prompt.trim() || promptLength > profile.maximumText || !valid) return;
    operation.current = true; setSubmitting(true); setError('');
    const params = { kind, prompt: prompt.trim(), ...Object.fromEntries(fields.map(field => [field.key, field.value])) };
    try {
      await generation.submit({ params });
    } catch (failure) {
      if (mounted.current) setError(failure.message);
    } finally {
      operation.current = false;
      if (mounted.current) setSubmitting(false);
    }
  };
  const cancel = async job => {
    if (operation.current) return;
    operation.current = true; setSubmitting(true); setError('');
    const controller = new AbortController();
    operations.current.add(controller);
    try {
      await api(`/jobs/${encodeURIComponent(job.id)}/cancel`, { method: 'POST', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) });
      if (mounted.current) refresh();
    } catch (failure) { if (mounted.current && !controller.signal.aborted) setError(failure.message); }
    finally { operation.current = false; operations.current.delete(controller); if (mounted.current) setSubmitting(false); }
  };
  const adopt = async (job, asMusic) => {
    if (operation.current || locked || readError || !current || mediaErrors[job.id] || !job.result?.path || job.status !== 'completed'
      || (asMusic && job.result.kind !== 'music')) return;
    operation.current = true; setSubmitting(true); setError('');
    try { await onAdopt(job, asMusic); }
    catch (failure) { if (mounted.current) setError(failure.message); }
    finally { operation.current = false; if (mounted.current) setSubmitting(false); }
  };

  const hint = provider?.available
    ? '描述会发送给 fal 音乐与音效服务并按用量计费。权限、额度和效果以你的账号为准；生成不会自动导入素材或更改配乐。'
    : provider?.detail || '正在读取音乐与音效服务配置…';
  return <GenerationPanel id="audio" model={profile?.model} className="video-generation audio-generation" label="音乐与音效候选" busy={locked}>
    <form onSubmit={generate}>
      <h3>音乐与音效候选</h3>
      <label>音频类型<select aria-label="音频类型" value={kind} disabled={locked || !kinds.length} onChange={event => changeKind(event.target.value)}>
        {kinds.map(value => <option key={value} value={value}>{value === 'music' ? '背景音乐' : '音效'}</option>)}
      </select></label>
      <label>{kind === 'music' ? '音乐描述' : '音效描述'}<textarea aria-label={kind === 'music' ? '音乐描述' : '音效描述'} rows={3} required
        disabled={locked} maxLength={profile?.maximumText || 450} value={prompt} onChange={event => setPrompt(event.target.value)}
        placeholder={kind === 'music' ? '描述氛围、乐器、节奏与情绪' : '描述具体声音、环境与质感'} /></label>
      <ModelParameterFields disabled={locked} controls={fields} />
      {profile?.model && <p className="muted">模型：{profile.model}</p>}
      {profile && <p className="muted">{kind === 'music' ? `音乐描述最多 ${profile.maximumText} 字，时长 ${profile.seconds.min}–${profile.seconds.max} 秒。`
        : `音效描述最多 ${profile.maximumText} 字，时长 ${profile.seconds.min}–${profile.seconds.max} 秒。`}</p>}
      <button type="submit" className="button primary" disabled={disabled || !valid || !prompt.trim() || promptLength > (profile?.maximumText ?? 0)}>
        生成{kind === 'music' ? '音乐' : '音效'}候选
      </button>
      <GenerationRequestNotice request={generation} disabled={locked || Boolean(readError) || !current} />
      <p className="muted">{hint}</p>
      <p className="muted">取消仅停止本地等待与下载，远端任务可能继续运行并计费。</p>
      {!provider?.available && <a href="/?view=settings" target="_blank" rel="noreferrer">打开音乐与音效设置</a>}
      {dirty && <p role="status">请先保存编排，再提交或采纳候选；当前草稿已保留。</p>}
      <button type="button" className="button secondary" disabled={submitting || Boolean(busy)} onClick={refresh}>刷新音频候选</button>
    </form>
    {(readError || error) && <p role="alert">{readError || error}</p>}
    {current && !jobs.length && <p className="muted">还没有音乐或音效候选。</p>}
    {jobs.map(job => {
      const result = job.result, mediaError = Boolean(mediaErrors[job.id]);
      const usablePath = typeof result?.path === 'string' && /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/]|\/(?!\/))/.test(result.path);
      const adoptionDisabled = locked || !current || Boolean(readError) || mediaError || !usablePath;
      return <article data-audio-generation={job.id} key={job.id}>
        <strong>{job.params?.kind === 'music' ? '背景音乐' : '音效'} · {job.params?.prompt}</strong>
        <p role="status">{statusNames[job.status] || job.status} · {Math.round((job.progress || 0) * 100)}%{job.remote?.id ? ` · 提供方任务 ${job.remote.id}` : ''}</p>
        {['queued', 'running'].includes(job.status) && <button type="button" className="button secondary" disabled={Boolean(busy) || submitting} onClick={() => cancel(job)}>取消音频生成</button>}
        {job.error && <p role="alert">{job.error}</p>}
        <GenerationRecovery job={job} projectId={projectId} type="audio-generate" busy={locked || !current || Boolean(readError)} dirty={dirty} onJob={recovery.onJob} />
        {job.status === 'completed' && !usablePath && <p role="alert">候选音频路径无效，请刷新列表或重新生成。</p>}
        {job.status === 'completed' && usablePath && <>
          <audio aria-label={`${job.params?.kind === 'music' ? '音乐' : '音效'}候选试听`} controls preload="metadata"
            src={fileUrl(result.path)} onError={() => setMediaErrors(previous => ({ ...previous, [job.id]: true }))} />
          {mediaError && <p role="alert">候选音频无法播放，请检查文件或重新生成。</p>}
          <p>{Number.isFinite(result.duration) ? `${result.duration.toFixed(2)} 秒` : '时长未知'} · {result.sampleRate} Hz · {result.channels} 声道</p>
          <div className="button-row">
            <button type="button" className="button primary" disabled={adoptionDisabled}
              onClick={() => adopt(job, false)}>导入音频素材</button>
            {job.params?.kind === 'music' && <button type="button" className="button secondary" disabled={adoptionDisabled}
              onClick={() => adopt(job, true)}>设为项目配乐</button>}
            <a className="button secondary" href={downloadUrl(result.path)} download>下载音频</a>
          </div>
          {job.params?.kind === 'music' && project.musicPath && <p className="muted">设为项目配乐会替换当前配乐引用；已有素材与时间线保留。</p>}
        </>}
      </article>;
    })}
  </GenerationPanel>;
}
