import { createMotionLayer, validateMotionComposition } from '../src/motion-composition.mjs';

const freshId = () => crypto.randomUUID().replaceAll('-', '');
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const chartPart = /^chart-(bar|line)-([a-f0-9]{32})-([a-z]+)(\d*)$/;

// A component is an ordinary, standalone motion composition. Its layer order,
// keyframes and self-contained assets go through the existing document contract.
export function selectMotionLayers(composition, ids) {
  const selected = new Set(ids);
  const layers = composition.layers.filter(layer => selected.has(layer.id));
  if (!layers.length || layers.length !== selected.size) throw new Error('请选择要复用的图层。');
  return validateMotionComposition({ ...composition, layers });
}

export function insertMotionLayers(target, source) {
  const component = validateMotionComposition(source);
  if (!component.layers.length) throw new Error('组件没有可插入的图层。');
  const scale = Math.min(target.width / component.width, target.height / component.height);
  const dx = (target.width - component.width * scale) / 2, dy = (target.height - component.height * scale) / 2;
  const timeScale = Math.min(1, target.duration / Math.max(...component.layers.map(layer => layer.start + layer.duration)));
  const groups = new Map();
  const layers = component.layers.map(layer => {
    const part = chartPart.exec(layer.id);
    if (part && !groups.has(part[2])) groups.set(part[2], freshId());
    const id = part ? `chart-${part[1]}-${groups.get(part[2])}-${part[3]}${part[4]}` : `layer-${freshId()}`;
    const duration = Math.max(1 / target.fps, layer.duration * timeScale);
    const start = Math.min(layer.start * timeScale, target.duration - duration);
    const position = (key, value) => key === 'x' ? dx + value * scale : key === 'y' ? dy + value * scale : value;
    const keyframes = Object.fromEntries(Object.entries(layer.keyframes).map(([key, frames]) => [key, frames.map(frame => ({
      ...frame, value: position(key, frame.value), time: duration === layer.duration ? frame.time : Math.min(duration, frame.time * duration / layer.duration),
    }))]));
    return { ...layer, id, start, duration, keyframes, x: position('x', layer.x), y: position('y', layer.y),
      width: Math.max(1, layer.width * scale), height: Math.max(1, layer.height * scale), rounding: Math.min(800, layer.rounding * scale),
      ...(layer.type === 'text' ? { fontSize: clamp(layer.fontSize * scale, 6, 800) } : {}) };
  });
  return validateMotionComposition({ ...target, layers: [...target.layers, ...layers] });
}

function segment(from, to, thickness) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const width = Math.max(1, Math.hypot(dx, dy));
  return { x: (from.x + to.x - width) / 2, y: (from.y + to.y - thickness) / 2, width, height: thickness,
    rotation: Math.atan2(dy, dx) * 180 / Math.PI, rounding: thickness / 2 };
}

export function makeChart(doc, { kind, rows, color, ink, group = freshId() }) {
  if (!['bar', 'line'].includes(kind) || !Array.isArray(rows) || rows.length < 2 || rows.length > 16) throw new Error('图表需要 2 至 16 条数据。');
  const values = rows.map(({ label, value }) => {
    if (!label.trim() || label.length > 40 || String(value).trim() === '' || !Number.isFinite(Number(value)) || Math.abs(Number(value)) > 1e9) throw new Error('请填写名称和有效的图表数值。');
    return Number(value);
  });
  const { width, height } = doc, unit = Math.min(width, height);
  const low = Math.min(0, ...values), high = Math.max(0, ...values);
  const slot = width * 0.84 / rows.length, left = width * 0.08;
  const y = value => height * (0.77 - 0.54 * (value - low) / (high - low || 1));
  const zero = y(0), stroke = Math.max(1, unit * 0.007), radius = Math.max(2, unit * 0.013);
  const fontSize = Math.max(6, Math.min(unit * 0.046, slot / 4));
  const layers = [];
  const add = (type, role, name, props) => layers.push({ ...createMotionLayer(type, doc, `chart-${kind}-${group}-${role}`), name, fill: color, ...props });
  const points = values.map((value, i) => ({ x: left + (i + 0.5) * slot, y: y(value) }));
  add('rect', 'axis', '图表 · 零线', { x: left, y: zero, width: slot * rows.length, height: stroke / 2 + 0.5, fill: ink, opacity: 0.45 });
  if (kind === 'line') points.slice(1).forEach((point, i) => add('rect', `line${i}`, '图表 · 折线', segment(points[i], point, stroke)));
  points.forEach((point, i) => {
    const label = rows[i].label.trim();
    if (kind === 'bar') add('rect', `mark${i}`, `图柱 · ${label}`, { x: point.x - slot * 0.29, y: Math.min(zero, point.y), width: slot * 0.58, height: Math.max(1, Math.abs(zero - point.y)), rounding: stroke });
    else add('ellipse', `mark${i}`, `数据点 · ${label}`, { x: point.x - radius, y: point.y - radius, width: radius * 2, height: radius * 2 });
    const type = { fontSize, fill: ink, width: slot, height: fontSize * 2, x: point.x - slot / 2 };
    add('text', `label${i}`, `类别 · ${label}`, { ...type, y: height * 0.88, text: label, fontWeight: 500 });
    add('text', `value${i}`, `数值 · ${label}`, { ...type, y: point.y + (values[i] < 0 ? radius : -fontSize * 1.5 - radius), text: String(values[i]) });
  });
  return validateMotionComposition({ ...doc, layers });
}

