import { open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { parseProperties, PropertiesError } from './properties'
import { trustedOwner, UnsafePath, walk } from './strictModes'

/**
 * Where the shared Fornax4j server's data directory is, and so its server.json (F4J-001 rules 2.1 to 2.3, fornax-api's
 * ServerDiscovery.dataDir and SharedLocations): FORNAX_DATA_DIR when it is set and not blank, for a server of an app's
 * own; else `data-dir` from shared-server.properties, the machine's (`/etc/fornax4j`) and then the account's, the
 * machine's winning unless it says `allow-user-config = true`; else the platform's place under the account's home.
 * The account's home is the OS's record of it (os.userInfo(), its passwd entry), never HOME, os.homedir() or
 * XDG_DATA_HOME, so a studio started with a HOME of its own finds the same server as every other app.
 */

export const DATA_DIR_ENV = 'FORNAX_DATA_DIR'
export const CONFIG_FILE = 'shared-server.properties'
const DATA_DIR = 'data-dir'
const ALLOW_USER_CONFIG = 'allow-user-config'
const MAX_CONFIG_BYTES = 64 << 10

/** A shared-server.properties that isn't taken, so no server is looked for: which file, and why. */
export class ConfigRefused extends Error {}

export interface Where {
  env: Record<string, string | undefined>
  platform: NodeJS.Platform
  home: () => string
  uid: number
  machineConfigDir?: string
  userConfigDir?: string
}

/** The account's home from the OS's record of it (libuv's getpwuid_r on POSIX), never $HOME. */
export const accountHome = (): string => userInfo().homedir

/** This process's Where. */
export const here = (): Where => ({
  env: process.env,
  platform: process.platform,
  home: accountHome,
  uid: process.getuid?.() ?? -1,
})

/** The shared server's data directory when no config moves it: under the account's home, no environment read. */
export function defaultDataDir(platform: NodeJS.Platform, home: string): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'fornax', 'server')
  return join(home, '.local', 'share', 'fornax', 'server')
}

/** The machine's config folder and the account's, as SharedLocations has them. */
export const machineConfigDir = (): string => join('/etc', 'fornax4j')
export function userConfigDir(platform: NodeJS.Platform, home: string): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'fornax4j')
  return join(home, '.config', 'fornax4j')
}

/**
 * The data directory, by the rules above.
 *
 * @throws ConfigRefused for a config that is there but isn't taken: one on a path or of an owner someone else could
 *         change, a link, one that isn't UTF-8 text, one with a byte order mark, a key given twice, a malformed escape,
 *         or a data-dir that isn't a full path or ~/...: fornax-api refuses such a file too, and starts no server by it
 */
export async function dataDir(where: Where = here()): Promise<string> {
  const fromEnv = where.env[DATA_DIR_ENV]
  if (fromEnv !== undefined && fromEnv.trim() !== '') return fromEnv
  const home = where.home()
  const machineFile = join(where.machineConfigDir ?? machineConfigDir(), CONFIG_FILE)
  const userFile = join(where.userConfigDir ?? userConfigDir(where.platform, home), CONFIG_FILE)
  const machine = await config(machineFile, where.uid)
  const user = machine && machine.get(ALLOW_USER_CONFIG) !== 'true' ? undefined : await config(userFile, where.uid)
  const set = user?.get(DATA_DIR) ?? machine?.get(DATA_DIR)
  const from = user?.has(DATA_DIR) ? userFile : machineFile
  return set === undefined ? defaultDataDir(where.platform, home) : path(set, home, from)
}

function path(value: string, home: string, file: string): string {
  if (value === '~') return home
  if (value.startsWith('~/')) return join(home, value.slice(2))
  if (value.startsWith('/')) return value
  throw new ConfigRefused(`${file} sets ${DATA_DIR} to ${value}, which isn't a full path or ~/...`)
}

/**
 * The settings of the config at `file`, by key, its values stripped; undefined when there is none.
 *
 * @throws ConfigRefused for one that is there and isn't taken
 */
async function config(file: string, uid: number): Promise<Map<string, string> | undefined> {
  const text = await trusted(file, uid)
  if (text === undefined) return undefined
  if (text.startsWith('\uFEFF')) throw new ConfigRefused(`${file} starts with a byte order mark`)
  const settings = new Map<string, string>()
  try {
    for (const s of parseProperties(text)) {
      if (settings.has(s.key)) throw new ConfigRefused(`${file} gives ${s.key} twice, at line ${s.line}`)
      settings.set(s.key, s.value.trim())
    }
  } catch (e) {
    if (e instanceof PropertiesError) throw new ConfigRefused(`${file} ${e.message}`)
    throw e
  }
  return settings
}

/**
 * A config's text, once it and every folder and link on its path are root's or this user's and written by no one else
 * (TrustedFile's StrictModes on POSIX: the path walked, links of theirs followed, then the file itself): read without
 * following a link, as UTF-8 that must decode, its byte order mark kept so that one is refused. Undefined when there
 * is no file.
 */
async function trusted(file: string, uid: number): Promise<string | undefined> {
  let handle
  try {
    const real = await walk(file, uid)
    handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const s = await handle.stat()
    if (!s.isFile()) throw new ConfigRefused(`${file} isn't a regular file`)
    if (!trustedOwner(s.uid, uid)) throw new ConfigRefused(`${file} belongs to uid ${s.uid}, not root or this user`)
    if ((s.mode & 0o022) !== 0) throw new ConfigRefused(`${file} can be written by others`)
    if (s.size > MAX_CONFIG_BYTES) throw new ConfigRefused(`${file} is over ${MAX_CONFIG_BYTES} bytes`)
    const bytes = await handle.readFile()
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
      throw new ConfigRefused(`${file} isn't UTF-8 text`)
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    if (e instanceof ConfigRefused) throw e
    if (e instanceof UnsafePath) throw new ConfigRefused(`${file} ${e.message}`)
    throw new ConfigRefused(`${file} can't be read: ${(e as Error).message}`)
  } finally {
    await handle?.close()
  }
}
