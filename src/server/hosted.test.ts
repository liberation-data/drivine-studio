import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HOST_HOST, HOST_ORIGIN, hostedEachTest, hostedEnv, hostToken, newSecret } from './fixtures/hosted'
import {
  gate, hostedMode, HostedMisconfigured, isSession, listeningRefused, newSession, Nonces, SESSION_COOKIE, sessionCookie, sessionCookies, SIGN_IN_REFUSED, TOKEN_MAX,
  tokenRefused,
  underApi,
} from './hosted'
import type { Hosted } from './hosted'

const SECRET = newSecret()
const ORIGIN = HOST_ORIGIN
const ENV = hostedEnv(SECRET)
const hosted = hostedMode(ENV) as Hosted
const NOW = 1_800_000_000_000
const FROM = { origin: ORIGIN, host: HOST_HOST }

/** A token as the host makes it (draft 3, §9.5), with whatever claims or secret a test needs. */
const token = (claims: Record<string, unknown> = {}, secret: string = SECRET): string => hostToken(secret, { e: NOW + 60_000, ...claims }, NOW)

describe('hostedMode', () => {
  it('is off where none of the host settings is set, as the studio run on its own', () => {
    expect(hostedMode({})).toBeUndefined()
    expect(hostedMode({ DESK_SESSION_SECRET: '', DESK_WORKSPACE_ID: '', DESK_ORIGIN: '' })).toBeUndefined()
  })

  it('reads the three settings', () => {
    expect(hosted).toMatchObject({ workspace: 'drivine-studio', origin: ORIGIN, host: '127.0.0.1:54210', port: '54210' })
    expect(hosted.secret).toEqual(Buffer.from(SECRET, 'base64url'))
  })

  it('refuses only some of them set, rather than run as if on its own', () => {
    expect(() => hostedMode({ DESK_ORIGIN: ORIGIN })).toThrow(HostedMisconfigured)
    expect(() => hostedMode({ DESK_ORIGIN: ORIGIN })).toThrow('only DESK_ORIGIN is set')
    expect(() => hostedMode({ ...ENV, DESK_WORKSPACE_ID: '' })).toThrow('only DESK_SESSION_SECRET, DESK_ORIGIN are set')
  })

  it("takes any secret the launch takes: 43 base64url characters, the 32 bytes desk's backend reads them as", async () => {
    // Its last character's two spare bits set: not how Node would write those bytes, but desk-launch.cjs and desk's
    // backend take it, so hosted mode does too, rather than refuse every request of a launch that started.
    const secret = `${'A'.repeat(42)}B`
    const taken = hostedMode({ ...ENV, DESK_SESSION_SECRET: secret }) as Hosted
    expect(taken.secret).toEqual(Buffer.from(secret, 'base64url'))
    expect(await tokenRefused(token({}, secret), taken, FROM, new Nonces(), NOW)).toBeUndefined()
  })

  it.each([
    ['too short', randomBytes(16).toString('base64url')],
    ['too long', randomBytes(33).toString('base64url')],
    ['padded', `${randomBytes(32).toString('base64')}=`],
    ['not base64url', 'not a secret, at all, not even close to one!'],
  ])('refuses a secret %s, without saying what it is', (_, secret) => {
    expect(() => hostedMode({ ...ENV, DESK_SESSION_SECRET: secret })).toThrow('DESK_SESSION_SECRET must be 32 bytes')
    try {
      hostedMode({ ...ENV, DESK_SESSION_SECRET: secret })
    } catch (e) {
      expect((e as Error).message).not.toContain(secret)
    }
  })

  it.each(['https://127.0.0.1:54210', 'http://localhost:54210', 'http://127.0.0.1', 'http://127.0.0.1:54210/', 'http://0.0.0.0:54210', 'nonsense'])(
    'refuses an origin other than http://127.0.0.1:<port>: %s',
    origin => expect(() => hostedMode({ ...ENV, DESK_ORIGIN: origin })).toThrow(HostedMisconfigured),
  )
})

