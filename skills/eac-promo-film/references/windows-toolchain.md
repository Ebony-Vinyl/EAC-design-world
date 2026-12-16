# Windows 工具链实战：PowerShell 5.1 / ffmpeg 能力降级 / 音频链 / 包围盒审计

适用场景：Windows + PowerShell 5.1 + 自编译 ffmpeg（可能缺 libass）+ Python（numpy/PIL）的本地宣传片生产环境。以下每条都是实际踩过并验证过的。

---

## 一、PowerShell 5.1 六条铁律

| 症状 | 根因 | 做法 |
|---|---|---|
| `node: Cannot find module '...\噺建文件夹\...'`、中文路径变乱码 | `.ps1` 无 BOM，PS 5.1 按 GBK 读脚本，中文路径被拆坏 | 脚本必须 **UTF-8 带 BOM**：用 Python `io.open(p,'w',encoding='utf-8-sig')` 写，或编辑器"另存为 UTF-8 with BOM" |
| 内联命令里 `$env:XXX` / `$LASTEXITCODE` 不生效 | 外层 shell 先做了变量插值 | 逻辑写进脚本文件（`.ps1` 带 BOM）后以 `-File` 方式执行，不要长串内联命令串 |
| `Cannot overwrite variable PID` | `$pid` 是只读自动变量 | 改用 `$jobPid` / `$procId` |
| 明明成功却判成失败 | `-match` 默认**大小写不敏感**，日志里 `Failed to load resource`（404 降级噪音）会命中 `FAIL` | 失败标记用 `-cmatch`，或换成独特大写串（`RENDER-FAIL`），别用裸 `FAIL` |
| `taskkill` 后进程仍在 | 没杀进程树 | `taskkill /PID <pid> /T /F`，等 3 秒再复查 |
| 下载大文件看不到进度、`Range` 头被拒 | `Invoke-WebRequest` 先整包缓冲再落盘，且不允许直接设 `Range` | 大文件用 Python `urllib` 流式写 `.part`、或 `curl.exe -C -` 断点续传 |

**补充**：`Get-Content` 默认按 ANSI（GBK）读，UTF-8 中文文件会显示成乱码——这是**读取侧**问题，不代表文件坏了。核对内容用 Python `io.open(..., encoding='utf-8')`，不要在 PS 控制台里下结论。

---

## 二、ffmpeg 能力探测与字幕降级

**先探测再写命令**，不要假设滤镜存在：

```bash
ffmpeg -hide_banner -filters | findstr /i "ass subtitles drawtext overlay"
ffmpeg -hide_banner -version   # 看 configuration 是否 --enable-libass
```

### 缺 libass 时的字幕方案（实测可用）

`ass=` / `subtitles=` / `drawtext=` 都会报 `No such filter`。改用 **PIL 渲染透明字幕 PNG + overlay 链**：

1. 每条字幕渲染成 1920×1080 透明 PNG：
   - 楷体 `C:\Windows\Fonts\simkai.ttf`，字号与 ASS 规格一致（如 46px）
   - `stroke_width=3` 黑描边 + 向下 2px 半透明阴影
   - 锚点 `anchor="mb"`，底边距 = ASS 的 `MarginV`（如 30px）
   - 超宽自动等比缩字号（保底 34px）
2. 一次编码叠加全部字幕（`enable` 为假时滤镜被 timeline 禁用，不额外耗时）：

```text
[0:v][1:v]overlay=0:0:eof_action=repeat:enable='between(t,5.600,10.100)'[v1];
[v1][2:v]overlay=0:0:eof_action=repeat:enable='between(t,10.100,14.600)'[v2]; ...
```

3. 27 条链 + 1080p/3600 帧，一次 x264 编码约 10 分钟，可接受。

### 字幕带像素核验（必做）

烧录后不能只看截图"大概没压住"，要按像素量：

```bash
python scripts/check_subtitle_band.py 成片.mp4 34 --footer 96 --bar 78
```

判定：字形最下行距底应落在 `0 ~ (进度条底 - 2)px` 区间，与进度条间隙 ≥ 4px。

**版式换算**：`MarginV=30 + 字号 46` → 字形占距底 30–76px；页脚在 96px、进度条 78px 时必须用 30 而不是 68，否则字幕会压住页脚文字。

---

## 三、音频链四个必踩的坑

1. **`amix` 被最短轨截断** → 末尾静音、片尾无配乐。
   修复：`amix=...,apad=whole_dur=<总时长>,atrim=0:<总时长>`。旁白轨也要先补到总时长，否则 sidechain 也会被截断。
2. **`alimiter` 默认 `level=true`（自动电平）** 会把输出拉回满刻度：设 `limit=0.841` 却得到 −0.5 dBFS。
   修复：`alimiter=limit=0.84:attack=5:release=90:level=0`；或干脆走静态增益迭代。
3. **AAC 编码真峰值过冲约 0.3 dB**：WAV 母版 −1.62 dBTP，成片 AAC 变 −1.3 dBTP。
   修复：母版限幅目标预留到 **−2.2 dBFS**，成片才能稳在 −1.5 dBTP 以内。
4. **`loudnorm` 单遍会漂 0.5–1 LU**（尤其线性模式受真峰值约束时）。
   修复：静态增益 + 限幅迭代——测当前 I，`g += (target - I)`，每次从 premix 重新生成，2–3 轮收敛（|误差| ≤ 0.15 LU 停）。

