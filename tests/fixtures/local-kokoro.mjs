import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KOKORO_ASSETS, KOKORO_VOICES, kokoroPreview } from '../../src/local-kokoro.mjs';

// Exercise the actual worker, staging and FFmpeg paths without downloading any
// models during CI. The tone encodes the selected speaker; duration follows rate.
export async function installTestPack({ paths }) {
  for (const asset of KOKORO_ASSETS) {
    const dir = join(paths.root, asset.folder);
    await mkdir(dir);
    for (const file of asset.files) await writeFile(join(dir, file), file === 'package.json' ? '{}' : 'fixture');
  }
  await writeFile(join(paths.root, 'sherpa-onnx-node/non-streaming-tts.js'), `
    module.exports.OfflineTts = class {
      numSpeakers = 103;
      sampleRate = 24000;
      generate({ text, sid, speed }) {
        const samples = new Float32Array(Math.round(this.sampleRate / speed));
        if (text !== 'silent') samples.forEach((_, i) => { samples[i] = 0.25 * Math.sin(i * (200 + sid) * Math.PI * 2 / this.sampleRate); });
        return { samples, sampleRate: this.sampleRate };
      }
    };
  `);
  await writeFile(kokoroPreview(paths, KOKORO_VOICES[0].id), 'new sample');
}
