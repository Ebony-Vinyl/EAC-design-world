---
name: eac-promo-film
description: 用确定性 HTML 逐帧渲染与 ffmpeg 帧级装配，制作政务/企业宣传片、展厅循环暖场片、系统/产品展示片。适用于帧级时长、数据动画、真实素材与图形卡混合、配音字幕配乐和多轮改稿。用户提到宣传片、汇报片、招商片、暖场片、B-roll、素材抓取、EAC 工作台、选模板或“做一条 N 秒视频”时使用。
license: MIT
description_cn: 确定性 HTML 逐帧渲染与 ffmpeg 帧级装配的视频制作流水线。
---

# 宣传片与循环暖场片制作流水线

每镜是确定性函数 `window.__seek(t)`：任意帧可重放，成片帧数严格等于目标，改稿只重做受影响部分。

链路：`（可选）模板选择 → 文案 → 配音实测 → 帧量化分镜 → 卡片/素材 → 逐帧渲染 → 帧级拼装 → 调色/混音/字幕 → 质检 → 交付`

## 〇、首次使用：环境初始化（强制先跑）

**触发条件**：本机尚未初始化，或 `scripts/bootstrap_env.py` 从未成功跑过。

**判定方式**（任一满足即视为未初始化）：
- 环境变量 `EAC_ROOT` 为空或指向的目录不存在；
- 工作台 `http://127.0.0.1:4173/` 无法访问且本机无 EAC 安装。

### 0.1 一键初始化

```powershell
# 默认装到 D:/_prodtools（非系统盘），全自动走国内镜像
python scripts/bootstrap_env.py

# 只检查不安装
python scripts/bootstrap_env.py --dry-run

# 指定其他非系统盘位置
python scripts/bootstrap_env.py --root E:/_prodtools

# 网络条件好、想用官方源
python scripts/bootstrap_env.py --no-mirror
```

脚本会自动完成：运行时检查 → Python 依赖 → Playwright + Chromium → EAC 克隆与依赖 → 写环境变量文件 → 自检。

### 0.1b 补齐模板资源（必做，否则 mg-styles-15 族全部渲染失败）

```powershell
python scripts/fetch_missing_assets.py
```

EAC 的 `vendor/mg-styles-15` **不含字体文件**（上游 README 明确：授权各异且中文字体很大，故不入库），
纹理在本地快照里也缺失。本脚本从上游仓库与 Google Fonts 补齐：

| 资源 | 来源 | 体积 |
|---|---|---|
| 纹理 grain/paper/dust/washi | 上游 mg-styles-15（CC0） | ~11 MB |
| Latin 字体 24 个 | Google Fonts（OFL） | ~10 MB |
| CJK 字体 Noto/ZCOOL/龙藏 | noto-cjk 等（OFL） | ~50 MB |
| Fusion Pixel 12px | GitHub Release | 5 MB |
| `land-50m.json` 地图 | 上游 demos/22-hud | 0.5 MB |

补完后约 **44 条 motion 模板可用**（原来只有 `od-*` 族）。仅 `22-hud` 与 `od-frame-flowchart-sticky` 仍需避开。

`--dry-run` 可先看缺什么；`--textures-only` / `--fonts-only` 可分开跑。

### 0.2 不落系统盘的约定

**所有重型资源默认装在 `D:/_prodtools`**，不写 `C:\Users\...` 或 `C:\Program Files`：

| 资源 | 位置 | 体积量级 |
|---|---|---|
| EAC 工作台 | `D:/_prodtools/eac-design-world` | ~1.1 GB（含 node_modules） |
| Playwright 包 | `D:/_prodtools/playwright` | ~50 MB |
| Chromium 浏览器 | `D:/_prodtools/ms-playwright` | ~400 MB |
| 环境变量文件 | `D:/_prodtools/env.ps1`、`env.sh` | — |

环境变量 `PLAYWRIGHT_BROWSERS_PATH` **必须**指向 `D:/_prodtools/ms-playwright`，
否则 `npx playwright install` 会默认写到 `C:\Users\<用户>\AppData\Local\ms-playwright`。

### 0.3 国内镜像（多路径，自动回退）

每类资源配置 2–4 条下载路径，主源失败自动切下一条：

