import React, { useEffect, useMemo, useState } from 'react';
import { api, inspectMotionPackage, readMotionComposition, readMotionHtml } from './api';
import { TemplatePackageExport } from './TemplatePackage';
import Dialog from './Dialog';
import { extractHtmlLayers } from './motion-html.mjs';
import {
  insertMotionLayers, makeAnnotation, makeChart, replaceChart, selectedChart, selectMotionLayers,
} from './motion-layers.mjs';
import './motion-tools.css';

const palettes = ['#6366f1', '#ec4899', '#10b981', '#f59e0b', '#0ea5e9'];
const defaultRows = [{ label: '第一项', value: '72' }, { label: '第二项', value: '46' }, { label: '第三项', value: '88' }];
const names = { component: '组件', chart: '图表', edit: '编辑图表', annotation: '标注', html: 'HTML 图层' };
const uid = () => `layer-${crypto.randomUUID()}`;
const Button = ({ children, className = '', ...props }) => <button type="button" className={`button secondary ${className}`} {...props}>{children}</button>;

export default function MotionTools({ tool, project, artifact, composition, selected, canExport, saving, onSave, onBusy, onApply, onClose }) {
  const chart = useMemo(() => selectedChart(composition, selected?.id), [composition, selected?.id]);
  const [kind, setKind] = useState('bar');
  const [rows, setRows] = useState(defaultRows);
  const [color, setColor] = useState(palettes[0]);
  const [ink, setInk] = useState('#ffffff');
  const [selectedIds, setSelectedIds] = useState([]);
  const [componentName, setComponentName] = useState('');
  const [annotationKind, setAnnotationKind] = useState('arrow');
  const [annotationText, setAnnotationText] = useState('重点说明');
  const [annotationColor, setAnnotationColor] = useState(palettes[3]);
  const [x, setX] = useState(50);
  const [y, setY] = useState(50);
  const [html, setHtml] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [packageInfo, setPackageInfo] = useState(null);
  const [detail, setDetail] = useState(null);

  useEffect(() => {
    setError(''); setBusy(false); setPackageInfo(null); setDetail(null);
    setRows(chart?.rows || defaultRows); setKind(chart?.kind || 'bar');
    setColor(chart?.color || palettes[0]); setInk(chart?.ink || '#ffffff');
    setSelectedIds(selected ? [selected.id] : composition.layers.map(layer => layer.id));
    setComponentName(artifact ? `${artifact.name.replace(/\.html$/i, '')}-component.html` : 'motion-component.html');
  }, [tool]);

  const updateRow = (index, key, value) => setRows(items => items.map((item, i) => i === index ? { ...item, [key]: value } : item));
  const apply = doc => {
    const layer = doc.layers.at(-1);
    onApply(doc, layer);
  };
  const insertComposition = source => {
    try { apply(insertMotionLayers(composition, source)); }
    catch (failure) { setError(failure.message); }
  };
  const createChart = () => {
    try {
      const next = makeChart(composition, { kind, rows, color, ink, ...(chart ? { group: chart.group } : {}) });
      apply(chart ? replaceChart(composition, chart, next) : { ...composition, layers: [...composition.layers, ...next.layers] });
    } catch (failure) { setError(failure.message); }
  };
  const annotate = () => {
    try { apply({ ...composition, layers: [...composition.layers, ...makeAnnotation(composition, { kind: annotationKind, text: annotationText, color: annotationColor, x, y }).layers] }); }
    catch (failure) { setError(failure.message); }
  };
  const saveComponent = async event => {
    event.preventDefault();
    if (!componentName.trim() || !selectedIds.length || busy || saving) return;
    setError(''); setBusy(true);
    try {
      const component = { name: componentName.trim(), composition: selectMotionLayers(composition, selectedIds) };
      const saved = await onSave(component);
      if (saved) setDetail(await api('/tools/template_detail', { method: 'POST', body: { artifactId: saved.id, revision: saved.revision } }));
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  };
  const loadComponent = async event => {
    const id = event.target.value;
    if (!id || busy || saving) return;
    const sourceArtifact = project.artifacts?.find(item => item.id === id);
    if (!sourceArtifact) return;
    setError(''); setBusy(true);
    try {
      const result = await readMotionComposition(project.id, id, sourceArtifact.revision);
      insertComposition(result.composition);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); event.target.value = ''; }
  };
  const loadPackage = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || busy || saving) return;
    setError(''); setPackageInfo(null); setBusy(true);
    try {
      if (file.size > 12 * 1024 * 1024) throw new Error('模板包超出 12 MiB 上限。');
      const inspected = await inspectMotionPackage(JSON.parse(await file.text()));
      setPackageInfo(inspected);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  };
  const loadHtmlArtifact = async event => {
    const id = event.target.value;
    if (!id || busy || saving) return;
    const sourceArtifact = project.artifacts?.find(item => item.id === id);
    if (!sourceArtifact) return;
    setError(''); setBusy(true);
    try { setHtml(await readMotionHtml(project.id, id, sourceArtifact.revision)); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  };
  const importHtml = () => {
    try {
      const extracted = extractHtmlLayers(html, composition);
      apply(extracted.composition);
    } catch (failure) { setError(failure.message); }
  };
  const uploadHtml = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 6 * 1024 * 1024) { setError('HTML 超出 6 MiB 上限。'); return; }
    try { setHtml(await file.text()); setError(''); }
    catch (failure) { setError(failure.message); }
  };
  const importPackage = () => {
    const source = packageInfo?.source?.package?.composition;
    if (!source) { setError('请先检查含原生动效图层的 EAC 模板包。'); return; }
    insertComposition(source);
  };

  const title = chart && tool === '图表' ? names.edit : names[{ '组件': 'component', '图表': 'chart', '编辑图表': 'edit', '标注': 'annotation', 'HTML 图层': 'html' }[tool]] || tool;
  return <Dialog title={title} className="motion-tools-dialog" onClose={onClose}>
    <div className="mt-panel">
      {tool === '组件' && <>
        <p className="muted">选择图层保存为独立组件文件，或载入其他已保存的动效组件。{canExport ? '来源已保存，可保留固定版本记录。' : '组件会按当前画布草稿生成独立文件。'}</p>
        <label>选择已有组件<select aria-label="插入动效组件" value="" disabled={busy || saving} onChange={loadComponent}>
          <option value="">选择动效文件</option>{project.artifacts?.filter(item => item.kind === 'html').map(item => <option key={item.id} value={item.id}>{item.name} · v{item.revision}</option>)}
        </select></label>
        <fieldset disabled={busy || saving}><legend>组件图层</legend>
          <div className="mt-layer-list">{composition.layers.map(layer => <label key={layer.id}>
            <input type="checkbox" checked={selectedIds.includes(layer.id)} onChange={event => setSelectedIds(ids => event.target.checked ? [...ids, layer.id] : ids.filter(id => id !== layer.id))} />
            <span>{layer.name}</span><small>{layer.type}</small>
          </label>)}</div>
          {!composition.layers.length && <p className="muted">当前合成还没有图层。</p>}
        </fieldset>
        <form onSubmit={saveComponent}>
          <label>组件文件名<input aria-label="组件文件名" required maxLength={200} value={componentName} onChange={event => setComponentName(event.target.value)} /></label>
          <Button type="submit" disabled={busy || saving || !selectedIds.length || !componentName.trim()}>保存所选为组件文件</Button>
        </form>
        {detail && <TemplatePackageExport detail={detail} onBusy={onBusy} disabled={busy || saving} />}
      </>}
      {(tool === '图表' || tool === '编辑图表') && <>
        <p className="muted">数据、类别文字、标记和图例都会生成普通可编辑图层。</p>
        <label>图表样式<select aria-label="图表样式" value={kind} onChange={event => setKind(event.target.value)}><option value="bar">柱状图</option><option value="line">折线图</option></select></label>
        <div className="mt-chart-rows"><strong>类别与数值</strong>
          {rows.map((row, index) => <div key={index}>
            <label>类别<input aria-label={`第 ${index + 1} 项类别`} maxLength={40} value={row.label} onChange={event => updateRow(index, 'label', event.target.value)} /></label>
            <label>数值<input aria-label={`第 ${index + 1} 项数值`} type="number" value={row.value} onChange={event => updateRow(index, 'value', event.target.value)} /></label>
            <Button aria-label={`删除第 ${index + 1} 项`} disabled={rows.length <= 2} onClick={() => setRows(items => items.filter((_, i) => i !== index))}>删除</Button>
          </div>)}
          <Button disabled={rows.length >= 16} onClick={() => setRows(items => [...items, { label: `第 ${items.length + 1} 项`, value: '0' }])}>添加类别</Button>
        </div>
        <div className="mt-color-row"><label>图形颜色<input aria-label="图表颜色" type="color" value={color} onChange={event => setColor(event.target.value)} /></label><label>文字颜色<input aria-label="图表文字颜色" type="color" value={ink} onChange={event => setInk(event.target.value)} /></label></div>
        {chart && chart.members.some(layer => layer.locked) && <p role="status">图表中有锁定图层，解锁后可编辑数据。</p>}
        <Button onClick={createChart} disabled={busy || saving || rows.length < 2 || Boolean(chart?.members.some(layer => layer.locked))}>{chart ? '更新图表图层' : '生成可编辑图表'}</Button>
      </>}
      {tool === '标注' && <>
        <p className="muted">标注由引线、定位点、框和文字图层组成，可逐层动画与编辑。</p>
        <label>标注样式<select aria-label="标注样式" value={annotationKind} onChange={event => setAnnotationKind(event.target.value)}><option value="arrow">箭头</option><option value="pin">定位点</option><option value="box">高亮框</option></select></label>
        <label>标注文字<input aria-label="标注文字" maxLength={100} value={annotationText} onChange={event => setAnnotationText(event.target.value)} /></label>
        <div className="mt-color-row"><label>标注颜色<input aria-label="标注颜色" type="color" value={annotationColor} onChange={event => setAnnotationColor(event.target.value)} /></label>
          <label>画面 X %<input aria-label="标注 X 位置" type="number" min="0" max="100" value={x} onChange={event => setX(Number(event.target.value))} /></label>
          <label>画面 Y %<input aria-label="标注 Y 位置" type="number" min="0" max="100" value={y} onChange={event => setY(Number(event.target.value))} /></label>
        </div>
        <Button onClick={annotate} disabled={busy || saving || !annotationText.trim()}>添加标注图层</Button>
      </>}
      {tool === 'HTML 图层' && <>
        <p className="muted">仅提取静态文字、背景色块与内嵌 PNG/JPEG/WebP 图片。脚本、远程资源和不可编辑内容会忽略。</p>
        <label>读取已保存 HTML<select aria-label="导入已保存 HTML" value="" disabled={busy || saving} onChange={loadHtmlArtifact}>
          <option value="">选择项目文件（固定当前版本）</option>{project.artifacts?.filter(item => item.kind === 'html').map(item => <option key={item.id} value={item.id}>{item.name} · v{item.revision}</option>)}
        </select></label>
        <label className="mt-file">或选择 HTML 文件<input aria-label="选择 HTML 文件" type="file" accept=".html,.htm,text/html" onChange={uploadHtml} /></label>
        <label>HTML 内容<textarea aria-label="HTML 源码" rows={11} value={html} maxLength={6 * 1024 * 1024} onChange={event => setHtml(event.target.value)} placeholder="粘贴静态 HTML，或从已保存文件载入。" /></label>
        <Button onClick={importHtml} disabled={busy || saving || !html.trim()}>提取为可编辑图层</Button>
      </>}
      {tool === '组件' && <div className="mt-package-import">
        <label>检查 EAC 原生模板包<input aria-label="选择 EAC 模板包" type="file" accept=".json,.eac-template.json,application/json" onChange={loadPackage} /></label>
        {packageInfo && <div className="mt-package-card"><strong>{packageInfo.title}</strong><span>{packageInfo.files.length} 个文件 · 已通过原生图层兼容检查</span>
          <Button disabled={busy || saving} onClick={importPackage}>插入模板图层</Button></div>}
      </div>}
      {error && <p className="tp-action-error" role="alert">{error}</p>}
      {(busy || saving) && <p className="muted" role="status">{busy ? '正在读取或检查内容…' : '正在保存动效…'}</p>}
    </div>
  </Dialog>;
}
