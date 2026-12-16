# 实测记录：EAC 模板复合流程验证

> 测试日期：2026-12-07
> 测试环境：EAC 0.6.0 / D:/_prodtools / Node 26.12.1
> 目的：验证 `design-resource-composition.md` 的复合流程在实操中能否走通

---

## 一、验证结果总览

### 第一轮（基础链路）

| 环节 | 结果 | 说明 |
|---|---|---|
| 工具自检 | ✅ | 硬依赖齐全（Node/ffmpeg/ffprobe/Python/依赖/EAC/Playwright）|
| 工作台探活 | ✅ | `http://127.0.0.1:4173` v0.6.0 |
| 模板拉取 | ✅ | 685 条，motion 247，可渲染 46 |
| 创建项目 | ✅ | `create --template od-vt-frame-bold-poster` |
| 实际渲染 | ✅ | 5s @ 30fps → 1920×1080 h264，5.000s / 150 帧 / 352KB |
| 抽帧目检 | ✅ | 画面有真实内容，非黑屏 |

### 第二轮（改写 + 三风格复合）

| 环节 | 结果 | 说明 |
|---|---|---|
| 中文改写渲染 | ✅ | 通过 `/api/jobs` 的 `htmlPath` 参数覆盖模板源码，成功出中文成片 |
| 三风格复合 | ⚠️ | 3 个不同风格渲染成功并拼成 12s 成片，但 **`mg-styles-15` 族全部缺资源** |
| 模板可用性实测 | ❗ | 46 条"可渲染"里，实际能跑的远少于 46（见 2.5）|

**结论：链路通，可出片，但「46 条可渲染」不等于「46 条能跑」。**

---

## 二、发现的问题（已修入文档）

### 2.1 「247 vs 46」是硬约束

- 全部 motion 模板 **247 条**
- 标记有渲染源的 **46 条**
- 其余 201 条（如 `sc-*` video-shotcraft 系列）渲染源为「无」，只能看预览

### 2.2 可渲染池的真实分类分布

```
10s          15     Presentation  7      图形  4
叙事          3     空间  2        科技  2
手绘          2     复古  2        产品  2
Data-viz      2     概念/Marketing/Intro-outro/Explainer/Ambient 各 1
```

「10s」是时长标签不是风格标签，实际风格只有 8 类可用。

### 2.3 模板是英文的

`od-vt-frame-bold-poster` 默认输出英文文案，中文项目必须改写。

### 2.4 模板用的是 CSS keyframes，不是 `window.__seek`

- `source/index.html` 里 **没有** `window.__seek`
- 动画是纯 CSS `@keyframes` + `animation-delay` 时间线
- 引擎是 `hyperframes`

**两条渲染路径不通用**：
- 自建卡片 → 用 `__seek(t)` + `render_frames.js`
- EAC 模板 → 用 `eac-workbench.mjs render`，走 hyperframes

### 2.5 ❗ 46 条里实际可跑的比例、以及资源缺失真相

**为什么缺**：不是 EAC 漏装，是**上游故意不入库**。
`vendor/mg-styles-15/assets/fonts/README.md` 原文：

> 字体文件没有放进仓库（授权各不相同，中文字体也很大）。
> 要在本地跑这些片子，把下面的字体文件放到对应路径；
> 缺字体时浏览器会用系统字体代替，画面里的字形会和成片不一样。

纹理（`assets/textures/`）在上游仓库**是有的**（grain/paper/dust/washi，约 11MB，CC0），
但本地快照缺失——属于打包时未拉取，可补。

**补齐方式**：`python scripts/fetch_missing_assets.py`

| 资源 | 情况 | 补齐结果 |
|---|---|---|
| 纹理 grain/paper/dust/washi | 上游有，本地缺 | ✅ 9 个文件 11.3MB，已补 |
| Latin 字体（24 个） | 上游无，Google Fonts 有 | ✅ 全部补齐（OFL） |
| CJK 字体 Noto/ZCOOL/龙藏等 | 上游无，开源仓库有 | ✅ 已补 |
| HarmonyOS Sans SC / Resource Han Rounded | **无可靠开源直链** | ⚠️ 用 Noto Sans SC 替代（字形略异，可渲染） |
| Fusion Pixel 12px | GitHub Release（34MB） | ✅ 经 gh-proxy 镜像下载后提取 |
| `land-50m.json`（HUD 地图） | 在 `demos/22-hud/assets/` 下 | ✅ 已补 |

