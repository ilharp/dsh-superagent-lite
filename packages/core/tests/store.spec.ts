import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { WorkerStore } from '../src/store.ts'
import type { WorkerRecord } from '../src/store.ts'
import { chatKey, makeMemoryStorage, sid, wid } from './fakes.ts'

async function mount() {
  const ctx = new Context()
  const memory = makeMemoryStorage()
  let closeCount = 0
  const storage = {
    open: async (spec: Parameters<typeof memory.storage.open>[0]) => {
      const domain = await memory.storage.open(spec)
      return {
        ...domain,
        close: async () => {
          closeCount += 1
          await domain.close()
        },
      }
    },
  }
  ctx.provide('storageDomain', storage as never)
  const fiber = ctx.plugin(WorkerStore)
  await fiber.await()
  const store = ctx.get('superagentStore') as WorkerStore
  return { ctx, fiber, store, closeCount: () => closeCount }
}

function record(sessionId: string): WorkerRecord {
  return {
    sessionId: sid(sessionId),
    routerKey: 'im:dispatcher:lark',
    chatKey: chatKey('lark:app|oc_1'),
    workspaceId: wid('ws-1'),
    workspacePath: '/work/cc',
    createdAt: 1,
    updatedAt: 1,
  }
}

describe('WorkerStore Service', () => {
  it('opens the domain on mount, serves worker records, and closes it on disposal', async () => {
    const { fiber, store, closeCount } = await mount()
    await store.put(record('w-1'))
    expect(store.has(sid('w-1'))).toBe(true)
    expect(store.get(sid('w-1'))?.routerKey).toBe('im:dispatcher:lark')
    expect(store.all()).toHaveLength(1)
    await store.update(sid('w-1'), (current) => ({ ...current, updatedAt: 2 }))
    expect(store.get(sid('w-1'))?.updatedAt).toBe(2)
    await fiber.dispose()
    expect(closeCount()).toBe(1)
  })
})
