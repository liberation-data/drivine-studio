import { describe, expect, it, vi } from 'vitest'
import { menuTemplate, offMacKey, rebuildsBar, runKey, showsSublabels, studioItems, whileClosed } from './native-menus.cjs'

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
  const template = () => menuTemplate({ name: 'Drivine Studio', menus, items: list => list.map(i => ({ label: i.label, id: i.id })), showLog: () => {} })
  const labels = menu => menu.submenu.map(i => i.label ?? i.role ?? i.type)

  it('keeps the status menu out of the Mac’s menu bar, a menu bar extra of its own, and the app menu the Mac’s, with the page’s About for the Mac’s own (#156)', () => {
    const bar = template()
    expect(bar.map(menu => menu.label)).toEqual(['Drivine Studio', 'File', 'Edit', 'View', 'Query', 'Window'])
    expect(labels(bar[0])).toEqual([
      'About Drivine Studio', 'Settings…', 'separator', 'Open Log File', 'separator',
      'services', 'separator', 'hide', 'hideOthers', 'unhide', 'separator', 'quit',
    ])
    expect(labels(bar[5])).toEqual(['Arrange', 'separator', 'minimize', 'zoom', 'separator', 'front', 'separator', 'window'])
  })

  it('has the app’s own menus before the page has sent any', () => {
    expect(menuTemplate({ name: 'Drivine Studio', menus: [], items: () => [], showLog: () => {} }).map(menu => menu.label))
      .toEqual(['Drivine Studio', 'Edit', 'View', 'Window'])
  })
})

describe('rebuildsBar', () => {
  const win = {}
  const drawn = { win, bar: '[bar]', status: '{"a":1}' }

  it('builds the bar again when the window or its menus change', () => {
    expect(rebuildsBar(drawn, { ...drawn, win: {} })).toBe(true)
    expect(rebuildsBar(drawn, { ...drawn, bar: '[other]' })).toBe(true)
    expect(rebuildsBar(drawn, { ...drawn })).toBe(false)
  })

  it('doesn’t for a status change alone, the menu bar extra’s', () => {
    expect(rebuildsBar(drawn, { ...drawn, status: '{"a":2}' })).toBe(false)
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

  it('answers them on a layout that types no Latin letter there, by the key pressed (#188)', () => {
    // Russian: the keys printed Q, R and I type й, к and ш.
    expect(offMacKey(key('й', { control: true, code: 'KeyQ' }))).toBe('quit')
    expect(offMacKey(key('к', { control: true, code: 'KeyR' }))).toBe('reload')
    expect(offMacKey(key('К', { control: true, shift: true, code: 'KeyR' }))).toBe('forceReload')
    expect(offMacKey(key('Ш', { control: true, shift: true, code: 'KeyI' }))).toBe('toggleDevTools')
    // Greek: the key printed Q types ;.
    expect(offMacKey(key(';', { control: true, code: 'KeyQ' }))).toBe('quit')
    // AZERTY: the key printed 0 types à.
    expect(offMacKey(key('à', { control: true, code: 'Digit0' }))).toBe('resetZoom')
    // Czech: the key printed 0 types é, and the one printed 2 types ě, which is no key of these.
    expect(offMacKey(key('é', { control: true, code: 'Digit0' }))).toBe('resetZoom')
    expect(offMacKey(key('ě', { control: true, code: 'Digit2' }))).toBeNull()
    // The keypad's + and - and 0 type them, as on the native bar.
    expect(offMacKey(key('+', { control: true, code: 'NumpadAdd' }))).toBe('zoomIn')
    expect(offMacKey(key('-', { control: true, code: 'NumpadSubtract' }))).toBe('zoomOut')
    expect(offMacKey(key('0', { control: true, code: 'Numpad0' }))).toBe('resetZoom')
  })

  it('keeps a Latin layout\'s own letters, wherever its keys are (#188)', () => {
    // AZERTY: the key where US has Q types a, and the key where US has - types ).
    expect(offMacKey(key('a', { control: true, code: 'KeyQ' }))).toBeNull()
    expect(offMacKey(key('q', { control: true, code: 'KeyA' }))).toBe('quit')
    expect(offMacKey(key(')', { control: true, code: 'Minus' }))).toBeNull()
    expect(offMacKey(key('-', { control: true, code: 'Digit6' }))).toBe('zoomOut')
    // Dvorak: the key where US has R types p.
    expect(offMacKey(key('p', { control: true, code: 'KeyR' }))).toBeNull()
    // A key that types nothing of these, and has no letter or digit, stays the page's.
    expect(offMacKey(key('ж', { control: true, code: 'Semicolon' }))).toBeNull()
    // A key an input method or a dead key holds types no character yet: it is not the letter printed on it.
    expect(offMacKey(key('Process', { control: true, code: 'KeyQ', isComposing: true }))).toBeNull()
    expect(offMacKey(key('Dead', { control: true, code: 'KeyR' }))).toBeNull()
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

describe('runKey', () => {
  const window = () => {
    let zoom = 0
    let full = false
    const contents = {
      reload: vi.fn(), reloadIgnoringCache: vi.fn(), toggleDevTools: vi.fn(),
      getZoomLevel: () => zoom, setZoomLevel: vi.fn(level => { zoom = level }),
    }
    return { webContents: contents, isFullScreen: () => full, setFullScreen: vi.fn(f => { full = f }) }
  }

  it('does what the native bar’s role did for each key offMacKey names (#162)', () => {
    const win = window()
    const quit = vi.fn()
    for (const action of ['reload', 'forceReload', 'toggleDevTools', 'zoomIn', 'zoomIn', 'zoomOut', 'togglefullscreen']) runKey(win, action, quit)
    expect(win.webContents.reload).toHaveBeenCalledTimes(1)
    expect(win.webContents.reloadIgnoringCache).toHaveBeenCalledTimes(1)
    expect(win.webContents.toggleDevTools).toHaveBeenCalledTimes(1)
    expect(win.webContents.setZoomLevel.mock.calls).toEqual([[0.5], [1], [0.5]])
    expect(win.setFullScreen).toHaveBeenCalledWith(true)
    expect(quit).not.toHaveBeenCalled()
    runKey(win, 'resetZoom', quit)
    expect(win.webContents.getZoomLevel()).toBe(0)
    runKey(win, 'quit', quit)
    expect(quit).toHaveBeenCalledTimes(1)
  })
})