| 用途 | 国内优先（默认） | 官方优先（`--mirror-set global`） |
|---|---|---|
| npm 包 | npmmirror → 华为云 | npmjs.org → npmmirror |
| PyPI | 清华 TUNA → 阿里云 → 中科大 | pypi.org → 清华 |
| Playwright 浏览器 | npmmirror `/-/binary/playwright` | playwright.azureedge.net → npmmirror |
| GitHub 克隆 | gh-proxy → ghfast | 直连 → gh-proxy → ghfast |
| 字体/纹理文件 | gh-proxy → ghfast → 直连 → jsDelivr | 直连 → gh-proxy → ghfast → jsDelivr |

```powershell
# 国内优先（默认，适合中国大陆网络）
python scripts/bootstrap_env.py

# 官方优先（有代理时更快）
python scripts/bootstrap_env.py --mirror-set global

# 完全不用镜像
python scripts/bootstrap_env.py --no-mirror

# 实测各镜像当前可用性
python scripts/mirrors.py --test
```

> **已实测剔除的失效地址**（2026-12-08）：`mirrors.cloud.tencent.com/npm/`（404）、
> `ghproxy.net`（不通）、`mirror.ghproxy.com`（不通）、`gitee.com/mirrors/fonts`（404）、
> `cdn.npmmirror.com/binaries/playwright`（404，须用 `/-/binary/playwright`）。
> 不把它们写进默认链，避免使用者卡在无效路径上。

字体授权与来源详见 `references/font-sources.md`。

### 0.4 初始化完成后

```powershell
# 加载环境变量（每次新终端都要执行一次）
. "D:/_prodtools/env.ps1"

# 启动工作台
cd "D:/_prodtools/eac-design-world"
node src/server.mjs
```

**工作台访问地址：`http://127.0.0.1:4173/`**

后续所有流程命令（第三节）都以该地址为前置条件；工作台未启动时先启动，不要跳过。

### 0.5 失败处理

- **Node 版本过低**：需 ≥ 22，用 `nvm install 22` 或官网更新。
- **ffmpeg 缺失**：不阻断初始化，但渲染会失败；装好后把 `bin/` 加入 `PATH`。
- **克隆失败**：`--no-mirror` 重试，或手动 `git clone` 后设 `EAC_ROOT` 指向该目录。
- **端口占用**：设 `EAC_PORT=4174` 后重启工作台，访问地址相应改为 `http://127.0.0.1:4174/`。

---

## 一、常驻规则与成本控制

0. **产物与工作区铁律（最高优先级）**
   - **技能目录只读**：`scripts/` `references/` `examples/` 是固化的方法论与工具，**永不写入产物**。
     不写视频、图片、素材、日志、缓存、临时帧、截图、工程文件。
   - **所有产物落用户指定工作区**：用户会说"在 D:/项目/xx 做"或用当前工作目录。
     未指定时先问一句"这次项目放在哪个目录"，不要默认落到技能目录或 C 盘。
   - **标准目录结构**（在工作区内创建）：
     ```
     <工作区>/
     ├── 工程/          ← 规格、分镜、cuts.json、设计推导
     │   ├── 图形/      ← 卡片、HTML
     │   └── 素材/      ← 下载的免版权素材
     ├── 镜头/          ← 帧序列与单镜 mp4
     ├── .temp/         ← 探针、预览、日志（可随时删）
     └── 输出/          ← 成片、字幕、交付物
     ```
   - **禁止**：把产物写到 `~/.dsh/skills/`、C 盘用户目录、系统临时目录。
   - **禁止**：把产物提交进技能仓库。仓库只存环境配置与方法层。
   - 脚本自带护栏：`fetch-assets.mjs` 检测到 `--out` 指向技能包会直接 `exit 2`。
     其他脚本同样遵守——若发现任何脚本把文件写到技能目录，视为缺陷需修。

1. **只常驻本文件**：`references/` 按文末索引单次按需读取，不在开场全量加载。
2. **本地机器检查优先**：帧数、时长、响度、几何和重叠先跑脚本；视觉模型只复核机器报障点与最终抽检。
3. **视觉检查合并**：初筛用 3×3、宽 960px 联络表；关键争议区域必须回到全分辨率帧目检，缩略图不能作最终通过依据。
4. **先预览后重渲**：改卡、改像素坐标或改 3D/DOM 关系，先出单帧或短时预览；预览后的继续条件在预备阶段约定，按约定只重渲受影响镜。
5. **后台任务可追踪**：使用运行环境规定的登记、轮询、归属核验和清理机制；同一渲染任务只启动一次，避免频繁轮询。
6. **预检一次完成**：
   `python scripts/preflight_check.py 成片.mp4 --expect 180 --fps 30 --band 30 [--cards 卡片目录]`
