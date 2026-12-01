import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ask, server, urlOf, setBackend } from './backend'
import { runCypher } from './database'
import { iconUrl } from './icons'

afterEach(() => {
  setBackend(server)
  vi.unstubAllGlobals()
})

describe('the page’s requests', () => {
  it('go to the studio’s server as they are made, the same arguments and the same answer', async () => {
    const answer = Response.json({})
    const fetched = vi.fn(async () => answer)
    vi.stubGlobal('fetch', fetched)
    const init = { method: 'POST', signal: new AbortController().signal }
    expect(await ask('/api/x?y=1', init)).toBe(answer)
    expect(fetched).toHaveBeenCalledExactlyOnceWith('/api/x?y=1', init)
    expect(fetched.mock.contexts).toEqual([undefined])
    expect(urlOf('/api/icons/svg/user')).toBe('/api/icons/svg/user')
  })

  it('go to another that answers for it, and none to the server', async () => {
    const fetched = vi.fn()
    vi.stubGlobal('fetch', fetched)
    const asked = vi.fn(async () => Response.json({ rows: [] }))
    setBackend({ ask: asked, url: path => `blob:${path}` })
    expect(await runCypher({ connection: 'c', statement: 'RETURN 1' } as never)).toEqual({ rows: [] })
    expect(asked).toHaveBeenCalledExactlyOnceWith('/api/cypher', expect.objectContaining({ method: 'POST', body: JSON.stringify({ connection: 'c', statement: 'RETURN 1' }) }))
    expect(iconUrl('a b')).toBe('blob:/api/icons/svg/a%20b')
    expect(fetched).not.toHaveBeenCalled()
  })

  it('refuses as the other refuses, with its words', async () => {
    setBackend({ ask: async () => Response.json({ error: 'No such label.' }, { status: 400 }), url: path => path })
    await expect(runCypher({ connection: 'c', statement: 'x' } as never)).rejects.toThrow('No such label.')
  })

  it('are all made here: nothing else in the page asks the server by itself', () => {
    const files = readdirSync(__dirname).filter(it => /\.tsx?$/.test(it) && !/\.test\./.test(it) && it !== 'backend.ts')
    expect(files.length).toBeGreaterThan(30)
    const around = files.filter(it => /\bfetch\s*\(|\bfetch\b\s*[,)]|XMLHttpRequest|EventSource|WebSocket|sendBeacon/.test(readFileSync(join(__dirname, it), 'utf8')))
    expect(around).toEqual([])
  })
})
