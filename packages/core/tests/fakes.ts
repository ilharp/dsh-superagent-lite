import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentRegistry } from '@deepseek-ai/dsh-agent'
import type {
  SessionController, SessionCreateRequest, SessionCreateValue, SessionListRequest, SessionListValue,
  SessionPromptRequest, SessionPromptValue, SessionRenameRequest, SessionRenameValue, SessionSummary,
  SessionCancelRequest, SessionCancelValue,
} from '@deepseek-ai/dsh-api-session-controller'
import type { ImApi, ImChatKey, ImDelivery, ImMessage, ImMessageKey, ImSessionRecord } from '@deepseek-ai/dsh-im'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Workspace, WorkspaceId, WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { WorkerRecord, WorkerStore } from '../src/store.ts'
import type { WorkerNotifierDeps } from '../src/notices.ts'

export const sid = (value: string): SessionId => brandString<SessionId>(value)
export const wid = (value: string): WorkspaceId => brandString<WorkspaceId>(value)
export const chatKey = (value: string): ImChatKey => brandString<ImChatKey>(value)
export const messageKey = (value: string): ImMessageKey => brandString<ImMessageKey>(value)

export function workspace(path: string, title = path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path, id = wid(randomUUID())): Workspace {
  return {
    id,
    path,
    title,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    sessionIds: [] as SessionId[],
    getSessionHeaders: () => [],
    setTitle: async () => {},
    attachSession: async () => {},
    insertSessionBefore: async () => {},
    detachSession: async () => {},
    status: async () => 'ok',
  }
}

export class FakeRegistry {
  items: Workspace[] = []
  archivedSessionIds: SessionId[] = []
  get(id: WorkspaceId): Workspace | undefined {
    return this.items.find(item => item.id === id)
  }
  list(): Workspace[] {
    return [...this.items]
  }
  async create(path: string, title?: string): Promise<Workspace> {
    const existing = this.items.find(item => item.path === path)
    if (existing !== undefined) return existing
    const created = workspace(path, title)
    this.items.push(created)
    return created
  }
  asRegistry(): Pick<WorkspaceRegistry, 'list' | 'get' | 'create' | 'archivedSessionIds'> {
    return this as unknown as Pick<WorkspaceRegistry, 'list' | 'get' | 'create' | 'archivedSessionIds'>
  }
}

export class FakeSessions {
  nextId = 0
  createRequests: SessionCreateRequest[] = []
  renameRequests: SessionRenameRequest[] = []
  promptRequests: SessionPromptRequest[] = []
  cancelRequests: SessionCancelRequest[] = []
  summaries: SessionSummary[] = []
  createError: Error | undefined
  promptError: Error | undefined
  cancelError: Error | undefined
  async create(request: SessionCreateRequest): Promise<SessionCreateValue> {
    this.createRequests.push(request)
    if (this.createError !== undefined) throw this.createError
    this.nextId += 1
    return { sessionId: sid(`worker-${this.nextId}`) }
  }
  async rename(request: SessionRenameRequest): Promise<SessionRenameValue> {
    this.renameRequests.push(request)
    return { title: request.title, seq: 1 as never }
  }
  async prompt(request: SessionPromptRequest, _signal: AbortSignal): Promise<SessionPromptValue> {
    this.promptRequests.push(request)
    if (this.promptError !== undefined) throw this.promptError
    return { accepted: true }
  }
  cancel(request: SessionCancelRequest): SessionCancelValue {
    this.cancelRequests.push(request)
    if (this.cancelError !== undefined) throw this.cancelError
    return { accepted: true }
  }
  async list(_request: SessionListRequest, _signal: AbortSignal): Promise<SessionListValue> {
    return { items: this.summaries }
  }
  asSessions(): Pick<SessionController, 'create' | 'rename' | 'prompt' | 'cancel' | 'list'> {
    return this as unknown as Pick<SessionController, 'create' | 'rename' | 'prompt' | 'cancel' | 'list'>
  }
}

export function summary(id: SessionId, options: Partial<SessionSummary> = {}): SessionSummary {
  return {
    agentAvailable: false,
    sessionId: id,
    updatedAt: 1000,
    running: false,
    blank: false,
    ...options,
  }
}

