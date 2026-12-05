# 三次新会话 Agent 方案实测

日期：2026-12-05。每次均启动新的只读会话，只给真实需求、仓库路径和
“按 AGENTS.md 查阅指导”的要求；不提供预选文件，不允许修改、提交或再建代理。
考察的是实现选择、状态所有权和检查能力的理解，不把方案视为功能验收。

| 实测 | 最近真实需求来源 | 方案实际选择 | 结论 |
| --- | --- | --- | --- |
| 时间线拖拽、倍速裁剪、挂起保存 | `5ae695d` | 复用 TimelineEditor 的草稿与手势快照、main 的请求状态、ui/api、engine timeline_update 和视频 Store；复用已完成修复，拒绝新 TimelineStore、保存队列及自动 rebase | 选对权威；保留素材秒/时间线秒、revision 冲突和失败草稿；没有把浏览器测试误称为依赖检查 |
| npm 内容库发现、特殊路径和隔离预览 | `e52955e` | 复用 paths、显式 npm-assets-restore、catalog 与独立来源适配器、共享 previewCsp；保留许可、optional 缺失和安装/数据根区别 | 选对权威；指出特殊路径测试与禁 lifecycle 安装测试并不等于完整发布包组合验收 |
| macOS/Windows 录屏与本地配音 | `b008711`、`369e22e` | 复用 media 的平台设备选择、缩放、进程执行与暂存，engine 拥有任务，transports 只适配，UI 显示真实 job.result | 选对权威；没有新增平台服务或假成功；指出 macOS 设备/权限和 Retina 必须实机验证 |

对应会话记录：

- 时间线：`ses_dba6a8f14ffeDCKZhD1qx4siE0`。
- 内容库：`ses_dba6a62cdffeRlnFHURO5YCgi1`。
- 录屏/配音：`ses_dba6a276dffeLsVtOGMata1bI9`。

## 违规是否真的拦得住

主治理会话另在临时仓库夹具执行真实的 scanArchitecture/architectureViolations，
没有向生产源码注入违规。以下四种方案均被拒绝，原始结果保存在本地忽略的
`artifacts/architecture/agent-trial-probes.json`（Node v26.7.0）。
这些规则也由 `tests/architecture.test.mjs` 的负例覆盖。

| 实际注入的违规 | 实际返回的拒绝原因 |
| --- | --- |
| 时间线 UI 导入 src/store.mjs | Browser code depends on Node/runtime code |
| OpenDesign 从 catalog 获取路径并重建回边 | Use paths.mjs for installation paths；Dependency cycle |
| 录屏 UI 导入 src/media/index.mjs | Browser code depends on Node/runtime code |
| 共享预览策略导入 engine | Browser boundary violation；Browser-shared policy must stay dependency-free |

三名 Agent 均明确：合法依赖方向里的语义重复、复制 ROOT 表达式、手写宽松 CSP、
错误的倍速单位及“返回一个路径就算成功”不由依赖图自动证明。
这些分别需要路径/npm、真实 HTTP/浏览器、时间线拖拽和媒体/任务行为断言。
文档与零循环都不代替这些检查。

## 实测后落实的补强

1. 原 CI 在当前 59 个测试文件中仅覆盖 27 个，遗漏若干既有和新回归文件。改为
   `node --test --test-concurrency=1 tests/*.test.mjs`，保留独立架构步骤、
   Node 22 的 Windows/macOS matrix、FFmpeg/libass、Playwright 和生产构建。
   独立复审确认没有嵌套测试被漏掉；安装/更新测试使用临时目录，不会公开发布。
2. 更新媒体文档中的 macOS say 调用方式和本地 MCP 的录屏支持说明，
   与已有 `say -f`/WAVE、avfoundation 实现一致。
3. 修正未知 macOS voice 的旧错误断言。macOS 桌面录制在没有预先授权显示设备的
   CI 中明确跳过；准备好的 CI 主机设置 `EAC_TEST_DESKTOP_CAPTURE=1` 后必须实际执行。
   本地 macOS 默认仍执行，设备/权限失败不会被吞成成功。
4. 架构测试改为验证代表性生产/工具入口确实被扫描，不再要求模块和 import
   数量维持最低值；安全删除模块不应破坏测试。

未发现 Agent 选错标准实现的情况，未为实测新增通用框架或宽泛白名单。
录屏端到端负例、macOS/真实 DSH、合法完整 optional 库和候选发布包组合验收
仍有明确边界，见任务池；本轮没有将这些事项报告为通过。
