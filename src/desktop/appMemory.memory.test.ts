import { mkdtempSync, readFileSync, rmSync, appendFileSync, existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { checkMemoryBudget, settledAppMemory } from '@liberation-data/desk/memory'
import { _electron as electron } from '@playwright/test'
import type { ElectronApplication } from '@playwright/test'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { forget, makeGraph, run } from '../server/datasources'
import type { Connection } from '../server/connections'
import { SAMPLE } from '../page/sample'

/*
 * The desktop app's memory, as Desk measures every Desk app's (@liberation-data/desk/memory): the PSS of Electron's
 * main process and every process Chromium started for it, and the studio's server with its icon model. The server is a
 * utility process, but Next names it `next-server` once it starts, so Desk finds no `--type` and counts it as a program
 * the app started: counted here all the same (withStarted), as it is the studio's own. Held to the budgets in
 * memory-budget.json, in MiB:
 *
 * - idle: the app started, its window drawn, nothing opened.
 * - session: the app started on a SQLite file of a few films (as `drivine-studio films.db` opens one), so the Cypher
 *   window opens on its whole graph and draws it with the labels' icons; measured once the icon model it started
 *   loading is loaded, downloaded to the app's home as on a first start.
 *
 *   npm run package:linux && npm run test:memory
 *
 * Linux only, as only Linux's /proc gives PSS, so a budget is for the machine the nightly runs on (memory.yml). Not in
 * `npm test`, as it needs the packaged app; it skips where there is none, but fails in CI, which packages it first.
 * A budget is set a little above what was measured when it was recorded, and raised only with the reason.
 */

const APP = resolve(__dirname, '../..', process.env.MEMORY_APP ?? 'dist/linux-unpacked/drivine-studio')
const BUDGETS = resolve(__dirname, '../../memory-budget.json')
const THERE = process.platform === 'linux' && existsSync(APP)
const SLOW = 180_000
// The idle test's waits: the launch and the dock (120 s each), the pause, then the measurement: above their sum, as SESSION.
const IDLE = 300_000
// The session's waits in turn: the launch and the toast (120 s each), the icon model (150 s), then the measurement. Its
// own timeout is above their sum, so a model that can't be fetched fails with modelLoaded's message, not a timeout.
const SESSION = 420_000

if (!THERE && process.env.CI) throw new Error(`appMemory: ${APP} is not there, or this is not Linux: did the packaging fail?`)
if (!THERE) console.warn(`appMemory: skipped, ${APP} is not there or this is not Linux: npm run package:linux first`)

/** What each phase may hold, in MiB; null until it is first recorded. */
const budgets = JSON.parse(readFileSync(BUDGETS, 'utf8')) as { idle: number | null; session: number | null }

const freePort = (): Promise<number> =>
  new Promise((done, fail) => {
    const probe = createServer().once('error', fail)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => done(port))
    })
  })

const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms))
const scratch: string[] = []
const apps: ElectronApplication[] = []

// After each test, not all: the app holds a single-instance lock, so one a failed test left open would take the next
// test's launch (and its file) and the next test would fail for the wrong reason.
afterEach(async () => {
  await Promise.all(apps.splice(0).map(app => app.close().catch(() => undefined)))
}, SLOW)
afterAll(() => scratch.forEach(dir => rmSync(dir, { recursive: true, force: true })))

/** The packaged app, started as a person starts it, on the files given, with a home and a port of its own. */
async function launch(files: readonly string[] = []): Promise<{ app: ElectronApplication; port: number }> {
  const home = mkdtempSync(join(tmpdir(), 'studio-memory-'))
  scratch.push(home)
  const port = await freePort()
  // The unpacked tree has no SUID sandbox helper, which the installed package sets up: as linux-build.yml's smoke test.
  const app = await electron.launch({
    executablePath: APP,
    args: ['--no-sandbox', ...files],
    env: { ...process.env, DRIVINE_STUDIO_HOME: home, PORT: String(port) } as Record<string, string>,
    timeout: 120_000,
  })
  apps.push(app)
  return { app, port }
}

