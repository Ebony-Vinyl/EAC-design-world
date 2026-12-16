# 版式碰撞审计（collide 探针）

> 来源：实际项目中反复出现的「文字看起来没重叠但读不清」问题。以下都是**实测得出**的判定方式，不是推测。

## 为什么现有三个审计不够

`layout_check.mjs` / `audit_overlaps.mjs` / `geom_audit.mjs` 各自有盲区，实际漏过这些真问题：

| 漏掉的情况 | 原因 |
|---|---|
| 卡片背景框压住正文最后几个字 | 只比对文本节点，不比对**带背景色的盒子** |
| SVG 连线穿过文字 | 只比对 DOM 元素，SVG 描边不在元素求交范围 |
| 多行 div 的第一行与上一元素贴边 | 用 el 的 getBoundingClientRect 只能拿到整个块，**拿不到每行** |
| canvas 内部绘制 | 工具里有 `if (el.closest?.('canvas')) return;` 直接跳过 |

## 四类判定

```js
// 1) TEXT × TEXT —— 用 Range 逐行取盒，别用 el 的矩形
const rg = document.createRange();
rg.selectNodeContents(textNode);
const rects = [...rg.getClientRects()];   // 每个视觉行一个盒，能吃透 <br> 与行内标签

// 只有垂直重叠超过较小行高的 45% 才算真重叠
// 原因：CJK 行盒有渗漏，10% 阈值会满屏误报
if (ox > 3 && oy > 0.45 * Math.min(hA, hB)) report();
```

```js
// 2) BOX × TEXT —— 这个是最容易漏的
// 收集所有「有背景色或有边框」且面积 < 55% 画布的可见元素
const bg = cs.backgroundColor;
const hasBg = bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent';
const hasBorder = parseFloat(cs.borderTopWidth) > 0;
if (!hasBg && !hasBorder) return;
// 排除满屏背景层，否则每个字都会被报
if (/\.(broll|veil|grain|paper|vignette|stage)/.test(cls)) return;
if (R.width * R.height > 0.55 * 1920 * 1080) return;

// 排除自身 / 祖先 / 后代后再求交
if (box.el === tx.el || box.el.contains(tx.el) || tx.el.contains(box.el)) return;
```

```js
// 3) LINE × TEXT —— SVG 描边沿线取点
const m = shape.getScreenCTM();
const len = shape.getTotalLength();
const n = Math.max(8, Math.min(400, Math.floor(len / 4)));   // 约每 4px 一个采样点
// 关键：文字盒要内缩 ~10px，否则端点正常贴边会被判成穿字
if (p.x > R.left + 10 && p.x < R.right - 10 &&
    p.y > R.top + 8 && p.y < R.bottom - 8) report();
```

```js
// 4) FONT / BAND / OUT
// 字号下限按项目定；中文正文字号低于 26px 在 1080p 上投影读不清
// BAND：y2 > 900 表示进入字幕带（字幕距底约 30~76px，字高 50px）
```

## 透明度必须沿祖先链累乘

```js
const opOf = el => {
  let o = parseFloat(getComputedStyle(el).opacity);
  let p = el.parentElement;
  while (p && p !== document.body) { o *= parseFloat(getComputedStyle(p).opacity); p = p.parentElement; }
  return isNaN(o) ? 0 : o;
};
// 只在 opacity 乘积 > 0.08 时参与判定，否则会把未入场元素算进来
```

## 必须按时间采样，不能只看一帧

入场、扫描、相机移动都会改变相对位置。每卡取 10~12 个时间点（跳过开场 5%、结尾 5%）逐帧跑，问题取并集。

## 阈值不能一刀切

- 阈值过严（10px / 10%）→ 满屏误报，没人看
- 阈值过松 → 真正的压字被放过
- 实测可用起点：TEXT×TEXT 垂直重叠 45% 行高；BOX×TEXT 相交 2px；LINE×TEXT 内缩 10px
- 装饰性描边贴文字边缘（引出线端点落在标签框角上）视觉上正常，不必强修

---

## 五、层叠感知：朴素包围盒为什么不可用（2026-12 实测）

上面的四类判定跑在一批真实卡片上（17 卡 × 12 时间点 = 204 帧），**报出 66 项，其中约 60 项是假阳性**。假阳性率 91%，这样的报告没人会看第二遍。逐条核过之后，误报只来自四个原因：

| 假阳性 | 现象 | 正确判据 |
|---|---|---|
| 层叠误判 | 注释层 z=8 盖在截图层 z=7 之上，被判遮挡 | 注释压在截图上**就是设计意图**。要比**有效 z-index**，低层的不算遮挡 |
| 同源 SVG | SVG 内的 circle / path 与同 SVG 的 text 相交，被判遮挡 | 同一个 SVG 根内的形状与文字是同一图层，**内部相交不是遮挡** |
| 背景层误判 | broll / veil / grain 与文字相交，被判遮挡 | 背景层本就是垫在下面的，**不构成遮挡** |
| 字幕带误判 | 片头片尾镜把标题放在 y>900，被判越入字幕带 | 那两镜**没有字幕**，字幕带约束不适用 |

补上这四条排除后，同一批卡片降到 **0 误报**，且收紧阈值仍能准确报出真问题。

### 5.1 有效 z-index

不能只看元素自身的 z-index——它常常是 auto，真正的层级来自某个祖先的定位上下文：

