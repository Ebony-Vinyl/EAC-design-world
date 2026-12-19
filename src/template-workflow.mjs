import { readFile, realpath, stat } from 'node:fs/promises';
import { resolve, relative, isAbsolute, posix, extname } from 'node:path';
import { createHash } from 'node:crypto';
import { motionFromHtml, motionToHtml } from './motion-composition.mjs';
import { makeTemplatePackage, validateTemplatePackage, validatePackagePath, validateSourceClosure, packageLimits } from './template-package.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const inside = (root, file) => { const rel = relative(root, file); return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel); };
const kinds = new Set(['website', 'motion', 'deck', 'document', 'image']);
const textExtensions = new Set(['.html', '.htm', '.svg', '.md', '.markdown', '.css', '.js', '.mjs', '.json', '.txt']);
const clean = value => JSON.parse(JSON.stringify(value));
const capability = (available, reason = '') => ({ available, reason });
const pathOf = value => typeof value === 'string' ? value : value?.path;
const authorOf = value => typeof value === 'string' ? value : value?.name || '';

function fileRow(path, bytes, role, license) {
  const text = textExtensions.has(extname(path).toLowerCase()) && Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes);
  return { path: validatePackagePath(path), encoding: text ? 'utf8' : 'base64', content: bytes.toString(text ? 'utf8' : 'base64'),
    bytes: bytes.length, sha256: sha256(bytes), role, ...(license ? { license } : {}) };
}
const bytesOf = file => Buffer.from(file.content, file.encoding === 'utf8' ? 'utf8' : 'base64');
const runtimeLicense = Object.freeze({ name: 'AGPL-3.0-or-later', author: 'EAC design world contributors',
  url: 'https://github.com/Ebony-Vinyl/EAC-design-world', redistributable: true });
let runtimeFiles;
async function attachNativeRuntime(material, compositionLicense = material.compositionLicense) {
  if (!material.composition) return material;
  if (compositionLicense && (typeof compositionLicense !== 'object' || Array.isArray(compositionLicense) || typeof compositionLicense.name !== 'string' || !compositionLicense.name.trim() || compositionLicense.redistributable !== true)) throw new Error('原生内容许可必须保留明确的名称与再分发声明');
  runtimeFiles ??= Promise.all([readFile(new URL('../LICENSE', import.meta.url)), readFile(new URL('./motion-composition.mjs', import.meta.url))])
    .then(([license, source]) => [
      fileRow('.eac/runtime/LICENSE.txt', license, 'license', runtimeLicense),
      fileRow('.eac/runtime/NOTICE.txt', Buffer.from('EAC design world generated motion runtime\nCopyright EAC design world contributors\nLicense: AGPL-3.0-or-later. Full license: LICENSE.txt\nCorresponding EAC source: motion-composition.source.txt\nSource: https://github.com/Ebony-Vinyl/EAC-design-world\nThe composition and user assets retain their separately recorded licenses.\n'), 'license', runtimeLicense),
      fileRow('.eac/runtime/motion-composition.source.txt', source, 'license', runtimeLicense),
    ]);
  const files = material.files.map(file => ({ ...file }));
  for (const notice of await runtimeFiles) {
    const existing = files.find(file => file.path === notice.path);
    if (existing && (existing.sha256 !== notice.sha256 || existing.license?.name !== runtimeLicense.name)) throw new Error('EAC runtime 许可文件路径已被其它内容占用');
    if (!existing) files.push(clean(notice));
    else files[files.indexOf(existing)] = clean(notice);
  }
  const entry = files.find(file => file.path === material.entry);
  if (compositionLicense) entry.license = { ...compositionLicense,
    name: `EAC runtime: AGPL-3.0-or-later; composition: ${compositionLicense.name}`,
    author: [compositionLicense.author, runtimeLicense.author].filter(Boolean).join('; ') };
  else delete entry.license;
  material.files = files;
  material.license = entry.license || null;
  material.compositionLicense = compositionLicense || null;
  material.eacRuntime = { license: clean(runtimeLicense), compositionLicense: material.compositionLicense,
    files: (await runtimeFiles).map(file => ({ path: file.path, sha256: file.sha256 })) };
  return material;
}

function hasLicensedOrigin(source) {
  for (let depth = 0; source; depth++, source = source.origin) {
    if (depth > 32 || source.type !== 'artifact') return true;
  }
  return false;
}

async function installedBytes(root, path) {
  validatePackagePath(path);
  if (!path.startsWith('vendor/')) throw new Error('模板文件必须来自已登记的来源库');
  const base = await realpath(root);
  const lexical = resolve(base, path);
  const actual = await realpath(lexical);
  if (!inside(base, actual) || actual.toLowerCase() !== lexical.toLowerCase()) throw new Error('模板资源路径或符号链接无效');
  const info = await stat(actual);
  if (!info.isFile() || info.size > packageLimits.totalBytes) throw new Error('模板资源不可用或超过大小上限');
  const bytes = await readFile(actual);
  if (bytes.length > packageLimits.totalBytes) throw new Error('模板资源超过大小上限');
  return bytes;
}

