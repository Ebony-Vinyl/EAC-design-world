# 阶段零详述：模板选择（推荐优先）与选择页全流程

> SKILL.md 正文保留判定要点与纪律；需要推荐依据、弹窗异常、模板可渲染性、项目创建细节时读本文。
> 查库和候选整理必须在首次提问前完成；模板选择与其他预备问题集中提出。可以分几次连续问答，但从第一次提问到最后一题答完，问答之间不得调用其他工具或执行任何其他动作。
> 流程分两条路：**0.0 推荐优先（默认）**；0.1 选择页仅在用户不满意推荐时作兑底。

### 0.0 推荐优先（默认路径，2026-11-25 用户需求）

选模板默认**不让用户直接进选择界面**：AI 先根据项目实际情况与客户对象，
在会话里推荐几个候选，用户不满意才把选择页地址交给用户自选。

**步骤**：

1. **首次提问前查模板库**：

```bash
node scripts/eac-workbench.mjs templates --kind motion --renderable [--keyword <题材词>] [--limit 30]
#    --renderable 只列可渲染的；--keyword 按名称关键词筛（政务/城市/科技/生态/低空…）
#    需要 id/名称/分类/时长/entry 等字段时加 --json
```

2. **推荐筛选依据**（至少满足三条中的两条）：
   - **题材贴合**：模板名称/分类与项目主题匹配；**优先查 0.4 关键词直配表**（按片型/段落给出实测存在的推荐 id 与理由）；
   - **片型适配**：线性招商片选叙事推进型；循环暖场片选构图稳定型（防大屏漂移，坑 11）；时长/结构
     与目标片长同量级；
   - **客户对象**：政府汇报偏庄重（蓝金/红金、低饱和）；企业招商偏现代锐利；展厅观众偏视觉冲击、
     大字号低密度；
   - **可渲染硬判据**：`entry` 存在且 `renderable !== false`（只有 `preview` 的最多当参考，不入推荐）。

3. **将 2–3 个候选与其他预备问题一起提出**，逐个附一句推荐理由（结合上面依据）。可以分几次连续提问和回答，但相邻问答之间不得执行其他工具或制作动作。
   示例话术：

```text
根据本项目（政务低空经济、面向政府领导汇报、180 秒线性片），推荐 3 个模板：
1. 等距城市（03-isometric）：等距 3D 城市与政务蓝金调性最贴合，适合汇报场景；
2. <模板名>（<id>）：<一句题材/片型/客户对象贴合理由>；
3. <模板名>（<id>）：<一句题材/片型/客户对象贴合理由>。
请选择一个，或告诉我调整方向；想自己看全部模板也可以，我给您选择页地址。
```

4. **用户不满意推荐**：先继续问完全部其他预备问题；随后选择页仅作为最后一个答题界面，不创建项目、不修改工程、不渲染。
   用户点了推荐中的某一个，也须等全部预备问题答完后才 `create`，不走选择页。

> 省积分提示：推荐路径零视觉调用、零页面服务，优先走；选择页是兑底而非默认。

### 0.1 选择页流程（推荐不满意时的兑底）

仅在全部其他预备问题答完后使用；选择页只承担模板作答，不执行其他制作动作。

```bash
# 1) 起"只含模板选择"的本地页面（内嵌 EAC 模板画廊，无其他工作台内容）
#    仅在用户对 0.0 推荐不满意时才走本节；起页后把打印的地址交给用户
node scripts/eac-picker.mjs serve --token <本次令牌> --title "低空政务宣传片" --kind motion
#    命令会打印选择页地址（合规模式：不自动拉起浏览器）；请用户把地址粘贴到浏览器打开。
#    --open 参数保留仅为命令兼容，行为同打印地址提示；也可稍后单独
#    node scripts/eac-picker.mjs open --port 4181   （仅打印地址）

# 2) 等用户点选并点「提交」（提交后自动交回落盘并自动关闭页面）
node scripts/eac-picker.mjs wait --token <本次令牌> --timeout-min 10
#    返回形如：03-isometric<TAB>等距城市
```

拿到 `templateId` / `templateName` 后，**先在会话里展示**：

```text
已选择视觉模板：等距城市（03-isometric），全部预备问题已确认，开始制作。
```

