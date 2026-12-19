import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine } from '../src/engine.mjs';
import { createMotionComposition, createMotionLayer } from '../src/motion-composition.mjs';

async function withEngine(run) {
  const dataDir = await mkdtemp(join(tmpdir(), 'eac-motion-variant-'));
  const engine = await createEngine({ dataDir });
  try { await run(engine); }
  finally { await engine.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}

test('aspect variants scale into three canvases, preserve the selected source revision and reject collisions', () => withEngine(async engine => {
  const project = await engine.handle('design_project_create', { title: 'Aspect variants', kind: 'motion' });
  const composition = createMotionComposition();
  const layer = { ...createMotionLayer('text', composition, 'layer-1'), x: 240, y: 120, width: 480, height: 200, fontSize: 80,
    keyframes: { x: [{ time: 0, value: 240, easing: 'linear' }, { time: 2, value: 400, easing: 'linear' }],
      y: [{ time: 0, value: 120, easing: 'linear' }], scale: [{ time: 0, value: 1, easing: 'linear' }] } };
  const image = { ...createMotionLayer('image', composition, 'still'), locked: true,
    src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' };
  composition.layers = [layer, image];
  const source = await engine.handle('motion_composition', { action: 'save', projectId: project.id, name: 'source.html', revision: 0, composition });
  const newer = structuredClone(composition);
  newer.layers[0].text = 'new revision';
  await engine.handle('motion_composition', { action: 'save', projectId: project.id, name: source.name, revision: 1, composition: newer });
  for (const [aspect, dimensions, scale] of [['landscape', [1280, 720], 1], ['portrait', [720, 1280], 0.5625], ['square', [1080, 1080], 0.84375]]) {
    const variant = await engine.handle('motion_composition', { action: 'aspect_variant', projectId: project.id,
      artifactId: source.id, revision: 1, aspect });
    assert.equal(variant.revision, 1);
    assert.equal(variant.name, `${source.name.replace(/\.html$/i, '')}-${aspect}.html`);
    const read = await engine.handle('motion_composition', { action: 'read', projectId: project.id, artifactId: variant.id, revision: 1 });
    assert.deepEqual([read.composition.width, read.composition.height], dimensions);
    assert.equal(read.composition.layers[0].width, Math.round(layer.width * scale));
    assert.equal(read.composition.layers[0].height, Math.round(layer.height * scale));
    assert.equal(read.composition.layers[0].x, Math.round(layer.x * scale));
    assert.equal(read.composition.layers[0].fontSize, Math.max(6, Math.round(layer.fontSize * scale)));
    assert.equal(read.composition.layers[0].keyframes.x[1].value, Math.round(400 * scale * 1000) / 1000);
    assert.equal(read.composition.layers[0].text, layer.text);
    assert.equal(read.composition.layers[1].src, image.src);
    assert.equal(read.composition.layers[1].locked, true);
    assert.equal(read.composition.layers[1].width, Math.round(image.width * scale));
    assert.equal(read.composition.layers[0].keyframes.scale[0].value, Math.round(scale * 1000) / 1000);
    await assert.rejects(engine.handle('motion_composition', { action: 'aspect_variant', projectId: project.id,
      artifactId: source.id, revision: 1, aspect, name: variant.name }), /同名文件/);
  }
  assert.equal((await engine.handle('motion_composition', { action: 'read', projectId: project.id, artifactId: source.id, revision: 1 })).composition.layers[0].text, layer.text);
  assert.equal((await engine.handle('motion_composition', { action: 'read', projectId: project.id, artifactId: source.id, revision: 2 })).composition.layers[0].text, 'new revision');
  const other = await engine.handle('design_project_create', { title: 'Other', kind: 'motion' });
  await assert.rejects(engine.handle('motion_composition', { action: 'aspect_variant', projectId: other.id,
    artifactId: source.id, revision: 1, aspect: 'portrait' }), /不属于/);
  for (const revision of [undefined, 0, -1, 1.2]) {
    await assert.rejects(engine.handle('motion_composition', { action: 'aspect_variant', projectId: project.id,
      artifactId: source.id, revision, aspect: 'square' }), /revision/);
  }
  await assert.rejects(engine.handle('motion_composition', { action: 'aspect_variant', projectId: project.id, artifactId: source.id, revision: 1, aspect: 'panorama' }), /画幅必须/);
}));
