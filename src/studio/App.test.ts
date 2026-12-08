import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { infoOf, pageInfoOf } from './App'
import type { StudioConnection } from './database'

describe("the Settings window's (i)", () => {
  it('speaks of Appearance on its own, and not where a Desk host gives the theme', () => {
    expect(renderToStaticMarkup(infoOf('settings', null, false))).toContain('Appearance')
    expect(renderToStaticMarkup(infoOf('settings', null, true))).not.toContain('Appearance')
    expect(renderToStaticMarkup(infoOf('settings', null, true))).toContain('Icons')
    expect(pageInfoOf('settings', false)).toMatch(/^Appearance, and each label's icon/)
    expect(pageInfoOf('settings', true)).toMatch(/^Each label's icon/)
  })
})

describe("the Cypher window's (i)", () => {
  const own = { id: 'a', name: 'Mine', type: 'NEO4J', host: 'localhost', source: 'studio', hasPassword: false } as StudioConnection
  it('points at Allow writes on a connection of the person\'s own, and not on the one the studio was given, which has none to turn on', () => {
    expect(renderToStaticMarkup(infoOf('cypher', own, false))).toContain('turn on Allow writes')
    const given = renderToStaticMarkup(infoOf('cypher', { ...own, id: 'environment', name: 'World graph (read-only)', source: 'environment' }, true))
    expect(given).toContain('World graph (read-only) is read-only by design')
    expect(given).not.toContain('Allow writes')
  })
})
