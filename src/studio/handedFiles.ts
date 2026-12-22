import type { ToastInput } from '@liberation-data/desk/react'
import type { PendingCypher } from './App'
import type { OpenedFile } from './database'
import { listed } from './docker'

/**
 * What the studio says once it has opened a SQLite file handed to it (#236): which connection and graph it shows,
 * whether that only reads, the file's other graphs, with where to switch to one, and whether it is read from a copy.
 */
export function openedNotice({ connection, graph, others, reused, missing, inUse }: OpenedFile): string {
  const file = connection.database?.split(/[\\/]/).pop() ?? connection.name
  // Graph names in quotes, as `audit` or `orders` would otherwise read as words of the sentence.
  const named = (name: string) => `“${name}”`
  const reads = connection.allowWrites ? '' : ' read-only'
  // The person's own connection is named where it has a name of its own; one named after the file needs no naming.
  const on = reused && connection.name !== file ? ` on your connection ${connection.name}` : ''
  // A reused connection may read a graph the file hasn't: said, or the empty canvas reads as an empty graph. Nor is a
  // graph the file lacks called its own.
  const shows = missing ? `the graph ${named(graph)}, which ${file} doesn't have` : `its graph ${named(graph)}`
  const has = missing ? 'It has' : 'It also has'
  const rest = others.length === 0 ? '' : ` ${has} ${others.length === 1 ? 'the graph' : 'the graphs'} ${listed(others.map(named))}: choose ${others.length === 1 ? 'it' : 'one'} in Connections to see it.`
  // Said, as what is shown is a copy, and a write will be refused, however the connection is set.
  const copy = inUse ? ' Another application has it open, so Studio reads a copy, taken again as the file changes, and writes nothing to it.' : ''
  return `Opened ${file}${reads}${on}, showing ${shows}.${rest}${copy}`
}

/**
 * Opens a file handed to the app (#236), has it shown, and says so in a toast: one that covers no window's title bar
 * and goes on its own. Or says why it couldn't be opened, for longer, as that says what to do instead.
 */
export function fileOpener(
  openFile: (path: string) => Promise<OpenedFile>,
  shown: (opened: OpenedFile) => void,
  show: (toast: ToastInput) => unknown,
): (path: string) => Promise<void> {
  return path =>
    openFile(path).then(
      opened => {
        shown(opened)
        show({ message: openedNotice(opened), tone: 'ok', duration: 10000 })
      },
      (e: unknown) => void show({ message: e instanceof Error ? e.message : String(e), tone: 'bad', duration: 20000 }),
    )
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
