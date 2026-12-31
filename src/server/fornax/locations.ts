import { open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { stripAscii } from './host'
import { parseProperties, PropertiesError } from './properties'
import { trustedOwner, under, UnsafePath, walk } from './strictModes'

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
/** SharedLocations.MAX_BYTES: a few lines are written, so anything far past that is no config. */
const MAX_CONFIG_BYTES = 16 << 10

/** The keys a config may have, as SharedLocations takes them: the account's may not allow itself. */
const USER_KEYS = [DATA_DIR, 'model-cache', 'model-dirs', 'library-path', 'backend', 'allow-cpu', 'hub-endpoint', 'offline']
const MACHINE_KEYS = [...USER_KEYS, ALLOW_USER_CONFIG]
const PATHS = new Set([DATA_DIR, 'model-cache'])
const PATH_LISTS = new Set(['model-dirs', 'library-path'])
const BOOLEANS = new Set([ALLOW_USER_CONFIG, 'allow-cpu', 'offline'])
const DRIVER_ENVIRONMENT = 'driver-environment'
const DRIVER_PREFIX = `${DRIVER_ENVIRONMENT}.`
/** SharedLocations.DRIVER_VARIABLES: the variables a driver-environment.NAME key may set. */
const DRIVER_VARIABLES = new Set([
  'VK_ICD_FILENAMES', 'VK_DRIVER_FILES', 'VK_ADD_DRIVER_FILES', 'VK_LOADER_DRIVERS_SELECT', 'VK_LOADER_DRIVERS_DISABLE',
  'VK_LAYER_PATH', 'VK_ADD_LAYER_PATH', 'VK_IMPLICIT_LAYER_PATH', 'VK_ADD_IMPLICIT_LAYER_PATH', 'VK_INSTANCE_LAYERS',
  'VK_LOADER_LAYERS_ENABLE', 'VK_LOADER_LAYERS_DISABLE', 'VK_LOADER_LAYERS_ALLOW', 'HSA_TOOLS_LIB', 'ROCBLAS_TENSILE_LIBPATH',
  'CUDA_INJECTION64_PATH', 'OCL_ICD_VENDORS', 'OCL_ICD_FILENAMES', 'LIBGL_DRIVERS_PATH', 'MESA_LOADER_DRIVER_OVERRIDE',
])
/** A list of paths is separated as FORNAX_MODEL_DIRS is: `:` on POSIX, the only systems this client reads a config on. */
const SEPARATOR = ':'
const DEFAULT_HUB_ENDPOINT = 'https://huggingface.co'

/** A shared-server.properties that isn't taken, so no server is looked for: which file, and why. */
export class ConfigRefused extends Error {}

/**
 * What finding the data directory reads, given so tests can set it: the environment (for FORNAX_DATA_DIR alone), the
 * platform, the account's home, this user's uid (-1 where there is none, as on Windows: the client then looks for no
 * server), and the config folders, the machine's and the account's by default.
 */
export interface Where {
  env: Record<string, string | undefined>
  platform: NodeJS.Platform
  home: () => string
  uid: number
  machineConfigDir?: string
  userConfigDir?: string
}

/** The account's home from the OS's record of it (libuv's getpwuid_r on POSIX), never $HOME. */
export const accountHome = (): string => fullHome(userInfo().homedir)

/**
 * `dir`, the home the OS gave, once it is a full path, as AccountHome.checked takes it: a passwd entry with an empty or
 * relative home would otherwise put the data directory, and the server.json looked for, under the working directory.
 *
 * @throws Error when it isn't one
 */
export function fullHome(dir: string): string {
  if (!dir.startsWith('/')) throw new Error(`the OS gave ${dir === '' ? 'none' : `${dir}, not a full path,`} as this account's home`)
  return dir
}

/** This process's Where. */
export const here = (): Where => ({
  env: process.env,
  platform: process.platform,
  home: accountHome,
  // The effective uid, as the kernel checks a file's owner by it (fornax-api's processUid).
  uid: process.geteuid?.() ?? -1,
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
 *         change (a link of this user's or root's is followed, as StrictModes does), one over 16 KiB or that isn't
 *         UTF-8 text, one with a byte order mark (or, the machine's, a NUL byte), a key given twice, a malformed escape, or any setting SharedLocations refuses ({@link check}): a
 *         key it doesn't take, a key with no value, a path that isn't a full one or ~/... and the rest. fornax-api
 *         refuses such a file too, and starts no server by it, so its data-dir names no server to join
 */
export async function dataDir(where: Where = here()): Promise<string> {
  const fromEnv = where.env[DATA_DIR_ENV]
  if (fromEnv !== undefined && stripAscii(fromEnv) !== '') return fromEnv
  const home = where.home()
  const machineFile = join(where.machineConfigDir ?? machineConfigDir(), CONFIG_FILE)
  const userFile = join(where.userConfigDir ?? userConfigDir(where.platform, home), CONFIG_FILE)
  const machine = await config(machineFile, where.uid, true)
  const user = machine && machine.get(ALLOW_USER_CONFIG) !== 'true' ? undefined : await config(userFile, where.uid, false)
  const set = user?.get(DATA_DIR) ?? machine?.get(DATA_DIR)
  const from = user?.has(DATA_DIR) ? userFile : machineFile
  return set === undefined ? defaultDataDir(where.platform, home) : path(set, home, from)
}

function path(value: string, home: string, file: string): string {
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) return under(home, value.slice(2))
  if (value.startsWith('/')) return value
  throw new ConfigRefused(`${file} sets ${DATA_DIR} to ${value}, which isn't a full path or ~/...`)
}

/**
 * The settings of the config at `file`, by key, its values stripped; undefined when there is none.
 *
 * @throws ConfigRefused for one that is there and isn't taken
 */
async function config(file: string, uid: number, machine: boolean): Promise<Map<string, string> | undefined> {
  const text = await trusted(file, uid)
  if (text === undefined) return undefined
  if (text.startsWith('\uFEFF')) throw new ConfigRefused(`${file} starts with a byte order mark`)
  if (machine && text.includes('\0')) throw new ConfigRefused(`${file} has a NUL byte, as UTF-16 text has: save it as UTF-8`)
  const settings = new Map<string, string>()
  try {
    for (const s of parseProperties(text)) {
      if (settings.has(s.key)) throw new ConfigRefused(`${file} gives ${s.key} twice, at line ${s.line}`)
      const why = check(s.key, stripAscii(s.value), machine ? MACHINE_KEYS : USER_KEYS)
      if (why) throw new ConfigRefused(`${file} ${machine ? `at line ${s.line} ` : ''}${why}`)
      settings.set(s.key, stripAscii(s.value))
    }
  } catch (e) {
    if (e instanceof PropertiesError) throw new ConfigRefused(`${file} ${e.message}`)
    throw e
  }
  return settings
}

/**
 * Why SharedLocations.check refuses `key` with `value` (stripped) in a config that takes `keys`, as a phrase after the
 * file's name; undefined when it takes it. Every key is checked, not only data-dir: a config fornax-api refuses for any
 * of them starts no server, so the studio refuses it too, rather than look for a server by its data-dir.
 */
function check(key: string, value: string, keys: readonly string[]): string | undefined {
  if (key.startsWith(DRIVER_PREFIX)) {
    const name = key.slice(DRIVER_PREFIX.length)
    if (!DRIVER_VARIABLES.has(name)) return `has the key ${key}, but ${name === '' ? 'names no variable' : `${name} isn't`} one of the driver-loading variables ${DRIVER_ENVIRONMENT} sets`
    if (value === '') return `gives ${key} no value`
    if (/[\u0000-\u001f\u007f]/.test(value)) return `gives ${key} a value with a control character`
    return undefined
  }
  if (key === DRIVER_ENVIRONMENT) return `has the key ${DRIVER_ENVIRONMENT}, but each variable is a key of its own: ${DRIVER_PREFIX}NAME = value`
  if (!keys.includes(key)) {
    if (key === ALLOW_USER_CONFIG) return `has ${ALLOW_USER_CONFIG}, which only the machine's config may have`
    return `has ${key === '' ? 'a line with no key' : `the key ${key}`}, which it doesn't take (it takes ${[...keys, `${DRIVER_PREFIX}NAME`].sort().join(', ')})`
  }
  if (value === '') return `gives ${key} no value`
  if (key === 'backend') return /^[a-z][a-z0-9]*$/.test(value) ? undefined : `gives ${key} ${value}, which isn't a backend's name (such as vulkan, hip, cuda, metal or cpu)`
  if (key === 'hub-endpoint') {
    const why = hubRefusal(value)
    return why && `gives ${key} ${why}`
  }
  if (BOOLEANS.has(key)) return value === 'true' || value === 'false' ? undefined : `gives ${key} ${value}, not true or false`
  if (PATH_LISTS.has(key)) {
    for (const e of value.split(SEPARATOR).map(e => stripAscii(e))) {
      if (e === '') return `gives ${key} an empty entry (they are separated by ${SEPARATOR})`
      if (!fullPath(e)) return `gives ${key} ${e}, which isn't a full path or one that starts with ~/`
    }
    return undefined
  }
  return PATHS.has(key) && !fullPath(value) ? `gives ${key} ${value}, which isn't a full path or one that starts with ~/` : undefined
}

/** Whether `v` is a full path (POSIX's: no NUL, which no path holds), or `~` or `~/...` (the account's home). */
const fullPath = (v: string): boolean => v === '~' || v.startsWith('~/') || v.startsWith('~\\') || (v.startsWith('/') && !v.includes('\0'))

/**
 * SharedLocations.hubEndpointRefusal: why `v` isn't a Hub's address, an http or https URL with a host and nothing after
 * its path (no user name or password, `?`, `#` or `@`); undefined when it is. The value is never repeated.
 */
function hubRefusal(v: string): string | undefined {
  let url: URL | undefined
  try {
    url = /^https?:\/\//i.test(v) && !/[\s\u0000-\u001f\u007f]/.test(v) ? new URL(v) : undefined
  } catch {
    url = undefined
  }
  if (!url || url.hostname === '') return `a value that isn't an http or https URL with a host, such as ${DEFAULT_HUB_ENDPOINT}`
  if (url.username !== '' || url.password !== '') return 'a URL with a user name or password, which Fornax4j never sends: give the Hub\'s address alone'
  if (/[?#@]/.test(v)) return `a URL with more than a Hub's address (a ?, # or @ after its host): give the address alone, such as ${DEFAULT_HUB_ENDPOINT}`
  return undefined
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