然后才建项目、进入制作（见 0.5～0.7 与阶段一～九）。

`serve` 后台服务默认跑在 `127.0.0.1:4181`，选择结果写在
`skill/.temp/eac-picker-<令牌>.json`。`--token` 是弹窗与取回结果之间的唯一关联，
每次开工生成一个随机令牌，不要复用。

### 0.2 这个页面里到底有什么

`eac-picker.mjs serve` 起一个极小的本地页，**整页只有一个 iframe**，内嵌
`http://127.0.0.1:4173/?view=templates&mode=edit&kind=motion`——即 EAC 的模板画廊视图。
页面上只有：顶部标题 + 项目名、中间模板画廊（缩略图/名称/分类/时长/预览/授权）、底部一行状态与「提交」按钮。
**没有**制作工作台、任务队列、设计工作台等其余流水线入口。

- **点选卡片** → EAC 向父窗口 `postMessage {type:'eac:template', templateId, templateName}`，页面高亮选中项、`提交` 按钮可点。
- **点「提交」** → `POST /selected` 落盘 → 显示"已提交，正在自动关闭…" → `window.close()`（浏览器不允许时降级提示手动关闭）。
- 只有 `kind=motion` 的模板进入画廊（本流水线只做动效视频）。
- 底层仍依赖 EAC 工作台在跑（**须先手动启动**：双击桌面「启动EAC工作台.bat」，审核合规后脚本不再自动拉起服务）；本脚本不修改 EAC 源码、不动 `vendor/`。

### 0.3 模板库与"能不能渲染"的判据

数据来自 `GET /api/library`（本机实测 **685 条模板 + 152 套设计体系**）：

| kind | 条数 | 说明 |
|---|---:|---|
| motion | 247 | 动效视频，本流水线的主战场（弹窗只列这一类） |
| website | 191 | 网站/原型，走设计工作台 |
| deck | 81 | 幻灯片 |
| image | 47 | 图片 |
| document | 13 | 文档 |
| prompt | 106 | 提示词，只供参考，不能渲染 |

每条模板关键字段：`id`、`name`、`kind`、`category`、`duration`、`source`、
`entry`（可渲染的 HTML 源）、`preview`（样片 mp4）、`renderable`、`requirements`。

**判据只有一条**：有 `entry` 且 `renderable !== false` 才能"按模板出片"；
只有 `preview` 的只能当参考样片看。685 条里有 200+ 条依赖外部生成服务
（Blender 预渲染、外部图像模型等），不要承诺"每个模板都能离线渲染"。

### 0.4 想直接给用户推荐时，用关键词直配（实测存在的条目）

| 片型 / 段落 | 推荐模板 id | 理由 |
|---|---|---|
| 政务/城市形象、片区规划 | `03-isometric`、`12-aurora-glass`、`22-hud` | 等距城市、弥散光、精密信息图形 |
| 产品/系统宣传主片 | `motion-promo-film-v2`、`motion-promo-film`、`od-vt-frame-product-promo-30s` | 确定性时间轴的产品叙事 |
| 数据成果、指标页 | `od-vt-frame-data-chart-nyt`、`od-vt-frame-nyt-graph`、`od-vt-frame-pentagram-stat` | NYT / 瑞士网格的数据语法 |
| 汇报页、章节页 | `od-vt-frame-swiss-grid`、`od-vt-frame-bold-poster`、`od-vt-frame-kinetic-type` | 版式克制、文字承载强 |
| 循环暖场、过渡底 | `od-vt-frame-light-leak-cinema`、`od-vt-frame-liquid-bg-hero`、`od-vt-frame-warm-grain` | 低信息量、可无缝用 |
| 片头 / 片尾 | `od-vt-frame-logo-outro`、`od-vt-frame-bold-signal` | 标识与收束 |
| 竖屏短视频 | `od-vt-frame-play-mode`、`18-hanazi` | 9:16 与花字 |

也可让用户自己搜：`node scripts/eac-picker.mjs open` 打开后，画廊自带搜索框与分类筛选。
选完把 `templateId`、模板名、来源、许可写进 `工程/规格.md`——交付说明要能回答"风格从哪来"。

