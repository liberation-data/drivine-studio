import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline'

/*
 * Another application holding a SQLite file open in WAL mode, as the one that crashed in #251 did: a process of its
 * own, so that its connection, its locks and its map of the -shm are another process's, as Studio meets them. It keeps
 * its connection open, checkpoints nothing on its own, and writes a row to `t` when asked.
 */
const OWNER = `
import { DatabaseSync } from 'node:sqlite'
import { createInterface } from 'node:readline'
const db = new DatabaseSync(process.argv[1])
db.exec('PRAGMA journal_mode = WAL')
db.exec('PRAGMA wal_autocheckpoint = 0')
db.exec('CREATE TABLE IF NOT EXISTS t (x INTEGER)')
db.exec('INSERT INTO t VALUES (1)')
console.log('ready')
createInterface({ input: process.stdin }).on('line', line => {
  if (line === 'write') {
    db.exec('INSERT INTO t VALUES (2)')
    console.log('wrote')
  } else {
    db.close()
    process.exit(0)
  }
})
`

export interface Owner {
  /** Writes a row to `t`, and waits until it is committed. */
  write(): Promise<void>
  /** Closes its connection, as the application would on quitting, and waits until it has gone. */
  close(): Promise<void>
}

/** Starts another process holding `path` open in WAL mode, with a row committed to `t`, once it has. */
export async function owner(path: string): Promise<Owner> {
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, ['--input-type=module', '-e', OWNER, path], { stdio: 'pipe' })
  const lines = createInterface({ input: child.stdout })
  const next = () =>
    new Promise<string>((resolve, reject) => {
      lines.once('line', resolve)
      child.once('exit', code => reject(new Error(`The owner of ${path} quit (${code}): ${child.stderr.read() ?? ''}`)))
    })
  await next()
  return {
    write: async () => {
      child.stdin.write('write\n')
      await next()
    },
    close: () =>
      new Promise(resolve => {
        if (child.exitCode !== null) return resolve()
        child.once('exit', () => resolve())
        child.stdin.end('quit\n')
      }),
  }
}

const signed = (path: string): string => {
  const { ino, size, mtimeNs } = statSync(path, { bigint: true })
  return `${ino}:${size}:${mtimeNs}:${createHash('sha256').update(readFileSync(path)).digest('hex')}`
}

/** The -shm's identity and every byte of it: what a reader joining the owner's WAL changes, as its read marks are. */
export const shm = (path: string): string => signed(`${path}-shm`)

/** The -wal's identity and every byte of it, which a checkpoint or a recovery of a reader's would change. */
export const wal = (path: string): string => signed(`${path}-wal`)
