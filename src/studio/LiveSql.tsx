import { SegmentedControl } from '@liberation-data/desk/react'
import { CompiledSqlBody } from './CompiledSql'
import { StoreCompare } from './StoreCompare'
import type { Live } from './liveCompile'

/**
 * Beside the editor, the SQL what is typed compiles to, kept current as it is typed and never run: the compiler's
 * refusal in its words while the statement is unfinished, or why the parameters can't be read. What it shows of an
 * earlier text stays, dimmed, until the newer has compiled. At its top it can instead compare the stores: the same
 * text compiled for each of Postgres, Oracle and SQLite (StoreCompare.tsx).
 */
export function LiveSql({ live, store, compare, onCompare }: {
  live: Live
  /** The connection's store's name. */
  store: string
  /** Compiled for each SQL store, side by side, rather than for the connection's alone. */
  compare: boolean
  onCompare: (compare: boolean) => void
}) {
  const stale = 'stale' in live && live.stale
  return (
    <section className={`studio-live-sql${stale ? ' studio-live-sql-stale' : ''}`} aria-label="SQL as typed" aria-busy={stale || live.state === 'compiling'}>
      <div className="studio-live-sql-bar">
        <SegmentedControl
          label="Compile for" size="small"
          value={compare ? 'compare' : 'one'}
          onChange={next => onCompare(next === 'compare')}
          options={[{ value: 'one', label: store }, { value: 'compare', label: 'Compare stores' }]}
        />
      </div>
      {live.state === 'empty' ? (
        <div className="studio-hint"><p>Type a statement to see the SQL it compiles to.</p></div>
      ) : live.state === 'compiling' ? (
        // Words, not a spinner: what is typed is compiled at each pause, and a spinner each time would be noise.
        <div className="studio-hint"><p>Compiling…</p></div>
      ) : live.state === 'parameters' ? (
        // Quiet, as everything here: it changes as the person types, and a screen reader would read out each.
        <div className="studio-hint">
          <h2>Not compiled</h2>
          <p>{live.problem}</p>
        </div>
      ) : live.state === 'failed' ? (
        // Quiet: a request that fails here fails a run too, which says so where the results are.
        <div className="studio-hint"><p>Not compiled: {live.message}</p></div>
      ) : (
        'stores' in live.compiled ? <StoreCompare comparison={live.compiled} /> : <CompiledSqlBody compiled={live.compiled} quiet />
      )}
    </section>
  )
}
