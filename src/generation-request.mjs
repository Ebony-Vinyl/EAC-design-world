import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, normalize, parse } from 'node:path';
import { prepareImageGeneration, validateImageSettings } from './image-generation.mjs';
import { prepareVideoGeneration, validateVideoSettings } from './video-generation.mjs';
import { prepareCloudVoice, validateVoiceSettings } from './speech-generation.mjs';
import { prepareAudioGeneration, validateAudioSettings } from './audio-generation.mjs';
import { cloudRequestProfile, cloudRequestProfiles } from './cloud-media.mjs';
import { FAL_BASE, isFalBase } from './fal-generation.mjs';
import { parsePrivateImage, privateImagePolicy } from './private-image-inputs.mjs';

// Identity versions name existing adapter rules; defaults and capabilities stay
// in those adapters. This Node-only module performs no I/O or media decoding.
const profiles = Object.freeze({
  ...cloudRequestProfiles,
  'compatible-images/v1': { type: 'image-generate', domain: 'design', protocol: 'compatible-images', slot: 'imageApiKey' },
  'compatible-videos/v1': { type: 'video-generate', domain: 'video', protocol: 'compatible-videos', slot: 'videoApiKey' },
  'fal-flux-schnell/v1': { type: 'image-generate', domain: 'design', protocol: 'fal-queue', slot: 'imageApiKey', model: 'fal-ai/flux/schnell' },
  'fal-gpt-image-2-edit/v1': { type: 'image-generate', domain: 'design', protocol: 'fal-queue', slot: 'imageApiKey', model: 'openai/gpt-image-2/edit' },
  'fal-wan25-t2v/v1': { type: 'video-generate', domain: 'video', protocol: 'fal-queue', slot: 'videoApiKey', model: 'fal-ai/wan-25-preview/text-to-video' },
  'fal-wan25-i2v/v1': { type: 'video-generate', domain: 'video', protocol: 'fal-queue', slot: 'videoApiKey', model: 'fal-ai/wan-25-preview/image-to-video' },
  'fal-eleven-audio/v1': { type: 'audio-generate', domain: 'video', protocol: 'fal-queue', slot: 'audioApiKey' },
  'fal-kokoro/v1': { type: 'voice', domain: 'video', protocol: 'fal-queue', slot: 'ttsApiKey' },
});
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const dummyKey = 'eac-generation-replay-placeholder';
const failure = (code, message) => Object.assign(new Error(message), { code });
const invalid = () => failure('INVALID_ARGS', '生成请求参数无效');
const invalidBinding = () => failure('INVALID_GENERATION_BINDING', '原生成请求绑定无效');
const conflict = () => failure('CLIENT_REQUEST_CONFLICT', '请求标识已绑定到不同的生成请求');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function closed(value, required, optional = []) {
  if (!object(value) || required.some(key => !Object.hasOwn(value, key))
    || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) throw invalid();
}
function tuple(value, length) {
  if (!Array.isArray(value) || value.length !== length || Object.keys(value).length !== length) throw invalid();
}
function projectId(value) {
  if (typeof value !== 'string' || !value.trim()) throw invalid();
  return value;
}
function profileFor(type, params) {
  if (type === 'audio-generate') return 'fal-eleven-audio/v1';
  if (type === 'voice') return 'fal-kokoro/v1';
  const native = cloudRequestProfile(type, params);
  if (native) return native;
  if (!isFalBase(params.base)) return type === 'image-generate' ? 'compatible-images/v1' : 'compatible-videos/v1';
  const found = Object.entries(profiles).find(([, profile]) => profile.type === type && profile.model === params.model);
  if (!found) throw failure('UNSUPPORTED_GENERATION_PROFILE', '生成请求归一化版本不受支持');
  return found[0];
}
function prepare(type, params, settings, internal = false) {
  if (type === 'image-generate') return prepareImageGeneration(params, settings, { internal });
  if (type === 'video-generate') return prepareVideoGeneration(params, settings, { internal });
  if (type === 'audio-generate') return prepareAudioGeneration(params, settings);
  if (type === 'voice' && params.provider === 'fal') return prepareCloudVoice(params, settings);
  throw invalid();
}
function referenceTriples(params, internal) {
  if (internal) return (params.references || []).map(item => [item.mime, item.bytes, item.sha256]);
  return (params.referenceImages || []).map(src => {
    const { bytes, mime } = parsePrivateImage(src);
    return [mime, bytes.length, createHash('sha256').update(bytes).digest('hex')];
  });
}
function intentFor(type, params, internal = false) {
  if (type === 'image-generate') return [params.prompt, params.count, params.size ?? null, referenceTriples(params, internal)];
  if (type === 'video-generate') return [params.prompt, params.seconds, params.size ?? null, params.resolution ?? null, referenceTriples(params, internal)];
  if (type === 'audio-generate') return [params.kind, params.prompt, params.seconds,
    params.kind === 'music' ? params.forceInstrumental : params.promptInfluence, params.loop ?? null];
  return ['fal', params.language, params.voice, params.speed, params.text];
}
const requestDigest = (type, domain, id, intent) => digest(['eac-generation-intent/v1', type, domain, id, intent]);
function credentialDigest(profile, base, settings) {
  const route = settings.generationConnectionIds?.[profile.slot.slice(0, -6)];
  return digest(['eac-generation-credential/v1', profile.slot, profile.protocol, base,
    profile.protocol === 'fal-queue' ? 'key' : 'bearer', secretFor(profile, settings), ...(route ? [route] : [])]);
}
function secretFor(profile, settings) {
  if (profile.slot === 'audioApiKey') return validateAudioSettings(settings);
  if (profile.slot === 'ttsApiKey') return validateVoiceSettings(settings);
  const secret = settings[profile.slot] || '';
  if (typeof secret !== 'string') throw invalid();
  return secret.trim();
}
function boundOutput(directory, id, jobId) {
  if (!uuid.test(id) || typeof jobId !== 'string' || !uuid.test(jobId)
    || typeof directory !== 'string' || directory.length > 32767 || /[\x00-\x1f\x7f]/.test(directory)
    || !isAbsolute(directory)) throw invalid();
  const comparable = value => process.platform === 'win32' ? value.replaceAll('\\', '/') : value;
  // isAbsolute also accepts drive-relative-root paths on Windows; require a drive
  // or UNC share. Canonicality/ownership on disk remain the engine's responsibility.
  if ((process.platform === 'win32' && !/^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/])/.test(parse(directory).root))
    || comparable(normalize(directory)) !== comparable(directory)
    || !directory.endsWith(jobId) || basename(directory) !== jobId || basename(dirname(directory)) !== id) throw invalid();
  return directory;
}
function bindingDigest(jobId, requestHash, normalizerProfile, binding) {
  return digest(['eac-generation-binding/v1', jobId, requestHash, normalizerProfile,
    binding.provider, binding.protocol, binding.base, binding.fullModelEndpoint,
    binding.credentialSlot, binding.credentialIdentity, binding.outputDirectory]);
}
function syntheticSettings(binding) {
  if (binding.credentialSlot === 'imageApiKey') return { imageApiBase: binding.base, imageModel: binding.fullModelEndpoint, imageApiKey: dummyKey };
  if (binding.credentialSlot === 'videoApiKey') return { videoApiBase: binding.base, videoModel: binding.fullModelEndpoint, videoApiKey: dummyKey };
  return { [binding.credentialSlot]: dummyKey };
}
function referenceSummaries(references) {
  if (!Array.isArray(references) || references.length > privateImagePolicy.maxCount
    || Object.keys(references).length !== references.length) throw invalid();
  let total = 0;
  return references.map(reference => {
    tuple(reference, 3);
    const [mime, bytes, sha256] = reference;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime) || !Number.isSafeInteger(bytes)
      || bytes < 1 || bytes > privateImagePolicy.maxBytes || typeof sha256 !== 'string' || !hashPattern.test(sha256)) throw invalid();
    total += bytes;
    if (total > privateImagePolicy.maxTotalBytes) throw invalid();
    return { mime, bytes, sha256 };
  });
}
function paramsFromIntent(type, intent) {
  tuple(intent, type === 'image-generate' ? 4 : 5);
  if (type === 'audio-generate') {
    const [kind, prompt, seconds, control, loop] = intent;
    return { kind, prompt, seconds, ...(kind === 'music' ? { forceInstrumental: control } : { promptInfluence: control, loop }) };
  }
  if (type === 'voice') {
    if (intent[0] !== 'fal') throw invalid();
    return { provider: 'fal', language: intent[1], voice: intent[2], speed: intent[3], text: intent[4] };
  }
  const references = referenceSummaries(intent.at(-1));
  return { prompt: intent[0], ...(type === 'image-generate' ? { count: intent[1] } : { seconds: intent[1] }),
    ...(intent[2] !== null ? { size: intent[2] } : {}),
    ...(type === 'video-generate' && intent[3] !== null ? { resolution: intent[3] } : {}),
    ...(references.length ? { references } : {}) };
}
function checkRecord(record) {
  closed(record, ['version', 'intent', 'binding', 'normalizerProfile', 'requestHash', 'execution', 'submission'], ['identity', 'recovery', 'firstFailure', 'attempts']);
  if (record.version !== 1 || record.binding?.version !== 1) throw failure('UNSUPPORTED_GENERATION_VERSION', '生成请求记录版本不受支持');
  const profile = Object.hasOwn(profiles, record.normalizerProfile) ? profiles[record.normalizerProfile] : null;
  if (!profile) throw failure('UNSUPPORTED_GENERATION_PROFILE', '生成请求归一化版本不受支持');
  const binding = record.binding;
  closed(binding, ['version', 'bindingHash', 'projectDomain', 'projectId', 'provider', 'protocol', 'base',
    'fullModelEndpoint', 'credentialSlot', 'credentialIdentity', 'outputDirectory']);
  if (binding.projectDomain !== profile.domain || binding.protocol !== profile.protocol || binding.credentialSlot !== profile.slot
    || binding.provider !== (profile.provider ?? (profile.protocol === 'fal-queue' ? 'fal' : 'compatible'))
    || typeof binding.base !== 'string' || typeof binding.fullModelEndpoint !== 'string'
    || typeof binding.credentialIdentity !== 'string' || !hashPattern.test(binding.credentialIdentity)
    || typeof record.requestHash !== 'string' || !hashPattern.test(record.requestHash)
    || typeof binding.bindingHash !== 'string' || !hashPattern.test(binding.bindingHash)) throw invalid();
  const jobId = typeof binding.outputDirectory === 'string' ? basename(binding.outputDirectory) : '';
  boundOutput(binding.outputDirectory, binding.projectId, jobId);
  const prepared = prepare(profile.type, paramsFromIntent(profile.type, record.intent), syntheticSettings(binding), true);
  if (profileFor(profile.type, prepared) !== record.normalizerProfile || prepared.model !== binding.fullModelEndpoint
    || (profile.protocol === 'fal-queue' ? binding.base !== FAL_BASE : prepared.base !== binding.base)
    || JSON.stringify(intentFor(profile.type, prepared, true)) !== JSON.stringify(record.intent)
    || requestDigest(profile.type, profile.domain, binding.projectId, record.intent) !== record.requestHash
    || bindingDigest(jobId, record.requestHash, record.normalizerProfile, binding) !== binding.bindingHash) throw invalid();
  if (Object.hasOwn(record, 'identity')) {
    closed(record.identity, ['clientRequestId', 'requestHash', 'normalizerProfile']);
    if (normalizeClientRequestId(record.identity.clientRequestId) !== record.identity.clientRequestId
      || record.identity.clientRequestId === undefined || record.identity.requestHash !== record.requestHash
      || record.identity.normalizerProfile !== record.normalizerProfile) throw invalid();
  }
  const validTimestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
  closed(record.execution, ['epoch', 'action'], ['queuedAt', 'startedAt']);
  closed(record.submission, ['phase']);
  if (!Number.isSafeInteger(record.execution.epoch) || record.execution.epoch < 1
    || !['generate', 'resume', 'retry_save'].includes(record.execution.action)
    || (record.execution.queuedAt !== undefined && !validTimestamp(record.execution.queuedAt))
    || (record.execution.startedAt !== undefined && !validTimestamp(record.execution.startedAt))
    || !['not_sent', 'submit_started', 'accepted', 'unknown'].includes(record.submission.phase)) throw invalid();
  if (Object.hasOwn(record, 'recovery')) {
    closed(record.recovery, ['receiptVersion', 'checkpointSequence', 'expiresAt']);
    if (record.recovery.receiptVersion !== 1 || !Number.isSafeInteger(record.recovery.checkpointSequence)
      || record.recovery.checkpointSequence < 1 || !validTimestamp(record.recovery.expiresAt)) throw invalid();
  }
  if (Object.hasOwn(record, 'firstFailure')) {
    closed(record.firstFailure, ['code', 'message', 'at']);
    if (typeof record.firstFailure.code !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(record.firstFailure.code)
      || typeof record.firstFailure.message !== 'string' || !record.firstFailure.message || record.firstFailure.message.length > 500
      || !validTimestamp(record.firstFailure.at)) throw invalid();
  }
  if (Object.hasOwn(record, 'attempts')) {
    if (!Array.isArray(record.attempts) || record.attempts.length > 16 || Object.keys(record.attempts).length !== record.attempts.length) throw invalid();
    for (const attempt of record.attempts) {
      closed(attempt, ['action', 'epoch', 'startedAt', 'finishedAt', 'status'], ['errorCode']);
      if (!['generate', 'resume', 'retry_save'].includes(attempt.action) || !Number.isSafeInteger(attempt.epoch)
        || attempt.epoch < 1 || attempt.epoch > record.execution.epoch || !validTimestamp(attempt.startedAt)
        || !validTimestamp(attempt.finishedAt) || !['completed', 'failed', 'cancelled'].includes(attempt.status)
        || (attempt.errorCode !== undefined && (typeof attempt.errorCode !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(attempt.errorCode)))) throw invalid();
    }
  }
  return profile;
}
function checkedRecord(record) {
  try { return checkRecord(record); }
  catch (error) {
    if (['UNSUPPORTED_GENERATION_VERSION', 'UNSUPPORTED_GENERATION_PROFILE'].includes(error.code)) throw error;
    throw invalidBinding();
  }
}

