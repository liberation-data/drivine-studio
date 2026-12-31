// The studio's own endpoints for connections, for running Cypher on them, and for a database in Docker: what this
// app's server answers, in src/app/api/connections, src/app/api/cypher and src/app/api/docker.

import type { DockerDraft, DockerOfConnection, DockerStatus } from './docker'
import { ask } from './backend'
import { json, read } from './fetching'

export const DATABASE_TYPES = ['NEO4J', 'MEMGRAPH', 'FALKORDB', 'NEPTUNE', 'POSTGRES', 'ORACLE', 'SQLITE'] as const
export type DatabaseType = (typeof DATABASE_TYPES)[number]

export const DATABASE_NAMES: Record<DatabaseType, string> = {
  NEO4J: 'Neo4j',
  MEMGRAPH: 'Memgraph',
  FALKORDB: 'FalkorDB',
  NEPTUNE: 'Neptune',
  POSTGRES: 'Postgres',
  ORACLE: 'Oracle',
  SQLITE: 'SQLite',
}

/** The databases the studio runs Cypher on: on Postgres, Oracle and SQLite, Drivine (TypeScript) compiles it to SQL. */
export const RUNS_CYPHER: readonly DatabaseType[] = ['NEO4J', 'MEMGRAPH', 'NEPTUNE', 'FALKORDB', 'POSTGRES', 'ORACLE', 'SQLITE']

/** Said before a database's own refusal to write, where a statement that writes reached it on a connection that only reads. */
export const READS_ONLY = 'This connection is read-only:'

/**
 * Said where a statement that writes is run on a connection that doesn't allow writes, before it is sent, on every store:
 * one of the person's own is made writeable in Connections (Allow writes); the one the studio was started with, or given
 * when hosted (the world's graph), only reads, by design, and has nothing to turn on.
 */
export const writeRefusal = (connection: { name: string; source: 'studio' | 'environment' }): string =>
  connection.source === 'environment'
    ? `${connection.name} is read-only by design: it is the connection this studio was given, and the studio never writes to it.`
    : 'This connection is read-only. Open it in Connections and turn on Allow writes to make it writeable.'

/** Said where a connection allows writes, as the Cypher window says before each statement is run. */
export const ALLOWS_WRITES = 'This connection allows writes: a statement run in the Cypher window changes the database, and is committed.'

/** What a statement that may write changed, as the databases count it, in the order the studio shows them. */
export const CHANGES = [
  'nodesCreated', 'nodesDeleted', 'relationshipsCreated', 'relationshipsDeleted', 'propertiesSet', 'labelsAdded', 'labelsRemoved',
] as const
export type Change = (typeof CHANGES)[number]

/** The rows a statement reads unless told otherwise, and the most it may read: the browser holds every one. */
export const DEFAULT_LIMIT = 1000
export const MAX_LIMIT = 10000

/** A connection, as the server shows it: whether it has a password, never the password. */
export interface StudioConnection {
  id: string
  name: string
  type: DatabaseType
  host: string
  port?: number
  user?: string
  hasPassword: boolean
  database?: string
  graph?: string
  /** A statement run in the Cypher window may write, and is committed. Off unless set; the Canvas only ever reads. */
  allowWrites?: boolean
  /** Made by New in Docker: the studio runs its container, and makes the empty Drivine graph in it on Postgres and Oracle. */
  madeInDocker?: boolean
  /** The container the person linked it to, one the studio didn't make, by name and whole id: offered to be started (#193). */
  dockerContainer?: { readonly name: string; readonly id: string }
  /** The container tool its container was made or linked with, Docker where none is said (#193). */
  containerTool?: 'docker' | 'podman'
  /** 'environment' for the one Drivine's environment variables describe, which the studio cannot change. */
  source: 'studio' | 'environment'
  /** Why the environment's connection can't be used as it is set, where it can't: a type or host that is no good. */
  problem?: string
  /** The environment's, which the studio only reads: hosted, the world's graph. Never allowed to write. */
  readOnly?: true
}

/** A connection to add or change. Without a password, a change keeps the one there, unless clearPassword. */
export interface ConnectionInput {
  name: string
  type: DatabaseType
  host: string
  port?: number
  user?: string
  password?: string
  database?: string
  graph?: string
  allowWrites?: boolean
  /** Only New in Docker sends it, for the database it runs. */
  madeInDocker?: boolean
  clearPassword?: boolean
}

export interface CypherNode {
  id: string
  labels: string[]
  properties: Record<string, unknown>
  /** Known only as the end of a relationship the query gave back, not given back itself. */
  partial?: boolean
}

export interface CypherRelationship {
  id: string
  type: string
  from: string
  to: string
  properties: Record<string, unknown>
}

