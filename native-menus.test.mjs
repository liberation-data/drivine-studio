import { describe, expect, it, vi } from 'vitest'
import { menuTemplate, offMacKey, rebuildsBar, showsSublabels, studioItems, whileClosed } from './native-menus.cjs'

describe('showsSublabels', () => {
  it('is true on a Mac from macOS 14.4, where Electron draws a sublabel', () => {
    expect(['14.4', '14.4.1', '15.0', '26.1'].map(v => showsSublabels('darwin', v))).toEqual([true, true, true, true])
    expect(['13.6', '14.3.1', '14'].map(v => showsSublabels('darwin', v))).toEqual([false, false, false])
    expect(showsSublabels('linux', '15.0')).toBe(false)
  })
})

describe('studioItems', () => {
  const down = { type: 'item', id: '1:A', label: 'A', enabled: false, checked: true, detail: 'Neo4j · not running' }

  it('puts a detail under the label as a sublabel, greyed out and checked as the page says', () => {
    const [item] = studioItems([down], () => {})
    expect(item).toMatchObject({ label: 'A', sublabel: 'Neo4j · not running', enabled: false, type: 'checkbox', checked: true })
  })

  it('puts a detail after the label on a Mac that shows no sublabel, so a greyed-out connection still says why', () => {
    const [item] = studioItems([down], () => {}, { sublabels: false })
    expect(item.label).toBe('A (Neo4j · not running)')
    expect(item).not.toHaveProperty('sublabel')
  })

  it('leaves an item without a detail as it is, and tells choose the id of the item clicked', () => {
    const choose = vi.fn()
    const [item, separator] = studioItems([{ type: 'item', id: '0:New', label: 'New', enabled: true, accelerator: 'CmdOrCtrl+N' }, { type: 'separator' }], choose)
    expect(item).not.toHaveProperty('sublabel')
    expect(item).toMatchObject({ label: 'New', enabled: true, accelerator: 'CmdOrCtrl+N' })
    expect(separator).toEqual({ type: 'separator' })
    item.click()
    expect(choose).toHaveBeenCalledWith('0:New')
  })

  it('keeps an item checked as the page says when clicked, as Electron flips a checkbox before its click and the page may draw nothing new', () => {
    const [item] = studioItems([{ type: 'item', id: '1:A', label: 'A', enabled: true, checked: true }], () => {})
    // As Electron's MenuItem does: the checked flag flipped, then click(menuItem).
    const drawn = { checked: false }
    item.click(drawn)
    expect(drawn.checked).toBe(true)
  })
})

describe('studioItems labels', () => {
  it('doubles an &, which Electron would take for the key that opens the item and drop', () => {
    const [plain, detailed] = studioItems([
      { type: 'item', id: '1:R&D', label: 'R&D', enabled: true },
      { type: 'item', id: '1:Q', label: 'Q', enabled: true, detail: 'A & B' },
    ], () => {}, { sublabels: false })
    expect(plain.label).toBe('R&&D')
    expect(detailed.label).toBe('Q (A && B)')
  })
})

describe('menuTemplate', () => {
  const item = (id, label) => ({ type: 'item', id, label, enabled: true })
  const menus = [
    { label: 'Drivine Studio', app: true, items: [item('0:About Drivine Studio', 'About Drivine Studio'), item('0:Settings…', 'Settings…')] },
    { label: 'File', app: false, items: [item('1:Open…', 'Open…')] },
    { label: 'Query', app: false, items: [item('2:Run', 'Run')] },
    { label: 'Window', app: false, items: [item('3:Arrange', 'Arrange')] },
    { label: 'R&D', app: false, status: true, items: [item('4:R&D', 'R&D')] },
  ]
  const template = platform => menuTemplate({ platform, name: 'Drivine Studio', menus, items: list => list.map(i => ({ label: i.label, id: i.id })), showLog: () => {} })
  const labels = menu => menu.submenu.map(i => i.label ?? i.role ?? i.type)

  it.each(['linux', 'win32'])('on %s leads with the app’s menu, the page’s items in it, and ends with the status menu, as the page drew them (#134)', platform => {
    const bar = template(platform)
    expect(bar.map(menu => menu.label)).toEqual(['Drivine Studio', 'File', 'Edit', 'View', 'Query', 'Window', 'R&&D'])
    expect(labels(bar[0])).toEqual(['About Drivine Studio', 'Settings…', 'separator', 'Open Log File', 'separator', 'quit'])
    expect(bar.at(-1).submenu).toEqual([{ label: 'R&D', id: '4:R&D' }])
    expect(labels(bar[5])).toEqual(['Arrange', 'separator', 'minimize', 'zoom', 'close'])
  })

  it('on a Mac keeps the status menu out of the menu bar, a menu bar extra of its own, and the app menu the Mac’s, with the page’s About for the Mac’s own (#156)', () => {
    const bar = template('darwin')
    expect(bar.map(menu => menu.label)).toEqual(['Drivine Studio', 'File', 'Edit', 'View', 'Query', 'Window'])
    expect(labels(bar[0])).toEqual([
      'About Drivine Studio', 'Settings…', 'separator', 'Open Log File', 'separator',
      'services', 'separator', 'hide', 'hideOthers', 'unhide', 'separator', 'quit',
    ])
  })

  it('has the app’s own menus before the page has sent any', () => {
    expect(template('linux').length).toBe(7)
    expect(menuTemplate({ platform: 'linux', name: 'Drivine Studio', menus: [], items: () => [], showLog: () => {} }).map(menu => menu.label))
      .toEqual(['Drivine Studio', 'Edit', 'View', 'Window'])
  })
})