/** Optional case-sensitive Store-wide identity. No other value means "missing". */
export function normalizeClientRequestId(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw invalid();
  const id = value.trim();
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(id)) throw invalid();
  return id;
}

/**
 * Returns transient prepared params plus an input-only hash. referenceImages and
 * the adapter credentialId in params MUST NOT be persisted as a public job.
 * Reference byte parsing is pure; actual ownership/decode remains admission work.
 */
export function normalizeGenerationRequest(args, settings = {}) {
  try {
    if (!object(args) || !object(settings) || (args.params !== undefined && !object(args.params))) throw invalid();
    const id = projectId(args.projectId);
    const params = prepare(args.type, args.params || {}, settings);
    const normalizerProfile = profileFor(args.type, params), profile = profiles[normalizerProfile];
    return { params, requestHash: requestDigest(args.type, profile.domain, id, intentFor(args.type, params)),
      projectDomain: profile.domain, normalizerProfile };
  } catch (error) {
    if (error.code) throw error;
    throw failure('INVALID_ARGS', error instanceof TypeError ? '生成请求参数无效' : error.message);
  }
}

/**
 * Builds the private generation record. outputDirectory is the engine-verified
 * exact .../<project UUID>/<job UUID> base, never a media subfolder or new root.
 * Does not resolve/mkdir paths. No raw references, caller extras, or key is copied.
 */