### 0.5 建项目（拿到模板之后）

```bash
node scripts/eac-workbench.mjs create --template 03-isometric --title "低空政务宣传片" --brief "招商片，120 秒" --fps 30
```

对应 `POST /api/projects`。规则：

- 剪辑项目**只接受 `kind=motion`**；网站、幻灯片、文档、图片请到设计工作台。
- 宽高必须是偶数，fps 必须是整数（默认 1920×1080 / 30）。
- 新建项目在制作工作台排最前；项目对象里有 `id`、`templateId`、`revision`，后续装配与改稿都按 id 走。

### 0.6 按模板出片

```bash
node scripts/eac-workbench.mjs render --project <项目id> --duration 12 --fps 30 --scale 1
```

对应 `POST /api/jobs {type:"render-template"}`，逐帧渲染后 ffmpeg 编码，产物在
`.eac/outputs/<projectId>/<jobId>/template-preview.mp4`。

- `--duration` 缺省取模板自带的 `duration`；`--scale 0.5` 只用于快速看效果，**成片必须 1**。
- 实时互动页面（`previewMode=interactive`）不能逐帧渲染，要用 `record-browser` 录制，
  或先改造成支持 `__seek(t)` 的副本再 `render-template`。
- `04-3d-render` 依赖 Blender 预渲染资产，没资产会直接报错。
- 一键 `produce`（录制/导入→排时间线→配乐→配音→渲染）能吃素材，但**按节拍排时长，不保证等于目标帧数**，
  不能拿来冒充"帧级精确成片"。要做 240.000 秒就回阶段二。

### 0.7 模板与帧级流水线怎么接

模板给的是**视觉语言 + 动效实现**，不是最终成片。两条接法，按需要选：

| 接法 | 做法 | 适合 |
|---|---|---|
| A. 模板出素材 | `render` 成 mp4，按帧号 `trim` 进阶段六拼装 | 片头、章节页、片尾、数据卡、过渡底 |
| B. 模板当卡片母版 | 把 `vendor/` 下模板**复制**到 `工程/模板/<name>/`，在副本上改文字/数据/时长 | 需要换文案、换数字、改节奏的宣传片主体 |

B 的关键约束：

1. **`vendor/` 与 `node_modules/` 只读**，任何改动都必须在 `工程/模板/` 的副本里做；
   下次插件更新会覆盖 vendor，改在那里等于白做。
2. 副本必须继续满足确定性契约（`__seek(t)` / `renderAt(t)` 是 t 的纯函数，
   无 `Date.now()`、无 CSS animation 依赖），否则逐帧渲染会漂移或截图重复。
3. 模板自带的版式（页脚、进度条、角标）与字幕带会打架时，按阶段八的留白口径改，不要在成片上叠字补救。
4. 循环暖场片的"禁黑场 / 配乐无缝 / 首末帧衔接"仍是阶段七、九的验收项，不因用了模板而豁免。

### 0.8 排错与纪律

| 症状 | 原因 | 处理 |
|---|---|---|
| `EADDRINUSE` / 第二份服务 | 已有工作台在跑 | `node scripts/eac-workbench.mjs status` 探活，复用，不要重启 |
| 选择页打不开 / 白页 | 选择页服务没起，或工作台没起 | 先手动启动工作台（桌面 bat，`eac-workbench status` 探活）；确认 4181 / 4173 端口 |
| 选了半天，`wait` 拿不到结果 | 令牌不匹配 / 页面跨源没收到消息 | 换新令牌重开 `serve`；确认用户是在选择页里点选，不是别处 |
| 模板能预览但渲染报"没有可渲染的源文件" | 只有 `preview`/`prompt`，没有 `entry` | 换模板，或提交定制 `htmlPath` |
| 报"实时交互页面" | `previewMode=interactive` | 用 `record-browser` 录制，或改造副本 |
| 报"运行时依赖不可用" | `renderable=false` | 补依赖，或换模板 |
| 渲染黑屏/重复帧 | 模板用了 `Date.now()` 或 CSS 动画 | 按阶段四契约改成纯函数 |
| 项目建不了，提示需要动效模板 | 选了 website/deck/document | 走设计工作台，不要建剪辑项目 |

> AI生成
