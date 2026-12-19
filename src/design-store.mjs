import { mkdir, readFile, rename, lstat, realpath, unlink, rmdir, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, join, relative, isAbsolute, extname, basename, dirname, posix } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { validatePackagePath, validateSourceClosure, packageLimits } from './template-package.mjs';
import { assertHistoryRevision, missingHistoryMedia } from './history.mjs';

// Design projects/artifacts are separate from video projects: immutable HTML/SVG/Markdown
// revisions are written under a local store directory and never overwritten.

export const designProjectKinds = ['website', 'deck', 'document', 'image', 'motion'];
export const designArtifactKinds = ['html', 'svg', 'markdown'];

const maxContentBytes = 5 * 1024 * 1024;
const maxNameLength = 120;
const maxSessionLength = 200;
const maxResources = packageLimits.files;
const maxResourceBytes = packageLimits.totalBytes;
const extensions = { html: '.html', svg: '.svg', markdown: '.md' };
const resourceMimes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
};

const inside = (root, path) => {
  const rel = relative(root, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

// Missing design resources map to HTTP 404 rather than a generic 400.
function notFound(message) {
  const error = new Error(message);
  error.code = 'ENOENT';
  return error;
}

function normalizeSession(value) {
  return value === undefined || value === null || value === '' ? null : String(value).slice(0, maxSessionLength);
}

function safeName(value) {
  const name = String(value ?? '').trim();
  if (!name || name.length > maxNameLength) throw new Error(`成品名称必须是 1 至 ${maxNameLength} 字符`);
  if (/[\x00-\x1f<>:"/\\|?*]/.test(name)) throw new Error('成品名称不能包含路径分隔符或控制字符');
  if (name === '.' || name === '..') throw new Error('成品名称无效');
  return name;
}

function kindFromName(name, content) {
  const extension = extname(name).toLowerCase();
  if (['.html', '.htm'].includes(extension)) return 'html';
  if (extension === '.svg') return 'svg';
  if (['.md', '.markdown'].includes(extension)) return 'markdown';
  const head = String(content).trimStart().slice(0, 256).toLowerCase();
  if (head.startsWith('<svg')) return 'svg';
  if (head.startsWith('<!doctype html') || head.startsWith('<html')) return 'html';
  return 'markdown';
}

function fileStem(name) {
  const stem = basename(name).replace(/\.[a-z0-9]+$/i, '');
  return stem.replace(/[^A-Za-z0-9._\u4e00-\u9fff-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'artifact';
}

const resourcePath = validatePackagePath;

const pathKey = value => value.normalize('NFC').toLowerCase();
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function templateResources(resources, entryPath, name) {
  const entry = resourcePath(entryPath ?? name);
  if (!Array.isArray(resources) || resources.length > maxResources) throw new Error(`资源最多 ${maxResources} 个`);
  const keys = new Set([pathKey(entry)]);
  let total = 0;
  const files = Array.from(resources, resource => {
    const path = resourcePath(resource?.path);
    const key = pathKey(path);
    if ([...keys].some(other => key === other || key.startsWith(`${other}/`) || other.startsWith(`${key}/`))) {
      throw new Error('资源路径重复、冲突或包含入口文件');
    }
    keys.add(key);
    if (!Buffer.isBuffer(resource.bytes)) throw new Error('资源内容必须是 Buffer');
    total += resource.bytes.length;
    if (total > maxResourceBytes) throw new Error('资源合计不能超过 4 MiB');
    const bytes = Buffer.from(resource.bytes);
    const sha256 = digest(bytes);
    if (resource.sha256 !== undefined && (typeof resource.sha256 !== 'string'
      || !/^[a-f0-9]{64}$/i.test(resource.sha256) || resource.sha256.toLowerCase() !== sha256)) throw new Error('资源 SHA-256 不匹配');
    if (resource.mime !== undefined && (typeof resource.mime !== 'string' || resource.mime.length > 160
      || /[\x00-\x1f\x7f]/.test(resource.mime) || !/^[^\s/;]+\/[^\s/;]+(?: *;.*)?$/.test(resource.mime))) throw new Error('资源 MIME 无效');
    return { path, sha256, bytes, ...(resource.mime !== undefined ? { mime: resource.mime } : {}) };
  });
  return {
    files,
    context: { entry, files: files.map(({ bytes, ...file }) => ({ ...file, bytes: bytes.length })) },
  };
}

function templateProvenance(value) {
  const json = JSON.stringify(value, (_key, item) => {
    if (item === undefined || typeof item === 'function' || typeof item === 'symbol'
      || (typeof item === 'number' && !Number.isFinite(item))) throw new Error('模板来源必须是 JSON metadata');
    return item;
  });
  if (json === undefined) throw new Error('模板来源必须是 JSON metadata');
  return JSON.parse(json);
}

function revisionResources(artifact, revision) {
  if (!revision.resourceContext) return {};
  const folder = posix.dirname(revision.resourceContext.entry);
  const suffix = folder === '.' ? '' : `${folder.split('/').map(encodeURIComponent).join('/')}/`;
  return {
    assetBase: `/design-preview/${artifact.id}/${revision.revision}/${suffix}`,
    resourceContext: structuredClone(revision.resourceContext),
  };
}

function checkHistoryReferences(entry, content, resources) {
  const path = entry.resourceContext?.entry ?? basename(entry.path);
  try {
    validateSourceClosure({ entry: path, files: [{ path, content, encoding: 'utf8' }, ...resources] });
  } catch (error) {
    // The package scanner also rejects dynamic scripts, including the native
    // runtime. Only a known missing dependency is a media failure on restore.
    const missing = /^Template package: missing static dependency in [^:]+: (.+)$/.exec(error.message);
    if (missing) throw missingHistoryMedia([missing[1]]);
  }
}

function projectView(project) {
  return { ...structuredClone(project), artifacts: project.artifacts.map(artifact => artifactView(project, artifact)) };
}

function artifactView(project, artifact) {
  const revision = artifact.revisions.find((entry) => entry.revision === artifact.revision) || artifact.revisions.at(-1);
  return {
    id: artifact.id, projectId: project.id, name: artifact.name, kind: kindFromName(revision.path),
    revision: revision.revision, path: revision.path, bytes: revision.bytes,
    url: `/api/design/artifacts/${artifact.id}/preview`,
    contentUrl: `/api/design/artifacts/${artifact.id}/content`,
    downloadUrl: `/api/design/artifacts/${artifact.id}/download`,
    revisions: artifact.revisions.map((entry) => ({ revision: entry.revision, bytes: entry.bytes, createdAt: entry.createdAt })),
    createdAt: artifact.createdAt, updatedAt: artifact.updatedAt,
    ...revisionResources(artifact, revision),
  };
}

export class DesignStore {
  constructor(root) {
    this.root = resolve(root);
    this.file = join(this.root, 'projects.json');
    this.files = join(this.root, 'files');
    this.mutations = Promise.resolve();
  }
  async init() {
    await mkdir(this.root, { recursive: true });
    this.realRoot = await realpath(this.root);
    await this.checkedDirectory(this.files, { create: true });
    try {
      this.data = JSON.parse(await readFile(this.file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Design state cannot be read: ${error.message}`);
      this.data = { version: 1, projects: [] };
    }
    this.data.projects = Array.isArray(this.data.projects) ? this.data.projects : [];
    for (const project of this.data.projects) {
      project.artifacts = Array.isArray(project.artifacts) ? project.artifacts : [];
      for (const artifact of project.artifacts) artifact.revisions = Array.isArray(artifact.revisions) ? artifact.revisions : [];
    }
    await this.save();
    return this;
  }
  snapshot() { return structuredClone(this.data); }
  enqueue(work) {
    const task = this.mutations.then(work);
    this.mutations = task.catch(() => {});
    return task;
  }
  save() {
    // Capture in the mutation slot, after earlier candidates have committed.
    return this.enqueue(() => this.commit(this.snapshot()));
  }
  async commit(candidate, beforeRename) {
    await this.checkedDirectory(this.root);
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    let handle;
    try {
      handle = await open(temporary, 'wx', 0o600);
      await handle.writeFile(JSON.stringify(candidate, null, 2), 'utf8');
      await handle.close();
      await this.checkedDirectory(this.root);
      if (beforeRename) await beforeRename();
      await rename(temporary, this.file);
    } catch (error) {
      if (handle) {
        try { await handle.close(); } catch {}
        try { await this.checkedDirectory(this.root); await unlink(temporary); } catch {}
      }
      throw error;
    }
    this.data = candidate;
  }
  async checkedDirectory(directory, { create = false, created } = {}) {
    directory = resolve(directory);
    if (directory !== this.root && !inside(this.root, directory)) throw new Error('成品路径越界');
    const rootInfo = await lstat(this.root);
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()
      || relative(this.realRoot, await realpath(this.root)) !== '') throw new Error('存储目录不能是 symlink 或改变路径');
    let current = this.root;
    const segments = relative(this.root, directory).split(/[\\/]/).filter(Boolean);
    for (const segment of segments) {
      current = join(current, segment);
      if (create) {
        try { await mkdir(current); created?.directories.push(current); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('成品目录不能是 symlink 或文件');
      if (!inside(this.realRoot, await realpath(current))) throw new Error('成品实际路径越界');
    }
    return directory;
  }
  async discardPrepared(prepared) {
    // Only remove paths made by this candidate; never remove an existing collision.
    for (const path of prepared.files.toReversed()) {
      try { await this.checkedDirectory(dirname(path)); await unlink(path); } catch {}
    }
    for (const path of prepared.directories.toReversed()) {
      try { await this.checkedDirectory(path); await rmdir(path); } catch {}
    }
  }
  async prepareFile(path, content, prepared) {
    // Record ownership as soon as exclusive creation succeeds, including partial
    // writes; a failed write must not reserve the next immutable revision forever.
    const handle = await open(path, 'wx', 0o600);
    prepared.files.push(path);
    try { await handle.writeFile(content, 'utf8'); }
    finally { await handle.close(); }
  }
  project(id) {
    const project = this.data.projects.find((entry) => entry.id === id);
    if (!project) throw notFound('设计项目不存在');
    return project;
  }
  newProject({ title, brief, kind, templateId, designSystemId, sessionId } = {}) {
    const name = String(title ?? '').trim();
    if (!name || name.length > 160) throw new Error('请输入 1 至 160 字的设计项目名称');
    if (!designProjectKinds.includes(kind)) throw new Error(`设计类型必须是：${designProjectKinds.join('、')}`);
    const session = normalizeSession(sessionId);
    const now = new Date().toISOString();
    const project = {
      id: randomUUID(), title: name, brief: String(brief ?? '').slice(0, 8000), kind,
      templateId: templateId ? String(templateId).slice(0, 160) : null,
      designSystemId: designSystemId ? String(designSystemId).slice(0, 160) : null,
      sessionId: session, artifacts: [], createdAt: now, updatedAt: now,
    };
    return project;
  }
  createProject(args = {}) {
    return this.enqueue(async () => {
      const candidate = this.snapshot();
      const project = this.newProject(args);
      candidate.projects.unshift(project);
      await this.commit(candidate);
      return projectView(project);
    });
  }
  createFromTemplate(args = {}) {
    return this.enqueue(async () => {
      const candidate = this.snapshot();
      const project = this.newProject(args);
      if (!['native', 'source', 'reference'].includes(args.editor)) throw new Error('模板 editor 必须是 native、source 或 reference');
      const provenance = templateProvenance(args.provenance);
      const name = safeName(args.name);
      const resources = args.resources === undefined ? null : templateResources(args.resources, args.entryPath, name);
      project.editor = args.editor;
      project.templateOrigin = provenance;
      candidate.projects.unshift(project);
      const prepared = { files: [], directories: [] };
      try {
        const artifact = await this.prepareArtifact(project, { name, content: args.content }, prepared);
        if (resources) {
          await this.prepareResources(artifact, resources.files, prepared);
          artifact.revisions[0].resourceContext = resources.context;
        }
        await this.commit(candidate);
        return { project: projectView(project), artifact: artifactView(project, artifact), editor: args.editor, provenance: structuredClone(provenance) };
      } catch (error) { await this.discardPrepared(prepared); throw error; }
    });
  }
  async flush() { await this.mutations; }
  artifact(id) {
    for (const project of this.data.projects) {
      const artifact = project.artifacts.find((entry) => entry.id === id);
      if (artifact) return { project, artifact };
    }
    throw notFound('设计成品不存在');
  }
  saveArtifact(args = {}) {
    return this.enqueue(() => this.writeArtifact(args));
  }
  restoreHistory({ projectId, artifactId, revision, historyRevision }, { check = () => {} } = {}) {
    return this.enqueue(async () => {
      check();
      const { project, artifact } = this.artifact(artifactId);
      if (project.id !== projectId) throw notFound('设计成品不属于此项目');
      assertHistoryRevision(artifact.revision, revision, historyRevision);
      const entry = this.revisionOf(artifact, historyRevision);
      const content = await this.readHistoryContent(artifact, entry);
      // Already in the mutation queue. Save the selected bytes as a new revision,
      // keeping the historical type and resource scope even across type changes.
      return this.writeArtifact({ projectId, name: artifact.name, content, revision }, {
        historyEntry: entry,
        beforeRename: async () => {
          if (await this.readHistoryContent(artifact, entry) !== content) throw missingHistoryMedia([artifact.name]);
          check();
        },
      });
    });
  }
  async writeArtifact(args, { historyEntry, beforeRename } = {}) {
    const candidate = this.snapshot();
    const project = candidate.projects.find(entry => entry.id === args.projectId);
    if (!project) throw notFound('设计项目不存在');
    const prepared = { files: [], directories: [] };
    try {
      const artifact = await this.prepareArtifact(project, args, prepared, historyEntry);
      await this.commit(candidate, beforeRename);
      return artifactView(project, artifact);
    } catch (error) { await this.discardPrepared(prepared); throw error; }
  }
  async prepareArtifact(project, { name, content, revision }, prepared, historyEntry) {
    const fileName = safeName(name);
    if (typeof content !== 'string') throw new Error('成品内容必须是文本');
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > maxContentBytes) throw new Error(`成品内容不能超过 ${maxContentBytes / (1024 * 1024)} MB`);
    const kind = historyEntry ? kindFromName(historyEntry.path) : kindFromName(fileName, content);
    if (!designArtifactKinds.includes(kind)) throw new Error('成品类型必须是 HTML、SVG 或 Markdown');
    if (revision !== undefined && revision !== null && !Number.isInteger(revision)) throw new Error('revision 必须是整数');
    const now = new Date().toISOString();
    let artifact = project.artifacts.find((entry) => entry.name === fileName);
    let nextRevision;
    if (artifact) {
      if (revision !== undefined && revision !== null && revision !== artifact.revision) {
        throw new Error('成品已被其他保存更新，请读取最新修订号后重试');
      }
      nextRevision = artifact.revision + 1;
    } else {
      if (revision !== undefined && revision !== null && revision !== 0) throw new Error('新成品不能指定已有修订号');
      artifact = { id: randomUUID(), name: fileName, kind, revision: 0, revisions: [], createdAt: now, updatedAt: now };
      nextRevision = 1;
    }
    const directory = join(this.files, artifact.id);
    await this.checkedDirectory(directory, { create: true, created: prepared });
    const path = resolve(directory, `r${nextRevision}${extensions[kind]}`);
    if (!inside(this.files, path)) throw new Error('成品路径越界');
    await this.prepareFile(path, content, prepared);
    await this.checkedDirectory(directory);
    if (!project.artifacts.includes(artifact)) project.artifacts.push(artifact);
    artifact.kind = kind;
    artifact.revision = nextRevision;
    const context = (historyEntry ?? artifact.revisions.at(-1))?.resourceContext;
    artifact.revisions.push({ revision: nextRevision, path, bytes, createdAt: now,
      ...(context ? { resourceContext: structuredClone(context) } : {}) });
    artifact.updatedAt = now;
    project.updatedAt = now;
    return artifact;
  }
  async prepareResources(artifact, resources, prepared) {
    const bundle = join(this.files, artifact.id, 'r1.resources');
    await this.checkedDirectory(bundle, { create: true, created: prepared });
    for (const resource of resources) {
      const path = resolve(bundle, resource.path);
      if (!inside(bundle, path)) throw new Error('资源路径越界');
      await this.checkedDirectory(dirname(path), { create: true, created: prepared });
      await this.prepareFile(path, resource.bytes, prepared);
      await this.checkedDirectory(dirname(path));
    }
  }
  state(sessionId) {
    const session = normalizeSession(sessionId);
    const projects = this.data.projects
      .filter((project) => !session || project.sessionId === session || !project.sessionId)
      .map(projectView);
    return { sessionId: session, projects };
  }
  revisionOf(artifact, revision) {
    if (revision === undefined || revision === null) return artifact.revisions.at(-1);
    if (!Number.isInteger(revision)) throw new Error('revision 必须是整数');
    const entry = artifact.revisions.find((row) => row.revision === revision);
    if (!entry) throw new Error('成品修订号不存在');
    return entry;
  }
  async readHistoryContent(artifact, entry) {
    const directory = join(this.files, artifact.id);
    let content;
    try {
      const path = join(directory, `r${entry.revision}${extensions[kindFromName(entry.path)]}`);
      if (relative(path, entry.path) !== '') throw new Error('历史成品路径不匹配');
      const { bytes } = await this.#readCheckedFile(directory, path, entry.bytes, maxContentBytes);
      content = bytes.toString('utf8');
      if (!Buffer.from(content).equals(bytes)) throw new Error('历史成品内容已改变');
    } catch { throw missingHistoryMedia([artifact.name]); }
    const missing = [];
    const resources = [];
    for (const resource of entry.resourceContext?.files ?? []) {
      try {
        const { bytes } = await this.#readResource(artifact, resource);
        resources.push({ path: resource.path, encoding: 'base64', content: bytes.toString('base64') });
      } catch { missing.push(resource.path); }
    }
    if (missing.length) throw missingHistoryMedia(missing);
    checkHistoryReferences(entry, content, resources);
    return content;
  }
  async readContent(id, revision) {
    const { project, artifact } = this.artifact(id);
    const entry = this.revisionOf(artifact, revision);
    const content = entry.revision === artifact.revision ? await readFile(entry.path, 'utf8')
      : await this.readHistoryContent(artifact, entry);
    return { id: artifact.id, projectId: project.id, name: artifact.name, kind: kindFromName(entry.path), revision: entry.revision, content,
      ...revisionResources(artifact, entry) };
  }
  fileFor(id, revision) {
    const { project, artifact } = this.artifact(id);
    const entry = this.revisionOf(artifact, revision);
    return { id: artifact.id, projectId: project.id, name: artifact.name, kind: kindFromName(entry.path), revision: entry.revision, path: entry.path,
      ...revisionResources(artifact, entry) };
  }
  async resourceFile(id, revision, path) {
    path = resourcePath(path);
    const { artifact } = this.artifact(id);
    const entry = this.revisionOf(artifact, revision);
    const resource = entry.resourceContext?.files.find(file => file.path === path);
    if (!resource) throw notFound('设计资源不存在');
    const { path: actual } = await this.#readResource(artifact, resource);
    const extension = extname(path).toLowerCase();
    return { path: actual, kind: extension.slice(1) || 'binary',
      mime: resource.mime ?? resourceMimes[extension] ?? 'application/octet-stream', bytes: resource.bytes };
  }
  async #readResource(artifact, resource) {
    const bundle = join(this.files, artifact.id, 'r1.resources');
    const file = resolve(bundle, resourcePath(resource.path));
    const result = await this.#readCheckedFile(bundle, file, resource.bytes, maxResourceBytes);
    if (digest(result.bytes) !== resource.sha256) throw new Error('资源 SHA-256 不匹配');
    return result;
  }
  async #readCheckedFile(directory, file, expectedBytes, limit) {
    if (!inside(directory, file)) throw new Error('资源路径越界');
    await this.checkedDirectory(dirname(file));
    const info = await lstat(file);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error('资源不能是 symlink 或非文件');
    const actual = await realpath(file);
    const actualBundle = await realpath(directory);
    if (!inside(actualBundle, actual) || !inside(this.realRoot, actual)) throw new Error('资源实际路径越界');
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let bytes;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.dev !== info.dev || stat.ino !== info.ino) throw new Error('资源实际文件已改变');
      if (stat.size !== expectedBytes || stat.size > limit) throw new Error('资源大小不匹配');
      bytes = await handle.readFile();
      if (bytes.length !== expectedBytes) throw new Error('资源大小不匹配');
    } finally { await handle.close(); }
    await this.checkedDirectory(dirname(file));
    if (relative(actual, await realpath(file)) !== '' || (await lstat(file)).isSymbolicLink()) throw new Error('资源实际路径已改变');
    return { path: actual, bytes };
  }
}
