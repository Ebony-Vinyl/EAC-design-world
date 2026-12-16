# 剪辑增强能力

> 本文件记录从 **kajisho5/ffmpeg-skill**（MIT）借鉴并本地化的三项能力。
> 三者都是**独立算法**，不引入外部依赖，不与现有流水线冲突。

来源：https://github.com/kajisho5/ffmpeg-skill
授权：MIT License © 2026 kajisho5

---

## 一、为什么只引入这三项

对照 ffmpeg-skill 的 48 个脚本与本技能的 34 个，逐项核查后确认：

| 类别 | 结论 |
|---|---|
| 已有且可用 | 响度标准化、限幅、质检、字幕、调色、配乐循环、帧合成、版式检查、TTS |
| **真缺口** | **静音检测、节拍对齐、平台预设** |
| 它的其他能力 | sync/stabilize/denoise/deinterlace/redact/proxy/sphere/straighten 等，宣传片场景用不上 |

只引入这三项，不引入它的工具框架与渲染架构（本技能的 `__seek` 逐帧渲染是它没有的）。

---

## 二、`platform_preset.py` —— 平台交付预设

### 解决什么问题

竖屏平台的 UI 会遮挡画面边缘。**「所有检查通过但字幕压在描述栏下面」**是它的原始设计动机：
此前同一交付目标被三个工具各描述一次，数据不一致。

### 内置平台

| 平台 | 画幅 | 帧率 | 响度 |
|---|---|---|---|
| `tiktok` | 1080×1920 | 30 | -14 LUFS |
| `reels` | 1080×1920 | 30 | -14 LUFS |
| `shorts` | 1080×1920 | 30 | -14 LUFS |
| `youtube` | 1920×1080 | 不限 | -14 LUFS |
| `bilibili` | 1920×1080 | 30 | -16 LUFS |
| `wechat` | 1080×1920 | 30 | -16 LUFS |
| `x` | 1280×720 | 30 | -14 LUFS |
| `presentation` | 1920×1080 | 30 | -16 LUFS |

> `bilibili` / `wechat` / `presentation` 是本技能新增的本地化平台；
> 其余取自 ffmpeg-skill 的实测数据。

### 安全区（原样保留，未重新估算）

| 平台 | 顶 | 底 | 左 | 右 |
|---|---|---|---|---|
| tiktok | 12.5% | 22% | 6% | 17% |
| reels | 13% | 22% | 6% | 17% |
| shorts | 15% | 22% | 5% | 15% |
| wechat | 10% | 18% | 5% | 12% |
| 横屏类 | 5% | 5% | 5% | 5% |

这些数值是按 1080×1920 实测得出的，**不要凭感觉改小**。
字幕、logo、关键信息放安全区内：

```bash
python scripts/platform_preset.py tiktok --safe-px
# x=65 y=240 w=832 h=1258
```

### 上传上限是参考值不是硬要求

平台会调整限制，超限只报 WARN 不判 FAIL。编码参数（编码器/宽高比/帧率/响度）是硬要求。

```bash
python scripts/platform_preset.py tiktok                    # 看参数
python scripts/platform_preset.py --check 成片.mp4 --against tiktok   # 合规检查
python scripts/platform_preset.py --check 成片.mp4 --against reels --json
```

---

## 三、`detect_silence.py` —— 静音检测与停顿剪除

### 基本用法

```bash
# 只看有哪些停顿，不改文件
python scripts/detect_silence.py 配音.wav

# 导出保留区间给剪辑用
python scripts/detect_silence.py 配音.wav --keep-ranges keep.json

# 直接剪除
python scripts/detect_silence.py 配音.wav --apply 剪后.wav
```

### `--speech-aware`：区分句间停顿与句中换气

这是最值得引入的部分。普通检测会把句子内部的换气当成停顿切掉，
听感上变成「一口气不喘」的机械朗读。

**实测门限关系（这是关键）**：

对一段 2% 音量的换气信号：

| 门限 | 判定 | 是否正确 |
|---|---|---|
| -35 dB | 静音 | ❌ 错 |
| -45 dB | 静音 | ❌ 错 |
| **-55 dB** | **有声音** | ✅ 对 |

所以「更敏感」的默认幅度是 **20 dB**（-35 → -55），而不是直觉上的 10 dB。

```bash
python scripts/detect_silence.py 配音.wav --speech-aware
```

判据：用更敏感门限重测候选间隙，若内部仍 >80% 是静音 → 真停顿（切）；
否则 → 句中换气（保留）。

### 实测验证

| 测试音频 | 普通模式 | speech-aware |
|---|---|---|
| 3 段语音 + 2 处纯静音（8.2s）| 切 2 处，-2.20s | 一致 |
| 含 2% 音量换气段（7.0s）| 切 2 处（含换气，**误切**）| **保住换气，只切纯静音** |

