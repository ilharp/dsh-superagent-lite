import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { WorkerNotifier } from '../src/notices.ts'
import { WorkerStore } from '../src/store.ts'
import type { WorkerRecord } from '../src/store.ts'
import {
  chatKey,
  FakeAgents,
  FakeIm,
  fakeAgent,
  fakeLogger,
  fakeMessage,
  makeMemoryStorage,
  sid,
  wid,
} from './fakes.ts'

function event(type: string, seq: number, data: unknown): SessionEvent {
  return { type, seq, time: 0, data } as unknown as SessionEvent
}

function turnStart(seq: number): SessionEvent {
  return event('turn/start', seq, { turn: 1 })
}

function toolCall(seq: number, name: string): SessionEvent {
  return event('tool/call', seq, {
    turn: 1,
    step: 1,
    callId: `call-${seq}`,
    name,
    arguments: '{}',
  })
}

function assistant(seq: number, text: string): SessionEvent {
  return event('assistant/message', seq, {
    turn: 1,
    step: 1,
    message: { content: [{ type: 'text', text }] },
    stream: [],
  })
}

function turnEnd(
  seq: number,
  reason: unknown = { kind: 'completed' },
): SessionEvent {
  return event('turn/end', seq, { turn: 1, reason })
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await Promise.resolve()
}

async function setup() {
  const im = new FakeIm()
  const agents = new FakeAgents()
  const memory = makeMemoryStorage()
  const ctx = new Context()
  roots.push(ctx)
  ctx.provide('storageDomain', memory.storage as never)
  const fiber = ctx.plugin(WorkerStore)
  await fiber.await()
  const store = ctx.get('superagentStore') as WorkerStore
  const workerId = sid('w-1')
  const trigger = fakeMessage({ chat: chatKey('lark:app|oc_1') })
  im.addMessage(trigger)
  im.addRouter('im:dispatcher:lark', sid('router-1'))
  const record: WorkerRecord = {
    sessionId: workerId,
    routerKey: 'im:dispatcher:lark',
    chatKey: trigger.chat.key,
    triggerKey: trigger.key,
    workspaceId: wid('ws-1'),
    workspacePath: '/work/cc',
    title: 'Fix login',
    createdAt: 1,
    updatedAt: 1,
  }
  await store.put(record)
  const agent = fakeAgent(workerId, 'idle')
  agents.set(agent)
  const notifier = new WorkerNotifier(
    store,
    im.asIm(),
    agents.asAgents(),
    fakeLogger(),
  )
  return { im, agents, store, workerId, trigger, agent, notifier }
}

const roots: Context[] = []

afterEach(async () => {
  for (const ctx of roots.splice(0)) await ctx.fiber.dispose()
})

describe('WorkerNotifier', () => {
  it('delivers a completion notice and omits the closing text after a report', async () => {
    const { im, workerId, trigger, notifier } = await setup()
    notifier.onSessionEvent(workerId, turnStart(1))
    notifier.onSessionEvent(workerId, toolCall(2, 'worker_report'))
    notifier.onSessionEvent(workerId, assistant(3, 'reported result'))
    notifier.onSessionEvent(workerId, turnEnd(4))
    await flush()
    expect(im.deliveries).toHaveLength(1)
    const delivered = im.deliveries[0]!
    expect(delivered.target).toBe('im:dispatcher:lark')
    expect(delivered.delivery).toMatchObject({
      id: 'worker-done:w-1:4',
      mode: 'followup',
      trigger,
    })
    const block = (
      delivered.delivery.content as { type: 'text'; text: string }[]
    )[0]!
    expect(block.text).toContain('<im-chat key="lark:app|oc_1" />')
    expect(block.text).toContain('Worker Fix login (w-1) finished.')
    expect(block.text).toContain(
      'It sent a report just before finishing, so its closing message is omitted.',
    )
    expect(block.text).not.toContain('reported result')
  })

  it('includes the closing message and failure outcome when the Worker did not report last', async () => {
    const { im, workerId, notifier } = await setup()
    notifier.onSessionEvent(workerId, turnStart(1))
    notifier.onSessionEvent(workerId, toolCall(2, 'bash'))
    notifier.onSessionEvent(workerId, assistant(3, 'all done'))
    notifier.onSessionEvent(
      workerId,
      turnEnd(4, {
        kind: 'error',
        error: { message: 'provider failed', code: 'PROVIDER_ERROR' },
      }),
    )
    await flush()
    expect(im.deliveries).toHaveLength(1)
    const block = (
      im.deliveries[0]!.delivery.content as { type: 'text'; text: string }[]
    )[0]!
    expect(block.text).toContain(
      'Worker Fix login (w-1) failed before finishing (PROVIDER_ERROR).',
    )
    expect(block.text).toContain('Its closing message:')
    expect(block.text).toContain('all done')
  })

  it('waits for queued inbox input before notifying', async () => {
    const { im, workerId, notifier, agent } = await setup()
    agent.inbox.nextTurn.push({})
    notifier.onSessionEvent(workerId, turnStart(1))
    notifier.onSessionEvent(workerId, assistant(2, 'partial'))
    notifier.onSessionEvent(workerId, turnEnd(3))
    await flush()
    expect(im.deliveries).toHaveLength(0)
    agent.inbox.nextTurn.length = 0
    notifier.onAgentStatus(agent, 'idle')
    await flush()
    expect(im.deliveries).toHaveLength(1)
    expect(im.deliveries[0]!.delivery.id).toBe('worker-done:w-1:3')
  })

  it('skips notice delivery when the Router is unavailable', async () => {
    const { im, workerId, notifier } = await setup()
    im.recordsByKey.delete('im:dispatcher:lark')
    notifier.onSessionEvent(workerId, turnStart(1))
    notifier.onSessionEvent(workerId, assistant(2, 'done'))
    notifier.onSessionEvent(workerId, turnEnd(3))
    await flush()
    expect(im.deliveries).toHaveLength(0)
  })

  it('notifies only once per finished activity', async () => {
    const { im, workerId, notifier, agent } = await setup()
    notifier.onSessionEvent(workerId, turnStart(1))
    notifier.onSessionEvent(workerId, assistant(2, 'done'))
    notifier.onSessionEvent(workerId, turnEnd(3))
    await flush()
    notifier.onAgentStatus(agent, 'idle')
    await flush()
    expect(im.deliveries).toHaveLength(1)
  })
})