function noteRows(path, content, source) {
  if (!path || !content) return { guides: [], prompts: [] };
  if (/\.json$/i.test(path)) {
    const doc = JSON.parse(content);
    return { guides: [], prompts: typeof doc.prompt === 'string' && doc.prompt.trim() ? [{ title: doc.title || '复现提示词', text: doc.prompt }] : [] };
  }
  return source === 'video-shotcraft' || /(?:^|\/)SKILL\.md$/i.test(path)
    ? { guides: [{ title: '制作指南', text: content }], prompts: [] }
    : { guides: [], prompts: [{ title: '模板提示材料', text: content }] };
}

async function catalogMaterial(templateId, { readCatalog, root }) {
  const item = await readCatalog(templateId);
  const title = item.name || item.titleI18n?.['zh-CN'] || item.title || item.id;
  const kind = kinds.has(item.kind) ? item.kind : item.surface === 'video' ? 'motion' : 'document';
  const license = { name: item.license || '', author: authorOf(item.author), url: item.sourceUrl || item.homepage || '',
    redistributable: item.redistributable === true || ['mg-styles-15'].includes(item.source) };
  const entryPath = pathOf(item.entry);
  const promptPath = pathOf(item.prompt) || item.promptPath;
  let notes = { guides: [], prompts: [] };
  const warnings = [];
  if (promptPath && item.redistributable !== false) {
    try { notes = noteRows(promptPath, (await installedBytes(root, promptPath)).toString('utf8'), item.source); }
    catch (error) { warnings.push(`提示材料不可用：${error.message}`); }
  }
  const files = [];
  let sourceError = '';
  if (item.redistributable === false) sourceError = '来源明确禁止再分发；仅保留来源引用';
  else if (!entryPath || !/\.(?:html?|svg|md|markdown)$/i.test(entryPath)) sourceError = '此条目没有可独立复制的 HTML、SVG 或 Markdown 入口';
  else {
    try {
      const directory = typeof item.path === 'string' && !extname(item.path) ? item.path : posix.dirname(entryPath);
      const declared = [...new Set([entryPath, ...(Array.isArray(item.files) ? item.files.map(pathOf).filter(Boolean) : []), promptPath].filter(Boolean))];
      if (declared.length > packageLimits.files) throw new Error('模板文件数量超过上限');
      let total = 0;
      for (const path of declared) {
        const local = posix.relative(directory, path);
        validatePackagePath(local);
        const bytes = await installedBytes(root, path);
        total += bytes.length;
        if (total > packageLimits.totalBytes) throw new Error('模板文件合计超过大小上限');
        const role = path === entryPath ? 'entry' : path === promptPath ? /SKILL\.md$/i.test(path) ? 'guide' : 'prompt' : /(?:LICENSE|NOTICE)/i.test(path) ? 'license' : 'asset';
        files.push(fileRow(local, bytes, role, license));
      }
    } catch (error) { sourceError = error.message; }
  }
  const entry = files.find(file => file.role === 'entry')?.path || 'index.html';
  return { template: clean({ ...item, name: title, kind }), title, kind, entry, files, ...notes, warnings, license, sourceError,
    provenance: clean({ type: 'catalog', templateId, source: item.source, sourceUrl: item.sourceUrl || item.homepage,
      license, upstream: item.provenance || null, redistribution: item.redistributable ?? null }) };
}

async function artifactMaterial(source, { store }) {
  if (!Number.isInteger(source.revision) || source.revision < 1) throw new Error('复用已保存成品必须固定 revision');
  const saved = await store.readContent(source.artifactId, source.revision);
  const project = store.project(saved.projectId);
  const origin = project.templateOrigin || null;
  const context = saved.resourceContext;
  const entry = context?.entry || (/\.(?:html?|svg|md|markdown)$/i.test(saved.name) ? saved.name : `index.${saved.kind === 'markdown' ? 'md' : saved.kind}`);
  const recorded = origin?.fileLicenses || {};
  const files = [fileRow(entry, Buffer.from(saved.content), 'entry', recorded[entry])];
  for (const resource of context?.files || []) {
    const actual = await store.resourceFile(saved.id, saved.revision, resource.path);
    const bytes = await readFile(actual.path);
    files.push(fileRow(resource.path, bytes, origin?.fileRoles?.[resource.path] || 'asset', recorded[resource.path]));
  }
  return { title: project.title, kind: project.kind, entry, files,
    guides: origin?.guides || [], prompts: origin?.prompts || [], warnings: [], sourceError: '',
    compositionLicense: origin?.eacRuntime ? origin.eacRuntime.compositionLicense : files[0].license || null,
    license: files[0].license || null, provenance: { type: 'artifact', artifactId: saved.id, revision: saved.revision, origin: origin?.source || null },
    template: { id: saved.id, name: project.title, kind: project.kind, source: 'eac-saved', description: project.brief,
      license: files[0].license?.name || '未声明分享许可', revision: saved.revision } };
}