export function bindGenerationRequest({ jobId, type, projectId: id, normalized, settings, outputDirectory, clientRequestId, queuedAt = new Date().toISOString() }) {
  closed(normalized, ['params', 'requestHash', 'projectDomain', 'normalizerProfile']);
  const input = type === 'audio-generate' ? paramsFromIntent(type, intentFor(type, normalized.params)) : normalized.params;
  const fresh = normalizeGenerationRequest({ type, projectId: id, params: input }, settings);
  if (fresh.requestHash !== normalized.requestHash || fresh.projectDomain !== normalized.projectDomain
    || fresh.normalizerProfile !== normalized.normalizerProfile || fresh.params.model !== normalized.params.model
    || fresh.params.base !== normalized.params.base || fresh.params.credentialId !== normalized.params.credentialId) throw invalidBinding();
  const profile = profiles[fresh.normalizerProfile], requestId = normalizeClientRequestId(clientRequestId);
  const base = profile.protocol === 'fal-queue' ? FAL_BASE : fresh.params.base;
  const binding = { version: 1, projectDomain: profile.domain, projectId: id,
    provider: profile.provider ?? (profile.protocol === 'fal-queue' ? 'fal' : 'compatible'), protocol: profile.protocol,
    base, fullModelEndpoint: fresh.params.model,
    credentialSlot: profile.slot, credentialIdentity: credentialDigest(profile, base, settings),
    outputDirectory: boundOutput(outputDirectory, id, jobId) };
  binding.bindingHash = bindingDigest(jobId, fresh.requestHash, fresh.normalizerProfile, binding);
  const record = { version: 1,
    ...(requestId !== undefined ? { identity: { clientRequestId: requestId, requestHash: fresh.requestHash, normalizerProfile: fresh.normalizerProfile } } : {}),
    intent: intentFor(type, fresh.params), binding, normalizerProfile: fresh.normalizerProfile, requestHash: fresh.requestHash,
    execution: { epoch: 1, action: 'generate', queuedAt }, submission: { phase: 'not_sent' }, attempts: [] };
  checkedRecord(record);
  return record;
}

