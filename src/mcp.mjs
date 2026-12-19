import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolDefinitions, productionInstructions } from './tools.mjs';
import { normalizeJobLookup } from './generation-request.mjs';
import { toolErrorDetails } from './tool-error.mjs';
import { VERSION } from './version.mjs';

export const workspaceTools = [...toolDefinitions, {
  name: 'workspace_info',
  description: '返回 EAC 可视化工作台、分镜制作流程、设计编辑器和画布地址；可在浏览器中打开查看同一后端的项目。',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false }
}];

// The MCP surface must forward exactly the arguments the engine expects. Forwarding a
// whole argument object is tempting but lets absent fields (e.g. templateId: undefined)
// turn into explicit nulls; building the body conditionally keeps "path" and "templateId"
// mutually exclusive at the HTTP boundary.
export function mcpRoute(name, args = {}) {
  if (name === 'job_status') args = normalizeJobLookup(args);
  const project = `/api/projects/${encodeURIComponent(args.projectId)}`;
  const routes = {
    status: () => ['GET', '/api/state'],
    creation_workflow: () => ['POST', '/api/creation-workflow', args],
    project_create: () => ['POST', '/api/projects', args],
    project_get: () => ['GET', project],
    production_workflow: () => args.action === 'get'
      ? ['GET', `${project}/production`] : ['POST', `${project}/production`, args],
    asset_import: () => ['POST', `${project}/assets`, {
      projectId: args.projectId,
      ...(args.path !== undefined ? { path: args.path } : {}),
      ...(args.templateId !== undefined ? { templateId: args.templateId } : {}),
    }],
    timeline_plan: () => ['POST', `${project}/plan`, args],
    timeline_update: () => ['PUT', `${project}/timeline`, args],
    timeline_restore: () => ['POST', `${project}/timeline/restore`, args],
    timeline_review: () => args.action === 'get' ? ['GET', `${project}/review/agent`] : ['POST', `${project}/review/agent`, args],
    color_workflow: () => ['POST', `${project}/color`, args],
    stock_search: () => ['POST', '/api/stock/search', args],
    job_submit: () => ['POST', '/api/jobs', args],
    job_recover: () => ['POST', '/api/jobs/' + encodeURIComponent(args.jobId) + '/recover', { action: args.action }],
    job_status: () => ['GET', args.clientRequestId !== undefined ? `/api/jobs?clientRequestId=${encodeURIComponent(args.clientRequestId)}` : `/api/jobs/${encodeURIComponent(args.jobId)}`],
    job_cancel: () => ['POST', `/api/jobs/${encodeURIComponent(args.jobId)}/cancel`, {}],
    template_read: () => ['POST', '/api/tools/template_read', args],
    template_detail: () => ['POST', '/api/tools/template_detail', args],
    design_template_create: () => ['POST', '/api/design/template-copies', args],
    template_package: () => ['POST', '/api/design/template-packages', args],
    library_read: () => ['POST', '/api/tools/library_read', args],
    library_list: () => ['POST', '/api/tools/library_list', args],
    design_project_create: () => ['POST', '/api/design/projects', args],
    design_artifact_save: () => ['POST', '/api/design/artifacts', args],
    design_artifact_restore: () => ['POST', '/api/design/artifacts/restore', args],
    motion_composition: () => {
      const motion = `/api/design/projects/${encodeURIComponent(args.projectId)}/motion`;
      if (args.action === 'save' || args.action === 'aspect_variant') return ['POST', motion, args];
      if (args.action === 'read') return ['GET', `${motion}/${encodeURIComponent(args.artifactId)}${args.revision === undefined ? '' : `?revision=${encodeURIComponent(args.revision)}`}`];
      throw new Error('action 必须为 read、save 或 aspect_variant');
    },
    design_state: () => ['GET', `/api/design/state${args.sessionId ? `?sessionId=${encodeURIComponent(args.sessionId)}` : ''}`],
    motion_images: () => {
      const images = `/api/design/projects/${encodeURIComponent(args.projectId)}/images`;
      if (args.action === 'list') return ['GET', images];
      if (args.action === 'read') return ['GET', `${images}/${encodeURIComponent(args.candidateId)}`];
      throw new Error('action 必须为 list 或 read');
    },
    generation_models: () => {
      if (args.action === 'list') return ['GET', `/api/generation/models?kind=${encodeURIComponent(args.kind ?? '')}`];
      if (args.action === 'refresh') return ['POST', '/api/generation/models', args];
      throw new Error('action 必须为 list 或 refresh');
    },
    voice_generations: () => {
      if (args.action === 'list') return ['GET', `${project}/voices`];
      if (args.action === 'adopt') return ['POST', `${project}/voices`, args];
      throw new Error('action 必须为 list 或 adopt');
    },
    audio_generations: () => {
      if (args.action === 'list') return ['GET', `${project}/audio-generations`];
      if (['import', 'set-music'].includes(args.action)) return ['POST', `${project}/audio-generations`, args];
      throw new Error('action 必须为 list、import 或 set-music');
    },
    video_generations: () => {
      const generations = `${project}/generations`;
      if (args.action === 'list') return ['GET', generations];
      if (args.action === 'import') return ['POST', generations, args];
      throw new Error('action 必须为 list 或 import');
    }
  };
  const route = routes[name];
  return route ? route() : null;
}

export function createMcpServer({ endpoint = process.env.EAC_URL || 'http://127.0.0.1:4173', request = fetch } = {}) {
  const server = new Server({ name: 'eac-design-world', version: VERSION }, {
    capabilities: { tools: {} }, instructions: productionInstructions
  });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: workspaceTools }));
  server.setRequestHandler(CallToolRequestSchema, async (rpcRequest) => {
    try {
      if (rpcRequest.params.name === 'workspace_info') {
        return { content: [{ type: 'text', text: JSON.stringify({ url: endpoint, productionUrl: `${endpoint}/?view=workflow`, designUrl: `${endpoint}/?view=design`, canvasUrl: `${endpoint}/?view=canvas` }) }] };
      }
      const route = mcpRoute(rpcRequest.params.name, rpcRequest.params.arguments || {});
      if (!route) throw new Error('Unknown tool');
      const [method, path, data] = route;
      const response = await request(`${endpoint}${path}`, { method, headers: { 'content-type': 'application/json' },
        ...(data ? { body: JSON.stringify(data) } : {}), signal: AbortSignal.timeout(30000) });
      const value = await response.json();
      if (!response.ok) throw Object.assign(new Error(value.error || `HTTP ${response.status}`), toolErrorDetails(value));
      return { content: [{ type: 'text', text: JSON.stringify(value) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.code ? JSON.stringify({ error: error.message, ...toolErrorDetails(error) }) : error.message }] };
    }
  });
  return server;
}

const entryPath = process.argv[1] ? await realpath(resolve(process.argv[1])).catch(() => null) : null;
if (entryPath && entryPath === await realpath(fileURLToPath(import.meta.url))) {
  await createMcpServer().connect(new StdioServerTransport());
}