describe('tokenRefused', () => {
  it('takes a token the host made, for this workspace and origin', async () => {
    expect(await tokenRefused(token(), hosted, FROM, new Nonces(), NOW)).toBeUndefined()
  })

  it('takes a token only once', async () => {
    const nonces = new Nonces()
    const given = token()
    expect(await tokenRefused(given, hosted, FROM, nonces, NOW)).toBeUndefined()
    expect(await tokenRefused(given, hosted, FROM, nonces, NOW + 1)).toBe('The token was used already.')
  })

  it('forgets a nonce once its token has expired', async () => {
    const nonces = new Nonces()
    expect(await tokenRefused(token({ e: NOW + 1_000 }), hosted, FROM, nonces, NOW)).toBeUndefined()
    expect(nonces.size).toBe(1)
    expect(await tokenRefused(token(), hosted, FROM, nonces, NOW + 2_000)).toBeUndefined()
    expect(nonces.size).toBe(1)
  })

  it('refuses a token over 1 KiB before reading any of it', async () => {
    const long = token({ pad: 'x'.repeat(TOKEN_MAX) })
    expect(long.length).toBeGreaterThan(TOKEN_MAX)
    expect(await tokenRefused(long, hosted, FROM, new Nonces(), NOW)).toBe('The token is not one the host gives.')
  })

  it('refuses a token signed with another secret, and records nothing of it', async () => {
    const nonces = new Nonces()
    expect(await tokenRefused(token({}, newSecret()), hosted, FROM, nonces, NOW)).toBe('The token is not signed by the host.')
    expect(nonces.size).toBe(0)
  })

  it('checks the MAC over the payload as sent, before parsing it', async () => {
    const [v, payload, mac] = token().split('.')
    // The same claims, encoded with padding: another string, so its MAC is not this one.
    expect(await tokenRefused(`${v}.${payload}=.${mac}`, hosted, FROM, new Nonces(), NOW)).toBe('The token is not one the host gives.')
    const other = Buffer.from(JSON.stringify({ w: 'drivine-studio', o: ORIGIN, e: NOW + 60_000, n: 'abc' })).toString('base64url')
    expect(await tokenRefused(`${v}.${other}.${mac}`, hosted, FROM, new Nonces(), NOW)).toBe('The token is not signed by the host.')
    // A payload that is not JSON at all, signed: refused for what it is, not thrown.
    const garbage = Buffer.from('not json').toString('base64url')
    const signed = createHmac('sha256', hosted.secret).update(`v1.${garbage}`).digest('base64url')
    expect(await tokenRefused(`v1.${garbage}.${signed}`, hosted, FROM, new Nonces(), NOW)).toBe('The token is not one the host gives.')
  })

  it.each([
    ['no version', (t: string) => t.slice(3)],
    ['another version', (t: string) => `v2${t.slice(2)}`],
    ['a fourth part', (t: string) => `${t}.x`],
    ['a padded MAC', (t: string) => `${t}=`],
  ])('refuses a token with %s', async (_, change) => {
    expect(await tokenRefused(change(token()), hosted, FROM, new Nonces(), NOW)).toMatch(/^The token is not/)
  })

  it.each([undefined, null, 42, {}])('refuses %s as a token', async given => {
    expect(await tokenRefused(given, hosted, FROM, new Nonces(), NOW)).toBe('The token is not one the host gives.')
  })

  it.each([
    ['another workspace', { w: 'another-workspace' }, FROM, 'The token is for another workspace.'],
    ['another origin', { o: 'http://127.0.0.1:54211' }, FROM, 'The token is for another origin.'],
    ['a request from another origin', {}, { ...FROM, origin: 'http://127.0.0.1:54211' }, 'The token is for another origin.'],
    ['a request with no origin', {}, { ...FROM, origin: null }, 'The token is for another origin.'],
    ['a request to another port', {}, { ...FROM, host: '127.0.0.1:54211' }, 'The request came to another host.'],
    ['a request to a rebound name', {}, { ...FROM, host: 'evil.example:54210' }, 'The request came to another host.'],
    ['an expired token', { e: NOW }, FROM, 'The token has expired.'],
    ['a token valid too long', { e: NOW + 60_001 }, FROM, 'The token has expired.'],
    ['claims of the wrong kinds', { e: String(NOW + 1000) }, FROM, 'The token is not one the host gives.'],
  ] as const)('refuses %s', async (_, claims, from, why) => {
    const nonces = new Nonces()
    expect(await tokenRefused(token(claims), hosted, from, nonces, NOW)).toBe(why)
    expect(nonces.size).toBe(0)
  })
})

