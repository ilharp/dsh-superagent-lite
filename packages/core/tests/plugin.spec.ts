import { Context, Service } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import * as Plugin from '../src/index.ts'
import type { SuperagentService } from '../src/workers.ts'
import {
  FakeAgents, FakeIm, FakeRegistry, FakeSessions, makeMemoryStorage,
} from './fakes.ts'

const roots: Context[] = []

afterEach(async () => {
  for (const ctx of roots.splice(0)) await ctx.fiber.dispose()
})

interface SectionLike {
  name: string
  order: number
}

class FakeTools extends Service {
  constructor(ctx: Context, private readonly tools: Map<string, ToolDefinition>) {
    super(ctx, 'tools')
  }
  register(definition: ToolDefinition): () => void {
    return this.ctx.effect(() => {
      this.tools.set(definition.name, definition)
      return () => { this.tools.delete(definition.name) }
    })
  }
}

class FakeSystemPrompt extends Service {
  constructor(ctx: Context, private readonly sections: SectionLike[]) {
    super(ctx, 'systemPrompt')
  }
  section(section: SectionLike): () => void {
    return this.ctx.effect(() => {
      this.sections.push(section)
      return () => {
        const index = this.sections.indexOf(section)
        if (index >= 0) this.sections.splice(index, 1)
      }
    })
  }
}

async function coreContext(storageDomain?: unknown) {
  const ctx = new Context()
  roots.push(ctx)
  const im = new FakeIm()
  const registry = new FakeRegistry()
  const sessions = new FakeSessions()
  const agents = new FakeAgents()
  const memory = makeMemoryStorage()
  ctx.provide('im', im.asIm() as never)
  ctx.provide('workspaceRegistry', registry.asRegistry() as never)
  ctx.provide('sessionController', sessions.asSessions() as never)
  ctx.provide('agents', agents.asAgents() as never)
  ctx.provide('storageDomain', (storageDomain ?? memory.storage) as never)
  return { ctx, im, registry, sessions, agents, memory }
}

async function waitForTools(tools: Map<string, ToolDefinition>): Promise<void> {
  for (let waited = 0; tools.size < 6 && waited < 2000; waited += 20) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

describe('plugin entry', () => {
  it('opens the store, registers six tools and the two role prompt sections, and disposes cleanly', async () => {
    const { ctx } = await coreContext()
    const tools = new Map<string, ToolDefinition>()
    const sections: SectionLike[] = []
    new FakeTools(ctx, tools)
    new FakeSystemPrompt(ctx, sections)
    const fiber = ctx.plugin(Plugin, { workerAgentPreset: 'standard', maxWorkers: 3 })
    await fiber.await()
    await waitForTools(tools)
    expect([...tools.keys()].sort()).toEqual([
      'worker_cancel', 'worker_list', 'worker_report', 'worker_send', 'worker_start', 'workspace_list',
    ])
    expect(sections.map(section => section.name)).toEqual([
      'superagent-lite:router',
      'superagent-lite:worker',
    ])
    await fiber.dispose()
    expect(tools.size).toBe(0)
    expect(sections).toHaveLength(0)
  })

  it('mounts without tools or systemPrompt yet and registers them once they appear', async () => {
    const { ctx } = await coreContext()
    const fiber = ctx.plugin(Plugin)
    await fiber.await()
    await new Promise(resolve => setTimeout(resolve, 20))
    const service = ctx.get('superagentLite') as SuperagentService | undefined
    expect(service?.config).toEqual({ workerAgentPreset: 'standard', maxWorkers: 3 })
    const tools = new Map<string, ToolDefinition>()
    new FakeTools(ctx, tools)
    new FakeSystemPrompt(ctx, [])
    await waitForTools(tools)
    expect(tools.size).toBe(6)
  })

  it('closes the domain when the plugin is disposed while storageDomain.open is pending', async () => {
    let releaseOpen!: () => void
    const gate = new Promise<void>((resolve) => { releaseOpen = resolve })
    let opened = false
    let closeCount = 0
    const memory = makeMemoryStorage()
    const originalOpen = memory.storage.open
    const gatedStorage = {
      open: async (spec: Parameters<typeof originalOpen>[0]) => {
        const domain = await originalOpen(spec)
        opened = true
        await gate
        return {
          ...domain,
          close: async () => {
            closeCount += 1
            await domain.close()
          },
        }
      },
    }
    const { ctx } = await coreContext(gatedStorage)
    const fiber = ctx.plugin(Plugin, { workerAgentPreset: 'standard', maxWorkers: 3 })
    for (let waited = 0; !opened && waited < 1000; waited += 5) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect(opened).toBe(true)
    const disposing = fiber.dispose()
    releaseOpen()
    await disposing
    expect(closeCount).toBe(1)
  })
})
