import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createMotionGuide, motionGuideView, reuseMotionGuide } from '../src/motion-guide.mjs';

const at = '2026-12-11T09:10:11.000Z';
const guideId = 'bc2a45c2-7653-46c1-bbf5-14f363e17a5b';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const clone = value => structuredClone(value);
const sha = value => createHash('sha256').update(value, 'utf8').digest('hex');
const json = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(json).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${json(value[key])}`).join(',')}}`;
};
const resign = guide => { const { sha256, ...prehash } = guide; return { ...prehash, sha256: sha(json(prehash)) }; };
const projectFixture = () => ({ id: 'project-1', revision: 7, title: '秋日短片', brief: '给品牌青禾做一个蓝色、有权威认证感的短片。',
  width: 1920, height: 1080, fps: 25, fadeIn: 0.2, fadeOut: 0.3,
  assets: [
    { id: 'v1', path: 'C:\\private\\campaign\\forest.mp4', name: 'forest.mp4', kind: 'video', duration: 20 },
    { id: 'i1', path: '/private/media/logo.png', name: 'logo.png', kind: 'image', duration: 0 },
    { id: 'a1', path: '/private/audio/bird.ogg', name: 'bird.ogg', kind: 'audio', duration: 10 },
  ], clips: [], production: { shots: [
    { id: 'shot-1', description: '林间清晨', narration: '听见风经过', duration: 1.5, assetId: null, sourceIn: 0 },
    { id: 'shot-2', description: '片名出现', narration: '', duration: 0.5, assetId: null, sourceIn: 0 },
  ] }, history: [], jobs: [], lastOutput: { path: '/private/output.mp4' } });
const clip = (overrides = {}) => ({ id: 'clip-1', assetId: 'v1', path: 'C:\\private\\campaign\\forest.mp4', kind: 'video',
  description: '树影', narration: '风向远方', start: 0, duration: 1, track: 0, speed: 1, sourceIn: 2, volume: 0.5, ...overrides });
const make = (project, source = 'plan', input = {}, metadata = {}) => createMotionGuide(project, { source, ...input }, { id: guideId, at, ...metadata });
const saved = (project, guide) => ({ ...project, motionGuides: [guide] });
const view = (project, guide) => motionGuideView(saved(project, guide));

test('plan snapshots are detached, deeply immutable, JSON-only and independently hashed', () => {
  const project = projectFixture();
  const before = clone(project);
  const guide = make(project);
  assert.deepEqual(project, before);
  assert.deepEqual(guide.notes, { transitions: '', soundCues: '', replacements: '', brandKit: '', approvedFacts: '' });
  assert.deepEqual(guide.source.shots.map(({ start, duration, track, speed, sourceIn, volume, asset }) =>
    ({ start, duration, track, speed, sourceIn, volume, asset })), [
    { start: 0, duration: 1.5, track: 0, speed: 1, sourceIn: 0, volume: 1, asset: null },
    { start: 1.5, duration: 0.5, track: 0, speed: 1, sourceIn: 0, volume: 1, asset: null },
  ]);
  assert.equal(guide.sourceRevision, 7);
  assert.equal(guide.createdAt, at);
  assert.equal(guide.version, 1);
  const { sha256, ...prehash } = guide;
  assert.equal(sha256, sha(json(prehash)), 'canonical SHA-256 verified outside the implementation');
  assert.deepEqual(JSON.parse(JSON.stringify(guide)), guide);
  for (const value of [guide, guide.source, guide.source.shots, guide.source.shots[0], guide.source.audio, guide.notes]) assert.ok(Object.isFrozen(value));
  assert.throws(() => { guide.source.shots[0].duration = 900; }, TypeError);
  assert.throws(() => { guide.notes.brandKit = '伪造品牌'; }, TypeError);
  project.production.shots[0].description = '后续修改';
  assert.equal(guide.source.shots[0].description, '林间清晨');
});

