import { link as hardLink, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '../app/api/connections/open-file/route'
import { hostedEnv } from './fixtures/hosted'
import { owner } from './fixtures/sqliteOwner'
import { addConnection, ConnectionError, listConnections } from './connections'
import { graphsIn, openFile } from './openFile'

let home: string
const saved = { ...process.env }

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'studio-open-file-'))
  process.env.DRIVINE_STUDIO_HOME = join(home, 'studio')
  delete process.env.DATABASE_TYPE
})

afterEach(async () => {
  vi.restoreAllMocks()
  process.env = { ...saved }
  await rm(home, { recursive: true, force: true })
})

/** A SQLite file in the test's folder, with a node and an edge table for each graph named, and any other tables. */
const sqliteFile = (name: string, graphs: string[], others: string[] = []): string => {
  const path = join(home, name)
  const db = new DatabaseSync(path)
  for (const graph of graphs) db.exec(`CREATE TABLE ${graph}_node (id TEXT); CREATE TABLE ${graph}_edge (id TEXT)`)
  for (const table of others) db.exec(`CREATE TABLE ${table} (id TEXT)`)
  db.close()
  return path
}

describe('graphsIn', () => {
  it('names each graph with both its node and edge tables, sorted', async () => {
    expect(await graphsIn(sqliteFile('store.db', ['orders', 'drivine', 'audit'], ['lonely_node', 'settings']))).toEqual(['audit', 'drivine', 'orders'])
  })

  it('is empty for a SQLite file with no Drivine graph', async () => {
    expect(await graphsIn(sqliteFile('plain.db', [], ['customers', 'only_edge']))).toEqual([])
  })

  it('names no graph for tables called only _node and _edge', async () => {
    expect(await graphsIn(sqliteFile('bare.db', [], ['_node', '_edge']))).toEqual([])
  })

  it('refuses a file that isn\'t SQLite, and leaves it as it was', async () => {
    const path = join(home, 'notes.db')
    await writeFile(path, 'not a database, only some text that is long enough to have a header')
    await expect(graphsIn(path)).rejects.toThrow(/^Didn't open notes\.db: Studio can't read it as a SQLite file\. Check that it is a SQLite database you can read\.$/)
    expect(await readFile(path, 'utf8')).toBe('not a database, only some text that is long enough to have a header')
  })

  it("writes SQLite's own reason for refusing a file to the log, with the file's whole path", async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const path = join(home, 'notes.db')
    await writeFile(path, 'not a database, only some text that is long enough to have a header')
    await expect(graphsIn(path)).rejects.toThrow(ConnectionError)
    expect(warned).toHaveBeenCalledWith(`Drivine Studio: didn't open ${path} as a SQLite file: file is not a database`)
  })
})

