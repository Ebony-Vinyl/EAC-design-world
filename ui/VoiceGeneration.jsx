import React, { useEffect, useRef, useState } from 'react';
import { api, downloadUrl, fileUrl, statusNames } from './api';
import { GenerationRequestNotice, generationJobs, useGenerationRequest } from './generation-request.js';
import GenerationRecovery, { useGenerationRecoveryJobs } from './GenerationRecovery.jsx';
import { GenerationPanel, ModelParameterFields } from './GenerationPanel.jsx';
import GenerationOutputs from './GenerationOutputs.jsx';

function timestamp(seconds) {
  const ms = Math.round(seconds * 1000);
  const minutes = String(Math.floor(ms / 60000)).padStart(2, '0');
  const rest = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
  return `${minutes}:${rest}${ms % 1000 ? `.${String(ms % 1000).padStart(3, '0')}` : ''}`;
}

function VoiceOutput({ output, current, busy, dirty, onAdopt }) {
  const audio = useRef(null);
  const [failed, setFailed] = useState(false);
  const segments = Array.isArray(output.segments) ? output.segments.filter(segment =>
    Number.isFinite(segment?.start) && segment.start >= 0 && Number.isFinite(segment.end) && segment.end >= segment.start
    && typeof segment.text === 'string' && segment.text.trim()) : [];
  return <>
    <audio ref={audio} aria-label="云端配音试听" controls preload="metadata" src={fileUrl(output.path)} onError={() => setFailed(true)} />
    {failed && <p role="alert">候选音频无法播放，请检查文件或重新生成。</p>}
    <p>{output.duration.toFixed(2)} 秒 · {output.sampleRate} Hz · {output.channels} 声道</p>
    {segments.length > 0 && <ol className="generation-voice-segments" aria-label="配音字幕">
      {segments.map(({ start, end, text }, index) => <li key={index}>
        <button type="button" disabled={failed} title={`定位到 ${timestamp(start)}`}
          onClick={() => { audio.current.currentTime = start; }}>{timestamp(start)} – {timestamp(end)}</button>
        <span>{text}</span>
      </li>)}
    </ol>}
    <div className="button-row">
      <button type="button" className="button primary" disabled={Boolean(busy) || dirty || failed || current} onClick={onAdopt}>
        {current ? '已设为项目旁白' : '设为项目旁白'}
      </button>
      <a className="button secondary" href={downloadUrl(output.path)} download>下载配音</a>
    </div>
    {dirty && <p role="status">请先保存编排，再采纳配音；当前草稿已保留。</p>}
  </>;
}

export default function VoiceGeneration(props) {
  return <VoiceGenerationPanel key={props.project.id} {...props} />;
}

