import { lstat, readlink } from 'node:fs/promises'
import { isAbsolute, parse, resolve, sep } from 'node:path'

/**
 * sshd's StrictModes, as fornax-api's StrictModes has it (F4J-001 rule 2.6 step 2), for a file whose content is taken
 * as this user's word: every directory a name on its path is looked up in, and every link followed, is root's or this
 * user's and written by no one else. Whoever else could write one could put a directory of their own, holding a file
 * of their own, in its place between the checks and the read. One exception: a sticky directory others may write
 * (`/tmp`) may be passed through, as the sticky bit keeps them from renaming entries they don't own. POSIX only.
 */

/** A path that isn't safe to read a file of this user's from: why, as a phrase after the file's name. */
export class UnsafePath extends Error {}

/** Whether a file or directory owned by `uid` is trusted: root's, or `trusted`'s. */
export const trustedOwner = (uid: number, trusted: number): boolean => uid === 0 || (trusted >= 0 && uid === trusted)

const GROUP_WRITE = 0o020
const OTHERS_WRITE = 0o002
const STICKY = 0o1000

/** Why a directory on the way isn't safe, from its owner and mode; undefined when it is. */
export function unsafeDirectory(dir: string, uid: number, mode: number, trusted: number): string | undefined {
  if (!trustedOwner(uid, trusted)) return `has a directory on its path, ${dir}, that belongs to uid ${uid}, not root or this user`
  if ((mode & (GROUP_WRITE | OTHERS_WRITE)) === 0 || (mode & STICKY) !== 0) return undefined
  return `has a directory on its path, ${dir}, that others can write`
}

/**
 * `path` made absolute against the working directory without normalising it: path.resolve() and path.join() take
 * `link/..` away by name, where the kernel (and Java's Path, as fornax-api walks it) goes to the link's target's
 * parent, so a `..` after a link would lead somewhere other than where the server, which opens it as given, is.
 */
export const absolute = (path: string): string => (isAbsolute(path) ? path : `${process.cwd()}${sep}${path}`)

/** `dir` with `names` after it, as Java's Path.resolve does: without normalising (see {@link absolute}). */
export const under = (dir: string, ...names: string[]): string => [dir === sep ? '' : dir.replace(/\/+$/, ''), ...names].join(sep)

/**
 * The real path of `path`, resolved as the kernel would, one name at a time, once every directory a name is looked up
 * in and every link followed is safe ({@link unsafeDirectory}, {@link trustedOwner}). At most 40 links, as the kernel.
 *
 * @throws UnsafePath when one isn't
 */
export async function walk(path: string, trusted: number): Promise<string> {
  const abs = absolute(path)
  let at = parse(abs).root
  const names = abs.slice(at.length).split(sep).filter(n => n !== '')
  const checked = new Set<string>()
  let links = 0
  while (names.length) {
    const n = names.shift()!
    if (n === '.') continue
    if (n === '..') {
      at = resolve(at, '..')
      continue
    }
    if (!checked.has(at)) {
      checked.add(at)
      const d = await lstat(at)
      const why = unsafeDirectory(at, d.uid, d.mode, trusted)
      if (why) throw new UnsafePath(why)
    }
    const next = resolve(at, n)
    const e = await lstat(next)
    if (!e.isSymbolicLink()) {
      at = next
      continue
    }
    if (++links > 40) throw new UnsafePath(`has too many symbolic links on its path, at ${next}`)
    if (!trustedOwner(e.uid, trusted)) throw new UnsafePath(`has a symbolic link on its path, ${next}, that belongs to uid ${e.uid}`)
    const target = await readlink(next)
    names.unshift(...target.split(sep).filter(t => t !== ''))
    if (isAbsolute(target)) at = parse(target).root
  }
  return at
}

/**
 * The real path of `dir`, a folder whose files are taken as `trusted`'s word: reached by a safe path ({@link walk}),
 * `trusted`'s own, and written by neither its group nor others, sticky or not.
 *
 * @throws UnsafePath when it isn't
 */
export async function ownFolder(dir: string, trusted: number): Promise<string> {
  const real = await walk(dir, trusted)
  const d = await lstat(real)
  if (trusted < 0 || d.uid !== trusted) throw new UnsafePath(`is in ${real}, which belongs to uid ${d.uid}, not this user`)
  if ((d.mode & (GROUP_WRITE | OTHERS_WRITE)) !== 0) throw new UnsafePath(`is in ${real}, which others can write: chmod 700 ${real}`)
  return real
}
