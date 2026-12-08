import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addConnection, ConnectionError, environmentProblem, findConnection, fromEnvironment, linkContainer, listConnections, removeConnection, toPublic,
  updateConnection, validate,
} from './connections'

let home: string
const saved = { ...process.env }

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'studio-connections-'))
  process.env.DRIVINE_STUDIO_HOME = join(home, 'studio')
  delete process.env.DATABASE_TYPE
})

afterEach(async () => {
  process.env = { ...saved }
  await rm(home, { recursive: true, force: true })
})

const neo4j = { name: 'Local', type: 'NEO4J', host: 'localhost', port: 7687, user: 'neo4j', password: 'secret' }

describe('validate', () => {
  it('trims what it keeps, and leaves out what is empty', () => {
    expect(validate({ ...neo4j, name: ' Local ', host: ' db ', user: '', database: '  ' })).toEqual({
      name: 'Local', type: 'NEO4J', host: 'db', port: 7687, password: 'secret',
    })
  })

  it('keeps allowWrites only when it is true', () => {
    expect(validate({ ...neo4j, allowWrites: true })).toMatchObject({ allowWrites: true })
    expect(validate({ ...neo4j, allowWrites: false })).not.toHaveProperty('allowWrites')
    expect(validate(neo4j)).not.toHaveProperty('allowWrites')
  })

  it('keeps a password as typed, spaces and all', () => {
    expect(validate({ ...neo4j, password: ' pass ' }).password).toBe(' pass ')
  })

  it.each([
    [{ ...neo4j, name: '' }, 'Give the connection a name.'],
    [{ ...neo4j, type: 'MYSQL' }, 'The type must be one of'],
    [{ ...neo4j, host: ' ' }, 'Give the host'],
    [{ ...neo4j, port: 0 }, 'The port must be a whole number'],
    [{ ...neo4j, port: 7687.5 }, 'The port must be a whole number'],
    [{ ...neo4j, type: 'POSTGRES' }, 'Give the Postgres database name.'],
    [{ ...neo4j, type: 'ORACLE' }, 'Give the Oracle service name.'],
    [{ ...neo4j, type: 'SQLITE' }, 'Give the path of the SQLite file.'],
    [{ ...neo4j, type: 'SQLITE', database: ':memory:' }, ':memory: names no file'],
    [{ ...neo4j, type: 'SQLITE', database: 'file::memory:?cache=shared' }, 'names no file'],
    [{ ...neo4j, type: 'SQLITE', database: 'data/graph.db' }, "Give the SQLite file's whole path, from the root or from ~, not data/graph.db."],
    [{ ...neo4j, type: 'SQLITE', database: '~other/graph.db' }, 'whole path'],
    [{ ...neo4j, type: 'SQLITE', database: '/data/graph.db', allowWrites: 'yes' }, 'allowWrites must be true or false.'],
    [{ ...neo4j, user: 7 }, 'user must be text.'],
    [{ ...neo4j, allowWrites: 'yes' }, 'allowWrites must be true or false.'],
    [null, 'A connection is an object.'],
  ])('refuses %j', (input, message) => {
    expect(() => validate(input)).toThrow(ConnectionError)
    expect(() => validate(input)).toThrow(message)
  })
})

describe('validate, for a SQLite file', () => {
  it('keeps the file and the graph, with no host, port, user or password, and forgets a password kept before', () => {
    expect(validate({ ...neo4j, type: 'SQLITE', database: ' /data/graph.db ', graph: 'movies', allowWrites: true })).toEqual({
      name: 'Local', type: 'SQLITE', host: '', database: '/data/graph.db', graph: 'movies', allowWrites: true, clearPassword: true,
    })
  })

  it('takes a leading ~ to be the home folder', () => {
    expect(validate({ name: 'Here', type: 'SQLITE', database: '~/data/graph.db' }).database).toBe(join(homedir(), 'data/graph.db'))
  })

  it('needs no host, and no file to be there yet: that is asked when it is connected to', () => {
    expect(validate({ name: 'Later', type: 'SQLITE', database: '/nowhere/yet.db' })).toMatchObject({ database: '/nowhere/yet.db' })
  })

  it('forgets the password a connection had when it is made a SQLite one', async () => {
    const added = await addConnection(validate({ ...neo4j }))
    const changed = await updateConnection(added.id, validate({ name: 'Local', type: 'SQLITE', database: '/data/graph.db' }))
    expect(changed).not.toHaveProperty('password')
    expect(changed).toMatchObject({ type: 'SQLITE', host: '', database: '/data/graph.db' })
    expect(changed).not.toHaveProperty('user')
  })
})

