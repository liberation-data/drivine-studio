import { createHmac, randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hostedMode, isSession } from '../../../server/hosted'
import type { Hosted } from '../../../server/hosted'
import { POST } from './route'

const SECRET = randomBytes(32).toString('base64url')
const ORIGIN = 'http://127.0.0.1:54210'
const saved = { ...process.env }

beforeEach(() => {
  Object.assign(process.env, { DESK_SESSION_SECRET: SECRET, DESK_WORKSPACE_ID: 'drivine-studio', DESK_ORIGIN: ORIGIN })
})

afterEach(() => {
  process.env = { ...saved }
})

function token(): string {
  const payload = Buffer.from(JSON.stringify({
    w: 'drivine-studio', o: ORIGIN, e: Date.now() + 30_000, n: randomBytes(16).toString('base64url'),
  })).toString('base64url')
  return `v1.${payload}.${createHmac('sha256', Buffer.from(SECRET, 'base64url')).update(`v1.${payload}`).digest('base64url')}`
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(new Request(`${ORIGIN}/desk/session`, {
    method: 'POST',
    headers: { host: '127.0.0.1:54210', origin: ORIGIN, 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))

describe('POST /desk/session', () => {
  it("gives the studio's session cookie for the host's token", async () => {
    const answer = await post({ token: token() })
    expect(answer.status).toBe(204)
    const cookie = answer.headers.get('set-cookie') ?? ''
    expect(cookie).toMatch(/^drivine-studio-session=[^;]+; Path=\/; HttpOnly; SameSite=Strict$/)
    expect(isSession(cookie.split(';')[0]!.split('=')[1], hostedMode() as Hosted)).toBe(true)
  })

  it('takes a token once', async () => {
    const given = token()
    expect((await post({ token: given })).status).toBe(204)
    const again = await post({ token: given })
    expect(again.status).toBe(403)
    expect(await again.json()).toEqual({ error: 'The token was used already.' })
    expect(again.headers.get('set-cookie')).toBeNull()
  })

  it('refuses a token from a page of another origin', async () => {
    expect((await post({ token: token() }, { origin: 'http://127.0.0.1:54211' })).status).toBe(403)
  })

  it('never says the secret, nor the token, in a refusal', async () => {
    const given = `${token()}x`
    const said = JSON.stringify(await (await post({ token: given })).json())
    expect(said).not.toContain(SECRET)
    expect(said).not.toContain(given)
  })

  it.each([['not JSON', 'nope'], ['no token', {}]])('refuses %s', async (_, body) => {
    expect((await post(body)).status).toBeGreaterThanOrEqual(400)
  })

  it('is not there where the studio runs on its own', async () => {
    delete process.env.DESK_SESSION_SECRET
    delete process.env.DESK_WORKSPACE_ID
    delete process.env.DESK_ORIGIN
    expect((await post({ token: token() })).status).toBe(404)
  })
})
