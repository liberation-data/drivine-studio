import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { newer, updated } from './update-drivine.mjs'

const DRIVINE = '@liberation-data/drivine'
const COMPILER = '@liberation-data/drivine-cypher-compiler'
const pkg = { name: 'drivine-studio', version: '0.2.9', dependencies: { react: '19.0.0', [DRIVINE]: '^8.0.0', [COMPILER]: '0.54.2' } }
const release = (version, compiler = '0.55.0') => ({ version, dependencies: { pg: '^8', [COMPILER]: compiler } })

describe('moving Studio to the latest Drivine', () => {
  it('takes the release, the compiler it names, and a patch of Studio, and nothing else', () => {
    expect(updated(pkg, '8.0.0', release('8.1.0'))).toEqual({
      ...pkg, version: '0.2.10', dependencies: { react: '19.0.0', [DRIVINE]: '^8.1.0', [COMPILER]: '0.55.0' },
    })
  })

  it('does nothing where Studio has it, or a later one', () => {
    expect(updated(pkg, '8.0.0', release('8.0.0'))).toBeNull()
    expect(updated(pkg, '8.1.0', release('8.0.9'))).toBeNull()
  })

  it('compares versions as numbers', () => {
    expect(newer('8.10.0', '8.9.9')).toBe(true)
    expect(newer('8.9.9', '8.10.0')).toBe(false)
    expect(newer('10.0.0', '9.9.9')).toBe(true)
    expect(newer('8.0.0', '8.0.0')).toBe(false)
  })

  it('refuses a pre-release, or a version that is none', () => {
    for (const version of ['9.0.0-rc.1', '9', '', undefined, '9.0.0; rm -rf /', '9.0.0\n']) {
      expect(() => updated(pkg, '8.0.0', release(version))).toThrow('Not a released version')
    }
  })

  it('refuses a compiler not named exactly, as Studio must run the one Drivine does', () => {
    for (const compiler of ['^0.55.0', undefined]) {
      expect(() => updated(pkg, '8.0.0', { version: '8.1.0', dependencies: { [COMPILER]: compiler } })).toThrow('Not a released version')
    }
  })

  it('finds Studio on the compiler its Drivine names now', () => {
    const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')).packages
    const named = lock[`node_modules/${DRIVINE}`].dependencies[COMPILER]
    expect(lock[''].dependencies[COMPILER]).toBe(named)
    expect(lock[`node_modules/${COMPILER}`].version).toBe(named)
  })
})
