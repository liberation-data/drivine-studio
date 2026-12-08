import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import { DATABASE_TYPES } from '../studio/database'
import type { DatabaseType } from '../studio/database'
import { WHOLE_ID } from './containerLink'
import type { ContainerLink } from './containerLink'
import type { ContainerTool } from './containerTool'
import { readHomeFile, serially, writeHomeFile } from './home'
import { settings } from './launch'

/** A connection as the studio keeps it, password and all. Never sent to the browser: see toPublic. */
export interface Connection {
  id: string
  name: string
  type: DatabaseType
  host: string
  port?: number
  user?: string
  password?: string
  /** The database to use: Neo4j's database, Postgres's and Oracle's service, and on SQLite the path of its file. */
  database?: string
  /** The graph on Postgres, Oracle and SQLite, which names its tables: `drivine` unless named. */
  graph?: string
  /**
   * A statement run in the Cypher window may write, and is committed. Kept only when true: off unless set. The
   * Canvas's loads and a connection's test only ever read.
   */
  allowWrites?: boolean
  /**
   * Made by New in Docker: a database the studio ran in Docker itself, a scratch one, where it makes the empty Drivine
   * graph a connection needs, on Postgres and Oracle. Never one the person points it at, so it is kept only while the
   * connection still points where it was made: changing its type, host, port or database drops it. Kept only when true.
   */
  madeInDocker?: boolean
  /**
   * The container the person linked the connection to, one the studio didn't make, by its name and whole id, found running
   * and publishing its port when linked (#193): the studio offers to start it where it is stopped, and never makes or removes it. Set only by linking,
   * never by an edit, and dropped as madeInDocker is, when the connection's type, host or port changes.
   */
  dockerContainer?: ContainerLink
  /**
   * The container tool its container was made or linked with, Docker or Podman (#193), always asked after with that one;
   * Docker for a connection made before the studio said. Set by the server, never by an edit; dropped with the container.
   */
  containerTool?: ContainerTool
  /** 'environment' for the one Drivine's environment variables describe, which the studio cannot change. */
  source: 'studio' | 'environment'
  /** Why the environment's connection can't be used as it is set, where it can't: see environmentProblem. */
  problem?: string
  /**
   * The environment's, which the studio only reads (DATABASE_READ_ONLY, true unless set to false): named so, never
   * allowed to write, and a statement that writes is refused before it is sent. Kept only when true.
   */
  readOnly?: true
  /** The protocol Drivine connects with, as `bolt` or `neo4j+s`: only the environment's says (DATABASE_PROTOCOL). */
  protocol?: string
}

/** A connection as the browser sees it: whether it has a password, never the password. */
export type PublicConnection = Omit<Connection, 'password'> & { hasPassword: boolean }

/** What the browser sends to add or change a connection. A change without a password keeps the one there. */
export type ConnectionInput = Omit<Connection, 'id' | 'source'> & { clearPassword?: boolean }

/** A connection's settings are wrong, or it is not there: the person can fix it, so it is a 400. */
export class ConnectionError extends Error {}

/** The environment, or as much of one as a test gives. */
export type Env = Record<string, string | undefined>

export const toPublic = ({ password, ...rest }: Connection): PublicConnection => ({ ...rest, hasPassword: !!password })

/** A Docker container's name, as Docker allows one. */
const CONTAINER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/

/** A link as the file keeps it, where it is one: a container's name, as Docker allows one, and its whole id. */
const linkOf = (value: unknown): ContainerLink | null => {
  const it = value as { name?: unknown; id?: unknown } | null | undefined
  return it && typeof it.name === 'string' && CONTAINER_NAME.test(it.name) && typeof it.id === 'string' && WHOLE_ID.test(it.id)
    ? { name: it.name, id: it.id }
    : null
}

/** The studio's connections, passwords and all: see writeHomeFile. */
const FILE = 'connections.json'

async function readStored(): Promise<Connection[]> {
  const parsed = await readHomeFile<{ connections?: Connection[] }>(FILE)
  // A connection allows writes only where the file says true, so the browser is told what the server does.
  return (parsed?.connections ?? []).map(({ allowWrites, madeInDocker, dockerContainer, containerTool, ...c }) => ({
    ...c,
    ...(containerTool === 'docker' || containerTool === 'podman' ? { containerTool } : {}),
    ...(allowWrites === true ? { allowWrites } : {}),
    ...(madeInDocker === true ? { madeInDocker } : {}),
    ...(linkOf(dockerContainer) ? { dockerContainer: linkOf(dockerContainer) as ContainerLink } : {}),
    source: 'studio' as const,
  }))
}

