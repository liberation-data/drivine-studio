import { afterEach, describe, expect, it, vi } from 'vitest'
import { onLifecycle } from './hosted'
import type { LifecycleDone } from './hosted'

afterEach(() => vi.restoreAllMocks())

const answering = (...answers: object[]) => {
  const ask = vi.fn(async (_path: string, _init: RequestInit) => Response.json(answers.shift()))
  return ask as unknown as typeof fetch & typeof ask
}

describe('onLifecycle', () => {
  it('answers suspended once, where the host may stop the server', async () => {
    const done: LifecycleDone[] = []
    const ask = answering({ to: 'suspended', stoppable: true })
    await onLifecycle('suspended', it => done.push(it), ask)
    expect(done).toEqual([{ to: 'suspended', stoppable: true }])
    expect(JSON.parse(ask.mock.calls[0]![1]!.body as string)).toEqual({ to: 'suspended', untilWritten: false })
  })

  it('answers again once a write has ended, where the host may not stop the server yet', async () => {
    const done: LifecycleDone[] = []
    const ask = answering({ to: 'suspended', stoppable: false }, { to: 'suspended', stoppable: true })
    await onLifecycle('suspended', it => done.push(it), ask)
    expect(done).toEqual([{ to: 'suspended', stoppable: false }, { to: 'suspended', stoppable: true }])
    expect(JSON.parse(ask.mock.calls[1]![1]!.body as string)).toEqual({ to: 'suspended', untilWritten: true })
  })

  it('answers the other states once', async () => {
    const done: LifecycleDone[] = []
    await onLifecycle('hidden', it => done.push(it), answering({ to: 'hidden' }))
    expect(done).toEqual([{ to: 'hidden' }])
  })

  it('fails, rather than answer, where the server turned it down', async () => {
    const done: LifecycleDone[] = []
    const ask = vi.fn(async () => new Response(null, { status: 401 })) as unknown as typeof fetch
    await expect(onLifecycle('suspended', it => done.push(it), ask)).rejects.toThrow('401')
    expect(done).toEqual([])
  })
})

describe('signing in, hosted', () => {
  it("has the host's token taken for the cookie once, before the page's first request", async () => {
    vi.resetModules()
    const { hostedFetch } = await import('./hosted')
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${path} ${init?.body ?? ''}`)
      return path === '/desk/session' ? new Response(null, { status: 204 }) : Response.json([])
    }))
    const token = vi.fn().mockResolvedValueOnce('v1.a.b').mockResolvedValue(null)
    await hostedFetch({ token }, '/api/connections')
    await hostedFetch({ token }, '/api/models')
    expect(calls).toEqual(['POST /desk/session {"token":"v1.a.b"}', 'GET /api/connections ', 'GET /api/models '])
    expect(token).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('fails every request where the host gave no token, without asking the server', async () => {
    vi.resetModules()
    const { hostedFetch } = await import('./hosted')
    const fetched = vi.fn()
    vi.stubGlobal('fetch', fetched)
    const host = { token: async () => null }
    await expect(hostedFetch(host, '/api/connections')).rejects.toThrow('The host gave no sign-in token')
    await expect(hostedFetch(host, '/api/connections')).rejects.toThrow('The host gave no sign-in token')
    expect(fetched).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('says why the server turned the sign-in down', async () => {
    vi.resetModules()
    const { hostedFetch } = await import('./hosted')
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'The token has expired.' }, { status: 403 })))
    await expect(hostedFetch({ token: async () => 'v1.a.b' }, '/api/connections')).rejects.toThrow('The token has expired.')
    vi.unstubAllGlobals()
  })
})

describe('the server, run on its own', () => {
  it('is asked directly, with no sign-in, where no host lends the page deskHost', async () => {
    const { server } = await import('./backend')
    const fetched = vi.fn(async () => Response.json([]))
    vi.stubGlobal('fetch', fetched)
    await server.ask('/api/connections', { method: 'GET' })
    expect(fetched.mock.calls).toEqual([['/api/connections', { method: 'GET' }]])
    vi.unstubAllGlobals()
  })
})

describe('a session the server no longer knows', () => {
  it('has the page loaded again for a new token, but not twice within a minute', async () => {
    vi.resetModules()
    const { hostedFetch } = await import('./hosted')
    vi.stubGlobal('fetch', vi.fn(async (path: string) => new Response(null, { status: path === '/desk/session' ? 204 : 401 })))
    const stored = new Map<string, string>()
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) })
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    const host = { token: async () => 'v1.a.b' }
    expect((await hostedFetch(host, '/api/connections')).status).toBe(401)
    expect((await hostedFetch(host, '/api/connections')).status).toBe(401)
    expect(reload).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })
})

describe('the server, hosted', () => {
  it("is asked through the host's sign-in, where the host lends the page deskHost", async () => {
    vi.resetModules()
    const { server } = await import('./backend')
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      calls.push(path)
      return path === '/desk/session' ? new Response(null, { status: 204 }) : Response.json([])
    }))
    vi.stubGlobal('deskHost', { token: async () => 'v1.a.b' })
    await server.ask('/api/connections', { method: 'GET' })
    expect(calls).toEqual(['/desk/session', '/api/connections'])
    vi.unstubAllGlobals()
  })
})
