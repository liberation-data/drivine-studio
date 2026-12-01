/*
 * What a graph is made of, as it is read from SQLite's tables, and the names in what comes back: of no connection, so a
 * page reads its graph by the same (#78). See schema.ts.
 */

/** Rows read for a sample on an engine that doesn't keep its labels: enough to see a graph's shape, quickly. */
export const SAMPLE_ROWS = 10_000
/** Nodes read for their keys from each set of labels, on Postgres and SQLite. */
export const PER_LABELS = 200
/** Each list is cut at this many, so a graph of free-form keys doesn't send thousands. */
export const MOST = 2_000

/** The SQL that reads a graph's labels, relationship types and property keys from its tables on SQLite. */
export function sqliteSchemaSql(nodes: string, edges: string): { labels: string; relationshipTypes: string; propertyKeys: string } {
  // Labels are a JSON list, as text: json_each gives each of them, and each key of a node's or relationship's props.
  const firstRows = (table: string) => `SELECT props FROM (SELECT props FROM ${table} LIMIT ${SAMPLE_ROWS})`
  return {
    labels: `SELECT DISTINCT j.value AS v FROM (SELECT DISTINCT labels AS l FROM ${nodes}) s, json_each(s.l) j LIMIT ${MOST}`,
    relationshipTypes: `SELECT DISTINCT type AS v FROM ${edges} LIMIT ${MOST}`,
    // SQLite samples no blocks: the first rows, and the first of each set of labels, so a label on a few nodes gives
    // its keys too.
    propertyKeys:
      `SELECT DISTINCT j.key AS v FROM (${firstRows(nodes)} ` +
      `UNION ALL SELECT props FROM (SELECT props, ROW_NUMBER() OVER (PARTITION BY labels) AS r FROM ${nodes}) WHERE r <= ${PER_LABELS} ` +
      `UNION ALL ${firstRows(edges)}) p, json_each(p.props) j LIMIT ${MOST}`,
  }
}

/** The names in what came back, each once, in order, with anything not a name left out. */
export function namesOf(values: readonly unknown[]): string[] {
  const seen = new Set<string>()
  for (const value of values) {
    const name = typeof value === 'string' ? value : typeof value === 'object' && value !== null ? firstString(value) : undefined
    if (name && seen.size < MOST) seen.add(name)
  }
  return [...seen].sort((a, b) => a.localeCompare(b))
}

// A row as a driver gives it back: an object of one column, whatever case the database names it in.
function firstString(row: object): string | undefined {
  const value = Object.values(row)[0]
  return typeof value === 'string' ? value : undefined
}
