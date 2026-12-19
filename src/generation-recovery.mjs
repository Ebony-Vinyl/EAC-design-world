import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, realpath, rename, rmdir, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { generationUrl } from './generation-http.mjs';
import { cloudMediaProviders, cloudMediaUrl, matchesCloudBinding } from './cloud-media.mjs';
import { falMediaUrl } from './fal-generation.mjs';
import { maxMediaOutputs, mediaBatch, validSpeechTiming } from './generation-outputs.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{64}$/;
const remoteId = /^[A-Za-z0-9_-]{1,160}$/;
const stagePattern = /^output-([a-f0-9-]{36})-e([1-9][0-9]*)-([a-f0-9-]{36})\.bin$/;
const temporaryPattern = /^\.receipt-([a-f0-9-]{36})\.tmp$/;
const receiptName = 'receipt.json';
const receiptLimit = 64 * 1024;
const noFollow = constants.O_NOFOLLOW || 0;
const cloudIds = new Set(cloudMediaProviders.map(item => item.id));
const limits = { image: 3 * 1024 * 1024, video: 256 * 1024 * 1024, voice: 64 * 1024 * 1024, audio: 64 * 1024 * 1024 };
const messages = {
  INVALID_RECOVERY_ARGS: '恢复文件操作参数无效',
  INVALID_RECOVERY_RECEIPT: '恢复记录无效或已变化',
  RECOVERY_UNSAFE_PATH: '恢复文件所有权校验失败',
  RECOVERY_STALE_EPOCH: '恢复执行已失效',
  RECOVERY_CONFLICT: '恢复记录与原任务不一致',
  RECOVERY_EXPIRED: '原任务恢复材料已到期',
  RECOVERY_OUTPUT_COMPLETE: '原输出已经完整保存',
  RECOVERY_FILE_CHANGED: '恢复文件内容或身份已变化',
  RECOVERY_PERSISTENCE_FAILED: '恢复文件暂存或保存失败',
};
const fail = code => Object.assign(new Error(messages[code]), { code });
function requireValue(ok, code = 'INVALID_RECOVERY_ARGS') { if (!ok) throw fail(code); }
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function closed(value, required, optional = []) {
  requireValue(object(value) && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key)));
}
const samePath = (a, b) => process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
const sameIdentity = (a, b) => Boolean(a && b && a.dev === b.dev && a.ino === b.ino);
const unchanged = (a, b) => sameIdentity(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
const safeInteger = value => Number.isSafeInteger(value) && value > 0;
function timestamp(value) {
  requireValue(Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000);
  return value;
}
function dateValue(value) {
  requireValue(typeof value === 'string' && value.length === 24);
  const time = Date.parse(value);
  timestamp(time);
  requireValue(new Date(time).toISOString() === value);
  return time;
}
function shape(job) {
  requireValue(object(job) && typeof job.id === 'string' && uuid.test(job.id)
    && typeof job.projectId === 'string' && uuid.test(job.projectId));
  const generation = job.generation, binding = generation?.binding;
  requireValue(generation?.version === 1 && binding?.version === 1
    && typeof binding.bindingHash === 'string' && sha.test(binding.bindingHash)
    && binding.projectId === job.projectId && safeInteger(generation.execution?.epoch)
    && typeof binding.fullModelEndpoint === 'string' && binding.fullModelEndpoint.length > 0
    && binding.fullModelEndpoint.length <= 160 && !/[\x00-\x1f\x7f]/.test(binding.fullModelEndpoint));
  let kind, count = 1;
  if (job.type === 'image-generate') {
    kind = 'image'; count = generation.intent?.[1];
    requireValue(Number.isInteger(count) && count >= 1 && count <= 4 && binding.projectDomain === 'design'
      && (['compatible-images', 'fal-queue'].includes(binding.protocol) || (count === 1 && matchesCloudBinding(kind, binding))));
  } else if (job.type === 'video-generate') {
    kind = 'video';
    requireValue(binding.projectDomain === 'video' && (['compatible-videos', 'fal-queue'].includes(binding.protocol) || matchesCloudBinding(kind, binding)));
  } else if (job.type === 'audio-generate') {
    kind = 'audio';
    requireValue(['music', 'sfx'].includes(generation.intent?.[0]) && binding.projectDomain === 'video'
      && binding.protocol === 'fal-queue' && binding.credentialSlot === 'audioApiKey');
  } else {
    kind = 'voice';
    requireValue(job.type === 'voice' && generation.intent?.[0] === 'fal'
      && binding.projectDomain === 'video' && binding.protocol === 'fal-queue');
  }
  requireValue(matchesCloudBinding(kind, binding) || binding.provider === (binding.protocol === 'fal-queue' ? 'fal' : 'compatible'));
  if (mediaBatch(job)) count = maxMediaOutputs;
  return { job, id: job.id, projectId: job.projectId, epoch: generation.execution.epoch,
    hash: binding.bindingHash, protocol: binding.protocol, provider: binding.provider, model: binding.fullModelEndpoint, kind, count };
}
function validRemote(value, context) {
  closed(value, ['id', 'provider', 'model']);
  requireValue(typeof value.id === 'string' && remoteId.test(value.id)
    && (['fal', 'compatible'].includes(value.provider) || cloudIds.has(value.provider)) && typeof value.model === 'string'
    && value.model.length > 0 && value.model.length <= 160 && !/[\x00-\x1f\x7f]/.test(value.model));
  if (context) requireValue(context.protocol !== 'compatible-images' && value.provider === context.provider && value.model === context.model, 'RECOVERY_CONFLICT');
}
function validSource(value, context, remote) {
  requireValue(object(value));
  if (value.kind === 'opendesign-video') {
    closed(value, ['kind', 'remoteId']);
    requireValue(remote?.provider === 'opendesign' && value.remoteId === remote.id
      && (!context || (context.kind === 'video' && context.provider === 'opendesign')), 'RECOVERY_CONFLICT');
  } else if (value.kind === 'compatible-video') {
    closed(value, ['kind', 'remoteId']);
    requireValue(typeof value.remoteId === 'string' && remoteId.test(value.remoteId) && remote?.provider === 'compatible'
      && value.remoteId === remote.id && (!context || context.protocol === 'compatible-videos'), 'RECOVERY_CONFLICT');
  } else {
    closed(value, ['kind', 'url'], ['timing']);
    if (value.timing !== undefined) requireValue((!context || context.kind === 'voice')
      && validSpeechTiming(value.timing, context?.job.generation.intent[4]));
    requireValue(value.kind === 'url' && typeof value.url === 'string' && value.url.length > 0 && value.url.length <= 4096
      && !/[\x00-\x20\x7f]/.test(value.url) && (!context || context.protocol !== 'compatible-videos'));
    let url;
    const provider = context?.provider ?? remote?.provider;
    requireValue(!(provider === 'opendesign' && context?.kind === 'video'));
    try { url = cloudIds.has(provider) ? cloudMediaUrl(value.url, { provider })
      : provider === 'fal' ? falMediaUrl(value.url) : generationUrl(value.url); }
    catch { throw fail('INVALID_RECOVERY_ARGS'); }
    for (const key of url.searchParams.keys()) {
      requireValue(!/^(?:api[_-]?key|key|auth(?:orization)?|(?:(?:access|auth|bearer)[_-]?)?token|credentials?|password|secret)$/i.test(key));
    }
  }
}
function outputKind(mime) {
  if (['image/png', 'image/jpeg', 'image/webp'].includes(mime)) return 'image';
  if (mime === 'video/mp4') return 'video';
  if (mime === 'audio/mpeg') return 'audio';
  if (mime === 'audio/wav') return 'voice';
  throw fail('INVALID_RECOVERY_ARGS');
}
function validMedia(media, kind) {
  const fields = kind === 'image' ? ['width', 'height'] : kind === 'video' ? ['width', 'height', 'duration'] : ['duration', 'sampleRate', 'channels'];
  closed(media, fields, ['codec']);
  const audio = kind === 'voice' || kind === 'audio';
  if (!audio) {
    requireValue(safeInteger(media.width) && safeInteger(media.height)
      && media.width * media.height <= (kind === 'image' ? 16 * 1024 * 1024 : 3840 * 2160));
    if (kind === 'video') requireValue(media.width >= 160 && media.height >= 160 && media.width <= 3840 && media.height <= 3840);
  }
  if (kind !== 'image') requireValue(typeof media.duration === 'number' && Number.isFinite(media.duration)
    && media.duration > 0 && media.duration <= (audio ? 600 : 20 * 60));
  if (audio) requireValue(Number.isInteger(media.sampleRate) && media.sampleRate >= 8000 && media.sampleRate <= 192000 && [1, 2].includes(media.channels));
  if (media.codec !== undefined) requireValue(typeof media.codec === 'string'
    && (kind === 'image' ? ['png', 'mjpeg', 'webp'].includes(media.codec) : kind === 'video' ? media.codec === 'h264' : kind === 'audio' ? media.codec === 'mp3' : /^pcm_[a-z0-9_]{1,24}$/.test(media.codec)));
}
function stageParts(name) {
  const result = typeof name === 'string' && stagePattern.exec(name);
  requireValue(result && uuid.test(result[1]) && safeInteger(Number(result[2])) && uuid.test(result[3]));
  return { candidateId: result[1], epoch: Number(result[2]) };
}
function validReceipt(value, context, directoryId) {
  closed(value, ['version', 'jobId', 'bindingHash', 'checkpointSequence', 'sourceEpoch', 'createdAt', 'expiresAt', 'outputs'], ['remote']);
  requireValue(value.version === 1 && typeof value.jobId === 'string' && uuid.test(value.jobId)
    && value.jobId === directoryId && typeof value.bindingHash === 'string' && sha.test(value.bindingHash)
    && safeInteger(value.checkpointSequence) && safeInteger(value.sourceEpoch));
  requireValue(dateValue(value.expiresAt) > dateValue(value.createdAt));
  if (context) requireValue(value.jobId === context.id && value.bindingHash === context.hash
    && value.sourceEpoch <= context.epoch, value.sourceEpoch > context.epoch ? 'RECOVERY_STALE_EPOCH' : 'RECOVERY_CONFLICT');
  if (value.remote !== undefined) validRemote(value.remote, context);
  requireValue(Array.isArray(value.outputs) && value.outputs.length <= (context?.count || 4)
    && Object.keys(value.outputs).length === value.outputs.length);
  const candidates = new Set();
  let lastIndex = -1;
  for (const output of value.outputs) {
    closed(output, ['index', 'candidateId', 'complete'], ['source', 'relativeStageName', 'bytes', 'sha256', 'mime', 'media']);
    requireValue(Number.isInteger(output.index) && output.index > lastIndex && output.index < (context?.count || 4)
      && typeof output.candidateId === 'string' && uuid.test(output.candidateId) && !candidates.has(output.candidateId)
      && typeof output.complete === 'boolean');
    lastIndex = output.index; candidates.add(output.candidateId);
    if (output.source !== undefined) validSource(output.source, context, value.remote);
    if (output.relativeStageName !== undefined) {
      const part = stageParts(output.relativeStageName);
      requireValue(part.candidateId === output.candidateId && part.epoch <= value.sourceEpoch);
    }
    if (output.complete) {
      requireValue(output.relativeStageName !== undefined && safeInteger(output.bytes) && typeof output.sha256 === 'string' && sha.test(output.sha256));
      const kind = outputKind(output.mime);
      requireValue((!context || kind === context.kind) && output.bytes <= limits[kind]);
      validMedia(output.media, kind);
    } else {
      requireValue(['bytes', 'sha256', 'mime', 'media'].every(key => !Object.hasOwn(output, key)));
    }
  }
  return value;
}
async function at(path) {
  try { return await lstat(path, { bigint: true }); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function directory(path) {
  const info = await at(path);
  if (!info) return null;
  requireValue(info.isDirectory() && !info.isSymbolicLink() && samePath(await realpath(path), path), 'RECOVERY_UNSAFE_PATH');
  return info;
}

/**
 * Private disk authority only. root is <physical data>/generation-recovery, with
 * an existing parent supplied under the engine writer lock. Ancestor aliases are
 * resolved once; below that physical anchor every directory/file is pinned.
 * No provider requests, Store calls, publication, decoder, or credential handling.
 */
export function createGenerationRecovery({ root, now = Date.now, ttlMs = 7 * 24 * 60 * 60 * 1000 }) {
  requireValue(typeof root === 'string' && isAbsolute(root) && !/[\x00-\x1f\x7f]/.test(root)
    && (process.platform !== 'win32' || /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/])/.test(parse(root).root))
    && !root.split(/[\\/]/).some(part => part === '.' || part === '..') && basename(root) === 'generation-recovery'
    && typeof now === 'function' && safeInteger(ttlMs));
  let anchor, rootOwner, rootInit, pruneTail = Promise.resolve(), cursor, pending;
  const owners = new Map(), tails = new Map(), epochs = new Map(), histories = new Map(), tokens = new Map();
  const time = () => timestamp(now());
  async function initialize(create, context, check) {
    if (!anchor) {
      if (!rootInit) rootInit = (async () => {
        const parent = await realpath(dirname(root)), chain = [];
        for (let part = parent; ; part = dirname(part)) { chain.unshift({ path: part, info: await directory(part) }); if (dirname(part) === part) break; }
        requireValue(chain.every(part => part.info), 'RECOVERY_UNSAFE_PATH');
        anchor = { path: join(parent, 'generation-recovery'), chain };
      })().catch(error => { rootInit = undefined; throw error; });
      await rootInit;
    }
    for (const part of anchor.chain) {
      const info = await directory(part.path);
      requireValue(info && sameIdentity(info, part.info), 'RECOVERY_UNSAFE_PATH');
    }
    let info = await directory(anchor.path);
    if (!info && create && !rootOwner) {
      await gate(context, check);
      for (const part of anchor.chain) requireValue(sameIdentity(await directory(part.path), part.info), 'RECOVERY_UNSAFE_PATH');
      live(context);
      try { await mkdir(anchor.path, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      info = await directory(anchor.path);
    }
    requireValue(!rootOwner || (info && sameIdentity(info, rootOwner.info)), 'RECOVERY_UNSAFE_PATH');
    if (!info) return null;
    rootOwner ||= { path: anchor.path, info };
    return rootOwner;
  }
  async function ownerFor(id, create = false, context, check) {
    const base = await initialize(create, context, check);
    if (!base) return null;
    const path = join(base.path, id);
    let info = await directory(path);
    const known = owners.get(id);
    requireValue(!known || (info && sameIdentity(info, known.info)), 'RECOVERY_UNSAFE_PATH');
    if (!info && create) {
      await gate(context, check); await initialize(false); live(context);
      try { await mkdir(path, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      info = await directory(path);
    }
    if (!info) return null;
    const owner = known || { id, path, info };
    owners.set(id, owner);
    return owner;
  }
  async function checkOwner(owner) {
    await initialize(false);
    const info = await directory(owner.path);
    requireValue(info && sameIdentity(info, owner.info), 'RECOVERY_UNSAFE_PATH');
  }
  function live(context) {
    if (!context) return;
    const current = shape(context.job);
    requireValue(current.id === context.id && current.hash === context.hash && current.projectId === context.projectId
      && current.kind === context.kind && current.count === context.count && current.provider === context.provider
      && current.protocol === context.protocol && current.model === context.model, 'RECOVERY_CONFLICT');
    requireValue(current.epoch === context.epoch && (epochs.get(context.id) || 0) <= context.epoch, 'RECOVERY_STALE_EPOCH');
  }
  async function gate(context, check) {
    live(context);
    if (check) await check();
    live(context);
  }
  async function fileInfo(owner, name) {
    await checkOwner(owner);
    const info = await at(join(owner.path, name));
    requireValue(info && info.isFile() && !info.isSymbolicLink() && info.nlink === 1n
      && samePath(await realpath(join(owner.path, name)), join(owner.path, name)), 'RECOVERY_UNSAFE_PATH');
    return info;
  }
  async function fileBytes(owner, name, maximum, expected, context, flush = false) {
    const before = await fileInfo(owner, name);
    requireValue(before.size <= BigInt(maximum) && (!expected || (sameIdentity(before, expected) && before.size === expected.size)), 'RECOVERY_FILE_CHANGED');
    const handle = await open(join(owner.path, name), (flush ? constants.O_RDWR : constants.O_RDONLY) | noFollow);
    try {
      const opened = await handle.stat({ bigint: true });
      requireValue(opened.isFile() && opened.nlink === 1n && unchanged(before, opened), 'RECOVERY_FILE_CHANGED');
      const hasher = createHash('sha256'), buffer = Buffer.alloc(Math.min(maximum + 1, 64 * 1024));
      const chunks = name === receiptName || temporaryPattern.test(name) ? [] : null;
      let length = 0;
      while (true) {
        live(context);
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, maximum + 1 - length), null);
        if (!bytesRead) break;
        length += bytesRead;
        requireValue(length <= maximum, 'RECOVERY_FILE_CHANGED');
        const bytes = buffer.subarray(0, bytesRead);
        hasher.update(bytes); if (chunks) chunks.push(Buffer.from(bytes));
      }
      if (flush) { live(context); await handle.sync(); }
      const after = await fileInfo(owner, name), finished = await handle.stat({ bigint: true });
      requireValue(length === Number(before.size) && finished.nlink === 1n && unchanged(opened, finished) && unchanged(opened, after), 'RECOVERY_FILE_CHANGED');
      live(context);
      return { info: after, bytes: length, sha256: hasher.digest('hex'), data: chunks ? Buffer.concat(chunks) : undefined };
    } finally { await handle.close(); }
  }
  function receiptHistory(value) {
    const remote = value.remote ? [value.remote.id, value.remote.provider, value.remote.model] : null;
    const sources = value.outputs.filter(output => output.source).map(output => [output.index, output.candidateId,
      output.source.kind, output.source.url ?? output.source.remoteId, output.source.timing]);
    const sealed = value.outputs.filter(output => output.complete).map(output => [output.index, output.candidateId,
      output.relativeStageName, output.bytes, output.sha256, output.mime,
      ...['width', 'height', 'duration', 'sampleRate', 'channels', 'codec'].map(key => output.media[key] ?? null)]);
    const signature = createHash('sha256').update(JSON.stringify([value.version, value.jobId, value.bindingHash,
      value.checkpointSequence, value.sourceEpoch, value.createdAt, value.expiresAt, remote,
      value.outputs.map(output => [output.index, output.candidateId, output.relativeStageName ?? null, output.complete]), sources, sealed])).digest('hex');
    const snapshot = { hash: value.bindingHash, createdAt: value.createdAt, expiresAt: value.expiresAt,
      sequence: value.checkpointSequence, epoch: value.sourceEpoch, signature, remote, sources, sealed,
      candidates: value.outputs.map(output => [output.index, output.candidateId]) };
    const previous = histories.get(value.jobId);
    requireValue(!previous || (previous.hash === snapshot.hash && previous.createdAt === snapshot.createdAt
      && previous.expiresAt === snapshot.expiresAt && snapshot.sequence >= previous.sequence && snapshot.epoch >= previous.epoch
      && (snapshot.sequence !== previous.sequence || previous.signature === signature)), 'INVALID_RECOVERY_RECEIPT');
    if (previous) {
      for (const [index, candidateId] of previous.candidates) requireValue(value.outputs.some(output => output.index === index && output.candidateId === candidateId), 'INVALID_RECOVERY_RECEIPT');
      for (const output of previous.sealed) requireValue(sealed.some(item => JSON.stringify(item) === JSON.stringify(output)), 'INVALID_RECOVERY_RECEIPT');
      requireValue(!previous.remote || JSON.stringify(previous.remote) === JSON.stringify(remote), 'INVALID_RECOVERY_RECEIPT');
    }
    return snapshot;
  }
  async function readReceipt(owner, context, name = receiptName, verifyOutputs = true) {
    await checkOwner(owner);
    const info = await at(join(owner.path, name));
    if (!info) { requireValue(!histories.has(owner.id) || name !== receiptName, 'INVALID_RECOVERY_RECEIPT'); return null; }
    requireValue(info.size <= BigInt(receiptLimit), 'INVALID_RECOVERY_RECEIPT');
    const file = await fileBytes(owner, name, receiptLimit, undefined, context);
    let value;
    try { value = validReceipt(JSON.parse(file.data.toString('utf8')), context, owner.id); }
    catch (error) {
      if (['RECOVERY_STALE_EPOCH', 'RECOVERY_CONFLICT'].includes(error.code)) throw error;
      throw fail('INVALID_RECOVERY_RECEIPT');
    }
    for (const output of verifyOutputs ? value.outputs : []) {
      if (output.complete) {
        const bytes = await fileBytes(owner, output.relativeStageName, limits[outputKind(output.mime)], undefined, context);
        requireValue(bytes.bytes === output.bytes && bytes.sha256 === output.sha256, 'RECOVERY_FILE_CHANGED');
      } else if (output.relativeStageName !== undefined && await at(join(owner.path, output.relativeStageName))) {
        const partial = await fileInfo(owner, output.relativeStageName);
        requireValue(partial.size <= BigInt(context ? limits[context.kind] : limits.video), 'RECOVERY_FILE_CHANGED');
      }
    }
    if (name === receiptName) histories.set(value.jobId, receiptHistory(value));
    return { value, info: file.info };
  }
  function nextReceipt(context, previous) {
    const created = previous ? dateValue(previous.createdAt) : time();
    const expires = previous ? dateValue(previous.expiresAt) : timestamp(created + ttlMs);
    const sequence = previous ? previous.checkpointSequence + 1 : 1;
    requireValue(safeInteger(sequence));
    return previous ? { ...structuredClone(previous), checkpointSequence: sequence, sourceEpoch: context.epoch }
      : { version: 1, jobId: context.id, bindingHash: context.hash, checkpointSequence: sequence, sourceEpoch: context.epoch,
        createdAt: new Date(created).toISOString(), expiresAt: new Date(expires).toISOString(), outputs: [] };
  }
  async function removeFile(owner, name, expected, context, guard) {
    await checkOwner(owner);
    const info = await at(join(owner.path, name));
    if (!info) return false;
    requireValue(info.isFile() && !info.isSymbolicLink() && info.nlink === 1n && sameIdentity(info, expected), 'RECOVERY_UNSAFE_PATH');
    guard?.(); live(context); await unlink(join(owner.path, name)); return true;
  }
  function preserveCommitted(previous, value) {
    if (!previous) return;
    const old = previous.value;
    requireValue(old.bindingHash === value.bindingHash && old.createdAt === value.createdAt && old.expiresAt === value.expiresAt
      && (!old.remote || ['id', 'provider', 'model'].every(key => old.remote[key] === value.remote?.[key])), 'INVALID_RECOVERY_RECEIPT');
    for (const prior of old.outputs) {
      const next = value.outputs.find(output => output.index === prior.index && output.candidateId === prior.candidateId);
      requireValue(next, 'INVALID_RECOVERY_RECEIPT');
      if (prior.complete) requireValue(JSON.stringify(prior) === JSON.stringify(next), 'INVALID_RECOVERY_RECEIPT');
    }
  }
  async function writeReceipt(owner, context, value, previous, check) {
    validReceipt(value, context, owner.id);
    preserveCommitted(previous, value);
    const history = receiptHistory(value);
    const data = Buffer.from(JSON.stringify(value));
    requireValue(data.length <= receiptLimit, 'INVALID_RECOVERY_RECEIPT');
    const temporary = `.receipt-${randomUUID()}.tmp`;
    let made, committed = false;
    try {
      await gate(context, check); await checkOwner(owner); live(context);
      const handle = await open(join(owner.path, temporary), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600);
      try {
        made = await handle.stat({ bigint: true });
        requireValue(made.isFile() && made.nlink === 1n, 'RECOVERY_UNSAFE_PATH');
        await gate(context, check); await handle.writeFile(data); await handle.sync();
      } finally { await handle.close(); }
      const stored = await fileBytes(owner, temporary, receiptLimit, undefined, context);
      requireValue(stored.bytes === data.length && stored.sha256 === createHash('sha256').update(data).digest('hex') && sameIdentity(stored.info, made), 'RECOVERY_FILE_CHANGED');
      const target = await at(join(owner.path, receiptName));
      requireValue(previous ? target && target.isFile() && target.nlink === 1n && unchanged(target, previous.info) : !target, 'RECOVERY_CONFLICT');
      const sealed = [];
      for (const output of value.outputs) if (output.complete) {
        const actual = await fileBytes(owner, output.relativeStageName, limits[outputKind(output.mime)], undefined, context);
        requireValue(actual.bytes === output.bytes && actual.sha256 === output.sha256, 'RECOVERY_FILE_CHANGED');
        sealed.push({ name: output.relativeStageName, info: actual.info });
      }
      await gate(context, check);
      for (const output of sealed) requireValue(unchanged(await fileInfo(owner, output.name), output.info), 'RECOVERY_FILE_CHANGED');
      // Same-size rewrites may share a filesystem timestamp, including on Windows.
      const staged = await fileBytes(owner, temporary, receiptLimit, stored.info, context);
      requireValue(unchanged(staged.info, stored.info) && staged.sha256 === stored.sha256, 'RECOVERY_FILE_CHANGED');
      const destination = await at(join(owner.path, receiptName));
      requireValue(previous ? destination && destination.isFile() && !destination.isSymbolicLink() && destination.nlink === 1n
        && unchanged(destination, previous.info) : !destination, 'RECOVERY_CONFLICT');
      await checkOwner(owner); live(context);
      // This rename is the receipt commit point. No post-commit cleanup can undo
      // it or turn a successful checkpoint into a failed uncommitted candidate.
      await rename(join(owner.path, temporary), join(owner.path, receiptName));
      committed = true;
      histories.set(value.jobId, history);
      return structuredClone(value);
    } finally {
      if (!committed && made) await removeFile(owner, temporary, made, context).catch(() => {});
    }
  }
  function expired(value) { requireValue(!value || time() < dateValue(value.expiresAt), 'RECOVERY_EXPIRED'); }
  function outputEntry(value, index, count) {
    requireValue(Number.isInteger(index) && index >= 0 && index < count);
    let output = value.outputs.find(item => item.index === index);
    if (!output) { output = { index, candidateId: randomUUID(), complete: false }; value.outputs.push(output); value.outputs.sort((a, b) => a.index - b.index); }
    return output;
  }
  function tokenFor(value, context) {
    const token = tokens.get(value);
    requireValue(token && token.jobId === context.id && token.epoch === context.epoch && token.hash === context.hash, 'RECOVERY_STALE_EPOCH');
    return token;
  }
  function enqueue(id, work) {
    const task = (tails.get(id) || Promise.resolve()).catch(() => {}).then(work);
    tails.set(id, task);
    task.finally(() => { if (tails.get(id) === task) tails.delete(id); }).catch(() => {});
    return task;
  }
  async function safe(work) {
    try { return await work(); }
    catch (error) { throw fail(Object.hasOwn(messages, error?.code) ? error.code : 'RECOVERY_PERSISTENCE_FAILED'); }
  }
  function operation(job, epoch, check, work) {
    return safe(async () => {
      const context = shape(job);
      requireValue(epoch === context.epoch && (epochs.get(context.id) || 0) <= epoch, 'RECOVERY_STALE_EPOCH');
      requireValue(check === undefined || typeof check === 'function');
      epochs.set(context.id, epoch);
      for (const [token, item] of tokens) if (item.jobId === context.id && item.epoch < epoch) tokens.delete(token);
      return enqueue(context.id, async () => { await gate(context, check); return work(context); });
    });
  }
  async function cleanupEntry(plan, entry) {
    const { owner, receipt, context, retain, summary } = plan;
    await checkOwner(owner); live(context);
    requireValue(unchanged(await fileInfo(owner, receiptName), plan.receiptInfo), 'RECOVERY_CONFLICT');
    const info = await at(join(owner.path, entry.name));
    if (!info) return;
    const part = stagePattern.exec(entry.name), temporary = temporaryPattern.exec(entry.name);
    const known = part && uuid.test(part[1]) && uuid.test(part[3]) && safeInteger(Number(part[2]))
      && Number(part[2]) <= (context?.epoch || receipt.sourceEpoch) && receipt.outputs.some(output => output.candidateId === part[1]);
    if (entry.name === receiptName) return;
    const sealed = receipt.outputs.find(output => output.complete && output.relativeStageName === entry.name);
    if (sealed) {
      try {
        const actual = await fileBytes(owner, entry.name, limits[outputKind(sealed.mime)], undefined, context);
        requireValue(actual.bytes === sealed.bytes && actual.sha256 === sealed.sha256, 'RECOVERY_FILE_CHANGED');
      } catch { summary.preserved++; summary.errors.push({ jobId: owner.id, code: 'RECOVERY_FILE_CHANGED' }); return; }
    }
    if (known && retain && sealed) return;
    if (temporary && uuid.test(temporary[1])) {
      try {
        const staged = await readReceipt(owner, context, entry.name, false);
        if (!staged || staged.value.bindingHash !== receipt.bindingHash
          || staged.value.createdAt !== receipt.createdAt || staged.value.expiresAt !== receipt.expiresAt) { summary.preserved++; return; }
      } catch { summary.preserved++; return; }
    } else if (!known) { summary.preserved++; return; }
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n) { summary.preserved++; summary.errors.push({ jobId: owner.id, code: 'RECOVERY_UNSAFE_PATH' }); return; }
    if (info.size > BigInt(context ? limits[context.kind] : limits.video)) { summary.preserved++; summary.errors.push({ jobId: owner.id, code: 'RECOVERY_FILE_CHANGED' }); return; }
    plan.guard?.();
    if (await removeFile(owner, entry.name, info, context, plan.guard)) summary.removedFiles++;
  }
  const summaryFor = () => ({ scanned: 0, removedFiles: 0, removedDirectories: 0, preserved: 0, errors: [] });
  async function finishCleanup(plan) {
    const { owner, context, receipt, retain, summary } = plan;
    live(context); await checkOwner(owner);
    if (!retain) {
      const current = await fileInfo(owner, receiptName);
      requireValue(unchanged(current, plan.receiptInfo), 'RECOVERY_CONFLICT');
      plan.guard?.();
      if (await removeFile(owner, receiptName, current, context, plan.guard)) summary.removedFiles++;
      histories.delete(owner.id);
      for (const [token, item] of tokens) if (item.jobId === owner.id) tokens.delete(token);
      live(context);
      try { await checkOwner(owner); plan.guard?.(); live(context); await rmdir(owner.path); owners.delete(owner.id); summary.removedDirectories++; }
      catch (error) { if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
    }
  }
  async function cleanupPlan(owner, context, read, retain, summary) {
    let receipt = read.value, receiptInfo = read.info;
    if (retain && receipt.outputs.some(output => !output.complete && output.relativeStageName)) {
      const value = nextReceipt(context, receipt);
      for (const output of value.outputs) if (!output.complete) delete output.relativeStageName;
      receipt = await writeReceipt(owner, context, value, read);
      receiptInfo = await fileInfo(owner, receiptName);
    }
    for (const [token, item] of tokens) if (item.jobId === owner.id) tokens.delete(token);
    return { owner, context, receipt, receiptInfo, retain, summary };
  }

  return {
    async read({ job }) {
      return safe(async () => {
        const context = shape(job);
        requireValue((epochs.get(context.id) || 0) <= context.epoch, 'RECOVERY_STALE_EPOCH');
        epochs.set(context.id, context.epoch);
        return enqueue(context.id, async () => {
          live(context);
          const owner = await ownerFor(context.id);
          const result = owner ? await readReceipt(owner, context) : null;
          live(context); return result ? structuredClone(result.value) : null;
        });
      });
    },
    async checkpoint({ job, epoch, event, check }) {
      return operation(job, epoch, check, async context => {
        requireValue(object(event));
        const input = structuredClone(event);
        if (input.kind === 'remote') { closed(input, ['kind', 'remote']); validRemote(input.remote, context); }
        else { closed(input, ['kind', 'outputs']); requireValue(input.kind === 'output_sources' && Array.isArray(input.outputs)
          && (mediaBatch(job) ? input.outputs.length >= 1 && input.outputs.length <= context.count : input.outputs.length === context.count)
          && Object.keys(input.outputs).length === input.outputs.length); }
        const owner = await ownerFor(context.id, true, context, check), previous = await readReceipt(owner, context);
        expired(previous?.value);
        const value = nextReceipt(context, previous?.value);
        if (input.kind === 'remote') {
          requireValue(!value.remote || ['id', 'provider', 'model'].every(key => value.remote[key] === input.remote[key]), 'RECOVERY_CONFLICT');
          value.remote = input.remote;
        } else {
          const seen = new Set();
          if (mediaBatch(job)) requireValue(!value.outputs.length || value.outputs.length === input.outputs.length, 'RECOVERY_CONFLICT');
          for (const item of input.outputs) {
            closed(item, ['index'], ['source']);
            requireValue(item.index < input.outputs.length);
            requireValue(!seen.has(item.index)); seen.add(item.index);
            const output = outputEntry(value, item.index, context.count);
            if (item.source !== undefined) {
              validSource(item.source, context, value.remote);
              if (!output.complete) output.source = item.source;
            }
          }
        }
        return writeReceipt(owner, context, value, previous, check);
      });
    },
    async allocateOutput({ job, epoch, index, check }) {
      return operation(job, epoch, check, async context => {
        requireValue(Number.isInteger(index) && index >= 0 && index < context.count);
        const owner = await ownerFor(context.id, true, context, check), previous = await readReceipt(owner, context);
        expired(previous?.value);
        const value = nextReceipt(context, previous?.value);
        if (mediaBatch(job)) requireValue(index < (value.outputs.length || 1));
        const output = outputEntry(value, index, context.count);
        requireValue(!output.complete, 'RECOVERY_OUTPUT_COMPLETE');
        for (const [token, item] of tokens) if (item.jobId === context.id && item.epoch === epoch && item.index === index) {
          requireValue(item.name === output.relativeStageName && sameIdentity(await fileInfo(owner, item.name), item.info), 'RECOVERY_FILE_CHANGED');
          return { token, path: join(owner.path, item.name), candidateId: output.candidateId };
        }
        const name = `output-${output.candidateId}-e${epoch}-${randomUUID()}.bin`;
        await gate(context, check); await checkOwner(owner); live(context);
        const handle = await open(join(owner.path, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600);
        let info;
        try { info = await handle.stat({ bigint: true }); requireValue(info.isFile() && info.nlink === 1n, 'RECOVERY_UNSAFE_PATH'); await handle.sync(); }
        finally { await handle.close(); }
        output.relativeStageName = name;
        try { await writeReceipt(owner, context, value, previous, check); }
        catch (error) { await removeFile(owner, name, info, context).catch(() => {}); throw error; }
        const token = randomUUID();
        tokens.set(token, { jobId: context.id, hash: context.hash, epoch, index, name, info });
        return { token, path: join(owner.path, name), candidateId: output.candidateId };
      });
    },
    async sealOutput({ job, epoch, token, bytes, sha256, mime, media, check }) {
      return operation(job, epoch, check, async context => {
        const owned = tokenFor(token, context), kind = outputKind(mime);
        requireValue(kind === context.kind && safeInteger(bytes) && bytes <= limits[kind] && typeof sha256 === 'string' && sha.test(sha256));
        validMedia(media, kind);
        const owner = await ownerFor(context.id), previous = owner && await readReceipt(owner, context);
        requireValue(previous, 'INVALID_RECOVERY_RECEIPT');
        const current = previous.value.outputs.find(output => output.index === owned.index);
        requireValue(current && !current.complete && current.relativeStageName === owned.name, 'RECOVERY_STALE_EPOCH');
        const actual = await fileBytes(owner, owned.name, limits[kind], undefined, context, true);
        requireValue(sameIdentity(actual.info, owned.info) && actual.bytes === bytes && actual.sha256 === sha256, 'RECOVERY_FILE_CHANGED');
        await gate(context, check);
        const after = await fileInfo(owner, owned.name);
        requireValue(unchanged(actual.info, after), 'RECOVERY_FILE_CHANGED');
        const value = nextReceipt(context, previous.value), output = value.outputs.find(item => item.index === owned.index);
        Object.assign(output, { complete: true, bytes, sha256, mime, media: structuredClone(media) });
        const result = await writeReceipt(owner, context, value, previous, check);
        tokens.delete(token); return result;
      });
    },
    async discardPartial({ job, epoch, token }) {
      return operation(job, epoch, undefined, async context => {
        const owned = tokenFor(token, context), owner = await ownerFor(context.id), previous = owner && await readReceipt(owner, context);
        requireValue(previous, 'INVALID_RECOVERY_RECEIPT');
        const output = previous.value.outputs.find(item => item.index === owned.index);
        requireValue(output && !output.complete && output.relativeStageName === owned.name, 'RECOVERY_STALE_EPOCH');
        const info = await fileInfo(owner, owned.name);
        requireValue(sameIdentity(info, owned.info), 'RECOVERY_FILE_CHANGED');
        const value = nextReceipt(context, previous.value);
        delete value.outputs.find(item => item.index === owned.index).relativeStageName;
        await writeReceipt(owner, context, value, previous);
        tokens.delete(token); await removeFile(owner, owned.name, info, context);
      });
    },
    async removeOwned({ job, reason, preservePublished = true }) {
      requireValue(['completed', 'cancel', 'close', 'expired'].includes(reason) && preservePublished === true);
      return operation(job, job?.generation?.execution?.epoch, undefined, async context => {
        if (reason === 'completed') requireValue(job.status === 'completed', 'RECOVERY_CONFLICT');
        if (reason === 'expired') requireValue(!['queued', 'running'].includes(job.status), 'RECOVERY_CONFLICT');
        const summary = summaryFor(), owner = await ownerFor(context.id);
        if (!owner) return summary;
        const read = await readReceipt(owner, context, receiptName, false);
        if (!read) { summary.preserved++; return summary; }
        if (reason === 'expired') requireValue(time() >= dateValue(read.value.expiresAt), 'INVALID_RECOVERY_ARGS');
        const plan = await cleanupPlan(owner, context, read, ['cancel', 'close'].includes(reason), summary);
        const entries = await opendir(owner.path, { bufferSize: 1 });
        try {
          for (let entry; (entry = await entries.read());) {
            requireValue(++summary.scanned <= 256, 'RECOVERY_UNSAFE_PATH');
            await cleanupEntry(plan, entry);
          }
        } finally { await entries.close(); }
        await finishCleanup(plan); return summary;
      });
    },
    async prune({ jobs, activeJobIds, now: atTime = time(), entryBudget = 128 }) {
      const task = pruneTail.catch(() => {}).then(() => safe(async () => {
        requireValue(Array.isArray(jobs) && (activeJobIds instanceof Set || Array.isArray(activeJobIds))
          && Number.isInteger(entryBudget) && entryBudget >= 1 && entryBudget <= 128);
        timestamp(atTime);
        requireValue(jobs.every(job => object(job) && typeof job.id === 'string' && uuid.test(job.id))
          && new Set(jobs.map(job => job.id)).size === jobs.length
          && [...activeJobIds].every(id => typeof id === 'string' && uuid.test(id)));
        const currentJob = id => jobs.find(job => job.id === id), summary = summaryFor();
        const active = id => (activeJobIds instanceof Set ? activeJobIds.has(id) : activeJobIds.includes(id))
          || ['queued', 'running'].includes(currentJob(id)?.status);
        const protect = plan => {
          plan.guard = () => {
            requireValue(!active(plan.owner.id), 'RECOVERY_CONFLICT');
            const current = currentJob(plan.owner.id);
            if (plan.context) {
              requireValue(current, 'RECOVERY_CONFLICT');
              const fresh = shape(current);
              requireValue(fresh.hash === plan.context.hash && fresh.epoch === plan.context.epoch
                && fresh.projectId === plan.context.projectId && fresh.kind === plan.context.kind
                && fresh.count === plan.context.count && fresh.protocol === plan.context.protocol
                && fresh.provider === plan.context.provider && fresh.model === plan.context.model, 'RECOVERY_CONFLICT');
            } else requireValue(!current, 'RECOVERY_CONFLICT');
             const expiresAt = dateValue(plan.receipt.expiresAt);
              requireValue(plan.retain
                ? ['failed', 'cancelled'].includes(current?.status) && atTime < expiresAt
               : current?.status === 'completed' || atTime >= expiresAt, 'RECOVERY_CONFLICT');
          };
          return plan;
        };
        if (!await initialize(false)) return { ...summary, more: false };
        cursor ||= await opendir(rootOwner.path, { bufferSize: 1 });
        while (summary.scanned < entryBudget) {
          if (pending) {
            const plan = protect(pending), current = currentJob(plan.owner.id);
            if (active(plan.owner.id) || (current && plan.context?.epoch !== current.generation?.execution?.epoch)) {
              await plan.entries.close(); pending = undefined; summary.preserved++; continue;
            }
            plan.summary = summary;
            try {
              const entry = await plan.entries.read();
              if (entry) { summary.scanned++; await enqueue(plan.owner.id, () => cleanupEntry(plan, entry)); }
              else { await plan.entries.close(); pending = undefined; await enqueue(plan.owner.id, () => finishCleanup(plan)); }
            } catch (error) {
              await plan.entries.close().catch(() => {}); pending = undefined;
              summary.errors.push({ jobId: plan.owner.id, code: Object.hasOwn(messages, error.code) ? error.code : 'RECOVERY_PERSISTENCE_FAILED' });
            }
            continue;
          }
          const entry = await cursor.read();
          if (!entry) { await cursor.close(); cursor = undefined; break; }
          summary.scanned++;
          if (!uuid.test(entry.name) || !entry.isDirectory() || entry.isSymbolicLink() || active(entry.name)) { summary.preserved++; continue; }
          try {
            pending = await enqueue(entry.name, async () => {
              const owner = await ownerFor(entry.name), job = currentJob(entry.name), context = job ? shape(job) : undefined;
              const read = owner && await readReceipt(owner, context, receiptName, false);
               if (!read) { summary.preserved++; return undefined; }
               const unexpired = atTime < dateValue(read.value.expiresAt);
                const failedPartialCleanup = ['failed', 'cancelled'].includes(job?.status) && unexpired;
               if (job?.status !== 'completed' && !failedPartialCleanup && unexpired) { summary.preserved++; return undefined; }
               if (context) { live(context); epochs.set(context.id, Math.max(epochs.get(context.id) || 0, context.epoch)); }
               const plan = await cleanupPlan(owner, context, read, failedPartialCleanup, summary);
              const protectedPlan = protect(plan);
              protectedPlan.guard();
              return { ...protectedPlan, entries: await opendir(owner.path, { bufferSize: 1 }) };
            });
          } catch (error) { summary.errors.push({ jobId: entry.name, code: Object.hasOwn(messages, error.code) ? error.code : 'RECOVERY_PERSISTENCE_FAILED' }); }
        }
        return { ...summary, more: Boolean(cursor || pending) };
      }));
      pruneTail = task; return task;
    },
  };
}
