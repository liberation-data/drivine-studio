import { QuerySpecification } from '@liberation-data/drivine'
import type { Connection as DrivineConnection } from '@liberation-data/drivine'
import { DATABASE_NAMES, READS_ONLY } from '../studio/database'
import type { CypherResult, DatabaseType } from '../studio/database'
import { columnsOf, CypherRefused, relationshipsIn, statementWrites, whole } from './sqlCypher'
import type { Column } from './sqlCypher'
import { StatementError } from './statementError'

/*
 * How the studio runs Cypher on a store Drivine compiles it to SQL on, whatever opens the store: the server's
 * connections (datasources.ts), or a page's own (the studio in the browser, #78). What may be sent, and that a write is
 * made once, is decided here for both, so nothing here is of Node's or of one store's client.
 */

// Of its own file, so that a page's window has it without Drivine.
export { StatementError }

/**
 * The graph the statement is for is not there yet: no tables on Postgres, Oracle or SQLite, nothing written on
 * FalkorDB.
 */
/**
 * A graph that isn't there. `makeable` where it is one of the SQL stores' graphs, which Drivine's own first connection
 * can make in that database, once the person asks the studio to (see makeGraph).
 */
export class NoGraphError extends StatementError {
  constructor(message: string, readonly makeable = false) {
    super(message)
  }
}

/** What a statement run where it may write changed: see CypherResult. */
export type Written = NonNullable<CypherResult['written']>

/** A store Drivine compiles Cypher to SQL on: see SQL_STORES. */
export type SqlStore = 'POSTGRES' | 'ORACLE' | 'SQLITE'

/** Rows as a statement gave them back, each value as `read` takes it. */
export interface Rows<T> {
  columns: string[]
  rows: T[][]
  /** More rows came back than the limit, and the rest were not read. */
  truncated: boolean
  /** Given only where the statement ran where it may write, and was committed: what it changed. */
  written?: Written
}

/** As much of one of Drivine's connections as a statement is run with. */
export type SqlSession = Pick<DrivineConnection, 'query' | 'startTransaction' | 'commitTransaction' | 'rollbackTransaction' | 'release'>

/** A store to run Cypher on: how its sessions are had, kept from writing, and what they say is understood. */
export interface SqlHost {
  readonly type: SqlStore
  /** The graph's name, which its tables are named by. */
  readonly graph: string
  /** The table of its relationships. */
  readonly edges: string
  /**
   * A session that makes nothing: where not `writes`, one the store itself refuses each write, once it is readOnly. No
   * other session, nor anything else, may share its transaction until it is released: each is rolled back when done,
   * which would undo another's write, or leave what it does next committed as it is sent. And on SQLite, where a commit
   * that fails is said to have failed, one in this process.
   */
  session(writes: boolean): Promise<SqlSession>
  /** Makes what runs next on the session read-only, where the session isn't already. */
  readOnly(session: SqlSession): Promise<void>
  /** Refuses a graph kept in a layout this Drivine doesn't read. It only asks. */
  check(session: SqlSession): Promise<void>
  /** What the store said, as a StatementError where it is the person's to fix. */
  refused(e: unknown, writes: boolean): unknown
}

/**
 * A write whose database didn't say it was done, which a person told it failed would run again. An error of its own,
 * with no code of the database's: those are read as the statement being turned down.
 */
export const mayBeCommitted = (type: DatabaseType, e: unknown): Error => new Error(
  `${DATABASE_NAMES[type]} didn't answer that the statement was ${type === 'FALKORDB' ? 'run, and what it writes may be written' : 'committed, and it may have been committed'}: look before running it again. (${e instanceof Error ? e.message : String(e)})`,
  { cause: e },
)

/**
 * Postgres, Oracle and SQLite. Cypher Drivine doesn't compile, and a statement that writes where it may not, are
 * refused before anything is connected to. A statement that only reads is run whole and read-only, as ever.
 */
