import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { compilesToSql, LIVE_COMPILE_DELAY_MS, LiveCompiler } from './liveCompile'
import type { Live } from './liveCompile'
import type { CompiledSql, StoreComparison } from './database'

const sql = (text: string): CompiledSql => ({ store: 'SQLITE', sql: text, setup: [], parameters: [], warnings: [] })
const asked = (statement: string, parameters = '') => ({ connection: 'c', statement, parameters })

/** A compiler whose answers the test gives, one per request, in any order. */
function compiler() {
  const requests: { request: { connection: string; statement: string; parameters: Record<string, unknown> }; signal: AbortSignal; answer: (c: CompiledSql) => void; fail: (e: Error) => void }[] = []
  const compile = vi.fn((request: { connection: string; statement: string; parameters: Record<string, unknown> }, signal: AbortSignal) =>
    new Promise<CompiledSql>((answer, fail) => void requests.push({ request, signal, answer, fail })))
  return { compile, requests }
}

describe('LiveCompiler', () => {
  let shown: Live[]
  beforeEach(() => {
    vi.useFakeTimers()
    shown = []
  })
  afterEach(() => vi.useRealTimers())
  const last = () => shown[shown.length - 1]

  it('compiles once typing pauses, only the last text', async () => {
    const { compile, requests } = compiler()
    const live = new LiveCompiler(l => shown.push(l), compile)
    live.ask(asked('M'))
    live.ask(asked('MA'))
    live.ask(asked('MATCH (n) RETURN n'))
    expect(last()).toEqual({ state: 'compiling' })
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS - 1)
    expect(compile).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(compile).toHaveBeenCalledTimes(1)
    expect(requests[0]!.request).toEqual({ connection: 'c', statement: 'MATCH (n) RETURN n', parameters: {} })
    requests[0]!.answer(sql('SELECT 1'))
    await vi.runAllTimersAsync()
    expect(last()).toEqual({ state: 'compiled', compiled: sql('SELECT 1'), stale: false })
  })

  it('keeps what it shows, marked stale, until the newer text compiles, and drops an earlier answer', async () => {
    const { compile, requests } = compiler()
    const live = new LiveCompiler(l => shown.push(l), compile)
    live.ask(asked('MATCH (a) RETURN a'))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    requests[0]!.answer(sql('first'))
    await vi.runAllTimersAsync()

    live.ask(asked('MATCH (b) RETURN b'))
    expect(last()).toEqual({ state: 'compiled', compiled: sql('first'), stale: true })
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    live.ask(asked('MATCH (c) RETURN c'))
    // The request for b is aborted, and its answer, coming late, is not shown.
    expect(requests[1]!.signal.aborted).toBe(true)
    requests[1]!.answer(sql('second'))
    await vi.runAllTimersAsync()
    expect(shown.some(l => l.state === 'compiled' && 'sql' in l.compiled && l.compiled.sql === 'second')).toBe(false)
    requests[2]!.answer(sql('third'))
    await vi.runAllTimersAsync()
    expect(last()).toEqual({ state: 'compiled', compiled: sql('third'), stale: false })
  })

  it('asks nothing again for the same text, and asks again on another connection', () => {
    const { compile } = compiler()
    const live = new LiveCompiler(l => shown.push(l), compile)
    live.ask(asked('MATCH (n) RETURN n'))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    live.ask(asked('MATCH (n) RETURN n'))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    expect(compile).toHaveBeenCalledTimes(1)
    live.ask({ ...asked('MATCH (n) RETURN n'), connection: 'd' })
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    expect(compile).toHaveBeenCalledTimes(2)
  })

  it('shows nothing for an empty statement, and asks nothing', () => {
    const { compile } = compiler()
    const live = new LiveCompiler(l => shown.push(l), compile)
    live.ask(asked('MATCH (n) RETURN n'))
    live.ask(asked('  \n'))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS * 2)
    expect(compile).not.toHaveBeenCalled()
    expect(last()).toEqual({ state: 'empty' })
  })

  it('says why parameters that are not a JSON object compile nothing', () => {
    const { compile } = compiler()
    const live = new LiveCompiler(l => shown.push(l), compile)
    live.ask(asked('MATCH (n {name: $name}) RETURN n', '{"name": '))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    expect(compile).not.toHaveBeenCalled()
    expect(last()).toMatchObject({ state: 'parameters', problem: expect.stringMatching(/^The parameters are not JSON/), stale: false })
    live.ask(asked('MATCH (n {name: $name}) RETURN n', '[1]'))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    expect(last()).toMatchObject({ state: 'parameters', problem: expect.stringMatching(/JSON object/) })
  })

  it('passes the parameters it reads, and shows a request that fails', async () => {
    const { compile, requests } = compiler()
    const live = new LiveCompiler(l => shown.push(l), compile)
    live.ask(asked('MATCH (n {name: $name}) RETURN n', '{"name": "Ada"}'))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    expect(requests[0]!.request.parameters).toEqual({ name: 'Ada' })
    requests[0]!.fail(new Error('No such connection'))
    await vi.runAllTimersAsync()
    expect(last()).toEqual({ state: 'failed', message: 'No such connection', stale: false })
  })

  it('stops: aborts what is asked, shows nothing after, and asks again for the same text once restarted', async () => {
    const { compile, requests } = compiler()
    const live = new LiveCompiler(l => shown.push(l), compile)
    live.ask(asked('MATCH (n) RETURN n'))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    const before = shown.length
    live.stop()
    expect(requests[0]!.signal.aborted).toBe(true)
    requests[0]!.answer(sql('late'))
    await vi.runAllTimersAsync()
    expect(shown.length).toBe(before)
    live.ask(asked('MATCH (n) RETURN n'))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    expect(compile).toHaveBeenCalledTimes(2)
  })

  it('once stopped, keeps nothing of what it showed: started again, on another connection, it shows no earlier SQL', async () => {
    const { compile, requests } = compiler()
    const live = new LiveCompiler(l => shown.push(l), compile)
    live.ask(asked('MATCH (n) RETURN n'))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    requests[0]!.answer(sql('of c'))
    await vi.runAllTimersAsync()
    live.stop()
    live.ask({ ...asked('MATCH (n) RETURN n'), connection: 'd' })
    expect(last()).toEqual({ state: 'compiling' })
  })

  it('keeps a failure, marked stale, while the next text compiles, and once the statement is cleared shows no earlier SQL', async () => {
    const { compile, requests } = compiler()
    const live = new LiveCompiler(l => shown.push(l), compile)
    live.ask(asked('MATCH (a) RETURN a'))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    requests[0]!.fail(new Error('No such connection'))
    await vi.runAllTimersAsync()
    live.ask(asked('MATCH (b) RETURN b'))
    expect(last()).toEqual({ state: 'failed', message: 'No such connection', stale: true })
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    requests[1]!.answer(sql('of b'))
    await vi.runAllTimersAsync()
    live.ask(asked(''))
    live.ask(asked('MATCH (c) RETURN c'))
    expect(last()).toEqual({ state: 'compiling' })
  })

  it('on another connection, shows none of the one before, even dimmed', async () => {
    const { compile, requests } = compiler()
    const live = new LiveCompiler(l => shown.push(l), compile)
    live.ask(asked('MATCH (n) RETURN n'))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    requests[0]!.answer(sql('of c'))
    await vi.runAllTimersAsync()
    live.ask({ ...asked('MATCH (n) RETURN n'), connection: 'd' })
    expect(last()).toEqual({ state: 'compiling' })
  })

  it('a timer still waiting is cleared by stop, so nothing is asked', () => {
    const { compile } = compiler()
    const live = new LiveCompiler(l => shown.push(l), compile)
    live.ask(asked('MATCH (n) RETURN n'))
    live.stop()
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS * 2)
    expect(compile).not.toHaveBeenCalled()
  })
})