function packageMaterial(value) {
  const pkg = validateTemplatePackage(value);
  return { title: pkg.title, kind: pkg.kind, entry: pkg.entry, files: pkg.files, guides: pkg.guides || [], prompts: pkg.prompts || [],
    warnings: [], sourceError: '', license: pkg.files.find(file => file.path === pkg.entry).license, package: pkg,
    compositionLicense: pkg.provenance.eacRuntime ? pkg.provenance.eacRuntime.compositionLicense : pkg.files.find(file => file.path === pkg.entry).license,
    template: { id: 'eac-package', name: pkg.title, kind: pkg.kind, source: 'eac-package', license: pkg.files.find(file => file.path === pkg.entry).license.name },
    provenance: { type: 'package', schema: pkg.schema, packageDigest: sha256(JSON.stringify(pkg)), original: pkg.provenance } };
}

function assess(material) {
  const row = material.files.find(file => file.path === material.entry);
  let composition = null, nativeReason = '普通源码不包含可视化图层合成';
  if (row) {
    try { composition = motionFromHtml(bytesOf(row).toString('utf8'), { canonical: true }); }
    catch (error) { nativeReason = error.message; }
  }
  let sourceReason = material.sourceError;
  if (material.files.length > packageLimits.files || material.files.reduce((sum, file) => sum + file.bytes, 0) > packageLimits.totalBytes) sourceReason ||= '模板及许可文件超过文件数量或 4 MiB 大小上限';
  if (!sourceReason && !composition) {
    try { validateSourceClosure({ entry: material.entry, files: material.files }); }
    catch (error) { sourceReason = error.message; }
  }
  const shareable = material.files.length > 0 && material.files.every(file => file.license?.redistributable === true && file.license.name);
  material.composition = composition;
  material.capabilities = {
    native: capability(Boolean(composition) && material.kind === 'motion' && !material.sourceError, composition ? material.sourceError || (material.kind === 'motion' ? '' : '原生动效需要 motion 类型项目') : nativeReason),
    source: capability(Boolean(row) && !sourceReason, sourceReason),
    reference: capability(true),
    package: capability(Boolean(row) && !sourceReason && shareable, sourceReason || (shareable ? '' : '导出前需要全部文件的明确再分发许可')),
  };
  material.dependencies = sourceReason ? [sourceReason] : [];
  material.digest = sha256(JSON.stringify({ provenance: material.provenance, title: material.title, kind: material.kind,
    entry: material.entry, files: material.files.map(({ path, role, sha256, license }) => ({ path, role, sha256, license })), guides: material.guides, prompts: material.prompts }));
  return material;
}

async function materialFor(source, context) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('请选择明确的模板来源');
  let material;
  if (source.type === 'catalog' && typeof source.templateId === 'string' && !source.artifactId && !source.package) material = await catalogMaterial(source.templateId, context);
  else if (source.type === 'artifact' && typeof source.artifactId === 'string' && !source.templateId && !source.package) material = await artifactMaterial(source, context);
  else if (source.type === 'package' && source.package && !source.templateId && !source.artifactId) material = packageMaterial(source.package);
  else throw new Error('模板来源必须是目录条目、固定成品修订或完整 EAC 包之一');
  assess(material);
  if (material.composition) {
    await attachNativeRuntime(material, material.compositionLicense === undefined ? material.license : material.compositionLicense);
    assess(material);
  }
  if (source.digest !== undefined && source.digest !== material.digest) throw new Error('模板来源已改变，请重新读取详情后创建');
  material.source = source.type === 'catalog' ? { type: 'catalog', templateId: source.templateId, digest: material.digest }
    : source.type === 'artifact' ? { type: 'artifact', artifactId: source.artifactId, revision: source.revision, digest: material.digest }
      : { type: 'package', package: material.package };
  return material;
}

export async function templateDetail(input, context) {
  if (Boolean(input.templateId) === Boolean(input.artifactId)) throw new Error('请提供 templateId 或 artifactId 之一');
  const source = input.templateId ? { type: 'catalog', templateId: input.templateId } : { type: 'artifact', artifactId: input.artifactId, revision: input.revision };
  const material = await materialFor(source, context);
  return { template: material.template, source: material.source, guides: material.guides, prompts: material.prompts,
    license: material.license, capabilities: material.capabilities, dependencies: material.dependencies, warnings: material.warnings };
}

