# 字幕规格

客户对字幕的要求最具体、最容易返工。这份文档是实战总结。

## 客户最常提的 5 个要求

| 要求 | 正确做法 | 错误做法 |
|---|---|---|
| "不要底色框" | ASS `BorderStyle=1`（仅描边） | 用 `BorderStyle=3`（不透明框） |
| "只能一行" | 不折行，超长句缩小字号 | 用 `\N` 硬折行 |
| "不要宋体" | 楷体/黑体 | 保留 `SimSun` 或衬线族 |
| "字太小" | ≥ 44px（1080p） | 32–36px |
| "被卡片文字挡了" | 卡片底部元素上移 | 只调字幕位置 |

## ASS 样式定义

```
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Nar,KaiTi,48,&H00FFFFFF,&H00FFFFFF,&H00000000,&H5A000000,0,0,0,0,100,100,2.2,0,1,3.4,2.4,2,120,120,64,1
```

关键字段：

| 字段 | 值 | 含义 |
|---|---|---|
| `Fontname` | `KaiTi` / `Microsoft YaHei` | 字体名（必须是系统真实存在的） |
| `Fontsize` | 44–48 | 1080p 下的字号 |
| `BorderStyle` | **`1`** | 1=仅描边，3=不透明框 |
| `Outline` | 3.0–3.4 | 描边宽度 |
| `Shadow` | 2.4–2.6 | 阴影 |
| `Alignment` | `2` | 底部居中 |
| `MarginV` | 60–76 | 距底部像素 |
| `MarginL/R` | 120 | 左右留白 |

## 验证字体是否真的生效

ASS 里写了字体名但系统没有，libass 会**静默回退**到别的字体，不报错。
必须用 `fontselect` 日志确认：

```bash
ffmpeg -hide_banner -f lavfi -i color=c=black:s=1200x200:d=1 \
  -vf "ass=test.ass" -frames:v 1 -y out.png 2>&1 | grep fontselect
```

正确输出：

```
fontselect: (KaiTi, 400, 0) -> KaiTi, 0, KaiTi
```

如果箭头右边不是你以为的字体，就是回退发生了。

**Windows 常见中文字体名**：

| 显示名 | ASS 里的名字 | 文件 |
|---|---|---|
| 微软雅黑 | `Microsoft YaHei` | msyh.ttc |
| 楷体 | `KaiTi` | simkai.ttf |
| 黑体 | `SimHei` | simhei.ttf |
| 等线 | `DengXian` | Deng.ttf |
| 思源黑体 | `Noto Sans SC` | NotoSansSC-VF.ttf |
| 宋体 | `SimSun` | simsun.ttc |

**注意**：`Noto Serif SC` / `Source Han Serif SC` 是衬线（宋体类），不要用在中文字幕上，
笔画太细会糊。

## 单行与自适应字号

中文 44px 在 1920 宽、左右各 120 边距下，一行约容纳 **38 字**。

```python
MAX_CHARS = 38
BASE_SIZE = 44

for cue in cues:
    text = cue['text'].replace('\n', ' ').strip()   # 去掉所有换行
    n = len(text)
    if n <= MAX_CHARS:
        line = text
    else:
        fs = max(30, int(BASE_SIZE * MAX_CHARS / n))  # 按比例缩小，兜底 30px
        line = '{\\fs%d}%s' % (fs, text)
```

**转义陷阱**：Python 里 `"\fs36"` 的 `\f` 会被解释成换页符！
必须写 `"{" + chr(92) + "fs36}"` 或 `r"{\fs36}"`。

## 时间码格式

ASS 用 `H:MM:SS.cc`（厘秒，两位小数）：

```python
def ass_time(sec):
    h = int(sec // 3600)
    m = int((sec % 3600) // 60)
    s = sec % 60
    return "%d:%02d:%05.2f" % (h, m, s)
```

SRT 用 `HH:MM:SS,mmm`（毫秒，逗号）：

```python
def srt_time(sec):
    h = int(sec // 3600); m = int((sec % 3600) // 60)
    s = int(sec % 60); ms = int((sec % 1) * 1000)
    return "%02d:%02d:%02d,%03d" % (h, m, s, ms)
```

## 字幕与卡片底部元素的冲突

这是最高频的返工原因。

**安全区规则**：字幕占底部 `MarginV` 到 `MarginV + Fontsize ≈ 64 ~ 130px`。
所有卡片底部元素（`#foot`、`#src`、`#stats`、`#anote`、`#tl`）的 `bottom` 必须 **≥ 150px**。

批量修正脚本：

```python
import re, glob

SAFE = 168
for path in glob.glob('工程/图形/*.html'):
    s = open(path, encoding='utf-8').read()
    # 把 #foot / #src 等的 bottom 抬到安全线以上
    s = re.sub(r'(#foot\{[^}]*?)bottom:\s*(\d+)px',
               lambda m: m.group(1) + 'bottom:%dpx' % max(SAFE, int(m.group(2))), s)
    open(path, 'w', encoding='utf-8').write(s)
```

## 交付格式

同时给三种：

| 格式 | 用途 |
|---|---|
| `.ass` | 烧录用（精确控制样式） |
| `.srt` | 给客户改文字（纯文本，任何软件能开） |
| 剪映草稿内嵌字幕 | 直接继续剪 |

**客户要"方便修改的字幕文件"时给 SRT**，但要在回复里说清楚：
改 SRT 只影响字幕，**不影响配音**。改配音文案要走 TTS 重录流程。

## 片尾署名

CC BY 授权的音乐**必须署名**。典型格式：

```
音乐：Kevin MacLeod (incompetech.com)，CC BY 4.0
素材：Coverr / Mixkit 免版税片段
航拍：作者A / 作者B（抖音）
旁白：Microsoft Yunjian 神经网络语音
```

用 `Style: Credit` 单独定义小字号（16px），放在最后 3–6 秒。
