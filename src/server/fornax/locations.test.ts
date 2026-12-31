import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { accountHome, ConfigRefused, dataDir, defaultDataDir, fullHome, userConfigDir } from './locations'
import type { Where } from './locations'

describe('defaultDataDir', () => {
  it('is the platform place under the account home', () => {
    expect(defaultDataDir('darwin', '/Users/jo')).toBe('/Users/jo/Library/Application Support/fornax/server')
    expect(defaultDataDir('linux', '/home/jo')).toBe('/home/jo/.local/share/fornax/server')
    expect(userConfigDir('darwin', '/Users/jo')).toBe('/Users/jo/Library/Application Support/fornax4j')
    expect(userConfigDir('linux', '/home/jo')).toBe('/home/jo/.config/fornax4j')
  })
})

describe('accountHome', () => {
  it("is the OS record of the account, whatever HOME says", () => {
    const was = process.env.HOME
    process.env.HOME = '/somewhere/else'
    try {
      expect(accountHome()).toBe(userInfo().homedir)
      expect(accountHome()).not.toBe('/somewhere/else')
    } finally {
      process.env.HOME = was
    }
  })

  // AccountHome.checked: no data directory under the working directory for a passwd entry without a full home.
  it('takes only a full path from the OS', () => {
    expect(fullHome('/home/jo')).toBe('/home/jo')
    expect(() => fullHome('')).toThrow('the OS gave none')
    expect(() => fullHome('home/jo')).toThrow('not a full path')
  })
})

