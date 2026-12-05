import { useEffect, useRef, useState } from 'react'
import { compareStores, compileCypher } from './database'
import type { CompiledSql, DatabaseType, StoreComparison } from './database'
import { parametersOf } from './results'

/*
 * The SQL a statement compiles to, shown beside the editor as it is typed: compiled again once typing pauses, nothing
 * run. It asks only the compiler, through the same request the results' SQL tab makes, so a page answers it in its
 * Worker and a server on its own; neither runs anything for it.
 */

/** How long typing pauses before what is typed is compiled. */
export const LIVE_COMPILE_DELAY_MS = 300

/** The stores whose statements are compiled to SQL; a graph engine runs the Cypher itself, and has nothing to show. */
export const compilesToSql = (type: DatabaseType | undefined): boolean => type === 'POSTGRES' || type === 'ORACLE' || type === 'SQLITE'

/**
 * What the pane shows. `stale` is set while what is shown is of an earlier text and the newer is still being compiled,
 * so the pane neither blanks nor flickers at each pause.
 */
export type Live =
  | { state: 'empty' }
  | { state: 'compiling' }
  /** On the connection's store, or, compared, on each of Postgres, Oracle and SQLite. */
  | { state: 'compiled'; compiled: CompiledSql | StoreComparison; stale: boolean }
  /** The parameters aren't a JSON object, so there is nothing to compile with. */
  | { state: 'parameters'; problem: string; stale: boolean }
  | { state: 'failed'; message: string; stale: boolean }

export interface LiveAsk {
  connection: string
  statement: string
  parameters: string
  /** Compiled for each of Postgres, Oracle and SQLite, not for the connection's store alone. */
  compare?: boolean
}

type Compile = (
  request: { connection: string; statement: string; parameters: Record<string, unknown>; compare?: true },
  signal: AbortSignal,
) => Promise<CompiledSql | StoreComparison>

/** Asks for the one the pane shows: the connection's store's SQL, or each store's. Either only compiles. */
const compiled: Compile = ({ compare, ...request }, signal) => (compare ? compareStores(request, signal) : compileCypher(request, signal))

/**
 * Compiles the last text it is given once `delay` passes with nothing newer, and drops the answer to any earlier one,
 * aborting its request. What it shows stays until the next answer replaces it, marked stale meanwhile.
 */
export class LiveCompiler {
  private live: Live = { state: 'empty' }
  private timer: ReturnType<typeof setTimeout> | undefined
  private controller: AbortController | undefined
  private last: string | undefined
  /*
   * The connection what is shown was asked on, and whether it was compared: another's SQL is not shown, even dimmed, in
   * place of this one's, nor one store's in place of each store's.
   */
  private on: string | undefined

  constructor(
    private readonly shown: (live: Live) => void,
    private readonly compile: Compile = compiled,
    private readonly delay = LIVE_COMPILE_DELAY_MS,
  ) {}

  /** The text now in the editor. The same text again, on the same connection, compiles nothing again. */
  ask(asked: LiveAsk): void {
    const key = JSON.stringify([asked.connection, asked.statement, asked.parameters, asked.compare === true])
    if (key === this.last) return
    this.last = key
    this.cancel()
    const on = JSON.stringify([asked.connection, asked.compare === true])
    const same = on === this.on
    this.on = on
    if (asked.statement.trim() === '') return this.show({ state: 'empty' })
    if (same && this.live.state !== 'empty' && this.live.state !== 'compiling') this.show({ ...this.live, stale: true })
    else this.show({ state: 'compiling' })
    this.timer = setTimeout(() => this.send(asked), this.delay)
  }

  /**
   * Stops waiting and drops any answer still to come; nothing is shown after. What was shown is forgotten too, so that
   * started again, perhaps on another connection, it doesn't come back dimmed in place of the new.
   */
  stop(): void {
    this.cancel()
    this.last = undefined
    this.on = undefined
    this.live = { state: 'empty' }
  }

  private send(asked: LiveAsk): void {
    this.timer = undefined
    const parsed = parametersOf(asked.parameters)
    if ('problem' in parsed) return this.show({ state: 'parameters', problem: parsed.problem, stale: false })
    const controller = new AbortController()
    this.controller = controller
    const request = { connection: asked.connection, statement: asked.statement, parameters: parsed.parameters }
    this.compile(asked.compare ? { ...request, compare: true } : request, controller.signal).then(
      compiled => {
        if (!controller.signal.aborted) this.show({ state: 'compiled', compiled, stale: false })
      },
      (e: unknown) => {
        if (!controller.signal.aborted) this.show({ state: 'failed', message: e instanceof Error ? e.message : String(e), stale: false })
      },
    )
  }

  private cancel(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
    this.controller?.abort()
    this.controller = undefined
  }

  private show(live: Live): void {
    this.live = live
    this.shown(live)
  }
}

/** What the editor's text compiles to, kept current as it is typed; nothing is asked while `asked` is null. */
export function useLiveCompile(asked: LiveAsk | null): Live {
  const [live, setLive] = useState<Live>({ state: 'empty' })
  const compiler = useRef<LiveCompiler | null>(null)
  compiler.current ??= new LiveCompiler(setLive)
  const { connection, statement, parameters, compare } = asked ?? {}
  useEffect(() => {
    const it = compiler.current!
    if (connection === undefined || statement === undefined || parameters === undefined) {
      it.stop()
      setLive({ state: 'empty' })
      return
    }
    it.ask({ connection, statement, parameters, compare })
  }, [connection, statement, parameters, compare])
  useEffect(() => () => compiler.current?.stop(), [])
  return live
}
