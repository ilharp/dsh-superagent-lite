import { z } from 'zod'
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { ImChatKey, ImMessageKey } from '@deepseek-ai/dsh-im'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { Domain } from '@deepseek-ai/dsh-storage-domain'

/** Durable mapping from a Worker Session to the Router task that created it. */
export interface WorkerRecord {
  sessionId: SessionId
  routerKey: string
  chatKey: ImChatKey
  triggerKey?: ImMessageKey
  workspaceId: WorkspaceId
  workspacePath: string
  title?: string
  createdAt: number
  updatedAt: number
  promptedAt?: number
  latestReport?: string
  latestReportAt?: number
}

const storedSessionId = z
  .string()
  .transform((value): SessionId => value as SessionId)
const storedWorkspaceId = z
  .string()
  .transform((value): WorkspaceId => value as WorkspaceId)
const storedChatKey = z
  .string()
  .transform((value): ImChatKey => value as ImChatKey)
const storedMessageKey = z
  .string()
  .transform((value): ImMessageKey => value as ImMessageKey)

const workerRecordSchema = z.object({
  sessionId: storedSessionId,
  routerKey: z.string(),
  chatKey: storedChatKey,
  triggerKey: z.exactOptional(storedMessageKey),
  workspaceId: storedWorkspaceId,
  workspacePath: z.string(),
  title: z.exactOptional(z.string()),
  createdAt: z.number(),
  updatedAt: z.number(),
  promptedAt: z.exactOptional(z.number()),
  latestReport: z.exactOptional(z.string()),
  latestReportAt: z.exactOptional(z.number()),
})

/** Storage declaration of the Worker mapping table in the `superagent_lite` domain. */
export const superagentLiteDomain = defineDomain({
  name: 'superagent_lite',
  version: 1,
  layout: 'single',
  tables: {
    workers: domainTable<SessionId, WorkerRecord>(workerRecordSchema),
  },
})

export type SuperagentLiteDomain = Domain<typeof superagentLiteDomain>

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Durable Worker mapping store owned by the Superagent Lite plugin. */
    superagentStore: WorkerStore
  }
}

/** Open-table Service around the `superagent_lite.workers` mapping. */
export class WorkerStore extends Service {
  static inject = ['storageDomain']

  private domain: SuperagentLiteDomain | undefined

  constructor(ctx: Context) {
    super(ctx, 'superagentStore')
  }

  protected async [Service.init](): Promise<void> {
    await this.ctx.effect(async () => {
      const domain = await this.ctx.storageDomain.open(superagentLiteDomain)
      this.domain = domain
      return async () => {
        this.domain = undefined
        await domain.close()
      }
    }, 'superagent-lite: worker store')
  }

  /** Whether the storage domain is currently open. */
  get isOpen(): boolean {
    return this.domain !== undefined
  }

  get(sessionId: SessionId): WorkerRecord | undefined {
    return this.table().get(sessionId)
  }

  has(sessionId: SessionId): boolean {
    return this.table().get(sessionId) !== undefined
  }

  all(): WorkerRecord[] {
    return [...this.table().entries()].map(([, record]) => record)
  }

  async put(record: WorkerRecord): Promise<void> {
    await this.table().put(record.sessionId, record)
  }

  async update(
    sessionId: SessionId,
    update: (record: WorkerRecord) => WorkerRecord,
  ): Promise<WorkerRecord> {
    return await this.table().update(sessionId, update)
  }

  private table() {
    if (this.domain === undefined)
      throw new Error('superagent-lite worker store is not open')
    return this.domain.table('workers')
  }
}