async function writeStored(connections: Connection[]): Promise<void> {
  await writeHomeFile(FILE, { connections: connections.map(({ source: _, ...rest }) => rest) })
}

/**
 * The connection Drivine's own environment variables describe (DATABASE_TYPE, DATABASE_HOST and the rest), as an
 * application using Drivine reads them, when DATABASE_TYPE is set: so a container needs no file.
 */
export function fromEnvironment(env: Env = settings()): Connection | undefined {
  const type = env.DATABASE_TYPE
  if (!type) return undefined
  const port = env.DATABASE_PORT ? Number(env.DATABASE_PORT) : undefined
  const problem = environmentProblem(env)
  const readOnly = env.DATABASE_READ_ONLY !== 'false'
  // Hosted, it is the world's graph, as the host calls it or by that name; else it is the environment's.
  const named = env.DRIVINE_STUDIO_CONNECTION_NAME?.trim() || (env.DESK_WORKSPACE_ID ? 'World graph' : 'From the environment')
  return {
    id: 'environment',
    // A host may name it read-only itself, as "World graph (read-only)": said once.
    name: readOnly && !/\(read-only\)\s*$/i.test(named) ? `${named} (read-only)` : named,
    type: type as DatabaseType,
    host: env.DATABASE_HOST ?? '',
    ...(port !== undefined ? { port } : {}),
    ...(env.DATABASE_USER ? { user: env.DATABASE_USER } : {}),
    ...(env.DATABASE_PASSWORD ? { password: env.DATABASE_PASSWORD } : {}),
    ...(env.DATABASE_NAME ? { database: env.DATABASE_NAME } : {}),
    ...(env.DATABASE_DEFAULT_GRAPH_PATH ? { graph: env.DATABASE_DEFAULT_GRAPH_PATH } : {}),
    ...(env.DATABASE_PROTOCOL ? { protocol: env.DATABASE_PROTOCOL } : {}),
    source: 'environment',
    ...(problem ? { problem } : {}),
    ...(readOnly ? { readOnly: true as const } : {}),
  }
}

/**
 * Why the connection Drivine's environment variables describe can't be used as they are set, or undefined where it
 * can, or where DATABASE_TYPE is not set: a type Drivine doesn't know, or what validate refuses of the rest, as a
 * host missing or a port that is not one. Never the password. Whether the database answers is not asked: a host may
 * start the studio before its database is up.
 */
export function environmentProblem(env: Env = settings()): string | undefined {
  const type = env.DATABASE_TYPE
  if (!type) return undefined
  if (!(DATABASE_TYPES as readonly string[]).includes(type)) {
    return `DATABASE_TYPE is ${type}, which is not a type Drivine knows: it must be one of ${DATABASE_TYPES.join(', ')}.`
  }
  try {
    validate({
      name: 'From the environment', type, host: env.DATABASE_HOST, port: env.DATABASE_PORT,
      user: env.DATABASE_USER, database: env.DATABASE_NAME, graph: env.DATABASE_DEFAULT_GRAPH_PATH,
    })
    return undefined
  } catch (e) {
    if (!(e instanceof ConnectionError)) throw e
    return `DATABASE_TYPE is ${type}, but the rest of Drivine's DATABASE_ variables don't make a connection: ${e.message}`
  }
}

/**
 * Every connection: the environment's first, when there is one, then the studio's own by name. A stored one a hand-edited
 * file names 'environment' is left out: that id is the environment's, which it could only look like, never be.
 */
export async function listConnections(): Promise<Connection[]> {
  const environment = fromEnvironment()
  const stored = (await readStored()).filter(c => c.id !== 'environment').sort((a, b) => a.name.localeCompare(b.name))
  return environment ? [environment, ...stored] : stored
}

/**
 * The connection with this id, the environment's included, or a ConnectionError: also where the environment's can't be
 * used as it is set, saying why, so a test, a statement or a load on it says that rather than what a driver makes of it.
 */
