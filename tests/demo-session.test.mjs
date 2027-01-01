import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDemoSession } from '../scripts/demo-session.mjs';

async function session(t, handle) {
  const dir = await mkdtemp(join(tmpdir(), 'eac-demo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const demo = createDemoSession({ handle }, join(dir, 'artifacts', 'state.json'), 1);
  assert.deepEqual(await demo.loadState(), {});
  await demo.saveState({ projectId: 'demo', footage: 'input.mp4' });
  return demo;
}

test('demo grading preserves the latest timeline revision and untouched clips', async t => {
  const project = { id: 'demo', revision: 2, clips: [{ id: 1 }, { id: 2 }], captions: [{ text: 'A' }], subtitleStyle: { size: 18 } };
  const demo = await session(t, (op, args) => {
    assert.equal(args.projectId, project.id);
    if (op === 'project_get') return structuredClone(project);
    assert.equal(op, 'timeline_update');
    assert.equal(args.revision, project.revision);
    assert.deepEqual(args.captions, project.captions);
    assert.deepEqual(args.subtitleStyle, project.subtitleStyle);
    return Object.assign(project, args, { revision: args.revision + 1 });
  });
  await demo.grade('warm');
  await demo.grade('{"exposure":0.1}', 0);
  assert.deepEqual(project.look, { preset: 'warm' });
  assert.deepEqual(project.clips, [{ id: 1, grading: { exposure: 0.1 } }, { id: 2 }]);
  await demo.grade(null);
  assert.equal(project.look, null);
  assert.equal(project.revision, 5);
});

test('demo jobs preserve state, distinguish render policies and propagate failures', async t => {
  let status = 'completed', polls = 0;
  const demo = await session(t, (op, args) => {
    if (op === 'job_submit') {
      assert.equal(args.projectId, 'demo');
      if (args.type === 'grade-preview') assert.equal(args.params.framesPerClip, 3);
      return { id: args.type };
    }
    assert.equal(op, 'job_status');
    if (!polls++) return { status: 'running' };
    return { type: args.jobId, status, result: { path: args.jobId, warnings: [], frames: [] } };
  });
  await demo.preview();
  await demo.render({ remember: false });
  assert.deepEqual(await demo.loadState(), { projectId: 'demo', footage: 'input.mp4', lastPreview: 'grade-preview' });
  await demo.render();
  assert.equal((await demo.loadState()).lastRender, 'render');
  status = 'cancelled';
  await assert.rejects(demo.exportAll(), /export cancelled/);
  status = 'failed';
  await assert.rejects(demo.render(), /render failed/);
});
