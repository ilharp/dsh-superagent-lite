import { basename } from 'node:path'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentStatus } from '@deepseek-ai/dsh-agent'
import type {
  SessionRequestId,
  SessionSummary,
} from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  ImChatKey,
  ImMessageKey,
  ImSessionRecord,
} from '@deepseek-ai/dsh-im'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { Config } from './config.ts'
import { registerClientApi } from './client-api.ts'
import { SuperagentError } from './errors.ts'
import { escapeAttribute, WorkerNotifier } from './notices.ts'
import type { ImSessionListEntry, ImSessionListResponse } from './protocol.ts'
import type { WorkerStore, WorkerRecord } from './store.ts'
import { registerPrompts } from './prompts.ts'
import { applyTools } from './tools.ts'
import { WorkspaceManager } from './workspace.ts'

/** Maximum number of characters accepted in one `worker_report` call. */
export const MAX_REPORT_CHARS = 8000
/** Maximum number of Workers returned by one `worker_list` call. */
export const WORKER_LIST_LIMIT = 50

export interface WorkspaceView {
  id: string
  title: string
  path: string
  status: 'ok' | 'missing-dir'
  sessionCount: number
  activeWorkerCount: number
  lastActiveAt?: number
}

export interface WorkerStartInput {
  workspace: string
  prompt: string
  title?: string
  chat?: string
}

export interface WorkerStartResult {
  session_id: string
  title?: string
  workspace: { id: string; title: string; path: string }
  created_workspace: boolean
}

export interface WorkerListInput {
  workspace?: string
}

export interface WorkerListEntry {
  session_id: string
  title?: string
  workspace: { id: string; title: string; path: string }
  status: 'running' | 'idle' | 'unknown'
  latestReport?: string
  latestReportAt?: number
  createdAt: number
  updatedAt: number
}

export interface WorkerSendInput {
  session_id: string
  prompt: string
  mode?: 'queue' | 'steer'
}

export interface WorkerCancelInput {
  session_id: string
}

export interface WorkerReportInput {
  text: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sessionIdOf(value: string): SessionId {
  return brandString<SessionId>(value)
}

/** Worker mapping, role checks, Workspace resolution, and report/notice orchestration. */
declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Superagent Lite Worker orchestration service. */
    superagentLite: SuperagentService
  }
}

export class SuperagentService extends Service {
  static inject = [
    'im',
    'workspaceRegistry',
    'sessionController',
    'superagentStore',
    'agents',
  ]
  static Config = Config

  readonly store: WorkerStore
  readonly workspaces: WorkspaceManager
  readonly notifier: WorkerNotifier
  private readonly home: Context
  private startChain: Promise<void> = Promise.resolve()

  constructor(
    ctx: Context,
    readonly config: Config,
  ) {
    super(ctx, 'superagentLite')
    this.home = ctx
    this.store = ctx.superagentStore
    this.workspaces = new WorkspaceManager(ctx.workspaceRegistry)
    this.notifier = new WorkerNotifier(
      this.store,
      ctx.im,
      ctx.agents,
      ctx.logger,
    )
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.home
    ctx.on('session/event', (session, event) => {
      this.onSessionEvent(session.id, event)
    })
    ctx.on('agent/status', ({ agent, status }) => {
      this.onAgentStatus(agent, status)
    })
    ctx.on('agent/disposed', ({ agent }) => {
      this.onAgentDisposed(agent)
    })
    registerClientApi(ctx, () => this.listImSessions())
    ctx.inject(['tools'], (scoped) => {
      applyTools(scoped, this, ctx.im)
    })
    ctx.inject(['systemPrompt'], (scoped) => {
      registerPrompts(scoped, {
        isRouter: (sessionId) => this.isRouter(sessionId),
        isWorker: (sessionId) => this.isWorker(sessionId),
      })
    })
  }

  /** Whether one session id belongs to an official dispatcher Router. */
  isRouter(sessionId: SessionId): boolean {
    return this.home.im.sessions.of(sessionId)?.owner === 'dispatcher'
  }

