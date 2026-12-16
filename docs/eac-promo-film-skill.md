# eac-design-world 内置 eac-promo-film skill

## 绑定关系

本插件（`eac-design-world`）自带宣传片制作 skill，目录：

```text
eac-design-world/
├── skills/
│   └── eac-promo-film/          ← 唯一真相源（SKILL.md + references/ + scripts/ + examples/）
├── scripts/
│   └── sync-promo-film-skill.mjs ← 同步脚本
└── package.json                  ← files 含 "skills"，DSH 自动收录
```

DSH 的 skill 扫描约定（参照 `dsh-blender-plugin`）：插件根 `skills/<name>/SKILL.md`
+`package.json` 的 `files` 包含 `"skills"`，插件安装/重载后该 skill 会自动进入 catalog，
无需手动复制到每个工作区。

## 为什么还有工作区副本

当前会话的工作区里有一份 `.dsh/skills/eac-promo-film-skill/`（历史产物）。
DSH 会**优先**加载工作区级 skill，所以两者并存时 `skill` 工具解析到的是工作区副本。
为避免"改了插件里的、生效的却是工作区里的"这种漂移，约定：

> **只改 `skills/eac-promo-film/`，改完运行同步脚本。**

## 自动更新 / 同步

```bash
# 在插件根目录
npm run skill:sync -- --workspace "C:/Users/李昶龙/Desktop/项目展示视频"

# 同时同步到用户级 ~/.dsh/skills/eac-promo-film/（全局可用）
node scripts/sync-promo-film-skill.mjs --workspace "<工作区>" --user
```

脚本行为：

- 单向：**插件内 → 目标**，插件内是唯一真相源
- 非删除式镜像：只覆盖插件里存在的文件，保留目标里多出来的备份/临时产物
- 忽略 `.bak-*`、`__pycache__`、`*.pyc`
- 每次打印同步文件数，便于核对

## 修改 skill 的标准流程

1. 编辑 `skills/eac-promo-film/` 下的 SKILL.md / references / scripts
2. `node scripts/sync-promo-film-skill.mjs --workspace "<工作区>"`
3. 若希望所有会话生效，追加 `--user`
4. 插件版本升级时，`skills/` 随 `files` 一起发布，用户安装即自动获得最新 skill

## 与 EAC 工具链的关系

本 skill 的产出（HTML 卡片逐帧渲染 + ffmpeg 帧级装配）与插件的
`eac_*` 工具（素材库、时间线、调色、导出）是**两条互补通路**：

- 需要帧级精确、大量数据动画、多轮改稿 → 走本 skill 的流水线
- 需要插件内模板/素材/工程状态管理 → 走 `eac_*` 工具

skill 内 `references/loop-and-music.md`、`references/asset-pipeline.md` 记录的方法论，
不依赖插件运行时，可独立使用。

## 校验清单

- [ ] `package.json` 的 `files` 含 `"skills"`
- [ ] `skills/eac-promo-film/SKILL.md` 有 frontmatter（name / description）
- [ ] 所有 `scripts/*.py` 语法通过
- [ ] 文档内 `references/`、`scripts/` 引用无缺失
- [ ] 同步脚本 `node --check` 通过、实测 status=0
- [ ] 插件重载后 catalog 里出现 `eac-promo-film`
