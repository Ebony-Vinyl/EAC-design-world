import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, realpath, rmdir, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { probeMedia, runMediaProcess } from './media/index.mjs';

export const privateImagePolicy = Object.freeze({
  maxCount: 16,
  maxBytes: 3 * 1024 * 1024,
  maxTotalBytes: 3 * 1024 * 1024,
  maxPixels: 16 * 1024 * 1024,
  maxTotalPixels: 16 * 1024 * 1024,
  timeoutMs: 30000,
});
export const firstFrameImagePolicy = Object.freeze({
  maxCount: 1, minWidth: 360, minHeight: 360, maxWidth: 2000, maxHeight: 2000, noPngAlpha: true,
});

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const encodedLimit = bytes => 4 * Math.ceil(bytes / 3);
const mimes = new Set(['image/png', 'image/jpeg', 'image/webp']);
const noFollow = constants.O_NOFOLLOW || 0;
class PrivateImageError extends Error {}
const invalid = message => new PrivateImageError(message);

function limitsFor(policy = {}) {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw invalid('参考图限制无效');
  const limits = { ...privateImagePolicy, ...Object.fromEntries(Object.entries(policy).filter(([, value]) => value !== undefined)) };
  for (const key of ['maxCount', 'maxBytes', 'maxTotalBytes', 'maxPixels', 'maxTotalPixels', 'timeoutMs',
    'minWidth', 'minHeight', 'maxWidth', 'maxHeight']) {
    if (limits[key] !== undefined && (!Number.isSafeInteger(limits[key]) || limits[key] < 1)) throw invalid('参考图限制无效');
  }
  if (limits.maxCount > privateImagePolicy.maxCount || limits.timeoutMs > 2147483647
    || encodedLimit(limits.maxBytes) > Number.MAX_SAFE_INTEGER || encodedLimit(limits.maxTotalBytes) > Number.MAX_SAFE_INTEGER
    || (limits.minWidth ?? 1) > (limits.maxWidth ?? Infinity) || (limits.minHeight ?? 1) > (limits.maxHeight ?? Infinity)
    || (limits.noPngAlpha !== undefined && typeof limits.noPngAlpha !== 'boolean')) throw invalid('参考图限制无效');
  return limits;
}

export function rasterImageType(buffer) {
  if (!Buffer.isBuffer(buffer)) throw invalid('图片须为 PNG、JPEG 或 WebP');
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return 'jpeg';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  throw invalid('图片须为 PNG、JPEG 或 WebP');
}

