import React, { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, CircleAlert, FolderOpen, LoaderCircle, Plus } from 'lucide-react';
import { api } from './api';
import Dialog from './Dialog';
import './template-preview.css';

const modes = [['native', '原生动效'], ['source', '源码编辑'], ['reference', '参考创作']];
const licenseName = value => typeof value === 'string' ? value : value?.name || '';
const readable = value => typeof value === 'string' ? value : value && typeof value === 'object'
  ? [value.name || value.path || value.id, value.version, value.reason].filter(Boolean).join(' · ') : '';

export function TemplateInformation({ detail }) {
  const sections = [['guides', '制作指南', '此来源未提供制作指南。'], ['prompts', '复现提示词', '此来源未提供复现提示词。']];
  const licenses = detail.license ? licenseName(detail.license) : [...new Set((detail.files || []).map(file => licenseName(file.license)).filter(Boolean))].join(' · ');
  return <div className="tp-information">
    {sections.map(([key, title, empty]) => <section key={key} aria-label={title}>
      <h3>{title}</h3>
      {detail[key]?.length ? detail[key].map((item, index) => <div className="tp-text-entry" key={`${item.title}-${index}`}>
        {item.title && <h4>{item.title}</h4>}<pre>{typeof item.text === 'string' ? item.text : ''}</pre>
      </div>) : <p className="muted">{empty}</p>}
    </section>)}
    <section aria-label="依赖与许可"><h3>依赖与许可</h3>
      {detail.dependencies?.length ? <ul>{detail.dependencies.map((item, index) => <li key={index}>{readable(item)}</li>)}</ul> : <p className="muted">未列出依赖。</p>}
      <p>{licenses || '未提供许可信息。'}{detail.license?.author ? ` · ${detail.license.author}` : ''}</p>
    </section>
  </div>;
}

export function TemplateCopyForm({ detail, sessionId = '', onCreated, onOpen, onBusy, disabled = false }) {
  const [mode, setMode] = useState(() => modes.find(([id]) => detail.capabilities?.[id]?.available)?.[0] || '');
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState(null);
  const lock = useRef(false);
  const submit = async event => {
    event.preventDefault();
    if (lock.current || disabled || created || !title.trim() || !detail.source || !detail.capabilities?.[mode]?.available) return;
    lock.current = true; setBusy(true); setError(''); onBusy?.(true);
    try {
      const result = await api('/design/template-copies', { method: 'POST', body: { source: detail.source, mode, title: title.trim(), brief, sessionId } });
      setCreated(result);
      onCreated?.(result);
    } catch (failure) { setError(failure.message); }
    finally { lock.current = false; setBusy(false); onBusy?.(false); }
  };
  return <section className="tp-copy" aria-label="创建独立副本" aria-busy={busy}>
    <h3>创建独立副本</h3>
    <p className="muted">创建后保留当前作品与草稿；点击“打开副本”再进入新作品。</p>
    <form onSubmit={submit}>
      <fieldset disabled={busy || disabled || Boolean(created)}><legend>编辑模式</legend>
        <div className="tp-modes">{modes.map(([id, label]) => { const capability = detail.capabilities?.[id]; return <label key={id} className={mode === id ? 'selected' : ''}>
          <span><input type="radio" name="template-copy-mode" aria-label={label} value={id} checked={mode === id} disabled={!capability?.available} onChange={() => setMode(id)} />{label}</span>
          <small>{capability?.reason || (capability?.available ? '可用' : '此来源不支持此模式。')}</small>
        </label>; })}</div>
        <label>副本名称<input required maxLength={160} value={title} placeholder={`${detail.template?.name || detail.title || '模板'}的副本`} onChange={event => setTitle(event.target.value)} /></label>
        <label>副本说明<textarea rows={3} maxLength={8000} value={brief} onChange={event => setBrief(event.target.value)} /></label>
      </fieldset>
      {error && <p className="tp-action-error" role="alert"><CircleAlert size={14} />{error}</p>}
      {!created && <button type="submit" className="button primary" disabled={busy || disabled || !title.trim() || !mode || !detail.source}>
        {busy ? <LoaderCircle size={15} className="spin" /> : <Plus size={15} />}创建独立副本
      </button>}
    </form>
    {created && <div className="tp-created" role="status"><p>已创建「{created.project.title}」 · 修订 v{created.artifact.revision}</p>
      <p className="muted">当前作品和选中版本保持不变。</p>
      {onOpen ? <button type="button" className="button primary" onClick={() => onOpen(created)}><FolderOpen size={15} />打开副本</button>
        : <a className="button primary" href={`/?view=design&panel=${created.editor === 'native' ? 'motion' : 'source'}&project=${encodeURIComponent(created.project.id)}&artifact=${encodeURIComponent(created.artifact.id)}`}><FolderOpen size={15} />打开副本</a>}
    </div>}
  </section>;
}

