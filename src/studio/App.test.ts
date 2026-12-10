import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WINDOW_SIZES } from '@liberation-data/desk'
import { infoOf, LIMITS, pageInfoOf } from './App'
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

describe('the size each window opens at the first time (#211, #222)', () => {
  it("opens the forms and Files at Desk's size for a document, and keeps their minimums", () => {
    for (const id of ['connections', 'settings', 'files']) expect(LIMITS[id]).toMatchObject(WINDOW_SIZES.document)
    expect(LIMITS.connections).toMatchObject({ minWidth: 560, minHeight: 360 })
    expect(LIMITS.settings).toMatchObject({ minWidth: 760, minHeight: 400 })
    expect(LIMITS.files).toMatchObject({ minWidth: 640, minHeight: 360 })
  })

  it("opens Explore and Cypher at Desk's size for a workspace, and keeps their minimums", () => {
    for (const id of ['explore', 'cypher']) expect(LIMITS[id]).toMatchObject(WINDOW_SIZES.workspace)
    expect(LIMITS.explore).toMatchObject({ minWidth: 640, minHeight: 360 })
    expect(LIMITS.cypher).toMatchObject({ minWidth: 520, minHeight: 360 })
  })
})
