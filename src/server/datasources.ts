import {
  DatabaseRegistry, DatabaseType, ddlWillNotMake, DEFAULT_BUSY_TIMEOUT_MILLIS, FalkorDbParameterCoercer,
  OracleConnection, OracleGraph, PostgresConnection, PostgresGraph, SqliteGraph, PostgresResultMapper, QuerySpecification, SqliteConnection, SqliteFunctions,
} from '@liberation-data/drivine'
import type { Connection as DrivineConnection, ConnectionProvider, SqliteConnectionProvider } from '@liberation-data/drivine'
import neo4j from 'neo4j-driver'
import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import { statSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type { Driver } from 'neo4j-driver'
import { CHANGES, DATABASE_NAMES, DEFAULT_LIMIT, READS_ONLY, RUNS_CYPHER, SQL_STORES as COMPILED_TO_SQL } from '../studio/database'
import type { Change, CypherResult } from '../studio/database'
import { ConnectionError, sqlitePath } from './connections'
import { runsHosted } from './hosted'
import type { Connection } from './connections'
import { layoutRefused } from './sqlCypher'
import { inUse, inUseRefusal, readFrom } from './sqliteSnapshot'
import { mayBeCommitted, NoGraphError, runSqlCypher, StatementError } from './sqlRun'
import type { Rows, SqlHost, SqlSession, SqlStore, Written } from './sqlRun'
import { Cells } from './values'

/**
 * Drivine's connection provider for each of the studio's connections, built when first used. A connection that has
 * changed since gets a new one, and the old one is closed. Each is registered under its own name in Drivine's
 * registry, since a name, once there, keeps the provider it was first given.
 */
// On globalThis, since Next may give each route its own copy of this module, and the route that removes a connection
// must close the provider the route that ran Cypher on it built.
const shared = globalThis as typeof globalThis & {
  drivineStudioProviders?: ProviderCache
}
interface ProviderCache {
  providers: Map<string, { settings: string; provider: ConnectionProvider }>
  built: number
  madeInDocker?: WeakMap<ConnectionProvider, Connection>
  ensured?: WeakMap<ConnectionProvider, Promise<void>>
}
const cache: ProviderCache = (shared.drivineStudioProviders ??= { providers: new Map(), built: 0 })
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
  if (connection.protocol) builder.protocol(connection.protocol)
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
  if (connection.madeInDocker && (connection.type === 'POSTGRES' || connection.type === 'ORACLE')) madeInDocker.set(provider, connection)
  return provider
}

/**
 * The providers of databases New in Docker made: scratch ones the studio runs itself, where it makes the empty Drivine
 * graph a connection needs, with Drivine's own `connect()`, once each, before the first session, and only while the
 * studio's own container is running on its port (see runsInOwnContainer). Never a database the person points the studio
 * at: there, a graph that isn't there is said so (NoGraphError), and left to an application, or to the person asking
 * for it (makeGraph). Drivine's `connect()` gives an empty graph kept in an earlier layout, as a container made before
 * may hold, the current one, and refuses one that holds anything, as a statement would.
 */
// Shared with the providers: the route that runs a statement may not be the one that built its provider.
const madeInDocker = (cache.madeInDocker ??= new WeakMap())

/**
 * What to do where a database has no graph, as one the person points the studio at may not. New in Docker only where
 * it is offered: hosted, the studio runs no containers (#267).
 */
export const noGraphNext = (hosted: boolean = runsHosted()): string =>
  'The studio never makes a graph in a database you point it at unless you ask it to: an application using Drivine makes it when it first connects, or, on a connection of your own, not the one from the environment, Create the Graph, offered in Connections where its test says the graph is not there, makes it as that would.' +
  (hosted ? '' : ' For a database to try things in, use New in Docker…, which makes its graph.')
const ensured = (cache.ensured ??= new WeakMap())
/**
 * Waits until a read-only transaction can read the graph just made. Oracle refuses one (ORA-01466) a table made moments
 * before it began, for a few seconds: the first statement after New in Docker would fail for it. Elsewhere at once.
 */