  /** Whether one session id is a mapped Worker of this plugin. */
  isWorker(sessionId: SessionId): boolean {
    return this.store.has(sessionId)
  }

  /** List every session hosted by `dsh-im`, newest activity first. */
  listImSessions(): ImSessionListResponse {
    const sessions: ImSessionListEntry[] = this.home.im.sessions
      .list()
      .map((record) => ({
        sessionId: record.sessionId,
        key: record.key,
        owner: record.owner,
        isRouter: record.owner === 'dispatcher',
        generation: record.generation,
        createdAt: record.createdAt,
        lastActiveAt: record.lastActiveAt,
      }))
    sessions.sort(
      (left, right) =>
        right.lastActiveAt - left.lastActiveAt ||
        left.key.localeCompare(right.key),
    )
    return { sessions }
  }

  /** Forward a Worker Session event to the completion-notice observer. */
  onSessionEvent(sessionId: SessionId, event: SessionEvent): void {
    this.notifier.onSessionEvent(sessionId, event)
  }

  /** Forward a Worker Agent status transition to the completion-notice observer. */
  onAgentStatus(agent: Agent, status: AgentStatus): void {
    this.notifier.onAgentStatus(agent, status)
  }

  /** Forward Worker Agent disposal to the completion-notice observer. */
  onAgentDisposed(agent: Agent): void {
    this.notifier.onAgentDisposed(agent)
  }

  /** List Workspace views for the Router. */
  async workspaceList(
    signal: AbortSignal,
  ): Promise<{ workspaces: WorkspaceView[] }> {
    const summaries = await this.summaries(signal)
    const workers = this.store.all()
    const runningByWorkspace = new Map<WorkspaceId, number>()
    for (const worker of workers) {
      if (this.workerStatus(worker, summaries) !== 'running') continue
      runningByWorkspace.set(
        worker.workspaceId,
        (runningByWorkspace.get(worker.workspaceId) ?? 0) + 1,
      )
    }
    const views = await Promise.all(
      this.workspaces.list().map(async (workspace): Promise<WorkspaceView> => {
        let lastActiveAt: number | undefined
        for (const sessionId of workspace.sessionIds) {
          const summary = summaries.get(sessionId)
          if (
            summary !== undefined &&
            (lastActiveAt === undefined || summary.updatedAt > lastActiveAt)
          ) {
            lastActiveAt = summary.updatedAt
          }
        }
        return {
          id: workspace.id,
          title: workspace.title,
          path: workspace.path,
          status: await workspace.status(),
          sessionCount: workspace.sessionIds.length,
          activeWorkerCount: runningByWorkspace.get(workspace.id) ?? 0,
          ...(lastActiveAt === undefined ? {} : { lastActiveAt }),
        }
      }),
    )
    views.sort((left, right) => {
      const leftTime = left.lastActiveAt ?? Number.NEGATIVE_INFINITY
      const rightTime = right.lastActiveAt ?? Number.NEGATIVE_INFINITY
      if (leftTime !== rightTime) return rightTime - leftTime
      return left.title < right.title ? -1 : left.title > right.title ? 1 : 0
    })
    return { workspaces: views }
  }

  /** Create a Worker Session, store its mapping, and deliver the first prompt. */
  async startWorker(
    input: WorkerStartInput,
    router: ImSessionRecord,
    callId: string,
    signal: AbortSignal,
  ): Promise<WorkerStartResult> {
    const prompt = input.prompt
    if (prompt.trim() === '') {
      throw new SuperagentError(
        'invalid_input',
        'worker_start requires a non-empty prompt.',
      )
    }
    const trigger = this.home.im.sessions.trigger(router.sessionId)
    const explicitChat = input.chat?.trim() ?? ''
    const chatKey =
      explicitChat !== ''
        ? brandString<ImChatKey>(explicitChat)
        : trigger?.chat.key
    if (chatKey === undefined) {
      throw new SuperagentError(
        'chat_unavailable',
        'worker_start could not determine the current IM chat. Pass chat explicitly from the <im-chat key="..."> header, or call worker_start from a turn started by an IM message.',
      )
    }
    const triggerKey: ImMessageKey | undefined = trigger?.key
    return await this.enqueueStart(
      async () =>
        await this.startWorkerSerial({
          input,
          prompt,
          router,
          chatKey,
          ...(triggerKey === undefined ? {} : { triggerKey }),
          callId,
          signal,
        }),
    )
  }

