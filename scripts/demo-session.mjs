import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

function parseLook(value) {
  if (!value) return null;
  return value.trim().startsWith('{') ? JSON.parse(value) : { preset: value };
}

export function createDemoSession(engine, stateFile, pollMs = 1500) {
  async function loadState() {
    try { return JSON.parse(await readFile(stateFile, 'utf8')); } catch { return {}; }
  }

  async function saveState(state) {
    await mkdir(dirname(stateFile), { recursive: true });
    await writeFile(stateFile, JSON.stringify(state, null, 2), 'utf8');
  }

  async function submit(type, params) {
    const { projectId } = await loadState();
    const { id: jobId } = await engine.handle('job_submit', { projectId, type, params });
    for (;;) {
      const job = await engine.handle('job_status', { jobId });
      if (job.status === 'completed') return job.result;
      if (job.status === 'failed' || job.status === 'cancelled') {
        throw new Error(`任务 ${job.type} ${job.status}：${job.error}`);
      }
      await delay(pollMs);
    }
  }

  async function preview() {
    const result = await submit('grade-preview', { framesPerClip: 3 });
    console.log(`对比表：${result.path}`);
    console.log(`调色已应用：${result.gradedApplied ? '是' : '否（当前无 look/grading）'}`);
    const byClip = new Map();
    for (const frame of result.frames) {
      if (!byClip.has(frame.clipIndex)) byClip.set(frame.clipIndex, []);
      byClip.get(frame.clipIndex).push(frame);
    }
    for (const [clipIndex, frames] of byClip) {
      const first = frames[0];
      const line = frames.map(f => `Y${f.graded.lumaAvg.toFixed(0)}`).join('/');
      const sat = frames.map(f => f.graded.saturationAvg.toFixed(2)).join('/');
      const clipping = frames.map(f => `${(f.graded.highlightClip * 100).toFixed(1)}%/${(f.graded.shadowCrush * 100).toFixed(1)}%`).join(' ');
      console.log(`  片段${clipIndex} ${first.grade || '未调色'} · 平均亮度 ${line} · 饱和 ${sat} · 原片 Y${first.original.lumaAvg.toFixed(0)} 饱和 ${first.original.saturationAvg.toFixed(2)} · 裁切 ${clipping}`);
    }
    for (const warning of result.warnings) console.log(`护栏：${warning}`);
    await saveState({ ...(await loadState()), lastPreview: result.path });
  }

  async function grade(value, clipIndex) {
    const { projectId } = await loadState();
    const project = await engine.handle('project_get', { projectId });
    const grading = parseLook(value);
    const whole = clipIndex === undefined;
    const clips = whole ? project.clips : project.clips.map((item, i) => i === clipIndex ? { ...item, grading } : item);
    const updated = await engine.handle('timeline_update', {
      projectId: project.id, revision: project.revision, clips, captions: project.captions || [],
      subtitleStyle: project.subtitleStyle, look: whole ? grading : project.look ?? null,
    });
    const label = whole ? 'look ' : `片段 ${clipIndex} 调色`;
    console.log(`${label}已更新（revision ${updated.revision}）：${JSON.stringify(grading)}`);
  }

  async function render({ remember = true } = {}) {
    const result = await submit('render', {});
    console.log(`成片：${result.path}`);
    console.log(`质检：${result.qa?.ok ? '通过' : '失败'} · 时长 ${result.qa?.duration?.toFixed?.(2)}s · 抽帧 ${result.review?.path}`);
    for (const warning of result.qa?.warnings || []) console.log(`警告：${warning}`);
    if (remember) await saveState({ ...(await loadState()), lastRender: result.path });
  }

  async function exportAll({ notes = true } = {}) {
    const result = await submit('export', {});
    console.log(`导出完成：${result.files?.length ?? 0} 个文件`);
    for (const file of result.files || []) console.log(`  ${file}`);
    if (result.jianYingDraftInstalled) console.log(`剪映草稿已安装：${result.jianYingDraftInstalled}`);
    if (notes) for (const note of result.notes || []) console.log(`说明：${note}`);
  }

  return { loadState, saveState, submit, preview, grade, render, exportAll };
}
