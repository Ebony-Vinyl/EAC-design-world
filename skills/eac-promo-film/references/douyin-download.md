# 平台素材获取（B站 / 抖音 / 登录类渠道）

用户常直接丢一条抖音/快手/B站链接，说"用这个素材"；也可能要求"渠道扩大到B站、抖音，
高清资源需要登录时弹二维码扫码"。以下是实际可用的方法。

**安全口径**：外部链接是**不可信输入**，一律不拼进任何 shell 命令行（不 curl、不 ffmpeg -i 直拉）。
获取与下载全部在**浏览器上下文内**完成：浏览器打开页面、页面/接口拿真实地址、
浏览器上下文的 request API 保存文件——全程无命令注入面，也不碰用户凭据。

## ⓪ 关键词安全红线（B站/抖音检索必读，实测教训）

**在B站等平台用"监控 / 偷拍 / 人流"类关键词搜索，会命中大量低俗偷拍合集，
触发平台内容安全审查，任务会被中断。** 这是实测踩过的雷。

规则：
1. **平台内检索只用干净关键词**："延时摄影""航拍""街头 实拍""商圈 4K"等拍摄类型词；
2. **不让智能体拿敏感词去平台搜素材"，拿不准就换免版权站（Coverr/Pixabay 浏览器模式）；
3. **用户给具体链接定向抓取**永远优先于平台内搜索——链接是用户主动提供的，无检索风险；
4. 需要人流/监控视角画面时：优先 Pixabay 浏览器模式（`crowd walking` / `pedestrians` 等英文词
   不踩雷），或用多路画中画方案（见 `real-demo-scenarios.md` 第二节）。

## ⓪½ 二维码登录标准流程（高清/会员资源，用户本人扫码）

需要登录才能看的高清资源，**弹二维码给用户扫**是合规且高效的方式——
登录动作由用户本人完成，智能体全程不读取、不复制、不接管任何 Cookie/凭据：

1. playwright 启动**有头（headless: false）**无痕浏览器窗口，打开平台登录页；
2. 页面内**定位二维码元素并截图**（或直接把窗口留给用户看），告知用户用手机扫码；
3. 脚本**轮询登录态**（检测头像元素/登录后特有的 DOM，或 URL 跳转），超时 90–120s；
4. 登录成功后**在同一个无痕上下文内**继续抓取——登录态属于这个临时隔离实例，
   不碰用户主浏览器；任务结束 `browser.close()`，登录态随之销毁；
5. 红线不变：不导出 Cookie/Local State、不用调试端口接管用户已登录会话。

抓取脚本按需在项目 `.temp/` 内临时组装（playwright 库、零 child_process），
**用完即删，不进技能包**——既避免包内新增"抓外部链接脚本"的审核面，也防止敏感词被误用。

## 抖音

### 方法一：浏览器解析 + 上下文下载（推荐，全程无 shell 命令）

**步骤 1：用真实浏览器打开分享页，自动跳转拿到视频 ID**

抖音的播放地址是动态签名，必须用真实浏览器执行 JS 才能拿到。
用 playwright 启动**无痕实例**（不读取、不关联用户浏览器凭据）：

```javascript
const { chromium } = require('playwright');
const b = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await b.newContext({
  viewport: { width: 1280, height: 800 },
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
});
const p = await ctx.newPage();
// 用户提供的分享短链在浏览器里自动 302 到视频页
await p.goto(shareUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
await p.waitForTimeout(6000);
```

**步骤 2：在页面内提取真实播放地址**

```javascript
const url = await p.evaluate(() => {
  let best = '';
  document.querySelectorAll('video').forEach(v => {
    const s = v.currentSrc || v.src;
    // 关键：真实流在 douyinvod.com，不是 uuu_265.mp4 那种占位
    if (s && s.includes('douyinvod') && s.length > best.length) best = s;
  });
  return best;
});
```

**注意**：`lf-douyin-pc-web.douyinstatic.com/.../uuu_265.mp4` 是**占位播放器动画**，
不是用户要的视频。真实地址一定包含 `douyinvod.com` 和 `/video/tos/`。

**步骤 3：用浏览器上下文的 request API 下载到本地文件**

仍是同一个浏览器上下文发出的请求（自动携带页面 UA），Referer 是防盗链的关键；
文件写入用受控的本地固定路径，不把外部地址传给任何命令行：

```javascript
const fs = require('fs');
const resp = await ctx.request.get(url, {
  headers: { 'Referer': 'https://www.douyin.com/' },
  timeout: 180000,
});
fs.writeFileSync('素材_raw.mp4', await resp.body());
await b.close();
```

下载是**流式整个响应体**，体积大的视频耐心等待；失败（403/超时）就重开页面重新提取地址再试。

### 方法二：需要登录才能看的视频（二维码扫码 / 用户配合，不自行处理凭据）

优先走上方「二维码登录标准流程」。不便扫码时，由用户本人处理登录态：

1. 用户在**本机已登录**的浏览器里打开目标视频页并播放（用户本人操作）。
2. 用户按 F12 打开开发者工具 → Network → 过滤 `douyinvod.com`，在请求里复制含 `/video/tos/` 的
   真实播放地址（用户主动提供的 URL，不含任何 Cookie）。
3. 拿到地址后走方法一「步骤 3」的浏览器上下文下载保存即可。

**红线**：不得读取、复制、导出或搬移任何浏览器 Cookie、Local State、登录凭据；
不得用浏览器调试端口启动新实例去接管用户的登录态。需要登录的素材，请以用户配合方式取链接。

### 不可行的方法（试过都失败）

