import { CodeBlock, Spinner } from '@liberation-data/desk/react'
import { useEffect, useState } from 'react'
import { compileCypher, DATABASE_NAMES } from './database'
import type { CompiledSql } from './database'

type Shown = { state: 'compiling' } | { state: 'compiled'; compiled: CompiledSql } | { state: 'failed'; message: string }

/**
 * What a statement is run as on the connection: on Postgres, Oracle and SQLite, the SQL Drivine compiles it to, with
 * what runs first and the parameters bound by name, or the compiler's refusal in its words; on a graph engine, that it
 * runs the Cypher itself. Nothing is run. The results' SQL tab shows the statement that was run; the SQL beside the
 * editor, compiled as it is typed, shows what it is given with CompiledSqlBody (LiveSql.tsx).
 */
export function CompiledSqlView({ connection, statement, parameters }: {
  connection: string
  statement: string
  /** Kept the same object while the statement is, or it is compiled again. */
  parameters: Record<string, unknown>
}) {
  const [shown, setShown] = useState<Shown>({ state: 'compiling' })
  useEffect(() => {
    const controller = new AbortController()
    setShown({ state: 'compiling' })
    compileCypher({ connection, statement, parameters }, controller.signal).then(
      compiled => setShown({ state: 'compiled', compiled }),
      (e: unknown) => {
        if (!controller.signal.aborted) setShown({ state: 'failed', message: e instanceof Error ? e.message : String(e) })
      },
    )
    return () => controller.abort()
  }, [connection, statement, parameters])

  if (shown.state === 'compiling') return <div className="studio-hint"><Spinner label="Compiling the statement" size="small" /></div>
  if (shown.state === 'failed') return <div className="studio-hint"><p className="studio-failure" role="alert">{shown.message}</p></div>
  return <CompiledSqlBody compiled={shown.compiled} />
}

/**
 * What a statement compiles to, as given: shown by the results' SQL tab, and beside the editor as it is typed. A refusal
 * is announced to a screen reader, as the answer to a run that was asked for; `quiet`, beside the editor, it is not, as
 * it changes at every pause in typing.
 */
export function CompiledSqlBody({ compiled, quiet = false }: { compiled: CompiledSql; quiet?: boolean }) {
  if ('native' in compiled) {
    const name = DATABASE_NAMES[compiled.native] ?? compiled.native
    return (
      <div className="studio-hint">
        <h2>Runs natively on {name}</h2>
        <p>Drivine sends the Cypher as it is written, and {name} runs it: there is no SQL.</p>
      </div>
    )
  }
  const store = DATABASE_NAMES[compiled.store]
  if ('refusal' in compiled) {
    return (
      <div className="studio-hint">
        <h2>Not compiled to SQL for {store}</h2>
        <p role={quiet ? undefined : 'status'}>{compiled.refusal}</p>
      </div>
    )
  }
  return (
    <div className="studio-sql">
      {compiled.warnings.map(warning => <p key={warning} className="desk-text-small desk-text-muted">{warning}</p>)}
      {compiled.setup.length > 0 && <CodeBlock label={`Run first on ${store}`} code={compiled.setup.map(it => (it.trimEnd().endsWith(';') ? it : `${it};`)).join('\n\n')} />}
      <CodeBlock label={`SQL on ${store}`} code={compiled.sql} />
      {compiled.parameters.length > 0 && (
        <section aria-label="Parameters bound by name">
          <h3 className="desk-text-small">Parameters, bound by name</h3>
          <dl className="studio-sql-parameters">
            {compiled.parameters.map(({ name, value }) => (
              <div key={name}><dt>${name}</dt><dd>{value}</dd></div>
            ))}
          </dl>
        </section>
      )}
    </div>
  )
}
