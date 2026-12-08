import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addConnection, validate } from '../../../server/connections'
import { hostedEachTest } from '../../../server/fixtures/hosted'
import { run } from '../../../server/datasources'
import { writeRefusal } from '../../../studio/database'
import { POST } from './route'

// The statement is not run here: what the route asks of `run` is what is tested.
vi.mock('../../../server/datasources', async original => ({
  ...(await original<typeof import('../../../server/datasources')>()),
  run: vi.fn(async (_connection: unknown, _statement: string, _parameters: unknown, limit: number) => ({
    columns: [], rows: [], graph: { nodes: [], relationships: [] }, truncated: false, limit, milliseconds: 0,
  })),
}))

let home: string
const saved = { ...process.env }

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'studio-cypher-'))
  process.env.DRIVINE_STUDIO_HOME = home
  delete process.env.DATABASE_TYPE
  delete process.env.DRIVINE_STUDIO_ALLOWED_HOSTS
})

afterEach(async () => {
  process.env = { ...saved }
  await rm(home, { recursive: true, force: true })
})

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(new Request('http://localhost:5187/api/cypher', {
    method: 'POST',
    headers: { host: 'localhost:5187', origin: 'http://localhost:5187', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }))

const answer = async (response: Response) => ({ status: response.status, error: ((await response.json()) as { error: string }).error })

describe('POST /api/cypher', () => {
  it('refuses a page of another site before reading what it sent', async () => {
    expect((await post({ connection: 'x', statement: 'RETURN 1' }, { origin: 'https://example.com' })).status).toBe(403)
  })

  it.each([
    [{ statement: 'RETURN 1' }, 'Name a connection and give a statement.'],
    [{ connection: 'x' }, 'Name a connection and give a statement.'],
    [{ connection: 'x', statement: 'RETURN 1', parameters: [1] }, 'The parameters are a JSON object'],
    [{ connection: 'x', statement: 'RETURN 1', parameters: 'born' }, 'The parameters are a JSON object'],
    [{ connection: 'x', statement: 'RETURN 1', limit: 0 }, 'The limit is a whole number from 1 to 10000.'],
    [{ connection: 'x', statement: 'RETURN 1', limit: 10001 }, 'The limit is a whole number'],
    [{ connection: 'x', statement: 'RETURN 1', limit: 2.5 }, 'The limit is a whole number'],
    [{ connection: 'x', statement: 'RETURN 1', limit: '10' }, 'The limit is a whole number'],
  ])('refuses %j as a 400', async (body, error) => {
    const refused = await answer(await post(body))
    expect(refused.status).toBe(400)
    expect(refused.error).toContain(error)
  })

  it('lets a statement write only on a connection that allows writes', async () => {
    const neo4j = { name: 'Local', type: 'NEO4J', host: 'localhost', user: 'neo4j', password: 'secret' }
    const reads = await addConnection(validate(neo4j))
    const writes = await addConnection(validate({ ...neo4j, name: 'Writes', allowWrites: true }))
    vi.mocked(run).mockClear()
    // One that doesn't allow writes is told so before the statement is sent, and what to do about it.
    const refused = await post({ connection: reads.id, statement: 'CREATE (n)' })
    expect(refused.status).toBe(403)
    expect((await refused.json()).error).toBe('This connection is read-only. Open it in Connections and turn on Allow writes to make it writeable.')
    expect((await post({ connection: writes.id, statement: 'CREATE (n)', limit: 5 })).status).toBe(200)
    // What the browser sends cannot ask for writes: only the connection's own setting can.
    expect((await post({ connection: reads.id, statement: 'CREATE (n)', writes: true, allowWrites: true })).status).toBe(403)
    expect((await post({ connection: reads.id, statement: 'MATCH (n) RETURN n' })).status).toBe(200)
    // A read that only names a write, in a text or a comment, is sent; so is a procedure, which runs where it can't write.
    expect((await post({ connection: reads.id, statement: "MATCH (n) WHERE n.note = 'SET x' RETURN n // CREATE (m)" })).status).toBe(200)
    expect((await post({ connection: reads.id, statement: 'CALL db.labels() YIELD label RETURN label' })).status).toBe(200)
    expect(vi.mocked(run).mock.calls.map(([connection, , , limit, options]) => [connection.id, limit, options])).toEqual([
      [writes.id, 5, { writes: true }],
      [reads.id, 1000, { writes: false }],
      [reads.id, 1000, { writes: false }],
      [reads.id, 1000, { writes: false }],
    ])
  })

  it('says a write that committed is written, where what it returned can’t be made into JSON, so it isn’t run again', async () => {
    const neo4j = await addConnection(validate({ name: 'Writes', type: 'NEO4J', host: 'localhost', user: 'neo4j', password: 'secret', allowWrites: true }))
    // A value JSON has no form for, as text past the longest string V8 makes would be.
    const unreadable = { columns: ['n'], rows: [{ n: 1n }], graph: { nodes: [], relationships: [] }, truncated: false, limit: 1000, milliseconds: 0 }
    vi.mocked(run).mockResolvedValueOnce({ ...unreadable, written: { counts: { nodesCreated: 1 } } } as never)
    const written = await answer(await post({ connection: neo4j.id, statement: 'CREATE (n) RETURN 1 AS n' }))
    expect(written.error).toMatch(/^The statement was run, and what it writes is written, but what it returned can't be read: don't run it again\. \(.*BigInt/)
    // One that wrote nothing failed as it did: nothing is said to be written.
    vi.mocked(run).mockResolvedValueOnce(unreadable as never)
    const read = await answer(await post({ connection: neo4j.id, statement: 'RETURN 1 AS n' }))
    expect(read.error).toMatch(/BigInt/)
    expect(read.error).not.toMatch(/written/)
  })

  it('says there is no such connection', async () => {
    expect(await answer(await post({ connection: 'missing', statement: 'RETURN 1' }))).toEqual({ status: 400, error: 'There is no connection missing.' })
  })
})

describe('POST /api/cypher, hosted on a world\'s database', () => {
  hostedEachTest()
  // The world's database, as a Desk host gives it in Drivine's own variables, with every name one might think turns writes on.
  const WORLD_DB = {
    DATABASE_TYPE: 'NEO4J', DATABASE_HOST: 'localhost', DATABASE_PORT: '7687', DATABASE_USER: 'neo4j', DATABASE_PASSWORD: 'world-db-secret',
    DRIVINE_STUDIO_ALLOW_WRITES: 'true', DATABASE_ALLOW_WRITES: 'true', ALLOW_WRITES: 'true',
  }
  beforeEach(() => {
    Object.assign(process.env, WORLD_DB)
    delete process.env.DATABASE_READ_ONLY
  })

  it('runs a statement that reads on the world\'s connection read-only, whatever is asked', async () => {
    vi.mocked(run).mockClear()
    expect((await post({ connection: 'environment', statement: 'MATCH (n) RETURN n' })).status).toBe(200)
    expect((await post({ connection: 'environment', statement: 'MATCH (n) RETURN n', writes: true, allowWrites: true })).status).toBe(200)
    expect(vi.mocked(run).mock.calls.map(([connection, , , , options]) => [connection.id, options])).toEqual([
      ['environment', { writes: false }],
      ['environment', { writes: false }],
    ])
  })

  it('refuses a statement that writes on the world\'s connection before it is sent, saying it only reads', async () => {
    vi.mocked(run).mockClear()
    for (const statement of ['CREATE (n)', 'MATCH (n) SET n.x = 1', 'MATCH (n) DETACH DELETE n', 'MERGE (n:Person {name: "A"})']) {
      const answer = await post({ connection: 'environment', statement, writes: true, allowWrites: true })
      expect(answer.status, statement).toBe(403)
      expect((await answer.json()).error, statement).toBe(writeRefusal({ name: 'World graph (read-only)', source: 'environment' }))
    }
    expect(vi.mocked(run)).not.toHaveBeenCalled()
  })

  it('says the world\'s connection is read-only by design, with no switch to turn on', async () => {
    const answer = await post({ connection: 'environment', statement: 'CREATE (n)' })
    expect((await answer.json()).error).toBe('World graph (read-only) is read-only by design: it is the connection this studio was given, and the studio never writes to it.')
  })

  it('says so too where the environment\'s connection is set not to be read-only, as it still never writes', async () => {
    process.env.DATABASE_READ_ONLY = 'false'
    vi.mocked(run).mockClear()
    const answer = await post({ connection: 'environment', statement: 'CREATE (n)' })
    expect(answer.status).toBe(403)
    expect((await answer.json()).error).toMatch(/is read-only by design/)
    expect(vi.mocked(run)).not.toHaveBeenCalled()
  })

  it.each([
    ['MEMGRAPH', {}], ['FALKORDB', {}], ['NEPTUNE', {}], ['POSTGRES', { DATABASE_NAME: 'worlds' }],
    ['ORACLE', { DATABASE_NAME: 'FREEPDB1' }], ['SQLITE', { DATABASE_NAME: '/data/world.db', DATABASE_HOST: '' }],
  ] as const)('refuses a statement that writes on a read-only %s world as on Neo4j, before it is sent', async (type, more) => {
    Object.assign(process.env, { DATABASE_TYPE: type, ...more })
    try {
      vi.mocked(run).mockClear()
      const answer = await post({ connection: 'environment', statement: 'MATCH (n) SET n.x = 1', writes: true, allowWrites: true })
      expect(answer.status).toBe(403)
      expect((await answer.json()).error).toBe(writeRefusal({ name: 'World graph (read-only)', source: 'environment' }))
      expect(vi.mocked(run)).not.toHaveBeenCalled()
    } finally {
      for (const key of Object.keys(more)) delete process.env[key]
    }
  })

  it('lets a statement write on a connection the person added beside it, that allows writes', async () => {
    const own = await addConnection(validate({ name: 'Mine', type: 'NEO4J', host: 'localhost', allowWrites: true }))
    vi.mocked(run).mockClear()
    expect((await post({ connection: own.id, statement: 'CREATE (n)' })).status).toBe(200)
    expect(vi.mocked(run).mock.calls.map(([connection, , , , options]) => [connection.id, options])).toEqual([[own.id, { writes: true }]])
  })
})
