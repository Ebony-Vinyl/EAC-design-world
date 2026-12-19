import { createHash, randomUUID } from 'node:crypto';

// This module owns documents and immutable snapshots, never production state or media I/O.
const LIMIT = 32;
const NOTE_KEYS = ['transitions', 'soundCues', 'replacements', 'brandKit', 'approvedFacts'];
const SOURCE_KEYS = ['kind', 'projectId', 'title', 'brief', 'width', 'height', 'fps', 'shots', 'audio', 'fadeIn', 'fadeOut'];
const SHOT_KEYS = ['key', 'description', 'narration', 'start', 'duration', 'track', 'speed', 'sourceIn', 'volume', 'asset'];
const AUDIO_KEYS = ['key', 'role', 'placement', 'start', 'duration', 'track', 'speed', 'sourceIn', 'volume', 'loop', 'asset', 'voice'];
const VOICE_KEYS = ['id', 'name', 'provider', 'language', 'model', 'speed'];
const GUIDE_KEYS = ['id', 'version', 'createdAt', 'sourceRevision', 'sourceSignature', 'source', 'notes', 'designReference', 'sha256'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const own = (value, key) => Object.hasOwn(value, key);

function record(value, label, allowed, required = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error(`${label}必须是普通 JSON 对象`);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || (allowed && !allowed.includes(key))) throw new Error(`${label}含未知字段`);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!own(descriptor, 'value') || !descriptor.enumerable) throw new Error(`${label}必须是普通 JSON 对象`);
  }
  if (required.some(key => !own(value, key))) throw new Error(`${label}缺少必填字段`);
  return value;
}

function text(value, label, maximum, fallback, required = false) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || value.length > maximum || (required && !value.trim())) {
    throw new Error(`${label}需要${required ? '非空' : ''}文本，最多 ${maximum} 字`);
  }
  return value;
}

function number(value, label, minimum, maximum, fallback, integer = false) {
  if (value === undefined && fallback !== undefined) value = fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum
    || (integer && !Number.isSafeInteger(value))) throw new Error(`${label}必须是 ${minimum} 至 ${maximum} 之间的${integer ? '整数' : '数值'}`);
  return Object.is(value, -0) ? 0 : value;
}

function key(value, label, fallback, maximum = 80) {
  const result = text(value, label, maximum, fallback, true);
  if (!/^[A-Za-z0-9_-]+$/.test(result)) throw new Error(`${label}只能包含字母、数字、下划线和连字符`);
  return result;
}

function uuid(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new Error('指南 ID 必须是 UUID');
  return value.toLowerCase();
}

function timestamp(value) {
  if (typeof value !== 'string') throw new Error('指南时间必须是有效 ISO 时间');
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  const date = new Date(value);
  if (!match || !Number.isFinite(date.getTime())) throw new Error('指南时间必须是有效 ISO 时间');
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1]
    || hour > 23 || minute > 59 || second > 59) throw new Error('指南时间必须是有效 ISO 时间');
  return date.toISOString();
}

// Sorted JSON keys make the digest independent of persisted object-key order. Reject
// getters, non-JSON values, cycles and oversized/deep objects before consuming a snapshot.
function canonical(value) {
  const ancestors = new Set();
  let count = 0;
  function visit(item, depth) {
    if (++count > 20000 || depth > 16) throw new Error('指南 JSON 超出大小或深度限制');
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return JSON.stringify(item);
    if (typeof item === 'number' && Number.isFinite(item)) return JSON.stringify(item);
    if (!item || typeof item !== 'object' || ancestors.has(item)) throw new Error('指南必须是无循环的纯 JSON');
    ancestors.add(item);
    let result;
    if (Array.isArray(item)) {
      if (item.length > 256 || Reflect.ownKeys(item).length !== item.length + 1) throw new Error('指南 JSON 数组无效');
      const entries = [];
      for (let index = 0; index < item.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(item, String(index));
        if (!descriptor || !descriptor.enumerable || !own(descriptor, 'value')) throw new Error('指南 JSON 数组无效');
        entries.push(visit(descriptor.value, depth + 1));
      }
      result = `[${entries.join(',')}]`;
    } else {
      record(item, '指南 JSON');
      result = `{${Object.keys(item).sort().map(name => `${JSON.stringify(name)}:${visit(item[name], depth + 1)}`).join(',')}}`;
    }
    ancestors.delete(item);
    return result;
  }
  const result = visit(value, 0);
  if (Buffer.byteLength(result, 'utf8') > 2 * 1024 * 1024) throw new Error('指南 JSON 不能超过 2 MiB');
  return result;
}