describe('the connections file', () => {
  it('starts empty, and keeps what is added, readable by its owner alone', async () => {
    expect(await listConnections()).toEqual([])
    const added = await addConnection(validate(neo4j))
    expect(await listConnections()).toEqual([added])
    const file = join(home, 'studio', 'connections.json')
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await readFile(file, 'utf8')).connections[0]).not.toHaveProperty('source')
  })

  it('never shows the password, only that there is one', async () => {
    const shown = toPublic(await addConnection(validate(neo4j)))
    expect(shown).not.toHaveProperty('password')
    expect(shown.hasPassword).toBe(true)
  })

  it('keeps the password through a change that sends none, and forgets it when asked', async () => {
    const { id } = await addConnection(validate(neo4j))
    const { password: _, ...withoutPassword } = neo4j
    await updateConnection(id, validate({ ...withoutPassword, name: 'Renamed' }))
    expect(await findConnection(id)).toMatchObject({ name: 'Renamed', password: 'secret' })
    await updateConnection(id, validate({ ...withoutPassword, clearPassword: true }))
    expect((await findConnection(id)).password).toBeUndefined()
  })

  it('takes a new password over the one there, and refuses to change a connection it does not have', async () => {
    const { id } = await addConnection(validate(neo4j))
    await updateConnection(id, validate({ ...neo4j, password: 'newer' }))
    expect((await findConnection(id)).password).toBe('newer')
    await expect(updateConnection('missing', validate(neo4j))).rejects.toThrow(ConnectionError)
  })

  it('keeps whether a connection allows writes, off unless set, and off again when a change does not set it', async () => {
    const added = await addConnection(validate(neo4j))
    expect(added).not.toHaveProperty('allowWrites')
    await updateConnection(added.id, validate({ ...neo4j, allowWrites: true }))
    expect(await findConnection(added.id)).toMatchObject({ allowWrites: true })
    const file = join(home, 'studio', 'connections.json')
    expect(JSON.parse(await readFile(file, 'utf8')).connections[0]).toMatchObject({ allowWrites: true, password: 'secret' })
    await updateConnection(added.id, validate({ ...neo4j, allowWrites: false }))
    expect(await findConnection(added.id)).not.toHaveProperty('allowWrites')
    await updateConnection(added.id, validate({ ...neo4j, allowWrites: true }))
    await updateConnection(added.id, validate(neo4j))
    expect(await findConnection(added.id)).not.toHaveProperty('allowWrites')
  })

  it('allows writes only where the file says true, as a hand-edited file may say otherwise', async () => {
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(join(home, 'studio'), { recursive: true })
    await writeFile(join(home, 'studio', 'connections.json'), JSON.stringify({
      connections: [{ ...neo4j, id: 'a', name: 'A', allowWrites: 'true' }, { ...neo4j, id: 'b', name: 'B', allowWrites: true }],
    }))
    const [a, b] = await listConnections()
    expect(a).not.toHaveProperty('allowWrites')
    expect(b).toMatchObject({ allowWrites: true })
  })

  it('lists by name, and removes', async () => {
    const b = await addConnection(validate({ ...neo4j, name: 'B' }))
    const a = await addConnection(validate({ ...neo4j, name: 'A' }))
    expect((await listConnections()).map(c => c.name)).toEqual(['A', 'B'])
    await removeConnection(b.id)
    expect(await listConnections()).toEqual([a])
    await expect(removeConnection(b.id)).rejects.toThrow(ConnectionError)
  })

  it('makes changes one at a time, so none is lost', async () => {
    await Promise.all(['A', 'B', 'C', 'D'].map(name => addConnection(validate({ ...neo4j, name }))))
    expect((await listConnections()).map(c => c.name)).toEqual(['A', 'B', 'C', 'D'])
  })

  it('makes changes one at a time across copies of this module, as Next may give each route its own', async () => {
    vi.resetModules()
    const other = await import('./connections')
    await Promise.all(['A', 'B', 'C', 'D'].map((name, i) => (i % 2 ? other : { addConnection }).addConnection(validate({ ...neo4j, name }))))
    expect((await listConnections()).map(c => c.name)).toEqual(['A', 'B', 'C', 'D'])
  })
})

