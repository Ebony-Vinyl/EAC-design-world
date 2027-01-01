# EAC design world v0.8.0

开发预览版。现在可以在画布上调整图层和关键帧，在时间线里标记需要修改的位置，再把审阅意见交给原会话中的 Agent。生成的素材先进入候选列表，由你决定是否采用。

## 编辑与审阅

- 原生动效编辑器支持图层排序、关键帧编辑和画布预览。时间线可调整片段所在图层和片段间隙，也能直接预览源素材。
- 在时间线审阅中选择「一键交给 Agent」，修改请求会排入当前宿主会话，保留输入框草稿。无法确认交接时，可以复制提示词手动发送。
- 支持独立复制模板、分享 EAC 模板包，以及从已保存的源码渲染动效。可复用 `Motion.md` 指南和镜头计划。

## 生成与配音

- 图像编辑支持按顺序提供参考图，视频生成可指定首帧。图片、视频、配音和音效等候选可在项目内预览后采用。
- 对保存了有效回执的任务，可按提示恢复原任务或重试保存。云端服务需要自行配置凭据，提交前请确认提供方的计费规则。
- 本地 Kokoro 新增知夏、小满、云川、松言四款中文音色，并调整语速和断句。首次下载音色包后可离线合成，已有音轨保持不变。

## 修复

- 修复生成任务刚失败时，界面可能暂时缺少恢复状态的问题。
- 修复替换更新备份后，维护中心可能继续显示旧回滚状态的问题。

## 安装与升级

本次提供两种安装包，任选一种。升级前请停止制作任务，备份项目、配置和自备素材，保留原安装目录。**本版未提供维护中心签名更新包，签名更新通道保持不变。**

- **插件 ZIP**：下载 `eac-design-world-v0.8.0-plugin.zip` 并解压到新目录。在 `eac-design-world` 中运行 `npm ci --omit=dev`，再按[安装说明](https://github.com/Ebony-Vinyl/EAC-design-world/blob/v0.8.0/README.md#快速开始)检查运行环境和宿主设置。
- **npm / pnpm**：使用 GitHub 附件 `eac-design-world-0.8.0.tgz`。例如：

```sh
npm install https://github.com/Ebony-Vinyl/EAC-design-world/releases/download/v0.8.0/eac-design-world-0.8.0.tgz
```

经典模板可继续使用 [v0.7.0 可选媒体包](https://github.com/Ebony-Vinyl/EAC-design-world/releases/download/v0.7.0/eac-design-world-v0.7.0-media.zip)，已安装的用户无需重复下载。`SHA256SUMS.txt` 提供本版附件的校验值，`release-manifest.json` 记录来源提交和验证结果。

运行需要 Node.js 22 或更新版本，视频剪辑和导出还需 FFmpeg、FFprobe。云端生成测试使用本地模拟服务，实际模型可用性、费用和生成质量受提供方影响。