/** The app's memory, settled, as a verdict against the phase's budget; said in the run's summary too. */
async function measured(phase: 'idle' | 'session', app: ElectronApplication) {
  const pid = app.process().pid
  if (pid === undefined) throw new Error('appMemory: the app has no process id')
  const memory = await settledAppMemory(pid, { readFile, readdir }, { sleep: pause })
  const budget = budgets[phase]
  const verdict = budget === null ? undefined : checkMemoryBudget(phase, memory, budget, { withStarted: true })
  const byKind = new Map<string, number>()
  for (const it of memory.processes) byKind.set(it.kind, (byKind.get(it.kind) ?? 0) + it.pssKiB / 1024)
  const kinds = [...byKind].map(([kind, mib]) => `${kind} ${mib.toFixed(1)}`).join(', ')
  const line = verdict?.line
    ?? `${phase}: ${(memory.totalMiB + memory.started.totalMiB).toFixed(1)} MiB PSS, no budget yet: record one a little above it in ` +
      `memory-budget.json (${kinds}; programs it started: ${memory.started.programs.map(it => `${it.command} ${(it.pssKiB / 1024).toFixed(1)}`).join(', ') || 'none'})`
  console.log(line)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${line}\n`)
  return verdict?.within ?? true
}

/** A SQLite file holding the page's sample graph of films, written as a Drivine application writes one. */
async function films(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'studio-memory-films-'))
  scratch.push(dir)
  const file = join(dir, 'films.db')
  // The studio makes a graph in a file there is, never the file: an empty one, as an application's first start leaves.
  new DatabaseSync(file).close()
  const connection: Connection = { id: 'memory-films', name: 'films.db', type: 'SQLITE', host: '', database: file, allowWrites: true, source: 'studio' }
  try {
    await makeGraph(connection)
    for (const statement of SAMPLE) await run(connection, statement, {}, undefined, { writes: true })
  } finally {
    await forget(connection.id)
  }
  return file
}

/**
 * Waits for the icon model the Cypher window started loading (#83), downloaded to the app's home on its first use:
 * until a label no common word names gets the model's picks. So the session's number always holds the model, and never
 * depends on how fast the download was that night.
 */
async function modelLoaded(port: number): Promise<void> {
  const until = Date.now() + 150_000
  while (Date.now() < until) {
    const answer = await fetch(`http://localhost:${port}/api/icons/explain`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ labels: ['Spaceship'], picks: 1 }),
      // The first answer waits on the download: one that stalls is given up at the deadline, not waited on past it.
      signal: AbortSignal.timeout(Math.max(1, until - Date.now())),
    }).then(r => (r.ok ? (r.json() as Promise<Record<string, { picks: unknown[] }>>) : undefined), () => undefined)
    if (answer?.Spaceship?.picks.length) return
    await pause(2000)
  }
  throw new Error('appMemory: the icon model was not loaded within 150 s: is its download reachable from here?')
}

describe.skipIf(!THERE)('the desktop app\'s memory', () => {
  it('holds to its budget idle, its window drawn and nothing opened', async () => {
    const { app } = await launch()
    const window = await app.firstWindow()
    await window.locator('.desk-dock, [class*="desk-dock"]').first().waitFor({ timeout: 120_000 })
    // Long enough for the start's own work (the server's first pages, the window's first paints) to be over.
    await pause(10_000)
    expect(await measured('idle', app)).toBe(true)
    await app.close()
  }, IDLE)

  it('holds to its budget after a session: a SQLite file opened, its graph drawn in Cypher with its icons', async () => {
    const file = await films()
    const { app, port } = await launch([file])
    const window = await app.firstWindow()
    const icons = window.waitForResponse(r => r.url().endsWith('/api/icons') && r.request().method() === 'POST', { timeout: 120_000 })
    await window.locator('.desk-toast-message', { hasText: 'Opened films.db' }).waitFor({ timeout: 120_000 })
    expect((await icons).ok()).toBe(true)
    await modelLoaded(port)
    await pause(10_000)
    expect(await measured('session', app)).toBe(true)
    await app.close()
  }, SESSION)
})
