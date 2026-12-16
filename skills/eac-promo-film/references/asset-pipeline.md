# 素材处理工作流：不可逆覆盖与试错陷阱

> 来自一次分支会话的真实教训：对同一批图反复裁切、补白、改 object-fit，
> 从 trim_v1.py 一路写到 trim_v6.py、strip_black_v3.py、fit_cover.py / fit_contain.py，
> 最后不得不写 restore_from_backup.py / check_bak.py 去找备份，甚至遇到「备份缺失」。
> **素材处理的成本几乎全部来自「没有只读原件 + 没有一次定参」**。

## 一、目录约定（必须先立，再动手）

```text
工程/
├── 素材/                 用户给的原件，只读，永不修改
├── 素材_raw/             从 docx/pptx/录屏抽取的原始帧，只读
├── vN/素材_原始/         进入渲染目录前的**工作副本**（可反复还原）
└── vN/素材/              最终给 HTML 引用的文件（可由脚本重建）
```

**铁律**：

1. 任何裁切/去边/补白/压缩脚本，**只能读 `素材_原始`，写 `vN/素材`**。
2. 绝不 `im.save(读进来的同一个路径)` —— 这正是 trim_v2→6 越改越糟的原因：
   第二版在第一版已经裁过的图上再裁，信息逐轮丢失，且无法回退。
3. 每版 `vN/素材` 都能用一条命令从 `素材_原始` 重建。
   脚本里第一条语句应当是 `shutil.copy2(原始, 目标)` 或显式从原始路径打开。

**交付前自检**：`hashlib.md5` 对比 `素材_原始` 与 `素材`，
并在日志里打印尺寸、md5、mtime（本项目 `chk_asset.py` 就是为查这个写的）。

## 二、一次定参，不要连写六个版本

常见失败链：

```text
trim(thr=246) -> 觉得还有白边 -> trim(thr=250) -> 又觉得切多了
-> pad_white(ar=1.55) -> 改成 ar=1.60 -> 又改 1.81
-> object-fit:contain -> 改 cover + object-position:top -> 又改回 contain
```

**正确做法：先量测，再决定，一次写死。**

```python
# 1) 打印每张图的尺寸、比例、上/中/下三带信息密度
a = np.asarray(im.convert("L"))
d = (a < thr).mean(axis=1)          # 逐行墨迹密度
print(尺寸, 比例, d[:H/3].mean(), d[H/3:2H/3].mean(), d[2H/3:].mean())
```

本项目实测发现：花卷截图的主内容带只占原图上部约 42%，
所以「按 2% 密度阈值定位内容行」比「bbox 居中裁」更靠谱。
阈值 `thr` / `minfrac` / `pad` 三个参数
**量完一次就写进脚本常量**，不要靠改脚本重跑来调。

## 三、白边 / 黑边要分开处理

| 素材 | 特征 | 方法 |
|---|---|---|
| PPT 渲染页 | 四周白边 | `trim_white`：`(a < thr).mean(axis=1) > minfrac` 找有效行列 |
| 手机录屏帧 | **上下黑边**（状态栏/播放器） | `strip_black`：逐行 `(a < 45).mean(axis=1) > 0.60`，从两端往里剥 |
| 带透明通道 | RGBA / P 模式 | 先 `flatten` 到白底再裁，否则 alpha 区被当成内容 |

黑边检测的 `minfrac` 要放到 0.6（本项目 strip_black_v3 的结论）：
太小会把界面里的深色标题栏误判为黑边一并剥掉。
剥完打印 `首行/末行均值` 确认两端确实是白的。

## 四、图框适配：别在 HTML 层反复改

分支会话在 `fit_cover.py`（object-fit:cover + object-position:top）
和 `fit_contain.py`（contain + 固定 1016×560 框居中）之间来回改，
还往 `__seek` 里注入 `FRH/FCX/FCY` 让框高随激活图变化。
这类改动**改的是已生成的 HTML**，下次重新 `gen_cards` 就全丢了。

**规则**：图框尺寸、object-fit、图片区坐标一律由**生成器**决定，
不要写后处理脚本去 patch HTML。确实需要按图自适应时，把参数
（各图高度数组、居中点）作为 spec 字段传进生成器模板。

```text
生成器参数化：
  IMG_BOX = (862, 104, 1016, 560)      # x,y,w,h
  OBJECT_FIT = "contain"               # 或 cover + position
  FR_H = 按各图比例算出的高度数组       # 传入 __seek
```

## 五、`contain` vs `cover` 的选择

