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

/** Whether a file of the page's asks the server by itself, or has the browser load one of its paths. */
const around = (text: string): boolean =>
  /\bfetch\b|XMLHttpRequest|EventSource|WebSocket|sendBeacon/.test(text)
  || /(?:\b(?:src|href|action)\s*=\s*\{?|url\()\s*['"`]?(?:\/api\b|(?:\$\{)?API\b)/.test(text)
  || (/['"`(]\/api\b/.test(text) && !/from '(?:\.\.?\/)+(?:studio\/)?backend'/.test(text))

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
    const pages = (dir: string) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(it => join(dir, it))
    const app = join(__dirname, '../app')
    const files = [...pages(__dirname), ...pages(app).filter(it => !it.startsWith(join(app, 'api')))]
      // hosted.ts is the server's way in where a host signs the page in: backend.ts asks through it.
      .filter(it => /\.(tsx?|css)$/.test(it) && !/\.test\./.test(it) && it !== join(__dirname, 'backend.ts') && it !== join(__dirname, 'hosted.ts'))
    expect(files.length).toBeGreaterThan(30)
    expect(files).toEqual(expect.arrayContaining([join(app, 'layout.tsx'), join(__dirname, 'studio.css')]))
    expect(files.filter(it => around(readFileSync(it, 'utf8')))).toEqual([])
  })

  it.each([
    ["fetch('/x')"], ['const get = fetch\n'], ['fetch.call(null, x)'], ["window['fetch'](x)"], ["new EventSource(x)"],
    ["<img src={`/api/icons/svg/${name}`} />"], ["mask: url('/api/icons/svg/user');"], ['mask: url(/api/icons/svg/user);'],
    ["import { ask } from './backend'\nimage.src = `${API}/svg/user`"], ["import { ask } from './backend'\nstyle={{ maskImage: `url(${API}/svg/user)` }}"],
    ["import { ask } from './backend'\n<a href={'/api/x'}>"], ["import { ask } from './backend'\n<img src={API} />"],
  ])('are seen to go round it: %s', text => expect(around(text)).toBe(true))

  it.each([["import { ask } from './backend'\nask('/api/x')"], ["import { listQueries } from './savedQueries'"], ["from src/app/api/connections"]])(
    'are not seen to go round it: %s', text => expect(around(text)).toBe(false))
})
