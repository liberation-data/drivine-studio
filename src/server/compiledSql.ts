import { compiledAnswer } from './sqlCypher'
import type { SqlStore } from './sqlRun'
import type { SqlCompiled, StoreComparison } from '../studio/database'
import { SQL_STORES } from '../studio/database'

/*
 * The SQL Drivine runs for a Cypher statement on Postgres, Oracle or SQLite: the statement as written, compiled by the
 * shared compiler as Drivine compiles it, not the one the studio wraps it in to read each node whole (see sqlCypher.ts).
 * Nothing is run. Whatever shows it asks this: the results' SQL tab, and anything that compiles as the statement is
 * typed.
 */

/**
 * What `cypher` compiles to on `store`, its parameters bound by name, or the compiler's refusal in its own words. The
 * compiler needs each parameter's value to compile, and refuses a statement one of whose parameters has none.
 */
export function compileSql(cypher: string, store: SqlStore, graph: string, parameters: Record<string, unknown> = {}): SqlCompiled {
  const answer = compiledAnswer<{ sql: string; setup: string[]; parameters: Record<string, unknown>; warnings: string[] }>(
    store, graph, cypher, parameters, false,
  )
  if (answer.refusal !== undefined) return { store, refusal: answer.refusal }
  return {
    store,
    sql: answer.sql ?? '',
    setup: answer.setup ?? [],
    parameters: Object.entries(answer.parameters ?? {}).map(([name, value]) => ({ name, value: typeof value === 'string' ? value : JSON.stringify(value) })),
    warnings: answer.warnings ?? [],
  }
}

/**
 * What `cypher` compiles to on each of Postgres, Oracle and SQLite, in that order, or each one's refusal in its words.
 * The compiler needs no database for any of them, so nothing is connected to and nothing is run: a page compiles for
 * Postgres and Oracle as a server does.
 */
export const compareSql = (cypher: string, graph: string, parameters: Record<string, unknown> = {}): StoreComparison => ({
  stores: SQL_STORES.map(store => compileSql(cypher, store, graph, parameters)),
})