function referenceMarkdown(material) {
  const lines = [`# ${material.title}`, '', '这是独立的参考简报，需要根据说明制作内容。', '',
    `来源：${material.provenance.type === 'catalog' ? material.provenance.templateId : material.provenance.type}`,
    `许可：${material.license?.name || '未声明；请向原作者确认'}`];
  if (material.provenance.sourceUrl) lines.push(`原始来源：${material.provenance.sourceUrl}`);
  if (material.template.description) lines.push('', '## 参考说明', '', material.template.description);
  for (const [label, rows] of [['制作指南', material.guides], ['复现提示材料', material.prompts]]) for (const row of rows) lines.push('', `## ${label} · ${row.title}`, '', row.text);
  if (material.dependencies.length) lines.push('', '## 待解决的依赖', '', ...material.dependencies.map(text => `- ${text}`));
  return lines.join('\n') + '\n';
}

export async function createTemplateCopy(input, context) {
  const material = await materialFor(input.source, context);
  if (!['native', 'source', 'reference'].includes(input.mode)) throw new Error('请选择原生动效、自包含源码或参考简报模式');
  if (!material.capabilities[input.mode].available) throw new Error(material.capabilities[input.mode].reason);
  if (input.source.type !== 'package' && !input.source.digest) throw new Error('创建前必须读取固定来源详情');
  const row = material.files.find(file => file.path === material.entry);
  const reference = input.mode === 'reference';
  const provenance = clean({ source: material.provenance, digest: material.digest, editor: input.mode,
    guides: material.guides, prompts: material.prompts, license: material.license,
    ...(material.eacRuntime ? { eacRuntime: material.eacRuntime } : {}),
    fileLicenses: Object.fromEntries(material.files.filter(file => file.license).map(file => [file.path, file.license])),
    fileRoles: Object.fromEntries(material.files.map(file => [file.path, file.role])) });
  return context.store.createFromTemplate({ title: input.title, brief: input.brief, sessionId: input.sessionId,
    kind: reference ? 'document' : material.kind, templateId: input.source.type === 'catalog' ? input.source.templateId : undefined,
    editor: input.mode, provenance, name: reference ? 'Reference.md' : posix.basename(material.entry),
    content: reference ? referenceMarkdown(material) : input.mode === 'native' ? motionToHtml(material.composition) : bytesOf(row).toString('utf8'),
    ...(!reference ? { entryPath: material.entry, resources: material.files.filter(file => file !== row).map(file => ({ path: file.path, bytes: bytesOf(file), sha256: file.sha256 })) } : {}) });
}

export async function templatePackageOperation(input, context) {
  if (input.action === 'inspect') {
    const material = assess(packageMaterial(input.package));
    return { title: material.title, profile: material.package.profile, kind: material.kind,
      files: material.files.map(({ content, encoding, ...file }) => file), guides: material.guides, prompts: material.prompts,
      dependencies: [], capabilities: material.capabilities, source: { type: 'package', package: material.package } };
  }
  if (input.action !== 'export') throw new Error('action 必须为 inspect 或 export');
  if (input.source?.type !== 'package' && !input.source?.digest) throw new Error('导出前必须读取固定来源详情');
  const material = await materialFor(input.source, context);
  if (!material.capabilities.source.available) throw new Error(material.capabilities.source.reason);
  const files = material.files.map(file => ({ ...file }));
  if (files.some(file => !file.license?.redistributable)) {
    if (input.source.type !== 'artifact' || hasLicensedOrigin(material.provenance.origin) || material.license) throw new Error('来源没有完整再分发许可，不能通过新声明覆盖');
    if (!input.license || typeof input.license.name !== 'string' || !input.license.name.trim() || input.license.redistributable !== true) throw new Error('请输入分享许可并明确确认全部文件的再分发权利');
    for (const file of files) if (!file.license?.redistributable) file.license = clean(input.license);
    if (material.composition) material.compositionLicense = clean(input.license);
  }
  if (material.composition) {
    material.files = files;
    await attachNativeRuntime(material);
    files.splice(0, files.length, ...material.files);
  }
  const pkg = makeTemplatePackage({ title: material.title, kind: material.kind, profile: material.composition ? 'native' : 'source',
    entry: material.entry, files, provenance: { ...material.provenance, ...(material.eacRuntime ? { eacRuntime: material.eacRuntime } : {}) }, guides: material.guides, prompts: material.prompts, dependencies: [],
    ...(material.composition ? { composition: material.composition } : {}) });
  if (Buffer.byteLength(JSON.stringify({ source: { type: 'package', package: pkg }, title: 'x'.repeat(160), brief: 'x'.repeat(8000), mode: 'reference' })) > packageLimits.requestBytes) throw new Error('模板包加创建请求信息超过 6 MiB，请减少文件后分享');
  return pkg;
}
