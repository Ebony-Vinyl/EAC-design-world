import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDataDirectory } from './local-runtime.mjs';

// Speaker IDs belong to the v1.1-zh voices.bin, not to the cloud Kokoro endpoint.
export const KOKORO_VOICES = [
  { id: 'kokoro-zf-001', name: '知夏', gender: '女声', speaker: 3, speed: 0.97, description: '自然舒缓，适合日常讲述和产品介绍。' },
  { id: 'kokoro-zf-004', name: '小满', gender: '女声', speaker: 6, speed: 1.04, description: '节奏轻快，适合短视频和开场白。' },
  { id: 'kokoro-zm-010', name: '云川', gender: '男声', speaker: 59, speed: 0.94, description: '留出更多停顿，适合故事和纪录片旁白。' },
  { id: 'kokoro-zm-016', name: '松言', gender: '男声', speaker: 65, speed: 1.01, description: '节奏明快，适合教程和内容解说。' },
];
export const KOKORO_ASSET = {
  label: 'Kokoro 中文音色包', filename: 'kokoro-int8-multi-lang-v1_1.tar.bz2',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_1.tar.bz2',
  bytes: 147082503, sha256: '6ea79a9e7384721688b715d0fd4075a057559ca98e82b17760ead993918c777c',
};

// Optional, version-pinned Node packages. EAC's signed updates do not run npm
// install, and the host must be able to start without any native TTS modules.
const SHERPA = '2.0.4';
const target = `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;
const packages = {
  node: [15399, '0e843137db4beaf61519041dbb3e319055e1c5e6f89f89f47fe69f8f3a806c8a'],
  'win-x64': [9321134, 'c06fd841b2b3c62b2c4f31b47a5262c4924d30872c2f4b6ba415f8cc40e44cee'],
  'win-arm64': [8901508, '726746f2ffb97df9586a8be2ef2f188d387ab33476486e5585fb612e6077bd19'],
  'darwin-x64': [12045255, '59357df99ecbb1ce6a665fd6e848ef8c73336e7c934e8b0078b64dbe2f5df05f'],
  'darwin-arm64': [10822267, 'a282cf279c5e437dc66646508952131da7f98c791bdd7c73f7031dcc406c1be0'],
  'linux-x64': [11957555, '12ea991d3532b9f0780071e52d706ff744b3badacd54600652ea667e9a98c7ab'],
  'linux-arm64': [14753238, 'ac29f524c3746ad7f3ec97c5a6ee90fdae5b4bcf74c08aae558f8f89f3d26a19'],
};
const libraries = {
  win32: ['onnxruntime.dll', 'onnxruntime_providers_shared.dll', 'sherpa-onnx-c-api.dll'],
  darwin: ['libonnxruntime.dylib', 'libsherpa-onnx-c-api.dylib'],
  linux: ['libonnxruntime.so', 'libsherpa-onnx-c-api.so'],
};
function runtimeAsset(key, files) {
  const [bytes, sha256] = packages[key];
  const name = `sherpa-onnx-${key}`, filename = `${name}-${SHERPA}.tgz`;
  return { label: name, filename, bytes, sha256, folder: name, prefix: 'package', files,
    url: `https://registry.npmjs.org/${name}/-/${filename}` };
}
export const KOKORO_ASSETS = packages[target] ? [
  runtimeAsset('node', ['package.json', 'addon.js', 'addon-static-import.js', 'non-streaming-tts.js']),
  runtimeAsset(target, ['package.json', 'sherpa-onnx.node', ...libraries[process.platform]]),
  { ...KOKORO_ASSET, folder: 'model', prefix: 'kokoro-int8-multi-lang-v1_1',
    files: ['LICENSE', 'model.int8.onnx', 'voices.bin', 'tokens.txt', 'lexicon-zh.txt', 'lexicon-us-en.txt',
      'phone-zh.fst', 'date-zh.fst', 'number-zh.fst'] },
] : [];

export const KOKORO_WORKER = fileURLToPath(new URL('./media/kokoro-worker.mjs', import.meta.url));
export const NARRATION_SAMPLE = '清晨，阳光穿过窗帘，落在桌边。今天，我们一起去看看这座城市慢慢醒来的样子。';

// Render changes invalidate only previews, never the installed model or projects.
export const kokoroPreview = (paths, id) => join(paths.root, `${id}-v2.wav`);

// Bound inference even for unpunctuated scripts. Prefer clause boundaries and
// keep Unicode code points intact; never split a decimal at its period.
export function* narrationPhrases(text) {
  // Keep quotes, repeated punctuation and paragraph breaks with the preceding
  // utterance so the worker can distinguish a question from a paragraph break.
  let cursor = 0;
  for (const match of text.matchAll(/(?:[。！？!?；;…\r\n]+|\.+(?=\s|$))[。！？!?；;…"'”’）)」』]*(?:[ \t]*[\r\n]+)*|$/gu)) {
    const next = match.index + match[0].length;
    const chars = Array.from(text.slice(cursor, next));
    cursor = next;
    for (let start = 0; start < chars.length;) {
      let end = Math.min(start + 72, chars.length);
      if (end < chars.length) {
        const boundary = chars.slice(start, end).findLastIndex(c => /[，、：,:\s]/u.test(c));
        if (boundary >= 24) end = start + boundary + 1;
      }
      yield chars.slice(start, end).join('');
      start = end;
    }
  }
}

export function kokoroLayout(root) {
  return { root, model: join(root, 'model'), ready: join(root, 'ready.json') };
}

export function kokoroPaths(dataDir = localDataDirectory()) {
  return kokoroLayout(join(dataDir, 'voice', `kokoro-v1_1-${SHERPA}-${target}`));
}

export async function kokoroInstalled(dataDir) {
  const paths = kokoroPaths(dataDir);
  try {
    const marker = JSON.parse(await readFile(paths.ready, 'utf8'));
    if (!KOKORO_ASSETS.length || !KOKORO_ASSETS.every(asset => marker[asset.folder] === asset.sha256)) return false;
    const files = KOKORO_ASSETS.flatMap(asset => asset.files.map(file => join(paths.root, asset.folder, file)));
    return (await Promise.all(files.map(file => stat(file)))).every(info => info.isFile() && info.size > 0);
  } catch { return false; }
}
