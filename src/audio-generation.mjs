import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { FAL_BASE, falMediaUrl, runFalQueue, resumeFalQueue, validateFalRemote } from './fal-generation.mjs';
import { runMediaProcess } from './media/index.mjs';

// Official endpoint OpenAPIs checked 2026-12-12:
// https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=elevenlabs/music/v2.5
// https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=elevenlabs/sound-effects/v3
// These are EAC's prompt-only profiles. Defaults for length/instrumental and the
// fixed MP3 format are local choices, not all of the provider's capabilities.
const profiles = {
  music: { kind: 'music', model: 'elevenlabs/music/v2.5', maximumText: 4100,
    seconds: { min: 3, max: 600, default: 30 }, forceInstrumental: { default: true }, outputFormat: 'mp3_44100_128' },
  sfx: { kind: 'sfx', model: 'elevenlabs/sound-effects/v3', maximumText: 450,
    seconds: { min: 0.5, max: 30, default: 5 }, promptInfluence: { min: 0, max: 1, default: 0.3 },
    loop: { default: false }, outputFormat: 'mp3_44100_128' },
};
// Local acceptance/resource limits, not provider promises about returned media.
const maximumBytes = 64 * 1024 * 1024;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
class AudioError extends Error {}
const profileFor = kind => Object.hasOwn(profiles, kind) ? profiles[kind] : undefined;
const credentialId = (model, key) => createHash('sha256').update(JSON.stringify(['audio', FAL_BASE, model, key])).digest('hex');
function checkAbort(signal) {
  if (signal?.aborted) throw new DOMException(signal.reason?.name === 'TimeoutError'
    ? '云端音频任务超过 10 分钟' : '云端音频任务已取消', signal.reason?.name === 'TimeoutError' ? 'TimeoutError' : 'AbortError');
}
export function validateAudioSettings(settings = {}) {
  const key = settings?.audioApiKey === undefined ? '' : settings.audioApiKey;
  if (typeof key !== 'string' || key.length > 4096 || /[\x00-\x1f\x7f]/.test(key)) throw new AudioError('云端音乐与音效 API Key 无效');
  return key.trim();
}
async function requireAudioMedia(signal) {
  const results = await Promise.allSettled(['ffmpeg', 'ffprobe'].map(name => runMediaProcess(name, ['-version'],
    { signal, timeout: 5000, maxBytes: 64 * 1024 })));
  checkAbort(signal);
  if (results.some(result => result.status === 'rejected')) throw new AudioError('云端音乐与音效需要本机 FFmpeg 和 FFprobe，请安装后重新提交');
}
export async function audioGenerationStatus(settings) {
  let available = Boolean(validateAudioSettings(settings));
  let detail = available ? '已配置 fal 音乐与音效，按服务实际用量计费' : '请在设置中填写独立的音乐与音效 API Key（fal）';
  if (available) {
    try { await requireAudioMedia(); }
    catch (error) { available = false; detail = error.message; }
  }
  return { provider: 'fal', available, profiles: structuredClone(profiles), detail };
}
function normalizeAudio(params, settings, internal = false) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new AudioError('请提供音乐或音效生成参数');
  const profile = profileFor(params.kind);
  if (!profile) throw new AudioError('音频类型须为 music 或 sfx');
  const controls = params.kind === 'music' ? ['forceInstrumental'] : ['promptInfluence', 'loop'];
  const allowed = new Set(['provider', 'kind', 'prompt', 'seconds', ...controls, ...(internal ? ['model', 'credentialId'] : [])]);
  if (Object.keys(params).some(name => !allowed.has(name))) throw new AudioError('包含不支持的音频参数或其他类型的控制项');
  if (params.provider !== undefined && params.provider !== 'fal') throw new AudioError('云端音乐与音效服务须为 fal');
  const key = validateAudioSettings(settings);
  if (!key) throw new AudioError('请在设置中填写独立的音乐与音效 API Key（fal）');
  if (typeof params.prompt !== 'string' || !params.prompt.trim() || Array.from(params.prompt.trim()).length > profile.maximumText) {
    throw new AudioError(`音频描述须为 1 至 ${profile.maximumText} 字`);
  }
  const seconds = params.seconds === undefined ? profile.seconds.default : params.seconds;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < profile.seconds.min || seconds > profile.seconds.max) {
    throw new AudioError(`音频时长须为 ${profile.seconds.min} 至 ${profile.seconds.max} 秒`);
  }
  let relevant;
  if (params.kind === 'music') {
    const forceInstrumental = params.forceInstrumental === undefined ? true : params.forceInstrumental;
    if (typeof forceInstrumental !== 'boolean') throw new AudioError('纯音乐选项须为布尔值');
    relevant = { forceInstrumental };
  } else {
    const promptInfluence = params.promptInfluence === undefined ? 0.3 : params.promptInfluence;
    const loop = params.loop === undefined ? false : params.loop;
    if (typeof promptInfluence !== 'number' || !Number.isFinite(promptInfluence) || promptInfluence < 0 || promptInfluence > 1) throw new AudioError('提示词影响须为 0 至 1');
    if (typeof loop !== 'boolean') throw new AudioError('音效循环选项须为布尔值');
    relevant = { promptInfluence, loop };
  }
  const prepared = { provider: 'fal', kind: params.kind, model: profile.model, prompt: params.prompt.trim(), seconds,
    ...relevant, credentialId: credentialId(profile.model, key) };
  if (internal && (params.provider !== 'fal' || params.model !== prepared.model || params.credentialId !== prepared.credentialId)) {
    throw new AudioError('云端音频设置已变化，请重新提交任务');
  }
  return prepared;
}
export function prepareAudioGeneration(params = {}, settings) {
  // Only the execution path accepts the model/credential identity produced here.
  return normalizeAudio(params, settings);
}
async function digest(path, signal) {
  checkAbort(signal);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  checkAbort(signal);
  return hash.digest('hex');
}
function validMetadata(candidate) {
  const profile = profileFor(candidate?.kind), rate = candidate?.sampleRate;
  // MP3 stores complete frames. Allow at most two frames for encoder delay and
  // final-frame padding at the measured rate (about 52 ms at our 44.1 kHz format).
  // This is container acceptance slack, never a requested-duration guarantee.
  const padding = 2 * (rate <= 24000 ? 576 : 1152) / rate;
  return profile && candidate.model === profile.model && [1, 2].includes(candidate.channels)
    && Number.isInteger(rate) && rate >= 8000 && rate <= 48000
    && Number.isFinite(candidate.duration) && candidate.duration > 0 && candidate.duration <= profile.seconds.max + padding;
}
export async function verifyAudioCandidate(candidate, signal) {
  try {
    checkAbort(signal);
    if (typeof candidate?.path !== 'string' || !isAbsolute(candidate.path) || !validMetadata(candidate)
      || !Number.isInteger(candidate.bytes) || candidate.bytes <= 0 || candidate.bytes > maximumBytes
      || typeof candidate.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(candidate.sha256)) throw new AudioError('音频候选已变化，请重新生成');
    const info = await fs.lstat(candidate.path);
    if (!info.isFile() || info.size !== candidate.bytes || await digest(candidate.path, signal) !== candidate.sha256) throw new AudioError('音频候选已变化，请重新生成');
    checkAbort(signal);
  } catch {
    checkAbort(signal);
    throw new AudioError('音频候选已变化或不可读取，请重新生成');
  }
}
async function absent(path) {
  try { await fs.lstat(path); return false; }
  catch (error) { if (error.code === 'ENOENT') return true; throw error; }
}
export async function discardAudioCandidate(job) {
  const directory = job?.audioOutputDir;
  // Never derive cleanup from current settings or a result-supplied path. Reject
  // linked parents as well as a linked publication directory before removing it.
  if (typeof directory !== 'string' || !isAbsolute(directory) || directory.split(/[\\/]/).some(part => part === '.' || part === '..')
    || !uuid.test(job.id) || !uuid.test(job.projectId) || basename(directory) !== 'audio-generation'
    || basename(dirname(directory)) !== job.id || basename(dirname(dirname(directory))) !== job.projectId) return;
  try {
    for (const path of [directory, dirname(directory), dirname(dirname(directory))]) {
      const info = await fs.lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) return;
    }
    const actual = await fs.realpath(directory), normalized = resolve(directory);
    if (process.platform === 'win32' ? actual.toLowerCase() !== normalized.toLowerCase() : actual !== normalized) return;
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === 'candidate.mp3' && !entry.isDirectory()) await fs.rm(join(directory, entry.name), { force: true });
      else if (entry.isDirectory() && !entry.isSymbolicLink() && /^\.stage-[A-Za-z0-9]{6}$/.test(entry.name)) {
        await fs.rm(join(directory, entry.name), { recursive: true, force: true });
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw new AudioError('音频候选文件清理失败，请检查任务目录');
  }
}

