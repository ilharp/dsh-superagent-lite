/**
 * IM session list state of the superagent-lite page and its read-only fetch.
 */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { IM_SESSIONS_PATH } from '../protocol.ts'
import type { ImSessionListEntry, ImSessionListResponse } from '../protocol.ts'

/** What the sessions page shows: the latest list and the fetch phase. */
export interface ImSessionsState {
  /** `loading` before the first response, `ready` after a success, `failed` after a failure. */
  readonly phase: 'loading' | 'ready' | 'failed'
  /** The latest successfully read list, kept while a refresh fails. */
  readonly sessions: readonly ImSessionListEntry[]
  /** Failure detail of the last failed read, absent after a success. */
  readonly error?: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function parseEntry(value: unknown, index: number): ImSessionListEntry {
  if (typeof value !== 'object' || value === null) {
    throw new Error(`IM session list item ${String(index)} is not an object`)
  }
  const record = value as Record<string, unknown>
  const {
    sessionId,
    key,
    owner,
    isRouter,
    generation,
    createdAt,
    lastActiveAt,
  } = record
  if (
    typeof sessionId !== 'string' ||
    typeof key !== 'string' ||
    typeof owner !== 'string' ||
    typeof isRouter !== 'boolean' ||
    typeof generation !== 'number' ||
    typeof createdAt !== 'number' ||
    typeof lastActiveAt !== 'number'
  ) {
    throw new Error(`IM session list item ${String(index)} is malformed`)
  }
  return {
    sessionId,
    key,
    owner,
    isRouter,
    generation,
    createdAt,
    lastActiveAt,
  }
}

function parseResponse(value: unknown): readonly ImSessionListEntry[] {
  if (typeof value !== 'object' || value === null) {
    throw new Error('IM session list response is not an object')
  }
  const sessions = (value as { sessions?: unknown }).sessions
  if (!Array.isArray(sessions)) {
    throw new Error('IM session list response has no sessions array')
  }
  return sessions.map((item, index) => parseEntry(item, index))
}

/**
 * IM session list state shared by every open sessions page. The page watches
 * once on mount; refresh re-reads the Host route on demand.
 */
export class ImSessionsModel {
  /** The state pages render. */
  readonly store: SnapshotStore<ImSessionsState> =
    createSnapshotStore<ImSessionsState>({
      phase: 'loading',
      sessions: [],
    })
  private readonly inflight = new Set<AbortController>()

  /**
   * Read the current list for one mounted page.
   * @returns the function that aborts the read when the page closes.
   */
  watch(): () => void {
    const controller = new AbortController()
    this.inflight.add(controller)
    void this.load(controller).finally(() => {
      this.inflight.delete(controller)
    })
    return () => {
      controller.abort()
      this.inflight.delete(controller)
    }
  }

  /** Re-read the list for the refresh control. */
  async refresh(): Promise<void> {
    const controller = new AbortController()
    this.inflight.add(controller)
    try {
      await this.load(controller)
    } finally {
      this.inflight.delete(controller)
    }
  }

  /** Abort every pending read when the plugin unloads. */
  dispose(): void {
    for (const controller of this.inflight) controller.abort()
    this.inflight.clear()
  }

  private async load(controller: AbortController): Promise<void> {
    this.store.set({ ...this.store.getSnapshot(), phase: 'loading' })
    try {
      const response = await fetch(IM_SESSIONS_PATH, {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      })
      if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)
      const value: unknown = await response.json()
      const sessions = parseResponse(value)
      this.store.set({ phase: 'ready', sessions })
    } catch (error: unknown) {
      if (controller.signal.aborted) return
      this.store.set({
        phase: 'failed',
        sessions: this.store.getSnapshot().sessions,
        error: errorMessage(error),
      })
    }
  }
}

export type { ImSessionListResponse }
