import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ROOT } from './paths.mjs';
import { assertHistoryRevision, prepareTimelineRestore } from './history.mjs';

export class Store {
  constructor(root = process.env.EAC_DATA_DIR || join(ROOT, '.eac')) {
    this.root = resolve(root);
    this.file = join(this.root, 'state.json');
    this.tail = Promise.resolve();
    this.cleanupFailures = [];
  }
  async init() {
    await mkdir(this.root, { recursive: true });
    try {
      this.state = JSON.parse(await readFile(this.file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`State file cannot be read: ${error.message}`);
      this.state = { version: 1, projects: [], jobs: [], settings: {
        outputRoot: join(this.root, 'outputs'), ttsVoice: '', quality: 'production',
        pexelsApiKey: '', pixabayApiKey: '', jamendoClientId: '', jianyingDraftRoot: '', imageApiBase: '', imageModel: '', imageApiKey: '', videoApiBase: '', videoModel: '', videoApiKey: '', ttsApiKey: '', audioApiKey: ''
      }};
    }
    this.state.settings = Object.fromEntries(['outputRoot', 'ttsVoice', 'quality',
      'pexelsApiKey', 'pixabayApiKey', 'jamendoClientId', 'jianyingDraftRoot', 'imageApiBase', 'imageModel', 'imageApiKey', 'videoApiBase', 'videoModel', 'videoApiKey', 'ttsApiKey', 'audioApiKey']
      .filter((key) => Object.hasOwn(this.state.settings, key)).map((key) => [key, this.state.settings[key]]));
    this.state.jobs = this.state.jobs.filter((job) => job.type !== 'concat-export');
    for (const project of this.state.projects) {
      delete project.concat;
      delete project.concatHandoff;
    }
    for (const job of this.state.jobs) {
      if (['running', 'queued'].includes(job.status)) {
        const interruptedAt = new Date().toISOString();
        job.status = 'failed';
        job.error = job.generation ? '生成进程已中断；原任务已保留，不会自动重新生成。' : '制作进程已中断。项目与已有素材已保留，请重新提交任务。';
        if (job.generation) {
          job.errorCode = 'GENERATION_INTERRUPTED';
          job.generation.firstFailure ??= { code: 'GENERATION_INTERRUPTED', message: job.error, at: interruptedAt };
          const attempts = Array.isArray(job.generation.attempts) ? job.generation.attempts : (job.generation.attempts = []);
          const epoch = job.generation.execution?.epoch;
          const action = job.generation.execution?.action;
          const startedAt = job.generation.execution?.startedAt || job.generation.execution?.queuedAt || job.startedAt || job.createdAt;
          const validTimestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
          if (Number.isSafeInteger(epoch) && epoch >= 1 && ['generate', 'resume', 'retry_save'].includes(action)
            && validTimestamp(startedAt) && !attempts.some(attempt => attempt?.epoch === epoch)) {
            attempts.push({ action, epoch, startedAt, finishedAt: interruptedAt, status: 'failed', errorCode: 'GENERATION_INTERRUPTED' });
            if (attempts.length > 16) attempts.splice(0, attempts.length - 16);
          }
        }
        if (job.generation?.submission?.phase === 'submit_started') job.generation.submission.phase = 'unknown';
        job.finishedAt = interruptedAt;
      }
    }
    await this.save();
    return this;
  }
  snapshot() { return structuredClone(this.state); }
  enqueue(work) {
    this.tail = this.tail.catch(() => {}).then(work);
    return this.tail;
  }
  save() {
    // Capture only when this write runs: queued saves must include a project
    // committed by an earlier operation, never overwrite it with stale bytes.
    return this.enqueue(() => this.writeState(this.state));
  }
  async writeState(state, { check = () => {}, beforeRename } = {}) {
    if (this.pendingWrite) throw Object.assign(new Error('生成任务写入状态尚无法确认'), { code: 'GENERATION_PERSISTENCE_UNAVAILABLE', writeOutcome: 'unknown' });
    const content = JSON.stringify(state, null, 2);
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, content, 'utf8');
      for (let attempt = 0; ; attempt += 1) {
        // A failed guard is a pre-commit rejection, never a rename error to retry.
        if (beforeRename) await beforeRename();
        check();
        try {
          await rename(temporary, this.file);
          return { committed: true };
        } catch (error) {
          // Classify a reported rename failure under the writer's queue. A
          // successfully replaced manifest must never be compensated away.
          let actual;
          try { actual = await readFile(this.file, 'utf8'); }
          catch (readError) {
            if (!['ENOENT', 'EISDIR', 'EACCES', 'EPERM'].includes(readError.code)) {
              this.pendingWrite = { content };
              error.writeOutcome = 'unknown';
              throw error;
            }
            if (['EACCES', 'EPERM'].includes(readError.code)) {
              this.pendingWrite = { content };
              error.writeOutcome = 'unknown';
              throw error;
            }
          }
          if (actual === content) return { committed: true };
          if (!['EPERM', 'EACCES'].includes(error.code) || attempt >= 4) {
            error.writeOutcome = 'not_committed';
            throw error;
          }
          await new Promise(done => setTimeout(done, 120 * (attempt + 1)));
        }
      }
    } catch (error) {
      error.writeOutcome ??= 'not_committed';
      throw error;
    } finally {
      // Temp cleanup after a successful replacement is never a failed commit.
      await rm(temporary, { force: true }).catch(() => {
        this.cleanupFailures.push({ code: 'STATE_TEMP_CLEANUP_FAILED', at: new Date().toISOString() });
        if (this.cleanupFailures.length > 16) this.cleanupFailures.shift();
      });
    }
  }
  reconcileGenerationWrite(jobId) {
    return this.enqueue(async () => {
      if (!this.pendingWrite) return null;
      const pending = this.pendingWrite;
      let actual;
      try { actual = await readFile(this.file, 'utf8'); }
      catch (error) { if (!['ENOENT', 'EISDIR'].includes(error.code)) throw error; }
      const manifestCommitted = actual === pending.content;
      let job;
      if (manifestCommitted) {
        const persistedJobs = JSON.parse(actual).jobs;
        const persisted = persistedJobs.find(job => job.id === jobId);
        job = persisted;
        const liveJobs = new Map(this.state.jobs.map(job => [job.id, job]));
        const persistedIds = new Set(persistedJobs.map(job => job.id));
        const ordered = persistedJobs.map(record => {
          const current = liveJobs.get(record.id);
          if (!current) return record;
          for (const key of Object.keys(current)) if (!Object.hasOwn(record, key)) delete current[key];
          Object.assign(current, record);
          return current;
        });
        // Preserve live records missing from an older pending snapshot, while
        // restoring the committed FIFO order for jobs that were in that write.
        ordered.push(...this.state.jobs.filter(job => !persistedIds.has(job.id)));
        this.state.jobs.splice(0, this.state.jobs.length, ...ordered);
      }
      this.pendingWrite = null;
      return { committed: manifestCommitted && Boolean(job), job: job && this.state.jobs.find(item => item.id === jobId) };
    });
  }
  commitGenerationAdmission({ candidateJob, check = () => {} }) {
    const candidate = structuredClone(candidateJob);
    return this.enqueue(async () => {
      check();
      const id = candidate.generation?.identity?.clientRequestId;
      const existing = id === undefined ? null : this.state.jobs.find(job => job.generation?.identity?.clientRequestId === id);
      if (existing) return existing;
      await this.writeState({ ...this.state, jobs: [candidate, ...this.state.jobs] }, { check });
      // Replacement is the commit point. In particular, close/maintenance after
      // rename cannot withdraw a durable identity by writing an older manifest.
      this.state.jobs.unshift(candidate);
      return candidate;
    });
  }
  commitGenerationJob({ jobId, expectedEpoch, mutate, check = () => {}, requeue = false }) {
    return this.enqueue(async () => {
      check();
      const current = this.state.jobs.find(job => job.id === jobId);
      if (!Number.isSafeInteger(expectedEpoch) || expectedEpoch < 1 || !current || current.generation?.execution?.epoch !== expectedEpoch) {
        throw Object.assign(new Error('生成执行已失效'), { code: 'GENERATION_EXECUTION_STALE' });
      }
      const checkCurrent = () => {
        check();
        if (this.state.jobs.find(job => job.id === jobId)?.generation?.execution?.epoch !== expectedEpoch) {
          throw Object.assign(new Error('生成执行已失效'), { code: 'GENERATION_EXECUTION_STALE' });
        }
      };
      const next = structuredClone(current);
      mutate(next);
      const jobs = requeue ? [next, ...this.state.jobs.filter(job => job.id !== jobId)]
        : this.state.jobs.map(job => job.id === jobId ? next : job);
      await this.writeState({ ...this.state, jobs }, { check: checkCurrent });
      // Preserve references held by this execution and unrelated live records.
      for (const key of Object.keys(current)) if (!Object.hasOwn(next, key)) delete current[key];
      Object.assign(current, next);
      if (requeue) {
        const index = this.state.jobs.indexOf(current);
        if (index >= 0) this.state.jobs.splice(index, 1);
        this.state.jobs.unshift(current);
      }
      return current;
    });
  }
  async restoreHistory({ projectId, revision, historyRevision }, { validateTimeline, check } = {}) {
    const source = this.project(projectId);
    assertHistoryRevision(source.revision, revision, historyRevision);
    const { next, checkMedia } = prepareTimelineRestore(source, historyRevision);
    await checkMedia();
    if (validateTimeline) await validateTimeline({ projectId, revision, clips: structuredClone(next.clips) });
    return this.commitProject({ sourceId: projectId, expectedRevision: revision, project: next, check, beforeRename: checkMedia });
  }
  commitProject({ sourceId, expectedRevision, project, insert = false, check = () => {}, beforeRename }) {
    const next = structuredClone(project);
    return this.enqueue(async () => {
      check();
      const source = this.project(sourceId);
      if (source.revision !== expectedRevision) throw new Error('项目已被其他操作修改，请刷新后重试');
      if (insert ? this.state.projects.some(item => item.id === next.id) || next.id === sourceId || next.revision !== 1
        : next.id !== sourceId || next.revision !== expectedRevision + 1) throw new Error('项目提交的 ID 或修订无效');
      const projects = insert ? [next, ...this.state.projects] : this.state.projects.map(item => item.id === sourceId ? next : item);
      // A project candidate stays private until the atomic file replacement
      // succeeds. Other saves and project edits use this same queue.
      await this.writeState({ ...this.state, projects }, { check, beforeRename });
      // Jobs/settings and ordinary project creation can change while writing.
      // Publish this one record by ID, preserving their live objects and order.
      if (insert) this.state.projects.unshift(next);
      else this.state.projects[this.state.projects.findIndex(item => item.id === sourceId)] = next;
      return structuredClone(next);
    });
  }
  project(id) {
    const project = this.state.projects.find((p) => p.id === id);
    if (!project) throw new Error('项目不存在');
    return project;
  }
  review(id) {
    this.project(id);
    return structuredClone(this.state.timelineReviews?.[id] || { revision: 0, threads: [] });
  }
  prepareReview(id, commit) {
    const next = this.review(id);
    if (!Number.isInteger(commit.revision) || next.revision !== commit.revision) throw new Error('批注已被其他操作修改，请刷新后重试');
    commit.mutate(next);
    next.revision++;
    return next;
  }
  updateReview(id, mutate, revision, projectRevision) {
    return this.enqueue(async () => {
      if (projectRevision !== undefined && this.project(id).revision !== projectRevision) throw new Error('时间线修订已变化，请刷新后重新审阅');
      const next = this.prepareReview(id, { mutate, revision });
      this.state.timelineReviews ??= {};
      this.state.timelineReviews[id] = next;
      await this.writeState(this.state);
      return structuredClone(next);
    });
  }
  updateProject(id, fn, expectedRevision, reviewCommit) {
    return this.enqueue(async () => {
      const project = this.project(id);
      if (expectedRevision !== undefined && project.revision !== expectedRevision) {
        throw new Error('项目已被其他操作修改，请刷新后重试');
      }
      const review = reviewCommit ? this.prepareReview(id, reviewCommit) : null;
      const next = structuredClone(project);
      fn(next);
      next.revision++;
      next.updatedAt = new Date().toISOString();
      this.state.projects[this.state.projects.indexOf(project)] = next;
      if (review) { this.state.timelineReviews ??= {}; this.state.timelineReviews[id] = review; }
      await this.writeState(this.state);
      return structuredClone(next);
    });
  }
}
