/**
 * `dsh-superagent-lite`: IM Router + Workspace Workers for the DeepSeek Harness.
 *
 * The official `dsh-im` dispatcher session for a bot/rule acts as the Router. This plugin creates ordinary DSH
 * Sessions as Workers inside Workspaces, maps each Worker to the Router that created it, delivers Worker reports and
 * automatic completion notices back to that Router, and injects role-specific prompt sections without touching agent
 * presets or tool visibility.
 *
 * @module dsh-superagent-lite
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-im'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-workspace'
import { Config } from './config.ts'
import { registerPrompts } from './prompts.ts'
import { applyTools } from './tools.ts'
import { SuperagentService } from './workers.ts'

export { Config } from './config.ts'
export type { Config as SuperagentConfig } from './config.ts'
export { SuperagentError } from './errors.ts'
export type { SuperagentErrorCode } from './errors.ts'
export { completionNoticeText, escapeAttribute, WorkerNotifier } from './notices.ts'
export { ROUTER_PROMPT, ROUTER_PROMPT_SECTION, WORKER_PROMPT, WORKER_PROMPT_SECTION } from './prompts.ts'
export { applyTools } from './tools.ts'
export { MAX_REPORT_CHARS, WORKER_LIST_LIMIT, SuperagentService } from './workers.ts'
export type {
  SuperagentServiceDeps, WorkerCancelInput, WorkerListEntry, WorkerListInput, WorkerReportInput,
  WorkerSendInput, WorkerStartInput, WorkerStartResult, WorkspaceView,
} from './workers.ts'
export { superagentLiteDomain } from './store.ts'
export type { SuperagentLiteDomain, WorkerRecord } from './store.ts'
export { WorkerStore } from './store.ts'
export { WorkspaceManager } from './workspace.ts'
export type { WorkspaceManagerDeps, WorkspaceResolution } from './workspace.ts'

/** Cordis plugin name. */
export const name = 'superagent-lite'

/** Services this plugin requires before it starts. */
export const inject = ['im', 'workspaceRegistry', 'sessionController', 'storageDomain', 'agents']

/**
 * Register the Superagent Lite plugin: open the Worker mapping domain, observe Worker completion, register tools
 * and role prompt sections.
 * @param ctx - plugin context owning the registrations and listeners.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const service = new SuperagentService({
    im: ctx.im,
    workspaces: ctx.workspaceRegistry,
    sessions: ctx.sessionController,
    agents: ctx.agents,
    storageDomain: ctx.storageDomain,
    logger: ctx.logger,
    config,
  }, config)
  ctx.effect(async () => {
    await service.open()
    const offSession = ctx.on('session/event', (session, event) => {
      service.onSessionEvent(session.id, event)
    })
    const offStatus = ctx.on('agent/status', ({ agent, status }) => {
      service.onAgentStatus(agent, status)
    })
    const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
      service.onAgentDisposed(agent)
    })
    ctx.inject(['tools'], (scoped) => {
      applyTools(scoped, service, ctx.im)
    })
    ctx.inject(['systemPrompt'], (scoped) => {
      registerPrompts(scoped, {
        isRouter: sessionId => service.isRouter(sessionId),
        isWorker: sessionId => service.isWorker(sessionId),
      })
    })
    return async () => {
      offSession()
      offStatus()
      offDisposed()
      await service.close()
    }
  })
}
