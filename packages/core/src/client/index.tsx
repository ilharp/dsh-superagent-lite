/**
 * Browser entry of the superagent-lite sessions page: the sidebar entry, its
 * `main` page, and the locale dictionaries. The page lists every dsh-im
 * hosted session and opens the selected one in the main conversation area.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { ImSessionsIcon } from './ImSessionsIcon.tsx'
import { ImSessionsPage } from './ImSessionsPage.tsx'
import type { ImSessionsPageInjected } from './ImSessionsPage.tsx'
import { en, NS, zh } from './locales.ts'
import { ImSessionsModel } from './model.ts'

export type {
  ImSessionsPageInjected,
  ImSessionsPageProps,
} from './ImSessionsPage.tsx'
export type { ImSessionsState } from './model.ts'
export type { ImSessionListEntry, ImSessionListResponse } from '../protocol.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    superagentLiteUi: import('./locales.ts').SuperagentLiteUiKey
  }
}

/** Services the plugin needs before it mounts its surfaces. */
export const inject = ['slots', 'locale', 'uiWorkspace']

/** Identity shared by the sidebar entry and its `main` page. */
const PANEL_ID = 'superagent-lite' as MainPanelId

/**
 * Mount the sessions page, its sidebar entry and its locale dictionaries.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(
    () => ctx.locale.register(NS, { zh, en }),
    'superagent-lite: dictionaries',
  )
  const t = ctx.locale.bind(NS)
  const model = new ImSessionsModel()
  ctx.effect(
    () => () => {
      model.dispose()
    },
    'superagent-lite: sessions model',
  )
  const page: ImSessionsPageInjected = {
    hooks: { imSessions: model.store },
    watch: () => model.watch(),
    refresh: () => model.refresh(),
    openSession: (sessionId) => {
      ctx.uiWorkspace.openSession(sessionId as SessionId)
    },
  }
  ctx.slots.inject('main', () =>
    ctx.slots.register(
      {
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        inject: () => page,
      },
      ImSessionsPage,
    ),
  )
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      {
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 42,
        locale: NS,
        label: () => t('panel'),
      },
      ImSessionsIcon,
    ),
  )
}
