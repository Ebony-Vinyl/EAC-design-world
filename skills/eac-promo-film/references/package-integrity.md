# 技能包固化规则

> 本文件说明**哪些内容是固化的、哪些可以改**，以及其他协作方如何安全使用本技能。

---

## 一、固化原则

本技能包是**环境配置 + 方法层**，不含任何产物。设计目标：

1. **可重复**：任何人克隆后跑两条命令得到相同环境。
2. **只读运行**：技能目录在制作过程中不被写入。
3. **产物外置**：所有视频、图片、素材、日志落在用户自己的工作区。
4. **可更新**：环境变化时集中更新这几处，而不是散改。

---

## 二、目录职责

| 路径 | 职责 | 可否修改 |
|---|---|---|
| `SKILL.md` | 常驻主文件，流程与规则 | ✅ 需要更新流程时改 |
| `references/*.md` | 19 个按需文档 | ✅ 补充方法时可改 |
| `scripts/*` | 可执行工具 | ⚠️ 修 bug 可改；不要塞入项目专属逻辑 |
| `examples/*` | 通用配置样例 | ✅ 可增补通用样例 |
| `README.md` | 技能自身说明 | ✅ |
| `UPDATE-NOTES.md` | 变更记录 | ✅ 每次改动追加 |
| **`工程/` `镜头/` `输出/` `.temp/`** | **产物目录** | ❌ **绝不出现在技能目录** |

**判定标准**：一个文件如果只对某个具体项目有意义（某片的分镜、配色、素材），
它就不属于技能包，应放在该项目的工作区。

---

## 三、产物工作区规则（强制）

### 3.1 工作区由用户指定

用户会明确说项目放哪，例如：

> "在 `D:/项目/2026产品片` 做一条 30 秒宣传片"

**未指定时应先问**，不要默认：

```
这次项目放在哪个目录？
建议非系统盘，例如 D:/项目/xxx
```

### 3.2 标准目录结构

在工作区内创建：

```
<工作区>/
├── 工程/              ← 规格、分镜、cuts.json、视觉推导
│   ├── 图形/          ← HTML 卡片、图形资源
│   └── 素材/          ← 下载的免版权素材
├── 镜头/              ← 帧序列与单镜 mp4
├── .temp/             ← 探针、预览、日志（可随时删）
└── 输出/              ← 成片、字幕、交付物
    └── 截图/          ← 联络表、抽检帧
```

用一条命令创建：

```bash
python scripts/workspace_guard.py "D:/项目/2026产品片"
```

### 3.3 禁止的写入位置

- ❌ 技能目录（`~/.dsh/skills/eac-promo-film/`）
- ❌ 系统盘用户目录（`C:\Users\<用户>\...`）——尤其 C 盘紧张时
- ❌ 系统目录（`C:\Windows`、`C:\Program Files`）

`workspace_guard.py` 会拦截；`fetch-assets.mjs` 自带 `--out` 护栏（指向技能包直接 `exit 2`）。

> **为什么有这条**：仓库里 `fetch-assets.mjs` 的注释记录了一次真实事故——
> 冒烟测试把下载半成品写进技能目录，导致上架被拒（含二进制无法审查）。

---

## 四、更新流程

技能包需要更新时，只动这几类文件：

### 4.1 更新环境依赖

改 `scripts/bootstrap_env.py` 与 `scripts/fetch_missing_assets.py`：

| 什么变了 | 改哪里 |
|---|---|
| Node/Python/ffmpeg 版本要求 | `bootstrap_env.py` 的 `check_runtimes()` |
| 新增 Python 包 | `PY_DEPS` 列表 |
| Playwright 版本 | `npm_install_playwright()` |
| 新增模板缺字体/纹理 | `fetch_missing_assets.py` 的 `FONTS` / `SUBSTITUTES` |
| 新镜像地址 | `MIRRORS` 字典 |

### 4.2 更新模板能力

EAC 模板库变化后，同步更新：

- `references/eac-render-verification.md` — 实测可用清单
- `references/design-resource-composition.md` — 复合规则与可用池

**必须重新实测**，不要凭标签写。实测方法见该文档第五节。

### 4.3 更新后自检

```bash
# 1. 语法
python -c "import ast;ast.parse(open('scripts/bootstrap_env.py',encoding='utf-8').read())"
python -c "import ast;ast.parse(open('scripts/fetch_missing_assets.py',encoding='utf-8').read())"

# 2. 技能目录不含产物
python scripts/workspace_guard.py          # 应报"技能目录"错误

# 3. 工具链自检
node scripts/toolcheck.mjs

# 4. 工作台可达
node scripts/eac-workbench.mjs status

# 5. 抽一个模板试渲染
node scripts/eac-workbench.mjs render --project <id> --template 09-bauhaus --duration 2
```

### 4.4 记录变更

每次改动在 `UPDATE-NOTES.md` 顶部追加：日期、改了什么、为什么、验证方式。

---

## 五、其他人如何使用

```bash
# 1. 拿到技能
git clone https://github.com/NJTSZ/promo-video-production-kit.git
cp -r AI视频制作工具 ~/.dsh/skills/eac-promo-film

# 2. 配环境（一次性）
cd ~/.dsh/skills/eac-promo-film
python scripts/bootstrap_env.py          # 运行时 + Playwright + EAC
python scripts/fetch_missing_assets.py   # 模板字体与纹理

# 3. 起工作台
cd D:/_prodtools/eac-design-world
EAC_PORT=4173 node src/server.mjs

# 4. 建项目工作区（关键：产物落这里）
python scripts/workspace_guard.py "D:/项目/我的片子"

# 5. 开始制作，所有产物写在 4 的工作区里
```

**换机器 / 换人时，只有第 2 步需要重跑；技能目录本身不带任何项目数据。**
