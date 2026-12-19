// Public media is read by the browser under its normal CORS rules. The local
// service only sees the resulting file, through its existing staged upload route.
const MAX_PAGE_BYTES = 1024 * 1024;
const MAX_VIDEO_BYTES = 128 * 1024 * 1024;
const extensions = new Map([['video/mp4', 'mp4'], ['video/webm', 'webm'], ['video/quicktime', 'mov'],
  ['video/x-m4v', 'm4v'], ['video/x-matroska', 'mkv'], ['video/x-msvideo', 'avi']]);

export function parseReferenceUrl(value, base) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > 4096) throw new Error('请输入完整的公开视频链接，最多 4096 个字符');
  let parsed;
  try { parsed = new URL(raw, base); } catch { throw new Error('请输入完整的 HTTPS 参考链接'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('仅支持不含账号密码的 HTTPS 参考链接');
  parsed.hash = '';
  return parsed;
}

export function pageVideoUrl(html, url) {
  // Template contents stay inert. Never insert third-party markup into the UI.
  const template = document.createElement('template');
  template.innerHTML = html;
  const candidates = template.content.querySelectorAll('meta[property="og:video:secure_url" i],meta[property="og:video:url" i],meta[property="og:video" i],meta[name="twitter:player:stream" i],video[src],video source[src]');
  for (const node of candidates) {
    try {
      const target = parseReferenceUrl(node.getAttribute('content') || node.getAttribute('src'), url);
      if (target.href !== url.href && !/\.(m3u8|mpd)$/i.test(target.pathname)) return target;
    } catch { /* Keep looking for an accessible media source. */ }
  }
  throw new Error('页面没有公开的视频地址，可能需要登录或仅支持分段播放');
}

async function boundedBlob(response, limit, type, signal) {
  if (!response.body) throw new Error('链接没有返回可读取的内容');
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0, complete = false;
  const tooLarge = () => new Error(`链接内容超过 ${limit / 1024 / 1024} MB，建议改用本地文件`);
  try {
    if (Number(response.headers.get('content-length')) > limit) throw tooLarge();
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) { complete = true; break; }
      bytes += value.byteLength;
      if (bytes > limit) throw tooLarge();
      chunks.push(value);
    }
    if (!bytes) throw new Error('链接没有返回可读取的内容');
    return new Blob(chunks, { type });
  } finally {
    if (!complete) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readReferenceVideo(value, { signal, request = globalThis.fetch } = {}) {
  let url = parseReferenceUrl(value);
  const timeout = AbortSignal.timeout(60000);
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
  for (let hop = 0; hop < 2; hop++) {
    try {
      active.throwIfAborted();
      const response = await request(url.href, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', signal: active });
      const type = response.headers.get('content-type')?.split(';')[0].toLowerCase().trim();
      const finalUrl = parseReferenceUrl(response.url || url.href);
      const extension = extensions.get(type) || (type === 'application/octet-stream' && /\.(mp4|mov|m4v|webm|mkv|avi)$/i.exec(finalUrl.pathname)?.[1].toLowerCase());
      if (!response.ok || response.status === 206 || !(extension || (!hop && type === 'text/html'))) {
        await response.body?.cancel().catch(() => {});
        if ([401, 403].includes(response.status)) throw new Error('该页面要求登录或没有公开访问权限');
        if (!response.ok) throw new Error(`参考链接请求失败，HTTP ${response.status}`);
        throw new Error('链接未返回完整的 MP4、WebM、MOV、MKV 或 AVI 视频');
      }
      if (extension) {
        const blob = await boundedBlob(response, MAX_VIDEO_BYTES, type, active);
        return new File([blob], `reference.${extension}`, { type });
      }
      const page = await boundedBlob(response, MAX_PAGE_BYTES, type, active);
      url = pageVideoUrl(await page.text(), finalUrl);
    } catch (error) {
      if (signal?.aborted) throw new Error('已取消链接读取');
      if (timeout.aborted) throw new Error('读取参考链接超时');
      if (error instanceof TypeError) throw new Error('浏览器无法读取参考链接，可能是网络问题或站点限制跨域访问');
      throw error;
    }
  }
}
