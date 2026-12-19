import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { answers, filesToOpen, guardWindow, ownPage, pickerParent, waitForServer } from './server-start.cjs'

let server = null

const listen = (handler = (_, response) => response.end()) =>
  new Promise(resolve => {
    server = createServer(handler)
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`))
  })

// A port nothing listens on: one the system gave out and took back.
const freeUrl = async () => {
  const url = await listen()
  await new Promise(resolve => server.close(resolve))
  server = null
  return url
}

afterEach(async () => {
  server?.closeAllConnections()
  if (server) await new Promise(resolve => server.close(resolve))
  server = null
})

describe('answers', () => {
  it('is true when a server is listening', async () => {
    expect(await answers(await listen())).toBe(true)
  })

  it('is false when nothing is', async () => {
    expect(await answers(await freeUrl())).toBe(false)
  })

  it('is false, rather than waiting for ever, when a server takes the connection but never answers', async () => {
    const url = await listen(() => {})
    expect(await answers(url, 100)).toBe(false)
  })
})

describe('waitForServer', () => {
  it('resolves once the server answers', async () => {
    await expect(waitForServer(await listen(), { timeoutMs: 1000, intervalMs: 10 })).resolves.toBeUndefined()
  })

  it('fails at the timeout when nothing answers', async () => {
    await expect(waitForServer(await freeUrl(), { timeoutMs: 100, intervalMs: 10 })).rejects.toThrow(/did not answer/)
  })

  it('fails at the timeout when a server takes the connection but never answers', async () => {
    const started = Date.now()
    await expect(waitForServer(await listen(() => {}), { timeoutMs: 200, intervalMs: 10 })).rejects.toThrow(/did not answer/)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('fails as soon as the server has stopped, not at the timeout', async () => {
    const url = await freeUrl()
    const started = Date.now()
    await expect(
      waitForServer(url, { timeoutMs: 10000, intervalMs: 10, stopped: () => 'The studio server exited with code 1' }),
    ).rejects.toThrow('exited with code 1')
    expect(Date.now() - started).toBeLessThan(1000)
  })
})

describe('the studio\'s own page (#205)', () => {
  const studio = 'http://localhost:5187'
  it('is any page of the same origin', () => {
    expect(ownPage('http://localhost:5187/', studio)).toBe(true)
    expect(ownPage('http://localhost:5187/explore?x=1#y', studio)).toBe(true)
  })

  it('is not another origin that only starts the same', () => {
    expect(ownPage('http://localhost:51870/', studio)).toBe(false)
    expect(ownPage('http://localhost:5187.example.com/', studio)).toBe(false)
    expect(ownPage('https://localhost:5187/', studio)).toBe(false)
    expect(ownPage('http://127.0.0.1:5187/', studio)).toBe(false)
  })

  it('is not a URL that doesn\'t parse, or none', () => {
    expect(ownPage('not a url', studio)).toBe(false)
    expect(ownPage(undefined, studio)).toBe(false)
    expect(ownPage('', studio)).toBe(false)
  })

  it('is not one page with no origin because another has none', () => {
    expect(ownPage('data:text/html,a', 'data:text/html,b')).toBe(false)
    expect(ownPage('about:blank', 'about:blank')).toBe(false)
  })
})

describe('the studio\'s window (#205)', () => {
  const studio = 'http://localhost:5187'
  const windowOf = () => {
    const listeners = {}
    const opened = []
    const contents = {
      on: (name, listener) => { listeners[name] = listener },
      setWindowOpenHandler: handler => { listeners.open = handler },
    }
    guardWindow(contents, studio, url => opened.push(url))
    const navigate = url => {
      let prevented = false
      listeners['will-navigate']({ url, preventDefault: () => { prevented = true } })
      return prevented
    }
    return { navigate, open: url => listeners.open({ url }), opened }
  }

  it('stays on the studio\'s own pages', () => {
    const win = windowOf()
    expect(win.navigate('http://localhost:5187/explore')).toBe(false)
    expect(win.opened).toEqual([])
  })

  it('doesn\'t go to another origin, but opens a web page in the browser', () => {
    const win = windowOf()
    expect(win.navigate('http://localhost:51870/')).toBe(true)
    expect(win.navigate('https://example.com/docs')).toBe(true)
    expect(win.opened).toEqual(['http://localhost:51870/', 'https://example.com/docs'])
  })

  it('opens a new window\'s web page in the browser, never in the studio', () => {
    const win = windowOf()
    expect(win.open('https://example.com/')).toEqual({ action: 'deny' })
    expect(win.open('mailto:someone@example.com')).toEqual({ action: 'deny' })
    expect(win.opened).toEqual(['https://example.com/', 'mailto:someone@example.com'])
  })

  it('hands the system nothing but a web page or a mail address', () => {
    const win = windowOf()
    expect(win.navigate('file:///Applications/Calculator.app')).toBe(true)
    expect(win.open('file:///etc/passwd')).toEqual({ action: 'deny' })
    expect(win.open('smb://evil.example/share')).toEqual({ action: 'deny' })
    expect(win.open('javascript:alert(1)')).toEqual({ action: 'deny' })
    expect(win.opened).toEqual([])
  })
})

describe('the window a file picker belongs to (#237)', () => {
  const win = { id: 1 }

  it('is none on Linux, where a portal picker that never answers would leave the window taking no clicks', () => {
    expect(pickerParent(win, 'linux')).toEqual([])
  })

  it('is the window on a Mac and on Windows, whose pickers are the app\'s own sheets and dialogs', () => {
    expect(pickerParent(win, 'darwin')).toEqual([win])
    expect(pickerParent(win, 'win32')).toEqual([win])
  })
})

describe('filesToOpen (#236)', () => {
  const packaged = { cwd: '/home/ann/work', packaged: true }
  const fromSource = { cwd: '/home/ann/work', packaged: false }

  it('is none where the launch names no file', () => {
    expect(filesToOpen(['/opt/Drivine Studio/drivine-studio'], packaged)).toEqual([])
    expect(filesToOpen(['/usr/bin/electron', '.'], fromSource)).toEqual([])
  })

  it('is the file named, resolved against the launching shell', () => {
    expect(filesToOpen(['/opt/Drivine Studio/drivine-studio', 'store.db'], packaged)).toEqual(['/home/ann/work/store.db'])
    expect(filesToOpen(['/opt/Drivine Studio/drivine-studio', '/data/app.sqlite'], packaged)).toEqual(['/data/app.sqlite'])
  })

  it('passes over the app path when run from source', () => {
    expect(filesToOpen(['/usr/bin/electron', '.', 'store.db'], fromSource)).toEqual(['/home/ann/work/store.db'])
  })

  it('passes over the app path behind the flags, as Chromium hands a second launch\'s argv over', () => {
    expect(filesToOpen(['/usr/bin/electron', '--no-sandbox', '--ozone-platform=x11', '/src/studio'], fromSource)).toEqual([])
    expect(filesToOpen(['/usr/bin/electron', '--no-sandbox', '/src/studio', 'store.db'], fromSource)).toEqual(['/home/ann/work/store.db'])
  })

  it('passes over Chromium\'s and Electron\'s flags, and a Mac\'s process serial', () => {
    const argv = ['/Applications/Drivine Studio.app/Contents/MacOS/Drivine Studio', '-psn_0_123', '--allow-file-access-from-files', 'a.db', '--no-sandbox']
    expect(filesToOpen(argv, packaged)).toEqual(['/home/ann/work/a.db'])
  })

  it('is each file where several are named, in order', () => {
    expect(filesToOpen(['/opt/x/drivine-studio', 'one.db', 'two.db'], packaged)).toEqual(['/home/ann/work/one.db', '/home/ann/work/two.db'])
  })

  it('reads the file:// URL a Linux desktop\'s Open With hands over, spaces and all', () => {
    expect(filesToOpen(['/opt/x/drivine-studio', 'file:///home/ann/My%20App/store.db'], packaged)).toEqual(['/home/ann/My App/store.db'])
  })

  it('passes over a URL that names no local file', () => {
    expect(filesToOpen(['/opt/x/drivine-studio', 'sftp://box/store.db', 'file://box/store.db', 'a.db'], packaged)).toEqual(['/home/ann/work/a.db'])
  })
})