7. **临时文件隔离**：探针、预览脚本和日志放项目 `.temp/`，不得写入技能目录；不得用技能目录作后台任务工作目录。

## 二、预备阶段：集中问答（强制）

1. **提问前准备**
   - 只执行形成问题所必需的资料读取、工具自检、工作台探活和模板候选整理；不得创建项目、修改工程、下载素材或开始渲染。
   - 如需用户启动工作台或自选模板，把该事项纳入预备问答；选择页只能作为答题界面，不得夹带制作动作。
   - **模板候选整理要跨分类**：用 `node scripts/eac-workbench.mjs templates --kind motion` 拉取候选，按开场/中段/转场/收尾分组，每组至少 2 个不同细分类，供用户从中挑选；不要只给同一分类的模板。
2. **连续问完全部问题**
   - 首次提问前列出完整问题清单。优先一次多问；内容过多时可分几次连续提问，用户也可分几次连续回答。
   - **从第一次提问到最后一题答完，相邻问答之间不得调用其他工具或执行任何其他动作**，包括检索、读文件、启动页面、写文件、下载和渲染。不得采用“问模板→建项目→再问参数”的穿插流程。
   - 至少覆盖：题材/目标/观众、播放场景、模板与视觉偏好、时长/分辨率/帧率、是否循环、文案、配音、字幕、素材与 AI 使用口径、配乐来源、交付格式，以及预览后的继续条件。
   - 改稿还须一次问齐：全部修改点、目标版本、允许重渲范围、输出命名与交付方式；能提前确认的事项不得留到制作中再问。
3. **全部答完后统一执行**
   - 汇总答案并写入 `工程/规格.md`，再建项目、写文案、制作与渲染。
   - **写规格前补齐视觉推导与模板分工**（格式见 `references/design-resource-composition.md` 第四节）：参考的品牌案例与提炼逻辑、动效基调、本项目视觉变量、与历史项目的差异点、各环节模板 id 与改写要点。模板细分类 ≥3 个、历史差异点 ≥3 条，不满足则重新推导。
   - 后续不再询问可提前确认的事项；仅遇到前期无法预见且影响安全、正确性或范围的新情况，或运行环境强制要求确认时，才暂停并说明原因。
   - 旁白总长必须小于成片时长；超长优先删字，不靠加速硬塞。视频制作会话收尾给出 EAC 入口 `http://127.0.0.1:4173/`。

### 反同质化与资源复合

- 每片依据**题材、播放场景、展示内容、展示对象**重新推导设计，并记录到规格。
- **反同质化的对象是本机历史项目**：禁止跨项目复制**视觉体系、页面设计模板、叙事结构、分镜设计**。用户明确要求沿用历史设计时，登记其指示原话。
- 同一项目保持统一；不同项目不得只换文字套同一版式。调色、字体、节奏和构图均按本项目确定，不把历史项目参数当默认风格。
- **参考库必须充分利用**：`外部技能精简层/`（11 个来源、45 个技能单元、含 100+ 品牌 DESIGN.md）与 EAC 内置模板库都是**打破单一的手段**，不是可复制对象。按要求读取 `references/design-resource-composition.md` 做复合使用。
- **EAC 模板必须复合**：内置 motion 模板 247 条，标记可渲染 46 条。`mg-styles-15` 族（`01-`~`22-` 纯数字）默认因**上游故意不入库字体/纹理**而全部失败，**先跑 `python scripts/fetch_missing_assets.py` 补齐**（纹理 11MB CC0 + 字体 60MB OFL），补后约 44 条可用；仅 `22-hud`（上游路径 bug）与 `od-frame-flowchart-sticky`（超时）需避开。规则：**选模板前先 2 秒试渲染确认**，再从可用风格中选 ≥3 个、≥3 条复合。模板默认英文文案，中文项目必须改文案 + 加中文字体栈 + 下调字号行高（150px→110-120px）。自定义源码走 `/api/jobs` 的 `params.htmlPath`，路径相对 EAC 实例根目录，实例与目录必须一致。
- 技能目录只存方法论、通用纯函数和工具，不存项目卡片、工程样式、分镜、截图、素材或项目专属视觉资产。

