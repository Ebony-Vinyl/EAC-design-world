import React, { useEffect, useRef, useState } from 'react';
import { api, fileUrl, statusNames } from './api';
import { GenerationRequestNotice, generationJobs, useGenerationRequest } from './generation-request.js';
import GenerationRecovery, { useGenerationRecoveryJobs } from './GenerationRecovery.jsx';
import { GenerationPanel, ModelParameterFields } from './GenerationPanel.jsx';

const referenceLimit = 3 * 1024 * 1024;
const defaultCounts = [1, 2, 3, 4];
const defaultSizes = ['1024x1024', '1536x1024', '1024x1536'];
const referenceBytes = src => {
  const match = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(src || '');
  if (!match || match[1].length % 4) throw new Error('参考图仅支持本地 PNG、JPEG、WebP 图片。');
  const bytes = match[1].length / 4 * 3 - (match[1].endsWith('==') ? 2 : match[1].endsWith('=') ? 1 : 0);
  if (!bytes || bytes > referenceLimit) throw new Error('参考图总大小不能超过 3 MiB。');
  return bytes;
};

export default function MotionImages(props) {
  return <MotionImagesPanel key={props.projectId} {...props} />;
}

function MotionImagesPanel({ projectId, selected, editable, dirty = false, onUse, notify }) {
  const [data, setData] = useState(null), [error, setError] = useState('');
  const [prompt, setPrompt] = useState(''), [count, setCount] = useState(2), [size, setSize] = useState('1024x1024');
  const [mode, setMode] = useState('generate');
  const [request, setRequest] = useState(0), [busy, setBusy] = useState(false), [preview, setPreview] = useState(null);
  const [broken, setBroken] = useState(() => new Set());
  const [references, setReferences] = useState([]), [referenceError, setReferenceError] = useState('');
  const [fileLoading, setFileLoading] = useState(false);
  const mounted = useRef(true), operation = useRef(false);
  const referenceDraft = useRef([]), reading = useRef(0), reader = useRef(null), loadingFile = useRef(false), sequence = useRef(0);
  const currentUse = useRef(onUse);
  currentUse.current = onUse;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; ++reading.current; reader.current?.abort(); };
  }, []);
  const refresh = () => setRequest(value => value + 1);
  const generation = useGenerationRequest({ projectDomain: 'design', projectId, type: 'image-generate', onJob: refresh });
  const recovery = useGenerationRecoveryJobs(generationJobs(data?.jobs, generation.job), { projectId, type: 'image-generate', refresh });
  const jobs = recovery.jobs;
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    api(`/design/projects/${projectId}/images`, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setData(result); setError('');
      if (result.jobs.some(job => ['queued', 'running'].includes(job.status))) timer = setTimeout(refresh, 1000);
    }).catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
    return () => { controller.abort(); clearTimeout(timer); };
  }, [projectId, request]);
  const provider = data?.provider;
  const requiresReference = provider?.requiresReference === true;
  const chosenMode = requiresReference ? 'edit' : provider?.edits === false ? 'generate' : mode;
  const maxReferences = Math.min(16, provider?.maxReferences ?? 1);
  const countOptions = provider?.counts ?? (requiresReference ? [1] : defaultCounts);
  const sizeOptions = provider?.sizes ?? (requiresReference ? [] : defaultSizes);
  const chosenCount = countOptions.includes(count) ? count : countOptions[0];
  const chosenSize = sizeOptions.includes(size) ? size : sizeOptions[0];
  const locked = busy || fileLoading || generation.busy;
  const referenceReady = requiresReference ? references.length >= 1 && references.length <= maxReferences && !referenceError
    : chosenMode !== 'edit' || editable && selected?.type === 'image' && provider?.edits !== false;
  const canGenerate = provider?.available && prompt.trim() && countOptions.includes(chosenCount)
    && (!sizeOptions.length || sizeOptions.includes(chosenSize)) && referenceReady;
  useEffect(() => {
    ++reading.current; reader.current?.abort(); loadingFile.current = false; setFileLoading(false);
  }, [projectId, provider?.model, requiresReference]);
  const changeReferences = next => {
    referenceDraft.current = next; setReferences(next); setReferenceError(''); setError('');
  };
  const addFiles = async event => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (!files.length || operation.current || loadingFile.current || !requiresReference) return;
    setError(''); setReferenceError('');
    if (referenceDraft.current.length + files.length > maxReferences) { setReferenceError(`最多添加 ${maxReferences} 张参考图，重复图片也计数。`); return; }
    if (files.some(file => !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))) { setReferenceError('参考图仅支持本地 PNG、JPEG、WebP 图片。'); return; }
    if (referenceDraft.current.reduce((sum, item) => sum + item.bytes, 0) + files.reduce((sum, file) => sum + file.size, 0) > referenceLimit) {
      setReferenceError('参考图总大小不能超过 3 MiB。'); return;
    }
    const version = ++reading.current;
    loadingFile.current = true; setFileLoading(true);
    try {
      const added = [];
      for (const file of files) {
        const src = await new Promise((resolve, reject) => {
          const next = new FileReader(); reader.current = next;
          next.onload = () => resolve(next.result);
          next.onerror = () => reject(new Error(`无法读取「${file.name}」，请重新选择图片。`));
          next.onabort = () => reject(new Error('图片读取已取消。'));
          next.readAsDataURL(file);
        });
        if (!mounted.current || version !== reading.current) return;
        added.push({ id: ++sequence.current, src, name: file.name, bytes: referenceBytes(src) });
      }
      if (mounted.current && version === reading.current) changeReferences([...referenceDraft.current, ...added]);
    } catch (failure) { if (mounted.current && version === reading.current) setReferenceError(failure.message); }
    finally { if (mounted.current && version === reading.current) { reader.current = null; loadingFile.current = false; setFileLoading(false); } }
  };
  const addSelected = () => {
    if (operation.current || loadingFile.current || !editable || selected?.type !== 'image') return;
    setError(''); setReferenceError('');
    try {
      const src = selected.src, bytes = referenceBytes(src);
      if (referenceDraft.current.length >= maxReferences) throw new Error(`最多添加 ${maxReferences} 张参考图，重复图片也计数。`);
      if (referenceDraft.current.reduce((sum, item) => sum + item.bytes, bytes) > referenceLimit) throw new Error('参考图总大小不能超过 3 MiB。');
      changeReferences([...referenceDraft.current, { id: ++sequence.current, src, bytes, name: selected.name || '所选图片' }]);
    } catch (failure) { setReferenceError(failure.message); }
  };
  const moveReference = (index, direction) => {
    if (operation.current || loadingFile.current || index + direction < 0 || index + direction >= references.length) return;
    const next = [...references];
    [next[index], next[index + direction]] = [next[index + direction], next[index]];
    changeReferences(next);
  };
  const generate = async event => {
    event.preventDefault();
    if (operation.current || loadingFile.current || generation.busy || generation.blocked || !canGenerate) return;
    operation.current = true; setBusy(true); setError('');
    try {
      if (chosenMode === 'edit' && !requiresReference) referenceBytes(selected.src);
      await generation.submit({ params: { prompt, count: chosenCount,
        ...(sizeOptions.length ? { size: chosenSize } : {}),
        ...(requiresReference ? { referenceImages: references.map(item => item.src) } : chosenMode === 'edit' ? { referenceImage: selected.src } : {}) } });
    } catch (failure) { if (mounted.current) setError(failure.message); }
    finally { operation.current = false; if (mounted.current) setBusy(false); }
  };
  const useCandidate = async (candidate, mode) => {
    if (operation.current || generation.busy || loadingFile.current || !editable || mode === 'replace' && (selected?.type !== 'image' || selected.locked)) return;
    const layerId = mode === 'replace' ? selected?.id : null;
    operation.current = true; setBusy(true); setError('');
    try {
      const result = await api(`/design/projects/${projectId}/images/${encodeURIComponent(candidate.id)}`);
      if (mounted.current && currentUse.current(result, layerId)) notify(layerId ? '图片已替换为草稿，时间和动画已保留，可撤销' : '候选已加入图层，保存动效后生成新版本');
    } catch (failure) { if (mounted.current) setError(failure.message); }
    finally { operation.current = false; if (mounted.current) setBusy(false); }
  };
  const cancel = async job => {
    try { await api(`/jobs/${job.id}/cancel`, { method: 'POST' }); if (mounted.current) refresh(); }
    catch (failure) { if (mounted.current) setError(failure.message); }
  };
  const unavailable = candidate => broken.has(candidate.id);
  const imageFailed = candidate => setBroken(previous => new Set(previous).add(candidate.id));
  return <GenerationPanel id="motion-images" model={provider?.model} className="me-images" label="图像候选" busy={locked}>
    <form onSubmit={generate}>
      <h3>生成候选图片</h3>
      <label>生成方式<select aria-label="图像生成方式" value={chosenMode} disabled={locked || !provider} onChange={event => { setMode(event.target.value); setError(''); }}><option value="generate" disabled={requiresReference}>文字生成</option><option value="edit" disabled={provider?.edits === false}>{requiresReference ? '参考图片编辑' : '参考所选图片编辑'}</option></select></label>
      {requiresReference && <div className="me-reference-inputs" aria-label="有序参考图">
        <p role="status">参考图 {references.length} / {maxReferences} · 需 1–{maxReferences} 张，按显示顺序提交，重复图片也计数。</p>
        <label>添加本地参考图<input type="file" aria-label="选择图像参考文件" accept="image/png,image/jpeg,image/webp" multiple disabled={locked || references.length >= maxReferences} onChange={addFiles} /></label>
        <button type="button" className="button secondary" disabled={locked || !editable || selected?.type !== 'image' || references.length >= maxReferences} onClick={addSelected}>添加所选图片</button>
        <p className="muted me-hint">PNG、JPEG、WebP，总计不超过 3 MiB。添加所选图片会复制当前草稿中的原图。</p>
        <ol className="me-reference-list">{references.map((item, index) => <li key={item.id} data-reference-index={index}>
          <figure><img src={item.src} alt={`参考图 ${index + 1}：${item.name}`} /><figcaption>{index + 1}. {item.name}</figcaption></figure>
          <div className="me-reference-actions">
            <button type="button" className="button secondary" aria-label={`上移参考图 ${index + 1}`} disabled={locked || index === 0} onClick={() => moveReference(index, -1)}>上移</button>
            <button type="button" className="button secondary" aria-label={`下移参考图 ${index + 1}`} disabled={locked || index === references.length - 1} onClick={() => moveReference(index, 1)}>下移</button>
            <button type="button" className="button secondary" aria-label={`移除参考图 ${index + 1}`} disabled={locked} onClick={() => changeReferences(references.filter(reference => reference.id !== item.id))}>移除</button>
          </div>
        </li>)}</ol>
        {fileLoading && <p role="status">正在读取参考图…</p>}
        {referenceError && <p role="alert">{referenceError}</p>}
      </div>}
      {chosenMode === 'edit' && !requiresReference && (selected?.type === 'image' ? <figure className="me-image-reference" aria-label="参考图"><img src={selected.src} alt={`参考图：${selected.name}`} /><figcaption>{selected.name}</figcaption></figure> : <p role="status">请选择一个图片图层作为参考图</p>)}
      <label>{chosenMode === 'edit' ? '编辑要求' : '画面描述'}<textarea aria-label="图像生成描述" rows={3} maxLength={4000} required disabled={locked} value={prompt} onChange={event => { setPrompt(event.target.value); setError(''); }} placeholder={chosenMode === 'edit' ? '描述要保留的内容，以及要修改的部分' : '描述主体、构图、色彩和风格'} /></label>
      <ModelParameterFields className="me-field-grid" disabled={locked || !provider} controls={[
        { key: 'count', label: '候选数量', ariaLabel: '图像候选数量', value: chosenCount, options: countOptions,
          format: n => `${n} 张`, onChange: value => { setCount(value); setError(''); } },
        sizeOptions.length > 0 && { key: 'size', label: '生成尺寸', ariaLabel: '图像生成尺寸', value: chosenSize, options: sizeOptions,
          format: value => ({ '1024x1024': '方形 ', '1536x1024': '横向 ', '1024x1536': '竖向 ' }[value] || '') + value.replace('x', ' × '),
          onChange: value => { setSize(value); setError(''); } },
      ]} />
      <button className="button primary" type="submit" disabled={locked || generation.blocked || !canGenerate}>{chosenMode === 'edit' ? '生成编辑候选' : '生成图像候选'}</button>
      <GenerationRequestNotice request={generation} disabled={busy || fileLoading} />
      <p className="muted me-hint">{data?.provider.available ? `模型：${data.provider.model}。请求发送到已配置服务，费用由该服务计收。` : data?.provider.detail || '正在读取图像服务配置…'}</p>
      {!data?.provider.available && <a href="/?view=settings" target="_blank" rel="noreferrer">打开图像服务设置</a>}
      {data?.provider.edits === false && <p role="status">当前 fal 模型仅支持文字生成，不支持参考图编辑。</p>}
      {requiresReference && <p role="status">当前模型必须提供参考图，仅支持编辑，不支持文字生成。</p>}
      {chosenMode === 'edit' && <p className="muted me-hint">提交时的原图会发送到已配置服务，模型须支持参考图编辑。生成不会修改原图；选择候选后再采纳。</p>}
      <p className="muted me-hint">候选仅供预览，采纳后进入草稿。替换保留所选图片的时间、大小、位置和关键帧；保存后创建新版本。</p>
      {selected?.type === 'image' && <p className="me-hint">替换目标：{selected.name}{selected.locked ? '（已锁定）' : ''}</p>}
      <button type="button" className="button secondary" disabled={locked} onClick={refresh}>刷新候选</button>
    </form>
    <div className="me-image-results">
      {error && <p role="alert">{error}</p>}
      {data && !jobs.length && <p className="muted">还没有候选。填写画面描述并生成，完成后在这里预览和选择。</p>}
      {jobs.map(job => <article className="me-image-batch" key={job.id} data-image-job={job.id}>
        <div className="me-image-status"><strong>{job.params?.prompt}</strong><span>{job.params?.references?.length ? `参考图编辑 · ${job.params.references.length} 张参考图` : job.params?.reference ? '参考图编辑' : '文字生成'}</span><span role="status">{statusNames[job.status]}</span>{['queued', 'running'].includes(job.status) && <button type="button" className="button secondary" onClick={() => cancel(job)}>取消生成</button>}</div>
        {job.error && <p role="alert">{job.error}</p>}
        <GenerationRecovery job={job} projectId={projectId} type="image-generate" busy={locked || !editable} dirty={dirty} onJob={recovery.onJob} />
        <div className="me-image-grid">{job.status === 'completed' && job.result?.candidates.map((candidate, index) => <figure key={candidate.id} data-image-candidate={candidate.id}>
          <button type="button" className="me-image-preview" aria-label={`预览候选 ${index + 1}`} onClick={() => setPreview(candidate)} disabled={unavailable(candidate)}><img src={fileUrl(candidate.path)} alt={`候选 ${index + 1}`} onError={() => imageFailed(candidate)} /></button>
          <figcaption>{candidate.width} × {candidate.height}{unavailable(candidate) && <span role="alert"> · 图片不可读，请重新生成</span>}</figcaption>
          <div className="me-image-actions"><button type="button" className="button secondary" disabled={!editable || locked || unavailable(candidate)} onClick={() => useCandidate(candidate, 'add')}>加入图层</button>
            <button type="button" className="button secondary" disabled={!editable || locked || unavailable(candidate) || selected?.type !== 'image' || selected.locked} onClick={() => useCandidate(candidate, 'replace')}>替换所选图片</button></div>
        </figure>)}</div>
      </article>)}
    </div>
    {preview && <figure className="me-image-large" aria-label="候选预览"><img src={fileUrl(preview.path)} alt="候选大图" /><figcaption>{preview.width} × {preview.height}<button type="button" className="button secondary" onClick={() => setPreview(null)}>关闭候选预览</button></figcaption></figure>}
  </GenerationPanel>;
}