test('plan reuse accepts missing material and generates independent unbound IDs without production evidence', () => {
  const project = projectFixture();
  project.production.planApproval = { note: '旧审批', signature: 'old' };
  project.production.deliveryApproval = { note: '旧交付' };
  project.production.assembledPlan = 'old';
  project.production.shots[0].assetId = 'v1';
  project.production.shots[0].sourceIn = 3;
  project.history.push({ path: '/private/history.mov' });
  const guide = make(project, 'plan', { notes: { replacements: '换成海边' } });
  const reused = reuseMotionGuide(guide);
  const again = reuseMotionGuide(guide);
  assert.deepEqual(Object.keys(reused).sort(), ['brief', 'fps', 'guideNotes', 'height', 'shots', 'width']);
  assert.equal(reused.brief, project.brief);
  assert.equal(reused.width, 1920); assert.equal(reused.height, 1080); assert.equal(reused.fps, 25);
  assert.deepEqual(reused.shots.map(({ id, ...shot }) => shot), project.production.shots.map(({ id, ...shot }) => ({ ...shot, assetId: null, sourceIn: 0 })));
  assert.equal(new Set([...reused.shots, ...again.shots].map(shot => shot.id)).size, 4);
  for (const shot of reused.shots) { assert.match(shot.id, uuidPattern); assert.ok(!project.production.shots.some(old => old.id === shot.id)); }
  assert.equal(reused.guideNotes.source.shots[0].sourceIn, 3);
  assert.equal(reused.guideNotes.source.shots[0].asset.name, 'forest.mp4');
  assert.equal(reused.guideNotes.notes.replacements, '换成海边');
  assert.equal(reused.guideNotes.sha256, guide.sha256);
  assert.doesNotMatch(JSON.stringify(reused), /private|planApproval|deliveryApproval|assembledPlan|lastOutput|history|jobs|assetId":"v1"/);
  reused.shots[0].description = '可编辑的新分镜';
  reused.guideNotes.source.shots[0].description = '独立参考';
  assert.equal(guide.source.shots[0].description, '林间清晨');
});

test('missing brand, facts, effects and audio are explicit and never inferred from the brief or script', () => {
  const project = projectFixture();
  const guide = make(project);
  const result = view(project, guide);
  assert.equal(result.stale, false);
  assert.equal(guide.notes.brandKit, ''); assert.equal(guide.notes.approvedFacts, '');
  assert.deepEqual(guide.source.audio, []);
  for (const label of ['品牌资料', '用户提供的事实（approvedFacts）', '转场备注', '声音提示', '素材替换要求']) assert.ok(result.markdown.includes(`${label}：未提供`));
  assert.match(result.markdown, /旁白脚本不等于已生成音频/);
  assert.match(result.markdown, /备注，不代表效果已经执行/);
  assert.match(result.markdown, /累计的计划时间/);
  assert.match(result.markdown, /未提供声音文件/);
  assert.doesNotMatch(result.markdown, /用户已确认|审批已通过|审核通过/);
});

test('timeline export preserves ordering, tracks, gaps, speeds, source positions and gain while reuse refuses it', () => {
  const project = projectFixture();
  project.clips = [clip({ id: 'top', start: 3, duration: 2, track: 3, speed: 2, sourceIn: 4, volume: 0.25 }),
    clip({ id: 'base', start: 0, duration: 1, track: 0, speed: 1, sourceIn: 1, volume: 0 })];
  const before = clone(project);
  const guide = make(project, 'timeline');
  assert.deepEqual(guide.source.shots.map(({ key, start, duration, track, speed, sourceIn, volume }) =>
    ({ key, start, duration, track, speed, sourceIn, volume })), [
    { key: 'top', start: 3, duration: 2, track: 3, speed: 2, sourceIn: 4, volume: 0.25 },
    { key: 'base', start: 0, duration: 1, track: 0, speed: 1, sourceIn: 1, volume: 0 },
  ]);
  const markdown = view(project, guide).markdown;
  assert.match(markdown, /\| top \| 树影 \| 风向远方 \| 3 \| 2 \| 5 \| 3 \| 2 \| 4 \| 0.25 \| forest/);
  assert.match(markdown, /实际时间线记录/);
  assert.throws(() => reuseMotionGuide(guide), /多个轨道.*仍可下载保留真实布局的 Motion.md 指南/);
  assert.deepEqual(project, before);
  assert.doesNotMatch(JSON.stringify(guide), /private|C:|\\\\|"path"/);
});

test('single-track consecutive timeline reuse sorts by actual start and preserves only the new shot specification', () => {
  const project = projectFixture();
  project.clips = [clip({ id: 'second', start: 1, duration: 2, track: 7 }), clip({ id: 'first', start: 0, track: 7 })];
  const guide = make(project, 'timeline');
  assert.deepEqual(guide.source.shots.map(shot => shot.key), ['second', 'first']);
  const result = reuseMotionGuide(guide);
  assert.deepEqual(result.shots.map(shot => shot.duration), [1, 2]);
  for (const shot of result.shots) {
    assert.deepEqual(Object.keys(shot).sort(), ['assetId', 'description', 'duration', 'id', 'narration', 'sourceIn']);
    assert.equal(shot.assetId, null); assert.equal(shot.sourceIn, 0);
  }
  assert.deepEqual(result.guideNotes.source.shots.map(shot => shot.sourceIn), [2, 2]);
});

test('timeline reuse rejects each unrepresentable layout while the truthful export remains available', async t => {
  const cases = [
    ['gap', [clip(), clip({ id: 'next', start: 1.5 })], /间隙/],
    ['nonzero start', [clip({ start: 0.1 })], /非零起点/],
    ['overlap', [clip({ duration: 2 }), clip({ id: 'next', start: 1 })], /重叠/],
    ['multiple nonoverlapping tracks', [clip(), clip({ id: 'next', start: 1, track: 1 })], /多个轨道/],
    ['speed', [clip({ speed: 0.5 })], /非 1 倍速/],
    ['short shot', [clip({ duration: 0.09 })], /不足 0.1 秒/],
  ];
  for (const [name, clips, reason] of cases) await t.test(name, () => {
    const project = projectFixture(); project.clips = clips;
    const guide = make(project, 'timeline');
    assert.deepEqual(guide.source.shots.map(shot => [shot.start, shot.duration, shot.track, shot.speed]), clips.map(shot => [shot.start, shot.duration, shot.track, shot.speed]));
    assert.ok(view(project, guide).markdown.length > 1000);
    assert.throws(() => reuseMotionGuide(guide), error => reason.test(error.message) && /仍可下载保留真实布局的 Motion.md 指南/.test(error.message));
  });
});

test('one-frame continuity tolerance is bounded against cumulative time and exact duration caps remain strict', () => {
  const project = projectFixture();
  for (const offset of [-1 / 25, 1 / 25]) {
    project.clips = [clip(), clip({ id: 'second', start: 1 + offset })];
    assert.equal(reuseMotionGuide(make(project, 'timeline')).shots.length, 2);
  }
  project.clips = [clip(), clip({ id: 'second', start: 1.04001 })];
  assert.throws(() => reuseMotionGuide(make(project, 'timeline')), /一帧容差/);
  project.clips = [clip(), clip({ id: 'second', start: 1.03 }), clip({ id: 'third', start: 2.06 })];
  assert.throws(() => reuseMotionGuide(make(project, 'timeline')), /一帧容差/, 'small errors cannot accumulate into an unreported layout change');
  project.clips = [clip({ duration: 3600, sourceIn: 0 })];
  assert.equal(reuseMotionGuide(make(project, 'timeline')).shots[0].duration, 3600);
});

test('audio facts distinguish source offsets, actual timeline positions, synthesis speed and unknown durations', () => {
  const project = projectFixture();
  project.assets[0].probe = { streams: [{ codec_type: 'video' }, { codec_type: 'audio' }] };
  project.assets.push({ id: 'voice-file', path: 'D:\\secret\\voice.flac', name: 'voice.flac', kind: 'audio', duration: 6.5 });
  project.voicePath = 'D:\\secret\\voice.flac';
  project.voiceInfo = { id: 'voice-A', name: '清朗', provider: 'local', language: 'zh-CN', model: 'voice-model', speed: 1.2, secret: 'must not copy' };
  project.musicPath = '/private/music/theme.mp3'; project.musicStart = 3;
  project.clips = [clip({ start: 1, duration: 2, track: 2, speed: 1.5, volume: 0.4 }),
    clip({ id: 'bird', assetId: 'a1', path: '/private/audio/bird.ogg', kind: 'audio', start: 4, duration: 1.5, track: 4, speed: 0.5, sourceIn: 2, volume: 0.7 })];
  const guide = make(project, 'timeline');
  const byRole = Object.fromEntries(guide.source.audio.map(audio => [audio.role, audio]));
  assert.deepEqual(byRole.timeline, { key: 'audio-bird', role: 'timeline', placement: 'timeline', start: 4, duration: 1.5, track: 4,
    speed: 0.5, sourceIn: 2, volume: 0.7, loop: false, asset: { name: 'bird.ogg', kind: 'audio', duration: 10 } });
  assert.equal(byRole.original.start, 1); assert.equal(byRole.original.speed, 1.5); assert.equal(byRole.original.volume, 0.4);
  assert.equal(byRole.narration.start, 0); assert.equal(byRole.narration.duration, null); assert.equal(byRole.narration.asset.duration, 6.5);
  assert.equal(byRole.narration.track, null); assert.equal(byRole.narration.speed, 1); assert.equal(byRole.narration.voice.speed, 1.2);
  assert.equal(byRole.narration.volume, 1); assert.equal(byRole.narration.loop, false);
  assert.equal(byRole.music.start, 0); assert.equal(byRole.music.sourceIn, 3); assert.equal(byRole.music.volume, 0.22); assert.equal(byRole.music.loop, true);
  assert.equal(byRole.music.duration, null); assert.equal(byRole.music.asset.duration, null);
  const markdown = view(project, guide).markdown;
  for (const name of ['bird', 'voice', 'theme', 'forest']) assert.ok(markdown.includes(name));
  assert.match(markdown, /配乐源入点不是时间线延迟/);
  assert.match(markdown, /合成语速=1.2/);
  assert.doesNotMatch(JSON.stringify(guide), /must not copy|secret|private|D:|"path"/);
  const plan = make(project);
  assert.equal(plan.source.audio.find(item => item.role === 'timeline').start, 4, 'plan docs do not pretend audio was realigned to the plan');
});

test('unprobed video does not invent audio and file metadata is sanitized across Windows, POSIX and UNC names', () => {
  const project = projectFixture();
  project.assets[0].name = 'C:\\classified\\forest.mp4';
  project.assets[1].name = '\\\\server\\private\\logo.png';
  project.production.shots[0].assetId = 'v1'; project.production.shots[1].assetId = 'i1';
  project.clips = [clip()];
  const guide = make(project);
  assert.deepEqual(guide.source.shots.map(shot => shot.asset.name), ['forest.mp4', 'logo.png']);
  assert.deepEqual(make(project, 'timeline').source.audio, []);
  assert.doesNotMatch(view(project, guide).markdown, /classified|private|server|C:/);
});

test('dangerous raw text remains unchanged in JSON and cannot forge Markdown tables, HTML or commands', () => {
  const project = projectFixture();
  const attack = '原文 | 伪造\n| --- |\r\n<script>alert(1)</script> &lt;img&gt; [点我](file:///C:/secret) `x` ![i](javascript:evil) \\ **粗体**\u2028# 假标题\u202e伪装后缀';
  project.title = '<img src=x onerror=evil>|假'; project.brief = attack;
  project.production.shots[0].description = attack; project.production.shots[0].narration = attack;
  project.assets[0].name = '<svg onload=evil>|source.mp4'; project.production.shots[0].assetId = 'v1';
  const notes = Object.fromEntries(['transitions', 'soundCues', 'replacements', 'brandKit', 'approvedFacts'].map(key => [key, attack]));
  const guide = make(project, 'plan', { notes });
  assert.deepEqual(guide.notes, notes); assert.equal(guide.source.shots[0].description, attack);
  const markdown = view(project, guide).markdown;
  assert.doesNotMatch(markdown, /<script|<svg|<img|\n\| --- \|\r|\u2028|\u202e|file:\/\/\/|javascript:evil/);
  for (const escaped of ['&#124;', '&#10;', '&#13;', '&lt;script&gt;', '&amp;lt;img&amp;gt;', '\\[点我\\]', String.raw`\(file\:\/\/\/C\:\/secret\)`, '\\`x\\`', '&#8232;', '&#8238;', '\\# 假标题']) assert.ok(markdown.includes(escaped), escaped);
  const rows = markdown.split('\n').filter(line => line.startsWith('| '));
  assert.equal(rows.length, 6, 'two visual rows and fixed headers only; user newlines never add table rows');
  for (const line of rows) assert.equal(line.split('|').length, 15, 'all table cells keep their fixed column boundaries');
});

test('DESIGN reference pins its identity, revision, digest and escaped content without reading a file', () => {
  const project = projectFixture();
  const content = '# DESIGN\n主色：青绿 | <style>任意原文</style>\n参考 [本地](file:///not-read.md)';
  const designReference = { artifactId: 'design-123', revision: 4, name: 'DESIGN.md', sha256: sha(content), content };
  const guide = make(project, 'plan', { designReference });
  assert.deepEqual(guide.designReference, designReference);
  assert.ok(Object.isFrozen(guide.designReference));
  const markdown = view(project, guide).markdown;
  for (const needle of ['design-123', '固定修订：4', sha(content), '主色：青绿 &#124; &lt;style&gt;']) assert.ok(markdown.includes(needle));
  const result = reuseMotionGuide(guide);
  assert.deepEqual(result.designReference, designReference);
  result.designReference.content = 'independent'; assert.equal(guide.designReference.content, content);
  const metadataOnly = make(project, 'plan', { designReference: { artifactId: 'design-123', revision: 2, name: 'DESIGN.md', sha256: 'a'.repeat(64) } });
  assert.match(view(project, metadataOnly).markdown, /引用原文：未提供/);
  assert.throws(() => make(project, 'plan', { designReference: { ...designReference, sha256: 'b'.repeat(64) } }), /与 SHA-256 不一致/);
});

test('reads select the highest version, support historical IDs and return an explicit empty state', () => {
  const project = projectFixture();
  assert.deepEqual(motionGuideView(project), { guide: null, markdown: '', stale: false, versions: [], limit: 32 });
  assert.throws(() => motionGuideView(project, 'missing'), /动作指南不存在/);
  const first = make(project);
  project.motionGuides = [first]; project.revision++;
  const second = createMotionGuide(project, { source: 'plan', notes: { transitions: '轻切' } }, { at });
  project.motionGuides = [second, first];
  const result = motionGuideView(project);
  assert.equal(result.guide.id, second.id); assert.equal(result.guide.version, 2); assert.equal(result.limit, 32);
  assert.deepEqual(result.versions.map(({ id, version, sourceRevision, source }) => ({ id, version, sourceRevision, source })), [
    { id: first.id, version: 1, sourceRevision: 7, source: 'plan' },
    { id: second.id, version: 2, sourceRevision: 8, source: 'plan' },
  ]);
  assert.equal(motionGuideView(project, first.id).guide.id, first.id);
  assert.equal(motionGuideView(project, '').guide.id, second.id);
  assert.equal(motionGuideView(project, null).guide.id, second.id);
  assert.throws(() => motionGuideView(project, 'missing'), /动作指南不存在/);
  assert.throws(() => motionGuideView(project, 42), /指南 ID 必须是字符串/);
});

test('Markdown bytes are deterministic across repeated reads and reordered persisted keys', () => {
  const project = projectFixture();
  const guide = make(project);
  const first = view(project, guide).markdown;
  const reorder = item => item && typeof item === 'object' ? Array.isArray(item) ? item.map(reorder)
    : Object.fromEntries(Object.keys(item).reverse().map(key => [key, reorder(item[key])])) : item;
  const second = view(project, reorder(clone(guide))).markdown;
  assert.deepEqual(Buffer.from(first), Buffer.from(second));
  assert.equal(first, view(project, guide).markdown);
  assert.equal(first.endsWith('\n'), true);
});

test('every snapshot field participates in integrity checks before download or reuse', async t => {
  const project = projectFixture();
  project.production.shots[0].assetId = 'v1';
  const content = '原设计';
  const guide = make(project, 'plan', { designReference: { artifactId: 'design', revision: 1, name: 'DESIGN.md', content, sha256: sha(content) } });
  const changes = [
    ['description', item => { item.source.shots[0].description = 'forged'; }],
    ['source metadata', item => { item.source.width = 1280; }],
    ['nested asset', item => { item.source.shots[0].asset.name = 'injected.png'; }],
    ['notes', item => { item.notes.approvedFacts = '伪造通过'; }],
    ['signature', item => { item.sourceSignature = 'c'.repeat(64); }],
    ['revision', item => { item.sourceRevision++; }],
    ['time', item => { item.createdAt = '2026-12-12T00:00:00.000Z'; }],
    ['version', item => { item.version++; }],
    ['design', item => { item.designReference.revision++; }],
    ['digest', item => { item.sha256 = '0'.repeat(64); }],
  ];
  for (const [name, change] of changes) await t.test(name, () => {
    const corrupted = clone(guide); change(corrupted);
    assert.throws(() => view(project, corrupted), /完整性校验失败/);
    assert.throws(() => reuseMotionGuide(corrupted), /完整性校验失败/);
    assert.throws(() => createMotionGuide(saved(project, corrupted), { source: 'plan' }), /完整性校验失败/);
  });
  const invalidHistory = saved(project, guide);
  const second = createMotionGuide(invalidHistory, { source: 'plan' });
  const badOld = clone(guide); badOld.notes.brandKit = '篡改旧版本';
  assert.throws(() => motionGuideView({ ...project, motionGuides: [badOld, second] }), /完整性校验失败/, 'latest reads verify retained history too');
});

test('source signatures ignore revision-only changes, approvals, output history and unrelated assets', () => {
  const project = projectFixture();
  project.production.shots[0].assetId = 'v1';
  const guide = make(project);
  project.motionGuides = [guide]; project.revision += 10; project.updatedAt = 'later';
  project.production.planApproval = { note: '仅修改审批' }; project.production.deliveryApproval = { note: '交付' };
  project.history.push({ arbitrary: true }); project.jobs.push({ status: 'completed' }); project.lastOutput = { path: '/new/output.mp4' };
  project.assets.push({ id: 'unrelated', path: '/not-used.mov', name: 'unused.mov', kind: 'video', duration: 9 });
  project.assets[0].analysis = { data: '仅分析结果' };
  assert.equal(motionGuideView(project).stale, false);
  const fresh = createMotionGuide(project, { source: 'plan', notes: { brandKit: '只改指南备注' } });
  assert.equal(fresh.sourceSignature, guide.sourceSignature);
  assert.notEqual(fresh.sha256, guide.sha256);
  project.motionGuides.push(fresh); project.revision++;
  assert.equal(motionGuideView(project, guide.id).stale, false);
  project.production.shots[0].narration = '脚本已改';
  assert.equal(motionGuideView(project, guide.id).stale, true);
});

test('all selected source facts invalidate staleness and deleted source data does not block historical reads', async t => {
  const changes = [
    ['title', project => { project.title = '另一个片名'; }],
    ['brief', project => { project.brief += '修改'; }],
    ['width', project => { project.width = 1280; }],
    ['fps', project => { project.fps = 30; }],
    ['fade', project => { project.fadeIn = 0.4; }],
    ['duration', project => { project.production.shots[0].duration = 2; }],
    ['asset removed', project => { project.assets = []; }],
    ['asset path', project => { project.assets[0].path = 'D:\\relocated\\forest.mp4'; }],
    ['asset identity', project => { project.assets[0].sha256 = 'f'.repeat(64); }],
    ['asset name', project => { project.assets[0].name = 'renamed.mp4'; }],
    ['plan empty', project => { project.production.shots = []; }],
    ['plan deleted', project => { delete project.production; }],
  ];
  for (const [name, change] of changes) await t.test(name, () => {
    const project = projectFixture(); project.production.shots[0].assetId = 'v1';
    const guide = make(project); const original = view(project, guide).markdown;
    change(project);
    const result = view(project, guide);
    assert.equal(result.stale, true); assert.equal(result.markdown, original);
    assert.equal(result.guide.source.shots[0].description, '林间清晨');
  });
});

test('timeline stale checks capture actual timing and audio metadata but ignore unrelated plan edits', () => {
  const project = projectFixture(); project.clips = [clip()];
  project.voicePath = '/private/voice.wav'; project.voiceInfo = { id: 'one' };
  const guide = make(project, 'timeline');
  project.production.shots[0].description = '不在时间线中的新计划';
  assert.equal(view(project, guide).stale, false);
  project.voiceInfo.id = 'two'; assert.equal(view(project, guide).stale, true);
  project.voiceInfo.id = 'one'; project.clips[0].start = 0.3; assert.equal(view(project, guide).stale, true);
  project.clips = []; assert.equal(view(project, guide).stale, true);
});

test('32 immutable versions are allowed and the next create refuses without pruning or mutation', () => {
  const project = projectFixture(); project.motionGuides = [];
  for (let index = 1; index <= 32; index++) {
    const guide = createMotionGuide(project, { source: 'plan', notes: { transitions: `版本 ${index}` } }, { at });
    assert.equal(guide.version, index); project.motionGuides.push(guide); project.revision++;
  }
  const before = JSON.stringify(project);
  assert.equal(motionGuideView(project).versions.length, 32);
  assert.equal(motionGuideView(project).guide.version, 32);
  assert.throws(() => createMotionGuide(project, { source: 'plan' }), /32 个版本上限.*不能继续创建/);
  assert.equal(JSON.stringify(project), before);
  assert.equal(new Set(project.motionGuides.map(guide => guide.id)).size, 32);
});

test('history and schema boundaries reject duplicate identities, foreign snapshots and JSON lookalikes', () => {
  const project = projectFixture(); const guide = make(project);
  assert.throws(() => motionGuideView({ ...project, motionGuides: [guide, guide] }), /ID 和版本必须唯一/);
  assert.throws(() => motionGuideView({ ...project, motionGuides: {} }), /最多保留 32/);
  assert.throws(() => motionGuideView({ ...project, motionGuides: new Array(1) }), /完整的 JSON 数组/);
  assert.throws(() => motionGuideView({ ...project, motionGuides: Array(33).fill(guide) }), /最多保留 32/);
  assert.throws(() => motionGuideView({ ...project, id: 'other-project', motionGuides: [guide] }), /不属于当前项目/);
  assert.throws(() => createMotionGuide(saved(project, guide), { source: 'plan' }, { id: guideId }), /ID 已存在/);
  for (const mutate of [
    item => { item.extra = true; }, item => { item.notes.extra = true; }, item => { item.source.shots[0].asset = { name: '/private/x.mp4', kind: 'video', duration: 2 }; },
    item => { item.source.shots[0].start = 1; }, item => { item.version = 33; },
  ]) {
    const item = clone(guide); mutate(item); const signed = resign(item);
    assert.throws(() => view(project, signed), Error, 'even a newly computed digest cannot bypass the snapshot schema');
    assert.throws(() => reuseMotionGuide(signed), Error);
  }
  for (const item of [null, [], new Date(), { ...guide, source: undefined }, { ...guide, extra: Infinity }, { ...guide, extra: 1n }]) assert.throws(() => reuseMotionGuide(item), Error);
  const cycle = clone(guide); cycle.source.self = cycle; assert.throws(() => reuseMotionGuide(cycle), /无循环/);
  const accessor = clone(guide); let called = false;
  Object.defineProperty(accessor.source, 'title', { enumerable: true, get() { called = true; return 'bad'; } });
  assert.throws(() => reuseMotionGuide(accessor), /普通 JSON/); assert.equal(called, false);
});

test('creation rejects unknown parameters, invalid notes, media counts, types and numeric boundaries', () => {
  const project = projectFixture();
  for (const input of [null, [], {}, { source: 'bad' }, { source: 'plan', extra: 1 }, { source: 'plan', notes: null },
    { source: 'plan', notes: { brandKit: { color: 'blue' } } }, { source: 'plan', notes: { approved: 'yes' } },
    { source: 'plan', notes: { transitions: 'x'.repeat(4001) } }, { source: 'plan', notes: { soundCues: 1 } }]) {
    assert.throws(() => createMotionGuide(project, input), Error);
  }
  for (const metadata of [null, [], { extra: true }, { id: '../path' }, { id: '' }, { at: 'yesterday' }, { at: '2026-02-30T00:00:00Z' }, { at: '2026-12-11' }]) {
    assert.throws(() => createMotionGuide(project, { source: 'plan' }, metadata), Error);
  }
  const cases = [
    project => { project.production.shots = []; }, project => { project.production.shots = Array(129).fill(project.production.shots[0]); },
    project => { project.production.shots[0] = null; }, project => { project.production.shots[0].description = ''; },
    project => { project.production.shots[0].duration = '1'; }, project => { project.production.shots[0].duration = NaN; },
    project => { project.production.shots[0].duration = Infinity; }, project => { project.production.shots[0].duration = 0.09; },
    project => { project.production.shots[0].sourceIn = -1; }, project => { project.production.shots[0].assetId = 'missing'; },
    project => { project.production.shots[0].assetId = 'a1'; }, project => { project.production.shots[1].id = 'shot-1'; },
    project => { project.production.shots[0].id = 'unsafe/path'; }, project => { project.production.shots[0].duration = 3600; },
    project => { project.width = 1919; }, project => { project.width = '1920'; }, project => { project.fps = 0; },
    project => { project.fps = 29.97; }, project => { project.fadeOut = -1; }, project => { project.revision = undefined; },
  ];
  for (const change of cases) { const input = projectFixture(); change(input); assert.throws(() => make(input), Error); }
  project.clips = [];
  assert.throws(() => make(project, 'timeline'), /1 至 128 个画面片段/);
  project.clips = [clip({ kind: 'audio', assetId: 'a1', path: '/private/audio/bird.ogg' })];
  assert.throws(() => make(project, 'timeline'), /1 至 128 个画面片段/);
  for (const change of [item => { item.track = 1.5; }, item => { item.track = -1; }, item => { item.speed = 0; },
    item => { item.volume = NaN; }, item => { item.duration = 0; }, item => { item.start = -1; }, item => { item.assetId = 'missing'; },
    item => { item.kind = 'image'; }]) {
    const input = projectFixture(); const item = clip(); change(item); input.clips = [item];
    assert.throws(() => make(input, 'timeline'), Error);
  }
});

test('actual timeline exports faithfully past the independent reuse duration cap', () => {
  const project = projectFixture();
  project.clips = [clip({ duration: 3600 }), clip({ id: 'next', start: 3600, duration: 1 })];
  const guide = make(project, 'timeline');
  assert.equal(guide.source.shots[1].start + guide.source.shots[1].duration, 3601,
    'actual source duration is documented faithfully instead of imposing a new source restriction');
  assert.match(view(project, guide).markdown, /\| next \| 树影 \| 风向远方 \| 3600 \| 1 \| 3601/);
  assert.throws(() => reuseMotionGuide(guide), /超过 3600 秒.*仍可下载保留真实布局的 Motion.md 指南/);
  project.clips = [clip({ duration: 3600 }), clip({ id: 'next', start: 3600, duration: 3600 })];
  const maximum = make(project, 'timeline');
  assert.equal(maximum.source.shots[1].start + maximum.source.shots[1].duration, 7200);
  assert.match(view(project, maximum).markdown, /\| next \| 树影 \| 风向远方 \| 3600 \| 3600 \| 7200/);
  assert.throws(() => reuseMotionGuide(maximum), /超过 3600 秒.*仍可下载保留真实布局的 Motion.md 指南/);
});

test('valid maximum notes, 128 shots and a 32 KiB design remain reusable; byte overflow is refused', () => {
  const project = projectFixture();
  project.production.shots = Array.from({ length: 128 }, (_, index) => ({ id: `shot-${index}`, description: '待配素材', narration: '', duration: 0.1, assetId: null, sourceIn: 0 }));
  const content = 'd'.repeat(32768);
  const notes = Object.fromEntries(['transitions', 'soundCues', 'replacements', 'brandKit', 'approvedFacts'].map(key => [key, '字'.repeat(4000)]));
  const reference = { artifactId: 'design', revision: 1, name: 'DESIGN.md', sha256: sha(content), content };
  const guide = make(project, 'plan', { notes, designReference: reference });
  assert.equal(guide.source.shots.length, 128); assert.equal(reuseMotionGuide(guide).shots.length, 128);
  assert.equal(guide.notes.brandKit.length, 4000); assert.equal(guide.designReference.content.length, 32768);
  assert.equal(view(project, guide).stale, false);
  assert.equal(Object.hasOwn(make(project, 'plan', { designReference: undefined }), 'designReference'), false);
  for (const overflow of ['d'.repeat(32769), '字'.repeat(10923)]) {
    assert.throws(() => make(project, 'plan', { designReference: { ...reference, content: overflow, sha256: sha(overflow) } }), /32768|32 KiB/);
  }
  for (const bad of [{ ...reference, extra: true }, { ...reference, revision: 0 }, { ...reference, sha256: 'bad' }, { ...reference, content: {} },
    { ...reference, artifactId: '/private/design' }]) assert.throws(() => make(project, 'plan', { designReference: bad }), Error);
  project.clips = Array.from({ length: 128 }, (_, index) => clip({ id: `clip-${index}`, start: index * 0.1, duration: 0.1 }));
  assert.equal(make(project, 'timeline').source.shots.length, 128);
  project.clips.push(clip({ id: 'clip-129', start: 12.8, duration: 0.1 }));
  assert.throws(() => make(project, 'timeline'), /1 至 128 个画面片段/);
});


test('timeline public IDs use stable safe aliases and whitespace-only descriptions remain reusable', () => {
  const project = projectFixture();
  const ids = ['镜头:1', 'clip with spaces', 'long-'.repeat(24), 'C:/private/clip-id'];
  project.clips = ids.map((id, index) => clip({ id, start: index, description: '   ', duration: 1 }));
  const before = JSON.stringify(project);
  const guide = make(project, 'timeline');
  assert.equal(JSON.stringify(project), before);
  assert.equal(new Set(guide.source.shots.map(shot => shot.key)).size, ids.length);
  assert.ok(guide.source.shots.every(shot => /^timeline-[a-f0-9]{64}$/.test(shot.key)));
  assert.deepEqual(make(project, 'timeline').source.shots.map(shot => shot.key), guide.source.shots.map(shot => shot.key));
  assert.ok(guide.source.shots.every(shot => /未提供画面说明/.test(shot.description)));
  const reused = reuseMotionGuide(guide);
  assert.ok(reused.shots.every(shot => shot.description.trim() && shot.assetId === null));
  assert.doesNotMatch(view(project, guide).markdown, /C:\/private|clip with spaces/);
});


test('safe aliases cannot collide with an existing literal timeline ID or hide duplicate original IDs', () => {
  const project = projectFixture(); project.clips = [clip({ id: '镜头:1' })];
  const alias = make(project, 'timeline').source.shots[0].key;
  project.clips.push(clip({ id: alias, start: 1 }));
  const guide = make(project, 'timeline');
  assert.notEqual(guide.source.shots[0].key, alias); assert.equal(guide.source.shots[1].key, alias);
  assert.equal(reuseMotionGuide(guide).shots.length, 2);
  project.clips[1].id = '镜头:1';
  assert.throws(() => make(project, 'timeline'), /ID 必须非空且唯一/);
});
