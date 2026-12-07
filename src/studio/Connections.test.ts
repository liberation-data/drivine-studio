import { describe, expect, it } from 'vitest'
import { clashOf, graphHelp, inputOf, writesWarning } from './Connections'
import type { StudioConnection } from './database'
import type { Container, DockerStatus } from './docker'

const draft = {
  name: 'Local', type: 'NEO4J' as const, host: 'localhost', port: '', user: '', password: '', clearPassword: false, database: '', graph: '',
  allowWrites: false,
}

describe('inputOf', () => {
  it('leaves out what is empty, so the server\'s defaults apply', () => {
    expect(inputOf(draft)).toEqual({ name: 'Local', type: 'NEO4J', host: 'localhost' })
    expect(inputOf({ ...draft, port: '7688', user: 'neo4j', password: 'secret', database: 'movies' }))
      .toEqual({ name: 'Local', type: 'NEO4J', host: 'localhost', port: 7688, user: 'neo4j', password: 'secret', database: 'movies' })
  })

  it('sends a database and a property graph only to the types that have them', () => {
    expect(inputOf({ ...draft, type: 'MEMGRAPH', database: 'left-from-neo4j', graph: 'g' })).not.toHaveProperty('database')
    expect(inputOf({ ...draft, type: 'FALKORDB', database: 'social', graph: 'g' })).toMatchObject({ database: 'social' })
    expect(inputOf({ ...draft, type: 'FALKORDB', graph: 'g' })).not.toHaveProperty('graph')
    expect(inputOf({ ...draft, type: 'ORACLE', database: 'FREEPDB1', graph: 'g' })).toMatchObject({ database: 'FREEPDB1', graph: 'g' })
    expect(inputOf({ ...draft, type: 'POSTGRES', database: 'studio', graph: 'g' })).toMatchObject({ database: 'studio', graph: 'g' })
  })

  it('sends a SQLite file with its graph, and no host, port, user or password, even ones typed as another type', () => {
    const typed = { ...draft, port: '7688', user: 'neo4j', password: 'secret', clearPassword: true, database: '~/graph.db', graph: 'g', allowWrites: true }
    expect(inputOf({ ...typed, type: 'SQLITE' })).toEqual({ name: 'Local', type: 'SQLITE', host: '', database: '~/graph.db', graph: 'g', allowWrites: true })
    expect(inputOf({ ...draft, type: 'SQLITE' })).toEqual({ name: 'Local', type: 'SQLITE', host: '' })
  })

  it('forgets the password only when no new one is typed', () => {
    expect(inputOf({ ...draft, clearPassword: true })).toMatchObject({ clearPassword: true })
    expect(inputOf({ ...draft, clearPassword: true, password: 'new' })).not.toHaveProperty('clearPassword')
  })

  it('allows writes only when the box is ticked, and says nothing of it otherwise', () => {
    expect(inputOf(draft)).not.toHaveProperty('allowWrites')
    expect(inputOf({ ...draft, allowWrites: true })).toMatchObject({ allowWrites: true })
  })
})

describe('graphHelp', () => {
  it("names the tables of the graph typed, and drivine's when none is", () => {
    expect(graphHelp('guide')).toContain('guide_node and guide_edge')
    expect(graphHelp('')).toContain('drivine_node and drivine_edge')
  })

  it('names the tables the server will use, which trims the name', () => {
    expect(graphHelp(' guide ')).toContain('here guide_node and guide_edge')
    expect(graphHelp('   ')).toContain('drivine_node and drivine_edge')
  })

  it("doesn't say the graph has only two tables: Drivine keeps its schema in a third", () => {
    expect(graphHelp('guide')).not.toContain('two tables')
  })
})

describe('writesWarning', () => {
  it('says a write is committed with no undo, and hosted, that the connection is the person\'s own, apart from the world\'s', () => {
    expect(writesWarning(false)).toBe('Statements run in the Cypher window on this connection will change the database. Each is committed as it runs, and there is no undo.')
    expect(writesWarning(true)).toBe(`${writesWarning(false)} This is your own connection, apart from the world's, which only reads: what it writes is at your own risk.`)
  })
})

describe('clashOf', () => {
  const status = (container: Container): DockerStatus => ({ docker: { kind: 'ready' }, container, port: { kind: 'free' }, job: null })
  const first = { id: 'a', name: 'Postgres in Docker', type: 'POSTGRES', host: 'localhost', port: 5432, hasPassword: true, source: 'studio', madeInDocker: true } as StudioConnection

  it('lets New in Docker run one where the studio has no container for it, or one it did not make', () => {
    expect(clashOf(status({ kind: 'missing' }), 'POSTGRES', [first])).toBeNull()
    expect(clashOf(status({ kind: 'running', ours: false, port: 5432 }), 'POSTGRES', [first])).toBeNull()
  })

  it('refuses another where the studio\'s container is there, naming the connection it is for, never to point at it or remove it', () => {
    for (const kind of ['running', 'stopped'] as const) {
      const why = clashOf(status({ kind, ours: true, port: 5432 }), 'POSTGRES', [first])
      expect(why).toBe("The studio's Postgres container is already there on port 5432, for Postgres in Docker. Use that connection, or remove its container there first.")
      expect(why).not.toMatch(/Set Port/)
    }
  })

  it('refuses it still where no connection is for it, saying so', () => {
    expect(clashOf(status({ kind: 'running', ours: true, port: 5432 }), 'POSTGRES', [])).toMatch(/^The studio's Postgres container is already there on port 5432\. Remove it/)
    expect(clashOf(status({ kind: 'running', ours: true, port: 5432 }), 'POSTGRES', [{ ...first, madeInDocker: false }])).not.toMatch(/for Postgres in Docker/)
    expect(clashOf(status({ kind: 'stopped', ours: true, port: null }), 'POSTGRES', [])).toMatch(/already there\. Remove/)
  })
})
