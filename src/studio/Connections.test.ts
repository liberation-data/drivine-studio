import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { clashOf, containersOffered, dockerOffers, graphHelp, IN_USE, InUseNote, inputOf, MakeGraph, makeInDocker, writesWarning } from './Connections'
import type { ConnectionInput, StudioConnection } from './database'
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

describe('MakeGraph', () => {
  const offer = (graph?: string) =>
    renderToStaticMarkup(createElement(MakeGraph, { connection: { id: 'pg', name: 'PG', type: 'POSTGRES', graph } as StudioConnection, onMade: () => undefined }))

  it('says it is a schema write that adds the graph\'s tables, whether or not the connection allows writes (#176)', () => {
    expect(offer('movies')).toContain('<code>movies_node</code> and <code>movies_edge</code>')
    expect(offer('movies')).toContain('whether or not the connection allows writes')
    expect(offer('movies')).toContain('Create the Graph</button>')
    expect(offer()).toContain('<code>drivine_node</code>')
  })
})

describe('InUseNote', () => {
  const note = (test: Parameters<typeof InUseNote>[0]['test']) => renderToStaticMarkup(createElement(InUseNote, { test }))

  it('says Studio reads a copy only where the last test passed on a file another application has open (#251)', () => {
    expect(note({ state: 'passed', milliseconds: 3, inUse: true })).toBe(`<p class="desk-text-small desk-text-muted" role="status">${IN_USE}</p>`)
    expect(note({ state: 'passed', milliseconds: 3 })).toBe('')
    expect(note({ state: 'testing' })).toBe('')
    expect(note({ state: 'failed', message: 'gone' })).toBe('')
    expect(note(undefined)).toBe('')
  })
})

describe('clashOf', () => {
  const status = (container: Container): DockerStatus => ({ tool: 'docker', docker: { kind: 'ready' }, container, port: { kind: 'free' }, job: null })
  const first = { id: 'a', name: 'Postgres in Docker', type: 'POSTGRES', host: 'localhost', port: 5432, hasPassword: true, source: 'studio', madeInDocker: true } as StudioConnection

  it('lets New in Docker run one where the studio has no container for it, or one it did not make', () => {
    expect(clashOf(status({ kind: 'missing' }), 'POSTGRES', [first], '5433')).toBeNull()
    expect(clashOf(status({ kind: 'running', ours: false, port: 5432 }), 'POSTGRES', [first], '5433')).toBeNull()
  })

  it('refuses another where the studio\'s container is there, naming the connection it is for, never to point at it or remove it', () => {
    for (const kind of ['running', 'stopped'] as const) {
      for (const port of ['5433', '5432']) {
        const why = clashOf(status({ kind, ours: true, port: 5432 }), 'POSTGRES', [first], port)
        expect(why).toBe("The studio's Postgres container is already there on port 5432, for Postgres in Docker. Use that connection, or remove its container there first.")
        expect(why).not.toMatch(/Set Port/)
      }
    }
  })

  it('lets one no connection is for be used again on its own port, and says how to use or remove it on another', () => {
    expect(clashOf(status({ kind: 'stopped', ours: true, port: 5432 }), 'POSTGRES', [], '5432')).toBeNull()
    expect(clashOf(status({ kind: 'running', ours: true, port: 5432 }), 'POSTGRES', [{ ...first, madeInDocker: false }], '5432')).toBeNull()
    expect(clashOf(status({ kind: 'running', ours: true, port: 5432 }), 'POSTGRES', [], '5433')).toBe(
      "The studio's Postgres container is already there on port 5432, for no connection. Set Port to 5432 to use it again, with what it holds, or remove it in a terminal (docker rm -f drivine-postgres), and its data, to make a new one.",
    )
    expect(clashOf(status({ kind: 'stopped', ours: true, port: null }), 'POSTGRES', [], '5433')).toBe(
      "The studio's Postgres container is already there, for no connection. Remove it in a terminal (docker rm -f drivine-postgres), and its data, to make a new one.",
    )
    // With the tool the container is in: Podman's is removed with podman (#193).
    expect(clashOf({ ...status({ kind: 'stopped', ours: true, port: null }), tool: 'podman' }, 'POSTGRES', [], '5433')).toMatch(/\(podman rm -f drivine-postgres\)/)
  })

  it('names as its owner only a connection made with the tool it was found with, as Docker and Podman each may have one (#193)', () => {
    const podman = { ...status({ kind: 'stopped', ours: true, port: 5432 }), tool: 'podman' as const }
    expect(clashOf(podman, 'POSTGRES', [first], '5433')).toMatch(/for no connection\. .*\(podman rm -f drivine-postgres\)/)
    expect(clashOf(podman, 'POSTGRES', [{ ...first, containerTool: 'podman' }], '5433')).toMatch(/for Postgres in Docker\./)
    expect(clashOf(status({ kind: 'stopped', ours: true, port: 5432 }), 'POSTGRES', [{ ...first, containerTool: 'podman' }], '5433')).toMatch(/for no connection/)
  })
})

