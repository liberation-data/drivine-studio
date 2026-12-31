import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ownFolder, trustedOwner, unsafeDirectory, UnsafePath, walk } from './strictModes'

// fornax-api's StrictModes, by the cases ServerDiscoveryTest and SharedLocationsTest drive it through.
describe('trustedOwner', () => {
  it("is root's or the trusted user's, and root's alone when the user is unknown", () => {
    expect(trustedOwner(0, 501)).toBe(true)
    expect(trustedOwner(501, 501)).toBe(true)
    expect(trustedOwner(502, 501)).toBe(false)
    expect(trustedOwner(0, -1)).toBe(true)
    expect(trustedOwner(-1, -1)).toBe(false)
  })
})

describe('unsafeDirectory', () => {
  it.each([0o700, 0o750, 0o755, 0o1777, 0o1770])('passes a directory of mode %s', mode => {
    expect(unsafeDirectory('/d', 501, mode, 501)).toBeUndefined()
    expect(unsafeDirectory('/d', 0, mode, 501)).toBeUndefined()
  })

  it.each([0o770, 0o707, 0o777, 0o775])('refuses a directory others may write, mode %s, unless sticky', mode => {
    expect(unsafeDirectory('/d', 501, mode, 501)).toContain('others can write')
  })

  it("refuses another user's directory, whatever its mode", () => {
    expect(unsafeDirectory('/d', 502, 0o700, 501)).toContain('belongs to uid 502')
    expect(unsafeDirectory('/d', 501, 0o700, -1)).toContain('belongs to uid 501')
  })
})

describe.runIf(process.platform !== 'win32')('walk and ownFolder', () => {
  const uid = process.getuid!()
  let tmp: string
  beforeEach(async () => {
    tmp = await realpath(await mkdtemp(join(tmpdir(), 'fornax-strict-')))
    await chmod(tmp, 0o700)
  })
  afterEach(() => rm(tmp, { recursive: true, force: true }))

  it('gives the real path, through this user\'s links, relative or absolute, and ".."', async () => {
    await mkdir(join(tmp, 'a', 'b'), { recursive: true })
    await symlink(join(tmp, 'a'), join(tmp, 'abs'))
    await symlink('a/b', join(tmp, 'rel'))
    await symlink('..', join(tmp, 'a', 'b', 'up'))
    expect(await walk(join(tmp, 'abs', 'b'), uid)).toBe(join(tmp, 'a', 'b'))
    expect(await walk(join(tmp, 'rel'), uid)).toBe(join(tmp, 'a', 'b'))
    expect(await walk(join(tmp, 'rel', 'up', 'b'), uid)).toBe(join(tmp, 'a', 'b'))
    expect(await walk(join(tmp, 'a', 'b', '..', 'b', '.', ''), uid)).toBe(join(tmp, 'a', 'b'))
    expect(await walk('/', uid)).toBe('/')
  })

  it('takes ".." after a link from where the link leads, as the kernel does, not by the name', async () => {
    await mkdir(join(tmp, 'a', 'b'), { recursive: true })
    await mkdir(join(tmp, 'a', 'c'))
    await symlink(join(tmp, 'a', 'b'), join(tmp, 'deep'))
    expect(await walk(`${tmp}/deep/../c`, uid)).toBe(join(tmp, 'a', 'c'))
  })

  it('refuses a folder on the way others may write, and passes a sticky one', async () => {
    await mkdir(join(tmp, 'open', 'mine'), { recursive: true })
    await chmod(join(tmp, 'open'), 0o777)
    await expect(walk(join(tmp, 'open', 'mine'), uid)).rejects.toThrow(UnsafePath)
    await chmod(join(tmp, 'open'), 0o1777)
    expect(await walk(join(tmp, 'open', 'mine'), uid)).toBe(join(tmp, 'open', 'mine'))
  })

  it("refuses a folder on the way of another uid, and every one but root's when the user is unknown", async () => {
    await mkdir(join(tmp, 'a'))
    await expect(walk(join(tmp, 'a'), uid + 1)).rejects.toThrow(/belongs to uid/)
    await expect(walk(join(tmp, 'a'), -1)).rejects.toThrow(UnsafePath)
  })

  it('refuses a loop of links, as the kernel does past 40', async () => {
    await symlink(join(tmp, 'y'), join(tmp, 'x'))
    await symlink(join(tmp, 'x'), join(tmp, 'y'))
    await expect(walk(join(tmp, 'x'), uid)).rejects.toThrow(/too many symbolic links/)
  })

  it('fails as lstat does for a path that is not there', async () => {
    await expect(walk(join(tmp, 'missing', 'file'), uid)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it("takes a folder of this user's that only they may write, sticky or not", async () => {
    const dir = join(tmp, 'own')
    await mkdir(dir)
    for (const mode of [0o700, 0o750, 0o755]) {
      await chmod(dir, mode)
      expect(await ownFolder(dir, uid), mode.toString(8)).toBe(dir)
    }
    for (const mode of [0o770, 0o707, 0o777, 0o1777]) {
      await chmod(dir, mode)
      await expect(ownFolder(dir, uid), mode.toString(8)).rejects.toThrow(UnsafePath)
    }
    await chmod(dir, 0o700)
    await expect(ownFolder(dir, uid + 1)).rejects.toThrow(UnsafePath)
    await expect(ownFolder(dir, -1)).rejects.toThrow(UnsafePath)
  })

  it('takes the folder a link of this user names', async () => {
    await mkdir(join(tmp, 'real'))
    await symlink(join(tmp, 'real'), join(tmp, 'via'))
    await writeFile(join(tmp, 'real', 'f'), '')
    expect(await ownFolder(join(tmp, 'via'), uid)).toBe(join(tmp, 'real'))
  })
})
