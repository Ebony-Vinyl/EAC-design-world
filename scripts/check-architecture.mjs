import { readdir, readFile, realpath, stat, mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, win32 } from 'node:path';
import { isBuiltin } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { ROOT } from '../src/paths.mjs';

const moduleExtension = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const portable = path => path.replaceAll('\\', '/');
const browserShared = new Set(['src/preview-policy.mjs', 'src/template-preview-bridge.mjs', 'src/motion-composition.mjs', 'src/clip-pip.mjs']);
const catalogConsumers = new Set(['src/engine.mjs', 'src/server.mjs', 'src/render-template.mjs']);
const browserModule = file => (file.startsWith('ui/') && file !== 'ui/verify.mjs')
  || file === 'plugin/client.js' || browserShared.has(file);

// esbuild parses without executing modules; marking imports external avoids bundling
// vendor code while still reporting static imports, re-exports and literal import().
export async function scanArchitecture(root = ROOT) {
  root = await realpath(root);
  const manifest = await readFile(join(root, 'package.json'), 'utf8').then(JSON.parse, error => {
    if (error.code === 'ENOENT') return {};
    throw error;
  });
  const groups = await Promise.all(['src', 'ui', 'plugin', 'scripts'].map(async directory => {
    const entries = await readdir(join(root, directory), { recursive: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    return entries.map(file => `${directory}/${portable(file)}`).filter(file => moduleExtension.test(file));
  }));
  const files = groups.flat().sort();
  if (await stat(join(root, 'vite.config.mjs')).then(info => info.isFile(), error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  })) files.push('vite.config.mjs');
  const edges = [];
  if (files.length) await build({
    absWorkingDir: root, entryPoints: files, bundle: true, format: 'esm',
    platform: 'node', write: false, outdir: join(root, 'artifacts/architecture/parse'),
    tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
    logLevel: 'silent', plugins: [{
      name: 'architecture-imports',
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, async args => {
          if (!args.importer || args.pluginData?.architectureResolve) return;
          const from = portable(relative(root, args.importer));
          const self = manifest.name && (args.path === manifest.name || args.path.startsWith(`${manifest.name}/`));
          const local = Boolean(self || args.path.startsWith('.') || isAbsolute(args.path) || args.path.startsWith('file:'));
          const specifier = args.path.split(/[?#]/)[0];
          const request = args.path.startsWith('file:') ? fileURLToPath(specifier) : specifier;
          const requested = local && !self ? resolve(dirname(args.importer), request) : args.path;
          const resolved = local ? await builder.resolve(request, { importer: args.importer,
            resolveDir: dirname(args.importer), kind: args.kind, pluginData: { architectureResolve: true } }) : null;
          const exists = !local || Boolean(resolved.path && !resolved.errors.length);
          const resolvedSpelling = resolved?.path || requested;
          const target = local && exists ? await realpath(resolvedSpelling) : resolvedSpelling;
          const asset = from.startsWith('ui/') && from !== 'ui/verify.mjs' && /(?:\?|&)(?:raw|url)(?:&|$)/.test(args.path);
          edges.push({ from,
            to: local ? portable(relative(root, target)) : target,
            requested: local && !self ? portable(relative(root, requested)) : requested,
            resolvedSpelling: local ? portable(relative(root, resolvedSpelling)) : resolvedSpelling,
            local, exists, asset, kind: args.kind });
          return { path: args.path, external: true };
        });
      },
    }],
  });
  edges.sort((a, b) => `${a.from}:${a.to}:${a.kind}`.localeCompare(`${b.from}:${b.to}:${b.kind}`));
  return { files: files.sort(), edges };
}

// Each strongly connected component is reported once, including self-imports.
export function dependencyCycles({ files, edges }) {
  const graph = new Map(files.map(file => [file, []]));
  for (const edge of edges) if (edge.local && !edge.asset && graph.has(edge.to)) graph.get(edge.from)?.push(edge.to);
  const indices = new Map(), low = new Map(), stack = [], active = new Set(), cycles = [];
  function visit(file) {
    indices.set(file, indices.size); low.set(file, indices.get(file));
    stack.push(file); active.add(file);
    for (const target of graph.get(file)) {
      if (!indices.has(target)) { visit(target); low.set(file, Math.min(low.get(file), low.get(target))); }
      else if (active.has(target)) low.set(file, Math.min(low.get(file), indices.get(target)));
    }
    if (low.get(file) !== indices.get(file)) return;
    const component = [];
    let member;
    do { member = stack.pop(); active.delete(member); component.push(member); } while (member !== file);
    if (component.length > 1 || graph.get(file).includes(file)) cycles.push(component.sort());
  }
  for (const file of files) if (!indices.has(file)) visit(file);
  return cycles.sort((a, b) => a[0].localeCompare(b[0]));
}

export function architectureViolations(graph) {
  const violations = [];
  const filesByCase = new Map(graph.files.map(file => [file.toLowerCase(), file]));
  for (const { from, to, requested = to, resolvedSpelling = to, local, exists, asset } of graph.edges) {
    const edge = `${from} -> ${to}`;
    if (local && !exists) violations.push(`Missing local import: ${edge}`);
    if (local && [requested, resolvedSpelling, to].some(path => filesByCase.has(path.toLowerCase()) && filesByCase.get(path.toLowerCase()) !== path)) {
      violations.push(`Import casing differs from the source file: ${edge}`);
    }
    if (local && (isAbsolute(to) || win32.isAbsolute(to) || to === '..' || to.startsWith('../'))) {
      violations.push(`Import escapes the repository: ${edge}`);
    }
    if (asset) continue;
    if (from.startsWith('src/') && !local && ['node:module', 'module'].includes(to) && from !== 'src/maintenance-reload.mjs') {
      violations.push(`Native module loading belongs to maintenance-reload; use ESM imports: ${edge}`);
    }
    if (from.startsWith('src/') && local && /^(?:ui|plugin|scripts)\//.test(to)) {
      violations.push(`Runtime depends on an entry-point layer: ${edge}`);
    }
    if (from.startsWith('src/') && to === 'src/catalog.mjs' && !catalogConsumers.has(from)) {
      violations.push(`Use paths.mjs for installation paths; catalog is an aggregate: ${edge}`);
    }
    if (browserModule(from) && ((!local && isBuiltin(to))
      || (local && (to.startsWith('src/') || moduleExtension.test(to)) && !browserModule(to)))) {
      violations.push(`Browser code depends on Node/runtime code: ${edge}`);
    }
    if (browserShared.has(from) && (!local || !browserShared.has(to))) {
      violations.push(`Browser-shared module must stay dependency-free: ${edge}`);
    }
  }
  for (const cycle of dependencyCycles(graph)) violations.push(`Dependency cycle: ${cycle.join(' <-> ')}`);
  return violations;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const graph = await scanArchitecture();
  const violations = architectureViolations(graph);
  await mkdir(join(ROOT, 'artifacts/architecture'), { recursive: true });
  await writeFile(join(ROOT, 'artifacts/architecture/dependencies.json'), JSON.stringify({ ...graph, violations }, null, 2) + '\n');
  for (const violation of violations) console.error(violation);
  console.log(`Architecture: ${graph.files.length} modules, ${graph.edges.length} imports, ${dependencyCycles(graph).length} cycles, ${violations.length} violations.`);
  process.exitCode = violations.length ? 1 : 0;
}
