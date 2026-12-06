import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { infoOf, pageInfoOf } from './App'

describe("the Settings window's (i)", () => {
  it('speaks of Appearance on its own, and not where a Desk host gives the theme', () => {
    expect(renderToStaticMarkup(infoOf('settings', null, false))).toContain('Appearance')
    expect(renderToStaticMarkup(infoOf('settings', null, true))).not.toContain('Appearance')
    expect(renderToStaticMarkup(infoOf('settings', null, true))).toContain('Icons')
    expect(pageInfoOf('settings', false)).toMatch(/^Appearance, and each label's icon/)
    expect(pageInfoOf('settings', true)).toMatch(/^Each label's icon/)
  })
})
