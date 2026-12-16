# 卡片动画范式

## 确定性契约

每张卡片必须遵守：

```javascript
const DUR = 6.5;
window.__DUR = DUR;
window.__FPS = 30;

window.__seek = function(t) {
  t = clamp(t, 0, DUR);
  // 所有视觉状态都由 t 推导
};

document.fonts.ready.then(() => { window.__seek(0); window.__ready = true; });
```

**禁止**：`requestAnimationFrame`、CSS `transition`/`animation`、`Date.now()`、任何跨帧累加的变量。
逐帧截图只能拿到"瞬间状态"，任何依赖时间的隐式动画都截不到正确中间态。

## 缓动函数库

```javascript
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const span = (t, t0, t1) => clamp((t - t0) / Math.max(1e-4, t1 - t0));

const outExpo  = t => t >= 1 ? 1 : 1 - Math.pow(2, -9.2 * t);
const outQuint = t => 1 - Math.pow(1 - t, 5);
const outCubic = t => 1 - Math.pow(1 - t, 3);
const inOut    = t => t < .5 ? 2*t*t : 1 - Math.pow(-2*t+2, 2)/2;
```

**选择建议**：

| 缓动 | 观感 | 用途 |
|---|---|---|
| `outExpo` | 极快后急停 | 文字入场、元素弹出 |
| `outQuint` | 快后缓停 | 淡入、图形生长 |
| `outCubic` | 均匀减速 | 相机运动、缩放 |
| `inOut` | 慢-快-慢 | 长镜头推移 |

## 标准入场组合

```javascript
// 1. 上方小标题：先淡入
const ek = outQuint(span(t, 0.08, 0.85));
$('kicker').style.opacity = ek.toFixed(3);

// 2. 主标题：淡入 + 上浮
const e1 = outExpo(span(t, 0.16, 1.06));
$('h1').style.opacity = e1.toFixed(3);
$('h1').style.transform = `translateY(${(1-e1)*24}px)`;

// 3. 副标题：稍后
const e2 = outQuint(span(t, 0.55, 1.55));
$('sub').style.opacity = e2.toFixed(3);
```

**时间间隔**：相邻元素至少错开 0.3–0.5 秒，否则会挤在一起看不清。

## 数字滚动

```javascript
const e = outExpo(span(t, 0.6, 1.8));
const val = Math.round(1554 * e);
$('num').textContent = val.toLocaleString();
```

## 地图圆环扩散

覆盖圈从小到大生长，同时透明度反向变化：

```javascript
rings.forEach((r, i) => {
  const t0 = 0.4 + i * 0.18;               // 逐个出现
  const e = outQuint(span(t, t0, t0 + 0.9));
  const rad = r.rBase * (0.2 + 0.8 * e);   // 半径生长
  const alpha = (0.10 + 0.10 * e) * (1 - 0.0 * e);

  ctx.beginPath();
  ctx.arc(r.x, r.y, rad, 0, Math.PI * 2);
  ctx.strokeStyle = `rgba(240,206,126,${0.42 * e})`;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = `rgba(240,206,126,${alpha})`;
  ctx.fill();
});
```

**脉冲环**（一次性的扩散波）：

```javascript
const pr = span(t, t0, t0 + 0.8);
if (pr > 0 && pr < 1) {
  ctx.beginPath();
  ctx.arc(x, y, r * (1 + 3 * outQuint(pr)), 0, Math.PI*2);
  ctx.strokeStyle = `rgba(255,226,168,${(1-pr) * 0.8})`;
  ctx.lineWidth = 1.8;
  ctx.stroke();
}
```

## 连线成网

两点之间连线，长度随进度生长：

```javascript
const e = outQuint(span(t, t0, t0 + 0.6));
ctx.beginPath();
ctx.moveTo(a.x, a.y);
ctx.lineTo(a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e);
ctx.strokeStyle = `rgba(120,214,255,${0.5 * e})`;
ctx.stroke();
```

## 数据流光带

沿贝塞尔曲线流动的光点：

```javascript
for (let k = 0; k < 5; k++) {
  const u = (t * 0.34 + phase + k / 5) % 1;   // 循环流动
  const iu = 1 - u;
  const px = iu*iu*x1 + 2*iu*u*mx + u*u*x2;   // 二次贝塞尔
  const py = iu*iu*y1 + 2*iu*u*my + u*u*y2;

  ctx.save();
  ctx.shadowColor = 'rgba(130,226,255,.95)';
  ctx.shadowBlur = 13;
  ctx.beginPath();
  ctx.arc(px, py, 3.4, 0, Math.PI*2);
  ctx.fillStyle = 'rgba(216,246,255,.96)';
  ctx.fill();
  ctx.restore();
}
```

