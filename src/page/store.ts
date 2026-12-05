import {
  DatabaseType, PostgresResultMapper, QuerySpecification, SqliteConnection, SqliteConnectionProvider, SqliteFunctions, SqliteGraph,
  useCypherCompiler, useSqliteDriver, wasmSqliteDriver,
} from '@liberation-data/drivine/browser/index.mjs'
import * as compiler from '@liberation-data/drivine-cypher-compiler'
import { DEFAULT_LIMIT, READS_ONLY } from '../studio/database'
import type { CypherResult, SqlCompiled, StoreComparison } from '../studio/database'
import { Cells } from '../server/cells'
import { sqliteSchemaSql } from '../server/schemaSql'
import { compareSql, compileSql } from '../server/compiledSql'
import { layoutRefused } from '../server/sqlCypher'
import { runSqlCypher, StatementError } from '../server/sqlRun'
import type { SqlHost, SqlSession } from '../server/sqlRun'

/*
 * A graph held in the page, on SQLite's wasm build (#78), and Cypher run on it by the same code the server's databases
 * are run by (sqlRun.ts). It runs wherever it is loaded; the studio loads it in a Worker.
 */

/** The graph's name, and the name its database goes by. */
const GRAPH = 'studio'
const DATABASE = 'studio.db'

/** A graph in the page. Whatever is asked of it is done whole, and in the order it was asked, before anything else. */
export interface PageStore {
  run(statement: string, parameters?: Record<string, unknown>, options?: { limit?: number; writes?: boolean }): Promise<CypherResult>
  /** The rows of SQL of the studio's own, read where it can't write. */
  sql(text: string): Promise<unknown[]>
  /** Puts the graph back as it started. */
  reset(): Promise<void>
  /** What a statement compiles to on the graph, which is not run: see compileSql. */
  compile(statement: string, parameters?: Record<string, unknown>): SqlCompiled
  /** What a statement compiles to on each of Postgres, Oracle and SQLite, the page's graph's tables named: see compareSql. */
  compare(statement: string, parameters?: Record<string, unknown>): StoreComparison
  /** The SQL that reads what the graph is made of. */
  readonly schema: { labels: string; relationshipTypes: string; propertyKeys: string }
}

/**
 * Does one thing at a time, in the order they are asked. The connections to SQLite's wasm build that write share one
 * handle, and so one transaction: a statement run between another's BEGIN and COMMIT would be in its transaction, and a
 * rollback of its own would undo what the other wrote. What fails holds up nothing after it.
 */
export function oneAtATime(): <T>(work: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve()
  return work => {
    const mine = last.then(work)
    last = mine.catch(() => undefined)
    return mine
  }
}

/** Makes the graph, with `sample`'s Cypher run on it, on SQLite's wasm build as its module gives it. */
export async function pageStore(sqlite3: unknown, sample: readonly string[] = []): Promise<PageStore> {
  const driver = wasmSqliteDriver(sqlite3)
  useCypherCompiler(compiler)
  // Nothing locks it, to be waited for: what is opened after a wait is opened with the driver another graph may have set.
  const provider = new SqliteConnectionProvider('page', DatabaseType.SQLITE, DATABASE, { graph: GRAPH, busyTimeoutMillis: 0 })
  const graph = new SqliteGraph(GRAPH)
  const queue = oneAtATime()
  const cypher = (text: string) => new QuerySpecification<unknown>().withStatement({ text, language: 'CYPHER' })

  /** A session that writes, to this graph: the driver is the whole realm's, and another graph's may have been used since. */
  const writing = async (): Promise<SqlSession> => {
    useSqliteDriver(driver)
    return provider.connect()
  }
  const copy = () => new driver.DatabaseSync(DATABASE, { readOnly: true })
  /** A copy. A transaction open as one is made is a write's that failed and couldn't be rolled back: nothing else is being done. */
  const copied = () => {
    try {
      return copy()
    } catch (e) {
      if (!/database is locked/.test(String(e))) throw e
      new driver.DatabaseSync(DATABASE).exec('ROLLBACK')
      return copy()
    }
  }
  /** A session that reads a copy, which SQLite refuses each write: see wasmSqliteDriver. Nothing locks it, to be waited for. */
  const reading = (): SqlSession => {
    const db = copied()
    SqliteFunctions.register(db)
    return new SqliteConnection(db, new PostgresResultMapper(), 0, it => it.close(), GRAPH)
  }
  const host: SqlHost = {
    type: 'SQLITE',
    graph: GRAPH,
    edges: graph.edges,
    session: async writes => (writes ? writing() : reading()),
    // The session's copy is one nothing can be written to.
    readOnly: async () => undefined,
    check: async session => {
      const refused = await layoutRefused('SQLITE', GRAPH, text => session.query<unknown>(new QuerySpecification<unknown>().withStatement({ text, language: 'SQL' })))
      if (refused !== undefined) throw new StatementError(refused)
    },
    refused: (e, writes) => {
      if (e instanceof StatementError || !(e instanceof Error)) return e
      if (/readonly database/.test(e.message)) return new StatementError(writes ? e.message : `${READS_ONLY} ${e.message}`)
      // All that can fail here is what the statement asks for: there is no file, network or server to fail.
      return new StatementError(e.message)
    },
  }

  /** All of it or none: what can't be put back is left as it was. */
  const fill = async () => {
    const session = await writing()
    try {
      await session.startTransaction()
      for (const statement of ['MATCH (n) DETACH DELETE n', ...sample]) await session.query(cypher(statement))
      await session.commitTransaction()
    } catch (e) {
      await session.rollbackTransaction().catch(() => undefined)
      throw e
    } finally {
      await session.release().catch(() => undefined)
    }
  }
  await queue(fill)

  return {
    run: (statement, parameters = {}, { limit = DEFAULT_LIMIT, writes = false } = {}) =>
      queue(async () => {
        if (statement.trim() === '') throw new StatementError('There is no statement to run.')
        const cells = new Cells('sql')
        const started = performance.now()
        const read = await runSqlCypher(host, statement, parameters, limit, value => cells.cell(value), writes)
        return { ...read, graph: cells.graph(), limit, milliseconds: Math.round(performance.now() - started) }
      }),
    sql: text =>
      queue(async () => {
        const session = reading()
        try {
          return await session.query<unknown>(new QuerySpecification<unknown>().withStatement({ text, language: 'SQL' }))
        } catch (e) {
          throw host.refused(e, false)
        } finally {
          await session.release()
        }
      }),
    reset: () => queue(fill),
    compile: (statement, parameters = {}) => compileSql(statement, 'SQLITE', GRAPH, parameters),
    compare: (statement, parameters = {}) => compareSql(statement, GRAPH, parameters),
    schema: sqliteSchemaSql(graph.nodes, graph.edges),
  }
}