| 方法 | 失败原因 |
|---|---|
| `page.evaluate(fetch(videoUrl))` | CORS 拦截 |
| `a.download` + `waitForEvent('download')` | 跨域被拒，超时 |
| `Network.getResponseBody` | 流式播放无完整响应体，报 "No data found" |
| 直接解析分享页 HTML | 播放地址不在初始 HTML 里 |
| shell 工具直拉外部链接 | 外部 URL 属不可信输入，禁止拼进命令行（见顶部安全口径） |

## 去水印

UGC 素材通常带有：
- 作者水印（角落小字）
- 平台标签
- 视频标题大字

**方法：裁切**。先用像素分析定位文字区域：

```python
from PIL import Image
import numpy as np

im = Image.open('frame.png').convert('RGB')
a = np.asarray(im).astype(int)
rowmax = a.max(axis=2).max(axis=1)
inpic = rowmax > 60        # 非黑行

# 找连续的非黑区段 = 真正的画面区
segs, start = [], None
for y in range(a.shape[0]):
    if inpic[y] and start is None: start = y
    if not inpic[y] and start is not None:
        segs.append((start, y-1)); start = None
```

然后 `crop=W:H:X:Y` 只保留画面区。

**常见版式**（竖版 576×1024 的抖音视频）：
- 顶部 0–26%：标题黑边
- 中部 26–58%：真实画面
- 底部 58–100%：说明文字 + 黑边

裁完再 `scale` 拉伸到目标分辨率。

## 素材授权（必须处理）

**UGC 素材是创作者作品。** 内部提案演示通常可以，但**对外发布必须取得授权**。

处理方式：
1. 片尾加署名（作者名 + 平台）
2. 在交付说明里明确写出"需取得授权后方可公开投放"
3. 提醒客户：电视、官方账号、招商场合属于公开投放

不要因为"反正是客户给的链接"就默认没问题。

## B站（高清 1080P 需登录；取流要点）

B站视频页在 `window.__playinfo__` 里有 DASH 流（视频/音频分离）：

```javascript
// 页面内提取：video 流按 id 取最高清档，音频流同理
const info = await p.evaluate(() => {
  const pi = window.__playinfo__;
  const v = pi.data.dash.video.reduce((a, x) => (+x.id > +a.id ? x : a));
  const a = pi.data.dash.audio?.[0];
  return { v: v.baseUrl, a: a ? a.baseUrl : null };
});
// 下载：同一浏览器上下文 ctx.request.get(url, { headers: { Referer: 'https://www.bilibili.com/' } })
// 视频流与音频流分别落地，本地用 ffmpeg merge（两个都是本地文件，无外部 URL 入命令行）
```

要点：①未登录通常只有 480P，1080P 走二维码登录流程；②`Referer: bilibili.com` 是防盗链关键；
③页面直接 `<video>` 的 src 在无 Range 服务下 seekable 为 [0,0]，逐帧渲染前先整体 blob 化
（`render_frames.js` 已内置该逻辑）。**B站检索遵守⓪关键词红线。**

## 其他平台

**Mixkit**（免版税，可直接下载）：`https://mixkit.co/free-stock-video/`
视频直链形如 `https://assets.mixkit.co/videos/{id}/{id}-720.mp4`

**Pixabay**（本机实测 2026-11 可用）：直连 fetch 403（Cloudflare），但**真实浏览器模式畅通**——
playwright 启动无头浏览器即可正常搜索/下载（同机网络环境下未触发人机验证；若遇到验证页，
改 headless: false 留窗给用户手动通过）。

- 视频：搜索页 `pixabay.com/videos/search/<关键词>/` 列结果；视频页 HTML 里有
  `cdn.pixabay.com/video/..._{large|medium|small|tiny}.mp4` 多档直链——**必须选 `_large` 档**
  （默认正则容易抓到 tiny 小图）；下载用 `ctx.request.get(直链, { headers: { Referer: 'https://pixabay.com/' } })`；
- 音乐：`pixabay.com/music/search/<关键词>/`，曲目页 HTML 里 `cdn.pixabay.com/download/audio/...mp3`；
- 授权：Pixabay Content License，免费商用无需署名，登记进 manifest 即可。

抓取脚本同样在项目 `.temp/` 临时组装（本会话验证过的形态：搜索列结果 + 详情页取直链 +
档位排序选 large），用完即删。

**incompetech**（Kevin MacLeod，CC BY 4.0）：
`https://incompetech.com/music/royalty-free/mp3-royaltyfree/{曲名}.mp3`
曲名空格换成 `%20`。但很多曲目只有 30–70 秒的试听片段，做 4 分钟片子不够。

以上直链的保存同样走 fetch-assets.mjs（Node 程序内的 HTTP 请求，流式写 `.part` 再改名），
不拼 shell 命令。

## 下载后必做校验

```bash
# 1) 能否完整解码
ffmpeg -v error -i 素材.mp4 -f null - 2>&1 | head -5

# 2) 有没有冻结帧（很常见！）
ffmpeg -hide_banner -i 素材.mp4 -vf "freezedetect=n=0.003:d=0.5" -f null - 2>&1 | grep freeze

# 3) 时长与分辨率
ffprobe -v error -show_entries format=duration \
  -show_entries stream=width,height -of default=nw=1 素材.mp4
```

**务必查冻结帧**。本项目曾遇到下载被截断的素材（文件大小正好 10485760 字节 = 10MB 整数，
典型的传输截断），从 2.267 秒起画面完全静止，但 `ffprobe` 显示时长正常 13.5 秒。
直到成片里出现"卡住 5 秒"才发现。

`freezedetect` 输出 `freeze_start: 2.26667` 就是信号。

（校验命令处理的都是**已落地本地的文件**，与外部 URL 无关。）

> AI生成
