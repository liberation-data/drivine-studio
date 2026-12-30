import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { accountHome, ConfigRefused, dataDir, defaultDataDir, userConfigDir } from './locations'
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
    ['a byte order mark', '﻿data-dir = /a'],
    ['a data-dir that is not a full path', 'data-dir = relative/path'],
    ['a malformed escape', 'data-dir = \\u12'],
  ])('refuses a config with %s, as fornax-api does', async (_, text) => {
    await config(user, text)
    await expect(dataDir(where())).rejects.toThrow(ConfigRefused)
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
