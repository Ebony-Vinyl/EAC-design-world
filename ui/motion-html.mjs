import { createMotionLayer, validateMotionComposition } from '../src/motion-composition.mjs';

export const htmlLimit = 6 * 1024 * 1024;
const elements = new Set('main section article header footer aside div figure figcaption h1 h2 h3 h4 h5 h6 p span strong b em i small a ul ol li blockquote pre code br img'.split(' '));
const styles = `display position left top right bottom width height min-width max-width min-height max-height
  margin-left margin-right margin-top margin-bottom padding-left padding-right padding-top padding-bottom
  box-sizing flex-direction flex-wrap flex-grow flex-shrink flex-basis justify-content align-items align-self
  row-gap column-gap grid-template-columns grid-template-rows grid-column grid-row border-radius
  color background-color opacity font-size font-weight font-family line-height text-align white-space visibility`.split(/\s+/);

function copyStyles(from, to) {
  for (const key of styles) {
    const value = from.getPropertyValue(key);
    if (!value || /(?:url|var|attr|image|repeat)\s*\(/i.test(value) || value.length > 160) continue;
    if (key === 'position' && !['absolute', 'relative', 'static'].includes(value)) continue;
    if (key === 'font-family') to.fontFamily = genericFont(value);
    else to.setProperty(key, value);
  }
}
const genericFont = value => /mono/i.test(value) ? 'monospace' : /\bserif\b/i.test(value) && !/sans/i.test(value) ? 'serif' : 'sans-serif';
function paint(value) {
  const parts = /^rgba?\((.+)\)$/.exec(value)?.[1].split(',').map(Number);
  if (!parts || parts[3] === 0) return null;
  return { fill: `#${parts.slice(0, 3).map(n => n.toString(16).padStart(2, '0')).join('')}`, alpha: parts[3] ?? 1 };
}

// Parse in inert template content. Measure freshly created, allowlisted layout
// boxes only. Never attach source nodes, attributes, stylesheets or image URLs.
export function extractHtmlLayers(html, doc) {
  if (typeof html !== 'string' || !html.trim()) throw new Error('请先输入 HTML。');
  if (html.length > htmlLimit) throw new Error('HTML 超出 6 MiB 上限。');
  const template = document.createElement('template');
  template.innerHTML = html;
  const input = template.content;
  if (input.querySelectorAll('*').length > 1000) throw new Error('HTML 元素过多，请分段导入。');
  const rules = [];
  for (const node of input.querySelectorAll('style')) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(node.textContent);
    for (const rule of sheet.cssRules) {
      if (rules.length >= 256) throw new Error('HTML 样式过多，请分段导入。');
      if (rule.style && /^[\w .#*>,-]{1,160}$/.test(rule.selectorText || '')) rules.push(rule);
    }
  }
  const host = document.createElement('div');
  host.inert = true;
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${doc.width}px;height:${doc.height}px;contain:strict;opacity:0;pointer-events:none`;
  const root = host.attachShadow({ mode: 'closed' }).appendChild(document.createElement('div'));
  root.style.cssText = 'all:initial;display:block;position:relative;width:100%;height:100%;font:16px sans-serif;color:black';
  const boxes = [], layers = [];
  let ignored = 0;
  function copy(node, parent, depth) {
    if (depth > 48) throw new Error('HTML 嵌套过深，请分段导入。');
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.textContent.trim()) return;
      const text = parent.appendChild(document.createTextNode(node.textContent));
      boxes.push({ element: parent, text });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.localName === 'style') return;
    const tag = node.localName;
    if (!elements.has(tag) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml' || node.hidden) { ignored++; return; }
    const src = tag === 'img' ? node.getAttribute('src') : null;
    if (tag === 'img' && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(src)) { ignored++; return; }
    const element = parent.appendChild(document.createElement(src ? 'span' : tag));
    if (src) {
      element.style.display = 'inline-block';
      element.style.width = `${Number(node.getAttribute('width')) || doc.width * 0.25}px`;
      element.style.height = `${Number(node.getAttribute('height')) || doc.height * 0.25}px`;
    }
    for (const rule of rules) if (node.matches(rule.selectorText)) copyStyles(rule.style, element.style);
    copyStyles(node.style, element.style);
    const label = (node.getAttribute('aria-label') || node.getAttribute('alt') || node.id || tag).slice(0, 80);
    boxes.push({ element, src, label });
    for (const child of node.childNodes) copy(child, element, depth + 1);
  }
  for (const child of input.childNodes) copy(child, root, 0);
  document.body.append(host);
  try {
    const origin = root.getBoundingClientRect();
    const opacity = new Map([[root, 1]]);
    for (const { element, text, src, label } of boxes) {
      const css = getComputedStyle(element);
      if (!text) opacity.set(element, Number(css.opacity) * (opacity.get(element.parentElement) ?? 1));
      if (css.visibility !== 'visible' || !opacity.get(element)) continue;
      const color = paint(text ? css.color : css.backgroundColor);
      if (!src && !color) continue;
      let rect = element.getBoundingClientRect();
      if (text) {
        const range = document.createRange();
        range.selectNodeContents(text);
        rect = range.getBoundingClientRect();
      }
      if (!rect.width || !rect.height) continue;
      const rounding = parseFloat(css.borderTopLeftRadius) || 0;
      const ellipse = css.borderTopLeftRadius.endsWith('%') && rounding >= 50;
      const type = src ? 'image' : text ? 'text' : ellipse ? 'ellipse' : 'rect';
      const layer = createMotionLayer(type, doc, `html-${crypto.randomUUID()}`);
      const fontSize = Math.max(6, parseFloat(css.fontSize));
      layers.push({ ...layer, name: `HTML · ${label || text.textContent.trim().slice(0, 60)}`, x: rect.left - origin.left, y: rect.top - origin.top,
        width: Math.max(1, Math.ceil(rect.width)), height: Math.max(1, Math.ceil(text ? Math.max(rect.height, fontSize * 1.2) : rect.height)),
        opacity: opacity.get(element) * (src ? 1 : color.alpha), fill: src ? layer.fill : color.fill, rounding: text || ellipse ? 0 : Math.min(800, rounding),
        ...(src ? { src } : {}), ...(text ? { text: css.whiteSpace.startsWith('pre') ? text.textContent : text.textContent.trim().replace(/\s+/g, ' '),
          fontFamily: genericFont(css.fontFamily), fontSize, fontWeight: Math.min(800, Math.max(400, Math.round(Number(css.fontWeight) / 100) * 100)), textAlign: 'left' } : {}) });
    }
  } finally { host.remove(); }
  if (!layers.length) throw new Error('没有可提取的静态文字、背景色块或内嵌图片。');
  return { composition: validateMotionComposition({ ...doc, layers }), ignored };
}
