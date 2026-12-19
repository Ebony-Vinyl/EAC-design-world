import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createEngine } from '../src/engine.mjs';
import { renderTimeline } from '../src/media/index.mjs';

function ffmpeg(args) {
  const result = spawnSync('ffmpeg', ['-v', 'error', ...args], { windowsHide: true });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}

test('save rejects invalid layouts and both direct and batch FFmpeg exports place the inset only in its time window', { timeout: 90000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-pip-render-'));
  const engine = await createEngine({ dataDir: directory });
  try {
    let project = await engine.handle('project_create', { title: '画中画渲染', width: 160, height: 90, fps: 12 });
    for (const color of ['blue', 'red']) {
      const path = join(directory, `${color}.mp4`);
      ffmpeg(['-f', 'lavfi', '-i', `color=c=${color}:s=160x90:r=12:d=2`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path]);
      project = await engine.handle('asset_import', { projectId: project.id, path });
    }
    const base = { id: 'screen', assetId: project.assets[0].id, start: 0, duration: 2, track: 0, volume: 0 };
    const pip = { version: 1, corner: 'bottom-right', width: 0.4, margin: 0.05 };
    const insert = { id: 'speaker', assetId: project.assets[1].id, start: 0.5, duration: 1, track: 1, volume: 0, pip };
    const save = clips => engine.handle('timeline_update', { projectId: project.id, revision: project.revision, clips });
    await assert.rejects(save([base, { ...insert, pip: { ...pip, width: 1.1 } }]), /画中画/);
    project = await save([base, insert]);
    assert.deepEqual(project.clips[1].pip, pip);
    for (const count of [2, 11]) {
      const outputPath = join(directory, `output-${count}.mp4`);
      const clips = Array.from({ length: count - 1 }, (_, i) => ({ ...project.clips[0], id: `blue-${i}` }));
      clips.push(project.clips[1]);
      await renderTimeline({ project: { ...project, clips }, outputPath });
      for (const t of ['0.25', '1', '1.75']) {
        const pixels = ffmpeg(['-ss', t, '-i', outputPath, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
        assert.equal(pixels.length, 160 * 90 * 3);
        const rgb = (x, y) => [...pixels.subarray((160 * y + x) * 3, (160 * y + x) * 3 + 3)];
        assert.ok(rgb(12, 12)[2] > 200, `base covered: ${count} clips at ${t}`);
        assert.ok(rgb(125, 70)[t === '1' ? 0 : 2] > 200, `wrong inset: ${count} clips at ${t}`);
      }
    }
  } finally {
    await engine.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
