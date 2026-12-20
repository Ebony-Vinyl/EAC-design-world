// EAC's own editable document; preview and exported HTML use the same sampling math.
export const motionProperties = ['x', 'y', 'scale', 'rotation', 'opacity'];
export const motionEasings = ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'hold'];
const marker = 'eac-motion-document';
const number = (value, label, min, max) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new Error(`${label} 必须在 ${min} 至 ${max} 之间`);
  return value;
};
const text = (value, label, max) => {
  if (typeof value !== 'string' || value.length > max) throw new Error(`${label} 必须是至多 ${max} 字符的文本`);
  return value;
};
const color = value => {
  if (typeof value !== 'string' || !/^#[a-f\d]{6}$/i.test(value)) throw new Error('颜色必须为 #RRGGBB');
  return value;
};
const bounds = { x: [-16000, 16000], y: [-16000, 16000], scale: [0.01, 20], rotation: [-3600, 3600], opacity: [0, 1] };

export function validateMotionComposition(input) {
  if (!input || input.version !== 1) throw new Error('不支持的 EAC 动效文档版本');
  const width = number(input.width, '画布宽度', 160, 3840);
  const height = number(input.height, '画布高度', 160, 3840);
  const fps = number(input.fps, '帧率', 1, 60);
  if (![width, height, fps].every(Number.isInteger)) throw new Error('宽度、高度和帧率必须为整数');
  const duration = number(input.duration, '时长', 1 / fps, 120);
  if (!Array.isArray(input.layers) || input.layers.length > 80) throw new Error('图层最多 80 个');
  const ids = new Set();
  let imageBytes = 0;
  const layers = input.layers.map(layer => {
    if (!layer || !['text', 'rect', 'ellipse', 'image'].includes(layer.type)) throw new Error('图层类型无效');
    const id = text(layer.id, '图层 ID', 80);
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || ids.has(id)) throw new Error('图层 ID 必须唯一且只含字母、数字、横线或下划线');
    ids.add(id);
    const start = number(layer.start, '图层起点', 0, duration);
    const length = number(layer.duration, '图层时长', 1 / fps, duration);
    if (start + length > duration + 1e-7) throw new Error('图层超出合成时长');
    const result = { id, name: text(layer.name, '图层名', 100), type: layer.type, start, duration: length,
      width: number(layer.width, '图层宽度', 1, 16000), height: number(layer.height, '图层高度', 1, 16000),
      fill: color(layer.fill), rounding: number(layer.rounding ?? 0, '圆角', 0, 800),
      visible: layer.visible !== false, locked: layer.locked === true };
    for (const key of motionProperties) result[key] = number(layer[key], key, ...bounds[key]);
    if (layer.type === 'text') {
      result.text = text(layer.text, '文字内容', 8000);
      result.fontSize = number(layer.fontSize, '字号', 6, 800);
      if (!['sans-serif', 'serif', 'monospace'].includes(layer.fontFamily)) throw new Error('字体必须为 sans-serif、serif 或 monospace');
      if (![400, 500, 600, 700, 800].includes(layer.fontWeight)) throw new Error('字重无效');
      if (!['left', 'center', 'right'].includes(layer.textAlign)) throw new Error('文字对齐无效');
      Object.assign(result, { fontFamily: layer.fontFamily, fontWeight: layer.fontWeight, textAlign: layer.textAlign });
    }
    if (layer.type === 'image') {
      const src = text(layer.src, '图片', 5 * 1024 * 1024);
      // Self-contained raster images keep saved revisions independent of local paths/servers.
      if (!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(src)) throw new Error('仅支持嵌入的 PNG、JPEG、WebP 图片');
      imageBytes += src.length;
      result.src = src;
    }
    const keyframes = layer.keyframes ?? {};
    if (!keyframes || typeof keyframes !== 'object' || Array.isArray(keyframes)) throw new Error('关键帧必须为属性映射');
    result.keyframes = {};
    for (const [key, frames] of Object.entries(keyframes)) {
      if (!motionProperties.includes(key) || !Array.isArray(frames) || frames.length > 300) throw new Error('关键帧属性或数量无效');
      let previous = -1;
      result.keyframes[key] = frames.map(frame => {
        if (!frame || typeof frame !== 'object') throw new Error('关键帧无效');
        const time = number(frame.time, '关键帧时间（相对图层起点）', 0, length);
        if (time <= previous) throw new Error('关键帧时间必须递增且不能重复');
        previous = time;
        const easing = frame.easing ?? 'linear';
        if (!motionEasings.includes(easing)) throw new Error('缓动类型无效');
        return { time, value: number(frame.value, `关键帧 ${key}`, ...bounds[key]), easing };
      });
    }
    return result;
  });
  if (imageBytes > 4 * 1024 * 1024) throw new Error('嵌入图片总量不能超过 4 MB');
  return { version: 1, width, height, fps, duration, background: color(input.background), layers };
}

export function createMotionComposition() {
  return { version: 1, width: 1280, height: 720, fps: 30, duration: 6, background: '#111827', layers: [] };
}

// Candidate adoption changes only the source. Timing, geometry, order and animation
// belong to the existing layer and remain available to the normal editor undo/save.
export function replaceMotionImage(composition, layerId, src) {
  const layer = composition.layers.find(item => item.id === layerId);
  if (!layer || layer.type !== 'image') throw new Error('请选择要替换的图片图层');
  if (layer.locked) throw new Error('请先解锁图片图层');
  return validateMotionComposition({ ...composition, layers: composition.layers.map(item => item.id === layerId ? { ...item, src } : item) });
}

