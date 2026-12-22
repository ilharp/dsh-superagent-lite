import { describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  ROUTER_PROMPT,
  ROUTER_PROMPT_SECTION,
  registerPrompts,
  WORKER_PROMPT,
  WORKER_PROMPT_SECTION,
} from '../src/prompts.ts'
import { sid } from './fakes.ts'

interface CapturedSection {
  name: string
  order: number
  interpolate?: boolean
  text:
    string | ((context: { agent?: { session: { id: SessionId } } }) => string)
}

function capture() {
  const sections: CapturedSection[] = []
  const ctx = {
    systemPrompt: {
      section: (section: CapturedSection) => {
        sections.push(section)
        return () => {}
      },
    },
  }
  return { sections, ctx: ctx as unknown as Context }
}

function render(
  section: CapturedSection,
  sessionId: SessionId | undefined,
): string {
  if (typeof section.text === 'string') return section.text
  return section.text(
    sessionId === undefined ? {} : { agent: { session: { id: sessionId } } },
  )
}

describe('role prompt sections', () => {
  it('injects Router and Worker guidance only for their own agents', () => {
    const { sections, ctx } = capture()
    const router = sid('router-1')
    const worker = sid('worker-1')
    const other = sid('other')
    registerPrompts(ctx, {
      isRouter: (sessionId) => sessionId === router,
      isWorker: (sessionId) => sessionId === worker,
    })
    expect(sections.map((section) => [section.name, section.order])).toEqual([
      [ROUTER_PROMPT_SECTION.name, ROUTER_PROMPT_SECTION.order],
      [WORKER_PROMPT_SECTION.name, WORKER_PROMPT_SECTION.order],
    ])
    const [routerSection, workerSection] = sections
    expect(routerSection?.interpolate).toBe(false)
    expect(workerSection?.interpolate).toBe(false)
    expect(render(routerSection!, router)).toBe(ROUTER_PROMPT)
    expect(render(routerSection!, worker)).toBe('')
    expect(render(routerSection!, other)).toBe('')
    expect(render(routerSection!, undefined)).toBe('')
    expect(render(workerSection!, worker)).toBe(WORKER_PROMPT)
    expect(render(workerSection!, router)).toBe('')
    expect(render(workerSection!, other)).toBe('')
    expect(render(workerSection!, undefined)).toBe('')
  })

  it('keeps the guidance text focused on Router and Worker duties', () => {
    expect(ROUTER_PROMPT).toContain('do not do project work yourself')
    expect(ROUTER_PROMPT).toContain(
      'end your turn instead of sleeping or polling',
    )
    expect(ROUTER_PROMPT).toContain('worker_start')
    expect(ROUTER_PROMPT).toContain('worker_report')
    expect(ROUTER_PROMPT).toContain('mode "steer"')
    expect(WORKER_PROMPT).toContain('worker_report')
    expect(WORKER_PROMPT).toContain('completion notice')
    expect(WORKER_PROMPT).toContain(
      'Do not try to contact the IM user directly',
    )
  })
})