describe('a connection New in Docker made', () => {
  const pg = { name: 'Postgres in Docker', type: 'POSTGRES', host: 'localhost', port: 5432, user: 'postgres', password: 'p', database: 'postgres' }

  it('is marked so only where it says so, and the mark is true or false', () => {
    expect(validate({ ...pg, madeInDocker: true })).toMatchObject({ madeInDocker: true })
    expect(validate(pg)).not.toHaveProperty('madeInDocker')
    expect(validate({ ...pg, madeInDocker: false })).not.toHaveProperty('madeInDocker')
    expect(() => validate({ ...pg, madeInDocker: 'yes' })).toThrow('madeInDocker must be true or false.')
  })

  it('keeps its mark through an edit that leaves where it points, and loses it once it points elsewhere', async () => {
    const added = await addConnection(validate({ ...pg, madeInDocker: true }))
    expect(added.madeInDocker).toBe(true)
    // The editor never sends the mark: a rename keeps it.
    expect(await updateConnection(added.id, validate({ ...pg, name: 'Renamed' }))).toMatchObject({ madeInDocker: true })
    for (const elsewhere of [{ host: 'db.example' }, { port: 5433 }, { database: 'other' }]) {
      const again = await addConnection(validate({ ...pg, madeInDocker: true }))
      expect(await updateConnection(again.id, validate({ ...pg, ...elsewhere }))).not.toHaveProperty('madeInDocker')
    }
    // Nor can an edit mark one: only New in Docker makes it so.
    const plain = await addConnection(validate(pg))
    expect(await updateConnection(plain.id, validate({ ...pg, madeInDocker: true }))).not.toHaveProperty('madeInDocker')
  })
})

