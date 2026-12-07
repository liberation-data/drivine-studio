import { describe, expect, it } from 'vitest'
import { connectionChoices, connectionInUse, down, lampOf, nameOf, notNow } from './connectionMenu'
import type { StudioConnection } from './database'

const connection = (id: string, type: StudioConnection['type'] = 'NEO4J'): StudioConnection =>
  ({ id, name: id.toUpperCase(), type, host: 'localhost', port: 7687 }) as StudioConnection

describe('connectionChoices', () => {
  const all = [connection('a'), connection('matrix', 'POSTGRES'), connection('d')]

  it('lists those that are up first, then those that are down, each in the order kept', () => {
    expect(connectionChoices(all, { a: false, matrix: true, d: false }, undefined).map(c => c.connection.id)).toEqual(['matrix', 'a', 'd'])
  })

  it('greys out one that is down, and says it is not running', () => {
    const [up, down] = connectionChoices([connection('matrix', 'POSTGRES'), connection('a')], { matrix: true, a: false }, undefined)
    expect(up).toMatchObject({ detail: 'Postgres', disabled: false })
    expect(down).toMatchObject({ detail: 'Neo4j · not running', disabled: true })
  })

  it('keeps one still being tried among those up, greyed out until it answers', () => {
    expect(connectionChoices(all, { a: false }, undefined).map(c => [c.connection.id, c.detail, c.disabled])).toEqual([
      ['matrix', 'Postgres · checking…', true],
      ['d', 'Neo4j · checking…', true],
      ['a', 'Neo4j · not running', true],
    ])
  })

  it('keeps the one in use checked when it is down, and shows it down', () => {
    const inUse = connectionChoices(all, { a: false, matrix: true, d: true }, 'a').find(c => c.connection.id === 'a')
    expect(inUse).toMatchObject({ checked: true, disabled: true, detail: 'Neo4j · not running' })
  })
})

describe('notNow', () => {
  it('says why a connection cannot be chosen, as Bench does', () => {
    expect([notNow(undefined, 'NEO4J'), notNow(false, 'NEO4J'), notNow(true, 'NEO4J')]).toEqual(['checking…', 'not running', undefined])
  })

  it('says a SQLite file that fails its test can’t be read, since a file is not a server that runs', () => {
    expect([notNow(undefined, 'SQLITE'), notNow(false, 'SQLITE'), notNow(true, 'SQLITE')]).toEqual(['checking…', 'can’t be read', undefined])
    const [file] = connectionChoices([{ ...connection('file', 'SQLITE'), host: '', database: '/data/graph.db' }], { file: false }, undefined)
    expect(file).toMatchObject({ detail: 'SQLite · can’t be read', disabled: true })
  })
})

describe('a connection from the environment that can\'t be used as set', () => {
  const wrong = { ...connection('environment'), source: 'environment', problem: 'DATABASE_TYPE is NEO4J, but …' } as StudioConnection

  it('says so, not that it isn\'t running or is being checked, in the menu, among those down, and in Bench', () => {
    for (const up of [undefined, false]) {
      const listed = connectionChoices([wrong, connection('a')], { a: true, ...(up === undefined ? {} : { environment: up }) }, 'environment')
      expect(listed.map(c => c.connection.id)).toEqual(['a', 'environment'])
      expect(listed[1]).toMatchObject({ detail: 'Neo4j · can’t be used as set', disabled: true, checked: true })
      expect(notNow(up, wrong.type, wrong.problem)).toBe('can’t be used as set')
    }
    expect(down('NEO4J', wrong.problem)).toBe('can’t be used as set')
  })
})

describe('connectionInUse', () => {
  // As the server lists them: the environment's first, where the studio was started with one, then the studio's own.
  const environment = { ...connection('environment'), name: 'My World', source: 'environment' } as StudioConnection
  const own = [connection('a'), connection('matrix', 'POSTGRES')]

  it('opens on the environment\'s connection, as a Desk host starts the studio on its world\'s database, when none was chosen', () => {
    expect(connectionInUse([environment, ...own], null)?.id).toBe('environment')
  })

  it('keeps one the person chose over the environment\'s', () => {
    expect(connectionInUse([environment, ...own], 'matrix')?.id).toBe('matrix')
  })

  it('goes back to the first where the one chosen is gone', () => {
    expect(connectionInUse([environment, ...own], 'removed')?.id).toBe('environment')
  })

  it('run on its own, with no environment\'s connection, is as it was: the one chosen, else the first, else none', () => {
    expect(connectionInUse(own, null)?.id).toBe('a')
    expect(connectionInUse(own, 'matrix')?.id).toBe('matrix')
    expect(connectionInUse([], null)).toBeNull()
    expect(connectionInUse(null, 'a')).toBeNull()
  })
})

describe('lampOf', () => {
  it('is off while first tried, then green or red, and red at once for a connection set wrong', () => {
    expect([lampOf(undefined), lampOf(true), lampOf(false)]).toEqual(['off', 'green', 'red'])
    expect([lampOf(undefined, 'no host'), lampOf(true, 'no host')]).toEqual(['red', 'red'])
  })
})

describe('nameOf', () => {
  it('names a type the studio knows, and gives one it does not as it is, as an environment may set it', () => {
    expect(nameOf('POSTGRES')).toBe('Postgres')
    expect(nameOf('MONGO' as StudioConnection['type'])).toBe('MONGO')
  })
})