export function createMotionLayer(type, composition, id) {
  const width = type === 'text' ? composition.width * 0.7 : composition.width * 0.25;
  const height = type === 'text' ? composition.height * 0.22 : composition.height * 0.3;
  return { id, type, name: ({ text: '文字', rect: '矩形', ellipse: '椭圆', image: '图片' })[type],
    x: (composition.width - width) / 2, y: (composition.height - height) / 2,
    width, height, scale: 1, rotation: 0, opacity: 1,
    start: 0, duration: composition.duration, fill: type === 'text' ? '#ffffff' : '#6366f1', rounding: 0,
    visible: true, locked: false, keyframes: {},
    ...(type === 'text' ? { text: '写下你的故事', fontSize: Math.round(composition.height * 0.1), fontWeight: 700, fontFamily: 'sans-serif', textAlign: 'center' } : {}) };
}

export function easeMotion(value, easing) {
  if (easing === 'hold') return 0;
  if (easing === 'ease-in') return value * value;
  if (easing === 'ease-out') return 1 - (1 - value) ** 2;
  if (easing === 'ease-in-out') return value < 0.5 ? 2 * value * value : 1 - (-2 * value + 2) ** 2 / 2;
  return value;
}

export function sampleMotionLayer(layer, seconds) {
  const values = { x: layer.x, y: layer.y, scale: layer.scale, rotation: layer.rotation, opacity: layer.opacity };
  const time = seconds - layer.start;
  for (const [key, frames] of Object.entries(layer.keyframes || {})) {
    if (!frames.length) continue;
    if (time <= frames[0].time) { values[key] = frames[0].value; continue; }
    const right = frames.findIndex(frame => frame.time > time);
    if (right === -1) { values[key] = frames.at(-1).value; continue; }
    const a = frames[right - 1], b = frames[right];
    values[key] = a.value + (b.value - a.value) * easeMotion((time - a.time) / (b.time - a.time), a.easing);
  }
  return values;
}

export function motionLayerStyle(layer, seconds) {
  const values = sampleMotionLayer(layer, seconds);
  return { position: 'absolute', boxSizing: 'border-box', margin: '0', padding: '0', border: '0',
    left: `${values.x}px`, top: `${values.y}px`, width: `${layer.width}px`, height: `${layer.height}px`,
    transform: `rotate(${values.rotation}deg) scale(${values.scale})`, transformOrigin: 'center',
    opacity: values.opacity, visibility: layer.visible && seconds >= layer.start && seconds < layer.start + layer.duration ? 'visible' : 'hidden',
    borderRadius: layer.type === 'ellipse' ? '50%' : `${layer.rounding}px`,
    ...(layer.type === 'text' ? { color: layer.fill, background: 'transparent', fontFamily: layer.fontFamily, fontSize: `${layer.fontSize}px`, fontWeight: layer.fontWeight,
      textAlign: layer.textAlign, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: '1.15', overflow: 'hidden' }
      : { background: layer.type === 'image' ? 'transparent' : layer.fill, objectFit: 'contain' }) };
}

export function motionToHtml(value) {
  const composition = validateMotionComposition(value);
  const json = JSON.stringify(composition).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026');
  const source = fn => fn.toString().replaceAll('\r\n', '\n');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>EAC 动效合成</title><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:${composition.background}}#stage{position:absolute;left:50%;top:50%;overflow:hidden;width:${composition.width}px;height:${composition.height}px;background:${composition.background}}</style></head><body><main id="stage" aria-label="动效画布"></main><script type="application/json" id="${marker}">${json}</script><script>
${source(easeMotion)}
${source(sampleMotionLayer)}
${source(motionLayerStyle)}
(${source(motionRuntime)})();
</script></body></html>`;
}

function motionRuntime() {
  const doc = JSON.parse(document.getElementById('eac-motion-document').textContent);
  const stage = document.getElementById('stage');
  const nodes = doc.layers.map(layer => {
    const node = document.createElement(layer.type === 'image' ? 'img' : 'div');
    node.dataset.layerId = layer.id;
    if (layer.type === 'image') { node.src = layer.src; node.alt = layer.name; }
    else node.textContent = layer.text || '';
    stage.append(node);
    return node;
  });
  const fit = () => { stage.style.transform = `translate(-50%,-50%) scale(${Math.min(innerWidth / doc.width, innerHeight / doc.height)})`; };
  window.__meta = { w: doc.width, h: doc.height, fps: doc.fps, dur: doc.duration };
  window.__seek = seconds => {
    const time = Math.max(0, Math.min(doc.duration, seconds));
    doc.layers.forEach((layer, index) => Object.assign(nodes[index].style, motionLayerStyle(layer, time)));
  };
  window.addEventListener('resize', fit);
  fit(); window.__seek(0);
  Promise.all([...document.images].map(image => image.decode())).then(() => {
    window.__ready = true;
    if (window.__odMotionRender) return;
    const start = performance.now();
    const tick = now => { window.__seek(((now - start) / 1000) % doc.duration); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }).catch(error => { setTimeout(() => { throw error; }); });
}

export function motionFromHtml(content, { canonical = false } = {}) {
  if (typeof content !== 'string') throw new Error('动效内容必须为 HTML 文本');
  const match = /<script type="application\/json" id="eac-motion-document">([\s\S]*?)<\/script>/.exec(content);
  if (!match) throw new Error('此文件是普通源码作品；请使用源码编辑，或新建动效合成');
  const composition = validateMotionComposition(JSON.parse(match[1]));
  if (canonical && content !== motionToHtml(composition)) throw new Error('此合成的源码已被定制，请保留源码编辑；另建合成可使用可视化编辑器');
  return composition;
}