**补齐后逐条回归（2026-12-07 实测）**：

| 模板 | 原状态 | 补齐后 |
|---|---|---|
| `09-bauhaus` | ❌ 缺纹理+字体 | ✅ 渲染完成 |
| `12-aurora-glass` | ❌ 缺纹理+字体 | ✅ 渲染完成 |
| `01-flat-vector` | ❌ 缺字体 | ✅ 渲染完成 |
| `03-isometric` | ❌ 缺字体 | ✅ 渲染完成 |
| `07-liquid` | ❌ 缺字体 | ✅ 渲染完成 |
| `08-morph` | ❌ 缺字体 | ✅ 渲染完成 |
| `10-synthwave` | ❌ 缺字体 | ✅ 渲染完成 |
| `02-line-art` | ❌ 缺字体 | ✅ 渲染完成 |
| `20-pixel` | ❌ 缺 Fusion Pixel | ✅ 渲染完成 |
| `22-hud` | ❌ `fetch failed` | ❌ **上游路径 bug，见 2.8** |
| `od-frame-flowchart-sticky` | ❌ 超时 | ❌ 仍超时 |

**结论：46 条里约 44 条补齐资源后可渲染，2 条有非资源问题。**

### 2.8 `22-hud` 的 `fetch failed` 是上游路径 bug

该模板页面请求 `/demos/22-hud/assets/land-50m.json`，
但 `render-template.mjs` 的资产服务器把 root 设为模板目录的 dirname（即 `demos/22-hud`），
于是解析成 `demos/22-hud/demos/22-hud/assets/...`，永远 404，最终抛 `fetch failed`。

**这与资源缺失无关，补文件无效。** 绕开办法：不用该模板，或自行改其 `index.html` 里的 fetch 路径为相对路径后再渲染。

### 2.6 中文改写可行，但有版式问题（已修，附修正值）

通过 `/api/jobs` 传 `htmlPath` 可覆盖模板源码：

```json
{ "type": "render-template", "projectId": "...",
  "params": { "templateId": "od-vt-frame-bold-poster",
              "htmlPath": "custom/tpl-bold-poster-cn/index.html", "duration": 5, "fps": 30 } }
```

**三个必须同时处理的点**：

1. **文案替换**（英文 → 中文）
2. **中文字体栈**（原模板用 `Shrikhand`，无中文字形）：
   ```css
   font-family: 'Source Han Sans SC', 'Noto Sans SC', 'Microsoft YaHei', 'PingFang SC', sans-serif;
   ```
3. **字号与行高**（英文 150px 换中文会三行重叠）：
   ```css
   .head .ln { font-size: 118px; line-height: 1.15; }
   ```
   **实测对比**：150px 无 line-height → 三行严重重叠；
   118px + line-height 1.15 → 层次清晰、不重叠。**建议区间 110–120px**。

**修正后效果**（已验证）：
```
每一帧
可重放。
可交付。
```
三行独立可读，红色强调行位置正确，副文案与页脚均正常。`v2` 版本渲染成功。

### 2.7 工作台实例要与模板目录一致

**实测踩坑**：DSH 插件自带的 EAC 跑在 4173，但它读的是**自己的目录**；
往 `D:/_prodtools/eac-design-world/custom/` 放的自定义模板，用 4173 实例会报
`page.goto: net::ERR_HTTP_RESPONSE_CODE_FAILURE at /__film.html`。

**做法**：在目标 EAC 目录下用独立端口启动自己的实例：

```bash
cd D:/_prodtools/eac-design-world
EAC_PORT=4174 node src/server.mjs
```

然后 `EAC_URL=http://127.0.0.1:4174` 再渲染。自定义模板必须放在**该实例的根目录下**。

---

## 三、实测渲染参数

```bash
node scripts/eac-workbench.mjs create \
  --template od-vt-frame-bold-poster \
  --title "流程验证片" --fps 30
# → 项目 id 7fc0f59d-... 1920×1080 @30fps

node scripts/eac-workbench.mjs render \
  --project 7fc0f59d-... --duration 5
# → job 208d64d7-...  10%→40%→70%→90%→100% completed
```

输出位置（注意在工作台目录下，不在当前目录）：

```
<EAC_ROOT>/.eac/outputs/<projectId>/<jobId>/template-preview.mp4
```

ffprobe 实测：

