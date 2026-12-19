import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareShotPlan } from '../src/production.mjs';
import { pictureInPictureRect, validateClipPip } from '../src/clip-pip.mjs';
import { briefShots, makeVideoProjectInput, referenceCuts } from '../ui/video-creation-flow.mjs';
import { parseReferenceUrl, readReferenceVideo } from '../ui/video-reference.mjs';
import { composeTimeline, editTimelineRange } from '../ui/timeline-composition.mjs';

const pip = { version: 1, corner: 'bottom-right', width: 0.4, margin: 0.05 };
const base = { id: 'screen', path: '/screen.mp4', kind: 'video', duration: 10 };
const presenter = { id: 'presenter', path: '/presenter.mp4', kind: 'video', duration: 5 };
const card = { id: 'card', path: '/card.png', kind: 'image', duration: 0 };
const voice = { id: 'voice', path: '/voice.wav', kind: 'audio', duration: 6 };
const clip = { ...base, assetId: base.id, id: 'a', start: 2, sourceIn: 1, duration: 4, speed: 2, volume: 0.8, track: 1, grading: { exposure: 0.2 } };
const ids = () => { let index = 0; return () => `new-${++index}`; };

test('brief creates a bounded unapproved production plan with real project dimensions', () => {
  const input = { title: '  快速上手 ', audience: '新用户', aspectRatio: '9:16', duration: 10, summary: ' 开场\r\n\n演示\n总结 ' };
  const project = makeVideoProjectInput(input);
  assert.equal(project.title, '快速上手');
  assert.deepEqual([project.width, project.height, project.fps], [720, 1280, 30]);
  assert.match(project.brief, /新用户/);
  const shots = prepareShotPlan({ ...project, assets: [] }, briefShots(input.summary, input.duration));
  assert.deepEqual(shots.map(s => s.description), ['开场', '演示', '总结']);
  assert.equal(shots.reduce((n, s) => n + s.duration, 0), 10);
  assert.ok(shots.every(shot => shot.assetId === null));
  for (const text of ['', 'a'.repeat(1001), '镜头\n'.repeat(129)]) assert.throws(() => briefShots(text, 20), /分镜/);
  assert.throws(() => briefShots('镜头\n'.repeat(12), 1), /时长/);
});

test('reference cuts preserve the entire source with exact offsets and reject reversed, empty and oversize cuts', () => {
  assert.deepEqual(referenceCuts(9, '1.5, 3， 7.5').map(({ start, sourceIn, duration }) => [start, sourceIn, duration]),
    [[0, 0, 1.5], [1.5, 1.5, 1.5], [3, 3, 4.5], [7.5, 7.5, 1.5]]);
  assert.deepEqual(referenceCuts(1), [{ start: 0, sourceIn: 0, duration: 1 }]);
  for (const markers of ['0', '2 1', '1 1', '1.002 1.003', '3 NaN', '9', '15']) assert.throws(() => referenceCuts(9, markers), /剪点/);
  assert.throws(() => referenceCuts(200, Array.from({ length: 128 }, (_, i) => i + 1).join(',')), /128/);
});

test('reference downloads are bounded public browser reads and do not forward URL names, credentials or referrers', async () => {
  const bytes = new Uint8Array([23, 8, 16]);
  const file = await readReferenceVideo('https://media.example/demo.mp4?temporary=1#start', { request: async (url, options) => {
    assert.equal(url, 'https://media.example/demo.mp4?temporary=1');
    assert.equal(options.credentials, 'omit'); assert.equal(options.mode, 'cors'); assert.equal(options.referrerPolicy, 'no-referrer');
    return new Response(bytes, { headers: { 'content-type': 'video/mp4; charset=binary' } });
  } });
  assert.equal(file.name, 'reference.mp4'); assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes);
  for (const url of ['file:///home/video.mp4', 'https://u:p@example.org/v', 'http://media.example/v', 'javascript:alert(1)']) {
    assert.throws(() => parseReferenceUrl(url), /HTTPS/);
  }
});

test('link fallback distinguishes access, format, cancellation, page sizes and network failures', async () => {
  const resolve = (request, signal) => readReferenceVideo('https://media.example/short', { request, signal });
  await assert.rejects(resolve(() => new Response('', { status: 403 })), /登录/);
  await assert.rejects(resolve(() => new Response('fragment', { status: 206, headers: { 'content-type': 'video/mp4' } })), /完整/);
  await assert.rejects(resolve(() => new Response('not video', { headers: { 'content-type': 'application/json' } })), /完整/);
  await assert.rejects(resolve(() => new Response('', { headers: { 'content-type': 'video/mp4' } })), /没有返回/);
  await assert.rejects(resolve(() => new Response(new Uint8Array(1024 * 1024 + 1), { headers: { 'content-type': 'text/html' } })), /1 MB/);
  await assert.rejects(resolve(() => new Response('x', { headers: { 'content-type': 'video/mp4', 'content-length': 129 * 1024 * 1024 } })), /128 MB/);
  await assert.rejects(resolve(() => { throw new TypeError('fetch failed'); }), /跨域/);
  await assert.rejects(resolve(() => assert.fail('cancelled reads must not start'), AbortSignal.abort()), /取消/);
});

