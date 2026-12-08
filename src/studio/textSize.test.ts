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

  // A token Desk doesn't define (one it renamed, or a name misremembered) gives the fallback or nothing, silently: a
  // size written as var(--desk-text-size-body, 14px) stayed 14px at every text size. A token a Desk host sets, which
  // Desk reads but never defines, such as --desk-wallpaper (worlds#4659), is Desk's too: Desk's own CSS reads it.
  it('reads only the Desk tokens Desk defines, or reads as a host sets them', () => {
    const desk = join(__dirname, '../../node_modules/@liberation-data/desk/dist')
    const deskCss = [join(desk, 'desk.css'), ...readdirSync(join(desk, 'css')).filter(f => f.endsWith('.css')).map(f => join(desk, 'css', f))]
      .map(file => readFileSync(file, 'utf8')).join('\n')
    const studioCss = readdirSync(__dirname).filter(file => file.endsWith('.css')).map(file => readFileSync(join(__dirname, file), 'utf8'))
    const defined = new Set([
      ...[deskCss, ...studioCss].flatMap(css => [...css.matchAll(/(--desk-[\w-]+)\s*:/g)].map(m => m[1])),
      ...[...deskCss.matchAll(/var\(\s*(--desk-[\w-]+)/g)].map(m => m[1]),
    ])
    const read = new Set(studioCss.flatMap(css => [...css.matchAll(/var\(\s*(--desk-[\w-]+)/g)].map(m => m[1] as string)))
    expect([...read].filter(token => !defined.has(token))).toEqual([])
  })
})
