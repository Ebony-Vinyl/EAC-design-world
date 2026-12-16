# Canvas 等距 3D 建模

当没有合适的实拍素材、又需要表现"地形/城市/数据流"时，用 Canvas 手写等距投影建模。
比 Blender 渲染快、可参数化、且能逐帧确定性重放。

## 等距投影原理

```
屏幕坐标 = 原点 + (gx - gy) * A,  原点 + (gx + gy) * B - h * HZ
            ↑ 水平              ↑ 垂直        ↑ 高度
```

- `A` = 格子半宽（X 方向步长）
- `B` = 格子半高（Y 方向步长，等距通常 A ≈ 2B）
- `HZ` = 高度系数（1 单位高度对应多少像素）
- `gx, gy` = 网格索引
- `h` = 该格高度（0–1）

```javascript
function proj(gx, gy, h) {
  return {
    x: ORIGIN_X + (gx - gy) * A,
    y: ORIGIN_Y + (gx + gy) * B - h * HZ
  };
}
```

## 绘制立方体地块

每块画三个面（顶面 + 左暗面 + 右亮面），形成立体感：

```javascript
// 顶点
const p     = proj(gx, gy, h);          // 顶面中心
const pBase = proj(gx, gy, 0);          // 底面中心
const depth = (p.y - pBase.y) + SLAB;   // 侧面高度（含基础厚度）

const AA = A * GAP;   // GAP = 0.84，留缝隙让方块可辨
const BB = B * GAP;
const top = { x: p.x, y: p.y };
const L   = { x: top.x - AA, y: top.y };
const R   = { x: top.x + AA, y: top.y };
const Bm  = { x: top.x,      y: top.y + BB };

// 左面（暗）
ctx.beginPath();
ctx.moveTo(L.x, L.y); ctx.lineTo(Bm.x, Bm.y);
ctx.lineTo(Bm.x, Bm.y + depth); ctx.lineTo(L.x, L.y + depth);
ctx.closePath();
ctx.fillStyle = `rgba(${r*.56},${g*.58},${b*.64},0.95)`;
ctx.fill();

// 右面（亮）
ctx.beginPath();
ctx.moveTo(R.x, R.y); ctx.lineTo(Bm.x, Bm.y);
ctx.lineTo(Bm.x, Bm.y + depth); ctx.lineTo(R.x, R.y + depth);
ctx.closePath();
ctx.fillStyle = `rgba(${r*.80},${g*.82},${b*.88},0.95)`;
ctx.fill();

// 顶面（最亮）
ctx.beginPath();
ctx.moveTo(top.x, top.y - BB); ctx.lineTo(R.x, R.y);
ctx.lineTo(top.x, top.y + BB); ctx.lineTo(L.x, L.y);
ctx.closePath();
ctx.fillStyle = `rgba(${r},${g},${b},1)`;
ctx.fill();
```

**关键**：左面最暗、右面次之、顶面最亮，光源设定在右上后方。这个明暗关系一旦统一，立体感就出来了。

## 画家算法排序

3D 转 2D 后没有深度缓冲，必须手工排序：**从后往前画**。

```javascript
cells.sort((p, q) => (p.gx + p.gy) - (q.gx + q.gy));
```

`gx + gy` 越大 = 越靠近观察者 = 越后画（盖住前面的）。

## 从真实栅格生成地形

如果有高程数据（DEM、或从图片提取的灰度格网）：

```python
# Python 预处理：格网 → 单元格列表
for gy in range(GH):
    for gx in range(GW):
        ux = bx0 + (gx + 0.5) / GW * bw      # 映射到原图坐标
        uy = by0 + (gy + 0.5) / GH * bh
        if not inside(ux, uy): continue       # 县界外跳过
        h = height_grid[iy][ix]
        cells.append({'gx': gx, 'gy': gy, 'h': h})
```

**重要**：网格的宽高比必须等于真实区域的宽高比，否则地形会被拉扁。

```python
GW = 168
GH = int(round(GW * bh / bw))   # 按真实比例算 GH
```

