import { mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync, chmodSync, lstatSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import {
  allUsersLine, notYours, forMeLink, bundledCli, commandState, installTargets, installed, isStudioTarget,
  linkCommand, locationProblem, menuState, onlyAdminChanges, onPath, profileLine, removeLine, repoint, repointQuestion, shellQuote,
  terminalPath, unlinkCommand, versionOf, writable,
} from './drivine-command.cjs'

const require_ = createRequire(import.meta.url)

let root
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'drivine-command-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** A Drivine Studio app's resources, carrying a drivine that prints its version. */
const app = (name = 'Drivine Studio.app') => {
  const resources = join(root, name, 'Contents', 'Resources')
  mkdirSync(join(resources, 'cli'), { recursive: true })
  const binary = join(resources, 'cli', 'drivine')
  writeFileSync(binary, '#!/bin/sh\necho "drivine 10.0.0"\n')
  chmodSync(binary, 0o755)
  return { resources, binary }
}

describe('where the drivine command goes (#94)', () => {
  it('is /usr/local/bin for all users, or ~/.local/bin for this one, on macOS and Linux; none elsewhere', () => {
    expect(installTargets({ platform: 'darwin', home: '/Users/a' })).toEqual({ system: '/usr/local/bin/drivine', user: '/Users/a/.local/bin/drivine' })
    expect(installTargets({ platform: 'linux', home: '/home/a' })).toEqual({ system: '/usr/local/bin/drivine', user: '/home/a/.local/bin/drivine' })
    expect(installTargets({ platform: 'win32', home: 'C:\\Users\\a' })).toBeNull()
  })

  it('finds the drivine the app carries, or none', () => {
    const { resources, binary } = app()
    expect(bundledCli({ resourcesPath: resources })).toBe(binary)
    expect(bundledCli({ resourcesPath: join(root, 'nowhere') })).toBeNull()
  })

  it('refuses a disk image, a translocated copy and an AppImage, whose files go away', () => {
    expect(locationProblem({ platform: 'darwin', resourcesPath: '/Volumes/Drivine Studio/Drivine Studio.app/Contents/Resources' })).toMatch(/disk image/)
    expect(locationProblem({ platform: 'darwin', resourcesPath: '/private/var/folders/x/AppTranslocation/y/d/Drivine Studio.app/Contents/Resources' })).toMatch(/temporary copy/)
    expect(locationProblem({ platform: 'linux', resourcesPath: '/tmp/.mount_abc/resources', env: {} })).toMatch(/AppImage/)
    expect(locationProblem({ platform: 'darwin', resourcesPath: '/Applications/Drivine Studio.app/Contents/Resources' })).toBeNull()
    // An app on another disk (an external drive) is in /Volumes too, and goes when the disk is ejected: refused, without
    // calling it the disk image.
    const external = locationProblem({ platform: 'darwin', resourcesPath: '/Volumes/Work/Applications/Drivine Studio.app/Contents/Resources' })
    expect(external).toMatch(/another disk/)
    expect(external).not.toMatch(/running from its disk image/)
    expect(locationProblem({ platform: 'linux', resourcesPath: '/opt/Drivine Studio/resources', env: {} })).toBeNull()
  })
})

describe('whose drivine it is', () => {
  it('is Studio\'s only as a link into a Drivine Studio app\'s cli/drivine', () => {
    expect(isStudioTarget('/Applications/Drivine Studio.app/Contents/Resources/cli/drivine')).toBe(true)
    expect(isStudioTarget('/opt/Drivine Studio/resources/cli/drivine')).toBe(true)
    expect(isStudioTarget('/opt/homebrew/bin/drivine')).toBe(false)
    expect(isStudioTarget('/Applications/Drivine Studio.app/Contents/Resources/cli/drivine-other')).toBe(false)
  })

  it('tells absent, Studio\'s link, and anything else, a file or another link', () => {
    const { binary } = app()
    const file = join(root, 'bin', 'drivine')
    expect(commandState(file)).toEqual({ kind: 'absent' })
    mkdirSync(join(root, 'bin'))
    symlinkSync(binary, file)
    expect(commandState(file)).toEqual({ kind: 'studio', target: binary })
    rmSync(file)
    symlinkSync('/opt/homebrew/bin/drivine', file)
    expect(commandState(file)).toEqual({ kind: 'other' })
    rmSync(file)
    writeFileSync(file, '#!/bin/sh\n')
    expect(commandState(file)).toEqual({ kind: 'other' })
  })
})

describe('installing and uninstalling with no password', () => {
  it('links, again as a no-op, re-points, and removes only its own link', () => {
    const { binary } = app()
    const file = join(root, 'home', '.local', 'bin', 'drivine')
    linkCommand(file, binary)
    expect(readlinkSync(file)).toBe(binary)
    linkCommand(file, binary)
    expect(readlinkSync(file)).toBe(binary)
    const other = app('Elsewhere/Drivine Studio.app').binary
    linkCommand(file, other)
    expect(readlinkSync(file)).toBe(other)
    expect(unlinkCommand(file)).toBe(true)
    expect(existsSync(file)).toBe(false)
    writeFileSync(file, 'not ours')
    expect(unlinkCommand(file)).toBe(false)
    expect(existsSync(file)).toBe(true)
  })

  it('replaces a link rather than writing through it', () => {
    const { binary } = app()
    const victim = join(root, 'victim')
    writeFileSync(victim, 'keep me')
    const file = join(root, 'drivine')
    symlinkSync(victim, file)
    linkCommand(file, binary)
    expect(lstatSync(file).isSymbolicLink()).toBe(true)
    expect(readlinkSync(file)).toBe(binary)
    expect(existsSync(victim)).toBe(true)
  })

  it('reads only Studio\'s own link, in ~/.local/bin, never the one for all users (the one rule)', () => {
    const { binary } = app()
    const targets = { system: join(root, 'sys', 'drivine'), user: join(root, 'user', 'drivine') }
    expect(installed(targets)).toBeNull()
    // An administrator's link for all users, made from the line Studio shows: not Studio's to read or change.
    linkCommand(targets.system, binary)
    expect(installed(targets)).toBeNull()
    expect(menuState({ targets, bundled: binary })).toEqual({ installed: null })
    expect(repoint({ targets, bundled: app('Moved/Drivine Studio.app').binary })).toBeNull()
    expect(readlinkSync(targets.system)).toBe(binary)
    linkCommand(targets.user, binary)
    expect(installed(targets)).toEqual({ file: targets.user, target: binary })
    expect(menuState({ targets, bundled: binary })).toEqual({ installed: targets.user })
  })

  it('knows a folder it may write in, or the nearest one above that exists', () => {
    expect(writable(join(root, 'not', 'yet'))).toBe(true)
    expect(writable('/')).toBe(process.getuid?.() === 0)
  })
})

describe('for every user: a line shown, never run', () => {
  it('is a sudo ln an administrator runs, only for an app only an administrator can change, as the link runs it for each', () => {
    if (process.getuid?.() === 0) return
    const targets = { system: join(root, 'sys', 'drivine'), user: join(root, 'user', 'drivine') }
    // An app this user copied in (as a Mac's Applications holds a dragged app): its drivine is this user's to change.
    const copied = allUsersLine({ targets, bundled: app().binary })
    expect(copied.line).toBeNull()
    expect(copied.why).toMatch(/only an administrator can change/)
    // One only root may change, as a package puts it under /opt.
    expect(allUsersLine({ targets, bundled: '/bin/sh' })).toEqual({ line: `sudo mkdir -p '${join(root, 'sys')}' && sudo ln -sfn '/bin/sh' '${targets.system}'`, why: null })
  })

  it('offers nothing over a drivine there that isn\'t Studio\'s', () => {
    const targets = { system: join(root, 'sys', 'drivine'), user: join(root, 'user', 'drivine') }
    mkdirSync(join(root, 'sys'))
    writeFileSync(targets.system, 'someone else\'s')
    expect(allUsersLine({ targets, bundled: '/bin/sh' })).toEqual({ line: null, why: expect.stringMatching(/isn’t Studio’s/) })
  })

  it('quotes each path as one word, as sh reads it', () => {
    expect(shellQuote("it's")).toBe("'it'\\''s'")
    expect(removeLine("/usr/local/bin/drivine")).toBe("sudo rm '/usr/local/bin/drivine'")
    const { execFileSync } = require_('node:child_process')
    const odd = join(root, "a 'b' $(touch pwned) `x`", 'drivine')
    mkdirSync(join(root, "a 'b' $(touch pwned) `x`"))
    writeFileSync(odd, '')
    // As sh runs the line, less its sudo: the path is one word, and nothing in it runs.
    execFileSync('/bin/sh', ['-c', removeLine(odd).replace(/^sudo /, '')], { cwd: root })
    expect(existsSync(odd)).toBe(false)
    expect(existsSync(join(root, 'pwned'))).toBe(false)
  })

  it('tells a file only an administrator can change, through each folder above it', () => {
    if (process.getuid?.() === 0) return
    expect(onlyAdminChanges('/bin/sh')).toBe(true)
    expect(onlyAdminChanges(app().binary)).toBe(false)
    expect(onlyAdminChanges(join(root, 'missing'))).toBe(false)
    const fake = { uid: 0, gid: 0, mode: 0o40777, isSymbolicLink: () => false }
    const as = (s, platform = 'darwin') => onlyAdminChanges('/x/y', { stat: () => ({ ...fake, ...s }), realpath: p => p, platform })
    expect(as({})).toBe(false)
    expect(as({ mode: 0o40755 })).toBe(true)
    expect(as({ mode: 0o40755, uid: 501 })).toBe(false)
    expect(as({ mode: 0o40775, gid: 80 })).toBe(true)
    expect(as({ mode: 0o40775, gid: 20 })).toBe(false)
    expect(as({ mode: 0o40775, gid: 80 }, 'linux')).toBe(false)
  })

  it('checks the folder each link in the way is made in, a link to a link too', () => {
    // A fake disk: /opt is a link to /a/b, itself a link to /c; /a is a user's, so they may point /a/b anywhere.
    const disk = {
      '/': { uid: 0 }, '/opt': { link: '/a/b' }, '/a': { uid: 501 }, '/a/b': { link: '/c' },
      '/c': { uid: 0 }, '/c/app': { uid: 0 }, '/c/app/drivine': { uid: 0 },
    }
    const resolve = (p, last) => {
      // Follows each link in p, and the last one too unless last is false: as stat and lstat do.
      let at = '/'
      const parts = p.split('/').filter(Boolean)
      parts.forEach((part, i) => {
        at = at === '/' ? `/${part}` : `${at}/${part}`
        while (disk[at]?.link && (last || i < parts.length - 1)) at = disk[at].link
      })
      return at
    }
    const stat = p => {
      const e = disk[resolve(p, false)]
      if (!e) throw new Error(`ENOENT ${p}`)
      return { uid: e.uid ?? 0, gid: 0, mode: e.link ? 0o120777 : 0o40755, isSymbolicLink: () => Boolean(e.link) }
    }
    const readlink = p => disk[resolve(p, false)].link
    const check = () => onlyAdminChanges('/opt/app/drivine', { stat, readlink, realpath: p => resolve(p, true), platform: 'linux' })
    expect(check()).toBe(false)
    disk['/a'].uid = 0
    expect(check()).toBe(true)
  })

})

describe('at launch', () => {
  it('points a link at this app where the app it pointed at is gone, and leaves another copy\'s', () => {
    const here = app('Applications/Drivine Studio.app').binary
    const targets = { system: join(root, 'sys', 'drivine'), user: join(root, 'user', 'drivine') }
    const gone = join(root, 'Downloads', 'Drivine Studio.app', 'Contents', 'Resources', 'cli', 'drivine')
    mkdirSync(join(root, 'user'))
    symlinkSync(gone, targets.user)
    expect(repoint({ targets, bundled: here })).toBe(targets.user)
    expect(readlinkSync(targets.user)).toBe(here)
    expect(repoint({ targets, bundled: here })).toBeNull()
    const another = app('Other/Drivine Studio.app').binary
    linkCommand(targets.user, another)
    expect(repoint({ targets, bundled: here })).toBeNull()
    expect(readlinkSync(targets.user)).toBe(another)
    expect(repoint({ targets, bundled: null })).toBeNull()
  })

  it('leaves the link as it is while this app runs from a disk image, a translocated copy or an AppImage', () => {
    const targets = { system: join(root, 'sys', 'drivine'), user: join(root, 'user', 'drivine') }
    const gone = join(root, 'Applications', 'Drivine Studio.app', 'Contents', 'Resources', 'cli', 'drivine')
    mkdirSync(join(root, 'user'))
    symlinkSync(gone, targets.user)
    const dmg = '/Volumes/Drivine Studio/Drivine Studio.app/Contents/Resources/cli/drivine'
    expect(repoint({ targets, bundled: dmg, platform: 'darwin', env: {} })).toBeNull()
    const translocated = '/private/var/folders/x/AppTranslocation/y/d/Drivine Studio.app/Contents/Resources/cli/drivine'
    expect(repoint({ targets, bundled: translocated, platform: 'darwin', env: {} })).toBeNull()
    expect(repoint({ targets, bundled: '/tmp/.mount_abc/resources/cli/drivine', platform: 'linux', env: {} })).toBeNull()
    expect(readlinkSync(targets.user)).toBe(gone)
  })
})

describe('a link of Studio\'s this user can\'t change', () => {
  it('says why, without calling it one for all users, and is removed by the line shown', () => {
    const why = notYours('/home/a/.local/bin/drivine')
    expect(why).toContain('/home/a/.local/bin')
    expect(why).not.toMatch(/all users/)
    expect(removeLine('/home/a/.local/bin/drivine')).toBe("sudo rm '/home/a/.local/bin/drivine'")
  })
})

describe('Install for Me', () => {
  it('is offered only where this user may write in ~/.local/bin, and not over a drivine that isn\'t Studio\'s', () => {
    const bin = join(root, 'home', '.local', 'bin')
    const targets = { system: join(root, 'system', 'drivine'), user: join(bin, 'drivine') }
    expect(forMeLink({ targets })).toEqual({ offered: true, why: null })
    // ~/.local/bin made by a command run with sudo: a link there would fail, so it isn't offered, and why is said.
    mkdirSync(bin, { recursive: true })
    chmodSync(bin, 0o555)
    try {
      const refused = forMeLink({ targets })
      expect(refused.offered).toBe(false)
      expect(refused.why).toContain(bin)
    } finally {
      chmodSync(bin, 0o755)
    }
    writeFileSync(targets.user, 'mine')
    expect(forMeLink({ targets })).toEqual({ offered: false, why: expect.stringMatching(/isn’t Studio’s/) })
  })
})

describe('re-pointing from Install drivine Command…', () => {
  it('asks before taking the link from another copy that is still there, and not for one that is gone', () => {
    const here = app('Applications/Drivine Studio.app').binary
    const other = app('Other/Drivine Studio.app').binary
    const file = join(root, 'user', 'drivine')
    const question = repointQuestion({ found: { file, target: other }, bundled: here })
    expect(question?.detail).toContain(other)
    expect(question?.detail).toContain(here)
    const gone = join(root, 'Gone', 'Drivine Studio.app', 'Contents', 'Resources', 'cli', 'drivine')
    expect(repointQuestion({ found: { file, target: gone }, bundled: here })).toBeNull()
  })

  it('asks nothing where the link can\'t be changed, so no Point at This Copy is answered by leaving it as it is', () => {
    if (process.getuid?.() === 0) return
    const here = app('Applications/Drivine Studio.app').binary
    const other = app('Other/Drivine Studio.app').binary
    const bin = join(root, 'user')
    mkdirSync(bin)
    const file = join(bin, 'drivine')
    symlinkSync(other, file)
    chmodSync(bin, 0o555)
    try {
      expect(repointQuestion({ found: { file, target: other }, bundled: here })).toBeNull()
    } finally {
      chmodSync(bin, 0o755)
    }
  })
})

describe('the menu\'s item', () => {
  it('offers Install, which reaches the re-point, while Studio\'s link runs another copy\'s drivine, and Uninstall once it runs this one\'s', () => {
    const here = app('Applications/Drivine Studio.app').binary
    const other = app('Other/Drivine Studio.app').binary
    const targets = { system: join(root, 'sys', 'drivine'), user: join(root, 'user', 'drivine') }
    expect(menuState({ targets, bundled: here })).toEqual({ installed: null })
    linkCommand(targets.user, other)
    expect(menuState({ targets, bundled: here })).toEqual({ installed: null })
    linkCommand(targets.user, here)
    expect(menuState({ targets, bundled: here })).toEqual({ installed: targets.user })
    expect(menuState({ targets, bundled: null })).toBeNull()
  })
})

describe('a terminal\'s PATH', () => {
  it('tells whether a folder is on it', () => {
    expect(onPath('/usr/local/bin', '/usr/bin:/usr/local/bin/')).toBe(true)
    expect(onPath('/home/a/.local/bin', '/usr/bin:/bin')).toBe(false)
  })

  it('asks a shell started as a terminal starts one: a login shell on a Mac, not on Linux, whose login files a new terminal never reads', async () => {
    // A shell whose login files (as Ubuntu's ~/.profile, once ~/.local/bin is there) add a folder an interactive one doesn't.
    const shell = join(root, 'sh')
    writeFileSync(shell, '#!/bin/sh\ncase "$1" in *l*) PATH="/login-only:$PATH" ;; esac\nshift\nexec /bin/sh -c "$@"\n')
    chmodSync(shell, 0o755)
    const env = { SHELL: shell, PATH: '/usr/bin:/bin' }
    expect(await terminalPath({ env, platform: 'linux' })).toBe('/usr/bin:/bin')
    expect(await terminalPath({ env, platform: 'darwin' })).toBe('/login-only:/usr/bin:/bin')
  })

  it('gives the one line to add for the person\'s shell, never written', () => {
    expect(profileLine({ dir: '/Users/a/.local/bin', shell: '/bin/zsh', platform: 'darwin', home: '/Users/a' }))
      .toEqual({ file: '~/.zprofile', line: 'export PATH="$HOME/.local/bin:$PATH"' })
    expect(profileLine({ dir: '/home/a/.local/bin', shell: '/bin/bash', platform: 'linux', home: '/home/a' }).file).toBe('~/.bashrc')
    // A Linux terminal's zsh isn't a login shell: it reads ~/.zshrc, never ~/.zprofile.
    expect(profileLine({ dir: '/home/a/.local/bin', shell: '/usr/bin/zsh', platform: 'linux', home: '/home/a' }).file).toBe('~/.zshrc')
    expect(profileLine({ dir: '/Users/a/.local/bin', shell: '/bin/bash', platform: 'darwin', home: '/Users/a' }).file).toBe('~/.bash_profile')
    expect(profileLine({ dir: '/home/a/.local/bin', shell: '/usr/bin/fish', platform: 'linux', home: '/home/a' }))
      .toEqual({ file: '~/.config/fish/config.fish', line: 'fish_add_path ~/.local/bin' })
    expect(profileLine({ dir: '/home/a/.local/bin', shell: '/bin/dash', platform: 'linux', home: '/home/a' }).file).toBe('~/.profile')
  })

  it('reads the version the bundled drivine says', async () => {
    expect(await versionOf(app().binary)).toBe('drivine 10.0.0')
    expect(await versionOf(join(root, 'none'))).toBeNull()
  })
})