function inspectSource(src, limits) {
  if (typeof src !== 'string' || src.length > encodedLimit(limits.maxBytes) + 23) throw invalid('参考图内容无效或超过单张大小限制');
  const header = /^data:image\/(png|jpeg|webp);base64,/.exec(src);
  if (!header) throw invalid('参考图仅支持嵌入的 PNG、JPEG、WebP data URI');
  const encoded = src.slice(header[0].length);
  if (!encoded.length || encoded.length % 4 || encoded.length > encodedLimit(limits.maxBytes)
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw invalid('参考图 base64 内容无效或超过单张大小限制');
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  const byteLength = encoded.length / 4 * 3 - padding;
  if (!byteLength || byteLength > limits.maxBytes) throw invalid('参考图超过单张大小限制');
  return { encoded, byteLength, mime: `image/${header[1]}` };
}

function parseSources(sources, limits) {
  if (!Array.isArray(sources) || !sources.length || sources.length > limits.maxCount) throw invalid(`参考图须为 1 至 ${limits.maxCount} 张的数组`);
  // Bound the whole request before allocating decoded buffers or touching the filesystem.
  const inspected = [];
  let bytes = 0, encoded = 0;
  for (const src of sources) {
    const item = inspectSource(src, limits);
    bytes += item.byteLength; encoded += item.encoded.length;
    if (bytes > limits.maxTotalBytes || encoded > encodedLimit(limits.maxTotalBytes)) throw invalid('参考图整组内容超过大小限制');
    inspected.push(item);
  }
  return inspected.map(item => {
    const bytes = Buffer.from(item.encoded, 'base64');
    if (bytes.toString('base64') !== item.encoded) throw invalid('参考图 base64 必须使用规范编码');
    if (`image/${rasterImageType(bytes)}` !== item.mime) throw invalid('参考图内容与图片类型不符');
    return { bytes, mime: item.mime };
  });
}

export function parsePrivateImage(src) {
  return parseSources([src], privateImagePolicy)[0];
}

export function normalizePrivateImages({ referenceImage, referenceImages } = {}, { maxCount = 16, required = false, ...policy } = {}) {
  const limits = limitsFor({ ...policy, maxCount });
  if (referenceImage !== undefined && referenceImages !== undefined) throw invalid('referenceImage 与 referenceImages 不能同时提供');
  if (referenceImage === undefined && referenceImages === undefined) {
    if (required) throw invalid('请提供参考图');
    return undefined;
  }
  const sources = referenceImages === undefined ? [referenceImage] : referenceImages;
  parseSources(sources, limits);
  return [...sources];
}

function operation(signal, timeoutMs) {
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw invalid('参考图取消信号无效');
  const timer = AbortSignal.timeout(timeoutMs);
  return { caller: signal, timer, signal: signal ? AbortSignal.any([signal, timer]) : timer };
}
function checkAbort(op) {
  if (!op?.signal.aborted) return;
  const cancelled = op.caller?.aborted;
  const error = invalid(cancelled ? '参考图处理已取消' : '参考图处理超过时限');
  error.name = cancelled ? 'AbortError' : 'TimeoutError';
  error.code = cancelled ? 'ABORT_ERR' : 'ETIMEDOUT';
  throw error;
}
function safeError(error, op) {
  checkAbort(op);
  return error instanceof PrivateImageError ? error : invalid('参考图文件不可用，请重新提交');
}
function jobName(jobId) {
  if (typeof jobId !== 'string' || !uuid.test(jobId)) throw invalid('参考图任务 ID 无效');
  return jobId;
}
function rootPath(root) {
  if (typeof root !== 'string' || !root || !isAbsolute(root) || root.includes('\0')
    || root.split(/[\\/]/).some(part => part === '.' || part === '..')) throw invalid('参考图私有目录无效');
  const path = resolve(root);
  if (dirname(path) === path) throw invalid('参考图私有目录无效');
  return path;
}
function samePath(a, b) {
  return process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
}
function sameIdentity(a, b) { return a.dev === b.dev && a.ino === b.ino; }
async function infoAt(path) {
  try { return await lstat(path, { bigint: true }); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function directoryInfo(path) {
  const info = await infoAt(path);
  if (!info) return null;
  if (info.isSymbolicLink() || !info.isDirectory() || !samePath(await realpath(path), path)) throw invalid('参考图私有目录不能包含链接或其他文件');
  return info;
}
async function privateRoot(root, create = false, op) {
  const path = rootPath(root), chain = [];
  for (let cursor = path; ; cursor = dirname(cursor)) {
    chain.unshift(cursor);
    if (dirname(cursor) === cursor) break;
  }
  let info;
  for (const component of chain) {
    checkAbort(op);
    info = await directoryInfo(component);
    if (!info) {
      if (!create) return null;
      try { await mkdir(component, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      info = await directoryInfo(component);
      if (!info) throw invalid('参考图私有目录不可用');
    }
  }
  return { path, info };
}
async function checkRoot(root) {
  const current = await privateRoot(root.path);
  if (!current || !sameIdentity(current.info, root.info)) throw invalid('参考图私有目录已变化');
}
async function checkOwner(owner) {
  await checkRoot(owner.root);
  const info = await directoryInfo(owner.path);
  if (!info || !sameIdentity(info, owner.info)) throw invalid('参考图任务目录已变化');
}
async function ownedDirectory(root, jobId, create) {
  const path = join(root.path, jobId);
  await checkRoot(root);
  if (create) {
    try { await mkdir(path, { mode: 0o700 }); }
    catch (error) {
      if (error.code === 'EEXIST') throw invalid('参考图任务目录已存在');
      throw error;
    }
  }
  const info = await directoryInfo(path);
  if (!info) throw invalid('参考图任务目录不存在');
  return { root, path, info };
}
async function fileInfo(owner, name) {
  await checkOwner(owner);
  const path = join(owner.path, name), info = await infoAt(path);
  if (!info || info.isSymbolicLink() || !info.isFile() || info.nlink !== 1n
    || !samePath(await realpath(path), path)) throw invalid('参考图文件不存在或已变化');
  return info;
}
async function writeOwnedFile(owner, name, bytes, op) {
  checkAbort(op); await checkOwner(owner); checkAbort(op);
  const path = join(owner.path, name);
  const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600);
  let created, complete = false;
  try {
    const info = await handle.stat({ bigint: true });
    created = info;
    if (!info.isFile() || info.nlink !== 1n) throw invalid('参考图私有文件无效');
    await handle.writeFile(bytes, { signal: op.signal });
    const current = await fileInfo(owner, name);
    if (!sameIdentity(current, info) || current.size !== BigInt(bytes.length)) throw invalid('参考图文件已变化');
    checkAbort(op);
    complete = true;
    return current;
  } finally {
    await handle.close();
    if (!complete && created) await removeOwnedFile(owner, name, created);
  }
}
async function readOwnedFile(owner, name, size, op, expected) {
  checkAbort(op);
  const before = await fileInfo(owner, name);
  if (before.size !== BigInt(size) || (expected && !sameIdentity(before, expected))) throw invalid('参考图文件大小或身份已变化');
  const handle = await open(join(owner.path, name), constants.O_RDONLY | noFollow);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || !sameIdentity(opened, before) || opened.size !== before.size) throw invalid('参考图文件已变化');
    // A file growing after stat must not cause an unbounded readFile allocation.
    const buffer = Buffer.alloc(size + 1);
    let length = 0;
    while (length < buffer.length) {
      checkAbort(op);
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const after = await fileInfo(owner, name), finished = await handle.stat({ bigint: true });
    if (length !== size || after.size !== before.size || finished.size !== before.size || !sameIdentity(after, opened)) throw invalid('参考图文件已变化');
    checkAbort(op);
    return buffer.subarray(0, length);
  } finally { await handle.close(); }
}

function pngHasAlpha(bytes) {
  let offset = 8, color, ended = false, alpha = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset), end = offset + 12 + length;
    if (end > bytes.length) throw invalid('PNG 参考图结构无效');
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (offset === 8 && (type !== 'IHDR' || length !== 13)) throw invalid('PNG 参考图结构无效');
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) throw invalid('PNG 参考图结构无效');
      color = bytes[offset + 17];
      if (![0, 2, 3, 4, 6].includes(color)) throw invalid('PNG 参考图颜色类型无效');
      alpha ||= color === 4 || color === 6;
    }
    // Truecolor/grayscale and palette transparency live in tRNS, not IHDR alpha bits.
    if (type === 'tRNS') alpha = true;
    offset = end;
    if (type === 'IEND') { ended = length === 0 && offset === bytes.length; break; }
  }
  if (!ended) throw invalid('PNG 参考图结构无效');
  return alpha;
}
function pixelsFor(width, height, limits, remaining = limits.maxTotalPixels) {
  const pixels = width * height;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
    || !Number.isSafeInteger(pixels) || pixels > limits.maxPixels) throw invalid('参考图像素超过单张限制或尺寸无效');
  if (pixels > remaining) throw invalid('参考图整组像素超过限制');
  if (width < (limits.minWidth ?? 1) || height < (limits.minHeight ?? 1)
    || width > (limits.maxWidth ?? Infinity) || height > (limits.maxHeight ?? Infinity)) throw invalid('参考图宽高不符合限制');
  return pixels;
}
async function removeOwnedFile(owner, name, expected) {
  await checkOwner(owner);
  const info = await infoAt(join(owner.path, name));
  if (info && !info.isSymbolicLink() && info.isFile() && sameIdentity(info, expected)) await unlink(join(owner.path, name));
}
async function decodeBytes(owner, image, limits, remaining, op) {
  if (limits.noPngAlpha && image.mime === 'image/png' && pngHasAlpha(image.bytes)) throw invalid('首帧 PNG 不能包含 alpha 或 tRNS 透明通道');
  const name = `.decode-${randomUUID()}`;
  let written;
  try {
    // Decode an independent snapshot of the hashed Buffer, never the mutable input path.
    written = await writeOwnedFile(owner, name, image.bytes, op);
    const path = join(owner.path, name), metadata = await probeMedia(path, { signal: op.signal });
    const stream = metadata.streams.find(item => item.codec_type === 'video');
    const codecs = { 'image/png': ['png', 'apng'], 'image/jpeg': ['mjpeg'], 'image/webp': ['webp'] };
    if (!codecs[image.mime]?.includes(stream?.codec_name)) throw invalid('参考图实际格式与图片类型不符');
    pixelsFor(metadata.width, metadata.height, limits, remaining);
    checkAbort(op);
    await runMediaProcess('ffmpeg', ['-nostdin', '-xerror', '-err_detect', 'explode', '-v', 'error', '-i', path,
      '-map', '0:v:0', '-frames:v', '1', '-f', 'null', '-'], { signal: op.signal, timeout: limits.timeoutMs });
    const decoded = await readOwnedFile(owner, name, image.bytes.length, op, written);
    if (digest(decoded) !== digest(image.bytes)) throw invalid('参考图解码快照已变化');
    checkAbort(op);
    return { width: metadata.width, height: metadata.height };
  } catch (error) {
    checkAbort(op);
    throw error instanceof PrivateImageError ? error : invalid('参考图无法解码，请重新提交');
  } finally { if (written) await removeOwnedFile(owner, name, written); }
}

