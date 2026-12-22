import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { owner, shm, wal } from './fixtures/sqliteOwner'
import type { Owner } from './fixtures/sqliteOwner'
import { graphsIn } from './openFile'
import { COPY_TRIES, inUse, inUseRefusal, readFrom, RETIRED_AFTER_MS, walMode } from './sqliteSnapshot'

// Its copyFile, so that a test can have the file change while it is copied: delegates to the real one otherwise.
vi.mock('node:fs/promises', async original => {
  const real = await original<typeof import('node:fs/promises')>()
  return { ...real, copyFile: vi.fn(real.copyFile) }
})

let dir: string
let made = 0
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'studio-snapshot-'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const owners: Owner[] = []
afterEach(async () => {
  vi.mocked(copyFile).mockReset()
  const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(copyFile).mockImplementation(real.copyFile)
  await Promise.all(owners.splice(0).map(it => it.close()))
})

/** A database with a Drivine graph's tables, held open in WAL mode by another process with a row committed. */
async function held(): Promise<{ path: string; owner: Owner }> {
  const path = join(dir, `live-${++made}.db`)
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE drivine_node (id TEXT); CREATE TABLE drivine_edge (id TEXT)')
  db.close()
  const it = await owner(path)
  owners.push(it)
  return { path, owner: it }
}

/** How many rows of `t` the copy (or file) at `path` has, read as Studio reads: read-only. */
const rows = (path: string): number => {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return Number((db.prepare('SELECT count(*) AS n FROM t').get() as { n: number }).n)
  } finally {
    db.close()
  }
}

