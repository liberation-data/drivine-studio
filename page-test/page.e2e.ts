import { expect, test as base } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

/** Each test ends with what the page must never do checked: an error, a refusal by its policy, or a request elsewhere. */
const test = base.extend<{ studio: Page }>({
  studio: async ({ page, baseURL }, use) => {
    const wrong: string[] = []
    page.on('pageerror', e => wrong.push(`error: ${e.message}`))
    page.on('console', m => {
      // SQLite says each statement it refuses on the console, the tests' own among them.
      // Firefox's automation agent, not the page, says a download it cut short when a test leaves the page.
      if (m.type() === 'error' && !/sqlite3_step/.test(m.text()) && !/^\[JavaScript Error: "NS_BINDING_ABORTED: " \{file: "chrome:\/\/juggler\//.test(m.text())) wrong.push(`console: ${m.text()}`)
    })
    page.on('request', r => {
      if (!/^(data|blob):/.test(r.url()) && !r.url().startsWith(baseURL!)) wrong.push(`asked elsewhere: ${r.url()}`)
    })
    page.on('response', r => {
      if (r.status() >= 400) wrong.push(`${r.status()} ${r.url()}`)
    })
    await page.goto('./')
    await use(page)
    expect(wrong).toEqual([])
  },
})

const editor = (page: Page) => page.locator('.cm-content')
const dock = (page: Page, name: string) => page.locator('[aria-label="Studio dock"]').getByRole('button', { name, exact: true })
const open = async (page: Page, name: string) => dock(page, name).click()
const menu = async (page: Page, name: string, item: string) => {
  await page.getByText(name, { exact: true }).first().click()
  await page.getByRole('menuitem', { name: new RegExp(`^${item}`) }).click()
}
async function cypher(page: Page, statement: string) {
  await editor(page).click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText(statement)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Run', exact: true }).click()
}
const ran = (page: Page) => expect(page.getByText(/^\d+ rows? in \d+ ms( · ran, and committed)?$/)).toBeVisible({ timeout: 20_000 })

/** A page one of whose files is gone, as after a deploy, or that is refused what it needs: nothing of it is the page's error to make. */
const opened = async (page: Page, gone: string) => {
  await page.route(gone, route => route.fulfill({ status: 404, body: '' }))
  await page.goto('./')
}

/** How much of it is drawn: its distinct colours, and the share of it that isn't the commonest, as pixels of a picture. */
async function drawn(page: Page, it: Locator | Page) {
  const png = (await it.screenshot()).toString('base64')
  return page.evaluate(async data => {
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    const { data: px } = context.getImageData(0, 0, bitmap.width, bitmap.height)
    const seen = new Map<number, number>()
    for (let i = 0; i < px.length; i += 4) {
      const colour = ((px[i]! >> 3) << 10) | ((px[i + 1]! >> 3) << 5) | (px[i + 2]! >> 3)
      seen.set(colour, (seen.get(colour) ?? 0) + 1)
    }
    const commonest = Math.max(...seen.values())
    return { colours: seen.size, other: 1 - commonest / (px.length / 4) }
  }, png)
}
/** Where it is, which must be in the window and as large as said. */
async function placed(page: Page, it: Locator, width: number, height: number) {
  const box = (await it.boundingBox())!
  const { width: w, height: h } = page.viewportSize()!
  expect(box, 'is in the page').not.toBeNull()
  expect([box.x >= -1, box.y >= -1, box.x + box.width <= w + 1, box.y + box.height <= h + 1], JSON.stringify(box)).toEqual([true, true, true, true])
  expect(box.width, 'its width').toBeGreaterThanOrEqual(width)
  expect(box.height, 'its height').toBeGreaterThanOrEqual(height)
}

const DOWNLOAD = 'https://drivine.org/#get-studio'

test('says what it is, and where to go for data of one’s own, with no way to open a file', async ({ studio: page }) => {
  await expect(page.getByText(/Runs entirely in your browser/)).toBeVisible()
  await expect(page.getByText(/Alpha\./)).toBeVisible()
  const link = page.getByRole('link', { name: 'Download Drivine Studio', exact: true })
  await expect(page.getByText(/^Want to use your own data\?/)).toBeVisible()
  await expect(link).toHaveAttribute('href', DOWNLOAD)
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  // In the words' own colour: a browser's blue isn't read over the picture behind.
  const colour = (it: Locator) => it.evaluate(e => getComputedStyle(e).color)
  expect(await colour(link)).toBe(await colour(page.getByText(/^Want to use your own data\?/)))
  // The menu's stays once a window is open, where the desk's own words are gone.
  await page.evaluate(() => { window.open = (...given) => { Object.assign(window, { asked: given }); return null } })
  await open(page, 'Cypher')
  await menu(page, 'Drivine Studio', 'Download Drivine Studio')
  expect(await page.evaluate(() => (window as unknown as { asked: string[] }).asked)).toEqual([DOWNLOAD, '_blank', 'noopener,noreferrer'])
  await expect(page.locator('input[type=file]')).toHaveCount(0)
})

test('opens no file dropped on it, in the editor or the desk, and still takes text', async ({ studio: page }) => {
  const drop = (selector: string, kind: 'file' | 'text') => page.locator(selector).first().evaluate((e, kind) => {
    const data = new DataTransfer()
    if (kind === 'file') data.items.add(new File(['RETURN 42 AS mine'], 'mine.cypher', { type: 'text/plain' }))
    else data.setData('text/plain', 'RETURN 7 AS text')
    const { left, top } = e.getBoundingClientRect()
    const at = { bubbles: true, cancelable: true, composed: true, dataTransfer: data, clientX: left + 5, clientY: top + 5 }
    // Refused both as it is over the page and as it is let go: a browser opens the file in the page's place otherwise.
    return ['dragenter', 'dragover', 'drop'].map(type => !e.dispatchEvent(new DragEvent(type, at)))
  }, kind)
  expect(await drop('.studio-screen', 'file')).toEqual([true, true, true])
  await open(page, 'Cypher')
  await editor(page).click()
  const before = await editor(page).innerText()
  expect(await drop('.cm-content', 'file')).toEqual([true, true, true])
  // The editor reads a file in its own time, so it is given some.
  await page.waitForTimeout(500)
  expect(await editor(page).innerText()).toBe(before)
  await drop('.cm-content', 'text')
  await expect(editor(page)).toContainText('RETURN 7 AS text')
})

test('fills the window, and is drawn', async ({ studio: page }) => {
  await expect(page.getByText(/A sample sandbox to try Cypher/)).toBeVisible()
  await placed(page, page.locator('.studio'), 1200, 800)
  await placed(page, page.locator('.studio-screen'), 1200, 700)
  // The dock stands in the middle of the side, all of it.
  for (const name of ['Files', 'Cypher', 'Settings']) await placed(page, dock(page, name), 30, 30)
  // The desk's picture, not a blank.
  expect((await drawn(page, page)).colours).toBeGreaterThan(60)
})

test('offers what a page can be, and nothing that needs a server', async ({ studio: page }) => {
  for (const name of ['Explore', 'Connections']) await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
  await page.getByText('Window', { exact: true }).first().click()
  const items = await page.getByRole('menuitem').allInnerTexts()
  expect(items.length).toBeGreaterThan(3)
  expect(items.filter(it => /Explore|Connections/.test(it))).toEqual([])
  await page.keyboard.press('Escape')
  await open(page, 'Files')
  await expect(page.getByRole('button', { name: 'New Folder' })).toBeVisible()
  expect(await page.locator('body').innerText()).not.toMatch(/Model Files|Link Folder/)
  await open(page, 'Cypher')
  await editor(page).click()
  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.getByRole('dialog')).toContainText('in this browser')
  await expect(page.getByRole('dialog')).not.toContainText('home')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
})

test('draws a graph, with its icons', async ({ studio: page }) => {
  await open(page, 'Cypher')
  await cypher(page, 'MATCH (p:Person)-[r:ACTED_IN]->(m:Movie) RETURN p, r, m')
  await ran(page)
  await expect(page.getByText('11 rows in', { exact: false })).toBeVisible()
  const canvas = page.locator('canvas').last()
  await placed(page, canvas, 600, 250)
  // Nodes, their names and the lines between them: a blank canvas has one colour.
  // What lies over the canvas is hidden, as the legend and the controls have colours of their own.
  const alone = await page.addStyleTag({ content: '* { visibility: hidden !important } canvas { visibility: visible !important }' })
  await expect.poll(async () => (await drawn(page, canvas)).colours, { timeout: 15_000 }).toBeGreaterThan(25)
  await alone.evaluate(e => (e as HTMLElement).remove())
  await placed(page, editor(page), 600, 20)
  const icon = page.locator('.studio-swatch-icon').first()
  await expect(icon).toBeVisible()
  expect(await icon.evaluate(e => getComputedStyle(e).maskImage || getComputedStyle(e).webkitMaskImage)).toMatch(/\/studio\/icons\/[a-z-]+\.svg/)
})

test('writes, reads what was written, and goes back when told to', async ({ studio: page }) => {
  await open(page, 'Cypher')
  const cell = page.locator('td .studio-cell')
  await cypher(page, "CREATE (c:Cat {name: 'Tom'}) RETURN 1 AS one")
  await ran(page)
  await cypher(page, 'MATCH (c:Cat) RETURN count(c) AS cats')
  await expect(page.locator('th', { hasText: 'cats' })).toBeVisible()
  await expect(cell).toHaveText('1')
  await menu(page, 'Drivine Studio', 'Reset Sample Graph')
  const notice = page.getByRole('status').filter({ hasText: 'The graph is back as it started.' })
  await expect(notice).toBeVisible()
  await placed(page, notice, 150, 20)
  await notice.getByRole('button', { name: 'OK' }).click()
  await cypher(page, 'MATCH (c:Cat) RETURN count(c) AS cats')
  await expect(cell).toHaveText('0')
})

test('says what is wrong with a statement, and goes on', async ({ studio: page }) => {
  await open(page, 'Cypher')
  await cypher(page, 'MATCH (n RETURN n')
  // The run's alert: the SQL beside the editor says it too, of what is typed.
  await expect(page.getByRole('alert').getByText(/^The statement is not Cypher, at line 1/)).toBeVisible({ timeout: 20_000 })
  await cypher(page, 'MATCH p = ()-->() RETURN p')
  await expect(page.getByText(/A path is not a value/).first()).toBeVisible()
  await cypher(page, 'RETURN 9007199254740993 AS n')
  await expect(page.locator('td .studio-cell')).toHaveText('9007199254740993')
})

const ENDLESS = 'UNWIND range(1, 4000000) AS a UNWIND range(1, 4000000) AS b WITH a, b WHERE a + b < 0 RETURN count(*) AS n'
const stopped = (page: Page) => page.getByRole('status').filter({ hasText: 'A statement was stopped, and the graph is back as it started.' })
const cat = async (page: Page) => {
  await open(page, 'Cypher')
  await cypher(page, "CREATE (c:Cat {name: 'Tom'}) RETURN 1 AS one")
  await ran(page)
}

test('shows the SQL a statement ran as, to copy, and keeps it in sight for the next', async ({ studio: page }) => {
  await cat(page)
  await page.getByRole('tab', { name: 'SQL' }).click()
  // The results' tab, not the SQL beside the editor, which shows what is typed.
  const tab = page.getByRole('tabpanel')
  const sql = tab.getByRole('region', { name: 'SQL on SQLite' })
  await expect(sql).toContainText('studio_node')
  await expect(tab.locator('.studio-sql').getByRole('button', { name: 'Copy' })).toBeVisible()
  await expect(tab.getByRole('region', { name: 'Parameters bound by name' })).toContainText('$_cy_params')
  // What is in the editor and not yet run is not what the tab shows.
  await editor(page).click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('MATCH (c:Cat) RETURN c.name AS name')
  await expect(sql).toContainText('INSERT')
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(page.getByRole('tab', { name: 'SQL' })).toHaveAttribute('aria-selected', 'true')
  await expect(sql).not.toContainText('INSERT', { timeout: 20_000 })
  await expect(sql).toContainText('studio_node')
})

test('shows beside the editor the SQL what is typed compiles to, before it is run, and why it does not', async ({ studio: page }) => {
  await open(page, 'Cypher')
  const typed = page.getByRole('region', { name: 'SQL as typed' })
  await editor(page).click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('MATCH (c:Cat) RETURN c.name AS name')
  await expect(typed.getByRole('region', { name: 'SQL on SQLite' })).toContainText('studio_node')
  // Nothing ran: no result yet.
  await expect(page.getByText('Run a statement to see what it gives.')).toBeVisible()
  // Unfinished, it is the compiler's refusal, in place of the SQL.
  await page.keyboard.insertText(' ORDER BY')
  await expect(typed.getByText('Not compiled to SQL for SQLite')).toBeVisible()
  await expect(typed.getByRole('region', { name: 'SQL on SQLite' })).toHaveCount(0)
  // Shown, never read out at each pause in typing: no live region in the pane says it.
  const announced = typed.locator('[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])')
  await expect(announced.filter({ hasText: /\S/ })).toHaveCount(0)
  // Parameters that are not JSON say so.
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('MATCH (c:Cat {name: $name}) RETURN c')
  await page.getByRole('radio', { name: /^Parameters/ }).click()
  await editor(page).click()
  await page.keyboard.insertText('{"name": ')
  await expect(typed.getByText(/^The parameters are not JSON/)).toBeVisible()
  await expect(announced.filter({ hasText: /\S/ })).toHaveCount(0)
  await page.keyboard.insertText('"Tom"}')
  await expect(typed.getByRole('region', { name: 'Parameters bound by name' })).toContainText('Tom')
  // Off, it is gone, and stays off.
  await page.getByRole('switch', { name: 'SQL as you type' }).click()
  await expect(typed).toHaveCount(0)
  await page.reload()
  await open(page, 'Cypher')
  await expect(page.getByRole('switch', { name: 'SQL as you type' })).not.toBeChecked()
  await expect(page.getByRole('region', { name: 'SQL as typed' })).toHaveCount(0)
})

test('compares what is typed on Postgres, Oracle and SQLite in the page, and says where they part ways', async ({ studio: page }) => {
  await open(page, 'Cypher')
  const typed = page.getByRole('region', { name: 'SQL as typed' })
  await editor(page).click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('MATCH (c:Cat) RETURN c.name AS name')
  await typed.getByRole('radio', { name: 'Compare stores' }).click()
  const stores = typed.getByRole('list', { name: 'Each store' })
  await expect(stores.getByRole('listitem')).toHaveText([/^Postgres compiles it$/, /^Oracle compiles it$/, /^SQLite compiles it$/])
  for (const store of ['Postgres', 'Oracle', 'SQLite']) await expect(typed.getByRole('region', { name: `SQL on ${store}` })).toContainText('studio_node')
  await expect(typed.getByText(/they run the Cypher itself/)).toBeVisible()
  await expect(typed.getByRole('note')).toHaveCount(0)
  // Oracle doesn't compile this yet; the others do, and that is called out, in Oracle's words.
  await editor(page).click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('MATCH (a:Person) ((x)-[:KNOWS]->(y) WHERE y.born > a.born)+ (b) RETURN b')
  await expect(typed.getByRole('note')).toHaveText('Only Postgres and SQLite compile this: Oracle refuses it.')
  await expect(stores.getByRole('listitem').nth(1)).toContainText(/^Oracle refuses it: On Oracle, /)
  await expect(typed.getByRole('region', { name: 'SQL on Oracle' })).toHaveCount(0)
  // Nothing ran.
  await expect(page.getByText('Run a statement to see what it gives.')).toBeVisible()
  // Remembered.
  await page.reload()
  await open(page, 'Cypher')
  await expect(page.getByRole('region', { name: 'SQL as typed' }).getByRole('radio', { name: 'Compare stores' })).toBeChecked()
})

test('a statement that never ends is stopped, and the graph goes back, said', async ({ studio: page }) => {
  await cat(page)
  await cypher(page, ENDLESS)
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(page.getByText(/^Stopped\./)).toBeVisible()
  await expect(stopped(page)).toBeVisible({ timeout: 20_000 })
  await placed(page, stopped(page), 150, 20)
  await cypher(page, 'MATCH (c:Cat) RETURN count(c) AS cats')
  await expect(page.locator('td .studio-cell')).toHaveText('0', { timeout: 20_000 })
})

test('Enter in the rows to read stops nothing, and the notice is in a region that was there before it', async ({ studio: page }) => {
  await open(page, 'Cypher')
  await cypher(page, 'RETURN 1 AS one')
  await ran(page)
  // Leaving out the SQL beside the editor, whose Copy has a status of its own.
  expect(await page.locator('[role="status"]:empty:not(.studio-live-sql *)').count()).toBe(1)
  await cypher(page, ENDLESS)
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
  await page.getByLabel('Rows to read, at most').press('Enter')
  // Longer than one nobody waits for is let run.
  await page.waitForTimeout(3_000)
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
  await expect(stopped(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Stop', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(stopped(page)).toBeVisible({ timeout: 20_000 })
})

for (const gone of ['**/studio-*.js', '**/chunks/App-*.js']) {
  base(`says so where the page can't be loaded: ${gone}`, async ({ page }) => {
    await opened(page, gone)
    await expect(page.getByText(/reload the page/)).toBeVisible()
  })
}
for (const gone of ['**/worker.js', '**/sqlite3.wasm', '**/drivine-cypher-compiler.wasm']) {
  base(`says to reload where the engine can't be loaded: ${gone}`, async ({ page }) => {
    await opened(page, gone)
    await open(page, 'Cypher')
    await cypher(page, 'RETURN 1 AS one')
    await expect(page.locator('.studio-failure')).toContainText('reload the page', { timeout: 20_000 })
  })
}

test('running another in place of one that never ends stops it, and runs the other', async ({ studio: page }) => {
  await cat(page)
  await cypher(page, ENDLESS)
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
  await editor(page).click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText('MATCH (c:Cat) RETURN count(c) AS cats')
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(stopped(page)).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('td .studio-cell')).toHaveText('0', { timeout: 20_000 })
})

test('keeps a chosen icon, and what was typed, for the next visit, and the graph for none', async ({ studio: page }) => {
  await open(page, 'Cypher')
  await cypher(page, "CREATE (c:Cat {name: 'Tom'}) RETURN c.name AS name")
  await ran(page)
  const face = page.locator('.studio-icon-settings').getByRole('row').filter({ hasText: 'Person' })
  const icons = async () => {
    await open(page, 'Settings')
    await page.getByText('Icons', { exact: true }).last().click()
  }
  await icons()
  await face.getByRole('button', { name: 'Choose…' }).click()
  await page.getByPlaceholder(/^Search icons/).fill('zap')
  await page.getByRole('button', { name: 'zap', exact: true }).click()
  await expect(face).toContainText('zap')
  await page.reload()
  await icons()
  await expect(face).toContainText('zap')
  await open(page, 'Cypher')
  await expect(editor(page)).toHaveText("CREATE (c:Cat {name: 'Tom'}) RETURN c.name AS name")
  await cypher(page, 'MATCH (c:Cat) RETURN count(c) AS cats')
  await expect(page.locator('td .studio-cell')).toHaveText('0')
})

test('starts with examples, which open in the editor and run on the sample', async ({ studio: page }) => {
  await open(page, 'Files')
  const files = page.locator('.studio-screen')
  await files.getByText('Examples', { exact: true }).first().dblclick()
  await files.getByText('Who acted in The Matrix', { exact: true }).first().click()
  await files.getByRole('button', { name: 'Open in Cypher' }).click()
  await expect(editor(page)).toContainText("Movie {title: 'The Matrix'}")
  await editor(page).click()
  await page.keyboard.press('ControlOrMeta+Enter')
  await ran(page)
  await expect(page.locator('td .studio-cell', { hasText: 'Morpheus' })).toBeVisible()
})

test('opens its other windows, each drawn', async ({ studio: page }) => {
  for (const name of ['Settings', 'Files']) {
    await open(page, name)
    await expect(page.locator('.studio-screen').getByText(name === 'Files' ? 'New Folder' : 'Light', { exact: true }).first()).toBeVisible()
  }
  await menu(page, 'Drivine Studio', 'About Drivine Studio')
  await expect(page.getByText(/^Version \d+\.\d+\.\d+$/)).toBeVisible()
  expect((await drawn(page, page)).colours).toBeGreaterThan(60)
})

test.describe('on a large screen (#222)', () => {
  test.use({ viewport: { width: 1800, height: 1200 } })
  const frame = async (page: Page, id: string) => {
    const window = page.locator(`[data-desk-window="${id}"]`)
    await expect(window).toHaveAttribute('data-mode', 'floating')
    return (await window.boundingBox())!
  }

  test('opens each window at about the size of what it shows the first time, not filling the desk', async ({ studio: page }) => {
    for (const [name, id, width, height] of [['Cypher', 'cypher', 1280, 900], ['Files', 'files', 960, 820], ['Settings', 'settings', 960, 820]] as const) {
      await open(page, name)
      const box = await frame(page, id)
      expect([Math.round(box.width), Math.round(box.height)], name).toEqual([width, height])
    }
  })

  test('opens a window again at the size and place it was left, and on a smaller screen still on it', async ({ studio: page }) => {
    await open(page, 'Cypher')
    const first = await frame(page, 'cypher')
    const corner = page.locator('[data-desk-window="cypher"] [data-corner="bottom-right"]')
    const grip = (await corner.boundingBox())!
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width / 2 - 300, grip.y + grip.height / 2 - 200, { steps: 5 })
    await page.mouse.up()
    const left = await frame(page, 'cypher')
    expect(Math.round(left.width)).toBe(Math.round(first.width) - 300)
    expect(Math.round(left.height)).toBe(Math.round(first.height) - 200)
    // Under the key LAYOUTS names: renamed, every window would forget where it was left.
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('desk.layouts.drivine-studio') ?? '{}'))
    expect([kept.cypher?.mode, Math.round(kept.cypher?.frame?.width), Math.round(kept.cypher?.frame?.height)]).toEqual(['floating', Math.round(left.width), Math.round(left.height)])

    await page.reload()
    await open(page, 'Cypher')
    const again = await frame(page, 'cypher')
    expect([again.x, again.y, again.width, again.height].map(Math.round)).toEqual([left.x, left.y, left.width, left.height].map(Math.round))

    // Kept on this large screen, it opens on a smaller one moved back on and no bigger than it: still free, not
    // given up for filling, which would be on the screen too.
    await page.setViewportSize({ width: 1000, height: 700 })
    await page.reload()
    await open(page, 'Cypher')
    const window = await frame(page, 'cypher')
    expect(Math.round(window.height), 'made shorter').toBeLessThan(Math.round(left.height))
    expect([window.x >= 0, window.y >= 0, window.x + window.width <= 1000 + 1, window.y + window.height <= 700 + 1], JSON.stringify(window)).toEqual([true, true, true, true])
  })

  test('opens a window left zoomed filling the desk again, and freed from it at the size it opens at', async ({ studio: page }) => {
    await open(page, 'Cypher')
    const window = page.locator('[data-desk-window="cypher"]')
    await window.locator('[data-control="mode"]').click()
    await expect(window).toHaveAttribute('data-mode', 'filled')

    await page.reload()
    await open(page, 'Cypher')
    await expect(window).toHaveAttribute('data-mode', 'filled')
    await window.locator('[data-control="mode"]').click()
    const box = await frame(page, 'cypher')
    expect([Math.round(box.width), Math.round(box.height)]).toEqual([1280, 900])
  })
})

