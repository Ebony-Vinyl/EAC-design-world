import React, { useRef, useState } from 'react';
import './generation-connections.css';

const kinds = { image: '图像', video: '视频', tts: '云端配音', audio: '音乐与音效' };
const labels = { stored: '本地保存', environment: '环境变量', account: '工作区账号', none: '免密钥' };

// Build a writable draft from public fields only. Missing apiKey means preserve,
// an explicit empty string means clear. Never echo the public status flags.
function editable(config) {
  const profiles = config.profiles.map(({ id, name, kind, provider, base, model, enabled, source }) =>
    ({ id, name, kind, provider, base, model, enabled, source }));
  return { profiles, revision: config.revision, routes: { ...config.routes }, disabledProviders: [...config.disabledProviders] };
}

function defaults(provider, kind) {
  return { kind, provider: provider.id, base: provider.base, model: provider.models[kind]?.[0] || '',
    source: provider.id === 'local' ? 'none' : 'stored' };
}

function Credential({ profile, provider, saved, change }) {
  const { source, apiKey } = profile;
  const same = saved?.provider === profile.provider && saved.source === source && saved.kind === profile.kind && saved.base === profile.base;
  const configured = same && saved.configured;
  return <>
    <label>凭据来源<select aria-label="凭据来源" value={source} onChange={event => change({ source: event.target.value }, true)}>
      {provider.sources.map(id => <option key={id} value={id}>{labels[id]}</option>)}
    </select></label>
    {source === 'stored' && <div className="secret-field">
      <label>连接密钥<input type="password" autoComplete="new-password" spellCheck={false} maxLength={4096}
        placeholder={configured && apiKey === undefined ? '已配置 · 留空保持不变' : '输入新密钥'} value={apiKey || ''}
        onChange={event => change({ apiKey: event.target.value || undefined })} /></label>
      <div className="secret-status-row">
        <span className="secret-status" role="status">{apiKey === '' ? '保存后清除密钥' : apiKey ? '保存后更新密钥' : configured ? '密钥已配置' : '密钥未配置'}</span>
        {(configured || apiKey) && apiKey !== '' && <button className="secret-clear" type="button" onClick={() => change({ apiKey: '' })}>清除连接密钥</button>}
      </div>
    </div>}
    {source === 'environment' && <p className="muted">从服务进程读取 {provider.variable}。{same && (configured ? '已配置' : '未配置')}</p>}
    {source === 'account' && <p className="muted">使用宿主提供的 OpenDesign 工作区凭据。{same && (configured ? '已连接' : '账号未连接')}</p>}
    {source === 'none' && <p className="muted">仅限本机免密钥服务。</p>}
  </>;
}

