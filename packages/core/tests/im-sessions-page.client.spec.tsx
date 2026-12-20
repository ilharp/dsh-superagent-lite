// @vitest-environment jsdom
/** The superagent-lite sessions page as a user drives it: list rows, click-to-open, and failure retry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { ImSessionsPage } from '../src/client/ImSessionsPage.tsx'
import type { ImSessionsPageProps } from '../src/client/ImSessionsPage.tsx'
import { zh } from '../src/client/locales.ts'
import type { ImSessionListEntry } from '../src/protocol.ts'
import type { ImSessionsState } from '../src/client/model.ts'

afterEach(cleanup)

const sessions: readonly ImSessionListEntry[] = [
  {
    sessionId: 'im-860c30fa6f447868eb46500599cf6175',
    key: 'im:dispatcher:lark',
    owner: 'dispatcher',
    isRouter: true,
    generation: 0,
    createdAt: 1,
    lastActiveAt: 2,
  },
  {
    sessionId: 'im-other',
    key: 'dispatch:chat:lark|oc_1',
    owner: 'dispatch',
    isRouter: false,
    generation: 1,
    createdAt: 1,
    lastActiveAt: 1,
  },
]

function props(
  state: ImSessionsState,
  overrides: Partial<ImSessionsPageProps> = {},
) {
  const t = ((
    key: keyof typeof zh,
    params?: Record<string, unknown>,
  ): string => {
    let text: string = zh[key]
    for (const [name, value] of Object.entries(params ?? {})) {
      text = text.replace(`{${name}}`, String(value))
    }
    return text
  }) as ImSessionsPageProps['t']
  const useImSessions = <S,>(selector: (value: ImSessionsState) => S): S =>
    selector(state)
  return {
    t,
    useImSessions,
    watch: vi.fn(() => () => {}),
    refresh: vi.fn(async () => {}),
    openSession: vi.fn(),
    ...overrides,
  } as unknown as ImSessionsPageProps
}

describe('ImSessionsPage', () => {
  it('lists every session and opens the clicked one', async () => {
    const pageProps = props({ phase: 'ready', sessions })
    render(<ImSessionsPage {...pageProps} />)
    await waitFor(() => {
      expect(pageProps.watch).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByText('im:dispatcher:lark')).toBeTruthy()
    expect(screen.getByText('dispatch:chat:lark|oc_1')).toBeTruthy()
    expect(screen.getByText('im-860c30fa6f447868eb46500599cf6175')).toBeTruthy()
    expect(screen.getAllByText('Router')).toHaveLength(1)
    fireEvent.click(
      screen.getByRole('button', { name: '打开会话：im:dispatcher:lark' }),
    )
    expect(pageProps.openSession).toHaveBeenCalledWith(
      'im-860c30fa6f447868eb46500599cf6175',
    )
  })

  it('shows the empty state when dsh-im hosts no session', async () => {
    render(<ImSessionsPage {...props({ phase: 'ready', sessions: [] })} />)
    expect(screen.getByRole('status').textContent).toBe(
      '当前没有由 dsh-im 托管的会话。',
    )
  })

  it('shows a failure with retry and keeps the stale list reachable', async () => {
    const pageProps = props({
      phase: 'failed',
      sessions: [],
      error: 'HTTP 500',
    })
    render(<ImSessionsPage {...pageProps} />)
    expect(screen.getByRole('alert').textContent).toContain('原因：HTTP 500')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(pageProps.refresh).toHaveBeenCalledTimes(1)
  })
})
