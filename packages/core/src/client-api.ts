/**
 * Read-only HTTP API for the browser client: the IM session list served on the
 * harness's authenticated `/api` channel.
 *
 * @module dsh-superagent-lite/client-api
 */
import type { Context } from '@deepseek-ai/cordis'
import { IM_SESSIONS_PATH } from './protocol.ts'
import type { ImSessionListResponse } from './protocol.ts'

/** One exact Fetch route the harness's Connection service registers. */
interface FetchRoute {
  readonly path: string
  readonly methods: readonly ['GET']
  readonly requestBody: 'buffered'
  readonly fetch: (request: Request) => Promise<Response>
}

/** The slice of the Connection service this route needs. */
interface ClientConnection {
  readonly fetch?: {
    register(route: FetchRoute): () => Promise<void>
  }
}

function answer(
  status: number,
  body: ImSessionListResponse | { error: string },
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Register the IM session list route once the Connection service is available.
 * @param ctx - the plugin context owning the route.
 * @param listSessions - reads the current IM session snapshot from the Host service.
 */
export function registerClientApi(
  ctx: Context,
  listSessions: () => ImSessionListResponse,
): void {
  ctx.inject(['connection'], (scoped) => {
    const registry = (scoped.get('connection') as ClientConnection | undefined)
      ?.fetch
    if (registry === undefined) return
    const fetch = async (): Promise<Response> => {
      try {
        return answer(200, listSessions())
      } catch (error: unknown) {
        scoped.logger.warn(
          'superagent-lite: could not list IM sessions: %s',
          errorMessage(error),
        )
        return answer(500, { error: 'could not list IM sessions' })
      }
    }
    scoped.effect(
      () =>
        registry.register({
          path: IM_SESSIONS_PATH,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch,
        }),
      'superagent-lite: IM session list route',
    )
  })
}