**验收口径**：整体 −16 LUFS（±0.2）、真峰值 ≤ −1.5 dBTP、用 `ebur128` 复测成片而不是只测中间文件。

---

## 四、包围盒重叠审计（联络表看不出的 20–30px 遮挡）

联络表缩略图（400px 宽）只能看构图；实测 **24px 的遮挡在缩略图上完全不可见**，抽帧又容易抽在动画未完成的时刻。

做法：Playwright 打开卡片 → `__seek(t)` → 收集 `#content` 下所有可见元素的 `getBoundingClientRect()` → 两两求交，交集 > 4px 即报告。

必须过滤两类伪重叠：
- **全屏装饰层**（`inset:0` 的网格/渐变/星空）：面积 > 90% 画面的一律跳过
- **父子容器**（父元素天然包含子元素）：互为包含关系的对跳过

```bash
node scripts/audit_overlaps.mjs --root "工程/图形" --at 0.9
```

修完后**两次复验**：母版抽帧一次 + 成片（含字幕）抽帧一次。

---

## 五、并行渲染提速

- 8 逻辑核可并行 **2–3 个** `render_frames.js` 进程（一卡一进程），实测总吞吐接近线性。
- 单进程约 1 帧/秒（1080p PNG 截图 + x264），350 帧的卡约 6 分钟。
- 每个后台任务记录 `job_id / pid / log`，轮询日志判断完成；注意上面的 `-match` 大小写坑。
- 渲染前先 `ffmpeg -filters` 确认 x264 可用；`-crf 16~18` 对图形卡足够。

---

## 六、本机环境备忘（实测）

- Edge：`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`
- playwright：`NODE_PATH` 指向 `eac-design-world\node_modules` 即可 `require('playwright')`
- ffmpeg 7.1：**无 libass**（`--disable-*` 自编译），有 libx264、overlay、ebur128、blackdetect、freezedetect
- Python：numpy / PIL 可用，**scipy 不可用**（混响的 comb/allpass 用 numpy 分块递推实现，块长=延迟，结果与 `lfilter` 等价）
- 中文控制台：脚本开头 `sys.stdout.reconfigure(encoding='utf-8', errors='replace')`，否则 print 中文报 GBK 编码错

---

## 七、烧录与启动器补充（政务片 v1–v4 实测）

### 1. 桌面 bat 启动器：必须 GBK 编码 + CRLF 换行

中文 Windows 的 cmd 按 GBK（代码页 936）解析 bat。UTF-8 无 BOM 的 bat 里，
中文字符串残留的"半个汉字"前导字节会**吞掉下一行开头的 ASCII 字符**
（典型症状：`'wershell' is not recognized`——powershell 的 po 被吞；双击闪退）。
生成器产出的 bat 默认 UTF-8+LF，**必须重存为 GBK+CRLF**：

```python
open(p, 'wb').write(gbk_encode('\r\n'.join(lines) + '\r\n'))  # encoding='gbk'
```
（ps1 是反向规则：UTF-8 **带 BOM**，见第一节。两类文件编码要求相反，别搞混。）

### 2. ass 滤镜文件名必须是 ASCII

`-vf "ass=字幕.ass"` 在部分环境下报 `No option name near '字幕.ass'`——
中文名进滤镜参数会解析失败。烧录前把 ass **复制成 ASCII 名**（如 `subs.ass`）再引用。

### 3. AIGC 水印污染机器可读脚本（平台钩子）

平台会给智能体落盘的文件追加 AI 水印行（如文件尾多出 `AI生成`）。
**ffmpeg 的 `-filter_complex_script` 读到水印会直接解析失败**（Trailing garbage after a filter）。
防御：烧录脚本读入滤镜链文件后**内存清洗**（剔除水印行/空行）再写临时干净文件使用，
不要原样传给 ffmpeg。

### 4. overlay 字幕链的输入编号

`-i 母版 -i 音轨 -i 字幕1.png -i 字幕2.png …` 的滤镜链里，**输入 0=母版、1=音轨**，
PNG 从 **[2:v]** 起编号（第一次写成 [1:v] 会报 matches no streams——1 是音频文件）。

### 5. 大图缓推与内容审计冲突

实拍大截图做 Ken Burns 缓推（scale>1）时，img 的 bbox 超出容器被判"内容溢出"FAIL。
处理：**大面积展示图/截图 img 标 `data-deco`**（装饰审计跳过），文字类模块照常审计——
既保住动效又不误报。

## 八、相关脚本

- `scripts/audit_overlaps.mjs` —— 批量包围盒重叠扫描（本文件第四节）
- `scripts/check_subtitle_band.py` —— 字幕带像素核验（本文件第二节）
- `scripts/qa.py` —— 时长/黑场/响度机器质检
- `scripts/render_frames.js` —— 逐帧渲染器（自带静态服务与视频 seek 同步）

> **模块类型提醒**：`eac-design-world/package.json` 声明了 `"type": "module"`，
> 该目录下的 `.js` 会被当作 ESM（`require` 直接报错）。新脚本一律用 `.mjs`（如 `fetch-assets.mjs`、
> `audit_overlaps.mjs`）；`render_frames.js` 是 CommonJS，从工作区/TeleAgent 副本运行没问题，
> 若要在插件目录内直接跑，先复制到无 `"type":"module"` 的目录再执行。

> AI生成