## 三、标准流程命令

```powershell
node scripts/toolcheck.mjs --ensure
node scripts/eac-workbench.mjs status
node scripts/eac-workbench.mjs templates --kind motion --renderable
# 推荐不满意才使用：node scripts/eac-picker.mjs serve --token <令牌> --title "<片名>" --kind motion
node scripts/eac-workbench.mjs create --template <id> --title "<片名>" --fps 30
python scripts/tts.py
python scripts/plan_from_voice.py
python scripts/make_cuts.py
node scripts/layout_check.mjs --root "工程/图形" --at 0.9
node scripts/render_frames.js "c02.html" "镜头/s02.mp4" 16.94 30
python scripts/frames_to_mp4.py "镜头/s02-frames" "镜头/s02.mp4" 30
python scripts/assemble.py wiring.json
python scripts/rebuild.py silent
python scripts/rebuild.py mux
python scripts/make_docs.py
python scripts/preflight_check.py 成片.mp4 --expect 180 --fps 30 --band 30 --cards "工程/图形/cards"
```

## 四、制作规则

### 4.1 规格与帧量化

| 项目 | 线性片 | 循环暖场片 |
|---|---|---|
| 时长 | 按客户目标 | 可由实测旁白推导 |
| 片尾 | 可按设计结束 | 禁黑场，与片头连续衔接 |
| 配乐 | 可淡入淡出 | 必须无缝循环 |

- 顺序固定：**文案 → TTS → ffprobe 实测 → 排时间线 → 渲染**。间隔类需求有歧义，在预备集中问答中问清。
- `工程/cuts.json` 是时间线唯一真相源：每镜 `frames` 为整数，`end = start + frames/fps`，总帧数必须等于目标；拆镜后各段帧数精确相加。
- 循环片每镜时长可由 `LEAD + 实测配音 + TAIL` 推导，详见 `references/loop-and-music.md`。

### 4.2 素材

优先级：**用户真实素材 > 用户链接 > 本地库 > 免版权站/浏览器模式 > Canvas 建模 > AI 补位**。

- 默认真实素材；AI 仅用于用户授权、确实不存在或需脱敏的内容。视频需求不得用静态图缩放冒充，非实景标“示意”。
- 素材必须贴合地区、行业、场景与系统界面；地图和界面逐张核实地名，禁止张冠李戴。
- 免版权直下可用 `scripts/fetch-assets.mjs`；Pixabay、B站、抖音等动态页面按 `references/douyin-download.md` 的浏览器模式处理。
- 平台内检索避开“监控/偷拍/人流”等易触发低俗结果的敏感词，优先使用干净拍摄类型词或用户定向链接；不得读取、复制或导出登录凭据。
- 视频入库统一精确 30fps CFR；减速时先 `setpts` 再 `minterpolate`。处理时只读 `素材_原始`，输出到版本目录，先 `--measure-only` 定参，再批量生成。
- 功能演示、素材处理和来源登记分别按需读 `references/real-demo-scenarios.md`、`references/asset-pipeline.md`、`references/stock-asset-hunt.md`。

### 4.3 图形卡与目录

```javascript
window.__DUR = 6.5;
window.__FPS = 30;
window.__ready = false;
window.__seek = function(t){ /* 只由 t 决定画面 */ };
document.fonts.ready.then(() => { draw(0); window.__ready = true; });
```

- 禁止 `Date.now`、跨帧累加和不受 `__seek` 控制的 CSS animation；Canvas 必须设置真实 `width/height` 位图尺寸。
- 卡片放 `工程/图形/cNN.html`；素材以 `工程/assets/` 为源，并镜像到 `工程/图形/assets/`；卡片引用 `../assets/xxx`。改素材后同步镜像。
- 模块使用 `data-mod`、`data-p="0|1|2"`，装饰层标 `data-deco`。内容不得出框，模块不得互压；改文案、字号、间距或定位后必须重跑检查。
- 字号、碰撞箱、注意力分区、快入场和动画范式分别见 `references/card-patterns.md`、`references/layout-modules.md`；它们是检查起点，不是跨项目视觉模板。
- 缓动方向、入场原点、GPU 属性、群组错峰与版式节奏见 `references/motion-and-layout-craft.md`；引用外部设计技能时先按该文第四节过滤交互 UI 专有规则，不整段照搬其数值。
- 卡片不放成片字幕，保留无字幕画面母版。

