/**
 * Shared contract between the Host route and the browser client for the IM session list.
 *
 * @module dsh-superagent-lite/protocol
 */

/** Path of the read-only IM session list route on the authenticated `/api` channel. */
export const IM_SESSIONS_PATH = '/api/superagent-lite/sessions'

/** One `dsh-im` hosted session exposed to the browser client. */
export interface ImSessionListEntry {
  readonly sessionId: string
  readonly key: string
  readonly owner: string
  /** Whether this session is an official `dsh-im` dispatcher (a Superagent Lite Router). */
  readonly isRouter: boolean
  readonly generation: number
  readonly createdAt: number
  readonly lastActiveAt: number
}

/** Response of the IM session list route. */
export interface ImSessionListResponse {
  readonly sessions: readonly ImSessionListEntry[]
}