  private async startWorkerSerial(args: {
    input: WorkerStartInput
    prompt: string
    router: ImSessionRecord
    chatKey: ImChatKey
    triggerKey?: ImMessageKey
    callId: string
    signal: AbortSignal
  }): Promise<WorkerStartResult> {
    const { input, prompt, router, chatKey, triggerKey, callId, signal } = args
    const running = this.countRunningWorkers()
    if (running >= this.config.maxWorkers) {
      throw new SuperagentError(
        'worker_limit',
        `running Workers (${running}) reached maxWorkers (${this.config.maxWorkers}). Wait for a Worker to finish before starting another.`,
      )
    }
    const resolved = await this.workspaces.resolve(input.workspace, {
      create: true,
    })
    let sessionId: SessionId
    try {
      const created = await this.home.sessionController.create({
        workspaceId: resolved.workspace.id,
        agentPreset: this.config.workerAgentPreset,
      })
      sessionId = created.sessionId
    } catch (error) {
      throw new SuperagentError(
        'session_create_failed',
        `failed to create a Worker Session in workspace ${resolved.workspace.path}: ${errorMessage(error)}`,
        { cause: error },
      )
    }
    let title: string | undefined
    const requestedTitle = input.title?.trim()
    if (requestedTitle !== undefined && requestedTitle !== '') {
      try {
        await this.home.sessionController.rename({
          sessionId,
          title: requestedTitle,
        })
        title = requestedTitle
      } catch (error) {
        this.home.logger.warn(
          'superagent-lite: could not rename Worker Session %s: %s',
          sessionId,
          errorMessage(error),
        )
      }
    }
    const now = this.now()
    const record: WorkerRecord = {
      sessionId,
      routerKey: router.key,
      chatKey,
      ...(triggerKey === undefined ? {} : { triggerKey }),
      workspaceId: resolved.workspace.id,
      workspacePath: resolved.workspace.path,
      ...(title === undefined ? {} : { title }),
      createdAt: now,
      updatedAt: now,
    }
    try {
      await this.store.put(record)
    } catch (error) {
      throw new SuperagentError(
        'session_create_failed',
        `Worker Session ${sessionId} was created but its mapping could not be stored: ${errorMessage(error)}`,
        { cause: error },
      )
    }
    try {
      await this.home.sessionController.prompt(
        {
          sessionId,
          requestId: brandString<SessionRequestId>(
            `worker-start:${sessionId}:${callId}`,
          ),
          mode: 'queue',
          content: [{ type: 'text', text: prompt }],
        },
        signal,
      )
    } catch (error) {
      throw new SuperagentError(
        'prompt_failed',
        `worker_start created session_id=${sessionId} but the first prompt failed: ${errorMessage(error)}. Retry with worker_send({ session_id: "${sessionId}", prompt }) instead of starting another Worker.`,
        { cause: error },
      )
    }
    try {
      const promptedAt = this.now()
      await this.store.update(sessionId, (record) => ({
        ...record,
        promptedAt: record.promptedAt ?? promptedAt,
        updatedAt: promptedAt,
      }))
    } catch (error) {
      this.home.logger.warn(
        'superagent-lite: could not record promptedAt for Worker Session %s: %s',
        sessionId,
        errorMessage(error),
      )
    }
    return {
      session_id: sessionId,
      ...(title === undefined ? {} : { title }),
      workspace: {
        id: resolved.workspace.id,
        title: resolved.workspace.title,
        path: resolved.workspace.path,
      },
      created_workspace: resolved.created,
    }
  }

