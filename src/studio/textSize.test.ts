import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Desk's one text scale (Settings -> Appearance, Text size) sizes every text through its tokens (--desk-text-*), so a
// font size written in px stays the size it was (#142). A size relative to its parent (em, %) follows the parent's.
describe("Studio's text", () => {
  it('is sized through Desk\'s text tokens, never in fixed px', () => {
    const dir = join(__dirname)
    const fixed = readdirSync(dir)
      .filter(file => file.endsWith('.css'))
      .flatMap(file => readFileSync(join(dir, file), 'utf8').split('\n').map((line, i) => ({ where: `${file}:${i + 1}`, line })))
      .filter(({ line }) => /font-size:\s*[\d.]+px/.test(line) || /\bfont:[^;]*\b[\d.]+px/.test(line))
      .map(({ where, line }) => `${where}: ${line.trim()}`)
    expect(fixed).toEqual([])
  })
})