const digest = value => createHash('sha256').update(canonical(value), 'utf8').digest('hex');
const copy = value => JSON.parse(canonical(value));
function immutable(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(immutable);
    Object.freeze(value);
  }
  return value;
}

function notesInput(value = {}) {
  record(value, '指南备注', NOTE_KEYS);
  return Object.fromEntries(NOTE_KEYS.map(name => [name, text(value[name], `备注 ${name}`, 4000, '')]));
}

function filename(value) {
  const name = text(value, '素材文件名', 32768, '').replace(/\\/g, '/').split('/').at(-1);
  return name && name !== '.' && name !== '..' ? name : '未命名素材';
}

function designInput(value) {
  record(value, '设计引用', ['artifactId', 'revision', 'name', 'sha256', 'content'], ['artifactId', 'revision', 'name', 'sha256']);
  const reference = {
    artifactId: key(value.artifactId, '设计工件 ID'),
    revision: number(value.revision, '设计修订号', 1, Number.MAX_SAFE_INTEGER, undefined, true),
    name: filename(text(value.name, '设计名称', 160, undefined, true)),
    sha256: text(value.sha256, '设计 SHA-256', 64).toLowerCase(),
  };
  if (!SHA256.test(reference.sha256)) throw new Error('设计 SHA-256 必须是 64 位十六进制摘要');
  if (own(value, 'content')) {
    reference.content = text(value.content, '设计引用原文', 32768);
    if (Buffer.byteLength(reference.content, 'utf8') > 32768) throw new Error('设计引用原文不能超过 32 KiB');
    if (createHash('sha256').update(reference.content, 'utf8').digest('hex') !== reference.sha256) throw new Error('设计引用原文与 SHA-256 不一致');
  }
  return reference;
}

function assetSummary(asset) {
  if (!asset) return null;
  record(asset, '项目素材');
  if (!['video', 'image', 'audio'].includes(asset.kind)) throw new Error('素材类型必须是 video、image 或 audio');
  return { name: filename(asset.name ?? asset.path), kind: asset.kind,
    duration: asset.duration === undefined || asset.duration === null ? null
      : number(asset.duration, '素材时长', 0, Number.MAX_SAFE_INTEGER) };
}

function mediaIdentity(asset, path) {
  // Paths participate only in a digest, never in the snapshot or download text.
  return { id: text(asset?.id, '素材 ID', 160, ''), path: text(path, '素材路径', 32768, ''),
    assetPath: text(asset?.path, '素材路径', 32768, ''), sha256: text(asset?.sha256, '素材摘要', 256, '') };
}

function clipFacts(clip, index, asset, kind) {
  // Timeline IDs have a broader public contract than production-shot IDs. Use a
  // stable safe alias for arbitrary user IDs, without leaking a path as an ID.
  const rawId = clip.id === undefined ? `${kind}-${index + 1}` : clip.id;
  if (typeof rawId !== 'string' || !rawId.trim()) throw new Error('时间线片段 ID 必须是非空字符串');
  const snapshotId = /^[A-Za-z0-9_-]{1,80}$/.test(rawId) ? rawId
    : `timeline-${createHash('sha256').update(rawId, 'utf8').digest('hex')}`;
  const result = { key: snapshotId,
    description: text(clip.description, '画面说明', 1000, ''), narration: text(clip.narration, '旁白脚本', 2000, ''),
    start: number(clip.start, '片段开始时间', 0, 3600, 0), duration: number(clip.duration, '片段时长', 0.01, 3600),
    track: number(clip.track, '轨道', 0, 127, 0, true), speed: number(clip.speed, '播放速度', 0.25, 4, 1),
    sourceIn: number(clip.sourceIn, '源素材入点', 0, 3600, 0), volume: number(clip.volume, '片段音量', 0, 8, 1), asset: assetSummary(asset) };
  return result;
}