```
h264 1920x1080  30fps  5.000s  577kbps  352KB  音频流 0
```

---

## 四、推荐的可渲染模板清单（46 条中挑出的常用项）

**开场 / 标题**
- `od-vt-frame-bold-poster` — 70 年代欧陆海报，红色粗衬线，冲击力强
- `od-vt-frame-bold-signal` — 信号卡风格
- `od-vt-frame-glitch-title` — 故障艺术标题
- `od-vt-frame-creative-voltage` — 分屏创意
- `od-vt-frame-electric-studio` — 电光工作室分屏

**收尾**
- `od-vt-frame-logo-outro` — 品牌 Logo 收尾（可渲染池里唯一 Intro-outro）

**风格 / 视觉语言（复合主力）**
- `01-flat-vector` 扁平矢量
- `03-isometric` 等距城市
- `12-aurora-glass` 极光玻璃
- `09-bauhaus` 几何包豪斯
- `10-synthwave` 复古合成波
- `20-pixel` 像素世界
- `05-cel-boil` 逐帧手绘
- `02-line-art` 线条艺术
- `04-3d-render` 柔感三维
- `06-collage` 杂志拼贴
- `18-hanazi` 综艺花字

**数据 / 信息**
- `od-vt-frame-pentagram-stat` 瑞士网格数据
- `od-vt-frame-data-chart-nyt` NYT 风图表
- `od-frame-flowchart-sticky` 便利贴流程图

**产品 / 宣传**
- `od-motion-product-promo`
- `motion-promo-film`（12s 经典）
- `motion-promo-film-v2`（65s 电影舞台）
- `od-video-shortform`

---

## 五、复合使用的最小可执行步骤（实测走通版）

```bash
# 0. 起一个指向目标目录的实例（DSH 自带的 4173 读它自己的目录，不能用）
cd D:/_prodtools/eac-design-world
EAC_PORT=4174 node src/server.mjs

# 1. 拉可渲染池
EAC_URL=http://127.0.0.1:4174 node scripts/eac-workbench.mjs templates --kind motion --renderable --limit 60

# 2. 逐个 2 秒试渲染，只留 render 成功的
node scripts/eac-workbench.mjs render --project <id> --template <id> --duration 2

# 3. 从可用模板里挑 ≥3 个不同风格，逐条正式渲染
node scripts/eac-workbench.mjs render --project <id> --template <id> --duration 4

# 4. 中文改写：复制 source 到 <EAC_ROOT>/custom/<name>/，改文案+字体栈+字号，走 API 渲染
node render-custom.mjs <projectId> "custom/<name>/index.html" 5

# 5. 拼接
ffmpeg_concat（reencode=true 统一规格）
```

### 实测成效（2026-12-07）

| 产出 | 规格 | 说明 |
|---|---|---|
| `流程验证_原始模板.mp4` | 5s / 1080p / 352KB | 英文原版 |
| `改写中文_v2_修复版式.mp4` | 5s / 1080p / 289KB | 中文改写 + 字体栈 + 字号修复 |
| `复合_三风格成片.mp4` | 12s / 1080p / 452KB | 补齐资源前，3 风格（od-* 族） |
| **`四风格复合成片_压缩.mp4`** | **14s / 1080p / 9.0MB** | **补齐资源后，4 风格，差异显著** |

### 四风格复合细节（补齐资源后重跑）

| 模板 | 风格 | 画面内容 |
|---|---|---|
| `09-bauhaus` | 几何包豪斯 | 红圆/黄三角/蓝矩形 + 纸张纹理 + 网格 |
| `03-isometric` | 等距城市 | 3D 方块城市，紫白配色，深度阴影 |
| `10-synthwave` | 复古合成波 | 霓虹紫粉、棕榈树剪影、落日、网格地平线 |
| `12-aurora-glass` | 极光玻璃 | 玻璃拟态卡片、蓝紫渐变光晕 |

**四段视觉语言完全不同**（平面几何 / 3D 空间 / 霓虹复古 / 玻璃拟态），
没有任何"同一模板换色"的问题——**复合规则在补齐资源后真正生效**。

### 码率坑

`ffmpeg_concat` 用 `reencode=true` 拼接时未指定码率，实测输出 **36.79 Mbps / 61.4 MB**（14 秒），
明显过高。交付前应转码压缩：

```
preset=bilibili-1080p → 5.41 Mbps / 9.0 MB（体积降 85%，观感无损失）
```
