import {
  DatabaseRegistry, DatabaseType, DEFAULT_BUSY_TIMEOUT_MILLIS, FalkorDbParameterCoercer,
  OracleGraph, PostgresGraph, SqliteGraph, PostgresResultMapper, QuerySpecification, SqliteConnection, SqliteFunctions,
} from '@liberation-data/drivine'
import type { Connection as DrivineConnection, ConnectionProvider, SqliteConnectionProvider } from '@liberation-data/drivine'
import neo4j from 'neo4j-driver'
import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import { statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type { Driver } from 'neo4j-driver'
import { CHANGES, DATABASE_NAMES, DEFAULT_LIMIT, READS_ONLY, RUNS_CYPHER } from '../studio/database'
import type { Change, CypherResult } from '../studio/database'
import { ConnectionError, sqlitePath } from './connections'
import type { Connection } from './connections'
import { columnsOf, CypherRefused, layoutRefused, relationshipsIn, statementWrites, whole } from './sqlCypher'
import type { Column } from './sqlCypher'
import { Cells } from './values'

/**
 * Drivine's connection provider for each of the studio's connections, built when first used. A connection that has
 * changed since gets a new one, and the old one is closed. Each is registered under its own name in Drivine's
 * registry, since a name, once there, keeps the provider it was first given.
 */
// On globalThis, since Next may give each route its own copy of this module, and the route that removes a connection
// must close the provider the route that ran Cypher on it built.
const shared = globalThis as typeof globalThis & {
  drivineStudioProviders?: { providers: Map<string, { settings: string; provider: ConnectionProvider }>; built: number }
}
const cache = (shared.drivineStudioProviders ??= { providers: new Map(), built: 0 })
const providers = cache.providers

export async function providerFor(connection: Connection): Promise<ConnectionProvider> {
  // Whether it allows writes is the studio's, not the provider's: a change to it keeps the provider.
  const { allowWrites: _, ...connects } = connection
  const settings = JSON.stringify(connects)
  const known = providers.get(connection.id)
  if (known?.settings === settings) return known.provider
  // Closed without waiting for it, so that a second call meanwhile finds the new provider rather than building another.
  if (known) {
    providers.delete(connection.id)
    void known.provider.end().catch(() => undefined)
  }
  const builder = DatabaseRegistry.getInstance().builder().withType(connection.type as DatabaseType).host(connection.host)
  if (connection.port) builder.port(connection.port)
  if (connection.user) builder.userName(connection.user)
  if (connection.password) builder.password(connection.password)
  // A SQLite file's path as it is checked when saved: the environment's is not, and is checked here.
  if (connection.database) builder.databaseName(connection.type === 'SQLITE' ? sqlitePath(connection.database) : connection.database)
  if (connection.graph) builder.defaultGraphPath(connection.graph)
  let provider: ConnectionProvider
  try {
    provider = builder.register(`studio-${connection.id}-${++cache.built}`)
  } catch (e) {
    // Drivine refuses settings it cannot build on, as Neo4j without a user: the person's to fix.
    throw new ConnectionError(e instanceof Error ? e.message : String(e))
  }
  providers.set(connection.id, { settings, provider })
  return provider
}

/** Closes the provider of a connection that was removed. */
export async function forget(id: string): Promise<void> {
  const known = providers.get(id)
  providers.delete(id)
  await known?.provider.end().catch(() => undefined)
}

/** A statement the studio will not run, or one the database turned down: the person can fix it, so it is a 400. */
export class StatementError extends Error {}

/**
 * The graph the statement is for is not there yet: no tables on Postgres, Oracle or SQLite, nothing written on
 * FalkorDB.
 */
export class NoGraphError extends StatementError {}

/** How a statement is run. */
export interface RunOptions {
  /**
   * The statement may write, and what it does is committed: only the Cypher window asks for this, and only on a
   * connection that allows writes. Off, it runs where it cannot write.
   */
  writes?: boolean
}

/**
 * Runs a statement and reads at most `limit` rows of what it gives back. Unless told it `writes`, the studio reads and
 * never writes, so the statement runs where what it does cannot last. Over Bolt, in a read session, whose transaction
 * the database will not let write, and which is rolled back all the same. On FalkorDB, which has no transactions, as
 * a read-only query, which FalkorDB will not let write. A procedure that opens transactions of its own, as some of
 * APOC's do, is beyond either: a user that may only read is the whole guarantee. On Postgres, Oracle and SQLite,
 * Drivine compiles the Cypher to SQL: a statement that writes is refused before it is sent, and the SQL runs in a
 * read-only transaction, which is rolled back all the same, or on SQLite on the file opened read-only.
 *
 * Told it `writes`, it runs in a transaction that may write, which is committed: a write session over Bolt,
 * FalkorDB's query that may write, and on Postgres, Oracle and SQLite a statement that writes as Drivine compiles and
 * runs it. What it changed is `written`.
 */
export async function run(
  connection: Connection,
  statement: string,
  parameters: Record<string, unknown> = {},
  limit: number = DEFAULT_LIMIT,
  options: RunOptions = {},
): Promise<CypherResult> {
  const cells = new Cells(connection.type === 'FALKORDB' ? 'falkordb' : SQL_STORES.includes(connection.type) ? 'sql' : 'bolt')
  const started = performance.now()
  const read = await readRows(connection, statement, parameters, limit, value => cells.cell(value), options)
  return { ...read, graph: cells.graph(), limit, milliseconds: Math.round(performance.now() - started) }
}

/** What a statement run where it may write changed: see CypherResult. */
export type Written = NonNullable<CypherResult['written']>

/** The stores Drivine compiles Cypher to SQL on. */
export const SQL_STORES: readonly string[] = ['POSTGRES', 'ORACLE', 'SQLITE']

/** A store Drivine compiles Cypher to SQL on: see SQL_STORES. */
export type SqlStore = 'POSTGRES' | 'ORACLE' | 'SQLITE'

/** Refuses a connection the studio cannot run Cypher on, before anything is written for it. */
export function runsCypher(connection: Connection): void {
  if (RUNS_CYPHER.includes(connection.type)) return
  // The environment's DATABASE_TYPE is taken as it is, so it may name no type at all.
  throw new StatementError(
    `The studio does not know the database type ${connection.type}.`,
  )
}

/** Rows as a statement gave them back, each value as `read` takes it. */
export interface Rows<T> {
  columns: string[]
  rows: T[][]
  /** More rows came back than the limit, and the rest were not read. */
  truncated: boolean
  /** Given only where the statement ran where it may write, and was committed: what it changed. */
  written?: Written
}

/** Runs a statement as `run` does, and gives each value to `read` as the database's client gave it back. */
export async function readRows<T>(
  connection: Connection,
  statement: string,
  parameters: Record<string, unknown>,
  limit: number,
  read: (value: unknown) => T,
  { writes = false }: RunOptions = {},
): Promise<Rows<T>> {
  runsCypher(connection)
  if (statement.trim() === '') throw new StatementError('There is no statement to run.')
  if (connection.type === 'POSTGRES' || connection.type === 'ORACLE' || connection.type === 'SQLITE') {
    return sqlCypher(connection, connection.type, statement, parameters, limit, read, writes)
  }
  const provider = await providerFor(connection)
  return connection.type === 'FALKORDB'
    ? falkor(provider, statement, parameters, limit, read, writes)
    : bolt(connection.type, provider, statement, parameters, limit, read, writes)
}

/**
 * Postgres, Oracle and SQLite. Cypher Drivine doesn't compile, and a statement that writes where it may not, are
 * refused before anything is connected to. A statement that only reads is run whole and read-only, as ever.
 */
async function sqlCypher<T>(
  connection: Connection,
  type: SqlStore,
  statement: string,
  parameters: Record<string, unknown>,
  limit: number,
  read: (value: unknown) => T,
  writes: boolean,
): Promise<Rows<T>> {
  // The graph Drivine's provider reads where the connection names none.
  const provider = await providerFor(connection)
  const graph = provider.graphName ?? 'drivine'
  let columns: Column[]
  let wrapped: string | undefined
  try {
    columns = columnsOf(type, graph, statement, parameters)
  } catch (e) {
    if (e instanceof CypherRefused) throw new StatementError(e.message)
    throw e
  }
  if (statementWrites(graph, statement, parameters)) {
    if (writes) return sqlWrite(type, provider, columns, statement, parameters, limit, read)
    throw new StatementError(
      `${READS_ONLY} On ${DATABASE_NAMES[type]}, a statement that writes (CREATE, MERGE, SET, REMOVE, DELETE or FOREACH) is not sent.`,
    )
  }
  if (columns.length > 0) {
    wrapped = whole(statement, columns)
    try {
      columnsOf(type, graph, wrapped, parameters)
    } catch (e) {
      // A statement the compiler takes, but not in another: run as it is, a node in it its properties alone.
      if (!(e instanceof CypherRefused)) throw e
      wrapped = undefined
    }
  }
  return sqlRead(type, provider, columns, wrapped ?? statement, parameters, limit, read, wrapped !== undefined)
}

/** A row's values, in the order of its columns: Drivine gives a row of one item as its value, and of more as a list. */
const valuesOf = (columns: readonly Column[], row: unknown): unknown[] =>
  columns.length > 1 && Array.isArray(row) ? row : columns.length === 0 ? [] : [row]

/** Runs a statement on one of Drivine's connections made read-only (see readOnly), reading at most the rows wanted. */
async function sqlRead<T>(
  type: SqlStore,
  provider: ConnectionProvider,
  columns: readonly Column[],
  statement: string,
  parameters: Record<string, unknown>,
  limit: number,
  read: (value: unknown) => T,
  isWhole: boolean,
): Promise<Rows<T>> {
  const graph = provider.graphName ?? 'drivine'
  const session = await sqlSession(type, provider)
  try {
    await readOnly(type, session)
    await checkLayout(type, provider, session)
    const query = new QuerySpecification<unknown>().withStatement({ text: statement, language: 'CYPHER' }).bind(parameters)
    // One more than the limit, to know whether there were more. Drivine adds it to the end of the SQL, where a statement
    // that isn't run inside another may have a LIMIT of its own, and SQL takes no second: that one's rows are all read.
    const got = await session.query<unknown>(isWhole ? query.limit(limit + 1) : query)
    const rows = got.slice(0, limit).map(row => valuesOf(columns, row))
    if (isWhole) await giveEnds(type, graph, session, rows.flatMap(row => relationshipsIn(columns, row)))
    return { columns: columns.map(c => c.name), rows: rows.map(row => row.map(item => read(item))), truncated: got.length > limit }
  } catch (e) {
    throw sqlRefused(e, type, graph)
  } finally {
    await session.rollbackTransaction().catch(() => undefined)
    await session.release().catch(() => undefined)
  }
}

/** The relationships' ends, from the graph's own table, as Cypher compiled to SQL doesn't give them (see sqlCypher.ts). */
async function giveEnds(
  type: SqlStore, graph: string, session: DrivineConnection, relationships: { id: unknown; start?: unknown; end?: unknown }[],
): Promise<void> {
  const ids = [...new Set(relationships.map(r => String(r.id)))].filter(id => /^\d+$/.test(id))
  const { edges } = type === 'POSTGRES' ? new PostgresGraph(graph) : type === 'SQLITE' ? new SqliteGraph(graph) : new OracleGraph(graph)
  const ends = new Map<string, [unknown, unknown]>()
  // Oracle takes at most a thousand in an IN list. Each id is digits, so it goes into the SQL as it is.
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await session.query<unknown>(
      new QuerySpecification<unknown>().withStatement({
        text: `SELECT eid, src, dst FROM ${edges} WHERE eid IN (${ids.slice(i, i + 1000).join(', ')})`, language: 'SQL',
      }),
    )
    for (const row of rows) {
      const named = Object.fromEntries(Object.entries(row as object).map(([k, v]) => [k.toLowerCase(), v]))
      ends.set(String(named.eid), [named.src, named.dst])
    }
  }
  for (const r of relationships) {
    const found = ends.get(String(r.id))
    if (!found) throw new StatementError('A relationship was removed while it was being read. Run the statement again.')
    ;[r.start, r.end] = found
  }
}

