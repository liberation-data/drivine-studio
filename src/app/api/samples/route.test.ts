import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hostedEachTest } from '../../../server/fixtures/hosted'
import { listConnections } from '../../../server/connections'
import { forget } from '../../../server/datasources'
import { GET, POST } from './route'

let home: string
const saved = { ...process.env }
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'studio-samples-route-'))
  process.env.DRIVINE_STUDIO_HOME = home
  delete process.env.DATABASE_TYPE
})
afterEach(async () => {
  for (const c of await listConnections().catch(() => [])) await forget(c.id)
  process.env = { ...saved }
  await rm(home, { recursive: true, force: true })
})

const request = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request('http://localhost:5187/api/samples', {
    method,
    headers: { host: 'localhost:5187', 'content-type': 'application/json', origin: 'http://localhost:5187', ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })

describe('/api/samples', () => {
  it('lists the samples, each with its source and licence', async () => {
    const listed = (await (await GET(request('GET'))).json()) as { id: string; licence: string; source: { url: string } }[]
    expect(listed.map(s => s.id).sort()).toEqual(['kitchen', 'northwind'])
    expect(listed.find(s => s.id === 'northwind')).toMatchObject({ licence: 'MIT', source: { url: expect.stringContaining('microsoft/sql-server-samples') } })
  })

  it('makes one, answering with its connection, read-only and without a password, and the query to open', async () => {
    const answer = await POST(request('POST', { id: 'kitchen' }))
    expect(answer.status).toBe(200)
    const made = (await answer.json()) as { connection: Record<string, unknown>; query: { title: string } }
    expect(made.connection).toMatchObject({ name: 'Kitchen', type: 'SQLITE', hasPassword: false, database: join(home, 'samples', 'kitchen.db') })
    expect(made.connection).not.toHaveProperty('allowWrites')
    expect(made.query.title).toBe('Which chef trained whom')
    expect((await listConnections()).map(c => c.name)).toEqual(['Kitchen'])
  })

  it('refuses a sample there is none of, and a call that names none', async () => {
    const none = await POST(request('POST', { id: 'nope' }))
    expect(none.status).toBe(400)
    expect(await none.json()).toEqual({ error: 'There is no sample graph nope.' })
    expect((await POST(request('POST', {}))).status).toBe(400)
  })

  it('makes one only for the studio\'s own pages', async () => {
    const answer = await POST(new Request('http://localhost:5187/api/samples', {
      method: 'POST', headers: { host: 'localhost:5187', 'content-type': 'application/json' }, body: JSON.stringify({ id: 'kitchen' }),
    }))
    expect(answer.status).toBe(403)
    expect(await listConnections()).toEqual([])
    expect((await POST(request('POST', { id: 'kitchen' }, { origin: 'https://elsewhere.example' }))).status).toBe(403)
  })

  describe('hosted', () => {
    hostedEachTest()
    it('lists none and makes none: a sample is a file in the studio\'s home', async () => {
      expect((await GET(request('GET'))).status).toBe(404)
      expect((await POST(request('POST', { id: 'kitchen' }))).status).toBe(404)
    })
  })
})