export async function runSqlCypher<T>(
  host: SqlHost,
  statement: string,
  parameters: Record<string, unknown>,
  limit: number,
  read: (value: unknown) => T,
  writes: boolean,
): Promise<Rows<T>> {
  const { type, graph } = host
  let columns: Column[]
  let wrapped: string | undefined
  try {
    columns = columnsOf(type, graph, statement, parameters)
  } catch (e) {
    if (e instanceof CypherRefused) throw new StatementError(e.message)
    throw e
  }
  if (statementWrites(graph, statement, parameters)) {
    if (writes) return sqlWrite(host, columns, statement, parameters, limit, read)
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
  return sqlRead(host, columns, wrapped ?? statement, parameters, limit, read, wrapped !== undefined)
}

/** A row's values, in the order of its columns: Drivine gives a row of one item as its value, and of more as a list. */
const valuesOf = (columns: readonly Column[], row: unknown): unknown[] =>
  columns.length > 1 && Array.isArray(row) ? row : columns.length === 0 ? [] : [row]

/** Does it, whatever comes of it: what a statement did stands, and is what is said. */
async function quietly(it: () => Promise<unknown>): Promise<void> {
  try {
    await it()
  } catch {
    // Nothing more to do.
  }
}

/** Runs a statement on one of Drivine's connections made read-only (see readOnly), reading at most the rows wanted. */
async function sqlRead<T>(
  host: SqlHost,
  columns: readonly Column[],
  statement: string,
  parameters: Record<string, unknown>,
  limit: number,
  read: (value: unknown) => T,
  isWhole: boolean,
): Promise<Rows<T>> {
  const session = await host.session(false)
  try {
    await host.readOnly(session)
    await host.check(session)
    const query = new QuerySpecification<unknown>().withStatement({ text: statement, language: 'CYPHER' }).bind(parameters)
    // One more than the limit, to know whether there were more. Drivine adds it to the end of the SQL, where a statement
    // that isn't run inside another may have a LIMIT of its own, and SQL takes no second: that one's rows are all read.
    const got = await session.query<unknown>(isWhole ? query.limit(limit + 1) : query)
    const rows = got.slice(0, limit).map(row => valuesOf(columns, row))
    if (isWhole) await giveEnds(host.edges, session, rows.flatMap(row => relationshipsIn(columns, row)))
    return { columns: columns.map(c => c.name), rows: rows.map(row => row.map(item => read(item))), truncated: got.length > limit }
  } catch (e) {
    throw host.refused(e, false)
  } finally {
    await quietly(() => session.rollbackTransaction())
    await quietly(() => session.release())
  }
}

/** The relationships' ends, from the graph's own table, as Cypher compiled to SQL doesn't give them (see sqlCypher.ts). */
async function giveEnds(
  edges: string, session: SqlSession, relationships: { id: unknown; start?: unknown; end?: unknown }[],
): Promise<void> {
  const ids = [...new Set(relationships.map(r => String(r.id)))].filter(id => /^\d+$/.test(id))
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
  host: SqlHost,
  columns: readonly Column[],
  statement: string,
  parameters: Record<string, unknown>,
  limit: number,
  read: (value: unknown) => T,
): Promise<Rows<T>> {
  const session = await host.session(true)
  let committed = false
  let unsure: Error | undefined
  try {
    await session.startTransaction()
    await host.check(session)
    const got = await session.query<unknown>(
      new QuerySpecification<unknown>().withStatement({ text: statement, language: 'CYPHER' }).bind(parameters),
    )
    // Read before it is committed: a write said to have failed, which a person would run again, has done nothing.
    const rows = got.slice(0, limit).map(row => valuesOf(columns, row).map(item => read(item)))
    try {
      await session.commitTransaction()
    } catch (e) {
      // Lost as it answered, Postgres or Oracle may have committed it: it is not said to have failed. SQLite is in the process.
      if (host.type !== 'SQLITE') unsure = mayBeCommitted(host.type, e)
      throw e
    }
    committed = true
    return { columns: columns.map(c => c.name), rows, truncated: got.length > limit, written: { counts: null } }
  } catch (e) {
    // Not the host's to say otherwise.
    throw unsure ?? host.refused(e, true)
  } finally {
    if (!committed) await quietly(() => session.rollbackTransaction())
    await quietly(() => session.release())
  }
}
