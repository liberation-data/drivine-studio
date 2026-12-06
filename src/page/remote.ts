import { madeUnread, StatementError } from '../server/statementError'
import type { CypherResult } from '../studio/database'
import type { PageStore } from './store'

/*
 * The page's graph in a Worker, so that a statement that takes long holds up no window, and one that never ends can be
 * stopped: which ends the Worker, and the graph with it, so the graph starts again as the sample.
 */

/** What the Worker is asked to do, and what it answers. */
export type Asked =
  | { id: number; do: 'run'; statement: string; parameters: Record<string, unknown>; limit: number | undefined; writes: boolean }
  | { id: number; do: 'sql'; text: string }
  | { id: number; do: 'reset' }
  | { id: number; do: 'compile'; statement: string; parameters: Record<string, unknown> }
  | { id: number; do: 'compare'; statement: string; parameters: Record<string, unknown> }
  | { id: number; do: 'schema' }
export type Answered = { id: number; value: unknown } | { id: number; error: string; persons: boolean }

/** As much of a Worker as is used. */
export interface WorkerLike {
  postMessage(message: unknown): void
  terminate(): void
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: { message?: string }) => void) | null
  onmessageerror: ((event: unknown) => void) | null
}

/** A page's graph that is elsewhere, so that what it is made of is asked for. */
export interface RemoteStore {
  /**
   * Where it `ends` by itself, as a read of the studio's own, the Worker is never ended for it: what the person wrote
   * is not lost for a read they didn't ask to stop. It is still not run once nobody waits for it.
   */
  run(statement: string, parameters?: Record<string, unknown>, options?: { limit?: number; writes?: boolean; signal?: AbortSignal | null; ends?: boolean }): ReturnType<PageStore['run']>
  sql: PageStore['sql']
  reset: PageStore['reset']
  compile(statement: string, parameters?: Record<string, unknown>): Promise<ReturnType<PageStore['compile']>>
  compare(statement: string, parameters?: Record<string, unknown>): Promise<ReturnType<PageStore['compare']>>
  schema(): Promise<PageStore['schema']>
}

/** How long a statement nobody waits for any more may run on before the Worker it holds up is ended, in milliseconds. */
export const GRACE = 2_000

/** What is said to what was asked of a Worker that was ended or failed. Nothing in it is kept. */
const ENDED = 'The statement was stopped, and the graph is back as it started.'
const FAILED = 'The studio’s database stopped working, and the graph is back as it started. If it goes on, reload the page.'

/** What is said to what waited for the graph that went back: it was asked of a graph that is no more. */
const UNSENT = {
  [ENDED]: 'The statement was not run: another statement was stopped, and the graph is back as it started.',
  // As FAILED says it: where the database can't start at all, the reload is what helps, whichever statement hears of it.
  [FAILED]: 'The statement was not run: the studio’s database stopped working, and the graph is back as it started. If it goes on, reload the page.',
}

type Ask = { [K in Asked['do']]: Omit<Extract<Asked, { do: K }>, 'id'> }[Asked['do']]
interface Waiting {
  ask: Ask
  signal?: AbortSignal | null
  ends?: boolean
  resolve(value: unknown): void
  reject(e: unknown): void
}

/**
 * The graph in a Worker `spawn` starts, and starts again where it is ended. `restarted` hears of the graph's going back:
 * not of a Worker that failed before it answered anything, as one that can't start, which would be started again and
 * again where `restarted` asks for the graph. What waited for the graph that went is refused, but for what was asked in
 * place of the statement that was stopped.
 */
