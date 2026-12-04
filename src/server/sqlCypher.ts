import { compile } from '@liberation-data/drivine-cypher-compiler'
import type { SqlStore } from './datasources'

/**
 * Cypher on Postgres, Oracle and SQLite, where Drivine compiles it to SQL over the graph's tables. Drivine gives a node
 * or a relationship in a row as its properties alone, too little to draw. So a statement's columns are asked of the
 * shared compiler, whose request and answer are documented JSON, and the statement is run inside another that returns
 * each node and relationship with its id and the rest.
 *
 * The compiler doesn't compile startNode() and endNode(), so a relationship's ends are read from the graph's tables
 * (see ends), and it refuses a path a statement returns (liberation-data/drivine-cypher-spec#163). Its typed rows
 * carry no ids: once they do (liberation-data/drivine-cypher-spec#456), the statement need not be wrapped.
 */

/** Marks a node or a relationship the studio read whole, or a path, apart from a map the statement builds. */
export const WHOLE = '@drivineStudio'

/** Cypher the compiler does not take, which its message names. */
export class CypherRefused extends Error {}

export interface Column {
  name: string
  kind: string
}

const STORES = { POSTGRES: 'postgres', ORACLE: 'oracle', SQLITE: 'sqlite' } as const

/** A parameter as the compiler's request writes it: JSON, but for a map whose keys could be taken for its tags. */
function written(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(written)
  if (typeof value !== 'object' || value === null) return value
  const entries = Object.entries(value).map(([key, v]) => [key, written(v)] as const)
  const map = Object.fromEntries(entries)
  return entries.some(([key]) => key.startsWith('$')) ? { $map: map } : map
}

/**
 * The graph as Drivine's Oracle connection gives it the compiler (SharedCypherCompiler's graphJson), so a statement
 * compiles to the SQL Drivine runs: rows read as text, and the graph's stored functions taken to be there. Drivine
 * also names the properties the database has indexed, which only a connection can read; none are named here.
 */
const oracleGraph = (name: string) => ({
  name, oracleRowsAsText: true, oracleReencodeJson: true, oracleReadsAsText: true, nullsEqualStored: true, eraStored: true, indexedProperties: [],
})

interface Compiled {
  columns: Column[]
  /** What is run first: on Postgres, the function a statement that writes is. */
  setup: string[]
}

/**
 * What the compiler answers for `cypher` on the store, its refusal included: with `typed`, each column's kind as well.
 * The studio's run asks it typed; the SQL a statement compiles to (compiledSql.ts) as Drivine asks it.
 */
export function compiledAnswer<T>(
  type: SqlStore, graph: string, cypher: string, parameters: Record<string, unknown>, typed: boolean,
): Partial<T> & { refusal?: string } {
  return asked({
    // Asked typed, for the run's columns, whose kinds don't depend on how Oracle's rows are read: as before.
    store: STORES[type], graph: type === 'ORACLE' && !typed ? oracleGraph(graph) : { name: graph }, cypher, ...(typed ? { typed: true } : {}),
    parameters: Object.fromEntries(Object.entries(parameters).map(([key, v]) => [key, written(v)])),
  })
}

function compiled(type: SqlStore, graph: string, cypher: string, parameters: Record<string, unknown>): Compiled {
  const answer = compiledAnswer<Compiled>(type, graph, cypher, parameters, true)
  if (answer.refusal !== undefined) throw new CypherRefused(answer.refusal)
  return { columns: answer.columns ?? [], setup: answer.setup ?? [] }
}

/** What the statement returns, in order: none where it returns nothing. Refused where Drivine doesn't compile it. */
export const columnsOf = (type: SqlStore, graph: string, cypher: string, parameters: Record<string, unknown>): Column[] =>
  compiled(type, graph, cypher, parameters).columns

/**
 * Whether the statement writes anywhere. The compiler doesn't say (liberation-data/drivine-cypher-spec#456), but on
 * Postgres a statement that writes is a function its answer sets up first, whatever store it is to run on. One that
 * Postgres doesn't take is not known to write: the read-only session it then runs in refuses a write.
 */
export function statementWrites(graph: string, cypher: string, parameters: Record<string, unknown>): boolean {
  try {
    return compiled('POSTGRES', graph, cypher, parameters).setup.length > 0
  } catch (e) {
    if (e instanceof CypherRefused) return false
    throw e
  }
}

const quoted = (name: string) => `\`${name.replaceAll('`', '``')}\``