describe('LiveCompiler, comparing the stores', () => {
  let shown: Live[]
  beforeEach(() => {
    vi.useFakeTimers()
    shown = []
  })
  afterEach(() => vi.useRealTimers())
  const last = () => shown[shown.length - 1]
  const compared = { stores: [sql('a'), sql('b'), sql('c')] } as StoreComparison

  it('asks for each store’s SQL when comparing, and the connection’s alone when not', async () => {
    const { compile, requests } = compiler()
    const live = new LiveCompiler(l => shown.push(l), compile)
    live.ask({ ...asked('MATCH (n) RETURN n'), compare: true })
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    expect(requests[0]!.request).toEqual({ connection: 'c', statement: 'MATCH (n) RETURN n', parameters: {}, compare: true })
    requests[0]!.answer(compared as never)
    await vi.runAllTimersAsync()
    expect(last()).toEqual({ state: 'compiled', compiled: compared, stale: false })
    // The same text, no longer compared, is asked again, for the connection's store alone.
    live.ask(asked('MATCH (n) RETURN n'))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    expect(requests[1]!.request).toEqual({ connection: 'c', statement: 'MATCH (n) RETURN n', parameters: {} })
  })

  it('shows none of one store’s SQL, even dimmed, in place of each store’s, nor the other way about', async () => {
    const { compile, requests } = compiler()
    const live = new LiveCompiler(l => shown.push(l), compile)
    live.ask(asked('MATCH (n) RETURN n'))
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    requests[0]!.answer(sql('one'))
    await vi.runAllTimersAsync()
    live.ask({ ...asked('MATCH (n) RETURN n'), compare: true })
    expect(last()).toEqual({ state: 'compiling' })
    vi.advanceTimersByTime(LIVE_COMPILE_DELAY_MS)
    requests[1]!.answer(compared as never)
    await vi.runAllTimersAsync()
    // Comparing still, a new text keeps each store's, dimmed, while it compiles.
    live.ask({ ...asked('MATCH (m) RETURN m'), compare: true })
    expect(last()).toEqual({ state: 'compiled', compiled: compared, stale: true })
    live.ask(asked('MATCH (m) RETURN m'))
    expect(last()).toEqual({ state: 'compiling' })
  })
})

describe('compilesToSql', () => {
  it('is the SQL stores, not the graph engines', () => {
    expect(['POSTGRES', 'ORACLE', 'SQLITE'].every(t => compilesToSql(t as never))).toBe(true)
    expect(['NEO4J', 'MEMGRAPH', 'FALKORDB', 'NEPTUNE'].some(t => compilesToSql(t as never))).toBe(false)
    expect(compilesToSql(undefined)).toBe(false)
  })
})