describe('a connection linked to a Docker container the studio didn\'t make (#193)', () => {
  const LINK = { name: 'my-pg', id: 'e'.repeat(64) }
  const pg = { name: 'My Postgres', type: 'POSTGRES', host: 'localhost', port: 55433, user: 'postgres', password: 'p', database: 'postgres' }

  it('is linked and unlinked only through linking, never by an edit', async () => {
    expect(validate({ ...pg, dockerContainer: { name: 'other', id: 'f'.repeat(64) } })).not.toHaveProperty('dockerContainer')
    const added = await addConnection(validate(pg))
    expect(await linkContainer(added.id, LINK, added)).toMatchObject({ dockerContainer: LINK })
    expect(await findConnection(added.id)).toMatchObject({ dockerContainer: LINK })
    expect(await updateConnection(added.id, validate({ ...pg, dockerContainer: { name: 'other', id: 'f'.repeat(64) } }))).toMatchObject({ dockerContainer: LINK })
    expect(await linkContainer(added.id, null)).not.toHaveProperty('dockerContainer')
    expect(await findConnection(added.id)).not.toHaveProperty('dockerContainer')
  })

  it('keeps its link through an edit that still reaches the container, and loses it once it points elsewhere', async () => {
    const added = await addConnection(validate(pg))
    await linkContainer(added.id, LINK, added)
    expect(await updateConnection(added.id, validate({ ...pg, name: 'Renamed', database: 'other' }))).toMatchObject({ dockerContainer: LINK })
    for (const elsewhere of [{ host: 'db.example' }, { port: 5433 }, { type: 'NEO4J', database: undefined }]) {
      const again = await addConnection(validate(pg))
      await linkContainer(again.id, LINK, again)
      expect(await updateConnection(again.id, validate({ ...pg, ...elsewhere }))).not.toHaveProperty('dockerContainer')
    }
  })

  it('links no container to a connection changed since the container was found for it', async () => {
    const added = await addConnection(validate(pg))
    // The container was found on the connection's port as it was; an edit since moved it to another.
    const seen = await findConnection(added.id)
    await updateConnection(added.id, validate({ ...pg, port: 5433 }))
    await expect(linkContainer(added.id, LINK, seen)).rejects.toThrow(/changed/)
    expect(await findConnection(added.id)).not.toHaveProperty('dockerContainer')
    // Still where it was found: linked, whatever else changed.
    await updateConnection(added.id, validate({ ...pg, name: 'Renamed' }))
    expect(await linkContainer(added.id, LINK, seen)).toMatchObject({ dockerContainer: LINK })
  })

  it('takes from a hand-edited file only a link that is a container\'s name and whole id, never an option or anything else', async () => {
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(join(home, 'studio'), { recursive: true })
    const id = 'e'.repeat(64)
    const given = [
      { name: '--rm', id }, { name: '-a', id }, { name: 'a b', id }, { name: 'x;rm -rf ~', id }, { name: '', id }, 7, 'my-pg',
      { name: 'my-pg', id: 'abc' }, { name: 'my-pg', id: `--${id.slice(2)}` }, { name: 'my-pg.1_x', id },
    ]
    await writeFile(join(home, 'studio', 'connections.json'), JSON.stringify({
      connections: given.map((dockerContainer, n) => ({ ...pg, id: `c${n}`, name: `C${n}`, dockerContainer })),
    }))
    const kept = (await listConnections()).map(c => c.dockerContainer)
    expect(kept).toEqual([...Array(9).fill(undefined), { name: 'my-pg.1_x', id }])
  })

  it('keeps the container tool its container was made or linked with, set by the server alone, and drops it with the container', async () => {
    const made = await addConnection(validate({ ...pg, madeInDocker: true, containerTool: 'docker' }), 'podman')
    expect(made.containerTool).toBe('podman')
    expect(await findConnection(made.id)).toMatchObject({ containerTool: 'podman' })
    // The page never says which: not on an add, nor an edit; and one New in Docker didn't make keeps none.
    expect(await addConnection(validate({ ...pg, containerTool: 'podman' }), 'podman')).not.toHaveProperty('containerTool')
    expect(await updateConnection(made.id, validate({ ...pg, name: 'Renamed', containerTool: 'docker' }))).toMatchObject({ containerTool: 'podman' })
    expect(await updateConnection(made.id, validate({ ...pg, port: 5433 }))).not.toHaveProperty('containerTool')
    const plain = await addConnection(validate(pg))
    expect(await linkContainer(plain.id, LINK, plain, 'podman')).toMatchObject({ dockerContainer: LINK, containerTool: 'podman' })
    expect(await linkContainer(plain.id, null)).not.toHaveProperty('containerTool')
  })

  it('links no container to the environment\'s connection, nor to one New in Docker made, and takes only a container\'s name', async () => {
    await expect(linkContainer('environment', LINK, validate(pg))).rejects.toThrow('The environment\'s connection has no container of the studio\'s.')
    const made = await addConnection(validate({ ...pg, madeInDocker: true }))
    await expect(linkContainer(made.id, LINK, made)).rejects.toThrow(/New in Docker made this connection's container/)
    const plain = await addConnection(validate(pg))
    await expect(linkContainer(plain.id, { name: '--rm', id: LINK.id }, plain)).rejects.toThrow(/--rm is not a Docker container's name/)
    await expect(linkContainer(plain.id, { name: 'my-pg', id: 'abc' }, plain)).rejects.toThrow(/abc not its whole id/)
    await expect(linkContainer('missing', LINK, plain)).rejects.toThrow('There is no connection missing.')
  })
})

describe('the environment\'s connection', () => {
  it('is read from Drivine\'s own variables, first in the list, and cannot be changed or removed', async () => {
    Object.assign(process.env, { DATABASE_TYPE: 'NEO4J', DATABASE_HOST: 'graph', DATABASE_PORT: '7688', DATABASE_PASSWORD: 'p' })
    await addConnection(validate(neo4j))
    const [first] = await listConnections()
    expect(first).toMatchObject({ id: 'environment', type: 'NEO4J', host: 'graph', port: 7688, password: 'p', source: 'environment' })
    await expect(updateConnection('environment', validate(neo4j))).rejects.toThrow(ConnectionError)
    await expect(removeConnection('environment')).rejects.toThrow(ConnectionError)
  })

  it('takes each of Drivine\'s variables to the setting it names, and DRIVINE_STUDIO_CONNECTION_NAME as its name', () => {
    expect(fromEnvironment({
      DATABASE_TYPE: 'ORACLE', DATABASE_HOST: 'db', DATABASE_PORT: '1522', DATABASE_USER: 'app', DATABASE_PASSWORD: 'p',
      DATABASE_NAME: 'FREEPDB1', DATABASE_DEFAULT_GRAPH_PATH: 'social', DRIVINE_STUDIO_CONNECTION_NAME: 'Staging',
    })).toEqual({
      id: 'environment', name: 'Staging (read-only)', type: 'ORACLE', host: 'db', port: 1522, user: 'app', password: 'p',
      database: 'FREEPDB1', graph: 'social', source: 'environment', readOnly: true,
    })
    expect(fromEnvironment({ DATABASE_TYPE: 'MEMGRAPH', DATABASE_HOST: 'graph' })).toEqual({
      id: 'environment', name: 'From the environment (read-only)', type: 'MEMGRAPH', host: 'graph', source: 'environment', readOnly: true,
    })
  })

  it('is read-only and named so unless DATABASE_READ_ONLY is false, and hosted is the world graph by default', () => {
    const memgraph = { DATABASE_TYPE: 'MEMGRAPH', DATABASE_HOST: 'graph' }
    expect(fromEnvironment({ ...memgraph, DATABASE_READ_ONLY: 'true' })).toMatchObject({ name: 'From the environment (read-only)', readOnly: true })
    expect(fromEnvironment({ ...memgraph, DATABASE_READ_ONLY: 'nonsense' })).toMatchObject({ readOnly: true })
    const writable = fromEnvironment({ ...memgraph, DATABASE_READ_ONLY: 'false' })
    expect(writable).toMatchObject({ name: 'From the environment' })
    expect(writable).not.toHaveProperty('readOnly')
    // Still never allowed to write: the person can't turn writes on for the environment's connection.
    expect(writable).not.toHaveProperty('allowWrites')
    expect(fromEnvironment({ ...memgraph, DESK_WORKSPACE_ID: 'drivine-studio' })).toMatchObject({ name: 'World graph (read-only)' })
    expect(fromEnvironment({ ...memgraph, DESK_WORKSPACE_ID: 'drivine-studio', DRIVINE_STUDIO_CONNECTION_NAME: 'Acme' })).toMatchObject({ name: 'Acme (read-only)' })
    // A name that is blank is none.
    expect(fromEnvironment({ ...memgraph, DESK_WORKSPACE_ID: 'drivine-studio', DRIVINE_STUDIO_CONNECTION_NAME: ' ' })).toMatchObject({ name: 'World graph (read-only)' })
    // Named read-only by the host already: said once.
    expect(fromEnvironment({ ...memgraph, DRIVINE_STUDIO_CONNECTION_NAME: 'World graph (read-only)' })).toMatchObject({ name: 'World graph (read-only)' })
    expect(fromEnvironment({ ...memgraph, DATABASE_PROTOCOL: 'neo4j+s' })).toMatchObject({ protocol: 'neo4j+s' })
  })

  it('never allows writes, whatever else the environment sets, nor can it be changed to', async () => {
    const world = { DATABASE_TYPE: 'NEO4J', DATABASE_HOST: 'graph', DATABASE_PASSWORD: 'p' }
    const asking = Object.fromEntries(
      ['DRIVINE_STUDIO_ALLOW_WRITES', 'DATABASE_ALLOW_WRITES', 'ALLOW_WRITES', 'DATABASE_WRITES', 'allowWrites'].map(name => [name, 'true']),
    )
    expect(fromEnvironment({ ...world, ...asking })).not.toHaveProperty('allowWrites')
    Object.assign(process.env, world, asking)
    expect(await findConnection('environment')).not.toHaveProperty('allowWrites')
    await expect(updateConnection('environment', validate({ ...neo4j, allowWrites: true }))).rejects.toThrow(ConnectionError)
    expect(await findConnection('environment')).not.toHaveProperty('allowWrites')
    // Nor by a hand-edited file naming one of its own 'environment': the environment's is the one found.
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(join(home, 'studio'), { recursive: true })
    await writeFile(join(home, 'studio', 'connections.json'), JSON.stringify({ connections: [{ ...neo4j, id: 'environment', allowWrites: true }] }))
    expect(await findConnection('environment')).toMatchObject({ source: 'environment', host: 'graph' })
    expect(await findConnection('environment')).not.toHaveProperty('allowWrites')
    // And it isn't listed beside the environment's, as a second, writable-looking connection.
    expect((await listConnections()).filter(c => c.id === 'environment')).toEqual([expect.objectContaining({ source: 'environment' })])
  })

  it('is absent when DATABASE_TYPE is not set', () => {
    expect(fromEnvironment({ DATABASE_HOST: 'graph' })).toBeUndefined()
  })

  it('is still listed where it can\'t be used, saying why to the page, and each use of it says the same', async () => {
    Object.assign(process.env, { DATABASE_TYPE: 'NEO4J', DATABASE_HOST: 'graph', DATABASE_PORT: 'bolt', DATABASE_PASSWORD: 'p4ssw0rd' })
    const [listed] = (await listConnections()).map(toPublic)
    expect(listed).toMatchObject({ id: 'environment', problem: expect.stringMatching(/The port must be a whole number/) })
    expect(JSON.stringify(listed)).not.toContain('p4ssw0rd')
    await expect(findConnection('environment')).rejects.toThrow(new ConnectionError(listed!.problem))
  })
})

describe('environmentProblem', () => {
  const PASSWORD = 'never-said-0x5f3759df'

  it('finds nothing wrong where DATABASE_TYPE is not set, or what is set makes a connection', () => {
    expect(environmentProblem({ DATABASE_HOST: 'graph' })).toBeUndefined()
    expect(environmentProblem({ DATABASE_TYPE: 'NEO4J', DATABASE_HOST: 'graph', DATABASE_PORT: '7687', DATABASE_PASSWORD: PASSWORD })).toBeUndefined()
    expect(environmentProblem({ DATABASE_TYPE: 'POSTGRES', DATABASE_HOST: 'db', DATABASE_NAME: 'worlds' })).toBeUndefined()
    expect(environmentProblem({ DATABASE_TYPE: 'SQLITE', DATABASE_NAME: '/data/world.db' })).toBeUndefined()
    // The name is the studio's, not Drivine's: a blank one is no problem with the database.
    expect(environmentProblem({ DATABASE_TYPE: 'NEO4J', DATABASE_HOST: 'graph', DRIVINE_STUDIO_CONNECTION_NAME: ' ' })).toBeUndefined()
  })

  it('says a type Drivine doesn\'t know, and the ones it does', () => {
    expect(environmentProblem({ DATABASE_TYPE: 'MONGO', DATABASE_HOST: 'graph' }))
      .toBe('DATABASE_TYPE is MONGO, which is not a type Drivine knows: it must be one of NEO4J, MEMGRAPH, FALKORDB, NEPTUNE, POSTGRES, ORACLE, SQLITE.')
  })

  it.each([
    ['no host', { DATABASE_TYPE: 'NEO4J' }, /Give the host/],
    ['a blank host', { DATABASE_TYPE: 'MEMGRAPH', DATABASE_HOST: '  ' }, /Give the host/],
    ['a port that is not a number', { DATABASE_TYPE: 'NEO4J', DATABASE_HOST: 'graph', DATABASE_PORT: 'bolt' }, /port must be a whole number/],
    ['a port out of range', { DATABASE_TYPE: 'NEO4J', DATABASE_HOST: 'graph', DATABASE_PORT: '70000' }, /port must be a whole number/],
    ['Postgres without its database', { DATABASE_TYPE: 'POSTGRES', DATABASE_HOST: 'db' }, /Postgres database name/],
    ['Oracle without its service', { DATABASE_TYPE: 'ORACLE', DATABASE_HOST: 'db' }, /Oracle service name/],
    ['a SQLite file not given whole', { DATABASE_TYPE: 'SQLITE', DATABASE_NAME: 'world.db' }, /whole path/],
  ])('says what validate says of %s, never the password', (_, env, said) => {
    const problem = environmentProblem({ ...env, DATABASE_USER: 'app', DATABASE_PASSWORD: PASSWORD })
    expect(problem).toMatch(said)
    expect(problem).toMatch(/^DATABASE_TYPE is \w+, but the rest of Drivine's DATABASE_ variables don't make a connection: /)
    expect(problem).not.toContain(PASSWORD)
  })
})