## 文字排版规则

| 元素 | 字号（1080p） | 字重 |
|---|---|---|
| 顶部小标题（kicker） | 18–21px | 500 |
| 主标题 | 56–74px | 700 |
| 副标题 | 20–24px | 400 |
| 数据数字 | 90–100px | 700 |
| 数据标签 | 16–18px | 400 |
| 底部注记 | **≥ 20px** | 400 |

**底部安全区**：所有底部元素 `bottom` 必须 ≥ 150px，因为字幕占底部 64–130px。
这是最常见的返工原因 —— 卡片上看着没问题，成片里被字幕挡了。

## 视觉一致性

同一主题的多张卡片必须统一：

- 同一套色板（写进 CSS 变量）
- 同一套圆角、边框、阴影
- 同一套字号阶梯
- 同一套缓动节奏

不同卡片风格打架是观感崩塌的主因。建立一次 CSS 变量模板，所有卡片引用它。

## Canvas 位图铁律（坑 53）

canvas 只写 CSS 宽高时**位图仍是默认 300×150**，CSS 只是把小位图拉伸显示——
绘图坐标超出 300×150 的部分全部被裁掉（症状：连线/光带"莫名消失"、只显示左上角一小块）。

```html
<!-- 错误 -->
<canvas style="width:1920px;height:1080px"></canvas>
<!-- 正确：位图尺寸属性必须写 -->
<canvas width="1920" height="1080" style="position:absolute;inset:0;"></canvas>
```

仪表弧、进度环、关系网连线、极光带等 canvas 元素一律带 `width/height` 属性。
同理：`conic-gradient` 的环形进度不会被内容审计计入——**改用 canvas 画环**（圆环+中心大字），
既是真实图形又能被审计。

## 快入场时序标准（硬切落点即见内容）

政务片多为硬切转场，观众对"切过去半秒空白"极其敏感（实测被客户连续两轮点名）。
全片统一节奏：

| 元素 | 起点 | 时长 | 说明 |
|---|---|---|---|
| 标题条 | 0.02s | 0.5–0.6s | 切点即现 |
| 主视觉（大图/监控画面/首卡） | 0.02–0.05s | 0.3–0.42s | 大面积元素必须最快 |
| 级联元素（多卡/多层） | 0.05 + i×0.05~0.16s | 0.35–0.42s | 步进 ≤0.16s，末项 0.6s 内到位 |
| 事件动画（点亮/扫描/图表生长） | 1.2–2.0s 起 | — | 与旁白节奏配合 |

**入场判定**：切点后 0.3s 抽帧，主视觉应清晰可见（≥50% 不透明度）；
0.5s 抽帧，级联元素基本到位。未达标先查 `A.in` 起点是否被改慢。

## 真实素材模拟场景动效（详见 real-demo-scenarios.md）

| 模式 | 核心代码形态 |
|---|---|
| 锁定框轨迹跟踪 | 关键帧数组 + 线性插值 `trackAt(kf,t)` + `placeBox` 等比缩放到卡内坐标 |
| 多路监控画中画 | 卡内小窗 `<video>` + `cyc=Math.floor((t-t0)/2.6)%N` 切换 `.act` 金边轮巡 |
| APP 操作轮播 | `fidx=Math.floor((t-1.2)/2.3)%N` 切换 `.focus`（金边+胶囊标签，胶囊放框内） |
| 顺序点亮流程卡 | `t0=2.0+i*1.3` 逐卡 `.lit` + 卡底流光条 `width` 同步填充 |
| 前后对比柱图 | 成对灰柱/金柱 `height: (H*outQuint(span(t,t0,t0+1.8)))+'px'`，定性无数字 |
| Ken Burns 缓推+扫描光 | `scale(1+0.09*inOut(span))` + 竖条 `left:(W*(t*0.12%1))` 正弦包络亮度 |

事件类动画（锁定框入场、轮巡切换）用 `A.inv`/`A.outExpo` 直接写时刻，
与入场级联（`A.in`）分开管理，互不干扰。

> AI生成