// Data stays in real, editable labels. Only offer a rebuild for complete charts.
export function selectedChart(doc, id) {
  const part = chartPart.exec(id);
  if (!part) return null;
  const [, kind, group] = part;
  const prefix = `chart-${kind}-${group}-`;
  const members = doc.layers.filter(layer => layer.id.startsWith(prefix));
  const byRole = new Map(members.map(layer => [layer.id.slice(prefix.length), layer]));
  const rows = [];
  for (let i = 0; byRole.has(`mark${i}`); i++) {
    const label = byRole.get(`label${i}`)?.text, value = byRole.get(`value${i}`)?.text;
    if (label === undefined || value === undefined) return null;
    rows.push({ label, value });
  }
  if (rows.length < 2 || !byRole.has('axis') || members.length !== 1 + rows.length * 3 + (kind === 'line' ? rows.length - 1 : 0)) return null;
  return { group, members, kind, rows, color: byRole.get('mark0').fill, ink: byRole.get('value0').fill };
}

export function replaceChart(doc, chart, next) {
  if (chart.members.some(layer => layer.locked)) throw new Error('请先解锁此图表中的所有图层。');
  const old = new Map(chart.members.map(layer => [layer.id, layer]));
  const byRole = new Map(chart.members.map(layer => [layer.id.split('-').at(-1), layer]));
  const layers = next.layers.map(layer => {
    const source = byRole.get(layer.id.split('-').at(-1));
    if (!source) return layer;
    const { start, duration, keyframes, visible, opacity, scale } = source;
    return { ...layer, start, duration, keyframes, visible, opacity, scale };
  });
  const index = doc.layers.findIndex(layer => old.has(layer.id));
  if (index < 0) throw new Error('所选图表已更改。');
  return validateMotionComposition({ ...doc, layers: [...doc.layers.slice(0, index), ...layers, ...doc.layers.slice(index).filter(layer => !old.has(layer.id))] });
}

export function makeAnnotation(doc, { kind, text, color, x, y }) {
  if (!text.trim() || text.length > 100) throw new Error('请填写 1 至 100 字的标注内容。');
  if (!['arrow', 'pin', 'box'].includes(kind) || ![x, y].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) throw new Error('请选择标注类型和画面内的位置。');
  const { width, height } = doc, unit = Math.min(width, height), layers = [];
  const thickness = Math.max(2, unit * 0.008), radius = unit * 0.018;
  const target = { x: width * x / 100, y: height * y / 100 };
  const add = (type, name, props) => layers.push({ ...createMotionLayer(type, doc, `layer-${freshId()}`), name, fill: color, ...props });
  const line = (a, b, name) => add('rect', name, segment(a, b, thickness));
  let origin = { x: target.x + (x < 50 ? 1 : -1) * width * 0.23, y: target.y + (y < 50 ? 1 : -1) * height * 0.22 };
  if (kind === 'box') {
    const w = width * 0.32, h = height * 0.2;
    const left = clamp(target.x - w / 2, thickness, width - w - thickness), top = clamp(target.y - h / 2, thickness, height - h - thickness);
    const corners = [[0, 0], [w, 0], [w, h], [0, h]].map(([dx, dy]) => ({ x: left + dx, y: top + dy }));
    corners.forEach((point, i) => line(point, corners[(i + 1) % 4], '标注 · 高亮框'));
    origin = { x: left + w / 2, y: y < 50 ? top + h : top };
  } else {
    line(origin, target, '标注 · 引线');
    if (kind === 'pin') add('ellipse', '标注 · 定位点', { x: target.x - radius, y: target.y - radius, width: 2 * radius, height: 2 * radius });
    else {
      const angle = Math.atan2(origin.y - target.y, origin.x - target.x);
      for (const a of [angle - 0.55, angle + 0.55]) line(target, { x: target.x + Math.cos(a) * 3 * radius, y: target.y + Math.sin(a) * 3 * radius }, '标注 · 箭头');
    }
  }
  const fontSize = Math.max(6, unit * 0.052), labelWidth = width * 0.46, labelHeight = fontSize * 2.5;
  add('text', '标注 · 说明', { text: text.trim(), fontSize, width: labelWidth, height: labelHeight, x: clamp(origin.x - labelWidth / 2, 0, width - labelWidth),
    y: clamp(origin.y + (y < 50 ? thickness : -labelHeight), 0, height - labelHeight) });
  return validateMotionComposition({ ...doc, layers });
}