/**
 * Postgres, Oracle and SQLite, on a connection that allows writes: a statement that writes runs as Drivine compiles and
 * runs it, as a PersistenceManager does, in a transaction that is committed. What it returns is as Drivine gives it
 * back, a node as its properties alone, and each row's values are named by its `RETURN`'s items. Drivine gives back
 * every row, with no cursor, so all of them are held before the rows past `limit` are left out. Drivine says nothing
 * of what was changed, so `written` has no counts.
 */
async function sqlWrite<T>(
  type: SqlStore,
  provider: ConnectionProvider,
  columns: readonly Column[],
  statement: string,
  parameters: Record<string, unknown>,
  limit: number,
  read: (value: unknown) => T,
): Promise<Rows<T>> {
  const graph = provider.graphName ?? 'drivine'
  const session = await sqlSession(type, provider, true)
  let committed = false
  try {
    await session.startTransaction()
    await checkLayout(type, provider, session)
    const got = await session.query<unknown>(
      new QuerySpecification<unknown>().withStatement({ text: statement, language: 'CYPHER' }).bind(parameters),
    )
    // Read before it is committed: a write said to have failed, which a person would run again, has done nothing.
    const rows = got.slice(0, limit).map(row => valuesOf(columns, row).map(item => read(item)))
    await session.commitTransaction().catch((e: unknown) => {
      // Lost as it answered, Postgres or Oracle may have committed it: it is not said to have failed. SQLite is in the process.
      if (type === 'SQLITE') throw e
      throw mayBeCommitted(type, e)
    })
    committed = true
    return { columns: columns.map(c => c.name), rows, truncated: got.length > limit, written: { counts: null } }
  } catch (e) {
    throw sqlRefused(e, type, graph, true)
  } finally {
    if (!committed) await session.rollbackTransaction().catch(() => undefined)
    await session.release().catch(() => undefined)
  }
}