/** The statement in one that gives each node and relationship whole, a relationship without its ends. */
export function whole(cypher: string, columns: readonly Column[]): string {
  return `CALL {\n${unended(cypher)}\n}\nRETURN ${columns.map(({ name, kind }, i) => `${item(quoted(name), kind)} AS studio_c${i}`).join(', ')}`
}

/** A text, a quoted name or a comment, none of whose characters end a statement; or any other character. */
const TOKEN = /'(?:\\[^]|[^'\\])*'|"(?:\\[^]|[^"\\])*"|`(?:``|[^`])*`|\/\/[^\n\r]*|\/\*[^]*?\*\/|[^]/g

/** The statement without the semicolons that end it, and the space and comments around them. */
function unended(cypher: string): string {
  let end = 0
  for (const { 0: token, index } of cypher.matchAll(TOKEN)) {
    if (token !== ';' && !/^\s$/.test(token) && !/^\/[/*]/.test(token)) end = index + token.length
  }
  return cypher.slice(0, end)
}

function item(v: string, kind: string): string {
  const node = (n: string) => `{\`${WHOLE}\`: 'node', id: id(${n}), labels: labels(${n}), properties: properties(${n})}`
  const relationship = (r: string) => `{\`${WHOLE}\`: 'relationship', id: id(${r}), type: type(${r}), properties: properties(${r})}`
  const orNull = (n: string, whole: string) => `CASE WHEN ${n} IS NULL THEN null ELSE ${whole} END`
  switch (kind) {
    case 'node': return orNull(v, node(v))
    case 'relationship': return orNull(v, relationship(v))
    case 'nodes': return `[studio_x IN ${v} | ${orNull('studio_x', node('studio_x'))}]`
    case 'relationships': return `[studio_x IN ${v} | ${orNull('studio_x', relationship('studio_x'))}]`
    default: return v
  }
}

type WholeRelationship = { id: unknown; start?: unknown; end?: unknown }

/** The relationships among a row's values that came back whole, in a column of them or of lists of them. */
export function relationshipsIn(columns: readonly Column[], row: readonly unknown[]): WholeRelationship[] {
  return columns.flatMap(({ kind }, i) => {
    const value = row[i]
    const values = kind === 'relationship' ? [value] : kind === 'relationships' && Array.isArray(value) ? value : []
    return values.filter((v): v is WholeRelationship => typeof v === 'object' && v !== null)
  })
}

interface StampStatements {
  readStamps: string
  foreignNodes: string
  layoutObjects: string | null
}

type Verdict =
  | { verdict: 'current' }
  | { verdict: 'stamp'; drops: string[]; assign: boolean }
  | { verdict: 'refuse'; message: string }

/** What the compiler answers a request, or that it can't read it. */
function asked<T>(request: object): T {
  const answer = JSON.parse(compile(JSON.stringify(request))) as T & { error?: string }
  if (answer.error !== undefined) throw new Error(`The Cypher compiler can't read the request: ${answer.error}`)
  return answer
}

/** A row as the store's driver gives it: the one column that holds it as JSON, or as it is. */
function document(row: unknown): Record<string, unknown> {
  let value = row
  for (let depth = 0; depth < 3; depth++) {
    if (typeof value === 'string') value = JSON.parse(value)
    else if (typeof value === 'object' && value !== null && Object.keys(value).length === 1 && !('layout' in value)) value = Object.values(value)[0]
    else break
  }
  return (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
}

/**
 * Why the graph is not read: it is kept in a layout other than the compiler's, as the compiler judges by what `ask`,
 * which only reads, finds in it. A graph of this layout whose stamp was cleared with the rest of it is read.
 */
export async function layoutRefused(
  type: SqlStore, graph: string, ask: (sql: string) => Promise<unknown[]>,
): Promise<string | undefined> {
  const { engine, stamp } = asked<{ engine: string; stamp: StampStatements }>({ storeStatements: { store: STORES[type], graph } })
  const stamps = (await ask(stamp.readStamps)).map(document).map(it => ({ layout: it.layout ?? null }))
  const foreignNodes = (await ask(stamp.foreignNodes)).length > 0
  const objects = stamp.layoutObjects ? (await ask(stamp.layoutObjects)).map(document).map(it => ({ name: String(it.name), type: String(it.type) })) : []
  const verdict = asked<Verdict>({ layout: { engine, graph, stamps, foreignNodes, objects } })
  if (verdict.verdict === 'refuse') return verdict.message
  if (verdict.verdict === 'stamp' && (verdict.drops.length > 0 || !verdict.assign)) {
    return `The graph '${graph}' was made by an earlier Drivine and holds nothing yet. An application using a current Drivine makes it anew as it connects; the studio never does.`
  }
  return undefined
}
