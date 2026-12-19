import React, { useEffect, useRef, useState } from 'react';
import { api } from './api';

export default function GenerationModels({ kind, settings, draft, onSet, onProviderChange, dirty, busy, version }) {
  const label = kind === 'image' ? '图像' : '视频';
  const [data, setData] = useState(null), [error, setError] = useState(''), [query, setQuery] = useState(''), [refreshing, setRefreshing] = useState(false);
  const active = useRef(null);
  const base = settings[`${kind}ApiBase`] || '', model = settings[`${kind}Model`] || '';
  const config = settings.generationConnections;
  const managed = config && (config.routes[kind] !== 'legacy' || config.stopped.includes(kind));
  useEffect(() => {
    const controller = new AbortController(); active.current = controller;
    setData(null); setError(''); setRefreshing(false); setQuery('');
    if (managed) return;
    api(`/generation/models?kind=${kind}`, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setData(result);
    }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => { active.current?.abort(); controller.abort(); };
  }, [kind, base, model, settings[`${kind}ApiKeyConfigured`], version, managed, config?.revision]);
  const refresh = async () => {
    active.current?.abort();
    const controller = new AbortController(); active.current = controller;
    setRefreshing(true); setError('');
    try {
      const result = await api('/generation/models', { method: 'POST', body: { kind }, signal: controller.signal });
      if (!controller.signal.aborted) setData(result);
    } catch (cause) { if (!controller.signal.aborted) setError(cause.message); }
    finally { if (!controller.signal.aborted) setRefreshing(false); }
  };
  if (managed) return <p className="muted" role="status">{label}生成{config.stopped.includes(kind) ? '已停用' : '使用独立连接'}，请在「生成连接」中管理。原设置已隐藏，切回「沿用输出与制作」后恢复显示。</p>;
  const providers = data?.providers || [];
  const draftBase = (draft[`${kind}ApiBase`] || '').trim().replace(/\/+$/, '');
  const providerId = providers.find(provider => provider.id !== 'compatible' && provider.base === draftBase)?.id || 'compatible';
  const selected = draft[`${kind}Model`] || '';
  const models = [...(data?.base === draftBase ? data.models : [])];
  if (selected && !models.some(item => item.id === selected)) models.push({ id: selected, source: 'selected' });
  const visible = models.filter(item => item.id === selected || item.id.toLowerCase().includes(query.toLowerCase()));
  return <div className="generation-models" role="group" aria-label={`${label}服务商与模型目录`}>
    <div className="form-row"><label>{label}服务商<select aria-label={`${label}服务商`} value={providerId} disabled={!data || busy || refreshing}
      onChange={event => onProviderChange(providers.find(item => item.id === event.target.value))}>
      {providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
    </select></label><button type="button" className="button secondary" disabled={busy || refreshing || dirty || !base || data?.presetOnly}
      onClick={refresh}>{refreshing ? '正在刷新…' : `刷新${label}模型目录`}</button></div>
    <div className="form-row"><label>搜索{label}模型<input aria-label={`搜索${label}模型`} value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label>从目录选择{label}模型<select aria-label={`${label}目录模型`} value={selected} disabled={busy || refreshing || !data}
        onChange={event => onSet(`${kind}Model`, event.target.value)}>
        <option value="">请选择模型</option>{visible.map(item => <option key={item.id} value={item.id}>{item.id}{item.supported === true ? ' · 已适配' : item.supported === false ? ' · 尚未适配' : ''}{item.source === 'preset' ? ' · 服务预设' : item.source === 'selected' ? ' · 当前填写' : ''}</option>)}
      </select></label></div>
    <p className="muted" role="status">{dirty ? '保存设置后可刷新目录' : data?.presetOnly ? data.detail : data?.refreshedAt ? `${label}目录已刷新 · ${data.models.filter(item => item.source === 'catalog').length} 个模型` : '尚未刷新；可从服务预设选择或手动填写模型 ID'}</p>
    <p className="muted">目录不代表账户可调用；fal 仅开放已适配模型，选择后仍需保存设置。切换服务商会清除原密钥，填写新密钥后保存。</p>
    {error && <p className="inline-error" role="alert">{error}</p>}
  </div>;
}
