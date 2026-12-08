import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startedWith } from '../../../server/docker'
import { hostedEachTest } from '../../../server/fixtures/hosted'
import { DELETE, PUT } from './[id]/route'
import { GET as DOCKER_OF, POST as DOCKER } from './[id]/docker/route'
import { POST as MAKE_GRAPH } from './[id]/graph/route'
import { POST as TEST } from './[id]/test/route'
import { GET, POST } from './route'

// The tool a start ran with is the test's: no container is started here.
vi.mock('../../../server/docker', async original => ({
  ...(await original<typeof import('../../../server/docker')>()),
  startedWith: vi.fn(() => null),
}))

let home: string
const saved = { ...process.env }

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'studio-routes-'))
  process.env.DRIVINE_STUDIO_HOME = home
  delete process.env.DATABASE_TYPE
  delete process.env.DRIVINE_STUDIO_ALLOWED_HOSTS
  // The container tool is the setting's, so no test asks this machine which it has.
  process.env.DRIVINE_STUDIO_CONTAINERS = 'docker'
})

afterEach(async () => {
  process.env = { ...saved }
  await rm(home, { recursive: true, force: true })
})

const request = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://localhost:5187/api/connections${path}`, {
    method,
    headers: { host: 'localhost:5187', 'content-type': 'application/json', ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
const context = (id: string) => ({ params: Promise.resolve({ id }) })
const neo4j = { name: 'Local', type: 'NEO4J', host: 'localhost', user: 'neo4j', password: 'secret' }

describe('the connections endpoints', () => {
  it('never answer with a password, the environment\'s either', async () => {
    Object.assign(process.env, { DATABASE_TYPE: 'NEO4J', DATABASE_HOST: 'graph', DATABASE_PASSWORD: 'from-env' })
    const added = await POST(request('POST', '', neo4j))
    expect(added.status).toBe(201)
    const text = await added.text()
    expect(text).not.toContain('secret')
    const { id } = JSON.parse(text) as { id: string }
    const changed = await PUT(request('PUT', `/${id}`, { ...neo4j, password: 'newer' }), context(id))
    expect(await changed.text()).not.toMatch(/newer|secret/)
    const listed = await (await GET(request('GET', ''))).text()
    expect(listed).not.toMatch(/newer|secret|from-env/)
    expect(JSON.parse(listed)).toMatchObject([{ id: 'environment', hasPassword: true }, { id, hasPassword: true }])
  })

  it('say whether a connection allows writes, and still never answer with its password', async () => {
    const added = await POST(request('POST', '', { ...neo4j, allowWrites: true }))
    const text = await added.text()
    expect(text).not.toContain('secret')
    const { id } = JSON.parse(text) as { id: string }
    expect(JSON.parse(text)).toMatchObject({ allowWrites: true, hasPassword: true })
    const listed = await (await GET(request('GET', ''))).text()
    expect(listed).not.toContain('secret')
    expect(JSON.parse(listed)).toMatchObject([{ id, allowWrites: true }])
    const off = await (await PUT(request('PUT', `/${id}`, { ...neo4j, password: undefined }), context(id))).json()
    expect(off).not.toHaveProperty('allowWrites')
    expect(off).not.toHaveProperty('password')
  })

  it('keep, for one New in Docker made, the container tool its start ran with, not one chosen since (#193)', async () => {
    const made = { ...neo4j, madeInDocker: true }
    vi.mocked(startedWith).mockReturnValueOnce('podman')
    const { id } = (await (await POST(request('POST', '', made))).json()) as { id: string }
    expect(vi.mocked(startedWith)).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'NEO4J', host: 'localhost' }))
    const { findConnection } = await import('../../../server/connections')
    expect(await findConnection(id)).toMatchObject({ containerTool: 'podman' })
    // With no start kept, as after a restart, the one chosen now: the environment's, Docker.
    const other = (await (await POST(request('POST', '', made))).json()) as { id: string }
    expect(await findConnection(other.id)).toMatchObject({ containerTool: 'docker' })
  })

  it('remove a connection, which is then not listed', async () => {
    const { id } = (await (await POST(request('POST', '', neo4j))).json()) as { id: string }
    const removed = await DELETE(request('DELETE', `/${id}`), context(id))
    expect(removed.status).toBe(200)
    expect(await (await GET(request('GET', ''))).json()).toEqual([])
  })

  it('answer what is wrong with a connection as a 400', async () => {
    expect((await POST(request('POST', '', { ...neo4j, host: '' }))).status).toBe(400)
    expect((await PUT(request('PUT', '/missing', neo4j), context('missing'))).status).toBe(400)
    expect((await DELETE(request('DELETE', '/environment'), context('environment'))).status).toBe(400)
  })

  it('answer a test of a connection that is not there, or one Drivine will not build, as a 400', async () => {
    const missing = await TEST(request('POST', '/missing/test'), context('missing'))
    expect(missing.status).toBe(400)
    expect(await missing.json()).toEqual({ error: 'There is no connection missing.' })
    // A graph's name names its tables, so Drivine refuses one that cannot, before connecting.
    const { id } = (await (await POST(request('POST', '', { ...neo4j, type: 'POSTGRES', database: 'app', graph: 'not a name' }))).json()) as { id: string }
    const postgres = await TEST(request('POST', `/${id}/test`), context(id))
    expect(postgres.status).toBe(400)
    expect(((await postgres.json()) as { error: string }).error).toContain('not a name')
  })

  it('make a graph only in a connection that is there, of a store the studio makes one in, as a 400 otherwise', async () => {
    const missing = await MAKE_GRAPH(request('POST', '/missing/graph'), context('missing'))
    expect(missing.status).toBe(400)
    expect(await missing.json()).toEqual({ error: 'There is no connection missing.' })
    const { id } = (await (await POST(request('POST', '', neo4j))).json()) as { id: string }
    const bolt = await MAKE_GRAPH(request('POST', `/${id}/graph`), context(id))
    expect(bolt.status).toBe(400)
    expect(await bolt.json()).toEqual({ error: 'The studio makes a graph only in Postgres, Oracle or SQLite, not Neo4j.' })
  })

  it('never make a graph in the environment\'s database, even where it is set to allow writes (DATABASE_READ_ONLY false)', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const file = join(home, 'world.db')
    const db = new DatabaseSync(file)
    db.exec('CREATE TABLE notes (body TEXT)')
    db.close()
    const tables = () => {
      const read = new DatabaseSync(file, { readOnly: true })
      try {
        return read.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(row => String(row.name))
      } finally {
        read.close()
      }
    }
    // Each guard on its own: allowing writes, it is refused as the environment's; read-only, as one that only reads.
    const refusals = {
      false: 'From the environment is the environment\'s: the studio makes no graph in its database.',
      true: 'From the environment (read-only) only reads: the studio makes no graph in its database.',
    }
    for (const [readOnly, error] of Object.entries(refusals)) {
      Object.assign(process.env, { DATABASE_TYPE: 'SQLITE', DATABASE_NAME: file, DATABASE_READ_ONLY: readOnly })
      const made = await MAKE_GRAPH(request('POST', '/environment/graph'), context('environment'))
      expect(made.status).toBe(400)
      expect(await made.json()).toEqual({ error })
      // Asked from another site, it is refused before anything else.
      expect((await MAKE_GRAPH(request('POST', '/environment/graph', undefined, { origin: 'https://example.com' }), context('environment'))).status).toBe(403)
      expect(tables()).toEqual(['notes'])
    }
  })

  it('act on a connection\'s Docker container only for the studio\'s own pages, never the environment\'s, and link only what serves it (#193)', async () => {
    const { id } = (await (await POST(request('POST', '', { ...neo4j, port: 1 }))).json()) as { id: string }
    const own = { origin: 'http://localhost:5187' }
    expect((await DOCKER(request('POST', `/${id}/docker`, { action: 'link' }), context(id))).status).toBe(403)
    expect((await DOCKER(request('POST', `/${id}/docker`, { action: 'link' }, { origin: 'https://example.com' }), context(id))).status).toBe(403)
    expect((await DOCKER_OF(request('GET', `/${id}/docker`, undefined, { origin: 'https://example.com' }), context(id))).status).toBe(403)
    const environment = await DOCKER(request('POST', '/environment/docker', { action: 'start' }, own), context('environment'))
    expect(environment.status).toBe(400)
    // Nothing serves port 1, the container shown or any other: nothing to link, and none without one shown.
    for (const asked of [{ action: 'link', shown: 'c'.repeat(64) }, { action: 'link' }]) {
      const link = await DOCKER(request('POST', `/${id}/docker`, asked, own), context(id))
      expect(link.status).toBe(400)
      expect(await link.json()).toEqual({ error: 'The Docker container shown no longer serves this connection\'s port: look again, then link it.' })
    }
    // No link to start: refused, starting nothing.
    expect((await DOCKER(request('POST', `/${id}/docker`, { action: 'start' }, own), context(id))).status).toBe(400)
    expect((await DOCKER(request('POST', `/${id}/docker`, { action: 'remove' }, own), context(id))).status).toBe(400)
  }, 30_000)

  it('refuse a page of another site', async () => {
    const foreign = { origin: 'https://example.com' }
    expect((await GET(request('GET', '', undefined, foreign))).status).toBe(403)
    expect((await POST(request('POST', '', neo4j, foreign))).status).toBe(403)
    expect((await DELETE(request('DELETE', '/x', undefined, foreign), context('x'))).status).toBe(403)
    expect((await TEST(request('POST', '/x/test', undefined, foreign), context('x'))).status).toBe(403)
    expect((await MAKE_GRAPH(request('POST', '/x/graph', undefined, foreign), context('x'))).status).toBe(403)
  })
})

describe('the connections endpoints, hosted on a world\'s database', () => {
  hostedEachTest()
  beforeEach(() => {
    Object.assign(process.env, { DATABASE_TYPE: 'NEO4J', DATABASE_HOST: 'graph', DATABASE_PASSWORD: 'from-env', DRIVINE_STUDIO_ALLOW_WRITES: 'true' })
  })

  it('add the person\'s own connection, which may allow writes, beside the world\'s, which can\'t be made to', async () => {
    const added = await POST(request('POST', '', { ...neo4j, allowWrites: true }))
    expect(added.status).toBe(201)
    const { id } = (await added.json()) as { id: string }
    const [world, own] = (await (await GET(request('GET', ''))).json()) as Record<string, unknown>[]
    expect(world).toMatchObject({ id: 'environment', source: 'environment' })
    expect(world).not.toHaveProperty('allowWrites')
    expect(own).toMatchObject({ id, source: 'studio', allowWrites: true })
    expect((await PUT(request('PUT', '/environment', { ...neo4j, allowWrites: true }), context('environment'))).status).toBe(400)
    expect((await (await GET(request('GET', ''))).json())[0]).not.toHaveProperty('allowWrites')
  })
})