### ⚠️ 剪除会改变时间轴

配音若已对齐分镜，剪除后**必须重排 `cuts.json`**，否则音画不同步。
这是它唯一的破坏性操作。

---

## 四、`detect_beats.py` —— 节拍检测与卡点对齐

### 算法

```
1. onset 强度 = log 包络一阶差分的半波整流
2. onset = ±1s 窗口内超 median + 1.5*MAD 的局部极大，60ms 不应期
3. tempo = 自相关最佳 lag，检查半/倍频并用对齐度消歧
4. phase = 使网格捕获最多 onset 的偏移，再用 interval/8 内 onset 最小二乘精修
5. beats = phase + n*interval 铺满全长
6. confidence = 0.5*clip((z-2)/4,0,1) + 0.5*(贴近网格的 onset 占比)
```

### 步长必须用真实值

22050Hz 下每块 220 采样实际是 **9.977ms** 不是 10ms。按 10ms 计时会让 30 秒曲子
累计偏移 **68ms**，表现为「卡点总差几十毫秒」。脚本用 `block/rate` 计算真实步长。

### 用法

```bash
# 测节拍
python scripts/detect_beats.py 配乐.wav

# 导出节拍表
python scripts/detect_beats.py 配乐.wav --out beats.json

# 把切点吸附到节拍
python scripts/detect_beats.py 配乐.wav --snap 3.2,7.85,12.1

# 生成卡点序列（副歌每拍一切，主歌每 4 拍）
python scripts/detect_beats.py 配乐.wav --grid 40-75 --every 1
```

### 实测精度

| 测试音频 | 实际 BPM | 测得 | 置信度 |
|---|---|---|---|
| click120.wav | 120 | **120.01** | 1.0 |
| click90.wav | 90 | **89.99** | 1.0 |
| click2.wav | 120 | **120.03** | 1.0 |

onset 与网格偏差 < 3ms。

### 置信度低于 0.3 不要用来切

节拍是**测量结果不是指令**。低置信度时网格仍会输出，但标明 `usable: false`。
不要用低置信度网格驱动物理切点——会把没音乐的地方也切出节奏。

### 卡点编排建议

| 段落 | 切点密度 |
|---|---|
| 主歌 | 每 2–4 拍 |
| 副歌 | 每 1 拍 |
| 加速片段 | 可用同源多段 speed 递增（0.5→1→2→4） |

---

## 五、与其他脚本的配合

```
detect_silence.py  → keep.json  → make_cuts.py 重排 → assemble.py
detect_beats.py    → beats.json → 剪辑点吸附      → cut 操作
platform_preset.py → 参数/安全区 → build_subs / 导出设置
```

### 典型流程：配音剪停顿后重排

```bash
# 1. 检测并剪除停顿
python scripts/detect_silence.py 工程/配音.wav --speech-aware \
       --keep-ranges 工程/keep.json --apply 工程/配音_剪后.wav

# 2. 用剪后配音重排时间线
python scripts/plan_from_voice.py 工程/配音_剪后.wav 工程/voiceover.json
python scripts/make_cuts.py 工程/specs.json 工程/cuts.json

# 3. 后续照常
```

### 典型流程：配乐卡点

```bash
# 1. 测节拍
python scripts/detect_beats.py 工程/配乐.mp3 --out 工程/beats.json

# 2. 取副歌段每拍切点
python scripts/detect_beats.py 工程/配乐.mp3 --grid 40-75 --every 1 --json \
  | python -c "import json,sys;print(','.join(str(x) for x in json.load(sys.stdin)['grid_selection']))"

# 3. 用作 cut 的切点
```

---

## 六、注意与限制

1. **剪静音会改时间轴** —— 已对齐分镜的工程必须重排
2. **节拍检测对无鼓点音乐不准** —— 纯人声、绵长的弦乐可能测不出稳定网格，属正常
3. **安全区数值不可随意改小** —— 按平台实测得出，改小会让内容被 UI 遮挡
4. **上传上限会变** —— 文档里的日期是表最后决定日，不是每个数字的读取日
5. **不认识新平台** —— 加平台只需在 `PLATFORMS` 加一行

---

## 七、未引入的部分（有意为之）

| 能力 | 不引入的原因 |
|---|---|
| `sync.py` 多机位同步 | 宣传片无多机实拍 |
| `stabilize.py` 防抖 | 图形渲染无抖动 |
| `proxy.py` 代理 | 逐帧渲染不走代理路径 |
| `_contract.py` 契约层 | 架构级改动，应单独评估 |
| `scenes.py` 场景切分 | 本技能是生成画面，不切现成素材 |