function voiceSummary(value) {
  if (value === undefined || value === null) return undefined;
  record(value, '配音元数据');
  const result = {};
  for (const name of VOICE_KEYS) {
    if (own(value, name)) result[name] = name === 'speed'
      ? number(value[name], '配音合成语速', 0.1, 10) : text(value[name], `配音 ${name}`, 1024);
  }
  return Object.keys(result).length ? result : undefined;
}

function projectSource(project, kind) {
  record(project, '项目');
  if (!['plan', 'timeline'].includes(kind)) throw new Error('指南 source 必须为 plan 或 timeline');
  const source = { kind, projectId: key(project.id, '项目 ID'), title: text(project.title, '项目名称', 160, ''),
    brief: text(project.brief, '项目简介', 32768, ''), width: number(project.width, '宽度', 16, 3840, undefined, true),
    height: number(project.height, '高度', 16, 3840, undefined, true), fps: number(project.fps, '帧率', 1, 60, undefined, true),
    shots: [], audio: [], fadeIn: number(project.fadeIn, '淡入时长', 0, 5, 0), fadeOut: number(project.fadeOut, '淡出时长', 0, 5, 0) };
  if (source.width % 2 || source.height % 2) throw new Error('指南画面宽高必须是偶数');
  const assets = project.assets ?? [];
  const clips = project.clips ?? [];
  if (!Array.isArray(assets) || !Array.isArray(clips) || clips.length > 256) throw new Error('项目素材和时间线必须是数组，时间线最多 256 个片段');
  const identities = [];
  function resolveAsset(item, optional = false) {
    if (optional && (item.assetId === undefined || item.assetId === null)) return null;
    const asset = item.assetId !== undefined && item.assetId !== null
      ? assets.find(candidate => candidate?.id === item.assetId)
      : assets.find(candidate => typeof item.path === 'string' && candidate?.path === item.path);
    if (!asset) throw new Error('指南引用的项目素材不存在');
    if (item.kind !== undefined && item.kind !== asset.kind) throw new Error('片段类型与项目素材不一致');
    identities.push(mediaIdentity(asset, item.path));
    return asset;
  }
  if (kind === 'plan') {
    const shots = project.production?.shots;
    if (!Array.isArray(shots) || shots.length < 1 || shots.length > 128) throw new Error('计划指南需要 1 至 128 个分镜');
    let cursor = 0;
    source.shots = shots.map((shot, index) => {
      record(shot, '计划分镜');
      const asset = resolveAsset(shot, true);
      if (asset && !['video', 'image'].includes(asset.kind)) throw new Error('计划分镜只能引用视频或图片');
      const fact = { key: key(shot.id, '分镜 ID', `plan-${index + 1}`),
        description: text(shot.description, '分镜说明', 1000, undefined, true), narration: text(shot.narration, '分镜旁白', 2000, ''),
        start: cursor, duration: number(shot.duration, '分镜时长', 0.1, 3600), track: 0, speed: 1,
        sourceIn: number(shot.sourceIn, '源素材入点', 0, 3600, 0), volume: 1, asset: assetSummary(asset) };
      cursor += fact.duration;
      return fact;
    });
    if (cursor > 3600) throw new Error('计划分镜总时长不能超过 3600 秒');
  }
  const clipKeys = new Set(), originalIds = new Set();
  const reservedIds = new Set(clips.map(clip => clip?.id).filter(id => typeof id === 'string'));
  clips.forEach((clip, index) => {
    record(clip, '时间线片段');
    if (clip.id !== undefined) {
      if (typeof clip.id !== 'string' || !clip.id.trim() || originalIds.has(clip.id)) throw new Error('时间线片段 ID 必须非空且唯一');
      originalIds.add(clip.id);
    }
    const declaredKind = clip.kind ?? assets.find(asset => asset?.id === clip.assetId)?.kind;
    const includeVisual = kind === 'timeline' && ['video', 'image'].includes(declaredKind);
    const includeAudio = declaredKind === 'audio';
    const knownOriginal = declaredKind === 'video' && assets.some(asset =>
      (asset?.id === clip.assetId || (clip.assetId == null && asset?.path === clip.path))
      && (asset.probe?.hasAudio === true || asset.probe?.streams?.some(stream => stream.codec_type === 'audio')));
    if (!includeVisual && !includeAudio && !knownOriginal) {
      if (kind === 'timeline' && !['video', 'image', 'audio'].includes(declaredKind)) throw new Error('时间线片段类型无效');
      return;
    }
    const asset = resolveAsset(clip);
    // Source documents preserve coordinates independently (0..3600 each, end up
    // to 7200). The 3600-second new-project cap belongs only to reuse below.
    const fact = clipFacts(clip, index, asset, 'timeline');
    if (fact.key !== clip.id) {
      let salt = 0;
      while (clipKeys.has(fact.key) || reservedIds.has(fact.key)) {
        fact.key = `timeline-${createHash('sha256').update(`${clip.id ?? index}\0${++salt}`, 'utf8').digest('hex')}`;
      }
    }
    if (clipKeys.has(fact.key)) throw new Error('时间线片段 ID 必须唯一');
    clipKeys.add(fact.key);
    if (includeVisual) {
      const planned = project.production?.shots?.find(shot => shot.id === clip.id);
      const beat = project.beatSheet?.find(item => item.clipId === clip.id || item.id === clip.id
        || (item.start === fact.start && item.end === fact.start + fact.duration && item.asset === fact.asset.name));
      const description = text(clip.description ?? planned?.description ?? beat?.purpose, '画面说明', 1000, '');
      fact.description = description.trim() ? description : `画面 ${source.shots.length + 1}（未提供画面说明）`;
      fact.narration = text(clip.narration ?? planned?.narration ?? beat?.narration, '旁白脚本', 2000, '');
      source.shots.push(fact);
    }
    if (includeAudio || knownOriginal) {
      const { description, narration, ...audio } = fact;
      source.audio.push({ ...audio, key: `${includeAudio ? 'audio' : 'original'}-${fact.key}`,
        role: includeAudio ? 'timeline' : 'original', placement: 'timeline', loop: false });
    }
  });
  if (source.shots.length < 1 || source.shots.length > 128) throw new Error('时间线指南需要 1 至 128 个画面片段');
  if (new Set(source.shots.map(shot => shot.key)).size !== source.shots.length) throw new Error('画面 ID 必须唯一');
  for (const [field, role, volume] of [['voicePath', 'narration', 1], ['musicPath', 'music', 0.22]]) {
    if (project[field] === undefined || project[field] === null || project[field] === '') continue;
    const path = text(project[field], '项目音频路径', 32768, undefined, true);
    const asset = assets.find(item => item?.path === path);
    if (asset && asset.kind !== 'audio') throw new Error('项目旁白或配乐必须引用音频素材');
    identities.push(mediaIdentity(asset, path));
    const audio = { key: role, role, placement: 'project', start: 0, duration: null, track: null,
      speed: 1, sourceIn: role === 'music' ? number(project.musicStart, '配乐源入点', 0, 3600, 0) : 0,
      volume, loop: role === 'music', asset: asset ? assetSummary(asset) : { name: filename(path), kind: 'audio', duration: null } };
    if (role === 'narration') {
      const voice = voiceSummary(project.voiceInfo);
      if (voice) audio.voice = voice;
    }
    source.audio.push(audio);
  }
  return { source, signature: digest({ source, media: identities }) };
}

