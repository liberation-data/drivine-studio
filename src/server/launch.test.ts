import { afterEach, describe, expect, it } from 'vitest'
import { fromEnvironment } from './connections'
import { hostedMode } from './hosted'
import { deskLaunch, LAUNCH, settings } from './launch'
import type { DeskLaunch } from './launch'
import { newSecret } from './fixtures/hosted'

const LAUNCHED: DeskLaunch = {
  schema: 1,
  deskSession: { secret: newSecret(), workspace: 'drivine-studio', origin: 'http://127.0.0.1:47213' },
  listen: { host: '127.0.0.1', port: 47213 },
  database: { type: 'NEO4J', host: 'bolt://127.0.0.1', port: 7687, user: 'neo4j', password: 'world-password', name: 'neo4j', label: 'My world' },
}

const launched = (launch: DeskLaunch | undefined) => {
  ;(globalThis as { [LAUNCH]?: DeskLaunch })[LAUNCH] = launch
}

afterEach(() => launched(undefined))

describe('settings', () => {
  it('are the environment where nothing launched the studio', () => {
    const env = { DESK_ORIGIN: 'http://127.0.0.1:1', DATABASE_TYPE: 'POSTGRES' }
    expect(settings(env, undefined)).toBe(env)
  })

  it("are the launch's, in the environment's names, and none of the environment's, where a host launched it", () => {
    const env = { DESK_SESSION_SECRET: 'from-env', DATABASE_TYPE: 'POSTGRES', DATABASE_PASSWORD: 'env-password' }
    expect(settings(env, LAUNCHED)).toEqual({
      DESK_SESSION_SECRET: LAUNCHED.deskSession.secret,
      DESK_WORKSPACE_ID: 'drivine-studio',
      DESK_ORIGIN: 'http://127.0.0.1:47213',
      HOSTNAME: '127.0.0.1',
      PORT: '47213',
      DATABASE_TYPE: 'NEO4J',
      DATABASE_HOST: 'bolt://127.0.0.1',
      DATABASE_PORT: '7687',
      DATABASE_USER: 'neo4j',
      DATABASE_PASSWORD: 'world-password',
      DATABASE_NAME: 'neo4j',
      DRIVINE_STUDIO_CONNECTION_NAME: 'My world',
    })
  })

  it("take the launch's readOnly to DATABASE_READ_ONLY, and leave it out where the launch says nothing", () => {
    expect(settings({}, LAUNCHED)).not.toHaveProperty('DATABASE_READ_ONLY')
    for (const readOnly of [true, false]) {
      expect(settings({}, { ...LAUNCHED, database: { ...LAUNCHED.database!, readOnly } })).toMatchObject({ DATABASE_READ_ONLY: String(readOnly) })
    }
  })

  it("take a database as a Desk host gives it: its type in any case, a uri, and its name as database", () => {
    const world = (database: Record<string, unknown>) => settings({}, { ...LAUNCHED, database: database as never })
    expect(world({ type: 'neo4j', uri: 'neo4j+s://world.example:7687', database: 'neo4j', user: 'reader', password: 'token' })).toMatchObject({
      DATABASE_TYPE: 'NEO4J', DATABASE_PROTOCOL: 'neo4j+s', DATABASE_HOST: 'world.example', DATABASE_PORT: '7687',
      DATABASE_NAME: 'neo4j', DATABASE_USER: 'reader', DATABASE_PASSWORD: 'token',
    })
    // A SQL store's name is in the uri's path; what the host gives apart is taken over the uri.
    expect(world({ type: 'postgres', uri: 'postgres://db:5432/worlds' })).toMatchObject({ DATABASE_HOST: 'db', DATABASE_PORT: '5432', DATABASE_NAME: 'worlds' })
    expect(world({ type: 'postgres', uri: 'postgres://db:5432/worlds', host: 'other', port: 6543, name: 'given' }))
      .toMatchObject({ DATABASE_HOST: 'other', DATABASE_PORT: '6543', DATABASE_NAME: 'given' })
    expect(world({ type: 'NEO4J', name: 'a', database: 'b' })).toMatchObject({ DATABASE_NAME: 'a' })
    // The uri's user and password are not read: the host gives them apart, or not at all.
    expect(world({ type: 'neo4j', uri: 'bolt://someone:secret@world:7687' })).not.toHaveProperty('DATABASE_PASSWORD')
    // One that is not a uri leaves the host out, which the connection then says it lacks.
    expect(world({ type: 'neo4j', uri: 'not a uri' })).not.toHaveProperty('DATABASE_HOST')
    // What this release doesn't know of is left alone.
    expect(world({ type: 'neo4j', host: 'world', somethingNew: 1 })).not.toHaveProperty('somethingNew')
  })

  it("take a uri's IPv6 host, percent-encoding and SQLite file as each store's driver needs them", () => {
    const world = (database: Record<string, unknown>) => settings({}, { ...LAUNCHED, database: database as never })
    // Bolt's driver writes the host into an address: bracketed. Postgres's connects to it as it is: bare.
    expect(world({ type: 'neo4j', uri: 'bolt://[::1]:7687' })).toMatchObject({ DATABASE_HOST: '[::1]', DATABASE_PORT: '7687' })
    expect(world({ type: 'postgres', uri: 'postgres://[::1]:5432/worlds' })).toMatchObject({ DATABASE_HOST: '::1', DATABASE_NAME: 'worlds' })
    expect(world({ type: 'postgres', uri: 'postgres://db/my%20world' })).toMatchObject({ DATABASE_NAME: 'my world' })
    // A path that is not well-formed percent-encoding is taken as it is, not a launch that fails.
    expect(world({ type: 'postgres', uri: 'postgres://db/100%' })).toMatchObject({ DATABASE_HOST: 'db', DATABASE_NAME: '100%' })
    // SQLite's file keeps its root.
    expect(world({ type: 'sqlite', uri: 'sqlite:///data/world.db' })).toMatchObject({ DATABASE_NAME: '/data/world.db' })
  })

  it('give no world connection where the launch has no database', () => {
    const { database: _, ...rest } = LAUNCHED
    expect(settings({}, rest)).not.toHaveProperty('DATABASE_TYPE')
  })
})

