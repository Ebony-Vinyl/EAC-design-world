# 真实素材查取（stock-asset-hunt）

> **已融合为 `eac-promo-film` 的内部子技能（2026-11-12）。**
> 脚本在本 skill 的 `scripts/fetch-assets.mjs`，接口速查在
> `references/stock-sources.md`，工作流在 `references/stock-workflow.md`。
> 下文命令统一写作 `node scripts/fetch-assets.mjs ...`（相对本 skill 根目录）。
> 主方法论见 `SKILL.md` 阶段三「素材获取」。

> 依据：本机 2026-11 对 15 个图库/视频站的实测（HTTP 状态 + 真实下载 + ffprobe 复核），不是传闻。

**一句话原则：能商用 ≠ 能找到。先确认源能连通，再确认授权能用，最后才下载。**

---

## 0. 三步决策：这个素材该从哪来？

```
要图片？ ──→ ① 花瓣/堆糖/百度（快，但版权归原作者，只能参考）
            ② Coverr / Mixkit 免费图（可商用）
            ③ 都不行 → AI 生成（workbuddy_draw_image / generate_image）

要视频？ ──→ ① Mixkit 1080p（可商用，但需核对 Free/Restricted 授权）
            ② Coverr 1080p（免费商用，无需署名）
            ③ 都不行 → AI 生成（workbuddy_draw_video / generate_video）
```

**关键判断：这个素材会出现在对外物料里吗？**
- 会 → 只能用 **Mixkit(Free档) / Coverr / AI生成**，花瓣堆糖百度一律不行
- 不会（内部参考、选片、找感觉）→ 直接用脚本抓，快

---

## 1. 环境确认（首次使用先跑）

```bash
ls scripts/fetch-assets.mjs
ffprobe -version | head -1
```

**没有 ffprobe 不影响抓取**，只是清单里少了实测宽高/时长。

---

## 2. 怎么用

### 2.1 图片（三源并发，最快）

```bash
node scripts/fetch-assets.mjs image "城市 夜景" --n 5
```

默认同时抓花瓣 + 堆糖 + 百度，每源各 `--n` 张。只要一个源：`--src huaban|duitang|baidu`。

### 2.2 视频（Mixkit + Coverr，慢）

```bash
node scripts/fetch-assets.mjs video "city night" --n 2 --res 1080
```

**时间成本**：Mixkit 340–560 KB/s（70MB 要 2–4 分钟）；Coverr 340 KB/s（40 秒左右）。
**所以 `--n` 别超过 2**，否则整条命令跑十几分钟还容易超时。

---

## 3. 参数完整表

| 参数 | 默认 | 说明 |
|---|---|---|
| `video|image` | 必填 | 类型 |
| `"关键词"` | 必填 | 中文英文都行；视频源用英文命中率更高 |
| `--n` | 3 | 每源数量。**视频建议 ≤2** |
| `--res` | 1080 | 视频目标分辨率；缺失自动降级 1080→720→360 |
| `--src` | auto | 图片源：huaban/duitang/baidu/auto |
| `--out` | assets | 输出根目录 |
| `--json` | 关 | 输出机器可读 JSON |

**退出码**：0 = 至少拿到 1 个｜1 = 一个都没拿到｜2 = 参数错误

---

## 4. 输出结构

```
<out>/
├── video/mixkit/<关键词>-<id>-1080p.mp4
├── video/coverr/<slug>-1080p.mp4
├── image/huaban/<关键词>-<pin_id>.png
├── image/duitang/<关键词>-<id>.jpg
├── image/baidu/<关键词>-<时间戳>-<n>.jpg
└── manifest-<kind>-<关键词>.json
```

**每份清单一律带 `license` 字段**，这是交付时唯一能证明授权来源的东西：

```json
{
  "query": "城市", "kind": "video", "requested": 2, "got": 2,
  "elapsedSeconds": 30.4, "fetchedAt": "2026-11-12T08:41:00.000Z",
  "items": [{
    "source": "coverr",
    "file": ".../coverr-a-road-through-the-hills-6377-1080p.mp4",
    "bytes": 13631866,
    "resolution": "1080p",
    "probed": { "width": 1920, "height": 1080, "codec": "h264", "duration": 24.61 },
    "license": "Coverr — 免费商用，无需署名"
  }]
}
```

**`probed` 是 ffprobe 实测值，不是网页声称值。** 两者不一致时以 probed 为准。

## 5. 源站可用性（实测，2026-11）

### 视频

| 源 | 状态 | 速度 | 授权 | 结论 |
|---|---|---|---|---|
| **Coverr** | 200 | 340 KB/s | 免费商用，无需署名 | ✅ 首选 |
| **Mixkit** | 200 | 340–560 KB/s | **分 Free / Restricted 两档** | ✅ 次选，须核档 |
| Pexels | **403** | — | — | ❌ 直连不通 |
| Pixabay | **403** | — | — | ❌ 直连不通 |
| 新CG儿 | 200 | 快 | 仅预览片 | ⚠️ 只有 240×136，不能当素材 |
| VJ师 / 预告片世界 | 200 空壳 | — | 付费 | ❌ SPA 抓不到直链 |
| 站长素材 | 404 | — | — | ❌ 视频频道和搜索都是 404 |

### 图片