### 4.4 渲染、拼装与字幕

- 每段渲后立即校验实际帧数，再抽帧检查；需要帧数不足时先查帧目录和日志，不盲目重复启动。
- 输出优先使用短 ASCII 路径；复杂 3D 可用 `scripts/rec_nosub.cjs`，浏览器统一由 Playwright 库管理。
- 按帧号 trim/concat；每段实帧不少于需求，总帧数严格等于目标。脚本：`scripts/assemble.py` 或 `scripts/rebuild.py silent`。
- **只在无字幕母版上烧一次字幕**。已烧字幕的成片不得再次补烧；需改画面时回到干净母版重建。
- 音轨对齐禁用 `-shortest`；使用 `apad + atrim=0:<画面时长>` 并以 `-frames:v` 锁定画面帧数。
- 无 libass 时用 PIL 透明 PNG + overlay，并执行 `scripts/check_subtitle_band.py`；详见 `references/windows-toolchain.md`。

- **背景视频短于镜头时必须循环**：素材常见仅 4.5–8s，镜头常 6–16s。渲染器里 `Math.min(v.duration-0.02, tt)` 会把画面钉在最后一帧；改为按素材时长取模，并把素材做成**正放+倒放**的首尾无缝往返版（`lp_` 前缀，长度翻倍）。详见 `references/loop-and-pacing.md`。
- **改任一镜时长要同步七处**：`cuts.json`（frames / start / end / total_frames）、卡片 `window.__DUR`、`voice_timeline.json`、字幕 cues、混音 `atrim`、成片 `-frames:v` 与 `-t`、预检 `--expect`。漏一处就音画错位。
- **静态截图铺满画面会判冻结**：加持续低幅度运动（扫光亮带按 `(t*0.42)%1` 下移、模拟光标按 sin 移动），不改变图片本身，不违反「禁止对图片推镜」。

### 4.5 配音、混音、配乐与调色

- 改台词必须重录对应配音并重新实测；字幕从实测配音和时间线推导，长句按标点拆分，不靠缩小字号塞入。
- 混音目标通常为 **-16 LUFS**、真峰值不高于 **-1.5 dBTP**；母版限幅和闪避参数见 `references/windows-toolchain.md` 与 `scripts/mix_master.py`。项目另有标准时以确认规格为准。
- 配乐使用真实曲目并登记来源与授权；循环片通过稳定段截取和等功率交叉做无缝环，禁止简单平铺。详见 `references/bgm-sourcing.md`、`references/loop-and-music.md`。
- 调色按本项目画面确定，不沿用历史滤镜链；需要 LUT 时使用 `scripts/bake_lut.py`，空间类滤镜不得误烘进 3D LUT。

## 五、质检（不可跳过）

先跑一次预检：

```bash
python scripts/preflight_check.py 成片.mp4 --expect 180 --fps 30 --band 30 --cards "工程/图形/cards"
```

再做三层验证：

1. **分段成片抽帧**：时码从 `cuts.json` 推导，避开入场前和硬切；检查内容贴切、文字、遮挡、空间和字幕语义。
2. **机器互补审计**：`scripts/layout_check.mjs` 查模块，`scripts/audit_overlaps.mjs` 查元素求交，`scripts/geom_audit.mjs` 查全元素文字重叠；任一工具通过都不代表全部通过。
   **这三个工具都有盲区，必须再加一层碰撞箱审计**：卡片背景框压住正文、SVG 连线穿过文字、多行 div 的第一行贴边、canvas 内部绘制，前三者都会被漏掉。
   直接跑 `scripts/collide_probe.mjs`（层叠感知精判），它就是这一层：
   `node scripts/collide_probe.mjs --root 工程/图形 --no-sub <无字幕镜>`
   **关键：朴素包围盒求交不可用**。实测 17 卡报 66 项、约 60 项假阳性（假阳性率 91%），只源于四个原因，必须全部排除：①注释层压在截图层上是设计意图，要比**有效 z-index**；②同源 SVG 内部形状与文字相交不是遮挡；③broll/veil/grain 等**背景层不构成遮挡**；④片头片尾**无字幕镜**不受字幕带约束。
   判定实现与参数说明见 `references/collision-audit.md` 第五至七节。