// The recovery port owns remote IDs, private download sources and sealed copies.
// Only the initial action may submit a paid request.
export async function generateAudioCandidate({ params, settings, outputDir, signal, onRemote, falOptions = {}, port, remote, receipt }) {
  const checked = normalizeAudio(params, settings, true), key = validateAudioSettings(settings);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)].filter(Boolean));
  const saved = receipt?.outputs?.[0], original = receipt?.remote ?? remote;
  if (receipt && (!port || receipt.outputs?.length !== 1 || saved?.index !== 0 || !uuid.test(saved.candidateId)
    || !original || (saved.complete ? !isAbsolute(saved.path || '') || saved.mime !== 'audio/mpeg' : saved.source?.kind !== 'url' || saved.path !== undefined))) {
    throw new AudioError('音频恢复记录无效');
  }
  if (original) {
    if (original.provider !== 'fal' || original.model !== checked.model) throw new AudioError('音频恢复记录无效');
    validateFalRemote({ model: checked.model, id: original.id, key });
  }
  let stage, path, allocation, sealed = false, published = false;
  try {
    checkAbort(deadline);
    // Check both local tools and the private output directory before a paid POST.
    await requireAudioMedia(deadline);
    await fs.mkdir(outputDir, { recursive: true });
    outputDir = await fs.realpath(outputDir);
    path = join(outputDir, 'candidate.mp3');
    if (!await absent(path)) throw new AudioError('音频候选文件已存在，请使用独立任务目录');
    stage = await fs.mkdtemp(join(outputDir, '.stage-'));
    const staged = join(stage, 'candidate.mp3');
    const body = checked.kind === 'music'
      ? { prompt: checked.prompt, music_length_ms: Math.round(checked.seconds * 1000), force_instrumental: checked.forceInstrumental,
        output_format: 'mp3_44100_128', enable_safety_checker: true }
      : { text: checked.prompt, duration_seconds: checked.seconds, prompt_influence: checked.promptInfluence, loop: checked.loop,
        output_format: 'mp3_44100_128', enable_safety_checker: true };
    const queue = { model: checked.model, key, signal: deadline, onRemote,
      request: falOptions.request, pollIntervalMs: falOptions.pollIntervalMs };
    let remoteId = original?.id, source = saved?.source;
    if (!receipt) {
      let response;
      try {
        response = original ? await resumeFalQueue({ ...queue, id: original.id }) : await runFalQueue({ ...queue, body,
          onAccepted: async remote => port?.checkpoint({ kind: 'remote', remote }) });
      } catch (error) {
        checkAbort(deadline);
        if (error.code?.startsWith('GENERATION_') || error.code?.startsWith('RECOVERY_')) throw error;
        throw new AudioError('fal 音频任务失败，请检查模型、密钥、额度或提供方任务状态');
      }
      remoteId = response.id;
      try { source = { kind: 'url', url: falMediaUrl(response.result?.audio?.url, { key }).href }; }
      catch { throw new AudioError('fal 未返回支持的音频候选地址'); }
      await port?.checkpoint({ kind: 'output_sources', outputs: [{ index: 0, source }] });
    }
    let bytes = 0;
    if (saved?.complete) {
      await fs.copyFile(saved.path, staged, fs.constants.COPYFILE_EXCL);
      bytes = saved.bytes;
    } else {
      const url = falMediaUrl(source.url, { key }).href;
      const response = await (falOptions.request || fetch)(url, { signal: deadline, redirect: 'error' });
      if (!response.ok) { await response.body?.cancel(); throw new AudioError(`fal 音频下载失败：HTTP ${response.status}`); }
      if (!response.body) throw new AudioError('fal 未返回音频文件');
      if (Number(response.headers.get('content-length')) > maximumBytes) {
        await response.body.cancel(); throw new AudioError('音频候选超过 64 MiB');
      }
      await pipeline(response.body, new Transform({ transform(chunk, encoding, done) {
        bytes += chunk.length;
        done(bytes > maximumBytes ? new AudioError('音频候选超过 64 MiB') : null, chunk);
      } }), createWriteStream(staged, { flags: 'wx', mode: 0o600 }), { signal: deadline });
    }
    let candidate;
    try {
      // Force MP3 *before* probing untrusted bytes: disguised playlists cannot
      // trigger format autodetection and open nested URLs or unrelated files.
      const input = ['-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mp3', '-f', 'mp3'];
      const probed = await runMediaProcess('ffprobe', ['-v', 'error', ...input,
        '-show_streams', '-show_format', '-of', 'json', staged], { signal: deadline, timeout: 30000, maxBytes: 1024 * 1024 });
      const metadata = JSON.parse(probed.stdout.toString('utf8')), streams = metadata.streams;
      if (!Array.isArray(streams) || streams.length !== 1 || streams[0].codec_type !== 'audio' || streams[0].codec_name !== 'mp3'
        || !metadata.format?.format_name?.split(',').includes('mp3')) throw new Error('Invalid MP3');
      candidate = { kind: checked.kind, path, bytes, duration: Number(metadata.format.duration),
        sampleRate: Number(streams[0].sample_rate), channels: streams[0].channels, model: checked.model, remoteId };
      if (!bytes || !validMetadata(candidate)) throw new Error('Invalid audio metadata');
      const decoded = await runMediaProcess('ffmpeg', ['-nostdin', '-xerror', '-v', 'error', '-nostats', '-progress', 'pipe:1', ...input, '-i', staged,
        '-map', '0:a:0', '-f', 'null', '-'], { signal: deadline, timeout: 60000 });
      // Xing/Info frame counts can lie about duration. Measure the complete
      // decoded output too, so a short advertised length cannot bypass the cap.
      const progress = Object.fromEntries(decoded.stdout.toString('utf8').split(/\r?\n/).map(line => line.split('=', 2)));
      const microseconds = Number(progress.out_time_us);
      if (progress.progress !== 'end' || !Number.isSafeInteger(microseconds) || microseconds <= 0) throw new Error('Invalid decoded duration');
      candidate.duration = microseconds / 1000000;
      if (!validMetadata(candidate)) throw new Error('Invalid decoded duration');
    } catch { checkAbort(deadline); throw new AudioError('音频候选须为可完整解码的 MP3，1–2 声道，且不超过所选类型的时长上限'); }
    candidate.sha256 = await digest(staged, deadline);
    const { duration, sampleRate, channels, sha256 } = candidate;
    if (saved?.complete) {
      if (sha256 !== saved.sha256 || duration !== saved.media?.duration || sampleRate !== saved.media?.sampleRate
        || channels !== saved.media?.channels) throw new AudioError('音频恢复记录无效');
    } else if (port) {
      allocation = await port.output.allocate({ index: 0 });
      await pipeline(createReadStream(staged), createWriteStream(allocation.path, { flags: 'r+' }), { signal: deadline });
      await port.output.seal({ token: allocation.token, bytes, sha256, mime: 'audio/mpeg', media: { duration, sampleRate, channels } });
      sealed = true;
    }
    const info = await fs.lstat(staged);
    if (!info.isFile() || info.size !== bytes) throw new AudioError('音频候选暂存文件已变化');
    checkAbort(deadline);
    if (!await absent(path)) throw new AudioError('音频候选文件已存在，请使用独立任务目录');
    await fs.rename(staged, path);
    published = true;
    checkAbort(deadline);
    await fs.rm(stage, { recursive: true, force: true });
    stage = undefined;
    checkAbort(deadline);
    return candidate;
  } catch (error) {
    // This also runs if cancellation or stage cleanup fails AFTER rename. Never
    // delete a pre-existing destination that this invocation did not publish.
    const cleanup = await Promise.allSettled([
      ...(allocation && !sealed ? [port.output.discardPartial({ token: allocation.token })] : []),
      ...(published ? [fs.rm(path, { force: true })] : []),
      ...(stage ? [fs.rm(stage, { recursive: true, force: true })] : []),
    ]);
    if (cleanup.some(result => result.status === 'rejected')) throw new AudioError('音频候选文件清理失败，请检查任务目录');
    checkAbort(deadline);
    if (error instanceof AudioError || error.code?.startsWith('GENERATION_') || error.code?.startsWith('RECOVERY_')) throw error;
    // Filesystem, transport, body-stream and callback errors may contain secrets,
    // signed URLs or provider response bodies; none are public diagnostics.
    throw new AudioError('音频生成、传输或暂存失败，请检查配置和输出目录');
  }
}