export default function GenerationConnections({ settings, onSave, busy, connected = true, hidden = false }) {
  const config = settings.generationConnections;
  const [draft, setDraft] = useState(null);
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  if (!config) return hidden ? null : <p className="muted">当前服务尚未提供生成连接设置。</p>;
  const state = draft || editable(config);
  const stale = state.revision !== config.revision;
  const locked = saving || busy || !connected;
  const current = state.profiles.find(item => item.id === selected) || state.profiles[0];
  const provider = config.providers.find(item => item.id === current?.provider);
  const saved = config.profiles.find(item => item.id === current?.id);
  const stopped = item => !item.enabled || state.disabledProviders.includes(item.provider);
  const update = patch => { setError(''); setDraft({ ...state, ...patch }); };
  const change = (patch, resetKey = false) => {
    const item = { ...current, ...patch };
    if (item.apiKey === undefined) delete item.apiKey;
    if (resetKey) {
      // Returning to the old service in this draft must not restore a previous secret.
      if (item.source === 'stored') item.apiKey = '';
      else delete item.apiKey;
    }
    const routes = { ...state.routes };
    if (item.kind !== current.kind && routes[current.kind] === item.id) routes[current.kind] = 'off';
    update({ profiles: state.profiles.map(profile => profile === current ? item : profile), routes });
  };
  const add = () => {
    const initial = config.providers.find(item => item.id === 'fal');
    const item = { id: crypto.randomUUID(), name: `连接 ${state.profiles.length + 1}`, enabled: true, ...defaults(initial, 'image') };
    update({ profiles: [...state.profiles, item] });
    setSelected(item.id);
  };
  const remove = () => {
    const routes = { ...state.routes };
    if (routes[current.kind] === current.id) routes[current.kind] = 'off';
    update({ profiles: state.profiles.filter(item => item !== current), routes });
    setSelected('');
  };
  const clear = () => { setDraft(null); setError(''); };
  const submit = async event => {
    event.preventDefault();
    if (locked || !draft || stale || pending.current) return;
    pending.current = true;
    setSaving(true);
    try {
      if (await onSave({ generationConnections: draft })) clear();
      else setError('连接保存失败，已保留更改');
    } catch { setError('连接保存失败，已保留更改'); }
    finally { pending.current = false; setSaving(false); }
  };
  // Keep drafts mounted across Settings tabs, including the new write-only value.
  return <div hidden={hidden}>
    <form className="settings-form generation-connections" onSubmit={submit}>
      <div className="section-heading"><div><h2>生成连接</h2><p>每种用途只使用指定的连接。停用或缺少凭据时不会自动换用其他服务。</p></div></div>
      <fieldset disabled={locked || stale}>
        <legend>供应商开关</legend>
        <div className="connection-toggles">{config.providers.map(item => {
          const disabled = state.disabledProviders.includes(item.id);
          return <label key={item.id}><input type="checkbox" checked={!disabled} onChange={() => update({ disabledProviders: disabled
            ? state.disabledProviders.filter(id => id !== item.id) : [...state.disabledProviders, item.id] })} />{item.name}</label>;
        })}</div>
        <p className="muted">开关同时影响该供应商的所有连接和输出与制作中的原设置。</p>
      </fieldset>
      <fieldset disabled={locked || stale}>
        <legend>默认连接</legend>
        <div className="connection-grid">{Object.entries(kinds).map(([kind, label]) => <label key={kind}>{label}连接
          <select aria-label={`${label}连接`} value={state.routes[kind]} onChange={event => update({ routes: { ...state.routes, [kind]: event.target.value } })}>
            <option value="legacy">沿用输出与制作</option><option value="off">停用</option>
            {state.profiles.filter(item => item.kind === kind).map(item => <option key={item.id} value={item.id}>{item.name}{stopped(item) && ' · 已停用'}</option>)}
          </select></label>)}</div>
        {!draft && config.stopped.length > 0 && <p role="status">已停用 · {config.stopped.map(id => kinds[id]).join('、')}</p>}
      </fieldset>
      <fieldset disabled={locked || stale}>
        <legend>连接档案</legend>
        <div className="form-row"><label>编辑连接<select disabled={!current} value={current?.id || ''} onChange={event => setSelected(event.target.value)}>
          {!current && <option value="">暂无连接</option>}
          {state.profiles.map(item => <option key={item.id} value={item.id}>{item.name} · {kinds[item.kind]}{stopped(item) && ' · 已停用'}</option>)}
        </select></label>
          <button className="button secondary" type="button" disabled={state.profiles.length >= config.maxProfiles} onClick={add}>添加连接</button></div>
        {current && <div className="connection-grid" key={current.id}>
          <label>连接名称<input required maxLength={64} value={current.name} onChange={event => change({ name: event.target.value })} /></label>
          <label>用途<select aria-label="用途" value={current.kind} onChange={event => {
            const kind = event.target.value;
            change(defaults(provider.kinds.includes(kind) ? provider : config.providers.find(item => item.kinds.includes(kind)), kind), true);
          }}>{Object.entries(kinds).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
          <label>连接供应商<select aria-label="连接供应商" value={provider.id} onChange={event => change(defaults(config.providers.find(item => item.id === event.target.value), current.kind), true)}>
            {config.providers.filter(item => item.kinds.includes(current.kind)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          <label>服务地址<input required type="url" readOnly={!provider.editableBase} maxLength={2000} value={current.base} onChange={event => change({ base: event.target.value }, true)} /></label>
          {provider.models[current.kind] && <label>默认模型{provider.editableModel
            ? <input required maxLength={160} value={current.model} onChange={event => change({ model: event.target.value })} />
            : <select value={current.model} onChange={event => change({ model: event.target.value })}>{provider.models[current.kind].map(id => <option key={id} value={id}>{id}</option>)}</select>}</label>}
          <Credential profile={current} provider={provider} saved={saved} change={change} />
          <label className="connection-toggle"><input type="checkbox" checked={current.enabled} onChange={event => change({ enabled: event.target.checked })} />启用连接</label>
          <div className="button-row"><button className="button secondary" type="button" disabled={stopped(current) || state.routes[current.kind] === current.id}
            onClick={() => update({ routes: { ...state.routes, [current.kind]: current.id } })}>设为{kinds[current.kind]}默认</button>
            <button className="button secondary" type="button" onClick={remove}>删除连接</button></div>
        </div>}
        {current && <p className="muted">切换用途、供应商、地址或凭据来源会清除原密钥。删除默认连接后，该用途将停用。</p>}
      </fieldset>
      {(stale || error) && <p className="inline-error" role="alert">{stale ? '连接已在其他位置更新，请放弃更改后重新编辑。' : error}</p>}
      <div className="settings-actions"><button type="button" className="button secondary" disabled={locked || !draft} onClick={clear}>放弃更改</button>
        <button type="submit" className="button primary" disabled={locked || stale || !draft}>{saving ? '正在保存…' : '保存连接'}</button></div>
    </form>
  </div>;
}
