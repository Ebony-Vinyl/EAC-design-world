import { mkdir, readdir, rename, rm, stat, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { probeMedia, runMediaProcess } from './index.mjs';

export async function timelineMediaIdentity(asset) {
  const info = await stat(asset.path);
  if (!info.isFile()) throw new Error('素材文件不可用');
  return `${asset.path}:${info.size}:${info.mtimeMs}`;
}
export async function createTimelineMedia({ asset, outputDir, sourceIdentity, signal }) {
  signal?.throwIfAborted();
  const identity = await timelineMediaIdentity(asset);
  if (sourceIdentity && identity !== sourceIdentity) throw new Error('素材文件已变化，请重新生成缩略图与波形');
  await mkdir(outputDir, { recursive: true });
  const temporary = await mkdtemp(join(outputDir, '.timeline-media-'));
  const destination = join(outputDir, 'timeline-media');
  try {
    const probe = await probeMedia(asset.path, { signal });
    const duration = asset.kind === 'image' ? 0 : probe.duration;
    if (asset.kind !== 'image' && (!Number.isFinite(duration) || duration <= 0 || duration > 3600)) throw new Error('缩略图与波形支持最长一小时的有效素材');
    const count = asset.kind === 'image' ? 1 : 12;
    const args = ['-hide_banner', '-nostdin', '-y', '-v', 'error', '-i', asset.path];
    if (asset.kind !== 'audio') {
      const filter = `${asset.kind === 'image' ? '' : `fps=fps=${count / duration}:start_time=0,`}scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2`;
      await runMediaProcess('ffmpeg', [...args, '-an', '-vf', filter, '-frames:v', String(count), '-q:v', '5', join(temporary, 'thumb-%02d.jpg')], { signal, timeout: 120000 });
    }
    const audio = probe.streams.some(stream => stream.codec_type === 'audio');
    if (audio) await runMediaProcess('ffmpeg', [...args, '-filter_complex', '[0:a:0]aformat=channel_layouts=mono,showwavespic=s=2048x64:colors=0x34c5ad[v]', '-map', '[v]', '-frames:v', '1', join(temporary, 'waveform.png')], { signal, timeout: 120000 });
    const frames = (await readdir(temporary)).filter(name => /^thumb-\d+\.jpg$/.test(name)).sort();
    if (asset.kind !== 'audio' && !frames.length) throw new Error('未能从素材解码出缩略图');
    if (identity !== await timelineMediaIdentity(asset)) throw new Error('生成期间素材已变化，未发布过时预览');
    signal?.throwIfAborted();
    await rename(temporary, destination);
    return { assetId: asset.id, sourceIdentity: identity, duration,
      thumbnails: frames.map((name, index) => ({ time: asset.kind === 'image' ? 0 : index * duration / count, path: join(destination, name) })),
      waveform: audio ? join(destination, 'waveform.png') : null };
  } finally { await rm(temporary, { recursive: true, force: true }); }
}