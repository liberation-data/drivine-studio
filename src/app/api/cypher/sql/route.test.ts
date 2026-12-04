import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addConnection, validate } from '../../../../server/connections'
import { POST } from './route'

let home: string
const saved = { ...process.env }

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'studio-cypher-sql-'))
  process.env.DRIVINE_STUDIO_HOME = home
  delete process.env.DATABASE_TYPE
  delete process.env.DRIVINE_STUDIO_ALLOWED_HOSTS
})

afterEach(async () => {
  process.env = { ...saved }
  await rm(home, { recursive: true, force: true })
})

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(new Request('http://localhost:5187/api/cypher/sql', {
    method: 'POST',
    headers: { host: 'localhost:5187', origin: 'http://localhost:5187', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }))

const postgres = { name: 'Pg', type: 'POSTGRES', host: 'localhost', user: 'postgres', password: 'secret', database: 'studio' }

describe('POST /api/cypher/sql', () => {
  it('refuses a page of another site before reading what it sent', async () => {
    expect((await post({ connection: 'x', statement: 'RETURN 1' }, { origin: 'https://example.com' })).status).toBe(403)
  })

  it.each([
    [{ statement: 'RETURN 1' }, 'Name a connection and give a statement.'],
    [{ connection: 'x' }, 'Name a connection and give a statement.'],
    [{ connection: 'x', statement: 'RETURN 1', parameters: [1] }, 'The parameters are a JSON object'],
    [{ connection: 'missing', statement: 'RETURN 1' }, 'There is no connection missing.'],
  ])('refuses %j as a 400', async (body, error) => {
    const response = await post(body)
    expect(response.status).toBe(400)
    expect(((await response.json()) as { error: string }).error).toContain(error)
  })

  it('gives the SQL on the connection’s store and graph, its parameters bound by name, and connects to nothing', async () => {
    // Nothing listens at the port: the statement is compiled, never sent.
    const pg = await addConnection(validate({ ...postgres, port: 1, graph: 'people' }))
    const response = await post({ connection: pg.id, statement: 'MATCH (p:Person {name: $name}) RETURN p.name AS n', parameters: { name: 'Ada' } })
    expect(response.status).toBe(200)
    const compiled = (await response.json()) as { store: string; sql: string; parameters: { name: string; value: string }[] }
    expect(compiled.store).toBe('POSTGRES')
    expect(compiled.sql).toContain('FROM people_node')
    expect(compiled.sql).toContain('$_cy_name')
    expect(compiled.sql).not.toContain('Ada')
    expect(compiled.parameters).toEqual([{ name: '_cy_name', value: '"Ada"' }])
  })

  it('compiles on the graph Drivine reads where the connection names none', async () => {
    const pg = await addConnection(validate({ ...postgres, port: 1 }))
    const compiled = (await (await post({ connection: pg.id, statement: 'MATCH (n) RETURN n' })).json()) as { sql: string }
    expect(compiled.sql).toContain('FROM drivine_node')
  })

  it('gives the compiler’s refusal in its own words', async () => {
    const pg = await addConnection(validate(postgres))
    const response = await post({ connection: pg.id, statement: 'MATCH p = ()-->() RETURN p' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ store: 'POSTGRES', refusal: expect.stringMatching(/^A path is not a value drivine gives the same on each store/) })
  })

  it('says a graph engine runs the Cypher itself', async () => {
    const neo4j = await addConnection(validate({ name: 'Local', type: 'NEO4J', host: 'localhost', user: 'neo4j', password: 'secret' }))
    expect(await (await post({ connection: neo4j.id, statement: 'MATCH (n) RETURN n' })).json()).toEqual({ native: 'NEO4J' })
  })
})
