import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MockInstance } from 'vitest'
import { register } from './instrumentation'

const SECRET = randomBytes(32).toString('base64url')
const HOSTED = {
  NEXT_RUNTIME: 'nodejs', DESK_SESSION_SECRET: SECRET, DESK_WORKSPACE_ID: 'drivine-studio', DESK_ORIGIN: 'http://127.0.0.1:54210',
  HOSTNAME: '127.0.0.1', PORT: '54210',
}
// The world's database, as a Desk host gives it in Drivine's own variables. Kept here until a shared hosted fixture lands.
const PASSWORD = 'world-db-secret-0x5f3759df'
const WORLD_DB = { DATABASE_TYPE: 'NEO4J', DATABASE_HOST: 'localhost', DATABASE_PORT: '7687', DATABASE_USER: 'neo4j', DATABASE_PASSWORD: PASSWORD }
const saved = { ...process.env }
let exit: MockInstance<typeof process.exit>
let logged: MockInstance<typeof console.error>

beforeEach(() => {
  exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  process.env = { ...saved }
  vi.restoreAllMocks()
})

const starting = (env: Record<string, string | undefined>) => {
  for (const name of [...Object.keys(HOSTED), ...Object.keys(WORLD_DB)]) delete process.env[name]
  for (const [name, value] of Object.entries(env)) if (value !== undefined) process.env[name] = value
  return register()
}

describe('register', () => {
  it('lets the studio run on its own start as before, wherever it listens', async () => {
    await starting({ NEXT_RUNTIME: 'nodejs', HOSTNAME: '0.0.0.0', PORT: '5187' })
    expect(exit).not.toHaveBeenCalled()
    expect(logged).not.toHaveBeenCalled()
  })

  it('lets the studio start hosted on 127.0.0.1 and the registered port', async () => {
    await starting(HOSTED)
    expect(exit).not.toHaveBeenCalled()
  })

  it.each([
    ['listening on every interface', { ...HOSTED, HOSTNAME: '0.0.0.0' }],
    ['on another port', { ...HOSTED, PORT: '5187' }],
    ['half set up', { ...HOSTED, DESK_WORKSPACE_ID: undefined }],
    ['with a secret too short', { ...HOSTED, DESK_SESSION_SECRET: 'short' }],
  ])('stops the server hosted %s, and never logs the secret', async (_, env) => {
    await starting(env)
    expect(exit).toHaveBeenCalledWith(1)
    expect(String(logged.mock.calls[0]?.[0])).toMatch(/^Drivine Studio can't start hosted: /)
    expect(String(logged.mock.calls)).not.toContain(env.DESK_SESSION_SECRET)
  })

  it('starts hosted on a world database that can be used, saying nothing of it', async () => {
    await starting({ ...HOSTED, ...WORLD_DB })
    expect(exit).not.toHaveBeenCalled()
    expect(logged).not.toHaveBeenCalled()
  })

  it.each([
    ['a type Drivine doesn\'t know', { ...WORLD_DB, DATABASE_TYPE: 'MONGO' }, /DATABASE_TYPE is MONGO, which is not a type Drivine knows/],
    ['no host', { ...WORLD_DB, DATABASE_HOST: undefined }, /Give the host/],
    ['a port that is not one', { ...WORLD_DB, DATABASE_PORT: 'bolt' }, /The port must be a whole number/],
  ])('still starts hosted on a world database with %s, saying so once, never with its password', async (_, world, said) => {
    await starting({ ...HOSTED, ...world })
    expect(exit).not.toHaveBeenCalled()
    expect(logged).toHaveBeenCalledOnce()
    expect(String(logged.mock.calls[0]?.[0])).toMatch(/^Drivine Studio starts hosted, but its connection from the environment can't be used: /)
    expect(String(logged.mock.calls[0]?.[0])).toMatch(said)
    expect(String(logged.mock.calls)).not.toContain(PASSWORD)
  })

  it('run on its own, says nothing of a world database that can\'t be used, as before', async () => {
    await starting({ NEXT_RUNTIME: 'nodejs', ...WORLD_DB, DATABASE_TYPE: 'MONGO' })
    expect(exit).not.toHaveBeenCalled()
    expect(logged).not.toHaveBeenCalled()
  })

  it('still stops the server hosted mode half set up, whatever the world database', async () => {
    await starting({ ...HOSTED, DESK_ORIGIN: undefined, ...WORLD_DB, DATABASE_TYPE: 'MONGO' })
    expect(exit).toHaveBeenCalledWith(1)
    expect(logged).toHaveBeenCalledOnce()
    expect(String(logged.mock.calls[0]?.[0])).toMatch(/^Drivine Studio can't start hosted: /)
  })

  it('does nothing on the edge runtime', async () => {
    await starting({ ...HOSTED, NEXT_RUNTIME: 'edge', HOSTNAME: '0.0.0.0' })
    expect(exit).not.toHaveBeenCalled()
  })
})
