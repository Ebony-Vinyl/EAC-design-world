import { basename, dirname, join, resolve } from 'node:path';
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { probeMedia, runMediaProcess } from './index.mjs';

export async function createReviewSheet({ path, outputPath, duration, signal }) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 3600) throw new Error('Review sheet requires a valid duration.');
  const source = resolve(path), output = resolve(outputPath);
  if (source === output) throw new Error('Review sheet must not replace source media.');
  signal?.throwIfAborted();
  const [inputFile, outputFile] = await Promise.all([source, output].map(path => stat(path, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  })));
  if (inputFile && outputFile && inputFile.dev === outputFile.dev && inputFile.ino === outputFile.ino) {
    throw new Error('Review sheet must not replace source media.');
  }
  signal?.throwIfAborted();
  await mkdir(dirname(output), { recursive: true });
  const temporary = await mkdtemp(join(dirname(output), '.eac-media-'));
  const staged = join(temporary, basename(output));
  try {
    await runMediaProcess('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', source,
      '-vf', `fps=${12 / duration}:start_time=0,scale=480:-2,tile=4x3:padding=4:margin=4:color=white`,
      '-frames:v', '1', staged], { signal, timeout: 120_000 });
    const media = await probeMedia(staged, { signal });
    if (!media.hasVideo || !media.width || !media.height) throw new Error('Review sheet has no decodable image.');
    await runMediaProcess('ffmpeg', ['-v', 'error', '-xerror', '-i', staged, '-frames:v', '1', '-f', 'null', '-'],
      { signal, timeout: 120_000 });
    signal?.throwIfAborted();
    await rename(staged, output);
    return { path: output, sampleCount: 12, columns: 4, rows: 3, duration, reviewRequired: true };
  } catch (error) {
    if (error.name === 'AbortError' || error instanceof TypeError) throw error;
    throw new Error(`成片抽帧失败：${error.message}`, { cause: error });
  } finally {
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}