async function readable(provider: ConnectionProvider, oracle = madeInDocker.get(provider)?.type === 'ORACLE', deadline = Date.now() + 15_000): Promise<void> {
  if (!oracle) return
  const graph = provider.graphName ?? 'drivine'
  for (;;) {
    const session = await (provider as ConnectionProvider & Unmade).connectUnjudged!()
    try {
      await readOnly('ORACLE', session)
      await session.query(new QuerySpecification().withStatement({ text: `SELECT COUNT(*) FROM ${graph}_node`, language: 'SQL' }))
      return
    } catch (e) {
      if ((e as { errorNum?: unknown }).errorNum !== 1466 || Date.now() > deadline) throw e
    } finally {
      await session.rollbackTransaction().catch(() => undefined)
      await session.release().catch(() => undefined)
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
}

function ensureMadeInDocker(provider: ConnectionProvider): Promise<void> {
  const connection = madeInDocker.get(provider)
  // Hosted, the studio runs no container (#267), so none of its own is looked for, and no graph made.
  if (!connection || runsHosted()) return Promise.resolve()
  let ensuring = ensured.get(provider)
  if (!ensuring) {
    const making = (async () => {
      // Loaded here: the Docker module reads this one's.
      const { runsInOwnContainer } = await import('./docker')
      if (!(await runsInOwnContainer(connection))) return false
      await (await provider.connect()).release()
      await readable(provider)
      return true
    })()
    // Asked again on the next session where nothing was made, as the container may not have been up yet.
    making.then(made => made || ensured.delete(provider), () => ensured.delete(provider))
    ensuring = making.then(() => undefined)
    ensured.set(provider, ensuring)
  }
  return ensuring
}

/**
 * Makes the connection's graph in the database it points at, as the person asked to (Create the Graph): with Drivine's
 * own first connection, which runs the graph's ensuring block, as an application's does, so the tables are those of the
 * store layout the Drivine libraries share. A graph there already is left as it is. It is a schema write,
 * apart from whether the connection allows writes, which is of the statements run on it. Where the user may not make
 * tables, or the database is only read (Drivine's `ddlWillNotMake`), Drivine's first connection may only warn, and not
 * try again: so the graph is looked for afterwards too, and where it wasn't made that is said, and the provider closed,
 * so that asking again, once the user may, tries again. Never a SQLite file that isn't there: Drivine would make one;
 * nor one another application has open, as Drivine's first connection would join its -shm (#251).
 */
export async function makeGraph(connection: Connection): Promise<{ graph: string }> {
  const type = connection.type as SqlStore
  if (!SQL_STORES.includes(type)) throw new StatementError(`The studio makes a graph only in Postgres, Oracle or SQLite, not ${DATABASE_NAMES[connection.type]}.`)
  // The environment's that only reads (hosted, the world's graph) is never written, its schema neither.
  if (connection.readOnly) throw new StatementError(`${connection.name} only reads: the studio makes no graph in its database.`)
  // Nor the environment's where DATABASE_READ_ONLY is false (hosted, a launch's readOnly false): it never writes.
  if (connection.source === 'environment') throw new StatementError(`${connection.name} is the environment's: the studio makes no graph in its database.`)
  // A write of the studio's own: suspend() neither closes its provider meanwhile nor says the studio may be stopped.
  return aloft(connection.id, true, async () => {
    const provider = await providerFor(connection)
    const graph = provider.graphName ?? 'drivine'
    if (type === 'SQLITE') sqliteFile(provider)
    // A graph there already is left as it is: Drivine's first connection may bring its tables up to date, which the
    // studio never does.
    if (await graphThere(type, provider)) return { graph }
    if (type === 'SQLITE') {
      // Never in a file another application has open (#251): Drivine's first connection writes, in WAL mode.
      const refused = await inUseRefusal(sqliteFile(provider), 'make a graph in')
      if (refused) throw new StatementError(refused)
    }
    const refusal = async (why?: unknown) => {
      await forget(connection.id)
      return new StatementError(
        `${DATABASE_NAMES[type]} did not make the graph ${graph}: the user may not make tables in this database, or the database may only be read. ` +
          `Ask for a user that may, or have an application using Drivine make it, then try again.${why instanceof Error ? ` (${why.message})` : ''}`,
      )
    }
    try {
      await (await provider.connect()).release()
    } catch (e) {
      // Where Drivine says so rather than only warning, as SQLite's provider does for a file it may only read.
      if (ddlWillNotMake(e)) throw await refusal(e)
      throw e
    }
    // Drivine's provider keeps the file open, in WAL mode, so its -wal and -shm stay beside it, and the studio would take
    // its own connection for another application's and refuse its next write (#251). Closed now: the studio opens the
    // file itself for each statement.
    if (type === 'SQLITE') await forget(connection.id)
    if (!(await graphThere(type, provider))) throw await refusal()
    await readable(provider, type === 'ORACLE')
    return { graph }
  })
}

/** Whether the provider's graph has its tables, asked with a session that makes nothing. */
async function graphThere(type: SqlStore, provider: ConnectionProvider): Promise<boolean> {
  const graph = provider.graphName ?? 'drivine'
  let session: DrivineConnection | undefined
  try {
    session = await sqlSession(type, provider)
    if (type !== 'SQLITE') await session.query(new QuerySpecification().withStatement({ text: `SELECT 1 FROM ${graph}_node WHERE 1 = 0`, language: 'SQL' }))
    return true
  } catch (e) {
    if (e instanceof NoGraphError || sqlRefused(e, type, graph) instanceof NoGraphError) return false
    throw e
  } finally {
    await session?.release().catch(() => undefined)
  }
}

/** Closes the provider of a connection that was removed. */
export async function forget(id: string): Promise<void> {
  const known = providers.get(id)
  providers.delete(id)
  await known?.provider.end().catch(() => undefined)
}

/**
 * A statement, or a write of the studio's own, under way on a connection: what suspend() needs to know of it. Its
 * cancels cancel what each session it opened of Drivine's SQL stores is running, for a read to be cancelled by.
 */
export interface Flight {
  readonly connection: string
  readonly writes: boolean
  readonly cancels: Set<() => Promise<void>>
  /** Set as suspend() cancels a read: nothing more of it is sent, whether or not its statement had been yet. */
  cancelled: boolean
  /** Settles as it ends, however it does. */
  readonly ended: Promise<void>
}

/** Why a read ends as the studio is suspended. */
export const SUSPENDED = 'The studio was suspended while the statement ran, so it was cancelled. Run it again.'

/**
 * A session of the flight's, which sends nothing once the flight is cancelled: a read cancelled before its statement
 * was sent, as while its connection was still being opened, would otherwise run on after suspend() has answered.
 *
 * Its cancel is the flight's only until it is released: a Postgres session released to the pool may be taken by a
 * write, which a cancel by its backend's process id would then stop. Released once cancelled, it is closed rather than
 * pooled, so that a cancel already asked for can't land on whatever takes its backend next.
 */
export function guarded(session: DrivineConnection, provider: ConnectionProvider, flight: Flight): DrivineConnection {
  const cancelling = () => cancel(session, provider)
  flight.cancels.add(cancelling)
  return new Proxy(session, {
    get(target, name) {
      const value = Reflect.get(target, name, target) as unknown
      if (typeof value !== 'function') return value
      if (name === 'release') {
        return (err?: Error) => {
          flight.cancels.delete(cancelling)
          // Drivine's Oracle session goes back to the pool even where released with an error, and a break sent to it
          // as it went idle lands on the next call made on it: dropped from the pool instead, which rolls it back.
          if (flight.cancelled && target instanceof OracleConnection) return target.connection.close({ drop: true })
          return value.call(target, err ?? (flight.cancelled ? new StatementError(SUSPENDED) : undefined))
        }
      }
      if (name !== 'query') return value.bind(target)
      return (...args: unknown[]) => {
        if (flight.cancelled) return Promise.reject(new StatementError(SUSPENDED))
        return value.apply(target, args)
      }
    },
  })
}

// On globalThis, as the providers are: the route that suspends must see what every other route has under way.
const flying = globalThis as typeof globalThis & { drivineStudioFlights?: { flights: Set<Flight>; landed: Set<() => void> } }
const inFlight = (flying.drivineStudioFlights ??= { flights: new Set(), landed: new Set() })

/** Runs `work` as a flight on the connection, so that suspend() knows of it until it ends. */
async function aloft<T>(connection: string, writes: boolean, work: (flight: Flight) => Promise<T>): Promise<T> {
  let end!: () => void
  const flight: Flight = { connection, writes, cancels: new Set(), cancelled: false, ended: new Promise(resolve => (end = resolve)) }
  inFlight.flights.add(flight)
  try {
    return await work(flight)
  } catch (e) {
    // However it ended, a read suspend() cancelled was cancelled: its connection closed, or the database stopped it.
    throw flight.cancelled ? new StatementError(SUSPENDED, { cause: e }) : e
  } finally {
    inFlight.flights.delete(flight)
    end()
    for (const landed of inFlight.landed) landed()
  }
}

/** How long suspend() waits for the providers to close before it answers. */
export const SUSPEND_GRACE_MS = 1000

/** What suspend() says: whether the host may stop the studio's server now. */
export interface Suspended {
  /** False while a write is under way, which only its end can tell the outcome of. */
  readonly stoppable: boolean
}

/**
 * Lets go of the databases as the host suspends the studio, so that it holds no connection while out of sight, and the
 * host may stop it. Each read under way is cancelled: through Oracle's `break()`, since closing its pool waits for a
 * statement under way, for minutes where it is a long query; on Postgres by asking the server to cancel it. A read
 * on Bolt or FalkorDB ends as its provider is closed. A write is never cancelled: one cancelled as it commits leaves
 * no way to say whether it did, so its connection is left open and `stoppable` is false until it ends, when suspend()
 * is to be asked again (`untilWritten`). Every other provider is closed, without waiting more than the grace for it:
 * an Oracle sleep, say, takes no cancel and closes in the background. A connection used again is opened again, as
 * at first.
 */
export async function suspend({ untilWritten = false, grace = SUSPEND_GRACE_MS } = {}): Promise<Suspended> {
  if (untilWritten) await written()
  const reads = [...inFlight.flights].filter(f => !f.writes)
  for (const read of reads) read.cancelled = true
  const deadline = Date.now() + grace
  const until = (work: Promise<unknown>) =>
    Promise.race([work, new Promise(resolve => setTimeout(resolve, Math.max(0, deadline - Date.now())).unref())])
  // The cancels first, and the reads let end, before the closes: Oracle's pool, closed before the database has
  // answered a cancel, waits for the statement all the same.
  await until(Promise.all(reads.flatMap(f => [...f.cancels].map(it => it()))))
  await until(Promise.all(reads.map(f => f.ended)))
  // The writes as they are now, not as they were when asked: one may have begun while the reads were cancelled.
  const writes = new Set([...inFlight.flights].filter(f => f.writes).map(f => f.connection))
  const ends = [...providers.entries()].filter(([id]) => !writes.has(id)).map(([id, known]) => {
    providers.delete(id)
    return known.provider.end().catch(() => undefined)
  })
  await until(Promise.all(ends))
  return { stoppable: ![...inFlight.flights].some(f => f.writes) }
}

/** Resolves once no write is under way. */
function written(): Promise<void> {
  return new Promise(resolve => {
    const check = () => {
      if ([...inFlight.flights].some(f => f.writes)) return
      inFlight.landed.delete(check)
      resolve()
    }
    inFlight.landed.add(check)
    check()
  })
}

/** Cancels what a read's session is running, where its store can be asked to; never throws. */
async function cancel(session: DrivineConnection, provider: ConnectionProvider): Promise<void> {
  try {
    if (session instanceof OracleConnection) {
      await session.connection.break()
    } else if (session instanceof PostgresConnection) {
      // Postgres cancels a statement only when asked over another connection: one of the pool's, for the moment it takes.
      const asking = await sqlSession('POSTGRES', provider)
      try {
        await asking.query(new QuerySpecification().withStatement({
          text: 'SELECT pg_cancel_backend($1)', language: 'SQL',
        }).bind([(session.client as unknown as { processID: number }).processID]))
      } finally {
        await asking.release().catch(() => undefined)
      }
    }
  } catch {
    // What can't be cancelled ends as its provider closes, or as the host stops the server.
  }
}

export { NoGraphError, StatementError }
export type { Rows, SqlStore, Written }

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

/** The stores Drivine compiles Cypher to SQL on, as database.ts lists them, here for any type's `includes`. */
export const SQL_STORES: readonly string[] = COMPILED_TO_SQL

/** Refuses a connection the studio cannot run Cypher on, before anything is written for it. */
export function runsCypher(connection: Connection): void {
  if (RUNS_CYPHER.includes(connection.type)) return
  // The environment's DATABASE_TYPE is taken as it is, so it may name no type at all.
  throw new StatementError(
    `The studio does not know the database type ${connection.type}.`,
  )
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
  return aloft(connection.id, writes, async flight => {
    if (connection.type === 'POSTGRES' || connection.type === 'ORACLE' || connection.type === 'SQLITE') {
      return runSqlCypher(sqlHost(connection.type, await providerFor(connection), flight), statement, parameters, limit, read, writes)
    }
    const provider = await providerFor(connection)
    return connection.type === 'FALKORDB'
      ? falkor(provider, statement, parameters, limit, read, writes)
      : bolt(connection.type, provider, statement, parameters, limit, read, writes)
  })
}

/** A connection's store, for Cypher to be run on (see sqlRun.ts). */
function sqlHost(type: SqlStore, provider: ConnectionProvider, flight: Flight): SqlHost {
  // The graph Drivine's provider reads where the connection names none.
  const graph = provider.graphName ?? 'drivine'
  return {
    type,
    graph,
    get edges() {
      return graphOf(type, graph).edges
    },
    session: async writes => {
      return guarded(await sqlSession(type, provider, writes), provider, flight)
    },
    readOnly: session => readOnly(type, session),
    check: session => checkLayout(type, provider, session),
    refused: (e, writes) => sqlRefused(e, type, graph, writes),
  }
}

const graphOf = (type: SqlStore, graph: string) =>
  type === 'POSTGRES' ? new PostgresGraph(graph) : type === 'SQLITE' ? new SqliteGraph(graph) : new OracleGraph(graph)

/**
 * Postgres, Oracle and SQLite: SQL of the studio's own, not Cypher, run as `sqlRead` runs a statement, read-only
 * (see readOnly) and rolled back all the same. For reading what a graph's tables hold, as the editor's completion does
 * (see schema). Each row as Drivine's result mapper gives it back.
 */
export async function readSql(connection: Connection, text: string): Promise<unknown[]> {
  const type = connection.type
  if (type !== 'POSTGRES' && type !== 'ORACLE' && type !== 'SQLITE') throw new StatementError(`${DATABASE_NAMES[type] ?? type} doesn't take SQL.`)
  return aloft(connection.id, false, async flight => {
    const provider = await providerFor(connection)
    const session = guarded(await sqlSession(type, provider), provider, flight)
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
  })
}

/** Drivine's SQL stores' providers: a connection that makes nothing in the graph, which `connect()` would. */
interface Unmade { connectUnjudged?: () => Promise<DrivineConnection> }

/**
 * A session of the provider's that makes nothing, on Postgres and Oracle, or one to the SQLite file, opened to write only
 * where the statement `writes` (see sqliteSession). Drivine's `connect()` makes the graph's tables and may give an empty
 * graph another layout, which the studio never does, even on a connection that allows writes, but once, first, in a
 * database New in Docker made (see ensureMadeInDocker).
 */
async function sqlSession(type: SqlStore, provider: ConnectionProvider, writes = false): Promise<DrivineConnection> {
  if (type === 'SQLITE') return sqliteSession(provider, writes)
  const from = provider as ConnectionProvider & Unmade
  if (!from.connectUnjudged) throw new StatementError('This version of Drivine has no connection that makes nothing.')
  await ensureMadeInDocker(provider)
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
async function checkLayout(type: SqlStore, provider: ConnectionProvider, session: SqlSession): Promise<void> {
  const asked = type === 'SQLITE' ? fileAsked(provider) : ''
  if (current.get(provider) === asked) return
  const graph = provider.graphName ?? 'drivine'
  const tables = graphOf(type, graph)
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
async function readOnly(type: SqlStore, session: SqlSession): Promise<void> {
  if (type === 'SQLITE') return
  await session.startTransaction()
  await session.query(new QuerySpecification().withStatement({ text: 'SET TRANSACTION READ ONLY', language: 'SQL' }))
}

/**
 * A connection to the SQLite file, opened by the studio rather than Drivine's provider. Drivine makes the file where
 * it is not there, and the graph's tables on its first connection, and the studio makes neither, even on a connection
 * that allows writes: so a path with no file is refused, and a file without the graph's node table is said not to hold
 * the graph, before anything is opened that could write. That is asked of the file opened read-only, and a statement
 * that only reads runs there too: SQLite refuses it any write. A database in WAL mode, which another application may
 * have open, is read from a copy instead, so that Studio never joins that application's -shm (see sqliteSnapshot). One
 * that `writes` is refused where another application has the file open, and otherwise gets the file opened as Drivine's
 * provider opens it, with foreign keys enforced, so a node's relationships go with it, and with Drivine's functions,
 * which its statements call, registered on either.
 */
async function sqliteSession(provider: ConnectionProvider, writes: boolean): Promise<DrivineConnection> {
  const path = sqliteFile(provider)
  const graph = provider.graphName ?? 'drivine'
  if (writes) {
    const refused = await inUseRefusal(path, 'write to')
    if (refused) throw new StatementError(refused)
  }
  // Loaded only here, as Drivine loads it, so a studio that reads no SQLite file never loads it, nor is warned of it.
  const { DatabaseSync } = await import('node:sqlite')
  // From the copy even where the statement writes: a read-only connection to a file in WAL mode leaves its -wal and -shm
  // beside it, which would then be taken for another application's, where the graph isn't there to write to.
  let db = new DatabaseSync((await readFrom(path)).path, { readOnly: true })
  try {
    const nodes = `${graph}_node`
    const there = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND lower(name) = lower(?)").get(nodes)
    if (!there) {
      throw new NoGraphError(`SQLite has no graph ${graph} in ${path}: the table ${nodes} is not there. ${noGraphNext()}`, true)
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
    return new NoGraphError(`${DATABASE_NAMES[type]} has no graph ${graph} here: the tables ${graph}_node and ${graph}_edge are not there. ${noGraphNext()} (${e.message})`, true)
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
 * one that reads the graph's nodes, so a graph whose tables are not there is said not to be. A SQLite file another
 * application has open is said to be (`inUse`), as Studio then reads a copy of it and writes nothing to it (#251).
 */
export async function check(connection: Connection): Promise<{ milliseconds: number; inUse?: true }> {
  const statement = SQL_STORES.includes(connection.type) ? 'MATCH (n) RETURN 1 AS one LIMIT 1' : 'RETURN 1 AS one'
  const result = await run(connection, statement, {}, 1)
  const open = connection.type === 'SQLITE' && (await inUse(sqliteFile(await providerFor(connection))))
  return open ? { milliseconds: result.milliseconds, inUse: true } : { milliseconds: result.milliseconds }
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
