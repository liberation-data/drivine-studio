import { describe, expect, it, vi } from 'vitest'
import { ConnectionError, findConnection } from '../../../server/connections'
import { forget } from '../../../server/datasources'
import { start, stop } from '../../../server/docker'
import { POST } from './route'

vi.mock('../../../server/docker', async original => ({
  ...(await original<typeof import('../../../server/docker')>()),
  start: vi.fn(async () => ({ state: 'starting', detail: '', started: 0 })),
  // The tool chosen here is the test's, not this machine's: nothing is asked of a real docker or podman.
  containerTool: vi.fn(async () => 'docker'),
  stop: vi.fn(async () => ({ kind: 'missing' })),
}))

vi.mock('../../../server/datasources', async () => ({
  forget: vi.fn(async () => undefined),
  NoGraphError: (await vi.importActual<typeof import('../../../server/sqlRun')>('../../../server/sqlRun')).NoGraphError,
}))
vi.mock('../../../server/connections', async original => ({
  ConnectionError: (await original<typeof import('../../../server/connections')>()).ConnectionError,
  findConnection: vi.fn(async (id: string) => (id === 'environment' ? { source: 'environment', password: 'from-env' } : { source: 'studio', password: 'kept' })),
}))

const post = (body: unknown, headers: Record<string, string>) =>
  POST(new Request('http://localhost:5187/api/docker', {
    method: 'POST',
    headers: { host: 'localhost:5187', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }))

const draft = { type: 'POSTGRES', host: 'localhost', port: '55432' }

describe('POST /api/docker', () => {
  it('starts a container only for the studio’s own pages', async () => {
    expect((await post({ action: 'start', draft }, {})).status).toBe(403)
    expect((await post({ action: 'start', draft }, { origin: 'http://evil.example' })).status).toBe(403)
    expect(start).not.toHaveBeenCalled()
    expect((await post({ action: 'start', draft }, { origin: 'http://localhost:5187' })).status).toBe(200)
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ type: 'POSTGRES', port: '55432' }), 'docker')
  })

  it('asks what to do', async () => {
    expect((await post({ action: 'explode', draft }, { origin: 'http://localhost:5187' })).status).toBe(400)
  })

  it('refuses every action that names the environment\'s connection, starting nothing and copying no password (#181)', async () => {
    vi.mocked(start).mockClear()
    vi.mocked(forget).mockClear()
    for (const action of ['start', 'stop', 'remove']) {
      const answer = await post({ action, draft, id: 'environment' }, { origin: 'http://localhost:5187' })
      expect(answer.status).toBe(400)
      expect(await answer.text()).not.toContain('from-env')
    }
    expect(start).not.toHaveBeenCalled()
    expect(forget).not.toHaveBeenCalled()
  })

  it('refuses the environment\'s connection by its id even where it is set so it can\'t be used, as findConnection then throws (#181)', async () => {
    vi.mocked(start).mockClear()
    vi.mocked(stop).mockClear()
    vi.mocked(forget).mockClear()
    vi.mocked(findConnection).mockImplementation(async (id: string) => {
      if (id === 'environment') throw new ConnectionError('DATABASE_TYPE is NOPE, which is not a type Drivine knows.')
      return { source: 'studio', password: 'kept' } as Awaited<ReturnType<typeof findConnection>>
    })
    try {
      for (const action of ['start', 'stop', 'remove']) {
        expect((await post({ action, draft, id: 'environment' }, { origin: 'http://localhost:5187' })).status).toBe(400)
      }
      expect(start).not.toHaveBeenCalled()
      expect(stop).not.toHaveBeenCalled()
      expect(forget).not.toHaveBeenCalled()
    } finally {
      vi.mocked(findConnection).mockReset()
      vi.mocked(findConnection).mockImplementation(async (id: string) =>
        (id === 'environment' ? { source: 'environment', password: 'from-env' } : { source: 'studio', password: 'kept' }) as Awaited<ReturnType<typeof findConnection>>)
    }
  })

  it('gives a start the password kept for a saved connection of the studio\'s own', async () => {
    vi.mocked(start).mockClear()
    expect((await post({ action: 'start', draft, id: 'made' }, { origin: 'http://localhost:5187' })).status).toBe(200)
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ password: 'kept' }), 'docker')
  })

  it('drops a saved connection\'s provider, so a container removed and started again gets its graph made again', async () => {
    expect((await post({ action: 'start', draft, id: 'made' }, { origin: 'http://localhost:5187' })).status).toBe(200)
    expect(forget).toHaveBeenCalledWith('made')
    vi.mocked(forget).mockClear()
    expect((await post({ action: 'explode', draft, id: 'made' }, { origin: 'http://localhost:5187' })).status).toBe(400)
    expect(forget).not.toHaveBeenCalled()
  })
})