export async function findConnection(id: string): Promise<Connection> {
  const found = (await listConnections()).find(c => c.id === id)
  if (!found) throw new ConnectionError(`There is no connection ${id}.`)
  if (found.problem) throw new ConnectionError(found.problem)
  return found
}

/** The input checked and trimmed, or a ConnectionError saying what to fix. */
export function validate(input: unknown): ConnectionInput {
  if (typeof input !== 'object' || input === null) throw new ConnectionError('A connection is an object.')
  const raw = input as Record<string, unknown>
  const text = (key: string): string | undefined => {
    const value = raw[key]
    if (value === undefined || value === null || value === '') return undefined
    if (typeof value !== 'string') throw new ConnectionError(`${key} must be text.`)
    return value.trim() === '' ? undefined : key === 'password' ? value : value.trim()
  }
  const name = text('name')
  if (!name) throw new ConnectionError('Give the connection a name.')
  const type = text('type')
  if (!type || !(DATABASE_TYPES as readonly string[]).includes(type)) {
    throw new ConnectionError(`The type must be one of ${DATABASE_TYPES.join(', ')}.`)
  }
  if (type === 'SQLITE') return sqliteInput(name, raw, text)
  const host = text('host')
  if (!host) throw new ConnectionError('Give the host the database runs on.')
  let port: number | undefined
  if (raw.port !== undefined && raw.port !== null && raw.port !== '') {
    port = Number(raw.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConnectionError('The port must be a whole number from 1 to 65535.')
  }
  const database = text('database')
  if ((type === 'POSTGRES' || type === 'ORACLE') && !database) {
    throw new ConnectionError(type === 'ORACLE' ? 'Give the Oracle service name.' : 'Give the Postgres database name.')
  }
  const user = text('user')
  const password = text('password')
  const graph = text('graph')
  if (raw.allowWrites !== undefined && raw.allowWrites !== null && typeof raw.allowWrites !== 'boolean') {
    throw new ConnectionError('allowWrites must be true or false.')
  }
  if (raw.madeInDocker !== undefined && raw.madeInDocker !== null && typeof raw.madeInDocker !== 'boolean') {
    throw new ConnectionError('madeInDocker must be true or false.')
  }
  return {
    name,
    type: type as DatabaseType,
    host,
    ...(port !== undefined ? { port } : {}),
    ...(user ? { user } : {}),
    ...(password ? { password } : {}),
    ...(database ? { database } : {}),
    ...(graph ? { graph } : {}),
    ...(raw.allowWrites === true ? { allowWrites: true } : {}),
    ...(raw.madeInDocker === true ? { madeInDocker: true } : {}),
    ...(raw.clearPassword === true ? { clearPassword: true } : {}),
  }
}

/**
 * A SQLite connection: a file, with no host, port, user or password, so none is kept, even where the form sent one
 * from when it was another type. See sqlitePath for the file.
 */
function sqliteInput(name: string, raw: Record<string, unknown>, text: (key: string) => string | undefined): ConnectionInput {
  const database = sqlitePath(text('database'))
  const graph = text('graph')
  if (raw.allowWrites !== undefined && raw.allowWrites !== null && typeof raw.allowWrites !== 'boolean') {
    throw new ConnectionError('allowWrites must be true or false.')
  }
  return {
    name,
    type: 'SQLITE',
    host: '',
    database,
    ...(graph ? { graph } : {}),
    ...(raw.allowWrites === true ? { allowWrites: true } : {}),
    // The password a connection had before it was made a file's is forgotten with the rest.
    clearPassword: true,
  }
}

/**
 * The path of a SQLite file, as Drivine is given it: a leading `~` is the home folder, and it must then be absolute,
 * since the studio's server runs in a folder of its own, not the person's. `:memory:` is refused, as Drivine refuses
 * it: each connection would open a database of its own, with nothing in it. Whether a file is there is asked when it
 * is connected to, since it may be made or moved after the connection is saved.
 */
export function sqlitePath(given: string | undefined): string {
  const path = given?.trim()
  if (!path) throw new ConnectionError('Give the path of the SQLite file.')
  if (/:memory:|mode=memory/.test(path)) {
    throw new ConnectionError(`${path} names no file: the studio reads a graph from a SQLite file. Give the path of one.`)
  }
  const expanded = path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path
  if (!isAbsolute(expanded)) {
    throw new ConnectionError(`Give the SQLite file's whole path, from the root or from ~, not ${path}.`)
  }
  return expanded
}

const settled = ({ clearPassword: _, ...input }: ConnectionInput): Omit<Connection, 'id' | 'source'> => input

/**
 * Adds a connection to the file, under an id of its own. One New in Docker made keeps the container tool that made its
 * container (`tool`, the server's, never the page's), and only such a one.
 */
export const addConnection = (input: ConnectionInput, tool?: ContainerTool): Promise<Connection> => serially(async () => {
  const stored = await readStored()
  const { containerTool: _, ...given } = settled(input)
  const added: Connection = { ...given, ...(given.madeInDocker === true && tool ? { containerTool: tool } : {}), id: randomUUID(), source: 'studio' }
  await writeStored([...stored, added])
  return added
})

/** Changes a connection. One sent without a password keeps the password it had, unless clearPassword says not to. */
export const updateConnection = (id: string, input: ConnectionInput): Promise<Connection> => serially(async () => {
  if (id === 'environment') throw new ConnectionError('The environment\'s connection is changed in the environment.')
  const stored = await readStored()
  const current = stored.find(c => c.id === id)
  if (!current) throw new ConnectionError(`There is no connection ${id}.`)
  const password = input.password ?? (input.clearPassword ? undefined : current.password)
  // Still the database New in Docker made only while it points where it was made: the editor never says either way.
  const { madeInDocker: _, dockerContainer: __, containerTool: ___, ...given } = settled(input)
  const stays = current.madeInDocker === true && (['type', 'host', 'port', 'database'] as const).every(key => given[key] === current[key])
  // A container linked to it is still its own while the connection still reaches it: the same kind, host and port.
  const linked = current.dockerContainer !== undefined && (['type', 'host', 'port'] as const).every(key => given[key] === current[key])
  const updated: Connection = {
    ...given,
    ...(stays ? { madeInDocker: true } : {}),
    ...(linked ? { dockerContainer: current.dockerContainer } : {}),
    // The tool its container was made or linked with, while it still has that container.
    ...((stays || linked) && current.containerTool ? { containerTool: current.containerTool } : {}),
    ...(password ? { password } : {}),
    id,
    source: 'studio',
  }
  if (!password) delete updated.password
  await writeStored(stored.map(c => (c.id === id ? updated : c)))
  return updated
})

/**
 * Links a connection to the Docker container that serves it, or unlinks it with null (#193). The name is the server's,
 * found publishing the connection's port (linkable), never the browser's; `seen` is the connection as it was found for,
 * and a connection whose type, host or port has changed since is not linked, as an edit would have dropped the link.
 * Not the environment's, nor one New in Docker made, whose container is the studio's own.
 */
export const linkContainer = (id: string, link: ContainerLink | null, seen?: Pick<Connection, 'type' | 'host' | 'port'>, tool: ContainerTool = 'docker'): Promise<Connection> => serially(async () => {
  if (id === 'environment') throw new ConnectionError('The environment\'s connection has no container of the studio\'s.')
  const stored = await readStored()
  const current = stored.find(c => c.id === id)
  if (!current) throw new ConnectionError(`There is no connection ${id}.`)
  if (current.madeInDocker === true) throw new ConnectionError('New in Docker made this connection\'s container: it is the studio\'s own already.')
  if (link !== null && linkOf(link) === null) throw new ConnectionError(`${link.name} is not a Docker container's name, or ${link.id} not its whole id.`)
  if (link !== null && (seen === undefined || (['type', 'host', 'port'] as const).some(key => seen[key] !== current[key]))) {
    throw new ConnectionError('The connection has changed since its container was found: look again, then link it.')
  }
  const { dockerContainer: _, containerTool: __, ...rest } = current
  const updated: Connection = link === null ? rest : { ...rest, dockerContainer: { name: link.name, id: link.id }, containerTool: tool }
  await writeStored(stored.map(c => (c.id === id ? updated : c)))
  return updated
})

/** Removes a connection from the file. The environment's is not in it, so it is refused. */
export const removeConnection = (id: string): Promise<void> => serially(async () => {
  if (id === 'environment') throw new ConnectionError('The environment\'s connection is removed from the environment.')
  const stored = await readStored()
  if (!stored.some(c => c.id === id)) throw new ConnectionError(`There is no connection ${id}.`)
  await writeStored(stored.filter(c => c.id !== id))
})
