import { describe, expect, it, vi } from 'vitest'
import { dockItem, dockSeparator, menuAction, menuCommand, menuSeparator } from '@liberation-data/desk/react'
import type { Menu } from '@liberation-data/desk/react'
import { remembered, sectionsOf } from './Settings'
import { dockImages, dockWithDesksSettings, menusLessAboutAndSettings, iconSvg, studioApp, studioFacts, withImages } from './hostedDesk'

const LABELS = { about: 'About Drivine Studio', settings: 'Settings…' }

describe('studioApp', () => {
  it('names the studio, and lists its own Settings sections but Appearance, which the host’s theme has, for its own window to draw', () => {
    const open = vi.fn()
    const app = studioApp({ open, hosted: true })
    expect(app.name).toBe('Drivine Studio')
    expect(app.settings?.sections?.map(s => [s.id, s.title, s.content])).toEqual([['icons', 'Icons', null]])
    app.settings?.open?.('icons')
    expect(open).toHaveBeenCalledWith('icons')
  })

  it("wears the host's theme, as an app beside the primary", () => {
    expect(studioApp({ open: () => undefined, hosted: true }).themeFromHost).toBe(true)
  })

  it('links to Drivine and to its source', () => {
    expect(studioApp({ open: () => undefined, hosted: true }).links?.map(l => l.url)).toEqual(['https://drivine.org/', 'https://github.com/liberation-data/drivine-studio'])
  })

  it("says the studio's version and Drivine's for a bug report", () => {
    expect(studioFacts()[0]?.facts.map(f => f.name)).toEqual(['Drivine Studio', 'Drivine'])
  })
})

describe('menusLessAboutAndSettings', () => {
  const studio = (items: Menu['items']): Menu => ({ id: 'studio', label: 'Drivine Studio', emphasis: true, items })

  it("leaves out About and Settings…, which the host's frame has, and the rule they leave at the top", () => {
    const [menu] = menusLessAboutAndSettings([studio([
      menuAction(LABELS.about, () => undefined), menuSeparator(), menuCommand(LABELS.settings, 'studio.settings'), menuAction('Reload Connections', () => undefined),
    ])], LABELS)
    expect((menu?.items as readonly { label?: string }[]).map(i => i.label)).toEqual(['Reload Connections'])
  })

  it('leaves no rule at the top and no two together, where the removed items were between rules', () => {
    const [menu] = menusLessAboutAndSettings([studio([
      menuAction(LABELS.about, () => undefined), menuSeparator(), menuCommand(LABELS.settings, 'studio.settings'), menuSeparator(),
      menuAction('Reset Sample Graph', () => undefined), menuSeparator(), menuAction('Download', () => undefined),
    ])], LABELS)
    expect((menu?.items as readonly { type: string; label?: string }[]).map(i => i.label ?? i.type)).toEqual(['Reset Sample Graph', 'separator', 'Download'])
  })

  it('keeps every other menu as it is', () => {
    const other: Menu = { id: 'window', label: 'Window', items: [menuAction(LABELS.settings, () => undefined)] }
    expect(menusLessAboutAndSettings([other], LABELS)).toEqual([other])
  })
})

describe('the dock, hosted', () => {
  const entries = [dockItem({ id: 'cypher', label: 'Cypher', icon: null }), dockSeparator('kept'), dockItem({ id: 'settings', label: 'Settings', icon: null })]

  it("gives the studio's Settings item to the host, as desk's place for Settings", () => {
    const shown = dockWithDesksSettings(entries)
    expect(shown[0]).toBe(entries[0])
    expect(shown[2]).toMatchObject({ type: 'settings', id: 'settings' })
  })

  it('puts each picture on its item, and leaves an item without one to be drawn as its label', () => {
    const shown = withImages(entries, { cypher: 'data:image/png;base64,AA' })
    expect(shown[0]).toMatchObject({ id: 'cypher', image: 'data:image/png;base64,AA' })
    expect(shown[2]).not.toHaveProperty('image')
  })
})

describe('the pictures', () => {
  it('draws a line icon as standalone SVG in the ink given, with its attributes escaped', () => {
    const svg = iconSvg('M4 20V10', 'rgb(1 2 3)', 64)
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(svg).toContain('width="64" height="64"')
    expect(svg).toContain('stroke="rgb(1 2 3)"')
    expect(svg).toContain('<path d="M4 20V10"/>')
    expect(iconSvg('M0 0', '"><script>')).not.toContain('"><script>')
  })

  it('leaves out an icon that would not draw, so the host draws its label', async () => {
    const draw = vi.fn(async (svg: string) => (svg.includes('M1') ? 'data:image/png;base64,AA' : null))
    expect(await dockImages({ files: 'M1 1', cypher: 'M2 2' }, '#000', draw)).toEqual({ files: 'data:image/png;base64,AA' })
    expect(draw).toHaveBeenCalledTimes(2)
  })
})

describe('the Settings sections, hosted', () => {
  it('leaves out Appearance where a host gives the theme, and Containers where it runs none (#193)', () => {
    expect(sectionsOf(true)).toEqual(['icons'])
    expect(sectionsOf(false)).toEqual(['appearance', 'icons', 'containers'])
    // In a browser's page there is no server of the studio's to run containers.
    expect(sectionsOf(false, false)).toEqual(['appearance', 'icons'])
  })

  it('opens on the first section there is, where none was used last', () => {
    expect(remembered(sectionsOf(true))).toBe('icons')
    expect(remembered()).toBe('appearance')
  })
})

describe('studioApp on its own', () => {
  const app = studioApp({ open: () => undefined, hosted: false })

  it('has the Drivine cow for About to draw (#156)', () => {
    expect((app.icon as { props: { className: string; 'aria-label': string } }).props).toMatchObject({ className: 'studio-about-cow', 'aria-label': 'The Drivine cow' })
  })

  it('keeps Appearance among its Settings, and its own theme', () => {
    expect(app.settings?.sections?.map(s => s.id)).toEqual(sectionsOf(false))
    expect(app.themeFromHost).toBeUndefined()
  })
})