/** Replay is independent of current settings. Returns transient normalized input. */
export function replayGenerationRequest(args, record) {
  const profile = checkedRecord(record);
  if (!object(args)) throw invalid();
  if (args.type !== profile.type || args.projectId !== record.binding.projectId) throw conflict();
  const id = normalizeClientRequestId(args.clientRequestId);
  if (id !== undefined && id !== record.identity?.clientRequestId) throw conflict();
  const normalized = normalizeGenerationRequest(args, syntheticSettings(record.binding));
  if (normalized.normalizerProfile !== record.normalizerProfile || normalized.requestHash !== record.requestHash) throw conflict();
  return normalized;
}

/** Original credential slot/destination only; the selected current model is ignored. */
export function generationCredentialMatches(record, settings) {
  try {
    const profile = checkedRecord(record), binding = record.binding;
    if (!object(settings)) return false;
    let base = FAL_BASE;
    if (profile.slot === 'imageApiKey') base = validateImageSettings({ imageApiBase: settings.imageApiBase, imageModel: binding.fullModelEndpoint }).base;
    if (profile.slot === 'videoApiKey') base = validateVideoSettings({ videoApiBase: settings.videoApiBase, videoModel: binding.fullModelEndpoint }).base;
    return base === binding.base && credentialDigest(profile, base, settings) === binding.credentialIdentity;
  } catch { return false; }
}

