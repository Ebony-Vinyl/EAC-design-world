import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createEngine } from '../src/engine.mjs';
import { createMaintenance } from '../src/maintenance.mjs';

async function setup(run) {
  const root = await mkdtemp(join(tmpdir(), 'eac-maintenance-'));
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'eac-design-world', version: '0.3.0' }));
  const engine = await createEngine({ dataDir: join(root, 'data') });
  try { await run({ root, engine }); }
  finally { await engine.close(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
const finished = async maintenance => {
  for (let i = 0; i < 150; i++) {
    const state = maintenance.status();
    if (state.operation?.status !== 'running') return state;
    await new Promise(done => setTimeout(done, 10));
  }
  throw new Error('Maintenance did not finish');
};

async function seedSettings(engine, overrides = {}) {
  const settingsFile = join(engine.store.root, 'maintenance/settings.json');
  const settings = { autoReloadWatch: false, feedPollMinutes: 30, updateCheckHours: 24,
    announcementsAcked: ['kept'], feedUrl: 'https://mirror.example/feed.json', ...overrides };
  await mkdir(join(engine.store.root, 'maintenance'), { recursive: true });
  const disk = JSON.stringify(settings, null, 2) + '\n';
  await writeFile(settingsFile, disk);
  return { settingsFile, settings, disk };
}

function standalone(engine, root, runningVersion = '0.3.0') {
  return createMaintenance({ engine, root, runningVersion, feedSources: [] });
}

test('maintenance reports rollback availability from the updater even with a legacy snapshot', () => setup(async ({ root, engine }) => {
  const maintenance = standalone(engine, root);
  try {
    const rollback = maintenance.updater.backupDir;
    await mkdir(rollback, { recursive: true });
    await writeFile(join(rollback, 'snapshot.json'), '{}');
    assert.equal(maintenance.status().updates.rollbackAvailable, false);
  } finally { await maintenance.close(); }
}));

test('maintenance distinguishes installed/running versions and refuses fake standalone reload', () => setup(async ({ root, engine }) => {
  const maintenance = standalone(engine, root, '0.2.0');
  try {
    const state = maintenance.status();
    assert.equal(state.runningVersion, '0.2.0');
    assert.equal(state.installedVersion, '0.3.0');
    assert.equal(state.versionMismatch, true);
    assert.equal(state.reload.available, false);
    assert.throws(() => maintenance.start('reload'), /宿主|重载/);
    assert.equal(state.updates.signingConfigured, false);
  } finally { await maintenance.close(); }
}));

test('reload is an asynchronous real activation with durable state and blocks new media jobs', () => setup(async ({ root, engine }) => {
  let invoked = 0;
  const maintenance = createMaintenance({ engine, root, runningVersion: '0.3.0', mode: 'harness', feedSources: [], reload: async () => {
    invoked++;
    return { ok: true, version: '0.3.0', fibers: 1 };
  } });
  try {
    const project = await engine.handle('project_create', { title: 'Preserved' });
    const operation = maintenance.start('reload');
    assert.ok(operation.operationId);
    await assert.rejects(engine.handle('job_submit', { projectId: project.id, type: 'compose', params: { duration: 1 } }), /维护|更新|重载/);
    const state = await finished(maintenance);
    assert.equal(state.operation.status, 'completed');
    assert.equal(invoked, 1);
    assert.equal(state.operation.result.version, '0.3.0');
    assert.equal(engine.store.state.projects[0].title, 'Preserved');
    const disk = JSON.parse(await readFile(join(engine.store.root, 'maintenance/operation.json'), 'utf8'));
    assert.equal(disk.status, 'completed');
  } finally { await maintenance.close(); }
}));

test('active production jobs prevent maintenance without cancelling the work', () => setup(async ({ root, engine }) => {
  const maintenance = createMaintenance({ engine, root, runningVersion: '0.3.0', feedSources: [], reload: async () => ({ ok: true, version: '0.3.0' }) });
  try {
    engine.store.state.jobs.push({ id: 'active', status: 'running', type: 'render' });
    assert.throws(() => maintenance.start('reload'), /任务/);
    assert.equal(engine.store.state.jobs[0].status, 'running');
    engine.store.state.jobs = [];
  } finally { await maintenance.close(); }
}));

test('announcement acknowledgements persist and failed refresh keeps cached messages', () => setup(async ({ root, engine }) => {
  await mkdir(join(root, 'feed'));
  await writeFile(join(root, 'feed/announcements.json'), JSON.stringify({ announcements: [{ id: 'fix', title: '工具接口修复', html: '<p>修复严格 JSON 返回。</p>', level: 'update', createdAt: '2026-10-17T00:00:00Z' }] }));
  const maintenance = standalone(engine, root);
  try {
    assert.equal(maintenance.status().announcements.unread, 1);
    await maintenance.acknowledge(['fix']);
    assert.equal(maintenance.status().announcements.unread, 0);
    await maintenance.refreshAnnouncements();
    assert.equal(maintenance.status().announcements.items.length, 1);
    await maintenance.settingsUpdate({ autoReloadWatch: false, updateCheckHours: 12, feedPollMinutes: 30 });
    assert.equal(maintenance.status().settings.updateCheckHours, 12);
  } finally { await maintenance.close(); }
}));

for (const { name, input, error, watching } of [
  { name: 'a later invalid interval', input: { feedPollMinutes: 7, updateCheckHours: 0 }, error: /无效维护设置：updateCheckHours/, watching: true },
  { name: 'a non-boolean watcher setting', input: { feedPollMinutes: 7, updateCheckHours: 12, autoReloadWatch: 'true' }, error: /autoReloadWatch 必须是布尔值/, watching: true },
  { name: 'enabling the watcher without a host', input: { feedPollMinutes: 7, updateCheckHours: 12, autoReloadWatch: true }, error: /宿主热重载不可用/, watching: false },
]) {
  test(`settingsUpdate rejects ${name} without changing memory, disk or watcher`, t => setup(async ({ root, engine }) => {
    const { settingsFile, settings, disk } = await seedSettings(engine, { autoReloadWatch: watching });
    const watch = t.mock.method(fs, 'watch');
    const maintenance = createMaintenance({ engine, root, feedSources: [],
      ...(watching ? { reload: async () => ({ ok: true }) } : {}) });
    const close = watching ? t.mock.method(watch.mock.calls[0].result, 'close') : null;
    try {
      const before = maintenance.status();
      await assert.rejects(maintenance.settingsUpdate(input), error);
      assert.deepEqual(maintenance.status().settings, before.settings);
      assert.deepEqual(maintenance.status().reload, before.reload);
      assert.equal(await readFile(settingsFile, 'utf8'), disk);
      assert.equal(watch.mock.callCount(), watching ? 1 : 0);
      assert.equal(close?.mock.callCount() ?? 0, 0);
      await maintenance.settingsUpdate({ updateCheckHours: 6 });
      assert.deepEqual(JSON.parse(await readFile(settingsFile, 'utf8')), { ...settings, updateCheckHours: 6 });
    } finally { await maintenance.close(); }
  }));
}

for (const [method, watching] of [['writeFileSync', false], ['renameSync', true]]) {
  test(`settingsUpdate preserves state and watcher when ${method} denies persistence`, t => setup(async ({ root, engine }) => {
    const { settingsFile, settings, disk } = await seedSettings(engine, { autoReloadWatch: watching });
    const watch = t.mock.method(fs, 'watch');
    const maintenance = createMaintenance({ engine, root, feedSources: [], reload: async () => ({ ok: true }) });
    const close = watching ? t.mock.method(watch.mock.calls[0].result, 'close') : null;
    try {
      const before = maintenance.status();
      const denied = Object.assign(new Error('settings persistence denied'), { code: 'EACCES' });
      const fail = t.mock.method(fs, method, () => { throw denied; });
      syncBuiltinESMExports();
      try {
        await assert.rejects(maintenance.settingsUpdate({ feedPollMinutes: 7, updateCheckHours: 12, autoReloadWatch: !watching }), error => error === denied);
      } finally { fail.mock.restore(); syncBuiltinESMExports(); }
      assert.deepEqual(maintenance.status().settings, before.settings);
      assert.deepEqual(maintenance.status().reload, before.reload);
      assert.equal(await readFile(settingsFile, 'utf8'), disk);
      assert.equal(watch.mock.callCount(), watching ? 1 : 0);
      assert.equal(close?.mock.callCount() ?? 0, 0);
      await maintenance.settingsUpdate({ updateCheckHours: 6 });
      assert.deepEqual(JSON.parse(await readFile(settingsFile, 'utf8')), { ...settings, updateCheckHours: 6 });
    } finally { await maintenance.close(); }
  }));
}

test('same-turn settings updates and acknowledgements merge after persistence and preserve migrated fields', t => setup(async ({ root, engine }) => {
  const { settingsFile, settings } = await seedSettings(engine, { updateCheckHours: undefined });
  const originalWatch = fs.watch;
  let maintenance;
  const watch = t.mock.method(fs, 'watch', (...args) => {
    const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assert.equal(saved.autoReloadWatch, true, 'persist before starting the watcher');
    assert.equal(maintenance.status().settings.autoReloadWatch, true, 'publish before starting the watcher');
    return originalWatch(...args);
  });
  maintenance = createMaintenance({ engine, root, feedSources: [], reload: async () => ({ ok: true }) });
  try {
    assert.equal(maintenance.status().settings.updateCheckHours, 24);
    const results = await Promise.allSettled([
      maintenance.settingsUpdate({ feedPollMinutes: 7, autoReloadWatch: true }),
      maintenance.settingsUpdate({ feedPollMinutes: 8, updateCheckHours: 0, autoReloadWatch: false }),
      maintenance.acknowledge(['new']),
      maintenance.settingsUpdate({ updateCheckHours: 12 }),
    ]);
    assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
    assert.match(results[1].reason.message, /无效维护设置：updateCheckHours/);
    assert.deepEqual(maintenance.status().settings, { autoReloadWatch: true, feedPollMinutes: 7, updateCheckHours: 12 });
    assert.deepEqual(JSON.parse(await readFile(settingsFile, 'utf8')), { ...settings, autoReloadWatch: true,
      feedPollMinutes: 7, updateCheckHours: 12, announcementsAcked: ['kept', 'new'] });
    assert.equal(watch.mock.callCount(), 1);
    const originalClose = watch.mock.calls[0].result.close;
    const close = t.mock.method(watch.mock.calls[0].result, 'close', function () {
      assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).autoReloadWatch, false, 'persist before stopping the watcher');
      assert.equal(maintenance.status().settings.autoReloadWatch, false, 'publish before stopping the watcher');
      return originalClose.call(this);
    });
    await maintenance.settingsUpdate({ autoReloadWatch: false });
    assert.equal(maintenance.status().reload.watching, false);
    assert.equal(close.mock.callCount(), 1);
  } finally { await maintenance.close(); }
}));