export class FakeIm {
  recordsByKey = new Map<string, ImSessionRecord>()
  recordsBySession = new Map<SessionId, ImSessionRecord>()
  triggers = new Map<SessionId, ImMessage>()
  messages = new Map<string, ImMessage>()
  deliveries: { target: string; delivery: ImDelivery }[] = []
  deliverError: Error | undefined
  sessions = {
    of: (sessionId: SessionId) => this.recordsBySession.get(sessionId),
    trigger: (sessionId: SessionId) => this.triggers.get(sessionId),
    get: (target: string) => this.recordsByKey.get(target) ?? this.recordsBySession.get(sid(target)),
    deliver: async (target: string, delivery: ImDelivery) => {
      if (this.deliverError !== undefined) throw this.deliverError
      this.deliveries.push({ target, delivery })
    },
  }
  history = {
    get: (key: ImMessageKey) => this.messages.get(key),
  }
  addRouter(key: string, sessionId: SessionId, options: { owner?: string; chat?: ImChatKey } = {}): ImSessionRecord {
    const record: ImSessionRecord = {
      key,
      owner: options.owner ?? 'dispatcher',
      sessionId,
      generation: 0,
      createdAt: 0,
      lastActiveAt: 0,
      composition: {
        agentPreset: 'router',
        cwd: process.cwd(),
        provider: 'test',
        model: 'test',
      },
      ...(options.chat === undefined ? {} : { chat: options.chat }),
    }
    this.recordsByKey.set(key, record)
    this.recordsBySession.set(sessionId, record)
    return record
  }
  setTrigger(sessionId: SessionId, message: ImMessage): void {
    this.triggers.set(sessionId, message)
  }
  addMessage(message: ImMessage): void {
    this.messages.set(message.key, message)
  }
  asIm(): Pick<ImApi, 'sessions' | 'history'> {
    return this as unknown as Pick<ImApi, 'sessions' | 'history'>
  }
}

export function fakeMessage(options: { key?: string; chat?: ImChatKey; text?: string } = {}): ImMessage {
  const key = options.key ?? 'lark:app|om_1'
  const chat = options.chat ?? chatKey('lark:app|oc_1')
  return {
    key: messageKey(key),
    seq: 1,
    chat: {
      key: chat,
      bot: 'lark:app',
      ref: { id: 'oc_1', type: 'group' },
      source: 'team',
    },
    sender: { id: 'user-1', name: 'User', self: false },
    content: { type: 'message', children: [] },
    text: options.text ?? 'hello',
    mentions: [],
    addressed: true,
    time: 1,
    via: 'platform',
  } as unknown as ImMessage
}

export function fakeAgent(id: SessionId, status: 'idle' | 'running' = 'idle'): Agent & {
  status: 'idle' | 'running'
  inbox: { nextTurn: unknown[]; nextStep: unknown[] }
} {
  return {
    id,
    status,
    session: { id },
    inbox: { nextTurn: [], nextStep: [] },
    whenIdle: async () => {},
    cancel: () => {},
    send: () => {},
    followup: () => {},
    steer: () => {},
    inject: () => {},
  } as unknown as Agent & {
    status: 'idle' | 'running'
    inbox: { nextTurn: unknown[]; nextStep: unknown[] }
  }
}

export class FakeAgents {
  agents = new Map<SessionId, Agent>()
  get(id: SessionId): Agent | undefined {
    return this.agents.get(id)
  }
  set(agent: Agent): void {
    this.agents.set(agent.id, agent)
  }
  asAgents(): Pick<AgentRegistry, 'get'> {
    return this as unknown as Pick<AgentRegistry, 'get'>
  }
}

export function makeMemoryStorage(): { storage: Pick<Context['storageDomain'], 'open'>; records: Map<string, WorkerRecord> } {
  const records = new Map<string, WorkerRecord>()
  const table = {
    get: (key: SessionId) => records.get(key),
    entries: () => records.entries(),
    keys: () => records.keys(),
    get size() { return records.size },
    put: async (key: SessionId, value: WorkerRecord) => { records.set(key, value) },
    delete: async (key: SessionId) => records.delete(key),
    deleteMany: async (keys: readonly SessionId[]) => {
      let count = 0
      for (const key of keys) if (records.delete(key)) count += 1
      return count
    },
    update: async (key: SessionId, fn: (current: WorkerRecord) => WorkerRecord) => {
      const current = records.get(key)
      if (current === undefined) throw new Error('missing-key')
      const next = fn(current)
      records.set(key, next)
      return next
    },
  }
  const domain = {
    name: 'superagent_lite',
    table: (name: string) => {
      if (name !== 'workers') throw new Error(`unexpected table ${name}`)
      return table
    },
    close: async () => {},
  }
  const storage = {
    open: async () => domain,
  }
  return {
    storage: storage as unknown as Pick<Context['storageDomain'], 'open'>,
    records,
  }
}

export function fakeLogger(): Pick<Context['logger'], 'info' | 'warn' | 'error'> {
  return {
    info: () => {},
    warn: () => {},
    error: () => {},
  } as unknown as Pick<Context['logger'], 'info' | 'warn' | 'error'>
}

export function notifierDeps(store: WorkerStore, im: FakeIm, agents: FakeAgents): WorkerNotifierDeps {
  return {
    store,
    im: im.asIm(),
    agents: agents.asAgents(),
    logger: fakeLogger(),
  }
}
