import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as datasources from '../../../../server/datasources'
import { POST } from './route'

vi.mock('../../../../server/datasources', async original => ({
  ...(await original<typeof import('../../../../server/datasources')>()),
  suspend: vi.fn(async () => ({ stoppable: false })),
}))

const ORIGIN = 'http://127.0.0.1:54210'
const saved = { ...process.env }

beforeEach(() => {
  Object.assign(process.env, { DESK_SESSION_SECRET: randomBytes(32).toString('base64url'), DESK_WORKSPACE_ID: 'drivine-studio', DESK_ORIGIN: ORIGIN })
  delete process.env.DRIVINE_STUDIO_ALLOWED_HOSTS
  vi.mocked(datasources.suspend).mockClear()
})

afterEach(() => {
  process.env = { ...saved }
})

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(new Request(`${ORIGIN}/api/desk/lifecycle`, {
    method: 'POST',
    headers: { host: '127.0.0.1:54210', origin: ORIGIN, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }))

describe('POST /api/desk/lifecycle', () => {
  it('suspended, lets go of the databases and says whether the host may stop the server', async () => {
    expect(await (await post({ to: 'suspended' })).json()).toEqual({ to: 'suspended', stoppable: false })
    expect(datasources.suspend).toHaveBeenCalledWith({ untilWritten: false })
  })

  it('asked again until written, waits for the write', async () => {
    await post({ to: 'suspended', untilWritten: true })
    expect(datasources.suspend).toHaveBeenCalledWith({ untilWritten: true })
  })

  it.each(['visible', 'hidden', 'discarded'])('%s, needs nothing of the server', async to => {
    expect(await (await post({ to })).json()).toEqual({ to })
    expect(datasources.suspend).not.toHaveBeenCalled()
  })

  it('refuses a state there is not', async () => {
    expect((await post({ to: 'asleep' })).status).toBe(400)
  })

  it('refuses a page of another site', async () => {
    expect((await post({ to: 'suspended' }, { origin: 'https://example.com' })).status).toBe(403)
    expect(datasources.suspend).not.toHaveBeenCalled()
  })

  it('is not there where the studio runs on its own', async () => {
    delete process.env.DESK_SESSION_SECRET
    delete process.env.DESK_WORKSPACE_ID
    delete process.env.DESK_ORIGIN
    expect((await post({ to: 'suspended' })).status).toBe(404)
    expect(datasources.suspend).not.toHaveBeenCalled()
  })
})