describe('rebuildsBar', () => {
  const win = {}
  const drawn = { win, bar: '[bar]', status: '{"a":1}' }

  it('builds the bar again when the window or its menus change, on every system', () => {
    for (const platform of ['darwin', 'linux']) {
      expect(rebuildsBar(drawn, { ...drawn, win: {} }, platform)).toBe(true)
      expect(rebuildsBar(drawn, { ...drawn, bar: '[other]' }, platform)).toBe(true)
      expect(rebuildsBar(drawn, { ...drawn }, platform)).toBe(false)
    }
  })

  it('builds it again for a status change only off a Mac, where the status menu is in the bar', () => {
    const next = { ...drawn, status: '{"a":2}' }
    expect(rebuildsBar(drawn, next, 'darwin')).toBe(false)
    expect(rebuildsBar(drawn, next, 'linux')).toBe(true)
    expect(rebuildsBar(drawn, next, 'win32')).toBe(true)
  })
})

describe('whileClosed', () => {
  const now = fn => fn()

  it('applies a value at once while the menu is closed', () => {
    const apply = vi.fn()
    whileClosed(apply, now).set('a')
    expect(apply).toHaveBeenCalledWith('a')
  })

  it('holds what it is given while the menu is open, and applies only the latest once it closes', () => {
    const apply = vi.fn()
    const menu = whileClosed(apply, now)
    menu.opened()
    menu.set('b')
    menu.set('c')
    expect(apply).not.toHaveBeenCalled()
    menu.closed()
    expect(apply.mock.calls).toEqual([['c']])
    menu.closed()
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('applies nothing on closing when nothing came while it was open, nor when it opened again first', () => {
    const apply = vi.fn()
    const later = []
    const menu = whileClosed(apply, fn => later.push(fn))
    menu.opened()
    menu.closed()
    later.shift()()
    expect(apply).not.toHaveBeenCalled()
    menu.opened()
    menu.set('d')
    menu.closed()
    menu.opened()
    later.shift()()
    expect(apply).not.toHaveBeenCalled()
    menu.closed()
    later.shift()()
    expect(apply.mock.calls).toEqual([['d']])
  })

  it('drops what was held when a later value comes after closing but before the held one is applied', () => {
    const apply = vi.fn()
    const later = []
    const menu = whileClosed(apply, fn => later.push(fn))
    menu.opened()
    menu.set('old')
    menu.closed()
    menu.set('new')
    later.shift()()
    expect(apply.mock.calls).toEqual([['new']])
  })
})

describe('offMacKey', () => {
  const key = (k, mods = {}) => ({ type: 'keyDown', key: k, control: false, shift: false, alt: false, meta: false, ...mods })

  it('answers the keys the native bar answered, with no menu bar off a Mac (#162)', () => {
    expect(offMacKey(key('q', { control: true }))).toBe('quit')
    expect(offMacKey(key('r', { control: true }))).toBe('reload')
    expect(offMacKey(key('R', { control: true, shift: true }))).toBe('forceReload')
    expect(offMacKey(key('I', { control: true, shift: true }))).toBe('toggleDevTools')
    expect(offMacKey(key('0', { control: true }))).toBe('resetZoom')
    expect(offMacKey(key('=', { control: true }))).toBe('zoomIn')
    expect(offMacKey(key('+', { control: true, shift: true }))).toBe('zoomIn')
    expect(offMacKey(key('-', { control: true }))).toBe('zoomOut')
    expect(offMacKey(key('F11'))).toBe('togglefullscreen')
  })

  it('leaves the page every other key: its own shortcuts, typing, and a key let go', () => {
    for (const k of [key('q'), key('i', { control: true }), key(',', { control: true }), key('s', { control: true }), key('o', { control: true }),
      key('q', { control: true, shift: true }), key('q', { control: true, alt: true }), key('r', { meta: true }), key('F11', { control: true }),
      { ...key('q', { control: true }), type: 'keyUp' }]) {
      expect(offMacKey(k)).toBeNull()
    }
    expect(offMacKey(undefined)).toBeNull()
  })
})
