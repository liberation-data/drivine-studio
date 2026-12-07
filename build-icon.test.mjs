import { readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The icon a Desk host such as Worlds shows in its dock is the app's build/icon.png, read from the installed app and
// inlined: a host takes one of at most 256 KB, and shows none past it. The packages' own is the 1024px one.
const MAX_HOSTED_ICON = 256 * 1024

/** A PNG's width and height, from its header. */
const size = file => {
  const png = readFileSync(file)
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

describe('the app icons', () => {
  it('is one a host shows: build/icon.png within its 256 KB', () => {
    expect(statSync('build/icon.png').size).toBeLessThanOrEqual(MAX_HOSTED_ICON)
    expect(size('build/icon.png')).toEqual({ width: 512, height: 512 })
  })

  it('packages the 1024px icon', () => {
    expect(JSON.parse(readFileSync('package.json', 'utf8')).build.icon).toBe('build/icon-1024.png')
    expect(size('build/icon-1024.png')).toEqual({ width: 1024, height: 1024 })
  })
})
