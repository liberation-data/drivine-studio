import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

// Plain node stands in for the app's Electron here. Each layout is made in a temporary folder laid out as a checkout
// with the app packaged inside it, and its folders are named node_modules, as require.resolve's paths search them.
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const script = join(root, 'scripts', 'check-native-modules.cjs')

let dir = null
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = null
})

const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })

// A repo's node_modules, and a packaged one below it: sharp in the one `sharp` names, and the folders `extra` names in
// the packaged one.
function layout({ sharp = 'packaged', extra = [] } = {}) {
  dir = mkdtempSync(join(tmpdir(), 'check-native-modules-'))
  const installed = join(dir, 'node_modules')
  const packaged = join(dir, 'dist', 'app', '.next', 'standalone', 'node_modules')
  mkdirSync(packaged, { recursive: true })
  mkdirSync(installed, { recursive: true })
  if (sharp) {
    const modules = sharp === 'packaged' ? packaged : installed
    const { dependencies } = JSON.parse(readFileSync(join(root, 'node_modules', 'sharp', 'package.json'), 'utf8'))
    for (const name of ['sharp', '@img', ...Object.keys(dependencies).filter(name => !name.startsWith('@img/'))])
      cpSync(join(root, 'node_modules', name), join(modules, name), { recursive: true, dereference: true })
  }
  for (const name of extra) mkdirSync(join(packaged, name), { recursive: true })
  return { packaged }
}

describe('check-native-modules', () => {
  it('exits 2 without the packaged node_modules', () => {
    expect(run().status).toBe(2)
  })

  it('passes when sharp loads from the package and no model runtime is there', () => {
    const { packaged } = layout()
    const { status, stdout } = run(packaged)
    expect(status).toBe(0)
    expect(stdout).toContain('no ONNX runtime or model library packaged')
  }, 20_000)

  it('fails when sharp is not in the package', () => {
    const { packaged } = layout({ sharp: null })
    expect(run(packaged).status).toBe(1)
  })

  it('fails when sharp loads from the repo above the package, as require.resolve finds it there', () => {
    const { packaged } = layout({ sharp: 'installed' })
    const { status, stdout } = run(packaged)
    expect(status).toBe(1)
    expect(stdout).toContain('::error::sharp loads')
  })

  it.each(['onnxruntime-node', 'onnxruntime-web', 'onnxruntime-common', '@huggingface/transformers'])('fails when %s is packaged', name => {
    const { packaged } = layout({ extra: [name] })
    const { status, stdout } = run(packaged)
    expect(status).toBe(1)
    expect(stdout).toContain(`::error::${name} is in the packaged app`)
  }, 20_000)
})
