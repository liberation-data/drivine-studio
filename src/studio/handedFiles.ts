import type { PendingCypher } from './App'
import type { OpenedFile } from './database'

/** A list as it is said: `a`, `a and b`, `a, b and c`. */
const said = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

/**
 * What the studio says once it has opened a SQLite file handed to it (#236): which connection and graph it shows,
 * whether that only reads, and the file's other graphs, with where to switch to one.
 */
export function openedNotice({ connection, graph, others, reused, missing }: OpenedFile): string {
  const file = connection.database?.split(/[\\/]/).pop() ?? connection.name
  // The person's own connection is named where it has a name of its own; one named after the file needs no naming.
  // Nor is a graph the file lacks called its own.
  const on = reused && connection.name !== file ? `on ${connection.name}, its graph ${graph}` : `on ${missing ? 'the' : 'its'} graph ${graph}`
  // A reused connection may read a graph the file hasn't: said, or the empty canvas reads as an empty graph.
  const lacks = missing ? `, which ${file} doesn't have` : ''
  const reads = connection.allowWrites ? '' : ', read-only'
  const has = missing ? 'It has' : 'It also has'
  const rest = others.length === 0 ? '' : ` ${has} ${others.length === 1 ? 'the graph' : 'the graphs'} ${said(others)}: change the graph in Connections to see ${others.length === 1 ? 'it' : 'one'}.`
  return `Opened ${file} ${on}${lacks}${reads}.${rest}`
}

/**
 * Takes the files handed to the app and opens each, one at a time (#236). A take asked for while one is under way, as
 * the page's first take and a file handed just then are, waits for it: two files handed quickly open in turn, and the
 * same one twice is reused the second time rather than added twice. A take that fails leaves the next to go on.
 */
export function fileTaker(takeFiles: () => Promise<string[]>, open: (path: string) => Promise<void>): () => Promise<void> {
  let underWay = Promise.resolve()
  return () =>
    (underWay = underWay
      .then(takeFiles)
      .then(paths => paths.reduce((done, path) => done.then(() => open(path)), Promise.resolve()))
      .catch(() => undefined))
}

/** Whether a statement sent to Cypher waits for its connection to be the one in use before it is taken and run (#236). */
export const waitsForConnection = (pending: PendingCypher, inUse: string | undefined): boolean =>
  pending.runOn !== undefined && pending.runOn !== inUse
