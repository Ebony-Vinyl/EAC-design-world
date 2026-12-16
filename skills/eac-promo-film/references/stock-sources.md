# 源站接口速查（自己写抓取时的原始参数）

本文件记录每个源的真实接口形态，用于调试或扩展脚本。SKILL.md 里的 `fetch-assets.mjs` 已实现这些，正常用不到本文件。

---

## 花瓣 huaban.com

### 搜索
```http
GET https://huaban.com/v3/search?q=<关键词>&limit=20
Header: Accept: application/json
```

返回结构：
```json
{
  "pins": [{
    "pin_id": "7154997833",
    "file": { "key": "ca5c9253...-FmXjiP", "bucket": "hbimg", "type": "image/png",
              "width": 4800, "height": 3200 }
  }]
}
```

**图片直链**：
```http
https://hbimg.huabanimg.com/<file.key>
```

下载时带 `Referer: https://huaban.com/`。实测返回 image/png，最大见过 4800×3200。

**踩坑**：有些 pin 的 `file` 为 null（是视频或图集），要过滤 `p.file && p.file.key`。

---

## 堆糖 duitang.com

```http
GET https://www.duitang.com/napi/blog/list/by_search/?kw=<关键词>&start=0&limit=20
```

返回：
```json
{ "status": 1, "data": { "total": 720, "next_start": 24,
  "object_list": [{ "photo": { "id": 304325383, "width": 1440, "height": 2560,
    "path": "https://a-ho-img.dtstatic.com/uploads/...jpg", "size": 438795 } }] } }
```

**图片直链**就是 `photo.path`，直接 GET 即可，实测 200。

**分页**：把 `start` 设成上个响应的 `next_start`。

---

## 百度图片 image.baidu.com

```http
GET https://image.baidu.com/search/acjson?tn=resultjson_com&word=<关键词>&pn=0&rn=20
```

返回 data[]，每项的可用字段：

| 字段 | 说明 |
|---|---|
| thumbURL | 缩略图（约 500px 宽），**最稳，建议用它** |
| middleURL | 中等尺寸 |
| objURL | 原图，常失效或被防盗链 |
| largeTnImageUrl | 大图（可能为空） |
| width / height | 原图尺寸（不是 thumb 的尺寸） |
| fromURLHost | 来源站域名 |

下载带 `Referer: https://image.baidu.com/`。

**踩坑**：
- data 数组末尾常有一个空对象 {}，必须 .filter(x => x.thumbURL)
- 百度有频率限制，连续大量请求会被临时拦
- width/height 是原图尺寸，thumbURL 下载的实际尺寸可能小很多——别拿 width/height 当实际尺寸

---

## Mixkit mixkit.co

**没有官方 API**，靠解析页面 HTML。

### 拿素材列表
```http
GET https://mixkit.co/free-stock-video/<英文关键词>/
GET https://mixkit.co/free-stock-video/            # 首页兜底
```

页面里 mp4 直链形态：
```text
https://assets.mixkit.co/videos/<id>/<id>-<res>.mp4
例：https://assets.mixkit.co/videos/2213/2213-1080.mp4
```

**正则**（反向引用不能丢）：
```js
new RegExp('https://assets[.]mixkit[.]co/videos/([0-9]+)/\\1-([0-9]+)[.]mp4', 'g')
```

同一 id 会有 -1080 / -720 / -360 多档，**必须按 id 去重**，否则重复下载同一素材。

下载带 `Referer: https://mixkit.co/`。实测 340–560 KB/s，70MB 文件 2–4 分钟。

---

## Coverr coverr.co

**没有官方 API**，首页 HTML 里就有全部 mp4 直链。

```http
GET https://coverr.co/
```

直链形态：
```text
https://cdn.coverr.co/videos/<slug>/<res>p.mp4
```

首页**只给 360p**。升档做法：拿 slug 拼 https://cdn.coverr.co/videos/<slug>/1080p.mp4，200 就下高清，失败退回 360p。

正则：
```js
/https:[/][/]cdn[.]coverr[.]co[/]videos[/]([a-z0-9-]+)[/]([0-9]+p)[.]mp4/gi
```

下载带 `Referer: https://coverr.co/`。实测 340 KB/s，13MB 文件约 40 秒。

---

## 不通的源（直接 fetch 不通；别浪费时间去拼接口）

| 源 | 实测 | 说明 |
|---|---|---|
| api.pexels.com | 401 Missing API key | 主站 403 |
| pixabay.com（直接 fetch） | 403 | **但真实浏览器模式可用**（2026-11 实测）：playwright 打开搜索/详情页，
页面 HTML 里直接有 `cdn.pixabay.com` 直链（视频选 `_large` 档、音乐 `download/audio/`）；
方法详见 `references/douyin-download.md` 其他平台节 |
| api.unsplash.com | 401 | Key 易失效；**且无视频接口** |
| unsplash.com/search/videos | **404** | 路由不存在，不是权限问题 |
| openverse / wikimedia | fetch failed | 直连不通 |
| 摄图网 699pic | 200 但返回阿里云 WAF 挑战页 | aliyun_waf_aa 标记 |
| 新CG儿 | 200 但只有 240×136 预览片 | 不能当素材 |
| VJ师 / 预告片世界 | 200 空壳 SPA | 抓不到直链 |

**结论**：`fetch-assets.mjs`（Node 程序内 HTTP）覆盖花瓣/堆糖/百度/Mixkit/Coverr；
Pixabay/B站/抖音等带 Cloudflare 或动态签名的源，一律走**真实浏览器模式**（playwright 库），
临时脚本放项目 `.temp/`、用完即删，不进技能包。

---

## 接口调试通用技巧

1. **先 HEAD 再 GET**：确认 200 和 content-length，再下大文件
2. **一定要带 User-Agent**：很多站裸请求返回 403
3. **Referer 是防盗链的关键**：花瓣/堆糖/百度/Mixkit/Coverr 都要带
4. **判断通不通看状态码语义**：
   - 404 = 路由不存在（别试了）
   - 401 = 路由存在但要认证（换个姿势试 key）
   - 403 = 被拦（换 UA / Referer / 走浏览器）
   - 200 但返回 HTML 挑战页 = WAF（不是真通）
5. **页面能开 ≠ 接口能用**：很多站首页 200，接口返回挑战页

> AI生成