export function remoteStore(spawn: () => WorkerLike, restarted: () => void = () => undefined, grace = GRACE): RemoteStore {
  const waiting: Waiting[] = []
  let worker: WorkerLike | undefined
  let now: (Waiting & { id: number }) | undefined
  let ending: ReturnType<typeof setTimeout> | undefined
  // What was asked in place of a statement that was abandoned, as running another in its window is: in the same turn.
  let instead: Waiting | undefined
  let replacing = false
  let ids = 0
  let answeredAny = false

  const done = () => {
    clearTimeout(ending)
    ending = undefined
    const it = now
    now = undefined
    it?.signal?.removeEventListener('abort', abandoned)
    instead?.signal?.removeEventListener('abort', replaced)
    instead = undefined
    return it
  }
  const end = (why: typeof ENDED | typeof FAILED) => {
    if (worker) {
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      worker.terminate()
    }
    worker = undefined
    const stopper = instead
    done()?.reject(new StatementError(why))
    // Asked of the graph that is gone, and maybe by its ids: only what took the stopped statement's place is run on this one.
    const kept = why === ENDED ? stopper : undefined
    for (const it of waiting.splice(0)) {
      if (it === kept) waiting.push(it)
      else it.reject(it.signal?.aborted ? it.signal.reason : new StatementError(UNSENT[why]))
    }
    const told = why === ENDED || answeredAny
    answeredAny = false
    try {
      if (told) restarted()
    } finally {
      next()
    }
  }
  /** Has what is asked next in this turn be what takes the place of what was abandoned. */
  const replaced = () => {
    instead = undefined
    replacing = true
    queueMicrotask(() => (replacing = false))
  }
  const abandoned = () => {
    replaced()
    // It may be about to answer: ended only if it goes on holding up what comes after it.
    ending ??= setTimeout(() => end(ENDED), grace)
  }
  const started = () => {
    if (worker) return worker
    const it = spawn()
    it.onmessage = ({ data }) => {
      const answered = data as Answered
      if (it !== worker || answered.id !== now?.id) return
      answeredAny = true
      const asked = done()!
      if ('error' in answered) asked.reject(answered.persons ? new StatementError(answered.error) : new Error(answered.error))
      else asked.resolve(answered.value)
      next()
    }
    it.onerror = () => {
      if (it === worker) end(FAILED)
    }
    // An answer that came and can't be read: what was asked may have been done, so the graph it was done to goes.
    it.onmessageerror = () => {
      if (it === worker) end(FAILED)
    }
    return (worker = it)
  }
  function next() {
    if (now) return
    const it = waiting.shift()
    if (!it) return
    // Nobody waits for it any more, and it was not sent: it is not run.
    if (it.signal?.aborted) {
      it.reject(it.signal.reason)
      return next()
    }
    now = { ...it, id: ++ids }
    try {
      started().postMessage({ ...it.ask, id: now.id })
    } catch (e) {
      // A value no message can carry, as a function: it was not sent.
      done()
      it.reject(e)
      return next()
    }
    if (!it.ends) it.signal?.addEventListener('abort', abandoned, { once: true })
  }
  const ask = (it: Ask, signal?: AbortSignal | null, ends?: boolean): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const asked: Waiting = { ask: it, signal, ends, resolve, reject }
      waiting.push(asked)
      // A read of the studio's own, or a reset, takes no statement's place, whoever asks it in that turn.
      if (replacing && it.do === 'run' && !ends) {
        replacing = false
        instead = asked
        // Abandoned in turn, as by running another again, its own place is taken.
        signal?.addEventListener('abort', replaced, { once: true })
      }
      next()
    })

  return {
    run: (statement, parameters = {}, { limit, writes = false, signal, ends } = {}) =>
      ask({ do: 'run', statement, parameters, limit, writes }, signal, ends) as ReturnType<PageStore['run']>,
    sql: text => ask({ do: 'sql', text }) as Promise<unknown[]>,
    reset: () => ask({ do: 'reset' }) as Promise<void>,
    compile: (statement, parameters = {}) => ask({ do: 'compile', statement, parameters }) as Promise<ReturnType<PageStore['compile']>>,
    compare: (statement, parameters = {}) => ask({ do: 'compare', statement, parameters }) as Promise<ReturnType<PageStore['compare']>>,
    schema: () => ask({ do: 'schema' }) as Promise<PageStore['schema']>,
  }
}

const said = (e: unknown) => (e instanceof Error ? e.message || e.name : String(e))

/** Sends the answer, or, where no message can carry it, what is wrong with it: what is asked is always answered. */
export function give(answered: Answered, post: (message: Answered) => void): void {
  try {
    post(answered)
  } catch (e) {
    const written = 'value' in answered && (answered.value as Partial<CypherResult> | undefined)?.written !== undefined
    post({ id: answered.id, error: said(written ? madeUnread(e) : e), persons: false })
  }
}

/** Does what is asked in the Worker, on its graph once it is made, and answers it. */
export async function perform(graph: Promise<PageStore>, asked: Asked): Promise<Answered> {
  try {
    const store = await graph
    switch (asked.do) {
      case 'run':
        return { id: asked.id, value: await store.run(asked.statement, asked.parameters, { limit: asked.limit, writes: asked.writes }) }
      case 'sql':
        return { id: asked.id, value: await store.sql(asked.text) }
      case 'reset':
        return { id: asked.id, value: await store.reset() }
      case 'compile':
        return { id: asked.id, value: store.compile(asked.statement, asked.parameters) }
      case 'compare':
        return { id: asked.id, value: store.compare(asked.statement, asked.parameters) }
      case 'schema':
        return { id: asked.id, value: store.schema }
    }
  } catch (e) {
    return { id: asked.id, error: said(e), persons: e instanceof StatementError }
  }
}
