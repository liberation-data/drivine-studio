import { realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'

import { addConnection, ConnectionError, listConnections } from './connections'
import type { Connection } from './connections'
import { inUse, readFrom } from './sqliteSnapshot'

/**
 * A SQLite file handed to the studio (#236): `drivine-studio ~/app/store.db`, or a second launch naming one. Opened
 * on a connection of the studio's: one already pointing at the file, or one added for it, read-only and named after
 * the file.
 */
export interface OpenedFile {
  connection: Connection
  /** The graph the connection reads. */
  graph: string
  /** The file's other graphs, which the connection's editor can switch to. */
  others: string[]
  /** Whether a connection for the file was there already, rather than added. */
  reused: boolean
  /** Whether the file lacks the graph the connection reads, as a reused one may read a graph since gone or never there. */
  missing: boolean
  /** Whether another application has the file open, so that Studio reads it from a copy and writes nothing to it (#251). */
  inUse: boolean
}

/**
 * The graphs in a SQLite file: each name with both its `<name>_node` and `<name>_edge` tables, as Drivine's store layout
 * makes them, sorted so the same file always opens the same one first. Read with the file opened read-only, so its
 * contents are not changed, even in a file that isn't a database; and a database in WAL mode, which another application
 * may have open, from a copy, so that Studio never joins that application's -shm (see sqliteSnapshot).
 */
export async function graphsIn(path: string): Promise<string[]> {
  const { DatabaseSync } = await import('node:sqlite')
  let tables: string[]
  try {
    const db = new DatabaseSync((await readFrom(path)).path, { readOnly: true })
    try {
      tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map(row => row.name)
    } finally {
      db.close()
    }
  } catch (e) {
    if (e instanceof ConnectionError) throw e
    // SQLite's own words go to the app's log, which the server's output is written to, not on the end of the sentence.
    console.warn(`Drivine Studio: didn't open ${path} as a SQLite file: ${e instanceof Error ? e.message : String(e)}`)
    throw new ConnectionError(`Didn't open ${basename(path)}: Studio can't read it as a SQLite file. Check that it is a SQLite database you can read.`)
  }
  const names = new Set(tables)
  return tables
    .filter(table => table.endsWith('_node') && names.has(`${table.slice(0, -'_node'.length)}_edge`))
    .map(table => table.slice(0, -'_node'.length))
    .filter(graph => graph !== '')
    .sort()
}

/**
 * The real path of a file, and which file it is, or null where there is none there now. Which file it is, by device and
 * inode, matches what the path alone doesn't: on a Mac's disk, which ignores case, Store.db and store.db are one file
 * whose real paths keep the case they were typed in.
 */
const realFile = async (path: string): Promise<{ real: string; file: string } | null> => {
  try {
    const real = await realpath(path)
    const found = await stat(real, { bigint: true })
    return found.isFile() ? { real, file: `${found.dev}:${found.ino}` } : null
  } catch {
    return null
  }
}

/**
 * Opens the SQLite file at `path` (absolute, as the desktop app resolves it): on the connection already pointing at it,
 * the same file by any path to it, or on one added for it. A file with no Drivine graph in it is refused, saying so,
 * rather than opened on an empty canvas.
 */
export async function openFile(path: unknown): Promise<OpenedFile> {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new ConnectionError('Give the whole path of the SQLite file to open.')
  const found = await realFile(path)
  if (!found) throw new ConnectionError(`Didn't open ${path}: there is no file there.`)
  const { real } = found
  const graphs = await graphsIn(real)
  const open = await inUse(real)
  if (graphs.length === 0) {
    throw new ConnectionError(
      `Didn't open ${basename(real)}: it holds no Drivine graph, which is a pair of tables named <graph>_node and <graph>_edge. Open a file that an application using Drivine wrote.`,
    )
  }
  for (const known of await listConnections()) {
    if (known.type !== 'SQLITE' || !known.database || (await realFile(known.database))?.file !== found.file) continue
    const graph = known.graph ?? 'drivine'
    // The person's settings are kept even where its graph isn't in the file: said, rather than changed behind them.
    return { connection: known, graph, others: graphs.filter(other => other !== graph), reused: true, missing: !graphs.includes(graph), inUse: open }
  }
  // Drivine's own graph where the file has it, as an application that names no graph writes there; else the first by name.
  const graph = graphs.includes('drivine') ? 'drivine' : (graphs[0] ?? 'drivine')
  const others = graphs.filter(other => other !== graph)
  // Read-only: a file handed over is looked at. Writes are the person's to allow, in Connections.
  const connection = await addConnection({ name: basename(real), type: 'SQLITE', host: '', database: real, graph })
  return { connection, graph, others, reused: false, missing: false, inUse: open }
}
