/** The superagent-lite display of every dsh-im hosted session, with click-to-open navigation. */
import { useCallback, useEffect } from 'react'
import type { ReactNode } from 'react'
import {
  Button,
  IconRefreshOutlineRegular,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  InjectFace,
  PropsLocale,
  PropsRuntime,
  HostObservable,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ImSessionListEntry } from '../protocol.ts'
import type { NS } from './locales.ts'
import type { ImSessionsState } from './model.ts'
import css from './ImSessionsPage.module.css'

/** What the page's registration supplies. */
export interface ImSessionsPageInjected {
  readonly hooks: { readonly imSessions: HostObservable<ImSessionsState> }
  /** Read the list for the mounted page; the returned callback aborts it. */
  readonly watch: () => () => void
  /** Re-read the list on demand. */
  readonly refresh: () => Promise<void>
  /** Show one session in the main conversation area. */
  readonly openSession: (sessionId: string) => void
}

/** Props the `main` slot renders the page with. */
export type ImSessionsPageProps = PropsRuntime<'main'> &
  PropsLocale<typeof NS> &
  InjectFace<ImSessionsPageInjected>

/**
 * The sessions page body.
 * @param props - injected list state, callbacks and the translator.
 * @returns the page.
 */
export function ImSessionsPage(props: ImSessionsPageProps): ReactNode {
  const { t, useImSessions, watch, refresh, openSession } = props
  const { phase, sessions, error } = useImSessions((value) => value)
  useEffect(() => watch(), [watch])
  const onRefresh = useCallback((): void => {
    void refresh()
  }, [refresh])
  const open = useCallback(
    (session: ImSessionListEntry): void => {
      openSession(session.sessionId)
    },
    [openSession],
  )

  const body =
    sessions.length > 0 ? (
      <ul className={css.list} aria-label={t('listLabel')}>
        {sessions.map((session) => (
          <li key={session.sessionId}>
            <button
              type="button"
              className={css.row}
              aria-label={t('openSession', { name: session.key })}
              onClick={() => {
                open(session)
              }}
            >
              <span className={css.rowTitle}>{session.key}</span>
              <span className={css.rowMeta}>
                {session.isRouter ? <Tag tone="info">{t('router')}</Tag> : null}
                <Tag tone="neutral">{session.owner}</Tag>
                <span className={css.sessionId}>{session.sessionId}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    ) : phase === 'loading' ? (
      <p className={css.empty} role="status">
        {t('loading')}
      </p>
    ) : phase === 'failed' ? (
      <div className={css.empty} role="alert">
        <p className={css.emptyTitle}>{t('loadFailed')}</p>
        {error === undefined ? null : (
          <p className={css.emptyText}>{t('failedDetail', { error })}</p>
        )}
        <Button variant="outline" size="sm" onClick={onRefresh}>
          {t('retry')}
        </Button>
      </div>
    ) : (
      <p className={css.empty} role="status">
        {t('empty')}
      </p>
    )

  return (
    <section className={css.page} aria-label={t('title')}>
      <div className={css.pageScroll}>
        <div className={css.pageContent}>
          <div className={css.pageHeading}>
            <h1 className={css.title}>{t('title')}</h1>
            <Button
              variant="outline"
              size="sm"
              icon={<IconRefreshOutlineRegular size={14} />}
              disabled={phase === 'loading'}
              onClick={onRefresh}
            >
              {t('refresh')}
            </Button>
          </div>
          {phase === 'failed' && sessions.length > 0 ? (
            <div className={css.notice} role="alert">
              <span>
                {error === undefined
                  ? t('loadFailed')
                  : t('failedDetail', { error })}
              </span>
              <Button variant="outline" size="sm" onClick={onRefresh}>
                {t('retry')}
              </Button>
            </div>
          ) : null}
          {body}
        </div>
      </div>
    </section>
  )
}