/**
 * Postgres, Oracle and SQLite: SQL of the studio's own, not Cypher, run as `sqlRead` runs a statement, read-only
 * (see readOnly) and rolled back all the same. For reading what a graph's tables hold, as the editor's completion does
 * (see schema). Each row as Drivine's result mapper gives it back.
 */
export async function readSql(connection: Connection, text: string): Promise<unknown[]> {
  const type = connection.type
  if (type !== 'POSTGRES' && type !== 'ORACLE' && type !== 'SQLITE') throw new StatementError(`${DATABASE_NAMES[type] ?? type} doesn't take SQL.`)
  const provider = await providerFor(connection)
  const session = await sqlSession(type, provider)
  try {
    await readOnly(type, session)
    await checkLayout(type, provider, session)
    return await session.query<unknown>(new QuerySpecification<unknown>().withStatement({ text, language: 'SQL' }))
  } catch (e) {
    throw sqlRefused(e, type, provider.graphName ?? 'drivine')
  } finally {
    await session.rollbackTransaction().catch(() => undefined)
    await session.release().catch(() => undefined)
  }
}

/** Drivine's SQL stores' providers: a connection that makes nothing in the graph, which `connect()` would. */
interface Unmade { connectUnjudged?: () => Promise<DrivineConnection> }