test('createMaintenance uses injected fetch for coalesced refresh and keeps the last good disk cache on failure', () => setup(async ({ root, engine }) => {
  const cacheFile = join(engine.store.root, 'maintenance/announcements.json');
  await mkdir(join(engine.store.root, 'maintenance'), { recursive: true });
  await writeFile(cacheFile, JSON.stringify({ fetchedAt: 1, source: 'cached', announcements: [{ id: 'old', title: 'Cached' }] }));
  const source = 'http://127.0.0.1:1/feed/announcements.json';
  const calls = [];
  let fail = false;
  const maintenance = createMaintenance({ engine, root, feedSources: [source], logger: { info() {} },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (fail) throw new Error('feed offline');
      return new Response(JSON.stringify({ announcements: [{ id: 'fresh', title: 'Fresh', createdAt: '2026-10-17T00:00:00Z' }] }));
    } });
  try {
    assert.equal(maintenance.status().announcements.items[0].id, 'old');
    const [first, second] = await Promise.all([maintenance.refreshAnnouncements(), maintenance.refreshAnnouncements()]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, source);
    assert.equal(calls[0].options.redirect, 'error');
    assert.equal(calls[0].options.headers.accept, 'application/json');
    assert.ok(calls[0].options.signal instanceof AbortSignal);
    assert.deepEqual(first.announcements, second.announcements);
    assert.equal(first.announcements.items[0].id, 'fresh');
    assert.equal(first.announcements.source, source);
    assert.ok(first.announcements.fetchedAt > 1);
    assert.equal(first.announcements.error, '');
    const disk = await readFile(cacheFile, 'utf8');
    const cached = JSON.parse(disk);
    assert.equal(cached.announcements[0].id, 'fresh');
    assert.equal(cached.fetchedAt, first.announcements.fetchedAt);
    assert.equal(cached.source, source);
    fail = true;
    const failed = await maintenance.refreshAnnouncements();
    assert.equal(calls.length, 2);
    assert.match(failed.announcements.error, /feed offline/);
    assert.deepEqual(failed.announcements.items, first.announcements.items);
    assert.equal(failed.announcements.fetchedAt, first.announcements.fetchedAt);
    assert.equal(failed.announcements.source, first.announcements.source);
    assert.equal(await readFile(cacheFile, 'utf8'), disk);
  } finally { await maintenance.close(); }
}));