function validateAsset(value) {
  if (value === null) return;
  record(value, '指南素材摘要', ['name', 'kind', 'duration'], ['name', 'kind', 'duration']);
  if (canonical(value) !== canonical(assetSummary(value)) || /[/\\]/.test(value.name)) throw new Error('指南素材摘要无效');
}

function validateSource(source) {
  record(source, '指南来源', SOURCE_KEYS, SOURCE_KEYS);
  if (!['plan', 'timeline'].includes(source.kind)) throw new Error('指南来源无效');
  key(source.projectId, '项目 ID');
  text(source.title, '项目名称', 160);
  text(source.brief, '项目简介', 32768);
  number(source.width, '宽度', 16, 3840, undefined, true);
  number(source.height, '高度', 16, 3840, undefined, true);
  number(source.fps, '帧率', 1, 60, undefined, true);
  if (source.width % 2 || source.height % 2) throw new Error('指南画面宽高必须是偶数');
  number(source.fadeIn, '淡入时长', 0, 5);
  number(source.fadeOut, '淡出时长', 0, 5);
  if (!Array.isArray(source.shots) || !source.shots.length || source.shots.length > 128
    || !Array.isArray(source.audio) || source.audio.length > 256) throw new Error('指南画面或声音数量无效');
  const ids = new Set();
  let cursor = 0;
  for (const shot of source.shots) {
    record(shot, '指南画面', SHOT_KEYS, SHOT_KEYS);
    key(shot.key, '画面 ID');
    if (ids.has(shot.key)) throw new Error('画面 ID 必须唯一');
    ids.add(shot.key);
    text(shot.description, '画面说明', 1000);
    text(shot.narration, '旁白脚本', 2000);
    number(shot.start, '画面开始时间', 0, 3600);
    number(shot.duration, '画面时长', source.kind === 'plan' ? 0.1 : 0.01, 3600);
    number(shot.track, '轨道', 0, 127, undefined, true);
    number(shot.speed, '播放速度', 0.25, 4);
    number(shot.sourceIn, '源素材入点', 0, 3600);
    number(shot.volume, '片段音量', 0, 8);
    validateAsset(shot.asset);
    if (shot.asset && !['video', 'image'].includes(shot.asset.kind)) throw new Error('指南画面素材类型无效');
    if (source.kind === 'timeline' && !shot.asset) throw new Error('时间线指南缺少素材摘要');
    if (source.kind === 'plan' && (shot.start !== cursor || shot.track !== 0 || shot.speed !== 1 || shot.volume !== 1)) throw new Error('计划指南累计时间无效');
    cursor += shot.duration;
  }
  if (source.kind === 'plan' && cursor > 3600) throw new Error('计划分镜总时长不能超过 3600 秒');
  for (const audio of source.audio) {
    record(audio, '指南声音', AUDIO_KEYS, AUDIO_KEYS.filter(name => name !== 'voice'));
    key(audio.key, '声音 ID', undefined, 100);
    if (!['narration', 'music', 'timeline', 'original'].includes(audio.role)
      || !['project', 'timeline'].includes(audio.placement) || typeof audio.loop !== 'boolean') throw new Error('指南声音类型无效');
    number(audio.start, '声音开始时间', 0, 3600);
    if (audio.duration !== null) number(audio.duration, '声音编排时长', 0.01, 3600);
    if (audio.track !== null) number(audio.track, '声音轨道', 0, 127, undefined, true);
    number(audio.speed, '声音播放速度', 0.25, 4);
    number(audio.sourceIn, '声音源入点', 0, 3600);
    number(audio.volume, '声音音量', 0, 8);
    validateAsset(audio.asset);
    if (own(audio, 'voice')) {
      record(audio.voice, '配音元数据', VOICE_KEYS);
      voiceSummary(audio.voice);
    }
  }
}