```js
// 自身及 position!=static 的祖先中，最大的 z-index
const ziOf = el => {
  let z = 0, p = el;
  while (p && p !== document.body) {
    const cs = getComputedStyle(p);
    if (cs.position !== 'static') {
      const v = parseInt(cs.zIndex);
      if (!isNaN(v)) z = Math.max(z, v);
    }
    p = p.parentElement;
  }
  return z;
};
```

### 5.2 用 elementsFromPoint 取真实绘制栈

包围盒相交只说明「几何上重叠」，不说明「谁盖住谁」。用命中点取栈，再按层级筛：

```js
const stack = document.elementsFromPoint(x, y);   // 由前到后，即由上层到下层
for (const e of stack) {
  if (e === tx.el || e.contains(tx.el) || tx.el.contains(e)) continue;        // 自身/祖先/后代
  if (tx.svgRoot && (e === tx.svgRoot || tx.svgRoot.contains(e))) continue;   // 同源 SVG
  if (isBgLayer(e)) continue;                    // 背景层
  if (opOf(e) < 0.10) continue;                  // 几乎透明
  if (!paints(e)) continue;                      // 不画像素的空盒子
  if (ziOf(e) < tx.z) continue;                  // 层级在文字之下
  report(nameOf(e));
}
```

paints() 不能省——很多容器有边框但没背景、或是 fill:none 的装饰路径，几何上相交却一个像素都不画：

```js
const paints = el => {
  const cs = getComputedStyle(el);
  if (isShape(el)) {   // SVG 形状
    const st = cs.stroke && cs.stroke !== 'none' && parseFloat(cs.strokeWidth || 1) > 0;
    const fl = cs.fill && cs.fill !== 'none' && cs.fill !== 'rgba(0, 0, 0, 0)';
    return !!(st || fl);
  }
  const bg = cs.backgroundColor;
  if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return true;
  if (cs.backgroundImage && cs.backgroundImage !== 'none') return true;
  if (parseFloat(cs.borderTopWidth) > 0) return true;
  return false;
};
```

### 5.3 背景层名单要按项目补

实测项目里除了 broll / veil / grain，还有滚动亮带 sweep、光晕 glow、装饰网格 grid / lines、地图点阵 dots，都会与文字整片相交。**名单必须随项目扩充**，否则新加一个装饰类就多一批假阳性：

```js
const BG_RE = /^(broll|veil|grain|paper|vignette|stage|sweep|glow|shadow|bar|ring|arcbg|rings|dots|grid|lines|bg|bgl|haze|fog)$/;
```

### 5.4 无字幕镜要单独放行

片头、片尾常没有旁白也没有字幕，标题可以放到 y>900 的「字幕带」里。审这些镜必须放宽安全线，否则每行标题都报越界：

```bash
node scripts/collide_probe.mjs --root 工程/图形 --no-sub c01,c17
```

## 六、现成脚本：collide_probe.mjs

以上判据已实现为 scripts/collide_probe.mjs（层叠感知精判），与 audit_overlaps.mjs（包围盒粗筛）分工使用：

```bash
# 全量精判（推荐每轮改完卡片后跑）
node scripts/collide_probe.mjs --root 工程/图形 --no-sub c01,c17

# 只看某几张
node scripts/collide_probe.mjs --root 工程/图形 --cards c03.html,c07.html

# 调阈值：正文要求 >=30px、安全线 880
node scripts/collide_probe.mjs --root 工程/图形 --min-font 30 --safe 880

# 机器可读
node scripts/collide_probe.mjs --root 工程/图形 --json
```

| 参数 | 默认 | 说明 |
|---|---|---|
| --root | 工程/图形 | 卡片目录 |
| --no-sub | 空 | 无字幕镜（逗号分隔），跳过其字幕带判定 |
| --cards | 全部 | 只扫指定卡片 |
| --min-font | 22 | 字号下限（px） |
| --safe | 900 | 字幕带上沿（y） |
| --steps | 12 | 每卡采样时间点数量 |
| --json | 关 | 输出 JSON |

退出码 0 无问题、1 有问题、2 运行错误，便于接进流水线。

**模板壳自动跳过**：目录里常有 tpl.html / pane.tpl.html 这类含双花括号占位的壳，不是卡片，扫了必然等不到 window.__ready 而超时。脚本按「文件名含 tpl」或「正文含占位符」自动排除。

## 七、本方法查不出的东西

必须写清楚边界，否则会误以为「探针通过 = 排版合格」：

- **查不出「读起来挤」**。碰撞箱只能判「两个元素撞了」，判不了「间距够不够舒服」。曾试图用「行距 >= 22% 行高」来量化，结果 br 换行的行距天然小于行高、多行标题本就紧凑，51 条里 48 条是误报，**已弃用该判据**。间距仍需抽帧目测。
- **查不出视觉层级失衡**。字号全合规、零重叠，画面仍可能主次不分。这属于设计判断，不是几何判定。
- **查不出动画过程**。只在采样点上成立；两点之间的中间帧若有瞬时穿插，探针看不到。急动或大位移的镜需要单独抽密帧。
- **查不出 Canvas / WebGL 内部绘制**。画在 canvas 里的文字与图形不在 DOM 里，必须靠截图目检。

所以定位是：**探针负责把机械性问题清零，把人力留给艺术判断**。它替代不了抽帧目检。