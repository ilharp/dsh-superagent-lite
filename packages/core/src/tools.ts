import type { Context } from '@deepseek-ai/cordis'
import type { ImApi } from '@deepseek-ai/dsh-im'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {
  ParameterSchemaSpec,
  ToolRunContext,
  ValueSchemaSpec,
} from '@deepseek-ai/dsh-tools'
import { requireRouterCall, requireWorkerCall } from './roles.ts'
import type { SuperagentService } from './workers.ts'

const workspaceSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    path: { type: 'string', required: true },
  },
} as const satisfies ValueSchemaSpec

const workspaceViewSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    title: { type: 'string', required: true },
    path: { type: 'string', required: true },
    status: { type: 'string', enum: ['ok', 'missing-dir'], required: true },
    sessionCount: { type: 'integer', required: true },
    activeWorkerCount: { type: 'integer', required: true },
    lastActiveAt: { type: 'integer' },
  },
} as const satisfies ValueSchemaSpec

const workspaceListOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    workspaces: { type: 'array', items: workspaceViewSchema, required: true },
  },
} as const satisfies ValueSchemaSpec

const workerStartOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    session_id: { type: 'string', required: true },
    title: { type: 'string' },
    workspace: { ...workspaceSchema, required: true },
    created_workspace: { type: 'boolean', required: true },
  },
} as const satisfies ValueSchemaSpec

const workerViewSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    session_id: { type: 'string', required: true },
    title: { type: 'string' },
    workspace: { ...workspaceSchema, required: true },
    status: {
      type: 'string',
      enum: ['running', 'idle', 'unknown'],
      required: true,
    },
    latestReport: { type: 'string' },
    latestReportAt: { type: 'integer' },
    createdAt: { type: 'integer', required: true },
    updatedAt: { type: 'integer', required: true },
  },
} as const satisfies ValueSchemaSpec

const workerListOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    workers: { type: 'array', items: workerViewSchema, required: true },
  },
} as const satisfies ValueSchemaSpec

const acceptedOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    accepted: { type: 'boolean', required: true },
  },
} as const satisfies ValueSchemaSpec

const deliveredOutput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    delivered: { type: 'boolean', required: true },
  },
} as const satisfies ValueSchemaSpec

const renderJson = (_args: unknown, value: unknown): ContentBlock[] => [
  { type: 'text', text: JSON.stringify(value) },
]