function knownInput(name) { return /^(?:[0-9]|1[0-5])$/.test(name) || (name.startsWith('.decode-') && uuid.test(name.slice(8))); }
async function removeDirectory(owner) {
  await checkOwner(owner);
  const directory = await opendir(owner.path);
  let count = 0;
  for await (const entry of directory) {
    if (++count > 128) throw invalid('参考图任务目录内容超过清理限制');
    if (!knownInput(entry.name)) continue;
    await checkOwner(owner);
    const path = join(owner.path, entry.name), info = await infoAt(path);
    // Never recurse, follow a link, or delete an unrelated nested directory/note.
    if (info?.isFile() && !info.isSymbolicLink()) await unlink(path);
  }
  await checkOwner(owner);
  try { await rmdir(owner.path); }
  catch (error) { if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
}

export async function stagePrivateImages({ root, jobId, sources, policy = {}, signal } = {}) {
  let op, owner;
  try {
    const limits = limitsFor(policy);
    op = operation(signal, limits.timeoutMs); checkAbort(op);
    jobName(jobId); rootPath(root);
    const images = parseSources(sources, limits);
    const directory = await privateRoot(root, true, op);
    checkAbort(op);
    owner = await ownedDirectory(directory, jobId, true);
    const summaries = [];
    let pixels = 0;
    for (const [index, image] of images.entries()) {
      await writeOwnedFile(owner, String(index), image.bytes, op);
      const geometry = await decodeBytes(owner, image, limits, limits.maxTotalPixels - pixels, op);
      pixels += geometry.width * geometry.height;
      const sha256 = digest(image.bytes);
      if (digest(await readOwnedFile(owner, String(index), image.bytes.length, op)) !== sha256) throw invalid('参考图快照已变化');
      summaries.push({ mime: image.mime, bytes: image.bytes.length, sha256, ...geometry });
    }
    checkAbort(op); await checkOwner(owner); checkAbort(op);
    return summaries;
  } catch (error) {
    if (owner) {
      try { await removeDirectory(owner); }
      catch { throw invalid('参考图处理失败且私有输入未能清理，请重启后重试'); }
    }
    throw safeError(error, op);
  }
}

function checkedSummaries(summaries, limits) {
  if (!Array.isArray(summaries) || !summaries.length || summaries.length > limits.maxCount) throw invalid('参考图摘要数量无效');
  let bytes = 0, encoded = 0, pixels = 0;
  const checked = [];
  for (const item of summaries) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !mimes.has(item.mime)
      || !Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > limits.maxBytes
      || typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)) throw invalid('参考图摘要无效');
    pixels += pixelsFor(item.width, item.height, limits, limits.maxTotalPixels - pixels);
    bytes += item.bytes; encoded += encodedLimit(item.bytes);
    if (bytes > limits.maxTotalBytes || encoded > encodedLimit(limits.maxTotalBytes)) throw invalid('参考图整组内容超过大小限制');
    checked.push({ mime: item.mime, bytes: item.bytes, sha256: item.sha256, width: item.width, height: item.height });
  }
  return checked;
}