/** One value of a row. */
export type Cell =
  | { kind: 'null' }
  /** `type` names what the text stands for when it is not plain text: a temporal value, a large whole number. */
  | { kind: 'value'; value: string | number | boolean; type?: string }
  | { kind: 'node'; node: CypherNode }
  | { kind: 'relationship'; relationship: CypherRelationship }
  | { kind: 'path'; nodes: CypherNode[]; relationships: CypherRelationship[] }
  | { kind: 'list'; items: Cell[] }
  | { kind: 'map'; entries: { key: string; value: Cell }[] }

export interface CypherGraph {
  nodes: CypherNode[]
  relationships: CypherRelationship[]
}

export interface CypherResult {
  columns: string[]
  rows: Cell[][]
  /** Every node and relationship in the rows, each once. */
  graph: CypherGraph
  /** More rows came back than the limit, and the rest were not read. */
  truncated: boolean
  limit: number
  milliseconds: number
  /**
   * Given only where the statement ran where it may write, and was committed: what it changed, each count as its
   * database gave it, or null where the database gives none, as Postgres, Oracle and SQLite do.
   */
  written?: { counts: Partial<Record<Change, number>> | null }
}

/**
 * What a statement is run as: on Postgres, Oracle and SQLite, the SQL Drivine compiles it to, its parameters bound by
 * name and given as bound, with what runs first, or why the compiler refuses it, in its words; on a graph engine, the
 * Cypher as written, which the engine runs itself.
 */
export type CompiledSql = SqlCompiled | { native: DatabaseType }

/** The stores a statement is compiled to SQL for, in the order they are compared. */
export const SQL_STORES = ['POSTGRES', 'ORACLE', 'SQLITE'] as const

/** What a statement compiles to on each of Postgres, Oracle and SQLite, in the order of SQL_STORES. */
export interface StoreComparison {
  stores: SqlCompiled[]
}

/** What a statement compiles to on Postgres, Oracle or SQLite, or why it doesn't. */
export type SqlCompiled =
  | { store: 'POSTGRES' | 'ORACLE' | 'SQLITE'; sql: string; setup: string[]; parameters: { name: string; value: string }[]; warnings: string[] }
  | { store: 'POSTGRES' | 'ORACLE' | 'SQLITE'; refusal: string }

export interface CypherRequest {
  connection: string
  statement: string
  parameters?: Record<string, unknown>
  limit?: number
}

const API = '/api'

export const listConnections = (): Promise<StudioConnection[]> =>
  ask(`${API}/connections`, { cache: 'no-store' }).then(r => read<StudioConnection[]>(r))

export const addConnection = (input: ConnectionInput): Promise<StudioConnection> =>
  ask(`${API}/connections`, json('POST', input)).then(r => read<StudioConnection>(r))

export const updateConnection = (id: string, input: ConnectionInput): Promise<StudioConnection> =>
  ask(`${API}/connections/${encodeURIComponent(id)}`, json('PUT', input)).then(r => read<StudioConnection>(r))

export const removeConnection = (id: string): Promise<void> =>
  ask(`${API}/connections/${encodeURIComponent(id)}`, json('DELETE')).then(r => read<void>(r))

/** A SQLite file handed to the desktop app, as the studio opened it (#236). */
export interface OpenedFile {
  connection: StudioConnection
  /** The graph the connection reads. */
  graph: string
  /** The file's other graphs, which the connection's editor can switch to. */
  others: string[]
  /** Whether a connection for the file was there already, rather than added. */
  reused: boolean
  /** Whether the file lacks the graph the connection reads, as a reused one may read a graph since gone or never there. */
  missing: boolean
  /** Whether another application has the file open, so that Studio reads it from a copy and writes nothing to it (#251). */
  inUse: boolean
}

/**
 * Opens a SQLite file handed to the desktop app (#236), on the connection already pointing at it or on one added for
 * it, read-only. Throws why where it can't, as where the file holds no Drivine graph.
 */
export const openFile = (path: string): Promise<OpenedFile> =>
  ask(`${API}/connections/open-file`, json('POST', { path })).then(r => read<OpenedFile>(r))

/**
 * Connects and runs a trivial read. Answers how long it took, and whether another application has the SQLite file open,
 * so that Studio reads a copy of it (#251); or throws why it could not.
 */
export const testConnection = (id: string): Promise<{ milliseconds: number; inUse?: boolean }> =>
  ask(`${API}/connections/${encodeURIComponent(id)}/test`, json('POST')).then(r => read<{ milliseconds: number; inUse?: boolean }>(r))

/**
 * Makes the connection's graph in its database, with Drivine's own first connection: a schema write, done only when
 * the person asks. Answers the graph's name, or throws why it was not made.
 */
export const makeGraph = (id: string): Promise<{ graph: string }> =>
  ask(`${API}/connections/${encodeURIComponent(id)}/graph`, json('POST')).then(r => read<{ graph: string }>(r))

