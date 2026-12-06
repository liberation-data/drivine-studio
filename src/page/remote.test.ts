import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StatementError } from '../server/sqlRun'
import { give, perform, remoteStore } from './remote'
import type { Answered, Asked, WorkerLike } from './remote'
import { SAMPLE } from './sample'
import { pageStore } from './store'

/** A Worker that keeps what it is sent, and answers when told to. */
class Fake implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null
  onerror: WorkerLike['onerror'] = null
  onmessageerror: WorkerLike['onmessageerror'] = null
  readonly sent: Asked[] = []
  ended = false
  postMessage(message: unknown) {
    this.sent.push(structuredClone(message) as Asked)
  }
  terminate() {
    this.ended = true
  }
  answer(value: unknown, at = this.sent.length - 1) {
    this.onmessage?.({ data: { id: this.sent[at]!.id, value } satisfies Answered })
  }
}
let workers: Fake[]
const spawn = () => {
  const it = new Fake()
  workers.push(it)
  return it
}
const last = () => workers.at(-1)!
const statements = (w: Fake) => w.sent.map(it => (it as { statement?: string }).statement)
const settled = async (p: Promise<unknown>) => {
  let it: string | undefined
  void p.then(v => (it = `gave ${String(v)}`), e => (it = `refused ${(e as Error).message ?? String(e)}`))
  await new Promise(resolve => setImmediate(resolve))
  return it
}
beforeEach(() => {
  workers = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('a graph in a Worker', () => {
  it('is started when first asked, sent one thing at a time, in order, and each is given its own answer', async () => {
    const store = remoteStore(spawn)
    expect(workers).toHaveLength(0)
    const asked = ['a', 'b', 'c'].map(it => store.run(it, { x: it }, { limit: 5, writes: it === 'b' }))
    expect(last().sent).toEqual([{ id: 1, do: 'run', statement: 'a', parameters: { x: 'a' }, limit: 5, writes: false }])
    last().answer('A')
    last().answer('B')
    last().answer('C')
    expect(await Promise.all(asked)).toEqual(['A', 'B', 'C'])
    expect(statements(last())).toEqual(['a', 'b', 'c'])
    expect(workers).toHaveLength(1)
  })

  it('is asked what a statement compiles to with its parameters, none where none are given', async () => {
    const store = remoteStore(spawn)
    const [one, two] = [store.compile('a', { x: 1 }), store.compile('b')]
    expect(last().sent).toEqual([{ id: 1, do: 'compile', statement: 'a', parameters: { x: 1 } }])
    last().answer('A')
    expect(last().sent.at(-1)).toEqual({ id: 2, do: 'compile', statement: 'b', parameters: {} })
    last().answer('B')
    expect(await Promise.all([one, two])).toEqual(['A', 'B'])
  })

  it('is asked what a statement compiles to on each store with its parameters, none where none are given', async () => {
    const store = remoteStore(spawn)
    const [one, two] = [store.compare('a', { x: 1 }), store.compare('b')]
    expect(last().sent).toEqual([{ id: 1, do: 'compare', statement: 'a', parameters: { x: 1 } }])
    last().answer('A')
    expect(last().sent.at(-1)).toEqual({ id: 2, do: 'compare', statement: 'b', parameters: {} })
    last().answer('B')
    expect(await Promise.all([one, two])).toEqual(['A', 'B'])
  })

  it('says whose a failure is, and goes on', async () => {
    const store = remoteStore(spawn)
    const [one, two, three] = [store.run('a'), store.run('b'), store.run('c')]
    one.catch(() => undefined)
    two.catch(() => undefined)
    last().onmessage!({ data: { id: 1, error: 'no such label', persons: true } })
    await expect(one).rejects.toEqual(new StatementError('no such label'))
    await expect(one).rejects.toBeInstanceOf(StatementError)
    last().onmessage!({ data: { id: 2, error: 'broken', persons: false } })
    await expect(two).rejects.not.toBeInstanceOf(StatementError)
    last().answer('C')
    expect(await three).toBe('C')
  })

  it('never sends what nobody waits for any more', async () => {
    const store = remoteStore(spawn)
    const first = store.run('a')
    const controller = new AbortController()
    const write = store.run('CREATE (:X)', {}, { writes: true, signal: controller.signal })
    write.catch(() => undefined)
    const third = store.run('c')
    controller.abort()
    last().answer('A')
    last().answer('C')
    expect([await first, await third]).toEqual(['A', 'C'])
    await expect(write).rejects.toMatchObject({ name: 'AbortError' })
    expect(statements(last())).toEqual(['a', 'c'])
    vi.advanceTimersByTime(60_000)
    expect(last().ended).toBe(false)
  })

  it('lets what is running finish, where it soon does, though nobody waits for it', async () => {
    const restarted = vi.fn()
    const store = remoteStore(spawn, restarted, 100)
    const controller = new AbortController()
    const write = store.run('CREATE (:X)', {}, { writes: true, signal: controller.signal })
    const after = store.run('b')
    controller.abort()
    vi.advanceTimersByTime(99)
    last().answer('done')
    vi.advanceTimersByTime(60_000)
    expect(await write).toBe('done')
    expect([last().ended, restarted.mock.calls.length]).toEqual([false, 0])
    last().answer('B')
    expect(await after).toBe('B')
  })

  it('ends one that goes on, starts again, says the graph went back, and runs what took its place, once', async () => {
    const restarted = vi.fn()
    const store = remoteStore(spawn, restarted, 100)
    const controller = new AbortController()
    const endless = store.run('endless', {}, { signal: controller.signal })
    endless.catch(() => undefined)
    const late = workers[0]!.onmessage!
    controller.abort()
    const after = store.run('CREATE (:X)', {}, { writes: true })
    vi.advanceTimersByTime(100)
    await expect(endless).rejects.toThrow(/stopped, and the graph is back/)
    expect([workers.length, workers[0]!.ended, restarted.mock.calls.length]).toEqual([2, true, 1])
    expect([statements(workers[0]!), statements(workers[1]!)]).toEqual([['endless'], ['CREATE (:X)']])
    // An answer from the one that was ended is no one's.
    late({ data: { id: workers[1]!.sent[0]!.id, value: 'late' } })
    expect(workers[0]!.onmessage).toBeNull()
    expect(await settled(after)).toBeUndefined()
    workers[1]!.answer('X')
    expect(await after).toBe('X')
  })

  describe('what waited for a graph that went back', () => {
    const REFUSED = /not run: another statement was stopped, and the graph is back as it started/
    /** An endless statement, abandoned in the same turn as `cause` is asked, as running another in its window does. */
    const rerun = (store: ReturnType<typeof remoteStore>, cause?: () => Promise<unknown>, before: () => void = () => undefined, after: () => void = () => undefined) => {
      const controller = new AbortController()
      store.run('endless', {}, { signal: controller.signal, writes: true }).catch(() => undefined)
      before()
      controller.abort()
      const caused = cause?.()
      after()
      return caused
    }

    it('is refused, a write among it, and says why; what stopped the other is run', async () => {
      const store = remoteStore(spawn, undefined, 100)
      const waited: Promise<unknown>[] = []
      const caused = rerun(store, () => store.run('rerun', {}, { writes: true }),
        () => waited.push(store.run('CREATE (:X)', {}, { writes: true }), store.sql('SELECT 1'), store.schema()),
        () => undefined)!
      await new Promise(resolve => setImmediate(resolve))
      waited.push(store.run('asked while it went on', {}, { writes: true }))
      const said = Promise.allSettled(waited)
      vi.advanceTimersByTime(100)
      for (const it of await said) {
        expect(it).toMatchObject({ status: 'rejected', reason: expect.objectContaining({ message: expect.stringMatching(REFUSED) as string }) as unknown })
        expect((it as PromiseRejectedResult).reason).toBeInstanceOf(StatementError)
      }
      expect([statements(workers[0]!), statements(workers[1]!)]).toEqual([['endless'], ['rerun']])
      last().answer('R')
      expect(await caused).toBe('R')
    })

    it('is all refused where nothing was asked in place of what was stopped, as its window closed', async () => {
      const store = remoteStore(spawn, undefined, 100)
      let other!: Promise<unknown>
      rerun(store, undefined, () => (other = store.run('CREATE (:X)', {}, { writes: true })))
      other.catch(() => undefined)
      await new Promise(resolve => setImmediate(resolve))
      const later = store.run('later', {}, { writes: true })
      later.catch(() => undefined)
      vi.advanceTimersByTime(100)
      await expect(other).rejects.toThrow(REFUSED)
      await expect(later).rejects.toThrow(REFUSED)
      expect(workers).toHaveLength(1)
      const next = store.run('next')
      last().answer('N')
      expect([await next, statements(workers[1]!)]).toEqual(['N', ['next']])
    })

    it('is run in its order where what was abandoned answers in time after all', async () => {
      const store = remoteStore(spawn, undefined, 100)
      let other!: Promise<unknown>
      const caused = rerun(store, () => store.run('rerun'), () => (other = store.run('CREATE (:X)', {}, { writes: true })))!
      vi.advanceTimersByTime(99)
      last().answer('E')
      last().answer('X')
      last().answer('R')
      expect([await other, await caused, workers.length]).toEqual(['X', 'R', 1])
    })

    it('has the last of several reruns as what stopped it', async () => {
      const store = remoteStore(spawn, undefined, 100)
      const second = new AbortController()
      rerun(store, () => store.run('second', {}, { writes: true, signal: second.signal }))!.catch(() => undefined)
      await new Promise(resolve => setImmediate(resolve))
      second.abort()
      const third = store.run('third', {}, { writes: true })
      vi.advanceTimersByTime(100)
      expect(statements(workers[1]!)).toEqual(['third'])
      last().answer('T')
      expect(await third).toBe('T')
    })

    it('is not what another window asked in the same turn after it', async () => {
      const store = remoteStore(spawn, undefined, 100)
      let other!: Promise<unknown>
      const caused = rerun(store, () => store.run('rerun'), undefined, () => (other = store.run('CREATE (:X)', {}, { writes: true })))!
      other.catch(() => undefined)
      vi.advanceTimersByTime(100)
      await expect(other).rejects.toThrow(REFUSED)
      expect(statements(workers[1]!)).toEqual(['rerun'])
      last().answer('R')
      expect(await caused).toBe('R')
    })

    it('is not a read of the studio’s own, or a reset, asked in that turn first', async () => {
      const store = remoteStore(spawn, undefined, 100)
      const own: Promise<unknown>[] = []
      const caused = rerun(store, () => {
        own.push(store.run('connect', {}, { ends: true }), store.sql('SELECT 1'), store.schema(), store.reset())
        return store.run('rerun', {}, { writes: true })
      })!
      const said = Promise.allSettled([...own])
      vi.advanceTimersByTime(100)
      expect((await said).map(it => it.status)).toEqual(['rejected', 'rejected', 'rejected', 'rejected'])
      expect(statements(workers[1]!)).toEqual(['rerun'])
      last().answer('R')
      expect(await caused).toBe('R')
    })

    it('is refused where the Worker fails before it is ended, what would have taken its place too', async () => {
      const store = remoteStore(spawn, undefined, 100)
      const caused = rerun(store, () => store.run('rerun', {}, { writes: true }))!
      last().onerror!({ message: 'out of memory' })
      await expect(caused).rejects.toThrow(/not run: the studio’s database stopped working/)
      expect(workers).toHaveLength(1)
    })

    it('says only that it was abandoned, where it was', async () => {
      const store = remoteStore(spawn, undefined, 100)
      const mine = new AbortController()
      let other!: Promise<unknown>
      rerun(store, undefined, () => (other = store.run('b', {}, { signal: mine.signal })))
      mine.abort()
      vi.advanceTimersByTime(100)
      await expect(other).rejects.toMatchObject({ name: 'AbortError' })
    })

    it('runs nothing where what took its place was abandoned too, and nothing took its own', async () => {
      const store = remoteStore(spawn, undefined, 100)
      const second = new AbortController()
      const caused = rerun(store, () => store.run('second', {}, { writes: true, signal: second.signal }))!
      await new Promise(resolve => setImmediate(resolve))
      second.abort()
      vi.advanceTimersByTime(100)
      await expect(caused).rejects.toMatchObject({ name: 'AbortError' })
      expect(workers).toHaveLength(1)
    })

    it('is refused where the Worker fails, all of it', async () => {
      const store = remoteStore(spawn)
      const [one, two, three] = [store.run('a'), store.run('CREATE (:X)', {}, { writes: true }), store.schema()]
      for (const it of [one, two, three]) it.catch(() => undefined)
      last().onerror!({ message: 'out of memory' })
      await expect(one).rejects.toThrow(/stopped working/)
      for (const it of [two, three]) await expect(it).rejects.toThrow(/not run: the studio’s database stopped working, and the graph is back as it started/)
      expect(workers).toHaveLength(1)
    })

    it('tells what waited, too, to reload the page, where the Worker fails', async () => {
      const store = remoteStore(spawn)
      const [one, two] = [store.schema(), store.run('RETURN 1 AS one')]
      for (const it of [one, two]) it.catch(() => undefined)
      last().onerror!({ message: 'worker.js could not be loaded' })
      for (const it of [one, two]) await expect(it).rejects.toThrow(/reload the page/)
    })
  })

  it('ends none for a signal aborted once it has answered', async () => {
    const store = remoteStore(spawn, undefined, 100)
    const controller = new AbortController()
    const one = store.run('a', {}, { signal: controller.signal })
    last().answer('A')
    await one
    const two = store.run('b')
    controller.abort()
    vi.advanceTimersByTime(60_000)
    expect(last().ended).toBe(false)
    last().answer('B')
    expect(await two).toBe('B')
  })

  it('starts again where the Worker fails, and tells what was running and what waited', async () => {
    const restarted = vi.fn()
    const store = remoteStore(spawn, restarted)
    const first = store.run('first')
    last().answer('first')
    await first
    const [one, two] = [store.run('a'), store.run('b')]
    for (const it of [one, two]) it.catch(() => undefined)
    last().onerror!({ message: 'out of memory' })
    await expect(one).rejects.toThrow(/stopped working, and the graph is back/)
    await expect(two).rejects.toThrow(/not run/)
    const three = store.run('c')
    expect([workers.length, restarted.mock.calls.length, statements(last())]).toEqual([2, 1, ['c']])
    last().answer('C')
    expect(await three).toBe('C')
  })

  it('ends none for a signal aborted once its Worker failed', async () => {
    const store = remoteStore(spawn, undefined, 100)
    const controller = new AbortController()
    const one = store.run('a', {}, { signal: controller.signal })
    last().onerror!({})
    await expect(one).rejects.toThrow(/stopped working/)
    const two = store.run('CREATE (:X)', {}, { writes: true })
    controller.abort()
    vi.advanceTimersByTime(60_000)
    expect([workers.length, last().ended]).toEqual([2, false])
    last().answer('X')
    expect(await two).toBe('X')
  })

  it('is told an answer can’t be read, rather than waiting for it', async () => {
    const store = remoteStore(spawn)
    const one = store.run('a')
    last().onmessageerror!({})
    await expect(one).rejects.toThrow(/stopped working/)
  })

  it('goes on with what took its place where hearing that the graph went back throws', async () => {
    const store = remoteStore(spawn, () => { throw new Error('unheard') }, 100)
    const controller = new AbortController()
    const one = store.run('endless', {}, { signal: controller.signal })
    one.catch(() => undefined)
    controller.abort()
    const two = store.run('b')
    expect(() => vi.advanceTimersByTime(100)).toThrow('unheard')
    await expect(one).rejects.toThrow(/stopped/)
    last().answer('B')
    expect(await two).toBe('B')
  })

  it('sends each thing once, one at a time, where what hears that the graph went back asks of it at once, and its caller too', async () => {
    const heard: Promise<unknown>[] = []
    const store: ReturnType<typeof remoteStore> = remoteStore(spawn, () => void heard.push(store.run('heard')), 100)
    const controller = new AbortController()
    const endless = store.run('endless', {}, { signal: controller.signal })
    const again = endless.catch(() => store.run('again'))
    controller.abort()
    const write = store.run('CREATE (:X)', {}, { writes: true })
    vi.advanceTimersByTime(100)
    await settled(Promise.resolve())
    expect([workers.length, statements(last())]).toEqual([2, ['CREATE (:X)']])
    last().answer('X')
    expect(statements(last())).toEqual(['CREATE (:X)', 'heard'])
    last().answer('H')
    last().answer('A')
    expect(await Promise.all([write, heard[0], again])).toEqual(['X', 'H', 'A'])
    expect([workers.length, statements(last())]).toEqual([2, ['CREATE (:X)', 'heard', 'again']])
  })

  it('tells what was asked of one that can’t start, and starts no other by itself', async () => {
    let store: ReturnType<typeof remoteStore> | undefined
    // What hears that the graph went back reads it again, as the studio does.
    const restarted = vi.fn(() => void store!.schema().catch(() => undefined))
    store = remoteStore(spawn, restarted)
    const one = store.run('a')
    last().onerror!({ message: 'not found' })
    await expect(one).rejects.toThrow(/stopped working/)
    expect([workers.length, restarted.mock.calls.length]).toEqual([1, 0])
    // Nor where one before it had answered: what follows it can't start, and is not started again and again.
    const two = store.run('b')
    last().answer('B')
    await two
    last().onerror!({ message: 'failed' })
    expect([workers.length, restarted.mock.calls.length]).toEqual([3, 1])
    last().onerror!({ message: 'not found' })
    expect([workers.length, restarted.mock.calls.length]).toEqual([3, 1])
    restarted.mockClear()
    const thrown = remoteStore(() => { throw new Error('no Workers here') }, restarted)
    expect(await Promise.allSettled([thrown.run('a'), thrown.run('b')])).toMatchObject([{ reason: { message: 'no Workers here' } }, { reason: { message: 'no Workers here' } }])
    expect(restarted).not.toHaveBeenCalled()
  })

  it('never ends for what is said to end by itself, but does not send it once nobody waits for it', async () => {
    const restarted = vi.fn()
    const store = remoteStore(spawn, restarted, 100)
    const [sent, unsent] = [new AbortController(), new AbortController()]
    const one = store.run('a', {}, { signal: sent.signal, ends: true })
    const two = store.run('b', {}, { signal: unsent.signal, ends: true })
    sent.abort()
    unsent.abort()
    vi.advanceTimersByTime(60_000)
    expect([last().ended, restarted.mock.calls.length]).toEqual([false, 0])
    last().answer('A')
    expect(await one).toBe('A')
    await expect(two).rejects.toMatchObject({ name: 'AbortError' })
    expect(statements(last())).toEqual(['a'])
  })

  it('takes no answer to something else, and none when nothing was asked', async () => {
    const store = remoteStore(spawn)
    const one = store.run('a')
    last().onmessage!({ data: { id: 99, value: 'other' } })
    expect(await settled(one)).toBeUndefined()
    last().answer('A')
    last().answer('again')
    expect(await one).toBe('A')
    const two = store.run('b')
    last().answer('again', 0)
    expect(await settled(two)).toBeUndefined()
    last().answer('B')
    expect(await two).toBe('B')
  })

  it('says what no message can carry, and goes on', async () => {
    const store = remoteStore(spawn)
    await expect(store.run('a', { f: () => 1 })).rejects.toThrow()
    const next = store.run('b')
    last().answer('B')
    expect(await next).toBe('B')
  })
})

describe('what the Worker does', () => {
  it('runs on its own graph, and answers with what a message can carry', async () => {
    vi.useRealTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const graph = sqlite3InitModule().then(sqlite3 => pageStore(sqlite3, SAMPLE))
    const asks: [Asked, unknown][] = [
      [{ id: 1, do: 'run', statement: "MATCH (p:Person {name: 'Keanu Reeves'})-[r:ACTED_IN]->(m) RETURN count(m) AS n", parameters: {}, limit: undefined, writes: false }, { rows: [[{ kind: 'value', value: 3 }]] }],
      [{ id: 2, do: 'sql', text: 'SELECT 1 AS one' }, [{ one: 1 }]],
      [{ id: 3, do: 'schema' }, { labels: expect.any(String) as string }],
      [{ id: 4, do: 'run', statement: 'CREATE (:X)', parameters: {}, limit: undefined, writes: true }, { written: { counts: null } }],
      [{ id: 5, do: 'reset' }, undefined],
      [{ id: 6, do: 'run', statement: 'MATCH (x:X) RETURN count(x) AS n', parameters: {}, limit: undefined, writes: false }, { rows: [[{ kind: 'value', value: 0 }]] }],
    ]
    for (const [asked, value] of asks) {
      const answered = structuredClone(await perform(graph, asked))
      if (value === undefined) expect(answered).toEqual({ id: asked.id, value: undefined })
      else expect(answered).toMatchObject({ id: asked.id, value })
    }
    expect(await perform(graph, { id: 7, do: 'run', statement: 'MATCH (n RETURN n', parameters: {}, limit: undefined, writes: false })).toMatchObject({ id: 7, persons: true, error: expect.any(String) as string })
    expect(await perform(Promise.reject(new TypeError('no wasm')), { id: 8, do: 'schema' })).toEqual({ id: 8, persons: false, error: 'no wasm' })
    // What a statement compiles to, which is not run, and the compiler's refusal, are answers, not failures.
    expect(structuredClone(await perform(graph, { id: 9, do: 'compile', statement: 'MATCH (p:Person) RETURN p.name AS n', parameters: {} })))
      .toMatchObject({ id: 9, value: { store: 'SQLITE', sql: expect.stringContaining('_node') as string } })
    expect(await perform(graph, { id: 10, do: 'compile', statement: 'MATCH p = ()-->() RETURN p', parameters: {} }))
      .toEqual({ id: 10, value: { store: 'SQLITE', refusal: expect.stringMatching(/^A path is not a value/) as string } })
    // And on each store, Postgres and Oracle too, compiled in the page with neither there.
    const compared = structuredClone(await perform(graph, { id: 11, do: 'compare', statement: 'MATCH (a:Person) ((x)-[:KNOWS]->(y) WHERE y.born > a.born)+ (b) RETURN b', parameters: {} }))
    expect(compared).toMatchObject({ id: 11, value: { stores: [
      { store: 'POSTGRES', sql: expect.stringContaining('_node') as string },
      { store: 'ORACLE', refusal: expect.stringMatching(/^On Oracle, /) as string },
      { store: 'SQLITE', sql: expect.stringContaining('_node') as string },
    ] } })
  })

  it('answers always: where an answer can’t be sent it says so, and that a write was made', () => {
    const sent: Answered[] = []
    const post = (it: unknown) => void sent.push(structuredClone(it) as Answered)
    const unsendable = () => 1
    give({ id: 1, value: 'a' }, post)
    give({ id: 2, value: { rows: unsendable } }, post)
    give({ id: 3, value: { rows: unsendable, written: { counts: null } } }, post)
    give({ id: 4, value: undefined }, post)
    expect(sent).toEqual([
      { id: 1, value: 'a' },
      { id: 2, error: expect.stringMatching(/cloned/) as string, persons: false },
      { id: 3, error: expect.stringMatching(/is written, but what it returned can't be read: don't run it again\. \(.*cloned/) as string, persons: false },
      { id: 4, value: undefined },
    ])
  })

  it('has a sample whose every relationship found its ends', async () => {
    vi.useRealTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const store = await pageStore(await sqlite3InitModule(), SAMPLE)
    const count = async (c: string) => (await store.run(`MATCH ${c} RETURN count(*) AS n`)).rows[0]![0]
    expect(await Promise.all(['(:Person)', '(:Movie)', '(:Genre)', '()-[:ACTED_IN]->()', '()-[:DIRECTED]->()', '()-[:IN_GENRE]->()'].map(count)))
      .toEqual([7, 4, 2, 11, 7, 5].map(value => ({ kind: 'value', value })))
  })
})