/** Register the six model-facing tools on a context carrying the tools service. */
export function applyTools(
  ctx: Context,
  service: SuperagentService,
  im: Pick<ImApi, 'sessions'>,
): void {
  ctx.tools.register(
    defineTool({
      name: 'workspace_list',
      host: 'independent',
      description:
        'List every DSH Workspace with its path, title, directory status, Session count, active Worker count, and last activity. Use this before worker_start when the target project is unclear.',
      parameters: {} satisfies ParameterSchemaSpec,
      output: { schema: workspaceListOutput, render: renderJson },
      isConcurrencySafe: () => true,
      async execute(_args: unknown, exec: ToolRunContext) {
        requireRouterCall(im, exec)
        return await service.workspaceList(exec.signal)
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'worker_start',
      host: 'independent',
      description:
        'Start a background Worker Session in a Workspace and send it the first prompt. Pass a known Workspace id, absolute path, or unique title, or a new absolute path to create a Workspace. The prompt must be complete and self-contained. Returns the Worker session id immediately; reports and a completion notice arrive later. Simultaneously running Workers are limited by maxWorkers; exceeding it fails with worker_limit.',
      parameters: {
        workspace: {
          type: 'string',
          required: true,
          description:
            'Existing Workspace id, absolute path, or exact unique title; or a new absolute path to create a Workspace.',
        },
        prompt: {
          type: 'string',
          required: true,
          description:
            "The complete task for the Worker: the user's request, target, constraints, and acceptance criteria.",
        },
        title: {
          type: 'string',
          description:
            'Optional explicit Worker Session title; omitted uses the DSH automatic title.',
        },
        chat: {
          type: 'string',
          description:
            'Optional explicit IM chat key for Worker reports. Omit to use the chat of the message that started this Router turn.',
        },
      } satisfies ParameterSchemaSpec,
      output: { schema: workerStartOutput, render: renderJson },
      async execute(args, exec) {
        const router = requireRouterCall(im, exec)
        return await service.startWorker(
          {
            workspace: args.workspace,
            prompt: args.prompt,
            ...(args.title === undefined ? {} : { title: args.title }),
            ...(args.chat === undefined ? {} : { chat: args.chat }),
          },
          router,
          String(exec.callId),
          exec.signal,
        )
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'worker_list',
      host: 'independent',
      description:
        'List the Workers created by this Router, newest first (up to 50), with their Workspace, live status, and latest report. Pass workspace to filter by a Workspace id, path, or unique title without creating it.',
      parameters: {
        workspace: {
          type: 'string',
          description:
            'Optional Workspace id, absolute path, or exact unique title to filter the list.',
        },
      } satisfies ParameterSchemaSpec,
      output: { schema: workerListOutput, render: renderJson },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const router = requireRouterCall(im, exec)
        return await service.listWorkers(
          {
            ...(args.workspace === undefined
              ? {}
              : { workspace: args.workspace }),
          },
          router,
          exec.signal,
        )
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'worker_send',
      host: 'independent',
      description:
        "Send another prompt to a Worker created by this Router. mode 'queue' (default) queues the prompt for the Worker's next turn; mode 'steer' delivers it to a running Worker at its next step so it can correct course without finishing the current turn first. A cold or idle Worker starts a turn to process either mode.",
      parameters: {
        session_id: {
          type: 'string',
          required: true,
          description:
            'Worker session id returned by worker_start or worker_list.',
        },
        prompt: {
          type: 'string',
          required: true,
          description: 'The instruction to deliver to the Worker.',
        },
        mode: {
          type: 'string',
          enum: ['queue', 'steer'] as const,
          description:
            "Optional delivery mode. 'queue' (default) appends a turn after the current one; 'steer' delivers the prompt at the running Worker's next step.",
        },
      } satisfies ParameterSchemaSpec,
      output: { schema: acceptedOutput, render: renderJson },
      async execute(args, exec) {
        const router = requireRouterCall(im, exec)
        return await service.sendWorker(
          {
            session_id: args.session_id,
            prompt: args.prompt,
            ...(args.mode === undefined ? {} : { mode: args.mode }),
          },
          router,
          String(exec.callId),
          exec.signal,
        )
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'worker_cancel',
      host: 'independent',
      description:
        'Cancel the currently running turn of a Worker created by this Router. The Worker Session and its mapping are kept; an idle or cold Worker is accepted as a no-op.',
      parameters: {
        session_id: {
          type: 'string',
          required: true,
          description:
            'Worker session id returned by worker_start or worker_list.',
        },
      } satisfies ParameterSchemaSpec,
      output: { schema: acceptedOutput, render: renderJson },
      async execute(args, exec) {
        const router = requireRouterCall(im, exec)
        return await service.cancelWorker(
          { session_id: args.session_id },
          router,
        )
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'worker_report',
      host: 'independent',
      description:
        'Workers only: send progress, findings, blockers, or a result to the Router that created this Worker. Keep text under 8000 characters; write larger content to a file in the Workspace and include its absolute path.',
      parameters: {
        text: {
          type: 'string',
          required: true,
          description:
            'The report to deliver to the Router. Include results and evidence; omit credentials or secrets.',
        },
      } satisfies ParameterSchemaSpec,
      output: { schema: deliveredOutput, render: renderJson },
      async execute(args, exec) {
        const worker = requireWorkerCall(service.store, exec)
        return await service.reportWorker(
          worker,
          { text: args.text },
          String(exec.callId),
        )
      },
    }),
  )
}
