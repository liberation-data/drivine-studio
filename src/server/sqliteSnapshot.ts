import { constants, rmSync } from 'node:fs'
import { copyFile, mkdtemp, open, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import { ConnectionError } from './connections'

/**
 * Studio reads a SQLite file that another application may hold open in WAL mode from a copy, never from the file
 * itself (#251). A connection to a database in WAL mode, even one opened read-only, joins the owner's wal-index: it
 * writes its read marks to the `-shm` file the owner has mapped into memory, and may recover or truncate that file. A
 * process whose map of it is cut short that way crashes (SIGBUS) the next time it reads there. So Studio copies the
 * database and its `-wal`, never the `-shm`, to a folder of its own, and opens the copy: SQLite builds the copy's
 * wal-index from its `-wal`, up to the last transaction committed in it, and the owner's files are only ever read as
 * files. Never `immutable=1` or `nolock=1`: on a file being written, those read pages half written.
 */

/** A file's identity and state, from which a change to it is seen: its inode, size and modification time. */
const signed = async (path: string): Promise<string> => {
  try {
    const { ino, size, mtimeNs } = await stat(path, { bigint: true })
    return `${ino}:${size}:${mtimeNs}`
  } catch {
    return '-'
  }
}

/** The database's and its write-ahead log's states together, which a copy is good for as long as neither changes. */
const signature = async (path: string): Promise<string> => `${await signed(path)}|${await signed(`${path}-wal`)}`

/**
 * Whether another application may have the file open in WAL mode: its `-wal` or `-shm` is beside it, as SQLite keeps
 * them while any connection has the database open, and leaves them where one was ended without closing.
 */
export async function inUse(path: string): Promise<boolean> {
  return (await signed(`${path}-wal`)) !== '-' || (await signed(`${path}-shm`)) !== '-'
}

/** Whether the file is a SQLite database in WAL mode, by its header: version 2 to read and to write is WAL's. */
export async function walMode(path: string): Promise<boolean> {
  let file
  try {
    file = await open(path, 'r')
  } catch {
    return false
  }
  try {
    const header = Buffer.alloc(20)
    const { bytesRead } = await file.read(header, 0, 20, 0)
    return bytesRead === 20 && header.toString('latin1', 0, 16) === 'SQLite format 3\0' && header[18] === 2 && header[19] === 2
  } finally {
    await file.close()
  }
}

interface Copy {
  /** The folder of the copy, made for it alone. */
  folder: string
  /** The copied database's path. */
  path: string
  /** The source's signature when it was copied. */
  of: string
}

// On globalThis, since Next may give each route its own copy of this module, and each would take copies of its own.
const shared = globalThis as typeof globalThis & { drivineStudioSnapshots?: Snapshots }
interface Snapshots {
  copies: Map<string, Copy>
  taking: Map<string, Promise<Copy>>
  folders: Set<string>
}
const snapshots: Snapshots = (shared.drivineStudioSnapshots ??= (() => {
  const made: Snapshots = { copies: new Map(), taking: new Map(), folders: new Set() }
  // The copies go with the studio's server: what they hold is the person's, and the next start takes its own.
  process.once('exit', () => {
    for (const folder of made.folders) {
      try {
        rmSync(folder, { recursive: true, force: true })
      } catch {
        // A file in it still open, as Windows removes none, leaves it to the system's clearing of its temporary folder.
      }
    }
  })
  return made
})())

/** How many times a copy is taken again, where the file changed while it was being copied, before Studio gives up. */
export const COPY_TRIES = 3

/** How long a copy replaced by a newer one is kept, for a read that was given its path just before. */
export const RETIRED_AFTER_MS = 60_000

/**
 * Removes a copy's folder. A connection still open on it reads on: the files go once it closes. Where they can't go
 * yet, as Windows removes no file that is open, the folder is kept among those removed as the server exits.
 */
const removed = async (copy: Copy | undefined): Promise<void> => {
  if (!copy) return
  await rm(copy.folder, { recursive: true, force: true }).then(
    () => snapshots.folders.delete(copy.folder),
    () => undefined,
  )
}

/**
 * A copy of the database and its write-ahead log, taken while neither changed: each is signed before and after, and
 * the copy taken again where either changed meanwhile, as a write or a checkpoint of the owner's may land between the
 * two. Copied as a clone where the disk can (APFS, btrfs, XFS), which costs next to nothing whatever the file's size.
 */
async function take(path: string): Promise<Copy> {
  for (let tries = 0; tries < COPY_TRIES; tries++) {
    const before = await signature(path)
    const folder = await mkdtemp(join(tmpdir(), 'drivine-studio-copy-'))
    snapshots.folders.add(folder)
    const copy = { folder, path: join(folder, basename(path)), of: before }
    try {
      await copyFile(path, copy.path, constants.COPYFILE_FICLONE)
      // A log that is not there is a database with nothing in it to read: copied alone.
      await copyFile(`${path}-wal`, `${copy.path}-wal`, constants.COPYFILE_FICLONE).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e
      })
    } catch (e) {
      await removed(copy)
      throw e
    }
    if ((await signature(path)) === before) return copy
    await removed(copy)
  }
  throw new ConnectionError(
    `Didn't read ${basename(path)}: another application is writing to it too often for Studio to take a copy of it to read. Try again in a moment.`,
  )
}

/**
 * The path for Studio to open the SQLite file at to read it, and whether that is a copy (see the top of this file). A
 * database in WAL mode, or one with a `-wal` or `-shm` beside it, is read from a copy, taken again when the file has
 * changed since: so each read sees what was last committed to it. Any other file is read where it is, as SQLite then
 * takes only the file's own locks, and makes no `-shm`.
 */
export async function readFrom(path: string): Promise<{ path: string; copy: boolean }> {
  if (!(await walMode(path)) && !(await inUse(path))) return { path, copy: false }
  const now = await signature(path)
  const known = snapshots.copies.get(path)
  if (known?.of === now) return { path: known.path, copy: true }
  // One copy at a time of each file: reads asked for together share it.
  let taking = snapshots.taking.get(path)
  if (!taking) {
    taking = take(path).finally(() => snapshots.taking.delete(path))
    snapshots.taking.set(path, taking)
  }
  const copy = await taking
  if (snapshots.copies.get(path) !== copy) {
    const old = snapshots.copies.get(path)
    snapshots.copies.set(path, copy)
    // Removed a while later, not at once: a read given its path a moment ago may not have opened it yet.
    if (old) setTimeout(() => void removed(old), RETIRED_AFTER_MS).unref()
  }
  return { path: copy.path, copy: true }
}

/**
 * Why Studio won't write to a file, or make a graph in it, that another application may have open in WAL mode: it
 * would then join that application's wal-index (see the top of this file). Undefined where it may.
 */
export async function inUseRefusal(path: string, doing: string): Promise<string | undefined> {
  if (!(await inUse(path))) return undefined
  return (
    `Didn't ${doing} ${basename(path)}: another application has it open, as its -wal or -shm file beside it says, and Studio writing to it then could crash that application. ` +
    'Studio reads it from a copy meanwhile. Write through that application, or close it first.'
  )
}