/** A sample graph (#76), as the server lists it. */
export interface SampleGraph {
  id: string
  title: string
  description: string
  source: { name: string; url: string }
  licence: string
  nodes: number
  relationships: number
  queries: { title: string; cypher: string }[]
}

/** The sample graphs there are. */
export const sampleGraphs = (): Promise<SampleGraph[]> => ask(`${API}/samples`, { cache: 'no-store' }).then(r => read<SampleGraph[]>(r))

/** New sample graph: a new SQLite file with the sample loaded, its connection, and the saved query to open in Cypher. */
export const makeSampleGraph = (id: string): Promise<{ connection: StudioConnection; query?: { title: string; cypher: string } }> =>
  ask(`${API}/samples`, json('POST', { id })).then(r => read<{ connection: StudioConnection; query?: { title: string; cypher: string } }>(r))

/** How Docker and the container for these settings stand. Never the password: the status needs only type and port. */
export const dockerStatus = (draft: Pick<DockerDraft, 'type' | 'host' | 'port'>, id?: string): Promise<DockerStatus> =>
  ask(`${API}/docker?${new URLSearchParams({ type: draft.type, host: draft.host, port: draft.port, ...(id ? { id } : {}) })}`, { cache: 'no-store' })
    .then(r => read<DockerStatus>(r))

/** A port to start a new database of this kind on in Docker: its usual one, or the next free. */
export const freeDockerPort = (type: DatabaseType): Promise<number> =>
  ask(`${API}/docker?${new URLSearchParams({ type, free: '' })}`, { cache: 'no-store' }).then(r => read<{ port: number }>(r)).then(r => r.port)

/** Starts, stops or removes the container for these settings; a saved connection's id lends it the kept password. */
export const dockerAction = (action: 'start' | 'stop' | 'remove', draft: DockerDraft, id?: string): Promise<unknown> =>
  ask(`${API}/docker`, json('POST', { action, draft, ...(id ? { id } : {}) })).then(r => read<unknown>(r))

/** The Containers setting (#193): Docker, Podman, or the studio's choice; the tool used now; whether the environment fixes it. */
export interface ContainerSettingNow {
  readonly setting: 'auto' | 'docker' | 'podman'
  readonly tool: 'docker' | 'podman'
  readonly fixed: boolean
}

export const containerSettingNow = (): Promise<ContainerSettingNow> =>
  ask(`${API}/settings/containers`, { cache: 'no-store' }).then(r => read<ContainerSettingNow>(r))

export const chooseContainers = (setting: ContainerSettingNow['setting']): Promise<ContainerSettingNow> =>
  ask(`${API}/settings/containers`, json('PUT', { setting })).then(r => read<ContainerSettingNow>(r))

/** How a connection's Docker container stands, for its editor to offer the fix that applies (#193). */
export const connectionDocker = (id: string): Promise<DockerOfConnection> =>
  ask(`${API}/connections/${encodeURIComponent(id)}/docker`, { cache: 'no-store' }).then(r => read<DockerOfConnection>(r))

/**
 * Starts the container a connection is linked to, or links it to the one that serves its port now, or forgets the link:
 * the server finds the container, never the page, and links it only where it is the one shown (`shown`, its whole id) (#193).
 */
export const connectionDockerAction = (id: string, action: 'start' | 'link' | 'unlink', shown?: string): Promise<unknown> =>
  ask(`${API}/connections/${encodeURIComponent(id)}/docker`, json('POST', { action, ...(shown ? { shown } : {}) })).then(r => read<unknown>(r))

/** The relationships among a result's nodes, to draw beside it as Neo4j Browser does. A read. */
export const connectResults = (connection: string, ids: string[], signal?: AbortSignal): Promise<{ relationships: CypherRelationship[]; truncated: boolean }> =>
  ask(`${API}/cypher/connect`, json('POST', { connection, ids }, signal)).then(r => read<{ relationships: CypherRelationship[]; truncated: boolean }>(r))

/** What a statement compiles to on the connection's store, without running it. */
export const compileCypher = (request: Omit<CypherRequest, 'limit'>, signal?: AbortSignal): Promise<CompiledSql> =>
  ask(`${API}/cypher/sql`, json('POST', request, signal)).then(r => read<CompiledSql>(r))

/**
 * What a statement compiles to on each of Postgres, Oracle and SQLite, without running it or connecting to any. The
 * connection, where one is named, gives only the name of the graph whose tables the SQL reads.
 */
export const compareStores = (request: { connection?: string; statement: string; parameters?: Record<string, unknown> }, signal?: AbortSignal): Promise<StoreComparison> =>
  ask(`${API}/cypher/sql/compare`, json('POST', request, signal)).then(r => read<StoreComparison>(r))

export const runCypher = (request: CypherRequest, signal?: AbortSignal): Promise<CypherResult> =>
  ask(`${API}/cypher`, json('POST', request, signal)).then(r => read<CypherResult>(r))