/**
 * A session of the provider's that makes nothing, on Postgres and Oracle, or one to the SQLite file, opened to write only
 * where the statement `writes` (see sqliteSession). Drivine's `connect()` makes the graph's tables and may give an empty
 * graph another layout, which the studio never does, even on a connection that allows writes.
 */
async function sqlSession(type: SqlStore, provider: ConnectionProvider, writes = false): Promise<DrivineConnection> {
  if (type === 'SQLITE') return sqliteSession(provider, writes)
  const from = provider as ConnectionProvider & Unmade
  if (!from.connectUnjudged) throw new StatementError('This version of Drivine has no connection that makes nothing.')
  return from.connectUnjudged()
}

/**
 * Refuses a graph kept in a store layout other than the one this Drivine reads, as Drivine's `connect()` would: its
 * values would be read wrongly. It only asks; what `connect()` would make or drop, the studio leaves. A graph that has
 * no tables is left to the statement to find missing. Asked until the answer is that it is current, and again where a
 * SQLite file is not the one that was asked, as a backup put in its place.
 */
const current = new WeakMap<ConnectionProvider, string>()
const fileAsked = (provider: ConnectionProvider): string => {
  const { dev, ino, birthtimeMs } = statSync((provider as SqliteConnectionProvider).path)
  return `${dev}:${ino}:${birthtimeMs}`
}
async function checkLayout(type: SqlStore, provider: ConnectionProvider, session: DrivineConnection): Promise<void> {
  const asked = type === 'SQLITE' ? fileAsked(provider) : ''
  if (current.get(provider) === asked) return
  const graph = provider.graphName ?? 'drivine'
  const tables = type === 'POSTGRES' ? new PostgresGraph(graph) : type === 'SQLITE' ? new SqliteGraph(graph) : new OracleGraph(graph)
  const ask = async (text: string) => (await session.query<unknown>(new QuerySpecification<unknown>().withStatement({ text, language: 'SQL' })))
  const made = (await ask(tables.tablesMade))[0]
  if (Number(typeof made === 'object' && made !== null ? Object.values(made)[0] : made) === 0) return
  const refused = await layoutRefused(type, graph, ask)
  if (refused !== undefined) throw new StatementError(refused)
  current.set(provider, asked)
}

