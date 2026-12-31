import test from 'node:test';
import assert from 'node:assert/strict';
import { narrationPhrases } from '../src/local-kokoro.mjs';
import { renderNarration } from '../src/media/kokoro-prosody.mjs';

function phraseAudio(...lengths) {
  // Alternating silence / speech. Opposite signs distinguish the two words.
  const samples = new Float32Array(lengths.reduce((sum, ms) => sum + ms * 24, 0));
  let offset = 0;
  for (const [i, ms] of lengths.entries()) {
    if (i % 2) samples.fill(i === 1 ? 0.2 : -0.2, offset, offset + ms * 24);
    offset += ms * 24;
  }
  return { samples, sampleRate: 24000 };
}

test('Kokoro keeps punctuation and paragraphs together and varies model tempo within the requested limits', () => {
  const script = '她问：“票价是3.14元吗？”\r\n\r\n等等……到站了！';
  assert.deepEqual([...narrationPhrases(script)], ['她问：“票价是3.14元吗？”\r\n\r\n', '等等……', '到站了！']);
  const calls = [];
  const generate = (text, speed) => { calls.push({ text, speed }); return phraseAudio(110, 300, 220); };
  const chunks = [...renderNarration(script, 1, generate)];
  assert.deepEqual(calls.map(c => c.text), ['她问：“票价是3.14元吗？”', '等等……', '到站了！']);
  assert.ok(calls[1].speed < calls[0].speed && calls[0].speed < 1 && calls[2].speed > 1);
  assert.deepEqual(chunks.map(chunk => chunk.length / 24), [455, 445, 455, 365, 455]);
  assert.equal(chunks[1].length / 24 + 55 + 100, 600, 'paragraph accounts for existing silence on both sides');
  calls.length = 0;
  for (const speed of [0.55, 1.8]) Array.from(renderNarration(script, speed, generate));
  assert.ok(calls.every(c => c.speed >= 0.55 && c.speed <= 1.8));
});

test('Kokoro shortens long comma gaps while preserving both words, brief hesitations and uninterrupted speech', () => {
  const render = (script, gap) => [...renderNarration(script, 1, () => phraseAudio(100, 150, gap, 170, 220))][0];
  const samples = render('走吧，天快亮了。', 400);
  assert.equal(samples.length / 24, 55 + 150 + 235 + 170 + 100);
  assert.equal(samples.filter(v => v > 0).length, 150 * 24);
  assert.equal(samples.filter(v => v < 0).length, 170 * 24);
  assert.equal(render('走吧，天快亮了。', 70).length / 24, 55 + 150 + 70 + 170 + 100);
  assert.equal(render('走吧——天快亮了。', 400).length / 24, 55 + 150 + 400 + 170 + 100);
  const raw = phraseAudio(0, 120);
  assert.deepEqual([...renderNarration('你好', 1, () => raw)], [raw.samples]);
});

test('unpunctuated transitions get a breath without rewriting words, numbers or English clips', () => {
  const calls = [];
  const generate = (text, speed) => { calls.push({ text, speed }); return phraseAudio(110, 300, 220); };
  Array.from(renderNarration('我们以为前面的山路已经走完了但是天黑之前还有3.5公里。', 1, generate));
  assert.equal(calls[0].text, '我们以为前面的山路已经走完了，但是天黑之前还有3.5公里。');
  assert.ok(calls[0].speed > 1);
  const [english] = renderNarration('At last, we made it!', 0.95, generate);
  assert.deepEqual(calls[1], { text: 'At last, we made it!', speed: 0.95 });
  assert.equal(english.length / 24, 630);
  assert.throws(() => Array.from(renderNarration('无声', 1, () => phraseAudio(300))), /未生成有效声音/);
});
