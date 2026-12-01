import { afterEach, describe, expect, it } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { aboutOptions, drivineVersion } from './about.cjs'

const made = []
const app = versions => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-about-'))
  made.push(dir)
  for (const [root, version] of Object.entries(versions)) {
    const at = path.join(dir, root, 'node_modules', '@liberation-data', 'drivine')
    fs.mkdirSync(at, { recursive: true })
    fs.writeFileSync(path.join(at, 'package.json'), JSON.stringify({ version }))
  }
  return dir
}
afterEach(() => made.splice(0).forEach(dir => fs.rmSync(dir, { recursive: true })))

describe('the About panel', () => {
  it('names the Drivine packaged with the server, over one installed beside it', () => {
    expect(drivineVersion(app({ '.next/standalone': '8.0.0', '.': '7.0.0' }), false)).toBe('8.0.0')
  })

  it('names the Drivine installed, in development, over an earlier build’s', () => {
    expect(drivineVersion(app({ '.next/standalone': '7.0.0', '.': '8.0.0' }), true)).toBe('8.0.0')
  })

  it('says no Drivine version when there is none to read', () => {
    expect(drivineVersion(app({}), false)).toBeNull()
    expect(aboutOptions('0.1.2', null).credits).toBe('')
  })

  it('shows the studio’s version and Drivine’s', () => {
    expect(aboutOptions('0.1.2', '8.0.0')).toEqual({
      applicationName: 'Drivine Studio', applicationVersion: '0.1.2', version: '', credits: 'Drivine 8.0.0',
    })
  })
})
