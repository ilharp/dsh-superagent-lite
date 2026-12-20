import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentRegistry, AgentStatus } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { ImApi } from '@deepseek-ai/dsh-im'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { WorkerRecord, WorkerStore } from './store.ts'

/** Escape one attribute value placed inside the `<im-chat>` header. */
export function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/** A finished turn captured from the Worker Session log. */
interface FinishedTurn {
  endSeq: string
  reasonKind: string
  errorCode?: string
  output?: string
  lastTool?: string
}

interface WorkerActivityState {
  active: boolean
  currentOutput: string | undefined
  currentTool: string | undefined
  lastTurn: FinishedTurn | undefined
}

function textOfAssistant(content: readonly ContentBlock[]): string | undefined {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text' && block.text.length > 0) parts.push(block.text)
  }
  return parts.length > 0 ? parts.join('\n') : undefined
}

function describeOutcome(turn: FinishedTurn): string {
  switch (turn.reasonKind) {
    case 'completed':
      return 'finished'
    case 'aborted':
      return 'was stopped before finishing'
    case 'max-tokens':
      return 'ran out of room before finishing'
    case 'error':
      return `failed before finishing${turn.errorCode === undefined ? '' : ` (${turn.errorCode})`}`
    case 'blocked':
      return 'was blocked before finishing'
    case 'refusal':
      return 'declined the task'
    case 'interrupted':
      return 'was interrupted before finishing'
    default:
      return `ended abnormally (${turn.reasonKind}) before finishing`
  }
}

function workerLabel(record: WorkerRecord): string {
  return record.title === undefined
    ? record.sessionId
    : `${record.title} (${record.sessionId})`
}

/** Build the model-visible completion notice for one settled Worker activity. */
export function completionNoticeText(
  record: WorkerRecord,
  turn: FinishedTurn,
): string {
  const lines = [
    `<im-chat key="${escapeAttribute(record.chatKey)}" />`,
    `Worker ${workerLabel(record)} ${describeOutcome(turn)}.`,
  ]
  if (turn.lastTool === 'worker_report') {
    lines.push(
      'It sent a report just before finishing, so its closing message is omitted.',
    )
  } else if (turn.output !== undefined) {
    lines.push('Its closing message:', turn.output)
  } else {
    lines.push('It left no closing message.')
  }
  return lines.join('\n')
}

/** Observe live Worker activity and deliver one completion notice per settled activity to its Router. */
export class WorkerNotifier {
  private readonly states = new Map<SessionId, WorkerActivityState>()
  private readonly settling = new Set<SessionId>()

  constructor(
    private readonly store: WorkerStore,
    private readonly im: Pick<ImApi, 'sessions' | 'history'>,
    private readonly agents: Pick<AgentRegistry, 'get'>,
    private readonly logger: Pick<Context['logger'], 'info' | 'warn'>,
  ) {}

  /** Fold one Worker Session event into its pending activity. */
  onSessionEvent(sessionId: SessionId, event: SessionEvent): void {
    if (!this.store.has(sessionId)) return
    const state = this.stateOf(sessionId)
    switch (event.type) {
      case 'turn/start':
        state.currentOutput = undefined
        state.currentTool = undefined
        break
      case 'tool/call':
        state.currentTool = event.data.name
        break
      case 'assistant/message': {
        const text = textOfAssistant(event.data.message.content)
        if (text !== undefined) state.currentOutput = text
        break
      }
      case 'turn/end': {
        const reason = event.data.reason
        const errorCode =
          reason.kind === 'error' ? reason.error.code : undefined
        state.lastTurn = {
          endSeq: String(event.seq),
          reasonKind: reason.kind,
          ...(errorCode === undefined ? {} : { errorCode }),
          ...(state.currentOutput === undefined
            ? {}
            : { output: state.currentOutput }),
          ...(state.currentTool === undefined
            ? {}
            : { lastTool: state.currentTool }),
        }
        state.currentOutput = undefined
        state.currentTool = undefined
        state.active = true
        const live = this.agents.get(sessionId)
        if (live !== undefined) void this.settle(live)
        break
      }
      default:
        break
    }
  }

  /** Handle one Agent lifecycle transition for a mapped Worker. */
  onAgentStatus(agent: Agent, status: AgentStatus): void {
    if (!this.store.has(agent.id)) return
    const state = this.stateOf(agent.id)
    if (status === 'running') {
      state.active = true
      return
    }
    if (state.active) void this.settle(agent)
  }

  /** Forget the activity state of a disposed Worker Agent. */
  onAgentDisposed(agent: Agent): void {
    this.states.delete(agent.id)
  }

  private stateOf(sessionId: SessionId): WorkerActivityState {
    let state = this.states.get(sessionId)
    if (state === undefined) {
      state = {
        active: false,
        currentOutput: undefined,
        currentTool: undefined,
        lastTurn: undefined,
      }
      this.states.set(sessionId, state)
    }
    return state
  }

  private async settle(agent: Agent): Promise<void> {
    const sessionId = agent.id
    if (this.settling.has(sessionId)) return
    const initial = this.states.get(sessionId)
    if (initial?.active !== true) return
    this.settling.add(sessionId)
    try {
      await agent.whenIdle()
      if (this.agents.get(sessionId) !== agent) return
      if (agent.status === 'running') return
      if (agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0)
        return
      const state = this.states.get(sessionId)
      if (state?.active !== true) return
      const record = this.store.get(sessionId)
      if (record === undefined) return
      const turn = state.lastTurn
      state.active = false
      if (turn === undefined) return
      await this.deliver(record, turn)
    } catch (error: unknown) {
      this.logger.warn(
        'superagent-lite: completion notice failed for worker %s: %s',
        sessionId,
        String(error),
      )
    } finally {
      this.settling.delete(sessionId)
    }
  }

  private async deliver(
    record: WorkerRecord,
    turn: FinishedTurn,
  ): Promise<void> {
    const router = this.im.sessions.get(record.routerKey)
    if (router === undefined) {
      this.logger.warn(
        'superagent-lite: router %s is unavailable; completion notice for worker %s skipped',
        record.routerKey,
        record.sessionId,
      )
      return
    }
    const trigger =
      record.triggerKey === undefined
        ? undefined
        : this.im.history.get(record.triggerKey)
    const content: ContentBlock[] = [
      { type: 'text', text: completionNoticeText(record, turn) },
    ]
    try {
      await this.im.sessions.deliver(record.routerKey, {
        id: `worker-done:${record.sessionId}:${turn.endSeq}`,
        mode: 'followup',
        content,
        ...(trigger === undefined ? {} : { trigger }),
      })
    } catch (error: unknown) {
      this.logger.warn(
        'superagent-lite: completion notice delivery failed for worker %s: %s',
        record.sessionId,
        String(error),
      )
    }
  }
}
