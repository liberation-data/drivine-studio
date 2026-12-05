import { describe, expect, it } from 'vitest'
import { HOST_HOST, HOST_ORIGIN, hostedEachTest, hostToken, newSecret } from '../../../server/fixtures/hosted'
import { hostedMode, isSession } from '../../../server/hosted'
import type { Hosted } from '../../../server/hosted'
import { POST } from './route'

const ORIGIN = HOST_ORIGIN
const hostedNow = hostedEachTest()

const token = (claims: Record<string, unknown> = {}, secret: string = hostedNow().DESK_SESSION_SECRET): string => hostToken(secret, claims)

const REFUSED = { error: 'Sign-in refused.' }

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(new Request(`${ORIGIN}/desk/session`, {
    method: 'POST',
    headers: { host: HOST_HOST, origin: ORIGIN, 'content-type': 'application/json', ...headers },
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

  it('has no Domain, Max-Age nor Expires on the cookie: this origin only, until the host\'s browser session ends', async () => {
    const cookie = (await post({ token: token() })).headers.get('set-cookie') ?? ''
    expect(cookie).not.toMatch(/domain=|max-age=|expires=/i)
  })

  it('takes a token once', async () => {
    const given = token()
    expect((await post({ token: given })).status).toBe(204)
    const again = await post({ token: given })
    expect(again.status).toBe(403)
    expect(await again.json()).toEqual(REFUSED)
    expect(again.headers.get('set-cookie')).toBeNull()
  })

  it.each<[string, () => unknown, Record<string, string>?]>([
    ['a token signed with another secret', () => ({ token: token({}, newSecret()) })],
    ['a token not in the format', () => ({ token: 'v1.nope' })],
    ['a token too long', () => ({ token: token({ pad: 'x'.repeat(1024) }) })],
    ['a token for another workspace', () => ({ token: token({ w: 'another-workspace' }) })],
    ['a token for another origin', () => ({ token: token({ o: 'http://127.0.0.1:54211' }) })],
    ['a token expired', () => ({ token: token({ e: Date.now() - 1 }) })],
    ['a page of another origin', () => ({ token: token() }), { origin: 'http://127.0.0.1:54211' }],
    ['a request to another host', () => ({ token: token() }), { host: '127.0.0.1:54211' }],
    ['no token', () => ({})],
    ['a body not JSON', () => 'nope'],
  ])('refuses %s as it refuses every other sign-in, saying nothing of why', async (_, body, headers) => {
    const answer = await post(body(), headers)
    expect(answer.status).toBe(403)
    expect(await answer.json()).toEqual(REFUSED)
    expect(answer.headers.get('set-cookie')).toBeNull()
  })

  it('is not there where the studio runs on its own', async () => {
    delete process.env.DESK_SESSION_SECRET
    delete process.env.DESK_WORKSPACE_ID
    delete process.env.DESK_ORIGIN
    expect((await post({ token: token() })).status).toBe(404)
  })
})