describe('a SQLite world', () => {
  it('has no host in the launch, and gives a connection the studio can use', () => {
    launched({ ...LAUNCHED, database: { type: 'SQLITE', name: '/data/world.db', graph: 'world', label: 'My world' } })
    expect(settings({})).not.toHaveProperty('DATABASE_HOST')
    const connection = fromEnvironment()
    expect(connection).toMatchObject({ type: 'SQLITE', host: '', database: '/data/world.db', graph: 'world' })
    expect(connection).not.toHaveProperty('problem')
  })
})

describe('the launch, read where it is kept', () => {
  it('is what desk-server.cjs put on the global', () => {
    expect(deskLaunch()).toBeUndefined()
    launched(LAUNCHED)
    expect(deskLaunch()).toBe(LAUNCHED)
  })

  it('makes the studio hosted, listening where it says, without any DESK_* in the environment', () => {
    launched(LAUNCHED)
    expect(hostedMode()).toMatchObject({ workspace: 'drivine-studio', origin: 'http://127.0.0.1:47213', port: '47213' })
  })

  it("gives the world's connection, password and all, kept on the server, without any DATABASE_* in the environment", () => {
    launched(LAUNCHED)
    expect(fromEnvironment()).toMatchObject({ id: 'environment', name: 'My world (read-only)', type: 'NEO4J', host: 'bolt://127.0.0.1', port: 7687, password: 'world-password', readOnly: true })
    // Read-only, as the world's connection always is: nothing in the launch turns writes on.
    expect(fromEnvironment()).not.toHaveProperty('allowWrites')
  })
})
