import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addConnection, validate } from '../../../../../server/connections'
import * as datasources from '../../../../../server/datasources'
import * as sqlRun from '../../../../../server/sqlRun'
import { POST } from './route'

/*
 * Everything that connects to a database or runs a statement, made to fail the test if called: comparing the stores
 * only compiles. Nothing listens at the connections' ports either, so a connection made would fail too.
 */
const { ran } = vi.hoisted(() => ({
  ran: (name: string) => vi.fn(() => { throw new Error(`${name} was called: comparing the stores ran something`) }),
}))
vi.mock('../../../../../server/datasources', async original => {
  const real = await original<typeof import('../../../../../server/datasources')>()
  return { ...real, providerFor: ran('providerFor'), run: ran('run'), readRows: ran('readRows'), readSql: ran('readSql'), writing: ran('writing') }
})
vi.mock('../../../../../server/sqlRun', async original => {
  const real = await original<typeof import('../../../../../server/sqlRun')>()
  return { ...real, runSqlCypher: ran('runSqlCypher') }
})

let home: string
const saved = { ...process.env }

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'studio-cypher-compare-'))
  process.env.DRIVINE_STUDIO_HOME = home
  delete process.env.DATABASE_TYPE
  delete process.env.DRIVINE_STUDIO_ALLOWED_HOSTS
})

afterEach(async () => {
  process.env = { ...saved }
  await rm(home, { recursive: true, force: true })
})

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(new Request('http://localhost:5187/api/cypher/sql/compare', {
    method: 'POST',
    headers: { host: 'localhost:5187', origin: 'http://localhost:5187', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }))

type Compared = { stores: ({ store: string; sql: string } | { store: string; refusal: string })[] }
const postgres = { name: 'Pg', type: 'POSTGRES', host: 'localhost', port: 1, user: 'postgres', password: 'secret', database: 'studio' }

describe('POST /api/cypher/sql/compare', () => {
  it('refuses a page of another site before reading what it sent', async () => {
    expect((await post({ statement: 'RETURN 1' }, { origin: 'https://example.com' })).status).toBe(403)
  })

  it.each([
    [{}, 'Give a statement'],
    [{ statement: 'RETURN 1', connection: 7 }, 'Give a statement'],
    [{ statement: 'RETURN 1', parameters: [1] }, 'The parameters are a JSON object'],
    [{ statement: 'RETURN 1', connection: 'missing' }, 'There is no connection missing.'],
  ])('refuses %j as a 400', async (body, error) => {
    const response = await post(body)
    expect(response.status).toBe(400)
    expect(((await response.json()) as { error: string }).error).toContain(error)
  })

  it('gives the SQL on Postgres, Oracle and SQLite, with no connection, on the graph Drivine reads where none is named', async () => {
    const response = await post({ statement: 'MATCH (p:Person {name: $name}) RETURN p.name AS n', parameters: { name: 'Ada' } })
    expect(response.status).toBe(200)
    const { stores } = (await response.json()) as Compared
    expect(stores.map(it => it.store)).toEqual(['POSTGRES', 'ORACLE', 'SQLITE'])
    for (const it of stores) {
      if (!('sql' in it)) throw new Error(`${it.store} refused it: ${it.refusal}`)
      expect(it.sql).toMatch(/drivine_node/i)
      expect(it.sql).not.toContain('Ada')
    }
  })

  it('reads the connection’s graph name and nothing else of it, a graph engine’s too', async () => {
    const pg = await addConnection(validate({ ...postgres, graph: 'people' }))
    const { stores } = (await (await post({ connection: pg.id, statement: 'MATCH (n) RETURN n' })).json()) as Compared
    expect(stores.every(it => 'sql' in it && /people_node/i.test(it.sql))).toBe(true)
    const neo4j = await addConnection(validate({ name: 'Local', type: 'NEO4J', host: 'localhost', port: 1, user: 'neo4j', password: 'secret' }))
    expect(((await (await post({ connection: neo4j.id, statement: 'MATCH (n) RETURN n' })).json()) as Compared).stores).toHaveLength(3)
  })

  it('gives each store’s refusal in its words where one refuses what the others compile', async () => {
    const { stores } = (await (await post({ statement: 'MATCH (a:Person) ((x)-[:KNOWS]->(y) WHERE y.born > a.born)+ (b) RETURN b' })).json()) as Compared
    expect(stores.map(it => ('refusal' in it ? it.refusal : 'compiled'))).toEqual(['compiled', expect.stringMatching(/^On Oracle, /) as string, 'compiled'])
  })

  it('runs nothing, whatever the statement: a write, and one that would never end, are only compiled', async () => {
    const pg = await addConnection(validate({ ...postgres, allowWrites: true }))
    for (const statement of ['CREATE (:Cat {name: "Tom"})', 'MATCH (n) DETACH DELETE n', 'UNWIND range(1, 100000000) AS x RETURN count(x) AS n']) {
      expect((await post({ connection: pg.id, statement })).status).toBe(200)
    }
    for (const fn of [datasources.providerFor, datasources.run, datasources.readRows, datasources.readSql, datasources.writing, sqlRun.runSqlCypher]) {
      expect(fn).not.toHaveBeenCalled()
    }
  })
})
