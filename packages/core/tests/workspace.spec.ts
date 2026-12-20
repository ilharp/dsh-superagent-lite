import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceManager } from '../src/workspace.ts'
import { FakeRegistry, wid } from './fakes.ts'

const temps: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'sal-workspace-'))
  temps.push(dir)
  return dir
}

afterEach(async () => {
  while (temps.length > 0) {
    const dir = temps.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

function manager(
  registry = new FakeRegistry(),
  options: { platform?: NodeJS.Platform; home?: string } = {},
): WorkspaceManager {
  return new WorkspaceManager(registry.asRegistry(), options)
}

describe('WorkspaceManager', () => {
  it('resolves by id, absolute path, and unique title', async () => {
    const dir = await tempDir()
    const registry = new FakeRegistry()
    const first = await registry.create(dir, 'Project A')
    const second = await registry.create(join(dir, 'other'), 'Project B')
    const ws = manager(registry)
    await expect(
      ws.resolve(first.id, { create: false }),
    ).resolves.toMatchObject({ workspace: first, created: false })
    await expect(ws.resolve(dir, { create: false })).resolves.toMatchObject({
      workspace: first,
      created: false,
    })
    await expect(
      ws.resolve('Project B', { create: false }),
    ).resolves.toMatchObject({ workspace: second, created: false })
  })

  it('reports ambiguous titles with candidates', async () => {
    const registry = new FakeRegistry()
    await registry.create('/tmp/a', 'same')
    await registry.create('/tmp/b', 'same')
    await expect(
      manager(registry).resolve('same', { create: false }),
    ).rejects.toMatchObject({
      code: 'workspace_ambiguous',
    })
  })

  it('rejects relative paths that match no title', async () => {
    await expect(
      manager().resolve('relative/path', { create: true }),
    ).rejects.toMatchObject({
      code: 'workspace_invalid_path',
    })
  })

  it('rejects empty and file paths', async () => {
    const dir = await tempDir()
    const file = join(dir, 'file.txt')
    await writeFile(file, 'x')
    const ws = manager()
    await expect(ws.resolve('   ', { create: true })).rejects.toMatchObject({
      code: 'workspace_invalid_path',
    })
    await expect(ws.resolve(file, { create: true })).rejects.toMatchObject({
      code: 'workspace_invalid_path',
    })
  })

  it('lazily creates missing directories and registers them', async () => {
    const parent = await tempDir()
    const target = join(parent, 'new-project')
    const registry = new FakeRegistry()
    const resolved = await manager(registry).resolve(target, { create: true })
    expect(resolved.created).toBe(true)
    expect(resolved.workspace.path).toBe(target)
    expect(resolved.workspace.title).toBe('new-project')
    expect(registry.items).toHaveLength(1)
    const again = await manager(registry).resolve(target, { create: true })
    expect(again.created).toBe(false)
    expect(again.workspace.id).toBe(resolved.workspace.id)
  })

  it('registers an existing unregistered directory and reuses an existing registration', async () => {
    const dir = await tempDir()
    const registry = new FakeRegistry()
    const target = join(dir, 'existing')
    await mkdir(target)
    const resolved = await manager(registry).resolve(target, { create: true })
    expect(resolved.created).toBe(true)
    expect(resolved.workspace.path).toBe(target)
    const reused = await manager(registry).resolve(target, { create: false })
    expect(reused.created).toBe(false)
    expect(reused.workspace.id).toBe(resolved.workspace.id)
  })

  it('does not create a missing path when create is false', async () => {
    const parent = await tempDir()
    const registry = new FakeRegistry()
    await expect(
      manager(registry).resolve(join(parent, 'missing'), { create: false }),
    ).rejects.toMatchObject({
      code: 'workspace_not_found',
    })
    expect(registry.items).toHaveLength(0)
  })

  it('resolves a registered Workspace whose directory has gone missing', async () => {
    const dir = await tempDir()
    const target = join(dir, 'removed-later')
    const registry = new FakeRegistry()
    const created = await manager(registry).resolve(target, { create: true })
    await rm(target, { recursive: true, force: true })
    const resolved = await manager(registry).resolve(target, { create: false })
    expect(resolved.created).toBe(false)
    expect(resolved.workspace.id).toBe(created.workspace.id)
    const createdAgain = await manager(registry).resolve(target, {
      create: true,
    })
    expect(createdAgain.created).toBe(false)
    expect(createdAgain.workspace.id).toBe(created.workspace.id)
  })

  it('serializes concurrent creations of the same path', async () => {
    const parent = await tempDir()
    const target = join(parent, 'concurrent')
    const registry = new FakeRegistry()
    const ws = manager(registry)
    const [left, right] = await Promise.all([
      ws.resolve(target, { create: true }),
      ws.resolve(target, { create: true }),
    ])
    expect(left.workspace.id).toBe(right.workspace.id)
    expect(left.created !== right.created).toBe(true)
    expect(registry.items).toHaveLength(1)
  })

  it('expands a leading tilde in paths', async () => {
    const dir = await tempDir()
    const registry = new FakeRegistry()
    await registry.create(dir, 'Home')
    const ws = manager(registry, { home: dir })
    const resolved = await ws.resolve('~', { create: false })
    expect(resolved.created).toBe(false)
    expect(resolved.workspace.path).toBe(dir)
  })

  it('treats paths case-insensitively on Windows', async () => {
    if (process.platform !== 'win32') return
    const dir = await tempDir()
    const registry = new FakeRegistry()
    const created = await manager(registry, { platform: 'win32' }).resolve(
      dir,
      { create: true },
    )
    const upper = dir.toUpperCase()
    const resolved = await manager(registry, { platform: 'win32' }).resolve(
      upper,
      { create: false },
    )
    expect(resolved.workspace.id).toBe(created.workspace.id)
    expect(registry.items).toHaveLength(1)
  })

  it('keeps distinct workspaces distinct', async () => {
    const parent = await tempDir()
    const registry = new FakeRegistry()
    const ws = manager(registry)
    const first = await ws.resolve(join(parent, 'one'), { create: true })
    const second = await ws.resolve(join(parent, 'two'), { create: true })
    expect(first.workspace.path).not.toBe(second.workspace.path)
    expect(registry.items).toHaveLength(2)
    expect(registry.get(wid(String(first.workspace.id)))).toBeDefined()
  })
})