| 源 | 状态 | 授权 | 结论 |
|---|---|---|---|
| **花瓣** | 200，有 JSON API | 采集站，版权归原作者 | ⚠️ 仅参考 |
| **堆糖** | 200，有 JSON API | 采集站 | ⚠️ 仅参考 |
| **百度图片** | 200，有 JSON API | 搜索结果 | ⚠️ 仅参考 |
| 摄图网 | 200，但阿里云 WAF | 付费 | ❌ 接口返回 JS 挑战页 |
| 千图 / 包图 / 觅知 | 200，GBK/付费 | 付费 | ❌ 程序抓不到 |
| Unsplash | 401 | — | ❌ **产品本身没有视频**；Key 易失效 |

> **Unsplash 特别说明**：官方文档全文解析后 "video" 出现 0 次，`/search/videos` 返回 404（不是 401）。它是纯图片站。别浪费时间找它的视频接口。

---

## 6. 坑与解法（全是踩过的）

### 坑 1：Mixkit 对同一素材返回多个分辨率，全抓会重复

页面里同一个 id 会同时出现 `-1080`、`-720`、`-360`。脚本已按 `found.some(f => f.id === m[1])` 去重，**同一素材只下一次**。

### 坑 2：Mixkit 文件名是 `<id>-<res>.mp4`，不是 `<id>.mp4`

正确正则（**反斜杠不能丢**）：
```js
new RegExp('https://assets[.]mixkit[.]co/videos/([0-9]+)/\\1-([0-9]+)[.]mp4', 'g')
```
如果抓不到 mixkit，第一件事就是检查这个反向引用还在不在。

### 坑 3：Coverr 首页只给 360p

脚本已做升档：先试 `https://cdn.coverr.co/videos/<slug>/1080p.mp4`，200 就下 1080p，失败退回 360p。

### 坑 4：大文件会超时

脚本用**流式写入**（`for await` + `fh.write`）而非 `arrayBuffer()`，超时 10 分钟。不要改成 arrayBuffer，70MB 会撑爆内存且更容易超时。

### 坑 5：`process.exit()` 会截断输出

脚本用 `process.exitCode`，不是 `process.exit()`。后者在管道下会让 stdout 丢失。

### 坑 6：这个环境里 Bash 可能整体不可用

若 `ops_bash` 报 `EXECUTOR_UNAVAILABLE`（runtime 无法准备），改用 `run_code` 直接在本进程内
`import()` 脚本模块并注入 `process.argv` 的方式执行；或用 Python `subprocess` 以**固定参数数组**
调用本仓库脚本（不做字符串拼接命令）。任何情况下都不要把外部输入拼进命令行。

## 7. 授权红线（交付前必查）

| 来源 | 商用 | 怎么做 |
|---|---|---|
| **Coverr** | ✅ | 直接用，成片 credits 建议写来源 |
| **Mixkit Free** | ✅ | **看该素材的授权页**，标明 Free 才能用 |
| **Mixkit Restricted** | ⚠️ | 有使用场景限制，宣传片多为受限，**别用** |
| **花瓣/堆糖/百度** | ❌ | 只能参考。要用就换 Coverr 或 AI 生成 |
| **AI 生成** | ✅ | 但国内《AI生成合成内容标识办法》要求**显式标识** |

**Mixkit 授权核查方法**：下载前在页面找该素材的 license 标识；脚本清单里已标为"须逐条核对"，不要跳过。

---

## 8. 搜不到怎么办：转 AI 生成

**触发条件**：脚本退出码 1（一个都没拿到）、或抓到的素材风格完全不合适。

| 缺什么 | 用什么 | 前置条件 |
|---|---|---|
| 图片 | `workbuddy_draw_image` / `generate_image` | WorkBuddy 开 `imageToolEnabled`，或配好生图渠道 |
| 视频 | `workbuddy_draw_video` / `generate_video` | 同上，`videoToolEnabled` |
| 图生视频 | `generate_video_from_image` | 先有一张关键帧 |

**推荐做法：图生视频而不是纯文生视频。** 先用生图产出可控的构图，再让它动起来，比一句话描述要稳得多。

---

## 9. 与其他 skill 的衔接

```
stock-asset-hunt（本 skill）   找/补素材
        ↓
eac-promo-film                 剪成宣传片（需要精确控时长/图表动画时）
或 dsh-video-editor            对话式多轨剪辑
        ↓
dsh-ppt                        出 HTML + 可编辑 PPTX
```

**高价值技巧：抽帧反哺 PPT。** 成片定稿后，从视频里抽高质量帧当 PPT 配图，视频与 PPT 的视觉天然统一：

```bash
ffmpeg -i 成片.mp4 -vf "select=eq(n\\,150)" -frames:v 1 frames/shot-01.jpg
```

详见 `references/stock-workflow.md`。

---

## 10. 质量门禁（交付前逐条过）

- [ ] `manifest-*.json` 里每个素材都有 `license` 字段
- [ ] 要商用的素材，来源是 Coverr / Mixkit-Free / AI生成，**没有**花瓣堆糖百度
- [ ] 视频 `probed.width >= 1280`（低于此分辨率不适合 1080p 成片）
- [ ] AI 生成内容已登记，交付时会加标识
- [ ] 抽帧图与视频色彩一致（同一批素材，没有混入风格不符的外来图）

> AI生成