  /** List Workers created by one Router, optionally filtered by a resolved Workspace. */
  async listWorkers(
    input: WorkerListInput,
    router: ImSessionRecord,
    signal: AbortSignal,
  ): Promise<{ workers: WorkerListEntry[] }> {
    let workspaceId: WorkspaceId | undefined
    if (input.workspace !== undefined) {
      const resolved = await this.workspaces.resolve(input.workspace, {
        create: false,
      })
      workspaceId = resolved.workspace.id
    }
    const summaries = await this.summaries(signal)
    const records = this.store
      .all()
      .filter(
        (record) =>
          record.routerKey === router.key &&
          (workspaceId === undefined || record.workspaceId === workspaceId),
      )
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, WORKER_LIST_LIMIT)
    return {
      workers: records.map((record) => ({
        session_id: record.sessionId,
        ...(record.title === undefined ? {} : { title: record.title }),
        workspace: this.workspaceSummary(record),
        status: this.workerStatus(record, summaries),
        ...(record.latestReport === undefined
          ? {}
          : { latestReport: record.latestReport }),
        ...(record.latestReportAt === undefined
          ? {}
          : { latestReportAt: record.latestReportAt }),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      })),
    }
  }

  /** Deliver one additional prompt to a Worker owned by the calling Router, queued for its next turn or steered into its running one. */
  async sendWorker(
    input: WorkerSendInput,
    router: ImSessionRecord,
    callId: string,
    signal: AbortSignal,
  ): Promise<{ accepted: true }> {
    if (input.prompt.trim() === '') {
      throw new SuperagentError(
        'invalid_input',
        'worker_send requires a non-empty prompt.',
      )
    }
    const record = this.ownedWorker(router, sessionIdOf(input.session_id))
    const mode = input.mode ?? 'queue'
    try {
      await this.home.sessionController.prompt(
        {
          sessionId: record.sessionId,
          requestId: brandString<SessionRequestId>(
            `worker-send:${record.sessionId}:${callId}`,
          ),
          mode,
          content: [{ type: 'text', text: input.prompt }],
        },
        signal,
      )
    } catch (error) {
      throw new SuperagentError(
        'prompt_failed',
        `failed to send a prompt to worker ${record.sessionId}: ${errorMessage(error)}`,
        { cause: error },
      )
    }
    try {
      const now = this.now()
      await this.store.update(record.sessionId, (current) => ({
        ...current,
        promptedAt: current.promptedAt ?? now,
        updatedAt: now,
      }))
    } catch (error) {
      this.home.logger.warn(
        'superagent-lite: could not update Worker mapping %s after worker_send: %s',
        record.sessionId,
        errorMessage(error),
      )
    }
    return { accepted: true }
  }

  /** Cancel the running turn of a Worker owned by the calling Router; idle or cold Workers are a no-op. */
  async cancelWorker(
    input: WorkerCancelInput,
    router: ImSessionRecord,
  ): Promise<{ accepted: true }> {
    const record = this.ownedWorker(router, sessionIdOf(input.session_id))
    if (this.home.agents.get(record.sessionId) !== undefined) {
      try {
        this.home.sessionController.cancel({ sessionId: record.sessionId })
      } catch (error) {
        throw new SuperagentError(
          'cancel_failed',
          `failed to cancel worker ${record.sessionId}: ${errorMessage(error)}`,
          { cause: error },
        )
      }
    }
    return { accepted: true }
  }

  /** Deliver one Worker report to the Router that created that Worker. */
  async reportWorker(
    worker: WorkerRecord,
    input: WorkerReportInput,
    callId: string,
  ): Promise<{ delivered: true }> {
    const text = input.text
    if (text.trim() === '') {
      throw new SuperagentError(
        'invalid_input',
        'worker_report.text must not be empty.',
      )
    }
    if (text.length > MAX_REPORT_CHARS) {
      throw new SuperagentError(
        'report_too_long',
        `worker_report.text has ${text.length} characters; the limit is ${MAX_REPORT_CHARS}. Write the full content to a file in the Workspace and include its absolute path in a shorter report.`,
      )
    }
    const router = this.home.im.sessions.get(worker.routerKey)
    if (router === undefined) {
      throw new SuperagentError(
        'router_unavailable',
        `the Router for this Worker (${worker.routerKey}) is not hosted right now; try again later.`,
      )
    }
    const trigger =
      worker.triggerKey === undefined
        ? undefined
        : this.home.im.history.get(worker.triggerKey)
    const content: ContentBlock[] = [
      {
        type: 'text',
        text:
          `<im-chat key="${escapeAttribute(worker.chatKey)}" />\n` +
          `Worker ${worker.title === undefined ? worker.sessionId : `${worker.title} (${worker.sessionId})`} reported:\n${text}`,
      },
    ]
    try {
      await this.home.im.sessions.deliver(worker.routerKey, {
        id: `worker-report:${worker.sessionId}:${callId}`,
        mode: 'followup',
        content,
        ...(trigger === undefined ? {} : { trigger }),
      })
    } catch (error) {
      throw new SuperagentError(
        'report_delivery_failed',
        `failed to deliver the report from worker ${worker.sessionId}: ${errorMessage(error)}`,
        { cause: error },
      )
    }
    try {
      const now = this.now()
      await this.store.update(worker.sessionId, (record) => ({
        ...record,
        latestReport: text,
        latestReportAt: now,
        updatedAt: now,
      }))
    } catch (error) {
      this.home.logger.warn(
        'superagent-lite: could not record latestReport for Worker %s: %s',
        worker.sessionId,
        errorMessage(error),
      )
    }
    return { delivered: true }
  }

  private ownedWorker(
    router: ImSessionRecord,
    sessionId: SessionId,
  ): WorkerRecord {
    const record = this.store.get(sessionId)
    if (record === undefined) {
      throw new SuperagentError(
        'worker_not_found',
        `worker ${sessionId} is not in this Router\'s Worker list. Call worker_list to find a Worker session id.`,
      )
    }
    if (record.routerKey !== router.key) {
      throw new SuperagentError(
        'worker_not_owned',
        `worker ${sessionId} belongs to another Router.`,
      )
    }
    return record
  }

  private countRunningWorkers(): number {
    return this.store
      .all()
      .filter(
        (record) =>
          this.home.agents.get(record.sessionId)?.status === 'running',
      ).length
  }

  private workspaceSummary(record: WorkerRecord): {
    id: string
    title: string
    path: string
  } {
    const workspace = this.home.workspaceRegistry.get(record.workspaceId)
    if (workspace !== undefined) {
      return { id: workspace.id, title: workspace.title, path: workspace.path }
    }
    return {
      id: record.workspaceId,
      title: basename(record.workspacePath) || record.workspacePath,
      path: record.workspacePath,
    }
  }

  private workerStatus(
    record: WorkerRecord,
    summaries: Map<SessionId, SessionSummary>,
  ): 'running' | 'idle' | 'unknown' {
    if (
      this.home.workspaceRegistry.archivedSessionIds.includes(record.sessionId)
    )
      return 'unknown'
    const live = this.home.agents.get(record.sessionId)
    const summary = summaries.get(record.sessionId)
    if (summary?.running === true || live?.status === 'running')
      return 'running'
    if (summary?.agentAvailable === true || live !== undefined) return 'idle'
    return 'unknown'
  }

  private async summaries(
    signal: AbortSignal,
  ): Promise<Map<SessionId, SessionSummary>> {
    try {
      const value = await this.home.sessionController.list({}, signal)
      return new Map(value.items.map((item) => [item.sessionId, item]))
    } catch (error) {
      this.home.logger.warn(
        'superagent-lite: could not read Session summaries: %s',
        errorMessage(error),
      )
      return new Map()
    }
  }

  private enqueueStart<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.startChain.then(operation, operation)
    this.startChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private now(): number {
    return Date.now()
  }
}
