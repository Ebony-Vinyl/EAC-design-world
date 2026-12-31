import { narrationPhrases } from '../local-kokoro.mjs';

// Kokoro v1.1-zh emits mono float samples at 24 kHz. All pauses below are in ms.
const frames = ms => Math.round(ms * 24);

function delivery(phrase, speed) {
  // For unpunctuated transcripts, cue a breath before a clear shift in the
  // sentence. Only the inference input gets the comma; keep the script intact.
  const text = phrase.trim().replace(/(\p{Script=Han}{10,}?)(?=(?:但是|然而|与此同时|可就在这时|直到后来)\p{Script=Han}{4})/gu, '$1，');
  const end = text.replace(/["'”’）)」』]+$/u, '');
  const question = /[？?]$/u.test(end);
  const emphatic = /[！!]$/u.test(end);
  const trailing = /(?:…|\.{3})$/u.test(end);
  const lines = phrase.match(/\r\n|[\r\n]/g)?.length || 0;
  // Use the model's duration control, so changes in pace do not shift pitch.
  // Give short questions time to land and keep longer explanatory lines moving.
  const pace = trailing ? 0.95 : question ? 0.975 : emphatic ? 1.03 : [...text].length >= 18 ? 1.04 : 1;
  const pause = lines > 1 ? 600 : lines ? 430 : trailing ? 520 : question ? 390 : emphatic ? 310
    : /[。.]$/u.test(end) ? 350 : /[；;]$/u.test(end) ? 260 : /[，、：,:]$/u.test(end) ? 165 : 80;
  return { text, speed: Math.min(1.8, Math.max(0.55, speed * pace)), pause: frames(pause / Math.sqrt(speed)) };
}

// Only cut inside sustained quiet regions. Keep soft consonants and breaths at
// either end of a gap, and leave short hesitations and deliberate ellipses alone.
function quietRuns(samples) {
  const runs = [];
  let start = 0;
  for (let i = 0; i < samples.length; i += frames(5)) {
    const end = Math.min(samples.length, i + frames(5));
    let energy = 0;
    for (let j = i; j < end; j++) energy += samples[j] ** 2;
    if (energy < (end - i) * 0.002 ** 2) continue;
    if (i - start >= frames(40)) runs.push([start, i]);
    start = end;
  }
  if (samples.length - start >= frames(40)) runs.push([start, samples.length]);
  return runs;
}

function shapePauses(samples, text, speed) {
  const gaps = quietRuns(samples);
  const lead = gaps[0]?.[0] === 0 ? gaps[0][1] : 0;
  if (lead === samples.length) throw new Error('本地配音未生成有效声音，请检查文案');
  const tail = gaps.at(-1)?.[1] === samples.length ? samples.length - gaps.at(-1)[0] : 0;
  const headRoom = Math.min(lead, frames(55));
  const tailRoom = Math.min(tail, frames(100));
  const start = lead - headRoom;
  let end = samples.length - tail + tailRoom;
  if (/[，、,]/u.test(text) && !/[—…]/u.test(text)) {
    const limit = frames(180 / Math.sqrt(speed));
    // Work right to left so earlier gap offsets remain valid. Preserve some
    // speaker-dependent variation instead of imposing identical comma lengths.
    for (const [a, b] of gaps.reverse()) {
      if (!a || b >= end || b - a <= limit) continue;
      const remove = Math.floor((b - a - limit) * 0.75);
      const cut = Math.floor((a + b - remove) / 2);
      const fade = frames(4);
      for (let i = 0; i < fade; i++) {
        const mix = i / fade;
        samples[cut + i] = samples[cut + i] * (1 - mix) + samples[cut + remove + i] * mix;
      }
      samples.copyWithin(cut + fade, cut + remove + fade, end);
      end -= remove;
    }
  }
  return { samples: samples.subarray(start, end), headRoom, tailRoom };
}

// Stream one utterance at a time, accounting for the silence already present
// on both sides of a join. Never concatenate a whole script in memory.
export function* renderNarration(script, speed, generate) {
  const chinese = /\p{Script=Han}/u.test(script);
  let pending = 0;
  for (const phrase of narrationPhrases(script)) {
    if (!/[\p{L}\p{N}]/u.test(phrase)) continue;
    const cue = chinese ? delivery(phrase, speed) : { text: phrase, speed };
    const { samples, sampleRate } = generate(cue.text, cue.speed);
    if (sampleRate !== 24000 || !(samples instanceof Float32Array) || !samples.every(Number.isFinite)
      || !samples.some(value => Math.abs(value) > 0.001)) throw new Error('本地配音未生成有效声音，请检查文案');
    if (!chinese) { yield samples; continue; }
    const audio = shapePauses(samples, cue.text, cue.speed);
    if (pending > audio.headRoom) yield new Float32Array(pending - audio.headRoom);
    yield audio.samples;
    pending = cue.pause - audio.tailRoom;
  }
}
