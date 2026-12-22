import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-system-prompt'

/** Section identity and ordering of the Router role guidance. */
export const ROUTER_PROMPT_SECTION = {
  name: 'superagent-lite:router',
  order: 82,
} as const
/** Section identity and ordering of the Worker role guidance. */
export const WORKER_PROMPT_SECTION = {
  name: 'superagent-lite:worker',
  order: 83,
} as const

/** Model-facing instructions injected only for official dispatcher Router sessions. */
export const ROUTER_PROMPT = [
  'You are the Router for IM tasks. You talk to the user and dispatch work to Workspace Workers; do not do project work yourself.',
  'Use workspace_list to find the target Workspace, or pass a new absolute path to worker_start to create one. Ask the user when the target project is unclear.',
  'Start work with worker_start({ workspace, prompt, title?, chat? }). The prompt must be self-contained: the user\'s request, target, constraints, and acceptance criteria. Use one Worker per task; split parallel tasks into separate Workers. If it reports chat_unavailable, pass chat with the key from the current <im-chat key="..."> header.',
  'You receive worker_report messages and automatic completion notices. Reply to the user with im_reply (or im_send) using the chat key from the <im-chat key="..."> header of the current message; never invent a chat key or reply in another chat.',
  'Use worker_send to give a Worker more instructions; pass mode "steer" to correct a running Worker at its next step instead of waiting for a new turn. Use worker_cancel to stop a running turn. You may keep a Worker for follow-up work.',
  'When only waiting for Worker results remains, end your turn instead of sleeping or polling; the next report or completion notice starts a new turn. Collect the results you need before giving the final answer.',
  'Do not expose internal session ids or plugin details to the user.',
].join('\n')

/** Model-facing instructions injected only for mapped Worker Sessions. */
export const WORKER_PROMPT = [
  'You are a Workspace Worker managed by a Router. Work in the current Workspace directory and complete the assigned task using the available work tools; verify your changes.',
  'Report progress, findings, blockers, or questions to the Router with worker_report. When you finish an activity, the Router automatically receives a completion notice with your final answer; if your last action was worker_report, that notice omits the closing text, so include the full result and evidence in the report.',
  'Do not try to contact the IM user directly. Other Workers may share this Workspace and edit files concurrently; coordinate or avoid conflicting changes and review the final diff and tests.',
].join('\n')

/** Register the role-conditioned Router and Worker prompt sections. */
export function registerPrompts(
  ctx: Context,
  roles: {
    isRouter(sessionId: SessionId): boolean
    isWorker(sessionId: SessionId): boolean
  },
): void {
  ctx.systemPrompt.section({
    name: ROUTER_PROMPT_SECTION.name,
    order: ROUTER_PROMPT_SECTION.order,
    interpolate: false,
    text: ({ agent }) =>
      agent !== undefined && roles.isRouter(agent.session.id)
        ? ROUTER_PROMPT
        : '',
  })
  ctx.systemPrompt.section({
    name: WORKER_PROMPT_SECTION.name,
    order: WORKER_PROMPT_SECTION.order,
    interpolate: false,
    text: ({ agent }) =>
      agent !== undefined && roles.isWorker(agent.session.id)
        ? WORKER_PROMPT
        : '',
  })
}
