import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { createEngine } from '../src/engine.mjs';
import { createMotionComposition, createMotionLayer } from '../src/motion-composition.mjs';
import { probeMedia } from '../src/media/index.mjs';

test('queued motion export renders the pinned design revision through real capture and FFmpeg QA', { timeout: 60000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eac-native-motion-render-'));
  const engine = await createEngine({ dataDir: directory });
  try {
    const project = await engine.handle('design_project_create', { title: 'Motion export', kind: 'motion' });
    const composition = { ...createMotionComposition(), width: 320, height: 180, duration: 1, fps: 6, background: '#dde5f8' };
    const layer = { ...createMotionLayer('rect', composition, 'mark'), fill: '#4d6bfe' };
    layer.keyframes.x = [{ time: 0, value: 20, easing: 'linear' }, { time: 1, value: 180, easing: 'linear' }];
    composition.layers.push(layer);
    const source = await engine.handle('motion_composition', { action: 'save', projectId: project.id, name: 'motion.html', composition, revision: 0 });
    const submitted = await engine.handle('job_submit', { projectId: project.id, type: 'render-motion', params: { artifactId: source.id, revision: 1 } });
    composition.background = '#ffffff';
    await engine.handle('motion_composition', { action: 'save', projectId: project.id, name: 'motion.html', composition, revision: 1 });
    let job;
    do { await setTimeout(50); job = await engine.handle('job_status', { jobId: submitted.id }); } while (['queued', 'running'].includes(job.status));
    assert.equal(job.status, 'completed', job.error);
    assert.equal(job.result.sourceRevision, 1);
    assert.equal(job.result.deterministic, true);
    assert.equal(job.result.qa.ok, true);
    assert.equal(job.result.productionReady, true);
    assert.deepEqual(job.result.missingAssets, []);
    assert.match(await readFile(job.result.source, 'utf8'), /#dde5f8/);
    const probe = await probeMedia(job.result.path);
    const video = probe.streams.find(stream => stream.codec_type === 'video');
    assert.equal(video.width, 320); assert.equal(video.height, 180);
    assert.ok(Math.abs(Number(probe.format.duration) - 1) < 0.05);
    assert.equal((await engine.designStore.readContent(source.id)).revision, 2);
    const evidence = 'artifacts/architecture/motion-editor';
    await mkdir(evidence, { recursive: true });
    await copyFile(job.result.path, join(evidence, 'render.mp4'));
    await copyFile(job.result.source, join(evidence, 'render-source.html'));
    await writeFile(join(evidence, 'render-receipt.json'), JSON.stringify({ at: new Date().toISOString(), node: process.version, platform: process.platform,
      artifactRevision: job.result.sourceRevision, latestRevision: 2, width: video.width, height: video.height, duration: probe.format.duration,
      deterministic: job.result.deterministic, exactPixels: job.result.exactPixels, pixelCheck: job.result.pixelCheck, qa: job.result.qa,
      missingAssets: job.result.missingAssets }, null, 2));
  } finally { await engine.close(); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
