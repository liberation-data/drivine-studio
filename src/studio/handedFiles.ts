import type { OpenedFile } from './database'

/** A list as it is said: `a`, `a and b`, `a, b and c`. */
const said = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

/**
 * What the studio says once it has opened a SQLite file handed to it (#236): which connection and graph it shows,
 * whether that only reads, and the file's other graphs, with where to switch to one.
 */
export function openedNotice({ connection, graph, others, reused }: OpenedFile): string {
  const file = connection.database?.split(/[\\/]/).pop() ?? connection.name
  // The person's own connection is named where it has a name of its own; one named after the file needs no naming.
  const on = reused && connection.name !== file ? `on ${connection.name}, its graph ${graph}` : `on its graph ${graph}`
  const reads = connection.allowWrites ? '' : ', read-only'
  const rest = others.length === 0 ? '' : ` It also has ${others.length === 1 ? 'the graph' : 'the graphs'} ${said(others)}: change the graph in Connections to see ${others.length === 1 ? 'it' : 'one'}.`
  return `Opened ${file} ${on}${reads}.${rest}`
}
