import { stat, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { realpathNormalize, WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { Workspace, WorkspaceRegistry } from '@deepseek-ai/dsh-workspace'
import { SuperagentError } from './errors.ts'

/** A resolved Workspace and whether this call created its registration. */
export interface WorkspaceResolution {
  workspace: Workspace
  /** Whether the Workspace registration was newly created by this call. */
  created: boolean
}

/** Optional path environment of the Workspace resolver; production uses the current process defaults. */
export interface WorkspaceManagerOptions {
  platform?: NodeJS.Platform
  home?: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isNotFound(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/** Resolve, list, and lazily create Workspaces from user-supplied ids, paths, or titles. */
export class WorkspaceManager {
  private readonly platform: NodeJS.Platform
  private readonly home: string
  private creationChain: Promise<void> = Promise.resolve()

  constructor(
    private readonly registry: Pick<
      WorkspaceRegistry,
      'list' | 'get' | 'create'
    >,
    options: WorkspaceManagerOptions = {},
  ) {
    this.platform = options.platform ?? process.platform
    this.home = options.home ?? homedir()
  }

  list(): Workspace[] {
    return this.registry.list()
  }

  /**
   * Resolve one workspace argument: exact id, canonical absolute path, unique exact title, or an absolute path
   * created on demand when `create` is true.
   * @param input - raw workspace argument from the tool call.
   * @param options.create - whether an unmatched absolute path may create a Workspace registration.
   * @returns the resolved Workspace and whether this call created it.
   */
  async resolve(
    input: string,
    options: { create: boolean },
  ): Promise<WorkspaceResolution> {
    const value = input.trim()
    if (value === '') {
      throw new SuperagentError(
        'workspace_invalid_path',
        'workspace must not be empty; pass a workspace id, an absolute path, or a unique title.',
      )
    }
    const byId = this.registry.get(WorkspaceId(value))
    if (byId !== undefined) return { workspace: byId, created: false }

    const expanded = this.expandHome(value)
    if (isAbsolute(expanded)) {
      return await this.resolveAbsolute(resolve(expanded), options.create)
    }

    const byTitle = this.registry
      .list()
      .filter((workspace) => workspace.title === value)
    if (byTitle.length > 1) {
      const candidates = byTitle
        .map(
          (workspace) =>
            `${workspace.id} (${workspace.title}) ${workspace.path}`,
        )
        .join('; ')
      throw new SuperagentError(
        'workspace_ambiguous',
        `workspace title ${JSON.stringify(value)} matches multiple workspaces: ${candidates}. Pass the workspace id or an absolute path.`,
      )
    }
    const unique = byTitle[0]
    if (unique !== undefined) return { workspace: unique, created: false }
    throw new SuperagentError(
      'workspace_invalid_path',
      `workspace ${JSON.stringify(value)} is not a known id or title and is not an absolute path. Pass a workspace id, an absolute path, or a unique exact title.`,
    )
  }

  private expandHome(value: string): string {
    if (value === '~') return this.home
    if (value.startsWith('~/') || value.startsWith('~\\'))
      return join(this.home, value.slice(2))
    return value
  }

  private async resolveAbsolute(
    absolute: string,
    create: boolean,
  ): Promise<WorkspaceResolution> {
    let existingInfo
    let inspectError: unknown
    try {
      existingInfo = await stat(absolute)
    } catch (error) {
      if (isNotFound(error)) existingInfo = undefined
      else inspectError = error
    }
    if (existingInfo !== undefined && !existingInfo.isDirectory()) {
      throw new SuperagentError(
        'workspace_invalid_path',
        `workspace path ${absolute} exists but is not a directory.`,
      )
    }
    if (existingInfo !== undefined) {
      let canonical: string
      try {
        canonical = await realpathNormalize(absolute)
      } catch (error) {
        throw new SuperagentError(
          'workspace_invalid_path',
          `cannot resolve workspace path ${absolute}: ${errorMessage(error)}`,
          { cause: error },
        )
      }
      const known = this.findByCanonical(canonical)
      if (known !== undefined) return { workspace: known, created: false }
      if (!create) {
        throw new SuperagentError(
          'workspace_not_found',
          `workspace directory ${absolute} exists but is not registered.`,
        )
      }
      return await this.serialCreate(absolute)
    }
    const lexical = this.findByLexicalPath(absolute)
    if (lexical !== undefined) return { workspace: lexical, created: false }
    if (inspectError !== undefined) {
      throw new SuperagentError(
        'workspace_invalid_path',
        `cannot inspect workspace path ${absolute}: ${errorMessage(inspectError)}`,
        { cause: inspectError },
      )
    }
    if (!create) {
      throw new SuperagentError(
        'workspace_not_found',
        `workspace path ${absolute} does not exist and is not registered.`,
      )
    }
    return await this.serialCreate(absolute)
  }

  private serialCreate(absolute: string): Promise<WorkspaceResolution> {
    const operation = async (): Promise<WorkspaceResolution> => {
      const canonical = await this.prepareCreatedPath(absolute)
      const known = this.findByCanonical(canonical)
      if (known !== undefined) return { workspace: known, created: false }
      try {
        const before = new Set(
          this.registry.list().map((workspace) => workspace.id),
        )
        const workspace = await this.registry.create(canonical)
        return { workspace, created: !before.has(workspace.id) }
      } catch (error) {
        throw new SuperagentError(
          'workspace_create_failed',
          `failed to register workspace at ${canonical}: ${errorMessage(error)}`,
          { cause: error },
        )
      }
    }
    const next = this.creationChain.then(operation, operation)
    this.creationChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private async prepareCreatedPath(absolute: string): Promise<string> {
    let info
    try {
      info = await stat(absolute)
    } catch (error) {
      if (!isNotFound(error)) {
        throw new SuperagentError(
          'workspace_create_failed',
          `cannot inspect workspace path ${absolute}: ${errorMessage(error)}`,
          { cause: error },
        )
      }
    }
    if (info !== undefined && !info.isDirectory()) {
      throw new SuperagentError(
        'workspace_invalid_path',
        `workspace path ${absolute} exists but is not a directory.`,
      )
    }
    if (info === undefined) {
      try {
        await mkdir(absolute, { recursive: true })
      } catch (error) {
        throw new SuperagentError(
          'workspace_create_failed',
          `failed to create workspace directory ${absolute}: ${errorMessage(error)}`,
          { cause: error },
        )
      }
    }
    try {
      return await realpathNormalize(absolute)
    } catch (error) {
      throw new SuperagentError(
        'workspace_create_failed',
        `failed to resolve workspace directory ${absolute}: ${errorMessage(error)}`,
        { cause: error },
      )
    }
  }

  private findByCanonical(canonical: string): Workspace | undefined {
    const key = this.pathKey(canonical)
    return this.registry
      .list()
      .find((workspace) => this.pathKey(workspace.path) === key)
  }

  private findByLexicalPath(absolute: string): Workspace | undefined {
    const key = this.pathKey(absolute)
    return this.registry
      .list()
      .find((workspace) => this.pathKey(workspace.path) === key)
  }

  private pathKey(path: string): string {
    const stripped = path.replace(/[\\/]+$/u, '') || path
    return this.platform === 'win32' ? stripped.toLowerCase() : stripped
  }
}