function VoiceGenerationPanel({ project, busy, dirty, onAdopt, notify }) {
  const [data, setData] = useState(null), [readError, setReadError] = useState(''), [error, setError] = useState('');
  const [text, setText] = useState(''), [language, setLanguage] = useState('en-US'), [voice, setVoice] = useState('af_heart');
  const [speedDraft, setSpeedDraft] = useState(null);
  const [version, setVersion] = useState(0), [submitting, setSubmitting] = useState(false);
  const mounted = useRef(true), operation = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const refresh = () => setVersion(value => value + 1);
  const generation = useGenerationRequest({ projectDomain: 'video', projectId: project.id, type: 'voice', onJob: (_job, source) => {
    refresh(); if (source === 'submit') notify('已提交 Kokoro 配音，完成后试听并选择是否采纳');
  } });
  const recovery = useGenerationRecoveryJobs(generationJobs(data?.jobs, generation.job), { projectId: project.id, type: 'voice', refresh });
  const jobs = recovery.jobs;
  const locked = Boolean(busy) || submitting || generation.busy;
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    api(`/projects/${project.id}/voices`, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setData(result); setReadError('');
      if (result.jobs.some(job => ['queued', 'running'].includes(job.status))) timer = setTimeout(refresh, 1000);
    }).catch(failure => { if (!controller.signal.aborted) setReadError(failure.message); });
    return () => { controller.abort(); clearTimeout(timer); };
  }, [project.id, version]);
  const provider = data?.provider;
  const languages = provider?.languages ?? [];
  const selected = languages.find(item => item.id === language) ?? languages[0];
  const voices = selected?.voices ?? [];
  const chosenVoice = voices.includes(voice) ? voice : voices[0];
  const speedRange = { min: 0.1, max: 5, default: 1, step: 0.1, ...provider?.speed };
  const speed = speedDraft ?? speedRange.default;
  const maximumText = provider?.maximumText ?? 5000;
  const canGenerate = provider?.available && !readError && text.trim() && text.length <= maximumText && chosenVoice
    && Number.isFinite(speed) && speed >= speedRange.min && speed <= speedRange.max;
  const generate = async event => {
    event.preventDefault();
    if (operation.current || locked || generation.blocked || !canGenerate) return;
    operation.current = true; setSubmitting(true); setError('');
    try {
      await generation.submit({ params: { provider: 'fal', text, language: selected.id, voice: chosenVoice, speed } });
    } catch (failure) { if (mounted.current) setError(failure.message); }
    finally { operation.current = false; if (mounted.current) setSubmitting(false); }
  };
  const cancel = async job => {
    try { await api(`/jobs/${job.id}/cancel`, { method: 'POST' }); if (mounted.current) refresh(); }
    catch (failure) { if (mounted.current) setError(failure.message); }
  };
  return <GenerationPanel id="voice" model={selected?.model ?? provider?.model} className="video-generation voice-generation" label="云端配音候选" busy={locked}>
    <form onSubmit={generate}>
      <h3>Kokoro 云端配音</h3>
      <label>配音文本<textarea aria-label="云端配音文本" rows={4} required disabled={locked} maxLength={maximumText} value={text} onChange={event => setText(event.target.value)} placeholder="输入与所选语言对应的旁白" /></label>
      <ModelParameterFields disabled={!provider || locked} controls={[
        { key: 'language', label: '配音语言', ariaLabel: '云端配音语言', value: selected?.id, options: languages.map(item => item.id),
          format: id => languages.find(item => item.id === id).name, onChange: id => {
            setLanguage(id); setVoice(languages.find(item => item.id === id).voices[0]);
          } },
        { key: 'voice', label: '音色', ariaLabel: '云端配音音色', value: chosenVoice, options: voices, disabled: !voices.length, onChange: setVoice },
        { key: 'speed', label: '语速', ariaLabel: '云端配音语速', type: 'number', value: speed, range: speedRange, onChange: setSpeedDraft },
      ]} />
      {selected?.model && <p className="muted">模型：{selected.model}</p>}
      <button className="button primary" type="submit" disabled={locked || generation.blocked || !canGenerate}>生成配音候选</button>
      <GenerationRequestNotice request={generation} disabled={Boolean(busy) || submitting} />
      <p className="muted">{data?.provider.detail || '正在读取云端配音服务…'}</p>
      {!data?.provider.available && <a href="/?view=settings" target="_blank" rel="noreferrer">打开云端配音设置</a>}
      <p className="muted">文本将发送至 fal.ai 并按用量计费。生成后先试听，采纳才会替换项目旁白；原旁白素材仍保留。取消仅停止本地等待与下载，远端任务可能继续运行和计费。</p>
      <button type="button" className="button secondary" onClick={refresh}>刷新配音候选</button>
    </form>
    {(readError || error) && <p role="alert">{readError || error}</p>}
    {data && !jobs.length && <p className="muted">还没有云端配音候选。</p>}
    {jobs.map(job => <article data-voice-generation={job.id} key={job.id}>
      <strong>{job.params?.text}</strong><p>{job.params?.language} · {job.params?.voice} · {job.params?.speed} 倍速</p>
      <p role="status">{statusNames[job.status]} · {Math.round((job.progress || 0) * 100)}%{job.remote ? ` · 提供方任务 ${job.remote.id}` : ''}</p>
      {['queued', 'running'].includes(job.status) && <button type="button" className="button secondary" onClick={() => cancel(job)}>取消云端配音</button>}
      {job.error && <p role="alert">{job.error}</p>}
      <GenerationRecovery job={job} projectId={project.id} type="voice" busy={locked} dirty={dirty} onJob={recovery.onJob} />
      <GenerationOutputs job={job} label="配音" onUse={onAdopt}>{(output, adoptOutput) =>
        <VoiceOutput output={output} current={project.voicePath === output.path} busy={busy} dirty={dirty} onAdopt={adoptOutput} />
      }</GenerationOutputs>
    </article>)}
    {project.voicePath && <div><strong>当前项目旁白 · {project.voiceInfo?.name || '已有旁白'}</strong><audio key={project.voicePath} aria-label="当前项目旁白试听" controls preload="metadata" src={fileUrl(project.voicePath)} /></div>}
  </GenerationPanel>;
}
