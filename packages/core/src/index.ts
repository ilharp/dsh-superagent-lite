/**
 * `dsh-superagent-lite`: IM Router + Workspace Workers for the DeepSeek Harness.
 *
 * The official `dsh-im` dispatcher session for a bot/rule acts as the Router. This plugin creates ordinary DSH
 * Sessions as Workers inside Workspaces, maps each Worker to the Router that created it, delivers Worker reports and
 * automatic completion notices back to that Router, and injects role-specific prompt sections without touching agent
 * presets or tool visibility.
 *
 * The package mounts two Cordis services: {@link WorkerStore} owns the durable `superagent_lite` domain, and
 * {@link SuperagentService} injects it for orchestration.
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
import type { Config } from './config.ts'
import { WorkerStore } from './store.ts'
import { SuperagentService } from './workers.ts'

export { Config } from './config.ts'
export type { Config as SuperagentConfig } from './config.ts'
export { SuperagentError } from './errors.ts'
export type { SuperagentErrorCode } from './errors.ts'
export {
  completionNoticeText,
  escapeAttribute,
  WorkerNotifier,
} from './notices.ts'
export { IM_SESSIONS_PATH } from './protocol.ts'
export type { ImSessionListEntry, ImSessionListResponse } from './protocol.ts'
export {
  ROUTER_PROMPT,
  ROUTER_PROMPT_SECTION,
  WORKER_PROMPT,
  WORKER_PROMPT_SECTION,
} from './prompts.ts'
export { applyTools } from './tools.ts'
export {
  MAX_REPORT_CHARS,
  WORKER_LIST_LIMIT,
  SuperagentService,
} from './workers.ts'
export type {
  WorkerCancelInput,
  WorkerListEntry,
  WorkerListInput,
  WorkerReportInput,
  WorkerSendInput,
  WorkerStartInput,
  WorkerStartResult,
  WorkspaceView,
} from './workers.ts'
export { superagentLiteDomain, WorkerStore } from './store.ts'
export type { SuperagentLiteDomain, WorkerRecord } from './store.ts'
export { WorkspaceManager } from './workspace.ts'
export type {
  WorkspaceManagerOptions,
  WorkspaceResolution,
} from './workspace.ts'

/** Cordis plugin name. */
export const name = 'superagent-lite'

/**
 * Mount the Worker mapping store and the orchestration service as sibling Cordis services; the
 * orchestration service declares `superagentStore` in its `inject`, so Cordis starts it only after the store opens.
 * @param ctx - plugin context owning both service fibers.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.plugin(WorkerStore)
  ctx.plugin(SuperagentService, config)
}