test('an exact range edit preserves speed-adjusted source continuity, look and overlapping legacy clips', () => {
  const rows = [clip, { ...clip, id: 'legacy' }, { ...voice, track: 2, start: 0 }];
  const before = structuredClone(rows);
  const result = editTimelineRange(rows, { index: 0, action: 'volume', start: 3, end: 4.5, volume: 0 }, ids());
  assert.deepEqual(result.slice(0, 3).map(c => [c.start, c.sourceIn, c.duration, c.volume]), [[2, 1, 1, 0.8], [3, 3, 1.5, 0], [4.5, 6, 1.5, 0.8]]);
  assert.deepEqual(result.slice(3), rows.slice(1)); assert.deepEqual(rows, before);
  assert.ok(result.slice(0, 3).every(c => c.speed === 2 && c.grading.exposure === 0.2));
  const gap = editTimelineRange(rows, { index: 0, action: 'remove', start: 3, end: 4.5 }, ids());
  assert.deepEqual(gap.slice(0, 2).map(c => [c.start, c.sourceIn]), [[2, 1], [4.5, 6]]);
  assert.throws(() => editTimelineRange(rows, { index: 0, action: 'isolate', start: 1, end: 3 }), /片段内/);
});

test('track replacement spans multiple cuts without shifting gaps, other tracks or untouched source tails', () => {
  const rows = [{ ...clip, duration: 1 }, { ...clip, id: 'b', start: 4, duration: 2 }, { ...voice, track: 2, start: 0 }];
  const operation = { track: 1, action: 'replace', start: 2.5, end: 5, asset: presenter, sourceIn: 1 };
  const changed = editTimelineRange(rows, operation, ids());
  assert.deepEqual(changed.slice(0, 4).map(c => [c.assetId, c.start, c.sourceIn, c.duration, c.speed]),
    [['screen', 2, 1, 0.5, 2], ['presenter', 2.5, 1, 0.5, 1], ['presenter', 4, 2.5, 1, 1], ['screen', 5, 3, 1, 2]]);
  assert.deepEqual(changed[4], rows[2]);
  assert.throws(() => editTimelineRange(rows, { ...operation, sourceIn: 3 }), /超出/);
  assert.throws(() => editTimelineRange(rows, { ...operation, asset: voice }), /音频/);
  assert.throws(() => editTimelineRange(rows, { ...operation, start: 3, end: 4 }), /没有/);
  assert.throws(() => editTimelineRange(Array.from({ length: 128 }, (_, i) => ({ ...clip, id: String(i) })),
    { index: 0, start: 3, end: 5, action: 'isolate' }), /128/);
});

test('combine speaker, screen and full-screen card with deliberate sound and deterministic layered placement', () => {
  const video = composeTimeline([], { base, asset: presenter, start: 1, end: 4, sourceIn: 1, pip }, ids());
  assert.deepEqual(video.map(c => [c.assetId, c.volume, c.track, c.duration]), [['screen', 1, 0, 10], ['presenter', 0, 1, 3]]);
  assert.deepEqual(pictureInPictureRect(video[1], { width: 160, height: 90 }), { x: 88, y: 50, width: 64, height: 36 });
  const full = composeTimeline(video, { asset: card, start: 2, end: 3 });
  assert.equal(full[2].track, 2); assert.equal(full[2].sourceIn, 0); assert.equal(full[2].pip, undefined);
  const extra = composeTimeline(full, { asset: presenter, start: 4, end: 5, sound: true, pip });
  assert.equal(extra[3].track, 1); assert.equal(extra[3].volume, 1);
  assert.equal(video.length, 2);
  assert.throws(() => composeTimeline([], { asset: card, start: 1, end: 2, pip }), /主画面/);
  assert.throws(() => composeTimeline(video, { asset: presenter, start: 0, end: 6, pip }), /源素材/);
  assert.throws(() => composeTimeline([{ ...clip, track: 100 }], { asset: card, start: 3, end: 4, pip }), /轨道/);
});

test('layout validation keeps preview and render inside even portrait, landscape and square frames', () => {
  assert.equal(validateClipPip(undefined, 'audio'), null);
  assert.throws(() => validateClipPip(pip, 'audio'), /视频或图片/);
  for (const invalid of [{ width: 0 }, { width: '0.3' }, { margin: -1 }, { margin: Infinity }, { corner: 'middle' }, { version: 2 }]) {
    assert.throws(() => validateClipPip({ ...pip, ...invalid }, 'video'), /画中画/);
  }
  for (const [width, height] of [[720, 1280], [160, 90], [1080, 1080]]) {
    for (const corner of ['top-left', 'top-right', 'bottom-left', 'bottom-right']) {
      const box = pictureInPictureRect({ kind: 'image', pip: { ...pip, corner } }, { width, height });
      assert.ok(Object.values(box).every(n => n >= 0 && n % 2 === 0));
      assert.ok(box.x + box.width <= width && box.y + box.height <= height);
      assert.equal(box.x < width / 2, corner.endsWith('left')); assert.equal(box.y < height / 2, corner.startsWith('top'));
    }
  }
});
