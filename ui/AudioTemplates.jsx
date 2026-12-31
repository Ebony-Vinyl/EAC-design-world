import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AudioLines, Check, Download, HardDrive, LoaderCircle, Play, RefreshCw } from 'lucide-react';
import { api } from './api';

const formatBytes = bytes => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

function PackDownload({ template, installation, busy, onAction }) {
  const kokoro = template.pack === 'kokoro';
  const current = (installation?.pack || 'mambo') === (kokoro ? 'kokoro' : 'mambo') ? installation : null;
  const running = current?.status === 'running';
  const retry = ['failed', 'cancelled'].includes(current?.status);
  const size = template.downloadBytes ? formatBytes(template.downloadBytes) : '';
  if (template.installed && !running) return null;
  if (kokoro && !size) return <p className="muted">此平台暂不支持本地 Kokoro 音色。</p>;
  return <div className="audio-download">
    <div className="audio-download-row">
      <span className="muted">{kokoro ? `共 ${size}，含运行环境。下载一次即可离线使用，无需 API 密钥。`
        : `模型约 ${size}，需要 Python 3.12，依赖另计。下载后可离线使用。`}</span>
      {running ? <button className="button ghost" disabled={busy} onClick={() => onAction(template.id, 'cancel')}>取消下载</button>
        : <button className="button primary" disabled={busy || installation?.status === 'running'} onClick={() => onAction(template.id, 'install')}><Download size={15} />{retry ? '重试下载' : '下载到本地'}</button>}
    </div>
    {running && <div className="audio-install-progress" role="status"><div><LoaderCircle size={14} className="spin" />{current.detail}</div>
      {current.phase === 'downloading' && current.totalBytes > 0 && <><progress aria-label={`${kokoro ? 'Kokoro' : '曼波'}模型下载进度`} value={current.preparedBytes || 0} max={current.totalBytes} />
        <small>{formatBytes(current.preparedBytes || 0)} / {formatBytes(current.totalBytes)}</small></>}
    </div>}
    {current?.status === 'failed' && <p className="inline-error" role="alert">{current.error}</p>}
    {current?.status === 'cancelled' && <p className="muted" role="status">已取消下载。</p>}
  </div>;
}

function VoiceCard({ template, installation, busy, onAction, pending, takePlayback }) {
  const audio = useRef(null);
  const [playError, setPlayError] = useState('');
  const { id, name, sampleUrl, selected, preview, available } = template;
  const generating = preview?.status === 'running';
  const play = useCallback(() => {
    const player = audio.current;
    takePlayback(player);
    setPlayError('');
    player.play().catch(error => {
      if (error.name !== 'AbortError') setPlayError('试听已就绪，请点击播放器播放。');
    });
  }, [takePlayback]);
  useEffect(() => {
    if (pending.current !== id) return;
    if (preview?.status === 'failed') pending.current = null;
    else if (sampleUrl && !generating) play();
  }, [id, sampleUrl, preview?.status, generating, pending, play]);
  const listen = () => {
    if (sampleUrl) return play();
    takePlayback(null);
    setPlayError('');
    pending.current = id;
    onAction(id, 'preview');
  };
  return <article className={`audio-template-card${selected ? ' selected' : ''}`} aria-label={name}>
    <div className="audio-template-row">
      <div className="audio-template-info">
        <div className="audio-template-title"><AudioLines size={17} /><h3>{name}</h3>{template.gender && <span className="muted">{template.gender}</span>}
          {selected && <span className="audio-selected"><Check size={13} />当前默认</span>}</div>
        {template.description && <p>{template.description}</p>}
        {!available && !template.pack && id !== 'mambo-zh' && <p>当前设备不可用</p>}
      </div>
      <div className="audio-template-actions">
        <button className="button secondary" disabled={generating || (!sampleUrl && (!available || busy))} onClick={listen}>
          {generating ? <><LoaderCircle size={15} className="spin" />正在生成试听</> : <><Play size={15} />试听音色</>}</button>
        {!selected && <button className="button secondary" disabled={!available || busy} onClick={() => onAction(id, 'select')}>设为默认</button>}
      </div>
    </div>
    {id === 'mambo-zh' && <PackDownload {...{ template, installation, busy, onAction }} />}
    {preview?.status === 'failed' && <p className="inline-error" role="alert">{preview.error}</p>}
    {sampleUrl && <audio ref={audio} aria-label={`${name}试听`} controls preload="none" src={sampleUrl}
      onPlay={event => { if (!event.currentTarget.paused) { takePlayback(event.currentTarget); setPlayError(''); } }}
      onError={() => setPlayError('无法播放样音，请刷新后重试。')} />}
    {playError && <small className="muted" role="status">{playError}</small>}
  </article>;
}