function checkedGuide(value) {
  const guide = copy(value);
  record(guide, '动作指南', GUIDE_KEYS, GUIDE_KEYS.filter(name => name !== 'designReference'));
  const { sha256, ...prehash } = guide;
  if (typeof sha256 !== 'string' || !SHA256.test(sha256) || digest(prehash) !== sha256) throw new Error('动作指南完整性校验失败，快照已被修改');
  if (uuid(guide.id) !== guide.id || timestamp(guide.createdAt) !== guide.createdAt) throw new Error('动作指南元数据无效');
  number(guide.version, '指南版本', 1, LIMIT, undefined, true);
  number(guide.sourceRevision, '来源修订号', 0, Number.MAX_SAFE_INTEGER, undefined, true);
  if (typeof guide.sourceSignature !== 'string' || !SHA256.test(guide.sourceSignature)) throw new Error('指南来源签名无效');
  validateSource(guide.source);
  record(guide.notes, '指南备注', NOTE_KEYS, NOTE_KEYS);
  notesInput(guide.notes);
  if (own(guide, 'designReference') && canonical(guide.designReference) !== canonical(designInput(guide.designReference))) throw new Error('指南设计引用无效');
  return guide;
}

function history(project) {
  record(project, '项目');
  const values = project.motionGuides === undefined ? [] : project.motionGuides;
  if (!Array.isArray(values) || values.length > LIMIT) throw new Error('动作指南历史最多保留 32 个版本');
  if (Reflect.ownKeys(values).length !== values.length + 1 || Array.from({ length: values.length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(values, String(index));
    return !descriptor || !descriptor.enumerable || !own(descriptor, 'value');
  }).some(Boolean)) throw new Error('动作指南历史必须是完整的 JSON 数组');
  const ids = new Set(), versions = new Set();
  return values.map(value => {
    const guide = checkedGuide(value);
    if (guide.source.projectId !== project.id) throw new Error('动作指南不属于当前项目');
    if (ids.has(guide.id) || versions.has(guide.version)) throw new Error('动作指南 ID 和版本必须唯一');
    ids.add(guide.id); versions.add(guide.version);
    return guide;
  }).sort((a, b) => a.version - b.version);
}