export function TemplatePackageExport({ detail, onBusy, disabled = false }) {
  const [name, setName] = useState('');
  const [author, setAuthor] = useState('');
  const [url, setUrl] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const requiresLicense = detail.source?.type === 'artifact' && !detail.license && detail.capabilities?.source?.available === true;
  const available = detail.capabilities?.package?.available === true || requiresLicense;
  const download = async event => {
    event.preventDefault();
    if (lock.current || disabled || !available || requiresLicense && (!name.trim() || !confirmed)) return;
    lock.current = true; setBusy(true); setError(''); onBusy?.(true);
    try {
      const result = await api('/design/template-packages', { method: 'POST', body: { action: 'export', source: detail.source,
        ...(requiresLicense ? { license: { name: name.trim(), ...(author.trim() ? { author: author.trim() } : {}), ...(url.trim() ? { url: url.trim() } : {}), redistributable: true } } : {}) } });
      const blob = new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' });
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = `${(detail.template?.name || detail.title || 'template').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 100)}.eac-template.json`;
      document.body.append(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (failure) { setError(failure.message); }
    finally { lock.current = false; setBusy(false); onBusy?.(false); }
  };
  return <details className="tp-package-export"><summary>下载 EAC 模板包</summary>
    <p className="muted">EAC 模板包（.eac-template.json），包含已保存版本与许可记录；不承诺兼容 HyperFrames ZIP。</p>
    {!available && <p role="status">{detail.capabilities?.package?.reason || '此来源暂不支持打包。'}</p>}
    <form onSubmit={download}>
      {requiresLicense && available && <fieldset disabled={busy || disabled}><legend>分享许可</legend>
        <label>许可名称<input required maxLength={200} value={name} onChange={event => setName(event.target.value)} /></label>
        <label>作者（可选）<input maxLength={200} value={author} onChange={event => setAuthor(event.target.value)} /></label>
        <label>许可链接（可选）<input type="url" value={url} onChange={event => setUrl(event.target.value)} /></label>
        <label className="tp-license-confirm"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />我有权以该许可分享全部文件</label>
      </fieldset>}
      {!requiresLicense && detail.license && <p>保留来源许可：{licenseName(detail.license)}</p>}
      {error && <p className="tp-action-error" role="alert"><CircleAlert size={14} />{error}</p>}
      <button type="submit" className="button secondary" disabled={busy || disabled || !available || requiresLicense && (!name.trim() || !confirmed)}>
        {busy ? <LoaderCircle size={15} className="spin" /> : <ArrowDownToLine size={15} />}下载 EAC 模板包
      </button>
    </form>
  </details>;
}

export default function TemplatePackage({ sessionId = '', onClose, onCreated, onOpen }) {
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [inspection, setInspection] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);
  const lock = useRef(false);
  const reading = useRef(0);
  useEffect(() => () => { ++reading.current; }, []);
  const readFile = async event => {
    const file = event.target.files?.[0];
    const version = ++reading.current;
    setInspection(null); setText(''); setFileName(file?.name || ''); setError('');
    if (!file) return;
    if (file.size > 6 * 1024 * 1024) { setError('模板包文件超过 6 MiB，请选择更小的 EAC 模板包。'); return; }
    try {
      const content = await file.text();
      if (version === reading.current) setText(content);
    } catch (failure) { if (version === reading.current) setError(failure.message); }
  };
  const inspect = async event => {
    event.preventDefault();
    if (lock.current || copyBusy || !text.trim()) return;
    lock.current = true; setBusy(true); setError(''); setInspection(null);
    try { setInspection(await api('/design/template-packages', { method: 'POST', body: { action: 'inspect', package: JSON.parse(text) } })); }
    catch (failure) { setError(failure.message); }
    finally { lock.current = false; setBusy(false); }
  };
  return <Dialog title="检查 EAC 模板包" className="template-dialog tp-detail" onClose={() => { if (!busy && !copyBusy) onClose(); }}>
    <div className="tp-detail-content tp-package-body">
      <p>检查只展示包内容；创建独立副本后才会新增作品。</p>
      <form className="tp-package-input" onSubmit={inspect}>
        <label>EAC 模板包文件<input type="file" accept=".json,.eac-template.json,application/json" disabled={busy || copyBusy} onChange={readFile} /></label>
        {fileName && <p>{fileName}</p>}
        <label>模板包 JSON<textarea rows={5} maxLength={6 * 1024 * 1024} value={text} disabled={busy || copyBusy} spellCheck={false} onChange={event => { ++reading.current; setText(event.target.value); setInspection(null); setError(''); }} /></label>
        <button type="submit" className="button secondary" disabled={busy || copyBusy || !text.trim()}>{busy && <LoaderCircle size={15} className="spin" />}检查 EAC 模板包</button>
      </form>
      {error && <p className="tp-action-error" role="alert"><CircleAlert size={14} />{error}</p>}
      {inspection && <div className="tp-package-inspection"><h2>{inspection.title}</h2><p>{[inspection.profile, inspection.kind].filter(Boolean).join(' · ')}</p>
        <section aria-label="包文件清单"><h3>包文件清单</h3><div className="tp-file-table"><table><thead><tr><th>文件</th><th>大小</th><th>用途 / 许可</th><th>SHA-256</th></tr></thead>
          <tbody>{inspection.files?.map(file => <tr key={file.path}><td>{file.path}</td><td>{file.bytes} B</td><td>{[file.role, licenseName(file.license)].filter(Boolean).join(' · ')}</td><td>{file.sha256}</td></tr>)}</tbody>
        </table></div></section>
        <TemplateInformation detail={inspection} />
        <TemplateCopyForm detail={inspection} sessionId={sessionId} onCreated={onCreated} onOpen={onOpen} onBusy={setCopyBusy} />
      </div>}
    </div>
  </Dialog>;
}