3. **几何实测**：用 `getBoundingClientRect` 或专用探针测量真实间隙；改字号、间距、定位、相机或视差后重测。普通模块相邻间隙以 ≥12px 为安全检查起点。

### 3D / Canvas / DOM 混合场景专项

- **先核合成关系**：DOM 被 WebGL 独立合成层遮挡时，明确同一画面的层级归属；必要时将 WebGL 每帧 blit 到普通 2D canvas，或把覆盖元素纳入同一渲染层。不要只调 CSS `z-index` 碰运气。
- **检查每帧状态重置**：场景部件若在 `onUpdate` 中重设 `visible/position`，普通隐藏开关会被覆盖；应增加创建期开关，并用渲染帧验证。
- **覆盖所有叠加层**：3D 前景、地面 decal、Canvas 字标、DOM 文案和后期字幕必须一起审计。世界坐标中可见不代表屏幕空间无遮挡。
- **覆盖运动全时段**：持续缩放、视差和相机会改变相对位置；至少检查开始、中段、结束及关键切点，运动复杂时增加采样密度，不能只验中间一帧或局部裁区。
- **构建真实几何**：复杂组的整体 `Box3` 可能包含背景等无关子物体，应选实际轮廓/占地和关键子物体；视差层投影使用正确的世界矩阵，文字按实际墨迹或逐字范围测量，斜线按线段距离而非轴对齐框判断。
- 探针放项目 `.temp/`。通用工具覆盖不了的 3D 几何关系，须做项目专用测量，但最终交付只保留通用经验，不把项目参数写回技能。

### 最终目检与播放源

- 联络表只用于初筛；标题、logo、关键文字、字幕带及机器报障点必须在**全分辨率成片帧**上复核，并覆盖片头、片尾和修改镜的多个时刻。
- 层级复核用眯眼测试：模糊细节后仍须按序辨出主元素、次元素与主要分组。机械扫描全部通过不能证明层级与节奏成立，主观判断也不能替代几何实测。
- 看片争议先核验实际播放文件的路径、哈希、进程和副本，再判断画面；不要凭旧标签页或旧副本重复返工。
- 更新桌面看片副本时使用新文件名，并校验与交付件哈希一致。
- 字幕专项检查：只烧一次、无越界、与配音区间一致、画面与旁白语义不串位。
- 循环片另查漂移、首末帧差、配乐重复、切换响度与黑场；使用 `scripts/qc_drift.py`，指标按项目规格确认。

## 六、迭代与交付

| 改动 | 最小重做范围 |
|---|---|
| 字幕文字/时间 | 重生成字幕，从干净母版重烧 |
| 卡片或版式 | 单帧预览 → 单镜重渲 → 重拼 → 从干净母版重烧 → 该镜三层复验 |
| 旁白 | 重录与实测 → 重排时间线 → 重混音 → 重建母版和字幕 |
| 素材 | 从原件重建 → 同步镜像 → 受影响镜重渲 → 重拼重烧 → 抽帧复核 |
| 镜头时长 | 重算 `cuts.json` → 重装配 → 重做受影响音轨/循环 |
| 配乐 | 重测与拼接 → 重混音 → 循环/响度复验 |

- 重渲前备份旧单镜；完成后逐镜核对帧数与 `cuts.json`，复用未变化的旁白、配乐或音轨母版。
- 每轮版本递增并保留回滚件；不得用未经审计的探针值直接批量改镜。
- 交付通常含成片 mp4（faststart）、字幕、分镜脚本、对话表、交付说明及项目约定的其他文件。
- 交付说明逐项对应客户意见，列出实测数据、素材来源与授权、遗留限制，不掩盖问题。
- 交付前确认：帧数与时长达标、母版干净、字幕只烧一次、语义一致、关键区全分辨率目检通过、交付路径正确。

## 七、故障速查

完整症状、根因与修复见 `references/pitfalls-full.md`，正文不重复维护长表。