/** Recreate transient adapter inputs from the immutable binding, never today's
 * selected model. The legacy adapter fingerprint is computed only in memory. */
export function generationExecutionRequest(record, settings, references, { allowCredentialMismatch = false } = {}) {
  const profile = checkedRecord(record);
  if (!allowCredentialMismatch && !generationCredentialMatches(record, settings)) throw failure('GENERATION_CREDENTIAL_MISMATCH', '原生成服务设置已变化或密钥已变化');
  const pinned = syntheticSettings(record.binding);
  const current = secretFor(profile, settings);
  if (current || !allowCredentialMismatch) pinned[profile.slot] = current;
  const input = paramsFromIntent(profile.type, record.intent);
  if (input.references) input.references = references;
  const params = prepare(profile.type, input, pinned, true);
  if (JSON.stringify(intentFor(profile.type, params, true)) !== JSON.stringify(record.intent)) throw invalidBinding();
  return { params, settings: pinned };
}
/** Shared transport validation: status accepts exactly one lookup key. */
export function normalizeJobLookup(args) {
  if (!object(args) || Object.keys(args).some(key => !['jobId', 'clientRequestId'].includes(key))
    || Object.hasOwn(args, 'jobId') === Object.hasOwn(args, 'clientRequestId')) throw invalid();
  if (Object.hasOwn(args, 'clientRequestId')) {
    const clientRequestId = normalizeClientRequestId(args.clientRequestId);
    if (clientRequestId === undefined) throw invalid();
    return { clientRequestId };
  }
  if (typeof args.jobId !== 'string' || !args.jobId) throw invalid();
  return { jobId: args.jobId };
}
