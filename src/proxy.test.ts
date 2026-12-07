import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it } from 'vitest'
import { HOST_ORIGIN, hostedEnv } from './server/fixtures/hosted'
import { hostedMode, newSession, SESSION_COOKIE } from './server/hosted'
import type { Hosted } from './server/hosted'
import { proxy } from './proxy'

const ORIGIN = HOST_ORIGIN
const HOSTED = hostedEnv()
const saved = { ...process.env }

afterEach(() => {
  process.env = { ...saved }
})

const standalone = () => {
  for (const name of Object.keys(HOSTED)) delete process.env[name]
}

/** A request as the browser sends it: its Host header is the URL's. */
const request = (url: string, headers: Record<string, string> = {}) => new NextRequest(url, { headers: { host: new URL(url).host, ...headers } })

/** Whether the proxy passed the request on to its route, as NextResponse.next() marks it. */
const passed = (answer: Response) => answer.headers.get('x-middleware-next') === '1'

describe('proxy', () => {
  it('passes every request on unchanged where the studio runs on its own, as before', () => {
    standalone()
    for (const it of [
      request('http://localhost:5187/api/connections'),
      request('http://localhost:5187/api/connections', { origin: 'http://localhost:5187' }),
      request('http://studio.example/api/connections'),
      request('http://localhost:5187/'),
    ]) {
      expect(passed(proxy(it))).toBe(true)
    }
  })

  it('passes a hosted /api request on with the session cookie, from the registered origin', () => {
    Object.assign(process.env, HOSTED)
    const cookie = `${SESSION_COOKIE}=${newSession(hostedMode() as Hosted)}`
    expect(passed(proxy(request(`${ORIGIN}/api/connections`, { cookie, origin: ORIGIN })))).toBe(true)
    expect(passed(proxy(request(`${ORIGIN}/`)))).toBe(true)
  })

  // Desk's README, "Signing in": a request is taken if any copy of the cookie is good. Next's cookies keep the last.
  it('passes a hosted /api request on where any copy of the session cookie is good', () => {
    Object.assign(process.env, HOSTED)
    const good = `${SESSION_COOKIE}=${newSession(hostedMode() as Hosted)}`
    for (const cookie of [`${good}; ${SESSION_COOKIE}=stale.value`, `${SESSION_COOKIE}=stale.value; ${good}`]) {
      expect(passed(proxy(request(`${ORIGIN}/api/connections`, { cookie, origin: ORIGIN })))).toBe(true)
    }
    expect(proxy(request(`${ORIGIN}/api/connections`, { cookie: `${SESSION_COOKIE}=a.b; ${SESSION_COOKIE}=c.d` })).status).toBe(401)
  })

  it('refuses a hosted /api request without the cookie, and one to another host or from another origin', async () => {
    Object.assign(process.env, HOSTED)
    const cookie = `${SESSION_COOKIE}=${newSession(hostedMode() as Hosted)}`
    const none = proxy(request(`${ORIGIN}/api/connections`))
    expect(none.status).toBe(401)
    expect(passed(none)).toBe(false)
    expect(proxy(request('http://localhost:54210/api/connections', { cookie })).status).toBe(403)
    expect(proxy(request(`${ORIGIN}/api/connections`, { cookie, origin: 'https://example.com' })).status).toBe(403)
  })

  it('refuses a sign-in from another origin with the one answer every failed sign-in has', async () => {
    Object.assign(process.env, HOSTED)
    const answer = proxy(request(`${ORIGIN}/desk/session`, { origin: 'https://example.com' }))
    expect(answer.status).toBe(403)
    expect(await answer.json()).toEqual({ error: 'Sign-in refused.' })
  })

  it('refuses everything, without saying the secret, where hosted mode is half set up', async () => {
    Object.assign(process.env, HOSTED)
    delete process.env.DESK_WORKSPACE_ID
    const answer = proxy(request(`${ORIGIN}/`))
    expect(answer.status).toBe(500)
    expect(await answer.text()).not.toContain(HOSTED.DESK_SESSION_SECRET)
  })
})

describe('the proxy, hosted, on each spelling of an /api path', () => {
  it.each([
    '/%61pi/connections', '/api%2Fconnections', '/api/../api/connections', '/%2561pi/connections', '/x/../api/connections',
    '/x/%2e%2e/api/connections', '/./api/connections', '/API/connections', '/api%5Cconnections', '/%2Fapi/connections', '/x/..%2Fapi/connections',
  ])('refuses %s without the cookie', path => {
    Object.assign(process.env, HOSTED)
    const answer = proxy(request(`${ORIGIN}${path}`))
    expect(passed(answer)).toBe(false)
    expect(answer.status).toBe(401)
  })
})
