import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { Workspace } from '@deepseek-ai/dsh-workspace'
import { requireRouterCall, requireWorkerCall } from '../src/roles.ts'
import type { WorkerRecord } from '../src/store.ts'
import * as Plugin from '../src/index.ts'
import { MAX_REPORT_CHARS } from '../src/workers.ts'
import type { SuperagentService } from '../src/workers.ts'
import {
  chatKey,
  FakeAgents,
  FakeIm,
  FakeRegistry,
  FakeSessions,
  fakeAgent,
  fakeMessage,
  makeMemoryStorage,
  sid,
  summary,
  wid,
  workspace,
} from './fakes.ts'
import type { Config } from '../src/config.ts'

const temps: string[] = []
const roots: Context[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sal-workers-'))
  temps.push(dir)
  return dir
}

afterEach(async () => {
  for (const ctx of roots.splice(0)) await ctx.fiber.dispose()
  while (temps.length > 0) {
    const dir = temps.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

async function setup(options: { config?: Config } = {}) {
  const ctx = new Context()
  roots.push(ctx)
  const im = new FakeIm()
  const registry = new FakeRegistry()
  const sessions = new FakeSessions()
  const agents = new FakeAgents()
  const memory = makeMemoryStorage()
  const config = options.config ?? {
    workerAgentPreset: 'standard',
    maxWorkers: 3,
  }
  ctx.provide('im', im.asIm() as never)
  ctx.provide('workspaceRegistry', registry.asRegistry() as never)
  ctx.provide('sessionController', sessions.asSessions() as never)
  ctx.provide('agents', agents.asAgents() as never)
  ctx.provide('storageDomain', memory.storage as never)
  const fiber = ctx.plugin(Plugin, config)
  await fiber.await()
  let service: SuperagentService | undefined
  for (let waited = 0; waited < 2000; waited += 10) {
    service = ctx.get('superagentLite') as SuperagentService | undefined
    if (service !== undefined && service.store.isOpen) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  if (!service?.store.isOpen)
    throw new Error('SuperagentService did not open its store')
  const routerSession = sid('router-1')
  const routerKey = 'im:dispatcher:lark'
  const router = im.addRouter(routerKey, routerSession)
  const defaultTrigger = fakeMessage()
  im.setTrigger(routerSession, defaultTrigger)
  im.addMessage(defaultTrigger)
  return {
    service,
    im,
    registry,
    sessions,
    agents,
    memory,
    router,
    routerKey,
    routerSession,
    config,
  }
}

function addWorkspace(
  registry: FakeRegistry,
  path: string,
  title?: string,
  id = wid('ws-1'),
): Workspace {
  const ws = workspace(path, title, id)
  registry.items.push(ws)
  return ws
}

function signal(): AbortSignal {
  return new AbortController().signal
}

function workerRecord(
  overrides: Partial<WorkerRecord> &
    Pick<
      WorkerRecord,
      'sessionId' | 'routerKey' | 'workspaceId' | 'workspacePath'
    >,
): WorkerRecord {
  return {
    chatKey: chatKey('lark:app|oc_1'),
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('SuperagentService worker_start', () => {
  it('creates a Worker in an existing Workspace, renames it, maps it, and sends the first prompt', async () => {
    const {
      service,
      im,
      registry,
      sessions,
      router,
      routerKey,
      routerSession,
    } = await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    const trigger = fakeMessage({ chat: chatKey('lark:app|oc_1') })
    im.setTrigger(routerSession, trigger)
    im.addMessage(trigger)
    const before = Date.now()
    const result = await service.startWorker(
      {
        workspace: ws.id,
        prompt: 'fix the login page',
        title: 'Fix login',
      },
      router,
      'call-1',
      signal(),
    )
    const after = Date.now()
    expect(result).toMatchObject({
      session_id: 'worker-1',
      title: 'Fix login',
      workspace: { id: ws.id, title: 'cc', path: '/work/cc' },
      created_workspace: false,
    })
    expect(sessions.createRequests[0]).toMatchObject({
      workspaceId: ws.id,
      agentPreset: 'standard',
    })
    expect(sessions.renameRequests[0]).toEqual({
      sessionId: sid('worker-1'),
      title: 'Fix login',
    })
    expect(sessions.promptRequests).toHaveLength(1)
    expect(sessions.promptRequests[0]).toMatchObject({
      sessionId: sid('worker-1'),
      mode: 'queue',
      requestId: 'worker-start:worker-1:call-1',
      content: [{ type: 'text', text: 'fix the login page' }],
    })
    expect(service.store.get(sid('worker-1'))).toMatchObject({
      sessionId: sid('worker-1'),
      routerKey,
      chatKey: trigger.chat.key,
      triggerKey: trigger.key,
      workspaceId: ws.id,
      workspacePath: '/work/cc',
      title: 'Fix login',
    })
    const record = service.store.get(sid('worker-1'))!
    expect(record.createdAt).toBeGreaterThanOrEqual(before)
    expect(record.createdAt).toBeLessThanOrEqual(after)
    expect(record.updatedAt).toBeGreaterThanOrEqual(record.createdAt)
    expect(record.promptedAt).toBeGreaterThanOrEqual(record.createdAt)
    expect(record.promptedAt).toBeLessThanOrEqual(after)
  })

  it('uses an explicit chat key while still recording the trigger key', async () => {
    const { service, im, registry, router, routerSession } = await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    const trigger = fakeMessage({ chat: chatKey('lark:app|oc_old') })
    im.setTrigger(routerSession, trigger)
    await service.startWorker(
      {
        workspace: ws.id,
        prompt: 'work',
        chat: 'lark:app|oc_explicit',
      },
      router,
      'call-1',
      signal(),
    )
    const record = service.store.get(sid('worker-1'))
    expect(record?.chatKey).toBe(chatKey('lark:app|oc_explicit'))
    expect(record?.triggerKey).toBe(trigger.key)
  })

  it('rejects when neither chat nor trigger is available', async () => {
    const { service, im, registry, sessions, router, routerSession } =
      await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    // Remove the setup's default trigger to model a turn started without an IM message.
    im.triggers.delete(routerSession)
    await expect(
      service.startWorker(
        { workspace: ws.id, prompt: 'work' },
        router,
        'call-1',
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'chat_unavailable' })
    expect(sessions.createRequests).toHaveLength(0)
  })

  it('creates a missing Workspace directory on demand', async () => {
    const parent = await tempDir()
    const target = join(parent, 'new-app')
    const { service, registry, router } = await setup()
    const result = await service.startWorker(
      { workspace: target, prompt: 'build a readme' },
      router,
      'call-1',
      signal(),
    )
    expect(result.created_workspace).toBe(true)
    expect(result.workspace).toMatchObject({ title: 'new-app', path: target })
    expect(registry.items).toHaveLength(1)
    expect(registry.items[0]?.path).toBe(target)
  })

  it('enforces maxWorkers before resolving a Workspace or creating a Session', async () => {
    const { service, registry, sessions, agents, router, routerKey } =
      await setup({ config: { workerAgentPreset: 'standard', maxWorkers: 1 } })
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    await service.store.put(
      workerRecord({
        sessionId: sid('running-1'),
        routerKey,
        workspaceId: ws.id,
        workspacePath: ws.path,
      }),
    )
    agents.set(fakeAgent(sid('running-1'), 'running'))
    await expect(
      service.startWorker(
        { workspace: join(ws.path, 'unused'), prompt: 'work' },
        router,
        'call-1',
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'worker_limit' })
    expect(sessions.createRequests).toHaveLength(0)
    expect(registry.items).toHaveLength(1)
  })

  it('keeps the Session and mapping after a prompt failure so worker_send can retry', async () => {
    const { service, registry, sessions, router } = await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    sessions.promptError = new Error('delivery disabled')
    await expect(
      service.startWorker(
        { workspace: ws.id, prompt: 'work' },
        router,
        'call-1',
        signal(),
      ),
    ).rejects.toMatchObject({
      code: 'prompt_failed',
      message: expect.stringContaining('session_id=worker-1'),
    })
    expect(service.store.get(sid('worker-1'))).toBeDefined()
    expect(service.store.get(sid('worker-1'))?.promptedAt).toBeUndefined()
    sessions.promptError = undefined
    await expect(
      service.sendWorker(
        { session_id: 'worker-1', prompt: 'retry' },
        router,
        'call-2',
        signal(),
      ),
    ).resolves.toEqual({ accepted: true })
    expect(service.store.get(sid('worker-1'))?.promptedAt).toBeDefined()
  })

  it('does not store a mapping when Session creation fails', async () => {
    const { service, registry, sessions, router } = await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    sessions.createError = new Error('no session')
    await expect(
      service.startWorker(
        { workspace: ws.id, prompt: 'work' },
        router,
        'call-1',
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'session_create_failed' })
    expect(service.store.all()).toHaveLength(0)
    expect(sessions.promptRequests).toHaveLength(0)
  })

  it('rejects blank prompts', async () => {
    const { service, registry, router } = await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    await expect(
      service.startWorker(
        { workspace: ws.id, prompt: '   ' },
        router,
        'call-1',
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })
})

describe('SuperagentService worker_list', () => {
  async function seed() {
    const world = await setup()
    const { service, registry, routerKey, agents } = world
    const w1 = addWorkspace(registry, '/work/one', 'one', wid('ws-1'))
    const w2 = addWorkspace(registry, '/work/two', 'two', wid('ws-2'))
    await service.store.put(
      workerRecord({
        sessionId: sid('w-a'),
        routerKey,
        workspaceId: w1.id,
        workspacePath: w1.path,
        updatedAt: 20,
        createdAt: 1,
        latestReport: 'halfway',
        latestReportAt: 21,
      }),
    )
    await service.store.put(
      workerRecord({
        sessionId: sid('w-b'),
        routerKey,
        workspaceId: w2.id,
        workspacePath: w2.path,
        updatedAt: 30,
        createdAt: 2,
        title: 'B',
      }),
    )
    await service.store.put(
      workerRecord({
        sessionId: sid('w-c'),
        routerKey: 'im:dispatcher:other',
        workspaceId: w1.id,
        workspacePath: w1.path,
        updatedAt: 40,
        createdAt: 3,
      }),
    )
    agents.set(fakeAgent(sid('w-a'), 'running'))
    // w-b is cold, w-c is idle live.
    agents.set(fakeAgent(sid('w-c'), 'idle'))
    return world
  }

  it('lists only the current Router, sorted by updatedAt, with derived status and workspace', async () => {
    const { service, router } = await seed()
    const result = await service.listWorkers({}, router, signal())
    expect(result.workers.map((worker) => worker.session_id)).toEqual([
      'w-b',
      'w-a',
    ])
    expect(result.workers[0]).toMatchObject({
      session_id: 'w-b',
      title: 'B',
      workspace: { id: 'ws-2', title: 'two', path: '/work/two' },
      status: 'unknown',
      createdAt: 2,
      updatedAt: 30,
    })
    expect(result.workers[1]).toMatchObject({
      session_id: 'w-a',
      workspace: { id: 'ws-1', title: 'one', path: '/work/one' },
      status: 'running',
      latestReport: 'halfway',
      latestReportAt: 21,
    })
  })

  it('filters by a resolved Workspace without creating one', async () => {
    const { service, registry, router } = await seed()
    const result = await service.listWorkers(
      { workspace: 'one' },
      router,
      signal(),
    )
    expect(result.workers.map((worker) => worker.session_id)).toEqual(['w-a'])
    const count = registry.items.length
    await expect(
      service.listWorkers({ workspace: 'missing' }, router, signal()),
    ).rejects.toMatchObject({ code: 'workspace_invalid_path' })
    expect(registry.items).toHaveLength(count)
  })

  it('reports idle for a live idle Worker and unknown for an archived one', async () => {
    const { service, registry, agents, router, routerKey } = await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    await service.store.put(
      workerRecord({
        sessionId: sid('w-live'),
        routerKey,
        workspaceId: ws.id,
        workspacePath: ws.path,
        updatedAt: 2,
      }),
    )
    await service.store.put(
      workerRecord({
        sessionId: sid('w-archived'),
        routerKey,
        workspaceId: ws.id,
        workspacePath: ws.path,
        updatedAt: 1,
      }),
    )
    agents.set(fakeAgent(sid('w-live'), 'idle'))
    registry.archivedSessionIds = [sid('w-archived')]
    const result = await service.listWorkers({}, router, signal())
    expect(
      result.workers.map((worker) => [worker.session_id, worker.status]),
    ).toEqual([
      ['w-live', 'idle'],
      ['w-archived', 'unknown'],
    ])
  })

  it('derives status from Session summaries when no Agent is live', async () => {
    const { service, registry, sessions, router, routerKey } = await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    await service.store.put(
      workerRecord({
        sessionId: sid('w-summary'),
        routerKey,
        workspaceId: ws.id,
        workspacePath: ws.path,
        updatedAt: 1,
      }),
    )
    sessions.summaries = [
      summary(sid('w-summary'), { agentAvailable: true, running: true }),
    ]
    const result = await service.listWorkers({}, router, signal())
    expect(result.workers[0]?.status).toBe('running')
  })
})

describe('SuperagentService worker_send and worker_cancel', () => {
  it('validates Router ownership and existence', async () => {
    const { service, im, registry, router } = await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    await service.startWorker(
      { workspace: ws.id, prompt: 'first' },
      router,
      'call-1',
      signal(),
    )
    const other = im.addRouter('im:dispatcher:other', sid('router-2'))
    await expect(
      service.sendWorker(
        { session_id: 'worker-1', prompt: 'more' },
        other,
        'call-2',
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'worker_not_owned' })
    await expect(
      service.cancelWorker({ session_id: 'worker-1' }, other),
    ).rejects.toMatchObject({ code: 'worker_not_owned' })
    await expect(
      service.sendWorker(
        { session_id: 'missing', prompt: 'more' },
        router,
        'call-2',
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'worker_not_found' })
    await expect(
      service.sendWorker(
        { session_id: 'worker-1', prompt: ' ' },
        router,
        'call-2',
        signal(),
      ),
    ).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('queues a prompt and treats cold or idle cancel as an accepted no-op', async () => {
    const { service, registry, sessions, agents, router } = await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    await service.startWorker(
      { workspace: ws.id, prompt: 'first' },
      router,
      'call-1',
      signal(),
    )
    await expect(
      service.sendWorker(
        { session_id: 'worker-1', prompt: 'more' },
        router,
        'call-2',
        signal(),
      ),
    ).resolves.toEqual({ accepted: true })
    expect(sessions.promptRequests.at(-1)).toMatchObject({
      sessionId: sid('worker-1'),
      mode: 'queue',
      requestId: 'worker-send:worker-1:call-2',
      content: [{ type: 'text', text: 'more' }],
    })
    await expect(
      service.cancelWorker({ session_id: 'worker-1' }, router),
    ).resolves.toEqual({ accepted: true })
    expect(sessions.cancelRequests).toHaveLength(0)
    agents.set(fakeAgent(sid('worker-1'), 'running'))
    await expect(
      service.cancelWorker({ session_id: 'worker-1' }, router),
    ).resolves.toEqual({ accepted: true })
    expect(sessions.cancelRequests).toHaveLength(1)
    sessions.cancelError = new Error('cancel refused')
    await expect(
      service.cancelWorker({ session_id: 'worker-1' }, router),
    ).rejects.toMatchObject({ code: 'cancel_failed' })
  })

  it('delivers a prompt in steer mode when requested', async () => {
    const { service, registry, sessions, router } = await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    await service.startWorker(
      { workspace: ws.id, prompt: 'first' },
      router,
      'call-1',
      signal(),
    )
    await expect(
      service.sendWorker(
        { session_id: 'worker-1', prompt: 'change course', mode: 'steer' },
        router,
        'call-2',
        signal(),
      ),
    ).resolves.toEqual({ accepted: true })
    expect(sessions.promptRequests.at(-1)).toMatchObject({
      sessionId: sid('worker-1'),
      mode: 'steer',
      requestId: 'worker-send:worker-1:call-2',
      content: [{ type: 'text', text: 'change course' }],
    })
  })
})

describe('SuperagentService worker_report', () => {
  it('delivers a report to the creating Router with chat header and original trigger', async () => {
    const { service, im, registry, router, routerKey, routerSession } =
      await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    const trigger = fakeMessage({ chat: chatKey('lark:app|oc_1') })
    im.setTrigger(routerSession, trigger)
    im.addMessage(trigger)
    await service.startWorker(
      { workspace: ws.id, prompt: 'first' },
      router,
      'call-1',
      signal(),
    )
    const record = service.store.get(sid('worker-1'))!
    const before = Date.now()
    await expect(
      service.reportWorker(record, { text: 'result ready' }, 'call-9'),
    ).resolves.toEqual({ delivered: true })
    const after = Date.now()
    expect(im.deliveries).toHaveLength(1)
    const delivered = im.deliveries[0]!
    expect(delivered.target).toBe(routerKey)
    expect(delivered.delivery).toMatchObject({
      id: 'worker-report:worker-1:call-9',
      mode: 'followup',
      trigger,
    })
    const text = delivered.delivery.content
    expect(Array.isArray(text)).toBe(true)
    const block = (text as { type: 'text'; text: string }[])[0]!
    expect(block.text).toContain('<im-chat key="lark:app|oc_1" />')
    expect(block.text).toContain('Worker worker-1 reported:')
    expect(block.text).toContain('result ready')
    const updated = service.store.get(sid('worker-1'))!
    expect(updated.latestReport).toBe('result ready')
    expect(updated.latestReportAt).toBeGreaterThanOrEqual(before)
    expect(updated.latestReportAt).toBeLessThanOrEqual(after)
    expect(updated.updatedAt).toBe(updated.latestReportAt)
  })

  it('rejects oversized or empty reports and unavailable Routers', async () => {
    const { service, im, registry, router, routerKey } = await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    await service.startWorker(
      { workspace: ws.id, prompt: 'first' },
      router,
      'call-1',
      signal(),
    )
    const record = service.store.get(sid('worker-1'))!
    await expect(
      service.reportWorker(
        record,
        { text: 'x'.repeat(MAX_REPORT_CHARS + 1) },
        'call-2',
      ),
    ).rejects.toMatchObject({ code: 'report_too_long' })
    await expect(
      service.reportWorker(record, { text: '  ' }, 'call-2'),
    ).rejects.toMatchObject({ code: 'invalid_input' })
    im.recordsByKey.delete(routerKey)
    im.recordsBySession.delete(sid('router-1'))
    await expect(
      service.reportWorker(record, { text: 'ok' }, 'call-3'),
    ).rejects.toMatchObject({ code: 'router_unavailable' })
  })

  it('reports delivery failures and tolerates a missing trigger message', async () => {
    const { service, im, registry, router, routerSession } = await setup()
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    const trigger = fakeMessage()
    im.setTrigger(routerSession, trigger)
    im.messages.delete(trigger.key)
    await service.startWorker(
      { workspace: ws.id, prompt: 'first' },
      router,
      'call-1',
      signal(),
    )
    const record = service.store.get(sid('worker-1'))!
    im.deliverError = new Error('offline')
    await expect(
      service.reportWorker(record, { text: 'ok' }, 'call-2'),
    ).rejects.toMatchObject({ code: 'report_delivery_failed' })
    im.deliverError = undefined
    // triggerKey is stored but no history message exists -> trigger omitted, report still delivered.
    await expect(
      service.reportWorker(record, { text: 'ok' }, 'call-3'),
    ).resolves.toEqual({ delivered: true })
    expect(im.deliveries.at(-1)?.delivery.trigger).toBeUndefined()
  })
})

describe('SuperagentService workspace_list', () => {
  it('lists workspaces with session counts, active Workers, last activity, and sort order', async () => {
    const { service, registry, sessions, agents, routerKey } = await setup()
    const alpha = {
      ...workspace('/work/alpha', 'Alpha', wid('ws-a')),
      sessionIds: [sid('s-1'), sid('s-2')],
      status: async () => 'ok' as const,
    }
    const beta = {
      ...workspace('/work/beta', 'Beta', wid('ws-b')),
      sessionIds: [sid('s-3')],
      status: async () => 'missing-dir' as const,
    }
    const plain = workspace('/work/plain', 'Plain', wid('ws-p'))
    registry.items.push(alpha, beta, plain)
    await service.store.put(
      workerRecord({
        sessionId: sid('w-run'),
        routerKey,
        workspaceId: alpha.id,
        workspacePath: alpha.path,
      }),
    )
    await service.store.put(
      workerRecord({
        sessionId: sid('w-idle'),
        routerKey,
        workspaceId: alpha.id,
        workspacePath: alpha.path,
      }),
    )
    agents.set(fakeAgent(sid('w-run'), 'running'))
    agents.set(fakeAgent(sid('w-idle'), 'idle'))
    sessions.summaries = [
      summary(sid('s-1'), { updatedAt: 100 }),
      summary(sid('s-2'), { updatedAt: 1000 }),
      summary(sid('s-3'), { updatedAt: 500 }),
    ]
    const result = await service.workspaceList(signal())
    expect(result.workspaces.map((item) => item.id)).toEqual([
      'ws-a',
      'ws-b',
      'ws-p',
    ])
    expect(result.workspaces[0]).toEqual({
      id: 'ws-a',
      title: 'Alpha',
      path: '/work/alpha',
      status: 'ok',
      sessionCount: 2,
      activeWorkerCount: 1,
      lastActiveAt: 1000,
    })
    expect(result.workspaces[1]).toMatchObject({
      id: 'ws-b',
      status: 'missing-dir',
      sessionCount: 1,
      activeWorkerCount: 0,
      lastActiveAt: 500,
    })
    expect(result.workspaces[2]).toMatchObject({
      id: 'ws-p',
      sessionCount: 0,
      activeWorkerCount: 0,
    })
    expect('lastActiveAt' in result.workspaces[2]!).toBe(false)
  })
})

describe('role checks', () => {
  it('allows Router tools only from an official dispatcher and Worker tools only from mapped Workers', async () => {
    const { service, im, registry, router, routerKey, routerSession } =
      await setup()
    const routerCall = {
      agent: { session: { id: routerSession } },
    } as unknown as ToolRunContext
    expect(requireRouterCall(im.asIm(), routerCall)).toBe(router)
    const other = im.addRouter('im:dispatcher:other', sid('router-2'), {
      owner: 'dispatch',
    })
    const wrongOwnerCall = {
      agent: { session: { id: other.sessionId } },
    } as unknown as ToolRunContext
    expect(() => requireRouterCall(im.asIm(), wrongOwnerCall)).toThrow(
      'router_required',
    )
    expect(() =>
      requireRouterCall(im.asIm(), {
        agent: undefined,
      } as unknown as ToolRunContext),
    ).toThrow('router_required')
    const ws = addWorkspace(registry, '/work/cc', 'cc')
    await service.startWorker(
      { workspace: ws.id, prompt: 'work' },
      router,
      'call-1',
      signal(),
    )
    const worker = service.store.get(sid('worker-1'))!
    const workerCall = {
      agent: { session: { id: sid('worker-1') } },
    } as unknown as ToolRunContext
    expect(requireWorkerCall(service.store, workerCall)).toBe(worker)
    const stranger = {
      agent: { session: { id: sid('not-a-worker') } },
    } as unknown as ToolRunContext
    expect(() => requireWorkerCall(service.store, stranger)).toThrow(
      'worker_not_owned',
    )
    expect(routerKey).toBe('im:dispatcher:lark')
    expect(im.recordsByKey.has(routerKey)).toBe(true)
  })
})

describe('SuperagentService listImSessions', () => {
  it('lists every dsh-im hosted session newest first and marks dispatcher routers', async () => {
    const { service, im, router } = await setup()
    const other = im.addRouter('dispatch:chat:lark|oc_1', sid('router-2'), {
      owner: 'dispatch',
    })
    router.lastActiveAt = 100
    other.lastActiveAt = 200
    other.generation = 2
    other.createdAt = 50
    expect(service.listImSessions()).toEqual({
      sessions: [
        {
          sessionId: sid('router-2'),
          key: 'dispatch:chat:lark|oc_1',
          owner: 'dispatch',
          isRouter: false,
          generation: 2,
          createdAt: 50,
          lastActiveAt: 200,
        },
        {
          sessionId: sid('router-1'),
          key: 'im:dispatcher:lark',
          owner: 'dispatcher',
          isRouter: true,
          generation: 0,
          createdAt: 0,
          lastActiveAt: 100,
        },
      ],
    })
  })
})

// Export a tiny helper for other test files that import from this module (none currently).
export { workerRecord, signal }