export async function readPrivateImages({ root, jobId, summaries, policy = {}, signal } = {}) {
  let op;
  try {
    const limits = limitsFor(policy);
    op = operation(signal, limits.timeoutMs); checkAbort(op);
    jobName(jobId); rootPath(root);
    const checked = checkedSummaries(summaries, limits);
    const directory = await privateRoot(root, false, op);
    if (!directory) throw invalid('参考图私有目录不存在');
    const owner = await ownedDirectory(directory, jobId, false), images = [];
    let pixels = 0;
    for (const [index, summary] of checked.entries()) {
      const bytes = await readOwnedFile(owner, String(index), summary.bytes, op);
      if (digest(bytes) !== summary.sha256 || `image/${rasterImageType(bytes)}` !== summary.mime) throw invalid('参考图内容或摘要已变化');
      const geometry = await decodeBytes(owner, { bytes, mime: summary.mime }, limits, limits.maxTotalPixels - pixels, op);
      if (geometry.width !== summary.width || geometry.height !== summary.height) throw invalid('参考图实际尺寸与摘要不符');
      pixels += geometry.width * geometry.height;
      images.push({ bytes, mime: summary.mime, sha256: summary.sha256, ...geometry });
    }
    checkAbort(op); await checkOwner(owner); checkAbort(op);
    return images;
  } catch (error) { throw safeError(error, op); }
}

