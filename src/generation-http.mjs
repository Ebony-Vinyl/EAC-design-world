export const loopbackUrl = url => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

export function generationUrl(value, { base = false } = {}) {
  let url;
  try { url = new URL(value); } catch { throw new Error('生成服务地址必须是有效 URL'); }
  if (url.username || url.password || url.hash || (base && url.search)
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopbackUrl(url)))) {
    throw new Error('生成服务须使用 HTTPS（本机服务可用 HTTP），地址不能含凭据或片段；API 地址不能含查询参数');
  }
  return url;
}

export async function limitedBytes(response, maximum, signal) {
  if (Number(response.headers.get('content-length')) > maximum) { await response.body?.cancel(); throw new Error('生成服务响应超过大小限制'); }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body || []) {
    signal.throwIfAborted();
    bytes += chunk.length;
    if (bytes > maximum) throw new Error('生成服务响应超过大小限制');
    chunks.push(chunk);
  }
  signal.throwIfAborted();
  return Buffer.concat(chunks);
}
