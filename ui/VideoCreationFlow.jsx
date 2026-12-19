import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Plus } from 'lucide-react';
import { fileUrl } from './api';
import { readReferenceVideo, parseReferenceUrl } from './video-reference.mjs';
import { referenceCuts } from './video-creation-flow.mjs';
import './video-creation-flow.css';

export default function VideoCreationFlow({ sources, busy, onCreate }) {
  const [form, setForm] = useState({ title: '', summary: '', audience: '', duration: 30, aspectRatio: '16:9', markers: '' });
  const [reference, setReference] = useState(null);
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [preview, setPreview] = useState('');
  const [previewFailure, setPreviewFailure] = useState(false);
  const [duration, setDuration] = useState(0);
  const video = useRef(null), controller = useRef(null), local = useRef(null);
  const locked = busy || reading;
  const change = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const select = value => {
    setReference(value); setError(''); setDuration(value?.duration || 0); setPreviewFailure(false);
    setForm(current => ({ ...current, markers: '', title: current.title || value?.name?.replace(/\.[^.]+$/, '') || '' }));
  };
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    const url = reference?.file ? URL.createObjectURL(reference.file) : fileUrl(reference?.path);
    setPreview(url);
    return () => { if (reference?.file) URL.revokeObjectURL(url); };
  }, [reference]);
  const chooseFile = file => {
    if (!file) return;
    if (!file.size || file.size > 512 * 1024 * 1024 || !/\.(mp4|mov|webm|m4v|mkv|avi)$/i.test(file.name)) {
      setError('请选择非空且不超过 512 MB 的 MP4、MOV、WebM、M4V、MKV 或 AVI 视频'); return;
    }
    select({ name: file.name, file });
  };
  const load = async () => {
    if (controller.current || busy) return;
    const current = new AbortController(); controller.current = current;
    setReading(true); setError('');
    try {
      const file = await readReferenceVideo(link, { signal: current.signal });
      if (!current.signal.aborted) chooseFile(file);
    } catch (failure) { setError(failure.message); }
    finally { controller.current = null; setReading(false); }
  };
  const submit = async event => {
    event.preventDefault();
    if (locked) return;
    setError('');
    try {
      if (reference && duration) referenceCuts(duration, form.markers);
      await onCreate(form, reference);
    } catch (failure) { setError(failure.message); }
  };
  let external;
  try { external = parseReferenceUrl(link).href; } catch { /* Show the reason on import. */ }
  return <form className="video-creation-flow" onSubmit={submit} onDrop={event => {
    event.stopPropagation(); event.preventDefault(); if (!locked) chooseFile(event.dataTransfer.files[0]);
  }}>
    <fieldset disabled={locked}>
      <div className="video-creation-grid">
        <label>新项目名称<input required maxLength={160} value={form.title} onChange={event => change('title', event.target.value)} /></label>
        <label>新项目画幅<select value={form.aspectRatio} onChange={event => change('aspectRatio', event.target.value)}>
          <option value="16:9">横版 16:9</option><option value="9:16">竖版 9:16</option><option value="1:1">方版 1:1</option>
        </select></label>
        <label>目标受众<input maxLength={500} value={form.audience} onChange={event => change('audience', event.target.value)} /></label>
        {!reference && <label>目标时长 / 秒<input type="number" required min="1" max="3600" step="0.01" value={form.duration} onChange={event => change('duration', Number(event.target.value))} /></label>}
      </div>
      <label>创作简报 · 每行一个镜头<textarea aria-label="创作简报" required={!reference} rows={3} maxLength={16000} value={form.summary}
        onChange={event => change('summary', event.target.value)} placeholder="开场展示产品外观&#10;录屏演示操作&#10;人物总结使用体验" /></label>
      <label>参考视频或社媒链接<input value={link} maxLength={4096} placeholder="https://…" onChange={event => { setLink(event.target.value); setError(''); }} /></label>
      <div className="video-creation-actions">
        <button type="button" className="button secondary" disabled={!link.trim()} onClick={load}>读取参考链接</button>
        {external && <a className="button secondary" href={external} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} />打开原页面</a>}
        <input hidden aria-label="选择本地参考片" ref={local} type="file" accept="video/*" onChange={event => { chooseFile(event.target.files[0]); event.target.value = ''; }} />
        <button type="button" className="button secondary" onClick={() => local.current.click()}>选择本地参考片</button>
        {sources.length > 0 && <label>项目中的视频<select aria-label="已有参考片" value={reference?.path || ''} onChange={event => select(sources.find(item => item.path === event.target.value) || null)}>
          <option value="">使用已有素材或成片…</option>{sources.map(item => <option key={item.path} value={item.path}>{item.name}</option>)}
        </select></label>}
      </div>
      <p className="muted">可拖入本地视频。链接仅读取允许跨域访问的公开视频或页面中的公开媒体，最多 128 MB。创建项目时才会导入所选文件。</p>
    </fieldset>
    {reading && <div className="video-creation-actions" role="status">正在读取视频…<button type="button" className="button secondary" onClick={() => controller.current?.abort()}>取消读取</button></div>}
    {error && <div className="video-reference-fallback" role="alert"><strong>{error}</strong>
      <p>可换用直链、本地文件、录屏或已有素材，也可以写下镜头和节奏，按文字简报继续。{reference && `当前仍选用 ${reference.name}。`}</p>
      <button type="button" className="button secondary" disabled={locked} onClick={() => { select(null); setLink(''); }}>改用文字简报</button>
    </div>}
    {reference && <fieldset disabled={locked}>
      <div className="video-creation-actions"><strong>已选择 {reference.name}</strong>
        <button type="button" className="button secondary" onClick={() => select(null)}>移除参考片</button></div>
      {preview && <video key={preview} aria-label="参考片预览" controls preload="metadata" src={preview} ref={video}
        onLoadedMetadata={event => { if (Number.isFinite(event.target.duration)) setDuration(event.target.duration); }} onError={() => setPreviewFailure(true)} />}
      {previewFailure && <p className="muted">浏览器无法预览，可改选 H.264 MP4，或继续由本地服务探测文件。</p>}
      <div className="video-creation-actions">
        <label>剪点 / 秒<input aria-label="参考片剪点" value={form.markers} placeholder="例如 2.5, 6, 9.2" onChange={event => change('markers', event.target.value)} /></label>
        <button type="button" className="button secondary" disabled={!duration || previewFailure} onClick={() => {
          const at = Math.round(video.current.currentTime * 1000) / 1000;
          const markers = [form.markers, at].filter(value => value !== '').join(', ');
          try { referenceCuts(duration, markers); change('markers', markers); setError(''); } catch (failure) { setError(failure.message); }
        }}><Plus size={14} />标记当前剪点</button>
      </div>
      <p className="muted">{duration ? `全片 ${duration.toFixed(2)} 秒。` : ''}按剪点把原片拆为可替换的时间线片段，留空则保留整片。每行简报依次作为镜头说明。</p>
    </fieldset>}
    {!reference && <p className="muted">将目标时长均分给每行镜头，保存待确认的分镜方案。可在制作流程绑定素材并调整时长。</p>}
    <button className="button primary" disabled={locked}>{reference ? '从参考片创建时间线' : '按简报创建分镜项目'}</button>
  </form>;
}
