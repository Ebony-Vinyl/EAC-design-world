import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import net from 'node:net';
import { VERSION } from '../src/version.mjs';
import { selfReload } from '../src/maintenance-reload.mjs';
import { pathToFileURL } from 'node:url';
import { ROOT } from '../src/paths.mjs';
import { verifyLocalService } from '../src/local-runtime.mjs';
import { designContextFor } from '../src/engine.mjs';
import { creationLinks } from '../src/creation-workflow.mjs';
import { toolErrorDetails } from '../src/tool-error.mjs';
import { normalizeJobLookup } from '../src/generation-request.mjs';
import { toLosslessJson } from '../src/lossless-json.mjs';

export const name = 'eac-design-world';
export const version = VERSION;
export const inject = ['tools', 'systemPrompt'];

const reads = new Set(['status', 'project_get', 'job_status', 'template_read', 'template_detail', 'library_read', 'library_list', 'library', 'design_state', 'motion_images', 'composer_get']);

async function assertPortAvailable(port) {
  await new Promise((accept, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', () => probe.close(accept));
  });
}

export function createRemoteEngine(url, request = fetch) {
  async function call(path, { method = 'GET', args, signal } = {}) {
    const response = await request(`${url}${path}`, {
      method, signal: signal ?? AbortSignal.timeout(65_000),
      ...(args === undefined ? {} : {
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(args),
      }),
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(typeof result.error === 'string' ? result.error : `EAC HTTP ${response.status}`);
      throw Object.assign(error, { code: 'EAC_REMOTE_ERROR' }, toolErrorDetails(result));
    }
    return result;
  }
  return {
    state: () => call('/api/state'),
    library: () => call('/api/library'),
    close() {},
    handle(name, args = {}) {
      const project = `/api/projects/${encodeURIComponent(args.projectId ?? '')}`;
      if (name === 'job_status') args = normalizeJobLookup(args);
      const job = args.clientRequestId !== undefined ? `/api/jobs?clientRequestId=${encodeURIComponent(args.clientRequestId)}` : `/api/jobs/${encodeURIComponent(args.jobId ?? '')}`;
      if (name === 'motion_composition') {
        const motion = `/api/design/projects/${encodeURIComponent(args.projectId ?? '')}/motion`;
        if (args.action === 'save' || args.action === 'aspect_variant') return call(motion, { method: 'POST', args });
        if (args.action === 'read') return call(`${motion}/${encodeURIComponent(args.artifactId ?? '')}${args.revision === undefined ? '' : `?revision=${encodeURIComponent(args.revision)}`}`);
        throw new Error('action 必须为 read、save 或 aspect_variant');
      }
      if (name === 'motion_images') {
        const images = `/api/design/projects/${encodeURIComponent(args.projectId ?? '')}/images`;
        if (args.action === 'list') return call(images);
        if (args.action === 'read') return call(`${images}/${encodeURIComponent(args.candidateId ?? '')}`);
        throw new Error('action 必须为 list 或 read');
      }
      if (name === 'video_generations') {
        if (args.action === 'list') return call(`${project}/generations`);
        if (args.action === 'import') return call(`${project}/generations`, { method: 'POST', args });
        throw new Error('action 必须为 list 或 import');
      }
      if (name === 'voice_generations') {
        if (args.action === 'list') return call(`${project}/voices`);
        if (args.action === 'adopt') return call(`${project}/voices`, { method: 'POST', args });
        throw new Error('action 必须为 list 或 adopt');
      }
      if (name === 'audio_generations') {
        if (args.action === 'list') return call(`${project}/audio-generations`);
        if (['import', 'set-music'].includes(args.action)) return call(`${project}/audio-generations`, { method: 'POST', args });
        throw new Error('action 必须为 list、import 或 set-music');
      }
      if (name === 'generation_models') {
        if (args.action === 'list') return call(`/api/generation/models?kind=${encodeURIComponent(args.kind ?? '')}`);
        if (args.action === 'refresh') return call('/api/generation/models', { method: 'POST', args });
        throw new Error('action 必须为 list 或 refresh');
      }
      const routes = {
        status: ['/api/state', 'GET'],
        creation_workflow: ['/api/creation-workflow', 'POST'],
        project_create: ['/api/projects', 'POST'],
        project_get: [project, 'GET'],
        production_workflow: [`${project}/production`, args.action === 'get' ? 'GET' : 'POST'],
        asset_import: [`${project}/assets`, 'POST'],
        timeline_plan: [`${project}/plan`, 'POST'],
        timeline_update: [`${project}/timeline`, 'PUT'],
        timeline_restore: [`${project}/timeline/restore`, 'POST'],
        timeline_review: [`${project}/review/agent`, args.action === 'get' ? 'GET' : 'POST'],
        color_workflow: [`${project}/color`, 'POST'],
        stock_search: ['/api/stock/search', 'POST'],
        job_submit: ['/api/jobs', 'POST'],
        job_status: [job, 'GET'],
        job_recover: [job + '/recover', 'POST', { action: args.action }],
        job_cancel: [`${job}/cancel`, 'POST'],
        template_read: ['/api/tools/template_read', 'POST'],
        template_detail: ['/api/tools/template_detail', 'POST'],
        design_template_create: ['/api/design/template-copies', 'POST'],
        template_package: ['/api/design/template-packages', 'POST'],
        library_read: ['/api/tools/library_read', 'POST'],
        library_list: ['/api/tools/library_list', 'POST'],
        library: ['/api/library', 'GET'],
        design_project_create: ['/api/design/projects', 'POST'],
        design_artifact_save: ['/api/design/artifacts', 'POST'],
        design_artifact_restore: ['/api/design/artifacts/restore', 'POST'],
        design_state: [`/api/design/state${args.sessionId ? `?sessionId=${encodeURIComponent(args.sessionId)}` : ''}`, 'GET'],
        composer_get: [`/api/composer${args.sessionId ? `?sessionId=${encodeURIComponent(args.sessionId)}` : ''}`, 'GET'],
        composer_update: ['/api/composer', 'PUT'],
      };
      const route = routes[name];
      if (!route) throw new Error(`Unknown EAC tool: ${name}`);
      return call(route[0], { method: route[1], args: route[1] === 'GET' ? undefined : route[2] ?? args });
    },
  };
}

// The registry accepts raw JSON Schema definitions as well as defineTool's compiled output.
// Keep the shared schemas intact; the authoring DSL cannot express minLength/minimum.
export function createToolRegistrations(engine, definitions, { origin } = {}) {
  const validator = new AjvJsonSchemaValidator();
  return definitions.map(({ name: toolName, description, inputSchema }) => {
    const engineName = toolName.replace(/^eac_/, '');
    const validate = validator.getValidator(inputSchema);
    return {
      name: `eac_${engineName}`,
      description,
      parameters: structuredClone(inputSchema),
      output: {
        schema: {},
        render: (_args, value) => {
          if (engineName === 'creation_workflow' && value.action === 'deliver' && value.video?.verified) {
            const review = value.reviewRequired ? '技术核验通过，仍需人工审片。' : '已记录人工审片确认。';
            return [{ type: 'text', text: `[继续编辑工程](${value.workspaceUrl}) · [播放核验视频](${value.video.url})\n源版本 v${value.revision}。${review}` }];
          }
          return [{ type: 'text', text: JSON.stringify(value) }];
        },
      },
      isConcurrencySafe: () => reads.has(engineName),
      async execute(args, execution) {
        execution?.signal?.throwIfAborted();
        const validation = validate(args);
        if (!validation.valid) {
          const error = new TypeError(`Invalid EAC tool arguments: ${validation.errorMessage}`);
          error.code = 'INVALID_ARGS';
          throw error;
        }
        // The Harness host requires every tool result to be lossless JSON. Engine
        // results can carry optional fields left as `undefined` (which JSON would
        // silently drop) and, in principle, other non-JSON leaves; normalize here,
        // at the single host boundary, without swallowing genuine engine errors.
        const workflow = engineName === 'creation_workflow';
        const sessionId = execution?.agent?.id;
        const input = workflow && !args.sessionId && sessionId ? { ...args, sessionId } : args;
        const result = await engine.handle(engineName, input);
        try {
          return toLosslessJson(workflow ? creationLinks(result, origin) : result);
        } catch (error) {
          if (error?.code !== 'EAC_LOSSLESS_JSON') throw error;
          const failure = new Error(`EAC tool ${engineName} returned invalid output: ${error.message}`);
          failure.code = 'EAC_INVALID_OUTPUT';
          throw failure;
        }
      },
    };
  });
}

export function activate(ctx, config = {}, dependencies = {}) {
  const port = config.port ?? 4173;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new TypeError('EAC port must be an integer between 1 and 65535.');
  }
  let engine;
  let server;
  let disposed = false;
  let closing;
  let startup;
  const registrations = [];
  const release = async () => {
    try {
      for (const remove of registrations.splice(0).reverse()) remove();
    } finally {
      const currentServer = server;
      const currentEngine = engine;
      server = undefined;
      engine = undefined;
      try { await currentServer?.close(); } finally { await currentEngine?.close(); }
    }
  };
  const close = () => {
    disposed = true;
    return closing ??= Promise.resolve(startup).catch(() => {}).then(release);
  };
  // Register teardown before asynchronous startup so unloading cannot leak its server.
  if (typeof ctx.effect === 'function') ctx.effect(() => close);
  else ctx.on('dispose', close);
  startup = (async () => {
    try {
      const { createEngine } = dependencies.createEngine ? dependencies : await import('../src/engine.mjs');
      const { startServer } = dependencies.startServer ? dependencies : await import('../src/server.mjs');
      const { toolDefinitions, productionInstructions = '' } = dependencies.toolDefinitions
        ? dependencies : await import('../src/tools.mjs');
      let existing = false;
      try {
        await (dependencies.assertPortAvailable ?? assertPortAvailable)(port);
      } catch (error) {
        if (error.code !== 'EADDRINUSE') throw error;
        const response = await (dependencies.request ?? fetch)(`http://127.0.0.1:${port}/api/health`, {
          signal: AbortSignal.timeout(2500),
        });
        const health = await response.json();
        if (!response.ok || health.ok !== true || health.name !== 'EAC design world'
          || typeof health.version !== 'string') throw error;
        if (health.version !== VERSION) {
          const stale = new Error(`EAC 服务仍运行 ${health.version}，当前插件源码为 ${VERSION}。请先在旧服务所属进程停止服务，再重新加载插件；不能把旧接口当成新插件继续使用。`);
          stale.code = 'EAC_STALE_RUNTIME';
          throw stale;
        }
        // Host and MCP data defaults differ; preserve implicit-directory reuse.
        if (config.dataDir) await verifyLocalService(`http://127.0.0.1:${port}`, config.dataDir, dependencies.request);
        existing = true;
      }
      if (disposed) return;
      if (existing) {
        engine = createRemoteEngine(`http://127.0.0.1:${port}`, dependencies.request);
      } else {
        engine = await createEngine(config.dataDir ? { dataDir: config.dataDir } : {});
        if (disposed) return;
        const loader = typeof ctx.get === 'function' ? ctx.get('loader') : ctx.loader;
        const reloadAvailable = Boolean(loader && ctx.registry && ctx.fiber?.runtime?.callback);
        const maintenanceOptions = reloadAvailable ? { mode: 'harness', runningVersion: VERSION, reload: ({ expectedVersion } = {}) => selfReload(ctx, {
          packageUrl: `${pathToFileURL(ROOT).href}/`, entryUrl: new URL('./host.mjs', import.meta.url).href, expectedVersion,
        }) } : undefined;
        server = await startServer({ engine, port, dev: config.dev ?? false, ...(maintenanceOptions ? { maintenanceOptions } : {}) });
      }
      if (disposed) return;
      for (const definition of createToolRegistrations(engine, toolDefinitions, { origin: server?.url ?? `http://127.0.0.1:${port}` })) {
        registrations.push(ctx.tools.register(definition));
      }
      const handles = new Set(toolDefinitions.map(tool => tool.name.replace(/^eac_/, '')));
      registrations.push(ctx.systemPrompt.section({
        name: 'eac-design-world:production',
        order: 8500,
        interpolate: false,
        text: productionInstructions.replace(/\b[a-z_]+\b/g, word => handles.has(word) ? `eac_${word}` : word),
      }));
      // Per-assembly design context: resolved for the exact agent/session of this turn only,
      // so a design-mode selection never leaks into other conversations. Section text providers
      // are synchronous, so the backend read happens in an async assembly-waterfall listener that
      // appends one section keyed on the assembly's own agent id (the session id).
      registrations.push(ctx.on('system-prompt/assemble', async (assembly, context, next) => {
        const resolved = await next();
        const sessionId = context?.agent?.id;
        if (!sessionId) return resolved;
        let record;
        try {
          record = await engine.handle('composer_get', { sessionId });
        } catch { return resolved; }
        const hint = designContextFor(record);
        if (!hint) return resolved;
        const text = hint.replace(/\b[a-z_]+\b/g, word => handles.has(word) ? `eac_${word}` : word);
        return { ...resolved, sections: [...resolved.sections, { name: 'eac-design-world:composer', text, interpolate: false }] };
      }));
      return { engine, server, close };
    } catch (error) {
      await release();
      throw error;
    }
  })();
  return startup;
}

export async function apply(ctx, config) {
  await activate(ctx, config);
}