| 场景 | 选择 | 理由 |
|---|---|---|
| 系统界面截图、表格、文档页 | `contain` | **一个字都不能裁**，宁可留白 |
| 已裁成目标比例的内容带 | `cover` | 铺满框，不浪费面积 |
| 竖版手机截图 | `contain` + 竖框 | 整幅保留 |

客户反馈"图片展示不全、主要内容被删"时，一律退回 `contain`。
本项目最终 `fit_contain.py` 也是回到 contain + 固定框居中。

## 六、预览与成片不同步

`chk_asset.py` 的动机是：改了素材，但预览图/成片还是旧的。

排查顺序：

1. 素材 md5 / mtime 是否真的变了
2. 浏览器静态服务是否缓存（预览服务器加 `Cache-Control: no-store`）
3. 卡片 mp4 是否重渲（只看 HTML 不会更新视频）
4. 时间线分段 mp4 是否重新切割（`chk_seg.py` 查 mtime）
5. 成片是否重新装配、重新混音

**每改一次素材，把 1→5 全链路走完再截图**，不要只重渲一张卡就下结论。

## 七、抽帧定位要用时码表

分支会话写了 chk8/chk9/chk10/chk11 四个脚本，每次改几个时间数字试位置，
原因是**没有从 render-plan 反推每镜时码**。

正确做法（本项目 `diag_tl.py` 的思路）：

```python
starts=[0]; cum=cards[0]["base"]+cards[0]["tail"]
for k in range(1,len(cards)):
    starts.append((cum-k*XF)/FPS); cum+=cards[k]["base"]+cards[k]["tail"]
for i,c in enumerate(cards):
    print(c["id"], "%.2fs"%starts[i], "dur %.2fs"%(c["base"]/FPS))
# 抽该镜中点：t = (starts[i]+starts[i+1])/2
```

一次打印全表，之后所有抽帧脚本都从这张表取时间，不再手调数字。

## 八、视频素材处理规范（政务片 v1–v4 实战沉淀）

**卡内视频是确定性渲染的**：`render_frames.js` 会把页内 `<video>` 整体 fetch 成 blob
（seekable 全长）再逐帧 `currentTime = t`——所以**素材文件的帧率/时长直接决定成片顺滑度**。

### 1. 帧率必须精确 30fps CFR（两大抖动根因）

| 症状 | 根因 | 处理 |
|---|---|---|
| 背景视频成片有顿挫感 | 源是 59.94fps（60000/1001），30fps 渲染逐帧 seek 取整抖动 | 重编码：`-vf "scale=1920:1080,fps=30"`（精确 CFR） |
| 减速视频卡顿 | `setpts=1.35*PTS` 减速后实际 22.2fps，播放帧重复 | **先减速后补帧**：`setpts=1.35*PTS,minterpolate=fps=30:mi_mode=mci:mc_mode=aobmc:vsbmc=1` |

**顺序铁律**：`minterpolate` 必须在 `setpts` **之后**（先减速再对减速后的时间流补帧）；
写反了输出仍是 22.2fps（本会话第一次就做反，重做才对）。小分辨率（≤720p）补帧可行，
4K 源先 `scale` 再补帧。

### 2. 背景视频段裁切

- **长度 = 镜头时长**（宁可 ±0.1s，渲染端会钳制在 duration-0.05 内）；
- 源视频先做**逐秒抽帧联络表**（1fps 抽帧拼表）分析结构：有几段硬切、哪段连续、
  人物何时出入画——**裁切段必须落在同一连续段内**（越过切换点会出现人物突变）；
- 竖版源按裁剪窗口 `crop=W:H:X:Y` 取 16:9 区域（先逐帧选好窗口位置）。

### 3. 帧率/时长实测三连（写进批处理，不靠人看）

```bash
ffprobe -v error -select_streams v -show_entries stream=avg_frame_rate,width,height \
  -show_entries format=duration -of csv=p=0 素材.mp4
```
背景/监控类素材入库前必测：`avg_frame_rate` 必须是 `30/1`、时长 ≥ 镜长 + 0.05s。

### 4. 实拍素材的"卡顿/冻结"三查

1. `freezedetect=n=0.003:d=0.5`（下载截断素材时长正常但画面冻结，文件大小整数 MB 是信号）；
2. 完整解码 `-f null -` 无 error；
3. 成片抽帧回看运动是否连续（减速+补帧后的段落重点看）。

## 九、相关脚本

- `scripts/prepare_assets.py` —— 只读原件、一次定参、可重建的素材处理模板
- `scripts/qc_drift.py` —— 成片侧质检（含静止区域比对）

> AI生成
