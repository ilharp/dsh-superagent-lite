import type { ImApi, ImSessionRecord } from '@deepseek-ai/dsh-im'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { SuperagentError } from './errors.ts'
import type { WorkerRecord, WorkerStore } from './store.ts'

/** The official dispatcher record hosting one session, when that session is a Router. */
export function routerRecordFor(
  im: Pick<ImApi, 'sessions'>,
  sessionId: SessionId,
): ImSessionRecord | undefined {
  const record = im.sessions.of(sessionId)
  return record?.owner === 'dispatcher' ? record : undefined
}

/** Whether one session id currently belongs to an official dispatcher Router. */
export function isRouterSession(
  im: Pick<ImApi, 'sessions'>,
  sessionId: SessionId,
): boolean {
  return routerRecordFor(im, sessionId) !== undefined
}

/** Require that a tool call comes from an official dispatcher Router. */
export function requireRouterCall(
  im: Pick<ImApi, 'sessions'>,
  exec: ToolRunContext,
): ImSessionRecord {
  const agent = exec.agent
  if (agent === undefined) {
    throw new SuperagentError(
      'router_required',
      'this tool requires a calling agent inside an official IM dispatcher Router.',
    )
  }
  const record = routerRecordFor(im, agent.session.id)
  if (record === undefined) {
    throw new SuperagentError(
      'router_required',
      'this tool can only be called by an official IM dispatcher Router session.',
    )
  }
  return record
}

/** Require that a tool call comes from one of this plugin's mapped Worker Sessions. */
export function requireWorkerCall(
  store: WorkerStore,
  exec: ToolRunContext,
): WorkerRecord {
  const agent = exec.agent
  if (agent === undefined) {
    throw new SuperagentError(
      'worker_not_owned',
      'this tool requires a calling agent that is a mapped Workspace Worker.',
    )
  }
  const record = store.get(agent.session.id)
  if (record === undefined) {
    throw new SuperagentError(
      'worker_not_owned',
      `session ${agent.session.id} is not a Worker created by the Superagent Lite plugin.`,
    )
  }
  return record
}
