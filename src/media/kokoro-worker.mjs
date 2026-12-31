// One process per narration: keep synchronous CPU inference off the server thread
// and allow cancellation even in the middle of a long native call.
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { narrationPhrases } from '../local-kokoro.mjs';

const [input, output, speaker, speed] = process.argv.slice(2);
const { default: { OfflineTts } } = await import(pathToFileURL(resolve('../sherpa-onnx-node/non-streaming-tts.js')).href);
// The model directory is the worker cwd. Commas in the user's path must not
// be interpreted as separators in the lexicon and normalization file lists.
const tts = new OfflineTts({
  model: {
    kokoro: { model: 'model.int8.onnx', voices: 'voices.bin', tokens: 'tokens.txt', lexicon: 'lexicon-zh.txt,lexicon-us-en.txt' },
    numThreads: 2, provider: 'cpu',
  },
  ruleFsts: 'phone-zh.fst,date-zh.fst,number-zh.fst', maxNumSentences: 1, silenceScale: 0.4,
});
if (tts.numSpeakers !== 103 || tts.sampleRate !== 24000) throw new Error('中文音色包版本不匹配');

const fd = openSync(output, 'wx');
try {
  let spoken = false;
  for (const text of narrationPhrases(readFileSync(input, 'utf8'))) {
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    const { samples, sampleRate } = tts.generate({ text, sid: Number(speaker), speed: Number(speed) });
    if (sampleRate !== 24000 || !(samples instanceof Float32Array) || !samples.every(Number.isFinite)
      || !samples.some(value => Math.abs(value) > 0.001)) throw new Error('本地配音未生成有效声音，请检查文案');
    // Each phrase already includes the speaker's leading and trailing pauses.
    writeFileSync(fd, samples);
    spoken = true;
  }
  if (!spoken) throw new Error('请提供可朗读的中文或英文文案');
} finally { closeSync(fd); }
