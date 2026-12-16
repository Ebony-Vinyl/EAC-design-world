# 圆弧万象 · 概念片（circular-world-film）

以「一条宽而浅的凸圆弧」为视觉锚点，让 37 种不同材质、尺度与文化穿过同一个构图，首尾回到同一场景的概念片模板。

改装自 [Kevin-730325/Opus5.5-Promo-skill](https://github.com/Kevin-730325/Opus5.5-Promo-skill)（内部名 `circular-world-film`，中文名「咫尺万象」）。原包是 Python + 独立渲染器的工作流；这里改写为 EAC 的 `__seek(t)` 逐帧渲染模板，时间线权威性与帧表保持原样。

## 锁死的规格（不可改，改了就只是「近似复刻」）

| 项 | 值 | 来源 |
| --- | --- | --- |
| 画幅 | 1920×1080 / 16:9 | `assets/timeline.json` |
| 帧率 | 25 fps | 同上 |
| 总帧数 | **502** | 同上 |
| 时长 | **20.08 秒**（不是 20.00） | 同上 |
| 逻辑镜数 | 38 个硬切 | 同上 |
| 唯一场景 | 37（scene01 只在收尾复用） | 同上 |
| 字幕递进 | 第 219 帧起 `Within` → `every form` → `a universe` | 同上 |
| 收尾 | 第 400 帧起 102 帧，第 433 帧切换第二句 | 同上 |

`assets/timeline.json` 是唯一权威。不要凭散文重构剪辑，也不要目测估算切点。

## 目录

```
vendor/circular-world-film/
├── entry.html                  ← 渲染入口（构建产物，勿手改）
├── templates/film-template.html ← 模板源码（含占位符）
├── scripts/
│   ├── build_entry.mjs         把时间线/素材表/填充色内联成 entry.html
│   ├── extract_demo_frames.py  从原片抽 37 个示例帧
│   └── sample_fill.py          采样收尾填充色（源图顶部 24 行均值）
├── assets/
│   ├── timeline.json           帧表权威
│   ├── demo/                   37 个示例帧 + manifest + fill.json
│   ├── reference/              原片预览 + 联系表 + 参考静帧
│   ├── titles/                 25 张透明字幕图层（RGBA）
│   └── audio/reference-score.m4a  原片配乐
├── images/                     ← 放你自己的干净底图（sceneNN.png）
└── references/                 原包风格与生产文档
```

## 两种模式

### demo 模式（已构建，可直接渲染）

示例帧取自原片，**第 15–37 镜的帧已自带原片字幕**，所以模板会跳过对应的透明字幕图层，避免重复叠字。第 1–14 镜无字幕。原片颗粒已含在帧里，颗粒层自动关闭（避免双重施胶）。

```bash
python scripts/extract_demo_frames.py
python scripts/sample_fill.py
node scripts/build_entry.mjs --mode demo
```

### project 模式（换成你自己的内容）

1. 把 37 张**干净底图**（不含字幕）按 `sceneNN.png` 放进 `images/`；
2. 若换文案，需重新生成字幕图层（原包只带默认文案的 25 张 RGBA）；
3. 构建：

```bash
python scripts/sample_fill.py --mode project
node scripts/build_entry.mjs --mode project
```

缺图时构建会直接报错并列出缺哪些场景，不会静默用黑图占位。

## 渲染

```json
{
  "type": "render-template",
  "params": { "templateId": "circular-world-film", "duration": 20.08, "fps": 25, "scale": 1 }
}
```

实测（scale 0.5）：502 帧 / 20.08s / 25fps / 零缺失资源 / 确定性 true / `productionReady: true`。

- `scale` 范围 0.2–1；0.5 约 5 MB，1.0 全高清约 4 倍体积。
- 提交 `htmlPath` 可覆盖默认入口（例如你另存的定制版）。
- 不提交 `htmlPath` 时输出是**示例预览**，报告里会带 warning 说明；用户成片须定制后提交。

## 已知的正常现象（不是缺陷）

**收尾段 16–18.48 秒会被 `qualityCheck` 标为 frozen 段。** 这是时间线的明确要求：`closing.keyframes` 在第 400–458 帧 `rise_px` 恒为 0，画面几乎静止，只换一次字幕，第 459 帧才开始加速上浮。原片同样如此，不要为了消除告警而改动节奏。

黑场检查同样会在这个区间触发过（已通过把填充色放到图层背景而非覆盖层解决）。

## 实现要点（改模板时别踩）

1. **入口必须在模板根目录**。`render-template` 的素材服务器以入口所在目录为根，`templates/entry.html` 引用 `assets/...` 会被判越界返回 404，渲染出全黑。所以 `build_entry.mjs` 输出到 `vendor/circular-world-film/entry.html`。
2. **颗粒 σ 的单位是 8-bit 码值**，不是 0–1。写成 `σ*255` 会过曝成雪花。素材自带颗粒时（demo）整层关闭。
3. **收尾方向**：`image_shift_formula = round(730 - rise_px)`，图片从下方向原位移动；露出的上方空隙用 `closing.fill`（源图顶部 24 行均值）填，不是纯黑。
4. **字幕图层是纯文字 RGBA**（1920×1080，非透明像素仅 0.19%–2%），所以默认文案**零字体依赖**——这正好避开缺字体导致的渲染失败。
5. **推近是锚点缩放**，`anchor` 是归一化裁切中心，不是自动检测地平线。源图构图不对时缩放救不回来。

## 与 EAC 其他能力的衔接

- 渲染后可走 `job_submit type=export` 导出剪映草稿 / Premiere XML / SRT / LUT。
- 配乐：`assets/audio/reference-score.m4a` 与原片对齐；换歌需按固定 cue map 编排，**不要为了配歌去改画面时序**——画面锁死是这支片子的核心契约。
- 变速 / 运镜 / 空间蒙版等剪辑参数不会保留到 NLE 工程（见 `docs/nle-export.md`），需要人工重建。

## 许可与来源

原包来自 GitHub `Kevin-730325/Opus5.5-Promo-skill`。本模板仅做渲染栈适配，保留原始素材与文档。原包的示例素材、配乐与字幕图层可替换；帧表（`assets/timeline.json`）是可复用的契约。