/**
 * Makes what runs next on the session read-only. On Postgres and Oracle, a transaction made read-only before anything
 * else runs in it, which the caller rolls back. On SQLite the file is opened read-only, which SQLite holds to whatever
 * the statement does; a transaction there would take the file's write lock as it began (`BEGIN IMMEDIATE`), and so
 * hold up the application writing to it, for a read.
 */
async function readOnly(type: SqlStore, session: DrivineConnection): Promise<void> {
  if (type === 'SQLITE') return
  await session.startTransaction()
  await session.query(new QuerySpecification().withStatement({ text: 'SET TRANSACTION READ ONLY', language: 'SQL' }))
}

/**
 * A connection to the SQLite file, opened by the studio rather than Drivine's provider. Drivine makes the file where
 * it is not there, and the graph's tables on its first connection, and the studio makes neither, even on a connection
 * that allows writes: so a path with no file is refused, and a file without the graph's node table is said not to hold
 * the graph, before anything is opened that could write. That is asked of the file opened read-only, and a statement
 * that only reads runs there too: SQLite refuses it any write. One that `writes` gets the file opened as Drivine's
 * provider opens it, with foreign keys enforced, so a node's relationships go with it, and with Drivine's functions,
 * which its statements call, registered on either.
 */
async function sqliteSession(provider: ConnectionProvider, writes: boolean): Promise<DrivineConnection> {
  const path = sqliteFile(provider)
  const graph = provider.graphName ?? 'drivine'
  // Loaded only here, as Drivine loads it, so a studio that reads no SQLite file never loads it, nor is warned of it.
  const { DatabaseSync } = await import('node:sqlite')
  let db = new DatabaseSync(path, { readOnly: true })
  try {
    const nodes = `${graph}_node`
    const there = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND lower(name) = lower(?)").get(nodes)
    if (!there) {
      throw new NoGraphError(`SQLite has no graph ${graph} in ${path}: the table ${nodes} is not there. The studio never makes it.`)
    }
    if (writes) {
      db.close()
      db = new DatabaseSync(toWrite(path))
      db.exec('PRAGMA foreign_keys = ON')
    }
    // Drivine's connection waits for a locked file itself, by trying again, so that the process is not held up.
    db.exec('PRAGMA busy_timeout = 0')
    // node:sqlite's own types are stricter than Drivine's account of them, of a function's result.
    SqliteFunctions.register(db as never)
  } catch (e) {
    if (db.isOpen) db.close()
    throw sqlRefused(e, 'SQLITE', graph, writes)
  }
  return new SqliteConnection(db as never, new PostgresResultMapper(), DEFAULT_BUSY_TIMEOUT_MILLIS, it => it.close(), graph)
}

/**
 * The file's path as SQLite opens it to write without making it: SQLite makes a file it is asked to open that is not
 * there, unless told `mode=rw`, and the file checked a moment before may have been moved or removed since.
 */
export const toWrite = (path: string): URL => {
  const url = pathToFileURL(path)
  url.searchParams.set('mode', 'rw')
  return url
}

/**
 * The path of the SQLite provider's file, refused where there is no file there: Drivine would make one, and the
 * studio never does.
 */
export function sqliteFile(provider: ConnectionProvider): string {
  const { path } = provider as SqliteConnectionProvider
  let file: boolean
  try {
    file = statSync(path).isFile()
  } catch {
    throw new ConnectionError(`There is no SQLite file at ${path}. The studio reads a file an application using Drivine made, and never makes one.`)
  }
  if (!file) throw new ConnectionError(`${path} is not a file. Give the path of the SQLite file the graph is kept in.`)
  return path
}

/**
 * A write whose database didn't say it was done, which a person told it failed would run again. An error of its own,
 * with no code of the database's: those are read as the statement being turned down.
 */
const mayBeCommitted = (type: Connection['type'], e: unknown): Error => new Error(
  `${DATABASE_NAMES[type]} didn't answer that the statement was ${type === 'FALKORDB' ? 'run, and what it writes may be written' : 'committed, and it may have been committed'}: look before running it again. (${e instanceof Error ? e.message : String(e)})`,
  { cause: e },
)

/** Oracle's errors of a value the statement could not take: ORA-01476, ORA-01722, and the regular expression's. */
const ORACLE_DATA_ERRORS = [1476, 1722, 12722, 12725, 12726, 12727, 12728, 12729, 12730, 12731, 12732, 12733]