describe('makeInDocker', () => {
  const input: ConnectionInput = { name: 'Postgres in Docker 2', type: 'POSTGRES', host: 'localhost', port: 5433, user: 'drivine', password: 'drivine-test', database: 'drivine', madeInDocker: true }
  const saved = { ...input, id: 'b', hasPassword: true, source: 'studio' } as unknown as StudioConnection
  const first = { id: 'a', name: 'Postgres in Docker', type: 'POSTGRES', host: 'localhost', port: 5432, hasPassword: true, source: 'studio', madeInDocker: true } as StudioConnection
  const api = (container: Container, start: () => Promise<unknown> = async () => ({ state: 'pulling' })) => {
    const calls: string[] = []
    const started: unknown[] = []
    return {
      calls, started,
      dockerStatus: async () => (calls.push('status'), { tool: 'docker', docker: { kind: 'ready' }, container, port: { kind: 'free' }, job: null } as DockerStatus),
      dockerAction: async (action: string, draft: unknown) => (calls.push(action), started.push(draft), start()),
      addConnection: async (given: ConnectionInput) => (calls.push(`add ${given.name}`), saved),
    }
  }

  it('starts the container with the very settings the connection is kept with, and keeps it once the start is under way', async () => {
    const fake = api({ kind: 'missing' })
    await expect(makeInDocker(input, [first], fake)).resolves.toBe(saved)
    expect(fake.calls).toEqual(['status', 'start', 'add Postgres in Docker 2'])
    expect(fake.started).toEqual([{ type: 'POSTGRES', host: 'localhost', port: '5433', user: 'drivine', password: 'drivine-test', database: 'drivine' }])
  })

  it('keeps nothing, and starts nothing, where the studio\'s container is there for another connection', async () => {
    const fake = api({ kind: 'running', ours: true, port: 5432 })
    await expect(makeInDocker(input, [first], fake)).rejects.toThrow(/for Postgres in Docker\. Use that connection/)
    expect(fake.calls).toEqual(['status'])
  })

  it('keeps nothing where the start is refused: Docker not here, or the port taken', async () => {
    const fake = api({ kind: 'missing' }, async () => { throw new Error('Port 5433 is in use by something else on this machine.') })
    await expect(makeInDocker(input, [first], fake)).rejects.toThrow(/Port 5433 is in use/)
    expect(fake.calls).toEqual(['status', 'start'])
  })
})

describe('containersOffered', () => {
  it('offers New in Docker and a connection\'s container on the studio run on its own, never hosted (#267)', () => {
    expect(containersOffered(false)).toBe(true)
    expect(containersOffered(true)).toBe(false)
  })
})

describe('dockerOffers', () => {
  const saved = { fixed: false, file: false, changed: false, ranInDocker: false, linked: false }

  it('offers the fix for the studio\'s own or a linked container, and the link for one the studio didn\'t make (#193)', () => {
    expect(dockerOffers(saved)).toEqual({ fix: false, link: true })
    expect(dockerOffers({ ...saved, linked: true })).toEqual({ fix: true, link: true })
    expect(dockerOffers({ ...saved, ranInDocker: true })).toEqual({ fix: true, link: false })
  })

  it('offers neither for the environment\'s connection, a SQLite file, or settings not yet saved', () => {
    for (const not of [{ fixed: true }, { file: true }, { changed: true }]) {
      expect(dockerOffers({ ...saved, linked: true, ...not })).toEqual({ fix: false, link: false })
    }
  })
})