describe('the session cookie', () => {
  it('is a session of this studio, as started', () => {
    const value = newSession(hosted)
    expect(isSession(value, hosted)).toBe(true)
    expect(newSession(hosted)).not.toBe(value)
  })

  it('is not one after a restart, which brings a new secret', () => {
    const value = newSession(hosted)
    const restarted = hostedMode({ ...ENV, DESK_SESSION_SECRET: newSecret() }) as Hosted
    expect(isSession(value, restarted)).toBe(false)
  })

  it.each([undefined, '', 'x', 'x.y', `${newSession(hosted)}.z`, `${newSession(hosted).split('.')[0]}.${'A'.repeat(43)}`])(
    'refuses %s',
    value => expect(isSession(value, hosted)).toBe(false),
  )

  it('is HttpOnly and SameSite=Strict, under its own name', () => {
    expect(sessionCookie('v')).toBe('drivine-studio-session=v; Path=/; HttpOnly; SameSite=Strict')
  })

  it('is read from a Cookie header in every copy, and under its own name only', () => {
    expect(sessionCookies(null)).toEqual([])
    expect(sessionCookies('')).toEqual([])
    expect(sessionCookies('drivine-studio-session=a.b;drivine-studio-session=c.d;  drivine-studio-session = e.f ')).toEqual(['a.b', 'c.d', 'e.f'])
    // A name that only ends, or starts, in the cookie's, or differs in case, is another cookie; a pair without a
    // name, or without a value, is none.
    const others = 'xdrivine-studio-session=a; drivine-studio-session2=b; Drivine-Studio-Session=c; =d; drivine-studio-session'
    expect(sessionCookies(others)).toEqual([])
    // Everything after the first =, as sent: quotes and all, never unquoted or decoded into a session.
    expect(sessionCookies('drivine-studio-session=a=b; drivine-studio-session="c.d"; drivine-studio-session=e%2Ef')).toEqual(['a=b', '"c.d"', 'e%2Ef'])
    expect(sessionCookies(Array.from({ length: 300 }, (_, i) => `drivine-studio-session=${i}`).join('; '))).toHaveLength(300)
  })
})

describe('the deskHost marker (#143)', () => {
  // Desk's launch contract: an app whose backend sets a session cookie names it in its marker, so the host can remove
  // copies of it in any other shape, and with them a session the page should no longer have.
  it('names the session cookie the studio sets, by a name every host accepts', () => {
    const { deskHost } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    expect(deskHost).toEqual({ protocol: 1, sessionCookie: SESSION_COOKIE })
    expect(SESSION_COOKIE).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    expect(sessionCookie('x')).toMatch(new RegExp(`^${SESSION_COOKIE}=x;`))
  })
})

describe('listeningRefused', () => {
  it('takes 127.0.0.1 on the registered port', () => {
    expect(listeningRefused(hosted, { HOSTNAME: '127.0.0.1', PORT: '54210' })).toBeUndefined()
  })

  it.each([
    [{ PORT: '54210' }, 'HOSTNAME is not set'],
    [{ HOSTNAME: '0.0.0.0', PORT: '54210' }, 'HOSTNAME is 0.0.0.0'],
    [{ HOSTNAME: 'localhost', PORT: '54210' }, 'HOSTNAME is localhost'],
    [{ HOSTNAME: '127.0.0.1' }, 'PORT is not set'],
    [{ HOSTNAME: '127.0.0.1', PORT: '5187' }, 'PORT is 5187'],
  ])('refuses %o', (env, why) => expect(listeningRefused(hosted, env)).toContain(why))
})