/**
 * What Postgres, Oracle or SQLite said, as a StatementError where it is the person's to fix: a refusal to write, a
 * graph whose tables are not there, or a value the statement could not take. Anything else is as it came. Where the
 * statement `writes`, a refusal to write is the database's, as a standby's or a read-only user's is, so it is not said
 * to be the studio's.
 */
function sqlRefused(e: unknown, type: SqlStore, graph: string, writes = false): unknown {
  if (e instanceof StatementError || !(e instanceof Error)) return e
  const code = String((e as { code?: unknown }).code ?? '')
  const oracle = (e as { errorNum?: unknown }).errorNum
  // SQLite's own result code, which node:sqlite gives with its ERR_SQLITE_ERROR.
  const sqlite = type === 'SQLITE' ? (e as { errcode?: unknown }).errcode : undefined
  // Postgres's read_only_sql_transaction; Oracle's ORA-01456, a write in a READ ONLY transaction; SQLite's
  // SQLITE_READONLY, a write to a file opened read-only.
  if (code === '25006' || oracle === 1456 || sqlite === 8) return new StatementError(writes ? e.message : `${READS_ONLY} ${e.message}`)
  // Postgres's undefined_table; Oracle's ORA-00942, a table or view that does not exist, in an ORA-06550 where the block
  // a write is could not be compiled for it; SQLite's, said in words alone.
  if (code === '42P01' || oracle === 942 || (oracle === 6550 && /\bORA-00942\b/.test(e.message)) || (sqlite === 1 && /^no such table/.test(e.message))) {
    return new NoGraphError(`${DATABASE_NAMES[type]} has no graph ${graph} here: the tables ${graph}_node and ${graph}_edge are not there. (${e.message})`)
  }
  // Postgres's data exceptions: a value the statement could not take, as a regular expression that is not one.
  if (type === 'POSTGRES' && code.startsWith('22')) return new StatementError(e.message)
  // Oracle's, as it numbers them: a division by zero, a text that is not a number, a regular expression that is not one.
  if (typeof oracle === 'number' && ORACLE_DATA_ERRORS.includes(oracle)) return new StatementError(e.message)
  // SQLite's SQLITE_NOTADB: the file is something else.
  if (sqlite === 26) return new StatementError(`That file is not a SQLite database. (${e.message})`)
  // What one of Drivine's functions on SQLite threw for a value it could not take, as a regular expression that is
  // not one: node:sqlite gives it as it was thrown, with no code of SQLite's.
  if (type === 'SQLITE' && code !== 'ERR_SQLITE_ERROR') return new StatementError(e.message)
  return e
}

/**
 * Neo4j, Memgraph and Neptune: a session of the provider's own driver, rather than one of Drivine's connections,
 * which opens it to write and gives nodes back as their properties alone. Where the statement may write, a write
 * session, whose transaction is committed, and what the database counts it changed.
 */
async function bolt<T>(
  type: Connection['type'],
  provider: ConnectionProvider,
  statement: string,
  parameters: Record<string, unknown>,
  limit: number,
  read: (value: unknown) => T,
  writes: boolean,
): Promise<Rows<T>> {
  const { driver, database } = provider as unknown as { driver?: Driver; database?: string }
  if (!driver) throw new StatementError('This version of Drivine keeps its Bolt driver where the studio cannot find it.')
  const mode = writes ? neo4j.session.WRITE : neo4j.session.READ
  const session = driver.session({ defaultAccessMode: mode, ...(database ? { database } : {}) })
  const transaction = session.beginTransaction()
  let committed = false
  try {
    const result = transaction.run(statement, boltParameters(parameters))
    const columns = [...(await result.keys())]
    const rows: T[][] = []
    let truncated = false
    for await (const record of result) {
      if (rows.length === limit) {
        truncated = true
        break
      }
      rows.push(columns.map((_, i) => read(record.get(i))))
    }
    if (!writes) return { columns, rows, truncated }
    // The statement runs to its end, past the rows not read, before it is committed.
    const { counters } = await result.summary()
    // Not only where the connection is lost: Memgraph answers with an error where it has committed, and a replica has not.
    await transaction.commit().catch((e: unknown) => { throw refusedCommit(e) ? e : mayBeCommitted(type, e) })
    committed = true
    const updates = counters.updates() as Partial<Record<Change, number>>
    const counts = Object.fromEntries(CHANGES.map(change => [change, Number(updates[change] ?? 0)]))
    return { columns, rows, truncated, written: { counts } }
  } finally {
    if (!committed) await transaction.rollback().catch(() => undefined)
    await session.close().catch(() => undefined)
  }
}

