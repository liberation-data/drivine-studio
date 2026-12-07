import { randomBytes } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { checkLaunch, LAUNCH_MAX, LaunchRefused, onLeaseEnd, readLaunch } from './desk-launch.cjs'

const SECRET = randomBytes(32).toString('base64url')
const launch = (over = {}) => ({
  schema: 1,
  deskSession: { secret: SECRET, workspace: 'drivine-studio', origin: 'http://127.0.0.1:47213' },
  listen: { host: '127.0.0.1', port: 47213 },
  ...over,
})

/** A stdin as a host gives it: the launch's line, then whatever the host does with the lease. */
const stdin = () => new PassThrough()

describe('readLaunch', () => {
  it('reads the one line the host writes, and leaves stdin flowing, so its end is still heard', async () => {
    const input = stdin()
    const read = readLaunch(input)
    input.write(`${JSON.stringify(launch())}\n`)
    expect(await read).toEqual(launch())
    const ended = new Promise(resolve => input.on('end', resolve))
    input.write('anything after the line is not read\n')
    input.end()
    await ended
  })

  it('reads a line that comes in pieces', async () => {
    const input = stdin()
    const read = readLaunch(input)
    const text = `${JSON.stringify(launch())}\n`
    input.write(text.slice(0, 10))
    input.write(text.slice(10))
    expect((await read).listen.port).toBe(47213)
  })

  it('refuses, with exit code 2, a stdin that ends before the line does', async () => {
    const input = stdin()
    const read = readLaunch(input)
    input.end('{"schema":1')
    await expect(read).rejects.toThrow('closed stdin before it sent the launch')
    await expect(read).rejects.toMatchObject({ exitCode: 2 })
  })

  it('refuses a line longer than the most it takes, before reading it whole', async () => {
    const input = stdin()
    const read = readLaunch(input, 100)
    input.write('x'.repeat(101))
    await expect(read).rejects.toThrow('longer than 100 bytes')
    expect(LAUNCH_MAX).toBe(64 * 1024)
  })

  it('refuses a line that is not JSON', async () => {
    const input = stdin()
    const read = readLaunch(input)
    input.write('not json\n')
    await expect(read).rejects.toThrow('not JSON')
  })
})

describe('onLeaseEnd', () => {
  it('hears the lease end where the host closes stdin right after the line, before the caller listens', async () => {
    const input = stdin()
    const read = readLaunch(input)
    input.end(`${JSON.stringify(launch())}\n`)
    await read
    let gone = 0
    onLeaseEnd(input, () => gone++)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(gone).toBe(1)
  })

  it('hears the lease end later, where stdin is still open', async () => {
    const input = stdin()
    const read = readLaunch(input)
    input.write(`${JSON.stringify(launch())}\n`)
    await read
    let gone = 0
    onLeaseEnd(input, () => gone++)
    expect(gone).toBe(0)
    input.end()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(gone).toBe(1)
  })
})

describe('checkLaunch', () => {
  it('takes the world’s database and the studio’s data directory where they are given', () => {
    const database = { type: 'NEO4J', host: 'bolt://127.0.0.1', port: 7687, user: 'neo4j', password: 'p', label: 'My world' }
    expect(checkLaunch(launch({ dataDir: '/data', database }))).toEqual(launch({ dataDir: '/data', database }))
    expect(checkLaunch(launch({ database: null }))).toEqual(launch())
  })

  it('takes a database as a Desk host gives it: a uri, its name as database, readOnly, and fields it doesn’t know', () => {
    const database = {
      type: 'neo4j', uri: 'neo4j+s://world.example:7687', database: 'neo4j', user: 'reader', password: 'token',
      readOnly: true, label: 'World graph (read-only)', somethingNew: { later: true },
    }
    expect(checkLaunch(launch({ database }))).toEqual(launch({ database }))
  })

  it('takes a database without a host, as SQLite is: what is missing is the connection’s problem, not the launch’s', () => {
    const database = { type: 'SQLITE', name: '/data/world.db' }
    expect(checkLaunch(launch({ database }))).toEqual(launch({ database }))
  })

  it.each([
    ['a schema other than 1', launch({ schema: 2 }), 'schema is 2'],
    ['no schema', launch({ schema: undefined }), 'schema is undefined'],
    ['a host other than 127.0.0.1', launch({ listen: { host: 'localhost', port: 47213 } }), 'listen on 127.0.0.1'],
    ['all interfaces', launch({ listen: { host: '0.0.0.0', port: 47213 } }), 'listen on 127.0.0.1'],
    ['a port that is not one', launch({ listen: { host: '127.0.0.1', port: 70000 } }), 'listen on 127.0.0.1'],
    ['no session', launch({ deskSession: undefined }), 'no deskSession'],
    ['a secret too short', launch({ deskSession: { secret: 'c2hvcnQ', workspace: 'w', origin: 'http://127.0.0.1:47213' } }), '32 bytes'],
    ['a secret too long', launch({ deskSession: { secret: randomBytes(48).toString('base64url'), workspace: 'w', origin: 'http://127.0.0.1:47213' } }), '32 bytes'],
    ['a padded secret', launch({ deskSession: { secret: `${SECRET}=`, workspace: 'w', origin: 'http://127.0.0.1:47213' } }), '32 bytes'],
    ['no workspace', launch({ deskSession: { secret: SECRET, workspace: '', origin: 'http://127.0.0.1:47213' } }), 'names no workspace'],
    ['an origin not where it listens', launch({ deskSession: { secret: SECRET, workspace: 'w', origin: 'http://127.0.0.1:1' } }), 'must be http://127.0.0.1:47213'],
    ['a dataDir that is not a path', launch({ dataDir: '' }), 'dataDir is not a path'],
    ['a database without its type', launch({ database: { host: 'h' } }), 'at least its type'],
    ['a database host that is not text', launch({ database: { type: 'NEO4J', host: 1 } }), 'host is not text'],
    ['a database port that is not one', launch({ database: { type: 'NEO4J', host: 'h', port: 'x' } }), 'port is not a port'],
    ['a database uri that is not text', launch({ database: { type: 'NEO4J', uri: 7 } }), 'uri is not text'],
    ['a database name, as database, that is not text', launch({ database: { type: 'NEO4J', database: ['x'] } }), 'database is not text'],
    ['a database readOnly that is not true or false', launch({ database: { type: 'NEO4J', readOnly: 'yes' } }), 'readOnly is not true or false'],
    ['a database password that is not text', launch({ database: { type: 'NEO4J', host: 'h', password: 1 } }), 'password is not text'],
    ['not an object', [], 'not an object'],
  ])('refuses %s, with exit code 2', (_, given, said) => {
    expect(() => checkLaunch(given)).toThrow(said)
    expect(() => checkLaunch(given)).toThrow(LaunchRefused)
  })

  it('never says the secret or the database’s password when it refuses', () => {
    const password = 'the-world-password'
    for (const given of [
      launch({ deskSession: { secret: SECRET, workspace: 'w', origin: 'http://127.0.0.1:1' } }),
      launch({ database: { type: 'NEO4J', host: 'h', port: 'x', password } }),
    ]) {
      try {
        checkLaunch(given)
      } catch (e) {
        expect(e.message).not.toContain(SECRET)
        expect(e.message).not.toContain(password)
      }
    }
  })
})
