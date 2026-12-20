import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Stable failure classes reported by the Superagent Lite tools. */
export type SuperagentErrorCode =
  | 'router_required'
  | 'router_unavailable'
  | 'chat_unavailable'
  | 'workspace_not_found'
  | 'workspace_ambiguous'
  | 'workspace_invalid_path'
  | 'workspace_create_failed'
  | 'worker_limit'
  | 'invalid_input'
  | 'session_create_failed'
  | 'worker_not_found'
  | 'worker_not_owned'
  | 'prompt_failed'
  | 'report_too_long'
  | 'report_delivery_failed'
  | 'cancel_failed'

/** A typed Superagent Lite failure; the code is part of the model-visible message. */
export class SuperagentError extends HarnessError {
  constructor(
    code: SuperagentErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(`${code}: ${message}`, code, options)
    this.name = 'SuperagentError'
  }
}