/**
 * A commit the database turned down for a constraint, which it has not done: Neo4j checks that a property is there, and
 * Memgraph every constraint, only as it commits. Memgraph has one code for every error, so its own is known by its words.
 */
const refusedCommit = (e: unknown): boolean => {
  const { code, message } = e as { code?: unknown; message?: unknown }
  return code === 'Neo.ClientError.Schema.ConstraintValidationFailed'
    || (code === 'Memgraph.ClientError.MemgraphError.MemgraphError' && /^Unable to commit due to .*constraint violation/.test(String(message)))
}

/**
 * Parameters as Bolt takes them. JSON has one kind of number, and the driver sends every JavaScript number as a float,
 * which an integer property never equals: so a whole number goes as an integer. A value of the driver's own, a
 * temporal one, say, goes as it is.
 */
export function boltParameters(value: unknown): any {
  if (typeof value === 'number' && Number.isInteger(value)) return neo4j.int(value)
  if (Array.isArray(value)) return value.map(boltParameters)
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, boltParameters(v)]))
  }
  return value
}

type FalkorQuery = (query: string, options?: { params?: Record<string, unknown> }) => Promise<FalkorReply>
interface FalkorReply {
  data?: Record<string, unknown>[]
  /** What FalkorDB says of the query, each a line: `Nodes created: 1`, and its time. */
  metadata?: string[]
}
interface FalkorGraph {
  query: FalkorQuery
  roQuery: FalkorQuery
}

/** FalkorDB's names for what a query changed, in the lines it says them in. It leaves out what is none. */
const FALKOR_CHANGES: Record<string, Change> = {
  'Nodes created': 'nodesCreated',
  'Nodes deleted': 'nodesDeleted',
  'Relationships created': 'relationshipsCreated',
  'Relationships deleted': 'relationshipsDeleted',
  'Properties set': 'propertiesSet',
  'Labels added': 'labelsAdded',
  'Labels removed': 'labelsRemoved',
}

/** What FalkorDB's lines of a query say it changed. */
export function falkorCounts(metadata: readonly string[]): Partial<Record<Change, number>> {
  const counts: Partial<Record<Change, number>> = {}
  for (const line of metadata) {
    const [, name, count] = /^([^:]+):\s*(\d+)/.exec(line) ?? []
    const change = name ? FALKOR_CHANGES[name.trim()] : undefined
    if (change) counts[change] = Number(count)
  }
  return counts
}

/** The connected client Drivine's FalkorDB provider keeps, which it gives no listener. */
interface FalkorProvider { client?: Promise<{ listenerCount: (event: 'error') => number; on: (event: 'error', listener: () => void) => unknown }> }

/**
 * Whether FalkorDB has answered the query being run. Its client may then ask for the labels' names, and gives an error
 * answered to that as it gives one to the query: only what the Redis client says of each reply tells them apart.
 */
const falkorAnswer = new AsyncLocalStorage<{ given: boolean }>()
subscribe('node-redis:command:reply', said => {
  const answer = falkorAnswer.getStore()
  if (answer && (said as { args?: readonly unknown[] }).args?.[0] === 'GRAPH.QUERY') answer.given = true
})

/**
 * FalkorDB: its client's read-only query, which keeps the nodes it gives back, or, where the statement may write, its
 * query that may, and what FalkorDB says it changed. FalkorDB has no transactions: what a write does, it has done.
 * The client writes the parameters into the statement as text, so they go as Drivine prepares them, which refuses a
 * name that would change the statement.
 */