test('shows the connection in use once, in the menu bar with its lamp, and no widget on the desk says it again (#213)', async ({ studio: page }) => {
  const bar = page.locator('.studio-connection-menu')
  await expect(bar).toBeVisible()
  await expect(bar.locator('.desk-led')).toHaveCount(1)
  // Off while the connection is first tried, then green or red as it answers or not.
  await expect(bar.locator('.desk-led')).not.toHaveAttribute('data-color', 'off')
  await expect(page.locator('.desk-widget')).toHaveCount(0)
  await page.getByText('Window', { exact: true }).first().click()
  await expect(page.getByRole('menuitemcheckbox', { name: 'Connection' })).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('lists no connection widget in the Mac’s own Window menu, as the app draws the menus (#213)', async ({ page }) => {
  // The desktop app's bridge on a Mac, as preload.cjs lends it: the menus it is given.
  await page.addInitScript(() => {
    const w = window as unknown as { sent: unknown[]; studioNative: unknown }
    w.sent = []
    w.studioNative = { platform: 'darwin', setMenus: (menus: unknown) => w.sent.push(menus), onMenu: () => () => {} }
  })
  await page.goto('./')
  type Item = { label: string }
  const windowItems = () => page.evaluate(() => {
    const menus = (window as unknown as { sent: { label: string; items: Item[] }[][] }).sent.at(-1) ?? []
    return menus.find(m => m.label === 'Window')?.items.map(i => i.label) ?? null
  })
  await expect.poll(windowItems).toContain('Arrange')
  expect(await windowItems()).not.toContain('Connection')
  await expect(page.locator('.desk-widget')).toHaveCount(0)
})

test.describe('at a phone’s width', () => {
  test.use({ viewport: { width: 390, height: 780 } })
  test('fills the window, without a scroll sideways, and runs a statement', async ({ studio: page }) => {
    await placed(page, page.locator('.studio'), 390, 780)
    await page.mouse.move(195, 20)
    await page.mouse.wheel(200, 200)
    await page.waitForTimeout(200)
    expect(await page.evaluate(() => [window.scrollX, window.scrollY])).toEqual([0, 0])
    await open(page, 'Cypher')
    await cypher(page, 'RETURN 1 AS one')
    await expect(page.locator('td .studio-cell')).toHaveText('1')
  })
})

/** Settings ▸ Icons ▸ Try a Label, with a label typed. */
async function tryLabel(page: Page, label: string) {
  await open(page, 'Settings')
  await page.getByText('Icons', { exact: true }).last().click()
  await page.getByRole('tab', { name: 'Try a Label' }).click()
  await page.getByLabel('Label', { exact: true }).fill(label)
}
/**
 * What is asked of the model's own folder, from a page opened afresh: the one opened before it may have started the model,
 * and is left for a blank one first, which ends whatever it asked.
 */
async function modelAsked(page: Page): Promise<string[]> {
  await page.goto('about:blank')
  const asked: string[] = []
  page.on('request', r => { if (/\/studio\/model-[0-9a-f]{12}\//.test(r.url())) asked.push(r.url().replace(/^.*\/model-[0-9a-f]{12}\//, '')) })
  await page.goto('./')
  return asked
}

test.describe('the icon model', () => {
  test('is loaded once the studio is drawn, from the page’s own files alone, and finds an icon no common word gives', async ({ studio: page }) => {
    // Every request is held to the page's own files by the fixture: the model is asked of no other site.
    test.setTimeout(120_000)
    // Held back, so a label is answered before the model is there, and again, unasked, once it is.
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route(/\/onnx\/model_quantized\.onnx$/, async route => {
      await held
      await route.continue()
    })
    const asked = await modelAsked(page)
    await tryLabel(page, 'Guitar')
    await expect(page.getByText('None: no model yet, or no word in the label')).toBeVisible()
    release()
    await expect(page.getByText(/^Model, 0\.5\d$/)).toBeVisible({ timeout: 60_000 })
    await tryLabel(page, 'Wombat')
    await expect(page.getByText(/^None: nearest 0\.3\d, under 0\.45$/)).toBeVisible()
    expect(asked).toEqual(expect.arrayContaining(['icon-vectors.json', 'icon-vectors.bin', 'worker.js', 'ort-wasm-simd-threaded.wasm', 'Xenova/all-MiniLM-L6-v2/onnx/model_quantized.onnx', 'Xenova/all-MiniLM-L6-v2/tokenizer.json']))
    await expect(page.getByRole('tab', { name: 'Only by Name' })).toBeVisible()
    // Kept by the browser's HTTP cache alone: nothing in the Cache Storage that the site's other pages share and that no
    // deploy clears.
    expect(await page.evaluate(() => caches.keys())).toEqual([])
  })

  for (const [connection, why] of [[{ saveData: true }, 'the person saves data'], [{ type: 'cellular', effectiveType: '4g' }, 'the connection is a phone’s'], [{ effectiveType: '2g' }, 'the connection is slow']] as const) {
    test(`is not downloaded where ${why}, and the common words' icons are`, async ({ studio: page }) => {
      await page.addInitScript(given => Object.defineProperty(navigator, 'connection', { value: given, configurable: true }), connection)
      const asked = await modelAsked(page)
      await tryLabel(page, 'Person')
      await expect(page.getByText('Common word “person”')).toBeVisible()
      await page.waitForTimeout(3000)
      await tryLabel(page, 'Guitar')
      await expect(page.getByText('None: no model yet, or no word in the label')).toBeVisible()
      expect(asked).toEqual([])
    })
  }

  test('where it can’t be had, leaves the common words’ icons, and nothing goes wrong', async ({ studio: page }) => {
    await page.route(/\/studio\/model-[0-9a-f]{12}\/Xenova\//, route => route.abort('failed'))
    test.setTimeout(120_000)
    const warned: string[] = []
    page.on('console', m => { if (m.type() === 'warning' && /icon/.test(m.text())) warned.push(m.text()) })
    await modelAsked(page)
    await expect.poll(() => warned.length, { timeout: 60_000 }).toBeGreaterThan(0)
    await tryLabel(page, 'Person')
    await expect(page.getByText('Common word “person”')).toBeVisible()
    await tryLabel(page, 'Guitar')
    await expect(page.getByText('None: no model yet, or no word in the label')).toBeVisible()
    await open(page, 'Cypher')
    await cypher(page, 'RETURN 1 AS one')
    await expect(page.locator('td .studio-cell')).toHaveText('1')
  })
})

test.describe('hosted by a Desk host', () => {
  /** A host as desk's protocol has one: the bridge on `globalThis.deskHost`, keeping what the page sends it. */
  const hosted = async (
    page: Page,
    { theme, appearance, drawsWallpaper, welcome }: { theme?: unknown; appearance?: string; drawsWallpaper?: boolean; welcome?: unknown } = {},
  ) => {
    await page.addInitScript(({ theme, appearance, drawsWallpaper, welcome }) => {
      // The studio's own Appearance, as chosen before it was ever hosted.
      if (appearance) localStorage.setItem('drivine-studio.appearance', appearance)
      const sent: unknown[] = []
      const listeners: ((message: unknown) => void)[] = []
      Object.assign(globalThis, {
        sentToHost: sent,
        hostSays: (message: unknown) => listeners.forEach(l => l(message)),
        deskHost: {
          version: 1,
          send: (message: { kind: string }) => {
            sent.push(message)
            if (message.kind === 'hello') {
              const role = { desk: 1, kind: 'role', primary: false, ...(drawsWallpaper === undefined ? {} : { drawsWallpaper }), ...(welcome === undefined ? {} : { welcome }) }
              setTimeout(() => listeners.forEach(l => l(role)))
            }
            // A host that has the primary's theme already replays it at once, as the subscribe arrives.
            if (message.kind === 'subscribe' && theme) listeners.forEach(l => l({ desk: 1, kind: 'broadcast', from: { id: 'console', role: 'primary' }, topic: 'theme', payload: theme }))
          },
          onMessage: (listener: (message: unknown) => void) => {
            listeners.push(listener)
            return () => listeners.splice(listeners.indexOf(listener), 1)
          },
          token: async () => null,
        },
      })
    }, { theme, appearance, drawsWallpaper, welcome })
    await page.goto('./')
  }
  type Chrome = {
    menus: { primary?: boolean; status?: boolean; label?: string; items: { label?: string }[] }[]
    dock: { type?: string; id: string; image?: string }[]
    settings: { id: string }[]
    about: { name: string } | null
  }
  /** The newest chrome the page sent its host. */
  const chrome = (page: Page) => page.evaluate(() =>
    ((globalThis as unknown as { sentToHost: { kind: string; chrome?: unknown }[] }).sentToHost.filter(m => m.kind === 'chrome').at(-1)?.chrome ?? null) as Chrome | null)

  test('declares the studio, its Settings sections and its dock with pictures, and draws no bar or dock of its own', async ({ page }) => {
    await hosted(page)
    await expect.poll(async () => (await chrome(page))?.about?.name, { timeout: 20_000 }).toBe('Drivine Studio')
    await expect.poll(async () => (await chrome(page))?.dock.filter(d => d.image?.startsWith('data:image/png;base64,')).map(d => d.id) ?? [])
      .toEqual(['files', 'cypher'])
    const sent = (await chrome(page))!
    expect(sent.settings.map(s => s.id)).toEqual(['icons'])
    // About and Settings… are the host's, once for every app.
    const studioMenu = sent.menus.find(m => m.primary)
    expect(studioMenu?.items.map(i => i.label)).not.toContain('About Drivine Studio')
    expect(studioMenu?.items.map(i => i.label)).not.toContain('Settings…')
    expect(studioMenu?.items[0]?.label).toBe('Reset Sample Graph')
    await expect(page.locator('[aria-label="Studio dock"]')).toHaveCount(0)
  })

  test("gives the host the connection in use as a status menu for its bar, and draws no widget saying it again (#213)", async ({ page }) => {
    await hosted(page)
    await expect.poll(async () => (await chrome(page))?.about?.name, { timeout: 20_000 }).toBe('Drivine Studio')
    const status = (await chrome(page))!.menus.filter(m => m.status)
    expect(status).toHaveLength(1)
    await expect(page.locator('.desk-widget')).toHaveCount(0)
  })

  test("draws the dock's pictures again in the ink of the system's new scheme", async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    await hosted(page)
    const picture = async () => (await chrome(page))?.dock.find(d => d.id === 'cypher')?.image
    await expect.poll(picture, { timeout: 20_000 }).toMatch(/^data:image\/png;base64,/)
    const light = await picture()
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(picture).not.toBe(light)
    expect(await picture()).toMatch(/^data:image\/png;base64,/)
  })

  test("wears the host's theme, and draws the dock's pictures again in its ink", async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    await hosted(page)
    const picture = async () => (await chrome(page))?.dock.find(d => d.id === 'cypher')?.image
    await expect.poll(picture, { timeout: 20_000 }).toMatch(/^data:image\/png;base64,/)
    const before = await picture()
    // The primary's theme, as the host passes it on to every other app.
    await page.evaluate(() => (globalThis as unknown as { hostSays: (m: unknown) => void }).hostSays({
      desk: 1, kind: 'broadcast', from: { id: 'console', role: 'primary' }, topic: 'theme',
      payload: { mode: 'light', look: 'mac', tokens: { '--desk-ink': '#c0392b' } },
    }))
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--desk-ink').trim())).toBe('#c0392b')
    await expect.poll(picture).not.toBe(before)
  })

  test("wears the host's light or dark over the one the studio's own Appearance kept", async ({ page }) => {
    await hosted(page, { appearance: 'dark', theme: { mode: 'light', look: 'mac', tokens: {} } })
    await expect.poll(async () => (await chrome(page))?.about?.name, { timeout: 20_000 }).toBe('Drivine Studio')
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light')
  })

  test("follows no light or dark of the studio's own before the host's theme comes", async ({ page }) => {
    await hosted(page, { appearance: 'dark' })
    await expect.poll(async () => (await chrome(page))?.about?.name, { timeout: 20_000 }).toBe('Drivine Studio')
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBeUndefined()
  })

  test('draws no water of its own where the host draws the wallpaper (#212)', async ({ page }) => {
    const ground = () => page.locator('.studio').evaluate(e => getComputedStyle(e).backgroundImage)
    await hosted(page, { drawsWallpaper: true })
    await expect.poll(() => page.evaluate(() => document.documentElement.hasAttribute('data-host-draws-wallpaper')), { timeout: 20_000 }).toBe(true)
    expect(await ground()).toBe('none')
    expect(await page.locator('.studio').evaluate(e => getComputedStyle(e).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
    // Nor the host theme's wallpaper, which the host draws itself.
    await page.evaluate(() => document.documentElement.style.setProperty('--desk-wallpaper', 'linear-gradient(rgb(10, 20, 30), rgb(40, 50, 60))'))
    expect(await ground()).toBe('none')
    await page.evaluate(() => document.documentElement.style.removeProperty('--desk-wallpaper'))
    // Nor does the stage or the page beneath it, so nothing covers the host's picture.
    expect(await page.locator('.desk-stage').first().evaluate(e => getComputedStyle(e).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgba(0, 0, 0, 0)')
    // What the studio draws on its desk draws as ever.
    await expect(page.locator('.desk-stage > .studio-hint')).toBeVisible()
    // A host that stops drawing it says so with a new role: the water is drawn again.
    await page.evaluate(() => (globalThis as unknown as { hostSays: (m: unknown) => void }).hostSays({ desk: 1, kind: 'role', primary: false, drawsWallpaper: false }))
    await expect.poll(ground).toMatch(/ocean[^/]*\.jpg/)
  })

  test('draws its water when hosted by a host that does not draw the wallpaper', async ({ page }) => {
    await hosted(page, { drawsWallpaper: false })
    await expect.poll(async () => (await chrome(page))?.about?.name, { timeout: 20_000 }).toBe('Drivine Studio')
    expect(await page.evaluate(() => document.documentElement.hasAttribute('data-host-draws-wallpaper'))).toBe(false)
    expect(await page.locator('.studio').evaluate(e => getComputedStyle(e).backgroundImage)).toMatch(/ocean[^/]*\.jpg/)
  })

  test("puts the welcome on Desk's panel for text on a wallpaper, in the panel's ink (#207)", async ({ page }) => {
    await hosted(page, { drawsWallpaper: true })
    const panel = page.locator('.desk-stage > .studio-hint > .desk-on-wallpaper')
    await expect(panel).toBeVisible({ timeout: 20_000 })
    await expect(panel.getByRole('heading', { name: 'Drivine Studio' })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Cypher' })).toBeVisible()
    // A panel of the surface, see-through but not clear, behind text in the stage ink with no shadow of the water's.
    expect(await panel.evaluate(e => getComputedStyle(e).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
    const ink = await panel.evaluate(e => getComputedStyle(e).color)
    expect(await panel.locator('h2').evaluate(e => getComputedStyle(e).color)).toBe(ink)
    expect(await panel.locator('p').first().evaluate(e => getComputedStyle(e).color)).toBe(ink)
    expect(await page.locator('.desk-stage > .studio-hint').evaluate(e => getComputedStyle(e).textShadow)).toBe('none')
  })

  test("shows the host's welcome in place of its own, as text, and sends its command back to the host (#218)", async ({ page }) => {
    const welcome = { title: 'Your world\'s graph', body: 'Studio reads this world.\nOpen Cypher from the dock.', action: { label: 'Show me', command: 'tour.studio' } }
    await hosted(page, { drawsWallpaper: true, welcome })
    const panel = page.locator('.desk-stage > .studio-hint > .desk-on-wallpaper')
    await expect(panel.getByRole('heading', { name: 'Your world\'s graph' })).toBeVisible({ timeout: 20_000 })
    await expect(panel.getByRole('heading', { name: 'Drivine Studio' })).toHaveCount(0)
    await expect(panel.getByText(/Explore the views and fragments|A sample sandbox/)).toHaveCount(0)
    // Its text as written, line breaks and all.
    expect(await panel.locator('.studio-hint-host').evaluate(e => (e as HTMLElement).innerText)).toBe(welcome.body)
    // In the panel's ink, as the studio's own is (#207).
    const ink = await panel.evaluate(e => getComputedStyle(e).color)
    expect(await panel.locator('h2').evaluate(e => getComputedStyle(e).color)).toBe(ink)
    expect(await panel.locator('.studio-hint-host').evaluate(e => getComputedStyle(e).color)).toBe(ink)
    // The studio's own ways in stay under it.
    await expect(panel.getByRole('button', { name: 'Cypher' })).toBeVisible()
    await panel.getByRole('button', { name: 'Show me' }).click()
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { sentToHost: { kind: string }[] }).sentToHost.filter(m => m.kind === 'welcome-action').length)).toBe(1)
  })

  test("shows the host's welcome as text, never as HTML, with a link for its action and the studio's name where it gives no title (#218)", async ({ page }) => {
    await hosted(page, { welcome: { body: '<b>bold</b> is not drawn bold', action: { label: 'Read more', href: 'https://example.org/studio' } } })
    const panel = page.locator('.desk-stage > .studio-hint > .desk-on-wallpaper')
    await expect(panel.getByText('<b>bold</b> is not drawn bold')).toBeVisible({ timeout: 20_000 })
    await expect(panel.locator('b')).toHaveCount(0)
    await expect(panel.getByRole('heading', { name: 'Drivine Studio' })).toBeVisible()
    await expect(panel.getByRole('link', { name: 'Read more' })).toHaveAttribute('href', 'https://example.org/studio')
  })

  test("shows its own welcome under a host that gives none (#218)", async ({ page }) => {
    await hosted(page, { drawsWallpaper: true })
    const panel = page.locator('.desk-stage > .studio-hint > .desk-on-wallpaper')
    await expect(panel.getByRole('heading', { name: 'Drivine Studio' })).toBeVisible({ timeout: 20_000 })
    await expect(panel.getByText(/A sample sandbox to try Cypher/)).toBeVisible()
    await expect(panel.locator('.studio-hint-host')).toHaveCount(0)
  })

  test("follows the host's welcome as it changes, and shows its own when the host withdraws it or says one it refuses (#218)", async ({ page }) => {
    await hosted(page, { welcome: { title: 'First', body: 'The first welcome.' } })
    const panel = page.locator('.desk-stage > .studio-hint > .desk-on-wallpaper')
    await expect(panel.getByRole('heading', { name: 'First' })).toBeVisible({ timeout: 20_000 })
    const say = (welcome?: unknown) =>
      page.evaluate(welcome => (globalThis as unknown as { hostSays: (m: unknown) => void }).hostSays({ desk: 1, kind: 'role', primary: false, ...(welcome === undefined ? {} : { welcome }) }), welcome)
    await say({ title: 'Second', body: 'The second welcome.' })
    await expect(panel.getByRole('heading', { name: 'Second' })).toBeVisible()
    await expect(panel.locator('.studio-hint-host')).toHaveText('The second welcome.')
    // Withdrawn: the studio's own is back.
    await say()
    await expect(panel.getByRole('heading', { name: 'Drivine Studio' })).toBeVisible()
    await expect(panel.locator('.studio-hint-host')).toHaveCount(0)
    // A link that is not to the web is refused, so the studio shows its own, not the host's.
    await say({ title: 'Third', body: 'Click it.', action: { label: 'Go', href: 'javascript:alert(1)' } })
    await page.waitForTimeout(200)
    await expect(panel.getByRole('heading', { name: 'Drivine Studio' })).toBeVisible()
    await expect(panel.getByRole('link', { name: 'Go' })).toHaveCount(0)
  })

  test("keeps the host's longest welcome on a phone's width, a long word broken, its action and the studio's buttons on the desk (#218)", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 })
    const body = `${'https://example.org/'.padEnd(120, 'w')} ${'Studio reads this world. '.repeat(15)}`.slice(0, 500)
    await hosted(page, { drawsWallpaper: true, welcome: { title: 'T'.repeat(80), body, action: { label: 'Show me how', command: 'tour.studio' } } })
    const panel = page.locator('.desk-stage > .studio-hint > .desk-on-wallpaper')
    await expect(panel).toBeVisible({ timeout: 20_000 })
    for (const shown of [panel, panel.locator('h2'), panel.locator('.studio-hint-host'), panel.getByRole('button', { name: 'Show me how' }), panel.getByRole('button', { name: 'Cypher' })]) {
      const box = (await shown.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(390)
      expect(box.y + box.height).toBeLessThanOrEqual(780)
    }
  })

  test("puts the welcome on the panel too where the host does not draw the wallpaper, as its theme's may be behind it (#207)", async ({ page }) => {
    await hosted(page, { drawsWallpaper: false })
    await expect(page.locator('.desk-stage > .studio-hint > .desk-on-wallpaper')).toBeVisible({ timeout: 20_000 })
  })

  test("wears the host's accent, or Desk's where the host's theme gives none, in place of Drivine's teal (#216)", async ({ page }) => {
    const accent = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--desk-accent').trim())
    await page.emulateMedia({ colorScheme: 'light' })
    await hosted(page, { theme: { mode: 'light', look: 'mac', tokens: {} } })
    // Started, and listening to its host: the head's early script marks the root before that.
    await expect.poll(async () => (await chrome(page))?.about?.name, { timeout: 20_000 }).toBe('Drivine Studio')
    expect(await page.evaluate(() => document.documentElement.hasAttribute('data-studio-hosted'))).toBe(true)
    // Desk's own accent, as the host's controls have it.
    await expect.poll(accent).toBe('#5b57f5')
    // In dark too, by the system's or the host's: Drivine's dark teal stays its own.
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.evaluate(() => (globalThis as unknown as { hostSays: (m: unknown) => void }).hostSays({
      desk: 1, kind: 'broadcast', from: { id: 'console', role: 'primary' }, topic: 'theme',
      payload: { mode: 'dark', look: 'mac', tokens: {} },
    }))
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
    expect(await accent()).toBe('#5b57f5')
    // The host's, once its theme gives one.
    await page.evaluate(() => (globalThis as unknown as { hostSays: (m: unknown) => void }).hostSays({
      desk: 1, kind: 'broadcast', from: { id: 'console', role: 'primary' }, topic: 'theme',
      payload: { mode: 'dark', look: 'mac', tokens: { '--desk-accent': '#c0392b', '--desk-on-accent': '#ffffff' } },
    }))
    await expect.poll(accent).toBe('#c0392b')
  })

  test('stays as it was where nothing hosts it', async ({ studio: page }) => {
    await expect(page.locator('[aria-label="Studio dock"]')).toBeVisible()
    expect(await page.evaluate(() => 'sentToHost' in globalThis)).toBe(false)
    // In Drivine's teal, with no host's to wear.
    expect(await page.evaluate(() => document.documentElement.hasAttribute('data-studio-hosted'))).toBe(false)
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--desk-accent').trim())).toMatch(/^#(0f6e7a|4fb4c0)$/)
    // Its welcome is on its own water, in the water's white, with no panel.
    await expect(page.locator('.desk-stage > .studio-hint h2')).toHaveCSS('color', 'rgb(255, 255, 255)')
    await expect(page.locator('.desk-on-wallpaper')).toHaveCount(0)
  })
})

test('says what it is in About, with the Drivine cow, the studio’s version and Drivine’s (#156)', async ({ studio: page }, info) => {
  await menu(page, 'Drivine Studio', 'About Drivine Studio')
  const about = page.getByRole('region', { name: 'About Drivine Studio' })
  // Desk draws the app's mark as decoration, apart from the words about it.
  const cow = about.locator('.studio-about-cow')
  await expect(cow).toBeVisible()
  expect(await cow.boundingBox()).toMatchObject({ width: 112, height: 112 })
  // Desk's frame for the icon holds the whole tile, so it sits centred over the name, not spilling past the frame.
  expect(await about.locator('.desk-about-icon').boundingBox()).toEqual(await cow.boundingBox())
  // The white cow over the water, as the app's icon has it: each found under the page's own path.
  const after = (property: string) => cow.evaluate((e, p) => getComputedStyle(e, '::after').getPropertyValue(p), property)
  expect((await after('mask-image')) || (await after('-webkit-mask-image'))).toMatch(/cow[^/]*\.png/)
  expect(await after('background-color')).toBe('rgb(255, 255, 255)')
  expect(await cow.evaluate(e => getComputedStyle(e).backgroundImage)).toMatch(/ocean[^/]*\.jpg/)
  // The studio's version, then Drivine's, each as the build read it.
  const facts = about.getByRole('region', { name: 'Facts' })
  await expect(facts.getByRole('term')).toHaveText(['Drivine Studio', 'Drivine'])
  await expect(facts.getByRole('definition')).toHaveText([/^\d+\.\d+\.\d+/, /^\d+\.\d+\.\d+/])
  await info.attach('about', { body: await page.getByRole('region', { name: 'About', exact: true }).screenshot(), contentType: 'image/png' })
  // The Window menu names it as its title bar does.
  await page.getByText('Window', { exact: true }).first().click()
  expect((await page.locator('[role^="menuitem"]').allInnerTexts()).map(it => it.replace('✓', '').trim())).toContain('About')
})

test('opens its own Settings, with Appearance, from Desk’s Settings… and from ⌘, (#156)', async ({ studio: page }) => {
  const settings = page.getByRole('region', { name: 'Settings', exact: true })
  await page.getByText('Drivine Studio', { exact: true }).first().click()
  // One Settings… in the app menu: Desk's, which opens the studio's window.
  await expect(page.getByRole('menuitem', { name: /^Settings…/ })).toHaveCount(1)
  await page.getByRole('menuitem', { name: /^Settings…/ }).click()
  await expect(settings.getByText('Appearance', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Close', exact: true }).first().click()
  await expect(settings).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+Comma')
  await expect(settings).toHaveCount(1)
  await expect(settings.getByText('Appearance', { exact: true }).first()).toBeVisible()
})

/*
 * The desktop app off a Mac (#162): the page draws Desk's menu bar, as in a browser, with the connection in use as its top
 * right item, and the app has none of its own. What the app's own menu had, the page's app menu has. A Mac's bridge
 * draws the app's menu bar instead, and the page none (nativeMenu.test.ts).
 */
test('in the desktop app off a Mac, draws the menu bar, the connection at its top right, with the log and Quit (#162)', async ({ page }) => {
  await page.addInitScript(() => {
    const called: string[] = []
    Object.assign(window, {
      called,
      studioNative: { platform: 'linux', setMenus: () => called.push('setMenus'), onMenu: () => () => {}, showLog: () => called.push('showLog'), quit: () => called.push('quit') },
    })
  })
  await page.goto('./')
  const bar = page.getByRole('menubar', { name: 'Menu bar' })
  await expect(bar).toBeVisible()
  const titles = bar.getByRole('menuitem')
  await expect(titles).toHaveText(['Drivine Studio', 'File', 'Window', 'Sample graph'])
  // The connection in use, at the bar's trailing end: the top right of the window.
  const connection = (await titles.last().boundingBox())!
  const window = page.viewportSize()!
  expect(connection.x + connection.width).toBeGreaterThan(window.width - 40)
  expect(connection.y).toBeLessThan(40)
  await titles.last().click()
  await expect(page.getByRole('menuitem', { name: /^Connection|^Sample graph/ }).first()).toBeVisible()
  await page.keyboard.press('Escape')
  await menu(page, 'Drivine Studio', 'Open Log File')
  await menu(page, 'Drivine Studio', 'Quit Drivine Studio')
  // The page sent the app none of its menus: off a Mac it has no menu bar to draw them in.
  expect(await page.evaluate(() => (window as unknown as { called: string[] }).called)).toEqual(['showLog', 'quit'])
})

test('in a browser, offers no log or Quit: those are the desktop app\'s', async ({ studio: page }) => {
  await page.getByText('Drivine Studio', { exact: true }).first().click()
  await expect(page.getByRole('menuitem', { name: /^Open Log File/ })).toHaveCount(0)
  await expect(page.getByRole('menuitem', { name: /^Quit/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
})

/*
 * Hosted by a Desk host with a theme, the host sets its wallpaper as --desk-wallpaper on the page's root: the studio's
 * water gives way to it, centred and covering, as Desk's stage draws it (worlds#4659). With none, the water.
 */
test('draws its own water with no host wallpaper, and the host\'s wallpaper where one is set', async ({ studio: page }) => {
  const ground = () => page.locator('.studio').evaluate(e => {
    const s = getComputedStyle(e)
    return { image: s.backgroundImage, position: s.backgroundPosition, size: s.backgroundSize, repeat: s.backgroundRepeat }
  })
  const own = await ground()
  expect(own.image).toMatch(/lines[^,]*\.png.*linear-gradient.*ocean[^,]*\.jpg/)
  await page.evaluate(() => document.documentElement.style.setProperty('--desk-wallpaper', 'linear-gradient(rgb(10, 20, 30), rgb(40, 50, 60))'))
  expect(await ground()).toEqual({ image: 'linear-gradient(rgb(10, 20, 30), rgb(40, 50, 60))', position: '50% 50%', size: 'cover', repeat: 'no-repeat' })
  // A picture, as a theme's wallpaper often is.
  await page.evaluate(() => document.documentElement.style.setProperty('--desk-wallpaper', 'url("data:image/gif;base64,R0lGODlhAQABAAAAACw=")'))
  expect((await ground()).image).toMatch(/^url\("data:image\/gif/)
  await page.evaluate(() => document.documentElement.style.removeProperty('--desk-wallpaper'))
  expect(await ground()).toEqual(own)
})

/*
 * A large list, as an embedding is, collapsed to a chip that opens it, with how many there are and Copy as JSON (#195).
 * By size alone: a short list stays inline.
 */
test('collapses a large list to a chip that opens every value, and keeps a short one inline', async ({ studio: page }) => {
  await open(page, 'Cypher')
  await cypher(page, 'RETURN range(1, 100) AS many, range(1, 3) AS few')
  await ran(page)
  const chip = page.getByRole('button', { name: '[100 numbers]' })
  await expect(chip).toBeVisible()
  await expect(page.getByText('[1, 2, 3]', { exact: true })).toBeVisible()
  await chip.click()
  const sheet = page.getByRole('dialog', { name: 'many' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByText('100 numbers', { exact: true })).toBeVisible()
  await expect(sheet.getByLabel('All 100 numbers')).toHaveText(Array.from({ length: 100 }, (_, i) => i + 1).join(', '))
  // Copied, by the clipboard or, where the page has none, by the older copy command (#195).
  await sheet.getByRole('button', { name: 'Copy as JSON' }).click()
  await expect(sheet.getByRole('button', { name: 'Copied' })).toBeVisible()
  await sheet.getByRole('button', { name: 'Done' }).click()
  await expect(sheet).toBeHidden()
})

/*
 * Copy where the page has no clipboard: the older copy command, from a field of its own that leaves the sheet as it was,
 * focus still where the press left it (#195).
 */
test('copies a large list without a clipboard, and keeps focus in the sheet', async ({ studio: page }) => {
  await open(page, 'Cypher')
  await cypher(page, 'RETURN range(1, 100) AS many')
  await ran(page)
  await page.getByRole('button', { name: '[100 numbers]' }).click()
  const sheet = page.getByRole('dialog', { name: 'many' })
  await expect(sheet).toBeVisible()
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }))
  await sheet.getByRole('button', { name: 'Copy as JSON' }).click()
  await expect(sheet.getByRole('button', { name: /^(Copied|Couldn’t copy)$/ })).toBeVisible()
  // Where the press left it: on Copy, or, in WebKit, which focuses no button pressed, on the sheet itself.
  expect(await sheet.evaluate(panel => panel.contains(document.activeElement))).toBe(true)
})

/*
 * A large list held in a map or a list of a row is a chip in its text: the cell opens the whole of it, so no value is
 * kept out of reach (#195).
 */
test('opens a large list held in a map or a list of a row', async ({ studio: page }) => {
  await open(page, 'Cypher')
  await cypher(page, 'RETURN {v: range(1, 100)} AS held, [range(1, 40), range(1, 2)] AS lists')
  await ran(page)
  await page.getByRole('button', { name: '{v: [100 numbers]}' }).click()
  const map = page.getByRole('dialog', { name: 'held' })
  const whole = `{"v":[${Array.from({ length: 100 }, (_, i) => i + 1).join(',')}]}`
  await expect(map.getByText(whole, { exact: true })).toBeVisible()
  // Copied as the map itself, as shown, not a list of one.
  await page.evaluate(() => {
    const w = window as unknown as { copied?: string }
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => { w.copied = t } }, configurable: true })
  })
  await map.getByRole('button', { name: 'Copy as JSON' }).click()
  await expect(map.getByRole('button', { name: 'Copied' })).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as { copied?: string }).copied)).toBe(whole)
  await map.getByRole('button', { name: 'Done' }).click()
  await expect(map).toBeHidden()
  await page.getByRole('button', { name: '[[40 numbers], [1, 2]]' }).click()
  const list = page.getByRole('dialog', { name: 'lists' })
  await expect(list.getByText('2 items', { exact: true })).toBeVisible()
  await expect(list.getByLabel('All 2 items')).toHaveText(`[${Array.from({ length: 40 }, (_, i) => i + 1).join(',')}], [1,2]`)
})