describe('openFile', () => {
  it('adds a read-only connection named after the file, on its first graph', async () => {
    const path = sqliteFile('store.db', ['orders', 'audit'])
    const opened = await openFile(path)
    expect(opened).toMatchObject({ graph: 'audit', others: ['orders'], reused: false, missing: false })
    expect(opened.connection).toMatchObject({ name: 'store.db', type: 'SQLITE', graph: 'audit', source: 'studio' })
    expect(opened.connection).not.toHaveProperty('allowWrites')
    expect(await listConnections()).toEqual([opened.connection])
  })

  it("opens on Drivine's own graph where the file has it, as an application naming no graph writes there", async () => {
    const opened = await openFile(sqliteFile('store.db', ['audit', 'drivine', 'orders']))
    expect(opened).toMatchObject({ graph: 'drivine', others: ['audit', 'orders'] })
    expect(opened.connection.graph).toBe('drivine')
  })

  it('reuses the connection to the same file by another name, as a Mac\'s disk reads Store.db as store.db', async () => {
    // A hard link: two real paths to one file, as the two cases of one name are on a disk that ignores case.
    const path = sqliteFile('store.db', ['drivine'])
    const known = await addConnection({ name: 'My store', type: 'SQLITE', host: '', database: path, graph: 'drivine' })
    const other = join(home, 'Store-again.db')
    await hardLink(path, other)
    const opened = await openFile(other)
    expect(opened).toMatchObject({ reused: true })
    expect(opened.connection).toEqual(known)
    expect(await listConnections()).toHaveLength(1)
  })

  it('reuses the connection already pointing at the file, by its real path, adding none', async () => {
    const path = sqliteFile('store.db', ['drivine', 'orders'])
    const known = await addConnection({ name: 'My store', type: 'SQLITE', host: '', database: path, graph: 'orders', allowWrites: true })
    const link = join(home, 'link.db')
    await symlink(path, link)
    const opened = await openFile(link)
    expect(opened).toMatchObject({ graph: 'orders', others: ['drivine'], reused: true, missing: false })
    // As the person left it, writes and all: reusing it changes nothing of theirs.
    expect(opened.connection).toEqual(known)
    expect(await listConnections()).toHaveLength(1)
  })

  it('keeps a reused connection\'s graph where the file lacks it, and says so', async () => {
    const path = sqliteFile('store.db', ['audit'])
    await addConnection({ name: 'My store', type: 'SQLITE', host: '', database: path, graph: 'gone' })
    expect(await openFile(path)).toMatchObject({ graph: 'gone', others: ['audit'], reused: true, missing: true })
  })

  it('reads drivine on a reused connection that names no graph', async () => {
    const path = sqliteFile('store.db', ['drivine', 'orders'])
    await addConnection({ name: 'My store', type: 'SQLITE', host: '', database: path })
    expect(await openFile(path)).toMatchObject({ graph: 'drivine', others: ['orders'], reused: true, missing: false })
  })

  it('reuses no connection of another type that names the same path', async () => {
    const path = sqliteFile('store.db', ['drivine'])
    const other = await addConnection({ name: 'Postgres', type: 'POSTGRES', host: 'localhost', database: path })
    const opened = await openFile(path)
    expect(opened).toMatchObject({ reused: false, graph: 'drivine' })
    expect(opened.connection.id).not.toBe(other.id)
    expect(await listConnections()).toHaveLength(2)
  })

  it('opens the same file on the same connection the second time', async () => {
    const path = sqliteFile('store.db', ['drivine'])
    const first = await openFile(path)
    const second = await openFile(path)
    expect(second).toMatchObject({ reused: true, graph: 'drivine', others: [] })
    expect(second.connection.id).toBe(first.connection.id)
    expect(await listConnections()).toHaveLength(1)
  })

  it('says whether another application has the file open, on a connection it adds or one it reuses (#251)', async () => {
    expect(await openFile(sqliteFile('quiet.db', ['drivine']))).toMatchObject({ reused: false, inUse: false })
    const path = sqliteFile('store.db', ['drivine'])
    const held = await owner(path)
    try {
      expect(await openFile(path)).toMatchObject({ reused: false, inUse: true })
      expect(await openFile(path)).toMatchObject({ reused: true, inUse: true })
    } finally {
      await held.close()
    }
  })

  it('refuses a file with no Drivine graph, saying so, and adds no connection', async () => {
    const path = sqliteFile('plain.db', [], ['customers'])
    await expect(openFile(path)).rejects.toThrow(new ConnectionError(
      'Didn\'t open plain.db: it holds no Drivine graph, which is a pair of tables named <graph>_node and <graph>_edge. Open a file that an application using Drivine wrote.',
    ))
    expect(await listConnections()).toEqual([])
  })

  it('refuses a path that isn\'t there, or isn\'t whole', async () => {
    await expect(openFile(join(home, 'gone.db'))).rejects.toThrow(/^Didn't open .*gone\.db: there is no file there\.$/)
    await expect(openFile('store.db')).rejects.toThrow('Give the whole path of the SQLite file to open.')
    await expect(openFile(undefined)).rejects.toThrow('Give the whole path of the SQLite file to open.')
    await expect(openFile(home)).rejects.toThrow(/: there is no file there\.$/)
  })
})

describe('POST /api/connections/open-file', () => {
  const request = (body: unknown, headers: Record<string, string> = {}) =>
    new Request('http://localhost:5187/api/connections/open-file', {
      method: 'POST',
      headers: { host: 'localhost:5187', 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })

  it('answers with the connection, without its password, and the file\'s graphs', async () => {
    const response = await POST(request({ path: sqliteFile('store.db', ['drivine', 'orders']) }))
    expect(response.status).toBe(200)
    const answer = (await response.json()) as Record<string, unknown>
    expect(answer).toMatchObject({ graph: 'drivine', others: ['orders'], reused: false, connection: { name: 'store.db', hasPassword: false } })
  })

  it('says why a file can\'t be opened, as a 400', async () => {
    const response = await POST(request({ path: sqliteFile('plain.db', []) }))
    expect(response.status).toBe(400)
    expect(((await response.json()) as { error: string }).error).toMatch(/^Didn't open plain\.db: it holds no Drivine graph/)
  })

  it('opens nothing for a page of another site', async () => {
    const response = await POST(request({ path: sqliteFile('store.db', ['drivine']) }, { origin: 'https://example.com' }))
    expect(response.status).toBe(403)
    expect(await listConnections()).toEqual([])
  })

  it('opens nothing where the studio is hosted', async () => {
    Object.assign(process.env, hostedEnv())
    const response = await POST(request({ path: sqliteFile('store.db', ['drivine']) }))
    expect(response.status).toBe(404)
    expect(((await response.json()) as { error: string }).error).toBe('A hosted studio opens no file.')
    expect(await listConnections()).toEqual([])
  })

  it('asks for the path where the body names none, or isn\'t JSON', async () => {
    for (const given of [request(null), new Request('http://localhost:5187/api/connections/open-file', { method: 'POST', headers: { host: 'localhost:5187' }, body: 'store.db' })]) {
      const response = await POST(given)
      expect(response.status).toBe(400)
      expect(((await response.json()) as { error: string }).error).toBe('Give the whole path of the SQLite file to open.')
    }
  })
})