本项目县界宽高比 0.552，所以 168 × 305，比例 0.551，正确。
如果直接设成 84 × 152（比例 0.553 也对），但那是因为巧合；早期版本用 44 × 54（比例 0.81）就拉扁了。

## 从卫星图取真实配色

让 3D 地形的颜色和卫星图一致，比用程序生成的渐变真实得多：

```python
from PIL import Image
import numpy as np

im = Image.open('卫星底图.png').convert('RGB')
a = np.asarray(im).astype(np.int16)

for c in cells:
    ux = bx0 + (c['gx'] + 0.5) / GW * bw
    uy = by0 + (c['gy'] + 0.5) / GH * bh
    px = int(ux / SW * W); py = int(uy / SH * H)

    # 3×3 中值采样，抑制锐利边缘
    vals = []
    for dy in range(-2, 3):
        for dx in range(-2, 3):
            r, g, b = a[py+dy, px+dx]
            if 0.299*r + 0.587*g + 0.114*b < 150:   # 排除超亮（道路/水印）
                vals.append((r, g, b))
    c['rgb'] = list(np.median(vals, axis=0)) if vals else [84, 100, 48]
```

然后在 JS 里按高度微调亮度：

```javascript
function topColor(rgb, lift) {
  const k = 1.02 + 0.62 * lift;    // 高处受光更强
  return [Math.min(255, rgb[0]*k), Math.min(255, rgb[1]*k), Math.min(255, rgb[2]*k)];
}
```

## 加建筑群

在城市/乡镇位置撒白色小方块：

```python
# 生成建筑点
for center in towns:
    for _ in range(rng.randint(38, 62)):
        ang = rng.uniform(0, 2*math.pi)
        rad = 2.5 * math.sqrt(rng.random())   # sqrt 让分布均匀
        clusters.append({
            'x': center['x'] + math.cos(ang) * rad,
            'y': center['y'] + math.sin(ang) * rad * 1.25,   # 纵向略拉长
            'h': rng.uniform(0.18, 0.62),
        })
```

绘制时比地形块更小、更白、更高：

```javascript
const w = A * 1.15 * b.w;
const hh = B * 1.15 * b.w;
// 顶面白色 rgba(255,255,255,0.92)
// 侧面浅灰 rgba(168,182,196,0.72) / rgba(196,208,220,0.78)
```

## 性能

28851 个方块 + 828 个建筑，单帧绘制约 **140ms**。

优化手段：
1. **不要在循环里创建对象** —— 复用变量
2. **避免 `ctx.save/restore` 嵌套** —— 只在需要 `shadowBlur` 时用
3. **预计算静态部分** —— 颜色、坐标可以在初始化时算好
4. **`shadowBlur` 很贵** —— 只对高亮块用，不要全量用

## 常见错误

| 现象 | 原因 | 修复 |
|---|---|---|
| 画面全黑但"有像素" | 某字段 undefined → 坐标 NaN | 检查 cells 映射是否漏字段 |
| 地形被拉扁 | 网格宽高比 ≠ 真实比例 | 按 `GW/GH = bw/bh` 算 |
| 方块像针 | `HZ` 太大或高度未压缩 | 降 `HZ`，用 `Math.pow(h, 1.75)` 压 |
| 方块前后顺序错 | 未按 `gx+gy` 排序 | 画之前 sort |
| 颜色过暗 | 亮度系数太低 | 提到 1.0 以上 |
| canvas 不可见 | 被上层遮罩盖住 | canvas 设 `z-index:2` |

## 本项目的实际参数（可作起点）

**地形卡（s01）**：
```
A = 3.7, B = 1.85, HZ = 13, SLAB = 0.9
ORIGIN_X = 985, ORIGIN_Y = 236
网格 168 × 305 = 28851 块
GAP = 0.86
```

**数据上云卡（s18）**：地形缩到左侧，右侧画云端
```
A = 3.7, B = 1.85, HZ = 13, SLAB = 0.9
ORIGIN_X = 700, ORIGIN_Y = 250
云端 CLOUD = { x: 1430, y: 460 }
```