describe.runIf(process.platform !== 'win32')('dataDir', () => {
  let tmp: string
  let machine: string
  let user: string
  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'fornax-config-'))
    await chmod(tmp, 0o700)
    machine = join(tmp, 'etc')
    user = join(tmp, 'user')
    await mkdir(machine, { mode: 0o755 })
    await mkdir(user, { mode: 0o700 })
  })
  afterEach(() => rm(tmp, { recursive: true, force: true }))

  const where = (env: Record<string, string | undefined> = {}): Where => ({
    env,
    platform: 'linux',
    home: () => '/home/jo',
    uid: process.getuid!(),
    machineConfigDir: machine,
    userConfigDir: user,
  })
  const config = async (dir: string, text: string, mode = 0o644) => {
    await writeFile(join(dir, 'shared-server.properties'), text)
    await chmod(join(dir, 'shared-server.properties'), mode)
  }

  it('is FORNAX_DATA_DIR when it is set and not blank', async () => {
    await config(user, 'data-dir = /srv/user')
    expect(await dataDir(where({ FORNAX_DATA_DIR: '/srv/own' }))).toBe('/srv/own')
    expect(await dataDir(where({ FORNAX_DATA_DIR: '  ' }))).toBe('/srv/user')
    expect(await dataDir(where({ FORNAX_DATA_DIR: '\t\r\n' }))).toBe('/srv/user')
    expect(await dataDir(where({ FORNAX_DATA_DIR: '\u3000' })), "blank by ASCII alone (fornax-api's isBlank() would take U+3000 as blank)").toBe('\u3000')
  })

  it("strips a config value's ASCII whitespace alone, as fornax-api does, not trim()'s", async () => {
    await config(user, 'data-dir = /srv/user\u00A0 \t')
    expect(await dataDir(where())).toBe('/srv/user\u00A0')
  })

  it('is the default with no config, whatever XDG_DATA_HOME or HOME say', async () => {
    expect(await dataDir(where({ XDG_DATA_HOME: '/xdg', HOME: '/other' }))).toBe('/home/jo/.local/share/fornax/server')
  })

  it("takes the account's data-dir, ~/ under the account's home", async () => {
    await config(user, 'data-dir = ~/fornax-data')
    expect(await dataDir(where())).toBe('/home/jo/fornax-data')
  })

  it("lets the machine's config win unless it allows the account's", async () => {
    await config(machine, 'data-dir = /srv/machine')
    await config(user, 'data-dir = /srv/user')
    expect(await dataDir(where())).toBe('/srv/machine')
    await config(machine, 'data-dir = /srv/machine\nallow-user-config = true')
    expect(await dataDir(where())).toBe('/srv/user')
    await config(user, 'backend = vulkan')
    expect(await dataDir(where()), "the machine's, where the account's sets none").toBe('/srv/machine')
  })

  it.each([
    ['a key twice', 'data-dir = /a\ndata-dir = /b'],
    ['a byte order mark', '\uFEFFdata-dir = /a'],
    ['a data-dir that is not a full path', 'data-dir = relative/path'],
    ['a malformed escape', 'data-dir = \\u12'],
  ])('refuses a config with %s, as fornax-api does', async (_, text) => {
    await config(user, text)
    await expect(dataDir(where())).rejects.toThrow(ConfigRefused)
  })

  // fornax-api's SharedLocationsTest, aMalformedConfigFailsWithWhy and malformedNewKeysFailWithWhy: a config it refuses
  // for any key starts no server, so it names no server to join either.
  it.each([
    ['cache = /x', "has the key cache, which it doesn't take (it takes allow-cpu, backend, data-dir, driver-environment.NAME, hub-endpoint, library-path, model-cache, model-dirs, offline)"],
    ['model-dirs = /a:models', "gives model-dirs models, which isn't a full path or one that starts with ~/"],
    ['model-dirs = /a::/b', 'gives model-dirs an empty entry (they are separated by :)'],
    ['model-dirs = /a:', 'gives model-dirs an empty entry (they are separated by :)'],
    ['model-cache = models', "gives model-cache models, which isn't a full path or one that starts with ~/"],
    ['data-dir =', 'gives data-dir no value'],
    ['allow-user-config = true', "has allow-user-config, which only the machine's config may have"],
    ['backend = Vulkan!', "gives backend Vulkan!, which isn't a backend's name (such as vulkan, hip, cuda, metal or cpu)"],
    ['allow-cpu = yes', 'gives allow-cpu yes, not true or false'],
    ['library-path = lib', "gives library-path lib, which isn't a full path or one that starts with ~/"],
    ['hub-endpoint = ftp://mirror', "gives hub-endpoint a value that isn't an http or https URL with a host, such as https://huggingface.co"],
    ['hub-endpoint = https://me:pw@mirror', 'gives hub-endpoint a URL with a user name or password'],
    ['hub-endpoint = https://mirror/?x=1', 'gives hub-endpoint a URL with more than a Hub'],
    ['driver-environment.PATH = /x', "has the key driver-environment.PATH, but PATH isn't one of the driver-loading variables"],
    ['driver-environment = VK_ICD_FILENAMES=/x', 'has the key driver-environment, but each variable is a key of its own'],
  ])("refuses the account's config %j, as fornax-api does", async (text, why) => {
    await config(user, text)
    await expect(dataDir(where())).rejects.toThrow(`${join(user, 'shared-server.properties')} ${why}`)
  })

  it('takes every key fornax-api takes, and the one the account may not have only from the machine', async () => {
    await config(
      machine,
      [
        'allow-user-config = true',
        'model-cache = ~/hf',
        'model-dirs = /a:~/b',
        'library-path = /opt/lib',
        'backend = vulkan',
        'allow-cpu = false',
        'offline = true',
        'hub-endpoint = https://mirror.example/hf',
        'driver-environment.VK_ICD_FILENAMES = /usr/share/vulkan/icd.d/radeon_icd.x86_64.json',
      ].join('\n'),
    )
    await config(user, 'data-dir = ~\\\\fornax')
    expect(await dataDir(where())).toBe('/home/jo/fornax')
  })

  it("refuses the machine's config naming the line, and one with a NUL byte", async () => {
    await config(machine, 'model-cache = /a\nallow-user-config = yes')
    await expect(dataDir(where())).rejects.toThrow(`${join(machine, 'shared-server.properties')} at line 2 gives allow-user-config yes, not true or false`)
    await config(machine, 'model-cache = /a\n# \0')
    await expect(dataDir(where())).rejects.toThrow('a NUL byte')
  })

  it("doesn't read, so doesn't refuse, an account's config the machine's doesn't allow", async () => {
    await config(machine, 'model-cache = /srv/models')
    await config(user, 'nonsense = 1')
    expect(await dataDir(where())).toBe('/home/jo/.local/share/fornax/server')
  })

  it('refuses a config over 16 KiB, as fornax-api reads no more', async () => {
    await config(user, `data-dir = /srv/user\n# ${'x'.repeat(16 << 10)}`)
    await expect(dataDir(where())).rejects.toThrow('is over 16384 bytes')
    await config(user, `data-dir = /srv/user\n# ${'x'.repeat((16 << 10) - 40)}`)
    expect(await dataDir(where())).toBe('/srv/user')
  })

  it('refuses a config others may write', async () => {
    await config(user, 'data-dir = /srv/user', 0o666)
    await expect(dataDir(where())).rejects.toThrow(ConfigRefused)
  })

  it('follows a link of this user to a config, as StrictModes does, and refuses one that ends anywhere others may write', async () => {
    await writeFile(join(tmp, 'elsewhere.properties'), 'data-dir = /srv/elsewhere', { mode: 0o644 })
    await chmod(join(tmp, 'elsewhere.properties'), 0o644)
    await symlink(join(tmp, 'elsewhere.properties'), join(user, 'shared-server.properties'))
    expect(await dataDir(where())).toBe('/srv/elsewhere')
    const open = join(tmp, 'open')
    await mkdir(open)
    await chmod(open, 0o777)
    await writeFile(join(open, 'c.properties'), 'data-dir = /srv/open', { mode: 0o644 })
    await rm(join(user, 'shared-server.properties'))
    await symlink(join(open, 'c.properties'), join(user, 'shared-server.properties'))
    await expect(dataDir(where())).rejects.toThrow(ConfigRefused)
  })

  it('refuses a config in a folder others may write', async () => {
    await config(user, 'data-dir = /srv/user')
    await chmod(user, 0o777)
    await expect(dataDir(where())).rejects.toThrow(ConfigRefused)
  })

  it('refuses a config that is not UTF-8', async () => {
    await writeFile(join(user, 'shared-server.properties'), Buffer.from([0x64, 0x3d, 0xff, 0xfe]))
    await chmod(join(user, 'shared-server.properties'), 0o644)
    await expect(dataDir(where())).rejects.toThrow(ConfigRefused)
  })
})