| 症状 | 优先查看 |
|---|---|
| 帧数、截断、重复渲染、深路径 | 坑 1–2、24、30–33 |
| 配乐循环、响度、峰值 | 坑 9–10、25–26、34–35 |
| 字幕重复、脱节、烧录失败 | 坑 42–43、58–60 |
| 素材仍旧、目录 404、视频顿挫 | 坑 18–21、55–56、62 |
| 模块重叠、审计假阴性 | 坑 27、36–37、47–51、64 |
| Canvas/3D/DOM 遮挡与状态失效 | 坑 4、53、65–67 |
| 运镜后漏检、几何探针失真 | 坑 61、68–69 |
| 预览或看片仍是旧版 | 坑 21、70 |
| 模板与工作台异常 | 坑 28–29、52；另读 `references/eac-picker-guide.md` |
| Windows 编码与技能目录污染 | 坑 17、22–23、57、63 |

## 八、技能包维护自检

- 无 `__pycache__`、`.pyc`、日志、临时脚本、媒体、压缩包或项目产出物；Python 语法检查用内存 `compile()`，测试文件只进项目 `.temp/`。
- JS/Node 不直接创建子进程；浏览器由 Playwright 管理，ffmpeg/ffprobe 和帧合成归 Python。服务由用户手动启动，脚本只探活和打印地址。
- 示例路径使用 `C:/path/to/...` 等占位，不含真实用户名、客户名、内部系统清单或项目内情。
- 清理帧目录、下载输出等破坏性路径必须有代码护栏；不得把素材写进技能包。
- 检索文档保留敏感词与凭据红线；平台定向抓取临时脚本按需生成在项目 `.temp/`，不进技能包。
- 修改文档后核对相对路径、脚本名和参考索引；修改脚本后做语法与最小功能检查，不以文档更新代替验证。

## 九、按需索引

| 场景 | 读取 |
|---|---|
| **静音检测、节拍对齐、平台预设** | **`references/editing-enhancements.md`** |
| **固化规则、目录职责、更新流程** | **`references/package-integrity.md`** |
| **字体/纹理来源、授权、镜像清单** | **`references/font-sources.md`** |
| **设计推导、模板复合、参考库用法** | **`references/design-resource-composition.md`**（设计阶段必读） |
| **模板清单、渲染参数、实测记录** | **`references/eac-render-verification.md`** |
| 模板推荐、选择页、按模板出片 | `references/eac-picker-guide.md` |
| 开工参数与预设 | `references/brief-and-presets.md` |
| 素材真实性、处理、来源 | `references/authentic-assets.md`、`references/asset-pipeline.md`、`references/stock-asset-hunt.md`、`references/stock-sources.md`、`references/stock-workflow.md` |
| 浏览器素材模式与检索红线 | `references/douyin-download.md` |
| 功能演示与卡片动效 | `references/real-demo-scenarios.md`、`references/card-patterns.md` |
| 3D 建模 | `references/modeling.md` |
| **碰撞箱审计、层叠判定、假阳性排查** | **`references/collision-audit.md`**（含 `collide_probe.mjs` 用法） |
| 版式、裁切、水印 | `references/layout-modules.md`、`references/layout-and-assets.md` |
| 动效工艺与版式节奏 | `references/motion-and-layout-craft.md` |
| 字幕规范与 Windows 降级 | `references/subtitle-spec.md`、`references/windows-toolchain.md` |
| 循环片与配乐 | `references/loop-and-music.md`、`references/bgm-sourcing.md` |
| 故障详查 | `references/pitfalls-full.md` |

**脚本速查**：`toolcheck/make-launcher/eac-picker/eac-workbench`（开工）；`fetch-assets/prepare_assets`（素材）；`make_cuts/plan_from_voice`（时间线）；`render_frames/rec_nosub/frames_to_mp4`（渲染）；`assemble/rebuild`（装配）；`bake_lut`（调色）；`tts/build_subs/build_subs_cues/voice_fix/mix_voice/mix_master/bgm_seamless`（音字幕）；`preflight_check/qa/qc_drift/audit_overlaps/collide_probe/geom_audit/layout_check/check_subtitle_band`（质检）；`detect_silence`（剪停顿，`--speech-aware` 保住句内换气）；`detect_beats`（测 BPM 与卡点，`--snap` 吸附）；`platform_preset`（平台规格与安全区）。实际文件名与扩展名以 `scripts/` 目录为准。

`examples/` 仅含通用配置样例与无视觉样式的纯函数示例，不作为项目设计模板。
