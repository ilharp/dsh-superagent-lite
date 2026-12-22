import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { applyTools } from '../src/tools.ts'
import type { SuperagentService } from '../src/workers.ts'
import { FakeIm, sid } from './fakes.ts'

function register(service: unknown, im: FakeIm) {
  const definitions: ToolDefinition[] = []
  const ctx = {
    tools: {
      register: (definition: ToolDefinition) => {
        definitions.push(definition)
        return () => {}
      },
    },
  }
  applyTools(ctx as unknown as Context, service as SuperagentService, im.asIm())
  return new Map(definitions.map((definition) => [definition.name, definition]))
}

function exec(
  sessionId: string | undefined,
  signal = new AbortController().signal,
): ToolRunContext {
  return {
    callId: 'call-1',
    name: 'tool',
    arguments: {},
    ...(sessionId === undefined
      ? {}
      : { agent: { session: { id: sid(sessionId) } } }),
    signal,
    rootCallId: 'call-1',
    token: Symbol('token'),
    deferContext: () => {},
    concludeTurn: () => {},
  } as unknown as ToolRunContext
}

function stubService() {
  const calls: string[] = []
  const sendInputs: unknown[] = []
  const service = {
    store: {
      get: (id: string) => {
        calls.push(`get:${id}`)
        return undefined
      },
    },
    async workspaceList() {
      calls.push('workspaceList')
      return { workspaces: [] }
    },
    async startWorker() {
      calls.push('startWorker')
      return {
        session_id: 'worker-1',
        workspace: { id: 'ws-1', title: 'cc', path: '/work/cc' },
        created_workspace: false,
      }
    },
    async listWorkers() {
      calls.push('listWorkers')
      return { workers: [] }
    },
    async sendWorker(input: unknown) {
      calls.push('sendWorker')
      sendInputs.push(input)
      return { accepted: true as const }
    },
    async cancelWorker() {
      calls.push('cancelWorker')
      return { accepted: true as const }
    },
    async reportWorker() {
      calls.push('reportWorker')
      return { delivered: true as const }
    },
  }
  return { service, calls, sendInputs }
}

describe('tool registration', () => {
  it('registers the six tools as host-independent definitions with read-only concurrency where appropriate', () => {
    const im = new FakeIm()
    const { service } = stubService()
    const tools = register(service, im)
    expect([...tools.keys()].sort()).toEqual([
      'worker_cancel',
      'worker_list',
      'worker_report',
      'worker_send',
      'worker_start',
      'workspace_list',
    ])
    for (const tool of tools.values()) {
      expect(tool.host).toBe('independent')
    }
    expect(tools.get('workspace_list')?.isConcurrencySafe?.({})).toBe(true)
    expect(tools.get('worker_list')?.isConcurrencySafe?.({})).toBe(true)
    expect(
      tools
        .get('worker_start')
        ?.isConcurrencySafe?.({ workspace: 'x', prompt: 'y' }),
    ).not.toBe(true)
  })

  it('enforces Router and Worker roles inside tool handlers', async () => {
    const im = new FakeIm()
    const routerSession = sid('router-1')
    im.addRouter('im:dispatcher:lark', routerSession)
    const { service, calls } = stubService()
    const tools = register(service, im)
    const listed = await tools
      .get('workspace_list')!
      .execute({}, exec('router-1'))
    expect(listed).toEqual({ workspaces: [] })
    expect(calls).toContain('workspaceList')
    await expect(
      tools
        .get('worker_start')!
        .execute({ workspace: 'x', prompt: 'y' }, exec('worker-session')),
    ).rejects.toMatchObject({ code: 'router_required' })
    await expect(
      tools.get('workspace_list')!.execute({}, exec(undefined)),
    ).rejects.toMatchObject({ code: 'router_required' })
    await expect(
      tools.get('worker_report')!.execute({ text: 'hi' }, exec('router-1')),
    ).rejects.toMatchObject({ code: 'worker_not_owned' })
  })

  it('forwards the optional worker_send mode only when present', async () => {
    const im = new FakeIm()
    im.addRouter('im:dispatcher:lark', sid('router-1'))
    const { service, sendInputs } = stubService()
    const tools = register(service, im)
    await tools
      .get('worker_send')!
      .execute({ session_id: 'w1', prompt: 'go' }, exec('router-1'))
    await tools
      .get('worker_send')!
      .execute(
        { session_id: 'w1', prompt: 'change course', mode: 'steer' },
        exec('router-1'),
      )
    expect(sendInputs).toEqual([
      { session_id: 'w1', prompt: 'go' },
      { session_id: 'w1', prompt: 'change course', mode: 'steer' },
    ])
  })
})