export default function AudioTemplates({ onChanged, notify }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false), actionLock = useRef(false), controller = useRef(null);
  const pending = useRef(null), active = useRef(null);
  // Native controls and generated samples share one playback request.
  const takePlayback = useCallback(player => {
    pending.current = null;
    if (active.current !== player) active.current?.pause();
    active.current = player;
  }, []);
  const refresh = useCallback(async () => {
    if (controller.current || actionLock.current) return;
    const request = new AbortController();
    controller.current = request;
    try {
      const result = await api('/audio-templates', { signal: request.signal });
      if (!request.signal.aborted) { setData(result); setError(''); }
    } catch (err) { if (!request.signal.aborted) setError(err.message); }
    finally { if (controller.current === request) controller.current = null; }
  }, []);
  useEffect(() => {
    mounted.current = true;
    refresh();
    return () => {
      mounted.current = false;
      controller.current?.abort();
      controller.current = null;
      takePlayback(null);
    };
  }, [refresh, takePlayback]);
  const templates = data?.templates || [];
  const polling = data?.installation?.status === 'running' || templates.some(item => item.preview?.status === 'running');
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => { if (!document.hidden) refresh(); }, 2000);
    return () => clearInterval(timer);
  }, [polling, refresh]);
  const mutate = async (id, method) => {
    if (actionLock.current) return;
    controller.current?.abort();
    actionLock.current = true;
    setBusy(true); setError('');
    try {
      const result = await api(`/audio-templates/${encodeURIComponent(id)}/${method}`, { method: 'POST', body: {} });
      if (!mounted.current) return;
      setData(result);
      if (method === 'select') {
        const voice = result.templates.find(item => item.id === id);
        notify?.(`已将${voice?.name || id}设为默认旁白音色`);
        await onChanged?.();
      }
    } catch (err) {
      if (method === 'preview') pending.current = null;
      if (mounted.current) setError(err.message);
    } finally { actionLock.current = false; if (mounted.current) setBusy(false); }
  };
  const pack = templates.filter(item => item.pack === 'kokoro');
  const actions = { installation: data?.installation, busy, onAction: mutate };
  const card = template => <VoiceCard key={template.id} template={template} {...actions} pending={pending} takePlayback={takePlayback} />;
  return <div className="audio-template-workspace">
    <div className="audio-template-toolbar"><span className="muted">{data && `${templates.length} 款音色 · `}仅用于后续本地旁白，不影响云端候选和已有音频。</span>
      <button className="button ghost" disabled={busy} onClick={refresh} aria-label="刷新音频模板"><RefreshCw size={15} />刷新</button></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {data?.customVoice && <p className="muted">当前默认：{data.customVoice}（自定义系统声音）</p>}
    {!data && !error && <div className="audio-template-loading" role="status"><LoaderCircle size={20} className="spin" />正在读取本地音色…</div>}
    {templates.filter(item => item.id === 'default').map(card)}
    {pack.length > 0 && <section className="audio-pack" aria-label="Kokoro 本地音色包">
      <div className="audio-template-title"><HardDrive size={17} /><h3>Kokoro 本地音色包</h3><span className="muted">{pack.length} 款共用一个模型{pack[0].installed && ' · 已安装'}</span></div>
      <PackDownload template={pack[0]} {...actions} />
      <div className="audio-template-grid">{pack.map(card)}</div>
    </section>}
    {templates.filter(item => item.id !== 'default' && item.pack !== 'kokoro').map(card)}
  </div>;
}
