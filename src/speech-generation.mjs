import { mediaFiles, maxMediaOutputs, saveMediaOutputs, speechTiming, validSpeechTiming } from './generation-outputs.mjs';
import { mkdir, mkdtemp, readdir, realpath, rename, rm, stat, lstat } from 'node:fs/promises';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { basename, dirname, join, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { falMediaUrl, runFalQueue, validateFalRemote, resumeFalQueue } from './fal-generation.mjs';
import { runMediaProcess } from './media/index.mjs';

// Official Kokoro endpoint schemas, checked 2026-12-11. Language is an endpoint,
// not an input field. EAC requires an explicit language/voice and non-empty text.
const language = (id, name, endpoint, voices) => Object.freeze({ id, name, model: `fal-ai/kokoro/${endpoint}`, voices: Object.freeze(voices.split(' ')) });
export const kokoroLanguages = Object.freeze([
  language('en-US', '美式英语', 'american-english', 'af_heart af_alloy af_aoede af_bella af_jessica af_kore af_nicole af_nova af_river af_sarah af_sky am_adam am_echo am_eric am_fenrir am_liam am_michael am_onyx am_puck am_santa'),
  language('zh-CN', '普通话', 'mandarin-chinese', 'zf_xiaobei zf_xiaoni zf_xiaoxiao zf_xiaoyi zm_yunjian zm_yunxi zm_yunxia zm_yunyang'),
  language('en-GB', '英式英语', 'british-english', 'bf_alice bf_emma bf_isabella bf_lily bm_daniel bm_fable bm_george bm_lewis'),
  language('ja-JP', '日语', 'japanese', 'jf_alpha jf_gongitsune jf_nezumi jf_tebukuro jm_kumo'),
  language('hi-IN', '印地语', 'hindi', 'hf_alpha hf_beta hm_omega hm_psi'),
  language('es-ES', '西班牙语', 'spanish', 'ef_dora em_alex em_santa'),
  language('fr-FR', '法语', 'french', 'ff_siwis'),
  language('it-IT', '意大利语', 'italian', 'if_sara im_nicola'),
  language('pt-BR', '巴西葡萄牙语', 'brazilian-portuguese', 'pf_dora pm_alex pm_santa'),
]);
// These are local resource limits, not claimed provider limits.
const maximumText = 5000, maximumBytes = 64 * 1024 * 1024, maximumDuration = 600;
const credentialId = key => createHash('sha256').update(key).digest('hex');
export function validateVoiceSettings(settings) {
  const key = settings.ttsApiKey || '';
  if (typeof key !== 'string' || key.length > 4096 || /[\x00-\x1f\x7f]/.test(key)) throw new Error('云端配音 API Key 无效');
  return key.trim();
}
async function requireVoiceMedia(signal) {
  try {
    await Promise.all(['ffmpeg', 'ffprobe'].map(name => runMediaProcess(name, ['-version'], { signal, timeout: 5000, maxBytes: 64 * 1024 })));
  } catch {
    signal?.throwIfAborted();
    throw new Error('云端配音需要本机 FFmpeg 和 FFprobe，请安装后重新提交');
  }
}
export async function cloudVoiceStatus(settings) {
  const configured = Boolean(validateVoiceSettings(settings));
  let detail = configured ? '已配置 fal Kokoro，按服务实际用量计费' : '请在设置中填写云端配音 API Key（fal）', available = configured;
  if (configured) { try { await requireVoiceMedia(); } catch (error) { detail = error.message; available = false; } }
  return { provider: 'fal', available, languages: kokoroLanguages, maximumText, speed: { min: 0.1, max: 5, default: 1 },
    detail };
}
export function prepareCloudVoice(params = {}, settings) {
  const key = validateVoiceSettings(settings);
  if (!key) throw new Error('请在设置中填写云端配音 API Key（fal）');
  const selected = kokoroLanguages.find(item => item.id === params.language);
  if (!selected) throw new Error('请选择支持的 Kokoro 配音语言');
  if (!selected.voices.includes(params.voice)) throw new Error('音色不属于所选 Kokoro 语言');
  if (typeof params.text !== 'string' || !params.text.trim() || params.text.length > maximumText) throw new Error(`配音文本须为 1 至 ${maximumText} 字（EAC 本地限制）`);
  const speed = params.speed ?? 1;
  if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < 0.1 || speed > 5) throw new Error('Kokoro 语速须为 0.1 至 5');
  return { provider: 'fal', language: selected.id, model: selected.model, voice: params.voice, speed, text: params.text.trim(), credentialId: credentialId(key) };
}
async function digest(path, signal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest('hex');
}
export async function verifyVoiceCandidate(candidate, signal) {
  const info = await stat(candidate.path);
  if (!info.isFile() || info.size !== candidate.bytes || info.size > maximumBytes || await digest(candidate.path, signal) !== candidate.sha256) throw new Error('配音候选已变化，请重新生成');
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export async function discardVoiceCandidate(job) {
  const directory = job.voiceOutputDir;
  if (typeof directory !== 'string' || !uuid.test(job.id) || !uuid.test(job.projectId)
    || basename(directory) !== 'voice-generation' || basename(dirname(directory)) !== job.id
    || basename(dirname(dirname(directory))) !== job.projectId) return;
  const entries = await readdir(directory, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  for (const entry of entries) {
    if (/^candidate(?:-[2-4])?\.wav$/.test(entry.name) && !entry.isDirectory()) await rm(join(directory, entry.name), { force: true });
    else if (entry.isDirectory() && /^\.stage-[A-Za-z0-9]{6}$/.test(entry.name)) await rm(join(directory, entry.name), { recursive: true, force: true });
  }
}
function voiceRecoveryUnavailable() { return Object.assign(new Error('此配音任务没有可用的恢复材料'), { code: 'RECOVERY_UNAVAILABLE' }); }
function originalVoiceParams(params) {
  const selected = kokoroLanguages.find(item => item.id === params?.language);
  if (!selected || params.provider !== 'fal' || params.model !== selected.model || !selected.voices.includes(params.voice)
    || typeof params.text !== 'string' || !params.text.trim() || params.text.length > maximumText
    || typeof params.speed !== 'number' || !Number.isFinite(params.speed) || params.speed < 0.1 || params.speed > 5) throw voiceRecoveryUnavailable();
  return { ...params };
}
function voiceRemote(params, remote, key) {
  if (remote?.provider !== 'fal' || remote.model !== params.model) throw voiceRecoveryUnavailable();
  return validateFalRemote({ id: remote.id, model: params.model, key });
}
export async function validateGeneratedVoice(path, signal) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > maximumBytes) throw new Error();
    // Force WAV before any probe/decode of untrusted bytes, including recovery
    // copies. A disguised playlist cannot fetch nested URLs or local files.
    const probed = await runMediaProcess('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', 'wav', '-f', 'wav',
      '-show_streams', '-show_format', '-of', 'json', path], { signal, timeout: 30000, maxBytes: 1024 * 1024 });
    const metadata = JSON.parse(probed.stdout.toString('utf8')), streams = metadata.streams || [], duration = Number(metadata.format?.duration);
    const audio = streams.filter(stream => stream.codec_type === 'audio');
    if (audio.length !== 1 || streams.length !== 1 || !metadata.format?.format_name?.split(',').includes('wav') || !/^pcm_/.test(audio[0].codec_name)
      || !Number.isFinite(duration) || duration <= 0 || duration > maximumDuration || ![1, 2].includes(audio[0].channels)
      || !Number.isInteger(Number(audio[0].sample_rate)) || Number(audio[0].sample_rate) < 8000 || Number(audio[0].sample_rate) > 192000) throw new Error();
    await runMediaProcess('ffmpeg', ['-nostdin', '-xerror', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', 'wav', '-f', 'wav', '-i', path,
      '-map', '0:a:0', '-f', 'null', '-'], { signal, timeout: 60000 });
    return { bytes: info.size, sha256: await digest(path, signal), mime: 'audio/wav', media: { duration, sampleRate: Number(audio[0].sample_rate), channels: audio[0].channels } };
  } catch { signal?.throwIfAborted(); throw new Error('配音候选须为可解码的 PCM WAV，1–2 声道，时长不超过 10 分钟'); }
}
async function transferVoice(body, path, signal, allocated = false) {
  let bytes = 0;
  try {
    await pipeline(body, new Transform({ transform(chunk, encoding, done) {
      bytes += chunk.length; done(bytes > maximumBytes ? new Error() : null, chunk);
    } }), createWriteStream(path, { flags: allocated ? constants.O_RDWR | (constants.O_NOFOLLOW || 0) : 'wx', mode: 0o600 }), { signal });
  } catch { signal.throwIfAborted(); throw new Error(bytes > maximumBytes ? '配音候选超过 64 MB' : '配音文件传输或暂存失败，请检查网络与输出目录'); }
  if (!bytes) throw new Error('fal 未返回配音文件');
}
async function checkSealedVoice(output, port, signal) {
  if (!port || !isAbsolute(output.path || '') || !uuid.test(output.candidateId || '') || !Number.isInteger(output.bytes) || output.bytes <= 0
    || output.bytes > maximumBytes || !/^[a-f0-9]{64}$/.test(output.sha256 || '') || output.mime !== 'audio/wav') throw voiceRecoveryUnavailable();
  try {
    const info = await lstat(output.path);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error();
    await verifyVoiceCandidate(output, signal);
  } catch { signal.throwIfAborted(); throw new Error('配音恢复文件已变化或不可读取'); }
}
async function saveVoiceOutput({ params, settings = {}, outputDir, signal, falOptions = {}, port, output, remoteId }) {
  let stage, allocation, sealed = false, path, published = false;
  const publicationStage = async () => {
    try { await mkdir(outputDir, { recursive: true }); outputDir = await realpath(outputDir); stage = await mkdtemp(join(outputDir, '.stage-')); path = join(outputDir, output.index ? `candidate-${output.index + 1}.wav` : 'candidate.wav'); }
    catch { throw Object.assign(new Error('无法创建配音输出目录'), { code: 'GENERATION_SAVE_FAILED' }); }
    return join(stage, 'candidate.wav');
  };
  try {
    let staged;
    if (!port) staged = await publicationStage();
    if (output.complete) {
      await checkSealedVoice(output, port, signal);
    } else {
      if (port) {
        allocation = await port.output.allocate({ index: output.index });
        if (!allocation || typeof allocation.token !== 'string' || !allocation.token || !isAbsolute(allocation.path || '')) throw voiceRecoveryUnavailable();
        signal.throwIfAborted();
      }
      const url = falMediaUrl(output.source?.url, { key: validateVoiceSettings(settings) }).href;
      let response;
      try { signal.throwIfAborted(); response = await (falOptions.request || fetch)(url, { signal, redirect: 'error' }); }
      catch { signal.throwIfAborted(); throw new Error('fal 配音下载连接失败'); }
      if (!response.ok) { await response.body?.cancel(); throw new Error(`fal 配音下载失败：HTTP ${response.status}`); }
      if (!response.body) throw new Error('fal 未返回配音文件');
      if (Number(response.headers.get('content-length')) > maximumBytes) { await response.body.cancel(); throw new Error('配音候选超过 64 MB'); }
      await transferVoice(response.body, allocation?.path || staged, signal, !!allocation);
    }
    const rawPath = output.complete ? output.path : allocation?.path || staged, checked = await validateGeneratedVoice(rawPath, signal);
    if (output.complete && (checked.bytes !== output.bytes || checked.sha256 !== output.sha256 || checked.media.duration !== output.media?.duration
      || checked.media.sampleRate !== output.media?.sampleRate || checked.media.channels !== output.media?.channels)) throw new Error('配音恢复文件的媒体信息不匹配');
    if (allocation) {
      signal.throwIfAborted(); await port.output.seal({ token: allocation.token, ...checked }); sealed = true; signal.throwIfAborted();
    }
    if (port) {
      staged = await publicationStage();
      await transferVoice(createReadStream(rawPath, { signal }), staged, signal);
      if (await digest(staged, signal) !== checked.sha256) throw new Error('配音发布副本校验失败');
      const copy = await validateGeneratedVoice(staged, signal);
      if (copy.bytes !== checked.bytes || copy.sha256 !== checked.sha256) throw new Error('配音发布副本校验失败');
    }
    signal.throwIfAborted();
    try {
      let existing;
      try { existing = await lstat(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (existing && port) {
        if (!existing.isFile() || existing.isSymbolicLink() || existing.size !== checked.bytes || await digest(path, signal) !== checked.sha256) throw new Error();
      } else { await rename(staged, path); published = true; }
    } catch { signal.throwIfAborted(); throw Object.assign(new Error('配音候选发布失败或目标已存在不同内容'), { code: 'GENERATION_SAVE_FAILED' }); }
    signal.throwIfAborted();
    const timing = output.source?.timing;
    const segments = validSpeechTiming(timing, params.text, checked.media.duration)
      ? timing.map(([start, end, from, to]) => ({ start, end, text: params.text.slice(from, to) })) : undefined;
    return { path, bytes: checked.bytes, sha256: checked.sha256, ...checked.media, ...(segments ? { segments } : {}),
      voice: { id: params.voice, name: `Kokoro · ${params.voice}`, provider: 'fal', language: params.language, model: params.model, speed: params.speed }, remoteId };
  } catch (error) {
    if (!port && path) await rm(path, { force: true }).catch(() => {});
    else if (signal.aborted && published && path) await rm(path, { force: true }).catch(() => {});
    throw error;
  } finally {
    if (allocation && !sealed) await port.output.discardPartial({ token: allocation.token }).catch(() => {});
    if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}
function voiceOutputs(result, key, text) {
  const files = mediaFiles(result, 'audio');
  return files.map((file, index) => {
    const rows = file.timestamps ?? file.segments ?? file.words ?? (files.length === 1 ? result.timestamps ?? result.segments ?? result.words : undefined);
    const timing = speechTiming(rows, text);
    return { index, source: { kind: 'url', url: falMediaUrl(file.url, { key }).href, ...(timing ? { timing } : {}) } };
  });
}
function saveVoices(options) {
  return saveMediaOutputs(options, saveVoiceOutput, path => rm(path, { force: true }));
}
export async function generateVoiceCandidate({ params, settings, outputDir, signal, onRemote, falOptions = {}, port }) {
  settings = { ...settings };
  const checked = port ? originalVoiceParams(params) : prepareCloudVoice(params, settings);
  if (!port && (checked.model !== params.model || checked.credentialId !== params.credentialId)) throw new Error('云端配音设置已变化，请重新提交任务');
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)].filter(Boolean));
  deadline.throwIfAborted();
  await requireVoiceMedia(deadline);
  try { await mkdir(outputDir, { recursive: true }); } catch { throw Object.assign(new Error('无法创建配音输出目录'), { code: 'GENERATION_SAVE_FAILED' }); }
  const key = validateVoiceSettings(settings);
  if (!key) throw Object.assign(new Error('原云端配音凭据不可用'), { code: 'GENERATION_CREDENTIAL_MISMATCH' });
  const { id, result } = await runFalQueue({ ...falOptions, model: checked.model,
    body: { prompt: checked.text, voice: checked.voice, speed: checked.speed, enable_safety_checker: true }, key, signal: deadline, onRemote,
    onAccepted: async remote => { if (port) { deadline.throwIfAborted(); await port.checkpoint({ kind: 'remote', remote }); deadline.throwIfAborted(); } } });
  return saveVoices({ params: checked, settings, outputDir, signal: deadline, falOptions, port,
    outputs: voiceOutputs(result, key, checked.text), remoteId: id });
}
export async function resumeVoiceCandidate({ params, settings = {}, outputDir, signal, onRemote, falOptions = {}, port, remote }) {
  settings = { ...settings };
  params = originalVoiceParams(params);
  const key = validateVoiceSettings(settings);
  if (!key) throw Object.assign(new Error('原云端配音凭据不可用'), { code: 'GENERATION_CREDENTIAL_MISMATCH' });
  const original = voiceRemote(params, remote, key), deadline = AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)].filter(Boolean));
  const { id, result } = await resumeFalQueue({ ...falOptions, model: original.model, id: original.id, key, signal: deadline, onRemote });
  return saveVoices({ params, settings, outputDir, signal: deadline, falOptions, port,
    outputs: voiceOutputs(result, key, params.text), remoteId: id });
}
export async function retrySaveVoiceCandidate({ params, settings = {}, outputDir, signal, falOptions = {}, port, receipt }) {
  settings = { ...settings };
  params = originalVoiceParams(params);
  const outputs = receipt?.outputs;
  if (!Array.isArray(outputs) || !outputs.length || outputs.length > maxMediaOutputs) throw voiceRecoveryUnavailable();
  for (const [index, output] of outputs.entries()) {
    if (output?.index !== index || !uuid.test(output.candidateId || '')) throw voiceRecoveryUnavailable();
    if (output.complete === true) continue;
    if (receipt.remote) voiceRemote(params, receipt.remote, validateVoiceSettings(settings));
    if (output.source?.kind !== 'url' || output.path !== undefined) throw voiceRecoveryUnavailable();
    falMediaUrl(output.source.url, { key: validateVoiceSettings(settings) });
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10 * 60 * 1000)].filter(Boolean));
  return saveVoices({ params, settings, outputDir, signal: deadline, falOptions, port, outputs, receipt, remoteId: receipt.remote?.id });
}
