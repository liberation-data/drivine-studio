import { CompiledSqlBody } from './CompiledSql'
import type { Live } from './liveCompile'

/**
 * Beside the editor, the SQL what is typed compiles to, kept current as it is typed and never run: the compiler's
 * refusal in its words while the statement is unfinished, or why the parameters can't be read. What it shows of an
 * earlier text stays, dimmed, until the newer has compiled.
 */
export function LiveSql({ live }: { live: Live }) {
  const stale = 'stale' in live && live.stale
  return (
    <section className={`studio-live-sql${stale ? ' studio-live-sql-stale' : ''}`} aria-label="SQL as typed" aria-busy={stale || live.state === 'compiling'}>
      {live.state === 'empty' ? (
        <div className="studio-hint"><p>Type a statement to see the SQL it compiles to.</p></div>
      ) : live.state === 'compiling' ? (
        // Words, not a spinner: what is typed is compiled at each pause, and a spinner each time would be noise.
        <div className="studio-hint"><p>Compiling…</p></div>
      ) : live.state === 'parameters' ? (
        <div className="studio-hint">
          <h2>Not compiled</h2>
          <p role="status">{live.problem}</p>
        </div>
      ) : live.state === 'failed' ? (
        // Quiet: a request that fails here fails a run too, which says so where the results are.
        <div className="studio-hint"><p>Not compiled: {live.message}</p></div>
      ) : (
        <CompiledSqlBody compiled={live.compiled} />
      )}
    </section>
  )
}
