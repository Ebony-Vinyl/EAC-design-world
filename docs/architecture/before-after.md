# 架构治理前后对照

日期：2026-12-05。基线 `5ec9898`，隔离分支 `refactor/architecture-governance`，
工作树 `G:/EAC-design-world-architecture`。未推送、合并、发布或修改运行中的 DSH。

## 每个概念现在用哪一份

| 概念 | 基线：几份、哪里走样 | 现在的权威与删除结果 | 防回归入口 | 可观察变化 |
| --- | --- | --- | --- | --- |
| 安装根路径 | 11 处 JS 根目录计算；路径消费者从 catalog 引入资产初始化；1 个 catalog/OpenDesign 循环 | 1 个纯 `src/paths.mjs`；移除原 11 处定义并迁移调用方；资产恢复保留在实际内容消费者 | architecture 的 catalog/层次/循环负例；paths、npm-assets、npm-install、server-startup | 单独访问路径/存储不再触发内容库初始化；中文、空格、特殊字符及两种导入顺序有回归 |
| 版本元数据 | package.json 与 src/version.mjs 各有版本字面量 | package.json 唯一源；version 模块保留运行时快照接口；lock 仅是生成元数据 | release-source-hygiene 的改版本/模块缓存/重启夹具；maintenance/reload | 只更新包版本也不会留下另一份运行版本；运行中与磁盘已安装版本仍可区分 |
| 浏览器选择 | 既有 runtime 权威之外，7 处 JS 开发入口和 1 处 Python 内嵌探针自选浏览器；两套路径列表、六个 Edge fallback | 8 处入口直接复用 browserLaunchOptions；删除私有策略，不增加封装 | developer-browser-policy 的真实入口隔离执行、中文空格路径和失效 override；platform-paths | 开发脚本与产品使用相同平台发现和显式路径校验；脚本自身的项目/资产副作用保持原样，测试在 launch 边界停止 |
| 预览 CSP | 浏览器共享策略与 server 私有策略共 2 份；HTTP 放行任意 loopback 端口 | 1 个 previewCsp；删除 server 私有实现，三个 HTTP 入口全部迁移 | preview-policy-http、template-preview、template-preview-bridge；browser/shared 依赖规则 | 旧策略下实际执行的其他端口脚本被阻止，接收端零请求；同服务资源仍加载，API fetch 仍被阻止 |
| Clip motion 规则 | engine/media 各 1 份类型及数值校验，engine 会接受 renderer 拒绝的 coercion | 1 个纯 clip-motion；删除两份私有校验/类型表；engine 校验原对象，renderer 消费归一值 | professional-workflow、render-motion；独立 118 组旧 renderer 对照 | 非法 amount 在保存前拒绝，项目快照/磁盘字节不变；合法默认值、metadata 和 null 格式保留 |
| 媒体进程执行 | core、template、review 共 3 处 runner；template 没有编码期限 | 1 个既有 runMediaProcess，删除 template/review 两份私有执行流程；调用点保留各自编码期限 | media-publication 的真实子进程、超时/取消/close/PID 断言 | 编码可取消且等待退出；模板明确 600000ms，审片编码保留 120000ms；不是用取消冒充超时 |
| 审片图发布 | 1 条直接 ffmpeg -y 到最终路径的流程；字符串同路径检查遗漏大小写/junction/硬链接 | 同目录 staging → probe/严格解码 → 最后取消检查 → rename；既有输出与输入用 BigInt dev/ino 比较身份 | media-publication 的真实旧 target、部分写入/错误/取消、三种别名和无残留断言 | 发布前失败不损坏旧成品；同物理源提前拒绝且源字节保留；没有声称抵御外部换链竞态 |
| 时间线与审片图的源身份 | 基线无物理身份规则，两个入口各做字符串防护；时间线暂存发布仍可在 rename 时替换 junction 指向的源 entry | 1 个 outputAliasesInput 供两个入口复用；时间线在 probe/staging/编码前检查视频、音频 clip、music 和 voice | media-publication 的真实别名、源文件/别名字节、进程次数、缺失目录、错误/取消及不同 inode 对照 | 同物理源提前拒绝；不同文件的两遍渲染及旧 target 替换继续工作；硬链接只替换 alias 与 junction 替换源的语义分别记录 |
| 时间线草稿与裁剪 | 1 个草稿组件，但保存中仍可编辑；头裁剪把时间线秒当素材秒 | 仍是 1 个 TimelineEditor；保存中锁草稿并清拖拽，头裁剪用手势起点 speed 转换；无新 store/replay 层 | export-ui 的延迟成功/失败/冲突、重试和 0.5/1/2x 双向边界；engine/NLE | 不再产生被保存回包吞掉的后续编辑；失败保留草稿；倍速裁剪保存值与显示一致 |
| 路由请求所有权 | App 的副作用与 canvas/design 子视图同时运行 | 根节点选择路由，只挂载目标视图；各视图拥有请求；canvas 使用 templates=0 | ui-request-ownership 的真实浏览器请求/时钟日志 | 打开轻量画布不再先拉主工作台和完整内容库，也不再运行父视图轮询 |
| Busy 按钮 | 2 个本地 helper 都会被后续 disabled props 覆盖 | 保留 2 个已有 helper；各自消除覆盖顺序错误，不引入按钮框架 | ui-request-ownership、settings-secrets-ui 的 helper 组合和延迟 PUT | busy 始终禁用按钮，避免重复提交；不同视图样式保留 |
| 维护设置与 feed | 1 个设置入口先改内存再验证/写盘；已有 fetch 注入未传给 feed | 仍是原入口，validate next → persist → publish → sync watcher；传递既有依赖 | maintenance 的七个先红后绿入口回归、真实文件与 write/rename 故障注入；feed/HTTP/reload | 被拒绝的设置不改变可见状态或磁盘；公告刷新真正使用注入的网络实现 |
| 成品历史类型 | 当前 artifact.kind 与历史内容并列，历史读取误用当前值 | 历史类型从所选 immutable revision.path 推导，readContent/fileFor/artifactView 共用 kindFromName；不新增存储字段 | design-revision、design HTTP、design-export；旧生成器 v1 manifest 独立复核 | SVG→HTML 后仍按 SVG 返回和导出旧版，历史 Markdown 仍拒绝不支持的导出 |
| Session 过滤键 | 创建/查询 2 处表达式，只有创建截断至 200 字符 | 1 个 normalizeSession 用于两边；保留 unbound 项目可见、缺省查询所有项目 | design-revision 的长键、coercion、空值/缺省及未绑定可见性 | 长 session 能找回刚创建的项目；没有把过滤变成鉴权 |
| 本地服务身份 | MCP 已有 1 个 verifier；host 复用只检查 health/version，忽略显式 dataDir | 仍是 1 个 verifyLocalService；host 的显式目录分支复用它及 request 注入 | plugin/local-mcp/platform-paths 的真实 HTTP、目录/junction、错误码和 remote close | 明确指定的数据/安装根不匹配会拒绝复用；旧服务错误政策和远程所有权保留 |
| Stock 缓存取消 | 1 份 checkAbort，但位于缓存读取之后 | 仍用原检查，移到 hit/miss 之前；无新缓存抽象 | providers 的已取消 hit/miss、fetch 次数和缓存保持测试 | 已取消调用不再以缓存命中返回成功；正常缓存继续可用 |
| 架构与 CI | 无自动层次/循环门禁；CI 仅覆盖当前 59 个测试文件中的 27 个 | 复用 esbuild parser/resolver 的检查器与负例；Windows/macOS 自动发现所有 tests/*.test.mjs | check:architecture、architecture.test、push/PR workflow | 循环、跨层/浏览器后端依赖、解析/大小写/路径逃逸等违规会失败；补入其余 32 个文件，新增回归也不再漏名单 |
| 取消验收的进程归属 | 1 个测试只串父 PID，不区分复用代次，曾把测试启动前的 adb 误当浏览器后代 | 仍为 1 条归属规则；CIM 提供 UTC 创建 ticks，私有纯函数用 BigInt 比较父子代次 | 一 tick 精度的旧代次反例、真实新子孙及缺失时间负例；原真实浏览器取消测试 | 排除已确认的旧代次误归属，真实后代仍必须退出；不改变生产终止逻辑、不延长等待、不减少断言 |

“一份”不适用于不同语义。视频 Store 与 DesignStore 仍为两种持久化模型；
HTTP、MCP、native 三种 transport 和各内容来源适配器继续保留。
不同主题、可选库许可、浏览器 UI 与 Node 调色职责也未为了形式统一而合并。

## Bug 清单与证据

完整逐项清单在 [audit-inventory.md](audit-inventory.md) 的 B01–B22，
每批取舍、兼容边界和复审结果见 [ADR](decisions.md)。
其中 17 项已修复并独立复审，5 项保持 Open（B14–B17、B21）。
依赖循环是确认的架构问题，但没有复现 TDZ 崩溃，不计为已修运行崩溃。

以下四项已有原函数/模块的受控复现，尚未实施修复：

| ID | 问题 | 本轮没有贸然改动的原因 / 下一步 |
| --- | --- | --- |
| B14 / A19 | close 释放数据锁后，已接纳的异步 engine 写仍可继续 | 需要真实锁/写入顺序回归和 admission/drain 协议；不能只堵住一个调用点 |
| B15 / A20 | Store 落盘失败后内存已变，后续保存会提交被拒绝的修改 | 需要串行 commit/publication 协议与故障/重启/并发基线；整对象回滚可能抹掉别人的合法更新 |
| B16 / A21 | 不可变修订文件写成、manifest 提交失败，重启后孤立 rN 阻塞后续保存 | 要保留 wx 和历史不变性，先定义补偿/恢复协议，不能直接覆盖或删除历史 |
| B17 / A22 | 后台音乐生成/下载完成覆盖较晚的人工选择和偏移 | human-selection-wins 需要产品决策；应比较相关字段，并保留生成文件，不能用全项目 revision 粗暴拒绝 |

上述复现使用受控 I/O/process stub，不是完整的真实文件系统故障恢复验收。
其他已知边界包括发布后取消不回滚、宿主未显式配置 dataDir 时保留旧复用政策、
macOS 设备枚举最长 15 秒同步阻塞，以及身份检查后外部并发换链的竞态。
这些均保持在 [任务池](backlog.md)，没有隐藏为“全部问题已解决”。

另有 A28 未解决故障：先前 Node 22 全套在两页内容的 PNG 导出分支报
Page.captureScreenshot 协议错误。原始失败没有格式信息，新增诊断消息现已明确为 PNG。
导出与浏览器模块相对基线未改，当前/基线定向对照也曾成功，但这些成功不能
否定全套中的失败。仍缺失败时的原生 layout/CDP 记录，尚无验证过的修法；
不计入已修复的 17 项。
后续两次 passive-v2 全套、一次未插桩全套和固定 18 次单用例采样均成功，
v5 焦点测试也通过；没有捕获新的原生失败，仍不能建立根因或修复结论。
两个退出码为零但未执行测试的 v4 尝试已标无效，不计入通过数。
一次带被动诊断的 Node 22 全套中，五次导出截图均成功，但 Windows 桌面录制
时长断言失败（A29）；该轮仍按失败记录，没有放宽断言或更换浏览器来取得绿灯。
随后通过原始 API 单次复现了 0.3 秒 / 10fps 请求只产生 0.1 秒 / 一帧输出，
因此另列为 B21。独立解码确认输出缺帧；随后原 filter 与 STARTPTS 同源对照
都正常，尚无已验证修法。只补充断言的实际时长诊断，没有修改采集行为或边界。

另修正了测试设施问题 A30：旧父 PID 关联把测试前已启动的 adb.exe 算进浏览器树。
它不计入上述产品 bug 数，也没有被包装成生产进程泄漏修复。

## 验证入口与结果解释

基线完整测试：Node v26.7.0，420 项，407 通过、0 失败、13 跳过。
最终结果如下；命令、时间、先前失败及环境边界见 [progress.md](progress.md)。

| 完整运行 | 总数 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: | ---: |
| 基线 npm test，Node v26.7.0 / 并发 2 | 420 | 407 | 0 | 13 |
| 最新 npm test，Node v26.7.0 / 并发 2 | 545 | 532 | 0 | 13 |
| 最新串行全套，Node v22.23.5 | 545 | 532 | 0 | 13 |
| 保留的先前串行失败，Node v22.23.5 | 529 | 515 | 1（PNG 导出） | 13 |

新增 125 项测试，跳过数未增加。最新两套全量均未插桩；A15 的 16 个真实入口
隔离回归、A30 代次回归和真实取消用例均在全量中通过。Node 22 本轮通过不等于
已修复 A28；先前失败和无测试执行的无效尝试继续保留，未用成功样本覆盖。

初始图为 79 模块/420 imports，后来扫描范围加入 Vite/checker/新纯模块，
因此不以原始模块或边数变化作为复杂度降幅；可比结果是循环从 1 个降至 0 个。
没有新增依赖，也没有修改 vendor 或数据格式。

文档清理删除两份 2026-10-17 已完成且无引用的实施计划，去除“Design 即将推出”
等过时指令；保留当前操作指南、许可和历史发布/审计记录，并修正旧锁恢复说明。
独立复审另发现保留的 Harness 指南仍称 Design 不可选、输入后推荐收起；
已按当前菜单和 recommendationVisible 实现修正这两处说明。

所有有效迁移均单独提交，旧实现随调用方一起移除；具体提交在 progress。
三次全新只读 Agent 实测与四个实际拒绝探针见 [agent-trials.md](agent-trials.md)。
日后选实现先查 [权威实现表](canonical-implementations.md)，AGENTS.md 和 CLAUDE.md 均已指向它。

未执行真实 DSH、macOS/Retina 或合法完整 optional motion 素材包验收，
也未发布候选包到 npm/GitHub；本地测试不等价于这些生产验收。