describe('gate', () => {
  const at = (path: string, more: Partial<{ host: string | null; origin: string | null; cookie: string }> = {}) =>
    ({ path, host: HOST_HOST, origin: null, cookie: undefined, ...more })

  it('lets everything through where the studio runs on its own, as before', () => {
    for (const request of [at('/'), at('/api/connections'), at('/api/x', { host: 'evil.example', origin: 'https://evil.example' }), at('/desk/session')]) {
      expect(gate(request, {})).toBeUndefined()
    }
  })

  it('refuses everything where hosted mode is half set up', () => {
    expect(gate(at('/'), { DESK_ORIGIN: ORIGIN })).toMatchObject({ status: 500 })
  })

  it('needs the session cookie on every /api route, hosted', () => {
    expect(gate(at('/api/connections'), ENV)).toMatchObject({ status: 401 })
    expect(gate(at('/api'), ENV)).toMatchObject({ status: 401 })
    expect(gate(at('/api/desk/lifecycle', { cookie: 'forged.value' }), ENV)).toMatchObject({ status: 401 })
    expect(gate(at('/api/connections', { cookie: newSession(hosted) }), ENV)).toBeUndefined()
  })

  it('lets the page and /desk/session through without it, as they come before it', () => {
    expect(gate(at('/'), ENV)).toBeUndefined()
    expect(gate(at('/_next/static/chunk.js'), ENV)).toBeUndefined()
    expect(gate(at('/desk/session', { origin: ORIGIN }), ENV)).toBeUndefined()
    expect(gate(at('/apis'), ENV)).toBeUndefined()
  })

  it.each([
    ['a rebound name', { host: 'evil.example:54210' }],
    ['another port', { host: '127.0.0.1:54211' }],
    ['localhost', { host: 'localhost:54210' }],
    ['no host', { host: null }],
  ])('refuses %s as the Host, even with the cookie', (_, more) => {
    expect(gate(at('/api/connections', { cookie: newSession(hosted), ...more }), ENV)).toMatchObject({ status: 403 })
    expect(gate(at('/', more), ENV)).toMatchObject({ status: 403 })
  })

  it('refuses a page of another origin, even with the cookie', () => {
    expect(gate(at('/api/connections', { cookie: newSession(hosted), origin: 'http://127.0.0.1:54211' }), ENV)).toMatchObject({ status: 403 })
  })

  it('refuses a sign-in to another host or from another origin as the route refuses every sign-in, saying nothing of why', () => {
    const refused = { status: 403, error: SIGN_IN_REFUSED }
    expect(gate(at('/desk/session', { host: '127.0.0.1:54211', origin: ORIGIN }), ENV)).toEqual(refused)
    expect(gate(at('/desk/session', { origin: 'https://example.com' }), ENV)).toEqual(refused)
  })
})

/**
 * Each spelling of an /api path that a request could carry. On the built,
 * hosted server none reached a route without the cookie (see the PR): each was refused, a 404, or a 308 to the plain
 * path. The gate needs the cookie for every one of them all the same, so a Next that routed one differently would
 * still find it shut.
 */
const API_SPELLINGS = [
  '/api', '/api/connections', '/%61pi/connections', '/api%2Fconnections', '//api/connections', '/api/../api/connections',
  '/%2561pi/connections', '/x/../api/connections', '/x/%2e%2e/api/connections', '/./api/connections', '/API/connections',
  '/api/connections/', '/api//connections', '/api%5Cconnections', '/%2Fapi/connections', '/x/..%2Fapi/connections',
  '///api/connections', '/%41PI/connections', '/api%2fconnections', '/%E0%A4%A', '/api\\connections',
]