export function createMotionGuide(project, input, metadata = {}) {
  record(input, '指南参数', ['source', 'notes', 'designReference'], ['source']);
  record(metadata, '指南元数据', ['id', 'at']);
  const previous = history(project);
  const version = (previous.at(-1)?.version ?? 0) + 1;
  if (previous.length >= LIMIT || version > LIMIT) throw new Error('动作指南已达 32 个版本上限，请保留历史，不能继续创建');
  const id = uuid(metadata.id === undefined ? randomUUID() : metadata.id);
  if (previous.some(guide => guide.id === id)) throw new Error('动作指南 ID 已存在');
  const { source, signature } = projectSource(project, input.source);
  const guide = { id, version, createdAt: timestamp(metadata.at === undefined ? new Date().toISOString() : metadata.at),
    sourceRevision: number(project.revision, '项目修订号', 0, Number.MAX_SAFE_INTEGER, undefined, true),
    sourceSignature: signature, source, notes: notesInput(input.notes) };
  if (own(input, 'designReference') && input.designReference !== undefined) guide.designReference = designInput(input.designReference);
  guide.sha256 = digest(guide);
  // Use the same schema check as persisted reads before returning a detached snapshot.
  return immutable(checkedGuide(guide));
}

function escapeMarkdown(value) {
  if (typeof value === 'number') return String(value);
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '|': '&#124;' };
  return String(value).replace(/[&<>"'|\\/`*_[\]{}()#+.!~:]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, character => {
    if (own(entities, character)) return entities[character];
    return /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(character) ? `&#${character.codePointAt(0)};` : `\\${character}`;
  });
}
const provided = value => value === null || value === undefined || (typeof value === 'string' && !value.trim()) ? '未提供' : value;
const row = cells => `| ${cells.map(cell => escapeMarkdown(provided(cell))).join(' | ')} |`;

