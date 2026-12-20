import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { GripHorizontal, GripVertical, RotateCcw } from 'lucide-react';
import './generation-panel.css';

const panelPrefix = 'eac:generation-panel:v1:';
const limits = { width: [280, 4096], height: [280, 2400] };

function readDimensions(id) {
  const dimensions = {};
  try {
    const saved = JSON.parse(localStorage.getItem(`${panelPrefix}${id}`));
    for (const [axis, [min, max]] of Object.entries(limits)) {
      if (Number.isInteger(saved?.[axis]) && saved[axis] >= min && saved[axis] <= max) dimensions[axis] = saved[axis];
    }
  } catch { /* Storage is optional in embedded views. */ }
  return dimensions;
}

function measure(panel) {
  const host = panel.parentElement;
  const style = getComputedStyle(host);
  const available = Math.floor(host.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
  return {
    width: panel.offsetWidth, height: panel.offsetHeight,
    maxWidth: Math.min(limits.width[1], available),
    maxHeight: Math.max(limits.height[0], Math.min(limits.height[1], Math.floor(window.innerHeight * 0.9))),
  };
}

export function GenerationPanel({ id, label, className, busy, model, children }) {
  const contentId = useId();
  const panel = useRef(null), drag = useRef(null);
  const [dimensions, setDimensions] = useState(() => readDimensions(id));
  const [bounds, setBounds] = useState({});
  useLayoutEffect(() => {
    // Host panes can resize without a window resize. Never save a temporary layout constraint.
    const update = () => {
      const next = measure(panel.current);
      setBounds(previous => Object.keys(next).every(key => previous[key] === next[key]) ? previous : next);
    };
    update();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(panel.current);
    observer?.observe(panel.current.parentElement);
    window.addEventListener('resize', update);
    return () => { observer?.disconnect(); window.removeEventListener('resize', update); };
  }, []);
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') setBounds(measure(panel.current));
  }, [dimensions]);

  const commit = next => {
    setDimensions(next);
    try {
      if (next.width || next.height) localStorage.setItem(`${panelPrefix}${id}`, JSON.stringify(next));
      else localStorage.removeItem(`${panelPrefix}${id}`);
    } catch { /* Keep the in-memory dimensions when the preference cannot be saved. */ }
  };
  const handle = axis => {
    const horizontal = axis === 'width';
    const max = horizontal ? bounds.maxWidth : bounds.maxHeight;
    const min = limits[axis][0];
    const position = event => horizontal ? event.clientX : event.clientY;
    const resize = value => Math.round(Math.max(min, Math.min(max, value)));
    const start = event => {
      if (event.button !== 0 || drag.current || max <= min) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, origin: position(event), size: measure(panel.current)[axis], before: dimensions };
      event.preventDefault();
    };
    const move = event => {
      const active = drag.current;
      if (!active || active.id !== event.pointerId) return;
      active.next = { ...active.before, [axis]: resize(active.size + position(event) - active.origin) };
      setDimensions(active.next);
    };
    const finish = event => {
      const active = drag.current;
      if (!active || active.id !== event.pointerId) return;
      drag.current = null;
      if (event.type === 'pointerup' && active.next) commit(active.next);
      else setDimensions(active.before);
    };
    const keyResize = event => {
      if (drag.current || max <= min) return;
      const step = event.shiftKey ? 64 : 16;
      let next;
      if (event.key === (horizontal ? 'ArrowLeft' : 'ArrowUp')) next = measure(panel.current)[axis] - step;
      else if (event.key === (horizontal ? 'ArrowRight' : 'ArrowDown')) next = measure(panel.current)[axis] + step;
      else if (event.key === 'Home') next = min;
      else if (event.key === 'End') next = max;
      else return;
      event.preventDefault();
      commit({ ...dimensions, [axis]: resize(next) });
    };
    const name = horizontal ? '调整生成面板宽度' : '调整生成面板高度';
    return <div className={`generation-panel__resize generation-panel__resize--${axis}`} role="separator" tabIndex={0}
      aria-label={name} title={`${name}（拖动或使用方向键）`} aria-orientation={horizontal ? 'vertical' : 'horizontal'}
      aria-controls={contentId} aria-valuemin={Math.min(min, bounds[axis] ?? min)} aria-valuemax={max}
      aria-valuenow={bounds[axis]} aria-valuetext={bounds[axis] ? `${bounds[axis]} 像素` : undefined}
      onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onKeyDown={keyResize}>{horizontal ? <GripVertical size={16} /> : <GripHorizontal size={16} />}</div>;
  };

  return <section ref={panel} className="generation-panel" aria-label={label} aria-busy={busy}
    data-generation-panel={id} data-generation-model={model || undefined} data-height={dimensions.height} style={dimensions}>
    <div className={className} id={contentId}>{children}</div>
    {handle('width')}{handle('height')}
    <button type="button" className="generation-panel__reset" aria-label="恢复默认面板尺寸" title="恢复默认面板尺寸"
      disabled={!dimensions.width && !dimensions.height} onClick={() => commit({})}><RotateCcw size={13} /></button>
  </section>;
}

// Panels choose the supported fields. The provider supplies choices and bounds, never arbitrary request keys.
export function ModelParameterFields({ controls, disabled, className = 'form-row' }) {
  return <div className={className} data-generation-controls="model">
    {controls.filter(Boolean).map(field => {
      const { key, label, type, value, options, format = String, range, onChange } = field;
      const props = { 'aria-label': field.ariaLabel || label, disabled: disabled || field.disabled };
      if (type === 'checkbox') return <label className="audio-choice" key={key}>
        <input {...props} type="checkbox" checked={value} onChange={event => onChange(event.target.checked)} />{label}
      </label>;
      if (type === 'number') return <label key={key}>{label}<input {...props} type="number" value={value ?? ''}
        required min={range.min} max={range.max} step={range.step ?? 'any'}
        onChange={event => onChange(event.target.value === '' ? '' : event.target.valueAsNumber)} /></label>;
      return <label key={key}>{label}<select {...props} value={value ?? ''}
        onChange={event => onChange(options[event.target.selectedIndex])}>
        {options.map(option => <option key={option} value={option}>{format(option)}</option>)}
      </select></label>;
    })}
  </div>;
}