describe('underApi', () => {
  it.each(API_SPELLINGS)('takes %s as an /api path', path => expect(underApi(path)).toBe(true))

  it.each(['/', '/desk/session', '/_next/static/chunks/main-1a2b.js', '/apis', '/x/api', '/apiary/x', '/favicon.ico', '/desk/cow.png', '/x/../desk/session'])(
    'takes %s as no /api path',
    path => expect(underApi(path)).toBe(false),
  )

  it.each(['/_next/image?url=%2Fapi%2Fconnections&w=64&q=75', '/_next/image', '/_NEXT/Image', '//_next//image', '/x/../_next/image'])(
    'takes Next\'s image optimizer, %s, as one, as it fetches what it is given from the studio',
    path => expect(underApi(path.split('?')[0] as string)).toBe(true),
  )

  it.each(['/_next/static/media/image.png', '/_next/imagery', '/image', '/x/_next/image'])('takes %s as neither', path => expect(underApi(path)).toBe(false))

  it.each(API_SPELLINGS)('needs the cookie for %s, hosted', path => {
    expect(gate({ path, host: HOST_HOST, origin: null, cookie: undefined }, hostedEnv())).toMatchObject({ status: 401 })
  })
})

/*
 * The standalone fallback: a host that starts server.js itself with DESK_* set (and the studio run on its own, with
 * none) is served from the environment through each function's default, as before the launch pipe. A launch path that
 * changes where the defaults read must keep these. standaloneServer.built.test.ts checks the same on the built server.
 */
describe('the DESK_* environment, read by default', () => {
  const settings = hostedEachTest()
  const clear = (...names: string[]) => {
    for (const name of names) delete process.env[name]
  }
  const at = (path: string, cookie?: string) => ({ path, host: HOST_HOST, origin: null, cookie })

  it('is off with none of them set, and the gate lets everything through', () => {
    clear('DESK_SESSION_SECRET', 'DESK_WORKSPACE_ID', 'DESK_ORIGIN')
    expect(hostedMode()).toBeUndefined()
    expect(gate(at('/api/connections'))).toBeUndefined()
    expect(gate({ path: '/api/connections', host: 'localhost:5187', origin: 'http://localhost:5187', cookie: undefined })).toBeUndefined()
  })

  it('is on with all three set, as the host gave them', () => {
    expect(hostedMode()).toMatchObject({ workspace: 'drivine-studio', origin: ORIGIN, port: '54210' })
    expect(hostedMode()?.secret).toEqual(Buffer.from(settings().DESK_SESSION_SECRET, 'base64url'))
    expect(gate(at('/api/connections'))).toMatchObject({ status: 401 })
    expect(gate(at('/api/connections', newSession(hostedMode() as Hosted)))).toBeUndefined()
    expect(gate({ ...at('/'), host: 'localhost:54210' })).toMatchObject({ status: 403 })
  })

  it('takes HOSTNAME and PORT from the environment for where it listens', () => {
    Object.assign(process.env, { HOSTNAME: '127.0.0.1', PORT: '54210' })
    expect(listeningRefused(hostedMode() as Hosted)).toBeUndefined()
    process.env.HOSTNAME = '0.0.0.0'
    expect(listeningRefused(hostedMode() as Hosted)).toContain('HOSTNAME is 0.0.0.0')
    process.env.HOSTNAME = '127.0.0.1'
    process.env.PORT = '54211'
    expect(listeningRefused(hostedMode() as Hosted)).toContain('PORT is 54211')
  })

  it('refuses everything, half set up, rather than run as if on its own', () => {
    clear('DESK_SESSION_SECRET', 'DESK_WORKSPACE_ID')
    expect(() => hostedMode()).toThrow(HostedMisconfigured)
    expect(gate(at('/'))).toMatchObject({ status: 500 })
  })

  it('takes a secret of exactly 32 bytes, 43 characters as a Desk host makes it', () => {
    const secret = randomBytes(32).toString('base64url')
    expect(secret).toHaveLength(43)
    expect(hostedMode({ ...ENV, DESK_SESSION_SECRET: secret })?.secret).toHaveLength(32)
    expect(() => hostedMode({ ...ENV, DESK_SESSION_SECRET: randomBytes(31).toString('base64url') })).toThrow(HostedMisconfigured)
  })
})