async function falkor<T>(
  provider: ConnectionProvider,
  statement: string,
  parameters: Record<string, unknown>,
  limit: number,
  read: (value: unknown) => T,
  writes: boolean,
): Promise<Rows<T>> {
  let params: Record<string, unknown>
  try {
    params = new FalkorDbParameterCoercer().coerce(parameters)
  } catch (e) {
    throw new StatementError(e instanceof Error ? e.message : String(e))
  }
  const session = await provider.connect()
  try {
    // A lost connection is the client's 'error' event, which with no listener is thrown before the client fails the
    // queries waiting on it: they would never end.
    const client = await (provider as FalkorProvider).client
    if (client?.listenerCount('error') === 0) client.on('error', () => undefined)
    const graph = (session as unknown as { graph: FalkorGraph }).graph
    const options = Object.keys(params).length ? { params } : undefined
    const answer = { given: false }
    const unread = (e: unknown) => new Error(
      `FalkorDB ran the statement, and what it writes is written, but what it returned can't be read: don't run it again. (${e instanceof Error ? e.message : String(e)})`,
      { cause: e },
    )
    const reply = await falkorAnswer.run(answer, () => (writes ? graph.query(statement, options) : graph.roQuery(statement, options))).catch((e: unknown) => {
      if (answer.given) throw unread(e)
      const said = refused(e, provider.graphName)
      // What FalkorDB turned down, it has not done. Anything else may be its reply lost, as is Redis's UNBLOCKED: it
      // stopped waiting for the query, as its server became a replica, and the query may have run.
      throw writes && (!(said instanceof StatementError) || /^UNBLOCKED\b/.test(said.message)) ? mayBeCommitted('FALKORDB', e) : said
    })
    const data = reply.data ?? []
    const columns = data.length ? Object.keys(data[0]!) : []
    let rows: T[][]
    try {
      rows = data.slice(0, limit).map(row => columns.map(column => read(row[column])))
    } catch (e) {
      // FalkorDB has no transaction to roll back: what the statement writes is there.
      throw writes ? unread(e) : e
    }
    const got = { columns, rows, truncated: data.length > limit }
    return writes ? { ...got, written: { counts: falkorCounts(reply.metadata ?? []) } } : got
  } finally {
    await session.release().catch(() => undefined)
  }
}

/**
 * What FalkorDB said, as a StatementError when it turned the statement down: a refusal to write, a statement it
 * could not read, or a graph that is not there, which FalkorDB calls an empty key. Its client gives each as an
 * ErrorReply, which the studio does not import, so it is known by its class's name. Anything else is as it came.
 */
function refused(e: unknown, graphName: string | undefined): unknown {
  let reply = false
  for (let p = e instanceof Error ? Object.getPrototypeOf(e) : null; p && !reply; p = Object.getPrototypeOf(p)) {
    reply = p.constructor?.name === 'ErrorReply'
  }
  if (!reply) return e
  const { message } = e as Error
  if (/only on read-only queries/.test(message)) return new StatementError(`${READS_ONLY} ${message}`)
  if (/empty key/.test(message)) return new NoGraphError(`FalkorDB has no graph ${graphName ?? ''}, or nothing in it yet.`)
  return new StatementError(message)
}

/**
 * Connects and runs the smallest read there is, to say whether the connection works. On Postgres, Oracle and SQLite,
 * one that reads the graph's nodes, so a graph whose tables are not there is said not to be.
 */
export async function check(connection: Connection): Promise<{ milliseconds: number }> {
  const statement = SQL_STORES.includes(connection.type) ? 'MATCH (n) RETURN 1 AS one LIMIT 1' : 'RETURN 1 AS one'
  const result = await run(connection, statement, {}, 1)
  return { milliseconds: result.milliseconds }
}

/** How many relationships connecting a result's nodes are drawn at most, as Neo4j Browser caps its own. */
export const CONNECT_UP_TO = 1000

/**
 * The relationships among a result's nodes, as Neo4j Browser draws them beside what a query gave back ("Connect result
 * nodes"): one more read, never a write. Each store knows its nodes by its own id: Neo4j by elementId, the others by
 * id(), as a number but on Neptune.
 */
export function connecting(type: Connection['type'], ids: readonly string[]): { statement: string; parameters: Record<string, unknown> } {
  const byElement = type === 'NEO4J'
  const numeric = !byElement && type !== 'NEPTUNE'
  const of = (v: string) => (byElement ? `elementId(${v})` : `id(${v})`)
  const given = numeric ? ids.map(Number).filter(Number.isFinite) : [...ids]
  return {
    statement: `MATCH (a)-[r]->(b) WHERE ${of('a')} IN $ids AND ${of('b')} IN $ids RETURN r`,
    parameters: { ids: given },
  }
}

export async function connect(connection: Connection, ids: readonly string[]): Promise<{ relationships: CypherResult['graph']['relationships']; truncated: boolean }> {
  if (ids.length < 2) return { relationships: [], truncated: false }
  const { statement, parameters } = connecting(connection.type, ids)
  const result = await run(connection, statement, parameters, CONNECT_UP_TO)
  return { relationships: result.graph.relationships, truncated: result.truncated }
}