describe('readFrom, for a file another process holds open in WAL mode (#251)', () => {
  it("reads a copy, and leaves the owner's -shm and -wal as they were, byte for byte", async () => {
    const { path } = await held()
    const before = { shm: shm(path), wal: wal(path) }
    const read = await readFrom(path)
    expect(rows(read.path)).toBe(1)
    expect(await graphsIn(path)).toEqual(['drivine'])
    // A reader joining the owner's WAL, even read-only, writes its read marks here.
    expect({ shm: shm(path), wal: wal(path) }).toEqual(before)
    expect(read).toMatchObject({ copy: true })
    expect(read.path).not.toBe(path)
  })

  it('takes the copy again once the file has changed, and sees what was committed since', async () => {
    const { path, owner: it } = await held()
    const first = await readFrom(path)
    expect(await readFrom(path)).toEqual(first)
    await it.write()
    const second = await readFrom(path)
    expect(second.path).not.toBe(first.path)
    expect(rows(second.path)).toBe(2)
  })

  it('takes one copy for reads asked for together', async () => {
    const { path } = await held()
    const [a, b] = await Promise.all([readFrom(path), readFrom(path)])
    expect(a).toEqual(b)
    expect(vi.mocked(copyFile).mock.calls.filter(([from]) => from === path)).toHaveLength(1)
  })

  it('takes the copy again where the file changed while it was copied', async () => {
    const { path } = await held()
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    // The owner's log, written to as the database is copied: a change the copy may have missed half of.
    vi.mocked(copyFile).mockImplementationOnce(async (from, to, mode) => {
      await real.copyFile(from, to, mode)
      utimesSync(`${path}-wal`, new Date(), new Date(Date.now() + 5000))
    })
    const read = await readFrom(path)
    expect(rows(read.path)).toBe(1)
    // The database and its log, twice: once for the copy given up, once for the copy kept.
    expect(vi.mocked(copyFile).mock.calls.filter(([from]) => String(from).startsWith(path))).toHaveLength(4)
  })

  it('says so, and reads nothing, where the file changes every time it is copied', async () => {
    const { path } = await held()
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    let tick = 0
    vi.mocked(copyFile).mockImplementation(async (from, to, mode) => {
      await real.copyFile(from, to, mode)
      utimesSync(`${path}-wal`, new Date(), new Date(Date.now() + 5000 + ++tick * 1000))
    })
    await expect(readFrom(path)).rejects.toThrow(
      /^Didn't read live-\d+\.db: another application is writing to it too often for Studio to take a copy of it to read\. Try again in a moment\.$/,
    )
    expect(vi.mocked(copyFile).mock.calls.filter(([from]) => from === path)).toHaveLength(COPY_TRIES)
    // Said as it is when the file is opened, not as a file Studio can't read as SQLite's.
    await expect(graphsIn(path)).rejects.toThrow(/^Didn't read live-\d+\.db: another application is writing to it too often/)
  })

  it('leaves nothing of a copy it could not finish, and says why', async () => {
    const { path } = await held()
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.mocked(copyFile).mockImplementation(async (from, to, mode) => {
      if (String(from).endsWith('-wal')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
      await real.copyFile(from, to, mode)
    })
    await expect(readFrom(path)).rejects.toThrow('EACCES')
    const to = vi.mocked(copyFile).mock.calls.find(([from]) => from === path)?.[1]
    expect(to).toBeDefined()
    expect(existsSync(dirname(String(to)))).toBe(false)
  })

  it('removes a copy a newer one replaced a while later, not at once, as a read may have been given its path', async () => {
    const { path, owner: it } = await held()
    const first = await readFrom(path)
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    let second
    try {
      await it.write()
      second = await readFrom(path)
      expect(rows(first.path)).toBe(1)
      vi.advanceTimersByTime(RETIRED_AFTER_MS)
    } finally {
      vi.useRealTimers()
    }
    await vi.waitFor(() => expect(existsSync(dirname(first.path))).toBe(false))
    expect(rows(second.path)).toBe(2)
  })
})

describe('readFrom, for a file no other process has open (#251)', () => {
  it('reads a file in rollback-journal mode, with nothing beside it, where it is', async () => {
    const path = join(dir, `plain-${++made}.db`)
    const db = new DatabaseSync(path)
    db.exec('CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1)')
    db.close()
    expect(await walMode(path)).toBe(false)
    expect(await readFrom(path)).toEqual({ path, copy: false })
  })

  it('reads a database in WAL mode from a copy all the same, as another may open it meanwhile, and leaves no -wal or -shm beside it', async () => {
    const path = join(dir, `closed-${++made}.db`)
    const db = new DatabaseSync(path)
    db.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1)')
    db.close()
    expect(await walMode(path)).toBe(true)
    expect(await inUse(path)).toBe(false)
    const read = await readFrom(path)
    expect(read.copy).toBe(true)
    expect(rows(read.path)).toBe(1)
    expect(existsSync(`${path}-wal`) || existsSync(`${path}-shm`)).toBe(false)
  })

  it("takes a file that isn't SQLite's for none in WAL mode, for SQLite to refuse where it is", async () => {
    const path = join(dir, `notes-${++made}.db`)
    writeFileSync(path, 'SQLite format 3 is not what this says')
    expect(await walMode(path)).toBe(false)
    expect(await walMode(join(dir, 'not-there.db'))).toBe(false)
  })
})

describe('inUseRefusal (#251)', () => {
  it('says why Studio writes nothing to a file another application has open, and what to do', async () => {
    const { path } = await held()
    expect(await inUseRefusal(path, 'write to')).toMatch(
      /^Didn't write to live-\d+\.db: another application has it open, as its -wal or -shm file beside it says, and Studio writing to it then could crash that application\. Studio reads it from a copy meanwhile\. Write through that application, or close it first\.$/,
    )
  })

  it('takes a file with only a -shm beside it for one another application has open, and reads it from a copy', async () => {
    const path = join(dir, `shm-${++made}.db`)
    const db = new DatabaseSync(path)
    db.exec('CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1)')
    db.close()
    writeFileSync(`${path}-shm`, '')
    expect(await walMode(path)).toBe(false)
    expect(await inUse(path)).toBe(true)
    expect(await inUseRefusal(path, 'write to')).toMatch(/^Didn't write to shm-\d+\.db: another application has it open/)
    const read = await readFrom(path)
    expect(read.copy).toBe(true)
    expect(rows(read.path)).toBe(1)
  })

  it('has nothing to say of a file no one has open', async () => {
    const path = join(dir, `quiet-${++made}.db`)
    new DatabaseSync(path).close()
    expect(await inUseRefusal(path, 'write to')).toBeUndefined()
  })
})