async function discardAt(root, jobId) {
  await checkRoot(root);
  const path = join(root.path, jobId), info = await infoAt(path);
  if (!info || info.isSymbolicLink()) return;
  if (info.isFile()) {
    // Legacy single-reference snapshots had the UUID itself as their filename.
    await checkRoot(root);
    const current = await infoAt(path);
    if (current?.isFile() && !current.isSymbolicLink() && sameIdentity(current, info)) await unlink(path);
  } else if (info.isDirectory()) {
    if (!samePath(await realpath(path), path)) throw invalid('参考图任务目录不能包含链接');
    await removeDirectory({ root, path, info });
  }
}
export async function discardPrivateImages({ root, jobId } = {}) {
  try {
    jobName(jobId);
    const directory = await privateRoot(root);
    if (directory) await discardAt(directory, jobId);
  } catch (error) { throw safeError(error); }
}

// Called under the engine writer lock before admission, never while inputs are live.
export async function recoverPrivateImages({ root } = {}) {
  try {
    const directory = await privateRoot(root, true);
    let count = 0;
    for await (const entry of await opendir(directory.path)) {
      if (++count > 10000) throw invalid('参考图私有目录内容超过恢复限制');
      if (uuid.test(entry.name) && !entry.isSymbolicLink()) await discardAt(directory, entry.name);
    }
  } catch (error) { throw safeError(error); }
}

// lstat/realpath/handle identity checks reject existing substitutions. Node has no
// portable openat directory capability: another process with the same filesystem
// privileges can still race ancestor replacement. Keep this root engine-owned and
// deny HTTP serving; independent decode snapshots bind hash/decode to the read bytes.
