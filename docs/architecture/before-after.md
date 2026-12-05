# 架构治理前后对照

基线 `5ec9898`，隔离分支 `refactor/architecture-governance`。实现权威见
[canonical-implementations.md](canonical-implementations.md)，取舍和边界见 [ADR](decisions.md)。

## 每个概念现在用哪一份

| 概念 | 基线 | 当前变化 / 可观察效果 | 决策 |
| --- | --- | --- | --- |
| 安装根路径 | 11 处 JS 定义，路径调用会加载 catalog；1 个循环 | 纯 paths.ROOT；迁移调用并移除旧定义，路径访问不再初始化内容库 | ADR-004 |
| 版本 | package 与 runtime 双字面量 | package 唯一源；运行时保留模块加载快照，与已安装磁盘版本可区分 | ADR-003 |
| 浏览器 | runtime 之外 8 处私有策略 | 7 处 JS 与 Python 内嵌探针共用 browserLaunchOptions；删除两套列表和六处 Edge 回退 | ADR-017 |
| 预览 CSP | browser/server 两份；HTTP 放行其他 loopback 端口 | 共用 previewCsp；本服务资源可用，外部端口脚本被阻止且接收端零请求 | ADR-008 |
| Clip motion | engine/media 双校验，coercion 导致保存后渲染失败 | 共用纯校验；保存前拒绝非法值，保留合法默认值和 metadata | ADR-009 |
| 媒体进程 | 3 份 runner，模板编码无期限 | 删除两份私有生命周期；共用 runMediaProcess，保留取消/等待退出和各自期限 | ADR-013 |
| 审片图发布 | 直接覆盖最终路径，字符串判断同源 | 同目录暂存、probe/解码、检查取消后 rename；失败保留旧成品 | ADR-013 |
| 输入物理身份 | 时间线/审片各有不完整路径防护 | 共用 BigInt dev/ino；在媒体工作前保护 clip/music/voice，区分 junction 替换源与硬链接替换别名 | ADR-015 |
| 时间线草稿/裁剪 | 保存中可编辑，头裁剪混淆源/时间线秒 | busy 锁草稿并清拖拽；按手势起点 speed 换算，失败保留草稿 | ADR-006 |
| 路由请求 | App 与 design/canvas 同时运行副作用 | 根节点只挂载目标视图；canvas 省略完整 templates 请求 | ADR-005 |
| Busy 按钮 | 两处 helper 的 disabled 被 props 覆盖 | 修正两处优先级，busy 始终禁用；保留原组件/样式 | ADR-005 |
| 维护设置/feed | 验证/落盘前改内存，fetch 注入未转交 | validate → persist → publish → watcher；复用现有 fetch 注入 | ADR-007 |
| 成品历史类型 | 历史修订跟随当前 kind | 从所选不可变文件路径推导；保留旧 HTML/SVG/Markdown 和跨类型保存 | ADR-011 |
| Session 键 | 创建截断 200 字符，查询不截断 | 两处共用 normalizeSession；长键可找回项目，保留未绑定/缺省可见性 | ADR-011 |
| 本地服务身份 | MCP 有 verifier，host 忽略显式 dataDir | 显式目录复用 verifyLocalService；不匹配拒绝复用，remote close 不接管服务 | ADR-012 |
| Stock 取消 | cache 命中绕过取消检查 | 原检查前移，已取消的 hit/miss 均拒绝且不 fetch | ADR-010 |
| 架构/CI | 无层次循环门禁；只列 27/59 个测试文件 | esbuild 检查与真实负例；Windows/macOS 自动发现测试，原平台跳过边界保留 | ADR-002/014 |
| 取消测试的进程归属 | 只关联父 PID，误收测试前启动的 adb | UTC ticks/BigInt 排除旧代次；真实后代仍须退出，生产终止行为不变 | ADR-016 |

视频 Store/DesignStore、HTTP/MCP/native transport、不同来源/许可的适配器仍是不同概念，
不为了数量合并；UI 草稿与已持久化业务状态也继续分工。

## Bug 清单与证据

[audit-inventory.md](audit-inventory.md) 保留 B01–B22：17 项已修复并独立复审，
5 项 Open 为 B14（close 后写入）、B15（保存失败的内存发布）、B16（孤立修订）、
B17（后台音乐覆盖人工选择）、B21（录屏缺帧）。前四项来自受控 stub，不是完整文件系统故障验收。
A28 PNG 截图另行保持 Open；A30 是测试设施修正，不计产品 bug。下一步统一见 [backlog](backlog.md)。

## 验证入口与结果解释

完整命令、通过/失败/跳过、原始日志和环境限制统一见 [progress.md](progress.md)。
保留先前失败与无 TAP 的无效尝试；后续成功不证明截图/录屏已修复。
三次全新 Agent 实测与四个拒绝探针见 [agent-trials.md](agent-trials.md)。
过时计划已删，当前操作指南已修正；本次再合并重复治理说明，历史细节可从 Git `830003b` 查看。
