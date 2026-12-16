/* 图形卡通用工具库（缓动/入场/等距投影/确定性随机，纯函数无视觉样式）
   确定性契约：所有绘制都是 t 的纯函数，无 Date.now / CSS animation */
(function () {
  const A = {};
  A.clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  A.inv = (a, b, v) => A.clamp((v - a) / (b - a));               // 线性归一
  A.smooth = (v) => { v = A.clamp(v); return v * v * (3 - 2 * v); };
  A.outExpo = (v) => { v = A.clamp(v); return v >= 1 ? 1 : 1 - Math.pow(2, -10 * v); };
  A.outQuint = (v) => { v = A.clamp(v); return 1 - Math.pow(1 - v, 5); };
  A.outCubic = (v) => { v = A.clamp(v); return 1 - Math.pow(1 - v, 3); };
  A.inOutCubic = (v) => { v = A.clamp(v); return v < .5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2; };
  A.lerp = (a, b, p) => a + (b - a) * p;
  A.mix = A.lerp;

  // 入场：返回 {p (0-1 缓动后), o (透明度), dy (位移px)}
  A.in = (t, start, dur = 0.7, ease = A.outExpo) => {
    const raw = A.inv(start, start + dur, t);
    return { p: ease(raw), raw, o: A.clamp(raw * 1.6), dy: (1 - ease(raw)) * 26 };
  };
  A.out = (t, start, dur = 0.5) => 1 - A.smooth(A.inv(start, start + dur, t));

  A.el = (id) => document.getElementById(id);
  A.put = (id, o, dy, extra) => {
    const e = A.el(id); if (!e) return;
    e.style.opacity = o;
    e.style.transform = (dy === null || dy === undefined) ? (extra || '') : `translate3d(0,${dy.toFixed(2)}px,0) ${extra || ''}`;
  };

  // 等距投影：sx=(x-y)cos30, sy=(x+y)sin30 - z
  A.makeIso = function (K, cx, cy, scale) {
    const f = (x, y, z) => {
      z = z || 0;
      const s = scale || 1;
      return [cx + (x - y) * 0.866 * K * s, cy + ((x + y) * 0.5 - z) * K * s];
    };
    f.K = K; f.cx = cx; f.cy = cy; f.scale = scale || 1;
    return f;
  };

  A.poly = function (ctx, pts, fill, stroke, lw) {
    if (!pts.length) return;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1; ctx.stroke(); }
  };

  // 确定性伪随机
  A.rng = function (seed) {
    let s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  A.hex = (c, a) => {
    const n = parseInt(c.replace('#', ''), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  };

  // 等距方块（含三面 + 窗光）
  A.block = function (ctx, iso, x, y, w, h, opt) {
    opt = opt || {};
    const n = opt.lit === undefined ? 0.35 : opt.lit;
    const p1 = iso(x, y, 0), p2 = iso(x + w, y, 0), p3 = iso(x + w, y + w, 0), p4 = iso(x, y + w, 0);
    const t1 = iso(x, y, h), t2 = iso(x + w, y, h), t3 = iso(x + w, y + w, h), t4 = iso(x, y + w, h);
    // 左侧面
    const gL = ctx.createLinearGradient(p1[0], t1[1], p4[0], p4[1]);
    gL.addColorStop(0, opt.left || '#0B2A54'); gL.addColorStop(1, opt.left2 || '#061627');
    A.poly(ctx, [t1, t4, p4, p1], gL);
    // 右侧面
    const gR = ctx.createLinearGradient(p2[0], t2[1], p3[0], p3[1]);
    gR.addColorStop(0, opt.right || '#14508F'); gR.addColorStop(1, opt.right2 || '#08213E');
    A.poly(ctx, [t1, t2, p2, p1], gR);
    // 顶面
    A.poly(ctx, [t1, t2, t3, t4], opt.top || '#2E86D8');
    // 顶面高光边
    A.poly(ctx, [t1, t2, t3, t4], null, A.hex(opt.edge || '#8FD8FF', 0.5), 1.2);
    // 窗光
    if (n > 0) {
      ctx.save();
      ctx.globalAlpha = n;
      ctx.strokeStyle = opt.win || '#F5C56B';
      ctx.lineWidth = 1.6;
      const rows = Math.max(2, Math.round(h * 6));
      for (let r = 0; r < rows; r++) {
        const z = (r + 0.5) / rows * h * 0.86 + h * 0.07;
        if (((r * 7 + Math.round(x * 13 + y * 5)) % 3) === 0) continue;
        ctx.beginPath();
        const a1 = iso(x + w * 0.18, y, z), a2 = iso(x + w * 0.82, y, z);
        ctx.moveTo(a1[0], a1[1]); ctx.lineTo(a2[0], a2[1]);
        const b1 = iso(x, y + w * 0.18, z), b2 = iso(x, y + w * 0.82, z);
        ctx.moveTo(b1[0], b1[1]); ctx.lineTo(b2[0], b2[1]);
        ctx.stroke();
      }
      ctx.restore();
    }
  };

  // 环境光扫掠：给静态版面加极轻的持续运动
  A.ambient = function (t, dur, alpha) {
    alpha = alpha === undefined ? 0.05 : alpha;
    let e = document.getElementById('__amb');
    if (!e) {
      e = document.createElement('div');
      e.id = '__amb';
      e.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:60;';
      var st = document.getElementById('stage'); if (st) st.appendChild(e);
    }
    var p = (t / Math.max(dur, 1)) % 1;
    var x = -20 + p * 140;
    e.style.background = 'linear-gradient(104deg, rgba(190,225,255,0) ' + (x - 18).toFixed(2) + '%, rgba(190,225,255,' + alpha + ') ' + (x - 4).toFixed(2) + '%, rgba(190,225,255,' + alpha + ') ' + x.toFixed(2) + '%, rgba(190,225,255,0) ' + (x + 22).toFixed(2) + '%)';
  };

  window.A = A;
})();