function markdown(guide) {
  const source = guide.source;
  const lines = ['# Motion.md：剪辑与复用指南', '',
    `- 项目：${escapeMarkdown(provided(source.title))}（${escapeMarkdown(source.projectId)}）`,
    `- 指南：${guide.id}；版本：${guide.version}；创建时间：${guide.createdAt}`,
    `- 来源修订：${guide.sourceRevision}；来源签名：${guide.sourceSignature}`, `- 快照 SHA-256：${guide.sha256}`,
    `- 来源：${source.kind === 'plan' ? '分镜计划（plan）' : '实际时间线（timeline）'}`,
    `- 画幅：${source.width} × ${source.height}；帧率：${source.fps} fps`,
    `- 项目简介原文：${escapeMarkdown(provided(source.brief))}`, '',
    '旁白脚本不等于已生成音频。下列转场、声音提示与替换要求是原文备注，不代表效果已经执行；本指南不创建人工审批记录。', '',
    '## 画面与时间', '',
    source.kind === 'plan'
      ? '开始时间为按分镜顺序累计的计划时间；轨道 0、1 倍速和音量 1 是分镜组装约定，并不表示已经组装或渲染。'
      : '开始时间、轨道、间隙、叠加、播放速度与源入点按实际时间线记录；表格顺序保留原片段顺序，不压平布局。',
    '时间单位为秒；源素材时长仅取项目现有元数据，不读取文件。视频音量记录混音设置，不据此声称素材一定包含声音。',
    '时间线的中文、特殊字符或超长片段 ID 使用稳定摘要别名；原工程 ID 和布局保持原样。', '',
    row(['画面 ID', '画面说明', '旁白脚本', '开始', '时长', '结束', '轨道', '速度', '源入点', '音量', '素材文件名', '类型', '源时长']),
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'];
  for (const shot of source.shots) lines.push(row([shot.key, shot.description, shot.narration, shot.start, shot.duration,
    shot.start + shot.duration, shot.track, shot.speed, shot.sourceIn, shot.volume, shot.asset?.name, shot.asset?.kind, shot.asset?.duration]));
  lines.push('', `项目淡入：${source.fadeIn} 秒；淡出：${source.fadeOut} 秒。这些是现有项目设置，分镜计划尚不代表已执行。`, '',
    '## 声音文件与位置', '',
    '仅列出现有旁白、配乐设置、音频片段及元数据明确含声音的视频原声。旁白和配乐从实际时间线 0 秒开始；配乐源入点不是时间线延迟。',
    '项目旁白的混音增益为 1、循环配乐为 0.22；项目级声音的最终裁切时长由实际时间线决定，未读取文件时不推测。计划指南中的声音位置仍属于现有时间线，不自动对应计划分镜。', '',
    row(['声音 ID', '角色', '位置依据', '开始', '编排时长', '轨道', '速度', '源入点', '音量', '循环', '声音文件名', '类型', '源时长']),
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  const roles = { narration: '旁白音频', music: '背景配乐', timeline: '音频片段', original: '视频原声' };
  for (const audio of source.audio) {
    lines.push(row([audio.key, roles[audio.role], audio.placement === 'project' ? '项目级实际时间线' : '实际时间线片段',
      audio.start, audio.duration, audio.track, audio.speed, audio.sourceIn, audio.volume, audio.loop ? '是' : '否',
      audio.asset?.name, audio.asset?.kind, audio.asset?.duration]));
    if (audio.voice) lines.push('', `配音元数据（${escapeMarkdown(audio.key)}）：${VOICE_KEYS.filter(name => own(audio.voice, name))
      .map(name => `${name === 'speed' ? '合成语速' : name}=${escapeMarkdown(audio.voice[name])}`).join('；')}`, '');
  }
  if (!source.audio.length) lines.push('未提供声音文件或可确认的声音片段；旁白脚本仍只是文本。');
  lines.push('', '## 用户备注', '',
    `- 转场备注：${escapeMarkdown(provided(guide.notes.transitions))}`,
    `- 声音提示：${escapeMarkdown(provided(guide.notes.soundCues))}`,
    `- 素材替换要求：${escapeMarkdown(provided(guide.notes.replacements))}`,
    `- 品牌资料：${escapeMarkdown(provided(guide.notes.brandKit))}`,
    `- 用户提供的事实（approvedFacts）：${escapeMarkdown(provided(guide.notes.approvedFacts))}`, '',
    '品牌和事实仅引用用户填写的对应字段，不从项目简介推断，不生成审批结论。', '', '## 固定 DESIGN.md 引用', '');
  if (guide.designReference) {
    const reference = guide.designReference;
    lines.push(`- 名称：${escapeMarkdown(reference.name)}`, `- 工件 ID：${escapeMarkdown(reference.artifactId)}`,
      `- 固定修订：${reference.revision}`, `- SHA-256：${reference.sha256}`,
      `- 引用原文：${escapeMarkdown(provided(reference.content))}`, '', '该引用固定到上述修订和摘要，不追随设计文档后续修改。');
  } else lines.push('未提供');
  lines.push('', '## 创建独立分镜', '',
    '复用会生成新分镜 ID，全部素材待替换；旧素材名、源入点和声音设置仅作为参考，不绑定文件，也不继承审批、输出、任务或历史。',
    '实际时间线只有在单一画面轨道、从 0 秒连续（容差一帧）、1 倍速、每画面至少 0.1 秒且总时长不超过 3600 秒时才可转换。其他布局仍可下载本指南，按真实位置人工重建。', '');
  return lines.join('\n');
}

export function motionGuideView(project, guideId) {
  const guides = history(project);
  if (guideId !== undefined && guideId !== null && typeof guideId !== 'string') throw new Error('指南 ID 必须是字符串');
  const selected = guideId ? guides.find(guide => guide.id === guideId) : guides.at(-1);
  if (!selected) {
    if (guideId) throw new Error('动作指南不存在');
    return { guide: null, markdown: '', stale: false, versions: [], limit: LIMIT };
  }
  let stale = true;
  try { stale = projectSource(project, selected.source.kind).signature !== selected.sourceSignature; }
  catch { /* Deleted assets or an emptied source invalidate the snapshot, not its read. */ }
  return { guide: immutable(selected), markdown: markdown(selected), stale,
    versions: guides.map(({ id, version, createdAt, sourceRevision, source }) => ({ id, version, createdAt, sourceRevision, source: source.kind })), limit: LIMIT };
}

export function reuseMotionGuide(value) {
  const guide = checkedGuide(value);
  const source = guide.source;
  let shots = source.shots;
  if (source.kind === 'timeline') {
    const reject = reason => { throw new Error(`该时间线不能转换为独立分镜：${reason}；仍可下载保留真实布局的 Motion.md 指南`); };
    if (new Set(shots.map(shot => shot.track)).size !== 1) reject('画面使用多个轨道');
    if (shots.some(shot => shot.speed !== 1)) reject('包含非 1 倍速画面');
    if (shots.some(shot => shot.duration < 0.1)) reject('画面时长不足 0.1 秒');
    shots = [...shots].sort((a, b) => a.start - b.start);
    let cursor = 0;
    for (const shot of shots) {
      if (Math.abs(shot.start - cursor) > 1 / source.fps + 1e-9) reject('画面存在间隙、重叠或非零起点，超出一帧容差');
      cursor += shot.duration;
    }
    if (Math.max(cursor, ...shots.map(shot => shot.start + shot.duration)) > 3600) reject('总时长超过 3600 秒');
  }
  const ids = new Set(source.shots.map(shot => shot.key));
  const result = { shots: shots.map(shot => {
    let id;
    do { id = randomUUID(); } while (ids.has(id));
    ids.add(id);
    return { id, description: shot.description, narration: shot.narration, duration: shot.duration, assetId: null, sourceIn: 0 };
  }), brief: source.brief, width: source.width, height: source.height, fps: source.fps,
  guideNotes: { guideId: guide.id, version: guide.version, sha256: guide.sha256, notes: copy(guide.notes), source: copy(source) } };
  if (guide.designReference) result.designReference = copy(guide.designReference);
  return result;
}
